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

test('credential IPC consumes one offer, rejects changed pages and denies other senders', async () => {
  const { registerGameIPC } = loadHostModule('game-credentials');
  const handlers = new Map(), calls = [];
  const origin = 'https://naruto.oasgames.com';
  const tab = { id: 'page', generation: 1 };
  const event = { sender: { id: 42, getURL: () => origin, isDestroyed: () => false } };
  const task = { ...report, status: 'loading', tabId: tab.id };
  registerGameIPC({
    ipcMain: { handle: (name, fn) => handlers.set(name, fn) },
    games: { fromSender: id => id === 42 ? tab : undefined, activeId: tab.id },
    tasks: new Map([[task.operationId, task]]),
    core(command) {
      calls.push(command);
      if (command === 'credentials.list') return { offerId: 'one', records: [{ id: 'record', username: 'Synthetic' }] };
      tab.generation++;
      return { username: 'Synthetic', password: 'synthetic-only' };
    },
  });
  const candidates = handlers.get('game:candidates');
  const choose = handlers.get('game:choose');
  assert.equal((await candidates({ sender: { id: 7 } }, { origin, query: '' })).ok, false);
  assert.equal((await candidates(event, { origin: 'https://invalid.test', query: '' })).ok, false);
  assert.equal((await candidates(event, { origin, query: 'synth' })).value.length, 1);
  assert.equal((await choose(event, { origin, id: 'record' })).ok, false);
  assert.equal((await choose(event, { origin, id: 'record' })).ok, false);
  assert.equal((await candidates(event, { origin, query: '' })).value.length, 1);
  tab.generation++;
  assert.equal((await choose(event, { origin, id: 'record' })).ok, false);
  assert.deepEqual(calls, ['credentials.list', 'credentials.select', 'credentials.list']);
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
