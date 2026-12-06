const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const { performance } = require('node:perf_hooks');
const { buildSync } = require('esbuild');
const root = path.resolve(__dirname, '..');
const output = path.join(root, '.test-artifacts/hud-local-adapter-tests');
fs.mkdirSync(output, { recursive: true });
function bundle(entry, name) {
  const file = path.join(output, name);
  buildSync({ entryPoints: [path.join(root, entry)], outfile: file, bundle: true, platform: 'node', target: 'node12' });
  return require(file);
}
const swf = bundle('src/main/hud-swf.ts', 'hud-swf.cjs');
const avm = bundle('src/main/hud-avm2.ts', 'hud-avm2.cjs');
const adapter = bundle('src/main/hud-local-adapter.ts', 'hud-local-adapter.cjs');
const { decodeGameSwf } = bundle('src/main/game-swf.ts', 'game-swf.cjs');
const bridgeFile = path.join(output, 'bridge.cjs');
buildSync({ entryPoints: [path.join(root, 'src/main/battle-memory-experiment.ts')], outfile: bridgeFile,
  bundle: true, platform: 'node', target: 'node12', external: ['electron'] });
const { BattleMemoryBridge } = require(bridgeFile);
const helperPath = path.join(root, 'assets/assists/daily-wanted/HudPlugin.daily-wanted-br-PT_NarutoAlpha9-43Build300.swf');
function sampleFws() {
  const frameHeader = Buffer.from([0, 0, 24, 1, 0]);
  const end = Buffer.from([0, 0]);
  const header = Buffer.alloc(8);
  Buffer.from('FWS').copy(header);
  header[3] = 13;
  header.writeUInt32LE(header.length + frameHeader.length + end.length, 4);
  return Buffer.concat([header, frameHeader, end]);
}
function sampleZws(fws) {
  const alone = Buffer.from(require('lzma').compress(fws.subarray(8), 1));
  const header = Buffer.alloc(12);
  Buffer.from('ZWS').copy(header);
  header[3] = fws[3];
  header.writeUInt32LE(fws.length, 4);
  header.writeUInt32LE(alone.length - 13, 8);
  return Buffer.concat([header, alone.subarray(0, 5), alone.subarray(13)]);
}

function fakeBridgeHarness(adapter) {
  const events = [], commands = [];
  const debug = new EventEmitter();
  debug.attach = () => {};
  debug.detach = () => {};
  debug.sendCommand = async (method, params = {}) => {
    commands.push({ method, params });
    if (method === 'Fetch.getResponseBody') return { body: Buffer.from('original-response').toString('base64'), base64Encoded: true };
    if (method === 'Fetch.fulfillRequest') { events.push({ kind: 'fulfilled', params }); return {}; }
    if (method === 'Fetch.continueRequest') { events.push({ kind: 'continued', params }); return {}; }
    return {};
  };
  const contents = new EventEmitter();
  contents.id = 991;
  contents.getURL = () => 'https://game.invalid/';
  contents.debugger = debug;
  const bridge = new BattleMemoryBridge('https://game.invalid/entry.swf', Buffer.from('entry'), path.join(output, 'bridge-receipts'), () => {}, {
    hudLocalAdapter: { budgetMs: 500, ...adapter }
  });
  return { bridge, debug, contents, events, commands };
}

async function waitFor(predicate) {
  for (let i = 0; i < 100; i++) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  throw new Error('mock bridge did not finish response');
}

test('HUD SWF reader round-trips FWS and CWS, and decodes the game ZWS format', async () => {
  const plain = sampleFws();
  assert.deepEqual(await swf.inflateHudSwf(plain), plain);
  assert.deepEqual(await swf.inflateHudSwf(swf.compressHudSwf(plain)), plain);
  assert.deepEqual(await swf.inflateHudSwf(sampleZws(plain)), plain);
  const tags = swf.parseHudSwf(plain).tags;
  assert.equal(tags[tags.length - 1].code, 0);
});

