/** Shared Host/Client protocol types, constants, and binary screencast codec. */

export const PLUGIN_ID = 'dsh-pilot-browser'
export const TAB_KIND = 'pilot-browser'
export const WS_PATH = '/pilot-browser/ws'
export const STATUS_PATH = '/api/dsh-pilot-browser/status'
export const INSTALL_BROWSER_PATH = '/api/dsh-pilot-browser/install-browser'
export const SETTINGS_PATH = '/api/dsh-pilot-browser/settings'
export const COOKIES_PATH = '/api/dsh-pilot-browser/cookies'
export const BOOKMARKS_PATH = '/api/dsh-pilot-browser/bookmarks'
export const HISTORY_PATH = '/api/dsh-pilot-browser/history'
export const DOCTOR_PATH = '/api/dsh-pilot-browser/doctor'
export const PROFILES_PATH = '/api/dsh-pilot-browser/profiles'

export type SearchEngineId = 'bing' | 'google' | 'baidu' | 'duckduckgo'
export type ViewportMode = 'desktop' | 'responsive' | 'mobile' | 'tablet'
export type ProfileMode = 'shared' | 'session' | 'ephemeral'
export type ScreencastFormat = 'webp' | 'jpeg'
export type ScreenshotFormat = 'jpeg' | 'png'
export type ActionSpeedMode = 'fast' | 'smooth'

export interface PilotBrowserSettings {
  readonly homepage: string
  readonly searchEngine: SearchEngineId
  readonly viewportMode: ViewportMode
  readonly profileMode: ProfileMode
  readonly profileName: string
  readonly screencastFormat: ScreencastFormat
  readonly screenshotFormat: ScreenshotFormat
  readonly actionSpeed: ActionSpeedMode
  readonly executablePath: string
  readonly proxyServer: string
  readonly screencastQuality: number
  readonly headless: boolean
  readonly cdpEndpoint: string
  readonly idleSleepMinutes: number
  readonly blockAds: boolean
  readonly prewarmBrowser: boolean
  readonly subagentInheritance: boolean
  readonly showVirtualCursor: boolean
  readonly showStatusHud: boolean
  readonly autoRevealSidebar: boolean
  readonly progressiveTools: boolean
}

export const DEFAULT_PILOT_SETTINGS: PilotBrowserSettings = {
  homepage: 'https://www.bing.com',
  searchEngine: 'bing',
  viewportMode: 'desktop',
  profileMode: 'shared',
  profileName: 'default',
  screencastFormat: 'webp',
  screenshotFormat: 'jpeg',
  actionSpeed: 'fast',
  executablePath: '',
  proxyServer: '',
  screencastQuality: 80,
  headless: true,
  cdpEndpoint: '',
  idleSleepMinutes: 15,
  blockAds: false,
  prewarmBrowser: false,
  subagentInheritance: true,
  showVirtualCursor: true,
  showStatusHud: true,
  autoRevealSidebar: true,
  progressiveTools: false,
}

export interface BookmarkEntry {
  readonly id: string
  readonly url: string
  readonly title: string
  readonly createdAt: number
}

export interface HistoryEntry {
  readonly id: string
  readonly url: string
  readonly title: string
  readonly visitedAt: number
  readonly visits: number
}

export interface ContextMenuTargetInfo {
  readonly x: number
  readonly y: number
  readonly selectedText: string
  readonly linkUrl?: string
  readonly imageUrl?: string
  readonly selector?: string
  readonly tag?: string
}

export interface DoctorReport {
  readonly ok: boolean
  readonly version: string
  readonly nodeVersion: string
  readonly platform: string
  readonly arch: string
  readonly browser: BrowserDetectResult
  readonly profileMode: ProfileMode
  readonly profileDir: string
  readonly profileDirWritable: boolean
  readonly headless: boolean
  readonly cdpEndpoint: string
  readonly screencastFormat: ScreencastFormat
  readonly runtime: {
    readonly connected: boolean
    readonly contexts: number
    readonly tabs: number
    readonly sleepingTabs: number
  }
  readonly warnings: readonly string[]
}

export interface CookieDomainSummary {
  readonly domain: string
  readonly count: number
}

export interface TabSummary {
  readonly tabId: string
  readonly url: string
  readonly title: string
  readonly loading: boolean
  readonly active: boolean
  readonly aiBusy: boolean
  readonly sleeping?: boolean
}

export interface DownloadItemSummary {
  readonly id: string
  readonly filename: string
  readonly path: string
  readonly url: string
  readonly status: 'completed' | 'failed'
  readonly bytes: number
  readonly ts: number
}

export interface DiagnosticsSummary {
  readonly errorCount: number
  readonly consoleErrors: readonly { readonly level: string; readonly text: string; readonly ts: number }[]
  readonly networkErrors: readonly {
    readonly url: string
    readonly method: string
    readonly status?: number
    readonly error?: string
    readonly responseBody?: string
    readonly ts: number
  }[]
}

export interface DroppedFilePayload {
  readonly name: string
  readonly mimeType?: string
  readonly base64?: string
  readonly localPath?: string
}

