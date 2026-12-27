/** Manages Playwright Chromium lifecycle, per-session BrowserContexts, and ManagedTabs. */

import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { chromium, type Browser, type BrowserContext, type CDPSession, type Page } from 'playwright-core'
import {
  DEFAULT_PILOT_SETTINGS,
  type ActionLogEntry,
  type ActionLogKind,
  type BrowserDetectResult,
  type ControlMode,
  type CookieDomainSummary,
  type CursorEventPayload,
  type DialogKind,
  type DoctorReport,
  type DownloadItemSummary,
  type DroppedFilePayload,
  type HudState,
  type PendingDialogInfo,
  type PilotBrowserSettings,
  type TabNavState,
  type TabSummary,
} from '../shared/protocol.ts'
import { abortReasonOf, raceWithSignal, throwIfAborted } from './abort-utils.ts'
import type { BookmarksHistoryStore } from './bookmarks-history-store.ts'
import { detectLocalBrowser } from './browser-detect.ts'
import { TabDiagnosticsCollector } from './diagnostics-collector.ts'
import type { LastSnapshotState, SnapshotRefTarget } from './dom-snapshot.ts'
import { ScreencastController } from './screencast-service.ts'
import {
  defaultDownloadsDir,
  defaultProfileRootDir,
  defaultUploadsDir,
  sanitizeProfileSegment,
  type SettingsStore,
} from './settings-store.ts'
import {
  extractHostLabel,
  isBlockedTrackerOrAdUrl,
  isLoopbackHttpUrl,
  isRedirectTrampolineUrl,
  normalizeAddressInput,
  unwrapRedirectUrl,
} from './url-utils.ts'

export interface TabEventListener {
  readonly onNavState?: (state: TabNavState) => void
  readonly onHudState?: (hud: HudState) => void
  readonly onCursorEvent?: (cursor: CursorEventPayload) => void
  readonly onActionLog?: (entries: readonly ActionLogEntry[]) => void
  readonly onDialogState?: (dialog: PendingDialogInfo | null) => void
  readonly onErrorCount?: (count: number) => void
  readonly onDownloads?: (downloads: readonly DownloadItemSummary[]) => void
  readonly onFrame?: (frame: Uint8Array) => void
}

export interface PendingDialogEntry {
  readonly info: PendingDialogInfo
  readonly resolve: (accept: boolean, promptText?: string) => Promise<void>
}

export interface DownloadRecord {
  readonly id: string
  readonly filename: string
  readonly path: string
  readonly url: string
  readonly status: 'completed' | 'failed'
  readonly bytes?: number
  readonly error?: string
  readonly ts: number
}

export interface ManagedTab {
  readonly key: string
  readonly sessionId: string
  readonly tabId: string
  readonly context: BrowserContext
  readonly openerTabId?: string
  readonly page: Page
  readonly cdp: CDPSession
  readonly screencast: ScreencastController
  readonly diagnostics: TabDiagnosticsCollector
  readonly downloads: DownloadRecord[]
  readonly refMap: Map<string, SnapshotRefTarget>
  readonly resumeWaiters: Set<() => void>
  readonly dialogWaiters: Set<() => void>
  readonly actionLog: ActionLogEntry[]
  readonly listeners: Set<TabEventListener>
  snapshotRev: number
  nextRefId: number
  lastSnapshot?: LastSnapshotState
  lastScroll?: { readonly x: number; readonly y: number }
  cdpDomainsEnabled?: boolean
  lastActivityAt: number
  pausedByUser: boolean
  pendingDialog: PendingDialogEntry | null
  cursorPos: { x: number; y: number }
  lastCursor?: CursorEventPayload
  viewport: { width: number; height: number; dpr: number }
  stageSize?: { readonly width: number; readonly height: number }
  navState: TabNavState
  hud: HudState
  onNavState?: (state: TabNavState) => void
  onHudState?: (hud: HudState) => void
  onCursorEvent?: (cursor: CursorEventPayload) => void
  onActionLog?: (entries: readonly ActionLogEntry[]) => void
  onFrame?: (frame: Uint8Array) => void
}

const DEFAULT_VIEWPORT = { width: 1366, height: 900, dpr: 1 }

function clampViewport(width?: number, height?: number, dpr?: number): { width: number; height: number; dpr: number } {
  const w = Number.isFinite(width) ? Math.max(320, Math.min(1920, Math.round(width!))) : DEFAULT_VIEWPORT.width
  const h = Number.isFinite(height) ? Math.max(240, Math.min(2000, Math.round(height!))) : DEFAULT_VIEWPORT.height
  const d = Number.isFinite(dpr) ? Math.max(1, Math.min(2, Number(dpr!))) : DEFAULT_VIEWPORT.dpr
  return { width: w, height: h, dpr: d }
}

function extractChromeMajorVersion(rawVersion: string): string {
  const match = /^(\d+)/.exec(rawVersion.trim())
  return match ? match[1] : '136'
}

function buildRealisticUserAgent(major: string, platform = process.platform): string {
  if (platform === 'darwin') {
    return `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`
  }
  if (platform === 'linux') {
    return `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`
  }
  return `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`
}

function buildUserAgentMetadata(major: string, platform = process.platform) {
  const fullVersion = `${major}.0.0.0`
  const osName = platform === 'darwin' ? 'macOS' : platform === 'linux' ? 'Linux' : 'Windows'
  const osVersion = platform === 'darwin' ? '14.5.0' : platform === 'linux' ? '6.5.0' : '15.0.0'
  const arch = process.arch === 'arm64' ? 'arm' : 'x86'
  return {
    brands: [
      { brand: 'Chromium', version: major },
      { brand: 'Google Chrome', version: major },
      { brand: 'Not-A.Brand', version: '99' },
    ],
    fullVersionList: [
      { brand: 'Chromium', version: fullVersion },
      { brand: 'Google Chrome', version: fullVersion },
      { brand: 'Not-A.Brand', version: '99.0.0.0' },
    ],
    fullVersion,
    platform: osName,
    platformVersion: osVersion,
    architecture: arch,
    model: '',
    mobile: false,
    bitness: '64',
    wow64: false,
  }
}

export function buildChromiumLaunchArgs(opts?: {
  readonly platform?: string
  readonly isRoot?: boolean
  readonly inContainer?: boolean
}): string[] {
  const args = [
    '--disable-blink-features=AutomationControlled',
    '--no-first-run',
    '--no-default-browser-check',
    '--autoplay-policy=document-user-activation-required',
    '--lang=zh-CN',
  ]
  const platform = opts?.platform ?? process.platform
  const isRoot = opts?.isRoot ?? (typeof process.getuid === 'function' && process.getuid() === 0)
  const inContainer = opts?.inContainer ?? existsSync('/.dockerenv')
  if (platform === 'linux' && (isRoot || inContainer)) {
    args.push('--no-sandbox', '--disable-setuid-sandbox')
  }
  return args
}

function isPhaseBusy(phase: HudState['phase']): boolean {
  return phase === 'thinking' || phase === 'observing' || phase === 'acting' || phase === 'navigating'
}

