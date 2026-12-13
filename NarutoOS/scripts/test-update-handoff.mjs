import { fixtureDirectory } from '../tests/helpers/artifacts.mjs';
// Core-side update handoff wiring: preparing an update blocks new game
// requests, stale reports cannot cancel a handoff, and cancelling
// restores normal operation. Uses an isolated fixture root only.
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { spawn } from 'node:child_process';
const project = path.resolve(import.meta.dirname, '..');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(fn) { for (let i = 0; i < 200; i += 1) { try { const value = await fn(); if (value) return value; } catch {} await pause(100); } throw new Error('timeout'); }
function rpc(root, socket, role, command, payload = {}) {
  const token = JSON.parse(fs.readFileSync(path.join(root, 'capabilities.json')))[role];
  return exchange(socket, { v: 1, role, token, command, payload });
}
function exchange(socket, request) {
  return new Promise((resolve, reject) => {
    let data = '';
    const client = net.createConnection(socket);
    client.setEncoding('utf8');
    const timer = setTimeout(() => { client.destroy(); reject(new Error('IPC timeout')); }, 3000);
    client.on('error', error => { clearTimeout(timer); reject(error); });
    client.on('end', () => {
      clearTimeout(timer);
      if (!data.includes('\n')) reject(new Error('IPC ended without a reply'));
    });
    client.on('connect', () => client.write(JSON.stringify(request) + '\n'));
    client.on('data', bytes => {
      data += bytes;
      if (!data.includes('\n')) return;
      clearTimeout(timer); client.end();
      const reply = JSON.parse(data.split('\n')[0]);
      if (reply.ok) resolve(reply.value); else { const error = new Error(reply.message); error.code = reply.code; reject(error); }
    });
  });
}

// A one-shot relay receives a full cancellation. Either withhold the request
// or wait for Core's success and drop the reply. The caller sees EOF in both cases.
async function interruptCancel(root, socket, drop) {
  assert.ok(drop === 'request' || drop === 'reply');
  const relay = net.createServer();
  const address = socket + '.cancel';
  relay.listen(address);
  await once(relay, 'listening');
  let front;
  async function intercept() {
    const signal = AbortSignal.timeout(5000);
    [front] = await once(relay, 'connection', { signal });
    const lines = createInterface({ input: front });
    const [line] = await once(lines, 'line', { signal });
    const request = JSON.parse(line);
    assert.equal(request.role, 'center');
    assert.equal(request.command, 'update.cancel');
    assert.deepEqual(request.payload, {});
    if (drop === 'reply') await exchange(socket, request);
    front.end();
  }
  try {
    fs.chmodSync(address, 0o600);
    await Promise.all([
      intercept(),
      assert.rejects(rpc(root, address, 'center', 'update.cancel'), /IPC ended without a reply/),
    ]);
  } finally {
    front?.destroy();
    relay.close();
  }
}
// Use a fresh Core for each scenario. A and B are live fixture processes.
// Their PIDs model RPC ordering only. Neither process runs the desktop Center.
async function exercise(label, scenario) {
  const root = fixtureDirectory('native-core-update-handoff-');
  const env = { ...process.env, NARUTO_C_ROOT: root, NARUTO_C_PROJECT: project,
    // If update mode ever stops suppressing center.ensure, fail without launching a real Center.
    NARUTO_C_CENTER_EXECUTABLE: path.join(root, 'center-spawn-forbidden'),
    NARUTO_C_ELECTRON: '/usr/bin/true', NARUTO_C_FIXTURE: '1', NARUTO_C_PACKAGED: '0' };
  const socket = '/tmp/naruto-c-' + process.getuid() + '-' + crypto.createHash('sha256').update(root).digest('hex').slice(0, 16) + '.sock';
  const results = [];
  function check(name, value) { assert(value, name); results.push(name); console.log('PASS ' + name); }
  const request = (role, command, payload) => rpc(root, socket, role, command, payload);
  const center = (command, payload) => request('center', command, payload);
  const core = spawn(path.join(project, 'dist/prototype/native/core'), [], { env, stdio: ['ignore', 'ignore', 'pipe'] });
  const stopped = once(core, 'exit');
  core.stderr.on('data', chunk => process.stderr.write(chunk));
  try {
    assertIdle(await until(() => center('snapshot')));
    await scenario({ request, center, check, corePID: core.pid, interrupt: drop => interruptCancel(root, socket, drop) });
    fs.writeFileSync(path.join(root, 'results.json'), JSON.stringify({ ok: true, label, results }, null, 2));
  } catch (error) {
    fs.writeFileSync(path.join(root, 'results.json'), JSON.stringify({ ok: false, label, results, error: String(error) }, null, 2));
    console.error(label, error);
    process.exitCode = 1;
  } finally {
    if (core.exitCode === null && core.signalCode === null) core.kill('SIGTERM');
    await stopped;
    console.log('交接检查目录：' + root);
  }
}

