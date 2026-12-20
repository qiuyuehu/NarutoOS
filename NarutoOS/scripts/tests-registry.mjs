// 领域可以共享测试。每个文件登记一次，间接夹具跟随启动它的入口。
const desktop = 'macOS 15+、Command Line Tools、x64 Electron，Apple Silicon 需 Rosetta';
const native = desktop + '、Flash 34。WK 窗口串行执行，保留失败时的尺寸记录';
const isolated = '合成档案、本地页面和隔离分区';
const effects = '启动测试进程和窗口，写入 dist/、.test-artifacts/，可能监听回环端口';
const keychain = effects + '。仅用专属测试钥匙串服务，读写与清理由同一签名的程序完成，中途不要重建';
const prototype = 'prototype:build';

function area(scope, samples, sideEffects, manual, build = prototype, environment = native) {
  return { scope, samples, sideEffects, manual, build, environment };
}

export const domains = {
  startup: area('启动中心、并发提交、拒绝重试与启动超时', isolated, keychain, '手动确认窗口隐藏、双击和跨窗口操作'),
  host: area('宿主身份认证、退出保护、保存失败和恢复', '进程替身、隔离 Core 与合成 Cookie',
    keychain + '。信号仅针对测试进程', '手动确认系统授权长等待和退出取消'),
  receipts: area('全拒绝批次提交、任务终态、账号占用、历史裁剪与丢回执补报', '合成任务、断连和写盘故障',
    keychain + '。模拟超时并捕获测试进程信号', '长时间并发仍需实机确认'),
  login: area('登录恢复、WebKit 并发隔离、历史槽位和旧命令拒绝', isolated + '、测试会话', keychain,
    '真实网站会话、多账号长期在线和系统授权仍需实机确认'),
  cache: area('游戏缓存清理、账号互斥与会话保留', '本地 HTTP 和合成 Electron 缓存',
    effects + '。创建并清理隔离缓存', '不覆盖真实站点缓存或长期使用'),
  management: area('管理资料损坏拒写、首启续办、归档受阻提示与导入重试', '临时坏资料、中断点和合成档案',
    keychain, '不执行实际资料迁移或同步'),
  transport: area('UTF-8 分块、帧上限、新旧兼容与 Core 容量', '合成协议帧和大批档案',
    '编译 Swift 探针，启动隔离 Core，写临时文件并使用本地套接字', '容量测试不代表在线人数或旧安装包联调',
    prototype, 'macOS 15+ 和 Command Line Tools'),
  update: area('版本判断、网络校验、启动中心关闭归属、更新辅助程序与宿主交接', '回环 HTTP、模拟更新包和隔离 Core',
    '编译 Swift 与双架构替身，监听本地端口，在测试目录模拟安装、退出和回滚',
    '交接脚本用测试进程的 PID 和本地套接字模拟迟到关闭、取消请求或回复丢失，真实窗口竞争与安装体验另验，包级操作单独授权', prototype, 'macOS 15+ 和 Command Line Tools，双架构执行需相应支持'),
  resources: area('资源桥、损坏回退、活动助手、HUD 适配与周更汉化',
    '基础用合成输入和仓库资源。test:samples 必须备齐 .test-artifacts/（可用 NARUTO_SAMPLE_ROOT 指定）下活动 9.40、9.43 和 HUD 巴服 9.43、国服 11.17 四份原件。test:resource-bridge 还需 Flash 34 和 .test-artifacts/battle-memory-experiment-2026-11-03/patched/bridge-fixture.swf。周更专项需 .test-artifacts/ninja-weekly-offline/original，离线对照还需 baseline 和 Python 3',
    effects + '，在测试副本中模拟损坏', '缺样本的跳过不能作为交付证据。真实版本加载、画面与行为另验',
    null, 'Python 3，' + desktop + '（仅窗口专项）'),
  flash: area('日常队列、任务面板、战斗、托管、可见性与变速',
    'tests/ 下对应 AS 夹具与 flash-patches/，编译合成 SWF。验证真实资源还需对应版本原件，见 resources',
    '编译 SWF，测验和日常队列使用独立新目录，其他专项可覆盖 .test-artifacts/ 中的测试输出，打开 Electron，变速场景会控制测试插件进程',
    '变速选项先执行 pnpm prototype:build 生成由 dist/prototype/native/game-speed.json 登记的本次变速组件。缺工具、插件或原件单列为未执行，实机行为另验', null,
    desktop + '。需对应 runtime/flash-31 或 flash-34，以及 .test-artifacts/pure-timer-speed-probe/toolchain 下 Java 8（jdk8u504-b01）、Flex mxmlc.jar、playerglobal/32.0/playerglobal.swc'),
  ui: area('语言、启动页结构、原生控件、刷新、焦点与窗口尺寸', isolated, effects,
    '手动核对多语言布局、键盘和焦点'),
  engineering: area('测试登记、索引、源码治理、构建与补丁溯源、只读资料盘点', '仓库源码、内置资源和受控反例', '只读检查工程与内置资源，盘点只统计仓库内元数据，测试在隔离目录编译探针和构造反例',
    '静态检查不证明业务行为', null, '完整 Git 检出、Python 3，Swift 取件专项另需 macOS Command Line Tools'),
  package: area('已生成应用包的启动和资源完整性', '经授权生成的当前构建及 release/latest-native-package.json',
    '启动已生成的应用并写入隔离测试资料，不生成包', '仅另行授权后验收，旧包不能证明当前源码', null, native),
  legacy: area('历史保留的独立 WebKit 登录原型', '测试模式下使用本地登录页',
    '编译临时原型并打开 WK 与 Electron 窗口。必须保留测试参数', '仅追溯旧交接行为，当前登录请看 login', null, native),
};

