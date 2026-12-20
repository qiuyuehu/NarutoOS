import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { exerciseRejectedReceipts } from './rejected-receipts.mjs';

// This Node fixture is the registered socket peer. No Electron process or
// actual deletion/cache worker is started in this scenario.
export async function exerciseReceipts({ root, request, check, restart }) {
  const fixture = JSON.parse(fs.readFileSync(new URL('../host-poll.json', import.meta.url), 'utf8'));
  const { instance } = fixture.request;
  const host = (command, payload, allowError = false) =>
    request(command, { instance, ...payload }, { role: 'host', allowError });
  const poll = (tasks, extra = {}, allowError = false) =>
    host('host.poll', { pid: process.pid, windowShown: true, tasks, cacheResults: [], ...extra }, allowError);
  const launch = (id, requestId = randomUUID()) => request('batch.start', { requestId, profileIds: [id] });
  const lookup = async id => (await request('batch.get', { id })).batch.items[0];
  async function reserved(id) {
    const profile = (await request('snapshot')).profiles.find(p => p.id === id);
    assert(profile.cacheBusy && profile.deleteBlockedReason);
    for (const command of ['cache.clear', 'catalog.delete']) {
      const result = await request(command, {
        requestId: randomUUID(), revision: (await request('snapshot')).revision, id,
      }, { allowError: true });
      assert.equal(result.code, 'ui.this_profile_has_game_login_or_queued');
    }
  }
  // Observe only this test process. Core must not signal a saved candidate
  // even if it has a matching executable and reports an incorrect instance.
  let terminations = 0, handoffs = 0;
  const onTermination = () => { terminations++; };
  const onHandoff = () => { handoffs++; };
  process.on('SIGTERM', onTermination);
  process.on('SIGUSR2', onHandoff);
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  const snapshot = await request('snapshot');
  assert(snapshot.reconciling && snapshot.hostPID === process.pid);
  assert.equal((await poll([], { instance: 'stale' }, true)).ok, false);
  assert.equal((await request('snapshot')).reconciling, true);
  await request('update.prepare');
  assert.equal((await request('update.quitHost', {}, { allowError: true })).ok, false);
  await request('update.cancel');
  await pause(11000);
  assert.equal(terminations + handoffs, 0);
  assert.match(fs.readFileSync(path.join(root, 'core-events.log'), 'utf8'), /host-await-reconnect/);
  await poll([]);
  const a = await launch('br-1'), b = await launch('cn-1');
  const protectedPoll = await poll([], { stopping: true });
  assert.deepEqual([protectedPoll.tasks, protectedPoll.deletions, protectedPoll.cacheJobs], [[], [], []]);
  assert.deepEqual(await launch('br-1', a.id), a);
  const denied = await request('batch.start', { requestId: randomUUID(), profileIds: ['cn-1'] }, { allowError: true });
  assert.equal(denied.code, 'error.hostStopping');
  assert.equal((await lookup(a.id)).status, 'pending');
  await pause(12500);
  assert.equal(terminations + handoffs, 0);
  const work = (await poll([], { stopping: false })).tasks;
  assert.deepEqual(work.map(t => t.batchId), [a.id, b.id]);
  check('cancel resumes previously pending launches without duplicating a receipt', true);
  const ready = work.map(({ batchId, operationId, profileId, generation }) =>
    ({ batchId, operationId, profileId, generation, status: 'ready' }));
  await poll(ready);
  // A genuinely silent authenticated Host must still trigger the watchdog
  // once after cancelling exit protection. Reconnect the same fixture peer.
  for (let i = 0; i < 60 && !terminations; i++) await pause(250);
  assert.equal(terminations, 1);
  await poll(ready);
  check('unverified candidate receives no signals, confirmed host resumes monitoring after cancellation', true);
  const { operationId, batchId } = ready[0];
  const closed = { ...fixture.request.tasks[0], operationId, batchId };
  const message = { ...fixture.request, pid: process.pid, tasks: [closed] };
  const ack = { ...fixture.response.taskAcks[0], operationId };
  const management = path.join(root, 'management.json');
  const before = fs.readFileSync(management);
  const invalid = [
    ...fixture.invalidStatuses.map(status => ({ status })),
    { status: undefined }, { operationId: undefined }, { profileId: undefined },
    { generation: true }, { generation: null }, { batchId: 1 }, { batchId: null },
  ];
  // Reject a malformed envelope before processing any valid terminal report,
  // changing the exit guard, or discovering a new slot from the same poll.
  for (const fields of invalid) {
    const result = await poll([closed, { ...ready[1], ...fields }], {
      stopping: true, runtime: { slotDiscovery: 'ready', slots: ['persist:naruto-br-7'] },
    }, true);
    assert.equal(result.ok, false);
    assert.equal(result.value, undefined);
  }
  for (const patch of [
    { runtime: { slotDiscovery: 'ready', slots: [1] } }, { runtime: { slotDiscovery: 'unknown' } },
    { runtime: { loginOperation: { profileId: 1 } } }, { runtime: { speedActive: 1 } },
    { tasks: undefined }, { tasks: [closed, closed] }, { pid: true }, { windowShown: 1 }, { stopping: 0 },
    { cacheResults: [{ requestId: randomUUID(), ok: true }] },
    { cacheResults: [{ requestId: randomUUID(), ok: false, failureStage: 'unknown' }] },
    { deletionResults: [{ id: 'br-1', requestId: randomUUID(), ok: 1 }] },
  ]) assert.equal((await host('host.poll', { ...message, ...patch }, true)).ok, false);
  for (const [role, command, payload] of [
    ['center', 'host.poll', message], ['host', 'batch.start', { requestId: randomUUID(), profileIds: ['br-1'] }],
    ['host', 'unknown.command', {}], ['center', 'unknown.command', {}],
  ]) {
    const response = await request(command, payload, { role, allowError: true });
    assert.equal(response.code, 'ui.command_or_role_is_not_available');
  }
  assert.deepEqual(fs.readFileSync(management), before);
  assert.equal((await request('snapshot')).hostStopping, false);
  assert.equal((await lookup(a.id)).status, 'ready');
  check('malformed reports, Core-only states and unauthorized commands leave the entire poll uncommitted', true);
  assert.deepEqual((await poll([{ ...closed, generation: 2 }])).taskAcks, []);
  assert.equal((await poll([closed], { instance: 'stale' }, true)).ok, false);
  await reserved('br-1');
  const receipt = path.join(root, 'batch-receipts', a.id + '.json');
  // Force atomic replacement to fail with a non-empty directory, without
  // altering the contents of the synthetic management file.
  for (const target of [receipt, management]) {
    const history = target === receipt;
    if (!history) fs.renameSync(management, management + '.held');
    fs.mkdirSync(target);
    fs.writeFileSync(path.join(target, 'blocker'), 'fixture');
    try {
      const failed = await poll([closed], {}, true);
      assert.equal(failed.ok, false);
      assert.equal(failed.value, undefined);
      assert.equal((await lookup(a.id)).status, 'ready');
      await reserved('br-1');
      await reserved('cn-1');
      if (!history) assert.equal(JSON.parse(fs.readFileSync(receipt)).items[0].status, 'closed');
      check(history ? 'history write failure keeps both accounts busy' :
        'a receipt alone cannot release an account before management commits', true);
    } finally {
      fs.renameSync(target, target + '.blocked');
      if (!history) fs.renameSync(management + '.held', management);
    }
  }
  // No application of the first acknowledgement. Force eviction from both
  // bounded snapshots, then reload the actual Core before retransmission.
  const committed = await host('host.poll', message);
  assert.deepEqual(committed.taskAcks, [ack]);
  for (const key of ['tasks', 'cacheJobs', 'discoverSlots', 'deletions']) {
    assert.deepEqual(committed[key], fixture.response[key]);
  }
  for (let i = 0; i < 18; i++) await launch('missing-' + i);
  assert(!(await request('snapshot')).batches.some(batch => batch.id === a.id));
  await restart();
  assert.deepEqual((await poll([closed])).taskAcks, [ack]);
  assert.deepEqual((await poll([closed])).taskAcks, [ack]);
  assert.deepEqual((await poll([{ ...closed, status: 'cancelled' }])).taskAcks, []);
  assert.equal((await lookup(a.id)).status, 'closed');
  await reserved('cn-1');
  assert.equal((await request('snapshot')).profiles.find(p => p.id === 'br-1').cacheBusy, false);
  check('evicted receipts survive restart, retransmission and conflicting reports', true);
  // A rejected item with a real profile must not overwrite a running status,
  // acquire a login grant or turn into work. No cache worker runs here.
  await poll([], { cacheActiveClears: ['br-1', 'cn-1'], runtime: { loginOperation: { profileId: 'cn-1' } } });
  const refused = await launch('cn-1');
  assert.equal(refused.items[0].status, 'rejected');
  const active = await request('snapshot');
  assert.equal(active.profiles.find(p => p.id === 'cn-1').runtimeStatus, 'ready');
  assert.equal(active.runningAccountCount, 1);
  const deniedLogin = await host('credentials.list', {
    operationId: refused.items[0].operationId, origin: 'https://naruto.narutowebgame.com',
  }, true);
  assert.equal(deniedLogin.code, 'ui.command_or_role_is_not_available');
  assert.deepEqual((await poll([])).tasks, []);
  check('all-rejected receipts cannot mask an active profile or authorize login', true);
  const partial = { requestId: randomUUID(), profileIds: ['br-1', 'unknown-profile'] };
  const mixed = await request('batch.start', partial);
  assert.deepEqual(mixed.items.map(item => item.status), ['pending', 'rejected']);
  const dispatched = await poll([]);
  assert.deepEqual(dispatched.tasks.map(task => task.operationId), [mixed.items[0].operationId]);
  const running = { ...ready[0], batchId: mixed.id, operationId: mixed.items[0].operationId };
  assert.deepEqual((await poll([running])).tasks, []);
  const replayed = await request('batch.start', partial);
  assert.equal(replayed.items[0].operationId, running.operationId);
  assert.equal(replayed.items[0].status, 'ready');
  const retry = await launch(mixed.items[1].profileId);
  assert.equal(retry.items[0].status, 'rejected');
  assert.deepEqual((await poll([])).tasks, []);
  await reserved('br-1');
  await reserved('cn-1');
  const completion = await poll([{ ...running, status: 'closed' }]);
  assert.deepEqual(completion.taskAcks.map(item => item.operationId), [running.operationId]);
  await reserved('cn-1');
  check('retrying a partial refusal never redispatches the accepted task or releases another account', true);

  const old = { operationId: ready[1].operationId, profileId: 'cn-1', status: 'failed' };
  await poll([old]);
  await reserved('cn-1');
  await host('host.poll', {
    pid: process.pid, windowShown: true,
    tasks: [{ ...fixture.legacy, operationId: old.operationId, profileId: old.profileId }],
  });
  assert.equal((await lookup(b.id)).status, 'ready');
  const blocked = path.join(root, 'batch-receipts', b.id + '.json');
  fs.mkdirSync(blocked);
  fs.writeFileSync(path.join(blocked, 'blocker'), 'fixture');
  assert.equal((await host('host.closed', {}, true)).ok, false);
  assert.equal((await lookup(b.id)).status, 'ready');
  assert.equal((await request('snapshot')).hostPID, process.pid);
  fs.renameSync(blocked, blocked + '.blocked');
  await host('host.closed', {});
  assert.equal((await lookup(b.id)).status, 'interrupted');
  assert.equal((await request('snapshot')).hostPID, 0);
  assert.equal((await poll([], {}, true)).ok, false);
  process.off('SIGTERM', onTermination);
  process.off('SIGUSR2', onHandoff);
  check('legacy failed reports recover and a failed final close retries without an orphan reservation', true);
  await exerciseRejectedReceipts({ root, request, check, restart });
}
