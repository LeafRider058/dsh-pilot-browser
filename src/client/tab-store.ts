/** Lightweight external store shared between PilotBrowserBody and PilotBrowserTitle. */

import {
  DEFAULT_PILOT_SETTINGS,
  type ActionLogEntry,
  type BrowserDetectResult,
  type BrowserInstallState,
  type HudState,
  type PendingDialogInfo,
  type PilotBrowserSettings,
  type TabNavState,
  type TabSummary,
} from '../shared/protocol.ts'

export interface ClientTabSnapshot {
  readonly navState: TabNavState
  readonly hud: HudState
  readonly actionLog: readonly ActionLogEntry[]
  readonly tabs: readonly TabSummary[]
  readonly activeTabId: string | null
  readonly dialog: PendingDialogInfo | null
  readonly connected: boolean
  readonly browser?: BrowserDetectResult
  readonly installState?: BrowserInstallState
  readonly settings: PilotBrowserSettings
  readonly hostError?: string
}

const DEFAULT_SNAPSHOT: ClientTabSnapshot = {
  navState: {
    url: '',
    title: 'Pilot Browser',
    loading: false,
    canGoBack: false,
    canGoForward: false,
  },
  hud: {
    phase: 'idle',
    label: '正在连接浏览器引擎…',
    controlMode: 'human',
  },
  actionLog: [],
  tabs: [],
  activeTabId: null,
  dialog: null,
  connected: false,
  settings: DEFAULT_PILOT_SETTINGS,
}

const snapshots = new Map<string, ClientTabSnapshot>()
const listeners = new Set<() => void>()

function emit(): void {
  for (const fn of listeners) {
    try {
      fn()
    } catch {
      // ignore subscriber errors
    }
  }
}

export function subscribeTabStore(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function getTabSnapshot(tabId: string): ClientTabSnapshot {
  return snapshots.get(tabId) ?? DEFAULT_SNAPSHOT
}

export function updateTabSnapshot(
  tabId: string,
  updater: (prev: ClientTabSnapshot) => ClientTabSnapshot,
): void {
  const prev = getTabSnapshot(tabId)
  const next = updater(prev)
  if (next === prev) return
  snapshots.set(tabId, next)
  emit()
}

export function removeTabSnapshot(tabId: string): void {
  if (snapshots.delete(tabId)) {
    emit()
  }
}
