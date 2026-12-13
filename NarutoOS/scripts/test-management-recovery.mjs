import { fixtureDirectory } from '../tests/helpers/artifacts.mjs';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { randomUUID, createHash } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

const project = path.resolve(import.meta.dirname, '..');
const base = fixtureDirectory('native-core-recovery-');
const core = path.join(project, 'dist/prototype/native/core');
const helper = path.join(base, 'packaged-initialization');
const sources = ['Transport', 'I18n', 'Management', 'ManagementValidation', 'Packaged'];
execFileSync('/usr/bin/xcrun', ['swiftc', '-module-cache-path', path.join(project, 'dist/swift-module-cache'),
  ...sources.map(file => 'src/prototype/native/' + file + '.swift'), 'tests/packaged-initialization.swift',
  '-o', helper], { cwd: project, stdio: 'inherit' });

function sandbox(name) {
  // The session and credential services derive their names from this basename.
  const parent = path.join(base, name), root = path.join(parent, 'synthetic-' + randomUUID());
  const pointer = path.join(parent, 'data-location.json'), management = path.join(root, 'management.json');
  const env = { ...process.env, NARUTO_C_PROJECT: project, NARUTO_C_ROOT: root, NARUTO_C_ELECTRON: '/usr/bin/true',
    NARUTO_C_FIXTURE: '1', NARUTO_C_PACKAGED: '0', NARUTO_C_RUNTIME_ID: 'fixture',
    NARUTO_C_PREFERRED_LANGUAGES: '["pt-PT"]' };
  function run(mode = 'complete', status = 0) {
    const child = spawnSync(helper, [mode], { env, encoding: 'utf8', timeout: 10_000 });
    assert.equal(child.status, status, [name, mode, child.signal, child.stdout, child.stderr].join(' '));
    return child.stdout.trim();
  }
  function existing(saved) {
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(pointer, JSON.stringify({ root }));
    if (saved !== undefined) fs.writeFileSync(management, JSON.stringify(saved));
  }
  return { root, pointer, management, env, run, existing };
}
const json = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const read = file => fs.existsSync(file) ? fs.readFileSync(file) : null;

const first = { id: 'br-2', region: 'br', slot: 2, generation: 3, name: 'synthetic', extension: { preserve: 1 } };
const makeItem = () => ({ profileId: 'br-2', generation: 3, operationId: randomUUID(), status: 'ready', accepted: true });
const batch = { id: randomUUID(), items: [makeItem()] };
const legacy = {
  version: 1, revision: 17, profiles: [first], preferences: { quality: 'medium', future: ['keep'] },
  selectedByRegion: { br: 'br-2' }, deletedIds: ['cn-7'], sentinel: { preserve: true },
  batches: [{ id: randomUUID(), items: [{ ...makeItem(), profileId: 'cn-7', status: 'closed' }] }],
  mutations: { [randomUUID()]: { command: 'catalog.create', id: 'br-2' } },
};

for (const language of [undefined, null, 1, [], 'en']) {
  const test = sandbox('legacy-' + JSON.stringify(language));
  test.existing({ ...legacy, preferences: { ...legacy.preferences, language } });
  test.run();
  const saved = json(test.management);
  for (const key of ['version', 'revision', 'profiles', 'selectedByRegion', 'deletedIds', 'mutations', 'sentinel']) {
    assert.deepEqual(saved[key], legacy[key]);
  }
  assert.equal(saved.preferences.language, language === undefined ? 'pt-BR' : language === 'en' ? 'en' : 'zh-CN');
  assert.deepEqual(saved.preferences.future, ['keep']);
  assert.equal(saved.preferences.quality, 'medium');
  assert.deepEqual(saved.batches, []);
  assert.deepEqual(saved.recentBatches, legacy.batches);
  assert.deepEqual(json(path.join(test.root, 'batch-receipts', legacy.batches[0].id + '.json')), legacy.batches[0]);
  test.run();
  assert.deepEqual(json(test.management), saved);
}
console.log('PASS v1 defaults, extensions, deleted profile receipts, language fallback and restart');

