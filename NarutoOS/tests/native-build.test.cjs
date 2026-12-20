const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'naruto-native-build-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function write(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, value);
}

test('重复安装先注销旧登记再注册，验包只注销本工程的副本', async t => {
  const { unregisterCopy, refreshInstalled } = await import('../scripts/local-app-registration.mjs');
  const root = fs.realpathSync(fixture(t));
  const target = '/Applications/Naruto OS.app';
  const build = path.join(root, 'release/builds.noindex/current/Naruto OS.app');
  const backup = path.join(root, 'release/installation-backups.noindex/old/Naruto OS.app');
  const other = path.join(root, 'release/builds.noindex-other/current/Naruto OS.app');
  for (const app of [build, backup, other]) fs.mkdirSync(app, { recursive: true });
  const link = path.join(root, 'release/builds.noindex/link');
  fs.symlinkSync(path.dirname(other), link);
  let entries = [target, target, build, backup, other];
  const run = (flag, app) => {
    if (flag === '-u') entries = entries.filter(item => item !== app);
    else { assert.equal(flag, '-f'); entries.push(app); }
  };
  for (const app of [target, other, path.join(link, 'Naruto OS.app')])
    unregisterCopy(root, app, assert.fail);
  unregisterCopy(root, build, run);
  assert.deepEqual(entries, [target, target, backup, other]);
  unregisterCopy(root, backup, run);
  refreshInstalled(target, run);
  refreshInstalled(target, run);
  assert.deepEqual(entries, [other, target]);
  assert.throws(() => refreshInstalled(target, flag => { if (flag === '-f') throw Error('registration failed'); }), /registration failed/);
});

test('普通构建失败不复用旧件或半成品，开发和装配都保持 1 倍', async t => {
  const { beginNativeBuild, currentGameSpeed, stageGameSpeed } = await import('../scripts/game-speed-artifact.mjs');
  const root = fixture(t);
  const native = path.join(root, 'dist/prototype/native');
  const staged = path.join(root, 'stage');
  write(path.join(root, 'assets/game-speed/libgame-speed.dylib'), 'legacy');
  beginNativeBuild(native, false)(file => write(file, 'old'));
  const old = currentGameSpeed(native, false).source;
  const finish = beginNativeBuild(native, false);
  assert.throws(() => currentGameSpeed(native, false), /未成功/);
  const warnings = t.mock.method(console, 'warn', () => {});
  finish(file => {
    write(file, 'partial');
    throw Error('fixture compiler failure');
  });
  assert.match(warnings.mock.calls[0].arguments[0], /保持 1 倍/);
  assert.equal(fs.readFileSync(old, 'utf8'), 'old');
  assert.equal(currentGameSpeed(native, false).source, undefined);
  stageGameSpeed(native, staged, false, currentGameSpeed(native, false).record.id);
  assert.deepEqual(fs.readdirSync(staged), ['game-speed.json']);
  assert.equal(currentGameSpeed(staged, false).source, undefined);
  assert.throws(() => currentGameSpeed(native, true), /渠道/);
});

test('Intel 编译失败阻止装配，成功后只取本次动态库，签名后校验最终摘要', async t => {
  const { beginNativeBuild, currentGameSpeed, stageGameSpeed } = await import('../scripts/game-speed-artifact.mjs');
  const root = fixture(t);
  const native = path.join(root, 'native');
  const staged = path.join(root, 'stage');
  assert.throws(() => beginNativeBuild(native, true)(() => { throw Error('failed'); }), /failed/);
  assert.throws(() => stageGameSpeed(native, staged, true), /未成功/);
  beginNativeBuild(native, true)(file => {
    write(file, 'Intel');
    write(path.join(path.dirname(file), 'unknown.dylib'), 'stale');
  });
  const expectedID = currentGameSpeed(native, true).record.id;
  const stagedID = stageGameSpeed(native, staged, true, expectedID, file => fs.appendFileSync(file, ' signed'));
  assert.equal(stagedID, expectedID);
  const target = currentGameSpeed(staged, true);
  assert.equal(target.record.id, stagedID);
  assert.deepEqual(fs.readdirSync(path.dirname(target.source)), ['libgame-speed.dylib']);
  assert.equal(fs.readFileSync(target.source, 'utf8'), 'Intel signed');
  assert.equal(fs.readFileSync(currentGameSpeed(native, true).source, 'utf8'), 'Intel');
  fs.appendFileSync(target.source, 'tampered');
  assert.throws(() => currentGameSpeed(staged, true), /SHA-256/);
});

