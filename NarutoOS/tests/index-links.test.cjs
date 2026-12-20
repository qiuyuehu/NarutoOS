const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {execFileSync} = require('node:child_process');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'naruto-index-'));
  t.after(() => fs.rmSync(root, {recursive:true, force:true}));
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
  const git = (...args) => execFileSync('git', args, {cwd:root,env});
  function write(file, text = '') {
    const dest = path.resolve(root, file);
    assert.ok(dest.startsWith(root + path.sep) && !path.relative(root,dest).startsWith('.git/'));
    fs.mkdirSync(path.dirname(dest), {recursive:true});
    fs.writeFileSync(dest, text);
  }
  git('init', '-q');
  const check = (expected, ...args) => {
    const result = require('node:child_process').spawnSync(process.execPath,
      [path.resolve(__dirname,'../scripts/check-index.mjs'), ...args],
      {cwd:path.join(root,'NarutoOS'),env,encoding:'utf8'});
    assert.equal(result.status, expected, result.stderr);
    return result.stderr;
  };
  write('NarutoOS/README.md');
  return {git,write,check};
}

test('公开导航只接受可检出的目标并核对业务选测、中文空格和锚点', async t => {
  const {git,write,check} = fixture(t);
  const {domains,specials} = await import('../scripts/tests-registry.mjs');
  const rows = [];
  write('NarutoOS/src/entry.ts');
  write('NarutoOS/docs/示例.md');
  for (const key of Object.keys(domains)) {
    const entry = specials.find(s=>s.areas.split(' ').includes(key));
    if (!entry) continue;
    write('NarutoOS/'+entry.file);
    rows.push('| 动作 | [入口](NarutoOS/src/entry.ts) | Core | `'+key+'` [测试](NarutoOS/'+entry.file+') | [说明](NarutoOS/docs/示例.md) |');
  }
  const source = rows.join('\n');
  write('项目索引.md', source);
  write('AGENTS.md','[索引](项目索引.md) [示例](有%20空格.md#新的-章节)\n`[忽略](不存在)`');
  write('有 空格.md','# 新的 章节');
  write('.gitignore', '本机.md\n');
  write('本机.md');
  git('add','.');
  check(0);
  write('项目索引.md', source.replace('docs/示例.md', 'README.md'));
  assert.match(check(1), /业务登记不完整/);
  write('NarutoOS/docs/示例.md', '[越界](../../本机.md)');
  write('AGENTS.md','[误链](本机.md) [误链](有%20空格.md#错误) [无效](丢失.md)');
  const wrong = source.replace('| `cache` [','| `update` [');
  assert.notEqual(source,wrong);
  write('项目索引.md',wrong);
  const errors = check(1);
  assert.match(errors,/示例.md .*本机.md 未跟踪/);
  assert.match(errors,/锚点无效/);
  assert.match(errors,/丢失.md/);
  assert.match(errors,/测试归属错误/);
  assert.match(errors,/缺少业务领域 cache/);
});

test('本地方案允许跨日重复编号，拒绝同日重号、漏登和格式错误', t => {
  const {write,check} = fixture(t);
  const archive = '工作记录/历史归档/原开发文档/';
  const base = '火影启动器资料/文档/开发方案/';
  const first = base+'2026-01-01/00-中文.md', second = base+'2026-01-02/00-中文.md';
  const older = base+'2026-01-01/历史样例.md';
  write(archive+older);
  write('工作区/宣传/README.md');
  write('工作记录/其他.md');
  write(archive+'README.md','[工作区](../../../工作区/) [甲]('+first+') [乙]('+second+')\n| [旧]('+older+') | （历史例外，保留旧名） |');
  write(archive+first);write(archive+second);
  check(0,'--local');
  write(archive+base+'2026-01-01/00-另一项.md');
  write(archive+base+'2026-01-02/1-未编号.md');
  const errors = check(1,'--local');
  assert.match(errors,/同日重复编号/);
  assert.match(errors,/未登记方案/);
  assert.match(errors,/编号格式错误/);
  assert.doesNotMatch(errors,/历史样例/);
  write(archive+'README.md', '[越界](../../其他.md)');
  assert.match(check(1,'--local'),/其他.md 路径无效/);
});