test('HUD ZWS decoder rejects oversized dictionaries and inconsistent compressed lengths before decoding', async () => {
  const zws = sampleZws(sampleFws());
  const zeroLength = Buffer.from(zws);
  zeroLength.writeUInt32LE(8, 4);
  await assert.rejects(() => swf.inflateHudSwf(zeroLength), /declared length/);
  const invalidDictionary = Buffer.from(zws);
  invalidDictionary.writeUInt32LE(0xffffffff, 13);
  await assert.rejects(() => swf.inflateHudSwf(invalidDictionary), /dictionary limit/);
  const invalidLength = Buffer.from(zws);
  invalidLength.writeUInt32LE(invalidLength.readUInt32LE(8) + 1, 8);
  await assert.rejects(() => swf.inflateHudSwf(invalidLength), /compressed length/);
});

test('canonical AVM2 signatures accept constant-pool index reordering and track constant changes', () => {
  const pool = strings => ({ ints: [0], uints: [0], doubles: [0], strings,
    namespaces: [undefined], namespaceSets: [undefined], multinames: [undefined] });
  const ordered = Buffer.from([0x2c, 1, 0x10, 0, 0, 0, 0x2c, 2, 0x47]);
  const reordered = Buffer.from([0x2c, 2, 0x10, 0, 0, 0, 0x2c, 1, 0x47]);
  assert.deepEqual(avm.canonicalAvm2Instructions(ordered, pool([undefined, 'coordinate-x', 'coordinate-y'])),
    avm.canonicalAvm2Instructions(reordered, pool([undefined, 'coordinate-y', 'coordinate-x'])));
  assert.notDeepEqual(avm.canonicalAvm2Instructions(ordered, pool([undefined, 'coordinate-x', 'changed-y'])),
    avm.canonicalAvm2Instructions(ordered, pool([undefined, 'coordinate-x', 'coordinate-y'])));
});

test('canonical AVM2 signatures distinguish same-named private namespaces and sign-extend pushshort', () => {
  const pool = { ints: [0], uints: [0], doubles: [0], strings: [undefined, 'field'],
    namespaces: [undefined, { kind: 0x05, name: 0 }, { kind: 0x05, name: 0 }],
    namespaceSets: [undefined, [1], [2]],
    multinames: [undefined, { kind: 0x07, a: 1, b: 1 }, { kind: 0x07, a: 2, b: 1 },
      { kind: 0x09, a: 1, b: 1 }, { kind: 0x09, a: 1, b: 2 }] };
  const fingerprint = bytes => avm.canonicalAvm2Instructions(Buffer.from(bytes), pool);
  for (const [opcode, first, second] of [[0x31, 1, 2], [0x66, 1, 2], [0x66, 3, 4]]) {
    assert.notDeepEqual(fingerprint([opcode, first]), fingerprint([opcode, second]));
  }
  assert.deepEqual(fingerprint([0x25, 0xa4, 0xfe, 0x03, 0x47]), [[0x25, [-220], []], [0x47, [], []]]);
  assert.deepEqual(fingerprint([0x25, 0xa4, 0xfe, 0xff, 0xff, 0x0f, 0x47]),
    [[0x25, [-220], []], [0x47, [], []]]);
});

test('HUD method fingerprints bind optional default values and tolerate their constant-pool renumbering', () => {
  const code = Buffer.from([0x47]);
  const body = { code, localCount: 2, initScope: 0, maxScope: 1, maxStack: 0, exceptions: [] };
  const trait = { kind: 1, name: 'functionBarMethod' };
  const fingerprint = (ints, index) => avm.hudMethodFingerprint(code, {
    params: [0], returns: 0, flags: 8, optional: [{ kind: 0x03, value: index }], paramNames: []
  }, body, { ints }, trait);
  assert.equal(fingerprint([0, -1, -2], 1), fingerprint([0, -2, -1], 2));
  assert.notEqual(fingerprint([0, -1, -2], 1), fingerprint([0, -2, -1], 1));
});

