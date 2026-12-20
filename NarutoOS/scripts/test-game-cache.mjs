import { coreChildren } from './launcher-run.mjs';
import { fixtureDirectory } from '../tests/helpers/artifacts.mjs';
import { createProfile } from '../tests/fixtures/native-core/login-slots.mjs';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import electron from 'electron';

// End-to-end cache checks against real Electron 11 persistent sessions. All
// profile data, cookies and cache entries live under one generated test root.
const project = path.resolve(import.meta.dirname, '..');
const root = fixtureDirectory('native-core-game-cache-');
const helper = path.join(project, 'scripts/fixtures/game-cache-electron.js');
const socket = `/tmp/naruto-c-${process.getuid()}-${crypto.createHash('sha256').update(root).digest('hex').slice(0, 16)}.sock`;
const env = {
  ...process.env,
  NARUTO_C_ROOT: root,
  NARUTO_C_PROJECT: project,
  NARUTO_C_ELECTRON: electron,
  NARUTO_C_FIXTURE: '1',
  NARUTO_C_UI_CHECKS: 'cache',
  NARUTO_CACHE_USER_DATA: path.join(root, 'host'),
};
delete env.NARUTO_C_AUTO_PROFILES;
env.NARUTO_C_PREFERRED_LANGUAGES='["zh-CN"]';
delete env.ELECTRON_RUN_AS_NODE;

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
const results = [];
const check = (name, condition) => { assert(condition, name); results.push(name); console.log('PASS', name); };
const read = name => JSON.parse(fs.readFileSync(path.join(root, name), 'utf8'));
const exec = promisify(execFile);
const children = [];
const owned = coreChildren();
let server;
let core;
let hostPID;
let centerPID;
let coreError = '';
const cancellation = new AbortController();
for (const signal of ['SIGTERM','SIGINT','SIGHUP']) process.on(signal, () => {
  process.exitCode = 1;
  cancellation.abort(Error(signal));
  for (const child of children) if (child !== core && child.exitCode === null && !child.signalCode) child.kill('SIGTERM');
});

async function until(fn, timeout = 25000) {
  const start = Date.now();
  let last;
  while (Date.now() - start < timeout) {
    cancellation.signal.throwIfAborted();
    try { const value = await fn(); if (value) return value; } catch (error) { last = error; }
    await pause(100);
  }
  throw new Error(`等待条件超时 ${last?.message || ''}`);
}

function request(command, payload = {}, options = {}) {
  if (command !== 'snapshot') cancellation.signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    let text = '';
    let token;
    try { token = read('capabilities.json')[options.role || 'center']; }
    catch (error) { reject(error); return; }
    const connection = net.createConnection(socket);
    const timer = setTimeout(() => { connection.destroy(); reject(new Error(`IPC timeout: ${command}`)); }, options.timeout ?? 5000);
    connection.on('connect', () => connection.write(JSON.stringify({
      v: 1, role: options.role || 'center', token, command, payload,
    }) + '\n'));
    connection.on('data', chunk => {
      text += chunk;
      if (!text.includes('\n')) return;
      clearTimeout(timer);
      connection.end();
      const response = JSON.parse(text.split('\n')[0]);
      if (response.ok) owned.remember(core, response.value?.centerPID, response.value?.hostPID);
      if (!response.ok && !options.allowError) reject(Object.assign(new Error(response.message), {code:response.code}));
      else resolve(options.allowError ? response : response.value);
    });
    connection.on('error', error => { clearTimeout(timer); reject(error); });
  });
}

async function runElectron(mode, userData = env.NARUTO_CACHE_USER_DATA) {
  cancellation.signal.throwIfAborted();
  const child = spawn(electron, [helper, mode], {
    env: { ...env, NARUTO_CACHE_USER_DATA: userData, NARUTO_CACHE_FIXTURE_URL: `http://127.0.0.1:${server.address().port}/` },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  children.push(child);
  let stdout = '', stderr = '';
  child.stdout.on('data', chunk => { stdout += chunk; });
  child.stderr.on('data', chunk => { stderr += chunk; });
  const code = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', resolve);
  });
  if (code !== 0) throw new Error(`Electron fixture ${mode} exited ${code}: ${stderr}`);
  const line = stdout.trim().split('\n').at(-1);
  try { return JSON.parse(line); } catch { throw new Error(`Electron fixture ${mode} returned invalid JSON: ${stdout} ${stderr}`); }
}

