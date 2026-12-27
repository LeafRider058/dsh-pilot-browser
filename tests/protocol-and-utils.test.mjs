import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, utimesSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

import {
  decodeScreencastFrame,
  encodeScreencastFrame,
  FRAME_FORMAT_JPEG,
} from '../src/shared/protocol.ts'
import { normalizeAddressInput, extractHostLabel, unwrapRedirectUrl, isRedirectTrampolineUrl, isBlockedTrackerOrAdUrl } from '../src/host/url-utils.ts'
import { computeFittedStageSize, computeRemoteViewport } from '../src/client/viewport-layout.ts'
import { detectLocalBrowser } from '../src/host/browser-detect.ts'
import { PILOT_TOOL_NAMES, registerPilotBrowserTools, resolveSessionId } from '../src/host/pilot-tools.ts'
import { rankParagraphsByQuery } from '../src/host/page-reader.ts'
import { loadPilotBrowserSkill, parseSkillFile } from '../src/host/skill-loader.ts'
import { formatDiagnosticsForChat, formatPickedElementForChat, formatScreenshotForChat } from '../src/client/composer-bridge.ts'
import { filterTabsByQuery } from '../src/client/tab-filter.ts'
import { dispatchKeyEvent, dispatchMouseEvent } from '../src/host/input-bridge.ts'
import { ScreencastController } from '../src/host/screencast-service.ts'
import { AgentStatusTracker } from '../src/host/agent-status-tracker.ts'
import { BrowserInstaller, parseInstallPercent } from '../src/host/browser-installer.ts'
import { checkLocalAccess, checkRouteAccess, validateCdpEndpoint, validateExecutablePath } from '../src/host/local-auth.ts'
import { buildChromiumLaunchArgs, BrowserSessionManager } from '../src/host/browser-session-manager.ts'
import { TabDiagnosticsCollector } from '../src/host/diagnostics-collector.ts'
import { BookmarksHistoryStore } from '../src/host/bookmarks-history-store.ts'
import { classifyInterstitialSignals } from '../src/host/interstitial-detect.ts'
import { SettingsStore } from '../src/host/settings-store.ts'
import { abortReasonOf, raceWithDialogOrTimeout, raceWithSignal, raceWithTimeoutAndSignal } from '../src/host/abort-utils.ts'
import { sampleCurvePoints, transformStrokePoints } from '../src/host/curve-math.ts'
import { buildSnapshotDiff } from '../src/host/dom-snapshot.ts'
import { pruneOldScreenshots } from '../src/host/element-inspector.ts'
import { resolveHttpUrl, resolveWsUrl } from '../src/client/transport-url.ts'
import { apply as applyHost } from '../lib/index.js'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'

const here = dirname(fileURLToPath(import.meta.url))
const root = dirname(here)

test('normalizeAddressInput handles URLs, bare domains, localhost, search, and blocked schemes', () => {
  assert.deepEqual(normalizeAddressInput('https://github.com/deepseek-ai'), {
    ok: true,
    url: 'https://github.com/deepseek-ai',
  })
  assert.deepEqual(normalizeAddressInput('github.com'), {
    ok: true,
    url: 'https://github.com/',
  })
  assert.deepEqual(normalizeAddressInput('localhost:3000/app'), {
    ok: true,
    url: 'http://localhost:3000/app',
  })
  const search = normalizeAddressInput('deepseek harness plugin')
  assert.equal(search.ok, true)
  if (search.ok) {
    assert.match(search.url, /^https:\/\/www\.bing\.com\/search\?q=/)
  }

  for (const bad of ['file:///etc/passwd', 'javascript:alert(1)', 'chrome://settings', 'data:text/html,hi']) {
    const res = normalizeAddressInput(bad)
    assert.equal(res.ok, false, `expected ${bad} to be rejected`)
  }
})

test('extractHostLabel returns hostname or fallback', () => {
  assert.equal(extractHostLabel('https://github.com/LeafRider058'), 'github.com')
  assert.equal(extractHostLabel(''), 'Pilot Browser')
})

test('screencast binary frame encode/decode round-trip', () => {
  const payload = new Uint8Array([0xff, 0xd8, 0x01, 0x02, 0xff, 0xd9])
  const encoded = encodeScreencastFrame(FRAME_FORMAT_JPEG, 42, 800, 600, payload)
  const decoded = decodeScreencastFrame(encoded)
  assert.ok(decoded)
  assert.equal(decoded.format, FRAME_FORMAT_JPEG)
  assert.equal(decoded.seq, 42)
  assert.equal(decoded.width, 800)
  assert.equal(decoded.height, 600)
  assert.deepEqual(Array.from(decoded.payload), Array.from(payload))
})

test('detectLocalBrowser finds a local browser on this machine', () => {
  const result = detectLocalBrowser()
  assert.equal(result.found, true)
  assert.ok(result.executablePath && result.executablePath.length > 0)
})

test('built lib/client.js loads via __ModuleLoader__ and registers DSH sidebar seats', () => {
  const clientCode = readFileSync(join(root, 'lib', 'client.js'), 'utf8')
  let loadedModule = null

  const mockWindow = {
    __ModuleLoader__: {
      load(entry) {
        loadedModule = entry
      },
    },
  }

  const sandbox = {
    window: mockWindow,
    globalThis: mockWindow,
    console,
    setTimeout,
    clearTimeout,
    URL,
  }

  vm.runInNewContext(clientCode, sandbox, { filename: 'lib/client.js' })
  assert.ok(loadedModule, 'expected __ModuleLoader__.load to be called')
  assert.equal(loadedModule.id, 'dsh-pilot-browser')

  const mockReact = {
    useState: (v) => [typeof v === 'function' ? v() : v, () => {}],
    useCallback: (fn) => fn,
    useEffect: () => {},
    useRef: (v) => ({ current: v }),
    useImperativeHandle: () => {},
    useSyncExternalStore: (_sub, snap) => snap(),
  }
  const mockJsx = {
    jsx: () => null,
    jsxs: () => null,
    Fragment: Symbol('Fragment'),
  }

  const exports = loadedModule.factory((id) => {
    if (id === 'react') return mockReact
    if (id === 'react/jsx-runtime') return mockJsx
    throw new Error(`Unexpected require: ${id}`)
  })

  assert.equal(exports.name, 'dsh-pilot-browser')
  assert.deepEqual(Array.from(exports.inject), ['slots', 'sidebarRight', 'sidebarRightTabs'])
  assert.equal(typeof exports.apply, 'function')

  const registeredTabs = []
  const registeredSlots = []
  const disposers = []

  const mockCtx = {
    sidebarRightTabs: {
      register(def) {
        registeredTabs.push(def)
        return () => { registeredTabs.pop() }
      },
    },
    slots: {
      inject(_name, factory) {
        return factory()
      },
      register(opts, comp) {
        registeredSlots.push({ opts, comp })
        return () => {}
      },
    },
    effect(fn) {
      const cleanup = fn()
      if (typeof cleanup === 'function') disposers.push(cleanup)
      return () => {}
    },
  }

  exports.apply(mockCtx)
  assert.equal(registeredTabs.length, 1)
  assert.equal(registeredTabs[0].id, 'dsh-pilot-browser')
  assert.equal(registeredTabs[0].kind, 'pilot-browser')
  assert.equal(typeof registeredTabs[0].guide?.[0]?.icon, 'function')
  assert.equal(registeredSlots.length, 4)
  assert.deepEqual(
    registeredSlots.map((s) => s.opts.name),
    ['sidebar.right.pane.tab', 'sidebar.right.pane.tab.title', 'settings.section', 'settings.section.icon'],
  )

  for (const dispose of disposers) dispose()
  assert.equal(registeredTabs.length, 0)
})

test('host apply registers all 17 pilot_browser_* tools and disposes cleanly', async () => {
  const registeredTools = new Map()
  const cleanups = []

  const mockHostCtx = {
    webServer: {
      register: () => () => {},
      registerUpgrade: () => () => {},
    },
    inject(_deps, cb) {
      cb(mockHostCtx)
      return () => {}
    },
    tools: {
      register(def) {
        registeredTools.set(def.name, def)
        return () => {
          registeredTools.delete(def.name)
        }
      },
    },
    effect(fn) {
      const cleanup = fn()
      if (typeof cleanup === 'function') cleanups.push(cleanup)
      return () => {}
    },
  }

  applyHost(mockHostCtx)
  assert.equal(registeredTools.size, 17)
  for (const toolName of PILOT_TOOL_NAMES) {
    const def = registeredTools.get(toolName)
    assert.ok(def, `missing tool ${toolName}`)
    assert.equal(typeof def.description, 'string')
    assert.equal(typeof def.execute, 'function')
    assert.equal(typeof def.output?.render, 'function')
  }

  for (const cleanup of cleanups.reverse()) {
    await cleanup()
  }
  assert.equal(registeredTools.size, 0)
})

