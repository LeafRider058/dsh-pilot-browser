# Changelog

All notable changes to `dsh-pilot-browser` will be documented in this file.

## [0.1.0] - 2026-12-18

### Added
- **Phase 1 — 双半身插件骨架与实时网页串流**：
  - Cordis Host (`lib/index.js`) + Client (`lib/client.js`) 双半身架构，接入 DSH 右侧边栏与 `ctx.webServer`。
  - 基于 `playwright-core` 与 CDP `Page.startScreencast` 的实时画面串流与背压控制，彻底摆脱 `iframe` 跨域限制。
  - 完整地址栏（URL/域名/搜索词规范化）、前进/后退/刷新/停止、自适应视口缩放、鼠标滚轮与中文 IME 输入透传。
- **Phase 2 — 11 个 AI 浏览器工具与 60fps 独立虚拟鼠标**：
  - 注册 `pilot_browser_open`、`snapshot`、`click`、`type`、`hover`、`scroll`、`press`、`tabs`、`wait`、`eval`、`request_human`。
  - ARIA/DOM + `[e1]`..`[eN]` Ref 混合快照与实时 `boundingBox` 坐标定位。
  - 前端 60fps 三次贝塞尔曲线虚拟指针、目标元素聚焦发光框与点击波纹涟漪，零物理焦点抢占。
- **Phase 3 — Antigravity 交互状态 HUD 与人机接管闭环**：
  - `AgentStatusTracker` 监听 DSH `agent/status` 与 `agent/assistant-stream`，实时显示“正在深度思考…”及思考摘要。
  - 视口流光呼吸边框、悬浮磨砂玻璃状态胶囊、可折叠迷你动作轨迹抽屉。
  - 协作式“接管 / 交回 AI 继续”暂停门控与 `agent.followup` 自动唤醒。
- **Phase 4 — 零门槛内核安装兜底与 npm 发布准备**：
  - 本机 Chrome / Edge / Chromium 多级探测，未检测到时提供前端一键下载 Chromium 与实时进度条。
  - GitHub Actions CI (`ci.yml`) 与带 Provenance 的自动发版工作流 (`release.yml`)。
  - 提供符合 DSH 规范的插件市场静态索引 (`market/index.json`)。