function cacheRows(snapshot) { return snapshot.gameCache || []; }
function row(snapshot, profileId) { return cacheRows(snapshot).find(item => item.profileId === profileId); }
async function queryUntil(profileId, status) {
  return until(async () => {
    const snapshot = await request('snapshot');
    hostPID = snapshot.hostPID || hostPID;
    const item = row(snapshot, profileId);
    return item?.status === status ? { snapshot, item } : null;
  });
}

try {
  const { createServer } = await import('node:http');
  server = createServer((req, res) => {
    const pathname = new URL(req.url, 'http://127.0.0.1').pathname;
    if (pathname === '/') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.end('<!doctype html><meta charset="utf-8"><button class="login_btn">fixture login</button>');
      return;
    }
    const match = pathname.match(/^\/(seed|inspect)\/(br-1|br-2|cn-1)$/);
    if (match) {
      const [, mode, id] = match;
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      const storage = `naruto-cache-${id}`;
      const body = mode === 'seed'
        ? `<!doctype html><meta charset="utf-8"><script>document.cookie=${JSON.stringify(`fixture_login=${id}; Path=/; Max-Age=86400`)};localStorage.setItem('naruto-cache-fixture',${JSON.stringify(storage)});window.fixtureReady=fetch('/asset/${id}').then(r=>r.text()).then(t=>{document.title=t.length?'seeded':'empty';return true});</script>`
        : `<!doctype html><meta charset="utf-8"><script>document.title='inspect';</script>`;
      res.end(body);
      return;
    }
    const asset = pathname.match(/^\/asset\/(br-1|br-2|cn-1)$/);
    if (asset) {
      const id = asset[1];
      const sizes = { 'br-1': 96, 'br-2': 80, 'cn-1': 64 };
      const bytes = Buffer.alloc(sizes[id] * 1024, id === 'br-1' ? 0x42 : id === 'br-2' ? 0x44 : 0x43);
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'public, max-age=86400', 'Content-Length': bytes.length });
      res.end(bytes);
      return;
    }
    res.writeHead(404, { 'Cache-Control': 'no-store' });
    res.end('not found');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  env.NARUTO_C_LOGIN_FIXTURE = `http://127.0.0.1:${server.address().port}/`;

  // Seed actual Chromium HTTP cache entries and persistent login state before
  // the Core starts the production cache-only Electron host.
  const seeded = await runElectron('seed');
  const legacyData = path.join(root, 'simulated-legacy', 'host');
  const legacySeed = await runElectron('seed', legacyData);
  assert(legacySeed.records['br-1'].bytes >= 48 * 1024);
  for (const id of ['br-1', 'br-2', 'cn-1']) {
    check(`${id} fixture populated a real Electron HTTP cache`, seeded.records[id].bytes >= 48 * 1024);
    check(`${id} fixture persisted its login cookie and site storage`, seeded.records[id].cookie.includes(`fixture_login=${id}`) && seeded.records[id].localStorage === `naruto-cache-${id}`);
  }

  cancellation.signal.throwIfAborted();
  core = spawn(path.join(project, 'dist/prototype/native/core'), [], { env, stdio: ['ignore', 'ignore', 'pipe'] });
  children.push(core);
  core.stderr.on('data', chunk => { coreError += chunk; });
  await until(() => fs.existsSync(path.join(root, 'capabilities.json')));
  const initialSnapshot = await request('snapshot');
  const extraProfile = await createProfile(request, {
    requestId: crypto.randomUUID(), revision: initialSnapshot.revision, region: 'br', name: '隔离缓存档案', serverNote: '',
  });
  const afterCreation = await request('snapshot');
  check('pre-existing br-2 is reserved for identity confirmation before any game host starts',
    afterCreation.hostPID === 0 && afterCreation.profiles.find(p => p.id === 'br-2')?.identityNeedsConfirmation);
  check('the new profile gets an unused slot', extraProfile.id === 'br-3');
  await request('center.ensure');
  await until(() => {
    if (!fs.existsSync(path.join(root, 'center-view.json'))) return false;
    centerPID = read('center-view.json').pid;
    owned.remember(core, centerPID);
    return centerPID > 0;
  });
  const initialBr = await until(async () => {
    const uiFile = path.join(root, 'ui-check.json');
    const ui = fs.existsSync(uiFile) ? read('ui-check.json') : null;
    if (ui?.ok === false) return { error: ui.error };
    const snapshot = await request('snapshot');
    hostPID = snapshot.hostPID || hostPID;
    const item = row(snapshot, 'br-1');
    return snapshot.runtime?.cacheOnly === true && item?.status === 'ready' && item.bytes > 0
      ? { snapshot, item } : null;
  });
  assert(!initialBr.error, initialBr.error);
  const initialBr2 = await queryUntil('br-2', 'ready');
  const initialCn = await queryUntil('cn-1', 'ready');
  check('opening the cache panel starts the real Electron host without windows or game tasks', initialBr.snapshot.runtime?.windowCount === 0 && initialBr.snapshot.hostPID > 0 && initialBr.snapshot.batches.every(batch => batch.items.every(item => ['closed', 'rejected', 'interrupted'].includes(item.status))));
  check('Core reports per-slot and per-region cache sizes', initialBr.item.bytes >= 48 * 1024 && initialBr2.item.bytes >= 48 * 1024 && initialCn.item.bytes >= 32 * 1024);

  const uiResult = await until(() => fs.existsSync(path.join(root, 'ui-check.json')) ? read('ui-check.json') : null, 30000);
  check('native settings and sidebar clicks reach the WK cache panel, which can cancel and confirm a clear', uiResult.ok === true && uiResult.nativeSettingsCacheClick === true && uiResult.before.endsWith(' MiB') && uiResult.before !== '0.0 MiB' && uiResult.after === '无缓存');
  const afterUIClear = await request('cache.query', {});
  const uiClearedBr = await queryUntil('br-1', 'ready');
  const uiRetainedBr2 = await queryUntil('br-2', 'ready');
  const uiRetainedCn = await queryUntil('cn-1', 'ready');
  check('WK clear updates only its target in the Core snapshot', uiClearedBr.item.bytes === 0 && uiRetainedBr2.item.bytes >= 48 * 1024 && uiRetainedCn.item.bytes >= 32 * 1024 && afterUIClear.profiles.length === 4);
  assert.deepEqual(uiClearedBr.snapshot.preferences, initialBr.snapshot.preferences);
  check('WK cache management preserves launcher preferences', true);
  const legacyAfterClear = await runElectron('inspect', legacyData);
  check('cache clear leaves the same slot in another data directory untouched',
    legacyAfterClear.records['br-1'].bytes >= 48 * 1024);

  const optIn = async id => {
    const accepted = await request('cache.clear', { id, clearLoginSession: true });
    check(id + ' explicitly accepts sign-out', row(accepted, id)?.clearLoginSession === true);
    const finished = await queryUntil(id, 'ready');
    check(id + ' confirms session removal', finished.item.loginSessionCleared === true && finished.item.bytes === 0);
    assert.deepEqual(finished.snapshot.preferences, initialBr.snapshot.preferences);
  };
  await optIn('br-1');
  // Let the cache-only Electron process release the isolated data directory,
  // then seed again so active-login queries can measure a non-empty BR cache.
  if (hostPID && alive(hostPID)) {
    await until(() => !alive(hostPID), 25000);
    hostPID = undefined;
  }
  const afterSignOut = await runElectron('inspect');
  check('cache-only sign-out preserves preferences, sibling and other region',
    !afterSignOut.records['br-1'].cookie && afterSignOut.records['br-1'].localStorage === 'naruto-cache-br-1' &&
    ['br-2', 'cn-1'].every(id => afterSignOut.records[id].cookie.includes('fixture_login=' + id)));
  const uiRedownload = await runElectron('seed');
  check('test fixture repopulates the UI-cleared HTTP cache', uiRedownload.records['br-1'].bytes >= 48 * 1024);
  const reloadedCache = await request('cache.query', {});
  hostPID = reloadedCache.hostPID || undefined;
  const reloadedBr = await queryUntil('br-1', 'ready');
  check('Core sees HTTP data fetched after the UI clear', reloadedBr.item.bytes >= 48 * 1024);

  // A BR fixture login is local-only. It verifies that pending normal work tells
  // the cache-only host to leave, then launches the ordinary host for that task.
  const fixtureBatch = await request('batch.start', { requestId: crypto.randomUUID(), profileIds: ['br-1'] });
  const normalHost = await until(async () => {
    const snapshot = await request('snapshot');
    const item = snapshot.batches.flatMap(batch => batch.items).find(task => task.profileId === 'br-1');
    if (snapshot.hostPID && snapshot.runtime?.cacheOnly === false && item && ['login-required', 'loading'].includes(item.status)) {
      hostPID = snapshot.hostPID;
      return { snapshot, item };
    }
    return null;
  }, 30000);
  check('pending local login hands off cache-only host to the ordinary Electron host', fixtureBatch.items[0].status === 'pending' && normalHost.item.status !== 'ready');
  const busyRead = await request('cache.query', {});
  const busyBr = await queryUntil('br-1', 'ready');
  const busyBr2 = await queryUntil('br-2', 'ready');
  const busyCn = await queryUntil('cn-1', 'ready');
  check('cache size queries remain available while a local login task is active', busyBr.item.bytes >= 48 * 1024 && busyBr2.item.bytes >= 48 * 1024 && busyCn.item.bytes >= 32 * 1024 && busyRead.profiles.some(profile => profile.id === 'br-1'));
  const busyClear = await request('cache.clear', { id: 'br-1' }, { allowError: true });
  check('Core refuses to clear a profile with an active login task', busyClear.ok === false);

  check('busy sign-out is rejected', !(await request('cache.clear', { id: 'br-1', clearLoginSession: true }, { allowError: true })).ok);
  check('non-boolean sign-out is rejected', !(await request('cache.clear', { id: 'cn-1', clearLoginSession: 1 }, { allowError: true })).ok);
  const invalid = await request('cache.clear', { id: 'xx-1' }, { allowError: true });
  check('unknown profile cache clear is rejected without changing registered profiles', invalid.ok === false && (await request('snapshot')).profiles.length === 4);

  // The other profile is free, so it can be cleared while the BR login remains
  // active. The busy profile's previously measured size remains available.
  const cleared = await request('cache.clear', { id: 'cn-1' });
  const clearState = await queryUntil('cn-1', 'ready');
  const afterClear = await queryUntil('br-1', 'ready');
  check('per-profile clear removes only the selected HTTP cache during another profile login', clearState.item.bytes === 0 && afterClear.item.bytes >= 48 * 1024);
  check('clear preserves both account records and the busy profile cache size', clearState.snapshot.profiles.some(profile => profile.id === 'br-1') && clearState.snapshot.profiles.some(profile => profile.id === 'cn-1') && afterClear.item.bytes > 0);
  assert(cleared.profiles.some(profile => profile.id === 'cn-1'));
  const sameRegionClear = await request('cache.clear', { id: 'br-2' });
  const clearedBr2 = await queryUntil('br-2', 'ready');
  const retainedBr1 = await queryUntil('br-1', 'ready');
  check('clearing one slot leaves another slot in the same region untouched', clearedBr2.item.bytes === 0 && retainedBr1.item.bytes >= 48 * 1024);
  assert(sameRegionClear.profiles.some(profile => profile.id === 'br-1') && sameRegionClear.profiles.some(profile => profile.id === 'br-2'));

  await optIn('cn-1');
  // Stop only the test host via its existing fixture control so the Electron
  // helper can reopen the same persistent partitions without a profile lock.
  if (hostPID && alive(hostPID)) {
    fs.writeFileSync(path.join(root, 'fixture-stop'), '');
    await until(() => !alive(hostPID));
    hostPID = undefined;
  }
  const inspected = await runElectron('inspect');
  check('ordinary host signs out only CN and keeps its preferences', !inspected.records['cn-1'].cookie &&
    inspected.records['cn-1'].localStorage === 'naruto-cache-cn-1');
  for (const id of ['br-1', 'br-2']) {
    check(`${id} cookie and localStorage survive HTTP cache clearing`, inspected.records[id].cookie.includes(`fixture_login=${id}`) && inspected.records[id].localStorage === `naruto-cache-${id}`);
  }

  // Refill both profiles through a second isolated Electron session. A following
  // production Core query must see those newly cached HTTP responses.
  const redownload = await runElectron('seed');
  check('fixture redownload repopulates cleared profile caches', redownload.records['cn-1'].bytes >= 32 * 1024 && redownload.records['br-2'].bytes >= 48 * 1024);
  const refreshed = await request('cache.query', {});
  hostPID = refreshed.hostPID;
  const redownloaded = await queryUntil('cn-1', 'ready');
  const redownloadedBr2 = await queryUntil('br-2', 'ready');
  check('Core observes the redownloaded HTTP cache', redownloaded.item.bytes >= 32 * 1024 && redownloadedBr2.item.bytes >= 48 * 1024);

  // Hold the real host's dispatched clear so duplicate clear, deletion and
  // launch races can be asserted while Core still owns the operation.
  fs.writeFileSync(path.join(root, 'fixture-cache-delay'), 'hold');
  await request('cache.clear', { id: 'cn-1' });
  const gated = await until(async () => {
    const snapshot = await request('snapshot');
    const profile = snapshot.profiles.find(item => item.id === 'cn-1');
    return row(snapshot, 'cn-1')?.status === 'clearing' ? { snapshot, profile } : null;
  });
  check('clear marks the selected profile busy while Electron is gated', gated.profile.cacheBusy === true);
  const duplicateClear = await request('cache.clear', { id: 'cn-1' }, { allowError: true });
  check('same-profile duplicate clear is rejected while the first clear is pending', duplicateClear.ok === false);
  const launchRace = await request('batch.start', { requestId: crypto.randomUUID(), profileIds: ['cn-1'] });
  check('same-profile launch is refused while cache clear is pending', launchRace.items[0]?.status === 'rejected');
  const deleteRace = await request('catalog.delete', {
    requestId: crypto.randomUUID(), revision: gated.snapshot.revision, id: 'cn-1',
  }, { allowError: true });
  check('same-profile deletion is refused while cache clear is pending', deleteRace.ok === false);
  fs.unlinkSync(path.join(root, 'fixture-cache-delay'));
  const racedClear = await queryUntil('cn-1', 'ready');
  check('the gated cache clear completes after releasing the host', racedClear.item.bytes === 0);

  // A killed cache-only host must release its owned clear request and profile
  // mutex. The retry is issued only after Core reports the interrupted job.
  fs.writeFileSync(path.join(root, 'fixture-cache-delay'), 'hold');
  await request('cache.clear', { id: 'br-1' });
  const hostOwnedClear = await until(async () => {
    const snapshot = await request('snapshot');
    const profile = snapshot.profiles.find(item => item.id === 'br-1');
    return row(snapshot, 'br-1')?.status === 'clearing' && profile?.cacheBusy ? snapshot : null;
  });
  await pause(700); // allow the cache-only host to receive the dispatched job
  const abandonedHost = hostPID || hostOwnedClear.hostPID;
  assert(abandonedHost > 0 && alive(abandonedHost), 'fixture cache host should own the delayed clear');
  process.kill(abandonedHost, 'SIGTERM');
  await until(() => !alive(abandonedHost));
  hostPID = undefined;
  fs.unlinkSync(path.join(root, 'fixture-cache-delay'));
  const abandoned = await until(async () => {
    const snapshot = await request('snapshot');
    const profile = snapshot.profiles.find(item => item.id === 'br-1');
    return row(snapshot, 'br-1')?.status === 'error' && profile?.cacheBusy === false ? snapshot : null;
  });
  check('cache-only host exit turns an owned clear into an error and releases cacheBusy', abandoned.profiles.find(profile => profile.id === 'br-1').cacheBusy === false);
  await request('cache.clear', { id: 'br-1' });
  const exitRetry = await queryUntil('br-1', 'ready');
  check('a clear can be retried after the cache-only host exits mid-operation', exitRetry.item.bytes === 0);

  // Exercise the explicit failed-clear result and retry path independently of
  // process death. The failure marker is consumed once by the next host job.
  fs.writeFileSync(path.join(root, 'fixture-cache-fail-next'), 'once');
  await request('cache.clear', { id: 'br-2' });
  const failedClear = await until(async () => {
    const snapshot = await request('snapshot');
    const item = row(snapshot, 'br-2');
    return item?.status === 'error' ? item : null;
  });
  check('clear failure reaches Core as a retryable error state', failedClear.status === 'error');
  await request('cache.clear', { id: 'br-2' });
  const retriedClear = await queryUntil('br-2', 'ready');
  check('failed clear can be retried successfully', retriedClear.item.bytes === 0);

  // A one-shot failure marker makes an actual host job report failure through
  // host.poll; repeating the public query must clear the error and succeed.
  fs.writeFileSync(path.join(root, 'fixture-cache-fail-next'), 'once');
  await request('cache.query', {});
  const failed = await until(async () => {
    const snapshot = await request('snapshot');
    const item = cacheRows(snapshot).find(cache => cache.status === 'error');
    return item ? { snapshot, item } : null;
  });
  check('cache query failure reaches Core as an error state', failed.item.status === 'error');
  const retry = await request('cache.query', {});
  const retriedBr = await queryUntil('br-1', 'ready');
  const retriedBr2 = await queryUntil('br-2', 'ready');
  const retriedCn = await queryUntil('cn-1', 'ready');
  check('query can be retried successfully after a host failure', retriedBr.item.bytes === 0 && retriedBr2.item.bytes === 0 && retriedCn.item.bytes === 0 && retry.profiles.some(profile => profile.id === 'cn-1'));

  cancellation.signal.throwIfAborted();
  fs.writeFileSync(path.join(root, 'results.json'), JSON.stringify({ ok: true, results, root }, null, 2));
  console.log('游戏缓存验证资料：' + root);
} catch (error) {
  fs.writeFileSync(path.join(root, 'results.json'), JSON.stringify({ ok: false, results, error: String(error), coreError }, null, 2));
  console.error(error);
  process.exitCode = 1;
} finally {
  server?.close();
  for (const marker of ['fixture-cache-delay', 'fixture-cache-fail-next']) {
    try { fs.unlinkSync(path.join(root, marker)); } catch {}
  }
  if (core && core.exitCode === null && !core.signalCode && process.exitCode) {
    try {
      const snapshot = await request('snapshot', {}, {timeout:750});
      centerPID = snapshot.centerPID || centerPID;
      hostPID = snapshot.hostPID || hostPID;
    } catch {}
  }
  for (const child of children) if (child !== core && alive(child.pid)) child.kill('SIGTERM');
  owned.remember(core, centerPID, hostPID);
  owned.stop();
  if (core && alive(core.pid)) {
    try { process.kill(core.pid, 'SIGTERM'); } catch {}
  }
  for (const child of children) if (alive(child.pid)) {
    const deadline = Date.now() + 5000;
    while (alive(child.pid) && Date.now() < deadline) await pause(100);
    if (alive(child.pid)) child.kill('SIGKILL');
  }
}
