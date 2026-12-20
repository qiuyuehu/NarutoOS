import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { domains, extras, identitySources, launcherChecks, prototypeModes, sharedTargets, specials, unitFixtures, units } from './tests-registry.mjs';

const root = path.resolve(import.meta.dirname, '..');
const unitEntries = Object.entries(units).map(([name, areas]) => ({
  file: 'tests/' + name + '.test.cjs', areas, fixtures: unitFixtures[name],
}));
const entries = [...unitEntries, ...specials, ...extras];
const includesArea = (areas, key) => areas.split(' ').includes(key);

// 只扫描约定的测试目录，既不加载专项脚本也不访问开发资料、原件或构建输出。
function discover(project) {
  const list = directory => fs.readdirSync(path.join(project, directory), { withFileTypes: true });
  const files = list('scripts').filter(item => /^test-.*\.mjs$/.test(item.name)).map(item => 'scripts/' + item.name);
  for (const item of list('tests')) {
    if (/(?:\.test\.cjs|-window\.cjs|\.swift)$/.test(item.name)) files.push('tests/' + item.name);
    if (item.isDirectory() && fs.existsSync(path.join(project, 'tests', item.name, 'runtime.cjs'))) {
      files.push('tests/' + item.name + '/runtime.cjs');
    }
  }
  return files;
}

// 只识别本项目现用的 node 和 pnpm 调用形式。命令结构改变时显式提示复核。
function checkCommands(scripts, expected, errors) {
  for (const [name, files] of expected) {
    const body = scripts[name];
    if (!body) {
      errors.push('缺少命令 pnpm ' + name);
      continue;
    }
    if (name === 'test:samples' && !body.startsWith("NARUTO_REQUIRE_SAMPLES=1 node --test --test-name-pattern='^sample:' ")) {
      errors.push("pnpm test:samples 必须设置 NARUTO_REQUIRE_SAMPLES=1 并使用 --test-name-pattern='^sample:'");
    }
    if (name === 'test:wk' && body !== files.map(file => 'node ' + file).join(' && ')) {
      errors.push('pnpm test:wk 必须串行依次执行启动中心、界面语言、游戏缓存');
    }
    if (name === 'prototype:build' && !body.startsWith('pnpm build && ')) {
      errors.push('pnpm prototype:build 缺少前置 pnpm build');
    }
    if (name === 'test:integration' && !body.startsWith('pnpm prototype:build && ')) {
      errors.push('pnpm test:integration 缺少前置 pnpm prototype:build');
    }
    const actual = [];
    for (const step of body.split(/\s*&&\s*/)) {
      const command = step.replace(/^(?:[A-Z_]+=\S+\s+)*/, '');
      if ((name === 'prototype:build' && command === 'pnpm build') ||
          (name === 'test:integration' && command === 'pnpm prototype:build')) {
        if (!scripts[command.slice(5)]) errors.push('缺少前置命令 ' + command);
      } else if (command.startsWith('node --test ')) {
        const paths = name === 'test:samples'
          ? command.slice("node --test --test-name-pattern='^sample:' ".length)
          : command.slice('node --test '.length);
        actual.push(...paths.split(/\s+/));
      } else if (/^node scripts\/[\w-]+\.mjs(?: --[\w-]+)?$/.test(command)) {
        const [, file, flag] = command.split(' ');
        actual.push(file);
        const requiredFlag = name === 'test:plan' ? '--plan'
          : name === 'test:integration' && file === 'scripts/test-native-prototype.mjs' ? '--maintenance-only' : undefined;
        if (flag !== requiredFlag) errors.push('命令参数失效 pnpm ' + name + ' → ' + command);
      } else {
        errors.push('无法核对命令 pnpm ' + name + ' → ' + step);
      }
    }
    if (new Set(actual).size !== actual.length) errors.push('重复调用测试入口 pnpm ' + name);
    for (const file of files) if (!actual.includes(file)) errors.push('命令未调用登记路径 pnpm ' + name + ' → ' + file);
    for (const file of actual) if (!files.includes(file)) errors.push('命令路径或归属失效 pnpm ' + name + ' → ' + file);
  }
  for (const [name, body] of Object.entries(scripts)) {
    if (!expected.has(name) && (name.startsWith('test:') || /\bnode scripts\/test-/.test(body))) {
      errors.push('未登记测试命令 pnpm ' + name);
    }
  }
}

export function auditRegistry(project = root, registry = entries) {
  const { scripts } = JSON.parse(fs.readFileSync(path.join(project, 'package.json'), 'utf8'));
  const errors = [];
  const registered = new Set();
  const indirect = new Set();
  const expected = new Map([['test', ['tests/*.test.cjs']], ['build', ['scripts/build.mjs']],
    ['prototype:build', ['scripts/build-native-prototype.mjs']]]);
  for (const [name, files] of Object.entries(sharedTargets)) expected.set(name, [...files]);
  for (const { file, areas, via, fixtures = [] } of registry) {
    if (registered.has(file)) errors.push('重复登记 ' + file);
    registered.add(file);
    for (const area of (areas || '').split(' ')) {
      if (!Object.hasOwn(domains, area)) errors.push('缺少或未知业务归属 ' + file + ' → ' + area);
    }
    for (const fixture of fixtures) indirect.add(fixture);
    if (via) {
      if (!expected.has(via)) expected.set(via, []);
      expected.get(via).push(file);
    }
  }
  for (const area of Object.keys(domains)) {
    if (!registry.some(entry => includesArea(entry.areas || '', area))) errors.push('业务没有测试入口 ' + area);
  }
  const prototype = registry.find(entry => entry.via === 'prototype:test');
  for (const [flag, areas] of Object.entries(prototypeModes)) {
    for (const area of areas.split(' ')) {
      if (!includesArea(prototype?.areas || '', area)) errors.push('原生专项归属失效 ' + flag + ' → ' + area);
    }
  }
  for (const file of discover(project)) {
    if (!registered.has(file) && !indirect.has(file)) errors.push('未登记 ' + file + '，请更新 scripts/tests-registry.mjs');
  }
  for (const file of [...registered, ...indirect, 'scripts/build.mjs', 'scripts/build-native-prototype.mjs']) {
    if (!fs.statSync(path.join(project, file), { throwIfNoEntry: false })?.isFile()) errors.push('登记路径失效 ' + file);
  }
  for (const [name, files] of Object.entries(sharedTargets)) {
    for (const file of files) if (!registered.has(file)) errors.push('组合命令缺少测试登记 ' + name + ' → ' + file);
  }
  checkCommands(scripts, expected, errors);
  return errors;
}

