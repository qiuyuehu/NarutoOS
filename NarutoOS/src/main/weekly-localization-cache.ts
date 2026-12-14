import { createHash, randomBytes } from 'crypto';
import { promises as fs } from 'fs';
import path from 'path';
import { Worker } from 'worker_threads';
import type { WeeklyConversionReport, WeeklyResourceKind, WeeklyTranslationEntry } from './weekly-localization-converter';

export const WEEKLY_FORMAT_VERSION = 1;
export type WeeklyRules = { kind: WeeklyResourceKind; digest: string; entries: readonly WeeklyTranslationEntry[] };
type Converted = { body: Buffer; report: WeeklyConversionReport; timings: Record<string, number> };
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest();
const now = () => Number(process.hrtime.bigint()) / 1e6;

function convertInWorker(file: string, input: Buffer, rules: WeeklyRules): Promise<Converted> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(file, { workerData: { kind: rules.kind, body: input, entries: rules.entries } });
    const timer = setTimeout(() => { reject(new Error('worker timeout')); void worker.terminate(); }, 60_000);
    worker.once('error', reject);
    worker.once('exit', code => {
      clearTimeout(timer);
      reject(new Error(`worker exited before returning a result (${code})`));
    });
    worker.once('message', result => {
      if (result.error) reject(new Error(result.error));
      else {
        const bytes: Uint8Array = result.body;
        const body = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        resolve({ body, report: result.report, timings: result.timings });
      }
    });
  });
}

type Generation = Converted & { cache: 'hit' | 'miss' | 'rebuilt'; cacheWriteFailed?: boolean };
export class WeeklyLocalizationCache {
  private pending = new Map<string, Promise<Generation>>();
  constructor(private directory: string, private workerFile: string, private format = WEEKLY_FORMAT_VERSION) {}

  async apply(input: Buffer, rules: WeeklyRules, onDigest?: (digest: string) => void) {
    const start = now();
    const inputDigest = sha(input).toString('hex');
    onDigest?.(inputDigest);
    const key = `${rules.kind}-${inputDigest}-${rules.digest}-v${this.format}`;
    const digestMs = now() - start;
    let generation = this.pending.get(key);
    const shared = !!generation;
    if (!generation) {
      generation = this.loadOrConvert(key, input, rules).finally(() => this.pending.delete(key));
      this.pending.set(key, generation);
    }
    const result = await generation;
    return { ...result, shared, inputDigest, rulesDigest: rules.digest, format: this.format,
      timings: { ...result.timings, hashInputMs: digestMs } };
  }

  private async loadOrConvert(key: string, input: Buffer, rules: WeeklyRules): Promise<Generation> {
    const file = path.join(this.directory, key);
    const start = now();
    let cache: 'miss' | 'rebuilt' = 'miss';
    try {
      // A single atomic envelope binds the report, cache key and output bytes together.
      const bytes = await fs.readFile(file);
      const payload = bytes.subarray(32);
      if (!sha(payload).equals(bytes.subarray(0, 32))) throw new Error('cache checksum');
      const end = 4 + payload.readUInt32BE(0);
      const metadata = JSON.parse(payload.toString('utf8', 4, end));
      const body = payload.subarray(end);
      if (metadata.key !== key || !body.length || metadata.outputDigest !== sha(body).toString('hex')) throw new Error('cache output');
      return { body, report: metadata.report, cache: 'hit', timings: { cacheReadMs: now() - start } };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') cache = 'rebuilt';
    }
    const workerStart = now();
    const result = await convertInWorker(this.workerFile, input, rules);
    const writeStart = now();
    const temp = `${file}.${randomBytes(12).toString('hex')}.tmp`;
    let cacheWriteFailed = false;
    let created = false;
    try {
      const metadata = Buffer.from(JSON.stringify({ key, outputDigest: sha(result.body).toString('hex'), report: result.report }));
      const length = Buffer.alloc(4);
      length.writeUInt32BE(metadata.length);
      // Hash the original envelope in order without allocating two body-sized copies.
      const checksum = createHash('sha256').update(length).update(metadata).update(result.body).digest();
      const header = Buffer.concat([checksum, length, metadata]);
      await fs.mkdir(this.directory, { recursive: true, mode: 0o700 });
      const handle = await fs.open(temp, 'wx', 0o600);
      created = true;
      try {
        await handle.writeFile(header);
        await handle.writeFile(result.body);
      } finally {
        await handle.close();
      }
      await fs.rename(temp, file);
    } catch {
      cacheWriteFailed = true;
      if (created) await fs.unlink(temp).catch(() => {});
    }
    return { ...result, cache, cacheWriteFailed, timings: { ...result.timings, cacheReadMs: workerStart - start,
      workerTotalMs: writeStart - workerStart, cacheWriteMs: now() - writeStart } };
  }
}
