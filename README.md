# dsh-pilot-browser

> ![Version](https://img.shields.io/badge/version-v0.1.0%20Ready-brightgreen)
> ![License: MIT](https://img.shields.io/badge/license-MIT-green)
> ![Target: DeepSeek Harness](https://img.shields.io/badge/DSH-%3E%3D0.3.0--rc.1-purple)

为 **DeepSeek Harness (`@deepseek-ai/dsh`)** 打造的 **Antigravity 风格交互式 AI 侧边浏览器插件**（Cordis 双半身插件架构）。

---

## 核心亮点

- **任意网页无限制打开**：基于真实 Chromium 内核（CDP Screencast 实时串流 + 交互画布），彻底摆脱内置 `<iframe>` 受 `X-Frame-Options` / `CSP frame-ancestors` 拦截的限制，GitHub、Google、Bilibili、知乎及各类本地开发站点均可流畅嵌入右侧边栏。
- **独立虚拟鼠标，不抢物理光标**：AI 在后台独立的 `BrowserContext` 中通过虚拟指针完成移动、悬停、点击、输入和滚动，完全不占用用户宿主系统的物理鼠标与键盘焦点；前端以 **60fps 三次贝塞尔曲线**呈现虚拟光标、目标元素聚焦框与点击涟漪。
- **Antigravity 风格实时交互感**：`AgentStatusTracker` 深度接入 DSH Agent 生命周期事件流，实时呈现**“正在深度思考…”、“正在观察页面结构…”、“正在点击 [按钮]…”、“等待您接管操作…”**等磨砂玻璃状态胶囊、流光呼吸边框与可折叠迷你动作轨迹。
- **一键人机无缝接管（Human-in-the-loop）**：遇到登录鉴权、验证码（CAPTCHA）或敏感支付确认时主动呼唤用户；用户直接在侧边栏画布内操作，完成后一键交回 AI 自动续接执行。
- **零门槛安装体验**：依赖轻量的 `playwright-core`，自动探测本机 Chrome / Edge / Chromium；未检测到时支持侧边栏一键下载 Chromium 并实时显示进度条。

---

## 普通用户安装方式（npm 官方源）

```bash
# 为 Web Profile 安装
dsh plugin --profile web add dsh-pilot-browser

# 为 Desktop Profile 安装
dsh plugin --profile desktop add dsh-pilot-browser
```

> 本地源码联调可通过 `dsh plugin --profile web add "link:$(pwd)"` 挂载；发布至 npm 的步骤请参阅 [发布指南 (`docs/PUBLISHING.md`)](docs/PUBLISHING.md)。

---

## 已实现的 AI 浏览器工具（11 个）

`pilot_browser_open` · `pilot_browser_snapshot` · `pilot_browser_click` · `pilot_browser_type` · `pilot_browser_hover` · `pilot_browser_scroll` · `pilot_browser_press` · `pilot_browser_tabs` · `pilot_browser_wait` · `pilot_browser_eval` · `pilot_browser_request_human`

---

## 本地开发与验证

```bash
npm install
npm run typecheck      # TypeScript 严格类型检查
npm run build          # 构建 Host (lib/index.js) 与 Client (lib/client.js)
npm test               # 协议、URL 校验、浏览器探测、安装器与工具注册单测
npm run smoke:browser  # 启动真实 Chrome/Edge 验证 CDP 画面串流、鼠标点击、中文输入与前进/后退
npm run smoke:ai       # 启动真实 Chrome 验证 11 个 AI 工具、ARIA 快照、虚拟鼠标与状态 HUD
npm run smoke:hud      # 验证 AgentStatusTracker、深度思考状态、动作轨迹与人机接管/交回闭环
```

---

## 开发路线图

- [x] **Phase 0**：GitHub 仓库初始化与架构设计计划书定稿
- [x] **Phase 1**：Cordis 双半身插件脚手架、本机 Chrome/Edge 自动探测、`BrowserSessionManager`、CDP Screencast 实时串流、Canvas 交互画布（地址栏、前进/后退/刷新、鼠标滚轮与中文 IME 透传）
- [x] **Phase 2**：11 个 `pilot_browser_*` AI 工具集、ARIA + Ref 混合快照、60fps 贝塞尔独立虚拟鼠标与点击涟漪
- [x] **Phase 3**：`AgentStatusTracker`、流光呼吸边框、磨砂玻璃状态胶囊（“正在深度思考…”等）、迷你动作轨迹与人机无缝接管闭环
- [x] **Phase 4**：Chromium 缺失一键下载兜底、GitHub Actions CI/CD 自动发版工作流、插件市场索引与 `v0.1.0` 发布就绪

相关文档：[插件设计计划书 (`docs/DESIGN_PLAN.md`)](docs/DESIGN_PLAN.md) · [发布指南 (`docs/PUBLISHING.md`)](docs/PUBLISHING.md) · [更新日志 (`CHANGELOG.md`)](CHANGELOG.md)