await exercise('original handoff without registration', async ({ request, check }) => {
  check('update mode starts idle', (await request('center', 'snapshot')).update.mode === false);
  const prepared = await request('center', 'update.prepare');
  check('prepare enters update mode', prepared.update.mode === true && prepared.update.handoff.state === 'prepared');
  let rejected = '';
  try { await request('center', 'batch.start', { requestId: crypto.randomUUID(), profileIds: ['br-1'] }); } catch (error) { rejected = error.code || error.message; }
  check('new game requests are rejected during an update', rejected === 'update.in_progress');
  await assert.rejects(request('host', 'host.updateHandoff', { instance: '', state: 'cancelled' }));
  check('an unregistered host cannot cancel handoff', (await request('center', 'snapshot')).update.handoff.state === 'prepared');
  const ensured = await request('host', 'center.ensure', {});
  check('centre is not respawned during an update', ensured.centerPID === 0);
  await request('center', 'update.quitHost', {});
  check('quit request records host exit', (await request('center', 'snapshot')).update.handoff.state === 'host-exited');
  const cancelled = await request('center', 'update.cancel');
  check('cancel clears update mode', cancelled.update.mode === false);
  const batch = await request('center', 'batch.start', { requestId: crypto.randomUUID(), profileIds: ['br-1'] });
  check('normal game requests resume after cancel', batch.profileIds[0] === 'br-1');
  let doublePrepare = '';
  await request('center', 'update.prepare');
  try { await request('center', 'update.prepare'); } catch (error) { doublePrepare = error.code || error.message; }
  check('a second update cannot start', doublePrepare === 'update.in_progress');
  await request('center', 'update.cancel');
});

function assertIdle(state, pid = 0) {
  assert.equal(state.centerPID, pid);
  assert.deepEqual(state.centerIntent, {});
  assert.equal(state.update.mode, false);
  assert.deepEqual(state.update.handoff, {});
}

async function prepareWithIntent({ center, request }, pid) {
  assert.equal((await center('center.open', { pid })).centerPID, pid);
  const prepared = await center('update.prepare');
  assert.equal(prepared.update.mode, true);
  assert.equal(prepared.update.handoff.state, 'prepared');
  const { centerIntent } = await request('host', 'center.ensure', { page: 'settings' });
  assert.equal(centerIntent.page, 'settings');
  assert.ok(typeof centerIntent.id === 'string' && centerIntent.id.length > 0);
  return centerIntent;
}

const batch = () => ({ requestId: crypto.randomUUID(), profileIds: ['br-1'] });
async function blocked(center) {
  const launch = batch();
  await assert.rejects(center('batch.start', launch), { code: 'update.in_progress' });
  assert.deepEqual(await center('batch.get', { id: launch.requestId }), { found: false });
}

