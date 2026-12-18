/** Manages Playwright Chromium lifecycle, per-session BrowserContexts, and ManagedTabs. */

import { chromium, type Browser, type BrowserContext, type CDPSession, type Page } from 'playwright-core'
import {
  DEFAULT_PILOT_SETTINGS,
  type ActionLogEntry,
  type ActionLogKind,
  type BrowserDetectResult,
  type ControlMode,
  type CursorEventPayload,
  type HudState,
  type PilotBrowserSettings,
  type TabNavState,
} from '../shared/protocol.ts'
import { abortReasonOf, raceWithSignal, throwIfAborted } from './abort-utils.ts'
import { detectLocalBrowser } from './browser-detect.ts'
import type { SnapshotRefTarget } from './dom-snapshot.ts'
import { ScreencastController } from './screencast-service.ts'
import type { SettingsStore } from './settings-store.ts'
import { extractHostLabel, normalizeAddressInput } from './url-utils.ts'

export interface ManagedTab {
  readonly key: string
  readonly sessionId: string
  readonly tabId: string
  readonly page: Page
  readonly cdp: CDPSession
  readonly screencast: ScreencastController
  readonly refMap: Map<string, SnapshotRefTarget>
  readonly resumeWaiters: Set<() => void>
  readonly actionLog: ActionLogEntry[]
  pausedByUser: boolean
  cursorPos: { x: number; y: number }
  viewport: { width: number; height: number; dpr: number }
  navState: TabNavState
  hud: HudState
  onNavState?: (state: TabNavState) => void
  onHudState?: (hud: HudState) => void
  onCursorEvent?: (cursor: CursorEventPayload) => void
  onActionLog?: (entries: readonly ActionLogEntry[]) => void
  onFrame?: (frame: Uint8Array) => void
}

const DEFAULT_VIEWPORT = { width: 800, height: 720, dpr: 1 }

function clampViewport(width?: number, height?: number, dpr?: number): { width: number; height: number; dpr: number } {
  const w = Number.isFinite(width) ? Math.max(320, Math.min(1920, Math.round(width!))) : DEFAULT_VIEWPORT.width
  const h = Number.isFinite(height) ? Math.max(240, Math.min(1440, Math.round(height!))) : DEFAULT_VIEWPORT.height
  const d = Number.isFinite(dpr) ? Math.max(1, Math.min(2, Number(dpr!))) : DEFAULT_VIEWPORT.dpr
  return { width: w, height: h, dpr: d }
}

export class BrowserSessionManager {
  private browser: Browser | null = null
  private launching: Promise<Browser> | null = null
  private readonly contexts = new Map<string, BrowserContext>()
  private readonly tabs = new Map<string, ManagedTab>()
  private readonly activeTabBySession = new Map<string, string>()
  private readonly settingsStore?: SettingsStore
  private actionSeq = 0
  private disposed = false
  onRevealTab?: (sessionId: string, tabId: string, url?: string) => void

  constructor(settingsStore?: SettingsStore) {
    this.settingsStore = settingsStore
  }

  getSettings(): PilotBrowserSettings {
    return this.settingsStore?.get() ?? DEFAULT_PILOT_SETTINGS
  }

  detectBrowser(): BrowserDetectResult {
    return detectLocalBrowser(this.getSettings().executablePath)
  }

  async applySettings(next: PilotBrowserSettings, prev: PilotBrowserSettings): Promise<void> {
    if (next.executablePath !== prev.executablePath || next.proxyServer !== prev.proxyServer) {
      for (const tab of [...this.tabs.values()]) {
        await tab.screencast.dispose().catch(() => undefined)
        if (!tab.page.isClosed()) await tab.page.close().catch(() => undefined)
      }
      this.tabs.clear()
      for (const ctx of [...this.contexts.values()]) {
        await ctx.close().catch(() => undefined)
      }
      this.contexts.clear()
      if (this.browser) {
        await this.browser.close().catch(() => undefined)
        this.browser = null
      }
      return
    }
    if (next.screencastQuality !== prev.screencastQuality) {
      for (const tab of this.tabs.values()) {
        tab.screencast.scheduleRestart()
      }
    }
  }