// Every invalid input goes directly through the actual Core entry point. A
// crash, partial migration or silent fallback to defaults is a test failure.
const malformed = [
  ['truncated', '{'], ['array', '[]'], ['future', { version: 2 }], ['bool-version', { version: true }],
  ['revision', { revision: false }], ['unsafe-revision', { revision: 2 ** 62 }],
  ['missing-profiles', { profiles: undefined }], ['missing-batches', { batches: undefined }],
  ['prefs', { preferences: [] }], ['numeric-flag', { preferences: { muted: 1 } }],
  ['speed', { preferences: { gameSpeedRate: true } }], ['duplicate', { profiles: [first, first] }],
  ['slot', { profiles: [{ ...first, slot: 3 }] }], ['generation', { profiles: [{ ...first, generation: false }] }],
  ['delete', { profiles: [{ ...first, deleting: true }] }], ['selection', { selectedByRegion: { br: 'cn-7' } }],
  ['deleted', { deletedIds: ['br-2'] }], ['mutations', { mutations: [] }],
  ['pid', { hostPID: true }], ['instance', { hostInstance: 42 }], ['cache', { cacheOnlyHost: 1 }],
  ['items', { batches: [{ id: randomUUID() }] }], ['duplicate-batch', { batches: [batch, batch] }],
  ['duplicate-operation', { batches: [batch, { ...batch, id: randomUUID() }] }],
  ['item-status', { batches: [{ ...batch, items: [{ ...makeItem(), status: 'unexpected' }] }] }],
  ['accepted', { batches: [{ ...batch, items: [{ ...makeItem(), accepted: 1 }] }] }],
  ['old-generation', { batches: [{ ...batch, items: [{ ...makeItem(), generation: 1 }] }] }],
  ['recent', { recentBatches: [batch] }],
  ['dead-instance', {hostPID:0,hostInstance:'stale'}], ['dead-cache', {cacheOnlyHost:true}],
  ['wrong-delete', { profiles:[{...first,deleting:true,deleteRequest:Object.keys(legacy.mutations)[0]}] }],
  ['busy-delete', { profiles:[{...first,deleting:true,deleteRequest:randomUUID()}], batches:[batch] }],
];
for (const [name, patch] of malformed) {
  const test = sandbox('invalid-' + name);
  test.existing();
  const original = typeof patch === 'string' ? patch : JSON.stringify({ ...legacy, ...patch });
  fs.writeFileSync(test.management, original);
  const pointer = read(test.pointer);
  const result = spawnSync(core, [], { env: test.env, timeout: 4500, encoding: 'utf8' });
  assert.equal(result.signal, null, name + ' ' + result.stderr);
  assert.ok(result.status > 0, name + ' must fail cleanly');
  assert.doesNotMatch(result.stderr, /Fatal error|Backtrace/);
  assert.equal(fs.readFileSync(test.management, 'utf8'), original, name);
  assert.deepEqual(read(test.pointer), pointer);
  assert.deepEqual(fs.readdirSync(test.root).filter(file => file !== 'core.lock'), ['management.json'], name);
}
console.log('PASS ' + malformed.length + ' invalid management fixtures fail before Core writes associated data');

for (const phase of ['reserved', 'directoryCreated', 'bound', 'managementWritten', 'started', 'connected']) {
  const test = sandbox('interrupted-' + phase);
  test.run(phase, 42);
  const pending = json(test.pointer);
  assert.equal(pending.root, test.root);
  assert.equal(typeof pending.initializing, 'string');
  if (['managementWritten', 'started', 'connected'].includes(phase)) {
    const original = json(test.management);
    original.profiles[0].name = 'already initialized';
    fs.writeFileSync(test.management, JSON.stringify(original));
  } else {
    assert.equal(read(test.management), null);
  }
  test.run();
  assert.deepEqual(json(test.pointer), { root: test.root });
  const completed = json(test.management);
  assert.equal(completed.preferences.language, 'pt-BR');
  assert.deepEqual(completed.profiles.map(p => p.id), ['br-1', 'cn-1']);
  if (['managementWritten', 'started', 'connected'].includes(phase)) {
    assert.equal(completed.profiles[0].name, 'already initialized');
  }
  test.run();
  assert.deepEqual(json(test.management), completed);
}
console.log('PASS interrupted first launch resumes at each storage and Core boundary');

