import fs from 'fs';
import path from 'path';
import { msg } from '../../shared/i18n';
import type { SavedTab } from '../../shared/model';
import { newTab } from '../../main/config';
import type { GameSessions, GameTab } from '../../main/game';
import type { LoginSessions } from '../../main/login-sessions';
import type { Navigation } from '../../main/navigation';
import type { WebLogin } from '../../main/web-login';
import type { core } from './client';

import { isTaskAck, type TaskReport, type PendingTask, type Profile } from '../../shared/contracts/host';

export type Task = Omit<PendingTask, 'status'> & {
  status: TaskReport['status']; tabId?: string; ownerOperationId?: string; recoveryOriginalId?: string;
};

function isTerminal(status: Task['status']) {
  return status === 'closed' || status === 'cancelled';
}

function matchesReport(report: TaskReport, other: TaskReport) {
  return report.operationId === other.operationId && report.profileId === other.profileId &&
    report.generation === other.generation && report.status === other.status;
}

type Dependencies = {
  games: GameSessions;
  navigation: Navigation;
  login: WebLogin;
  loginPages: ReadonlyMap<string, WebLogin>;
  openInitialLogin: (task: Task, saved: SavedTab, onWaiting: () => void) => Promise<void>;
  sessions: LoginSessions;
  project: string;
  packaged: boolean;
  fixture: boolean;
  fixtureEntry?: string;
  core: typeof core;
  isShuttingDown: () => boolean;
  focusExisting: (tabId: string) => void;
  hostEvent: (kind: string, detail: Record<string, unknown>) => void;
  report: (message: string, kind?: 'info' | 'error', scope?: string) => void;
  clearNotice: (scope?: string) => void;
  paint: () => void;
  persist: () => void;
  poll: () => Promise<void>;
  shutdown: () => Promise<void>;
};

export function sameAttempt(a: Task, b: Task) {
  return a.profileId === b.profileId && a.generation === b.generation && (a.ownerOperationId ?? a.operationId) === (b.ownerOperationId ?? b.operationId);
}

// Owns task attempts and aliases. GameSessions owns tabs, and LoginSessions
// owns profile leases and storage. Core still supplies tasks via host.poll.
export class TaskQueue {
  readonly tasks = new Map<string, Task>();
  private readonly closing = new Set<Task>();
  private readonly queue: Task[] = [];
  private readonly recoveryQueue: string[] = [];
  private executing?: Task;
  private executingRecovery = false;
  private recoveryAwait = false;
  private executionIdle?: Promise<void>;
  private everHadTask = false;

  constructor(private readonly deps: Dependencies) { }

  get active() { return this.executing; }
  get idle() { return this.executionIdle; }
  get hasQueuedTasks() { return this.queue.some(task => task.status === 'queued'); }
  isRecoveryQueued(tabId: string) { return this.recoveryQueue.includes(tabId); }

  get taskReports(): readonly TaskReport[] {
    const reports: TaskReport[] = [];
    for (const task of this.tasks.values()) {
      if (this.closing.has(task)) continue;
      const { operationId, profileId, generation, status, batchId } = task;
      reports.push(Object.freeze({ operationId, profileId, generation, status, ...(batchId && { batchId }) }));
    }
    return Object.freeze(reports);
  }

  dropAcknowledged(sent: readonly TaskReport[], acknowledgements: unknown, instance: string) {
    // A missing receipt (including a legacy Core reply) leaves the task for the next poll.
    if (!instance || !Array.isArray(acknowledgements) || !acknowledgements.length) return;
    const reported = new Map(sent.filter(task => isTerminal(task.status)).map(task => [task.operationId, task]));
    for (const ack of acknowledgements) {
      if (!isTaskAck(ack) || ack.instance !== instance) continue;
      const report = reported.get(ack.operationId);
      const current = this.tasks.get(ack.operationId);
      if (report && current && matchesReport(report, ack) && matchesReport(report, current)) {
        this.tasks.delete(report.operationId);
      }
    }
  }

  updateProfiles(profiles?: Profile[]) {
    for (const task of this.tasks.values()) {
      const current = profiles?.find(profile => profile.id === task.profileId && profile.generation === task.generation);
      if (current) task.profile = current;
    }
  }

