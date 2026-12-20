# Changelog

All notable changes to `dsh-pilot-browser` will be documented in this file.

## [0.4.0] - 2026-12-20

### Added
- **完整日常浏览器体验**：
  - 自定义右键菜单（复制选中文本、新标签页打开链接、复制链接/图片地址、前进/后退/刷新、拾取元素/截图发给 AI）。
  - 反向剪贴板同步（`Ctrl+C` / `Cmd+C` 将页面选中文字复制到宿主机剪贴板）。
  - 零 DOM 污染页内查找条（`Ctrl+F` / `Cmd+F`，基于原生 `CSS.highlights` API 高亮与上下循环跳转）。
  - 持久化书签与浏览历史管理（工具栏星标一键收藏 + 书签/历史双标签检索面板，原子落盘至 `${DSH_HOME}/pilot-browser/`）。
  - 四档设备视口预设（`桌面 1366` / `1:1` / `手机 390×844` / `平板 820×1180`）。
- **WebP 高清串流编码**：默认采用 WebP 编码推送帧（同等体积下小字更清晰），遇到不支持环境自动优雅回退 JPEG；设置页支持切换 `webp` / `jpeg`。
- **可选有头窗口模式与外部 CDP 附着**：设置页支持关闭无头模式以显示独立桌面浏览器窗口，或填写本机回环 CDP 地址（经 SSRF 校验）直接附着已登录的 Chrome/Edge（断开时绝不关闭用户浏览器）。
- **工程健壮性与运维**：
  - 空闲超时自动休眠（默认 15 分钟，下次访问自动唤醒并恢复原页面）与崩溃后自动恢复最后访问 URL。
  - Linux root / Docker 容器自动追加 `--no-sandbox` 与 `--disable-setuid-sandbox`。
  - 设置页新增「环境体检（Doctor）」面板（诊断 Node、平台、内核、Profile 可写性、连接模式与休眠标签数）。
  - **子代理（Subagent）侧栏继承**：自动沿父子会话链将子代理的浏览器操作呈递至当前主对话右侧边栏。

## [0.3.0] - 2026-12-20

### Added
- **零 DOM 污染 CDP `AXTree` + Shadow DOM / OOPIF 混合快照**：彻底移除 `data-dpb-ref` 属性注入；支持穿透 open Shadow DOM 与同源/跨域 iframe；引入 `snapshotRev` 严格失效校验与 `[offscreen]` 标记；`click` / `type` / `press` / `select_option` / `drag` 动作自动返回精简 `observed` 变更摘要。
- **省 Token 正文阅读器（`pilot_browser_read`）**：提取页面正文 Markdown 并支持中英文双语 BM25 `query` 相关性筛选及 `acrossTabs` 跨标签页检索，长页面实测大幅节省上下文 Token。
- **完整生产力工具面（16 个工具）**：新增 `pilot_browser_read`、`pilot_browser_screenshot`（含可选 `[eN]` SoM 编号标注框）、`pilot_browser_interact`（`select_option`、`drag`、`upload`、`download_list`、`download_url`）、`pilot_browser_batch`（单轮最多 12 步顺序编排，遇弹窗/验证码/接管立即停手）与 `pilot_browser_diagnostics`（控制台错误与 4xx/5xx/fetch/XHR 网络诊断）。
- **浏览器 → 对话双向协同**：工具栏新增「⌖ 拾取元素 / 批注到对话」（穿透 Shadow DOM 高亮 + 选择器/样式/裁剪截图）与「📷 截图发送到对话」，自动插入 DSH 对话输入框（无挂载输入框时自动回退剪贴板）。
- **内置 Agent Skill 与渐进式工具解锁**：随包提供 `skills/dsh-pilot-browser/SKILL.md` 并向 `ctx.skills` 注册；设置页新增「按需解锁浏览器工具（渐进式加载）」开关，默认仅常驻 2 个入口工具按需解锁全部 16 个。

## [0.2.0] - 2026-12-20

### Security
- **接入 DSH 官方路由与 WebSocket 鉴权**：全部 HTTP API（`status`、`settings`、`cookies`、`install-browser`）与 WebSocket 升级路由由 `auth: 'anonymous'` 收紧为 `auth: 'required'`，通过 `checkRouteAccess` 兼容 DSH 0.3.x `peer` 认证与 0.2.x `connection.requestRejection` / `admit` 校验，缺失认证时 fail-closed 返回 `403`。
- **校验自定义浏览器路径**：`PUT /api/dsh-pilot-browser/settings` 写入 `executablePath` 前执行路径合法性与文件存在性校验，防止通过配置接口注入非法路径。

### Added
- **持久化 Profile 与 Cookie 登录态管理**：支持 `shared`（共享持久化，默认）、`session`（按对话隔离持久化）与 `ephemeral`（无痕临时）三档模式；设置页新增「登录态与 Cookie 管理」卡片，支持按域名查看与清理 Cookie。
- **侧栏内多标签条（Tab Strip）**：支持查看会话全部标签页（含加载与 AI 操控态指示灯）、点击切换、`+` 新建与 `×` 关闭。
- **智能无缝接管（零人机打架）**：AI 活跃期间画布自动屏蔽被动 `mousemove` 防误触；用户真实点击或滚轮时瞬时触发 `takeover` 暂停 AI 并弹出轻提示。
- **原生 JS 对话框接管界面**：监听 `page.on('dialog')`，通过磨砂玻璃模态框呈递 `alert` / `confirm` / `prompt` / `beforeunload` 给用户确认或输入。
- **自动人机验证 / CAPTCHA 探测**：新增 `src/host/interstitial-detect.ts`，识别 Cloudflare Turnstile、reCAPTCHA、hCaptcha、极验、腾讯防水墙、阿里云滑块、易盾等挑战页，命中后自动暂停 AI、切换 `waiting_human` 并在工具结果中明确提示用户接管。
- **自动阻止视频未交互自动播放**：启动参数加入 `--autoplay-policy=document-user-activation-required`。

### Fixed
- **保留 `window.opener` 以修复 OAuth 弹窗登录**：`page.on('popup')` 改为将弹窗接管为受管新标签页并自动切换焦点，不再粗暴关闭弹窗。
- **消除状态接口版本号硬编码**：构建脚本 `build.mjs` 从 `package.json` 注入 `__DPB_VERSION__`。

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
