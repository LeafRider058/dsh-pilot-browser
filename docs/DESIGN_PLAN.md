# `dsh-pilot-browser` 插件设计计划书

> 目标平台：**DeepSeek Harness (`@deepseek-ai/dsh` >= 0.3.0-rc.1)**  
> 插件包名：`dsh-pilot-browser`（npm 官方源公开发布，MIT 开源协议）  
> 文档版本：v1.0（设计规划阶段）

---

## 1. 项目背景、目标与现有方案痛点对比

### 1.1 背景与核心诉求

在 **Antigravity** 中，内置侧边浏览器不仅是“展示网页的容器”，更是 AI Agent 与用户共享的**实时可视工作台**：
1. 任意网页都能直接打开并流畅交互；
2. AI 拥有独立的虚拟鼠标与操作通道，不会抢占用户本机的物理鼠标和键盘焦点；
3. 在执行过程中具备强烈的实时交互反馈——例如“正在深度思考…”、“正在分析页面元素…”、“正在点击登录按钮…”、“等待您接管操作…”等状态提示与动效反馈。

而 **DeepSeek Harness (`@deepseek-ai/dsh`)** 采用基于 `@deepseek-ai/cordis` 的“一切皆插件”双半身架构（Host 服务端 + Client 前端 UI），这为我们以独立第三方 npm 插件的形式完整复刻并优化这一体验提供了原生扩展基础。

### 1.2 现有方案痛点对比

| 维度 | DSH 内置 `@deepseek-ai/dsh-client-ui-sidebar-browser` | DSH 实验性 `browser-use-*`（Playwright/DevTools MCP） | 本项目 `dsh-pilot-browser` |
|---|---|---|---|
| **任意网页打开能力** | Web 模式使用沙箱 `<iframe>`，主流网站（GitHub、Google、知乎、Bilibili 等）因 `X-Frame-Options` / `CSP frame-ancestors` 被直接拦截 | 真实 Chromium，可打开任意网页 | **真实 Chromium 内核 + CDP 实时串流**，彻底无视 `iframe` 跨域限制 |
| **侧边栏嵌入式体验** | 嵌入式右侧边栏标签页 | **外部独立弹窗**，与 DSH 对话区割裂 | **原生接入 `ui-sidebar-right` 右侧边栏**，支持多标签页、自适应缩放 |
| **独立虚拟鼠标与物理焦点** | 无 AI 自动化能力 | 虽不抢物理鼠标，但用户在窗口内看不到虚拟指针与操作意图 | **60fps 独立虚拟光标 + 目标元素高亮框 + 点击涟漪**，零物理焦点抢占 |
| **Antigravity 交互状态感** | 无 | 仅在对话流中以文本卡片展示工具调用 | **实时交互 HUD**：流光呼吸边框 + 状态胶囊（正在深度思考 / 观察 / 点击 / 输入 / 等待接管） |
| **人机无缝接管** | 仅手动浏览 | 需切换系统窗口手动点按，状态同步弱 | **画布内直接点击/键入接管**，完成后一键交回 AI |
| **普通用户安装门槛** | 内置 | 需配置实验性 MCP 与独立浏览器环境 | **`dsh plugin add dsh-pilot-browser` 一条命令**，自动探测本机 Chrome/Edge |

---

## 2. 核心用户体验与交互规格（对标 Antigravity）

### 2.1 侧边栏任意网页渲染与多标签管理
- **真实内核渲染**：由 Host 端 `playwright-core` 驱动无头/离屏 Chromium，通过 CDP `Page.startScreencast` 将页面画面实时推送至右侧边栏 Canvas。
- **自适应视口（Responsive Viewport）**：Client 端通过 `ResizeObserver` 监听侧边栏容器宽高与 DPR（`devicePixelRatio`），动态通知 Host 调整 Chromium 视口大小，确保拖拽边栏宽度时网页自适应重排，清晰不模糊。
- **完整浏览器控件**：顶部工具栏提供后退、前进、刷新/停止、HTTPS 安全指示与地址栏输入框、多标签页切换、人机接管模式切换开关，以及“折叠动作轨迹”按钮。
- **双端一致**：同时兼容 DSH Web Profile 与 Desktop Profile，均通过同一套右侧边栏插件机制渲染，行为一致。

