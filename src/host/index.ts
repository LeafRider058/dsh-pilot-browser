/** DSH Host Plugin entry for dsh-pilot-browser. */

import { spawn } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { resolve as resolvePath } from 'node:path'
import type { Duplex } from 'node:stream'
import { WebSocket, WebSocketServer } from 'ws'
import {
  BOOKMARKS_PATH,
  COOKIES_PATH,
  DOCTOR_PATH,
  HISTORY_PATH,
  INSTALL_BROWSER_PATH,
  PROFILES_PATH,
  SETTINGS_PATH,
  STATUS_PATH,
  WS_PATH,
  type ClientMessage,
  type HostMessage,
  type PilotBrowserSettings,
} from '../shared/protocol.ts'
import { AgentStatusTracker, type AgentEventBusLike } from './agent-status-tracker.ts'
import { BookmarksHistoryStore } from './bookmarks-history-store.ts'
import { BrowserInstaller } from './browser-installer.ts'
import { BrowserSessionManager, type ManagedTab } from './browser-session-manager.ts'
import { captureTabScreenshot, inspectElementAtPoint } from './element-inspector.ts'
import { dispatchInsertText, dispatchKeyEvent, dispatchMouseEvent } from './input-bridge.ts'
import {
  checkRouteAccess,
  refuseUpgrade,
  validateCdpEndpoint,
  validateExecutablePath,
  type ConnectionTrustLike,
} from './local-auth.ts'
import {
  clearFindInPage,
  extractSelectedText,
  findInPage,
  queryContextMenuTarget,
} from './page-interactions.ts'
import { PILOT_TOOL_NAMES, registerPilotBrowserTools, type ToolRegistryLike } from './pilot-tools.ts'
import { defaultDownloadsDir, SettingsStore } from './settings-store.ts'
import { loadPilotBrowserSkill } from './skill-loader.ts'

declare const __DPB_VERSION__: string | undefined

export const name = 'pilot-browser'
export const inject = ['webServer']

export interface HostWebServerLike {
  register(route: {
    kind: 'exact' | 'prefix'
    path: string
    auth?: 'required' | 'optional' | 'none' | 'anonymous' | 'deny'
    handler: (req: IncomingMessage, res: ServerResponse, peer?: unknown) => void | Promise<void>
  }): () => void
  registerUpgrade(route: {
    path: string
    auth?: 'required' | 'optional' | 'none' | 'anonymous' | 'deny'
    handler: (req: IncomingMessage, socket: Duplex, head: Buffer, peer?: unknown) => void | Promise<void>
  }): () => void
}

export interface HostContextLike extends AgentEventBusLike {
  webServer: HostWebServerLike
  connection?: ConnectionTrustLike
  tools?: ToolRegistryLike
  skills?: { register(skill: unknown): () => void }
  browserUse?: {
    register?(name: string): () => void | Promise<void>
  }
  inject?(services: string[], callback: (scope: HostContextLike) => void): () => void
  effect(fn: () => (() => void | Promise<void>) | void, label?: string): () => void
}

const HEARTBEAT_MS = 20_000
const WS_MAX_PAYLOAD = 2 * 1024 * 1024

function sendJson(ws: WebSocket, msg: HostMessage): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(msg))
  }
}

function readJsonBody(req: IncomingMessage, maxBytes = 32 * 1024): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let total = 0
    req.on('data', (chunk: Buffer) => {
      total += chunk.byteLength
      if (total > maxBytes) {
        reject(new Error('Request body too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8').trim()
        resolve(text ? (JSON.parse(text) as Record<string, unknown>) : {})
      } catch (err) {
        reject(err)
      }
    })
    req.on('error', reject)
  })
}

