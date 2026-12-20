const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const inspector = import('../scripts/inspect-storage.mjs');
const artifacts = 'NarutoOS/.test-artifacts';

function fixture(t) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'storage-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function write(root, relative, text = 'fixture-only') {
  const file = path.join(root, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
}

// Snapshot only synthetic data, including link destinations without following them.
function snapshot(file) {
  const stat = fs.lstatSync(file, { bigint: true });
  const contents = stat.isDirectory() ? fs.readdirSync(file).sort().map(name => [name, snapshot(path.join(file, name))])
    : stat.isSymbolicLink() ? fs.readlinkSync(file) : fs.readFileSync(file);
  return [stat.ino, stat.mode, stat.mtimeNs, contents];
}

// Callers enumerate the expected unique entries explicitly, including directory metadata.
function usage(...files) {
  const stats = files.map(file => fs.lstatSync(file, { bigint: true }));
  return {
    logical: stats.reduce((sum, stat) => sum + stat.size, 0n),
    allocated: stats.reduce((sum, stat) => sum + 512n * stat.blocks, 0n),
  };
}

test('空仓库含目录自身，分配与逻辑字节按同一组唯一条目计算', async t => {
  const { inspectStorage } = await inspector;
  const root = fixture(t);
  assert.deepEqual(inspectStorage(root).total, usage(root));
  const empty = path.join(root, 'empty');
  fs.mkdirSync(empty);
  const file = write(root, 'original', 'one');
  fs.truncateSync(file, 1024 * 1024);
  fs.linkSync(file, path.join(empty, 'another-name'));
  const before = snapshot(root);
  const report = inspectStorage(root);
  assert.equal(report.complete, true);
  assert.equal(report.duplicates, 1);
  assert.deepEqual(report.total, usage(root, empty, file));
  assert.deepEqual(snapshot(root), before);
});

test('联调内的嵌套缓存、数据库日志和临时后缀为重叠观察，不能改变保护分类', async t => {
  const { inspectStorage, formatStorage } = await inspector;
  const root = fixture(t);
  const base = path.join(root, artifacts);
  const live = path.join(base, 'native-core-direct-live');
  const cache = path.join(live, 'Cache');
  const nested = path.join(cache, 'Code Cache');
  const log = write(nested, '000012.LOG');
  const temp = write(cache, 'one.tmp');
  const other = write(live, 'two.temp');
  const plain = write(live, 'three.log.bak');
  const unknown = write(base, 'secret-directory/Cache.log/private-name');
  fs.linkSync(log, path.join(live, 'copy.log'));
  const before = snapshot(root);
  const report = inspectStorage(root);
  assert.deepEqual(report.artifacts.get('native-core-direct-live'), usage(live, cache, nested, log, temp, other, plain));
  assert.deepEqual(report.areas.get(artifacts), usage(base, live, cache, nested, log, temp, other, plain,
    path.dirname(path.dirname(unknown)), path.dirname(unknown), unknown));
  assert.deepEqual(report.cache, usage(cache, nested, log, temp));
  assert.deepEqual(report.logs, usage(log));
  assert.deepEqual(report.temporary, usage(temp, other));
  assert.equal(report.duplicates, 1);
  const output = formatStorage(report);
  assert.match(output, /未知.*保留/);
  assert.match(output, /官网直连联调/);
  assert.doesNotMatch(output, /secret-directory|private-name|000012|fixture-only/);
  assert.deepEqual(snapshot(root), before);
});

test('联调、历史资料、工具、样本与测试现场区别保留，盘点不打开文件内容', async t => {
  const { inspectStorage, formatStorage } = await inspector;
  const root = fixture(t);
  for (const file of ['.git/objects/a', '源码备份/a', 'NarutoOS/.dev-data/data-location.json',
    'NarutoOS/.direct-data/credentials', 'NarutoOS/release/history', 'NarutoOS/runtime/plugin']) write(root, file);
  for (const file of ['native-core-live/Cookies', 'native-core-dev/management.json', 'native-core-undisclosed/Profile.db',
    'pure-timer-speed-probe/toolchain/compiler', 'battle-memory-analysis/tools/tool', 'damo-weekly-verify/9.43.swf',
    'activity-assist-9.40Build300/original', 'quiz-window-candidate-a1b2c3/test.swf', 'login-regression.json',
    'HudPlugin-PT_NarutoAlpha9.39Build301.swf', 'batch-five-a1b2c3/evidence', 'release-1.2.3/example']) {
    write(path.join(root, artifacts), file);
  }
  const before = snapshot(root);
  const reader = t.mock.method(fs, 'readFileSync', assert.fail);
  const opener = t.mock.method(fs, 'openSync', assert.fail);
  const report = inspectStorage(root);
  const output = formatStorage(report);
  assert.equal(reader.mock.callCount(), 0);
  assert.equal(opener.mock.callCount(), 0);
  reader.mock.restore();
  opener.mock.restore();
  assert.equal(report.complete, true);
  for (const label of ['Git 历史', '源码备份', '旧开发用户资料', '旧直连用户资料', '交付历史', '兼容运行组件',
    '历史或疑似用户资料', '官网联调', '身份未确认', 'Flash 编译工具链', '补丁分析工具链', '9.43 活动原件',
    '活动原件与导出资料', '测试结果与验收现场', '诊断记录', '巴服 HUD 原件样本位置', '批次验证与构建证据', '历史交付与验收现场']) {
    assert.ok(output.includes(label), label);
  }
  assert.doesNotMatch(output, /Cookies|management|undisclosed|Profile|credentials|data-location|fixture-only/);
  assert.deepEqual(snapshot(root), before);
});

