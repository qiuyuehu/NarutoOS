import { isUtf8 } from 'node:buffer';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// Only these public, repository-relative names may appear in a report.
const artifacts = 'NarutoOS/.test-artifacts';
const areas = new Map([
  ['.git', 'Git 历史'],
  ['工作记录', '本机工作记录与历史归档'],
  ['工作区', '独立工程与素材'],
  ['源码备份', '源码备份'],
  ['历史资料', '历史资料'],
  ['.claude/scratch', '本机工作资料'],
  ['.codegraph', '仓库索引'],
  ['NarutoOS/.codegraph', '工程索引'],
  ['NarutoOS/.dev-data', '旧开发用户资料'],
  ['NarutoOS/.direct-data', '旧直连用户资料'],
  [artifacts, '混合资料，见下表'],
  ['NarutoOS/release', '版本包、验收现场与交付历史'],
  ['NarutoOS/node_modules', '安装依赖'],
  ['NarutoOS/dist', '编译输出与构建缓存'],
  ['NarutoOS/runtime', '兼容运行组件，来源可能难以恢复'],
  ['NarutoOS/assets', '正式资源与构建输入'],
  ['NarutoOS/localization', '汉化资源与来源资料'],
  ['NarutoOS/flash-patches', '补丁源码与兼容清单'],
  ['NarutoOS/src', '应用源码'],
  ['NarutoOS/native', '原生源码'],
  ['NarutoOS/scripts', '工程脚本'],
  ['NarutoOS/tests', '测试源码与夹具'],
  ['NarutoOS/docs', '工程文档'],
]);
const artifactAreas = new Map([
  ['native-core-live', '历史或疑似用户资料'],
  ['native-core-dev', '官网联调'],
  ['native-core-direct-live', '官网直连联调'],
  ['native-core-preview', '开发预览资料'],
  ['pure-timer-speed-probe/toolchain', 'Flash 编译工具链'],
  ['battle-memory-analysis/tools', '补丁分析工具链'],
  ['activity-assist-9.40Build300', '活动原件与导出资料'],
  ['activity-assist-9.39Build301', '活动兼容反例与导出资料'],
  ['damo-weekly-verify', '含 9.43 活动原件'],
  ['HudPlugin-PT_NarutoAlpha9.39Build301.swf', '巴服 HUD 原件样本位置'],
  ['HudPlugin-PT_NarutoAlpha9.41Build300.swf', '巴服 HUD 原件样本位置'],
  ['HudPlugin-PT_NarutoAlpha9.43Build300.swf', '巴服 HUD 原件样本位置'],
  ['r2-cn-native', '含国服 HUD 样本位置'],
  ['localization-2026-11-03', '汉化样本与输入'],
  ['provenance', '构建证据'],
  ['assists', '补丁生成结果'],
]);

const unknown = '未知或未分类（隐藏路径，保留）';
function areaFor(relative, known) {
  const [first, second] = relative.split('/', 2);
  const pair = first + '/' + second;
  if (known.has(pair)) return pair;
  if (known.has(first)) return first;
  return unknown;
}

function artifactArea(relative) {
  if (!relative) return '目录自身';
  const area = areaFor(relative, artifactAreas);
  if (area !== unknown) return area;
  const [name] = relative.split('/', 1);
  if (/^batch-[a-z0-9]+-[a-zA-Z0-9]{6}$/.test(name)) return '批次验证与构建证据';
  if (/^(?:release-\d+\.\d+\.\d+(?:-|$)|intel-zip-final-)/.test(name)) return '历史交付与验收现场';
  if (/^native-core-(?:check|attempt|launcher|recovery|game-cache|i18n|update-handoff|package-check|capacity|host-handoff|swift-transport)-[a-zA-Z0-9]{6}$/.test(name) ||
      /^(?:quiz-window-(?:baseline|candidate)|quiz-return-home-flash|daily-queue-flash|login-sessions|login-profile|prototype-refresh)-[a-zA-Z0-9]{6}$/.test(name) ||
      /^daily-queue-flash(?:-no-reward)?(?:-10x)?$/.test(name) ||
      /^(?:quiz-window-flash|quiz-return-home-flash|update-logic|update-helper|update-network)$/.test(name)) {
    return '测试结果与验收现场';
  }
  if (/^(?:login|network|loading|message-layout)-regression\.json$/.test(relative)) return '诊断记录';
  if (name.startsWith('native-core-')) return '身份未确认的 Core 资料';
  return unknown;
}

function usage() {
  return { allocated: 0n, logical: 0n };
}

function add(row, stat) {
  row.allocated += stat.blocks * 512n;
  row.logical += stat.size;
}

