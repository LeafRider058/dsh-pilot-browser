# Changelog

All notable changes to `dsh-pilot-browser` will be documented in this file.

## [0.1.2] - 2026-12-19

### Added
- **每次对话首次打开网页自动弹出右侧边栏**：新增 `subscribe_reveal` 自动重连订阅与 `revealTabOnce` 每会话单次唤醒门控，并结合 `ctx.sidebarRight.mounted` / `openTabs` / `focus` 实现首次打开自动弹出、跨会话排队补弹。
- **实时 AI 独立虚拟鼠标与点击动画**：AI 操控期间常驻显示青蓝色虚拟指针与 `AI` 状态徽标，每次点击触发指针按压回弹（`dpb-cursor-press`）与双层扩散点击波纹（`dpb-click-burst`）。
- **桌面缩放适配模式（`desktop` / `responsive`）**：在窄侧栏中以 `1366px` 逻辑桌面宽度等比缩放完整显示桌面网页，工具栏与设置页支持一键切换。

### Fixed
- **修复 AI 操控与右侧边栏画面不同步**：
  - 兼容 DSH 0.3.0 `exec.agent.id` 会话身份解析，解决 AI 工具与侧边栏会话隔离问题。
  - 实现 `attachTabForClient` 与 `followActive` 自动重绑定，消除新建/切换标签页及并发建表竞态导致的画面脱节。
  - 改进 `ScreencastController`：背压时缓存并补发最新帧（不再丢尾帧）、`setVisible(true)` 自动重启停流、增加 AI 活跃期看门狗补帧、按连接追踪可见性避免后台/关闭连接误停流。
- **修复无法输入 `#`、`@`、`!`、`！` 等特殊符号**：修正 `dispatchKeyEvent` 排除 `Shift` 修饰键与标点误映射 Windows 虚拟键码的问题，非 ASCII 全角标点走 CDP `Input.insertText`，并修复中文输入法直出标点在 `onChange` 中被直接清空的问题。
- **修复设置页点击调节白屏崩溃**：同步提取 `e.currentTarget.value` / `checked` 避免 React `SyntheticEvent` 置空报错，并对齐 DSH `--dsw-alias-*` 亮/暗主题变量。
- **修复瑞数 412 质询拦截与搜索跳转失效**：注入真实 Chrome UA / `Sec-CH-UA` 元数据、等待 412 自动刷新完成，并支持 Bing `ck/a` 跳转解包与 `http://` 超时自动回退 `https://`。

## [0.1.1] - 2026-12-18

### Fixed
- **修复 DSH Desktop 连接失败问题**：前端 WebSocket 地址优先通过 `globalThis.__DSH_TRANSPORT__.streamBaseUrl` 解析（兼容 `dsh-app://app/`），HTTP 请求保持同源 `document.baseURI`，Host 端 `checkLocalAccess` 放行 `dsh-app:` 协议来源。
- **修复无法紧急停止 DSH 任务问题**：引入 `abortReasonOf` 与 `raceWithSignal`，完整保留 DSH `AgentCancelCause` 对象并在中止时立即中断 `page.goto` / `wait` / `snapshot` / 虚拟鼠标动画；AI 运行时不吞掉 `Escape` 键。

### Added
- **直出浏览器界面与原生图标**：移除空白引导文案与快捷芯片，打开标签页直接加载默认主页，并在侧边栏引导页、标签标题与设置页添加原生 SVG 图标。
- **DSH 设置页专属栏目**：注册 `settings.section` (`id: "pilot-browser"`)，支持配置默认主页、搜索引擎、自定义浏览器路径、代理服务器、画面清晰度及交互动效开关，并持久化至 `${DSH_HOME}/pilot-browser/settings.json`。

## [0.1.0] - 2026-12-18

### Added
- **侧边栏实时网页串流与交互**：
  - Cordis Host (`lib/index.js`) + Client (`lib/client.js`) 双半身架构，接入 DSH 右侧边栏与 `ctx.webServer`。
  - 基于 `playwright-core` 与 CDP `Page.startScreencast` 的实时画面串流与背压控制，彻底摆脱 `iframe` 跨域限制。
  - 完整地址栏（URL/域名/搜索词规范化）、前进/后退/刷新/停止、自适应视口缩放、鼠标滚轮与中文 IME 输入透传。
- **AI 浏览器工具与独立虚拟鼠标**：
  - 注册 `pilot_browser_open`、`snapshot`、`click`、`type`、`hover`、`scroll`、`press`、`tabs`、`wait`、`eval`、`request_human` 共 11 个工具。
  - ARIA/DOM + `[e1]`..`[eN]` Ref 混合快照与实时 `boundingBox` 坐标定位。
  - 前端 60fps 三次贝塞尔曲线虚拟指针、目标元素聚焦发光框与点击波纹涟漪，零物理焦点抢占。
- **实时交互状态 HUD 与人机接管**：
  - `AgentStatusTracker` 监听 DSH `agent/status` 与 `agent/assistant-stream`，实时显示“正在深度思考…”及思考摘要。
  - 视口流光呼吸边框、悬浮磨砂玻璃状态胶囊、可折叠迷你动作轨迹抽屉。
  - 协作式“接管 / 交回 AI 继续”暂停门控与 `agent.followup` 自动唤醒。
- **零门槛内核安装与发布工程**：
  - 本机 Chrome / Edge / Chromium 多级探测，未检测到时提供前端一键下载 Chromium 与实时进度条。
  - GitHub Actions CI (`ci.yml`) 与带 Provenance 的自动发版工作流 (`release.yml`)。
  - 提供符合 DSH 规范的插件市场静态索引 (`market/index.json`)。
