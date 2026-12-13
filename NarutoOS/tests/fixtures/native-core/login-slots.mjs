import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';

// Repeat only the explicitly uncommitted request, never change its revision.
export async function createProfile(request, payload) {
  for (let i = 0; ; i++) {
    try { return await request('catalog.create', payload); }
    catch (error) {
      if (error.code !== 'error.slotsPending' || i >= 50) throw error;
      await delay(100);
    }
  }
}

export async function exerciseSlots({ root, project, request, check, restart, until }) {
  const service = 'cn.youye.naruto-os.test.sessions.native-core.' + path.basename(root);
  function seed(value) {
    const result = spawnSync(path.join(project, 'dist/native/keychain'), [], {
      input: JSON.stringify({ action: 'write', service, value: JSON.stringify(value) })
    });
    assert.equal(result.status, 0);
    assert.equal(JSON.parse(result.stdout).ok, true);
  }
  const params = async region => ({ region, requestId: randomUUID(), name: '新建测试档案', serverNote: '',
    revision: (await request('snapshot')).revision });
  await request('catalog.importLocal', { ...await params('br'), profiles: [], credentials: [], deletedIds: ['br-6'] });
  const first = await params('br');
  seed({ version: 1, partitions: 'invalid' });
  check('a cold lookup does not assume an empty session store',
    (await request('catalog.create', first, { allowError: true })).code === 'error.slotsPending');
  await assert.rejects(createProfile(request, first), { code: 'error.slotsUnavailable' });
  const before = await request('snapshot');
  check('failed discovery leaves existing profiles usable and no receipt', before.profiles.length === 2 &&
    before.revision === first.revision && before.hostPID === 0);
  const sessions = ids => ({ version: 1, partitions: Object.fromEntries(ids.map(id => ['persist:naruto-' + id, []])) });
  async function unavailable(label) {
    await assert.rejects(createProfile(request, first), { code: 'error.slotsUnavailable' });
    const snapshot = await request('snapshot');
    assert.deepEqual(snapshot.profiles, before.profiles);
    check(label, snapshot.revision === first.revision && snapshot.hostPID === 0);
  }
  seed({ version: true, partitions: {} });
  await unavailable('a boolean session version cannot certify an empty Keychain');
  seed(sessions([]));
  const host = path.join(root, 'host'), partitions = path.join(host, 'Partitions');
  const target = path.join(root, 'synthetic-target');
  fs.mkdirSync(path.join(target, 'naruto-br-8'), { recursive: true });
  fs.symlinkSync(target, host);
  await unavailable('a linked Host directory cannot certify free slots');
  fs.renameSync(host, path.join(root, 'linked-host'));
  fs.mkdirSync(host);
  fs.symlinkSync(target, partitions);
  await unavailable('a linked Partitions directory cannot supply historical accounts');
  fs.renameSync(partitions, path.join(root, 'linked-partitions'));
  fs.mkdirSync(partitions);
  const entry = path.join(partitions, 'naruto-br-7');
  fs.writeFileSync(entry, 'synthetic', { flag: 'wx' });
  await unavailable('a regular file cannot occupy a partition directory');
  fs.renameSync(entry, path.join(root, 'partition-file'));
  fs.symlinkSync(target, entry);
  await unavailable('a partition link cannot supply a historical account');
  fs.renameSync(entry, path.join(root, 'linked-slot'));
  seed(sessions(['br-3', 'br-4', 'br-6', 'cn-9']));
  const other = await params('br');
  assert.equal((await request('catalog.create', first, { allowError: true })).code, 'error.slotsPending');
  for (const id of ['br-2', 'br-4']) fs.mkdirSync(path.join(root, 'host/Partitions/naruto-' + id), { recursive: true });
  const results = await Promise.allSettled([first, other].map(payload => createProfile(request, payload)));
  const winner = results.findIndex(item => item.status === 'fulfilled');
  assert.equal(results[winner]?.value.id, 'br-7');
  assert.equal(results[1 - winner].reason.code, 'error.profileConflict');
  const saved = await request('snapshot');
  assert.deepEqual(saved.profiles.map(p => p.id).sort(), ['br-1','br-2','br-3','br-4','br-7','cn-1','cn-9']);
  check('disk, Keychain, duplicates, tombstones and concurrent requests share one committed allocation',
    saved.profiles.filter(p => p.identityNeedsConfirmation).length === 4 &&
    saved.revision === first.revision + 1 && saved.hostPID === 0);
  await restart();
  assert.equal((await request('catalog.create', [first, other][winner])).id, 'br-7');
  check('restart retains the receipt and discovers the other region independently',
    (await createProfile(request, await params('cn'))).id === 'cn-10');
  seed(sessions(['br-3', 'br-4', 'br-6', 'cn-9', 'cn-12']));
  await request('batch.start', {requestId: randomUUID(), profileIds: ['br-1']});
  await until(async () => (await request('snapshot')).profiles.some(p => p.id === 'cn-12' && p.identityNeedsConfirmation), 15000);
  check('first game Host scan discovers Keychain-only history before the periodic refresh', true);
}
