/** WebSocket client connecting PilotBrowserBody to Host /pilot-browser/ws. */

import {
  decodeScreencastFrame,
  WS_PATH,
  type ActionLogEntry,
  type BrowserDetectResult,
  type BrowserInstallState,
  type ClientMessage,
  type ContextMenuTargetInfo,
  type CursorEventPayload,
  type DecodedScreencastFrame,
  type DiagnosticsSummary,
  type DownloadItemSummary,
  type DroppedFilePayload,
  type ElementBBox,
  type HostMessage,
  type KeyEventKind,
  type MouseActionKind,
  type MouseButtonKind,
  type PendingDialogInfo,
  type PilotBrowserSettings,
  type TabSummary,
} from '../shared/protocol.ts'
import { resolveWsUrl } from './transport-url.ts'

export interface WsClientCallbacks {
  readonly sessionId: string
  readonly tabId: string
  readonly getTargetTabId?: () => string | undefined
  readonly followActive?: boolean
  readonly getViewport: () => {
    readonly width: number
    readonly height: number
    readonly dpr: number
    readonly stageWidth?: number
    readonly stageHeight?: number
  }
  readonly getInitialUrl: () => string | undefined
  readonly onConnectedChange: (connected: boolean, detail?: string) => void
  readonly onAttached: (msg: Extract<HostMessage, { type: 'attached' }>) => void
  readonly onNavState: (msg: Extract<HostMessage, { type: 'nav_state' }>) => void
  readonly onHudState: (msg: Extract<HostMessage, { type: 'hud_state' }>) => void
  readonly onCursorEvent?: (cursor: CursorEventPayload) => void
  readonly onActionLog?: (entries: readonly ActionLogEntry[]) => void
  readonly onTabsState?: (tabs: readonly TabSummary[], activeTabId: string | null) => void
  readonly onDialogState?: (dialog: PendingDialogInfo | null) => void
  readonly onInspectResult?: (msg: Extract<HostMessage, { type: 'inspect_result' }>) => void
  readonly onCaptureResult?: (msg: Extract<HostMessage, { type: 'capture_result' }>) => void
  readonly onClipboardText?: (text: string) => void
  readonly onFindResult?: (msg: Extract<HostMessage, { type: 'find_result' }>) => void
  readonly onContextMenuInfo?: (info: ContextMenuTargetInfo) => void
  readonly onBrowserInstallState?: (install: BrowserInstallState, browser?: BrowserDetectResult) => void
  readonly onSettingsUpdated?: (settings: PilotBrowserSettings) => void
  readonly onDiagnosticsState?: (summary: DiagnosticsSummary) => void
  readonly onDownloadsState?: (downloads: readonly DownloadItemSummary[]) => void
  readonly onErrorCount?: (count: number) => void
  readonly onHostError: (message: string) => void
  readonly onFrame: (frame: { readonly seq: number; readonly width: number; readonly height: number; readonly bitmap: ImageBitmap }) => void
}

export class PilotBrowserWsClient {
  private ws: WebSocket | null = null
  private disposed = false
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private backoffMs = 500
  private reconnectAttempts = 0
  private decodingFrame = false
  private pendingFrame: DecodedScreencastFrame | null = null

  constructor(private readonly cb: WsClientCallbacks) {
    this.connect()
  }

  private buildWsUrl(): string {
    return resolveWsUrl(WS_PATH)
  }