### 2.2 独立虚拟鼠标与拟真操作动效
- **零宿主焦点抢占**：所有 AI 点击、输入、悬停、滚动均通过 CDP `Input.dispatchMouseEvent` / `Input.dispatchKeyEvent` 在独立的 `BrowserContext` 中完成，用户可以在主聊天区或本机其他软件中继续打字或移动物理鼠标。
- **60fps 拟真光标层（Canvas Overlay）**：
  - 虚拟鼠标指针：带微弱投影与品牌色描边的矢量指针图标。
  - **贝塞尔曲线平滑插值**：收到目标坐标 `(x, y)` 后，前端在 `requestAnimationFrame` 中以 180ms–320ms 的三次贝塞尔曲线平滑滑行至目标位置，而非瞬移。
  - **目标元素聚焦发光框**：在悬停或点击前，高亮显示目标 DOM 元素的 `boundingBox` 矩形框及简短语义标签（如 `button "Sign in"`）。
  - **点击波纹涟漪（Ripple）**：触发点击瞬间在光标尖端扩散环形波纹，区分左键点击、右键菜单与双击。
  - **输入与滚动反馈**：输入文本时在光标旁显示轻量化键盘输入气泡（如 `⌨ 正在输入...`）；滚动时显示方向微动指示。

### 2.3 实时交互状态机与视觉 HUD
插件在 Host 端订阅 DSH Agent 的实时事件流（`agent/assistant-stream`、`tools/pre-execute`、`tools/post-execute`、`tools/result`、`session/event`、`agent/turn-stopping`），将抽象的模型活动映射为直观的视觉反馈：

| 状态枚举 (`AgentBrowserPhase`) | 触发条件 | 顶部/底部磨砂玻璃胶囊文案示例 | 视觉边框与光效 |
|---|---|---|---|
| `idle` | 会话空闲，仅用户手动浏览 | `就绪 · 手动浏览模式` | 静态细边框 |
| `thinking` | 模型正在输出推理/思考流（`reasoning` / `assistant-stream`）且当前会话绑定了浏览器 | `正在深度思考…` | 柔和冷色调流光呼吸边框（微弱脉冲） |
| `observing` | 正在执行 `pilot_browser_snapshot` 或读取页面结构 | `正在观察页面结构…` | 扫描光效 + 呼吸边框 |
| `navigating` | 正在执行 `pilot_browser_open` / 后退 / 刷新 | `正在打开 github.com…` | 顶部细进度条 + 脉冲边框 |
| `acting` | 正在执行 `click` / `type` / `scroll` / `press` | `正在点击「提交」按钮…` / `正在输入搜索词…` | 虚拟光标移动 + 元素框高亮 + 暖色交互光晕 |
| `waiting_human` | AI 调用 `pilot_browser_request_human` 或检测到需要人工接管 | `等待您接管操作（完成后点击继续）` | 琥珀色提示边框 + 显著“交回 AI”按钮 |
| `paused_by_user` | 用户主动点击“接管控制” | `已由您接管 · AI 已暂停` | 蓝色接管边框，允许自由鼠标/键盘透传 |

- **可折叠迷你动作轨迹（Mini Action Log）**：在浏览器底部边缘提供可展开的紧凑条带，按时间线记录本轮最近 5 条动作（如 `1. 打开页面 → 2. 观察元素 → 3. 点击登录`），点击可定位提示。

### 2.4 人机无缝接管（Human-in-the-loop）
- **双向控制权切换**：
  - **AI 控制态**：画布屏蔽用户物理鼠标直接误触（或提示“点击接管后可操作”），确保自动化流程不被意外打断；用户随时可点击工具栏“接管”按钮抢占控制权。
  - **用户接管态**：用户在 Canvas 上的鼠标移动、点击、滚轮、键盘按键及输入法合成事件（IME `compositionend`）实时通过 WebSocket 透传至 Host CDP，直接操作当前网页。
- **典型接管场景**：账号登录（OAuth/2FA）、图形验证码（CAPTCHA）、敏感支付或确认提交。操作完成后，用户点击**“交回 AI 继续”**，插件自动通过 DSH 会话机制向 Agent 发送继续信号（`followup` / 工具返回结果）。

---

## 3. 系统总体架构（DSH Cordis 双半身插件设计）

### 3.1 架构总览图

