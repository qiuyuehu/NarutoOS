// Opt-in, real-time integration test. No URL, profile, root or duration overrides.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import electron from 'electron';
import transport from '../src/prototype/core-transport.cjs';
import { fixtureDirectory } from '../tests/helpers/artifacts.mjs';

const project = path.resolve(import.meta.dirname, '..');
const now = () => Math.round(performance.now());
const profiles = ['br-1', 'cn-1'];
const digest = value => createHash('sha256').update(value).digest('hex').slice(0, 16);
const running = child => child && child.exitCode === null && child.signalCode === null;
function alive(pid) {
  try { process.kill(pid, 0); return true; }
  catch (error) { if (error.code === 'ESRCH') return false; throw error; }
}

async function wait(label, predicate, timeout = 25000) {
  const deadline = now() + timeout;
  do {
    const result = await predicate();
    if (result) return result;
    await sleep(100);
  } while (now() < deadline);
  throw Error('Timeout: ' + label);
}

// Select trees by PID and PPID. Never collect command lines or environment variables.
function resources({ corePID, hostPID, centerPID }) {
  const table = execFileSync('/bin/ps', ['-axo', 'pid=,ppid=,rss=,%cpu='], { encoding: 'utf8' })
    .trim().split('\n').map(line => line.trim().split(/\s+/).map(Number));
  const roots = [corePID, hostPID, centerPID].filter(Boolean);
  function tree(pid) {
    const members = new Set([pid]);
    for (const parent of members) {
      for (const [id, ppid] of table) if (ppid === parent && !roots.includes(id)) members.add(id);
    }
    const rows = table.filter(([id]) => members.has(id));
    assert(rows.length === members.size && rows.every(row => row.length === 4 && row.every(Number.isFinite)));
    return { children: rows.length - 1, rssKiB: rows.reduce((n, r) => n + r[2], 0),
      cpu: +rows.reduce((n, r) => n + r[3], 0).toFixed(1) };
  }
  return { core: tree(corePID), host: tree(hostPID), center: centerPID ? tree(centerPID) : null };
}