  private async ensureBrowser(signal?: AbortSignal): Promise<Browser> {
    throwIfAborted(signal)
    if (this.disposed) {
      throw new Error('BrowserSessionManager has been disposed')
    }
    if (this.browser && this.browser.isConnected()) {
      return this.browser
    }
    if (!this.launching) {
      this.launching = (async () => {
        const settings = this.getSettings()
        const detected = this.detectBrowser()
        if (!detected.found || !detected.executablePath) {
          throw new Error(`未检测到本机 Chrome/Edge/Chromium，请先安装：${detected.installCommand}`)
        }
        const proxy = settings.proxyServer.trim()
        const browser = await chromium.launch({
          executablePath: detected.executablePath,
          headless: true,
          ...(proxy ? { proxy: { server: proxy } } : {}),
          args: [
            '--disable-blink-features=AutomationControlled',
            '--no-first-run',
            '--no-default-browser-check',
          ],
        })
        browser.on('disconnected', () => {
          if (this.browser === browser) {
            this.browser = null
          }
          this.contexts.clear()
          this.tabs.clear()
        })
        this.browser = browser
        return browser
      })()
      this.launching.finally(() => {
        this.launching = null
      }).catch(() => undefined)
    }

    return raceWithSignal(this.launching, signal)
  }

  private async ensureContext(sessionId: string, signal?: AbortSignal): Promise<BrowserContext> {
    throwIfAborted(signal)
    const existing = this.contexts.get(sessionId)
    if (existing) return existing
    const browser = await this.ensureBrowser(signal)
    const context = await raceWithSignal(
      browser.newContext({
        viewport: { width: DEFAULT_VIEWPORT.width, height: DEFAULT_VIEWPORT.height },
        deviceScaleFactor: 1,
        ignoreHTTPSErrors: true,
      }),
      signal,
    )
    context.on('close', () => {
      this.contexts.delete(sessionId)
    })
    this.contexts.set(sessionId, context)
    return context
  }

  async ensureTab(
    sessionId: string,
    tabId: string,
    viewport?: { width?: number; height?: number; dpr?: number },
    signal?: AbortSignal,
  ): Promise<ManagedTab> {
    throwIfAborted(signal)
    const key = `${sessionId}:${tabId}`
    const existing = this.tabs.get(key)
    if (existing && !existing.page.isClosed()) {
      if (viewport) {
        await this.resize(existing, viewport.width, viewport.height, viewport.dpr)
      }
      return existing
    }

    const vp = clampViewport(viewport?.width, viewport?.height, viewport?.dpr)
    const context = await this.ensureContext(sessionId, signal)
    const page = await raceWithSignal(context.newPage(), signal)
    await raceWithSignal(page.setViewportSize({ width: vp.width, height: vp.height }), signal)
    const cdp = await raceWithSignal(context.newCDPSession(page), signal)

    let managed!: ManagedTab

    const screencast = new ScreencastController({
      cdp,
      getViewport: () => ({ width: managed.viewport.width, height: managed.viewport.height }),
      getQuality: () => this.getSettings().screencastQuality,
      onFrame: (frame) => {
        managed.onFrame?.(frame)
      },
    })

    managed = {
      key,
      sessionId,
      tabId,
      page,
      cdp,
      screencast,
      refMap: new Map(),
      resumeWaiters: new Set(),
      actionLog: [],
      pausedByUser: false,
      cursorPos: { x: Math.round(vp.width / 2), y: Math.round(vp.height / 2) },
      viewport: vp,
      navState: {
        url: '',
        title: 'Pilot Browser',
        loading: false,
        canGoBack: false,
        canGoForward: false,
      },
      hud: {
        phase: 'idle',
        label: '就绪 · 自由浏览模式',
        controlMode: 'human',
      },
    }

    const refreshHistory = async (): Promise<{ canGoBack: boolean; canGoForward: boolean }> => {
      try {
        const hist = await cdp.send('Page.getNavigationHistory') as {
          currentIndex: number
          entries: unknown[]
        }
        return {
          canGoBack: hist.currentIndex > 0,
          canGoForward: hist.currentIndex >= 0 && hist.currentIndex < hist.entries.length - 1,
        }
      } catch {
        return { canGoBack: managed.navState.canGoBack, canGoForward: managed.navState.canGoForward }
      }
    }

    const syncNavState = async (loadingOverride?: boolean, errorOverride?: string): Promise<void> => {
      if (page.isClosed()) return
      const rawUrl = page.url()
      const url = rawUrl === 'about:blank' ? '' : rawUrl
      let title = ''
      try {
        title = await page.title()
      } catch {
        title = ''
      }
      const hist = await refreshHistory()
      managed.navState = {
        url,
        title: title || extractHostLabel(url),
        loading: loadingOverride ?? managed.navState.loading,
        canGoBack: hist.canGoBack,
        canGoForward: hist.canGoForward,
        ...(errorOverride ? { error: errorOverride } : {}),
      }
      managed.onNavState?.(managed.navState)
    }

    page.on('framenavigated', (frame) => {
      if (frame === page.mainFrame()) {
        void syncNavState()
      }
    })
    page.on('domcontentloaded', () => {
      void syncNavState(false)
      void screencast.captureSnapshotFrame()
    })
    page.on('load', () => {
      void syncNavState(false)
      void screencast.captureSnapshotFrame()
      if (managed.hud.phase === 'navigating') {
        this.setHud(managed, 'idle', '就绪 · 自由浏览模式', managed.hud.controlMode)
      }
    })
    page.on('popup', (popup) => {
      void (async () => {
        try {
          await popup.waitForLoadState('domcontentloaded', { timeout: 3000 }).catch(() => undefined)
          const targetUrl = popup.url()
          await popup.close().catch(() => undefined)
          if (targetUrl && targetUrl !== 'about:blank') {
            await this.navigate(managed, targetUrl)
          }
        } catch {
          // ignore popup errors
        }
      })()
    })
    page.on('close', () => {
      this.tabs.delete(key)
      void screencast.dispose()
    })

    this.tabs.set(key, managed)
    this.activeTabBySession.set(sessionId, tabId)
    await screencast.start()
    return managed
  }