test('registerPilotBrowserTools progressive mode registers 2 entry tools and unlocks all 17 on activate', async () => {
  const registry = new Map()
  const dispose = registerPilotBrowserTools(
    {
      register(def) {
        registry.set(def.name, def)
        return () => registry.delete(def.name)
      },
    },
    {},
    undefined,
    { progressive: true },
  )
  assert.equal(registry.size, 2)
  assert.ok(registry.has('pilot_browser_activate'))
  assert.ok(registry.has('pilot_browser_open'))

  const res = await registry.get('pilot_browser_activate').execute({}, {})
  assert.equal(res.unlocked, 17)
  assert.equal(registry.size, 18)
  dispose()
  assert.equal(registry.size, 0)
})

test('rankParagraphsByQuery ranks EN + CJK blocks via BM25 and saves tokens', () => {
  const blocks = [
    { kind: 'heading', text: '# 产品文档', heading: '产品文档' },
    { kind: 'paragraph', text: '这是一个很长的无关背景介绍段落，主要讨论历史沿革与团队文化。'.repeat(6), heading: '背景' },
    { kind: 'paragraph', text: '用户可以在设置页切换共享持久化 Profile 或按域名清除 Cookie 登录态。', heading: '登录态管理' },
    { kind: 'paragraph', text: 'Authentication uses OAuth 2.0 PKCE flow with rotating refresh tokens.', heading: 'Security' },
    { kind: 'paragraph', text: 'Another long unrelated paragraph about release notes and styling tokens. '.repeat(8), heading: 'Notes' },
  ]
  const zhRes = rankParagraphsByQuery(blocks, '清除 Cookie 登录态', 400)
  assert.ok(zhRes.matchedBlocks >= 1)
  assert.match(zhRes.markdown, /按域名清除 Cookie/)
  assert.ok(zhRes.savedPercent > 40, `expected >40% saved, got ${zhRes.savedPercent}%`)

  const enRes = rankParagraphsByQuery(blocks, 'OAuth PKCE tokens', 400)
  assert.match(enRes.markdown, /PKCE/)

  const missRes = rankParagraphsByQuery(blocks, 'zzzzNonExistentTerm', 400)
  assert.equal(missRes.matchedBlocks, 0)
  assert.match(missRes.markdown, /未在正文中找到/)
})

test('parseSkillFile and loadPilotBrowserSkill load bundled SKILL.md cleanly', () => {
  const parsed = parseSkillFile('---\nname: demo\ndescription: Demo skill\nwhenToUse: Always\n---\n# Body\nHello')
  assert.equal(parsed.name, 'demo')
  assert.equal(parsed.whenToUse, 'Always')
  assert.match(parsed.content, /Hello/)

  const skill = loadPilotBrowserSkill()
  assert.equal(skill.name, 'dsh-pilot-browser')
  assert.equal(skill.source, 'custom')
  assert.ok(skill.content.includes('pilot_browser_read'))
})

