import fs from 'fs';
import path from 'path';
import { msg } from '../shared/i18n';
import { session, Session, Cookie } from 'electron';
import { Region } from '../shared/model';
import { VaultTransport } from './credentials';
import { parseStoredPartitionNames } from './account-profiles';

interface StoredCookies { version: 1; partitions: Record<string, Cookie[]> }
interface CookieChange { revision: number; cookie: Cookie | null }
type CookieChanged = (event: Electron.Event, cookie: Cookie, cause: string, removed: boolean) => void;
interface Profile {
  session: Session; ready: Promise<void>; readyStatus: 'pending' | 'ready' | 'failed'; leases: number;
  changed: CookieChanged; timer?: ReturnType<typeof setTimeout>;
  restorePending: boolean; mergeRequired: boolean; applyingStored: boolean;
  revision: number; persistedRevision: number; forceDirty: boolean; changes: Map<string, CookieChange>;
  ignoredRestoreChanges: Map<string, number>;
}
export interface LoginProfile {
  partition: string; session: Session; ready: Promise<void>; release: () => void;
  updateCookies: (change: (session: Session) => Promise<void>) => Promise<void>;
}

function cookieIdentity(cookie: Cookie): string {
  return JSON.stringify([cookie.name, (cookie.domain ?? '').replace(/^\./, '').toLowerCase(), cookie.path, cookie.hostOnly === true]);
}
function restoreEventIdentity(cookie: Cookie, removed: boolean): string {
  return JSON.stringify([cookieIdentity(cookie), cookie.value, removed]);
}
function sameCookie(a: Cookie, b: Cookie): boolean {
  return JSON.stringify([a.name, a.value, a.domain, a.path, a.secure, a.httpOnly, a.sameSite,
    a.session, a.hostOnly, a.expirationDate]) === JSON.stringify([b.name, b.value, b.domain, b.path,
    b.secure, b.httpOnly, b.sameSite, b.session, b.hostOnly, b.expirationDate]);
}
function changedCookies(before: Cookie[], after: Cookie[]): Array<{ cookie: Cookie; removed: boolean }> {
  const oldById = new Map(before.filter(cookie => cookie.session).map(cookie => [cookieIdentity(cookie), cookie]));
  const nextById = new Map(after.filter(cookie => cookie.session).map(cookie => [cookieIdentity(cookie), cookie]));
  const result: Array<{ cookie: Cookie; removed: boolean }> = [];
  for (const id of new Set([...oldById.keys(), ...nextById.keys()])) {
    const oldCookie = oldById.get(id), nextCookie = nextById.get(id);
    if (oldCookie && nextCookie && sameCookie(oldCookie, nextCookie)) continue;
    if (nextCookie) result.push({ cookie: nextCookie, removed: false });
    else if (oldCookie) result.push({ cookie: oldCookie, removed: true });
  }
  return result;
}
function mergeCookieChanges(base: Cookie[], changes: Map<string, CookieChange>): Cookie[] {
  if (!changes.size) return base;
  const result: Cookie[] = [], applied = new Set<string>();
  for (const cookie of base) {
    const id = cookieIdentity(cookie), change = changes.get(id);
    if (!change) { result.push(cookie); continue; }
    if (applied.has(id)) continue;
    if (change.cookie) result.push(change.cookie);
    applied.add(id);
  }
  for (const [id, change] of changes) if (!applied.has(id) && change.cookie) result.push(change.cookie);
  return result;
}

// Stable per-region slots preserve independent accounts in simultaneous tabs.
// Chromium persists site storage; session-only cookies live in the macOS Keychain.
export class LoginSessions {
  private profiles = new Map<string, Profile>();
  private deleting = new Set<string>();
  private blockedDeletes = new Map<string, 'profile' | 'session'>();
  private stored?: Promise<StoredCookies>;
  private failedRead?: Promise<StoredCookies>;
  private serialized?: string;
  private queue: Promise<void> = Promise.resolve();
  private pendingPreparations = 0;
  private failureReported = false;
  constructor(private transport: VaultTransport, private report: () => void) {}

  async listStoredPartitions(): Promise<string[]> {
    const serialized = await this.transport('list-partitions');
    if (!serialized) throw new Error(msg('error.keychainAccess'));
    return parseStoredPartitionNames(serialized);
  }

  leaseCount(region: Region, slot: number) {
    return this.profiles.get(`persist:naruto-${region}-${slot}`)?.leases ?? 0;
  }

