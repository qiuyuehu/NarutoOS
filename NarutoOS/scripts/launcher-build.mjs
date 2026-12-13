import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { currentGameSpeed } from './game-speed-artifact.mjs';

export const candidateMode = 'matrix-hidden-v1';
const protocol = 2;
const native = 'dist/prototype/native';
const manifest = native + '/launcher-tests.json';

export function digest(file) {
  if (!fs.lstatSync(file).isFile()) throw Error('测试产物必须是普通文件');
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

export const inputs = [native + '/center', native + '/core', 'dist/shared/messages.json',
  'dist/renderer/index.html', ...['host.js','host-preload.js','toolbar.js','toolbar.html','toolbar.css','host-style.css']
    .map(name => 'dist/prototype/' + name),
  ...['launcher-build','launcher-report','launcher-run','tests-registry','test-quiet','test-interface-languages',
    'test-launcher-center','test-game-cache','test-receipt-boundaries','test-launcher-html','launcher-html-check']
    .map(name => 'scripts/' + name + '.mjs'),
  'scripts/test-focus.mjs','tests/focus-window.cjs','scripts/fixtures/launcher-observer.swift',
  'scripts/fixtures/game-cache-electron.js','tests/interface-toolbar-window.cjs','tests/i18n-startup.swift',
  ...['launcher-check.js','i18n-check.js','game-cache-check.js','capacity.mjs','login-slots.mjs']
    .map(name => 'tests/fixtures/native-core/' + name),
  'tests/fixtures/host-poll.json','tests/helpers/host-task-queue.cjs','tests/helpers/artifacts.mjs','tests/helpers/i18n.cjs',
  ...['launcher-run','launcher-bridge','interface-languages','core-transport'].map(name => 'tests/' + name + '.test.cjs')];

function inventory(project) {
  const launcher = 'dist/prototype/launcher';
  const sources = fs.readdirSync(path.join(project,'src'), {recursive:true}).sort()
    .filter(name => /\.(?:ts|swift|cjs|json|js|css|html)$/.test(name)).map(name => 'src/' + name);
  const files = [...inputs, ...sources, ...fs.readdirSync(path.join(project, launcher)).sort().map(name => launcher + '/' + name)];
  return Object.fromEntries(files.map(file => [file, digest(path.join(project, file))]));
}

export function recordLauncherBuild(project, id, executables) {
  const record = { id, protocol, mode: candidateMode, files: inventory(project) };
  for (const role of ['core','center']) {
    const file = native + '/' + role;
    if (record.files[file] !== executables[file]) throw Error('原生程序已被另一批构建替换');
  }
  fs.writeFileSync(path.join(project, manifest), JSON.stringify(record, null, 2));
}

export function launcherBuild(project, expected) {
  const { record } = currentGameSpeed(path.join(project, native), false);
  const build = JSON.parse(fs.readFileSync(path.join(project, manifest)));
  if (build.protocol !== protocol || build.mode !== candidateMode || build.id !== record.id || (expected && build.id !== expected) ||
      JSON.stringify(build.files) !== JSON.stringify(inventory(project))) {
    throw Error('启动中心模式、批次或文件摘要不匹配，请重新执行 pnpm prototype:build');
  }
  return build;
}

// Run private copies so a concurrent rebuild cannot substitute an older executable after preflight.
export function stageCandidate(project, root) {
  if (path.dirname(root) !== path.join(project, '.test-artifacts') ||
      !/^native-core-launcher-[a-zA-Z0-9]{6}$/.test(path.basename(root)) ||
      fs.realpathSync(root) !== root || fs.readdirSync(root).length) throw Error('需要全新的隔离目录');
  const build = launcherBuild(project);
  for (const role of ['core', 'center']) {
    const file = native + '/' + role;
    const copy = path.join(root, role);
    fs.copyFileSync(path.join(project, file), copy, fs.constants.COPYFILE_EXCL);
    if (digest(copy) !== build.files[file]) throw Error('隔离副本与开发构建不符');
    fs.accessSync(copy, fs.constants.X_OK);
  }
  return role => {
    launcherBuild(project, build.id);
    const copy = path.join(root, role);
    if (digest(copy) !== build.files[native + '/' + role]) throw Error('测试程序已改变');
    return copy;
  };
}