  private connect(): void {
    if (this.disposed) return
    const wsUrl = this.buildWsUrl()
    let socket: WebSocket
    try {
      socket = new WebSocket(wsUrl)
    } catch {
      this.reconnectAttempts += 1
      this.cb.onConnectedChange(false, `无法建立 WebSocket 连接：${wsUrl}`)
      this.scheduleReconnect()
      return
    }
    socket.binaryType = 'arraybuffer'
    this.ws = socket

    socket.onopen = () => {
      if (this.disposed || this.ws !== socket) return
      this.backoffMs = 500
      this.reconnectAttempts = 0
      this.cb.onConnectedChange(true)
      const vp = this.cb.getViewport()
      const targetTabId = this.cb.getTargetTabId?.()
      this.send({
        type: 'attach',
        sessionId: this.cb.sessionId,
        tabId: this.cb.tabId,
        ...(targetTabId ? { targetTabId } : {}),
        ...(this.cb.followActive !== undefined ? { followActive: this.cb.followActive } : {}),
        width: vp.width,
        height: vp.height,
        dpr: vp.dpr,
        ...(Number.isFinite(vp.stageWidth) && (vp.stageWidth ?? 0) > 0 ? { stageWidth: Math.round(vp.stageWidth!) } : {}),
        ...(Number.isFinite(vp.stageHeight) && (vp.stageHeight ?? 0) > 0 ? { stageHeight: Math.round(vp.stageHeight!) } : {}),
        initialUrl: this.cb.getInitialUrl(),
      })
    }

    socket.onmessage = (event) => {
      if (this.disposed || this.ws !== socket) return
      if (event.data instanceof ArrayBuffer) {
        void this.handleBinaryFrame(event.data)
        return
      }
      if (typeof event.data === 'string') {
        try {
          const msg = JSON.parse(event.data) as HostMessage
          if (msg.type === 'attached') this.cb.onAttached(msg)
          else if (msg.type === 'nav_state') this.cb.onNavState(msg)
          else if (msg.type === 'hud_state') this.cb.onHudState(msg)
          else if (msg.type === 'cursor_event') this.cb.onCursorEvent?.(msg.cursor)
          else if (msg.type === 'action_log') this.cb.onActionLog?.(msg.entries)
          else if (msg.type === 'tabs_state') this.cb.onTabsState?.(msg.tabs, msg.activeTabId)
          else if (msg.type === 'dialog_state') this.cb.onDialogState?.(msg.dialog)
          else if (msg.type === 'inspect_result') this.cb.onInspectResult?.(msg)
          else if (msg.type === 'capture_result') this.cb.onCaptureResult?.(msg)
          else if (msg.type === 'clipboard_text') this.cb.onClipboardText?.(msg.text)
          else if (msg.type === 'find_result') this.cb.onFindResult?.(msg)
          else if (msg.type === 'context_menu_info') this.cb.onContextMenuInfo?.(msg.info)
          else if (msg.type === 'browser_install_state') this.cb.onBrowserInstallState?.(msg.install, msg.browser)
          else if (msg.type === 'settings_updated') this.cb.onSettingsUpdated?.(msg.settings)
          else if (msg.type === 'diagnostics_state') this.cb.onDiagnosticsState?.(msg.summary)
          else if (msg.type === 'downloads_state') this.cb.onDownloadsState?.(msg.downloads)
          else if (msg.type === 'error_count') this.cb.onErrorCount?.(msg.count)
          else if (msg.type === 'error') this.cb.onHostError(msg.message)
        } catch {
          // ignore malformed messages
        }
      }
    }

    socket.onclose = () => {
      if (this.ws === socket) this.ws = null
      this.reconnectAttempts += 1
      const detail =
        this.reconnectAttempts >= 2
          ? `无法连接 Host (${wsUrl})，正在重试…`
          : '连接断开，正在重连…'
      this.cb.onConnectedChange(false, detail)
      this.scheduleReconnect()
    }

    socket.onerror = () => {
      // onclose handles reconnect
    }
  }

  private async handleBinaryFrame(buf: ArrayBuffer): Promise<void> {
    const decoded = decodeScreencastFrame(buf)
    if (!decoded) return
    this.send({ type: 'frame_ack', seq: decoded.seq })
    if (this.decodingFrame) {
      this.pendingFrame = decoded
      return
    }
    this.decodingFrame = true
    let current: DecodedScreencastFrame | null = decoded
    try {
      while (current && !this.disposed) {
        const mime = current.format === 2 ? 'image/webp' : 'image/jpeg'
        const copy = new Uint8Array(current.payload.byteLength)
        copy.set(current.payload)
        const blob = new Blob([copy.buffer], { type: mime })
        const bitmap = await createImageBitmap(blob)
        if (this.disposed) {
          bitmap.close()
          return
        }
        this.cb.onFrame({
          seq: current.seq,
          width: current.width,
          height: current.height,
          bitmap,
        })
        current = this.pendingFrame
        this.pendingFrame = null
      }
    } catch {
      // ignore corrupted frame
    } finally {
      this.decodingFrame = false
      this.pendingFrame = null
    }
  }

