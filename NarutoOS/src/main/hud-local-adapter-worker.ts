import { parentPort, workerData } from 'worker_threads';
import { createHash } from 'crypto';
import { decodeGameSwf } from './game-swf';
import { adaptHudSwf, type DailyRuntime, type HudRegion } from './hud-avm2';
import { inflateHudSwf } from './hud-swf';

const now = () => Number(process.hrtime.bigint()) / 1e6;

async function run() {
  const started = now();
  const source = Buffer.from(workerData.body);
  const helperData = workerData.helperRuntime as DailyRuntime;
  const helper: DailyRuntime = { ...helperData, tags: helperData.tags.map(tag => ({ code: tag.code, payload: Buffer.from(tag.payload) })),
    portrait: { code: helperData.portrait.code, payload: Buffer.from(helperData.portrait.payload) }, classes: [...helperData.classes] };
  const originalDecoded = decodeGameSwf(source);
  const original = await inflateHudSwf(originalDecoded);
  const inflateMs = now() - started;
  const output = adaptHudSwf(original, helper, workerData.region as HudRegion);
  return { body: output, baseSha256: createHash('sha256').update(originalDecoded).digest('hex'),
    helperSha256: workerData.helperDigest, inflateMs, adaptMs: now() - started - inflateMs };
}

run().then(result => parentPort?.postMessage(result)).catch(error => {
  parentPort?.postMessage({ error: error instanceof Error ? error.message : String(error) });
});
