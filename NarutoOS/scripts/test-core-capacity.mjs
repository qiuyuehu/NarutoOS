import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { REQUEST_LIMIT, RESPONSE_LIMIT, requestCore } from '../src/prototype/core-transport.cjs';
import { frame, wire, isolated } from '../tests/fixtures/native-core/capacity.mjs';

const sizeError = 'ui.message_too_large';

function verifyProfiles(result, profiles) {
  assert.equal(result.profiles.length, profiles.length);
  const expected = new Map(profiles.map(profile => [profile.id, profile]));
  for (const { id, name, serverNote } of result.profiles) {
    const profile = expected.get(id);
    assert(profile, 'Unexpected or duplicate profile ' + id);
    assert.equal(name, profile.name);
    assert.equal(serverNote, profile.serverNote);
    expected.delete(id);
  }
  assert.equal(expected.size, 0);
}

async function credentials({ root, envelope, request, probe }) {
  const service = 'cn.youye.naruto-os.test.native-core.credentials.' + path.basename(root);
  assert(/^cn\.youye\.naruto-os\.test\.native-core\.credentials\.native-core-capacity-[A-Za-z0-9]+$/.test(service));
  const records = Array.from({ length: 260 }, (_, i) => ({
    id: randomUUID(), origin: 'https://huoying.qq.com',
    username: '合成账号'.repeat(75) + i, password: 'fixture-only', updatedAt: '2026-01-01T00:00:00Z',
  }));
  // Use the actual Core as writer and reader to avoid cross-executable
  // Keychain permission prompts and exercise the normal import limits.
  try {
    for (let i=0; i<records.length; i+=130) {
      const {revision}=await request('snapshot');
      const receipt=await request('catalog.importLocal',{
        revision,requestId:randomUUID(),profiles:[],credentials:records.slice(i,i+130),
      });
      assert.equal(receipt.credentialsChanged,130);
    }
    const result = await request('credentials.metadata');
    assert.equal(result.records.length, records.length);
    assert(result.records.every(record => !('password' in record) && typeof record.version === 'string'));
    assert.deepEqual(result.records.map(r => r.username), records.map(r => r.username));
    const { reply, bytes } = await probe(envelope('credentials.metadata'), RESPONSE_LIMIT);
    assert(reply.ok && bytes > REQUEST_LIMIT);
    console.log('credentials.metadata', { records: records.length, bytes });
  } finally {
    // Keep ownership in the same signed process. The helper cannot always
    // remove a Keychain item created by a separately compiled Core.
    for (const {id} of records) await request('credentials.remove',{id});
    assert.deepEqual((await request('credentials.metadata')).records, []);
  }
}

