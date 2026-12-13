const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {spawnSync} = require('node:child_process');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'naruto-environment-'));
  t.after(() => fs.rmSync(root, {recursive:true,force:true}));
  function write(name, data = '') {
    const file = path.join(root,name);
    fs.mkdirSync(path.dirname(file), {recursive:true});
    fs.writeFileSync(file,data,{mode:0o700});
  }
  const run = (args, env = {}) => spawnSync(process.execPath, args, {
    cwd:root, encoding:'utf8', env:{...env, HOME:root, PATH:process.env.PATH},
  });
  return {root,write,run};
}

test('空白测试根可直接首启，后续运行不复用已有资料', async t => {
  const {fixtureDirectory} = await import('./helpers/artifacts.mjs');
  const {root} = fixture(t);
  const parent = path.join(root,'.test-artifacts');
  const first = fixtureDirectory('native-core-check-',parent);
  fs.writeFileSync(path.join(first,'marker'),'first');
  const second = fixtureDirectory('native-core-check-',parent);
  assert.notEqual(first,second);
  assert.deepEqual(fs.readdirSync(second),[]);
  assert.equal(fs.readFileSync(path.join(first,'marker'),'utf8'),'first');
});

test('Flash 专项在启动前区别工具缺失和对应播放器不可用', async t => {
  const {flashCompiler} = await import('./helpers/artifacts.mjs');
  const {root,write} = fixture(t);
  const check = (...flags) => flashCompiler(root,'test-wanted-monitor-flash.mjs',flags);
  assert.throws(()=>check(), /前置条件缺失.*java/);
  for (const file of ['java/jdk8u504-b01/Contents/Home/bin/java','flex/lib/mxmlc.jar',
    'playerglobal/32.0/playerglobal.swc','flex/frameworks/stub']) {
    write('.test-artifacts/pure-timer-speed-probe/toolchain/'+file);
  }
  assert.throws(()=>check(), /Flash 31 播放器不可用/);
  write('runtime/flash-31/PepperFlashPlayer.plugin/Contents/MacOS/PepperFlashPlayer');
  assert.ok(check().flex.endsWith('mxmlc.jar'));
  assert.throws(()=>check('--10x'), /Flash 34 播放器不可用/);
});

test('真实样本默认明确跳过，指定验收时缺件和错误摘要都失败', t => {
  const {root,write,run} = fixture(t);
  // Run the actual decoder test with an empty output root and no local captures.
  const entry = path.resolve(__dirname, 'game-swf.test.cjs');
  const args = ['--test','--test-reporter=tap','--test-name-pattern=^sample:',entry];
  const env = {NARUTO_SAMPLE_ROOT:root};
  const skipped = run(args,env);
  assert.equal(skipped.status,0,skipped.stderr);
  assert.match(skipped.stdout,/SKIP .*test:samples/);
  assert.match(skipped.stdout,/# pass 0\b/);
  env.NARUTO_REQUIRE_SAMPLES='1';
  const missing = run(args,env);
  assert.equal(missing.status,1);
  assert.match(missing.stdout,/缺少必需原件/);
  write('activity-assist-9.40Build300/OperatingActivityPlugin.original.swf','synthetic mismatch');
  const corrupt = run(args,env);
  assert.equal(corrupt.status,1);
  assert.match(corrupt.stdout,/ERR_ASSERTION/);
  assert.doesNotMatch(corrupt.stdout,/缺少必需原件/);
});

test('开发启动提示与资料隔离一致，预览不宣称官网访问，两种联调都声明直连', t => {
  const {write,run} = fixture(t);
  // Execute the unmodified entry with a local Core double. No socket, Electron, or installed data.
  write('scripts/start-native-prototype.mjs',fs.readFileSync(path.resolve(__dirname,'../scripts/start-native-prototype.mjs')));
  write('node_modules/electron/index.js',"module.exports='unused';");
  write('src/prototype/core-transport.cjs',`
    exports.decodeJSON = JSON.parse;
    exports.mayStartCore = () => false;
    exports.requestCore = async (_, request) => ({fixture: !process.argv.includes('--live')});
  `);
  for (const [flags,folder,prompt] of [
    [[], 'preview', /离线预览.*无官网访问/],
    [['--live'], 'dev', /游戏会话直连.*普通测试资料/],
    [['--live','--direct'], 'direct-live', /游戏会话直连.*专属测试资料/],
  ]) {
    write('.test-artifacts/native-core-'+folder+'/capabilities.json','{"center":"fixture"}');
    const result = run(['scripts/start-native-prototype.mjs', ...flags]);
    assert.equal(result.status,0,result.stderr);
    assert.ok(result.stdout.includes('native-core-'+folder+'\n'));
    assert.match(result.stdout,prompt);
  }
  assert.equal(run(['scripts/start-native-prototype.mjs','--direct']).status,1);
});
