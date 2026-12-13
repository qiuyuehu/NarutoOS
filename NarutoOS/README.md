# Naruto OS 开发说明

状态归属见[状态与恢复](docs/架构设计/状态与恢复.md)，职责边界见[进程与模块](docs/架构设计/进程与模块.md)。本页介绍当前源码的开发环境、运行方式、目录与配置、验证及打包流程。产品功能、下载和安装见[仓库首页](../README.md)。

## 项目概览

启动管理界面由 Swift Native Core 与系统 WebKit 承载，Flash 游戏页由 Electron 11.5.0 x64 宿主承载。Apple Silicon Mac 通过 Rosetta 运行 Intel 游戏组件。

Git 仓库根目录位于本目录的上一层；本目录才是包含 `package.json` 的应用工程目录。下文命令均在本目录执行。

## 环境准备

- macOS：常规开发构建的最低部署版本为 macOS 15.0；面向 macOS 12.0 的 Intel 测试包使用独立构建入口，见[构建与打包](#构建与打包)。
- Node.js 22.13 或更高版本、pnpm 11、Python 3。
- macOS Command Line Tools：提供 Swift、Clang 等原生编译工具。
- Apple Silicon Mac 需准备 Rosetta；Electron 和 Flash 插件必须使用 x64 版本。

首次准备时，从克隆后的仓库根目录进入应用工程：

```sh
cd NarutoOS
npm_config_arch=x64 pnpm install
python3 scripts/prepare-runtime.py
```

运行前确认当前目录中存在 `package.json`。如果终端已经位于应用工程目录，跳过 `cd NarutoOS`。

准备脚本会在项目的 `runtime/flash-34/` 中准备独立的 Flash 34 组件；已有组件会先验证签名并保留。脚本不执行 Flash 安装器，也不修改系统插件或 360 浏览器。

Flash 31 是可选的开发备用组件。仅当本机已有脚本所识别的 360 插件来源、或项目已备好独立副本时，才运行：

```sh
python3 scripts/prepare-runtime.py --fallback31
```

该参数将已有组件复制到 `runtime/flash-31/`，不会自动下载 Flash 31；找不到来源时会报错。当前应用打包脚本需要同时准备 Flash 31 和 Flash 34。

已有两套运行组件时用 `python3 scripts/prepare-runtime.py --check-only` 只读核对渠道、必要文件、版本、架构和签名。准备命令可能联网或写入运行目录，需另行授权。

## 运行

### 离线开发预览

```sh
pnpm dev
```

该命令依次构建共享代码、原生核心和游戏宿主，再启动离线预览。预览首次创建两个合成账号，使用本地 Flash 样本，不访问游戏官网。

已有构建后可直接启动：

```sh
pnpm start
```

也可双击本目录的 **启动开发版.command**，它会先构建再打开离线预览。上述入口用于开发，不会封装或安装可分发的 Naruto OS 应用包。

### 官网联调

先完成开发构建，再显式启用官网模式：

```sh
pnpm prototype:build
pnpm start --live
```

官网模式使用独立开发资料；实际登录、区服选择与游戏操作需要自己的账号。默认开发入口不会复用安装版账号资料。

双击 **启动直连测试.command** 会构建后以 `--live --direct` 启动，使用另一份专属开发资料，并额外设置 `NARUTO_DAMO_ASSIST=1`。

两种官网联调模式的游戏会话都由 Electron 宿主直连，不修改系统代理。仅传 `--live` 使用普通开发资料，增加 `--direct` 选用直连专属测试目录。离线预览不访问官网。

默认资料目录：

| 入口 | 相对于本目录的资料位置 |
| --- | --- |
| `pnpm dev`、`pnpm start`、启动开发版.command | `.test-artifacts/native-core-preview/` |
| `pnpm start --live` | `.test-artifacts/native-core-dev/` |
| 启动直连测试.command | `.test-artifacts/native-core-direct-live/` |

## 目录与配置

### 主要目录

| 路径 | 内容 |
| --- | --- |
| [src/prototype/native/](src/prototype/native/) | Swift 核心、启动中心、更新与进程管理 |
| [src/prototype/launcher/](src/prototype/launcher/) | 系统 WebKit 启动中心的界面桥接与样式 |
| [src/prototype/host/](src/prototype/host/) | Electron 游戏宿主、工具栏与登录协调 |
| [src/main/](src/main/) | 游戏会话、登录、凭据、配置、汉化与辅助等共享模块 |
| [src/preload/](src/preload/) | 网页与本地功能之间的受限桥接 |
| [src/renderer/](src/renderer/) | 共享启动器界面与样式 |
| [src/shared/](src/shared/) | 共享数据结构与界面语言资源 |
| [native/](native/) | 钥匙串、登录及原生扩展组件 |
| [scripts/](scripts/)、[tests/](tests/) | 构建、检查、测试脚本与样本 |
| [assets/](assets/)、[localization/](localization/)、[flash-patches/](flash-patches/) | 图像、汉化与游戏辅助资源 |
| `runtime/`、`node_modules/` | 本机准备的运行组件与安装的依赖，不纳入 Git |
| `dist/`、`release/`、`.test-artifacts/` | 构建产物、应用包与开发测试资料，不纳入 Git |

源码中的 `prototype` 是沿用的目录名称，当前 Native Core 开发与打包入口仍使用这些目录。

### 兼容入口

- [LoginSessions](src/main/login-sessions.ts) 用 [parseStoredPartitionNames](src/main/account-profiles.ts) 识别历史分区。账号档案由 Swift Core 管理，旧档案类仍供兼容测试。[newTab](src/main/config.ts) 供 TaskQueue 和网页登录使用，旧布局存储另有契约测试。
- `prototype/` 含正式入口。[WebLoginPrototype.swift](native/WebLoginPrototype.swift) 也参与嵌入式登录构建。`experiment` 名称涵盖现行资源桥及历史导出，维护前检查构建、动态注册、测试与外部调用。
- 在工程目录运行 `pnpm inspect:storage` 可只读统计仓库内占用。先读[计量与保护边界](docs/开发指南/测试与数据保护.md#只读盘点)，不要按目录名或文件后缀推断可清理范围。

### 四个配置文件

| 文件 | 用途与主要内容 |
| --- | --- |
| [package.json](package.json) | 项目名称、版本、命令与依赖清单。`scripts` 定义 `pnpm dev` 等入口；`dependencies`、`devDependencies` 分别列出运行与开发依赖。`private: true` 阻止作为 npm 软件包发布，不决定 GitHub 仓库是否公开。 |
| [tsconfig.json](tsconfig.json) | TypeScript 检查规则。检查 `src/**/*.ts`，启用严格类型检查；`noEmit: true` 表示由 TypeScript 只做检查，实际构建由 esbuild 与原生编译工具完成。 |
| [pnpm-lock.yaml](pnpm-lock.yaml) | pnpm 自动维护的依赖锁文件，记录具体版本、下载校验信息与依赖关系，用于保持安装结果一致。`lockfileVersion` 是文件格式版本，不是应用版本。 |
| [pnpm-workspace.yaml](pnpm-workspace.yaml) | 当前主要存放 pnpm 设置：允许 Electron、esbuild 执行安装阶段的构建脚本；`verifyDepsBeforeRun: false` 关闭运行命令前的依赖状态检查，不会关闭项目测试。 |

## 验证

先在工程目录运行 `pnpm test:plan` 查看领域。如 `pnpm test:plan startup`、`pnpm test:plan cache` 或 `pnpm test:plan flash`，只列前置环境、样本、副作用和对应命令。按改动选测，参见[测试与数据保护](docs/开发指南/测试与数据保护.md)。

### 工程检查

`pnpm verify:project` 手动串行执行下表各项，不编译应用或运行界面专项。仓库未配置自动安装钩子，已有本机提交提醒不等于执行了本套检查。

| 命令 | 验证范围 |
| --- | --- |
| `pnpm typecheck` | TypeScript 严格类型、未使用的局部声明和参数 |
| `pnpm check:source-size` | 相对 HEAD 比较工作树含未忽略新源码。可加 `--staged` 或 `--base <提交>`，单独用 `--all` 只做全量报告 |
| `pnpm check:architecture` | 检查 src 中 TS 与 JS 的相对导入、再导出、静态可解析的 require 和动态导入。运行循环、shared 反向依赖、renderer 引用 main 报错。纯类型循环及无法解析的动态加载提示复核 |
| `pnpm check:index` | 核对项目约定、索引、本文和现行指南的相对链接、标题锚点、领域与测试。新增目标需先加入 Git 索引。使用行内链接和井号标题 |
| `pnpm check:tests` | 按[登记表](scripts/tests-registry.mjs)核对测试归属、夹具与调用命令 |

`pnpm check:assets` 单独校验内置资源并逐目标报告补丁来源。需要对所有补丁提供重建证据时用 `pnpm check:assets --strict`，历史产物缺证时会失败。详见[来源核对](docs/开发指南/资源与补丁维护.md#补丁来源)。

源码按实际字节数比较。新增普通手写源码超过 20,000 字节会失败，存量超限保持或缩小放行，增长提示并在提交或交接记录说明原因。测试、夹具和需保留原类结构的兼容补丁只提示。第三方 fishhook、原始网页样本、构建产物和锁文件排除。移动并改写文件时先暂存，以便 Git 识别改名。

公共导航仅链接可检出的文件。新指南按主题放入 `docs/开发指南/` 或 `docs/架构设计/`，采用中文主题名并在根索引登记。历史方案、诊断、验收与个人记录留在本机。有本地文档目录时可另用 `pnpm check:index:local` 核对方案编号、登记和本机索引链接。

### 基础与专项测试

日常基础检查可运行

```sh
pnpm verify
```

它依次执行类型检查、常规构建、模块测试和汉化资源检查，不包含 Native Core 完整构建、专项集成测试或应用包测试。`pnpm test` 可单独运行基础用例。捕获原件正例默认标为跳过，只有显式执行并通过 `pnpm test:samples` 才能证明相应兼容性。样本路径和 Flash 前置见[资源与补丁维护](docs/开发指南/资源与补丁维护.md#分层验收)。

启动中心日常选测先执行 `pnpm prototype:build`，再用 `pnpm test:quiet`。它只运行无窗口部分，输出逐项结果和待前台清单。源码或产物与构建记录不符时会停止。看稿可另选置后复用矩阵，窗口可能露出。重启、键窗和真实焦点仍按原命令验。见[无窗口选测与前台验收](docs/开发指南/测试与数据保护.md#无窗口选测与前台验收)。

安排前台时段后，用 `pnpm test:wk` 串行运行启动中心、界面语言和游戏缓存。另用 `node scripts/test-launcher-center.mjs --matrix` 做 12 组前台截图。避免同时启动其他窗口测试。启动中心会保存视口、原生尺寸和进度，失败时查看本次隔离目录的 `results.json` 与 `launcher-progress.json`。

按改动范围选择专项检查，无需每次全部运行：

| 检查范围 | 命令 |
| --- | --- |
| Native Core 维护、窗口和操作归属 | `pnpm test:integration`（包含 Native Core 构建） |
| 登录状态与原生登录 | `pnpm test:sessions`、`pnpm test:web-login` |
| 登录兼容与会话网络策略 | `pnpm test:login`、`pnpm test:network` |
| 原生控件、焦点与刷新 | `pnpm test:native`、`pnpm test:focus`、`pnpm test:refresh` |
| 内存、会话清理与资源桥接 | `pnpm test:memory`、`pnpm test:resource-bridge` |
| 应用更新 | `pnpm test:update` |
| 界面语言与启动页结构 | `pnpm check:interface-languages`、`pnpm test:interface-languages`、`pnpm test:launcher-html` |
| 已生成的应用包 | `pnpm test:package` |

涉及原生界面或宿主的专项检查，应先准备对应构建；脚本若未自行构建，先运行 `pnpm prototype:build`。专项检查可能打开测试窗口，结果与截图通常保存在各自的 `.test-artifacts/` 子目录。

### 宿主退出、任务回执与连续启动

在 `NarutoOS/` 下执行一次 `pnpm prototype:build` 后，可按改动范围选择以下检查。每个原生场景创建独立的合成资料目录。完整 UI 用例和维护用例共享大部分步骤，前者还会在真实 WK 页面操作两个区服并向 Core 核对批次。

| 检查目标 | 命令 |
| --- | --- |
| 队列、退出保护和启动提交 | `node --test tests/exit-guard.test.cjs tests/prototype-maintenance.test.cjs tests/prototype-task-receipts.test.cjs tests/launcher-bridge.test.cjs` |
| 进程替身和启动标识变化，信号由测试函数接收 | `xcrun swiftc src/prototype/native/Transport.swift src/prototype/native/I18n.swift src/prototype/native/HostIdentity.swift tests/host-identity.swift -o dist/host-identity-check && dist/host-identity-check` |
| 更新交接、重复退出与取消 | `node scripts/test-update-handoff.mjs && node scripts/test-host-shutdown-handoff.mjs` |
| 恢复身份、失联阈值、写入失败与归档后补报 | `node scripts/test-native-prototype.mjs --task-receipts` |
| 两个档案交替关闭、回执延迟与缓存互斥 | `node scripts/test-attempt-ownership.mjs && node scripts/test-game-cache.mjs` |
| 两种窗口尺寸、大厅与档案列表、拒绝反馈 | `node scripts/test-launcher-center.mjs` |
| 完整 WK、Electron、Flash 和保存重试 | `NARUTO_C_SKIP_MEASURE=1 node scripts/test-native-prototype.mjs` |

`--task-receipts` 使用当前测试进程模拟宿主，等待真实超时并捕获发给自身的信号。Core 从磁盘恢复的 PID 仅占位，重连时核对进程与实例。收到 `host.poll(stopping: true)` 后暂停派发工作，新启动返回 `error.hostStopping`，原有请求仍可按 ID 查询。取消退出后恢复领取，普通宿主退出时剩余未完成项记为 `interrupted`。

Core 分发任务时附带 `batchId`。Host 报告每轮的任务快照，Core 保存成功后用 `taskAcks` 确认终态。Host 按 `instance`、`operationId`、`profileId`、`generation` 和 `status` 核对，仅回收仍匹配的 `closed`、`cancelled`。旧 Core 缺少确认时继续重报，建议两端一起更新。大厅和档案列表共用提交状态，只提交当前区服。结果未知先用 `batch.get` 核对，WebView 重建后不会自动重放内存中的请求。

### 档案、凭据与本地通信

创建档案前，Core 合并现有档案、已删除编号、磁盘分区与钥匙串分区。常规 Host 在 LoginSessions 就绪后立即异步检查，退出保护期不再发现。未启动游戏时，Core 按需调用已有钥匙串辅助程序，只取分区名。检查中可用原请求号和原 revision 重试，失败不会当作空库。历史登录先保留身份待确认提示。

游戏的密码提示有效期为 60 秒。Host 先用 `credentials.needsSave` 取得 `expected`，确认后原样带给 `credentials.stageSave`。Core 核对任务、站点、用户名、候选值与记录版本或预期不存在。冲突后须重新提交登录。与旧端混用、缺少凭据证明时不能通过旧提示写入。

管理文件仍为版本 1。Core 先校验身份、偏好与回执关系，读取失败不重建。旧资料缺语言时按系统匹配，已有非法值回到简体中文。首次初始化仅在新建默认目录时临时给位置记录增加 `initializing`，保持原 `root` 可读。确认 Core 身份后移除此标记。旧指针缺管理文件或目录归属不明时，保留现场并报错。

导入先校验档案、凭据和容量。凭据已保存但档案写入失败时，修复存储问题后可重试原输入。原请求号在管理回执落盘后可安全重放。落盘之前按站点、用户名、内容及更新时间合并，期间若手工删除或改名须重新核对输入。不要用真实资料同步脚本做验收。

本地协议 v1 使用 UTF-8 JSON，每个连接一帧，末尾 LF 计入字节预算。请求和未协商的响应最多 256 KiB，新端在请求顶层发送 `responseLimit: 8388608` 后可接收最多 8 MiB。Swift 限制在 `Transport.swift`，Node 与 Electron 共用 `src/prototype/core-transport.cjs`，跨端探针核对两侧常量。超限报 `ui.message_too_large`，客户端不把该错误当作核心失联。整帧解码会占用额外内存，档案数与可同时运行的任务数没有固定换算关系。

完成开发构建后按需运行下列隔离检查。

| 目标 | 命令 |
| --- | --- |
| 首次发现、授权延迟、合成分区与并发建档 | `node --test tests/host-slot-discovery.test.cjs`、`node scripts/test-native-prototype.mjs --slots`、`pnpm test:sessions` |
| 密码冲突、删除、过期及重复确认 | `node --test tests/prototype-maintenance.test.cjs tests/prototype-navigation.test.cjs`、上表的任务归属与完整 WK 场景 |
| 历史兼容、损坏保护、首启中断与部分写入 | `node scripts/test-management-recovery.mjs`、`node scripts/test-native-prototype.mjs --import-recovery`、`node scripts/test-interface-languages.mjs` |
| 分块编码、边界、兼容、异常连接和真实容量 | `node --test tests/core-transport.test.cjs tests/launcher-bridge.test.cjs`、`node scripts/test-swift-transport.mjs`、`node scripts/test-core-capacity.mjs` |

### 测试边界

`pnpm test:package` 默认检查 `release/latest-native-package.json` 指向的应用包。源码修改后，应先生成新包，再验收该包；旧包检查结果不能证明新源码已通过验证。

自动化检查使用合成数据、本地页面或隔离测试资料。官网登录、多账号长期在线与真实游戏操作仍需单独进行实机验收。

### 巴服活动辅助

`PT_NarutoAlpha9.43Build300` 的忍术训练和达摩共用 `assets/assists/manifest.json` 中的一条活动插件记录。用捕获的官方原件重新生成时，在本目录运行以下命令。

```sh
python3 scripts/prepare-assist.py --br-damo-base-swf "$BR_ACTIVITY_SWF" \
  --br-damo-resource-url "$BR_ACTIVITY_URL" --update-asset
node scripts/check-assist-pack.mjs
```

9.43 的固定原版摘要及训练类兼容签名在 [activity-assist-br-9.43.json](flash-patches/activity-assist-br-9.43.json)。生成器会核对训练与达摩的分发入口、目标类和插件内依赖。对候选周更原件，用 `--probe-br-activity` 代替 `--update-asset`，通过后输出到独立的 `.test-artifacts/br-activity-weekly-probe-*/`。

已有本地 9.43 原件时，可运行 `node scripts/verify-br-activity-local.mjs [结构变化样本.swf ...]` 验证离线 Worker 的兼容判断和响应桥放行。省略负样本路径时使用本地留存的 9.39 原件。正式宿主的动态适配入口用于 HUD，活动合包由实际请求 URL 和解包后 SHA-256 确定。

## 构建与打包

| 目的 | 命令 | 产物 |
| --- | --- | --- |
| 构建共享代码与原生辅助组件 | `pnpm build` | `dist/` |
| 完整开发构建，包含 Native Core 与游戏宿主 | `pnpm prototype:build` | `dist/`，以及游戏变速组件 |
| 构建并封装常规本地应用包 | `pnpm package:local` | `release/builds.noindex/` 下的独立构建目录 |
| 构建面向 macOS 12.0 的 Intel 测试包 | `pnpm package:intel-test` | `release/intel-test/NarutoOS-<版本>-macOS-Intel-Test.zip` |

开发运行和装配按 `dist/prototype/native/game-speed.json` 识别本轮专属目录中的变速库。普通构建允许明确降级为 1 倍，Intel 测试构建必须成功。见[取件与验证](docs/开发指南/测试与数据保护.md#原生构建与运行组件)。

常规包的应用路径记录在 `release/latest-native-package.json`。Intel 测试入口使用独立构建目录，并复核 ZIP 解压后的签名与 Intel 二进制最低系统版本。

打包前需备齐 Intel Electron、Flash 31 和 Flash 34。脚本从仓库根目录读取 [LICENSE](../LICENSE) 和 [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md)，随应用保留许可证与第三方说明；请保持仓库与应用工程的相对目录结构。

打包、安装、备份、远程推送及发布按维护者授权执行，开发构建与验证不代表已授权这些操作。

## 数据与开发边界

默认开发预览和官网联调使用前述隔离目录，专项测试使用各自的测试资料。安装版资料由安装版管理，日常开发与自动化测试应保持隔离，不使用正式账号资料作为测试样本。

各账号档案分别保存网站数据与登录状态。Chromium 管理网站存储和有有效期的 Cookie；会话 Cookie 通过独立钥匙串服务保存并在首次网页请求前恢复。密码与登录状态的保存不改变官网会话有效期，官网注销或会话到期后仍需重新登录。

远端游戏页启用 sandbox 和 contextIsolation，关闭 Node 集成与 remote；网页仅能通过受限桥接使用明确提供的功能。测试使用独立资料与专用凭据，交付包和开发材料不应携带个人登录信息。

本页维护当前开发入口，不记录某次任务的完成状态或历史验收结论。本机额外保存的方案、诊断与验证记录位于仓库外层的 `开发文档/`，该目录被 Git 忽略，不是克隆源码后的必需依赖；历史版本也可通过 Git 记录追溯。