```mermaid
flowchart LR
  subgraph DSH_Core["DSH Core & Agent Loop"]
    Agent["Agent Loop / LLM"]
    Events["Cordis Events (stream / tools / session)"]
    ToolsReg["ctx.tools Registry"]
  end

  subgraph Host_Plugin["Host Half (Node.js / @deepseek-ai/cordis)"]
    Status["AgentStatusTracker"]
    Tools["Pilot Browser Tools (11 Tools)"]
    SessionMgr["BrowserSessionManager (per sessionId)"]
    StreamSvc["ScreencastService (CDP Screencast)"]
    InputBridge["InputBridge (AI Virtual + Human Passthrough)"]
    WSServer["ctx.webServer (/pilot-browser/ws + /api)"]
    Chromium["playwright-core -> Chromium BrowserContext"]
  end

  subgraph Client_Plugin["Client Half (React / ui-sidebar-right)"]
    TabReg["ctx.sidebarRightTabs & slots"]
    Canvas["Viewport Canvas (JPEG/WebP Frame Renderer)"]
    Overlay["Virtual Cursor + BBox + Glow Border + HUD"]
    Toolbar["Address Bar + Tabs + Takeover Controls"]
  end

  Agent --> Events
  Events --> Status
  Agent <--> ToolsReg
  ToolsReg <--> Tools
  Tools --> SessionMgr
  SessionMgr --> Chromium
  Chromium <--> StreamSvc
  Chromium <--> InputBridge
  Status --> WSServer
  StreamSvc --> WSServer
  Tools --> InputBridge
  WSServer <-->|"WebSocket (Binary Frame + JSON Control/HUD)"| Canvas
  WSServer <-->|"WebSocket"| Overlay
  TabReg --> Toolbar
  Toolbar <-->|"Human Input / Navigation"| WSServer
```

### 3.2 核心交互时序图

```mermaid
sequenceDiagram
  participant U as 用户
  participant C as Client 侧边栏画布
  participant W as Host WS & StatusTracker
  participant A as DSH Agent
  participant B as Chromium (CDP)

  U->>A: 发送任务："帮我在 GitHub 搜索 dsh-pilot-browser"
  A-->>W: agent/assistant-stream (reasoning)
  W-->>C: HUD 状态切换: "正在深度思考…" (流光呼吸边框)
  A->>W: 调用工具 pilot_browser_open(url)
  W-->>C: 自动唤起右侧边栏 Browser Tab + 状态: "正在打开…"
  W->>B: page.goto(url) & startScreencast()
  B-->>C: 持续推送实时画面帧
  A->>W: 调用工具 pilot_browser_snapshot()
  W-->>C: 状态: "正在观察页面结构…"
  W->>B: 提取 ARIA 树 + 可交互元素 Ref 与 BoundingBox
  B-->>A: 返回紧凑文本快照 (含 [ref=e12] 搜索框坐标)
  A->>W: 调用工具 pilot_browser_click(ref="e12")
  W-->>C: 推送目标坐标 + 状态: "正在点击搜索框…"
  C->>C: 虚拟鼠标贝塞尔滑行 -> 元素高亮框 -> 点击涟漪
  W->>B: CDP dispatchMouseEvent
  B-->>C: 画面实时更新
```

### 3.3 Host 端模块拆解（`src/host/`）
1. **`BrowserSessionManager`（按 `sessionId` 隔离）**：
   - 每个 DSH `sessionId` 拥有独立的 `BrowserContext`（隔离 Cookie/Storage/缓存），支持多标签页 `Page` 管理。
   - 监听 DSH Session 销毁/释放事件，自动关闭对应 `BrowserContext` 并回收内存；支持崩溃自动重建与空闲超时休眠。
2. **`ScreencastService`**：
   - 基于 CDP `CDPSession` 调用 `Page.startScreencast`（默认 JPEG 质量 75–85，支持动态调节）。
   - 发送二进制帧头（包含 `tabId`、`seq`、`width`、`height`）+ 图像负载，客户端按需回复 `ack` 实现背压控制（Backpressure），避免弱网或高刷场景下帧堆积导致延迟。
3. **`InputBridge`**：
   - 维护“AI 控制”与“用户接管”互斥锁：用户接管期间，AI 工具调用会安全等待或返回 `paused_by_user` 提示，避免人机打架。
   - 统一封装鼠标移动、点击、滚轮、键盘按键与文本输入（支持中文 IME 直接通过 `Input.insertText` 注入）。