  getTab(sessionId: string, tabId: string): ManagedTab | undefined {
    return this.tabs.get(`${sessionId}:${tabId}`)
  }

  getActiveTab(sessionId: string): ManagedTab | undefined {
    const activeId = this.activeTabBySession.get(sessionId)
    if (activeId) {
      const tab = this.tabs.get(`${sessionId}:${activeId}`)
      if (tab && !tab.page.isClosed()) return tab
    }
    for (const tab of this.tabs.values()) {
      if (tab.sessionId === sessionId && !tab.page.isClosed()) {
        this.activeTabBySession.set(sessionId, tab.tabId)
        return tab
      }
    }
    return undefined
  }

  async ensureActiveTab(sessionId: string, tabId?: string, signal?: AbortSignal): Promise<ManagedTab> {
    if (tabId) {
      return this.ensureTab(sessionId, tabId, undefined, signal)
    }
    const active = this.getActiveTab(sessionId)
    if (active) return active
    return this.ensureTab(sessionId, 'pilot-main', undefined, signal)
  }

  setActiveTab(sessionId: string, tabId: string): ManagedTab | undefined {
    const tab = this.getTab(sessionId, tabId)
    if (!tab || tab.page.isClosed()) return undefined
    this.activeTabBySession.set(sessionId, tabId)
    return tab
  }

  listTabs(sessionId: string): Array<{ tabId: string; url: string; title: string; active: boolean }> {
    const activeId = this.activeTabBySession.get(sessionId)
    const out: Array<{ tabId: string; url: string; title: string; active: boolean }> = []
    for (const tab of this.tabs.values()) {
      if (tab.sessionId === sessionId && !tab.page.isClosed()) {
        out.push({
          tabId: tab.tabId,
          url: tab.navState.url,
          title: tab.navState.title,
          active: tab.tabId === activeId,
        })
      }
    }
    return out
  }

  emitCursor(tab: ManagedTab, cursor: CursorEventPayload): void {
    tab.cursorPos = { x: cursor.x, y: cursor.y }
    tab.onCursorEvent?.(cursor)
  }

  getSessionTabs(sessionId: string): ManagedTab[] {
    const out: ManagedTab[] = []
    for (const tab of this.tabs.values()) {
      if (tab.sessionId === sessionId && !tab.page.isClosed()) {
        out.push(tab)
      }
    }
    return out
  }

