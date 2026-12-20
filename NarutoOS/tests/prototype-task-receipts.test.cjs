const test = require('node:test');
const assert = require('node:assert/strict');
const { attachTaskQueue, loadTaskQueueModule, loadHostModule } = require('./helpers/host-task-queue.cjs');
const { TaskQueue } = loadTaskQueueModule();
const { coalescePoll } = loadHostModule('poll-scheduler');

const instance = 'host-a';
const a = { id: 'cn-1', name: 'A', region: 'cn', slot: 1, generation: 1 };
const b = { id: 'cn-2', name: 'B', region: 'cn', slot: 2, generation: 1 };
const task = (operationId, profile) => ({
  operationId, profileId: profile.id, generation: profile.generation, profile, status: 'pending',
});
const closedA = { operationId: 'first', profileId: 'cn-1', generation: 1, status: 'closed' };
const readyB = { operationId: 'second', profileId: 'cn-2', generation: 1, status: 'ready' };
const receipt = { ...closedA, instance };

function hold() {
  let release;
  const wait = new Promise(resolve => { release = resolve; });
  return { wait, release };
}

function fixture() {
  const tabs = [];
  const services = {
    login: { canCloseOriginal: () => false },
    loginPages: new Map(),
    navigation: { selectGame() {} },
    core: async () => ({ profiles: [a, b] }),
    games: {
      tabs,
      create(saved) {
        const tab = { ...saved, state: 'ready' };
        tabs.push(tab);
        return tab;
      },
      async waitForReady() {},
      close(id) {
        const index = tabs.findIndex(tab => tab.id === id);
        assert.notEqual(index, -1);
        tabs.splice(index, 1);
      },
    },
  };
  const queue = attachTaskQueue(services, TaskQueue);
  async function open(operationId, profile) {
    queue.registerTasks([task(operationId, profile)]);
    await queue.executeNext();
    return queue.tasks.get(operationId);
  }
  return { queue, open, services, tabs };
}

test('closing during a ready poll reports all aliases on one follow-up and keeps B running', async () => {
  const { queue, open, services, tabs } = fixture();
  const owner = await open('first', a);
  const alias = await open('alias', a);
  const other = await open('second', b);
  assert.equal(tabs.length, 2);
  const started = hold(), delayed = hold();
  const reports = [];
  services.poll = coalescePoll(async () => {
    const sent = queue.taskReports;
    reports.push(sent);
    if (reports.length === 1) {
      started.release();
      await delayed.wait;
      // Even a matching closed receipt cannot acknowledge an unsent transition.
      queue.dropAcknowledged(sent, [receipt], instance);
    } else {
      queue.dropAcknowledged(sent, [receipt, receipt], instance);
    }
  });
  const first = services.poll();
  await started.wait;
  const closing = queue.cancel(alias);
  await queue.cancel(owner);
  const tick = services.poll();
  assert.deepEqual(reports, [[{ ...closedA, status: 'ready' },
    { ...closedA, operationId: 'alias', status: 'ready' }, readyB]]);
  delayed.release();
  await Promise.all([first, closing, tick]);
  const closedAlias = { ...closedA, operationId: 'alias' };
  assert.equal(reports.length, 2);
  assert.deepEqual(reports[1], [closedA, closedAlias, readyB]);
  assert.deepEqual(queue.taskReports, [closedAlias, readyB]);
  queue.dropAcknowledged(reports[1], [{ ...closedAlias, instance }], instance);
  assert.deepEqual(queue.taskReports, [readyB]);
  assert.deepEqual(tabs.map(tab => tab.id), [other.tabId]);
});

test('missing, malformed and stale receipts leave a closed task available for retransmission', async () => {
  const { queue, open } = fixture();
  const owner = await open('first', a);
  await queue.cancel(owner);
  const sent = queue.taskReports;
  for (const acks of [undefined, null, {}, [], [
    null, { ...receipt, instance: 'host-b' }, { ...receipt, operationId: 'another' },
    { ...receipt, profileId: 'cn-2' }, { ...receipt, generation: 2 },
    { ...receipt, generation: undefined }, { ...receipt, status: 'cancelled' },
  ]]) {
    queue.dropAcknowledged(sent, acks, instance);
    assert.deepEqual(queue.taskReports, [closedA]);
  }
  queue.retry(owner);
  assert.deepEqual(queue.taskReports, [closedA]);
  queue.dropAcknowledged(sent, [receipt], instance);
  assert.deepEqual(queue.taskReports, []);
});

