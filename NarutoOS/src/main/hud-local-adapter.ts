import { createHash } from 'crypto';
import { promises as fs } from 'fs';
import path from 'path';
import { performance } from 'perf_hooks';
import { Worker } from 'worker_threads';
import { decodeGameSwf } from './game-swf';
import { parseHudSwf, HUD_SWF_LIMITS } from './hud-swf';
import { prepareDailyRuntime, type DailyRuntime } from './hud-avm2';
import type { ResourceOverride } from './battle-memory-experiment';

export const HUD_LOCAL_ADAPTER_VERSION = 2;
export const HUD_LOCAL_ADAPTER_BUDGET_MS = 500;
const HUD_LOCAL_ADAPTER_WORKER_LIMIT_MS = 5_000;
const HUD_LOCAL_ADAPTER_MAX_WORKERS = 2;
const BUILD = /^(?:PT_NarutoAlpha\d+\.\d+Build\d+|NarutoBeta\d+\.\d+Build\d+)$/;
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest();
const timing = () => performance.now();

export type HudLocalCandidate = { url: string; region: 'br' | 'cn'; build: string };
type WorkerResult = { body: Uint8Array; baseSha256: string; helperSha256: string; inflateMs: number; adaptMs: number; error?: string };
type Generation = { body: Buffer; timings: Record<string, number>; cache: boolean };

export function hudLocalCandidate(value: string): HudLocalCandidate | undefined {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) return undefined;
    const br = url.origin === 'https://cdnnaruto-pt.oasgames.com' && /^\/(PT_NarutoAlpha\d+\.\d+Build\d+)\/flash\/hud\/HudPlugin\.swf$/.exec(url.pathname);
    const cn = url.origin === 'https://res.huoying.qq.com' && /^\/(NarutoBeta\d+\.\d+Build\d+)\/flash\/hud\/HudPlugin\.swf$/.exec(url.pathname);
    const match = br || cn;
    if (!match || !BUILD.test(match[1])) return undefined;
    return { url: url.origin + url.pathname, region: cn ? 'cn' : 'br', build: match[1] };
  } catch { return undefined; }
}

function runWorker(file: string, body: Buffer, helperRuntime: DailyRuntime, helperDigest: string,
  region: 'br' | 'cn', budgetMs: number): Promise<WorkerResult> {
  return new Promise((resolve, reject) => {
    const workerStarted = timing();
    const worker = new Worker(file, { workerData: { body, helperRuntime, helperDigest, region },
      resourceLimits: { maxOldGenerationSizeMb: 96, stackSizeMb: 4 } });
    let settled = false;
    const timer = setTimeout(() => finish(new Error('hud-adapter-timeout')), budgetMs);
    timer.unref();
    const finish = (error?: Error, result?: WorkerResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      worker.removeAllListeners();
      if (error) { void worker.terminate(); reject(error); }
      else { void worker.terminate(); resolve(result!); }
    };
    worker.once('message', (result: WorkerResult) => {
      if (result.error) finish(new Error(result.error));
      else if (timing() - workerStarted > budgetMs) finish(new Error('hud-adapter-worker-timeout'));
      else finish(undefined, result);
    });
    worker.once('error', error => finish(error));
    worker.once('exit', code => { if (!settled) finish(new Error('hud-adapter-worker-exit-' + code)); });
  });
}

function beforeDeadline<T>(promise: Promise<T>, milliseconds: number): Promise<T> {
  if (milliseconds <= 0) {
    // A started generation may still fail after this request has timed out.
    void promise.catch(() => {});
    return Promise.reject(new Error('hud-adapter-timeout'));
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('hud-adapter-timeout')), milliseconds);
    timer.unref();
    promise.then(value => { clearTimeout(timer); resolve(value); }, error => { clearTimeout(timer); reject(error); });
  });
}

export class HudLocalAdapter {
  private pending = new Map<string, Promise<Generation>>();
  private completed = new Map<string, Generation>();
  private activeWorkers = 0;
  private helperDigest: string;
  private helperRuntime: DailyRuntime;
  constructor(private directory: string, private workerFile: string, helperPatch: Buffer,
    readonly budgetMs = HUD_LOCAL_ADAPTER_BUDGET_MS) {
    if (!helperPatch.length || helperPatch.length > HUD_SWF_LIMITS.inputBytes) throw new Error('HUD helper patch size invalid');
    this.helperDigest = sha(helperPatch).toString('hex');
    this.helperRuntime = prepareDailyRuntime(helperPatch);
  }

  candidate(value: string) { return hudLocalCandidate(value); }