export type DialogKind = 'alert' | 'confirm' | 'prompt' | 'beforeunload'

export interface PendingDialogInfo {
  readonly id: string
  readonly type: DialogKind
  readonly message: string
  readonly defaultValue?: string
  readonly ts: number
}

export interface BrowserInstallState {
  readonly status: 'idle' | 'installing' | 'succeeded' | 'failed'
  readonly percent: number
  readonly message: string
  readonly error?: string
}

export type ControlMode = 'human' | 'ai'

export type AgentBrowserPhase =
  | 'idle'
  | 'thinking'
  | 'observing'
  | 'navigating'
  | 'acting'
  | 'waiting_human'
  | 'paused_by_user'

export interface BrowserDetectResult {
  readonly found: boolean
  readonly executablePath: string | null
  readonly source: 'env' | 'chrome' | 'edge' | 'chromium' | 'playwright-cache' | 'none'
  readonly installCommand: string
}

export interface TabNavState {
  readonly url: string
  readonly title: string
  readonly loading: boolean
  readonly canGoBack: boolean
  readonly canGoForward: boolean
  readonly error?: string
}

export interface HudState {
  readonly phase: AgentBrowserPhase
  readonly label: string
  readonly controlMode: ControlMode
  readonly detail?: string
  readonly pausedByUser?: boolean
}

export type ActionLogKind =
  | 'navigate'
  | 'snapshot'
  | 'click'
  | 'type'
  | 'hover'
  | 'scroll'
  | 'press'
  | 'eval'
  | 'tabs'
  | 'wait'
  | 'dialog'
  | 'read'
  | 'screenshot'
  | 'batch'
  | 'draw'
  | 'pick'
  | 'human'
  | 'system'

export interface ActionLogEntry {
  readonly id: string
  readonly ts: number
  readonly kind: ActionLogKind
  readonly text: string
  readonly detail?: string
}