function specialCommand({ file, via }, flag) {
  return (via === 'prototype:test' ? 'NARUTO_C_SKIP_MEASURE=1 ' : '') + 'node ' + file + (flag ? ' ' + flag : '');
}

function describeSpecial({ file, via, note }, flag = '', groups = []) {
  if (!groups.length && via && !['test:integration', 'test:update', 'test:wk', 'prototype:test'].includes(via)) return 'pnpm ' + via + '  # ' + file;
  const kind = groups.length ? groups.join(' / ') : via ? 'pnpm ' + via : '独立专项';
  return specialCommand({ file, via }, flag) + '  # ' + kind + (note ? ' · ' + note : '');
}

export function plan(key) {
  if (!key) return ['pnpm test:plan <领域>  只列建议，按变更选择，不执行测试',
    ...Object.entries(domains).map(([name, domain]) => name.padEnd(13) + domain.scope)].join('\n');
  if (!Object.hasOwn(domains, key)) throw new Error('未知测试领域 ' + key + '\n' + plan());
  const { scope, samples, sideEffects, manual, build, environment } = domains[key];
  const selected = entry => includesArea(entry.areas, key);
  const lines = [
    key + ' · ' + scope + '（只列建议，不执行）',
    '环境  Node.js 22.13+、pnpm 11。' + environment,
    '前置  ' + (build ? '使用当前源码的 pnpm ' + build + ' 产物' : '无需预先构建应用'),
    '样本  ' + samples,
    '副作用  ' + sideEffects,
    '边界  ' + manual,
  ];
  if (process.platform !== 'darwin' && key !== 'engineering') lines.push('当前平台不支持 macOS 专项，未执行。');
  const tests = unitEntries.filter(selected).map(entry => entry.file);
  if (tests.length) lines.push('基础检查', 'node --test ' + tests.join(' '));
  lines.push('按改动选取，组合命令和单项无需重复运行');
  const { scripts } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const covered = new Map();
  function group(name, note, steps = scripts[name].split(/\s*&&\s*/)) {
    lines.push('pnpm ' + name + '  # ' + note);
    for (const step of steps) covered.set(step, [...(covered.get(step) || []), name]);
  }
  if (['startup', 'cache', 'ui'].includes(key)) {
    group('test:quiet', '无窗口选测，含三语 --data-only，失败不自动回退到前台',
      launcherChecks.quiet.map(args => 'node ' + args.join(' ')));
    group('test:wk', '前台串行运行启动中心、界面语言和游戏缓存，不含矩阵');
  }
  if (key === 'startup') group('test:integration', '含构建、维护、启动中心和归属，与 test:wk 共用启动中心检查');
  if (key === 'update') group('test:update', '按顺序执行更新专项');
  if (key === 'resources') lines.push('pnpm test:samples  # 指定真实原件验收，缺件不能通过');
  const alternatives = [];
  function addSpecial(entry, flag = '') {
    const groups = covered.get(specialCommand(entry, flag));
    if (groups) alternatives.push('# ' + describeSpecial(entry, flag, groups));
    else lines.push(describeSpecial(entry, flag));
  }
  for (const entry of extras.filter(selected)) {
    if (entry.file === 'tests/host-identity.swift') {
      lines.push('xcrun swiftc ' + identitySources.join(' ') + ' -o dist/host-identity-check && dist/host-identity-check');
    } else if (key === 'legacy') {
      lines.push('node ' + entry.file + ' --test', 'node ' + entry.file + ' --test-wrapper');
    } else lines.push(describeSpecial(entry));
  }
  for (const entry of specials.filter(selected)) {
    if (entry.via === 'test:quiet') continue;
    if (entry.via === 'prototype:test') {
      for (const [flag, areas] of Object.entries(prototypeModes)) {
        if (includesArea(areas, key)) addSpecial(entry, flag);
      }
      if (!['startup', 'host', 'login'].includes(key)) continue;
    }
    addSpecial(entry);
  }
  if (alternatives.length) lines.push('仅需单跑时，用以下命令代替对应组合', ...alternatives);
  return lines.join('\n');
}

function main(args) {
  if (args[0] === '--plan') {
    const names = args.slice(args[1] === '--' ? 2 : 1);
    if (names.length > 1) throw new Error('一次选择一个领域。\n' + plan());
    console.log(plan(names[0]));
    return;
  }
  if (args.length) throw new Error('未知参数 ' + args.join(' '));
  const errors = auditRegistry();
  if (errors.length) throw new Error(errors.join('\n'));
  const direct = specials.filter(entry => entry.via).length;
  console.log('测试登记通过，' + Object.keys(domains).length + ' 个领域，' + unitEntries.length + ' 个顶层测试，'
    + specials.length + ' 个 test-*.mjs（直接 ' + direct + '，独立 ' + (specials.length - direct)
    + '）。已核对间接夹具和历史 WebKit 原型。');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { main(process.argv.slice(2)); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