  acquire(region: Region): LoginProfile {
    let slot = 1;
    while ((this.profiles.get(`persist:naruto-${region}-${slot}`)?.leases ?? 0) > 0 ||
      this.deleting.has(`persist:naruto-${region}-${slot}`) || this.blockedDeletes.has(`persist:naruto-${region}-${slot}`)) slot++;
    return this.acquirePartition(`persist:naruto-${region}-${slot}`);
  }

  acquireSlot(region: Region, slot: number): LoginProfile {
    if (!Number.isSafeInteger(slot) || slot < 1 || (region !== 'br' && region !== 'cn')) throw new Error(msg('error.loginSlot'));
    const partition = `persist:naruto-${region}-${slot}`;
    if (this.deleting.has(partition) || this.blockedDeletes.has(partition)) throw new Error(msg('error.cleanupFirst'));
    if ((this.profiles.get(partition)?.leases ?? 0) > 0) throw new Error(msg('error.tabOpen'));
    return this.acquirePartition(partition);
  }

  private acquirePartition(partition: string): LoginProfile {
    if (this.deleting.has(partition) || this.blockedDeletes.has(partition)) throw new Error(msg('error.cleanupFirst'));
    let profile = this.profiles.get(partition);
    if (!profile) {
      const ses = session.fromPartition(partition);
      profile = { session: ses, leases: 0, ready: Promise.resolve(), readyStatus: 'pending', changed: () => {},
        restorePending: true, mergeRequired: false, applyingStored: false, revision: 0, persistedRevision: 0, forceDirty: false,
        changes: new Map(), ignoredRestoreChanges: new Map() };
      const current = profile;
      current.changed = (_event, cookie, _cause, removed) => {
        const restoreKey = restoreEventIdentity(cookie, removed), ignored = current.ignoredRestoreChanges.get(restoreKey) ?? 0;
        if (ignored > 0) {
          if (ignored === 1) current.ignoredRestoreChanges.delete(restoreKey);
          else current.ignoredRestoreChanges.set(restoreKey, ignored - 1);
          return;
        }
        if (current.applyingStored || !cookie.session) return;
        if (current.restorePending || current.mergeRequired) {
          if (this.recordChange(current, cookie, removed) && current.mergeRequired) this.scheduleSave(partition, current);
          return;
        }
        current.revision++;
        this.scheduleSave(partition, current);
      };
      this.profiles.set(partition, current);
      this.prepare(partition, current);
    } else if (profile.leases === 0 && ((profile.restorePending && profile.readyStatus === 'failed') || profile.mergeRequired || this.hasPendingChanges(profile))) {
      if (profile.mergeRequired) profile.restorePending = true;
      this.prepare(partition, profile);
    }
    return this.lease(partition, profile);
  }

  retain(partition: string): LoginProfile {
    const profile = this.profiles.get(partition);
    if (!/^persist:naruto-(br|cn)-[1-9]\d*$/.test(partition) || this.deleting.has(partition) || this.blockedDeletes.has(partition) || !profile || profile.leases === 0) throw new Error('profile-not-active');
    return this.lease(partition, profile);
  }

  async clearLoginSession(region: Region, slot: number, clearCache?: () => Promise<void>) {
    return this.clearPartition(region, slot, true, () => {}, clearCache);
  }

  async clearProfile(region: Region, slot: number, onStage: (stage: string) => void = () => {}) {
    return this.clearPartition(region, slot, false, onStage);
  }