test('only exact official dual-server HUD paths are candidates', () => {
  assert.deepEqual(adapter.hudLocalCandidate('https://cdnnaruto-pt.oasgames.com/PT_NarutoAlpha9.99Build300/flash/hud/HudPlugin.swf'),
    { url: 'https://cdnnaruto-pt.oasgames.com/PT_NarutoAlpha9.99Build300/flash/hud/HudPlugin.swf', region: 'br', build: 'PT_NarutoAlpha9.99Build300' });
  assert.equal(adapter.hudLocalCandidate('https://res.huoying.qq.com/NarutoBeta11.99Build302/flash/hud/HudPlugin.swf')?.region, 'cn');
  for (const url of [
    'http://res.huoying.qq.com/NarutoBeta11.99Build302/flash/hud/HudPlugin.swf',
    'https://res.huoying.qq.com.evil.invalid/NarutoBeta11.99Build302/flash/hud/HudPlugin.swf',
    'https://res.huoying.qq.com/NarutoBeta11.99Build302/flash/other/HudPlugin.swf',
    'https://res.huoying.qq.com/NarutoBeta11.99Build302/flash/hud/HudPlugin.swf?x=1',
    'https://res.huoying.qq.com:8443/NarutoBeta11.99Build302/flash/hud/HudPlugin.swf',
    'https://res.huoying.qq.com/Narutobeta11.99Build302/flash/hud/HudPlugin.swf'
  ]) assert.equal(adapter.hudLocalCandidate(url), undefined);
});

test('HUD cache digest is bound to the exact server key', async () => {
  const body = sampleFws(), helper = fs.readFileSync(helperPath);
  const br = adapter.hudLocalCandidate('https://cdnnaruto-pt.oasgames.com/PT_NarutoAlpha9.99Build300/flash/hud/HudPlugin.swf');
  const cn = adapter.hudLocalCandidate('https://res.huoying.qq.com/NarutoBeta11.99Build302/flash/hud/HudPlugin.swf');
  const baseSha = crypto.createHash('sha256').update(decodeGameSwf(body)).digest('hex');
  const helperSha = crypto.createHash('sha256').update(helper).digest('hex');
  const keyFor = candidate => crypto.createHash('sha256').update([
    adapter.HUD_LOCAL_ADAPTER_VERSION, candidate.region, candidate.url, baseSha, helperSha
  ].join('\n')).digest('hex');
  const brKey = keyFor(br), cnKey = keyFor(cn), cacheDirectory = path.join(output, `cache-key-mismatch-${process.pid}-${Date.now()}`);
  fs.mkdirSync(cacheDirectory, { recursive: true });
  const envelope = Buffer.concat([crypto.createHash('sha256').update(Buffer.concat([Buffer.from(cnKey, 'hex'), body])).digest(), body]);
  fs.writeFileSync(path.join(cacheDirectory, `v${adapter.HUD_LOCAL_ADAPTER_VERSION}-${brKey}.swf`), envelope);
  const instance = new adapter.HudLocalAdapter(cacheDirectory, path.join(output, 'missing-worker.js'), helper);
  await assert.rejects(() => instance.adapt(br.url, body), /Cannot find module/);
});

test('an already expired HUD request fails open without starting a Worker', async () => {
  const directory = fs.mkdtempSync(path.join(output, 'expired-deadline-'));
  const instance = new adapter.HudLocalAdapter(directory, path.join(directory, 'missing-worker.cjs'), fs.readFileSync(helperPath));
  const url = 'https://res.huoying.qq.com/NarutoBeta11.99Build302/flash/hud/HudPlugin.swf';
  await assert.rejects(() => instance.adapt(url, sampleFws(), performance.now() - 1), /hud-adapter-timeout/);
});

test('two cold HUD generations allow same-key reuse while rejecting a third distinct key', async () => {
  const directory = fs.mkdtempSync(path.join(output, 'worker-cap-'));
  const worker = path.join(directory, 'controlled-worker.cjs');
  const release = path.join(directory, 'release');
  fs.writeFileSync(worker, `
    const fs = require('fs');
    const { createHash } = require('crypto');
    const { parentPort, workerData } = require('worker_threads');
    fs.appendFileSync(${JSON.stringify(path.join(directory, 'starts'))}, workerData.region + '\\n');
    const timer = setInterval(() => {
      if (!fs.existsSync(${JSON.stringify(release)})) return;
      clearInterval(timer);
      parentPort.postMessage({ body: workerData.body,
        baseSha256: createHash('sha256').update(workerData.body).digest('hex'),
        helperSha256: workerData.helperDigest, inflateMs: 0, adaptMs: 0 });
    }, 5);
  `);
  const instance = new adapter.HudLocalAdapter(directory, worker, fs.readFileSync(helperPath), 2_000);
  const br = 'https://cdnnaruto-pt.oasgames.com/PT_NarutoAlpha9.99Build300/flash/hud/HudPlugin.swf';
  const cn = 'https://res.huoying.qq.com/NarutoBeta11.99Build302/flash/hud/HudPlugin.swf';
  const extra = cn.replace('11.99', '11.98');
  const body = sampleFws();
  const pending = Promise.all([instance.adapt(br, body), instance.adapt(cn, body), instance.adapt(br, body)]);
  const starts = path.join(directory, 'starts');
  try {
    await waitFor(() => fs.existsSync(starts) && fs.readFileSync(starts, 'utf8').trim().split('\n').length === 2);
    await assert.rejects(() => instance.adapt(extra, body), /hud-adapter-worker-busy/);
  } finally {
    fs.writeFileSync(release, '');
    const results = await pending;
    for (const result of results) assert.deepEqual(result.bytes, body);
  }
  assert.deepEqual(fs.readFileSync(starts, 'utf8').trim().split('\n').sort(), ['br', 'cn']);
  assert.equal((await instance.adapt(br, body)).hudLocal.cacheHit, true);
});