export class BrowserSessionManager {
  private browser: Browser | null = null
  private externalCdpBrowser: Browser | null = null
  private launching: Promise<Browser> | null = null
  private sharedPersistentContext: BrowserContext | null = null
  private creatingSharedContext: Promise<BrowserContext> | null = null
  private readonly claimedInitialPages = new WeakSet<Page>()
  private readonly managedPages = new WeakSet<Page>()
  private readonly adBlockContexts = new WeakSet<BrowserContext>()
  private readonly contexts = new Map<string, BrowserContext>()
  private readonly creatingContexts = new Map<string, Promise<BrowserContext>>()
  private readonly tabs = new Map<string, ManagedTab>()
  private readonly creatingTabs = new Map<string, Promise<ManagedTab>>()
  private readonly activeTabBySession = new Map<string, string>()
  private readonly lastKnownUrlByTab = new Map<string, string>()
  private readonly sleepingTabs = new Map<string, { readonly sessionId: string; readonly tabId: string; readonly url: string; readonly title: string }>()
  private readonly turnEpochBySession = new Map<string, number>()
  private readonly revealedEpochBySession = new Map<string, number>()
  private revealSeq = 0
  private readonly settingsStore?: SettingsStore
  private readonly bookmarksHistory?: BookmarksHistoryStore
  private readonly profileRootDir: string
  private idleTimer: ReturnType<typeof setInterval> | null = null
  private intentionalReset = false
  private actionSeq = 0
  private dialogSeq = 0
  private popupSeq = 0
  private disposed = false
  onRevealTab?: (sessionId: string, tabId: string, url?: string, revealSeq?: number) => void
  onActiveTabChanged?: (sessionId: string, tab: ManagedTab) => void
  onTabsChanged?: (sessionId: string, tabs: readonly TabSummary[], activeTabId: string | null) => void

  constructor(
    settingsStore?: SettingsStore,
    profileRootDir = defaultProfileRootDir(),
    bookmarksHistory?: BookmarksHistoryStore,
  ) {
    this.settingsStore = settingsStore
    this.profileRootDir = profileRootDir
    this.bookmarksHistory = bookmarksHistory
    this.idleTimer = setInterval(() => {
      void this.sweepIdleTabs()
    }, 60_000)
    this.idleTimer.unref?.()
  }

  touchTab(tab: ManagedTab): void {
    tab.lastActivityAt = Date.now()
  }

  async sweepIdleTabs(now = Date.now()): Promise<boolean> {
    if (this.disposed || this.tabs.size === 0) return false
    const sleepMin = this.getSettings().idleSleepMinutes
    if (!Number.isFinite(sleepMin) || sleepMin <= 0) return false
    const thresholdMs = sleepMin * 60_000

    let hibernatedAny = false
    const affectedSessions = new Set<string>()
    for (const [key, tab] of [...this.tabs.entries()]) {
      if (isPhaseBusy(tab.hud.phase)) continue
      if (tab.pendingDialog) continue
      if (this.hasTabListeners(tab)) continue
      if (tab.tabId === this.activeTabBySession.get(tab.sessionId)) continue
      if (now - tab.lastActivityAt < thresholdMs) continue
      const url = tab.navState.url || this.lastKnownUrlByTab.get(key) || ''
      const title = tab.navState.title || extractHostLabel(url)
      this.sleepingTabs.set(key, { sessionId: tab.sessionId, tabId: tab.tabId, url, title })
      this.tabs.delete(key)
      affectedSessions.add(tab.sessionId)
      hibernatedAny = true
      await tab.screencast.dispose().catch(() => undefined)
      await tab.page.close().catch(() => undefined)
    }
    for (const sid of affectedSessions) {
      this.emitTabsState(sid)
    }

    if (this.tabs.size === 0) return hibernatedAny
    for (const tab of this.tabs.values()) {
      if (isPhaseBusy(tab.hud.phase)) return hibernatedAny
      if (tab.pendingDialog) return hibernatedAny
      if (this.hasTabListeners(tab)) return hibernatedAny
      if (now - tab.lastActivityAt < thresholdMs) return hibernatedAny
    }

    for (const tab of this.tabs.values()) {
      const url = tab.navState.url || this.lastKnownUrlByTab.get(tab.key) || ''
      const title = tab.navState.title || extractHostLabel(url)
      this.sleepingTabs.set(tab.key, { sessionId: tab.sessionId, tabId: tab.tabId, url, title })
    }
    this.intentionalReset = true
    try {
      await this.resetAllBrowsers()
    } finally {
      this.intentionalReset = false
    }
    return true
  }

  getDoctorReport(version: string): DoctorReport {
    const settings = this.getSettings()
    const browser = this.detectBrowser()
    const profileDir = this.getProfileDir()
    let profileDirWritable = true
    if (settings.profileMode !== 'ephemeral') {
      try {
        mkdirSync(profileDir, { recursive: true })
        profileDirWritable = true
      } catch {
        profileDirWritable = false
      }
    }
    const warnings: string[] = []
    if (!browser.found && !settings.cdpEndpoint) {
      warnings.push(`未检测到本机 Chrome/Edge/Chromium，可一键下载或运行：${browser.installCommand}`)
    }
    if (!profileDirWritable) {
      warnings.push(`Profile 存储目录不可写：${profileDir}`)
    }
    return {
      ok: warnings.length === 0,
      version,
      nodeVersion: process.version,
      platform: process.platform,
      arch: process.arch,
      browser,
      profileMode: settings.profileMode,
      profileDir,
      profileDirWritable,
      headless: settings.headless,
      cdpEndpoint: settings.cdpEndpoint,
      screencastFormat: settings.screencastFormat,
      runtime: {
        connected: Boolean(this.browser?.isConnected() || this.externalCdpBrowser?.isConnected() || this.sharedPersistentContext || this.contexts.size > 0),
        contexts: this.getOpenContexts().length,
        tabs: this.tabs.size,
        sleepingTabs: this.sleepingTabs.size,
      },
      warnings,
    }
  }

  getProfileDir(): string {
    const mode = this.getSettings().profileMode
    if (mode === 'shared') return join(this.profileRootDir, sanitizeProfileSegment(this.getSettings().profileName))
    if (mode === 'session') return join(this.profileRootDir, 'sessions')
    return '(无痕临时模式)'
  }

  listNamedProfiles(): string[] {
    const set = new Set<string>(['default', sanitizeProfileSegment(this.getSettings().profileName)])
    try {
      if (existsSync(this.profileRootDir)) {
        for (const name of readdirSync(this.profileRootDir)) {
          if (name === 'sessions' || name.startsWith('.')) continue
          try {
            if (statSync(join(this.profileRootDir, name)).isDirectory()) {
              set.add(name)
            }
          } catch {
            // ignore
          }
        }
      }
    } catch {
      // ignore
    }
    return [...set].sort()
  }

  async prewarm(): Promise<void> {
    if (this.disposed) return
    const settings = this.getSettings()
    if (!settings.prewarmBrowser || settings.cdpEndpoint.trim()) return
    if (!this.detectBrowser().found) return
    try {
      if (settings.profileMode === 'shared') {
        await this.ensureSharedPersistentContext()
      } else {
        await this.ensureBrowser()
      }
    } catch {
      // best effort warmup
    }
  }

  private async attachAdBlockRoute(context: BrowserContext): Promise<void> {
    if (!this.getSettings().blockAds || this.adBlockContexts.has(context)) return
    this.adBlockContexts.add(context)
    try {
      await context.route('**/*', async (route) => {
        if (!this.getSettings().blockAds) {
          await route.continue().catch(() => undefined)
          return
        }
        const req = route.request()
        const url = req.url()
        if (req.resourceType() !== 'document' && !isLoopbackHttpUrl(url) && isBlockedTrackerOrAdUrl(url)) {
          await route.abort('blockedbyclient').catch(() => undefined)
          return
        }
        await route.continue().catch(() => undefined)
      })
    } catch {
      this.adBlockContexts.delete(context)
    }
  }

  getSettings(): PilotBrowserSettings {
    return this.settingsStore?.get() ?? DEFAULT_PILOT_SETTINGS
  }

  detectBrowser(): BrowserDetectResult {
    return detectLocalBrowser(this.getSettings().executablePath)
  }

