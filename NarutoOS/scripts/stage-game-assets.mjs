import fs from 'node:fs';
import path from 'node:path';

// check-assets has already verified the pack contracts. Take only the files
// they reference plus the independent resources opened directly by the Host.
export function stageGameAssets(source, destination) {
  function stage(directory, select) {
    const base = path.join(source, directory);
    if (fs.realpathSync(base) !== path.join(fs.realpathSync(source), directory)) {
      throw Error('资源目录不能是符号链接 ' + directory);
    }
    function read(name) {
      if (typeof name !== 'string' || !name.split('/').every(part => /^[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(part))) {
        throw Error('非法资源路径 ' + name);
      }
      const file = path.join(base, name);
      if (fs.realpathSync(file) !== path.join(fs.realpathSync(base), name) || !fs.lstatSync(file).isFile()) {
        throw Error('资源必须是包内普通文件 ' + name);
      }
      const data = fs.readFileSync(file);
      if (!data.length) throw Error('资源为空 ' + name);
      return data;
    }
    function write(name, data) {
      const target = path.join(destination, directory, name);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, data, { flag: 'wx' });
    }
    const manifest = read('manifest.json');
    const files = select(JSON.parse(manifest));
    write('manifest.json', manifest);
    for (const name of new Set(files)) write(name, read(name));
  }
  stage('assists', ({ modules }) => [
    ...modules.flatMap(module => module.targets.map(target => target.file)),
    'hud-patch-signing-public.pem', 'global2x/naruto-core-patched.swf', 'global2x/naruto-core-br-patched.swf',
  ]);
  stage('localization/pack', ({ resourceOverrides }) => [
    ...resourceOverrides.map(resource => resource.file),
    'mainUI.zh-CN.swf', 'ninja-archive.zh-CN.json', 'ninja-detail.zh-CN.json',
  ]);
  stage('activity-assist-9.40Build300', pack => [pack.file, pack.localizedFile, pack.localizationOnlyFile]);
}
