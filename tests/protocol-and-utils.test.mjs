import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

import {
  decodeScreencastFrame,
  encodeScreencastFrame,
  FRAME_FORMAT_JPEG,
} from '../src/shared/protocol.ts'
import { normalizeAddressInput, extractHostLabel, unwrapRedirectUrl, isRedirectTrampolineUrl } from '../src/host/url-utils.ts'
import { computeFittedStageSize, computeRemoteViewport } from '../src/client/viewport-layout.ts'
import { detectLocalBrowser } from '../src/host/browser-detect.ts'
import { PILOT_TOOL_NAMES } from '../src/host/pilot-tools.ts'
import { AgentStatusTracker } from '../src/host/agent-status-tracker.ts'
import { BrowserInstaller, parseInstallPercent } from '../src/host/browser-installer.ts'
import { checkLocalAccess } from '../src/host/local-auth.ts'
import { SettingsStore } from '../src/host/settings-store.ts'
import { abortReasonOf, raceWithSignal } from '../src/host/abort-utils.ts'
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

test('host apply registers all 11 pilot_browser_* tools and disposes cleanly', async () => {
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
  assert.equal(registeredTools.size, 11)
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

test('SettingsStore persists, clamps, and resets settings cleanly', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dpb-settings-'))
  try {
    const file = join(dir, 'settings.json')
    const store = new SettingsStore(file)
    assert.equal(store.get().homepage, 'https://www.bing.com')
    assert.equal(store.get().viewportMode, 'desktop')
    const updated = store.update({
      homepage: 'github.com',
      searchEngine: 'google',
      viewportMode: 'responsive',
      screencastQuality: 120,
      showVirtualCursor: false,
    })
    assert.equal(updated.homepage, 'https://github.com/')
    assert.equal(updated.searchEngine, 'google')
    assert.equal(updated.viewportMode, 'responsive')
    assert.equal(updated.screencastQuality, 95)
    assert.equal(updated.showVirtualCursor, false)

    const reloaded = new SettingsStore(file)
    assert.equal(reloaded.get().homepage, 'https://github.com/')
    assert.equal(reloaded.get().viewportMode, 'responsive')
    assert.equal(reloaded.get().screencastQuality, 95)

    const reset = reloaded.reset()
    assert.equal(reset.homepage, 'https://www.bing.com/')
    assert.equal(reset.viewportMode, 'desktop')
    assert.equal(reset.showVirtualCursor, true)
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
    const isSelect = h.type === 'select'
    const nextVal = isRange
      ? '90'
      : isSelect
        ? (h.props.value === 'desktop' ? 'responsive' : 'baidu')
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
  assert.equal(settingsState.screencastQuality, 90)
  assert.equal(settingsState.showVirtualCursor, false)
  assert.equal(settingsState.showStatusHud, false)
  assert.equal(settingsState.autoRevealSidebar, false)
})

test('abortReasonOf & raceWithSignal preserve DSH plain AgentCancelCause object verbatim', async () => {
  const ac = new AbortController()
  const cause = { kind: 'user' }
  const p = raceWithSignal(new Promise(() => {}), ac.signal)
  setTimeout(() => ac.abort(cause), 20)
  await assert.rejects(p, (err) => err === cause)
  assert.equal(abortReasonOf(ac.signal), cause)
})
