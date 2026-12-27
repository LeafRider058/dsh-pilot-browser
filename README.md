# dsh-pilot-browser

> ![Version](https://img.shields.io/badge/version-v0.9.0-brightgreen)
> ![License: MIT](https://img.shields.io/badge/license-MIT-green)
> ![Target: DeepSeek Harness](https://img.shields.io/badge/DSH-%3E%3D0.3.0--rc.1%20(0.3.0--rc.4)-purple)
> ![Node.js](https://img.shields.io/badge/node-%3E%3D22-blue)

为 **DeepSeek Harness (`@deepseek-ai/dsh`)** 打造的 **Antigravity 风格交互式 AI 侧边浏览器插件**（Cordis 双半身架构）。

---

## 界面预览

![Pilot Browser 侧边栏与实时虚拟鼠标 HUD](assets/screenshot-1-sidebar-hud.png)

| 17 个 AI 工具与增量快照提速 | 多 Profile、单标签休眠与设置面板 |
| :---: | :---: |
| ![17 个 AI 工具与增量快照提速](assets/screenshot-2-ai-tools.png) | ![多 Profile、单标签休眠与设置面板](assets/screenshot-3-settings-profiles.png) |

---

## 核心特性

- **任意网页无限制打开**：基于真实 Chromium 内核（CDP Screencast 实时串流 + Canvas 交互画布），彻底摆脱内置 `<iframe>` 受 `X-Frame-Options` / `CSP frame-ancestors` 拦截的限制，GitHub、Google、Bilibili、知乎及各类本地站点均可流畅嵌入右侧边栏。
- **独立虚拟鼠标，零焦点抢占**：AI 在后台独立的 `BrowserContext` 中通过虚拟指针完成移动、悬停、点击、输入和滚动，完全不占用宿主机物理鼠标与键盘焦点；前端以 **60fps 三次贝塞尔曲线**呈现虚拟指针、目标元素聚焦框与点击波纹涟漪。
- **Antigravity 风格实时交互状态 HUD**：`AgentStatusTracker` 深度接入 DSH Agent 生命周期事件流，在视口上实时呈现**“正在深度思考…”、“正在观察页面结构…”、“正在点击 [按钮]…”、“等待您接管操作…”**等流光呼吸边框、磨砂玻璃状态胶囊与可折叠迷你动作轨迹。
- **一键人机无缝接管（Human-in-the-loop）**：遇到登录鉴权、验证码（CAPTCHA，自动探测 Cloudflare / reCAPTCHA / hCaptcha / 极验 / 腾讯防水墙 / 阿里云滑块 / 易盾等）或原生 JS 弹窗时主动呼唤用户；AI 运行时用户点击/滚轮即自动无缝接管，完成后点击“交回 AI 继续”自动续接任务。
- **持久化多 Profile 与单标签休眠**：支持共享（可命名多 Profile 快速切换）/ 按对话隔离 / 无痕临时三种模式，支持按域名清理 Cookie；后台闲置标签页独立休眠释放内存并在切回时自动恢复；支持可选浏览器启动预热与轻量广告/埋点拦截。
- **高画质自适应推流与日常交互体验**：物理像素自适应推流 + 动态 JPEG / 停稳高清 WebP + 切页首帧零闪烁缓存；侧边栏内置页面缩放（`Ctrl+滚轮` / `Ctrl±/0`）、报错角标诊断气泡（一键发给 AI）、下载管理气泡、本地文件拖拽上传及常用快捷键（`Ctrl+L` / `Ctrl+R` / `Ctrl+T` / `Ctrl+W` / `Ctrl+Shift+P`）。
- **Agent 极致提速与省 Token**：支持 `diff`/`viewport` 增量快照、SPA 智能稳态等待、直接文本/角色定位与同快照 Ref 自愈、曲线绘制、失败接口响应体抓包及默认轻量 JPEG 截图（并自动轮转清理旧截图）。
- **极简产物体积与 CI**：esbuild 压缩后 Host + Client 总产物体积约 275KB；附带 GitHub Actions CI 自动执行 `typecheck`、`build` 与单元测试。
- **DSH 原生安全鉴权**：全部 HTTP / WebSocket 路由声明 `auth: 'required'`，兼容 DSH 0.3.x `peer` 校验与 0.2.x `connection` 信任检查，拒绝未授权跨站访问。
- **零门槛内核探测与安装**：依赖轻量的 `playwright-core`，启动时自动探测本机 Chrome / Edge / Chromium；未检测到时支持侧边栏一键下载 Chromium 并实时显示进度条。

---

## 版本兼容性

| 运行环境 | 兼容要求 | 说明 |
|---|---|---|
| **`@deepseek-ai/dsh`** | **`>=0.3.0-rc.1`** | 已对照最新 **`0.3.0-rc.4`** 核验对齐 |
| **Node.js** | **`>=22`** | 原生 ESM 与现代运行时支持 |
| **DSH Profile** | **`web` / `desktop`** | Web 与 Desktop 桌面端行为一致 |

---

## 快速安装

### 通过 npm 官方源安装

```bash
# Web 模式
dsh plugin --profile web add dsh-pilot-browser

# Desktop 桌面端模式
dsh plugin --profile desktop add dsh-pilot-browser
```

### 本地源码联调安装

```bash
git clone https://github.com/LeafRider058/dsh-pilot-browser.git
cd dsh-pilot-browser
npm install
npm run build
dsh plugin --profile web add "link:$(pwd)"
```

---

## AI 浏览器工具列表（17 个）

| 工具名 | 能力说明 |
|---|---|
| `pilot_browser_open` | 在右侧边栏打开指定 URL 并自动唤起/聚焦标签页（内置验证码探测） |
| `pilot_browser_snapshot` | 基于 CDP `AXTree` + Shadow DOM / OOPIF 零污染提取 `[eN]` 元素（带 `snapshotRev`） |
| `pilot_browser_read` | 提取干净正文 Markdown，支持中英文 BM25 `query` 筛选与 `acrossTabs` 跨页检索 |
| `pilot_browser_click` | 按 `[ref]` 或坐标使用独立虚拟鼠标点击并返回 `observed` 变更摘要 |
| `pilot_browser_type` | 向目标元素或当前焦点输入文本（支持中文、清空重填与回车提交） |
| `pilot_browser_hover` | 移动虚拟鼠标悬停至指定元素 |
| `pilot_browser_scroll` | 滚动页面或指定 `[ref]` 局部容器并返回当前滚动位置 |
| `pilot_browser_press` | 发送键盘按键或组合快捷键（如 `Enter`、`Escape`、`Control+a`） |
| `pilot_browser_interact` | 高级交互：`select_option`、`drag`、`upload`、`download_list`、`download_url` |
| `pilot_browser_draw_curve` | 在画布/白板上绘制平滑曲线或多笔草图（`catmull_rom` / `quadratic` / `cubic` / `polyline`） |
| `pilot_browser_batch` | 单轮最多 12 步顺序动作链，遇弹窗/接管/验证码自动安全停手 |
| `pilot_browser_screenshot` | 视口/整页/元素裁剪截图（默认轻量 JPEG，可指定 PNG/质量），支持 `annotate: true` 叠加 `[eN]` 标注 |
| `pilot_browser_diagnostics` | 检查控制台报错/未捕获异常与失败/4xx/5xx 请求（支持 `includeResponseBodies` 抓取截断响应体） |
| `pilot_browser_tabs` | 列出、新建、切换或关闭当前会话的浏览器标签页 |
| `pilot_browser_wait` | 等待选择器可见、文本出现、URL 匹配或固定延时 |
| `pilot_browser_eval` | 在页面上下文中执行可序列化的 JavaScript 检查表达式 |
| `pilot_browser_request_human` | 暂停 AI 操作并呼唤用户在侧边栏中手动接管处理 |

---

## 可选环境变量

| 变量名 | 默认值 | 说明 |
|---|---|---|
| `DSH_PILOT_BROWSER_EXECUTABLE` | 未设置 | 指定自定义 Chrome/Edge/Chromium 可执行文件路径 |
| `DSH_PILOT_BROWSER_ALLOWED_ORIGINS` | 未设置 | 额外允许访问本地 HTTP/WS 路由的 Origin（逗号分隔） |
| `DSH_PILOT_BROWSER_CLAIM_SLOT` | `0` | 设为 `1` 时向 `ctx.browserUse` 注册独占槽位 |

---

## 本地开发与验证

```bash
npm install
npm run typecheck      # TypeScript 严格类型检查
npm run build          # 构建 Host (lib/index.js) 与 Client (lib/client.js)
npm test               # 协议、URL 校验、浏览器探测、安装器与工具注册单测
npm run smoke:browser  # 启动真实 Chrome/Edge 验证 CDP 画面串流、鼠标点击、中文输入与前进/后退
npm run smoke:ai       # 启动真实 Chrome 验证 17 个 AI 工具、增量快照、SPA 稳态、虚拟鼠标与状态 HUD
npm run smoke:hud      # 验证 AgentStatusTracker、深度思考状态、动作轨迹与人机接管/交回闭环
```

---

## 相关文档

- [架构设计文档 (`docs/DESIGN_PLAN.md`)](docs/DESIGN_PLAN.md)
- [npm 发布指南 (`docs/PUBLISHING.md`)](docs/PUBLISHING.md)
- [更新日志 (`CHANGELOG.md`)](CHANGELOG.md)