function record(table, key, stat) {
  if (!table.has(key)) table.set(key, usage());
  add(table.get(key), stat);
}

function account(report, relative, stat) {
  const area = areaFor(relative, areas);
  add(report.total, stat);
  record(report.areas, area, stat);
  if (area !== artifacts) return;
  const local = relative.slice(artifacts.length + 1);
  record(report.artifacts, artifactArea(local), stat);

  // Name observations overlap protected areas. A nested cache belongs to the union once.
  const parts = local.split('/');
  const name = stat.isFile() ? parts.pop() : '';
  if (parts.some(part => /^(?:Cache|Code Cache|GPUCache|ShaderCache|CacheStorage|DawnCache|GrShaderCache)$/i.test(part))) {
    add(report.cache, stat);
  }
  if (/\.log$/i.test(name)) add(report.logs, stat);
  if (/\.(?:tmp|temp)$/i.test(name)) add(report.temporary, stat);
}

// The command takes no root argument. Tests supply isolated, canonical directories.
export function inspectStorage(root) {
  const report = {
    started: new Date().toISOString(), total: usage(), areas: new Map(), artifacts: new Map(),
    cache: usage(), logs: usage(), temporary: usage(),
    links: 0, duplicates: 0, outside: 0, denied: 0, errors: 0,
  };
  const seen = new Set();
  let device;

  function visit(relative) {
    const file = path.join(root, relative);
    try {
      const stat = fs.lstatSync(file, { bigint: true });
      if (stat.isSymbolicLink()) {
        report.links++;
        if (!relative) report.outside++;
        return;
      }
      device ??= stat.dev;
      if (stat.dev !== device || (!relative && !stat.isDirectory())) {
        report.outside++;
        return;
      }
      if (stat.isDirectory() && fs.realpathSync.native(file) !== file) {
        report.outside++;
        return;
      }
      const identity = stat.dev + '/' + stat.ino;
      if (seen.has(identity)) {
        report.duplicates++;
        return;
      }
      seen.add(identity);
      account(report, relative, stat);
      if (!stat.isDirectory()) return;
      const names = fs.readdirSync(file, { encoding: 'buffer' });
      for (const entry of names.sort(Buffer.compare)) {
        if (!isUtf8(entry)) {
          report.errors++;
          continue;
        }
        visit(path.join(relative, entry.toString()));
      }
    } catch (error) {
      if (error.code === 'EACCES' || error.code === 'EPERM') report.denied++;
      else report.errors++;
    }
  }

  visit('');
  report.complete = !report.denied && !report.errors && !report.outside;
  report.finished = new Date().toISOString();
  return report;
}

export function formatStorage(report) {
  const lines = [
    '仓库只读盘点（UTC） ' + report.started + ' 至 ' + report.finished,
    '分配字节（块数 × 512）\t逻辑字节（含目录）\t范围（全部保留）',
  ];
  function row(label, size) {
    lines.push([size.allocated, size.logical, label].join('\t'));
  }
  function table(rows, labels) {
    for (const [key, size] of rows) row(labels.has(key) ? key + '  ' + labels.get(key) : key, size);
  }
  row('仓库合计（含根目录）', report.total);
  table(report.areas, areas);
  lines.push(artifacts + ' 内部分类（已计入父级，不再相加）');
  table(report.artifacts, artifactAreas);
  lines.push('同一测试目录内按名称观察（可重叠，不累加，不推断可清理性）');
  row('缓存目录及后代（嵌套计一次）', report.cache);
  row('*.log（可能属于数据库）', report.logs);
  row('*.tmp、*.temp', report.temporary);
  lines.push(
    '同设备按设备号和 inode 去重，硬链接归首次遍历路径。APFS 共享块使占用不等于可释放空间。',
    'node_modules 由 pnpm 按锁文件安装，需可用来源和兼容架构，构建及 Electron 依赖它。',
    'dist 由 prototype:build 生成，需源码、依赖及 Xcode 工具链，开发启动和专项验证依赖它。',
    (report.complete ? '统计完成' : '统计不完整') + '，跳过符号链接 ' + report.links +
      '，重复项 ' + report.duplicates + '，越界或根目录无效 ' + report.outside +
      '，权限不足 ' + report.denied + '，其他错误 ' + report.errors + '。',
  );
  return lines.join('\n');
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  if (process.argv.length !== 2) {
    console.error('只读盘点不接受参数。');
    process.exitCode = 1;
  } else {
    const report = inspectStorage(path.resolve(import.meta.dirname, '../..'));
    console.log(formatStorage(report));
    if (!report.complete) process.exitCode = 1;
  }
}