4. **`AgentTools`（面向模型的精简工具集）**：
   - 采用 **ARIA 无障碍树 + Ref 编号（`[e1]`, `[e2]`）+ BoundingBox 坐标** 的混合定位方案：相比纯截图，Token 消耗降低 80%+ 且定位精准；必要时仍支持附带视口截图供多模态模型确认。
   - 核心工具清单：
     - `pilot_browser_open`：打开 URL 并自动唤起/聚焦 DSH 右侧边栏标签页。
     - `pilot_browser_snapshot`：获取当前页面精简无障碍树、交互元素 `ref` 列表、URL 与标题。
     - `pilot_browser_click`：按 `ref` 或 `(x, y)` 点击，并向前端广播虚拟光标轨迹与元素高亮框。
     - `pilot_browser_type`：向目标元素输入文本（支持清空重填与回车提交）。
     - `pilot_browser_hover` / `pilot_browser_scroll` / `pilot_browser_press`：悬停、滚动、快捷键操作。
     - `pilot_browser_tabs`：新建、切换、关闭或列出标签页。
     - `pilot_browser_wait`：等待特定选择器、文本或网络空闲。
     - `pilot_browser_eval`：受控执行只读或调试 JS 表达式（受权限策略约束）。
     - `pilot_browser_request_human`：当遇到登录、验证码或敏感确认时挂起并呼唤用户接管。
5. **`AgentStatusTracker`**：
   - 通过 `ctx.on(...)` 监听 DSH `agent/assistant-stream`、`tools/pre-execute`、`tools/post-execute`、`tools/result`、`session/event`，实时生成结构化 `BrowserHudState` 并通过 WebSocket 广播给 Client。
6. **`WebServer` 路由与 WS 挂载**：
   - 使用 `@deepseek-ai/dsh-host-webserver` 提供的 `ctx.webServer` 注册具名路由：
     - `GET /api/dsh-pilot-browser/status`（运行时状态、浏览器探测结果、安装指引）
     - `POST /api/dsh-pilot-browser/install-browser`（按需触发 `playwright-core` 浏览器下载）
     - `WS /pilot-browser/ws`（双向信令 + Screencast 二进制帧流）

### 3.4 Client 端模块拆解（`src/client/`）
1. **DSH 右侧边栏原生集成**：
   - 在 `dsh.client` 中声明依赖 `@deepseek-ai/dsh-client-ui-slots`、`@deepseek-ai/dsh-client-ui-sidebar-right`、`@deepseek-ai/dsh-client-ui-session`。
   - 注册 `ctx.sidebarRightTabs.register({ id: 'dsh-pilot-browser', kind: 'pilot-browser', multiple: true, ... })` 及对应 slot：
     - `sidebar.right.pane.tab`：渲染 `PilotBrowserBody`
     - `sidebar.right.pane.tab.title`：渲染 `PilotBrowserTitle`（含加载微动画与状态小圆点）
   - 当 Host 收到 `pilot_browser_open` 时，通过 WS 信令通知 Client 自动调用 `ctx.sidebarRight.openTabFromTarget('pilot-browser', ...)` 展开并聚焦边栏。
2. **渲染与叠加层（`PilotBrowserViewport`）**：
   - **底层 Canvas**：高效绘制来自 WS 的图像帧，处理高分屏 DPR 缩放。
   - **交互叠加层**：
     - `VirtualCursorLayer`：平滑插值渲染 AI 虚拟鼠标、点击涟漪、输入态气泡。
     - `ElementHighlightLayer`：绘制当前 AI 瞄准元素的半透明发光边框与角标。
     - `AmbientGlowBorder`：包裹整个浏览器视口边缘的 CSS 流光呼吸边框，随 `AgentBrowserPhase` 平滑过渡颜色与动画速度。
     - `StatusHudPill`：顶部或底部悬浮磨砂玻璃胶囊，实时显示当前状态文案（如“正在深度思考…”、“正在点击登录…”）与“接管 / 交回 AI”快捷按钮。

---

## 4. 浏览器内核零门槛策略与性能/安全设计

### 4.1 浏览器内核零门槛策略（面向普通 npm 用户）
- **核心依赖选用 `playwright-core`**：绝不在 `dependencies` 中引入完整版 `playwright`（避免 `npm install` 时强制拉取 300MB+ 浏览器二进制导致国内/弱网用户安装超时或失败）。
- **智能多级探测**：Host 启动时按优先级探测本机已有浏览器：
  1. 用户配置自定义路径（`DSH_PILOT_BROWSER_EXECUTABLE`）
  2. 系统已安装的 **Google Chrome**（Stable / Canary）
  3. 系统已安装的 **Microsoft Edge**（Windows 几乎 100% 预装）
  4. 本机已有 Playwright Chromium 缓存