test('late cancellation receipts cannot drop a newer generation with the same operation ID', async () => {
  const { queue } = fixture();
  queue.registerTasks([task('first', a)]);
  await queue.cancel(queue.tasks.get('first'));
  const sent = queue.taskReports;
  const cancelled = { ...receipt, status: 'cancelled' };
  queue.dropAcknowledged(sent, [cancelled], instance);
  const next = { ...a, generation: 2 };
  queue.registerTasks([task('first', next)]);
  await queue.cancel(queue.tasks.get('first'));
  queue.dropAcknowledged(sent, [cancelled], instance);
  assert.deepEqual(queue.taskReports, [{ ...closedA, generation: 2, status: 'cancelled' }]);
  queue.dropAcknowledged(queue.taskReports, [{ ...cancelled, generation: 2 }], instance);
  assert.deepEqual(queue.taskReports, []);
});

test('polling during login cancellation withholds the entire attempt until its page has closed', async () => {
  const { queue, open, services } = fixture();
  const owner = await open('first', a);
  queue.registerTasks([{ ...task('alias', a), batchId: 'replay' }]);
  await open('second', b);
  const delay = hold();
  services.loginPages.set(owner.tabId, { cancel: () => delay.wait });
  const closing = queue.cancel(owner);
  const replacement = task('new', a);
  queue.registerTasks([replacement]);
  assert.deepEqual(queue.taskReports, [readyB]);
  delay.release();
  await closing;
  assert.deepEqual(queue.taskReports, [closedA, { ...closedA, operationId: 'alias', batchId: 'replay' }, readyB]);
  services.loginPages.delete(owner.tabId);
  queue.registerTasks([replacement]);
  await queue.executeNext();
  assert.equal(queue.tasks.get('new').status, 'ready');
  assert.notEqual(queue.tasks.get('new').tabId, owner.tabId);
});

test('a failed cancellation during exit confirmation keeps the page busy and can be retried', async () => {
  const { queue, open, services, tabs } = fixture();
  const owner = await open('first', a);
  const delay = hold();
  services.loginPages.set(owner.tabId, { async cancel() { await delay.wait; throw Error('login cleanup failed'); } });
  const closing = queue.cancel(owner);
  services.shutting = true;
  delay.release();
  await assert.rejects(closing, /login cleanup failed/);
  assert.deepEqual(queue.taskReports, [{ ...closedA, status: 'ready' }]);
  assert.equal(tabs.length, 1);
  services.shutting = false;
  services.loginPages.delete(owner.tabId);
  await queue.cancel(owner);
  assert.deepEqual(queue.taskReports, [closedA]);
  assert.equal(tabs.length, 0);
});

test('cancelAll takes precedence over a single-page cancellation that fails after confirmation', async () => {
  const { queue, open, services } = fixture();
  const owner = await open('first', a);
  const delay = hold();
  services.loginPages.set(owner.tabId, { async cancel() { await delay.wait; throw Error('login cleanup failed'); } });
  const closing = queue.cancel(owner);
  services.shutting = true;
  queue.cancelAll();
  delay.release();
  await assert.rejects(closing, /login cleanup failed/);
  assert.deepEqual(queue.taskReports, [{ ...closedA, status: 'cancelled' }]);
});

test('a failed startup without a page is retryable until a validated replacement supersedes it', async () => {
  const { queue, open, services, tabs } = fixture();
  const core = services.core;
  services.core = async () => { throw Error('snapshot unavailable'); };
  const owner = await open('first', a);
  assert.deepEqual(queue.taskReports, [{ ...closedA, status: 'failed' }]);
  assert.equal(tabs.length, 0);
  services.core = core;
  queue.retry(owner);
  await queue.idle;
  assert.equal(owner.status, 'ready');
  assert.equal(tabs.length, 1);

  services.core = async () => { throw Error('snapshot unavailable'); };
  const updated = { ...b, generation: 2 };
  const failed = await open('second', updated);
  await open('older', b);
  const delay = hold();
  services.core = async () => { await delay.wait; return { profiles: [a, updated] }; };
  const replacing = open('replacement', updated);
  queue.retry(failed);
  assert.equal(failed.status, 'failed');
  delay.release();
  await replacing;
  const closedB = { ...readyB, generation: 2, status: 'closed' };
  assert.deepEqual(queue.taskReports, [
    { ...closedA, status: 'ready' }, closedB,
    { ...readyB, operationId: 'older', status: 'failed' },
    { ...readyB, operationId: 'replacement', generation: 2 },
  ]);
  queue.dropAcknowledged(queue.taskReports, [{ ...closedB, instance }], instance);
  assert.equal(queue.tasks.has('second'), false);
  assert.equal(queue.tasks.get('replacement').status, 'ready');
});