test('verified bundled daily patch contains the reusable helper and portrait payload', t => {
  if (!fs.existsSync(helperPath)) return t.skip('Bundled daily HUD patch is unavailable');
  const runtime = avm.prepareDailyRuntime(fs.readFileSync(helperPath));
  assert.equal(runtime.tags.length, 42);
  assert(runtime.classes.some(name => name.includes('DailyAssistant')));
  assert.equal(runtime.portraitClass, 'narutoos.daily.DailyEntryPortrait');
  assert.equal(runtime.portrait.code, 21);
});

test('response bridge uses the local adapter for an unregistered official HUD and keeps original headers policy', async () => {
  const url = 'https://cdnnaruto-pt.oasgames.com/PT_NarutoAlpha9.99Build300/flash/hud/HudPlugin.swf';
  const patched = Buffer.from('adapted-hud');
  let adaptedBody;
  const adapter = {
    candidate: value => value === url ? { url, region: 'br', build: 'PT_NarutoAlpha9.99Build300' } : undefined,
    adapt: async (_url, body) => {
      adaptedBody = Buffer.from(body);
      return { url, bytes: patched, contentType: 'application/x-shockwave-flash', baseSha256: 'a'.repeat(64) };
    }
  };
  const harness = fakeBridgeHarness(adapter);
  await harness.bridge.attach(harness.contents, undefined, undefined, 'br');
  const fetch = harness.commands.find(item => item.method === 'Fetch.enable').params.patterns;
  assert(fetch.some(pattern => pattern.urlPattern.includes('cdnnaruto-pt.oasgames.com') && pattern.requestStage === 'Response'));
  harness.debug.emit('message', {}, 'Fetch.requestPaused', {
    requestId: 'local-1', networkId: 'network-1', request: { url, method: 'GET', headers: {} },
    responseStatusCode: 200, responseHeaders: [
      { name: 'Access-Control-Allow-Origin', value: '*' }, { name: 'Vary', value: 'Accept-Encoding' },
      { name: 'ETag', value: 'stale' }, { name: 'Content-Length', value: String(Buffer.byteLength('original-response')) }
    ]
  });
  await waitFor(() => harness.events.length > 0);
  assert.equal(adaptedBody.toString(), 'original-response');
  assert.equal(harness.events[0].kind, 'fulfilled');
  assert.equal(Buffer.from(harness.events[0].params.body, 'base64').toString(), 'adapted-hud');
  assert.deepEqual(harness.events[0].params.responseHeaders, [
    { name: 'Access-Control-Allow-Origin', value: '*' }, { name: 'Vary', value: 'Accept-Encoding' },
    { name: 'Content-Type', value: 'application/x-shockwave-flash' },
    { name: 'Content-Length', value: String(patched.length) }, { name: 'Cache-Control', value: 'no-store' }
  ]);
  assert.equal(harness.commands.filter(item => item.method === 'Fetch.getResponseBody').length, 1);
});