// 顶层 Node 测试由 pnpm test 的通配符收集。
export const units = {
  'launcher-run': 'engineering startup',
  'native-build': 'engineering flash',
  'prototype-host-poll': 'host receipts cache transport',
  'patch-provenance': 'resources engineering',
  'account-profiles': 'login management',
  'activity-assist-loader': 'resources',
  'activity-assist': 'resources',
  'assist-pack': 'resources',
  'celebration-localization': 'resources',
  'core-transport': 'transport',
  'damo-round-assist': 'resources flash',
  'embedded-login': 'login',
  'exit-guard': 'host',
  'fixture-environment': 'engineering flash resources',
  'game-speed-loader': 'flash',
  'game-swf': 'resources',
  'host-game-resources': 'resources',
  'host-resource-diagnostics': 'resources',
  'host-slot-discovery': 'login',
  'hud-local-adapter': 'resources',
  'hud-patch-distribution': 'resources',
  'huntlife-batch': 'resources flash',
  'index-links': 'engineering',
  'interface-languages': 'ui',
  'launcher-bridge': 'startup ui receipts transport',
  'main-contracts': 'startup login',
  navigation: 'login',
  'prototype-maintenance': 'host login',
  'prototype-navigation': 'login',
  'prototype-startup-timeout': 'startup',
  'prototype-task-receipts': 'receipts host',
  'resource-bridge-diagnostics': 'resources',
  'safe-url': 'login',
  'inspect-storage': 'engineering',
  'source-governance': 'engineering',
  'speed-policy': 'flash',
  'test-registry': 'engineering',
  'weekly-localization-response': 'resources',
};

const windowFile = name => 'tests/' + name + '-window.cjs';
const core = name => 'tests/fixtures/native-core/' + name;
const integration = 'test:integration';
const update = 'test:update';
const script = (areas, name, via = null, fixtures = [], note = '') =>
  ({ areas, file: 'scripts/test-' + name + '.mjs', via, fixtures, note });
const sharedRuntime = new Set(['expedition-reset-label-flash', 'expedition-reward-flash', 'grocery-native-flash',
  'native-auto-battle', 'native-auto-mode', 'quiz-return-home-flash', 'quiz-window-flash']);
const quizTrials = new Set(['quiz-window-flash', 'quiz-return-home-flash', 'daily-queue-flash']);
const flash = (name, version, flags = []) => ({
  ...script('flash', name, null, ['tests/' + name + '/runtime.cjs',
    ...(quizTrials.has(name) ? ['tests/quiz-window-flash/sources.mjs'] : []),
    ...(name === 'quiz-window-flash' ? ['tests/quiz-window-flash/src/fixture/RemainingCases.as'] : []),
    ...(sharedRuntime.has(name) ? ['tests/fixtures/flash-result-runtime.cjs'] : [])],
    'Flash ' + version + (flags.length ? '，' + flags.join('、') + ' 用 34' : '') +
      (quizTrials.has(name) ? '，--candidate 试编共享题数读取' : '') +
      (name === 'quiz-window-flash' ? '，--expiry-probe 单独模拟到期' : '')),
  version, flags,
});

