import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { mayStartCore, requestCore } from '../src/prototype/core-transport.cjs';
import crypto from 'node:crypto';
const project=path.resolve(import.meta.dirname,'..');
const root=path.join(project,'.test-artifacts/native-core-live');
const source=path.join(os.homedir(),'Library/Application Support/Naruto OS');
const catalog=JSON.parse(fs.readFileSync(path.join(source,'account-profiles.json'),'utf8'));
if(catalog.version!==1||!Array.isArray(catalog.profiles)||catalog.pendingDeletes?.length)throw Error('旧档案格式异常或仍在清理，未同步');
const token=JSON.parse(fs.readFileSync(path.join(root,'capabilities.json'),'utf8')).center;
const socket='/tmp/naruto-c-'+process.getuid()+'-'+crypto.createHash('sha256').update(root).digest('hex').slice(0,16)+'.sock';
async function request(command, payload = {}) {
  try { return await requestCore(socket, { v: 1, role: 'center', token, command, payload }, { timeout: 10000 }); }
  catch (error) {
    if (mayStartCore(error)) throw Error('请先打开新版启动中心');
    throw error;
  }
}
const snapshot=await request('snapshot');
const result=await request('catalog.importLocal',{requestId:crypto.randomUUID(),revision:snapshot.revision,profiles:catalog.profiles,selectedByRegion:catalog.selectedByRegion,deletedIds:catalog.deletedIds});
console.log(JSON.stringify({profiles:result.profiles}));
