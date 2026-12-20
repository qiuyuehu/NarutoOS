import type { LoginSessions } from '../../main/login-sessions';
import { session } from 'electron';
import fs from 'fs';
import path from 'path';

import { isObject } from '../../shared/contracts/common';
import { isGameCacheJob, isCacheRequestId, type GameCacheJob, type GameCacheResult } from '../../shared/contracts/host';

export { isGameCacheJob };
export type { GameCacheJob, GameCacheResult };

export async function runGameCacheJob(job: GameCacheJob, sessions?: LoginSessions): Promise<GameCacheResult> {
  let receipt: { loginSessionCleared?: true } = {};
  let failureStage: 'clear' | 'session' | 'size' = job.action === 'clear' ? 'clear' : 'size';
  try {
    const partition = `persist:naruto-${job.region}-${job.slot}`;
    const gameSession = session.fromPartition(partition);
    if (job.action === 'clear') {
      if (job.clearLoginSession) {
        if (!sessions) return { requestId: job.requestId, ok: false, failureStage };
        await sessions.clearLoginSession(job.region, job.slot, async () => {
          await gameSession.clearCache();
          failureStage = 'session';
        });
        receipt = { loginSessionCleared: true };
      } else await gameSession.clearCache();
    }
    failureStage = 'size';
    const bytes = await gameSession.getCacheSize();
    if (!Number.isSafeInteger(bytes) || bytes < 0) return { ...receipt, requestId: job.requestId, ok: false, failureStage };
    return { ...receipt, requestId: job.requestId, ok: true, bytes };
  } catch {
    return { ...receipt, requestId: job.requestId, ok: false, failureStage };
  }
}

type DispatcherOptions = {
  sessions?: LoginSessions;
  root: string;
  fixture: boolean;
  isProfileBusy?: (profileId: string) => boolean;
  isClosing?: () => boolean;
};

export class GameCacheJobDispatcher {
  private readonly results = new Map<string, GameCacheResult>();
  private readonly active = new Set<Promise<void>>();
  get idle() { return Promise.all(this.active); }
  private readonly running = new Map<string, GameCacheJob>();

  constructor(private readonly options: DispatcherOptions) {}

  get hasWork(): boolean { return this.running.size > 0 || this.results.size > 0; }
  get cacheResults(): GameCacheResult[] { return Array.from(this.results.values()); }
  get cacheActiveClears(): string[] {
    return Array.from(this.running.values()).filter(job => job.action === 'clear').map(job => job.profileId);
  }

  dispatch(inputs: unknown[]) {
    for (const input of inputs) {
      if (!isGameCacheJob(input)) {
        if (isObject(input) && isCacheRequestId(input.requestId)) {
          this.results.set(input.requestId, { requestId: input.requestId, ok: false, failureStage: input.action === 'clear' ? 'clear' : 'size' });
        }
        continue;
      }
      if (this.results.has(input.requestId) || this.running.has(input.requestId) ||
          Array.from(this.running.values()).some(job => job.profileId === input.profileId)) continue;
      if (input.action === 'clear' && this.options.isProfileBusy?.(input.profileId)) {
        this.results.set(input.requestId, { requestId: input.requestId, ok: false, failureStage: 'clear' });
        continue;
      }
      this.running.set(input.requestId, input);
      const task = this.execute(input).then(result => { this.results.set(input.requestId, result); })
        .catch(() => { this.results.set(input.requestId, { requestId: input.requestId, ok: false, failureStage: input.action === 'clear' ? 'clear' : 'size' }); })
        .finally(() => { this.running.delete(input.requestId); this.active.delete(task); });
      this.active.add(task);
    }
  }

  acknowledge(sentResults: GameCacheResult[], pendingRequestIds: ReadonlySet<string>) {
    for (const result of sentResults) if (!pendingRequestIds.has(result.requestId)) this.results.delete(result.requestId);
  }

  private async execute(job: GameCacheJob): Promise<GameCacheResult> {
    try {
      if (this.options.fixture) {
        const delayMarker = path.join(this.options.root, 'fixture-cache-delay');
        while (fs.existsSync(delayMarker) && !this.options.isClosing?.()) await new Promise(resolve => setTimeout(resolve, 50));
        const targetMarker = path.join(this.options.root, `fixture-cache-fail-${job.requestId}`);
        const nextMarker = path.join(this.options.root, 'fixture-cache-fail-next');
        if (fs.existsSync(targetMarker)) {
          fs.unlinkSync(targetMarker);
          return { requestId: job.requestId, ok: false, failureStage: job.action === 'clear' ? 'clear' : 'size' };
        }
        if (fs.existsSync(nextMarker)) {
          fs.unlinkSync(nextMarker);
          return { requestId: job.requestId, ok: false, failureStage: job.action === 'clear' ? 'clear' : 'size' };
        }
      }
      return await runGameCacheJob(job, this.options.sessions);
    } catch {
      return { requestId: job.requestId, ok: false, failureStage: job.action === 'clear' ? 'clear' : 'size' };
    }
  }
}