  private async resetAllBrowsers(): Promise<void> {
    this.intentionalReset = true
    try {
      for (const tab of [...this.tabs.values()]) {
        if (tab.pendingDialog) {
          await tab.pendingDialog.resolve(false).catch(() => undefined)
          tab.pendingDialog = null
        }
        await tab.screencast.dispose().catch(() => undefined)
        if (this.managedPages.has(tab.page) && !tab.page.isClosed()) {
          await tab.page.close().catch(() => undefined)
        }
      }
      this.tabs.clear()
      this.activeTabBySession.clear()

      if (this.externalCdpBrowser) {
        // Disconnect from user's external Chrome/Edge without closing their browser/profile
        const ext = this.externalCdpBrowser
        this.externalCdpBrowser = null
        this.sharedPersistentContext = null
        this.contexts.clear()
        await ext.close().catch(() => undefined)
      }

      if (this.sharedPersistentContext) {
        const shared = this.sharedPersistentContext
        this.sharedPersistentContext = null
        await shared.close().catch(() => undefined)
      }
      for (const ctx of [...this.contexts.values()]) {
        await ctx.close().catch(() => undefined)
      }
      this.contexts.clear()
      if (this.browser) {
        await this.browser.close().catch(() => undefined)
        this.browser = null
      }
    } finally {
      this.intentionalReset = false
    }
  }

  async applySettings(next: PilotBrowserSettings, prev: PilotBrowserSettings): Promise<void> {
    if (
      next.executablePath !== prev.executablePath ||
      next.proxyServer !== prev.proxyServer ||
      next.profileMode !== prev.profileMode ||
      (next.profileMode === 'shared' && next.profileName !== prev.profileName) ||
      next.headless !== prev.headless ||
      next.cdpEndpoint !== prev.cdpEndpoint
    ) {
      await this.resetAllBrowsers()
      return
    }
    if (next.blockAds && !prev.blockAds) {
      for (const ctx of this.getOpenContexts()) {
        void this.attachAdBlockRoute(ctx)
      }
    }
    if (next.prewarmBrowser && !prev.prewarmBrowser) {
      void this.prewarm()
    }
    if (
      next.screencastQuality !== prev.screencastQuality ||
      next.screencastFormat !== prev.screencastFormat
    ) {
      for (const tab of this.tabs.values()) {
        tab.screencast.scheduleRestart()
      }
    }
  }

  private async launchPersistent(userDataDir: string): Promise<BrowserContext> {
    const settings = this.getSettings()
    const detected = this.detectBrowser()
    if (!detected.found || !detected.executablePath) {
      throw new Error(`未检测到本机 Chrome/Edge/Chromium，请先安装：${detected.installCommand}`)
    }
    mkdirSync(userDataDir, { recursive: true })
    const proxy = settings.proxyServer.trim()
    const provisionalUa = buildRealisticUserAgent('136')
    const context = await chromium.launchPersistentContext(userDataDir, {
      executablePath: detected.executablePath,
      headless: settings.headless,
      ...(proxy ? { proxy: { server: proxy } } : {}),
      args: buildChromiumLaunchArgs(),
      viewport: { width: DEFAULT_VIEWPORT.width, height: DEFAULT_VIEWPORT.height },
      deviceScaleFactor: 1,
      ignoreHTTPSErrors: true,
      userAgent: provisionalUa,
      locale: 'zh-CN',
      extraHTTPHeaders: {
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
      },
    })
    await this.attachAdBlockRoute(context)
    return context
  }

