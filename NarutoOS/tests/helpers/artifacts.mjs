import { currentGameSpeed } from '../../scripts/game-speed-artifact.mjs';
import { specials } from '../../scripts/tests-registry.mjs';
import fs from 'node:fs';
import path from 'node:path';

// Keep native fixture roots under the project's isolated directory, including on first run.
export function fixtureDirectory(prefix, parent = path.resolve(import.meta.dirname, '../../.test-artifacts')) {
  fs.mkdirSync(parent, { recursive: true });
  return fs.mkdtempSync(path.join(parent, prefix));
}

export function flashCompiler(root, script = process.argv[1], args = process.argv.slice(2)) {
  const spec = specials.find(entry => entry.file === 'scripts/' + path.basename(script));
  if (!spec?.version) throw Error('未登记 Flash 版本 ' + script);
  const version = spec.flags.some(flag => args.includes(flag)) ? 34 : spec.version;
  const tools = path.join(root, '.test-artifacts/pure-timer-speed-probe/toolchain');
  const paths = {
    java: 'java/jdk8u504-b01/Contents/Home/bin/java', flex: 'flex/lib/mxmlc.jar',
    frameworks: 'flex/frameworks', player: 'playerglobal/32.0/playerglobal.swc',
  };
  for (const [key, relative] of Object.entries(paths)) {
    const target = path.join(tools, relative);
    try {
      fs.accessSync(target, key === 'java' ? fs.constants.X_OK : fs.constants.R_OK);
      if (key === 'frameworks' ? !fs.statSync(target).isDirectory() : !fs.statSync(target).isFile()) throw Error();
    } catch {
      throw Error('Flash 专项前置条件缺失或不可用，未执行验证 ' + target);
    }
    paths[key] = target;
  }
  const plugin = path.join(root, 'runtime', 'flash-' + version, 'PepperFlashPlayer.plugin/Contents/MacOS/PepperFlashPlayer');
  try {
    fs.accessSync(plugin, fs.constants.R_OK);
    if (!fs.statSync(plugin).isFile()) throw Error();
  } catch {
    throw Error('Flash ' + version + ' 播放器不可用，未执行验证 ' + plugin);
  }
  if (args.includes('--10x') || spec.flags.some(flag => args.includes(flag))) {
    try {
      paths.speedLibrary = currentGameSpeed(path.join(root, 'dist/prototype/native'), false).source;
      if (!paths.speedLibrary) throw Error('本次构建已降级');
    } catch (error) {
      throw Error('缺少可用变速组件，请先执行 pnpm prototype:build。' + error.message);
    }
  }
  return paths;
}