// Keep a previously archived receipt alongside a newly committed rejection.
// Only the latter's destination will be obstructed during the two failed boots.
for (const [language, title, retry, checks] of [
  ['zh-CN', 'Naruto OS 未能启动',
    '原资料已保留。请稍后重新打开应用。',
    '若仍无法启动，请检查磁盘剩余空间和资料文件夹的写入权限。请勿删除原资料。'],
  ['en', 'Naruto OS could not start',
    'Your original data has been kept. Try reopening the app later.',
    'If the app still won’t start, check the available disk space and whether you can write to the data folder. Do not delete your original data.'],
  ['pt-BR', 'Não foi possível iniciar o Naruto OS',
    'Seus dados originais foram preservados. Tente abrir o aplicativo novamente mais tarde.',
    'Se o problema persistir, verifique o espaço livre em disco e a permissão de gravação na pasta de dados. Não exclua os dados originais.'],
]) {
  const test = sandbox('archive-recovery-' + language);
  const id = randomUUID();
  test.env.NARUTO_C_TEST_BATCH_ID = id;
  test.env.NARUTO_C_MESSAGES = path.join(project, 'dist/shared/messages.json');
  test.existing({ ...legacy, preferences: { ...legacy.preferences, language } });
  const receipt = key => path.join(test.root, 'batch-receipts', key + '.json');
  const target = receipt(id), previous = receipt(legacy.batches[0].id);
  const pointer = fs.readFileSync(test.pointer);
  const boot = () => {
    const result = JSON.parse(test.run('receipt'));
    assert.equal(result.state.hostPID, 0);
    assert.equal(result.state.runningAccountCount, 0);
    assert.deepEqual(read(test.pointer), pointer);
    return result;
  };
  const { lookup, batch: committed } = boot();
  assert.deepEqual(lookup, { found: false });
  assert.equal(committed.id, id);
  assert.deepEqual(committed.profileIds, ['missing-profile']);
  assert.equal(committed.items.length, 1);
  const [item] = committed.items;
  assert.equal(item.profileId, 'missing-profile');
  assert.equal(item.status, 'rejected');
  assert.equal(item.accepted, false);
  assert.equal(item.reason, 'unknown-profile');
  assert.match(item.operationId, /^[0-9a-f-]{36}$/i);
  const saved = json(test.management);
  assert.deepEqual(saved.batches, [committed]);
  assert.deepEqual(saved.recentBatches, legacy.batches);
  assert.deepEqual(json(previous), legacy.batches[0]);
  assert.equal(fs.existsSync(target), false);
  const original = fs.readFileSync(test.management), prior = fs.readFileSync(previous);
  const runtime = path.join(test.root, 'core-runtime.json'), lastRun = fs.readFileSync(runtime);
  function preserved() {
    assert.deepEqual(read(test.management), original);
    assert.deepEqual(read(test.pointer), pointer);
    assert.deepEqual(read(previous), prior);
    assert.deepEqual(read(runtime), lastRun);
    assert.equal(fs.readFileSync(path.join(target, 'blocker'), 'utf8'), 'synthetic');
  }

  fs.mkdirSync(target);
  try {
    fs.writeFileSync(path.join(target, 'blocker'), 'synthetic');
    // Direct diagnostics and the Center connection failure are separate observations.
    const failed = spawnSync(core, [], { env: test.env, encoding: 'utf8', timeout: 4500 });
    assert.equal(failed.signal, null);
    assert.equal(failed.status, 1);
    assert.equal(failed.stderr.trim(), '启动资料读取失败');
    preserved();
    console.log('PASS direct Core exit 1, stderr:', failed.stderr.trim());
    const prompt = test.run('receipt', 2).split('\n');
    assert.deepEqual(prompt, [
      'ui.startup_incomplete_original_data_was_kept_try', language, title, retry, '', checks,
    ]);
    preserved();
    console.log('PASS Center connection and Swift localization (no window):', ...prompt);
  } finally {
    fs.renameSync(target, path.join(test.root, 'blocked-receipt-fixture'));
  }

  const recovered = boot();
  assert.deepEqual(recovered.lookup, { found: true, batch: committed });
  assert.deepEqual(recovered.batch, committed);
  assert.deepEqual(json(target), committed);
  assert.deepEqual(read(previous), prior);
  assert.deepEqual(json(test.management), { ...saved, batches: [], recentBatches: [...legacy.batches, committed] });
  const events = fs.readFileSync(path.join(test.root, 'core-events.log'), 'utf8');
  assert.equal(events.match(/ core-start /g)?.length, 4);
  assert.doesNotMatch(events, /host-spawn/);
  assert.equal(fs.existsSync(path.join(test.root, 'host')), false);
  console.log('PASS blocked archive preserves originals, restart finds and replays the same refusal without Host');
}

