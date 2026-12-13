<p align="center">简体中文 · <a href="README.en.md">English</a> · <a href="README.pt-BR.md">Português (Brasil)</a></p>

<h1 align="center">Naruto OS</h1>

<p align="center">为 Mac 打造的《火影忍者 Online》启动器</p>

<p align="center">支持国服与巴西服 · 内置 Flash · 免费使用</p>

<p align="center"><a href="https://github.com/qiuyuehu/NarutoOS/releases/latest"><strong>下载 macOS 版</strong></a>　·　<a href="#下载">安装指南</a>　·　<a href="https://github.com/qiuyuehu/NarutoOS/releases">更新记录</a></p>

![浅色模式下的国服启动页](NarutoOS/docs/images/launcher.jpg)

## 选好账号，一起出发

点开账号列表，勾选想一起启动的账号。选中三个时，「出发」就会变成「出发 × 3」。点一下，三个账号会在同一个窗口里分别打开。

![深色模式下选中三个巴西服账号](NarutoOS/docs/images/accounts.jpg)

用 `⌃Tab` 切换账号。后台标签继续运行，只有当前标签播放声音。每个账号单独保存登录状态，直到你退出登录或官网会话过期。

## 游戏设置

按 `⌘,` 打开设置。启动器会记住你选的画质。玩巴西服时，还可以为部分常用界面开启中文翻译。

<details>
<summary>查看设置与活动辅助</summary>

![画质、国服入口与 Flash 版本](NarutoOS/docs/images/settings.jpg)

- **Flash 版本**可选 31 或 34，重启游戏后生效。
- **达摩辅助**适用于国服周末达摩挑战和巴西服元旦祭达摩。手动开局，再点「完成本轮」即可接着打完当前局。下一局仍由你开始。
- **忍术训练**支持两种活动形式，每次点击完成一组结印。每天的三组需要分别操作。

</details>

## 下载

打开 [最新发布页](https://github.com/qiuyuehu/NarutoOS/releases/latest)，在 **Assets** 中选择安装包。

在苹果菜单的「关于本机」查看芯片，然后选择对应的 ZIP。

| Mac | 下载文件后缀 | 系统要求 |
|---|---|---|
| Apple Silicon（M 系列） | `-macOS-AppleSilicon.zip` | macOS 15 或更新版本，游戏通过 Rosetta 运行 |
| Intel | `-macOS-Intel-Test.zip` | 最低部署版本 macOS 12.0，面向 Monterey 的测试构建 |

从 0.3.14 开始，应用内更新会自动选择与当前安装版相同架构的包。使用 0.3.13 Intel 测试版的用户请先手动安装一次新版。

## 安装与使用

1. 解压 ZIP，将 **Naruto OS.app** 拖入「应用程序」。
2. 打开 Naruto OS。Apple Silicon Mac 如提示安装 Rosetta，按系统提示完成安装。
3. 在主页选择国服或巴西服，新建账号档案，点击「出发」。
4. 在官网页面登录并选择服务器。

应用目前采用本地签名，未做 Apple 公证。首次打开遇到系统拦截时，请核对下载来源，并参照 [Apple 的应用打开说明](https://support.apple.com/zh-cn/102445)处理。

## 常用操作

### 清理游戏缓存

在启动器右上角点击设置齿轮左侧的「管理游戏缓存」，查看当前数据目录中各账号档案的 HTTP 缓存大小。选择档案，点击「清理」并确认。缓存清理保留账号档案、登录状态和设置，下次进入游戏会重新下载部分资源。

游戏窗口关闭后也能使用此功能。档案有游戏标签、登录或排队任务时，可以查看缓存大小，结束相关任务后即可清理。

### 快捷键

| 操作 | 快捷键 |
|---|---|
| 打开其他账号 | `⌘T` |
| 关闭当前标签 | `⌘W` |
| 切换标签 | `⌃Tab` / `⌃⇧Tab` |
| 返回主页 | `⇧⌘H` |
| 刷新 | `⌘R` |
| 总静音 | `⇧⌘M` |
| 打开设置 | `⌘,` |

切换到巴西服后，如果刷新了游戏页面，请等页面重新加载并确认可以正常操作，再点击「完成切换」。

## 反馈与开发

遇到问题，请在 [Issues](https://github.com/qiuyuehu/NarutoOS/issues) 中说明 macOS 版本、芯片型号、应用版本、所在地区和复现步骤。截图请遮住账号、邮箱和聊天等个人信息。

- [安装与源码运行](NarutoOS/README.md#运行)
- [开发说明与专项检查](NarutoOS/README.md)

## 开源协议

启动器原创源码采用 [MIT License](LICENSE)，允许修改、商用与再分发。游戏资源、图像与第三方运行组件的许可范围见[第三方说明](THIRD_PARTY_NOTICES.md)。

## 免责声明

本项目仅供学习、交流与技术研究参考。使用者应自行判断项目是否适用于自己的用途，并承担因使用本项目及其辅助功能而产生的相应后果。

Naruto OS 是个人维护的非官方启动器，未获腾讯、Oasis Games、万代南梦宫、Adobe、Apple 或其他相关权利人授权，也不代表这些公司。游戏名称、商标、画面和游戏内容仍归各自权利人所有；项目采用 MIT 许可的范围仅限本项目原创代码，不包含游戏资源或其他第三方组件。使用和分发这些内容时，仍须遵守各自的许可与规则。

请在使用前了解对应区服的用户协议和运营规则，尤其是辅助功能相关规定。项目无法保证辅助功能获运营方认可，也无法保证账号不会遇到风控、登录限制或封禁。官网、游戏资源、网络环境和 macOS 更新都可能影响功能；登录状态也会随官网会话过期。项目按现状提供，不保证始终可用、持续更新或适用于每台设备。使用前请备份重要资料。法律允许的范围内，作者与贡献者不对使用本项目造成的账号、进度、数据或其他损失承担责任；法律规定不得免除的责任不受此限。

如认为项目内容侵犯了具体权利，请通过 [Issues](https://github.com/qiuyuehu/NarutoOS/issues) 指出相关页面或文件，并附上权属说明，方便核实处理。