export interface ElementBBox {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export interface PickedElementInfo {
  readonly selector: string
  readonly tag: string
  readonly role: string
  readonly text: string
  readonly htmlSnippet: string
  readonly styles: Readonly<Record<string, string>>
  readonly bbox: ElementBBox
  readonly url: string
  readonly title: string
}

export type CursorActionKind = 'move' | 'click' | 'hover' | 'type' | 'scroll' | 'hide'

export interface CursorEventPayload {
  readonly action: CursorActionKind
  readonly x: number
  readonly y: number
  readonly label?: string
  readonly bbox?: ElementBBox
  readonly button?: MouseButtonKind
  readonly deltaY?: number
  readonly durationMs?: number
}

export type MouseActionKind = 'move' | 'down' | 'up' | 'wheel'
export type MouseButtonKind = 'none' | 'left' | 'right' | 'middle'
export type KeyEventKind = 'keyDown' | 'keyUp'

export type ClientMessage =
  | {
      readonly type: 'attach'
      readonly sessionId: string
      readonly tabId: string
      readonly targetTabId?: string
      readonly followActive?: boolean
      readonly width?: number
      readonly height?: number
      readonly dpr?: number
      readonly stageWidth?: number
      readonly stageHeight?: number
      readonly initialUrl?: string
    }
  | { readonly type: 'navigate'; readonly url: string }
  | { readonly type: 'go_back' }
  | { readonly type: 'go_forward' }
  | { readonly type: 'reload' }
  | { readonly type: 'stop' }
  | {
      readonly type: 'resize'
      readonly width: number
      readonly height: number
      readonly dpr?: number
      readonly stageWidth?: number
      readonly stageHeight?: number
    }
  | { readonly type: 'visibility'; readonly visible: boolean }
  | { readonly type: 'frame_ack'; readonly seq: number }
  | {
      readonly type: 'mouse'
      readonly action: MouseActionKind
      readonly x: number
      readonly y: number
      readonly button?: MouseButtonKind
      readonly buttons?: number
      readonly clickCount?: number
      readonly deltaX?: number
      readonly deltaY?: number
      readonly modifiers?: number
    }
  | {
      readonly type: 'key'
      readonly action: KeyEventKind
      readonly key: string
      readonly code: string
      readonly text?: string
      readonly modifiers?: number
    }
  | { readonly type: 'insert_text'; readonly text: string }
  | { readonly type: 'set_control_mode'; readonly mode: ControlMode }
  | { readonly type: 'subscribe_session'; readonly sessionId: string }
  | { readonly type: 'subscribe_reveal' }
  | { readonly type: 'takeover' }
  | { readonly type: 'resume_ai'; readonly note?: string }
  | { readonly type: 'new_tab'; readonly url?: string }
  | { readonly type: 'switch_tab'; readonly tabId: string }
  | { readonly type: 'close_tab'; readonly tabId?: string }
  | { readonly type: 'dialog_action'; readonly dialogId: string; readonly accept: boolean; readonly promptText?: string }
  | { readonly type: 'inspect_point'; readonly x: number; readonly y: number; readonly capture?: boolean }
  | { readonly type: 'capture_to_chat'; readonly bbox?: ElementBBox }
  | { readonly type: 'copy_selection' }
  | { readonly type: 'find_in_page'; readonly query: string; readonly direction?: 'next' | 'prev' }
  | { readonly type: 'find_clear' }
  | { readonly type: 'context_menu_query'; readonly x: number; readonly y: number }
  | { readonly type: 'get_diagnostics' }
  | { readonly type: 'clear_diagnostics' }
  | { readonly type: 'get_downloads' }
  | { readonly type: 'open_download_dir'; readonly path?: string }
  | { readonly type: 'drop_files'; readonly x: number; readonly y: number; readonly files: readonly DroppedFilePayload[] }

export type HostMessage =
  | {
      readonly type: 'attached'
      readonly sessionId: string
      readonly tabId: string
      readonly navState: TabNavState
      readonly hud: HudState
      readonly cursor?: CursorEventPayload
      readonly browser: BrowserDetectResult
      readonly actionLog?: readonly ActionLogEntry[]
      readonly settings?: PilotBrowserSettings
      readonly tabs?: readonly TabSummary[]
      readonly activeTabId?: string | null
      readonly dialog?: PendingDialogInfo | null
      readonly errorCount?: number
      readonly downloads?: readonly DownloadItemSummary[]
    }
  | { readonly type: 'nav_state'; readonly navState: TabNavState }
  | { readonly type: 'hud_state'; readonly hud: HudState }
  | { readonly type: 'cursor_event'; readonly cursor: CursorEventPayload }
  | { readonly type: 'action_log'; readonly entries: readonly ActionLogEntry[] }
  | { readonly type: 'tabs_state'; readonly tabs: readonly TabSummary[]; readonly activeTabId: string | null }
  | { readonly type: 'dialog_state'; readonly dialog: PendingDialogInfo | null }
  | {
      readonly type: 'inspect_result'
      readonly element: PickedElementInfo | null
      readonly capture?: boolean
      readonly screenshotPath?: string
    }
  | {
      readonly type: 'capture_result'
      readonly screenshotPath: string
      readonly url: string
      readonly title: string
      readonly width: number
      readonly height: number
    }
  | { readonly type: 'clipboard_text'; readonly text: string }
  | { readonly type: 'find_result'; readonly query: string; readonly activeIndex: number; readonly total: number }
  | { readonly type: 'context_menu_info'; readonly info: ContextMenuTargetInfo }
  | { readonly type: 'reveal_tab'; readonly sessionId: string; readonly tabId: string; readonly url?: string; readonly revealSeq?: number }
  | { readonly type: 'browser_install_state'; readonly install: BrowserInstallState; readonly browser?: BrowserDetectResult }
  | { readonly type: 'settings_updated'; readonly settings: PilotBrowserSettings }
  | { readonly type: 'diagnostics_state'; readonly summary: DiagnosticsSummary }
  | { readonly type: 'downloads_state'; readonly downloads: readonly DownloadItemSummary[] }
  | { readonly type: 'error_count'; readonly count: number }
  | { readonly type: 'error'; readonly code: string; readonly message: string }

/**
 * Binary Screencast Frame Layout (9-byte header + image payload):
 * - Byte 0:     format (1 = jpeg, 2 = webp)
 * - Bytes 1..4: uint32 BE sequence number
 * - Bytes 5..6: uint16 BE viewport width (CSS px)
 * - Bytes 7..8: uint16 BE viewport height (CSS px)
 * - Bytes 9..N: encoded image bytes
 */
export const FRAME_HEADER_SIZE = 9
export const FRAME_FORMAT_JPEG = 1
export const FRAME_FORMAT_WEBP = 2

export interface DecodedScreencastFrame {
  readonly format: number
  readonly seq: number
  readonly width: number
  readonly height: number
  readonly payload: Uint8Array
}

export function encodeScreencastFrame(
  format: number,
  seq: number,
  width: number,
  height: number,
  payload: Uint8Array,
): Uint8Array {
  const out = new Uint8Array(FRAME_HEADER_SIZE + payload.byteLength)
  const view = new DataView(out.buffer, out.byteOffset, FRAME_HEADER_SIZE)
  view.setUint8(0, format & 0xff)
  view.setUint32(1, seq >>> 0, false)
  view.setUint16(5, Math.max(0, Math.min(65535, Math.round(width))), false)
  view.setUint16(7, Math.max(0, Math.min(65535, Math.round(height))), false)
  out.set(payload, FRAME_HEADER_SIZE)
  return out
}

export function decodeScreencastFrame(data: ArrayBuffer | Uint8Array): DecodedScreencastFrame | null {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data)
  if (bytes.byteLength < FRAME_HEADER_SIZE) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, FRAME_HEADER_SIZE)
  const format = view.getUint8(0)
  const seq = view.getUint32(1, false)
  const width = view.getUint16(5, false)
  const height = view.getUint16(7, false)
  const payload = bytes.subarray(FRAME_HEADER_SIZE)
  return { format, seq, width, height, payload }
}
