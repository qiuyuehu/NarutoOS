const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const test = require('node:test');
const { attachTaskQueue, loadHostModule, loadTaskQueue } = require('./helpers/host-task-queue.cjs');
const { request, response, legacy, invalidStatuses } = require('./fixtures/host-poll.json');
const { messageCode } = require('./helpers/i18n.cjs');
const TaskQueue = loadTaskQueue();
const report = request.tasks[0];
const pending = { ...report, status: 'pending', profile: response.profiles[0] };
const job = { requestId: 'cache-1', action: 'clear', region: 'br', slot: 1, profileId: 'br-1' };
const cacheRequest = {
  pid: request.pid, instance: request.instance, cacheOnly: true, windowShown: false,
  runtime: { cacheOnly: true, windowCount: 0 }, tasks: [], cacheResults: [], cacheActiveClears: [],
};

function wire() {
  const sent = [];
  let reply = response;
  const net = {
    createConnection() {
      const socket = new EventEmitter();
      socket.destroy = () => {};
      socket.write = data => {
        sent.push(JSON.parse(data));
        if (reply instanceof Error) socket.emit('error', reply);
        else socket.emit('data', Buffer.from(JSON.stringify({ ok: true, value: reply }) + '\n'));
      };
      queueMicrotask(() => socket.emit('connect'));
      return socket;
    },
  };
  const { core } = loadHostModule('client', { net }, {
    process: { env: { NARUTO_C_ROOT: '/synthetic', NARUTO_C_TOKEN: 'synthetic' }, getuid: () => 501 },
  });
  return { sent, core, respond: value => { reply = value; }, poll: (body = request) => core('host.poll', body) };
}

test('shared v1 frames pass the real Host RPC and distinguish game and cache replies', async () => {
  const f = wire();
  assert.deepEqual(await f.poll(), response);
  assert.deepEqual(f.sent[0], { v: 1, role: 'host', token: 'synthetic', command: 'host.poll', payload: request, responseLimit: 8388608 });
  const oldCore = { tasks: [pending], profiles: response.profiles, preferences: response.preferences };
  f.respond(oldCore);
  assert.deepEqual(await f.poll(), oldCore);
  await assert.rejects(f.poll(cacheRequest));
  const cacheReply = { cacheJobs: [job], openGameHost: false };
  f.respond(cacheReply);
  assert.deepEqual(await f.poll(cacheRequest), cacheReply);
  await assert.rejects(f.poll());
  f.respond({ ...cacheReply, cacheJobs: [{ ...job, region: 'cn' }] });
  await assert.rejects(f.poll(cacheRequest));
});

test('Host refuses Center commands and never sends Core-only states or incomplete current reports', async () => {
  const f = wire();
  for (const command of ['batch.start', 'credentials.metadata', 'unknown', 'constructor']) {
    await assert.rejects(f.core(command, {}), error => messageCode(error) === 'ui.command_or_role_is_not_available');
  }
  for (const tasks of [[legacy], [report, report], [{ ...report, operationId: undefined }],
    ...invalidStatuses.map(status => [{ ...report, status }])]) {
    await assert.rejects(f.poll({ ...request, tasks }));
  }
  await assert.rejects(f.poll({ ...cacheRequest, tasks: [report] }));
  for (const result of [{ ok: true }, { ok: true, bytes: -1 }, { ok: false },
    { ok: true, bytes: 0, failureStage: 'clear' }, { ok: false, failureStage: 'size', bytes: 0 }]) {
    await assert.rejects(f.poll({ ...request, cacheResults: [{ requestId: job.requestId, ...result }] }));
  }
  assert.equal(f.sent.length, 0);
  for (const status of ['queued', 'login-required', 'loading', 'ready', 'failed', 'cancelled', 'closed']) {
    await f.poll({ ...request, tasks: [{ ...report, status }] });
  }
  assert.equal(f.sent.length, 7);
});

