import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

// Runs after the fixture Host has closed. Each request is a new UUID unless
// explicitly replayed. No assumption that rejection increments the revision.
export async function exerciseRejectedReceipts({ root, request, check, restart }) {
  const management = path.join(root, 'management.json');
  const history = id => path.join(root, 'batch-receipts', id + '.json');
  const snapshot = () => request('snapshot');
  const targeted = batchId => request('center.open', { pid: process.pid, batchId });
  const lookup = id => request('batch.get', { id });
  const start = (payload, allowError = false) => request('batch.start', payload, { allowError });
  const missing = (profile = 'missing-profile') => ({ requestId: randomUUID(), profileIds: [profile] });
  const visible = (state, id) => state.batches.some(batch => batch.id === id);

  async function absent(id) {
    assert.deepEqual(await lookup(id), { found: false });
    assert.equal(visible(await snapshot(), id), false);
    assert.equal(visible(await targeted(id), id), false);
  }

  async function reject(payload) {
    const batch = await start(payload);
    assert.equal(batch.id, payload.requestId);
    assert.deepEqual(batch.profileIds, payload.profileIds);
    assert.equal(batch.items.length, 1);
    const [item] = batch.items;
    assert.equal(item.profileId, payload.profileIds[0]);
    assert.equal(item.status, 'rejected');
    assert.equal(item.reason, 'unknown-profile');
    assert.equal(item.accepted, false);
    assert.ok(item.operationId);
    return batch;
  }

  async function replay(batch) {
    const { id: requestId, profileIds } = batch;
    assert.deepEqual(await lookup(requestId), { found: true, batch });
    assert.deepEqual(await start({ requestId, profileIds }), batch);
    const conflict = await start({ requestId, profileIds: ['other-missing'] }, true);
    assert.equal(conflict.code, 'ui.request_id_was_reused');
  }

  // Preserve all synthetic bytes. A non-empty directory prevents even a
  // privileged test from atomically replacing the selected target.
  async function blocked(file, run) {
    const held = file + '.held-' + randomUUID();
    const original = fs.existsSync(file) ? fs.readFileSync(file) : undefined;
    if (original) fs.renameSync(file, held);
    try {
      fs.mkdirSync(file);
      fs.writeFileSync(path.join(file, 'blocker'), 'synthetic');
      await run();
    } finally {
      if (fs.existsSync(file)) fs.renameSync(file, file + '.blocked-' + randomUUID());
      if (original) {
        fs.renameSync(held, file);
        assert.deepEqual(fs.readFileSync(file), original);
      }
    }
  }

  const initial = await snapshot();
  assert.equal(initial.hostPID, 0);
  assert.equal(initial.runningAccountCount, 0);
  const first = await reject(missing());
  assert.equal(visible(await snapshot(), first.id), true);
  await restart();
  await replay(first);
  check('an all-rejected batch is durable immediately without a later launch', true);

  for (const reboot of [false, true]) {
    const payload = missing(), id = payload.requestId;
    await absent(id);
    const before = await snapshot();
    fs.accessSync(path.dirname(history(id)), fs.constants.W_OK);
    await blocked(management, async () => {
      const failed = await start(payload, true);
      assert.equal(failed.ok, false);
      assert.equal(failed.code, 'ui.read_or_write_incomplete_original_data_was');
      assert.equal(failed.value, undefined);
      await absent(id);
      const after = await snapshot();
      for (const field of ['batches', 'profiles', 'revision', 'selectedByRegion', 'runningAccountCount', 'hostPID']) {
        assert.deepEqual(after[field], before[field]);
      }
      await replay(first);
    });
    if (reboot) await restart();
    await absent(id);
    const retried = await reject(payload);
    await replay(retried);
    assert.equal(visible(await targeted(id), id), true);
    check('management failure publishes nothing; same ID retries ' + (reboot ? 'after restart' : 'in process'), true);
  }

  // Neither an ordinary save nor recovery may discard a committed batch
  // when the archive can't take over. Test recovery before any further save.
  const saved = await reject(missing());
  const bytes = fs.readFileSync(management);
  await blocked(history(saved.id), async () => {
    const error = await restart({ expectFailure: true });
    assert.equal(error, '启动资料读取失败');
    assert.deepEqual(fs.readFileSync(management), bytes);
  });
  await restart();
  await replay(saved);
  check('blocked recovery fails startup with a diagnostic and preserves management for retry', true);

  const prior = await reject(missing()), following = missing();
  await blocked(history(prior.id), async () => {
    const unchanged = fs.readFileSync(management);
    const failure = await start(following, true);
    assert.equal(failure.code, 'ui.read_or_write_incomplete_original_data_was');
    assert.deepEqual(fs.readFileSync(management), unchanged);
    await replay(prior);
    await absent(following.requestId);
  });
  await replay(await reject(following));
  check('archive failure retains the previous receipt without publishing the next', true);

  const small = [];
  for (let i = 0; i < 18; i++) small.push(await reject(missing('missing-' + i)));
  const recent = await snapshot();
  assert.deepEqual(recent.batches.map(b => b.id), small.slice(-16).map(b => b.id));
  await restart();
  const evicted = small[0];
  assert.equal(visible(await snapshot(), evicted.id), false);
  assert.equal(visible(await targeted(evicted.id), evicted.id), true);
  for (const batch of small) await replay(batch);
  check('16-entry eviction and restart retain every refusal and its original operation', true);

  // One batch over the entire display budget, then two that fit separately.
  const oversized = await reject(missing('x'.repeat(34_000)));
  const length = value => Buffer.byteLength(JSON.stringify(value));
  assert.ok(length(oversized) > 65_536 && length(oversized) < 256 * 1024);
  await replay(oversized);
  await restart();
  await replay(oversized);
  const left = await reject(missing('y'.repeat(19_000)));
  const right = await reject(missing('z'.repeat(19_000)));
  assert.ok(length(left) < 65_536 && length(right) < 65_536 && length(left) + length(right) > 65_536);
  const bounded = await snapshot();
  assert.ok(visible(bounded, right.id) && !visible(bounded, left.id));
  assert.ok(bounded.batches.length <= 16 && bounded.batches.reduce((n, b) => n + length(b), 0) <= 65_536);
  await restart();
  for (const batch of [left, right, oversized]) await replay(batch);
  check('byte trimming and an oversized single refusal keep ID-based lookup and replay', true);

  // A v1 standalone receipt can also be the only remaining evidence for an
  // old request. A missing/unsearchable directory cannot prove the ID is new.
  const legacy = {
    id: randomUUID(), profileIds: ['legacy-unknown'], autoClose: true,
    items: [{ operationId: randomUUID(), profileId: 'legacy-unknown', generation: 0,
      status: 'rejected', reason: 'unknown-profile', accepted: false }],
  };
  const legacyBytes = Buffer.from(JSON.stringify(legacy));
  fs.writeFileSync(history(legacy.id), legacyBytes, { flag: 'wx' });
  await replay(legacy);
  const directory = path.dirname(history(legacy.id));
  const priorManagement = fs.readFileSync(management);
  fs.renameSync(directory, directory + '.held');
  try {
    for (const obstruction of ['absent', 'file']) {
      if (obstruction === 'file') fs.writeFileSync(directory, 'synthetic blocker', { flag: 'wx' });
      const get = await request('batch.get', { id: legacy.id }, { allowError: true });
      const retry = await start({ requestId: legacy.id, profileIds: legacy.profileIds }, true);
      assert.equal(get.code, 'ui.could_not_read_batch_receipt');
      assert.equal(retry.code, 'ui.could_not_read_batch_receipt');
      assert.deepEqual(fs.readFileSync(management), priorManagement);
    }
  } finally {
    if (fs.existsSync(directory)) fs.renameSync(directory, directory + '.blocked');
    fs.renameSync(directory + '.held', directory);
  }
  await replay(legacy);
  await reject(missing());
  await restart();
  await replay(legacy);
  assert.deepEqual(fs.readFileSync(history(legacy.id)), legacyBytes);
  check('unavailable history cannot authorize same-ID replacement of a legacy refusal', true);

  const file = history(evicted.id);
  const damaged = Buffer.from('{"damaged":true}');
  fs.renameSync(file, file + '.held');
  try {
    fs.writeFileSync(file, damaged);
    const failed = await request('batch.get', { id: evicted.id }, { allowError: true });
    assert.equal(failed.code, 'ui.could_not_read_batch_receipt');
    assert.deepEqual(fs.readFileSync(file), damaged);
  } finally {
    if (fs.existsSync(file)) fs.renameSync(file, file + '.damaged');
    fs.renameSync(file + '.held', file);
  }
  await replay(evicted);
  await replay(first);
  const final = await snapshot();
  assert.equal(final.hostPID, 0);
  assert.equal(final.runningAccountCount, 0);
  assert.deepEqual(final.profiles, initial.profiles);
  assert.doesNotMatch(fs.readFileSync(path.join(root, 'core-events.log'), 'utf8'), /host-spawn/);
  check('a damaged evicted receipt reports an error without rewriting it or starting work', true);
}