export function apply(ctx: HostContextLike): void {
  const settingsStore = new SettingsStore()
  const bookmarksHistory = new BookmarksHistoryStore()
  const manager = new BrowserSessionManager(settingsStore, undefined, bookmarksHistory)
  const installer = new BrowserInstaller({
    detector: () => manager.detectBrowser(),
  })
  const tracker = new AgentStatusTracker(manager)
  const disposeTracker = tracker.attach(ctx)
  const wss = new WebSocketServer({ noServer: true, maxPayload: WS_MAX_PAYLOAD })
  const alive = new WeakMap<WebSocket, boolean>()
  const sessionSubscribers = new Map<string, Set<WebSocket>>()
  const sessionViewers = new Map<string, Set<WebSocket>>()
  const revealSubscribers = new Set<WebSocket>()
  const pendingReveals = new Map<string, { readonly sessionId: string; readonly tabId: string; readonly url?: string; readonly revealSeq?: number }>()
  const followActiveBySession = new Map<string, Set<{ readonly ws: WebSocket; readonly rebind: (tab: ManagedTab) => void }>>()
  const activeTabViewers = new Map<string, Set<WebSocket>>()
  const viewerVisibility = new WeakMap<WebSocket, boolean>()
  const viewerClientTabIds = new WeakMap<WebSocket, string>()

  const syncTabVisibility = async (tab: ManagedTab): Promise<void> => {
    const viewers = activeTabViewers.get(tab.key)
    if (!viewers || viewers.size === 0) {
      await tab.screencast.setVisible(false)
      return
    }
    const anyVisible = [...viewers].some((sock) => viewerVisibility.get(sock) !== false)
    await tab.screencast.setVisible(anyVisible)
  }

  let activeToolsRegistry: ToolRegistryLike | null = null
  let disposeTools: (() => void) | null = null

  const mountTools = (registry: ToolRegistryLike): void => {
    disposeTools?.()
    activeToolsRegistry = registry
    const progressive =
      settingsStore.get().progressiveTools || process.env.DSH_PILOT_BROWSER_PROGRESSIVE_TOOLS === '1'
    disposeTools = registerPilotBrowserTools(registry, manager, tracker, { progressive })
  }

  const disposeSettingsSub = settingsStore.subscribe((next, prev) => {
    void manager.applySettings(next, prev)
    if (next.progressiveTools !== prev.progressiveTools && activeToolsRegistry) {
      mountTools(activeToolsRegistry)
    }
    for (const client of wss.clients) {
      sendJson(client, { type: 'settings_updated', settings: next })
    }
  })

  const disposeInstallerSub = installer.subscribe((install, browser) => {
    for (const client of wss.clients) {
      sendJson(client, {
        type: 'browser_install_state',
        install,
        ...(browser ? { browser } : {}),
      })
    }
  })

  manager.onRevealTab = (sessionId, tabId, url, revealSeq) => {
    pendingReveals.set(sessionId, { sessionId, tabId, url, revealSeq })
    const targets = new Set<WebSocket>(revealSubscribers)
    const subs = sessionSubscribers.get(sessionId)
    if (subs) {
      for (const sock of subs) targets.add(sock)
    }
    const payload: HostMessage = {
      type: 'reveal_tab',
      sessionId,
      tabId,
      ...(url ? { url } : {}),
      ...(typeof revealSeq === 'number' ? { revealSeq } : {}),
    }
    for (const sock of targets) {
      sendJson(sock, payload)
    }
  }

  manager.onActiveTabChanged = (sessionId, tab) => {
    const followers = followActiveBySession.get(sessionId)
    if (!followers) return
    for (const entry of [...followers]) {
      entry.rebind(tab)
    }
  }

  manager.onTabsChanged = (sessionId, tabs, activeTabId) => {
    const viewers = sessionViewers.get(sessionId)
    if (!viewers || viewers.size === 0) return
    const payload: HostMessage = { type: 'tabs_state', tabs, activeTabId }
    for (const sock of viewers) {
      sendJson(sock, payload)
    }
  }

  const heartbeat = setInterval(() => {
    for (const client of wss.clients) {
      if (alive.get(client) === false) {
        client.terminate()
        continue
      }
      alive.set(client, false)
      client.ping()
    }
  }, HEARTBEAT_MS)

  wss.on('connection', (ws: WebSocket) => {
    alive.set(ws, true)
    ws.on('pong', () => {
      alive.set(ws, true)
    })

    let boundTab: ManagedTab | null = null
    let boundSessionId: string | null = null
    let disposeTabListener: (() => void) | null = null
    let subscribedSession: string | null = null
    let followEntry: { sessionId: string; entry: { readonly ws: WebSocket; readonly rebind: (tab: ManagedTab) => void } } | null = null

    const unregisterSessionViewer = (): void => {
      if (!boundSessionId) return
      const set = sessionViewers.get(boundSessionId)
      if (set) {
        set.delete(ws)
        if (set.size === 0) sessionViewers.delete(boundSessionId)
      }
      boundSessionId = null
    }

    const registerSessionViewer = (sessionId: string): void => {
      if (boundSessionId === sessionId) return
      unregisterSessionViewer()
      boundSessionId = sessionId
      let set = sessionViewers.get(sessionId)
      if (!set) {
        set = new Set()
        sessionViewers.set(sessionId, set)
      }
      set.add(ws)
    }

    const unregisterFollow = (): void => {
      if (!followEntry) return
      const set = followActiveBySession.get(followEntry.sessionId)
      if (set) {
        set.delete(followEntry.entry)
        if (set.size === 0) followActiveBySession.delete(followEntry.sessionId)
      }
      followEntry = null
    }

    const unsubscribeSession = (): void => {
      if (!subscribedSession) return
      const set = sessionSubscribers.get(subscribedSession)
      if (set) {
        set.delete(ws)
        if (set.size === 0) sessionSubscribers.delete(subscribedSession)
      }
      subscribedSession = null
    }

    const detachCurrent = (): void => {
      disposeTabListener?.()
      disposeTabListener = null
      const prevTab = boundTab
      if (prevTab) {
        const viewers = activeTabViewers.get(prevTab.key)
        if (viewers) {
          viewers.delete(ws)
          if (viewers.size === 0) activeTabViewers.delete(prevTab.key)
        }
      }
      boundTab = null
      if (prevTab && !prevTab.page.isClosed()) {
        void syncTabVisibility(prevTab)
      }
    }

    const bindToTab = (tab: ManagedTab): void => {
      if (boundTab?.key === tab.key && disposeTabListener) return
      detachCurrent()
      boundTab = tab
      let viewers = activeTabViewers.get(tab.key)
      if (!viewers) {
        viewers = new Set()
        activeTabViewers.set(tab.key, viewers)
      }
      viewers.add(ws)
      tab.screencast.resetBackpressure()
      disposeTabListener = manager.addTabListener(tab, {
        onFrame: (frame) => {
          if (ws.readyState === WebSocket.OPEN && ws.bufferedAmount < 4 * 1024 * 1024) {
            ws.send(frame, { binary: true })
          }
        },
        onNavState: (navState) => {
          sendJson(ws, { type: 'nav_state', navState })
        },
        onHudState: (hud) => {
          sendJson(ws, { type: 'hud_state', hud })
        },
        onCursorEvent: (cursor) => {
          sendJson(ws, { type: 'cursor_event', cursor })
        },
        onActionLog: (entries) => {
          sendJson(ws, { type: 'action_log', entries })
        },
        onDialogState: (dialog) => {
          sendJson(ws, { type: 'dialog_state', dialog })
        },
        onErrorCount: (count) => {
          sendJson(ws, { type: 'error_count', count })
        },
        onDownloads: (downloads) => {
          sendJson(ws, { type: 'downloads_state', downloads })
        },
      })
    }

    const sendAttached = (sessionId: string, tab: ManagedTab): void => {
      sendJson(ws, {
        type: 'attached',
        sessionId,
        tabId: tab.tabId,
        navState: tab.navState,
        hud: tab.hud,
        ...(tab.lastCursor ? { cursor: tab.lastCursor } : {}),
        browser: manager.detectBrowser(),
        actionLog: tab.actionLog,
        settings: settingsStore.get(),
        tabs: manager.listTabSummaries(sessionId),
        activeTabId: manager.getActiveTab(sessionId)?.tabId ?? tab.tabId,
        dialog: tab.pendingDialog?.info ?? null,
        errorCount: tab.diagnostics.getErrorCount(),
        downloads: manager.toDownloadSummaries(tab),
      })
    }

    const replayCachedFrame = (sock: WebSocket, tab: ManagedTab): void => {
      if (sock.readyState !== WebSocket.OPEN) return
      const cached = tab.screencast.getLastEncodedFrame()
      if (cached) sock.send(cached, { binary: true })
    }

    const rebindToActiveTab = (tab: ManagedTab): void => {
      if (boundTab?.key === tab.key) return
      registerSessionViewer(tab.sessionId)
      bindToTab(tab)
      sendAttached(tab.sessionId, tab)
      replayCachedFrame(ws, tab)
      void syncTabVisibility(tab).then(() => {
        void tab.screencast.captureSnapshotFrame()
      })
    }

    ws.on('message', (raw, isBinary) => {
      if (isBinary) return
      let msg: ClientMessage
      try {
        msg = JSON.parse(raw.toString('utf8')) as ClientMessage
      } catch {
        return
      }
      if (!msg || typeof msg !== 'object') return

      void (async () => {
        try {
          if (msg.type === 'subscribe_session') {
            unsubscribeSession()
            subscribedSession = msg.sessionId
            let set = sessionSubscribers.get(msg.sessionId)
            if (!set) {
              set = new Set()
              sessionSubscribers.set(msg.sessionId, set)
            }
            set.add(ws)
            return
          }

          if (msg.type === 'subscribe_reveal') {
            revealSubscribers.add(ws)
            for (const [sid, pending] of [...pendingReveals.entries()]) {
              const pendingTab = manager.getTab(sid, pending.tabId)
              if (!pendingTab || pendingTab.page.isClosed()) {
                pendingReveals.delete(sid)
                continue
              }
              sendJson(ws, {
                type: 'reveal_tab',
                sessionId: pending.sessionId,
                tabId: pending.tabId,
                ...(pending.url ? { url: pending.url } : {}),
                ...(typeof pending.revealSeq === 'number' ? { revealSeq: pending.revealSeq } : {}),
              })
            }
            return
          }

          if (msg.type === 'attach') {
            detachCurrent()
            unregisterFollow()
            pendingReveals.delete(msg.sessionId)
            viewerClientTabIds.set(ws, msg.tabId)
            if (viewerVisibility.get(ws) === undefined) {
              viewerVisibility.set(ws, true)
            }
            const { tab, adopted } = await manager.attachTabForClient(msg.sessionId, msg.tabId, {
              targetTabId: msg.targetTabId,
              followActive: msg.followActive,
              viewport: {
                width: msg.width,
                height: msg.height,
                dpr: msg.dpr,
                stageWidth: msg.stageWidth,
                stageHeight: msg.stageHeight,
              },
              isTabOccupied: (tabKey) => {
                const viewers = activeTabViewers.get(tabKey)
                if (!viewers || viewers.size === 0) return false
                return [...viewers].some((sock) => sock !== ws && viewerClientTabIds.get(sock) !== msg.tabId)
              },
            })
            bindToTab(tab)
            registerSessionViewer(msg.sessionId)
            if (msg.followActive !== false) {
              const entry = { ws, rebind: rebindToActiveTab }
              let set = followActiveBySession.get(msg.sessionId)
              if (!set) {
                set = new Set()
                followActiveBySession.set(msg.sessionId, set)
              }
              set.add(entry)
              followEntry = { sessionId: msg.sessionId, entry }
            }
            sendAttached(msg.sessionId, tab)
            replayCachedFrame(ws, tab)
            await syncTabVisibility(tab)
            const targetUrl = msg.initialUrl || (!tab.navState.url ? settingsStore.get().homepage : '')
            if (!adopted && targetUrl && !tab.navState.url) {
              await manager.navigate(tab, targetUrl)
            } else {
              void tab.screencast.captureSnapshotFrame()
            }
            return
          }

          if (!boundTab) return
          const tab = boundTab

          switch (msg.type) {
            case 'navigate':
              await manager.navigate(tab, msg.url)
              break
            case 'go_back':
              await manager.goBack(tab)
              break
            case 'go_forward':
              await manager.goForward(tab)
              break
            case 'reload':
              await manager.reload(tab)
              break
            case 'stop':
              await manager.stop(tab)
              break
            case 'resize':
              await manager.resize(tab, msg.width, msg.height, msg.dpr, msg.stageWidth, msg.stageHeight)
              break
            case 'visibility':
              viewerVisibility.set(ws, msg.visible)
              if (msg.visible) replayCachedFrame(ws, tab)
              await syncTabVisibility(tab)
              break
            case 'frame_ack':
              tab.screencast.ack(msg.seq)
              break
            case 'mouse':
              await dispatchMouseEvent(tab.cdp, msg, tab.viewport)
              break
            case 'key':
              await dispatchKeyEvent(tab.cdp, msg)
              break
            case 'insert_text':
              await dispatchInsertText(tab.cdp, msg.text)
              break
            case 'set_control_mode':
              manager.setHud(
                tab,
                msg.mode === 'human' ? 'idle' : tab.hud.phase,
                msg.mode === 'human' ? '就绪 · 自由浏览模式' : 'AI 接管就绪',
                msg.mode,
              )
              break
            case 'takeover':
              manager.setPausedByUser(tab, true)
              break
            case 'resume_ai':
              tracker.handbackToAgent(tab.sessionId, tab, msg.note)
              break
            case 'new_tab': {
              const created = await manager.createNewTab(
                tab.sessionId,
                msg.url ?? (settingsStore.get().homepage || undefined),
                tab.viewport,
              )
              rebindToActiveTab(created)
              break
            }
            case 'switch_tab': {
              const next = await manager.wakeOrSwitchTab(tab.sessionId, msg.tabId)
              if (next) rebindToActiveTab(next)
              break
            }
            case 'close_tab': {
              const targetId = msg.tabId || tab.tabId
              const sessionId = tab.sessionId
              const closingBound = targetId === tab.tabId
              await manager.closeTab(sessionId, targetId)
              if (closingBound) {
                const fallback = manager.getActiveTab(sessionId)
                if (fallback) {
                  rebindToActiveTab(fallback)
                } else {
                  detachCurrent()
                }
              }
              break
            }
            case 'dialog_action':
              await manager.resolveDialog(tab, msg.dialogId, msg.accept, msg.promptText)
              break
            case 'inspect_point': {
              const element = await inspectElementAtPoint(tab, msg.x, msg.y)
              let screenshotPath: string | undefined
              if (msg.capture && element) {
                const pad = 10
                const shot = await captureTabScreenshot(tab, {
                  clip: {
                    x: Math.max(0, element.bbox.x - pad),
                    y: Math.max(0, element.bbox.y - pad),
                    width: element.bbox.width + pad * 2,
                    height: element.bbox.height + pad * 2,
                  },
                })
                screenshotPath = shot.path
                manager.recordAction(tab, 'pick', `拾取元素 <${element.tag}>`, element.selector)
              }
              sendJson(ws, {
                type: 'inspect_result',
                element,
                ...(msg.capture !== undefined ? { capture: msg.capture } : {}),
                ...(screenshotPath ? { screenshotPath } : {}),
              })
              break
            }
            case 'capture_to_chat': {
              const shot = await captureTabScreenshot(tab, { clip: msg.bbox })
              manager.recordAction(tab, 'screenshot', `截图发送到对话 (${shot.width}x${shot.height})`, shot.path)
              sendJson(ws, {
                type: 'capture_result',
                screenshotPath: shot.path,
                url: tab.navState.url || tab.page.url(),
                title: tab.navState.title,
                width: shot.width,
                height: shot.height,
              })
              break
            }
            case 'copy_selection': {
              manager.touchTab(tab)
              const text = await extractSelectedText(tab)
              sendJson(ws, { type: 'clipboard_text', text })
              break
            }
            case 'find_in_page': {
              manager.touchTab(tab)
              const res = await findInPage(tab, msg.query, msg.direction)
              sendJson(ws, { type: 'find_result', ...res })
              break
            }
            case 'find_clear': {
              await clearFindInPage(tab)
              sendJson(ws, { type: 'find_result', query: '', activeIndex: 0, total: 0 })
              break
            }
            case 'context_menu_query': {
              manager.touchTab(tab)
              const info = await queryContextMenuTarget(tab, msg.x, msg.y)
              sendJson(ws, { type: 'context_menu_info', info })
              break
            }
            case 'get_diagnostics': {
              sendJson(ws, { type: 'diagnostics_state', summary: tab.diagnostics.getErrorSummary(20) })
              break
            }
            case 'clear_diagnostics': {
              tab.diagnostics.getSnapshot({ clear: true })
              sendJson(ws, { type: 'diagnostics_state', summary: tab.diagnostics.getErrorSummary(20) })
              sendJson(ws, { type: 'error_count', count: 0 })
              break
            }
            case 'get_downloads': {
              sendJson(ws, { type: 'downloads_state', downloads: manager.toDownloadSummaries(tab) })
              break
            }
            case 'open_download_dir': {
              const dlDir = resolvePath(defaultDownloadsDir())
              mkdirSync(dlDir, { recursive: true })
              const target = msg.path ? resolvePath(msg.path) : dlDir
              const safeTarget = target.startsWith(dlDir) && existsSync(target) ? target : dlDir
              const cmd = process.platform === 'win32'
                ? 'explorer.exe'
                : process.platform === 'darwin'
                  ? 'open'
                  : 'xdg-open'
              const args = process.platform === 'win32' && safeTarget !== dlDir
                ? [`/select,${safeTarget}`]
                : process.platform === 'darwin' && safeTarget !== dlDir
                  ? ['-R', safeTarget]
                  : [dlDir]
              try {
                const child = spawn(cmd, args, { detached: true, stdio: 'ignore' })
                child.unref()
              } catch {
                // ignore launcher errors
              }
              break
            }
            case 'drop_files': {
              await manager.dropFilesAtPoint(tab, msg.x, msg.y, msg.files)
              break
            }
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err)
          sendJson(ws, { type: 'error', code: 'host_error', message })
        }
      })()
    })

    ws.on('close', () => {
      revealSubscribers.delete(ws)
      unregisterSessionViewer()
      unregisterFollow()
      unsubscribeSession()
      detachCurrent()
    })
    ws.on('error', () => {
      revealSubscribers.delete(ws)
      unregisterSessionViewer()
      unregisterFollow()
      unsubscribeSession()
      detachCurrent()
    })
  })

  const pkgVersion = typeof __DPB_VERSION__ === 'string' ? __DPB_VERSION__ : '0.2.0'

  const disposeStatus = ctx.webServer.register({
    kind: 'exact',
    path: STATUS_PATH,
    auth: 'required',
    handler: (req, res, peer) => {
      const access = checkRouteAccess(ctx, req, peer)
      if (!access.ok) {
        res.writeHead(access.status, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: access.reason }))
        return
      }
      const payload = {
        plugin: name,
        version: pkgVersion,
        phase: 5,
        toolsCount: PILOT_TOOL_NAMES.length,
        browser: manager.detectBrowser(),
        install: installer.getState(),
        settings: settingsStore.get(),
        runtime: manager.stats(),
      }
      res.writeHead(200, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
      })
      res.end(JSON.stringify(payload))
    },
  })

  const disposeSettingsRoute = ctx.webServer.register({
    kind: 'exact',
    path: SETTINGS_PATH,
    auth: 'required',
    handler: async (req, res, peer) => {
      const access = checkRouteAccess(ctx, req, peer)
      if (!access.ok) {
        res.writeHead(access.status, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: access.reason }))
        return
      }
      if (req.method === 'PUT' || req.method === 'POST') {
        try {
          const body = await readJsonBody(req)
          if (typeof body.executablePath === 'string') {
            const check = validateExecutablePath(body.executablePath)
            if (!check.ok) {
              res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' })
              res.end(JSON.stringify({ error: check.reason }))
              return
            }
            body.executablePath = check.path
          }
          if (typeof body.cdpEndpoint === 'string') {
            const cdpCheck = validateCdpEndpoint(body.cdpEndpoint)
            if (!cdpCheck.ok) {
              res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' })
              res.end(JSON.stringify({ error: cdpCheck.reason }))
              return
            }
            body.cdpEndpoint = cdpCheck.endpoint
          }
          const next = body.reset === true
            ? settingsStore.reset()
            : settingsStore.update(body as Partial<PilotBrowserSettings>)
          res.writeHead(200, {
            'content-type': 'application/json; charset=utf-8',
            'cache-control': 'no-store',
          })
          res.end(JSON.stringify({ settings: next, browser: manager.detectBrowser(), install: installer.getState() }))
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err)
          res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ error: message }))
        }
        return
      }
      res.writeHead(200, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
      })
      res.end(JSON.stringify({
        settings: settingsStore.get(),
        browser: manager.detectBrowser(),
        install: installer.getState(),
      }))
    },
  })

  const disposeCookiesRoute = ctx.webServer.register({
    kind: 'exact',
    path: COOKIES_PATH,
    auth: 'required',
    handler: async (req, res, peer) => {
      const access = checkRouteAccess(ctx, req, peer)
      if (!access.ok) {
        res.writeHead(access.status, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: access.reason }))
        return
      }
      if (req.method === 'POST' || req.method === 'DELETE') {
        try {
          const body = await readJsonBody(req)
          const domain = typeof body.domain === 'string' && body.domain.trim().length > 0
            ? body.domain.trim()
            : undefined
          const result = await manager.clearCookies(body.all === true ? undefined : domain)
          const domains = await manager.listCookieDomains()
          res.writeHead(200, {
            'content-type': 'application/json; charset=utf-8',
            'cache-control': 'no-store',
          })
          res.end(JSON.stringify({ cleared: result.cleared, domains }))
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err)
          res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ error: message }))
        }
        return
      }
      const domains = await manager.listCookieDomains()
      res.writeHead(200, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
      })
      res.end(JSON.stringify({
        profileMode: settingsStore.get().profileMode,
        profileDir: manager.getProfileDir(),
        domains,
      }))
    },
  })

  const disposeInstallRoute = ctx.webServer.register({
    kind: 'exact',
    path: INSTALL_BROWSER_PATH,
    auth: 'required',
    handler: (req, res, peer) => {
      const access = checkRouteAccess(ctx, req, peer)
      if (!access.ok) {
        res.writeHead(access.status, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: access.reason }))
        return
      }
      if (req.method === 'POST') {
        void installer.startInstall()
        res.writeHead(202, {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
        })
        res.end(JSON.stringify({ install: installer.getState(), browser: manager.detectBrowser() }))
        return
      }
      res.writeHead(200, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
      })
      res.end(JSON.stringify({ install: installer.getState(), browser: manager.detectBrowser() }))
    },
  })

  const disposeBookmarksRoute = ctx.webServer.register({
    kind: 'exact',
    path: BOOKMARKS_PATH,
    auth: 'required',
    handler: async (req, res, peer) => {
      const access = checkRouteAccess(ctx, req, peer)
      if (!access.ok) {
        res.writeHead(access.status, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: access.reason }))
        return
      }
      if (req.method === 'POST') {
        try {
          const body = await readJsonBody(req)
          const bookmark = bookmarksHistory.addBookmark(String(body.url || ''), String(body.title || ''))
          res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          res.end(JSON.stringify({ bookmark, bookmarks: bookmarksHistory.listBookmarks() }))
        } catch (err) {
          res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }))
        }
        return
      }
      if (req.method === 'DELETE') {
        try {
          const body = await readJsonBody(req)
          const target = String(body.id || body.url || '')
          const removed = bookmarksHistory.removeBookmark(target)
          res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          res.end(JSON.stringify({ removed, bookmarks: bookmarksHistory.listBookmarks() }))
        } catch (err) {
          res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }))
        }
        return
      }
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
      res.end(JSON.stringify({ bookmarks: bookmarksHistory.listBookmarks() }))
    },
  })

  const disposeHistoryRoute = ctx.webServer.register({
    kind: 'exact',
    path: HISTORY_PATH,
    auth: 'required',
    handler: async (req, res, peer) => {
      const access = checkRouteAccess(ctx, req, peer)
      if (!access.ok) {
        res.writeHead(access.status, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: access.reason }))
        return
      }
      if (req.method === 'POST' || req.method === 'DELETE') {
        try {
          const body = await readJsonBody(req)
          const removed = bookmarksHistory.removeHistory(body.all === true ? undefined : (typeof body.id === 'string' ? body.id : undefined))
          res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          res.end(JSON.stringify({ removed, history: bookmarksHistory.listHistory() }))
        } catch (err) {
          res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }))
        }
        return
      }
      let q = ''
      try {
        q = new URL(req.url || '/', 'http://127.0.0.1').searchParams.get('q') || ''
      } catch {
        q = ''
      }
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
      res.end(JSON.stringify({ history: bookmarksHistory.listHistory(q) }))
    },
  })

  const disposeDoctorRoute = ctx.webServer.register({
    kind: 'exact',
    path: DOCTOR_PATH,
    auth: 'required',
    handler: (req, res, peer) => {
      const access = checkRouteAccess(ctx, req, peer)
      if (!access.ok) {
        res.writeHead(access.status, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: access.reason }))
        return
      }
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
      res.end(JSON.stringify(manager.getDoctorReport(pkgVersion)))
    },
  })

  const disposeProfilesRoute = ctx.webServer.register({
    kind: 'exact',
    path: PROFILES_PATH,
    auth: 'required',
    handler: (req, res, peer) => {
      const access = checkRouteAccess(ctx, req, peer)
      if (!access.ok) {
        res.writeHead(access.status, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: access.reason }))
        return
      }
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
      res.end(JSON.stringify({
        profiles: manager.listNamedProfiles(),
        active: settingsStore.get().profileName,
      }))
    },
  })

  const prewarmTimer = setTimeout(() => {
    void manager.prewarm()
  }, 1500)
  prewarmTimer.unref?.()

  const disposeUpgrade = ctx.webServer.registerUpgrade({
    path: WS_PATH,
    auth: 'required',
    handler: (req, socket, head, peer) => {
      const access = checkRouteAccess(ctx, req, peer)
      if (!access.ok) {
        refuseUpgrade(socket, access.status, access.reason)
        return
      }
      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit('connection', ws, req)
      })
    },
  })

  if (typeof ctx.inject === 'function') {
    ctx.inject(['tools'], (scope) => {
      if (scope.tools) {
        mountTools(scope.tools)
        scope.effect(() => () => {
          disposeTools?.()
          disposeTools = null
          activeToolsRegistry = null
        }, 'dsh-pilot-browser: tools')
      }
    })
    ctx.inject(['skills'], (scope) => {
      if (scope.skills?.register) {
        scope.effect(() => {
          try {
            return scope.skills!.register(loadPilotBrowserSkill())
          } catch {
            return () => {}
          }
        }, 'dsh-pilot-browser: skill')
      }
    })
  } else if (ctx.tools) {
    mountTools(ctx.tools)
  }

  let disposeBrowserUse: (() => void | Promise<void>) | null = null
  if (process.env.DSH_PILOT_BROWSER_CLAIM_SLOT === '1' && typeof ctx.inject === 'function') {
    ctx.inject(['browserUse'], (scope) => {
      if (scope.browserUse?.register) {
        disposeBrowserUse = scope.browserUse.register('pilot-browser')
        scope.effect(() => () => disposeBrowserUse?.(), 'dsh-pilot-browser: browserUse')
      }
    })
  }

  ctx.effect(() => async () => {
    clearTimeout(prewarmTimer)
    clearInterval(heartbeat)
    disposeSettingsSub()
    disposeInstallerSub()
    installer.dispose()
    disposeTracker()
    await disposeBrowserUse?.()
    disposeTools?.()
    disposeTools = null
    sessionSubscribers.clear()
    sessionViewers.clear()
    revealSubscribers.clear()
    pendingReveals.clear()
    followActiveBySession.clear()
    activeTabViewers.clear()
    disposeUpgrade()
    disposeProfilesRoute()
    disposeDoctorRoute()
    disposeHistoryRoute()
    disposeBookmarksRoute()
    disposeCookiesRoute()
    disposeSettingsRoute()
    disposeInstallRoute()
    disposeStatus()
    for (const client of wss.clients) {
      try {
        client.terminate()
      } catch {
        // ignore
      }
    }
    try {
      wss.close()
    } catch {
      // ignore
    }
    await manager.dispose()
  }, 'dsh-pilot-browser: host')
}

export default { name, inject, apply }
