// Offline proof for code-identical activity SWFs. This script is not a host entry point.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import { build } from 'esbuild';

const root = path.resolve(import.meta.dirname, '..');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const DO_ABC = 82;
const METADATA = 77;

function signature(swf, ignoredTags) {
  return JSON.stringify([swf.version, sha(swf.frameHeader),
    swf.tags.map(({code, payload}) => [code, ignoredTags.includes(code) ? null : sha(payload)])]);
}

async function readSwf(api, bytes) {
  return api.parseHudSwf(await api.inflateHudSwf(api.decodeGameSwf(bytes)));
}

async function adaptSample({module, source, expected, replacement}) {
  const api = await import(pathToFileURL(module).href);
  const candidate = await readSwf(api, Buffer.from(source));
  if (signature(candidate, [METADATA]) !== expected) return {reason: 'activity-structure-changed'};
  const tags = candidate.tags.map(tag => tag.code === DO_ABC ? {...tag, payload: Buffer.from(replacement)} : tag);
  return {body: api.serializeHudSwf({...candidate, tags})};
}

async function tryWorker(data, budgetMs) {
  const started = performance.now();
  const worker = new Worker(new URL(import.meta.url), {workerData: data,
    resourceLimits: {maxOldGenerationSizeMb: 96, stackSizeMb: 4}});
  let timer;
  try {
    const result = await new Promise((resolve, reject) => {
      timer = setTimeout(() => resolve({reason: 'deadline'}), Math.max(0, budgetMs - (performance.now() - started)));
      worker.once('message', resolve);
      worker.once('error', reject);
      worker.once('exit', code => reject(new Error('Activity Worker exited with code ' + code)));
    });
    const milliseconds = performance.now() - started;
    if (milliseconds >= budgetMs) return {reason: 'deadline', milliseconds};
    return {...result, milliseconds};
  } finally {
    clearTimeout(timer);
    await worker.terminate();
  }
}

async function pauseResponse(api, work, url, original, run, budgetMs) {
  let probe;
  const adapter = {
    budgetMs,
    candidate: value => value === url ? {url, region: 'br', build: 'PT_NarutoAlpha99.43Build300'} : undefined,
    async adapt(_url, body, deadline) {
      probe = await run(body, deadline - performance.now());
      if (probe.body) return {url, bytes: Buffer.from(probe.body), contentType: 'application/x-shockwave-flash',
        baseSha256: sha(api.decodeGameSwf(body))};
    },
  };
  const bridge = new api.BattleMemoryBridge('https://example.invalid/entry.swf', Buffer.alloc(0), work,
    undefined, {hudLocalAdapter: adapter});
  const debug = new EventEmitter();
  const commands = [];
  debug.attach = () => {};
  const final = once(debug, 'response', {signal: AbortSignal.timeout(budgetMs + 1_000)});
  debug.sendCommand = async (method, params) => {
    commands.push(method);
    if (method === 'Fetch.getResponseBody') return {body: original.toString('base64'), base64Encoded: true};
    if (method === 'Fetch.continueRequest') debug.emit('response', method, original);
    if (method === 'Fetch.fulfillRequest') debug.emit('response', method, Buffer.from(params.body, 'base64'));
  };
  const page = Object.assign(new EventEmitter(), {id: 1, getURL: () => 'about:blank', debugger: debug});
  await bridge.attach(page, undefined, undefined, 'br');
  // Supply the would-be activity response pause. The host currently only subscribes to HUD URLs for local adaptation.
  debug.emit('message', {}, 'Fetch.requestPaused', {requestId: 'probe', request: {url, method: 'GET'},
    responseStatusCode: 200, responseHeaders: [{name: 'Content-Length', value: String(original.length)}]});
  const [method, body] = await final;
  assert.equal(commands.filter(value => value === 'Fetch.getResponseBody').length, 1);
  assert.equal(commands.filter(value => /^Fetch\.(continue|fulfill)Request$/.test(value)).length, 1);
  return {method, body, probe};
}

