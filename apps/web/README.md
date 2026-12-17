# Yukiibuddy Web 工作台

在仓库根目录执行 `pnpm install`、`pnpm start`，打开 http://127.0.0.1:4341/ 。模型配置沿用本地 .env。单独运行 `pnpm design` 只启动 Web 网关，真实会话需要 Host。

## 代码边界

- src/workspace.tsx 管理 React 根、页面布局和消息输入框。导航、消息、文件面板和能力目录见同目录对应组件。切换完整页面时重新绑定编辑器。SSE、导航和文件增量更新各自提交，保持编辑器 DOM。
- src/controller.ts 负责导航、消息提交与动作协调。能力目录和文件预览分别在 catalog-controller.ts 和 file-controller.ts，模式与目标操作在 session-actions.ts。
- src/session-store.ts 使用 useSyncExternalStore 发布会话快照。切换对话时取消订阅和未触发的绘制，保留 Host 设置游标。正文沿用 packages/client 的有序投影，每 35 ms 合并绘制。页面、抽屉和草稿的数据结构见 workspace-state.ts。
- src/composer/picker.tsx 和 library-dialog.tsx 渲染选择面板。src/editor.ts 处理 contenteditable、输入法、选区和剪贴板。React 更新面板时不要替换编辑区域的子节点。src/reader.ts 限制 Markdown 的 HTML、链接和图片。
- src/api.ts 统一请求和错误信息。接口返回类型用于编译期检查。剪贴板等外部输入仍需运行时校验。桌面桥声明见 desktop.d.ts，设置变更事件由 Host 和浏览器共用 packages/contracts/src/index.ts。
- 开发服务通过 esbuild 在本机编译组件。桌面打包时生成 workspace.bundle.js，运行时无需编译器或外部 CDN。

- 共享订阅和消息投影位于 packages/client/src/session-stream.ts。Web 直接打包该模块。桌面网关、中转和安卓构建通过 browser.mjs 使用 Node 24 去除类型，保留 /session-stream.js 地址。此入口只允许类型导入，避免浏览器依赖未发布的模块。

## 验证

- `pnpm check` 校验工作区及 src 下的严格 TS 类型。输入文档、剪贴板、文件导入和资料选择位于 src/composer，均参与严格检查。Web 已关闭 allowJs，类型检查覆盖共享 SSE 客户端和主题初始化。通用弹窗只接收 React 元素，关闭后卸载。表单位于 src/forms.tsx，目录、会话和设备弹窗分别位于 src/catalog-dialogs.tsx、src/session-dialogs.tsx 和 src/device-dialog.tsx。目标状态条和用户消息由 React 渲染。sentLayout 统一历史消息展示和重新编辑的顺序。
- `pnpm verify:web` 使用临时数据库、真实 Host 和固定增量事件，需要 Python Playwright、Pillow 和 Chrome，不调用模型。
- `pnpm test` 运行仓库测试。真实模型与打包回归见根目录 TODOLIST。

- `pnpm verify:contract` 在 macOS 下通过同一组 TS 事件比较 Swift 和 Web 的文本、工具结果、状态、用量及重复回放。只覆盖双方消费的核心事件。
- `pnpm verify:web` 包含 scripts/dialog-browser.py，使用同一 Host 的两个浏览器上下文测试记忆建议冲突、模式同步和目标历史。设备桥接使用模拟数据。
- `pnpm verify:web` 同时比较 tests/visual 下的工作台、技能、连接器、资料库和编辑弹窗。对半缩放后，亮度差超过 35 的像素占比超过 1.2% 则失败。确认设计变化后用 `UPDATE_WEB_SNAPSHOTS=1 pnpm verify:web` 更新并检查图片。仅使用临时库，不加载用户连接器。