test('a failed page can recover even after a matching failure receipt', async () => {
  const { queue, open, tabs } = fixture();
  await open('first', a);
  tabs[0].state = 'failed';
  queue.updateFromPages();
  const failed = { ...closedA, status: 'failed' };
  assert.deepEqual(queue.taskReports, [failed]);
  queue.dropAcknowledged(queue.taskReports, [{ ...failed, instance }], instance);
  tabs[0].state = 'ready';
  queue.updateFromPages();
  assert.deepEqual(queue.taskReports, [{ ...closedA, status: 'ready' }]);
});

test('a lost reply triggers the waiting cancellation report before last-page shutdown', async () => {
  const { queue, services } = fixture();
  queue.registerTasks([task('first', a)]);
  const entered = hold(), lost = hold(), retry = hold();
  const events = [];
  services.shutdown = () => events.push('shutdown');
  services.poll = coalescePoll(async () => {
    const sent = queue.taskReports;
    events.push(sent[0].status);
    if (events.length === 1) {
      entered.release();
      await lost.wait;
      throw Error('lost reply');
    }
    await retry.wait;
    queue.dropAcknowledged(sent, [{ ...receipt, status: 'cancelled' }], instance);
    events.push('ack');
  });
  const polling = services.poll();
  await entered.wait;
  const closing = queue.cancel(queue.tasks.get('first'));
  lost.release();
  await assert.rejects(polling, /lost reply/);
  assert.deepEqual(events, ['queued', 'cancelled']);
  retry.release();
  await closing;
  assert.deepEqual(events, ['queued', 'cancelled', 'ack', 'shutdown']);
  assert.deepEqual(queue.taskReports, []);
});

test('stopping waits for the running poll and prevents queued or new polls from starting', async () => {
  const entered = hold(), finish = hold();
  const events = [];
  const poll = coalescePoll(async () => {
    events.push('started');
    entered.release();
    await finish.wait;
    events.push('finished');
  });
  const running = poll();
  await entered.wait;
  const waiting = poll();
  const stopping = poll.stop().then(() => events.push('stopped'));
  await poll();
  assert.deepEqual(events, ['started']);
  finish.release();
  await Promise.all([running, waiting, stopping]);
  await poll();
  assert.deepEqual(events, ['started', 'finished', 'stopped']);
});

test('waiting CN page releases dispatch and late completion cannot change cancelled aliases', async () => {
  const { queue, services, tabs } = fixture();
  const gate = hold();
  services.games.waitForReady = id => id === tabs[0].id ? gate.wait : Promise.resolve();
  queue.registerTasks([task('A', a), task('alias', a), task('B', b)]);
  const work = queue.executeNext();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(tabs.length, 2);
  await queue.cancel(queue.tasks.get('alias'));
  gate.release();
  await work;
  assert.deepEqual(queue.taskReports.map(t => t.status), ['closed', 'closed', 'ready']);
  assert.equal(tabs.length, 1);
});

test('an exception before tab creation releases exactly one acquired slot', async () => {
  const { services, open } = fixture();
  let acquired = 0, released = 0;
  services.sessions = { acquireSlot() { acquired++; return { release() { released++; } }; } };
  services.games.create = () => { throw Error('synthetic creation failure'); };
  assert.equal((await open('A', a)).status, 'failed');
  assert.deepEqual([acquired, released], [1, 1]);
});

test('timeout followed by a replay before poll still owns only one loading page', async () => {
  const { services, open, tabs } = fixture();
  services.games.waitForReady = async () => {
    tabs[0].state = 'loading';
    throw Error('game-tab-timeout');
  };
  await open('A', a);
  await open('replay', a);
  assert.equal(tabs.length, 1);
});
