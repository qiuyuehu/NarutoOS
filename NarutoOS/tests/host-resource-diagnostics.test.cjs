const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const Module = require('node:module');
const path = require('node:path');
const { buildSync } = require('esbuild');

function loadHostModule(file) {
  const entry = path.resolve(__dirname, '../src/prototype/host', file + '.ts');
  const compiled = new Module(entry);
  compiled._compile(buildSync({entryPoints: [entry], bundle: true, platform: 'node', write: false}).outputFiles[0].text, entry);
  return compiled.exports;
}
const { createResourceDiagnostics } = loadHostModule('resource-diagnostics');
const { writeHostEvent } = loadHostModule('host-events');

const target = 'https://assets.example/HudPlugin.swf';
const source = {moduleId: 'daily', region: 'br', build: 'build-1'};
const requested = {localization: false, assists: true, speed: false};
function fixture(overrides = {}) {
  const log = [];
  const handlers = new Map();
  const bridge = {async attach(wc, speed, observer) {
    assert.equal(speed, undefined);
    handlers.set(wc.id, observer);
    observer.onEvent({kind: 'observation', webContentsId: wc.id, outcome: 'active'});
  }};
  const resources = {bridge, diagnosticTargets: [{target, source}], localResources: [
    {...source, target, state: 'accepted'}, {moduleId: 'missing', state: 'unavailable', reason: 'ENOENT'},
  ], speedOverrides: new Map(), ...overrides};
  const write = (kind, detail) => log.push({kind, ...detail});
  return {log, resources, handlers, write};
}
async function open(prepare, id) {
  const wc = Object.assign(new EventEmitter(), {id, debugger: new EventEmitter()});
  const tab = {generation: 0, region: 'br'};
  // GameSessions installs its lifecycle handler before calling the Host.
  wc.on('did-start-navigation', (_, _url, inPlace, main) => { if (main && !inPlace) tab.generation++; });
  await prepare(wc, tab);
  const navigate = (inPlace = false, url = 'https://session.example/game?token=private') =>
    wc.emit('did-start-navigation', {}, url, inPlace, true);
  navigate(false, 'about:blank');
  navigate();
  return {wc, tab, navigate};
}

test('one Host log distinguishes a missing package, a fresh page, and a confirmed replacement', async t => {
  const {log, resources, handlers, write} = fixture();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'host-resource-events-'));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  const file = path.join(root, 'host/events.log');
  const read = () => fs.readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  const prepare = createResourceDiagnostics('H1', requested, resources, undefined, (kind, detail) => {
    write(kind, detail);
    writeHostEvent(root, kind, detail);
  });
  const first = await open(prepare, 7);
  const second = await open(prepare, 8);
  handlers.get(7).onEvent({kind: 'document', webContentsId: 7, navigationGeneration: 2});
  const emit = (id, event) => handlers.get(id).onEvent({webContentsId: id, source, target, ...event});
  const result = (id, gen, outcome) => emit(id, {kind: 'result', navigationGeneration: gen, outcome});
  assert.deepEqual(log[0], {kind: 'resource-startup', instance: 'H1', ...requested});
  assert.ok(log.some(row => row.moduleId === 'missing' && row.state === 'unavailable'));
  assert.ok(log.some(row => row.webContentsId === 7 && row.navigationGeneration === 2 && row.defaultResult === 'no-result'));
  emit(7, {kind: 'request', navigationGeneration: 2});
  result(7, 2, 'original-mismatch');
  result(7, 2, 'applied');
  first.navigate(true);
  result(7, 2, 'applied');
  assert.deepEqual(log.filter(row => row.kind === 'resource-result').map(row => row.outcome),
    ['waiting', 'original-mismatch', 'applied']);
  first.navigate();
  result(7, 2, 'applied');
  emit(7, {kind: 'result', outcome: 'applied', reason: 'missing-network-id'});
  assert.equal(log.at(-1).kind, 'resource-unattributed');
  assert.equal(log.at(-1).navigationGeneration, undefined);
  assert.equal(log.filter(row => row.kind === 'resource-result').length, 3);
  result(8, 2, 'applied');
  result(7, 3, 'applied');
  const records = read();
  assert.ok(records.some(row => row.kind === 'resource-local' && row.moduleId === 'missing' && row.state === 'unavailable'));
  assert.ok(records.some(row => row.kind === 'resource-page' && row.webContentsId === 7 && row.defaultResult === 'no-result'));
  assert.ok(records.some(row => row.kind === 'resource-result' && row.webContentsId === 7 && row.outcome === 'applied'));
  fs.appendFileSync(file, Buffer.alloc(512 * 1024));
  result(7, 3, 'original-unreadable');
  const retained = read();
  assert.equal(retained.length, 1);
  assert.equal(retained[0].navigationGeneration, 3);
  assert.equal(retained[0].instance, 'H1');
  assert.equal(retained[0].moduleId, 'daily');
  // A result still identifies its module, host, tab and load after earlier records rotate away.
  assert.deepEqual(JSON.parse(JSON.stringify(log.at(-1))), {kind: 'resource-result', instance: 'H1',
    webContentsId: 7, region: 'br', bridge: 'assist', target, moduleId: 'daily', resourceRegion: 'br',
    build: 'build-1', navigationGeneration: 3, outcome: 'original-unreadable'});
  first.wc.emit('destroyed');
  const count = log.length;
  result(7, 3, 'replacement-failed');
  assert.equal(log.length, count);
  assert.doesNotMatch(JSON.stringify(log), /token=private|session\.example/);
  assert.equal(second.tab.generation, 2);
});

test('probe, absent bridge, observation loss and attach failure report the available evidence', async () => {
  for (const mode of ['probe', 'no-targets', 'none', 'detached', 'failed']) {
    const {log, resources, handlers, write} = fixture();
    if (mode === 'no-targets') { resources.diagnosticTargets = []; resources.bridge = {async attach() {}}; }
    if (mode === 'none') resources.bridge = undefined;
    if (mode === 'failed') resources.bridge.attach = async () => { throw new Error('attach rejected'); };
    const probe = mode === 'probe' ? {async attach() {}} : undefined;
    const prepare = createResourceDiagnostics('H', requested, resources, probe, write);
    if (mode === 'failed') {
      await assert.rejects(open(prepare, 1), /attach rejected/);
      assert.equal(log.at(-1).attachment, 'failed');
      continue;
    }
    const {wc, navigate} = await open(prepare, 1);
    if (mode === 'probe' || mode === 'no-targets') {
      assert.equal(log.at(-1).attachment, 'attached');
      wc.debugger.emit('detach');
      navigate();
      assert.equal(log.at(-1).attachment, 'detached');
      assert.equal(log.at(-1).observation, 'debugger-detached');
    } else if (mode === 'detached') {
      handlers.get(1).onEvent({kind: 'observation', webContentsId: 1, outcome: 'detached'});
      navigate();
      assert.equal(log.at(-1).attachment, 'detached');
    } else {
      assert.equal(log.at(-1).bridge, mode);
      assert.equal(handlers.size, 0);
    }
    assert.equal(log.at(-1).defaultResult, 'no-page-evidence');
  }
});

test('failure to write a diagnostic leaves the selected bridge usable', async () => {
  const {resources, handlers} = fixture();
  const prepare = createResourceDiagnostics('H', requested, resources, undefined, () => {throw Error('write failed');});
  await open(prepare, 1);
  assert.equal(handlers.get(1).getNavigationGeneration(), 2);
});