  private scheduleReconnect(): void {
    if (this.disposed || this.reconnectTimer !== null) return
    const delay = this.backoffMs
    this.backoffMs = Math.min(8000, Math.round(this.backoffMs * 1.6))
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      this.connect()
    }, delay)
  }

  private send(msg: ClientMessage): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg))
    }
  }

  navigate(url: string): void {
    this.send({ type: 'navigate', url })
  }

  goBack(): void {
    this.send({ type: 'go_back' })
  }

  goForward(): void {
    this.send({ type: 'go_forward' })
  }

  reload(): void {
    this.send({ type: 'reload' })
  }

  stop(): void {
    this.send({ type: 'stop' })
  }

  resize(width: number, height: number, dpr: number, stageWidth?: number, stageHeight?: number): void {
    this.send({
      type: 'resize',
      width,
      height,
      dpr,
      ...(Number.isFinite(stageWidth) && (stageWidth ?? 0) > 0 ? { stageWidth: Math.round(stageWidth!) } : {}),
      ...(Number.isFinite(stageHeight) && (stageHeight ?? 0) > 0 ? { stageHeight: Math.round(stageHeight!) } : {}),
    })
  }

  setVisibility(visible: boolean): void {
    this.send({ type: 'visibility', visible })
  }

  sendMouse(
    action: MouseActionKind,
    x: number,
    y: number,
    opts?: {
      readonly button?: MouseButtonKind
      readonly clickCount?: number
      readonly deltaX?: number
      readonly deltaY?: number
      readonly modifiers?: number
    },
  ): void {
    this.send({
      type: 'mouse',
      action,
      x,
      y,
      ...opts,
    })
  }

  sendKey(action: KeyEventKind, key: string, code: string, modifiers = 0, text?: string): void {
    this.send({ type: 'key', action, key, code, modifiers, ...(text ? { text } : {}) })
  }

  insertText(text: string): void {
    if (!text) return
    this.send({ type: 'insert_text', text })
  }

  takeover(): void {
    this.send({ type: 'takeover' })
  }

  resumeAi(note?: string): void {
    this.send({ type: 'resume_ai', ...(note ? { note } : {}) })
  }

  newTab(url?: string): void {
    this.send({ type: 'new_tab', ...(url ? { url } : {}) })
  }

  switchTab(tabId: string): void {
    this.send({ type: 'switch_tab', tabId })
  }

  closeTab(tabId?: string): void {
    this.send({ type: 'close_tab', ...(tabId ? { tabId } : {}) })
  }

  respondDialog(dialogId: string, accept: boolean, promptText?: string): void {
    this.send({ type: 'dialog_action', dialogId, accept, ...(promptText !== undefined ? { promptText } : {}) })
  }

  inspectPoint(x: number, y: number, capture = false): void {
    this.send({ type: 'inspect_point', x, y, ...(capture ? { capture: true } : {}) })
  }

  captureToChat(bbox?: ElementBBox): void {
    this.send({ type: 'capture_to_chat', ...(bbox ? { bbox } : {}) })
  }

  copySelection(): void {
    this.send({ type: 'copy_selection' })
  }

  findInPage(query: string, direction?: 'next' | 'prev'): void {
    this.send({ type: 'find_in_page', query, ...(direction ? { direction } : {}) })
  }

  findClear(): void {
    this.send({ type: 'find_clear' })
  }

  queryContextMenu(x: number, y: number): void {
    this.send({ type: 'context_menu_query', x, y })
  }

  getDiagnostics(): void {
    this.send({ type: 'get_diagnostics' })
  }

  clearDiagnostics(): void {
    this.send({ type: 'clear_diagnostics' })
  }

  getDownloads(): void {
    this.send({ type: 'get_downloads' })
  }

  openDownloadDir(path?: string): void {
    this.send({ type: 'open_download_dir', ...(path ? { path } : {}) })
  }

  dropFiles(x: number, y: number, files: readonly DroppedFilePayload[]): void {
    this.send({ type: 'drop_files', x, y, files })
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.pendingFrame = null
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    if (this.ws) {
      try {
        this.ws.close()
      } catch {
        // ignore
      }
      this.ws = null
    }
  }
}
