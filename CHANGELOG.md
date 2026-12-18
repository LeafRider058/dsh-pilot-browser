# Changelog

All notable changes to `dsh-pilot-browser` will be documented in this file.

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