test('the bridge continues the original HUD when the shared deadline expires before submission', async () => {
  const url = 'https://cdnnaruto-pt.oasgames.com/PT_NarutoAlpha9.99Build300/flash/hud/HudPlugin.swf';
  let responseReadyAt, observedDeadline;
  const harness = fakeBridgeHarness({
    budgetMs: 5,
    candidate: value => value === url ? { url, region: 'br', build: 'PT_NarutoAlpha9.99Build300' } : undefined,
    adapt: async (_url, bytes, deadline) => {
      assert.equal(bytes.toString(), 'original-response');
      observedDeadline = deadline;
      await new Promise(resolve => setTimeout(resolve, 25));
      return { url, bytes: Buffer.from('late-hud'), contentType: 'application/x-shockwave-flash' };
    }
  });
  const send = harness.debug.sendCommand;
  harness.debug.sendCommand = async (method, params) => {
    const response = await send(method, params);
    if (method === 'Fetch.getResponseBody') responseReadyAt = performance.now();
    return response;
  };
  await harness.bridge.attach(harness.contents, undefined, undefined, 'br');
  harness.debug.emit('message', {}, 'Fetch.requestPaused', {
    requestId: 'late-result', networkId: 'network-late', request: { url, method: 'GET', headers: {} },
    responseStatusCode: 200, responseHeaders: []
  });
  await waitFor(() => harness.events.length > 0);
  assert(observedDeadline >= responseReadyAt + 5);
  assert.deepEqual(harness.events.map(event => event.kind), ['continued']);
});

test('local adaptation failures and partial HUD replies continue the original request', async () => {
  const url = 'https://res.huoying.qq.com/NarutoBeta11.99Build302/flash/hud/HudPlugin.swf';
  const otherRegionUrl = 'https://cdnnaruto-pt.oasgames.com/PT_NarutoAlpha9.99Build300/flash/hud/HudPlugin.swf';
  let shouldFail = false, calls = 0;
  const adapter = {
    candidate: value => value === url ? { url, region: 'cn', build: 'NarutoBeta11.99Build302' }
      : value === otherRegionUrl ? { url: otherRegionUrl, region: 'br', build: 'PT_NarutoAlpha9.99Build300' } : undefined,
    adapt: async () => { calls++; if (shouldFail) throw new Error('fixture-worker-timeout'); return undefined; }
  };
  const harness = fakeBridgeHarness(adapter);
  await harness.bridge.attach(harness.contents, undefined, undefined, 'cn');
  harness.debug.emit('message', {}, 'Fetch.requestPaused', {
    requestId: 'cross-region', request: { url: otherRegionUrl, method: 'GET', headers: {} }, responseStatusCode: 200,
    responseHeaders: [{ name: 'Content-Length', value: String(Buffer.byteLength('original-response')) }]
  });
  await waitFor(() => harness.events.length > 0);
  assert.equal(harness.events.at(-1).kind, 'continued');
  assert.equal(calls, 0);
  harness.debug.emit('message', {}, 'Fetch.requestPaused', {
    requestId: 'partial', request: { url, method: 'GET', headers: { Range: 'bytes=0-3' } },
    responseStatusCode: 206, responseHeaders: [{ name: 'Content-Range', value: 'bytes 0-3/4' }]
  });
  await waitFor(() => harness.events.length > 1);
  assert.equal(harness.events.at(-1).kind, 'continued');
  assert.equal(calls, 0);
  harness.debug.emit('message', {}, 'Fetch.requestPaused', {
    requestId: 'oversized', request: { url, method: 'GET', headers: {} }, responseStatusCode: 200,
    responseHeaders: [{ name: 'Content-Length', value: String(5 * 1024 * 1024) }]
  });
  await waitFor(() => harness.events.length > 2);
  assert.equal(harness.events.at(-1).kind, 'continued');
  assert.equal(harness.commands.filter(item => item.method === 'Fetch.getResponseBody').length, 0);
  shouldFail = true;
  harness.debug.emit('message', {}, 'Fetch.requestPaused', {
    requestId: 'timeout', request: { url, method: 'GET', headers: {} }, responseStatusCode: 200,
    responseHeaders: [{ name: 'Content-Length', value: String(Buffer.byteLength('original-response')) }]
  });
  await waitFor(() => harness.events.length > 3);
  assert.equal(harness.events.at(-1).kind, 'continued');
  assert.equal(calls, 1);
});

