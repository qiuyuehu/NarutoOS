import { execFileSync } from 'node:child_process';
import { lstatSync } from 'node:fs';
import { parseArgs } from 'node:util';

const limit = 20_000;
const paths = [
  'src', 'native', 'scripts', 'tests', 'flash-patches',
  ':(glob)*.command', ':(glob)*.sh', ':(glob)*.zsh',
  ':(exclude)native/game-speed/fishhook', ':(exclude)tests/fixtures/brazil-login',
];
const source = /\.(?:[cm]?ts|tsx|[cm]?js|jsx|css|html|swift|c|cc|cpp|cxx|h|hpp|m|mm|as|asinc|py|command|sh|zsh)$/i;

function warningReason(file) {
  if (/^(tests\/|scripts\/(test-|fixtures\/))/.test(file)) return '测试与合成样本';
  // Preserve the original class layout of game patches. The daily assistant under narutoos/ is hand-written.
  if (/^flash-patches\/[^/]+\/com\//.test(file)) return '兼容补丁需保留原类结构';
}

function git(args, input) {
  return execFileSync('git', args, { input, encoding: 'utf8' }).trimEnd();
}

function changesSince(base, staged) {
  const fields = git([
    'diff', ...(staged ? ['--cached'] : []), '--raw', '-z', '--relative', '--no-abbrev',
    '--find-renames', '--no-ext-diff', ...(base ? [base] : []), '--', ...paths,
  ]).split('\0');
  const changes = new Map();
  const deleted = new Map();
  for (let index = 0; fields[index];) {
    const [before, after, from, to, status] = fields[index++].slice(1).split(' ');
    const oldFile = fields[index++];
    const file = /^[RC]/.test(status) ? fields[index++] : oldFile;
    if (status === 'U') throw new Error(`存在未解决冲突 ${file}`);
    const previous = before.startsWith('100') && source.test(oldFile) && !status.startsWith('C') ? from : undefined;
    if (status === 'D' && previous) {
      deleted.set(previous, (deleted.get(previous) ?? 0) + 1);
    } else if (after.startsWith('100') && source.test(file)) {
      changes.set(file, { previous, stagedBlob: staged ? to : undefined });
    }
  }
  return { changes, deleted };
}

function blobSizes(changes) {
  const blobs = new Set();
  for (const { previous, stagedBlob } of changes.values()) {
    if (previous) blobs.add(previous);
    if (stagedBlob) blobs.add(stagedBlob);
  }
  if (!blobs.size) return new Map();
  const sizes = git(['cat-file', '--batch-check=%(objectsize)'], [...blobs].join('\n') + '\n').split('\n');
  return new Map([...blobs].map((blob, index) => {
    if (!/^\d+$/.test(sizes[index])) throw new Error(`无法读取 Git 对象大小 ${blob}`);
    return [blob, Number(sizes[index])];
  }));
}

function inspect({ all, staged, base }) {
  if (all && (staged || base)) throw new Error('--all 全量报告不能与 --base 或 --staged 同用');
  // In an unborn repository, Git has no HEAD. Treat every managed file as new.
  const revision = base !== undefined
    ? git(['rev-parse', '--verify', '--end-of-options', base + '^{commit}'])
    : git(['rev-parse', '--revs-only', 'HEAD']);
  const { changes, deleted } = all || (!staged && !revision)
    ? { changes: new Map(), deleted: new Map() } : changesSince(revision, staged);
  if (!staged) {
    const files = git(['ls-files', '-z', '--others', '--exclude-standard', ...(!revision || all ? ['--cached'] : []), '--', ...paths]);
    for (const file of files.split('\0')) {
      if (source.test(file) && !changes.has(file)) changes.set(file, {});
    }
  }

  const sizes = blobSizes(changes);
  let checked = 0;
  let warnings = 0;
  let errors = 0;
  for (const [file, { previous, stagedBlob }] of changes) {
    const stat = stagedBlob ? undefined : lstatSync(file, { throwIfNoEntry: false });
    if (!stagedBlob && !stat?.isFile()) continue;
    checked++;
    const size = stagedBlob ? sizes.get(stagedBlob) : stat.size;
    if (size <= limit || (previous && size <= sizes.get(previous))) continue;
    // A plain mv to an untracked path appears as D + untracked. Match identical blobs only once.
    if (!staged && !previous && deleted.size) {
      const blob = git(['hash-object', '--no-filters', '--', file]);
      if (deleted.has(blob)) {
        const remaining = deleted.get(blob) - 1;
        if (remaining) deleted.set(blob, remaining);
        else deleted.delete(blob);
        continue;
      }
    }
    const reason = warningReason(file);
    const detail = `${file}（${size} 字节，上限 ${limit} 字节）`;
    if (all || previous || reason) {
      const growth = previous ? `存量增长 ${size - sizes.get(previous)} 字节，请记录增长原因` : '';
      console.warn(`源码大小提示 ${detail} ${[reason, growth].filter(Boolean).join('，') || '全量报告'}`);
      warnings++;
    } else {
      console.error(`新增源码超限 ${detail}，请按职责拆分。`);
      errors++;
    }
  }
  console.log(`源码大小${all ? '全量报告' : staged ? '暂存检查' : '工作树检查'} ${checked} 个文件，${warnings} 项提示，${errors} 项错误。`);
  if (errors) process.exitCode = 1;
}

try {
  const { values } = parseArgs({ options: {
    all: { type: 'boolean' }, staged: { type: 'boolean' }, base: { type: 'string' },
  } });
  inspect(values);
} catch (error) {
  console.error(`源码大小检查失败，${error.message}`);
  process.exitCode = 1;
}
