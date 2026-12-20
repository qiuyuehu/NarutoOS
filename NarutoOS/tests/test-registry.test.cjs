const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const project = path.resolve(__dirname, '..');

test('启动和缓存可独立选测，计划仅列入口，不执行任何专项', async () => {
  const { plan } = await import('../scripts/check-tests.mjs');
  assert.match(plan(), /startup.*启动中心/);
  assert.match(plan(), /cache.*游戏缓存/);
  const startup = plan('startup');
  assert.match(startup, /pnpm test:integration/);
  assert.match(startup, /scripts\/test-launcher-center\.mjs/);
  assert.match(startup, /launcher-bridge\.test\.cjs/);
  const cache = plan('cache');
  assert.match(cache, /pnpm prototype:build/);
  assert.match(cache, /scripts\/test-game-cache\.mjs/);
  assert.match(cache, /合成 Electron 缓存/);
  assert.match(cache, /串行/);
  assert.doesNotMatch(cache, /test:update|test:package/);
  assert.throws(() => plan('toString'), /未知测试领域/);
});

test('组合已包含的单项保留为替代入口，独立专项仍可直接选跑', async () => {
  const { plan } = await import('../scripts/check-tests.mjs');
  const update = plan('update').split('\n');
  assert.deepEqual(update.filter(line => /^(pnpm|node) /.test(line)).map(line => line.split('  #')[0]), ['pnpm test:update']);
  for (const name of ['logic', 'network', 'helper', 'handoff']) {
    assert.ok(update.some(line => line.startsWith('# ') && line.includes('node scripts/test-update-' + name + '.mjs')));
  }
  assert.match(plan('host'), /^node scripts\/test-update-handoff\.mjs/m);
  assert.match(plan('startup'), /^# .*--maintenance-only/m);
  assert.match(plan('startup'), /^NARUTO_C_SKIP_MEASURE=1 .*--ui-only/m);
  assert.match(plan('ui'), /^# node scripts\/test-interface-languages\.mjs .*test:wk/m);
  assert.match(plan('ui'), /^# node scripts\/test-launcher-html\.mjs .*test:quiet/m);
  assert.match(plan('cache'), /^# .*test-launcher-center\.mjs/m);
  assert.match(plan('cache'), /^node scripts\/test-attempt-ownership\.mjs/m);
});

test('按领域保留故障、恢复、真实样本和平台前提', async () => {
  const { plan } = await import('../scripts/check-tests.mjs');
  assert.match(plan('host'), /host-shutdown-handoff/);
  for (const area of ['host', 'startup', 'receipts']) {
    assert.match(plan(area), /node scripts\/test-host-stability\.mjs .*独立专项.*60 分钟/);
  }
  for (const flag of ['--task-receipts', '--history-write-failure', '--reconcile-only']) {
    assert.ok(plan('receipts').includes(flag), flag);
  }
  assert.match(plan('login'), /同一签名/);
  assert.match(plan('login'), /--slots/);
  assert.match(plan('management'), /--import-recovery/);
  assert.match(plan('transport'), /test-core-capacity/);
  assert.match(plan('resources'), /pnpm test:samples/);
  assert.match(plan('flash'), /Java.*Flex.*playerglobal/);
  assert.match(plan('flash'), /quiz-window-flash.*--candidate.*--expiry-probe/);
  assert.match(plan('engineering'), /pnpm inspect:storage/);
  assert.match(plan('legacy'), /webkit-prototype\.mjs --test-wrapper/);
  assert.doesNotMatch(plan('login'), /webkit-prototype/);
});

test('从真实文件清单构造隔离反例，区分未登记、失效路径、命令和业务归属', async t => {
  const { auditRegistry } = await import('../scripts/check-tests.mjs');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'naruto-tests-registry-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (file, data = '') => {
    const target = path.join(root, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, data);
  };
  const { scripts } = JSON.parse(fs.readFileSync(path.join(project, 'package.json'), 'utf8'));
  write('package.json', JSON.stringify({ scripts }));
  // 只复现入口路径。即使误触脚本也只能在临时目录留下标记。
  for (const name of fs.readdirSync(path.join(project, 'scripts'))) {
    if (name.endsWith('.py')) write('scripts/' + name);
    if (name.endsWith('.mjs')) write('scripts/' + name, "import fs from 'node:fs'; fs.writeFileSync('ran', '1');");
  }
  for (const name of ['check-tests.mjs', 'tests-registry.mjs']) {
    fs.copyFileSync(path.join(project, 'scripts', name), path.join(root, 'scripts', name));
  }
  for (const dir of ['tests', 'tests/fixtures', 'tests/helpers', 'tests/quiz-window-flash', 'tests/quiz-window-flash/src/fixture',
    'tests/fixtures/native-core', 'src/prototype/native', 'scripts/fixtures']) {
    for (const item of fs.readdirSync(path.join(project, dir), { withFileTypes: true })) {
      if (item.isFile()) write(dir + '/' + item.name);
      const runtime = dir + '/' + item.name + '/runtime.cjs';
      if (item.isDirectory() && fs.existsSync(path.join(project, runtime))) write(runtime);
    }
  }
  assert.deepEqual(auditRegistry(root), []);
  const result = spawnSync(process.execPath, ['scripts/check-tests.mjs', '--plan', 'cache'], { cwd: root, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /test-game-cache/);
  assert.equal(fs.existsSync(path.join(root, 'ran')), false);

  for (const [name, value, expected] of [
    ['test', "node --test --test-name-pattern='^never:' tests/*.test.cjs", /命令路径或归属失效/],
    ['test:samples', scripts['test:samples'].replace('NARUTO_REQUIRE_SAMPLES=1 ', ''), /NARUTO_REQUIRE_SAMPLES=1/],
    ['test:samples', scripts['test:samples'].replace('^sample:', '^typo:'), /--test-name-pattern/],
    ['test:wk', scripts['test:wk'].replace(' && ', ' & '), /串行/],
    ['test:update', scripts['test:update'] + ' && node scripts/test-update-helper.mjs', /重复调用/],
    ['test:wk', scripts['test:wk'].split(' && ').reverse().join(' && '), /串行/],
    ['prototype:build', 'node scripts/build-native-prototype.mjs', /缺少前置 pnpm build/],
    ['test:integration', scripts['test:integration'].replace('pnpm prototype:build && ', ''), /缺少前置 pnpm prototype:build/],
  ]) {
    write('package.json', JSON.stringify({ scripts: { ...scripts, [name]: value } }));
    assert.match(auditRegistry(root).join('\n'), expected, name);
  }
  write('scripts/test-new-flow.mjs');
  write('tests/new-flow.test.cjs');
  fs.unlinkSync(path.join(root, 'tests/fixtures/flash-result-runtime.cjs'));
  fs.unlinkSync(path.join(root, 'tests/login-window.cjs'));
  fs.unlinkSync(path.join(root, 'scripts/test-game-cache.mjs'));
  scripts['test:login'] = 'node scripts/test-network.mjs';
  delete scripts['test:focus'];
  write('package.json', JSON.stringify({ scripts }));
  const errors = auditRegistry(root).join('\n');
  assert.match(errors, /未登记 scripts\/test-new-flow\.mjs/);
  assert.match(errors, /未登记 tests\/new-flow\.test\.cjs/);
  assert.match(errors, /登记路径失效 .*flash-result-runtime/);
  assert.match(errors, /登记路径失效 tests\/login-window\.cjs/);
  assert.match(errors, /登记路径失效 scripts\/test-game-cache\.mjs/);
  assert.match(errors, /命令未调用登记路径 pnpm test:login/);
  assert.match(errors, /缺少命令 pnpm test:focus/);
  const badArea = { file: 'scripts/test-new-flow.mjs', areas: 'unknown' };
  assert.match(auditRegistry(root, [badArea]).join('\n'), /未知业务归属 .* → unknown/);
});
