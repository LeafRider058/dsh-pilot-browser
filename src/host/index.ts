/** DSH Host Plugin entry for dsh-pilot-browser. */

import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Duplex } from 'node:stream'
import { WebSocket, WebSocketServer } from 'ws'
import { INSTALL_BROWSER_PATH, STATUS_PATH, WS_PATH, type ClientMessage, type HostMessage } from '../shared/protocol.ts'
import { AgentStatusTracker, type AgentEventBusLike } from './agent-status-tracker.ts'
import { BrowserInstaller } from './browser-installer.ts'
import { BrowserSessionManager, type ManagedTab } from './browser-session-manager.ts'
import { dispatchInsertText, dispatchKeyEvent, dispatchMouseEvent } from './input-bridge.ts'
import { checkLocalAccess, parseExtraOrigins, refuseUpgrade } from './local-auth.ts'
import { PILOT_TOOL_NAMES, registerPilotBrowserTools, type ToolRegistryLike } from './pilot-tools.ts'

export const name = 'pilot-browser'
export const inject = ['webServer']

export interface HostWebServerLike {
  register(route: {
    kind: 'exact' | 'prefix'
    path: string
    auth?: 'anonymous' | 'required' | 'deny'
    handler: (req: IncomingMessage, res: ServerResponse, peer?: unknown) => void | Promise<void>
  }): () => void
  registerUpgrade(route: {
    path: string
    auth?: 'anonymous' | 'required' | 'deny'
    handler: (req: IncomingMessage, socket: Duplex, head: Buffer, peer?: unknown) => void | Promise<void>
  }): () => void
}