  async adapt(url: string, responseBody: Buffer, deadline = timing() + this.budgetMs): Promise<ResourceOverride | undefined> {
    const candidate = hudLocalCandidate(url);
    if (!candidate || !responseBody.length || responseBody.length > HUD_SWF_LIMITS.inputBytes) return undefined;
    const baseSha256 = sha(decodeGameSwf(responseBody)).toString('hex');
    const key = sha(Buffer.from([HUD_LOCAL_ADAPTER_VERSION, candidate.region, candidate.url, baseSha256, this.helperDigest].join('\n'))).toString('hex');
    if (timing() >= deadline) throw new Error('hud-adapter-timeout');
    let generation = this.pending.get(key);
    if (!generation) {
      const cached = this.completed.get(key);
      if (cached) {
        this.completed.delete(key);
        this.completed.set(key, cached);
        generation = Promise.resolve({ body: cached.body, timings: {}, cache: true });
      }
    }
    if (!generation) {
      generation = this.loadOrAdapt(key, responseBody, candidate.region, baseSha256).finally(() => this.pending.delete(key));
      this.pending.set(key, generation);
    }
    const result = await beforeDeadline(generation, deadline - timing());
    if (timing() >= deadline) throw new Error('hud-adapter-timeout');
    if (result.body.length > HUD_SWF_LIMITS.outputBytes) throw new Error('hud-adapter-output-limit');
    return { url: candidate.url, bytes: result.body, contentType: 'application/x-shockwave-flash', baseSha256,
      source: { moduleId: 'hud-daily-wanted', region: candidate.region, build: candidate.build },
      hudLocal: { cacheHit: result.cache, timings: result.timings } };
  }

  private async loadOrAdapt(key: string, source: Buffer, region: 'br' | 'cn', baseSha256: string): Promise<Generation> {
    const cachePath = path.join(this.directory, 'v' + HUD_LOCAL_ADAPTER_VERSION + '-' + key + '.swf');
    const cacheStart = timing();
    const cacheDigest = (body: Buffer) => sha(Buffer.concat([Buffer.from(key, 'hex'), body]));
    try {
      const handle = await fs.open(cachePath, 'r');
      let envelope: Buffer;
      try {
        const stat = await handle.stat();
        if (!stat.isFile() || stat.size < 32 || stat.size > 32 + HUD_SWF_LIMITS.outputBytes) throw new Error('HUD cache size invalid');
        envelope = await handle.readFile();
      } finally { await handle.close(); }
      const body = envelope.subarray(32);
      if (body.length <= HUD_SWF_LIMITS.outputBytes && cacheDigest(body).equals(envelope.subarray(0, 32))) {
        parseHudSwf(body);
        const cached = { body, timings: { cacheReadMs: timing() - cacheStart }, cache: true };
        this.remember(key, cached);
        return cached;
      }
    } catch { /* Missing and corrupt entries are rebuilt from this verified response. */ }
    if (this.activeWorkers >= HUD_LOCAL_ADAPTER_MAX_WORKERS) throw new Error('hud-adapter-worker-busy');
    const workerStart = timing();
    this.activeWorkers++;
    let result: WorkerResult;
    try {
      result = await runWorker(this.workerFile, source, this.helperRuntime, this.helperDigest, region, HUD_LOCAL_ADAPTER_WORKER_LIMIT_MS);
    } finally {
      this.activeWorkers--;
    }
    if (result.baseSha256 !== baseSha256 || result.helperSha256 !== this.helperDigest) throw new Error('hud-adapter-input-digest-mismatch');
    const body = Buffer.from(result.body);
    if (body.length > HUD_SWF_LIMITS.outputBytes) throw new Error('hud-adapter-output-limit');
    parseHudSwf(body);
    const workerMs = timing() - workerStart;
    const generated = { body, timings: { cacheReadMs: workerStart - cacheStart, workerMs,
      inflateMs: result.inflateMs, adaptMs: result.adaptMs }, cache: false };
    this.remember(key, generated);
    void this.writeCache(cachePath, body, cacheDigest);
    return generated;
  }

  private remember(key: string, generation: Generation) {
    this.completed.delete(key);
    this.completed.set(key, generation);
    while (this.completed.size > 8) this.completed.delete(this.completed.keys().next().value!);
  }

  private async writeCache(cachePath: string, body: Buffer, digest: (body: Buffer) => Buffer): Promise<void> {
    const temp = cachePath + '.' + process.pid + '.' + Math.random().toString(16).slice(2) + '.tmp';
    try {
      await fs.mkdir(this.directory, { recursive: true, mode: 0o700 });
      await fs.writeFile(temp, Buffer.concat([digest(body), body]), { mode: 0o600, flag: 'wx' });
      await fs.rename(temp, cachePath);
    } catch {
      await fs.unlink(temp).catch(() => {});
    }
  }
}