export const specials = [
  script('startup ui cache', 'quiet', 'test:quiet', [], '无窗口选测。只用当前开发构建，另列前台与候选项。'),
  script('engineering flash', 'native-artifact', null, [], '仅 macOS，需要 Command Line Tools，隔离编译 Swift 取件探针'),
  script('startup ui cache', 'launcher-center', integration, [core('launcher-check.js'), 'scripts/fixtures/launcher-observer.swift'], '标准窗、小窗、分服多选、编辑保护、档案删除确认、档案清理状态、设置生效提示、缓存容量、请求拒绝与后台失败重试。追加 --matrix 在关闭动效时检查两种窗口、明暗与三语的 12 种组合。--behind 置后可见，--reuse 复用只查连续画面，均不属于无窗口检查。'),
  script('startup receipts login cache', 'attempt-ownership', integration),
  script('startup host receipts login management', 'native-prototype', 'prototype:test', [
    core('center-check.js'), core('edit-guard.js'), core('login-tabs-check.js'), core('import-recovery.mjs'), core('login-slots.mjs'),
    core('task-receipts.mjs'), core('rejected-receipts.mjs'), 'tests/fixtures/host-poll.json', core('quality.swf'),
  ]),
  script('host', 'host-shutdown-handoff'),
  script('startup host', 'diagnostics', null, ['tests/diagnostic-probe.swift','tests/diagnostic-panel-probe.swift',
    core('quality.swf'),windowFile('performance'),'tests/helpers/performance.cjs','tests/helpers/performance.c'],
    '隔离导出与历史保护。--panel 运行可见三语面板，--games 四页 Flash，--animation 四页动画。两种性能场景均比较关闭、默认、增强。'),
  script('startup host', 'performance-baseline', null, [core('quality.swf'), windowFile('performance'), 'tests/helpers/performance.cjs', 'tests/helpers/performance.c'],
    '隔离 Center 显示、隐藏和唤醒，非激活显示 Electron 本地动画 1/2/4 页。--scenes 单独对照空白、持续动画和静态 Flash 画质样本。启动中心会显示。--long 预热两分钟、采样五分钟，关闭后再观察两分钟。'),
  script('startup host receipts', 'host-stability', null, [core('quality.swf')],
    '单独选跑，双页就绪后连续 60 分钟，测试期间不要操作窗口或重建'),
  script('cache login', 'game-cache', 'test:wk', [core('game-cache-check.js'), 'scripts/fixtures/game-cache-electron.js']),
  script('login', 'sessions', 'test:sessions', [windowFile('login-sessions'), windowFile('login-sessions-recovery')]),
  script('login', 'web-login', 'test:web-login', [windowFile('web-login'), 'tests/web-login-cookie-scope.swift', 'tests/web-login-recent-server.swift'], '本地 WebKit 唯一历史服识别、手动登录与会话恢复。'),
  script('login', 'login', 'test:login', ['loading', 'login', 'message-layout'].map(windowFile)),
  script('login', 'network', 'test:network', [windowFile('network')]),
  script('cache', 'memory', 'test:memory', [windowFile('session-memory')]),
  script('management receipts', 'management-recovery', null, ['tests/packaged-initialization.swift']),
  script('transport', 'swift-transport', null, ['tests/TransportProbe.swift']),
  script('transport startup', 'core-polling', null, [core('capacity.mjs'), 'tests/center-polling.swift'], '隔离 Core 加速轮询，检查 vmmap 物理占用、分配块和启动中心超时提示恢复。'),
  script('transport', 'core-capacity', null, [core('capacity.mjs')]),
  script('transport receipts', 'receipt-boundaries', null, [core('capacity.mjs'), 'tests/helpers/host-task-queue.cjs']),
  script('update', 'update-logic', update, ['tests/update-tests.swift']),
  script('update', 'update-network', update, ['tests/update-tests.swift']),
  script('update', 'update-helper', update),
  script('update host', 'update-handoff', update),
  script('resources host', 'network-memory', null, [windowFile('network-memory'), 'tests/helpers/performance.c', 'tests/helpers/performance.cjs'], '四页隔离回环资源流，交替比较 Network 缓冲预算。'),
  script('resources', 'battle-memory-bridge', 'test:resource-bridge', [windowFile('battle-memory-bridge')]),
  script('resources', 'localization', null, [windowFile('localization')]),
  script('resources', 'weekly-memory', null, [windowFile('weekly-memory'), 'tests/helpers/performance.c', 'tests/helpers/performance.cjs'],
    '独立合成资源，Electron 进程单包与四包并发峰值、缓存兼容、写入失败与转换回退，无需原件'),
  script('resources', 'weekly-localization-cache', null, [windowFile('weekly-localization-cache')]),
  script('resources', 'weekly-localization-offline', null, ['tests/helpers/weekly-localization-oracle.py']),
  script('ui management host', 'interface-languages', 'test:interface-languages', [core('i18n-check.js'), windowFile('interface-toolbar'), 'tests/i18n-startup.swift'], '三语游戏标题栏、琥珀与蜜橙、800/801 断点和旧色隔离。追加 --data-only 只核对语言配置和 Core，不启动工具栏、Center 或 Host。'),
  script('ui startup', 'launcher-html', 'test:launcher-html'),
  script('ui', 'focus', 'test:focus', [windowFile('focus')]),
  script('ui', 'native', 'test:native', [windowFile('native')]),
  script('ui', 'refresh', 'test:refresh', [windowFile('refresh')]),
  script('ui', 'prototype-refresh', null, [windowFile('prototype-refresh')]),
  script('ui', 'flash-size', null, [windowFile('flash-size')], '仅测容器尺寸'),
  script('package', 'native-package', 'test:package'),
  flash('daily-queue-flash', 34),
  flash('escort-native-panel-flash', 34),
  flash('escort-queue-flash', 34),
  flash('escort-transit-native-flash', 34),
  flash('expedition-reset-label-flash', 34),
  flash('expedition-reward-flash', 31),
  flash('grocery-native-flash', 34),
  flash('grocery-task-flash', 31),
  flash('infinite-illusion-sweep-flash', 31),
  flash('native-auto-battle', 31),
  flash('native-auto-mode', 34),
  flash('player-visibility-flash', 31),
  flash('quiz-return-home-flash', 34),
  flash('quiz-window-flash', 34),
  flash('team-dungeon-panel-flash', 34),
  flash('team-dungeon-progress-flash', 31),
  flash('wanted-monitor-flash', 31, ['--10x', '--speed-switch-smoke', '--final-timeout-real']),
  flash('assist-trace', 34),
];

