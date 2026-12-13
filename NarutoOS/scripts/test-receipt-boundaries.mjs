import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { isolated } from '../tests/fixtures/native-core/capacity.mjs';
import { REQUEST_LIMIT, RESPONSE_LIMIT } from '../src/prototype/core-transport.cjs';
import { attachTaskQueue, loadTaskQueue } from '../tests/helpers/host-task-queue.cjs';

const TaskQueue = loadTaskQueue();
const seed = { version: 1, revision: 1, preferences: { language: 'zh-CN' }, batches: [],
  profiles: [{ id: 'cn-1', slot: 1, generation: 1, region: 'cn', name: '合成' }] };

async function replay(length, intermediate, withId, expected) {
  await isolated(seed, async ({ root, request }) => {
    const instance = randomUUID();
    const poll = (tasks = []) => request('host.poll', {
      pid: process.pid, instance, windowShown: true, tasks, cacheResults: [],
      runtime: { slotDiscovery: 'ready', slots: [] },
    }, 'host');
    const start = id => request('batch.start', { requestId: randomUUID(), profileIds: [id] });
    const disk = file => JSON.parse(readFileSync(path.join(root, file)));
    await poll();
    const active = await start('cn-1');
    const { tasks } = await poll();
    assert.equal(tasks.length, 1);
    const { batchId, profileId, generation, operationId } = tasks[0];
    assert.equal(batchId, active.id);
    const terminal = { batchId, profileId, generation, operationId, status: 'closed' };
    const rejected = await start('x'.repeat(length));
    if (intermediate) await poll([{ ...terminal, status: 'ready' }]);
    // Discard the successful reply at the caller, without applying its ACK.
    const first = await poll([terminal]);
    assert.deepEqual(first.taskAcks, [{ operationId, profileId, generation, status: 'closed', instance }]);
    const state = disk('management.json');
    assert.deepEqual(state.batches, []);
    assert.deepEqual(state.recentBatches.map(b => b.id), expected.map(i => [batchId, rejected.id][i]));
    const history = [batchId, rejected.id].map(id => disk('batch-receipts/' + id + '.json'));
    assert.deepEqual(history[1], rejected);
    assert.equal(history[0].items[0].status, 'closed');
    const sizes = history.map(b => Buffer.byteLength(JSON.stringify(b)));
    assert.equal(sizes[1] > 65536, length === 33000);
    assert.equal(sizes[0] + sizes[1] > 65536, length !== 100);
    const report = { ...terminal };
    if (!withId) delete report.batchId;
    const queue = attachTaskQueue({ tasks: new Map([[operationId, { ...report, profile: tasks[0].profile }]]) }, TaskQueue);
    const sent = queue.taskReports;
    assert.deepEqual(sent, [report]);
    const retry = await poll([...sent, { ...report, operationId: randomUUID() }]);
    assert.deepEqual(retry.tasks, []);
    assert.deepEqual(retry.taskAcks, withId || expected.includes(0) ? first.taskAcks : []);
    queue.dropAcknowledged(sent, retry.taskAcks, instance);
    assert.deepEqual(queue.taskReports, retry.taskAcks.length ? [] : sent);
    assert.deepEqual((await request('batch.get', { id: batchId })).batch, history[0]);
    assert.equal((await request('snapshot')).profiles[0].cacheBusy, false);
    const next = await start('cn-1');
    assert.deepEqual((await poll()).tasks.map(t => t.operationId), [next.items[0].operationId]);
    console.log({ sizes, intermediate, withId, recent: expected, acks: retry.taskAcks.length });
  });
}

for (const withId of [true, false]) {
  await replay(32600, false, withId, [1]);
  await replay(32600, true, withId, [0]);
  await replay(100, false, withId, [0, 1]);
  await replay(33000, false, withId, [0]);
}

// An unknown ID occurs in both arrays. Repeating a second ID adds three
// copies, so the synthetic reply can be tuned one byte at a time.
async function boundary(target) {
  await isolated(seed, async ({ root, envelope, probe, request }) => {
    const instance = randomUUID();
    const poll = tasks => request('host.poll', { instance, pid: process.pid, tasks,
      windowShown: true, runtime: { slotDiscovery: 'ready', slots: [] }, cacheResults: [] }, 'host');
    await poll([]);
    const requestId = randomUUID();
    const profileIds = ['cn-1', 'x', 'y', 'y'];
    const start = envelope('batch.start', { requestId, profileIds });
    const get = envelope('batch.get', { id: requestId });
    const excess = target - 564; // Encoded response for the four short IDs above.
    profileIds[1] += 'x'.repeat((excess - 3 * (excess % 2)) / 2);
    if (excess % 2) profileIds[2] = profileIds[3] = 'yy';
    const stored = () => JSON.parse(readFileSync(path.join(root, 'management.json'))).batches;
    const legacy = await probe(start);
    if (target > REQUEST_LIMIT) {
      assert.equal(legacy.reply.code, 'ui.message_too_large');
      assert.deepEqual((await probe(get)).reply.value, { found: false });
      assert.deepEqual(stored(), []);
      assert.deepEqual((await poll([])).tasks, []);
    } else {
      assert.equal(legacy.bytes, target);
      assert(legacy.reply.ok);
    }
    const current = await probe(start, RESPONSE_LIMIT);
    const lookup = await probe(get, RESPONSE_LIMIT);
    assert.equal(current.bytes, target);
    assert.equal(lookup.bytes, target + 23);
    const batch = current.reply.value;
    if (legacy.reply.ok) assert.deepEqual(legacy.reply.value, batch);
    assert.deepEqual(stored(), [batch]);
    assert.deepEqual(lookup.reply.value, { found: true, batch });
    for (const [message, full] of [[start, current], [get, lookup]]) {
      const retry = await probe(message);
      if (full.bytes > REQUEST_LIMIT) assert.equal(retry.reply.code, 'ui.message_too_large');
      else assert.deepEqual(retry, full);
    }
    const tasks = (await poll([])).tasks;
    assert.deepEqual(tasks.map(t => t.operationId), [batch.items[0].operationId]);
    const { operationId, profileId, generation } = tasks[0];
    assert.deepEqual((await poll([{ operationId, profileId, generation, status: 'closed' }])).tasks, []);
    console.log('start/get', current.bytes, lookup.bytes, legacy.reply.code ?? 'ok');
  });
}
for (const target of [262121, 262122, 262144, 262145]) await boundary(target);
