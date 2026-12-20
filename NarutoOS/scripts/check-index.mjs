import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { domains, specials, units } from './tests-registry.mjs';

const guide = /^NarutoOS\/docs\/[^/]+\.md$/;
const index = '项目索引.md';
const archive = '工作记录/历史归档/原开发文档';
const localIndex = archive + '/README.md';
const plans = archive + '/火影启动器资料/文档/开发方案';
const entries = ['AGENTS.md', index, 'NarutoOS/README.md'];

// The maintained guides use inline Markdown links and ATX headings. Ignore examples in code.
function prose(text) {
  return text.replace(/^(?:```|~~~)[^\n]*\n[\s\S]*?^(?:```|~~~).*$/gm, '');
}
function links(text) {
  return [...text.replace(/`[^`\n]*`/g, '').matchAll(/\[[^\]\n]*\]\((<[^>\n]*>|[^()\n]*(?:\([^()\n]*\)[^()\n]*)*)\)/g)]
    .map(match => match[1].trim().replace(/\s+"[^"]*"$/, '').replace(/^<|>$/g, ''));
}
function anchors(text) {
  const headings = new Set();
  for (const [, heading] of prose(text).matchAll(/^#{1,6}\s+(.+)$/gm)) {
    const slug = heading.trim().toLowerCase().replace(/[^\p{L}\p{M}\p{N}_ -]/gu, '').replaceAll(' ', '-');
    let id = slug;
    for (let n = 1; headings.has(id); n++) id = slug + '-' + n;
    headings.add(id);
  }
  return headings;
}

function checkRows(text, errors) {
  const tests = new Map(specials.map(({file, areas}) => ['NarutoOS/' + file, areas]));
  for (const {fixtures = [], areas} of specials) for (const file of fixtures) {
    const key = 'NarutoOS/' + file;
    tests.set(key, [tests.get(key), areas].filter(Boolean).join(' '));
  }
  for (const [name, areas] of Object.entries(units)) tests.set('NarutoOS/tests/' + name + '.test.cjs', areas);
  const covered = new Set();
  for (const line of text.split('\n')) {
    if (!line.startsWith('|') || /^\|\s*(业务动作|---)/.test(line)) continue;
    const [action, code, owner, selection, docs] = line.slice(1, -1).split('|').map(s => s.trim());
    const key = selection?.match(/`([\w-]+)`/)?.[1];
    const cases = links(selection || '');
    if (!action || !owner || !links(code || '').some(file => /^NarutoOS\/(src|native|flash-patches)\//.test(file)) ||
        !Object.hasOwn(domains, key) || !cases.length || !cases.every(file => tests.get(file)?.split(' ').includes(key)) ||
        !links(docs || '').some(file => guide.test(file.split('#')[0]))) {
      errors.push(index + ' 业务登记不完整或测试归属错误 ' + action);
    } else covered.add(key);
  }
  for (const key of Object.keys(domains)) {
    if (!['engineering', 'legacy', 'package'].includes(key) && !covered.has(key)) errors.push(index + ' 缺少业务领域 ' + key);
  }
}

function checkPlans(root, targets, text, errors) {
  // Historical names stay in the local inventory. The exemption only applies to that row.
  const preserved = new Set(text.split('\n').filter(line => line.includes('（历史例外，保留旧名）'))
    .map(line => links(line)[0]).filter(Boolean).map(file => path.join(path.dirname(localIndex), file)));
  const list = name => fs.readdirSync(path.join(root, name), {withFileTypes: true});
  for (const entry of list(plans)) {
    if (!entry.isDirectory()) continue;
    if (!/^(\d{4}-\d{2}-\d{2}|日期待确认)$/.test(entry.name)) {
      errors.push('方案目录命名错误 ' + entry.name);
      continue;
    }
    const folder = plans + '/' + entry.name;
    const used = new Set();
    for (const {name} of list(folder)) {
      if (!name.endsWith('.md')) continue;
      const file = folder + '/' + name;
      const number = name.match(/^(\d{2})-.+\.md$/)?.[1];
      if (!number && preserved.has(file)) continue;
      if (!number) errors.push('方案编号格式错误 ' + file);
      else if (used.has(number)) errors.push('同日重复编号 ' + file);
      used.add(number);
      if (!targets.has(file)) errors.push('未登记方案 ' + file);
    }
  }
}

export function auditIndex(root, local = false) {
  const errors = [];
  const tracked = new Set(local ? [] : execFileSync('git', ['ls-files', '-z'], {cwd: root, encoding: 'utf8'}).split('\0').filter(Boolean));
  const publicEntries = entries.filter(file => file === 'NarutoOS/README.md' || tracked.has(file));
  // Local project indexes may reference documentation intentionally excluded from Git.
  const localDocs = new Set();
  function collectLocalDocs(dir) {
    if (!fs.existsSync(path.join(root, dir)) || fs.lstatSync(path.join(root, dir)).isSymbolicLink()) return;
    for (const entry of fs.readdirSync(path.join(root, dir), {withFileTypes: true})) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) collectLocalDocs(file);
      else if (entry.isFile()) localDocs.add(file);
    }
  }
  if (!local && tracked.has(index)) collectLocalDocs('NarutoOS/docs');
  const guides = [...new Set([...tracked, ...localDocs])].filter(file => guide.test(file));
  const directories = new Set();
  for (const file of [...tracked, ...localDocs]) {
    for (let dir = path.dirname(file); dir !== '.'; dir = path.dirname(dir)) directories.add(dir);
  }
  const read = file => fs.readFileSync(path.join(root, file), 'utf8');
  const base = fs.realpathSync(root);
  function available(file) {
    if (local && !file.startsWith(archive + '/') && file !== '工作区' && !entries.includes(file)) return false;
    if (!local && !tracked.has(file) && !localDocs.has(file) && !directories.has(file)) return false;
    if (file.startsWith('../') || file === '..' || path.isAbsolute(file)) return false;
    // Never follow links into a different checkout or private data directory.
    const full = path.join(base, file);
    return fs.existsSync(full) && fs.realpathSync(full).normalize() === full.normalize();
  }
  const targets = new Set();
  for (const file of local ? [localIndex] : [...publicEntries, ...guides]) {
    if (!available(file)) { errors.push('缺少受管文档 ' + file); continue; }
    const text = prose(read(file));
    if (file === index) checkRows(text, errors);
    for (const url of links(text)) {
      if (/^(https?:\/\/|mailto:)/i.test(url)) continue;
      try {
        const [name, fragment] = url.split('#').map(decodeURIComponent);
        if (!url || /^(\/|~|\w+:)/.test(name)) throw Error('需要仓库相对链接');
        const target = name ? path.join(path.dirname(file), name).replace(/\/$/, '') : file;
        if (!available(target)) throw Error(local ? '路径无效' : '未跟踪或路径无效');
        if (local && fragment && target !== localIndex && !entries.includes(target) && !target.startsWith(plans + '/')) throw Error('超出本机文档核验范围');
        if (fragment && (!target.endsWith('.md') || !anchors(read(target)).has(fragment))) throw Error('锚点无效');
        if (file === index || file === localIndex || (!tracked.has(index) && file === 'NarutoOS/README.md')) targets.add(target);
      } catch (error) { errors.push(file + ' → ' + url + ' ' + error.message); }
    }
  }
  if (local) {
    if (!available(plans)) errors.push('方案目录不可用');
    else if (available(localIndex)) checkPlans(root, targets, read(localIndex), errors);
  } else for (const file of guides) if (!targets.has(file)) errors.push('索引未登记指南 ' + file);
  return errors;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const {values} = parseArgs({options: {local: {type: 'boolean'}}});
    const errors = auditIndex(path.resolve('..'), values.local);
    if (errors.length) throw Error(errors.join('\n'));
    console.log(values.local ? '本机文档链接、方案编号与登记通过。' : '公开索引、业务选测与 Git 跟踪链接通过。');
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