export const prototypeModes = {
  '--maintenance-only': 'startup host',
  '--task-receipts': 'receipts host',
  '--reconcile-only': 'receipts',
  '--history-only': 'receipts management',
  '--history-write-failure': 'receipts management',
  '--slots': 'login',
  '--login-tabs': 'login',
  '--import-recovery': 'management',
  '--ui-only': 'startup',
};

// 组合命令中跨领域重复使用的入口，按实际调用关系补充，不重复登记文件。
export const sharedTargets = {
  'test:integration': ['scripts/test-native-prototype.mjs'],
  'test:wk': ['scripts/test-launcher-center.mjs', 'scripts/test-interface-languages.mjs'],
  'test:interface-languages': ['tests/interface-languages.test.cjs'],
  'test:samples': ['activity-assist', 'game-swf', 'host-game-resources', 'hud-local-adapter'].map(name => 'tests/' + name + '.test.cjs'),
  'test:plan': ['scripts/check-tests.mjs'],
};

export const identitySources = ['src/prototype/native/Transport.swift', 'src/prototype/native/I18n.swift',
  'src/prototype/native/HostIdentity.swift', 'tests/host-identity.swift'];

export const extras = [
  { areas: 'engineering', file: 'scripts/inspect-storage.mjs', via: 'inspect:storage' },
  { areas: 'host', file: 'tests/host-identity.swift', fixtures: identitySources.slice(0, -1) },
  { areas: 'legacy', file: 'scripts/webkit-prototype.mjs', fixtures: [windowFile('webkit-handoff')] },
  { areas: 'resources engineering', file: 'scripts/check-assets.mjs', via: 'check:assets', fixtures: ['scripts/patch_provenance.py'] },
  { areas: 'resources', file: 'scripts/check-assist-pack.mjs' },
  { areas: 'resources', file: 'scripts/check-activity-assist.mjs' },
  { areas: 'resources', file: 'scripts/check-localization-pack.mjs', via: 'check:localization' },
  { areas: 'ui', file: 'scripts/check-interface-languages.mjs', via: 'check:interface-languages' },
  { areas: 'engineering', file: 'scripts/check-tests.mjs', via: 'check:tests' },
  { areas: 'engineering', file: 'scripts/check-index.mjs', via: 'check:index' },
  { areas: 'engineering', file: 'scripts/check-architecture.mjs', via: 'check:architecture' },
  { areas: 'engineering', file: 'scripts/check-source-size.mjs', via: 'check:source-size' },
];

export const unitFixtures = {
  'embedded-login': ['tests/helpers/host-task-queue.cjs'],
  'native-build': ['tests/fixtures/flash-runtime.py'],
  'core-transport': ['tests/fixtures/host-poll.json'],
  'prototype-host-poll': ['tests/fixtures/host-poll.json'],
  'launcher-bridge': ['tests/fixtures/host-poll.json'],
  'patch-provenance': ['tests/fixtures/patch-provenance.py'],
  'fixture-environment': ['tests/helpers/artifacts.mjs', 'tests/helpers/original-samples.cjs'],
};

// Only explicitly audited entries can run unattended. Keep the WK order checked by check-tests.
export const launcherChecks = {
  quiet: [
    ['--test', ...['launcher-run','launcher-bridge','interface-languages','core-transport'].map(name => 'tests/' + name + '.test.cjs')],
    ['scripts/test-launcher-html.mjs'],
    ['scripts/test-interface-languages.mjs', '--data-only'],
    ['scripts/test-receipt-boundaries.mjs'],
  ],
  wk: [...sharedTargets['test:wk'], specials.find(entry => entry.via === 'test:wk').file].map(file => [file]),
  matrix: [['scripts/test-launcher-center.mjs', '--matrix']],
};