  registerTasks(incomingTasks: PendingTask[]) {
    const { hostEvent } = this.deps;
    for (const incoming of incomingTasks) {
      if (this.tasks.has(incoming.operationId)) continue;
      const peers = Array.from(this.tasks.values()).filter(task =>
        task.profileId === incoming.profileId && task.generation === incoming.generation);
      // Leave this operation pending in Core until the previous page has either
      // closed or recovered. The next poll will deliver it again.
      if (peers.some(task => this.closing.has(task))) continue;
      const existing = peers.find(task => !isTerminal(task.status) && task.status !== 'failed') ??
        peers.find(task => task.status === 'failed' && this.deps.games.tabs.some(tab =>
          tab.id === task.tabId && !['failed', 'crashed'].includes(tab.state)));
      const { profileId, generation, operationId, profile, batchId } = incoming;
      const task: Task = {
        profileId, generation, operationId, profile, batchId,
        ownerOperationId: existing?.ownerOperationId ?? existing?.operationId ?? incoming.operationId,
        recoveryOriginalId: existing?.recoveryOriginalId,
        status: existing?.status ?? 'queued',
        ...(existing?.tabId ? { tabId: existing.tabId } : {}),
      };
      hostEvent('task-registered', { operationId: task.operationId, profileId: task.profileId, tabId: task.tabId ?? null, existing: !!existing });
      this.tasks.set(task.operationId, task);
      this.everHadTask = true;
      if (!existing) this.queue.push(task);
      else if (existing.tabId) this.deps.focusExisting(existing.tabId);
    }
  }

  cancelAll() {
    // Only a committed exit takes ownership from in-flight single-page closes.
    // An open confirmation dialog can still be dismissed.
    this.closing.clear();
    for (const task of this.tasks.values()) {
      if (!isTerminal(task.status)) task.status = 'cancelled';
    }
    this.queue.length = 0;
    this.recoveryQueue.length = 0;
  }

  resumeAfterRecovery(owner = this.executing) {
    if (this.executing === owner && this.executingRecovery && !this.recoveryAwait) {
      this.executing = undefined;
      this.executingRecovery = false;
      void this.executeNext();
    }
  }

  private restoreRecoveryPage(task: Task) {
    const { games, login } = this.deps;
    if (!task.recoveryOriginalId || login?.busy || login?.operation || (this.executingRecovery && this.recoveryAwait)) return;
    if (!games.tabs.some(tab => tab.id === task.tabId) && games.tabs.some(tab => tab.id === task.recoveryOriginalId)) task.tabId = task.recoveryOriginalId;
    task.recoveryOriginalId = undefined;
  }

  updateFromPages() {
    const { games, login } = this.deps;
    const { clearNotice } = this.deps;
    if (this.executing && this.executingRecovery && !this.recoveryAwait && !login?.busy) {
      for (const task of this.tasks.values()) if (sameAttempt(task, this.executing)) this.restoreRecoveryPage(task);
      this.executing = undefined;
      this.executingRecovery = false;
      void Promise.resolve().then(() => this.executeNext());
    }
    const operation = login?.operation;
    if (!operation && !this.recoveryQueue.length && !this.executingRecovery) clearNotice('recovery');
    for (const task of this.tasks.values()) {
      if (isTerminal(task.status)) continue;
      this.restoreRecoveryPage(task);
      const initial = task.tabId && this.deps.loginPages.get(task.tabId)?.operation;
      if (initial && !games.tabs.some(tab => tab.id === task.tabId)) {
        task.status = initial.restoring ? 'loading' : 'login-required';
        continue;
      }
      if (operation && operation.profileId === task.profileId && this.executing && sameAttempt(task, this.executing)) {
        task.tabId = operation.tabId;
        task.status = operation.stage === 'login' ? (operation.restoring ? 'loading' : 'login-required') : operation.stage === 'loading' ? 'loading' : 'ready';
        continue;
      }
      const tab = games.tabs.find(t => t.id === task.tabId);
      if (tab?.state === 'ready') clearNotice(JSON.stringify(['startup', task.profileId, task.generation, task.ownerOperationId ?? task.operationId, tab.id]));
      if (tab) {
        task.tabId = tab.id;
        task.status = tab.state === 'ready' ? 'ready' : ['failed', 'crashed'].includes(tab.state) ? 'failed' : 'loading';
      }
    }
  }

  enqueueRecovery(tab: GameTab) {
    const { login } = this.deps;
    const { report, paint } = this.deps;
    if (tab.recoveryStage || login.operation?.originalId === tab.id || this.recoveryQueue.includes(tab.id)) return;
    this.recoveryQueue.push(tab.id);
    report(msg('ui.re_entry_queued'), 'info', 'recovery');
    void this.executeNext();
    paint();
  }

  executeNext(): Promise<void> {
    if (this.executing || this.deps.isShuttingDown()) return Promise.resolve();
    const work = this.runNext();
    this.executionIdle = work;
    void work.finally(() => {
      if (this.executionIdle === work) this.executionIdle = undefined;
    });
    return work;
  }