test('跳过内外链接和断链，拒绝根目录链接及经过链接的父路径', async t => {
  const { inspectStorage } = await inspector;
  const parent = fixture(t);
  const root = path.join(parent, 'project');
  const outside = path.join(parent, 'outside');
  const file = write(root, 'local');
  write(outside, 'other/never-count');
  fs.symlinkSync(outside, path.join(root, 'escape'));
  fs.symlinkSync('missing', path.join(root, 'broken'));
  fs.symlinkSync(root, path.join(root, 'cycle'));
  const before = snapshot(parent);
  const report = inspectStorage(root);
  assert.equal(report.complete, true);
  assert.equal(report.links, 3);
  assert.deepEqual(report.total, usage(root, file));
  for (const name of ['escape', 'escape/other']) {
    const refused = inspectStorage(path.join(root, name));
    assert.equal(refused.complete, false);
    assert.deepEqual(refused.total, usage());
  }
  assert.deepEqual(snapshot(parent), before);
});

test('无法列目录时仍计入可见元数据，标明结果不完整且不回显异常路径', async t => {
  const { inspectStorage, formatStorage } = await inspector;
  const root = fixture(t);
  const denied = path.join(root, 'private-path');
  write(denied, 'inaccessible');
  const ok = write(root, 'visible');
  const before = snapshot(root);
  // Inject EACCES on the directory operation so this also exercises the failure under privileged CI.
  const list = fs.readdirSync;
  const mock = t.mock.method(fs, 'readdirSync', (file, options) => {
    if (file === denied) throw Object.assign(new Error(denied), { code: 'EACCES' });
    return list(file, options);
  });
  const report = inspectStorage(root);
  mock.mock.restore();
  assert.equal(report.complete, false);
  assert.equal(report.denied, 1);
  assert.deepEqual(report.total, usage(root, denied, ok));
  const output = formatStorage(report);
  assert.match(output, /统计不完整.*权限不足 1/);
  assert.ok(!output.includes(root));
  assert.doesNotMatch(output, /private-path|inaccessible/);
  assert.deepEqual(snapshot(root), before);
});

test('命令仅统计脚本所在仓库，不接受其他路径或操作参数', t => {
  const parent = fixture(t);
  const root = path.join(parent, 'project');
  const script = write(root, 'NarutoOS/scripts/inspect-storage.mjs',
    fs.readFileSync(path.join(__dirname, '../scripts/inspect-storage.mjs')));
  write(parent, '.git/foreign');
  const before = snapshot(parent);
  const run = (...args) => spawnSync(process.execPath, [script, ...args], { cwd: parent, encoding: 'utf8' });
  const ok = run();
  assert.equal(ok.status, 0);
  assert.match(ok.stdout, /UTC.*Z 至 .*Z/);
  assert.match(ok.stdout, /分配字节.*逻辑字节/);
  assert.match(ok.stdout, /统计完成/);
  assert.doesNotMatch(ok.stdout, /Git 历史/);
  const rejected = run('--root', parent);
  assert.equal(rejected.status, 1);
  assert.equal(rejected.stdout, '');
  assert.match(rejected.stderr, /不接受参数/);
  assert.ok(!rejected.stderr.includes(parent));
  assert.deepEqual(snapshot(parent), before);
});

test('工作记录与独立工作区分别计量，报告不列出资料名', async t => {
  const { inspectStorage, formatStorage } = await inspector;
  const root = fixture(t);
  const names = ['工作记录', '工作区'];
  const files = names.map(name => write(root, name + '/private-note.md'));
  const report = inspectStorage(root);
  names.forEach((name, i) => assert.deepEqual(report.areas.get(name), usage(path.join(root, name), files[i])));
  assert.doesNotMatch(formatStorage(report), /private-note/);
});