async function resumed(center) {
  const launch = batch();
  const receipt = await center('batch.start', launch);
  assert.equal(receipt.id, launch.requestId);
  assert.equal(receipt.items.length, 1);
  assert.equal(receipt.items[0].profileId, 'br-1');
  assert.equal(receipt.items[0].status, 'pending');
}
const actors = [0, 1].map(() => spawn('/bin/cat', [], { stdio: ['pipe', 'ignore', 'ignore'] }));
const exited = actors.map(actor => once(actor, 'exit'));
try {
  const [a, b] = actors.map(actor => actor.pid);
  assert.ok(a > 1 && b > 1 && a !== b);
  await exercise('superseded center', async fixture => {
    const { center, check } = fixture;
    assert.equal((await center('center.open', { pid: a })).centerPID, a);
    const intent = await prepareWithIntent(fixture, b);
    const snapshots = [];
    for (let attempt = 1; attempt <= 2; attempt++) {
      assert.deepEqual(await center('center.closed', { pid: a }), {});
      const state = await center('snapshot');
      check('stale close ' + attempt + ' keeps B registered', state.centerPID === b);
      assert.deepEqual(state.centerIntent, intent);
      snapshots.push({ mode: state.update.mode, state: state.update.handoff.state });
    }
    const launch = await center('batch.start', batch()).then(() => 'accepted', error => error.code);
    assert.deepEqual({ snapshots, launch }, {
      snapshots: [{ mode: true, state: 'prepared' }, { mode: true, state: 'prepared' }],
      launch: 'update.in_progress',
    });
    check('B can continue the handoff with launches still blocked',
      (await center('update.quitHost')).update.handoff.state === 'host-exited');
  });

  await exercise('host already exited', async fixture => {
    const { center, check } = fixture;
    const intent = await prepareWithIntent(fixture, b);
    const before = await center('update.quitHost');
    assert.equal(before.hostPID, 0);
    assert.equal(before.update.handoff.state, 'host-exited');
    await center('center.closed', { pid: a });
    const state = await center('snapshot');
    assert.equal(state.centerPID, b);
    assert.deepEqual(state.centerIntent, intent);
    assert.deepEqual(state.update, before.update);
    check('stale close preserves host-exited', state.update.mode === true);
  });

  await exercise('current center closes', async fixture => {
    const { center, check } = fixture;
    await prepareWithIntent(fixture, b);
    assert.deepEqual(await center('center.closed', { pid: b }), {});
    assertIdle(await center('snapshot'));
    check('current close clears registration and intent and permits a new update',
      (await center('update.prepare')).update.handoff.state === 'prepared');
  });

  await exercise('unregistered close', async ({ center, check }) => {
    const prepared = await center('update.prepare');
    assert.equal(prepared.centerPID, 0);
    await center('center.closed', { pid: a });
    const state = await center('snapshot');
    check('unregistered close preserves preparation', state.update.mode && state.update.handoff.state === 'prepared');
    assertIdle(await center('update.cancel'));
  });

  await exercise('invalid PID and explicit cancellation', async fixture => {
    const { center, check } = fixture;
    const intent = await prepareWithIntent(fixture, b);
    for (const pid of [undefined, null, false, -1, 0, 1, 1.5, 2 ** 31, String(b)]) {
      await assert.rejects(center('center.closed', { pid }), { code: 'ui.missing_field' });
    }
    const state = await center('snapshot');
    assert.equal(state.centerPID, b);
    assert.deepEqual(state.centerIntent, intent);
    check('malformed close is rejected without cancellation', state.update.mode && state.update.handoff.state === 'prepared');
    const cancelled = await center('update.cancel');
    assert.deepEqual(cancelled.centerIntent, intent);
    assert.equal(cancelled.centerPID, b);
    assert.equal(cancelled.update.mode, false);
    assert.deepEqual(cancelled.update.handoff, {});
    await center('center.closed', { pid: a });
    const idle = await center('snapshot');
    assert.equal(idle.centerPID, b);
    assert.deepEqual(idle.centerIntent, intent);
    assert.deepEqual(idle.update, cancelled.update);
    check('explicit cancel keeps B and resumes launches despite an idle stale close',
      (await center('batch.start', batch())).profileIds[0] === 'br-1');
  });

  await exercise('replacement after interrupted preparation', async ({ center, check }) => {
    // Model a lost close, then the explicit cancellation issued at packaged startup.
    await center('center.open', { pid: a });
    await center('update.prepare');
    const next = await center('center.open', { pid: b });
    assert.equal(next.centerPID, b);
    check('registration alone leaves an interrupted update pending', next.update.mode && next.update.handoff.state === 'prepared');
    assertIdle(await center('update.cancel'), b);
    await resumed(center);
  });

  await exercise('lost startup cancellation', async ({ center, check, corePID, interrupt }) => {
    await center('center.open', { pid: a });
    await center('update.prepare');
    await center('center.open', { pid: b });
    await interrupt('request');
    const state = await center('snapshot');
    assert.equal(state.corePID, corePID);
    assert.equal(state.centerPID, b);
    assert.equal(state.update.mode, true);
    assert.equal(state.update.handoff.state, 'prepared');
    await blocked(center);
    const refreshed = await center('center.open', { pid: b });
    await blocked(center);
    check('a lost cancel keeps launches blocked through another registration',
      refreshed.centerPID === b && refreshed.update.mode === true);
    await center('center.closed', { pid: b });
    assertIdle(await center('snapshot'));
    assertIdle(await center('center.open', { pid: a }), a);
    await resumed(center);
    check('current close and reopen restore launches on the same Core', (await center('snapshot')).corePID === corePID);
  });

  await exercise('lost cancellation reply', async ({ center, check, corePID, interrupt }) => {
    await center('center.open', { pid: a });
    await center('update.prepare');
    const before = await center('center.open', { pid: b });
    assert.equal(before.centerPID, b);
    assert.equal(before.update.mode, true);
    assert.equal(before.update.handoff.state, 'prepared');
    await interrupt('reply');
    const idle = await center('snapshot');
    assertIdle(idle, b);
    check('an independent snapshot confirms cancellation despite EOF', idle.corePID === corePID);
    const next = await center('update.prepare');
    assert.equal(next.update.handoff.state, 'prepared');
    await center('center.closed', { pid: a });
    const state = await center('snapshot');
    assert.equal(state.centerPID, b);
    assert.deepEqual(state.update, next.update);
    await blocked(center);
    check('the next round survives a late close from the previous PID', state.update.mode === true);
    assertIdle(await center('update.cancel'), b);
    await resumed(center);
  });
} finally {
  for (const actor of actors) actor.stdin.end();
  await Promise.all(exited);
}