  private async clearPartition(region: Region, slot: number, loginOnly: boolean, onStage: (stage: string) => void, clearCache?: () => Promise<void>) {
    if ((region !== 'br' && region !== 'cn') || !Number.isSafeInteger(slot) || slot < 1) throw new Error(msg('error.loginSlot'));
    const partition = `persist:naruto-${region}-${slot}`;
    if (this.deleting.has(partition)) throw new Error(msg('error.cleanupWait'));
    const profile = this.profiles.get(partition);
    if ((profile?.leases ?? 0) > 0) throw new Error(msg('error.finishLoginFirst'));

    // Hold the partition before the first await, including the HTTP cache step.
    // A failed deletion must never be unblocked by the narrower session cleanup.
    if (loginOnly && this.blockedDeletes.get(partition) === 'profile') throw new Error(msg('error.cleanupFirst'));
    if (!loginOnly) this.blockedDeletes.set(partition, 'profile');
    this.deleting.add(partition);
    if (profile) {
      this.cancelTimer(profile);
      profile.session.cookies.removeListener('changed', profile.changed);
    }
    let stage = msg('cleanup.website');
    try {
      await this.enqueue(async () => {
        if ((this.profiles.get(partition)?.leases ?? 0) > 0) throw new Error(msg('error.loginBusy'));
        onStage(stage);
        const target = profile?.session ?? session.fromPartition(partition);
        if (loginOnly) {
          await clearCache?.();
          // Validate the shared snapshot before removing any login cookies.
          await this.read();
          this.blockedDeletes.set(partition, 'session');
          await target.clearStorageData({ storages: ['cookies'] });
          await target.cookies.flushStore();
        } else {
          await target.clearStorageData();
          await target.clearCache();
        }
        target.flushStorageData();

        // Drop all in-memory cookie snapshots before attempting the Keychain write.
        // A later queued flush can no longer restore a cleared partition.
        if (profile) {
          this.cancelTimer(profile);
          profile.session.cookies.removeListener('changed', profile.changed);
          profile.changes.clear(); profile.ignoredRestoreChanges.clear();
          profile.restorePending = false; profile.mergeRequired = false; profile.forceDirty = false;
          profile.revision = profile.persistedRevision;
          this.profiles.delete(partition);
        }

        stage = msg('cleanup.snapshots'); onStage(stage);
        const stored = await this.read();
        const next: StoredCookies = { version: 1, partitions: { ...stored.partitions } };
        delete next.partitions[partition];
        const serialized = JSON.stringify(next);
        if (serialized !== this.serialized) await this.transport('write', serialized);
        this.serialized = serialized; this.stored = Promise.resolve(next); this.failedRead = undefined;
        this.failureReported = false;
      });
      this.blockedDeletes.delete(partition);
    } catch (error) {
      const detail = error instanceof Error ? error.message : msg('error.unknown');
      throw new Error(msg('cleanup.failed', { p0: stage, p1: detail }));
    } finally {
      this.deleting.delete(partition);
    }
  }

  private lease(partition: string, current: Profile): LoginProfile {
    current.leases++;
    current.session.cookies.removeListener('changed', current.changed);
    current.session.cookies.on('changed', current.changed);
    let released = false;
    return { partition, session: current.session, ready: current.ready, updateCookies: change => {
      const task = this.enqueue(async () => {
        if (released || this.profiles.get(partition) !== current || this.deleting.has(partition)) throw new Error('profile-not-active');
        this.cancelTimer(current);
        const before = await current.session.cookies.get({ session: true });
        current.session.cookies.removeListener('changed', current.changed);
        let changed: Array<{ cookie: Cookie; removed: boolean }> = [];
        try {
          await change(current.session);
          changed = changedCookies(before, await current.session.cookies.get({ session: true }));
        } finally {
          if (current.leases > 0) current.session.cookies.on('changed', current.changed);
        }
        if (current.restorePending || current.mergeRequired) {
          for (const item of changed) this.recordChange(current, item.cookie, item.removed);
        } else if (changed.some(item => item.cookie.session)) {
          current.revision++;
        }
        if (changed.some(item => item.cookie.session) && !current.restorePending) this.scheduleSave(partition, current);
      });
      return task;
    }, release: () => {
      if (released) return; released = true;
      current.leases = Math.max(0, current.leases - 1);
      if (current.leases === 0) {
        current.session.cookies.removeListener('changed', current.changed);
        if (!current.restorePending) current.forceDirty = true;
        this.cancelTimer(current); this.save(partition, current);
      }
    } };
  }