test('Host refuses incomplete replies and cross-profile or cross-generation work before applying receipts', async () => {
  const f = wire();
  for (const fields of [
    { tasks: undefined }, { profiles: undefined }, { preferences: {} },
    { taskAcks: [{ ...response.taskAcks[0], generation: undefined }] },
    { taskAcks: [{ ...response.taskAcks[0], status: 'interrupted' }] },
    { tasks: [{ ...pending, status: 'ready' }] }, { tasks: [{ ...pending, generation: 2 }] },
    { tasks: [{ ...pending, profileId: 'cn-1' }] }, { tasks: [{ ...pending, profile: undefined }] },
    { profiles: [{ ...pending.profile, slot: 2 }] }, { deletions: [{ ...pending.profile, deleting: true, deleteRequest: report.batchId }] },
    { cacheJobs: [{ ...job, profileId: 'cn-1' }] },
  ]) {
    f.respond({ ...response, ...fields });
    await assert.rejects(f.poll(), error => messageCode(error) === 'ui.invalid_response');
  }
});

test('connection notice distinguishes the first handshake from an established Host', async () => {
  const { createHostPolling } = loadHostModule('host-poll', { electron: {}, fs: {} });
  const notices = [];
  let offline = true;
  const polling = createHostPolling({
    root: '/synthetic', profiles: [], hostShutdown: { stopping: false },
    storage: { cacheJobs: { cacheResults: [] }, applyDeletions: () => false, dispatch() {} },
    taskQueue: { taskReports: [], dropAcknowledged() {}, updateProfiles() {}, registerTasks() {}, executeNext() {} },
    win: { isVisible: () => true }, runtime: () => ({ slots: [] }),
    core: async () => {
      if (offline) throw Error('synthetic disconnect');
      return { profiles: [], tasks: [] };
    },
    report(message) { notices.push(messageCode(message)); },
    clearNotice(scope) { notices.push(scope); },
    runtimeChanged() {}, persist() {}, applyPreferences() {}, paint() {}, registered() {},
  });
  try {
    await polling.start();
    assert.deepEqual(notices, []);
    await polling.poll();
    offline = false;
    await polling.poll();
    offline = true;
    await polling.poll();
    await polling.poll();
    assert.deepEqual(notices, ['ui.game_window_connecting', 'connection', 'ui.reconnecting_existing_games_can_keep_running']);
  } finally {
    offline = false;
    await polling.stop();
  }
});