  notifyRevealTab(sessionId: string, tabId: string, url?: string): void {
    this.onRevealTab?.(sessionId, tabId, url)
  }

  recordAction(tab: ManagedTab, kind: ActionLogKind, text: string, detail?: string): void {
    this.actionSeq += 1
    const entry: ActionLogEntry = {
      id: `act-${this.actionSeq}`,
      ts: Date.now(),
      kind,
      text,
      ...(detail ? { detail } : {}),
    }
    tab.actionLog.push(entry)
    if (tab.actionLog.length > 15) {
      tab.actionLog.splice(0, tab.actionLog.length - 15)
    }
    tab.onActionLog?.([...tab.actionLog])
  }

  setPausedByUser(tab: ManagedTab, paused: boolean, note?: string): void {
    if (paused) {
      tab.pausedByUser = true
      this.emitCursor(tab, { action: 'hide', x: tab.cursorPos.x, y: tab.cursorPos.y })
      this.setHud(tab, 'paused_by_user', '已由您接管 · AI 已暂停', 'human')
      this.recordAction(tab, 'human', '用户接管浏览器控制')
      return
    }
    tab.pausedByUser = false
    for (const wake of [...tab.resumeWaiters]) {
      wake()
    }
    tab.resumeWaiters.clear()
    this.setHud(tab, 'idle', '已交回 AI 继续执行', 'ai', note)
    this.recordAction(tab, 'human', '交回 AI 继续执行', note)
  }

  waitIfPaused(tab: ManagedTab, signal?: AbortSignal): Promise<void> {
    if (!tab.pausedByUser) return Promise.resolve()
    if (signal?.aborted) {
      return Promise.reject(abortReasonOf(signal))
    }
    return new Promise((resolve, reject) => {
      const wake = (): void => {
        signal?.removeEventListener('abort', onAbort)
        resolve()
      }
      const onAbort = (): void => {
        tab.resumeWaiters.delete(wake)
        reject(abortReasonOf(signal))
      }
      tab.resumeWaiters.add(wake)
      signal?.addEventListener('abort', onAbort, { once: true })
    })
  }

  setHud(
    tab: ManagedTab,
    phase: HudState['phase'],
    label: string,
    controlMode: ControlMode = tab.hud.controlMode,
    detail?: string,
  ): void {
    tab.hud = {
      phase,
      label,
      controlMode,
      ...(detail ? { detail } : {}),
      pausedByUser: tab.pausedByUser,
    }
    tab.onHudState?.(tab.hud)
  }

