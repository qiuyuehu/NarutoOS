import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const manifest = 'game-speed.json';
const library = 'libgame-speed.dylib';
const digest = data => createHash('sha256').update(data).digest('hex');
const file = (directory, id) => path.join(directory, 'speed-' + id, library);

function readArtifact(filename) {
  if (!fs.lstatSync(filename).isFile()) throw Error('变速组件必须是普通文件');
  const data = fs.readFileSync(filename);
  if (!data.length) throw Error('变速组件文件为空');
  return data;
}

function publish(directory, record) {
  const temporary = path.join(directory, record.id + '.tmp');
  fs.writeFileSync(temporary, JSON.stringify(record, null, 2), { flag: 'wx' });
  fs.renameSync(temporary, path.join(directory, manifest));
}

// Invalidate the last successful build before compiling any prototype target.
// Only the final step can publish the optional library, never a partial output.
export function beginNativeBuild(directory, intel) {
  const record = { id: randomUUID(), intel, status: 'building' };
  fs.mkdirSync(directory, { recursive: true });
  publish(directory, record);
  return compile => {
    const output = file(directory, record.id);
    fs.mkdirSync(path.dirname(output));
    try {
      const inputs = compile(output);
      record.sha256 = digest(readArtifact(output));
      record.inputs = inputs;
      record.status = 'ready';
    } catch (error) {
      if (intel) throw error;
      console.warn('游戏变速挂钩编译失败，该功能将保持 1 倍', error.message);
      record.status = 'disabled';
    }
    if (JSON.parse(fs.readFileSync(path.join(directory, manifest))).id !== record.id) {
      throw Error('原生构建已被另一批次取代');
    }
    publish(directory, record);
    return record.id;
  };
}

export function gameSpeedInputs(flags) {
  const sources = ['hook.c', 'fishhook/fishhook.c', 'fishhook/fishhook.h'];
  return { flags, sources: Object.fromEntries(sources.map(name =>
    [name, digest(fs.readFileSync(path.join('native/game-speed', name)))])) };
}

export function currentGameSpeed(directory, intel) {
  const record = JSON.parse(readArtifact(path.join(directory, manifest)));
  if (record.intel !== intel || typeof record.id !== 'string' || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(record.id)) {
    throw Error('变速组件构建清单无效或渠道不匹配');
  }
  if (!intel && record.status === 'disabled') return { record };
  if (record.status !== 'ready') throw Error('本次变速组件构建未成功');
  const source = file(directory, record.id);
  if (!fs.lstatSync(path.dirname(source)).isDirectory() || digest(readArtifact(source)) !== record.sha256) {
    throw Error('变速组件 SHA-256 与本次构建不匹配');
  }
  return { record, source };
}

export function stageGameSpeed(directory, destination, intel, expectedID, sign) {
  const { record, source } = currentGameSpeed(directory, intel);
  if (record.id !== expectedID) throw Error('变速组件预检后构建批次已改变，停止装配');
  fs.mkdirSync(destination, { recursive: true });
  if (source) {
    const staged = file(destination, record.id);
    fs.mkdirSync(path.dirname(staged));
    fs.copyFileSync(source, staged, fs.constants.COPYFILE_EXCL);
    if (digest(readArtifact(staged)) !== record.sha256) throw Error('变速组件复制后摘要不匹配');
    if (intel) {
      sign(staged);
      record.unsignedSHA256 = record.sha256;
      record.sha256 = digest(readArtifact(staged));
    }
  }
  publish(destination, record);
  return record.id;
}