  private prepare(partition: string, profile: Profile) {
    profile.readyStatus = 'pending';
    this.pendingPreparations++;
    const task = this.enqueue(async () => {
      if (this.deleting.has(partition) || this.blockedDeletes.has(partition)) return;
      if (profile.mergeRequired) {
        await this.persist([[partition, profile]]);
        profile.restorePending = true;
      } else if (this.hasPendingChanges(profile)) await this.persist([[partition, profile]]);
      const stored = await this.read();
      if (this.deleting.has(partition) || this.blockedDeletes.has(partition)) return;
      if (!profile.restorePending) return;
      if (profile.changes.size) {
        profile.restorePending = false;
        profile.mergeRequired = true;
        return;
      }
      profile.applyingStored = true;
      try {
        for (const cookie of stored.partitions[partition] ?? []) {
          if (this.deleting.has(partition) || this.blockedDeletes.has(partition)) return;
          // Keep the website's domain/path/security attributes and session lifetime.
          const url = `${cookie.secure ? 'https' : 'http'}://${(cookie.domain ?? '').replace(/^\./, '')}${cookie.path}`;
          const restoreKey = restoreEventIdentity(cookie, false);
          profile.ignoredRestoreChanges.set(restoreKey, (profile.ignoredRestoreChanges.get(restoreKey) ?? 0) + 1);
          try {
            await profile.session.cookies.set({ url, name: cookie.name, value: cookie.value, path: cookie.path,
              ...(cookie.hostOnly ? {} : { domain: cookie.domain }),
              secure: cookie.secure, httpOnly: cookie.httpOnly, sameSite: cookie.sameSite });
          } catch (error) {
            const ignored = profile.ignoredRestoreChanges.get(restoreKey) ?? 0;
            if (ignored <= 1) profile.ignoredRestoreChanges.delete(restoreKey);
            else profile.ignoredRestoreChanges.set(restoreKey, ignored - 1);
            throw error;
          }
        }
        profile.restorePending = false;
        profile.mergeRequired = false;
        profile.changes.clear();
        profile.persistedRevision = profile.revision; profile.forceDirty = false;
      } finally { profile.applyingStored = false; }
    });
    const preparationFinished = () => {
      this.pendingPreparations = Math.max(0, this.pendingPreparations - 1);
      this.clearFailedRead();
    };
    void task.then(preparationFinished, preparationFinished);
    profile.ready = task.then(() => {
      profile.readyStatus = 'ready'; this.failureReported = false;
    }, error => {
      profile.readyStatus = 'failed'; this.reportFailure(); throw error;
    });
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const task = this.queue.catch(() => {}).then(operation);
    this.queue = task.then(() => undefined, () => undefined);
    return task;
  }

  private recordChange(profile: Profile, cookie: Cookie, removed: boolean): boolean {
    if (!cookie.session) return false;
    profile.revision++;
    profile.changes.set(cookieIdentity(cookie), { revision: profile.revision, cookie: removed ? null : { ...cookie } });
    return true;
  }

  private read(): Promise<StoredCookies> {
    if (!this.stored) {
      this.failedRead = undefined;
      const task = Promise.resolve().then(() => this.transport('read')).then(value => {
        const parsed = JSON.parse(value || '[]');
        if (Array.isArray(parsed) && parsed.length === 0) return { version: 1 as const, partitions: {} };
        if (parsed?.version !== 1 || !parsed.partitions || typeof parsed.partitions !== 'object' || Array.isArray(parsed.partitions) ||
          Object.entries(parsed.partitions).some(([key, cookies]) => !/^persist:naruto-(br|cn)-[1-9]\d*$/.test(key) || !Array.isArray(cookies) || cookies.some(c =>
            !c || c.session !== true || typeof c.name !== 'string' || typeof c.value !== 'string' || typeof c.domain !== 'string' || typeof c.path !== 'string'))) {
          throw new Error(msg('error.loginFormat'));
        }
        const stored = parsed as StoredCookies;
        if (this.serialized === undefined) this.serialized = JSON.stringify(stored);
        return stored;
      });
      this.stored = task;
      void task.catch(() => {
        this.failedRead = task;
        this.clearFailedRead();
      });
    }
    return this.stored;
  }

  private clearFailedRead() {
    if (this.pendingPreparations !== 0 || !this.failedRead) return;
    if (this.stored === this.failedRead) this.stored = undefined;
    this.failedRead = undefined;
  }

  private cancelTimer(profile: Profile) { if (profile.timer) clearTimeout(profile.timer); profile.timer = undefined; }
  private scheduleSave(partition: string, profile: Profile) {
    if (this.deleting.has(partition) || this.blockedDeletes.has(partition)) return;
    this.cancelTimer(profile);
    profile.timer = setTimeout(() => { profile.timer = undefined; this.save(partition, profile); }, 500);
  }
  private save(partition: string, profile: Profile) {
    if (this.deleting.has(partition) || this.blockedDeletes.has(partition)) return;
    const task = this.enqueue(() => this.persist([[partition, profile]]));
    void task.catch(() => this.reportFailure());
  }