- **兜底一键安装**：若以上均未找到，侧边栏自动展示友好的引导卡片，提供**“一键下载 Chromium 内核”**按钮，调用 Host API 下载并实时回传进度百分比。

### 4.2 安全边界设计
- **传输层安全**：复用 `@deepseek-ai/dsh-host-webserver` 的回环绑定（`127.0.0.1`）、Origin 校验与认证准入机制，不额外裸露公网端口。
- **环境隔离**：每个 Session 使用独立临时 `BrowserContext`（或用户显式开启的持久化 Profile），与用户日常主力浏览器的密码、历史记录物理隔离。
- **高风险操作防护**：对 `pilot_browser_eval` 及敏感域/表单提交动作，兼容 DSH `tools/pre-execute` 权限审批机制。
- **合规红线（不绕过验证码与支付）**：严禁任何形式的 CAPTCHA 自动化破解或支付绕过；检测到验证码或支付页面时，强制触发 `waiting_human` 状态交由用户本人操作。

### 4.3 性能优化策略
- **动态帧率与空闲降频**：无画面变化或页面处于后台标签页时自动暂停/降低 Screencast 帧率（降至 1–2 fps 或挂起），AI 操作或用户交互时瞬时恢复 30–60 fps。
- **自适应分辨率**：按侧边栏实际像素宽度裁剪截图尺寸（通常宽度 480px–900px），单帧 JPEG 体积控制在 30KB–80KB，保证本地 WebSocket 延迟 < 30ms。
- **零泄露生命周期**：全部 Cordis 注册通过 `ctx.effect()` 管理，插件卸载或热重载时自动关闭所有 `CDPSession`、WS 连接与浏览器进程。

---

## 5. 插件包结构与配置规范

### 5.1 仓库目录规划

```text
dsh-pilot-browser/
├── .github/
│   └── workflows/
│       ├── ci.yml                # PR / Push 类型检查、构建、单测与打包校验
│       └── release.yml           # Tag 发布至 npm 官方源 (含 Provenance)
├── docs/
│   └── DESIGN_PLAN.md            # 本设计计划书
├── src/
│   ├── shared/                   # Host 与 Client 共享的协议类型与状态枚举
│   ├── host/                     # Node.js Host 半身（Cordis 服务、Tools、CDP、WS）
│   └── client/                   # React Client 半身（右侧边栏 Tab、Canvas、虚拟光标与 HUD）
├── tests/                        # 协议单测、Mock 冒烟测试与打包校验
├── cordis.patch.yml              # DSH bundle 自动挂载配置
├── package.json                  # DSH 插件清单与双出口 exports 声明
├── tsconfig.json
├── build.mjs                     # esbuild / tsdown 双端构建脚本
├── LICENSE
└── README.md
```

### 5.2 `package.json` 与 `cordis.patch.yml` 关键规范

`cordis.patch.yml`：
```yaml
- insert:
    - id: pilot-browser
      name: 'dsh-pilot-browser'
```

`package.json` 核心字段：
```json
{
  "name": "dsh-pilot-browser",
  "version": "0.1.0",
  "type": "module",
  "main": "lib/index.js",
  "exports": {
    ".": {
      "types": "./lib/index.d.ts",
      "default": "./lib/index.js"
    },
    "./client": {
      "types": "./lib/client.d.ts",
      "default": "./lib/client.js"
    },
    "./package.json": "./package.json"
  },
  "dsh": {
    "bundle": {
      "patch": "./cordis.patch.yml"
    },
    "client": {
      "platform": "web",
      "inject": [
        "@deepseek-ai/dsh-client-ui-slots",
        "@deepseek-ai/dsh-client-ui-sidebar-right",
        "@deepseek-ai/dsh-client-ui-session"
      ]
    }
  },
  "engines": {
    "node": ">=22",
    "dsh": ">=0.3.0-rc.1"
  },
  "publishConfig": {
    "access": "public"
  }
}
```

---

## 6. 普通用户 npm 官方源分发与发布流程

### 6.1 包名核验结果
经 npm 官方源实时查询确认：
- 已被占用：`dsh-agent-browser`、`dsh-browser-studio`、`dsh-live-browser`、`dsh-browser-pilot`
- **当前可用**：`dsh-pilot-browser`（推荐，品牌中立、语义清晰）、`dsh-agy-browser`

