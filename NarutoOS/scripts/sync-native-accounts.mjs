// Explicit local import; source files/keychain stay unchanged. Secrets only cross
// the private socket in memory and never enter arguments, logs or artifact files.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { decodeJSON, mayStartCore, requestCore } from '../src/prototype/core-transport.cjs';
import crypto from 'node:crypto';
import {spawn} from 'node:child_process';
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
function readPasswords() {
  return new Promise((resolve, reject) => {
    const child = spawn(path.join(project, 'dist/native/keychain'), [], { stdio: ['pipe', 'pipe', 'ignore'] });
    const parts = [];
    let settled = false;
    const timer = setTimeout(() => { finish(Error('钥匙串读取超时')); child.kill(); }, 60000);
    function finish(error, records) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve(records);
    }
    child.on('error', () => finish(Error('钥匙串组件不可用')));
    child.stdin.on('error', () => finish(Error('钥匙串请求失败')));
    child.stdout.on('data', part => { if (!settled) parts.push(part); });
    child.on('close', code => {
      if (settled) return;
      try {
        const reply = decodeJSON(Buffer.concat(parts));
        if (code !== 0 || !reply.ok) throw Error();
        const records = JSON.parse(reply.value);
        if (!Array.isArray(records)) throw Error();
        finish(null, records);
      } catch { finish(Error('旧密码库读取失败，原资料保留')); }
    });
    child.stdin.end(JSON.stringify({ action: 'read', service: 'cn.youye.naruto-os.credentials' }));
  });
}
const credentials=await readPasswords();
const snapshot=await request('snapshot');
const result=await request('catalog.importLocal',{requestId:crypto.randomUUID(),revision:snapshot.revision,profiles:catalog.profiles,selectedByRegion:catalog.selectedByRegion,deletedIds:catalog.deletedIds,credentials});
console.log(JSON.stringify({profiles:result.profiles,credentialsChanged:result.credentialsChanged,credentialsTotal:result.credentialsTotal}));
