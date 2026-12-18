# dsh-pilot-browser

> ![Status](https://img.shields.io/badge/status-Design%20%26%20Planning%20Phase-blue)
> ![License: MIT](https://img.shields.io/badge/license-MIT-green)
> ![Target: DeepSeek Harness](https://img.shields.io/badge/DSH-%3E%3D0.3.0--rc.1-purple)

为 **DeepSeek Harness (`@deepseek-ai/dsh`)** 打造的 **Antigravity 风格交互式 AI 侧边浏览器插件**（Cordis 双半身插件架构）。

---

## 核心亮点

- **任意网页无限制打开**：基于真实 Chromium 内核（CDP Screencast 实时串流 + 交互画布），彻底摆脱内置 `<iframe>` 受 `X-Frame-Options` / `CSP frame-ancestors` 拦截的限制，GitHub、Google、Bilibili、知乎及各类本地开发站点均可流畅嵌入右侧边栏。
- **独立虚拟鼠标，不抢物理光标**：AI 在后台独立的 `BrowserContext` 中通过虚拟指针完成移动、悬停、点击、输入和滚动，完全不占用用户宿主系统的物理鼠标与键盘焦点。
- **Antigravity 风格实时交互感**：深度接入 DSH Agent 生命周期事件流，在浏览器画布上实时呈现**“正在深度思考…”、“正在观察页面结构…”、“正在点击 [按钮]…”、“等待您接管操作…”**等磨砂玻璃状态胶囊、流光呼吸边框、60fps 贝塞尔虚拟光标轨迹与点击涟漪。
- **一键人机无缝接管（Human-in-the-loop）**：遇到登录鉴权、验证码（CAPTCHA）或敏感支付确认时主动呼唤用户；用户直接在侧边栏画布内操作，完成后一键交回 AI 继续执行。
- **npm 官方源一条命令安装**：遵循 DSH `dsh.bundle` 规范，普通用户无需手动配置复杂环境即可通过官方 npm 源安装启用。

---

## 计划安装方式（发布后）

```bash
# 为 Web Profile 安装
dsh plugin --profile web add dsh-pilot-browser

# 为 Desktop Profile 安装
dsh plugin --profile desktop add dsh-pilot-browser
```

---

## 当前进度

项目当前处于 **架构设计与规划阶段（Design & Planning Phase）**，完整工程设计方案请阅读：

- [插件设计计划书 (`docs/DESIGN_PLAN.md`)](docs/DESIGN_PLAN.md)