test('polling applies only committed terminal receipts, retains failed sends and withholds work while stopping', async () => {
  const f = wire();
  const { createHostPolling } = loadHostModule('host-poll', { electron: {}, fs: {} });
  const hostShutdown = { stopping: false };
  const queue = attachTaskQueue({ login: {}, games: { tabs: [] }, executeNext() {} }, TaskQueue);
  const calls = [];
  const sizeResult = { requestId: job.requestId, ok: true, bytes: 12 };
  const cacheJobs = {
    cacheResults: [sizeResult], cacheActiveClears: [],
    acknowledge(sent, pending) { this.cacheResults = sent.filter(result => pending.has(result.requestId)); },
  };
  let visible = false;
  const polling = createHostPolling({
    core: f.core, root: '/synthetic', win: {
      isVisible: () => visible, isMinimized: () => false, show() { visible = true; calls.push('show'); },
    },
    taskQueue: queue, instance: request.instance, profiles: response.profiles, hostShutdown,
    runtime: () => ({ slots: ['persist:naruto-br-1', 'persist:naruto-cn-3'] }),
    storage: {
      cacheJobs, deletionResults: [],
      applyDeletions: () => false, dispatch() { calls.push('dispatch'); },
    },
    persist() { calls.push(['persist', queue.tasks.size]); }, hostEvent() {}, report() {}, paint() {},
    applyPreferences() {}, runtimeChanged() {}, clearNotice() {}, registered() { calls.push('registered'); },
  });
  f.respond({ ...response, tasks: [pending], taskAcks: [], cacheJobs: undefined });
  await polling.poll();
  assert.deepEqual(f.sent[0].payload.tasks, []);
  assert.deepEqual(f.sent[0].payload.runtime.slots, ['persist:naruto-cn-3']);
  assert.deepEqual(calls, [['persist', 0], 'show', 'dispatch', ['persist', 1]]);
  assert.equal(queue.tasks.get(report.operationId).status, 'queued');
  assert.deepEqual(f.sent[0].payload.cacheResults, [sizeResult]);
  f.respond({ ...response, tasks: [pending], taskAcks: [], cacheJobs: [] });
  await polling.poll();
  assert.deepEqual(f.sent[1].payload.cacheResults, [sizeResult]);
  assert.deepEqual(cacheJobs.cacheResults, []);
  assert.equal(f.sent[1].payload.windowShown, true);
  assert.deepEqual(f.sent[1].payload.tasks, [{ ...report, status: 'queued' }]);
  queue.tasks.get(report.operationId).status = 'closed';
  for (const reply of [new Error('synthetic disconnect'), { ...response, taskAcks: undefined },
    { ...response, taskAcks: [{ ...response.taskAcks[0], instance: 'retired' }] }, { ...response, profiles: null }]) {
    f.respond(reply);
    await polling.poll();
    assert.deepEqual(queue.taskReports, [report]);
  }
  hostShutdown.stopping = true;
  const before = calls.length;
  f.respond({ ...response, tasks: [{ ...pending, operationId: report.batchId }] });
  await polling.stop();
  assert.deepEqual(queue.taskReports, []);
  assert.equal(calls.length, before);
  const last = f.sent.at(-1).payload;
  assert.equal(last.stopping, true);
  assert.equal(last.runtime, undefined);
  assert.deepEqual(last.tasks, [report]);
  await polling.poll();
  assert.equal(f.sent.at(-1).payload, last);
});

test('storage serializes cleanup, blocks busy clears and retains a failed result until Core retires its request', async () => {
  let finish;
  const gate = new Promise(resolve => { finish = resolve; });
  const deleted = [];
  const { createHostStorage } = loadHostModule('host-storage', { electron: {} });
  const storage = createHostStorage({
    fixture: false, games: { tabs: [] }, taskQueue: { tasks: new Map() }, isClosing: () => false, poll() {},
    sessions: { async clearProfile(region, slot) { deleted.push([region, slot]); await gate; throw Error('synthetic'); } },
  });
  const deletion = { ...pending.profile, deleting: true, deleteRequest: report.batchId };
  const work = { ...response, profiles: [deletion], deletions: [deletion], cacheJobs: [job] };
  assert.equal(storage.applyDeletions(work), false);
  storage.dispatch(work);
  storage.applyDeletions(work);
  assert.deepEqual(deleted, [['br', 1]]);
  assert.deepEqual(storage.cacheJobs.cacheResults, [{ requestId: job.requestId, ok: false, failureStage: 'clear' }]);
  assert.deepEqual(storage.deletionResults, []);
  finish();
  await storage.idle;
  storage.applyDeletions(work);
  assert.deepEqual(storage.deletionResults, [{ id: 'br-1', requestId: report.batchId, ok: false }]);
  assert.equal(deleted.length, 1);
  storage.applyDeletions(response);
  assert.deepEqual(storage.deletionResults, []);
});

test('only language and quality remain available to registered game senders', async () => {
  const { registerGameIPC } = loadHostModule('host-toolbar');
  const handlers = new Map();
  registerGameIPC({ ipcMain: { handle: (k, fn) => handlers.set(k, fn) },
    games: { fromSender: id => id === 42 }, preferences: () => ({ language: 'en', quality: 'medium' }) });
  assert.deepEqual([...handlers.keys()].sort(), ['game:language', 'game:quality']);
  for (const id of [42, 12]) {
    const event = { sender: { id } };
    assert.equal(handlers.get('game:language')(event), id === 42 ? 'en' : 'zh-CN');
    const result = handlers.get('game:quality')(event);
    assert.equal(result.ok, id === 42);
    assert.equal(result.value, id === 42 ? 'medium' : undefined);
  }
});

