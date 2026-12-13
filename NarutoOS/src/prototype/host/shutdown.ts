import { createExitGuard, type ExitState } from './exit-guard';

import type { HandoffPhase as UpdateHandoffState } from './client';

interface ShutdownActions {
  confirmExit: () => Promise<boolean> | undefined;
  poll: () => void;
  stopPolling: () => void | Promise<void>;
  prepareExit: () => Promise<void>;
  saveSessions: () => Promise<void>;
  acknowledgeExit: () => Promise<unknown>;
  exit: () => void;
  paint: () => void;
  showSaveFailure: () => void;
  sendUpdateHandoff: (state: UpdateHandoffState) => Promise<unknown>;
}

export function createShutdown(actions: ShutdownActions) {
  let state: ExitState = 'running';
  let exitAttempt: Promise<void> | undefined;
  let exitPrepared = false;
  let updateHandoffRequested = false;
  let handoffReport = Promise.resolve();
  const exitGuard = createExitGuard(actions.exit);

  function transition(next: Exclude<ExitState, 'closed'>) {
    state = next;
    // Tell Core immediately when it must withhold or resume work. Keep the
    // periodic heartbeat running through the dialog, saving and any retries.
    actions.poll();
  }

  function reportUpdateHandoff(phase: UpdateHandoffState) {
    // Each RPC uses a separate socket. Keep a late progress report from
    // overwriting a cancellation or a save failure.
    handoffReport = handoffReport.then(async () => {
      try { await actions.sendUpdateHandoff(phase); } catch { /* The centre aborts on timeout. */ }
    });
    return handoffReport;
  }

  function endUpdateHandoff(phase: 'cancelled' | 'save-failed') {
    if (updateHandoffRequested) {
      void reportUpdateHandoff(phase).then(() => { updateHandoffRequested = false; });
    }
  }

  function requestUpdateHandoff() {
    if (updateHandoffRequested || state === 'closed') return;
    updateHandoffRequested = true;
    void reportUpdateHandoff(state === 'saving' ? 'saving' : 'confirming');
    void shutdown();
  }

  function shutdown(): Promise<void> {
    if (state === 'closed') return Promise.resolve();
    if (exitAttempt) return exitAttempt;
    exitAttempt = performShutdown().finally(() => { exitAttempt = undefined; });
    return exitAttempt;
  }

  async function performShutdown() {
    const firstAttempt = state === 'running';
    if (firstAttempt) {
      transition('confirming');
      let confirmed = false;
      try {
        const confirmation = actions.confirmExit();
        confirmed = !confirmation || await confirmation;
      } catch { /* A failed dialog must leave the games open. */ }
      if (!confirmed) {
        transition('running');
        actions.paint();
        endUpdateHandoff('cancelled');
        return;
      }
    }

    transition('saving');
    actions.paint();
    if (updateHandoffRequested) void reportUpdateHandoff('saving');
    exitGuard.arm(() => state);
    try {
      if (!exitPrepared) {
        await actions.prepareExit();
        exitPrepared = true;
      }
      await actions.saveSessions();
    } catch {
      exitGuard.clear();
      transition('save-failed');
      actions.showSaveFailure();
      endUpdateHandoff('save-failed');
      return;
    }
    exitGuard.clear();
    await handoffReport;
    // Drain polls before host.closed retires this instance. That single ACK
    // also records a successful update handoff in Core.
    await actions.stopPolling();
    try { await actions.acknowledgeExit(); } catch { /* A dead host is reconciled on the next connection. */ }
    state = 'closed';
    actions.exit();
  }

  return {
    shutdown,
    requestUpdateHandoff,
    get state() { return state; },
    get stopping() { return state !== 'running'; },
  };
}