  private async runNext() {
    const { games, login, navigation } = this.deps;
    const { core, report, paint, persist, hostEvent, fixture, fixtureEntry, openInitialLogin, sessions, project, packaged } = this.deps;
    if (this.executing || this.deps.isShuttingDown()) return;
    if (this.recoveryQueue.length) {
      const id = this.recoveryQueue.shift()!;
      const tab = games.tabs.find(t => t.id === id);
      const task = tab && Array.from(this.tasks.values()).find(t => t.tabId === tab.id && !isTerminal(t.status));
      if (!tab || !task || tab.recoveryStage) {
        void this.executeNext();
        return;
      }
      this.executing = task;
      this.executingRecovery = true;
      this.recoveryAwait = true;
      for (const alias of this.tasks.values()) if (sameAttempt(alias, task)) alias.recoveryOriginalId = tab.id;
      try { await login.recover(tab); } catch { report(msg('ui.recovery_incomplete_the_original_tab_was_kept')); }
      this.recoveryAwait = false;
      if (login.operation?.stage !== 'confirming' && this.executing === task) {
        for (const alias of this.tasks.values()) {
          if (sameAttempt(alias, task)) this.restoreRecoveryPage(alias);
        }
        this.executing = undefined;
        this.executingRecovery = false;
        void this.executeNext();
      }
      paint();
      return;
    }
    if (!this.queue.length) return;
    const task = this.queue.shift()!;
    if (task.status !== 'queued') {
      void this.executeNext();
      return;
    }
    this.executing = task;
    this.executingRecovery = false;
    hostEvent('task-run', { operationId: task.operationId, profileId: task.profileId });
    const isCancelled = () => isTerminal(task.status);
    const dispatched = () => {
      if (this.executing !== task || this.executingRecovery || isCancelled()) return;
      for (const alias of this.tasks.values()) {
        if (sameAttempt(alias, task) && !isTerminal(alias.status)) {
          alias.tabId = task.tabId;
          alias.status = task.status;
        }
      }
      this.executing = undefined;
      void this.executeNext();
    };
    let lease: ReturnType<LoginSessions['acquireSlot']> | undefined;
    try {
      // Revalidate against the core immediately before acquiring the slot.
      const snapshot = await core('snapshot');
      if (isCancelled()) return;
      if (!snapshot.profiles.some((p: Profile) => p.id === task.profileId && p.generation === task.generation && !p.deleting)) throw new Error(msg('ui.profile_changed'));
      // An earlier startup may have failed before creating its page. Keep it
      // retryable until a replacement for the same generation is validated.
      for (const old of this.tasks.values()) {
        if (old.status !== 'failed' || old.profileId !== task.profileId || old.generation !== task.generation || sameAttempt(old, task)) continue;
        if (old.tabId && (games.tabs.some(tab => tab.id === old.tabId) || this.deps.loginPages.has(old.tabId))) continue;
        old.status = 'closed';
      }
      // A fresh attempt owns a fresh page; failed pages from previous attempts are retired.
      const stalePages = games.tabs.filter(tab => tab.profileId === task.profileId && ['failed', 'crashed'].includes(tab.state) && tab.id !== login.operation?.originalId && tab.id !== login.operation?.candidateId);
      for (const tab of stalePages) {
        for (const old of this.tasks.values()) if (old.tabId === tab.id && !sameAttempt(old, task)) old.status = 'closed';
        games.close(tab.id, { deferDestroy: true });
      }
      const saved = { ...newTab(task.profile.region), profileId: task.profileId, name: task.profile.name };
      task.tabId = saved.id;
      task.status = 'loading';
      if (task.profile.region === 'br' && (!fixture || fixtureEntry)) {
        await openInitialLogin(task, saved, dispatched);
        const tab = games.tabs.find(t => t.id === task.tabId);
        if (!isTerminal(task.status)) task.status = tab?.state === 'ready' ? 'ready' : tab ? 'loading' : 'failed';
      } else {
        lease = sessions.acquireSlot(task.profile.region, task.profile.slot);
        if (fixture) {
          await lease.ready;
          await lease.session.cookies.set({ url: 'https://fixture.invalid', name: 'proto-synthetic', value: task.profile.region, httpOnly: true });
          if (isCancelled()) return;
          await lease.session.protocol.interceptBufferProtocol('https', (request, callback) => {
            // Fixture mode is strictly offline, including every cross-origin asset.
            if (request.url.endsWith('/fixture.swf')) {
              const bytes = fs.readFileSync(path.join(project, packaged ? 'assets/checks/quality.swf' : 'tests/fixtures/native-core/quality.swf'));
              callback({ mimeType: 'application/x-shockwave-flash', data: bytes });
            } else callback({ mimeType: 'text/html', data: Buffer.from('<!doctype html><title>隔离账号游戏</title><style>body{background:#26382f;color:white;font:22px system-ui}object{display:block}</style><p>原生核心原型 · 合成游戏持续运行</p><output id="ticks">0</output><script>setInterval(()=>document.getElementById("ticks").textContent=String(Number(document.getElementById("ticks").textContent)+1),250)</script><object id="flash" type="application/x-shockwave-flash" data="https://fixture.invalid/fixture.swf" width="400" height="250"><param name="allowscriptaccess" value="always"></object>') });
          });
          if (isCancelled()) return;
        }
        const tab = games.create(saved, fixture ? 'https://fixture.invalid/game' : undefined, lease);
        lease = undefined; // GameSessions now owns release on destruction.
        task.tabId = tab.id;
        navigation.selectGame(tab.id);
        dispatched();
        await games.waitForReady(tab.id, fixture ? 20000 : 30000);
        if (!isTerminal(task.status)) task.status = 'ready';
      }
    } catch (error) {
      if (!isTerminal(task.status)) {
        task.status = 'failed';
        const message = error instanceof Error && error.message === 'game-tab-timeout'
          ? msg('ui.game_page_timed_out_and_is_still')
          : msg('ui.this_account_could_not_start_close_it');
        report(message, 'error', JSON.stringify(['startup', task.profileId, task.generation, task.ownerOperationId ?? task.operationId, task.tabId]));
      }
    } finally {
      lease?.release();
      for (const alias of this.tasks.values()) {
        if (sameAttempt(alias, task) && !isTerminal(alias.status)) {
          alias.status = task.status;
          alias.tabId = task.tabId;
        }
      }
      if (this.executing === task && !this.executingRecovery) this.executing = undefined;
      paint();
      persist();
      void this.executeNext();
    }
  }