### 6.2 普通用户标准安装流程
发布至 npm 官方源后，普通用户只需一条命令即可完成安装并自动写入 DSH Profile 配置：

```bash
# Web GUI 模式
dsh plugin --profile web add dsh-pilot-browser

# Desktop 桌面端模式
dsh plugin --profile desktop add dsh-pilot-browser
```

此外，可同步在 GitHub Pages 发布符合 DSH 规范的静态插件索引 `index.json`，让开启了“自定义插件索引”的用户也能在 DSH **插件 → 发现** 页面直接图形化一键安装。

### 6.3 维护者 CI/CD 发版规范
1. **构建产物自包含**：`prepack` 脚本自动执行双端构建，将编译后的 `lib/index.js`（Host）与 `lib/client.js`（Client，内联 React UI 与样式）打入 npm tarball，确保用户无需在本地重新编译。
2. **真机冒烟验证**：发版前通过 `npm pack --dry-run` 检查打包体积与文件清单，并使用 `dsh plugin --profile web add link:<local-path>` 在本地 DSH 实测验证。
3. **GitHub Actions 自动发布**：推送 `v*.*.*` 标签后，CI 自动运行测试与构建，并通过 `npm publish --provenance --access public` 发布到 npm 官方源，附带供应链溯源签名（Provenance）。

---

## 7. 分阶段开发里程碑与验收标准

| 阶段 | 目标 | 核心交付物 | 验收标准 |
|---|---|---|---|
| **Phase 0（当前）** | 仓库初始化与架构定稿 | GitHub 仓库、`README.md`、`docs/DESIGN_PLAN.md` | 计划书评审通过 |
| **Phase 1** | 插件骨架与基础侧边栏串流 | 双半身构建脚手架、`BrowserSessionManager`、`ScreencastService`、Canvas 渲染、地址栏与人工鼠标透传 | `dsh plugin add link:` 成功挂载；侧边栏可打开 `github.com` / `bilibili.com` 并流畅手动点击/输入 |
| **Phase 2** | AI 工具集与独立虚拟鼠标 | 11 个 `pilot_browser_*` 工具、ARIA+Ref 快照、虚拟光标贝塞尔动效、元素聚焦框与点击涟漪 | AI 可独立完成“打开网页→搜索→点击结果”，期间不抢占本机物理鼠标 |
| **Phase 3** | Antigravity 交互状态 HUD 与人机接管 | `AgentStatusTracker`、流光呼吸边框、磨砂玻璃状态胶囊、迷你动作轨迹、“接管 / 交回 AI”闭环 | 对话思考时实时显示“正在深度思考…”，操作时显示对应动作，遇登录可无缝接管并交回 |
| **Phase 4** | 零门槛浏览器探测、测试与 npm 发布 | 本机 Chrome/Edge 自动探测 + 一键下载兜底、CI/CD 工作流、`0.1.0` 发布至 npm 官方源 | 普通用户执行 `dsh plugin --profile web add dsh-pilot-browser` 零报错安装可用 |

---

## 8. 潜在风险与应对策略

1. **DSH `0.3.0-rc.x` 内部 API 演进风险**：
   - *应对*：在 Host 与 Client 端均建立一层轻量 Adapter（`src/host/dsh-adapter.ts`、`src/client/dsh-adapter.ts`），隔离 `ctx.sidebarRightTabs`、`ctx.tools`、`ctx.webServer` 等外部接口，降低上游小版本升级时的维护成本。
2. **高分辨率下 WebSocket 画面延迟或内存升高**：
   - *应对*：严格实施按容器宽度缩放视口 + JPEG 动态质量 + `ack` 背压控制 + 空闲自动暂停 Screencast。
3. **与 DSH 内置 `browser-use` 独占槽位冲突**：
   - *应对*：默认直接注册 `pilot_browser_*` 独立工具集，不强制抢占 `ctx.browserUse` 独占槽位；仅在用户显式配置开启时才挂载 `ctx.browserUse`，避免与其他官方/实验插件冲突。
4. **Electron Desktop 与 Web 双端差异**：
   - *应对*：Client 插件统一采用 Canvas + WebSocket 渲染方案，不强依赖 Electron 私有 `dshDesktop` 桥接，从而在 Web 与 Desktop Profile 下获得 100% 一致的交互体验与虚拟鼠标效果。
