import { app, session } from 'electron';
import fs from 'fs';
import path from 'path';
import type { GameSessions } from '../../main/game';
import { msg } from '../../shared/i18n';
import { keychainTransport } from '../../main/credentials';
import { LoginSessions } from '../../main/login-sessions';
import type { Deletion, DeletionResult, GameReply } from '../../shared/contracts/host';
import { GameCacheJobDispatcher } from './cache-manager';
import type { TaskQueue } from './task-queue';

export function createHostSessions(root: string, project: string, onFailure: () => void) {
  const service = `cn.youye.naruto-os.test.sessions.native-core.${path.basename(root)}`;
  const transport = keychainTransport(path.join(project, 'dist/native/keychain'), service);
  return new LoginSessions((action, value) => {
    if (process.env.NARUTO_C_FIXTURE === '1' && action === 'write' && fs.existsSync(path.join(root, 'fixture-fail-session-write'))) {
      return Promise.reject(new Error(msg('ui.synthetic_save_failure')));
    }
    return transport(action, value);
  }, onFailure);
}

type Services = {
  root: string; fixture: boolean; games: GameSessions; taskQueue: TaskQueue; sessions: LoginSessions;
  isClosing: () => boolean; poll: () => Promise<void>;
};

export function createHostStorage({ root, fixture, games, taskQueue, sessions, isClosing, poll }: Services) {
  const deletionResults: DeletionResult[] = [];
  let deletion: Promise<void> | undefined;
  let cacheDeletions: Deletion[] = [];
  const cacheJobs = new GameCacheJobDispatcher({
    root, fixture, isClosing, sessions,
    isProfileBusy: id => cacheDeletions.some(item => item.id === id) || profileBusy(id),
  });
  function profileBusy(profileId: string) {
    return Array.from(taskQueue.tasks.values()).some(task =>
      task.profileId === profileId && !['closed', 'cancelled', 'failed'].includes(task.status)) ||
      games.tabs.some(tab => tab.profileId === profileId) || taskQueue.active?.profileId === profileId;
  }

  async function deleteProfile(profile: Deletion) {
    const result = { id: profile.id, requestId: profile.deleteRequest, ok: false };
    try {
      if (!profileBusy(profile.id)) {
        await sessions.clearProfile(profile.region, profile.slot);
        result.ok = true;
      }
    } catch { /* Core keeps the profile available for a cleanup retry. */ }
    deletionResults.push(result);
  }

  function applyDeletions(response: GameReply) {
    // Keychain authorisation may outlast the watchdog. Serialize deletions
    // without tying up the heartbeat or its final acknowledgement.
    if (!deletion) {
      const next = response.deletions?.find(profile =>
        !deletionResults.some(result => result.id === profile.id && result.requestId === profile.deleteRequest));
      if (next) deletion = deleteProfile(next).finally(() => {
        deletion = undefined;
        void poll();
      });
    }
    const finished = response.deletions?.length === 0 && deletionResults.length > 0 && !response.tasks.length &&
      !response.cacheJobs?.length && !cacheJobs.hasWork && !games.tabs.length && !taskQueue.active && !taskQueue.hasQueuedTasks;
    if (finished) return true;
    // Only the committed profile list can retire a deletion result.
    for (let i = deletionResults.length - 1; i >= 0; i--) {
      const result = deletionResults[i];
      if (!response.profiles.some(p => p.id === result.id && p.deleteRequest === result.requestId)) deletionResults.splice(i, 1);
    }
    return false;
  }

  return {
    cacheJobs, applyDeletions,
    get deletionResults() { return deletionResults.slice(); },
    get idle() { return Promise.all([deletion, cacheJobs.idle]); },
    dispatch(response: GameReply) {
      cacheDeletions = response.deletions ?? [];
      cacheJobs.dispatch(response.cacheJobs ?? []);
    },
  };
}

export async function clearLocalizationCacheOnce(root: string, project: string, localizationEnabled: boolean,
  hostEvent: (kind: string, detail: Record<string, unknown>) => void) {
  // A config fetched before this localization pack was installed stays in the
  // game's disk cache, where the Fetch override cannot see it. Clear each game
  // partition's HTTP cache once per app build so those configs are fetched again
  // through the localization bridge.
  if (!localizationEnabled) return;
  try {
    let build = app.getVersion();
    try { build = app.getVersion() + '-' + String(JSON.parse(fs.readFileSync(path.join(project, 'build-info.json'), 'utf8')).buildID || ''); } catch {}
    const key = build.replace(/[^a-zA-Z0-9_.-]/g, '_');
    const marker = path.join(root, 'host', 'localization', 'cache-cleared-' + key);
    if (fs.existsSync(marker)) return;
    const dir = path.join(root, 'host', 'Partitions');
    const names = fs.existsSync(dir)
      ? fs.readdirSync(dir, { withFileTypes: true }).filter(entry => entry.isDirectory() && /^naruto-(br|cn)-[1-9]\d*$/.test(entry.name)).map(entry => entry.name)
      : [];
    for (const name of names) await session.fromPartition('persist:' + name).clearCache();
    fs.mkdirSync(path.dirname(marker), { recursive: true, mode: 0o700 });
    fs.writeFileSync(marker, JSON.stringify({ key, partitions: names.length, at: new Date().toISOString() }), { mode: 0o600 });
    hostEvent('localization-cache-cleared', { partitions: names.length });
  } catch (error) { hostEvent('localization-cache-clear-failed', { error: String(error) }); }
}