await isolated(null, async context => {
  const { socket, envelope, request, probe } = context;
  const initial = await probe(envelope('snapshot'));
  assert(initial.reply.ok && initial.bytes < REQUEST_LIMIT);
  const instance = randomUUID();
  const poll = (tasks = [], slots = []) => request('host.poll', {
    pid: process.pid, instance, windowShown: true, tasks, cacheResults: [],
    runtime: { slotDiscovery: 'ready', slots },
  }, 'host');
  await poll();
  const profiles = Array.from({ length: 1000 }, (_, index) => {
    const region = index % 2 ? 'br' : 'cn', slot = Math.floor(index / 2) + 1;
    return { id: region + '-' + slot, region, slot, name: '甲'.repeat(39) + '𠮷', serverNote: '注'.repeat(40) };
  });
  const selectedByRegion = { br: 'br-499', cn: 'cn-499' };
  for (const start of [0, 500]) {
    const { revision } = await request('snapshot');
    const imported = await request('catalog.importLocal', {
      requestId: randomUUID(), revision, selectedByRegion, profiles: profiles.slice(start, start + 500), credentials: [],
    });
    assert.equal(imported.profiles, 500);
  }
  const snapshot = await request('snapshot');
  verifyProfiles(snapshot, profiles);
  assert.deepEqual(snapshot.selectedByRegion, selectedByRegion);
  const center = await request('center.open', { pid: process.pid });
  verifyProfiles(center, profiles);
  assert.deepEqual(center.selectedByRegion, selectedByRegion);
  const slots = profiles.map(p => 'persist:naruto-' + p.id);
  const batch = await request('batch.start', { requestId: randomUUID(), profileIds: profiles.slice(0, 20).map(p => p.id) });
  const work = await poll([], slots);
  verifyProfiles(work, profiles);
  assert.deepEqual(work.tasks.map(t => t.operationId), batch.items.map(t => t.operationId));
  const reports = work.tasks.map(({ batchId, profileId, operationId, generation }) =>
    ({ batchId, profileId, operationId, generation, status: 'ready' }));
  await poll(reports, slots);
  const running = await request('cache.query');
  const legacyPatch=await probe(envelope('preferences.patch',{revision:running.revision,key:'muted',value:true}));
  assert.equal(legacyPatch.reply.code,sizeError);
  assert.equal((await request('snapshot')).preferences.muted,false);
  assert.equal(running.gameCache.length, profiles.length);
  assert.equal(running.runningAccountCount, 20);
  const closed = reports.map(task => ({ ...task, status: 'closed' }));
  for (let i = 0; i < 2; i++) {
    const result = await poll(closed, slots);
    assert.equal(result.tasks.length, 0);
    assert.equal(result.taskAcks.length, 20);
    const byID = new Map(result.taskAcks.map(ack => [ack.operationId, ack]));
    for (const { batchId, ...expected } of closed) assert.deepEqual(byID.get(expected.operationId), { ...expected, instance });
  }
  for (const limit of [undefined, RESPONSE_LIMIT - 1, RESPONSE_LIMIT + 1, String(RESPONSE_LIMIT)]) {
    const { reply, bytes } = await probe(envelope('snapshot'), limit);
    assert.equal(reply.code, sizeError);
    assert.equal(reply.ok, false);
    assert(bytes <= REQUEST_LIMIT && !('value' in reply));
  }
  const current = await request('snapshot');
  verifyProfiles(current, profiles);
  const update = envelope('catalog.importLocal', {
    requestId: randomUUID(), revision: current.revision, profiles: [{ ...profiles[0], name: 'must not commit' }],
    credentials: [], padding: '',
  });
  update.responseLimit = RESPONSE_LIMIT;
  update.payload.padding = 'a'.repeat(REQUEST_LIMIT + 1 - frame(update).length);
  assert.equal(frame(update).length, REQUEST_LIMIT + 1);
  await assert.rejects(requestCore(socket, update), { code: 'ERR_CORE_SIZE' });
  assert.equal((await wire(socket, frame(update))).reply.code, sizeError);
  const exact = envelope('snapshot', { padding: '' });
  exact.responseLimit = RESPONSE_LIMIT;
  exact.payload.padding = 'a'.repeat(REQUEST_LIMIT - frame(exact).length);
  const exactResult = await wire(socket, frame(exact));
  assert.equal(exactResult.reply.value.revision, current.revision);
  verifyProfiles(exactResult.reply.value, profiles);
  console.log('PASS 1000 profiles, Center, Host, replayed ACKs, legacy clients and request byte boundaries', {
    snapshotBytes: exactResult.bytes, hostProfiles: work.profiles.length, operations: reports.length,
  });
  await request('host.closed',{instance},'host');
});

// At the import count limit exercise real pending batches and a full report.
// The registered peer is this fixture process. No game pages are started.
await isolated(null, async ({ envelope, request, probe }) => {
  const profiles = Array.from({length:1000}, (_,i) => {
    const region=i%2 ? 'br' : 'cn', slot=1+Math.floor(i/2);
    return { id:region+'-'+slot, slot, region, name:'合成档案', serverNote:'注'.repeat(16) };
  });
  const instance=randomUUID();
  const poll = tasks => envelope('host.poll',{pid:process.pid,instance,windowShown:true,
    runtime:{slotDiscovery:'ready',slots:[]},tasks,cacheResults:[]},'host');
  const send = async message => {
    const answer=await probe(message, RESPONSE_LIMIT);
    assert.equal(answer.reply.ok,true);
    return answer;
  };
  await send(poll([]));
  const data={revision:(await request('snapshot')).revision,requestId:randomUUID(),profiles,credentials:[]};
  const importBytes=frame({...envelope('catalog.importLocal',data),responseLimit:RESPONSE_LIMIT}).length;
  assert(importBytes <= REQUEST_LIMIT);
  assert.equal((await request('catalog.importLocal',data)).profiles,1000);
  await assert.rejects(request('catalog.importLocal',{...data,revision:(await request('snapshot')).revision,
    requestId:randomUUID(),profiles:[...profiles,{id:'cn-501',slot:501,region:'cn',name:'额外'}]}),
    {code:'ui.invalid_import_format_or_revision'});
  const expected = new Map();
  for (let i=0; i<1000; i+=20) {
    const requestId=randomUUID(), profileIds=profiles.slice(i,i+20).map(p=>p.id);
    const batch=await request('batch.start',{requestId,profileIds});
    assert.deepEqual(batch.items.map(item=>item.profileId),profileIds);
    for (const item of batch.items) expected.set(item.operationId,requestId);
    if (i%200===180) await send(poll([]));
  }
  const pending=await send(poll([]));
  const tasks=pending.reply.value.tasks;
  assert.equal(tasks.length,1000);
  const closed=tasks.map(({batchId,operationId,profileId,generation})=>{
    assert.equal(expected.get(operationId),batchId);
    expected.delete(operationId);
    return {batchId,operationId,profileId,generation,status:'closed'};
  });
  assert.equal(expected.size,0);
  const report=poll(closed);
  const reportBytes=frame({...report,responseLimit:RESPONSE_LIMIT}).length;
  assert(reportBytes<=REQUEST_LIMIT);
  const {reply,bytes}=await send(report);
  assert.deepEqual(new Set(reply.value.taskAcks.map(item=>item.operationId)),new Set(closed.map(item=>item.operationId)));
  assert.equal(reply.value.tasks.length,0);
  const oldest=await request('batch.get',{id:closed[0].batchId});
  assert(oldest.batch.items.every(item=>item.status==='closed'));
  await request('host.closed',{instance},'host');
  console.log('PASS 1000 imports, 50 batches, 1000 acknowledgements and archived lookup',
    {importBytes,workBytes:pending.bytes,reportBytes,ackBytes:bytes});
});