  private async persist(entries: Array<[string, Profile]>) {
    entries = entries.filter(([partition, profile]) => !this.deleting.has(partition) && !this.blockedDeletes.has(partition) && this.profiles.get(partition) === profile);
    if (!entries.length) return;
    for (const [, profile] of entries) {
      this.cancelTimer(profile);
      if (profile.restorePending && !profile.changes.size) continue;
      await profile.session.cookies.flushStore();
      profile.session.flushStorageData();
    }

    // One read per save operation, including flush across several partitions.
    const stored = await this.read();
    const next: StoredCookies = { version: 1, partitions: { ...stored.partitions } };
    const snapshots: Array<{ profile: Profile; changes: Map<string, CookieChange>; revision: number }> = [];
    for (const [partition, profile] of entries) {
      if (profile.restorePending) {
        if (!profile.changes.size) continue;
        profile.restorePending = false;
        profile.mergeRequired = true;
      }
      const cookies = await profile.session.cookies.get({ session: true });
      const changes = new Map(profile.changes);
      const revision = profile.revision;
      next.partitions[partition] = profile.mergeRequired
        ? mergeCookieChanges(stored.partitions[partition] ?? [], changes)
        : cookies;
      snapshots.push({ profile, changes, revision });
    }

    const serialized = JSON.stringify(next);
    if (serialized !== this.serialized) {
      for (const snapshot of snapshots) snapshot.profile.forceDirty = true;
      await this.transport('write', serialized);
      this.serialized = serialized;
      this.stored = Promise.resolve(next);
      this.failedRead = undefined;
    }
    for (const snapshot of snapshots) {
      for (const [identity, change] of snapshot.changes) {
        if (snapshot.profile.changes.get(identity)?.revision === change.revision) snapshot.profile.changes.delete(identity);
      }
      if (snapshot.profile.revision === snapshot.revision) {
        snapshot.profile.persistedRevision = snapshot.revision;
        snapshot.profile.forceDirty = false;
      }
    }
    this.failureReported = false;
  }

  private reportFailure() {
    if (this.failureReported) return;
    this.failureReported = true; this.report();
  }

  async flush() {
    const entries = Array.from(this.profiles.entries()).filter(([partition]) => !this.deleting.has(partition) && !this.blockedDeletes.has(partition));
    for (const [, profile] of entries) this.cancelTimer(profile);
    if (!entries.length) return this.queue;
    const task = this.enqueue(async () => {
      await this.persist(entries);
      const current = () => entries.filter(([partition, profile]) => this.profiles.get(partition) === profile && !this.deleting.has(partition) && !this.blockedDeletes.has(partition));
      if (current().some(([, profile]) => this.hasPendingChanges(profile))) await this.persist(entries);
      if (current().some(([, profile]) => this.hasPendingChanges(profile))) throw new Error(msg('error.cookiesUnsaved'));
    });
    try { await task; } catch (error) { this.reportFailure(); throw error; }
  }

  private hasPendingChanges(profile: Profile) {
    return profile.forceDirty || profile.revision !== profile.persistedRevision || (profile.mergeRequired && profile.changes.size > 0);
  }
}

async function diskPartitions(userData: string): Promise<string[]> {
  try {
    const entries = await fs.promises.readdir(path.join(userData, 'Partitions'), { withFileTypes: true });
    return entries.filter(entry => entry.isDirectory() && /^naruto-(br|cn)-[1-9]\d*$/.test(entry.name))
      .map(entry => 'persist:' + entry.name);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

// Neither source may block host.poll. A successful empty scan is distinct
// from an inconclusive one, even when there is no previously known slot.
export class LoginSlotDiscovery {
  private status: 'idle' | 'pending' | 'ready' | 'failed' = 'idle';
  private slots: string[] = [];
  private running?: Promise<void>;

  constructor(private sessions: LoginSessions, private userData: string) {}

  get runtime() {
    return { slotDiscovery: this.status, slots: this.slots };
  }

  refresh(): Promise<void> {
    if (this.running) return this.running;
    this.status = 'pending';
    // Settle both reads before allowing a retry so a late authorization
    // cannot complete over a newer scan or spawn a second Keychain dialog.
    this.running = Promise.allSettled([this.sessions.listStoredPartitions(), diskPartitions(this.userData)])
      .then(([stored, disk]) => {
        if (stored.status === 'fulfilled' && disk.status === 'fulfilled') {
          this.slots = [...new Set([...stored.value, ...disk.value])];
          this.status = 'ready';
        } else {
          this.status = 'failed';
        }
        this.running = undefined;
      });
    return this.running;
  }
}