test('unsafe cache measurements become size failures without poisoning the next heartbeat', async () => {
  let measured;
  const electron = { session: { fromPartition: () => ({ async clearCache() {}, async getCacheSize() { return measured; } }) } };
  const { runGameCacheJob } = loadHostModule('cache-manager', { electron });
  const f = wire();
  for (measured of [-1, 0.5, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1]) {
    const result = await runGameCacheJob(job);
    assert.deepEqual(result, { requestId: job.requestId, ok: false, failureStage: 'size' });
    await f.poll({ ...request, cacheResults: [result] });
  }
  measured = 0;
  assert.deepEqual(await runGameCacheJob(job), { requestId: job.requestId, ok: true, bytes: 0 });
});

for (const region of ['br', 'cn']) test(region + ' opt-in cleanup is isolated, serial and survives a fresh session manager', async () => {
  const key = 'persist:naruto-' + region + '-1';
  const cookie = { name: 'sid', value: 'synthetic', domain: 'example.invalid', path: '/', session: true };
  const partitions = Object.fromEntries(['br-1','br-2','cn-1','cn-2'].map(id => ['persist:naruto-' + id, [cookie]]));
  let data = JSON.stringify({ version: 1, partitions }), fail = true, cache = 42;
  const transport = async (action, value) => {
    if (action === 'read') return data;
    assert.equal(action, 'write');
    if (fail) throw Error('interrupted');
    data = value;
  };
  let jar = [cookie, { ...cookie, session: false }];
  const cookies = Object.assign(new EventEmitter(), {
    get: async () => jar.filter(c => c.session), set: async c => jar.push(c), flushStore: async () => {},
  });
  const target = { cookies, flushStorageData() {}, clearCache: async () => { cache = 0; }, getCacheSize: async () => cache,
    clearStorageData: async options => { assert.deepEqual(options, { storages: ['cookies'] }); jar = []; } };
  const electron = { session: { fromPartition: id => { assert.equal(id, key); return target; } } };
  const { LoginSessions } = loadHostModule('../../main/login-sessions', { electron });
  const { runGameCacheJob, isGameCacheJob } = loadHostModule('cache-manager', { electron });
  const plain = { ...job, region, profileId: region + '-1' };
  const opted = { ...plain, clearLoginSession: true };
  const manager = new LoginSessions(transport, () => {});
  assert.equal(isGameCacheJob({ ...plain, clearLoginSession: 1 }), false);
  assert.equal(isGameCacheJob({ ...opted, action: 'query' }), false);
  assert.equal((await runGameCacheJob(plain, manager)).bytes, 0);
  assert.equal(jar.length, 2);
  const old = manager.acquireSlot(region, 1);
  cache = 42;
  assert.equal((await runGameCacheJob(opted, manager)).ok, false);
  assert.equal(cache, 42);
  old.release();
  assert.equal((await runGameCacheJob(opted, manager)).failureStage, 'session');
  fail = false;
  const result = await runGameCacheJob(opted, manager);
  assert.equal(result.loginSessionCleared, true);
  await assert.rejects(old.updateCookies(async () => { jar.push(cookie); }));
  await manager.flush();
  delete partitions[key];
  assert.deepEqual(JSON.parse(data).partitions, partitions);
  const restarted = new LoginSessions(transport, () => {}).acquireSlot(region, 1);
  await restarted.ready;
  assert.deepEqual(jar, []);
  restarted.release();
});