test('real BR 9.43 and CN 11.17 samples adapt with their region-specific structural signatures', async t => {
  const samples = [
    ['br', 'PT_NarutoAlpha9.43Build300', path.join(root, '.test-artifacts/HudPlugin-PT_NarutoAlpha9.43Build300.swf')],
    ['cn', 'NarutoBeta11.17Build302', path.join(root, '.test-artifacts/r2-cn-native/HudPlugin.swf')]
  ];
  if (!fs.existsSync(helperPath) || samples.some(([, , file]) => !fs.existsSync(file))) return t.skip('Locally captured original HUD samples are unavailable');
  const targets = require('../assets/assists/manifest.json').modules.flatMap(module => module.targets);
  const helper = await swf.inflateHudSwf(decodeGameSwf(fs.readFileSync(helperPath)));
  const runtime = avm.prepareDailyRuntime(helper);
  for (const [region, build, file] of samples) {
    const decoded = decodeGameSwf(fs.readFileSync(file));
    const registered = targets.find(target => target.build === build && target.url.endsWith('/hud/HudPlugin.swf'));
    assert.equal(crypto.createHash('sha256').update(decoded).digest('hex'), registered.baseSha256);
    const original = await swf.inflateHudSwf(decoded);
    const output = avm.adaptHudSwf(original, runtime, region);
    assert.equal(swf.parseHudSwf(output).tags.filter(tag => tag.code === 82).length,
      swf.parseHudSwf(original).tags.filter(tag => tag.code === 82).length + runtime.tags.length);
    assert(output.length < 1024 * 1024);
    const broken = swf.parseHudSwf(original);
    const target = broken.tags.find(tag => {
      if (tag.code !== 82) return false;
      try { return avm.inspectHudAbc(tag.payload).parsed.targetClassIndex >= 0; } catch { return false; }
    });
    const parsed = avm.inspectHudAbc(target.payload);
    const method = parsed.parsed.methods.get('updateIcons');
    const body = parsed.parsed.bodyByMethod.get(method);
    const coordinateLoad = body.code.indexOf(Buffer.from([0x62, 0x0a]));
    assert(coordinateLoad >= 0);
    const tagPayload = Buffer.from(target.payload);
    const nameEnd = tagPayload.indexOf(0, 4);
    tagPayload[nameEnd + 1 + body.codeOffset + coordinateLoad + 1] = 0x09;
    const brokenIndex = broken.tags.indexOf(target);
    broken.tags[brokenIndex] = { code: 82, payload: tagPayload };
    assert.throws(() => avm.adaptHudSwf(swf.serializeHudSwf(broken), runtime, region), /compatibility signature mismatch/);

    const wrongSuperclass = Buffer.from(target.payload);
    const spriteName = Buffer.from([6, ...Buffer.from('Sprite')]);
    const spriteOffset = wrongSuperclass.indexOf(spriteName);
    assert(spriteOffset >= 0 && spriteOffset === wrongSuperclass.lastIndexOf(spriteName));
    Buffer.from('Object').copy(wrongSuperclass, spriteOffset + 1);
    broken.tags[brokenIndex] = { code: 82, payload: wrongSuperclass };
    assert.throws(() => avm.adaptHudSwf(swf.serializeHudSwf(broken), runtime, region), /must extend Sprite/);

    const remapped = swf.parseHudSwf(original);
    const symbolTag = remapped.tags.find(tag => tag.code === 76);
    const symbolPayload = Buffer.from(symbolTag.payload);
    const symbolCount = symbolPayload.readUInt16LE(0);
    let offset = 2;
    for (let i = 0; i < symbolCount; i++) {
      offset += 2;
      const end = symbolPayload.indexOf(0, offset);
      assert(end >= offset);
      if (i === 0) symbolPayload[offset] = symbolPayload[offset] === 90 ? 65 : symbolPayload[offset] + 1;
      offset = end + 1;
    }
    remapped.tags[remapped.tags.indexOf(symbolTag)] = { code: 76, payload: symbolPayload };
    assert.throws(() => avm.adaptHudSwf(swf.serializeHudSwf(remapped), runtime, region), /SymbolClass/);

    for (const code of [57, 71]) {
      const imported = swf.parseHudSwf(original);
      imported.tags.unshift({ code, payload: Buffer.alloc(4) });
      assert.throws(() => avm.adaptHudSwf(swf.serializeHudSwf(imported), runtime, region), /import-assets/);
    }
    assert.throws(() => avm.adaptHudSwf(original, runtime, region === 'br' ? 'cn' : 'br'), /compatibility signature mismatch/);
  }
});