  private async ensureExternalCdpContext(endpoint: string, signal?: AbortSignal): Promise<BrowserContext> {
    throwIfAborted(signal)
    if (this.externalCdpBrowser && this.externalCdpBrowser.isConnected()) {
      const existing = this.externalCdpBrowser.contexts()[0]
      if (existing) return existing
      return this.externalCdpBrowser.newContext()
    }
    const browser = await raceWithSignal(chromium.connectOverCDP(endpoint), signal)
    browser.on('disconnected', () => {
      if (this.externalCdpBrowser === browser) {
        this.externalCdpBrowser = null
      }
      if (!this.disposed && !this.intentionalReset) {
        this.tabs.clear()
      }
    })
    this.externalCdpBrowser = browser
    return browser.contexts()[0] ?? (await browser.newContext())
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
          headless: settings.headless,
          ...(proxy ? { proxy: { server: proxy } } : {}),
          args: buildChromiumLaunchArgs(),
        })
        browser.on('disconnected', () => {
          if (this.browser === browser) {
            this.browser = null
          }
          this.contexts.clear()
          for (const [k, t] of [...this.tabs.entries()]) {
            if (t.context !== this.sharedPersistentContext) {
              this.tabs.delete(k)
            }
          }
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

  private async ensureSharedPersistentContext(signal?: AbortSignal): Promise<BrowserContext> {
    throwIfAborted(signal)
    if (this.disposed) {
      throw new Error('BrowserSessionManager has been disposed')
    }
    if (this.sharedPersistentContext) {
      return this.sharedPersistentContext
    }
    if (!this.creatingSharedContext) {
      this.creatingSharedContext = (async () => {
        const dir = join(this.profileRootDir, sanitizeProfileSegment(this.getSettings().profileName))
        const context = await this.launchPersistent(dir)
        context.on('close', () => {
          if (this.sharedPersistentContext === context) {
            this.sharedPersistentContext = null
          }
          const affectedSessions = new Set<string>()
          for (const [k, t] of [...this.tabs.entries()]) {
            if (t.context === context) {
              this.tabs.delete(k)
              affectedSessions.add(t.sessionId)
            }
          }
          for (const sid of affectedSessions) {
            this.emitTabsState(sid)
          }
        })
        this.sharedPersistentContext = context
        return context
      })()
      this.creatingSharedContext.finally(() => {
        this.creatingSharedContext = null
      }).catch(() => undefined)
    }
    return raceWithSignal(this.creatingSharedContext, signal)
  }

  private async ensureContext(sessionId: string, signal?: AbortSignal): Promise<BrowserContext> {
    throwIfAborted(signal)
    if (this.disposed) {
      throw new Error('BrowserSessionManager has been disposed')
    }
    const cdpEndpoint = this.getSettings().cdpEndpoint.trim()
    if (cdpEndpoint) {
      return this.ensureExternalCdpContext(cdpEndpoint, signal)
    }
    const mode = this.getSettings().profileMode
    if (mode === 'shared') {
      return this.ensureSharedPersistentContext(signal)
    }

    const existing = this.contexts.get(sessionId)
    if (existing) return existing
    let pending = this.creatingContexts.get(sessionId)
    if (!pending) {
      pending = (async () => {
        let context: BrowserContext
        if (mode === 'session') {
          const dir = join(this.profileRootDir, 'sessions', sanitizeProfileSegment(sessionId))
          context = await this.launchPersistent(dir)
        } else {
          const browser = await this.ensureBrowser()
          const major = extractChromeMajorVersion(browser.version())
          const userAgent = buildRealisticUserAgent(major)
          context = await browser.newContext({
            viewport: { width: DEFAULT_VIEWPORT.width, height: DEFAULT_VIEWPORT.height },
            deviceScaleFactor: 1,
            ignoreHTTPSErrors: true,
            userAgent,
            locale: 'zh-CN',
            extraHTTPHeaders: {
              'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
            },
          })
          await this.attachAdBlockRoute(context)
        }
        context.on('close', () => {
          if (this.contexts.get(sessionId) === context) {
            this.contexts.delete(sessionId)
          }
        })
        this.contexts.set(sessionId, context)
        return context
      })()
      this.creatingContexts.set(sessionId, pending)
      pending.finally(() => {
        if (this.creatingContexts.get(sessionId) === pending) {
          this.creatingContexts.delete(sessionId)
        }
      }).catch(() => undefined)
    }
    return raceWithSignal(pending, signal)
  }

  private getOpenContexts(): BrowserContext[] {
    const out: BrowserContext[] = []
    if (this.sharedPersistentContext) out.push(this.sharedPersistentContext)
    for (const ctx of this.contexts.values()) {
      if (ctx !== this.sharedPersistentContext) out.push(ctx)
    }
    return out
  }

  async listCookieDomains(): Promise<CookieDomainSummary[]> {
    const counts = new Map<string, number>()
    for (const ctx of this.getOpenContexts()) {
      try {
        const cookies = await ctx.cookies()
        for (const c of cookies) {
          const domain = (c.domain || '').replace(/^\./, '').toLowerCase()
          if (!domain) continue
          counts.set(domain, (counts.get(domain) ?? 0) + 1)
        }
      } catch {
        // ignore closed contexts
      }
    }
    return [...counts.entries()]
      .map(([domain, count]) => ({ domain, count }))
      .sort((a, b) => b.count - a.count || a.domain.localeCompare(b.domain))
  }

  async clearCookies(domain?: string): Promise<{ readonly cleared: number }> {
    const normalizedTarget = domain ? domain.trim().replace(/^\./, '').toLowerCase() : ''
    let cleared = 0
    for (const ctx of this.getOpenContexts()) {
      try {
        if (!normalizedTarget) {
          const before = await ctx.cookies()
          cleared += before.length
          await ctx.clearCookies()
        } else {
          const all = await ctx.cookies()
          const matchedDomains = new Set<string>()
          for (const c of all) {
            const rawDom = (c.domain || '').toLowerCase()
            const bare = rawDom.replace(/^\./, '')
            if (bare === normalizedTarget || bare.endsWith(`.${normalizedTarget}`)) {
              cleared += 1
              matchedDomains.add(rawDom)
            }
          }
          for (const dom of matchedDomains) {
            await ctx.clearCookies({ domain: dom }).catch(() => undefined)
          }
        }
      } catch {
        // ignore closed contexts
      }
    }

    if (normalizedTarget) {
      for (const tab of this.tabs.values()) {
        if (tab.page.isClosed()) continue
        try {
          const u = new URL(tab.page.url())
          const host = u.hostname.toLowerCase()
          if (host === normalizedTarget || host.endsWith(`.${normalizedTarget}`)) {
            await tab.cdp.send('Storage.clearDataForOrigin', {
              origin: u.origin,
              storageTypes: 'cookies,local_storage,session_storage,indexeddb',
            }).catch(() => undefined)
          }
        } catch {
          // ignore non-http URLs
        }
      }
    }
    return { cleared }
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

    let pending = this.creatingTabs.get(key)
    if (!pending) {
      pending = this.createManagedTab(sessionId, tabId, viewport)
      this.creatingTabs.set(key, pending)
      pending.finally(() => {
        if (this.creatingTabs.get(key) === pending) {
          this.creatingTabs.delete(key)
        }
      }).catch(() => undefined)
    }
    const tab = await raceWithSignal(pending, signal)
    if (viewport) {
      await this.resize(tab, viewport.width, viewport.height, viewport.dpr)
    }
    return tab
  }

  async createNewTab(
    sessionId: string,
    url?: string,
    viewport?: { width?: number; height?: number; dpr?: number },
    signal?: AbortSignal,
  ): Promise<ManagedTab> {
    const tabId = `pilot-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
    const tab = await this.ensureTab(sessionId, tabId, viewport, signal)
    this.setActiveTab(sessionId, tabId)
    if (url) {
      await this.navigate(tab, url, signal)
    }
    return tab
  }

  private async createManagedTab(
    sessionId: string,
    tabId: string,
    viewport?: { width?: number; height?: number; dpr?: number },
  ): Promise<ManagedTab> {
    const context = await this.ensureContext(sessionId)
    const isPersistent = this.getSettings().profileMode !== 'ephemeral'
    let page: Page | undefined
    if (isPersistent) {
      const existingPages = context.pages()
      page = existingPages.find(
        (p) => !p.isClosed() && !this.claimedInitialPages.has(p) && p.url() === 'about:blank' && ![...this.tabs.values()].some((t) => t.page === p),
      )
      if (page) {
        this.claimedInitialPages.add(page)
      }
    }
    if (!page) {
      page = await context.newPage()
      this.claimedInitialPages.add(page)
    }
    return this.initializeManagedTab(sessionId, tabId, context, page, viewport)
  }

  private async initializeManagedTab(
    sessionId: string,
    tabId: string,
    context: BrowserContext,
    page: Page,
    viewport?: { width?: number; height?: number; dpr?: number },
    openerTabId?: string,
  ): Promise<ManagedTab> {
    const key = `${sessionId}:${tabId}`
    const vp = clampViewport(viewport?.width, viewport?.height, viewport?.dpr)
    await page.setViewportSize({ width: vp.width, height: vp.height }).catch(() => undefined)
    const cdp = await context.newCDPSession(page)
    const major = extractChromeMajorVersion(context.browser()?.version() ?? '')
    const userAgent = buildRealisticUserAgent(major)
    const cdpPlatform = process.platform === 'darwin' ? 'MacIntel' : process.platform === 'linux' ? 'Linux x86_64' : 'Win32'
    await cdp.send('Emulation.setUserAgentOverride', {
      userAgent,
      acceptLanguage: 'zh-CN,zh;q=0.9,en;q=0.8',
      platform: cdpPlatform,
      userAgentMetadata: buildUserAgentMetadata(major),
    }).catch(() => undefined)

    let managed!: ManagedTab

    const screencast = new ScreencastController({
      cdp,
      getViewport: () => ({ width: managed.viewport.width, height: managed.viewport.height }),
      getDpr: () => managed.viewport.dpr,
      getStageSize: () => managed.stageSize,
      getQuality: () => this.getSettings().screencastQuality,
      getFormat: () => this.getSettings().screencastFormat,
      hasSubscribers: () => this.hasTabListeners(managed),
      isActive: () => managed.hud.controlMode === 'ai' || managed.navState.loading,
      initialVisible: false,
      onFrame: (frame) => {
        this.emitFrame(managed, frame)
      },
    })

    const initialRawUrl = page.url()
    const initialUrl = initialRawUrl && initialRawUrl !== 'about:blank' ? initialRawUrl : ''
    const diagnostics = new TabDiagnosticsCollector()
    const disposeDiagnostics = diagnostics.attach(page, (count) => {
      for (const l of managed.listeners) l.onErrorCount?.(count)
    })
    this.managedPages.add(page)

    managed = {
      key,
      sessionId,
      tabId,
      context,
      ...(openerTabId ? { openerTabId } : {}),
      page,
      cdp,
      screencast,
      diagnostics,
      downloads: [],
      refMap: new Map(),
      resumeWaiters: new Set(),
      dialogWaiters: new Set(),
      actionLog: [],
      listeners: new Set(),
      snapshotRev: 0,
      nextRefId: 1,
      cdpDomainsEnabled: false,
      lastActivityAt: Date.now(),
      pausedByUser: false,
      pendingDialog: null,
      cursorPos: { x: Math.round(vp.width / 2), y: Math.round(vp.height / 2) },
      viewport: vp,
      navState: {
        url: initialUrl,
        title: initialUrl ? extractHostLabel(initialUrl) : 'Pilot Browser',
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
      if (url && /^https?:\/\//i.test(url)) {
        this.lastKnownUrlByTab.set(key, url)
        if (!loadingOverride) {
          this.bookmarksHistory?.recordVisit(url, managed.navState.title)
        }
      }
      this.emitNavState(managed, managed.navState)
    }

    page.on('framenavigated', (frame) => {
      if (frame === page.mainFrame()) {
        managed.snapshotRev += 1
        managed.nextRefId = 1
        managed.lastSnapshot = undefined
        managed.lastScroll = undefined
        void syncNavState()
        if (screencast.isVisible()) {
          void screencast.captureSnapshotFrame()
        }
      }
    })
    page.on('download', (download) => {
      void (async () => {
        const dir = defaultDownloadsDir()
        mkdirSync(dir, { recursive: true })
        const suggested = basename(download.suggestedFilename() || 'download').replace(/[^\w.\-\u4e00-\u9fff]/g, '_')
        const outPath = join(dir, `${Date.now()}-${suggested}`)
        const id = `dl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
        try {
          await download.saveAs(outPath)
          const bytes = existsSync(outPath) ? statSync(outPath).size : 0
          managed.downloads.push({
            id,
            filename: suggested,
            path: outPath,
            url: download.url(),
            status: 'completed',
            bytes,
            ts: Date.now(),
          })
          this.recordAction(managed, 'system', `已下载 ${suggested}`, outPath)
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          managed.downloads.push({
            id,
            filename: suggested,
            path: outPath,
            url: download.url(),
            status: 'failed',
            error: msg,
            ts: Date.now(),
          })
          this.recordAction(managed, 'system', `下载失败 ${suggested}`, msg)
        }
        const dlSummary = this.toDownloadSummaries(managed)
        for (const l of managed.listeners) l.onDownloads?.(dlSummary)
      })()
    })
    page.on('domcontentloaded', () => {
      void syncNavState(false)
      void screencast.captureSnapshotFrame()
    })
    page.on('load', () => {
      void syncNavState(false)
      void screencast.captureSnapshotFrame()
      if (managed.hud.phase === 'navigating') {
        const mode = managed.hud.controlMode
        this.setHud(
          managed,
          'idle',
          mode === 'ai' ? 'AI 操控就绪' : '就绪 · 自由浏览模式',
          mode,
        )
      }
    })

    // Adopt window.open / _blank popups as real managed tabs to preserve window.opener (OAuth logins)
    page.on('popup', (popup) => {
      void (async () => {
        try {
          if (popup.isClosed()) return
          this.claimedInitialPages.add(popup)
          this.popupSeq += 1
          const popupTabId = `pilot-pop-${this.popupSeq}-${Date.now().toString(36)}`
          const popupTab = await this.initializeManagedTab(
            sessionId,
            popupTabId,
            context,
            popup,
            managed.viewport,
            managed.tabId,
          )
          this.setActiveTab(sessionId, popupTabId)
          this.recordAction(managed, 'tabs', '打开新标签页/弹窗', popupTab.navState.url || undefined)

          const rawInitial = popup.url()
          if (isRedirectTrampolineUrl(rawInitial)) {
            const direct = unwrapRedirectUrl(rawInitial)
            if (direct) {
              await this.navigate(popupTab, direct)
            }
          }
        } catch {
          // ignore popup errors
        }
      })()
    })

    // Intercept native alert/confirm/prompt/beforeunload dialogs and surface to UI
    page.on('dialog', (dialog) => {
      this.dialogSeq += 1
      const id = `dlg-${this.dialogSeq}`
      const rawType = dialog.type()
      const kind: DialogKind =
        rawType === 'confirm' || rawType === 'prompt' || rawType === 'beforeunload' ? rawType : 'alert'
      const info: PendingDialogInfo = {
        id,
        type: kind,
        message: dialog.message(),
        ...(kind === 'prompt' ? { defaultValue: dialog.defaultValue() } : {}),
        ts: Date.now(),
      }
      let settled = false
      managed.pendingDialog = {
        info,
        resolve: async (accept, promptText) => {
          if (settled) return
          settled = true
          try {
            if (accept) {
              await dialog.accept(kind === 'prompt' ? (promptText ?? info.defaultValue ?? '') : undefined)
            } else {
              await dialog.dismiss()
            }
          } catch {
            // dialog may already be closed
          }
        },
      }
      this.emitDialogState(managed, info)
      for (const wake of [...managed.dialogWaiters]) {
        wake()
      }
      managed.dialogWaiters.clear()
      this.emitCursor(managed, { action: 'hide', x: managed.cursorPos.x, y: managed.cursorPos.y })
      this.setHud(managed, 'waiting_human', '页面弹出对话框，请您确认处理', 'human', info.message.slice(0, 60))
      this.recordAction(managed, 'dialog', `原生弹窗 (${kind})`, info.message.slice(0, 60))
    })

    page.on('close', () => {
      managed.dialogWaiters.clear()
      for (const wake of [...managed.resumeWaiters]) {
        wake()
      }
      managed.resumeWaiters.clear()
      if (managed.pendingDialog) {
        const entry = managed.pendingDialog
        managed.pendingDialog = null
        this.emitDialogState(managed, null)
        void entry.resolve(false).catch(() => undefined)
      }
      this.tabs.delete(key)
      disposeDiagnostics()
      void screencast.dispose()
      if (this.activeTabBySession.get(sessionId) === tabId) {
        const fallback =
          (managed.openerTabId ? this.getTab(sessionId, managed.openerTabId) : undefined) ??
          this.getSessionTabs(sessionId).slice(-1)[0]
        if (fallback && !fallback.page.isClosed()) {
          this.setActiveTab(sessionId, fallback.tabId)
        } else {
          this.activeTabBySession.delete(sessionId)
        }
      }
      this.emitTabsState(sessionId)
    })

    const prevActive = this.activeTabBySession.get(sessionId)
    this.tabs.set(key, managed)
    this.activeTabBySession.set(sessionId, tabId)

    // Crash / idle-sleep auto-recovery: restore last known URL when tab was previously open
    const sleeping = this.sleepingTabs.get(key)
    const recoverUrl = sleeping?.url || (!initialUrl ? this.lastKnownUrlByTab.get(key) : '')
    if (sleeping) this.sleepingTabs.delete(key)
    if (recoverUrl && /^https?:\/\//i.test(recoverUrl) && !initialUrl) {
      this.recordAction(managed, 'system', sleeping ? '已从空闲休眠唤醒页面' : '浏览器异常重启，已自动恢复原页面', recoverUrl)
      void this.navigate(managed, recoverUrl)
    } else if (initialUrl) {
      await syncNavState(false).catch(() => undefined)
    }
    this.emitTabsState(sessionId)
    if (prevActive !== tabId) {
      this.onActiveTabChanged?.(sessionId, managed)
    }
    return managed
  }

  async resolveDialog(tab: ManagedTab, dialogId: string, accept: boolean, promptText?: string): Promise<boolean> {
    const pending = tab.pendingDialog
    if (!pending || pending.info.id !== dialogId) return false
    tab.pendingDialog = null
    this.emitDialogState(tab, null)
    await pending.resolve(accept, promptText)
    this.recordAction(tab, 'dialog', accept ? '已确认原生对话框' : '已取消原生对话框')
    if (tab.pausedByUser) {
      this.setHud(tab, 'paused_by_user', '已由您接管 · AI 已暂停', 'human')
    } else {
      this.setHud(tab, 'idle', '就绪 · 自由浏览模式', 'human')
    }
    if (!tab.page.isClosed()) {
      try {
        const title = await tab.page.title()
        const rawUrl = tab.page.url()
        const url = rawUrl === 'about:blank' ? '' : rawUrl
        tab.navState = {
          ...tab.navState,
          url,
          title: title || extractHostLabel(url),
        }
        this.emitNavState(tab, tab.navState)
      } catch {
        // ignore if page navigated or closed
      }
    }
    await tab.screencast.captureSnapshotFrame().catch(() => undefined)
    return true
  }

  addTabListener(tab: ManagedTab, listener: TabEventListener): () => void {
    tab.listeners.add(listener)
    return () => {
      tab.listeners.delete(listener)
    }
  }

  hasTabListeners(tab: ManagedTab): boolean {
    return tab.listeners.size > 0 || Boolean(tab.onFrame)
  }

  private emitNavState(tab: ManagedTab, state: TabNavState): void {
    tab.onNavState?.(state)
    for (const l of tab.listeners) l.onNavState?.(state)
    this.emitTabsState(tab.sessionId)
  }

  private emitHudState(tab: ManagedTab, hud: HudState): void {
    tab.onHudState?.(hud)
    for (const l of tab.listeners) l.onHudState?.(hud)
  }

  private emitActionLog(tab: ManagedTab, entries: readonly ActionLogEntry[]): void {
    tab.onActionLog?.(entries)
    for (const l of tab.listeners) l.onActionLog?.(entries)
  }

  private emitDialogState(tab: ManagedTab, dialog: PendingDialogInfo | null): void {
    for (const l of tab.listeners) l.onDialogState?.(dialog)
  }

  private emitFrame(tab: ManagedTab, frame: Uint8Array): void {
    tab.onFrame?.(frame)
    for (const l of tab.listeners) l.onFrame?.(frame)
  }

  private emitTabsState(sessionId: string): void {
    const activeId = this.activeTabBySession.get(sessionId) ?? null
    this.onTabsChanged?.(sessionId, this.listTabSummaries(sessionId), activeId)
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
    const prev = this.activeTabBySession.get(sessionId)
    this.activeTabBySession.set(sessionId, tabId)
    this.emitTabsState(sessionId)
    if (prev !== tabId) {
      this.onActiveTabChanged?.(sessionId, tab)
    }
    return tab
  }

  async attachTabForClient(
    sessionId: string,
    clientTabId: string,
    options?: {
      readonly targetTabId?: string
      readonly followActive?: boolean
      readonly viewport?: { readonly width?: number; readonly height?: number; readonly dpr?: number; readonly stageWidth?: number; readonly stageHeight?: number }
      readonly isTabOccupied?: (tabKey: string) => boolean
    },
  ): Promise<{ readonly tab: ManagedTab; readonly adopted: boolean }> {
    const applyViewport = async (tab: ManagedTab): Promise<void> => {
      if (options?.viewport) {
        await this.resize(
          tab,
          options.viewport.width,
          options.viewport.height,
          options.viewport.dpr,
          options.viewport.stageWidth,
          options.viewport.stageHeight,
        )
      }
    }

    if (options?.targetTabId) {
      const targetPending = this.creatingTabs.get(`${sessionId}:${options.targetTabId}`)
      if (targetPending) await targetPending.catch(() => undefined)
      const targeted = this.getTab(sessionId, options.targetTabId)
      if (targeted && !targeted.page.isClosed()) {
        await applyViewport(targeted)
        return { tab: targeted, adopted: true }
      }
    }

    const ownPending = this.creatingTabs.get(`${sessionId}:${clientTabId}`)
    if (ownPending) await ownPending.catch(() => undefined)
    const own = this.getTab(sessionId, clientTabId)
    if (own && !own.page.isClosed()) {
      await applyViewport(own)
      return { tab: own, adopted: true }
    }

    if (options?.followActive !== false) {
      for (const [k, p] of this.creatingTabs.entries()) {
        if (k.startsWith(`${sessionId}:`)) {
          await p.catch(() => undefined)
        }
      }
      const active = this.getActiveTab(sessionId)
      if (active && !active.page.isClosed() && (!options?.isTabOccupied?.(active.key) || active.hud.controlMode === 'ai')) {
        await applyViewport(active)
        return { tab: active, adopted: true }
      }
    }

    const created = await this.ensureTab(sessionId, clientTabId, options?.viewport)
    return { tab: created, adopted: false }
  }

  toDownloadSummaries(tab: ManagedTab): DownloadItemSummary[] {
    return tab.downloads.slice(-30).map((d) => ({
      id: d.id,
      filename: d.filename,
      path: d.path,
      url: d.url,
      status: d.status,
      bytes: d.bytes ?? 0,
      ts: d.ts,
    }))
  }

  async wakeOrSwitchTab(sessionId: string, tabId: string): Promise<ManagedTab | undefined> {
    const live = this.setActiveTab(sessionId, tabId)
    if (live) return live
    const key = `${sessionId}:${tabId}`
    if (this.sleepingTabs.has(key)) {
      return this.ensureTab(sessionId, tabId)
    }
    return undefined
  }

  listTabs(sessionId: string): Array<{ tabId: string; url: string; title: string; active: boolean; sleeping?: boolean }> {
    const activeId = this.activeTabBySession.get(sessionId)
    const out: Array<{ tabId: string; url: string; title: string; active: boolean; sleeping?: boolean }> = []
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
    for (const st of this.sleepingTabs.values()) {
      if (st.sessionId === sessionId) {
        out.push({
          tabId: st.tabId,
          url: st.url,
          title: st.title || extractHostLabel(st.url),
          active: false,
          sleeping: true,
        })
      }
    }
    return out
  }

  listTabSummaries(sessionId: string): TabSummary[] {
    const activeId = this.activeTabBySession.get(sessionId)
    const out: TabSummary[] = []
    for (const tab of this.tabs.values()) {
      if (tab.sessionId === sessionId && !tab.page.isClosed()) {
        out.push({
          tabId: tab.tabId,
          url: tab.navState.url,
          title: tab.navState.title,
          loading: tab.navState.loading,
          active: tab.tabId === activeId,
          aiBusy: isPhaseBusy(tab.hud.phase),
        })
      }
    }
    for (const st of this.sleepingTabs.values()) {
      if (st.sessionId === sessionId) {
        out.push({
          tabId: st.tabId,
          url: st.url,
          title: st.title || extractHostLabel(st.url),
          loading: false,
          active: false,
          aiBusy: false,
          sleeping: true,
        })
      }
    }
    return out
  }

  emitCursor(tab: ManagedTab, cursor: CursorEventPayload): void {
    tab.cursorPos = { x: cursor.x, y: cursor.y }
    tab.lastCursor = cursor.action === 'hide' ? undefined : cursor
    tab.onCursorEvent?.(cursor)
    for (const l of tab.listeners) l.onCursorEvent?.(cursor)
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

  notifyRevealTab(sessionId: string, tabId: string, url?: string, revealSeq?: number): void {
    this.onRevealTab?.(sessionId, tabId, url, revealSeq)
  }

  beginTurnReveal(sessionId: string, opts?: { readonly clearStalePause?: boolean }): number {
    const next = (this.turnEpochBySession.get(sessionId) ?? 0) + 1
    this.turnEpochBySession.set(sessionId, next)
    if (opts?.clearStalePause !== false) {
      for (const tab of this.getSessionTabs(sessionId)) {
        if (tab.pausedByUser) {
          this.setPausedByUser(tab, false)
        }
      }
    }
    return next
  }

  hasRevealedSession(sessionId: string): boolean {
    const epoch = this.turnEpochBySession.get(sessionId) ?? 0
    return this.revealedEpochBySession.get(sessionId) === epoch
  }

  revealTabOnce(sessionId: string, tabId: string, url?: string): boolean {
    if (!this.getSettings().autoRevealSidebar) return false
    const epoch = this.turnEpochBySession.get(sessionId) ?? 0
    if (this.revealedEpochBySession.get(sessionId) === epoch) return false
    this.revealedEpochBySession.set(sessionId, epoch)
    this.revealSeq += 1
    this.notifyRevealTab(sessionId, tabId, url, this.revealSeq)
    return true
  }

  recordAction(tab: ManagedTab, kind: ActionLogKind, text: string, detail?: string): void {
    tab.lastActivityAt = Date.now()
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
    this.emitActionLog(tab, [...tab.actionLog])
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
    const wasBusy = isPhaseBusy(tab.hud.phase)
    tab.hud = {
      phase,
      label,
      controlMode,
      ...(detail ? { detail } : {}),
      pausedByUser: tab.pausedByUser,
    }
    this.emitHudState(tab, tab.hud)
    if (wasBusy !== isPhaseBusy(phase)) {
      this.emitTabsState(tab.sessionId)
    }
  }

  async navigate(tab: ManagedTab, rawInput: string, signal?: AbortSignal): Promise<void> {
    throwIfAborted(signal)
    const normalized = normalizeAddressInput(rawInput, this.getSettings().searchEngine)
    if (!normalized.ok) {
      tab.navState = { ...tab.navState, loading: false, error: normalized.reason }
      this.emitNavState(tab, tab.navState)
      return
    }
    const targetUrl = normalized.url
    const hostLabel = extractHostLabel(targetUrl)
    const prevOrigin = (() => {
      try {
        const u = tab.page.url()
        return u && u !== 'about:blank' ? new URL(u).origin : ''
      } catch {
        return ''
      }
    })()
    const preservedMode = tab.hud.controlMode
    tab.navState = { ...tab.navState, url: targetUrl, loading: true, error: undefined }
    this.emitNavState(tab, tab.navState)
    this.setHud(tab, 'navigating', `正在打开 ${hostLabel}…`, preservedMode)

    try {
      const stopLoading = (): void => {
        void tab.cdp.send('Page.stopLoading').catch(() => undefined)
      }

      let navCount = 0
      const onMainFrameNav = (frame: unknown): void => {
        if (frame === tab.page.mainFrame()) navCount += 1
      }
      tab.page.on('framenavigated', onMainFrameNav)

      let response: Awaited<ReturnType<typeof tab.page.goto>> = null
      try {
        try {
          response = await raceWithSignal(
            tab.page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 }),
            signal,
            stopLoading,
          )
        } catch (err) {
          if (signal?.aborted) throw err
          const msg = err instanceof Error ? err.message : String(err)
          if (
            targetUrl.startsWith('http://') &&
            !isLoopbackHttpUrl(targetUrl) &&
            /Timeout|ERR_CONNECTION_TIMED_OUT|ERR_CONNECTION_REFUSED|ERR_CONNECTION_RESET|ERR_EMPTY_RESPONSE/i.test(msg)
          ) {
            const httpsUrl = `https://${targetUrl.slice('http://'.length)}`
            response = await raceWithSignal(
              tab.page.goto(httpsUrl, { waitUntil: 'domcontentloaded', timeout: 15_000 }),
              signal,
              stopLoading,
            )
          } else {
            throw err
          }
        }

        // Handle JS-challenge / WAF interstitials (e.g. Ruishu 412 -> automatic reload to 200)
        const status = response?.status() ?? 0
        if (status === 412 || status === 503 || status === 429 || status === 202) {
          const navAtGotoEnd = navCount
          if (navAtGotoEnd <= 1) {
            await raceWithSignal(
              tab.page.waitForEvent('framenavigated', {
                predicate: (frame) => frame === tab.page.mainFrame(),
                timeout: 6_000,
              }).catch(() => undefined),
              signal,
            )
          }
          await raceWithSignal(
            tab.page.waitForLoadState('domcontentloaded', { timeout: 4_000 }).catch(() => undefined),
            signal,
          )
        }
      } finally {
        tab.page.off('framenavigated', onMainFrameNav)
      }

      if (!tab.page.isClosed() && !tab.pendingDialog && tab.screencast.isVisible()) {
        void tab.screencast.captureSnapshotFrame()
      }
      const finalUrl = tab.page.url() === 'about:blank' ? targetUrl : tab.page.url()
      const nextOrigin = (() => {
        try {
          return finalUrl ? new URL(finalUrl).origin : ''
        } catch {
          return ''
        }
      })()
      if (nextOrigin && nextOrigin !== prevOrigin) {
        tab.screencast.scheduleRestart()
      }
      const [title, hist] = await Promise.all([
        tab.page.title().catch(() => ''),
        tab.cdp.send('Page.getNavigationHistory').catch(() => null) as Promise<{
          currentIndex: number
          entries: unknown[]
        } | null>,
      ])
      tab.navState = {
        url: finalUrl,
        title: title || hostLabel,
        loading: false,
        canGoBack: hist ? hist.currentIndex > 0 : tab.navState.canGoBack,
        canGoForward: hist ? hist.currentIndex < hist.entries.length - 1 : tab.navState.canGoForward,
      }
      this.emitNavState(tab, tab.navState)
      this.setHud(
        tab,
        'idle',
        preservedMode === 'ai' ? 'AI 操控就绪' : '就绪 · 自由浏览模式',
        preservedMode,
      )
    } catch (err) {
      if (signal?.aborted) {
        tab.navState = { ...tab.navState, loading: false }
        this.emitNavState(tab, tab.navState)
        this.setHud(tab, 'idle', '操作已取消', preservedMode)
        throw err
      }
      const msg = err instanceof Error ? err.message : String(err)
      tab.navState = { ...tab.navState, loading: false, error: `加载失败：${msg}` }
      this.emitNavState(tab, tab.navState)
      this.setHud(tab, 'idle', '页面加载出错', preservedMode)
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
    this.emitNavState(tab, tab.navState)
    this.setHud(tab, 'navigating', `正在刷新 ${extractHostLabel(url)}…`)
    try {
      await tab.page.reload({ waitUntil: 'domcontentloaded', timeout: 30_000 })
      await tab.screencast.captureSnapshotFrame()
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      tab.navState = { ...tab.navState, loading: false, error: `刷新失败：${msg}` }
      this.emitNavState(tab, tab.navState)
    } finally {
      tab.navState = { ...tab.navState, loading: false }
      this.emitNavState(tab, tab.navState)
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
    this.emitNavState(tab, tab.navState)
    this.setHud(tab, 'idle', '就绪 · 自由浏览模式')
  }

  async resize(
    tab: ManagedTab,
    width?: number,
    height?: number,
    dpr?: number,
    stageWidth?: number,
    stageHeight?: number,
  ): Promise<void> {
    const next = clampViewport(width, height, dpr)
    const vpChanged = next.width !== tab.viewport.width || next.height !== tab.viewport.height || next.dpr !== tab.viewport.dpr
    const nextStage =
      Number.isFinite(stageWidth) &&
      Number.isFinite(stageHeight) &&
      (stageWidth as number) >= 50 &&
      (stageHeight as number) >= 50
        ? { width: Math.round(stageWidth as number), height: Math.round(stageHeight as number) }
        : undefined
    const stageChanged = Boolean(
      nextStage &&
        (!tab.stageSize ||
          Math.abs(tab.stageSize.width - nextStage.width) >= 24 ||
          Math.abs(tab.stageSize.height - nextStage.height) >= 24),
    )
    if (!vpChanged && !stageChanged) return
    if (nextStage) tab.stageSize = nextStage
    tab.viewport = next
    try {
      if (vpChanged) {
        await tab.page.setViewportSize({ width: next.width, height: next.height })
      }
      tab.screencast.scheduleRestart()
    } catch {
      // ignore if page closed
    }
  }

  async uploadFilesToTarget(
    tab: ManagedTab,
    target: SnapshotRefTarget,
    filePaths: readonly string[],
    signal?: AbortSignal,
  ): Promise<{ readonly uploaded: number; readonly files: readonly string[] }> {
    const validFiles: string[] = []
    for (const raw of filePaths) {
      const f = raw.trim()
      if (!f || !existsSync(f)) {
        throw new Error(`找不到要上传的文件：${f}`)
      }
      if (!statSync(f).isFile()) {
        throw new Error(`上传路径不是文件：${f}`)
      }
      validFiles.push(f)
    }
    if (validFiles.length === 0) {
      throw new Error('请至少提供一个有效的本地文件路径')
    }

    if (target.backendNodeId) {
      try {
        await raceWithSignal(
          tab.cdp.send('DOM.setFileInputFiles', {
            backendNodeId: target.backendNodeId,
            files: validFiles,
          }),
          signal,
        )
        return { uploaded: validFiles.length, files: validFiles }
      } catch {
        // Fallback to filechooser below
      }
    }

    const chooserPromise = tab.page.waitForEvent('filechooser', { timeout: 8_000 })
    await raceWithSignal(tab.page.mouse.click(target.cx, target.cy), signal)
    const chooser = await raceWithSignal(chooserPromise, signal)
    await raceWithSignal(chooser.setFiles(validFiles), signal)
    return { uploaded: validFiles.length, files: validFiles }
  }

  async downloadUrlWithSession(
    tab: ManagedTab,
    url: string,
    filename?: string,
    signal?: AbortSignal,
  ): Promise<DownloadRecord> {
    const dir = defaultDownloadsDir()
    mkdirSync(dir, { recursive: true })
    const res = await raceWithSignal(tab.context.request.get(url, { timeout: 30_000 }), signal)
    if (!res.ok()) {
      throw new Error(`下载失败：HTTP ${res.status()}`)
    }
    const buf = await raceWithSignal(res.body(), signal)
    let fallbackName = 'download'
    try {
      const u = new URL(url)
      fallbackName = basename(u.pathname) || 'download'
    } catch {
      // ignore
    }
    const safeName = basename(filename?.trim() || fallbackName).replace(/[^\w.\-\u4e00-\u9fff]/g, '_')
    const outPath = join(dir, `${Date.now()}-${safeName}`)
    writeFileSync(outPath, buf)
    const record: DownloadRecord = {
      id: `dl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      filename: safeName,
      path: outPath,
      url,
      status: 'completed',
      bytes: buf.byteLength,
      ts: Date.now(),
    }
    tab.downloads.push(record)
    this.recordAction(tab, 'system', `已下载 ${safeName}`, outPath)
    const dlSummary = this.toDownloadSummaries(tab)
    for (const l of tab.listeners) l.onDownloads?.(dlSummary)
    return record
  }

  async dropFilesAtPoint(
    tab: ManagedTab,
    x: number,
    y: number,
    files: readonly DroppedFilePayload[],
  ): Promise<{ readonly uploaded: number; readonly method: 'file_input' | 'drop_event' }> {
    if (!Array.isArray(files) || files.length === 0) {
      throw new Error('没有检测到可上传的文件')
    }
    const uploadsDir = defaultUploadsDir()
    mkdirSync(uploadsDir, { recursive: true })
    const filePaths: string[] = []
    const inlineFiles: Array<{ name: string; mimeType: string; base64: string }> = []
    let totalBytes = 0
    const MAX_DROP_BYTES = 25 * 1024 * 1024

    for (const f of files.slice(0, 10)) {
      const safeName = basename(f.name || 'upload.bin').replace(/[^\w.\-\u4e00-\u9fff]/g, '_') || 'upload.bin'
      if (f.localPath && existsSync(f.localPath) && statSync(f.localPath).isFile()) {
        const size = statSync(f.localPath).size
        totalBytes += size
        if (totalBytes > MAX_DROP_BYTES) throw new Error('拖入文件总大小超过 25MB 上限')
        filePaths.push(f.localPath)
        continue
      }
      if (typeof f.base64 === 'string' && f.base64.length > 0) {
        const buf = Buffer.from(f.base64, 'base64')
        totalBytes += buf.byteLength
        if (totalBytes > MAX_DROP_BYTES) throw new Error('拖入文件总大小超过 25MB 上限')
        const outPath = join(uploadsDir, `${Date.now()}-${Math.random().toString(36).slice(2, 6)}-${safeName}`)
        writeFileSync(outPath, buf)
        filePaths.push(outPath)
        inlineFiles.push({ name: safeName, mimeType: f.mimeType || 'application/octet-stream', base64: f.base64 })
      }
    }

    if (filePaths.length === 0) {
      throw new Error('无法读取拖入的文件内容')
    }

    // Try nearest <input type="file"> first
    const tagged = await tab.page.evaluate(({ px, py }) => {
      const inputs: HTMLInputElement[] = []
      const walk = (root: Document | ShadowRoot): void => {
        for (const el of root.querySelectorAll('input[type="file"]')) {
          inputs.push(el as HTMLInputElement)
        }
        for (const host of root.querySelectorAll('*')) {
          if (host.shadowRoot) walk(host.shadowRoot)
        }
      }
      walk(document)
      if (inputs.length === 0) return false
      let best = inputs[0]
      let bestDist = Infinity
      for (const inp of inputs) {
        const r = inp.getBoundingClientRect()
        const cx = r.left + r.width / 2
        const cy = r.top + r.height / 2
        const dist = r.width > 0 && r.height > 0 ? Math.hypot(cx - px, cy - py) : 10000
        if (dist < bestDist) {
          bestDist = dist
          best = inp
        }
      }
      best.setAttribute('data-dpb-drop-target', '1')
      return true
    }, { px: x, py: y }).catch(() => false)

    if (tagged) {
      try {
        await tab.page.locator('input[type="file"][data-dpb-drop-target="1"]').first().setInputFiles(filePaths)
        await tab.page.evaluate(() => {
          document.querySelector('[data-dpb-drop-target="1"]')?.removeAttribute('data-dpb-drop-target')
        }).catch(() => undefined)
        this.recordAction(tab, 'system', `拖入上传 ${filePaths.length} 个文件`, filePaths.map((p) => basename(p)).join(', '))
        return { uploaded: filePaths.length, method: 'file_input' }
      } catch {
        await tab.page.evaluate(() => {
          document.querySelector('[data-dpb-drop-target="1"]')?.removeAttribute('data-dpb-drop-target')
        }).catch(() => undefined)
      }
    }

    if (inlineFiles.length > 0) {
      await tab.page.evaluate(({ px, py, items }) => {
        const dt = new DataTransfer()
        for (const item of items) {
          const bin = atob(item.base64)
          const bytes = new Uint8Array(bin.length)
          for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i)
          dt.items.add(new File([bytes], item.name, { type: item.mimeType }))
        }
        const target = document.elementFromPoint(px, py) || document.body || document.documentElement
        for (const type of ['dragenter', 'dragover', 'drop']) {
          target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt, clientX: px, clientY: py }))
        }
      }, { px: x, py: y, items: inlineFiles })
    }
    this.recordAction(tab, 'system', `拖入投放 ${filePaths.length} 个文件`)
    return { uploaded: filePaths.length, method: 'drop_event' }
  }

  async closeTab(sessionId: string, tabId: string): Promise<void> {
    const key = `${sessionId}:${tabId}`
    this.lastKnownUrlByTab.delete(key)
    this.sleepingTabs.delete(key)
    const tab = this.tabs.get(key)
    if (!tab) return
    tab.dialogWaiters.clear()
    for (const wake of [...tab.resumeWaiters]) {
      wake()
    }
    tab.resumeWaiters.clear()
    if (tab.pendingDialog) {
      const entry = tab.pendingDialog
      tab.pendingDialog = null
      this.emitDialogState(tab, null)
      await entry.resolve(false).catch(() => undefined)
    }
    this.tabs.delete(key)
    await tab.screencast.dispose()
    if (!tab.page.isClosed()) {
      await tab.page.close().catch(() => undefined)
    }
    if (this.activeTabBySession.get(sessionId) === tabId) {
      const fallback =
        (tab.openerTabId ? this.getTab(sessionId, tab.openerTabId) : undefined) ??
        this.getSessionTabs(sessionId).slice(-1)[0]
      if (fallback && !fallback.page.isClosed()) {
        this.setActiveTab(sessionId, fallback.tabId)
      } else {
        this.activeTabBySession.delete(sessionId)
      }
    }
    this.emitTabsState(sessionId)
  }

  async closeSession(sessionId: string): Promise<void> {
    this.turnEpochBySession.delete(sessionId)
    this.revealedEpochBySession.delete(sessionId)
    this.activeTabBySession.delete(sessionId)
    for (const tab of [...this.tabs.values()]) {
      if (tab.sessionId === sessionId) {
        await this.closeTab(sessionId, tab.tabId)
      }
    }
    const ctx = this.contexts.get(sessionId)
    if (ctx && ctx !== this.sharedPersistentContext) {
      this.contexts.delete(sessionId)
      await ctx.close().catch(() => undefined)
    }
  }

  stats(): { connected: boolean; contexts: number; tabs: number } {
    return {
      connected: Boolean(this.browser?.isConnected() || this.sharedPersistentContext || this.contexts.size > 0),
      contexts: this.getOpenContexts().length,
      tabs: this.tabs.size,
    }
  }

  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    if (this.idleTimer !== null) {
      clearInterval(this.idleTimer)
      this.idleTimer = null
    }
    await this.resetAllBrowsers()
  }
}