test('clear waits for a pending read, holds the partition and drains before shutdown', async () => {
  const read = Promise.withResolvers(), writing = Promise.withResolvers(), done = Promise.withResolvers();
  const cookies = Object.assign(new EventEmitter(), { flushStore: async () => {}, set: assert.fail });
  const target = { cookies, clearStorageData: async () => {}, flushStorageData() {} };
  const electron = { session: { fromPartition: () => target } };
  const { LoginSessions } = loadHostModule('../../main/login-sessions', { electron });
  const sessions = new LoginSessions(async (action, value) => {
    if (action === 'read') return read.promise;
    assert.deepEqual(JSON.parse(value).partitions, {});
    writing.resolve();
    return done.promise;
  }, assert.fail);
  const lease = sessions.acquireSlot('cn', 1);
  await new Promise(resolve => setImmediate(resolve));
  lease.release();
  const clear = sessions.clearLoginSession('cn', 1);
  assert.throws(() => sessions.acquireSlot('cn', 1));
  read.resolve(JSON.stringify({ version: 1, partitions: { 'persist:naruto-cn-1': [
    { session: true, name: 'sid', domain: 'example.invalid', path: '/', value: 'synthetic' },
  ] } }));
  await writing.promise;
  let flushed = false;
  const exit = sessions.flush().then(() => { flushed = true; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(flushed, false);
  done.resolve();
  await Promise.all([clear, exit]);
});

test('both Host modes return the session receipt even if measuring the cache fails', async () => {
  const app = new EventEmitter();
  const electron = { app, BrowserWindow: { getAllWindows: () => [] }, session: {
    fromPartition: () => ({ clearCache: async () => {}, getCacheSize: async () => { throw Error('size'); } }),
  } };
  const sessions = { async clearLoginSession(region, slot, clear) {
    assert.deepEqual([region, slot], ['br', 1]);
    await clear();
  } };
  const work = { ...job, clearLoginSession: true };
  const expected = [{ requestId: job.requestId, ok: false, failureStage: 'size', loginSessionCleared: true }];
  const { createHostStorage } = loadHostModule('host-storage', { electron });
  const regular = createHostStorage({ sessions, games: { tabs: [] }, taskQueue: { tasks: new Map() } });
  regular.dispatch({ cacheJobs: [work] });
  await regular.idle;
  assert.deepEqual(regular.cacheJobs.cacheResults, expected);
  let next;
  const { startCacheOnly } = loadHostModule('host-poll', { electron }, { setTimeout: fn => { next = fn; } });
  const sent = [];
  startCacheOnly({ sessions, hostEvent() {}, core: async (_, payload) => {
    sent.push(payload.cacheResults);
    return { cacheJobs: sent.length === 1 ? [work] : [] };
  } });
  await new Promise(resolve => setImmediate(resolve));
  await next();
  assert.deepEqual(sent, [[], expected]);
});

test('Host session cleanup addresses only the session service and leaves the legacy vault untouched', async () => {
  const sessionsKey = 'cn.youye.naruto-os.test.sessions.native-core.synthetic';
  const passwordKey = 'cn.youye.naruto-os.test.native-core.credentials.synthetic';
  const vault = new Map([
    [sessionsKey, JSON.stringify({ version: 1, partitions: { 'persist:naruto-cn-1': [], 'persist:naruto-br-1': [] } })],
    [passwordKey, 'synthetic-original'],
  ]);
  const calls = [];
  function spawn() {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stdin = new EventEmitter();
    child.stdin.end = input => {
      const { service, action, value } = JSON.parse(input);
      calls.push([service, action]);
      if (action === 'write') vault.set(service, value);
      child.stdout.emit('data', Buffer.from(JSON.stringify({ ok: true, value: vault.get(service) })));
      child.emit('close', 0);
    };
    return child;
  }
  const electron = { session: { fromPartition: () => ({
    clearStorageData: async () => {}, cookies: { flushStore: async () => {} }, flushStorageData() {},
  }) } };
  const { createHostSessions } = loadHostModule('host-storage', { electron, child_process: { spawn } });
  await createHostSessions('/synthetic', '/fixture', assert.fail).clearLoginSession('cn', 1);
  assert.deepEqual(calls, [[sessionsKey, 'read'], [sessionsKey, 'write']]);
  assert.deepEqual(JSON.parse(vault.get(sessionsKey)).partitions, { 'persist:naruto-br-1': [] });
  assert.equal(vault.get(passwordKey), 'synthetic-original');
});
