# 许可范围与第三方内容

仓库根目录的 MIT License 适用于本项目作者有权许可的启动器原创源码及文档。标有其他许可或包含第三方内容的文件，继续遵循相应许可与权利归属。

## 运行组件

- **Electron 11.5.0**：MIT License，包含 Chromium 等第三方组件。应用包保留 Electron 自带的 LICENSE 和 LICENSES.chromium.html；详见 [Electron 许可证](https://github.com/electron/electron/blob/v11.5.0/LICENSE)。
- **Adobe Flash Player / PPAPI**：专有运行组件，权利归其权利人所有；不适用本项目 MIT License。源码仓库不包含 runtime 目录中的 Flash 运行时。安装包所含组件的使用和再分发须遵守各自许可。
- **运行时 JavaScript 依赖**：lzma-js 2.3.2（npm 包名 `lzma`，Nathan Rugg），MIT License；纯 JavaScript LZMA 解码代码随 HUD Worker bundle 分发，许可证文本见 `node_modules/lzma/LICENSE`。
- **开发依赖**：TypeScript、esbuild、Node.js 类型定义和 Node-API headers 等依赖的许可，以各依赖随附的许可证为准。

## 游戏资源与图像

《火影忍者 Online》的名称、商标、角色、美术、音频及其他游戏内容归各自权利人所有。汉化资源和达摩辅助涉及的 SWF、CFG、PKG 及补丁中包含或衍生自第三方游戏内容的部分，不因放入本仓库而获得 MIT 授权。

assets、design-preview、design-reference、localization、flash-patches、测试样本及文档截图中的第三方内容，均需结合实际来源另行确认使用范围。项目作者仅许可自己有权许可的部分，不授予第三方游戏、商标或素材的权利。

OpenAI、ChatGPT、GPT、Codex 的名称与标识归 OpenAI 所有。开发协作署名用于说明工具参与，本项目独立维护，未经 OpenAI 赞助或背书。

如有具体权利问题，请通过仓库 Issues 提供位置及权属依据，便于核实处理。