for (const mode of ['old-missing', 'unknown', 'broken', 'link', 'nonempty', 'swapped', 'malformed', 'unreadable']) {
  const test = sandbox(mode);
  if (mode === 'nonempty' || mode === 'swapped') {
    test.run('bound', 42);
    if (mode === 'swapped') {
      fs.renameSync(test.root, test.root + '.original');
      fs.mkdirSync(test.root);
    } else {
      fs.writeFileSync(path.join(test.root, 'unknown'), 'keep');
    }
  } else if (mode === 'unknown') {
    fs.mkdirSync(test.root, { recursive: true });
    fs.writeFileSync(path.join(test.root, 'unknown'), 'keep');
  } else {
    test.existing(['unreadable', 'link'].includes(mode) ? legacy : undefined);
    if (mode === 'malformed') fs.writeFileSync(test.management, '{');
    if (mode === 'broken') fs.writeFileSync(test.pointer, 'broken');
    if (mode === 'unreadable') fs.chmodSync(test.management, 0o000);
    if (mode === 'link') {
      fs.renameSync(test.management, test.management + '.original');
      fs.symlinkSync(test.management + '.original', test.management);
    }
  }
  const pointer = read(test.pointer);
  const original = mode === 'unreadable' ? Buffer.from(JSON.stringify(legacy)) : read(test.management);
  try { test.run('complete', 2); }
  finally { if (mode === 'unreadable') fs.chmodSync(test.management, 0o600); }
  assert.deepEqual(read(test.pointer), pointer);
  assert.deepEqual(read(test.management), original);
  if (mode === 'unknown' || mode === 'nonempty') assert.equal(fs.readFileSync(path.join(test.root, 'unknown'), 'utf8'), 'keep');
}
console.log('PASS uncertain ownership, invalid pointers, unreadable and missing data are preserved');

// An answering Core with a protocol or capacity error must never be replaced.
for (const bad of ['malformed', 'capacity']) {
  const test = sandbox('probe-' + bad);
  test.existing(legacy);
  fs.writeFileSync(path.join(test.root, 'capabilities.json'), JSON.stringify({ center: 'synthetic' }));
  const hash = createHash('sha256').update(test.root).digest('hex').slice(0, 16);
  const server = net.createServer(front => front.once('data', () => {
    front.end(bad === 'malformed' ? '{\n' : JSON.stringify({ ok: false, messageRef: 'ui.message_too_large' }) + '\n');
  }));
  server.listen('/tmp/naruto-c-' + process.getuid() + '-' + hash + '.sock');
  await once(server, 'listening');
  try {
    const child = spawn(helper, ['probe'], { env: test.env, timeout: 5000, stdio: 'ignore' });
    const [code, signal] = await once(child, 'exit');
    assert.equal(signal, null);
    assert.ok([2, 3].includes(code), 'protocol failure must not invoke another Core');
  } finally { server.close(); }
}
console.log('PASS startup propagates an answering Core’s protocol and capacity errors');
console.log(base);