async function verify() {
  const artifacts = path.join(root, '.test-artifacts');
  const work = await mkdtemp(path.join(artifacts, 'br-activity-local-'));
  const module = path.join(work, 'swf.cjs');
  await build({stdin: {contents: `export * from "./src/main/hud-swf";
    export {decodeGameSwf} from "./src/main/game-swf";
    export {BattleMemoryBridge} from "./src/main/battle-memory-experiment";`,
    resolveDir: root, loader: 'ts'}, bundle: true, platform: 'node', format: 'cjs', external: ['electron'], outfile: module});
  const api = await import(pathToFileURL(module).href);
  const assets = path.join(root, 'assets/assists');
  const manifest = JSON.parse(await readFile(path.join(assets, 'manifest.json'), 'utf8'));
  const allTargets = manifest.modules.flatMap(module => module.targets);
  const target = allTargets.find(target => target.build === 'PT_NarutoAlpha9.43Build300' &&
    target.url.endsWith('/OperatingActivityPlugin.swf'));
  const fixtureURL = target.url.replace('9.43Build300', '99.43Build300');
  assert(!allTargets.some(target => target.url === fixtureURL));
  const base = await readFile(path.join(artifacts, 'damo-weekly-verify/9.43.swf'));
  const patch = await readFile(path.join(assets, target.file));
  assert.equal(sha(api.decodeGameSwf(base)), target.baseSha256);
  assert.equal(sha(patch), target.sha256);
  const original = await readSwf(api, base);
  const combined = await readSwf(api, patch);
  const ignoredTags = [METADATA, DO_ABC];
  assert.equal(signature(original, ignoredTags), signature(combined, ignoredTags));
  for (const swf of [original, combined]) {
    assert.equal(swf.tags.filter(tag => tag.code === DO_ABC).length, 1);
    assert(!swf.tags.some(tag => tag.code === 72));
  }
  const replacement = combined.tags.find(tag => tag.code === DO_ABC).payload;
  const expected = signature(original, [METADATA]);
  const variant = api.compressHudSwf(api.serializeHudSwf({...original, tags: original.tags.map(tag =>
    tag.code === METADATA ? {...tag, payload: Buffer.from('<metadata>weekly-fixture</metadata>\0')} : tag)}));
  assert.notEqual(sha(variant), target.baseSha256);

  const run = (source, budgetMs = 500) => tryWorker({module, source, expected, replacement}, budgetMs);
  const pause = (body, ms) => pauseResponse(api, work, fixtureURL, body, run, ms);
  const {method, body: output, probe: positive} = await pause(variant, 500);
  assert.equal(method, 'Fetch.fulfillRequest', positive?.reason);
  assert.equal(signature(await readSwf(api, output), [DO_ABC]), signature(await readSwf(api, variant), [DO_ABC]));
  assert.equal(signature(await readSwf(api, output), [METADATA]), signature(combined, [METADATA]));
  await writeFile(path.join(work, 'OperatingActivityPlugin.swf'), output);

  const zws = await run(base, 5_000);
  assert(zws.body, zws.reason);
  assert.equal(signature(await readSwf(api, Buffer.from(zws.body)), [METADATA]), signature(combined, [METADATA]));
  console.log('PASS code-identical original ZWS', zws.milliseconds.toFixed(1) + ' ms (live HUD budget: 500 ms)');

  const negativeFiles = process.argv.length > 2 ? process.argv.slice(2) :
    [path.join(artifacts, 'activity-assist-9.39Build301/OperatingActivityPlugin.decoded.swf')];
  for (const file of negativeFiles) {
    const originalResponse = await readFile(file);
    const rejected = await pause(originalResponse, 5_000);
    assert.equal(rejected.probe.reason, 'activity-structure-changed');
    assert.equal(rejected.method, 'Fetch.continueRequest');
    assert.deepEqual(rejected.body, originalResponse);
    console.log('PASS structure change, original response retained', file, rejected.probe.milliseconds.toFixed(1) + ' ms');
  }
  const timedOut = await pause(variant, 1);
  assert.equal(timedOut.probe.reason, 'deadline');
  assert.equal(timedOut.method, 'Fetch.continueRequest');
  assert.deepEqual(timedOut.body, variant);
  console.log('PASS unregistered metadata variant + combined code', fixtureURL, positive.milliseconds.toFixed(1) + ' ms');
  console.log('PASS forced timeout, original response retained', timedOut.probe.milliseconds.toFixed(1) + ' ms');
  console.log('Output', path.join(work, 'OperatingActivityPlugin.swf'), sha(output));
}

if (isMainThread) await verify();
else parentPort.postMessage(await adaptSample(workerData));
