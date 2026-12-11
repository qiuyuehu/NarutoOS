import { session } from 'electron';
import fs from 'fs';
import path from 'path';

export type GameCacheJob = {
  requestId: string;
  profileId: string;
  region: 'br' | 'cn';
  slot: number;
  action: 'query' | 'clear';
};

export type GameCacheResult = {
  requestId: string;
  ok: boolean;
  bytes?: number;
  failureStage?: 'clear' | 'size';
};

export function isGameCacheJob(input: any): input is GameCacheJob {
  return input && typeof input === 'object' &&
    typeof input.requestId === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(input.requestId) &&
    (input.region === 'br' || input.region === 'cn') &&
    Number.isSafeInteger(input.slot) && input.slot >= 1 &&
    input.profileId === `${input.region}-${input.slot}` &&
    (input.action === 'query' || input.action === 'clear');
}

export async function runGameCacheJob(job: GameCacheJob): Promise<GameCacheResult> {
  let failureStage: 'clear' | 'size' = job.action === 'clear' ? 'clear' : 'size';
  try {
    const partition = `persist:naruto-${job.region}-${job.slot}`;
    const gameSession = session.fromPartition(partition);
    if (job.action === 'clear') {
      await gameSession.clearCache();
    }
    failureStage = 'size';
    return { requestId: job.requestId, ok: true, bytes: await gameSession.getCacheSize() };
  } catch {
    return { requestId: job.requestId, ok: false, failureStage };
  }
}

type DispatcherOptions = {
  root: string;
  fixture: boolean;
  isProfileBusy?: (profileId: string) => boolean;
  isClosing?: () => boolean;
};

export class GameCacheJobDispatcher {
  private readonly results = new Map<string, GameCacheResult>();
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
        if (input && typeof input === 'object' && typeof (input as any).requestId === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test((input as any).requestId)) {
          this.results.set((input as any).requestId, { requestId: (input as any).requestId, ok: false });
        }
        continue;
      }
      if (this.results.has(input.requestId) || this.running.has(input.requestId) ||
          Array.from(this.running.values()).some(job => job.profileId === input.profileId)) continue;
      if (input.action === 'clear' && this.options.isProfileBusy?.(input.profileId)) {
        this.results.set(input.requestId, { requestId: input.requestId, ok: false });
        continue;
      }
      this.running.set(input.requestId, input);
      void this.execute(input).then(result => { this.results.set(input.requestId, result); })
        .catch(() => { this.results.set(input.requestId, { requestId: input.requestId, ok: false }); })
        .finally(() => { this.running.delete(input.requestId); });
    }
  }

  acknowledge(sentResults: GameCacheResult[], pendingRequestIds: Set<unknown>) {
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
      return await runGameCacheJob(job);
    } catch {
      return { requestId: job.requestId, ok: false, failureStage: job.action === 'clear' ? 'clear' : 'size' };
    }
  }
}