await isolated(null, credentials);

// A fixed-width ID, slot, name and note make each additional record the
// same size. Use one actual Swift snapshot to choose the two boundary cases.
function seed(count) {
  const profiles = Array.from({ length: count }, (_, index) => {
    const slot = 100000 + index;
    return { id: 'cn-' + slot, slot, generation: 1, region: 'cn', name: '𠮷'.repeat(40), serverNote: '𠮷'.repeat(40) };
  });
  return { version: 1, revision: 1, preferences: { language: 'zh-CN' }, profiles, batches: [] };
}

function rss(pid) {
  const coreKiB = Number(execFileSync('/bin/ps', ['-o', 'rss=', '-p', String(pid)], { encoding: 'utf8' }).trim());
  assert(coreKiB > 0);
  return { nodeKiB: Math.round(process.memoryUsage.rss() / 1024), coreKiB };
}

async function measure(count, over = false) {
  const data = seed(count);
  return isolated(data, async ({ pid, envelope, probe, request }) => {
    const before = rss(pid);
    const start = performance.now();
    const { reply, bytes } = await probe(envelope('snapshot'), RESPONSE_LIMIT);
    const elapsedMs = Math.round(performance.now() - start);
    const after = rss(pid);
    console.log('snapshot', { count, bytes, elapsedMs, before, after, code: reply.code });
    if (over) {
      assert.equal(reply.code, sizeError);
      assert.equal(reply.ok, false);
      assert(!('value' in reply));
      await assert.rejects(request('snapshot'), { code: sizeError });
      assert.equal((await request('batch.get', { id: randomUUID() })).found, false);
      return;
    }
    assert(reply.ok);
    verifyProfiles(reply.value, data.profiles);
    const row = Buffer.byteLength(JSON.stringify(reply.value.profiles[0])) + 1;
    const fixed = bytes - count * row;
    const estimate = Math.floor((RESPONSE_LIMIT - fixed) / row);
    verifyProfiles(await request('snapshot'), data.profiles);
    if (count === estimate) {
      const requestId = randomUUID();
      const profiles = seed(count+1).profiles.slice(-1);
      const addition = {revision:reply.value.revision,requestId,profiles,credentials:[]};
      await assert.rejects(request('catalog.importLocal',addition), {code:sizeError});
      const launch = {requestId:randomUUID(),profileIds:data.profiles.slice(0,20).map(p=>p.id)};
      await assert.rejects(request('batch.start',launch), {code:sizeError});
      assert.equal((await request('batch.get',{id:launch.requestId})).found,false);
      await assert.rejects(request('catalog.delete',{requestId:randomUUID(),revision:reply.value.revision,
        id:data.profiles[0].id}), {code:sizeError});
      const preserved = await request('snapshot');
      assert.equal(preserved.revision,reply.value.revision);
      assert.equal(preserved.hostPID,0);
      verifyProfiles(preserved,data.profiles);
      console.log('PASS catalog and batch overflow rejected before writes or Host launch');
    }
    return { estimate, row, fixed };
  });
}

const estimate = await measure(1000);
console.log('8 MiB estimate for this fixture', estimate);
assert(estimate.estimate > 1000 && estimate.estimate < 100000);
await measure(estimate.estimate);
await measure(estimate.estimate + 1, true);
console.log('PASS last complete snapshot and over-limit error, same Core still serves smaller requests');