  async navigate(tab: ManagedTab, rawInput: string, signal?: AbortSignal): Promise<void> {
    throwIfAborted(signal)
    const normalized = normalizeAddressInput(rawInput, this.getSettings().searchEngine)
    if (!normalized.ok) {
      tab.navState = { ...tab.navState, loading: false, error: normalized.reason }
      tab.onNavState?.(tab.navState)
      return
    }
    const targetUrl = normalized.url
    const hostLabel = extractHostLabel(targetUrl)
    tab.navState = { ...tab.navState, url: targetUrl, loading: true, error: undefined }
    tab.onNavState?.(tab.navState)
    this.setHud(tab, 'navigating', `正在打开 ${hostLabel}…`)

    try {
      await raceWithSignal(
        tab.page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 }),
        signal,
        () => {
          void tab.cdp.send('Page.stopLoading').catch(() => undefined)
        },
      )
      await raceWithSignal(tab.screencast.captureSnapshotFrame(), signal)
      const title = await tab.page.title().catch(() => '')
      const hist = await tab.cdp.send('Page.getNavigationHistory').catch(() => null) as {
        currentIndex: number
        entries: unknown[]
      } | null
      tab.navState = {
        url: tab.page.url() === 'about:blank' ? targetUrl : tab.page.url(),
        title: title || hostLabel,
        loading: false,
        canGoBack: hist ? hist.currentIndex > 0 : tab.navState.canGoBack,
        canGoForward: hist ? hist.currentIndex < hist.entries.length - 1 : tab.navState.canGoForward,
      }
      tab.onNavState?.(tab.navState)
      this.setHud(tab, 'idle', '就绪 · 自由浏览模式')
    } catch (err) {
      if (signal?.aborted) {
        tab.navState = { ...tab.navState, loading: false }
        tab.onNavState?.(tab.navState)
        this.setHud(tab, 'idle', '操作已取消')
        throw err
      }
      const msg = err instanceof Error ? err.message : String(err)
      tab.navState = { ...tab.navState, loading: false, error: `加载失败：${msg}` }
      tab.onNavState?.(tab.navState)
      this.setHud(tab, 'idle', '页面加载出错')
    }
  }

  async goBack(tab: ManagedTab): Promise<void> {
    try {
      await tab.page.goBack({ waitUntil: 'domcontentloaded', timeout: 15_000 })
      await tab.screencast.captureSnapshotFrame()
    } catch {
      // ignore if cannot go back
    }
  }

  async goForward(tab: ManagedTab): Promise<void> {
    try {
      await tab.page.goForward({ waitUntil: 'domcontentloaded', timeout: 15_000 })
      await tab.screencast.captureSnapshotFrame()
    } catch {
      // ignore if cannot go forward
    }
  }

  async reload(tab: ManagedTab): Promise<void> {
    const url = tab.navState.url || tab.page.url()
    if (!url || url === 'about:blank') return
    tab.navState = { ...tab.navState, loading: true, error: undefined }
    tab.onNavState?.(tab.navState)
    this.setHud(tab, 'navigating', `正在刷新 ${extractHostLabel(url)}…`)
    try {
      await tab.page.reload({ waitUntil: 'domcontentloaded', timeout: 30_000 })
      await tab.screencast.captureSnapshotFrame()
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      tab.navState = { ...tab.navState, loading: false, error: `刷新失败：${msg}` }
      tab.onNavState?.(tab.navState)
    } finally {
      tab.navState = { ...tab.navState, loading: false }
      tab.onNavState?.(tab.navState)
      this.setHud(tab, 'idle', '就绪 · 自由浏览模式')
    }
  }

  async stop(tab: ManagedTab): Promise<void> {
    try {
      await tab.cdp.send('Page.stopLoading')
    } catch {
      // ignore
    }
    tab.navState = { ...tab.navState, loading: false }
    tab.onNavState?.(tab.navState)
    this.setHud(tab, 'idle', '就绪 · 自由浏览模式')
  }

  async resize(tab: ManagedTab, width?: number, height?: number, dpr?: number): Promise<void> {
    const next = clampViewport(width, height, dpr)
    if (next.width === tab.viewport.width && next.height === tab.viewport.height && next.dpr === tab.viewport.dpr) {
      return
    }
    tab.viewport = next
    try {
      await tab.page.setViewportSize({ width: next.width, height: next.height })
      tab.screencast.scheduleRestart()
    } catch {
      // ignore if page closed
    }
  }

  async closeTab(sessionId: string, tabId: string): Promise<void> {
    const key = `${sessionId}:${tabId}`
    const tab = this.tabs.get(key)
    if (!tab) return
    this.tabs.delete(key)
    await tab.screencast.dispose()
    if (!tab.page.isClosed()) {
      await tab.page.close().catch(() => undefined)
    }
  }

  async closeSession(sessionId: string): Promise<void> {
    for (const tab of [...this.tabs.values()]) {
      if (tab.sessionId === sessionId) {
        await this.closeTab(sessionId, tab.tabId)
      }
    }
    const ctx = this.contexts.get(sessionId)
    if (ctx) {
      this.contexts.delete(sessionId)
      await ctx.close().catch(() => undefined)
    }
  }

  stats(): { connected: boolean; contexts: number; tabs: number } {
    return {
      connected: Boolean(this.browser?.isConnected()),
      contexts: this.contexts.size,
      tabs: this.tabs.size,
    }
  }

  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    for (const tab of [...this.tabs.values()]) {
      await tab.screencast.dispose().catch(() => undefined)
      if (!tab.page.isClosed()) {
        await tab.page.close().catch(() => undefined)
      }
    }
    this.tabs.clear()
    for (const ctx of [...this.contexts.values()]) {
      await ctx.close().catch(() => undefined)
    }
    this.contexts.clear()
    if (this.browser) {
      await this.browser.close().catch(() => undefined)
      this.browser = null
    }
  }
}
