import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';

export async function exerciseImportRecovery({ root, request, check, restart }) {
  const file = path.join(root, 'management.json');
  const state = () => JSON.parse(fs.readFileSync(file));
  const profile = { id:'cn-4', slot:4, region:'cn', name:'合成资料', serverNote:'待重试' };
  const credential = { id:'synthetic-retry', origin:'https://passport.narutowebgame.com',
    username:'synthetic-retry', password:'synthetic-old', updatedAt:'2020-01-01T00:00:00.500Z' };
  const original = state();
  const payload = { requestId:randomUUID(), revision:original.revision, profiles:[profile],
    selectedByRegion:{cn:'cn-4'}, deletedIds:['br-9'] };
  const attempt = extra => request('catalog.importLocal', {...payload,...extra}, {allowError:true});
  for (const extra of [{profiles:[{...profile,slot:true,id:'cn-1'}]}, {deletedIds:['cn-9007199254740992']},
    {revision:true}, {credentials:[credential]}]) {
    assert.equal((await attempt(extra)).ok,false);
  }
  // A nonempty directory prevents even a privileged process from replacing the file.
  fs.renameSync(file,file+'.held');
  fs.mkdirSync(file);
  fs.writeFileSync(path.join(file,'block'),'fixture');
  try {
    const result = await attempt();
    assert.equal(result.ok,false);
    assert.equal((await attempt()).ok,false);
    const snapshot = await request('snapshot');
    check('the partial failure keeps catalog, selection, revision and request uncommitted',
      snapshot.revision === original.revision && !snapshot.profiles.some(p => p.id === profile.id) &&
      snapshot.selectedByRegion.cn === 'cn-1');
  } finally {
    fs.renameSync(file,file+'.blocked');
    fs.renameSync(file+'.held',file);
  }
  assert.deepEqual(state(),original);
  await restart();
  assert.equal(state().mutations[payload.requestId],undefined);
  const first = await request('catalog.importLocal',payload);
  assert.equal(first.credentialsChanged,0);
  assert.deepEqual(await request('catalog.importLocal',payload),first);
  assert.deepEqual(await request('catalog.importLocal',payload),first);
  assert.equal((await attempt({requestId:payload.requestId.toUpperCase()})).code,'ui.request_id_conflict');
  const saved = state();
  assert.deepEqual(saved.mutations[payload.requestId],first);
  assert.deepEqual(saved.deletedIds,['br-9']);
  assert.equal(saved.selectedByRegion.cn,profile.id);
  check('restart and replay converge on one profile-only catalog commit',
    saved.profiles.filter(p => p.id === profile.id).length === 1 && saved.revision === original.revision+1);
}