async function exercise(ids) {
  const root = fixtureDirectory('native-core-stability-');
  console.log('Fixture', path.basename(root));
  const file = name => path.join(root, name);
  const socket = '/tmp/naruto-c-' + process.getuid() + '-' + digest(root) + '.sock';
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !key.startsWith('NARUTO_') && key !== 'ELECTRON_RUN_AS_NODE'));
  Object.assign(env, { NARUTO_C_ROOT: root, NARUTO_C_PROJECT: project, NARUTO_C_ELECTRON: electron,
    NARUTO_C_FIXTURE: '1', NARUTO_C_PACKAGED: '0', NARUTO_C_UI_CHECKS: '0' });
  const start = (role, extra = {}) => spawn(path.join(project, 'dist/prototype/native', role), [],
    { env: { ...env, ...extra }, stdio: 'ignore' });
  const core = start('core');
  let center, token, host, origin, batch, baseline, active, lastRead = 0;
  const log = (event, data = {}) => {
    const row = { at: new Date().toISOString(), ms: origin === undefined ? null : now() - origin, event, ...data };
    fs.appendFileSync(file('stability.jsonl'), JSON.stringify(row) + '\n', { mode: 0o600 });
    if (event !== 'sample' || row.index % 10 === 0) console.log(JSON.stringify(row));
  };
  function read(name) {
    try {
      const stamp = fs.statSync(file(name)).mtimeMs;
      return { stamp, value: JSON.parse(fs.readFileSync(file(name), 'utf8')) };
    } catch (error) {
      if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
    }
  }
  const request = (command, payload = {}) => transport.requestCore(socket, { v: 1, role: 'center', token, command, payload });
  async function snapshot() {
    assert(running(core), 'Core exited');
    const state = await request('snapshot');
    assert(state.fixture && state.corePID === core.pid, 'unexpected Core');
    return state;
  }
  const status = () => read('fixture-status.json');
  function centerReady() {
    const view = read('center-view.json');
    return view && Date.now() - view.stamp < 3000 && view.value.pid === center.pid &&
      view.value.hostPID === host.pid && profiles.every(id =>
        view.value.rows[id]?.endsWith(ids.includes(id) ? ' · ready' : ' · idle'));
  }
  function checkEvents() {
    const events = fs.readFileSync(file('host/events.log'), 'utf8').trim().split('\n')
      .map(line => JSON.parse(line)).filter(event => event.pid === host.pid);
    const select = kind => events.filter(e => e.kind === kind);
    assert.equal(select('host-start').length, 1);
    assert.deepEqual(select('tasks-received').flatMap(e => e.ids).sort(), [...ids].sort());
    for (const kind of ['task-registered', 'task-run']) {
      assert.deepEqual(select(kind).map(e => e.operationId).sort(), batch.items.map(i => i.operationId).sort());
    }
    for (const e of events) {
      if (e.kind.endsWith('-gone') && e.reason !== 'clean-exit') throw Error('Host process gone: ' + e.kind);
    }
  }

  async function launch(restart = false) {
    const previous = host;
    const started = now();
    let lower = started, seen, registered, ready;
    if (restart) {
      const created = await request('batch.start', { requestId: randomUUID(), profileIds: ids });
      assert.notEqual(created.id, batch.id);
      assert(!batch.items.some(i => i.operationId === created.items[0].operationId));
    } else {
      center = start('center', { NARUTO_C_TOKEN: token, NARUTO_C_AUTO_PROFILES: ids.join(',') });
    }
    await wait('registered Host and ready pages', async () => {
      const before = now();
      const state = await snapshot();
      const expected = restart ? 2 : 1;
      if (state.batches.length < expected) { lower = before; return false; }
      assert.equal(state.batches.length, expected);
      seen ??= now();
      const current = state.batches.find(b => !restart || b.id !== batch.id);
      assert.deepEqual(current.profileIds, ids);
      if (state.hostInstance) registered ??= now();
      const f = status()?.value;
      if (!state.hostInstance || f?.pid !== state.hostPID || f.instance !== state.hostInstance ||
          state.runningAccountCount !== ids.length || !ids.every(id => f.quality[id] === 'HIGH' && f.ticks[id] > 0 &&
            current.items.some(i => i.profileId === id && i.accepted && i.status === 'ready'))) return false;
      ready ??= now();
      if (!restart && (running(center) || state.centerPID)) return false;
      if (!restart) assert.equal(center.exitCode, 0);
      batch = current;
      host = { pid: f.pid, instance: f.instance };
      active = f.activeProfile;
      assert.notEqual(host.instance, previous?.instance);
      assert.notEqual(host.pid, previous?.pid);
      assert.equal(new Set(batch.items.map(i => i.operationId)).size, ids.length);
      assert.equal(batch.items.length, ids.length);
      assert.deepEqual((await request('batch.get', { id: batch.id })).batch, batch);
      log('ready', { ids, core: core.pid, host: host.pid, instance: digest(host.instance),
        batch: batch.id, operations: batch.items.map(i => i.operationId), registeredAfterSeenMs: registered - seen,
        readyAfterSeenMs: ready - seen, readyAfterLastAbsentMs: ready - lower, centerExited: !running(center) });
      return true;
    });
    lastRead = 0;
  }

  async function sample(event, detail = {}) {
    const { stamp, value: f } = await wait('fresh fixture and HIGH quality', () => {
      const row = status();
      if (!row || row.stamp <= lastRead || Date.now() - row.stamp > 2500 ||
          !ids.every(id => row.value.quality?.[id] === 'HIGH')) {
        log('recheck', { stamp: row?.stamp, high: ids.map(id => row?.value.quality?.[id] === 'HIGH') });
        return false;
      }
      return row;
    }, 3500);
    lastRead = stamp;
    const state = await snapshot();
    const reopened = detail.reopened === true;
    assert.equal(state.centerPID, reopened ? center.pid : 0);
    if (reopened) assert(running(center) && centerReady(), 'stale or incorrect Center view');
    assert.equal(state.hostPID, host.pid);
    assert.equal(state.hostInstance, host.instance);
    assert(!state.hostStopping && !state.reconciling && alive(host.pid) && !state.runtime.loginOperation);
    assert(f.pid === host.pid && f.instance === host.instance && f.exitState === 'running');
    assert.equal(state.runningAccountCount, ids.length);
    assert.equal(f.toolbar.tabCount, ids.length);
    assert.equal(f.tasks.length, ids.length);
    assert(ids.includes(f.activeProfile));
    assert.equal(f.activeProfile, active, 'unexpected active profile');
    assert.deepEqual(Object.keys(f.ticks).sort(), [...ids].sort());
    assert.equal(state.batches.length, baseline);
    assert.deepEqual(state.batches.find(b => b.id === batch.id), batch);
    for (const item of batch.items) {
      assert(item.instance === host.instance && f.tasks.some(t => t.profileId === item.profileId &&
        t.operationId === item.operationId && t.status === 'ready'));
      assert(Number.isSafeInteger(f.ticks[item.profileId]) && f.ticks[item.profileId] > 0);
    }
    for (const p of state.profiles) {
      assert.equal(p.cacheBusy, ids.includes(p.id));
      assert.equal(p.runtimeStatus, ids.includes(p.id) ? 'ready' : 'idle');
    }
    checkEvents();
    log(event, { ...detail, stamp, ageMs: Date.now() - stamp, core: state.corePID, center: state.centerPID,
      host: f.pid, instance: digest(f.instance), active: f.activeProfile, tabs: f.toolbar.tabCount,
      running: state.runningAccountCount, ticks: f.ticks, high: ids.map(id => f.quality[id] === 'HIGH') });
    if (detail.index % 10 === 0 || event === 'center-open') {
      try { log('resources', { index: detail.index, ...resources(state) }); }
      catch { log('resources-unavailable'); }
    }
    return f;
  }

  async function switchTab() {
    const before = await sample('before-click', { reopened: true });
    const target = ids.find(id => id !== before.activeProfile);
    fs.writeFileSync(file('fixture-focus'), target);
    await wait('toolbar click and both pages advancing', () => {
      const f = status()?.value;
      return f?.activeProfile === target && ids.every(id => f.ticks[id] > before.ticks[id]);
    }, 8000);
    active = target;
    await sample('after-click', { reopened: true, target });
  }

  async function observe() {
    const stalled = new Map();
    let previous = await sample('sample', { index: 0, reopened: false });
    origin = now();
    const wall = Date.now();
    for (let index = 1; index <= 120; index++) {
      const due = index * 30000;
      while (now() - origin < due) await sleep(due - (now() - origin));
      if (index === 120) await wait('post-deadline fixture', () => status()?.stamp >= wall + due, 3500);
      const current = await sample('sample', { index, reopened: index > 40 });
      const elapsed = now() - origin;
      assert(elapsed - due < 5000 && Math.abs(Date.now() - wall - elapsed) < 5000, 'sampling gap or clock change');
      for (const id of ids) {
        assert(current.ticks[id] >= previous.ticks[id], 'tick counter reset');
        if (current.ticks[id] > previous.ticks[id]) {
          if (stalled.has(id)) log('recovered', { id, sinceMs: stalled.get(id) });
          stalled.delete(id);
          continue;
        }
        log('stationary', { id, index });
        if (stalled.has(id) || index === 120) {
          const retry = await sample('progress-check', { reopened: index > 40, sinceMs: stalled.get(id) });
          assert(retry.ticks[id] > current.ticks[id], 'page stopped advancing: ' + id);
          stalled.delete(id);
        } else stalled.set(id, elapsed);
      }
      previous = current;
      if (index === 40) {
        center = start('center', { NARUTO_C_TOKEN: token });
        await wait('reopened Center', centerReady);
        await sample('center-open', { reopened: true });
      }
      if ([42, 48, 54, 60, 66, 72, 119].includes(index)) await switchTab();
      if (index === 74) {
        assert.deepEqual(await request('batch.start', { requestId: batch.id, profileIds: ids }), batch);
        await sample('replayed', { reopened: true });
      }
    }
    log('covered', { durationMs: now() - origin, wallMs: Date.now() - wall });
  }

  async function stop() {
    const state = await snapshot();
    assert(state.hostPID === host.pid && state.hostInstance === host.instance);
    fs.writeFileSync(file('fixture-stop'), '');
    await wait('normal Host exit', () => !alive(host.pid));
    const after = await snapshot();
    const final = (await request('batch.get', { id: batch.id })).batch;
    log('stopped', { pid: host.pid, running: after.runningAccountCount, states: final.items.map(i => i.status) });
    assert(!after.hostPID && !after.hostInstance && !after.hostStopping && !after.runningAccountCount);
    assert(after.profiles.every(p => !p.cacheBusy && !p.deleteBlockedReason));
    assert.deepEqual(final.items.map(i => i.operationId), batch.items.map(i => i.operationId));
    assert(final.items.every(i => i.instance === host.instance && ['closed', 'cancelled'].includes(i.status)));
    return final;
  }

  let cleanupConfirmed = false;
  try {
    await wait('Core socket', () => fs.existsSync(socket) && (token = read('capabilities.json')?.value.center));
    assert.equal((await snapshot()).batches.length, 0);
    baseline = 1;
    await launch();
    if (ids.length === 1) {
      const before = await sample('single', { index: 0 });
      await sleep(1600);
      assert((await sample('single-progress')).ticks[ids[0]] > before.ticks[ids[0]]);
    } else await observe();
    const original = await stop();
    if (ids.length === 2) {
      ids = [profiles[0]];
      baseline++;
      await launch(true);
      await wait('single account in Center', centerReady);
      await sample('restarted', { reopened: true });
      assert.deepEqual((await request('batch.get', { id: original.id })).batch, original);
      await stop();
    }
  } finally {
    if (running(center)) center.kill('SIGTERM');
    if (center) await wait('Center exit', () => !running(center), 5000);
    const latest = await snapshot().catch(() => null);
    const owner = latest?.hostPID ? { pid: latest.hostPID, instance: latest.hostInstance } : host;
    if (owner && alive(owner.pid)) {
      await wait('Host identity before fixture shutdown', () => {
        const f = status()?.value;
        return !alive(owner.pid) || (f?.pid === owner.pid && owner.instance && f.instance === owner.instance);
      }, 3500);
      if (alive(owner.pid)) {
        fs.writeFileSync(file('fixture-stop'), '');
        await wait('fixture shutdown', () => !alive(owner.pid), 10000);
      }
    }
    if (!latest) log('unconfirmed-core-state');
    if (running(core)) core.kill('SIGTERM');
    await wait('Core exit', () => !running(core), 5000);
    if (latest) {
      const service = 'cn.youye.naruto-os.test.sessions.native-core.' + path.basename(root);
      const result = execFileSync(path.join(project, 'dist/native/keychain'), [],
        { input: JSON.stringify({ action: 'delete-test', service }), timeout: 10000 });
      assert(JSON.parse(result).ok, 'synthetic session cleanup');
      cleanupConfirmed = true;
    }
    log('cleanup', { core: core.signalCode ?? core.exitCode, center: center?.signalCode ?? center?.exitCode });
  }
  assert(cleanupConfirmed, 'Core state or test session cleanup unconfirmed');
}

await exercise([profiles[0]]);
await exercise(profiles);
console.log('PASS 60-minute Host stability, replay, exit and restart');
