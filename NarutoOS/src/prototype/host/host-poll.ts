import { app, BrowserWindow } from 'electron';
import path from 'path';
import { spawn } from 'child_process';
import crypto from 'crypto';
import { messageCode, msg } from '../../shared/i18n';
import type { Preferences } from '../../shared/model';
import type { HostRuntime, Profile } from '../../shared/contracts/host';
import type { LoginSessions, LoginSlotDiscovery } from '../../main/login-sessions';
import { mayStartCore } from '../core-transport.cjs';
import { GameCacheJobDispatcher } from './cache-manager';
import type { core } from './client';
import { logPollFailure } from './host-events';
import type { createHostStorage } from './host-storage';
import type { createShutdown } from './shutdown';
import type { TaskQueue } from './task-queue';
import { coalescePoll } from './poll-scheduler';

type PollServices = {
  root: string; core: typeof core; hostEvent: (kind: string, detail: Record<string, unknown>) => void;
};

export function startCacheOnly({ root, core, hostEvent, sessions }: PollServices & { sessions: LoginSessions }) {
  const instance = crypto.randomBytes(16).toString('hex');
  let quitting = false;
  app.on('before-quit', event => {
    if (cacheJobs.cacheActiveClears.length) {
      event.preventDefault();
      if (quitting) return;
      void cacheJobs.idle.then(() => app.quit());
    }
    quitting = true;
  });
  const cacheJobs = new GameCacheJobDispatcher({ root, sessions, fixture: process.env.NARUTO_C_FIXTURE === '1', isClosing: () => quitting });
  hostEvent('cache-only-start', { windowCount: BrowserWindow.getAllWindows().length });
  const poll = async () => {
    try {
      const sentResults = cacheJobs.cacheResults;
      const response = await core('host.poll', {
        pid: process.pid, instance, windowShown: false, cacheOnly: true,
        runtime: { cacheOnly: true, windowCount: BrowserWindow.getAllWindows().length },
        tasks: [], cacheResults: sentResults, cacheActiveClears: cacheJobs.cacheActiveClears,
      });
      cacheJobs.acknowledge(sentResults, new Set(response.cacheJobs.map(job => job.requestId)));
      if (response.openGameHost) { if (!cacheJobs.hasWork) app.quit(); return; }
      if (!quitting) cacheJobs.dispatch(response.cacheJobs);
    } catch { if (!cacheJobs.cacheActiveClears.length) app.quit(); }
    finally { if (!quitting) setTimeout(poll, 500); }
  };
  void poll();
}

type GameServices = PollServices & {
  project: string; instance: string; win: Electron.BrowserWindow; profiles: Profile[];
  taskQueue: TaskQueue; storage: ReturnType<typeof createHostStorage>; hostShutdown: ReturnType<typeof createShutdown>;
  slotDiscovery: LoginSlotDiscovery; runtime: () => HostRuntime;
  applyPreferences: (value: Preferences) => void; registered: () => void;
  runtimeChanged: () => void; persist: () => void; paint: () => void;
  clearNotice: (scope: string) => void; report: (message: string, kind: 'error', scope: string) => void;
};

const registeredSlots = (items: Profile[]) => new Set(items.map(item => 'persist:naruto-' + item.id));

export function createHostPolling(services: GameServices) {
  const { root, project, instance, win, core, taskQueue, storage, hostShutdown, slotDiscovery,
    runtimeChanged, persist, clearNotice, paint, hostEvent, report } = services;
  const { cacheJobs } = storage;
  let knownSlots = registeredSlots(services.profiles);
  let interval: ReturnType<typeof setInterval> | undefined;
  let registered = false;
  let failures = 0;
  const poll = coalescePoll(pollOnce);

  async function pollOnce() {
    const stopping = hostShutdown.stopping;
    let phase = 'prepare', connected = false;
    try {
      if (!stopping) { runtimeChanged(); persist(); }
      phase = 'rpc';
      const cacheResults = cacheJobs.cacheResults;
      const tasks = taskQueue.taskReports;
      const runtime = stopping ? undefined : services.runtime();
      if (runtime) runtime.slots = runtime.slots.filter(name => !knownSlots.has(name));
      const response = await core('host.poll', {
        pid: process.pid, instance, stopping, windowShown: win.isVisible(), runtime, tasks,
        deletionResults: storage.deletionResults, cacheResults, cacheActiveClears: cacheJobs.cacheActiveClears,
      });
      connected = true;
      phase = 'apply';
      failures = 0;
      // An older Core may omit cacheJobs. Only an explicit list acknowledges results.
      if (response.cacheJobs) cacheJobs.acknowledge(cacheResults, new Set(response.cacheJobs.map(job => job.requestId)));
      taskQueue.dropAcknowledged(tasks, response.taskAcks, instance);
      if (stopping || hostShutdown.stopping) return;
      if (response.discoverSlots) void slotDiscovery.refresh();
      clearNotice('connection');
      if (storage.applyDeletions(response)) {
        void hostShutdown.shutdown();
        return;
      }
      services.applyPreferences(response.preferences);
      knownSlots = registeredSlots(response.profiles);
      taskQueue.updateProfiles(response.profiles);
      if (response.tasks.length) {
        if (win.isMinimized()) win.restore();
        win.show();
        hostEvent('tasks-received', { ids: response.tasks.map(task => task.profileId) });
      }
      taskQueue.registerTasks(response.tasks);
      storage.dispatch(response);
      // Only the next poll can report tasks registered in a visible window.
      persist();
      void taskQueue.executeNext();
      paint();
    } catch (error) {
      failures++;
      const message = error instanceof Error ? error.message : String(error);
      logPollFailure(root, failures, phase, message, error);
      const code = messageCode(message);
      if (!hostShutdown.stopping && (code === 'host-identity' || code === 'error.staleHost')) {
        // Another host instance owns the core; retrying can never succeed here.
        report(msg('ui.this_window_lost_control_of_the_game'),'error','connection');
        setTimeout(() => { if (!hostShutdown.stopping && failures) app.exit(0); }, 1200);
        return;
      }
      if (code === 'host-window-not-ready') {
        if (!win.isVisible()) win.show();
        return;
      }
      if (code === 'ui.message_too_large' || code === 'ui.invalid_response') {
        if (!hostShutdown.stopping) report(message, 'error', 'connection');
        return;
      }
      if (!hostShutdown.stopping && !registered && failures >= 10 && !/ECONNREFUSED|ENOENT/.test(message) && !['error.coreTimeout','error.coreClosed','error.coreDisconnected'].includes(code)) {
        // A window that cannot register must not sit there blank forever.
        setTimeout(() => { if (!hostShutdown.stopping && !registered && failures >= 10) app.exit(0); }, 600);
        return;
      }
      if (!hostShutdown.stopping && failures >= 2) {
        const notice = registered ? msg('ui.reconnecting_existing_games_can_keep_running') : msg('ui.game_window_connecting');
        report(notice, 'error', 'connection');
      }
      if ((failures === 3 || failures % 20 === 0) && mayStartCore(error)) {
        spawn(path.join(project, 'dist/prototype/native/core'), [], { env: process.env, detached: true, stdio: 'ignore' }).unref();
      }
    } finally {
      // An unsuccessful first poll leaves Core without an instance to acknowledge.
      if (connected && interval !== undefined && !registered) {
        registered = true;
        services.registered();
      }
    }
  }

  return {
    poll,
    start() {
      interval = setInterval(() => void poll(), 500);
      return poll();
    },
    async stop() {
      clearInterval(interval);
      // Flush the last changes even when shutdown began during another RPC.
      await poll();
      await poll.stop();
    },
  };
}