  async cancel(task: Task, pageId = task.tabId) {
    if (isTerminal(task.status)) return;
    const { games, login, loginPages } = this.deps;
    const { report, hostEvent, paint, persist, poll, shutdown } = this.deps;
    const owner = this.executing;
    const tab = games.tabs.find(t => t.id === pageId);
    if (tab && login.canCloseOriginal(tab.id)) {
      report(msg('ui.cancel_recovery_before_closing_the_original_game'));
      return;
    }
    for (let i = this.recoveryQueue.length - 1; i >= 0; i--) {
      if (this.recoveryQueue[i] === pageId) this.recoveryQueue.splice(i, 1);
    }
    // Stop pending startup immediately, but withhold the terminal report until
    // login cancellation and page closure have settled for the entire attempt.
    const aliases = Array.from(this.tasks.values()).filter(t => sameAttempt(t, task));
    const previous = aliases.map(t => t.status);
    for (const t of aliases) {
      this.closing.add(t);
      t.status = 'cancelled';
    }
    try {
      const page = pageId && loginPages.get(pageId);
      if (page) await page.cancel();
      if (owner && this.executing === owner && this.executingRecovery && sameAttempt(owner, task) && login.busy) {
        await login.cancel();
        this.resumeAfterRecovery(owner);
      }
      if (this.closing.has(task) && tab && games.tabs.some(t => t.id === tab.id)) {
        hostEvent('task-closed', { operationId: task.operationId, profileId: task.profileId, tabId: tab.id });
        games.close(tab.id, { deferDestroy: true });
        for (const t of aliases) t.status = 'closed';
      }
    } catch (error) {
      // A failed close still owns the profile and can be retried.
      if (this.closing.has(task)) aliases.forEach((t, index) => { t.status = previous[index]; });
      throw error;
    } finally {
      for (const t of aliases) this.closing.delete(t);
    }
    paint();
    persist();
    await poll();
    if (this.everHadTask && !this.executing && !this.hasQueuedTasks && !games.tabs.length && !login.busy && !loginPages.size) {
      void shutdown();
    }
  }

  retry(task: Task) {
    const { games } = this.deps;
    const { fixture, paint } = this.deps;
    if (task.status !== 'failed') return;
    // A replacement may still be awaiting its Core snapshot.
    for (const peer of this.tasks.values()) {
      if (peer.profileId === task.profileId && peer.generation === task.generation &&
          peer.status !== 'failed' && !isTerminal(peer.status)) return;
    }
    const previous = games.tabs.find(t => t.id === task.tabId);
    if (previous) {
      if (!['failed', 'crashed'].includes(previous.state)) return;
      if (previous.region === 'br' && !fixture) this.enqueueRecovery(previous);
      else games.refresh(previous.id);
      paint();
      return;
    }
    task.status = 'queued';
    this.queue.push(task);
    void this.executeNext();
    paint();
  }
}