test('composer-bridge formats picked element and screenshot citations clearly', () => {
  const elText = formatPickedElementForChat(
    {
      selector: '#submit-btn',
      tag: 'button',
      role: 'button',
      text: 'Submit',
      htmlSnippet: '<button id="submit-btn">Submit</button>',
      styles: { fontSize: '14px', color: 'rgb(255,255,255)', backgroundColor: 'blue', display: 'block' },
      bbox: { x: 10, y: 20, width: 100, height: 40 },
      url: 'https://example.com',
      title: 'Example',
    },
    '改成圆角按钮',
    '/tmp/shot.png',
  )
  assert.match(elText, /\[PILOT-BROWSER ELEMENT\]/)
  assert.match(elText, /#submit-btn/)
  assert.match(elText, /改成圆角按钮/)
  assert.match(elText, /\/tmp\/shot\.png/)

  const shotText = formatScreenshotForChat({
    screenshotPath: '/tmp/page.png',
    url: 'https://example.com',
    title: 'Example',
    width: 1280,
    height: 720,
  })
  assert.match(shotText, /\[PILOT-BROWSER SCREENSHOT\]/)
  assert.match(shotText, /1280x720/)
})

test('filterTabsByQuery matches tab title and url case-insensitively', () => {
  const sample = [
    { tabId: 't1', title: 'GitHub', url: 'https://github.com/deepseek-ai', loading: false, active: true, aiBusy: false },
    { tabId: 't2', title: '必应搜索', url: 'https://www.bing.com/search?q=dsh', loading: false, active: false, aiBusy: false },
    { tabId: 't3', title: 'Docs', url: 'https://docs.example.org/guide', loading: false, active: false, aiBusy: false },
  ]
  assert.equal(filterTabsByQuery(sample, '').length, 3)
  assert.deepEqual(filterTabsByQuery(sample, 'GITHUB').map((t) => t.tabId), ['t1'])
  assert.deepEqual(filterTabsByQuery(sample, '必应').map((t) => t.tabId), ['t2'])
  assert.deepEqual(filterTabsByQuery(sample, 'example.org').map((t) => t.tabId), ['t3'])
  assert.equal(filterTabsByQuery(sample, 'no-such-tab').length, 0)
})

test('AgentStatusTracker translates agent lifecycle & thinking stream into HUD states', () => {
  const hudHistory = []
  const fakeTab = {
    sessionId: 's1',
    tabId: 't1',
    pausedByUser: false,
    cursorPos: { x: 100, y: 100 },
    resumeWaiters: new Set(),
    hud: { phase: 'idle', label: '就绪', controlMode: 'human' },
  }
  const fakeManager = {
    getSessionTabs: (sid) => (sid === 's1' ? [fakeTab] : []),
    setHud: (_tab, phase, label, controlMode, detail) => {
      fakeTab.hud = { phase, label, controlMode, ...(detail ? { detail } : {}) }
      hudHistory.push(fakeTab.hud)
    },
    emitCursor: () => {},
    closeSession: async () => {},
  }

  const listeners = new Map()
  const bus = {
    on(event, fn) {
      listeners.set(event, fn)
      return () => listeners.delete(event)
    },
  }

  const tracker = new AgentStatusTracker(fakeManager)
  const dispose = tracker.attach(bus)

  const agent = { id: 's1', session: { id: 's1' } }
  listeners.get('agent/created')({ agent })
  listeners.get('agent/status')({ agent, status: 'running' })
  assert.equal(fakeTab.hud.phase, 'thinking')
  assert.match(fakeTab.hud.label, /正在深度思考/)

  listeners.get('agent/assistant-stream')({
    agent,
    frame: { kind: 'chunk', chunk: { type: 'thinking_delta', thinking: '正在分析搜索输入框位置' } },
  })
  assert.equal(fakeTab.hud.phase, 'thinking')
  assert.match(fakeTab.hud.detail || '', /正在分析搜索输入框位置/)

  listeners.get('agent/status')({ agent, status: 'idle' })
  assert.equal(fakeTab.hud.phase, 'idle')

  dispose()
  assert.ok(hudHistory.length >= 3)
})

test('parseInstallPercent extracts progress percentage safely', () => {
  assert.equal(parseInstallPercent('Downloading Chromium 136.0... 42%'), 42)
  assert.equal(parseInstallPercent('100% completed'), 100)
  assert.equal(parseInstallPercent('no percent here'), null)
})

test('BrowserInstaller transitions cleanly through installing -> succeeded and failed', async () => {
  let detectedFound = false
  const updates = []
  const okInstaller = new BrowserInstaller({
    detector: () => ({
      found: detectedFound,
      executablePath: detectedFound ? '/usr/bin/chromium' : null,
      source: detectedFound ? 'playwright-cache' : 'none',
      installCommand: 'npx playwright-core install chromium',
    }),
    runner: async ({ onProgress }) => {
      onProgress(25, '25%')
      onProgress(80, '80%')
      detectedFound = true
    },
  })
  okInstaller.subscribe((s) => updates.push(s.status))
  const finalOk = await okInstaller.startInstall()
  assert.equal(finalOk.status, 'succeeded')
  assert.equal(finalOk.percent, 100)
  assert.ok(updates.includes('installing'))
  assert.equal(updates[updates.length - 1], 'succeeded')

  const failInstaller = new BrowserInstaller({
    detector: () => ({
      found: false,
      executablePath: null,
      source: 'none',
      installCommand: 'npx playwright-core install chromium',
    }),
    runner: async () => {
      throw new Error('network timeout')
    },
  })
  const finalFail = await failInstaller.startInstall()
  assert.equal(finalFail.status, 'failed')
  assert.match(finalFail.error || '', /network timeout/)
})

test('market/index.json is valid Format 1 and matches package.json version', () => {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  const idx = JSON.parse(readFileSync(join(root, 'market', 'index.json'), 'utf8'))
  assert.equal(idx.format, 1)
  assert.equal(idx.plugins[0].name, pkg.name)
  assert.equal(idx.plugins[0].versions[0].version, pkg.version)
  assert.equal(idx.plugins[0].versions[0].source.type, 'npm')
})

test('resolveWsUrl and resolveHttpUrl handle DSH Desktop dsh-app:// and Web origins', () => {
  const prevTransport = globalThis.__DSH_TRANSPORT__
  const prevDoc = globalThis.document
  try {
    globalThis.document = { baseURI: 'dsh-app://app/' }
    globalThis.__DSH_TRANSPORT__ = { streamBaseUrl: 'http://127.0.0.1:41234/' }
    assert.equal(resolveWsUrl('/pilot-browser/ws'), 'ws://127.0.0.1:41234/pilot-browser/ws')
    assert.equal(resolveHttpUrl('/api/dsh-pilot-browser/settings'), 'dsh-app://app/api/dsh-pilot-browser/settings')

    globalThis.__DSH_TRANSPORT__ = undefined
    globalThis.document = { baseURI: 'http://127.0.0.1:3000/' }
    assert.equal(resolveWsUrl('/pilot-browser/ws'), 'ws://127.0.0.1:3000/pilot-browser/ws')
    assert.equal(resolveHttpUrl('/api/dsh-pilot-browser/settings'), 'http://127.0.0.1:3000/api/dsh-pilot-browser/settings')
  } finally {
    globalThis.__DSH_TRANSPORT__ = prevTransport
    globalThis.document = prevDoc
  }
})

test('checkLocalAccess admits DSH Desktop dsh-app://app and rejects foreign origins', () => {
  const mkReq = (origin) => ({
    socket: { remoteAddress: '127.0.0.1' },
    headers: origin === undefined ? {} : { origin },
  })
  assert.equal(checkLocalAccess(mkReq(undefined)).ok, true)
  assert.equal(checkLocalAccess(mkReq('dsh-app://app')).ok, true)
  assert.equal(checkLocalAccess(mkReq('http://127.0.0.1:3000')).ok, true)
  assert.equal(checkLocalAccess(mkReq('https://evil.example')).ok, false)
})

test('checkRouteAccess enforces DSH 0.3.x peer trust, 0.2.x connection fallback, and fails closed', () => {
  const req = { socket: { remoteAddress: '127.0.0.1' }, headers: {} }
  // 0.3.x host passes authenticated peer -> MUST trust immediately without calling admit()
  let admitCalled = false
  const ctx03 = { connection: { admit: () => { admitCalled = true; throw new Error('should not be called') } } }
  assert.equal(checkRouteAccess(ctx03, req, { kind: 'user' }).ok, true)
  assert.equal(admitCalled, false)

  // 0.2.x host with no peer -> uses requestRejection / admit
  assert.equal(checkRouteAccess({ connection: { requestRejection: () => undefined } }, req).ok, true)
  assert.equal(checkRouteAccess({ connection: { requestRejection: () => 401 } }, req).status, 401)
  assert.equal(checkRouteAccess({ connection: { admit: () => ({ rejection: 403 }) } }, req).status, 403)
  assert.equal(checkRouteAccess({ connection: { admit: () => ({}) } }, req).ok, true)

  // No peer and no connection trust service -> fail closed 403
  assert.deepEqual(checkRouteAccess({}, req), { ok: false, status: 403, reason: 'dsh authentication required' })
})

test('validateExecutablePath allows empty, rejects non-existent/control chars, accepts real file', () => {
  assert.deepEqual(validateExecutablePath(''), { ok: true, path: '' })
  assert.deepEqual(validateExecutablePath('   '), { ok: true, path: '' })
  assert.equal(validateExecutablePath('bad\npath').ok, false)
  assert.equal(validateExecutablePath('Z:/definitely-missing-browser-12345.exe').ok, false)
  assert.equal(validateExecutablePath(process.execPath).ok, true)
})

test('classifyInterstitialSignals detects common CAPTCHAs without false-positiving on normal pages', () => {
  assert.equal(
    classifyInterstitialSignals({
      url: 'https://example.com',
      title: 'Just a moment...',
      bodyTextLen: 120,
      bodySample: 'Checking your browser before accessing',
      visibleIframes: [],
      matchedWidgets: [],
    }).kind,
    'cloudflare',
  )
  assert.equal(
    classifyInterstitialSignals({
      url: 'https://example.com',
      title: 'Login',
      bodyTextLen: 200,
      bodySample: '',
      visibleIframes: ['https://www.google.com/recaptcha/api2/bframe?k=1'],
      matchedWidgets: [],
    }).kind,
    'recaptcha',
  )
  assert.equal(
    classifyInterstitialSignals({
      url: 'https://example.com',
      title: 'Sign in',
      bodyTextLen: 180,
      bodySample: '',
      visibleIframes: ['https://newassets.hcaptcha.com/captcha/v1/challenge'],
      matchedWidgets: [],
    }).kind,
    'hcaptcha',
  )
  assert.equal(
    classifyInterstitialSignals({
      url: 'https://example.com',
      title: 'Test',
      bodyTextLen: 300,
      bodySample: '',
      visibleIframes: [],
      matchedWidgets: ['geetest'],
    }).kind,
    'geetest',
  )
  assert.equal(
    classifyInterstitialSignals({
      url: 'https://example.com',
      title: 'Test',
      bodyTextLen: 300,
      bodySample: '',
      visibleIframes: [],
      matchedWidgets: ['tcaptcha'],
    }).kind,
    'tencent_captcha',
  )
  assert.equal(
    classifyInterstitialSignals({
      url: 'https://example.com',
      title: 'Normal Documentation',
      bodyTextLen: 4800,
      bodySample: 'How to solve captcha issues in automated testing...',
      visibleIframes: ['https://www.google.com/recaptcha/api2/anchor?size=invisible'],
      matchedWidgets: ['g-recaptcha'],
    }).detected,
    false,
  )
})

test('SettingsStore persists, clamps, and resets settings cleanly', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dpb-settings-'))
  try {
    const file = join(dir, 'settings.json')
    const store = new SettingsStore(file)
    assert.equal(store.get().homepage, 'https://www.bing.com')
    assert.equal(store.get().viewportMode, 'desktop')
    assert.equal(store.get().profileMode, 'shared')
    assert.equal(store.get().progressiveTools, false)
    assert.equal(store.get().screencastFormat, 'webp')
    assert.equal(store.get().actionSpeed, 'fast')
    assert.equal(store.get().headless, true)
    assert.equal(store.get().idleSleepMinutes, 15)
    assert.equal(store.get().subagentInheritance, true)
    const updated = store.update({
      homepage: 'github.com',
      searchEngine: 'google',
      viewportMode: 'responsive',
      profileMode: 'session',
      screencastFormat: 'jpeg',
      actionSpeed: 'smooth',
      screencastQuality: 120,
      headless: false,
      cdpEndpoint: 'http://127.0.0.1:9222',
      idleSleepMinutes: 999,
      subagentInheritance: false,
      showVirtualCursor: false,
      progressiveTools: true,
    })
    assert.equal(updated.homepage, 'https://github.com/')
    assert.equal(updated.searchEngine, 'google')
    assert.equal(updated.viewportMode, 'responsive')
    assert.equal(updated.profileMode, 'session')
    assert.equal(updated.screencastFormat, 'jpeg')
    assert.equal(updated.actionSpeed, 'smooth')
    assert.equal(updated.screencastQuality, 95)
    assert.equal(updated.headless, false)
    assert.equal(updated.cdpEndpoint, 'http://127.0.0.1:9222')
    assert.equal(updated.idleSleepMinutes, 240)
    assert.equal(updated.subagentInheritance, false)
    assert.equal(updated.showVirtualCursor, false)
    assert.equal(updated.progressiveTools, true)

    const reloaded = new SettingsStore(file)
    assert.equal(reloaded.get().homepage, 'https://github.com/')
    assert.equal(reloaded.get().viewportMode, 'responsive')
    assert.equal(reloaded.get().profileMode, 'session')
    assert.equal(reloaded.get().screencastFormat, 'jpeg')
    assert.equal(reloaded.get().actionSpeed, 'smooth')
    assert.equal(reloaded.get().screencastQuality, 95)
    assert.equal(reloaded.get().headless, false)
    assert.equal(reloaded.get().idleSleepMinutes, 240)
    assert.equal(reloaded.get().progressiveTools, true)

    const reset = reloaded.reset()
    assert.equal(reset.homepage, 'https://www.bing.com/')
    assert.equal(reset.viewportMode, 'desktop')
    assert.equal(reset.profileMode, 'shared')
    assert.equal(reset.screencastFormat, 'webp')
    assert.equal(reset.actionSpeed, 'fast')
    assert.equal(reset.headless, true)
    assert.equal(reset.idleSleepMinutes, 15)
    assert.equal(reset.subagentInheritance, true)
    assert.equal(reset.showVirtualCursor, true)
    assert.equal(reset.progressiveTools, false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('computeRemoteViewport and computeFittedStageSize adapt narrow sidebars without distortion', () => {
  // Narrow sidebar 420x600 in desktop mode -> 1366x1951 remote viewport, fills 420x600 stage
  const vpNarrow = computeRemoteViewport(420, 600, 1, 'desktop')
  assert.deepEqual(vpNarrow, { width: 1366, height: 1951, dpr: 1 })
  assert.deepEqual(computeFittedStageSize(420, 600, vpNarrow.width, vpNarrow.height), { width: 420, height: 600 })

  // Extreme tall sliver 280x800 -> height clamped to 2000, stage preserves aspect ratio
  const vpSliver = computeRemoteViewport(280, 800, 2, 'desktop')
  assert.deepEqual(vpSliver, { width: 1366, height: 2000, dpr: 2 })
  assert.deepEqual(computeFittedStageSize(280, 800, vpSliver.width, vpSliver.height), { width: 280, height: 410 })

  // Wide container 1500x900 -> 1:1 desktop
  const vpWide = computeRemoteViewport(1500, 900, 1, 'desktop')
  assert.deepEqual(vpWide, { width: 1500, height: 900, dpr: 1 })

  // Responsive mode 420x600 -> 1:1 420x600
  const vpResp = computeRemoteViewport(420, 600, 1, 'responsive')
  assert.deepEqual(vpResp, { width: 420, height: 600, dpr: 1 })

  // Mobile & tablet presets
  assert.deepEqual(computeRemoteViewport(420, 600, 2, 'mobile'), { width: 390, height: 844, dpr: 2 })
  assert.deepEqual(computeRemoteViewport(420, 600, 1, 'tablet'), { width: 820, height: 1180, dpr: 1 })
})

test('validateCdpEndpoint allows loopback only and rejects foreign hosts/schemes', () => {
  assert.deepEqual(validateCdpEndpoint(''), { ok: true, endpoint: '' })
  assert.equal(validateCdpEndpoint('http://127.0.0.1:9222').ok, true)
  assert.equal(validateCdpEndpoint('ws://localhost:9222/devtools/browser/abc').ok, true)
  assert.equal(validateCdpEndpoint('http://[::1]:9222').ok, true)
  assert.equal(validateCdpEndpoint('http://evil.example:9222').ok, false)
  assert.equal(validateCdpEndpoint('file:///etc/passwd').ok, false)
})

test('buildChromiumLaunchArgs adds --no-sandbox only on Linux root/container', () => {
  const winArgs = buildChromiumLaunchArgs({ platform: 'win32', isRoot: true, inContainer: true })
  assert.ok(!winArgs.includes('--no-sandbox'))
  assert.ok(winArgs.includes('--autoplay-policy=document-user-activation-required'))

  const linuxUser = buildChromiumLaunchArgs({ platform: 'linux', isRoot: false, inContainer: false })
  assert.ok(!linuxUser.includes('--no-sandbox'))

  const linuxRoot = buildChromiumLaunchArgs({ platform: 'linux', isRoot: true, inContainer: false })
  assert.ok(linuxRoot.includes('--no-sandbox'))
  assert.ok(linuxRoot.includes('--disable-setuid-sandbox'))
})

test('BookmarksHistoryStore persists bookmarks and history with deduplication and search', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dpb-bh-'))
  try {
    const bmPath = join(dir, 'bookmarks.json')
    const hiPath = join(dir, 'history.json')
    const store = new BookmarksHistoryStore(bmPath, hiPath)

    const b1 = store.addBookmark('https://github.com', 'GitHub')
    store.addBookmark('https://github.com', 'GitHub Home')
    assert.equal(store.listBookmarks().length, 1)
    assert.equal(store.listBookmarks()[0].title, 'GitHub Home')

    store.recordVisit('https://example.com/docs', 'Docs')
    store.recordVisit('https://example.com/docs', 'Docs v2')
    store.recordVisit('about:blank', 'Blank')
    assert.equal(store.listHistory().length, 1)
    assert.equal(store.listHistory()[0].visits, 2)
    assert.equal(store.listHistory('docs').length, 1)
    assert.equal(store.listHistory('nonexistent').length, 0)

    const reloaded = new BookmarksHistoryStore(bmPath, hiPath)
    assert.equal(reloaded.listBookmarks().length, 1)
    assert.equal(reloaded.listHistory().length, 1)

    assert.equal(reloaded.removeBookmark(b1.id), true)
    assert.equal(reloaded.listBookmarks().length, 0)
    assert.equal(reloaded.removeHistory(), 1)
    assert.equal(reloaded.listHistory().length, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('AgentStatusTracker.resolveRootSessionId walks parent-child chains with cycle guard', () => {
  const tracker = new AgentStatusTracker({})
  tracker.recordParentLink('child-1', 'root-session')
  tracker.recordParentLink('grandchild-1', 'child-1')
  assert.equal(tracker.resolveRootSessionId('grandchild-1'), 'root-session')
  assert.equal(tracker.resolveRootSessionId('child-1'), 'root-session')
  assert.equal(tracker.resolveRootSessionId('standalone'), 'standalone')

  // Cycle guard
  tracker.recordParentLink('a', 'b')
  tracker.recordParentLink('b', 'a')
  const resolved = tracker.resolveRootSessionId('a')
  assert.ok(resolved === 'a' || resolved === 'b')
})

test('unwrapRedirectUrl & isRedirectTrampolineUrl decode Bing ck/a links and detect trampolines', () => {
  const bingUrl =
    'https://www.bing.com/ck/a?!&&p=abc&u=a1aHR0cHM6Ly93d3cuYnVwdC5lZHUuY24v&ntb=1'
  assert.equal(unwrapRedirectUrl(bingUrl), 'https://www.bupt.edu.cn/')
  assert.equal(isRedirectTrampolineUrl(bingUrl), true)
  assert.equal(isRedirectTrampolineUrl('https://www.baidu.com/link?url=xyz'), true)
  assert.equal(unwrapRedirectUrl('https://www.bupt.edu.cn/'), null)
  assert.equal(isRedirectTrampolineUrl('https://www.bupt.edu.cn/'), false)
})

test('PilotBrowserSettingsSection onChange handlers survive React SyntheticEvent nulling', () => {
  const clientCode = readFileSync(join(root, 'lib', 'client.js'), 'utf8')
  let loadedModule = null
  const mockWindow = {
    __ModuleLoader__: {
      load(entry) {
        loadedModule = entry
      },
    },
  }
  vm.runInNewContext(
    clientCode,
    { window: mockWindow, globalThis: mockWindow, console, setTimeout, clearTimeout, URL },
    { filename: 'lib/client.js' },
  )

  const stateSlots = []
  const pendingUpdaters = []
  let slotIdx = 0

  const mockReact = {
    useState: (init) => {
      const idx = slotIdx++
      if (!(idx in stateSlots)) {
        stateSlots[idx] = typeof init === 'function' ? init() : init
      }
      const setter = (valOrFn) => {
        pendingUpdaters.push(() => {
          stateSlots[idx] = typeof valOrFn === 'function' ? valOrFn(stateSlots[idx]) : valOrFn
        })
      }
      return [stateSlots[idx], setter]
    },
    useCallback: (fn) => fn,
    useEffect: () => {},
    useRef: (v) => ({ current: v }),
    useImperativeHandle: () => {},
    useSyncExternalStore: (_sub, snap) => snap(),
  }

  const handlers = []
  const collectElement = (type, props) => {
    if (props && typeof props.onChange === 'function') {
      handlers.push({ type, props })
    }
    if (props && Array.isArray(props.children)) {
      // children already evaluated
    }
    return { type, props }
  }
  const mockJsx = {
    jsx: collectElement,
    jsxs: collectElement,
    Fragment: Symbol('Fragment'),
  }

  const exports = loadedModule.factory((id) => {
    if (id === 'react') return mockReact
    if (id === 'react/jsx-runtime') return mockJsx
    throw new Error(`Unexpected require: ${id}`)
  })

  let SettingsComp = null
  const mockCtx = {
    sidebarRightTabs: { register: () => () => {} },
    slots: {
      inject: (_n, f) => f(),
      register: (opts, comp) => {
        if (opts.name === 'settings.section') SettingsComp = comp
        return () => {}
      },
    },
    effect: (fn) => {
      fn()
      return () => {}
    },
  }
  exports.apply(mockCtx)
  assert.ok(SettingsComp, 'SettingsComp should be registered')

  slotIdx = 0
  SettingsComp()
  assert.ok(handlers.length >= 9, `expected >= 9 onChange controls, got ${handlers.length}`)

  for (const h of handlers) {
    const isCheckbox = h.props.type === 'checkbox'
    const isRange = h.props.type === 'range'
    const isNumber = h.props.type === 'number'
    const isSelect = h.type === 'select'
    const nextVal = isRange
      ? '90'
      : isNumber
        ? '30'
        : isSelect
          ? (h.props.value === 'desktop'
              ? 'responsive'
              : h.props.value === 'shared'
                ? 'session'
                : h.props.value === 'webp'
                  ? 'jpeg'
                  : h.props.value === 'jpeg'
                    ? 'png'
                    : h.props.value === 'fast'
                      ? 'smooth'
                      : 'baidu')
          : 'https://example.org'
    const ev = {
      currentTarget: isCheckbox ? { checked: false } : { value: nextVal },
    }
    h.props.onChange(ev)
    // Simulate React nullifying SyntheticEvent.currentTarget before flushing state updaters
    ev.currentTarget = null
    while (pendingUpdaters.length > 0) {
      pendingUpdaters.shift()()
    }
  }

  // Re-render to ensure updated state renders cleanly
  slotIdx = 0
  handlers.length = 0
  SettingsComp()
  const settingsState = stateSlots[0]
  assert.equal(settingsState.homepage, 'https://example.org')
  assert.equal(settingsState.searchEngine, 'baidu')
  assert.equal(settingsState.viewportMode, 'responsive')
  assert.equal(settingsState.profileMode, 'session')
  assert.equal(settingsState.screencastFormat, 'jpeg')
  assert.equal(settingsState.actionSpeed, 'smooth')
  assert.equal(settingsState.idleSleepMinutes, 30)
  assert.equal(settingsState.screencastQuality, 90)
  assert.equal(settingsState.showVirtualCursor, false)
  assert.equal(settingsState.showStatusHud, false)
  assert.equal(settingsState.autoRevealSidebar, false)
  assert.equal(settingsState.progressiveTools, false)
  assert.equal(settingsState.headless, false)
  assert.equal(settingsState.subagentInheritance, false)
})

test('abortReasonOf & raceWithSignal preserve DSH plain AgentCancelCause object verbatim', async () => {
  const ac = new AbortController()
  const cause = { kind: 'user' }
  const p = raceWithSignal(new Promise(() => {}), ac.signal)
  setTimeout(() => ac.abort(cause), 20)
  await assert.rejects(p, (err) => err === cause)
  assert.equal(abortReasonOf(ac.signal), cause)
})

test('resolveSessionId supports DSH 0.3.0 agent.id as well as agent.sessionId and agent.session.id', () => {
  assert.equal(resolveSessionId({ agent: { id: 'sess-030', session: {} } }), 'sess-030')
  assert.equal(resolveSessionId({ agent: { sessionId: 's1', id: 's2' } }), 's1')
  assert.equal(resolveSessionId({ agent: { session: { id: 's3' } } }), 's3')
  assert.equal(resolveSessionId({ sessionId: 's4' }), 's4')
  assert.equal(resolveSessionId(undefined), 'default')
})

test('client auto-reveal subscribes via subscribe_reveal, deduplicates same revealSeq, and re-reveals/expands on new turn', () => {
  const clientCode = readFileSync(join(root, 'lib', 'client.js'), 'utf8')
  let loadedModule = null
  const mockWindow = {
    __ModuleLoader__: {
      load(entry) {
        loadedModule = entry
      },
    },
  }

  const sockets = []
  class MockWebSocket {
    constructor(url) {
      this.url = url
      this.sent = []
      this.readyState = 1
      sockets.push(this)
    }
    send(data) {
      this.sent.push(JSON.parse(data))
    }
    close() {}
  }

  vm.runInNewContext(
    clientCode,
    {
      window: mockWindow,
      globalThis: mockWindow,
      WebSocket: MockWebSocket,
      console,
      setTimeout,
      clearTimeout,
      URL,
    },
    { filename: 'lib/client.js' },
  )

  const mockReact = {
    useState: (v) => [typeof v === 'function' ? v() : v, () => {}],
    useCallback: (fn) => fn,
    useEffect: () => {},
    useRef: (v) => ({ current: v }),
    useImperativeHandle: () => {},
    useSyncExternalStore: (_sub, snap) => snap(),
  }
  const mockJsx = { jsx: () => null, jsxs: () => null, Fragment: Symbol('Fragment') }
  const exports = loadedModule.factory((id) => {
    if (id === 'react') return mockReact
    if (id === 'react/jsx-runtime') return mockJsx
    throw new Error(`Unexpected require: ${id}`)
  })

  let mountedSid = 'sess-A'
  let mountedListener = null
  let expanded = true
  let openTabsList = []
  const openedCalls = []
  const focusedCalls = []
  let toggleExpandedCount = 0
  const disposers = []

  const mockCtx = {
    sidebarRightTabs: { register: () => () => {} },
    sidebarRight: {
      mounted: {
        getSnapshot: () => mountedSid,
        subscribe: (fn) => {
          mountedListener = fn
          return () => { mountedListener = null }
        },
      },
      openTabs: { getSnapshot: () => openTabsList },
      openTab: (kind, opts) => {
        openedCalls.push({ kind, opts })
        openTabsList = [{ sessionId: mountedSid, tabId: `tab-${openedCalls.length}`, kind }]
      },
      focus: (tabId) => { focusedCalls.push(tabId) },
      isExpanded: () => expanded,
      toggleExpanded: () => {
        toggleExpandedCount += 1
        expanded = !expanded
      },
    },
    slots: { inject: (_n, f) => f(), register: () => () => {} },
    effect: (fn) => {
      const d = fn()
      if (typeof d === 'function') disposers.push(d)
      return () => {}
    },
  }

  exports.apply(mockCtx)
  assert.equal(sockets.length, 1)
  const ws = sockets[0]
  ws.onopen()
  assert.deepEqual(ws.sent, [{ type: 'subscribe_reveal' }])

  // Turn 1 (revealSeq=1): opens sidebar once
  ws.onmessage({ data: JSON.stringify({ type: 'reveal_tab', sessionId: 'sess-A', tabId: 'pilot-main', url: 'https://example.com', revealSeq: 1 }) })
  // Duplicate revealSeq=1 is ignored
  ws.onmessage({ data: JSON.stringify({ type: 'reveal_tab', sessionId: 'sess-A', tabId: 'pilot-2', url: 'https://example.org', revealSeq: 1 }) })
  assert.equal(openedCalls.length, 1)
  assert.equal(openedCalls[0].kind, 'pilot-browser')
  assert.equal(openedCalls[0].opts.revealIfOpened, true)
  assert.equal(openedCalls[0].opts.params.tabId, 'pilot-main')

  // Turn 2 (revealSeq=2) with tab already open and sidebar collapsed -> focus + toggleExpanded
  expanded = false
  ws.onmessage({ data: JSON.stringify({ type: 'reveal_tab', sessionId: 'sess-A', tabId: 'pilot-main', url: 'https://example.com', revealSeq: 2 }) })
  assert.equal(openedCalls.length, 1)
  assert.deepEqual(focusedCalls, ['tab-1'])
  assert.equal(toggleExpandedCount, 1)
  assert.equal(expanded, true)

  // Turn 3 (revealSeq=3) after user closed the tab -> calls openTab again
  openTabsList = []
  ws.onmessage({ data: JSON.stringify({ type: 'reveal_tab', sessionId: 'sess-A', tabId: 'pilot-main', url: 'https://example.net', revealSeq: 3 }) })
  assert.equal(openedCalls.length, 2)
  assert.equal(openedCalls[1].opts.params.url, 'https://example.net')

  // Reveal for sess-B while sess-A is mounted gets queued, then fires when user switches to sess-B
  ws.onmessage({ data: JSON.stringify({ type: 'reveal_tab', sessionId: 'sess-B', tabId: 'pilot-main', url: 'https://bupt.edu.cn', revealSeq: 4 }) })
  assert.equal(openedCalls.length, 2)
  mountedSid = 'sess-B'
  mountedListener?.()
  assert.equal(openedCalls.length, 3)
  assert.equal(openedCalls[2].opts.params.url, 'https://bupt.edu.cn')

  for (const d of disposers) d()
})

test('dispatchKeyEvent preserves shifted ASCII symbols, routes non-ASCII to insertText, and keeps shortcuts raw', async () => {
  const calls = []
  const fakeCdp = {
    async send(method, params) {
      calls.push({ method, params })
      return {}
    },
  }

  // Shifted '#' (Digit3, modifiers=8): must be keyDown with text '#', vk=51 (Digit3), NOT 35 (VK_END)
  await dispatchKeyEvent(fakeCdp, { type: 'key', action: 'keyDown', key: '#', code: 'Digit3', modifiers: 8 })
  await dispatchKeyEvent(fakeCdp, { type: 'key', action: 'keyDown', key: '@', code: 'Digit2', modifiers: 8 })
  await dispatchKeyEvent(fakeCdp, { type: 'key', action: 'keyDown', key: '!', code: 'Digit1', modifiers: 8 })
  await dispatchKeyEvent(fakeCdp, { type: 'key', action: 'keyDown', key: 'A', code: 'KeyA', modifiers: 8 })
  assert.equal(calls[0].method, 'Input.dispatchKeyEvent')
  assert.equal(calls[0].params.type, 'keyDown')
  assert.equal(calls[0].params.text, '#')
  assert.equal(calls[0].params.windowsVirtualKeyCode, 51)
  assert.equal(calls[1].params.text, '@')
  assert.equal(calls[1].params.windowsVirtualKeyCode, 50)
  assert.equal(calls[2].params.text, '!')
  assert.equal(calls[2].params.windowsVirtualKeyCode, 49)
  assert.equal(calls[3].params.text, 'A')
  assert.equal(calls[3].params.windowsVirtualKeyCode, 65)

  // Non-ASCII Chinese punctuation '！' must route to Input.insertText
  await dispatchKeyEvent(fakeCdp, { type: 'key', action: 'keyDown', key: '！', code: 'Digit1', modifiers: 8 })
  assert.equal(calls[4].method, 'Input.insertText')
  assert.equal(calls[4].params.text, '！')

  // Shortcut Ctrl+A must remain rawKeyDown without text
  await dispatchKeyEvent(fakeCdp, { type: 'key', action: 'keyDown', key: 'a', code: 'KeyA', modifiers: 2 })
  assert.equal(calls[5].method, 'Input.dispatchKeyEvent')
  assert.equal(calls[5].params.type, 'rawKeyDown')
  assert.equal(calls[5].params.text, undefined)
  assert.equal(calls[5].params.windowsVirtualKeyCode, 65)
})

test('ScreencastController defers latest backpressured frame and restarts when setVisible(true) after stop', async () => {
  const handlers = new Map()
  const cdpCalls = []
  const fakeCdp = {
    on(ev, fn) { handlers.set(ev, fn) },
    off(ev) { handlers.delete(ev) },
    async send(method, params) {
      cdpCalls.push({ method, params })
      if (method === 'Page.captureScreenshot') {
        return { data: Buffer.from([0xff, 0xd8, 0x01]).toString('base64') }
      }
      return {}
    },
  }

  const emitted = []
  const sc = new ScreencastController({
    cdp: fakeCdp,
    getViewport: () => ({ width: 800, height: 600 }),
    onFrame: (f) => emitted.push(decodeScreencastFrame(f)),
  })

  await sc.start()
  const onFrame = handlers.get('Page.screencastFrame')
  const img = (b) => Buffer.from([0xff, 0xd8, b]).toString('base64')

  await onFrame({ data: img(1), sessionId: 1 })
  await onFrame({ data: img(2), sessionId: 2 })
  // Frame 3 & 4 arrive before acks -> frame 4 overwrites frame 3 in deferred buffer
  await onFrame({ data: img(3), sessionId: 3 })
  await onFrame({ data: img(4), sessionId: 4 })
  assert.equal(emitted.length, 2)

  // Acking seq 1 drops in-flight count to 1 -> deferred frame 4 flushes immediately!
  sc.ack(1)
  assert.equal(emitted.length, 3)
  assert.equal(emitted[2].payload[2], 4)

  // If stopped while still marked visible, setVisible(true) must restart screencast
  await sc.stop()
  await sc.setVisible(true)
  const startCalls = cdpCalls.filter((c) => c.method === 'Page.startScreencast')
  assert.equal(startCalls.length, 2)

  await sc.dispose()
})

test('AgentStatusTracker resets turn reveal per user message, ignores same-turn interjections and subagents', () => {
  const beginCalls = []
  const fakeManager = {
    getSessionTabs: () => [],
    setHud: () => {},
    emitCursor: () => {},
    closeSession: async () => {},
    beginTurnReveal: (sid) => {
      beginCalls.push(sid)
      return beginCalls.length
    },
  }
  const listeners = new Map()
  const tracker = new AgentStatusTracker(fakeManager)
  const dispose = tracker.attach({
    on(event, fn) {
      listeners.set(event, fn)
      return () => listeners.delete(event)
    },
  })

  const root = { id: 'root-1', session: { id: 'root-1' } }
  const child = { id: 'child-1', parentSessionId: 'root-1', session: { id: 'child-1' } }

  // Turn 1: idle -> running + inbox claim turn 1 => 1 bump
  listeners.get('agent/status')({ agent: root, status: 'running' })
  listeners.get('agent/inbox/claimed')({ agent: root, turn: 1 })
  assert.equal(beginCalls.length, 1)

  // Interjection (steer) in turn 1 => NO bump
  listeners.get('agent/inbox/claimed')({ agent: root, turn: 1 })
  assert.equal(beginCalls.length, 1)

  // Subagent activity => NO bump
  listeners.get('agent/status')({ agent: child, status: 'running' })
  listeners.get('agent/inbox/claimed')({ agent: child, turn: 1 })
  assert.equal(beginCalls.length, 1)

  // Turn 2 after idle => 2nd bump
  listeners.get('agent/status')({ agent: root, status: 'idle' })
  listeners.get('agent/status')({ agent: root, status: 'running' })
  listeners.get('agent/inbox/claimed')({ agent: root, turn: 2 })
  assert.equal(beginCalls.length, 2)

  // Queued followup rolling straight into turn 3 without idle => 3rd bump
  listeners.get('agent/inbox/claimed')({ agent: root, turn: 3 })
  assert.equal(beginCalls.length, 3)

  dispose()
})

test('raceWithTimeoutAndSignal and raceWithDialogOrTimeout handle timeout, abort, and dialog wakeup', async () => {
  await assert.rejects(
    raceWithTimeoutAndSignal(new Promise(() => {}), 25, 'test-op'),
    (err) => err?.name === 'TimeoutError' && /test-op/.test(err.message),
  )

  const ac = new AbortController()
  const cause = { kind: 'user' }
  const abortP = raceWithTimeoutAndSignal(new Promise(() => {}), 5000, 'abort-op', ac.signal)
  setTimeout(() => ac.abort(cause), 15)
  await assert.rejects(abortP, (err) => err === cause)

  const source = { pendingDialog: null, dialogWaiters: new Set() }
  const dlgP = raceWithDialogOrTimeout(new Promise(() => {}), source, 5000, 'dlg-op')
  setTimeout(() => {
    source.pendingDialog = { info: { type: 'alert' } }
    for (const wake of [...source.dialogWaiters]) wake()
    source.dialogWaiters.clear()
  }, 15)
  const res = await dlgP
  assert.deepEqual(res, { status: 'dialog' })
  assert.equal(source.dialogWaiters.size, 0)
})

test('ScreencastController.captureSnapshotFrame recovers from hung Page.captureScreenshot', async () => {
  const fakeCdp = {
    on() {},
    off() {},
    async send(method) {
      if (method === 'Page.captureScreenshot') {
        return new Promise(() => {}) // never resolves
      }
      return {}
    },
  }
  const sc = new ScreencastController({
    cdp: fakeCdp,
    getViewport: () => ({ width: 800, height: 600 }),
    onFrame: () => {},
  })
  const t0 = Date.now()
  await sc.captureSnapshotFrame()
  const elapsed = Date.now() - t0
  assert.ok(elapsed >= 1900 && elapsed < 4000, `expected ~2s timeout, got ${elapsed}ms`)
  await sc.dispose()
})

test('curve-math transforms coordinate spaces and samples catmull_rom/cubic/quadratic/polyline smoothly', () => {
  const bbox = { x: 100, y: 200, width: 400, height: 300 }
  const norm = transformStrokePoints(
    [{ x: 0, y: 0 }, { x: 0.5, y: 1 }, { x: 1, y: 0 }],
    'element_normalized',
    bbox,
  )
  assert.deepEqual(norm, [
    { x: 100, y: 200 },
    { x: 300, y: 500 },
    { x: 500, y: 200 },
  ])

  const local = transformStrokePoints([{ x: 10, y: 20 }, { x: 30, y: 40 }], 'element', bbox)
  assert.deepEqual(local, [{ x: 110, y: 220 }, { x: 130, y: 240 }])

  const cr = sampleCurvePoints(
    [{ x: 20, y: 100 }, { x: 120, y: 40 }, { x: 220, y: 160 }, { x: 320, y: 80 }],
    'catmull_rom',
    { steps: 40, viewport: { width: 800, height: 600 } },
  )
  assert.ok(cr.length >= 20)
  assert.deepEqual(cr[0], { x: 20, y: 100 })
  assert.deepEqual(cr[cr.length - 1], { x: 320, y: 80 })

  const closed = sampleCurvePoints(
    [{ x: 100, y: 100 }, { x: 200, y: 100 }, { x: 200, y: 200 }, { x: 100, y: 200 }],
    'catmull_rom',
    { closed: true, steps: 32 },
  )
  assert.deepEqual(closed[0], closed[closed.length - 1])

  const quad = sampleCurvePoints([{ x: 0, y: 0 }, { x: 50, y: 100 }, { x: 100, y: 0 }], 'quadratic', { steps: 20 })
  assert.deepEqual(quad[0], { x: 0, y: 0 })
  assert.deepEqual(quad[quad.length - 1], { x: 100, y: 0 })

  const cubic = sampleCurvePoints(
    [{ x: 0, y: 0 }, { x: 30, y: 120 }, { x: 70, y: -40 }, { x: 100, y: 0 }],
    'cubic',
    { steps: 24 },
  )
  assert.deepEqual(cubic[0], { x: 0, y: 0 })
  assert.deepEqual(cubic[cubic.length - 1], { x: 100, y: 0 })

  const poly = sampleCurvePoints([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }], 'polyline', { steps: 20 })
  assert.deepEqual(poly[0], { x: 0, y: 0 })
  assert.deepEqual(poly[poly.length - 1], { x: 100, y: 100 })
})

test('dispatchMouseEvent emits buttons bitmask for drag/curve compatibility', async () => {
  const calls = []
  const fakeCdp = {
    async send(method, params) {
      calls.push({ method, params })
      return {}
    },
  }
  await dispatchMouseEvent(fakeCdp, { type: 'mouse', action: 'down', x: 10, y: 20, button: 'left' }, { width: 800, height: 600 })
  await dispatchMouseEvent(fakeCdp, { type: 'mouse', action: 'move', x: 50, y: 60, button: 'left' }, { width: 800, height: 600 })
  await dispatchMouseEvent(fakeCdp, { type: 'mouse', action: 'up', x: 50, y: 60, button: 'left' }, { width: 800, height: 600 })
  assert.equal(calls[0].params.buttons, 1)
  assert.equal(calls[1].params.buttons, 1)
  assert.equal(calls[2].params.buttons, 0)
})

test('ScreencastController respects initialVisible=false and caps stream resolution', async () => {
  const cdpCalls = []
  const fakeCdp = {
    on() {},
    off() {},
    async send(method, params) {
      cdpCalls.push({ method, params })
      if (method === 'Page.captureScreenshot') {
        return { data: Buffer.from([0xff, 0xd8, 0x01]).toString('base64') }
      }
      return {}
    },
  }
  const sc = new ScreencastController({
    cdp: fakeCdp,
    getViewport: () => ({ width: 1366, height: 1951 }),
    initialVisible: false,
    onFrame: () => {},
  })
  assert.equal(sc.isVisible(), false)
  await sc.start()
  assert.equal(cdpCalls.length, 0, 'hidden screencast must not start streaming')
  await sc.setVisible(true)
  assert.equal(sc.isVisible(), true)
  const startCall = cdpCalls.find((c) => c.method === 'Page.startScreencast')
  assert.ok(startCall, 'expected Page.startScreencast after setVisible(true)')
  assert.ok(startCall.params.maxWidth <= 1280, `expected maxWidth <= 1280, got ${startCall.params.maxWidth}`)
  assert.ok(startCall.params.maxHeight <= 1440, `expected maxHeight <= 1440, got ${startCall.params.maxHeight}`)
  await sc.dispose()
})

test('buildSnapshotDiff preserves unchanged refs, reports deltas, and omits identical summary', () => {
  const baseEl = (ref, role, name, extra = {}) => ({
    ref,
    role,
    name,
    tag: role,
    frameIndex: 0,
    snapshotRev: 1,
    bbox: { x: 10, y: 10, width: 80, height: 30 },
    cx: 50,
    cy: 25,
    ...extra,
  })
  const prev = {
    url: 'https://example.com/app',
    title: 'App',
    snapshotRev: 1,
    summary: 'Stable page summary',
    elements: [
      baseEl('e1', 'textbox', 'Search', { value: '' }),
      baseEl('e2', 'button', 'Submit'),
      baseEl('e3', 'link', 'Old Link'),
      baseEl('e4', 'button', 'Keep 1'),
      baseEl('e5', 'button', 'Keep 2'),
      baseEl('e6', 'button', 'Keep 3'),
      baseEl('e7', 'button', 'Keep 4'),
      baseEl('e8', 'button', 'Keep 5'),
      baseEl('e9', 'button', 'Keep 6'),
      baseEl('e10', 'button', 'Keep 7'),
      baseEl('e11', 'button', 'Keep 8'),
      baseEl('e12', 'button', 'Keep 9'),
    ],
  }
  const nextRaw = [
    baseEl(undefined, 'textbox', 'Search', { value: 'hello' }),
    baseEl(undefined, 'button', 'Submit'),
    baseEl(undefined, 'button', 'New Modal OK'),
    baseEl(undefined, 'button', 'Keep 1'),
    baseEl(undefined, 'button', 'Keep 2'),
    baseEl(undefined, 'button', 'Keep 3'),
    baseEl(undefined, 'button', 'Keep 4'),
    baseEl(undefined, 'button', 'Keep 5'),
    baseEl(undefined, 'button', 'Keep 6'),
    baseEl(undefined, 'button', 'Keep 7'),
    baseEl(undefined, 'button', 'Keep 8'),
    baseEl(undefined, 'button', 'Keep 9'),
  ].map(({ ref: _r, ...rest }) => rest)

  const diff = buildSnapshotDiff(
    prev,
    nextRaw,
    'https://example.com/app',
    'App',
    2,
    'Stable page summary',
    13,
    { width: 1280, height: 720 },
    { x: 0, y: 0, maxX: 0, maxY: 0 },
  )
  assert.equal(diff.useDiff, true)
  assert.equal(diff.nextRefId, 14)
  assert.equal(diff.elements.find((e) => e.name === 'Submit')?.ref, 'e2')
  assert.equal(diff.elements.find((e) => e.name === 'New Modal OK')?.ref, 'e13')
  assert.match(diff.formattedText, /diff vs #1/)
  assert.match(diff.formattedText, /\+ Added Elements \(1\):/)
  assert.match(diff.formattedText, /~ Changed Elements \(1\):/)
  assert.match(diff.formattedText, /- Removed Elements \(1\):/)
  assert.doesNotMatch(diff.formattedText, /Page Text Summary/)

  // Falls back to full when URL changes
  const diffUrl = buildSnapshotDiff(
    prev,
    nextRaw,
    'https://example.com/other',
    'Other',
    3,
    'New summary',
    14,
    { width: 1280, height: 720 },
    { x: 0, y: 0, maxX: 0, maxY: 0 },
  )
  assert.equal(diffUrl.useDiff, false)

  // Falls back to full when >=70% of elements change
  const rewrittenRaw = Array.from({ length: 12 }, (_, i) => {
    const { ref: _r, ...rest } = baseEl(undefined, 'button', `Brand New ${i}`)
    return rest
  })
  const diffRewrite = buildSnapshotDiff(
    prev,
    rewrittenRaw,
    'https://example.com/app',
    'App',
    4,
    'Rewritten',
    14,
    { width: 1280, height: 720 },
    { x: 0, y: 0, maxX: 0, maxY: 0 },
  )
  assert.equal(diffRewrite.useDiff, false)
})

test('ScreencastController uses stage size + fast JPEG live stream, caches last frame, and settles to WebP', async () => {
  const handlers = new Map()
  const cdpCalls = []
  const fakeCdp = {
    on(ev, fn) { handlers.set(ev, fn) },
    off(ev) { handlers.delete(ev) },
    async send(method, params) {
      cdpCalls.push({ method, params })
      if (method === 'Page.captureScreenshot') {
        return { data: Buffer.from('RIFFxxxxWEBP').toString('base64') }
      }
      return {}
    },
  }
  const emitted = []
  const sc = new ScreencastController({
    cdp: fakeCdp,
    getViewport: () => ({ width: 1366, height: 1951 }),
    getDpr: () => 2,
    getStageSize: () => ({ width: 420, height: 600 }),
    getFormat: () => 'webp',
    getQuality: () => 80,
    onFrame: (f) => emitted.push(decodeScreencastFrame(f)),
  })

  await sc.start()
  const startCall = cdpCalls.find((c) => c.method === 'Page.startScreencast')
  assert.ok(startCall, 'expected Page.startScreencast call')
  assert.equal(startCall.params.format, 'jpeg', 'live stream must use fast JPEG')
  assert.equal(startCall.params.maxWidth, 840, 'should match stageWidth * dpr')
  assert.equal(startCall.params.maxHeight, 1200, 'should match stageHeight * dpr')

  const onFrame = handlers.get('Page.screencastFrame')
  await onFrame({ data: Buffer.from([0xff, 0xd8, 0x09]).toString('base64'), sessionId: 1 })
  assert.ok(sc.getLastEncodedFrame() instanceof Uint8Array, 'last encoded frame must be cached')

  // Wait for settle-sharp WebP capture (180ms debounce)
  await new Promise((r) => setTimeout(r, 260))
  const shotCall = cdpCalls.find((c) => c.method === 'Page.captureScreenshot')
  assert.ok(shotCall, 'expected settle-sharp Page.captureScreenshot after live motion stops')
  assert.equal(shotCall.params.format, 'webp', 'settle-sharp frame should use WebP')

  await sc.dispose()
  assert.equal(sc.getLastEncodedFrame(), null, 'dispose must clear cached frame')
})

test('pruneOldScreenshots removes expired and excess shot-* files without touching unrelated files', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dpb-prune-'))
  try {
    const now = Date.now()
    const make = (name, ageMs) => {
      const p = join(dir, name)
      writeFileSync(p, 'x')
      const t = (now - ageMs) / 1000
      utimesSync(p, t, t)
      return p
    }
    make('shot-1-1.png', 1000)
    make('shot-2-2.png', 2000)
    make('shot-3-3.png', 3000)
    make('shot-4-4.png', 4000)
    make('shot-5-5.png', 120_000)
    make('shot-6-6.png', 180_000)
    make('keep-me.png', 300_000)

    const removed = pruneOldScreenshots(dir, { maxFiles: 3, maxAgeMs: 60_000 })
    assert.equal(removed, 3, 'should remove 1 excess + 2 expired shot-* files')
    const left = readFileSync
    assert.ok(left(join(dir, 'shot-1-1.png')))
    assert.ok(left(join(dir, 'shot-2-2.png')))
    assert.ok(left(join(dir, 'shot-3-3.png')))
    assert.ok(left(join(dir, 'keep-me.png')))
    assert.throws(() => left(join(dir, 'shot-4-4.png')))
    assert.throws(() => left(join(dir, 'shot-5-5.png')))
    assert.throws(() => left(join(dir, 'shot-6-6.png')))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('computeRemoteViewport scales inversely with zoom and stays identical at zoom=1', () => {
  const base = computeRemoteViewport(800, 600, 1, 'desktop', 1)
  const zoomedIn = computeRemoteViewport(800, 600, 1, 'desktop', 1.25)
  const zoomedOut = computeRemoteViewport(800, 600, 1, 'desktop', 0.75)
  assert.ok(zoomedIn.width < base.width, 'zoom > 1 should reduce logical viewport width')
  assert.ok(zoomedOut.width >= base.width, 'zoom < 1 should increase logical viewport width')
  assert.deepEqual(computeRemoteViewport(800, 600, 1, 'responsive', 1), computeRemoteViewport(800, 600, 1, 'responsive'))
})

test('isBlockedTrackerOrAdUrl blocks common trackers and allows normal or malformed URLs', () => {
  assert.equal(isBlockedTrackerOrAdUrl('https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js'), true)
  assert.equal(isBlockedTrackerOrAdUrl('https://hm.baidu.com/hm.js?abc'), true)
  assert.equal(isBlockedTrackerOrAdUrl('https://www.google-analytics.com/collect'), true)
  assert.equal(isBlockedTrackerOrAdUrl('https://github.com/deepseek-ai'), false)
  assert.equal(isBlockedTrackerOrAdUrl('http://127.0.0.1:3000/api'), false)
  assert.equal(isBlockedTrackerOrAdUrl('not-a-url'), false)
})

test('TabDiagnosticsCollector captures failed response bodies with redaction and notifies error count', async () => {
  const listeners = new Map()
  const fakePage = {
    on(ev, fn) { listeners.set(ev, fn) },
    off(ev) { listeners.delete(ev) },
  }
  const counts = []
  const col = new TabDiagnosticsCollector()
  const detach = col.attach(fakePage, (c) => counts.push(c))
  listeners.get('console')({ type: () => 'error', text: () => 'Boom error' })
  listeners.get('response')({
    url: () => 'https://api.example.com/login?token=abc',
    status: () => 500,
    headers: () => ({ 'content-type': 'application/json' }),
    text: async () => '{"error":"bad","token":"secret-123"}',
    request: () => ({ method: () => 'POST', resourceType: () => 'fetch' }),
  })
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(col.getErrorCount(), 2)
  assert.ok(counts.includes(2))
  const summary = col.getErrorSummary(10)
  assert.equal(summary.networkErrors.length, 1)
  assert.match(summary.networkErrors[0].url, /token=\*\*\*/)
  assert.match(summary.networkErrors[0].responseBody || '', /"token":"\*\*\*"/)
  assert.doesNotMatch(summary.networkErrors[0].responseBody || '', /secret-123/)
  const formatted = formatDiagnosticsForChat(summary, 'https://example.com')
  assert.match(formatted, /\[PILOT-BROWSER DIAGNOSTICS\]/)
  assert.match(formatted, /Boom error/)
  col.getSnapshot({ clear: true })
  assert.equal(col.getErrorCount(), 0)
  detach()
})

test('SettingsStore sanitizes v0.9.0 settings (profileName, blockAds, prewarmBrowser, screenshotFormat)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dpb-settings-v9-'))
  try {
    const store = new SettingsStore(join(dir, 'settings.json'))
    const updated = store.update({
      profileName: 'work/profile 1',
      blockAds: true,
      prewarmBrowser: true,
      screenshotFormat: 'png',
    })
    assert.equal(updated.profileName, 'work_profile_1')
    assert.equal(updated.blockAds, true)
    assert.equal(updated.prewarmBrowser, true)
    assert.equal(updated.screenshotFormat, 'png')
    const invalid = store.update({ screenshotFormat: 'bmp' })
    assert.equal(invalid.screenshotFormat, 'png')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('BrowserSessionManager.sweepIdleTabs hibernates background idle tab without closing active tab', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dpb-sleep-'))
  const mgr = new BrowserSessionManager(new SettingsStore(join(dir, 'settings.json')), dir)
  try {
    let closedBg = false
    let closedFg = false
    const now = Date.now()
    const makeTab = (tabId, url, title, lastActivityAt, onClose) => ({
      key: `s1:${tabId}`,
      sessionId: 's1',
      tabId,
      context: {},
      page: { isClosed: () => false, close: async () => { onClose() } },
      cdp: {},
      screencast: { dispose: async () => {} },
      diagnostics: {},
      downloads: [],
      refMap: new Map(),
      resumeWaiters: new Set(),
      dialogWaiters: new Set(),
      actionLog: [],
      listeners: new Set(),
      snapshotRev: 0,
      nextRefId: 1,
      lastActivityAt,
      pausedByUser: false,
      pendingDialog: null,
      cursorPos: { x: 0, y: 0 },
      viewport: { width: 1280, height: 720, dpr: 1 },
      navState: { url, title, loading: false, canGoBack: false, canGoForward: false },
      hud: { phase: 'idle', label: 'ok', controlMode: 'human' },
    })
    const bg = makeTab('bg-1', 'https://bg.example.com', 'BG Tab', now - 60 * 60_000, () => { closedBg = true })
    const fg = makeTab('fg-1', 'https://fg.example.com', 'FG Tab', now - 1000, () => { closedFg = true })
    mgr.tabs.set(bg.key, bg)
    mgr.tabs.set(fg.key, fg)
    mgr.activeTabBySession.set('s1', 'fg-1')

    const slept = await mgr.sweepIdleTabs(now)
    assert.equal(slept, true)
    assert.equal(closedBg, true, 'background idle tab must hibernate')
    assert.equal(closedFg, false, 'active tab must stay alive')
    const summaries = mgr.listTabSummaries('s1')
    assert.equal(summaries.length, 2)
    const sleptSummary = summaries.find((t) => t.tabId === 'bg-1')
    assert.equal(sleptSummary?.sleeping, true)
    assert.equal(sleptSummary?.title, 'BG Tab')
  } finally {
    await mgr.dispose()
    rmSync(dir, { recursive: true, force: true })
  }
})