test('预检后重建拒绝混装另一批次，即使组件摘要相同', async t => {
  const { beginNativeBuild, currentGameSpeed, stageGameSpeed } = await import('../scripts/game-speed-artifact.mjs');
  const root = fixture(t);
  const native = path.join(root, 'native');
  const staged = path.join(root, 'stage');
  beginNativeBuild(native, false)(file => write(file, 'same'));
  const checked = currentGameSpeed(native, false).record.id;
  beginNativeBuild(native, false)(file => write(file, 'same'));
  assert.throws(() => stageGameSpeed(native, staged, false, checked), /预检后构建批次已改变/);
  assert.equal(fs.existsSync(staged), false);
});

test('启动页资源缺失、空文件与内嵌资源截断均拒绝', async t => {
  const { launcherFiles, transformLauncherHtml, validateLauncherFiles } = await import('../scripts/launcher-html-check.mjs');
  const root = fixture(t);
  const source = fs.readFileSync(path.join(__dirname, '../src/renderer/index.html'), 'utf8')
    .replace('<!--paw-symbols-->', () => fs.readFileSync(path.join(__dirname, '../assets/launcher-paw/symbols.svg'), 'utf8'))
    .replace('<!--paw-keyboard-->', () => fs.readFileSync(path.join(__dirname, '../assets/launcher-paw/keyboard.svg'), 'utf8'));
  const html = transformLauncherHtml(source, 'data:image/png;base64,QQ==');
  for (const name of launcherFiles) {
    if (name !== 'bridge.js') write(path.join(root, name), name === 'index.html' ? html : 'fixture');
  }
  assert.throws(() => validateLauncherFiles(root), /bridge.js/);
  write(path.join(root, 'bridge.js'), '');
  assert.throws(() => validateLauncherFiles(root), /bridge.js/);
  write(path.join(root, 'bridge.js'), 'fixture');
  assert.equal(validateLauncherFiles(root), true);
  write(path.join(root, 'index.html'), html.replace('QQ=="', 'QQ=='));
  assert.throws(() => validateLauncherFiles(root), /截断/);
});

test('按三个清单和独立必需件装配，排除同目录旧件、拒绝越界和符号链接', async t => {
  const { stageGameAssets } = await import('../scripts/stage-game-assets.mjs');
  const root = fixture(t);
  const source = path.join(root, 'source');
  const target = path.join(root, 'target');
  const manifests = {
    assists: { modules: [{ targets: [{ file: 'daily/a.swf' }] }] },
    'localization/pack': { resourceOverrides: [{ file: 'a.cfg' }] },
    'activity-assist-9.40Build300': { file: 'a.swf', localizedFile: 'b.swf', localizationOnlyFile: 'c.swf' },
  };
  const expected = [
    'assists/daily/a.swf', 'assists/hud-patch-signing-public.pem',
    'assists/global2x/naruto-core-patched.swf', 'assists/global2x/naruto-core-br-patched.swf',
    'localization/pack/a.cfg', 'localization/pack/mainUI.zh-CN.swf',
    'localization/pack/ninja-archive.zh-CN.json', 'localization/pack/ninja-detail.zh-CN.json',
    ...['a', 'b', 'c'].map(name => 'activity-assist-9.40Build300/' + name + '.swf'),
  ];
  for (const [directory, manifest] of Object.entries(manifests)) {
    write(path.join(source, directory, 'manifest.json'), JSON.stringify(manifest));
    write(path.join(source, directory, 'old.swf'), 'stale');
    expected.push(directory + '/manifest.json');
  }
  for (const file of expected) if (!file.endsWith('manifest.json')) write(path.join(source, file), file);
  stageGameAssets(source, target);
  const files = fs.readdirSync(target, { recursive: true }).filter(name => fs.statSync(path.join(target, name)).isFile());
  assert.deepEqual(files.sort(), expected.sort());
  for (const name of ['../old.swf', 'link.swf']) {
    if (name === 'link.swf') fs.symlinkSync('old.swf', path.join(source, 'assists/link.swf'));
    manifests.assists.modules[0].targets[0].file = name;
    write(path.join(source, 'assists/manifest.json'), JSON.stringify(manifests.assists));
    assert.throws(() => stageGameAssets(source, path.join(root, 'next-' + path.basename(name))), /非法资源路径|包内普通文件/);
  }
});

test('Flash 31 与 34 新装、复用和装配统一校验，签名与架构探测由替身提供', () => {
  execFileSync('python3', ['-B', path.join(__dirname, 'fixtures/flash-runtime.py')]);
});
