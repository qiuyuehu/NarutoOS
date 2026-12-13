const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'naruto-governance-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const cwd = path.join(directory, 'NarutoOS');
  fs.mkdirSync(cwd);
  // Do not inherit an outer repository's index or work tree when invoked from Git.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
  const options = { cwd, env, encoding: 'utf8' };
  function write(file, content) {
    const target = path.join(cwd, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  }
  function run(script, expected, ...args) {
    const entry = path.resolve(__dirname, '..', 'scripts', script + '.mjs');
    const result = spawnSync(process.execPath, [entry, ...args], options);
    const output = result.stdout + result.stderr;
    assert.equal(result.status, expected, output);
    return output;
  }
  function git(...args) {
    return execFileSync('git', args, options).trim();
  }
  function commit() {
    git('add', '.');
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--no-gpg-sign', '-qm', 'fixture');
    return git('rev-parse', 'HEAD');
  }
  function init() {
    git('init', '-q', '..');
    write('.gitignore', '*.ignored.ts\n');
  }
  return { cwd, write, run, git, init, commit };
}

const large = 'x'.repeat(20_001);

test('源码大小按字节计，工作树、暂存区、指定基准和全量报告互不混淆', t => {
  const { write, git, run, init, commit } = fixture(t);
  init();
  const base = commit();
  write('src/新 文件.ts', '界'.repeat(6_666) + 'xx');
  run('check-source-size', 0);
  git('add', 'src');
  write('src/新 文件.ts', '界'.repeat(6_667));
  assert.match(run('check-source-size', 1), /新增源码超限 src\/新 文件\.ts（20001 字节/);
  run('check-source-size', 0, '--staged');
  git('add', 'src');
  write('src/新 文件.ts', 'small');
  run('check-source-size', 0);
  assert.match(run('check-source-size', 1, '--staged'), /新增源码超限/);
  write('src/新 文件.ts', large);
  commit();
  run('check-source-size', 0);
  assert.match(run('check-source-size', 1, '--base', base), /新增源码超限/);
  assert.match(run('check-source-size', 0, '--all'), /源码大小提示 src\/新 文件\.ts/);
});

test('存量超限缩小和重命名允许，增长提示原因，新增副本仍失败', t => {
  const { cwd, write, run, git, init, commit } = fixture(t);
  init();
  write('native/large.swift', large + 'a');
  commit();
  write('native/large.swift', large);
  assert.doesNotMatch(run('check-source-size', 0), /大小提示/);
  write('native/large.swift', large + 'abc');
  assert.match(run('check-source-size', 0), /存量增长 2 字节，请记录增长原因/);
  write('native/large.swift', large + 'a');
  fs.renameSync(path.join(cwd, 'native/large.swift'), path.join(cwd, 'native/改 名.swift'));
  run('check-source-size', 0);
  git('add', '-A');
  run('check-source-size', 0, '--staged');
  write('native/copy.swift', large + 'a');
  assert.match(run('check-source-size', 1), /新增源码超限 native\/copy\.swift/);
});

test('受管范围覆盖各语言，测试与兼容补丁提示，第三方及生成资源排除', t => {
  const { write, run, init, commit } = fixture(t);
  init();
  commit();
  const regular = ['scripts/tool.py', 'scripts/tool.cjs', 'native/view.mm', 'native/view.h',
    'src/main.ts', 'src/panel.css', 'src/panel.html', 'flash-patches/daily/narutoos/task.as',
    'flash-patches/daily/narutoos/art.asinc', '启动.command'];
  const warn = ['tests/check.test.cjs', 'scripts/test-tool.mjs', 'flash-patches/example/com/demo/Task.as'];
  const ignore = ['native/game-speed/fishhook/fishhook.c', 'tests/fixtures/brazil-login/website.js',
    'dist/code.js', 'src/game.swf', 'src/one.ignored.ts', 'pnpm-lock.yaml', 'notes/tool.py'];
  for (const file of [...regular, ...warn, ...ignore]) write(file, large);
  const report = run('check-source-size', 1);
  for (const file of regular) assert.ok(report.includes('新增源码超限 ' + file), report);
  for (const file of warn) assert.ok(report.includes('源码大小提示 ' + file), report);
  for (const file of ignore) assert.ok(!report.includes(file), report);
});

test('静态运行循环与反向依赖失败，定位再导出、require、动态导入和目录入口', t => {
  const { write, run } = fixture(t);
  write('src/main/a.ts', "export * from './dir';");
  write('src/main/dir/index.ts', "const name = 'b'; require('../' + name);");
  write('src/main/b.ts', "export const load = () => import(`./a.js`);");
  write('src/prototype/host/client.ts', 'export const client = 1;');
  write('src/shared/state.ts', "import '../prototype/host/client';");
  write('src/renderer/view.ts', "import { load } from '../main/b'; load();");
  const report = run('check-architecture', 1);
  assert.match(report, /运行依赖循环 .*main\/a\.ts.*dir\/index\.ts.*main\/b\.ts/);
  assert.match(report, /禁止反向依赖 src\/shared\/state\.ts:1 → src\/prototype\/host\/client\.ts/);
  assert.match(report, /禁止反向依赖 src\/renderer\/view\.ts:1 → src\/main\/b\.ts/);
});

test('CJS 的声明不遮蔽实现，跨 TS/JS 循环和反向依赖失败', t => {
  const { write, run } = fixture(t);
  write('src/prototype/client.ts', "import { request } from './transport.cjs'; export const call = request;");
  write('src/prototype/transport.d.cts', 'export declare function request(): void;');
  write('src/prototype/transport.cjs', "require('./client'); exports.request = () => {};");
  write('src/shared/entry.ts', "require('../prototype/transport.cjs');");
  write('src/renderer/view.js', "import '../main/game.js';");
  write('src/main/game.js', 'export const game = 1;');
  const report = run('check-architecture', 1);
  assert.match(report, /运行依赖循环 .*client\.ts.*transport\.cjs.*client\.ts/);
  assert.match(report, /禁止反向依赖 src\/shared\/entry\.ts:1 → src\/prototype\/transport\.cjs/);
  assert.match(report, /禁止反向依赖 src\/renderer\/view\.js:1 → src\/main\/game\.js/);
});

test('仅类型互引和无法静态判断的动态加载提示，不误判注释、局部 require 或已有界面复用', t => {
  const { write, run } = fixture(t);
  write('src/main/a.ts', "import { B } from './b'; export interface A { b: B }");
  write('src/main/b.ts', "import { type A } from './a'; export interface B { a: A }");
  write('src/main/c.ts', "export type { A } from './a'; export type FromB = import('./b').B;");
  write('src/renderer/focus.ts', 'export const focus = 1;');
  write('src/prototype/host/toolbar.ts', "import '../../renderer/focus';");
  write('src/shared/fake.cjs', "module.exports = function (require) { require('../main/a'); };");
  write('src/renderer/view.ts', [
    "// import '../main/a';",
    "const label = \"require('../main/a')\";",
    "function fake(require: Function) { require('../main/a'); }",
    "export function dynamic(name: string) { return import(name); }",
  ].join('\n'));
  const report = run('check-architecture', 0);
  assert.match(report, /类型依赖循环提示 .*main\/a\.ts.*main\/b\.ts/);
  assert.match(report, /动态加载需人工复核 src\/renderer\/view\.ts:4/);
  assert.doesNotMatch(report, /运行依赖循环|禁止反向依赖/);
});