export interface HostContextLike extends AgentEventBusLike {
  webServer: HostWebServerLike
  tools?: ToolRegistryLike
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

export function apply(ctx: HostContextLike): void {
  const manager = new BrowserSessionManager()
  const installer = new BrowserInstaller()
  const tracker = new AgentStatusTracker(manager)
  const disposeTracker = tracker.attach(ctx)
  const allowedOrigins = parseExtraOrigins(process.env.DSH_PILOT_BROWSER_ALLOWED_ORIGINS)
  const wss = new WebSocketServer({ noServer: true, maxPayload: WS_MAX_PAYLOAD })
  const alive = new WeakMap<WebSocket, boolean>()
  const tabSockets = new Map<string, WebSocket>()
  const sessionSubscribers = new Map<string, Set<WebSocket>>()

  const disposeInstallerSub = installer.subscribe((install, browser) => {
    for (const client of wss.clients) {
      sendJson(client, {
        type: 'browser_install_state',
        install,
        ...(browser ? { browser } : {}),
      })
    }
  })

  manager.onRevealTab = (sessionId, tabId, url) => {
    const subs = sessionSubscribers.get(sessionId)
    if (!subs) return
    for (const sock of subs) {
      sendJson(sock, { type: 'reveal_tab', sessionId, tabId, ...(url ? { url } : {}) })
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
    let subscribedSession: string | null = null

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
      if (!boundTab) return
      const currentOwner = tabSockets.get(boundTab.key)
      if (currentOwner === ws) {
        tabSockets.delete(boundTab.key)
        boundTab.onFrame = undefined
        boundTab.onNavState = undefined
        boundTab.onHudState = undefined
        boundTab.onCursorEvent = undefined
        boundTab.onActionLog = undefined
      }
      boundTab = null
    }

    const bindToTab = (tab: ManagedTab): void => {
      const prevSocket = tabSockets.get(tab.key)
      if (prevSocket && prevSocket !== ws) {
        tabSockets.delete(tab.key)
      }
      tabSockets.set(tab.key, ws)
      boundTab = tab
      tab.onFrame = (frame) => {
        if (ws.readyState === WebSocket.OPEN && ws.bufferedAmount < 4 * 1024 * 1024) {
          ws.send(frame, { binary: true })
        }
      }
      tab.onNavState = (navState) => {
        sendJson(ws, { type: 'nav_state', navState })
      }
      tab.onHudState = (hud) => {
        sendJson(ws, { type: 'hud_state', hud })
      }
      tab.onCursorEvent = (cursor) => {
        sendJson(ws, { type: 'cursor_event', cursor })
      }
      tab.onActionLog = (entries) => {
        sendJson(ws, { type: 'action_log', entries })
      }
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

          if (msg.type === 'attach') {
            detachCurrent()
            const tab = await manager.ensureTab(msg.sessionId, msg.tabId, {
              width: msg.width,
              height: msg.height,
              dpr: msg.dpr,
            })
            bindToTab(tab)
            sendJson(ws, {
              type: 'attached',
              sessionId: msg.sessionId,
              tabId: msg.tabId,
              navState: tab.navState,
              hud: tab.hud,
              browser: manager.detectBrowser(),
              actionLog: tab.actionLog,
            })
            if (msg.initialUrl && !tab.navState.url) {
              await manager.navigate(tab, msg.initialUrl)
            } else {
              await tab.screencast.setVisible(true)
              await tab.screencast.captureSnapshotFrame()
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
              await manager.resize(tab, msg.width, msg.height, msg.dpr)
              break
            case 'visibility':
              await tab.screencast.setVisible(msg.visible)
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
            case 'close_tab':
              await manager.closeTab(tab.sessionId, tab.tabId)
              detachCurrent()
              break
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err)
          sendJson(ws, { type: 'error', code: 'host_error', message })
        }
      })()
    })

    ws.on('close', () => {
      unsubscribeSession()
      detachCurrent()
    })
    ws.on('error', () => {
      unsubscribeSession()
      detachCurrent()
    })
  })

  const disposeStatus = ctx.webServer.register({
    kind: 'exact',
    path: STATUS_PATH,
    auth: 'anonymous',
    handler: (req, res) => {
      const access = checkLocalAccess(req, allowedOrigins)
      if (!access.ok) {
        res.writeHead(access.status, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: access.reason }))
        return
      }
      const payload = {
        plugin: name,
        version: '0.1.0',
        phase: 4,
        toolsCount: PILOT_TOOL_NAMES.length,
        browser: manager.detectBrowser(),
        install: installer.getState(),
        runtime: manager.stats(),
      }
      res.writeHead(200, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
      })
      res.end(JSON.stringify(payload))
    },
  })

  const disposeInstallRoute = ctx.webServer.register({
    kind: 'exact',
    path: INSTALL_BROWSER_PATH,
    auth: 'anonymous',
    handler: (req, res) => {
      const access = checkLocalAccess(req, allowedOrigins)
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

  const disposeUpgrade = ctx.webServer.registerUpgrade({
    path: WS_PATH,
    auth: 'anonymous',
    handler: (req, socket, head) => {
      const access = checkLocalAccess(req, allowedOrigins)
      if (!access.ok) {
        refuseUpgrade(socket, access.status, access.reason)
        return
      }
      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit('connection', ws, req)
      })
    },
  })

  let disposeTools: (() => void) | null = null
  if (typeof ctx.inject === 'function') {
    ctx.inject(['tools'], (scope) => {
      if (scope.tools) {
        disposeTools = registerPilotBrowserTools(scope.tools, manager, tracker)
        scope.effect(() => () => {
          disposeTools?.()
          disposeTools = null
        }, 'dsh-pilot-browser: tools')
      }
    })
  } else if (ctx.tools) {
    disposeTools = registerPilotBrowserTools(ctx.tools, manager, tracker)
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
    clearInterval(heartbeat)
    disposeInstallerSub()
    installer.dispose()
    disposeTracker()
    await disposeBrowserUse?.()
    disposeTools?.()
    disposeTools = null
    sessionSubscribers.clear()
    disposeUpgrade()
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
