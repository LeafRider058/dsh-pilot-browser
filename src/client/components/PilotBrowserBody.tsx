/** Main interactive sidebar browser viewport component. */

import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ClipboardEvent,
  type CompositionEvent,
  type DragEvent,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type SyntheticEvent,
  type WheelEvent,
} from 'react'
import {
  BOOKMARKS_PATH,
  HISTORY_PATH,
  INSTALL_BROWSER_PATH,
  type BookmarkEntry,
  type ContextMenuTargetInfo,
  type DroppedFilePayload,
  type HistoryEntry,
  type PickedElementInfo,
  type ViewportMode,
} from '../../shared/protocol.ts'
import { formatDiagnosticsForChat, formatPickedElementForChat, formatScreenshotForChat, insertIntoChatComposer } from '../composer-bridge.ts'
import { ensureStyles } from '../styles.ts'
import { getTabSnapshot, subscribeTabStore, updateTabSnapshot } from '../tab-store.ts'
import { resolveHttpUrl } from '../transport-url.ts'
import { computeFittedStageSize, computeRemoteViewport } from '../viewport-layout.ts'
import { PilotBrowserWsClient } from '../ws-client.ts'
import { BookmarksHistoryPopover } from './BookmarksHistoryPopover.tsx'
import { ContextMenu } from './ContextMenu.tsx'
import { FindBar } from './FindBar.tsx'
import { StatusHudBar } from './StatusHudBar.tsx'
import { TabStrip } from './TabStrip.tsx'
import { VirtualCursorOverlay, type VirtualCursorHandle } from './VirtualCursorOverlay.tsx'

const VIEWPORT_CYCLE: readonly ViewportMode[] = ['desktop', 'responsive', 'mobile', 'tablet']
const VIEWPORT_LABELS: Readonly<Record<ViewportMode, string>> = {
  desktop: '桌面',
  responsive: '1:1',
  mobile: '手机',
  tablet: '平板',
}

export interface TabInfoLike {
  readonly tab: {
    readonly id: string
    readonly title: string
    readonly visible: boolean
    readonly navigation: { readonly params?: { readonly url?: string; readonly tabId?: string } }
    readonly actions: {
      bindCommands(commands: { readonly refresh?: () => void }): () => void
    }
  }
}

export interface PilotBrowserBodyProps {
  readonly sessionId: string
  readonly useTabInfo: () => TabInfoLike
}

function eventModifiers(e: { altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }): number {
  return (e.altKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.metaKey ? 4 : 0) | (e.shiftKey ? 8 : 0)
}

function mapMouseButton(button: number): 'left' | 'middle' | 'right' {
  if (button === 1) return 'middle'
  if (button === 2) return 'right'
  return 'left'
}

export function PilotBrowserBody({ sessionId, useTabInfo }: PilotBrowserBodyProps): ReactNode {
  ensureStyles()
  const { tab } = useTabInfo()
  const snap = useSyncExternalStore(subscribeTabStore, () => getTabSnapshot(tab.id))
  const [draftUrl, setDraftUrl] = useState(() => tab.navigation.params?.url ?? '')
  const [editingUrl, setEditingUrl] = useState(false)
  const [viewportModeOverride, setViewportModeOverride] = useState<ViewportMode | null>(null)
  const [containerSize, setContainerSize] = useState<{ width: number; height: number } | null>(null)
  const [remoteVpSize, setRemoteVpSize] = useState<{ width: number; height: number }>({ width: 1366, height: 900 })
  const [autoTakeoverToast, setAutoTakeoverToast] = useState<string | null>(null)
  const [promptInput, setPromptInput] = useState('')
  const [pickMode, setPickMode] = useState(false)
  const [hoverPick, setHoverPick] = useState<PickedElementInfo | null>(null)
  const [selectedPick, setSelectedPick] = useState<{ readonly element: PickedElementInfo; readonly screenshotPath?: string } | null>(null)
  const [pickNote, setPickNote] = useState('')
  const [findOpen, setFindOpen] = useState(false)
  const [findQuery, setFindQuery] = useState('')
  const [findMeta, setFindMeta] = useState<{ activeIndex: number; total: number }>({ activeIndex: 0, total: 0 })
  const [ctxMenu, setCtxMenu] = useState<{ readonly x: number; readonly y: number; readonly info: ContextMenuTargetInfo } | null>(null)
  const [bookmarks, setBookmarks] = useState<readonly BookmarkEntry[]>([])
  const [history, setHistory] = useState<readonly HistoryEntry[]>([])
  const [bhOpen, setBhOpen] = useState(false)
  const [zoom, setZoom] = useState(1)
  const [diagOpen, setDiagOpen] = useState(false)
  const [dlOpen, setDlOpen] = useState(false)
  const [dragHover, setDragHover] = useState(false)
  const pendingCtxPosRef = useRef<{ x: number; y: number } | null>(null)
  const addrInputRef = useRef<HTMLInputElement | null>(null)
  const zoomRef = useRef(1)
  zoomRef.current = zoom
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pickModeRef = useRef(false)
  pickModeRef.current = pickMode
  const lastInspectAtRef = useRef(0)

  const showToast = (msg: string, durationMs = 2600): void => {
    setAutoTakeoverToast(msg)
    if (toastTimerRef.current !== null) clearTimeout(toastTimerRef.current)
    toastTimerRef.current = setTimeout(() => {
      toastTimerRef.current = null
      setAutoTakeoverToast(null)
    }, durationMs)
  }

  const viewportMode: ViewportMode = viewportModeOverride ?? snap.settings.viewportMode ?? 'desktop'

  const wrapRef = useRef<HTMLDivElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const imeRef = useRef<HTMLTextAreaElement | null>(null)
  const wsRef = useRef<PilotBrowserWsClient | null>(null)
  const cursorRef = useRef<VirtualCursorHandle | null>(null)
  const remoteVpRef = useRef<{ width: number; height: number }>({ width: 1366, height: 900 })
  const viewportModeRef = useRef<ViewportMode>(viewportMode)
  viewportModeRef.current = viewportMode
  const ZOOM_PRESETS = [0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75]
  const stepZoom = (dir: 1 | -1): void => {
    setZoom((cur) => {
      const idx = ZOOM_PRESETS.findIndex((z) => z >= cur - 0.01)
      const base = idx === -1 ? ZOOM_PRESETS.length - 1 : idx
      return ZOOM_PRESETS[Math.max(0, Math.min(ZOOM_PRESETS.length - 1, base + dir))]
    })
  }

  const lastSentVpRef = useRef<{ width: number; height: number; dpr: number; stageWidth?: number; stageHeight?: number; zoom?: number } | null>(null)
  const canvasCtxRef = useRef<{ canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null>(null)
  const composingRef = useRef(false)
  const lastComposedRef = useRef<{ text: string; at: number }>({ text: '', at: 0 })
  const lastMoveAtRef = useRef(0)
  const tabVisibleRef = useRef(tab.visible)
  tabVisibleRef.current = tab.visible

  const initialUrlRef = useRef(tab.navigation.params?.url)
  const initialTargetTabIdRef = useRef(tab.navigation.params?.tabId)

  const syncViewportSize = (force = false): void => {
    const rect = wrapRef.current?.getBoundingClientRect()
    if (!rect || rect.width < 50 || rect.height < 50) return
    const nextW = Math.round(rect.width)
    const nextH = Math.round(rect.height)
    setContainerSize((prev) => (prev && prev.width === nextW && prev.height === nextH ? prev : { width: nextW, height: nextH }))
    const vp = computeRemoteViewport(rect.width, rect.height, window.devicePixelRatio || 1, viewportModeRef.current, zoomRef.current)
    const stage = computeFittedStageSize(rect.width, rect.height, vp.width, vp.height)
    const prevSent = lastSentVpRef.current
    if (
      !force &&
      prevSent &&
      prevSent.width === vp.width &&
      prevSent.height === vp.height &&
      prevSent.dpr === vp.dpr &&
      prevSent.zoom === zoomRef.current &&
      Math.abs((prevSent.stageWidth ?? 0) - stage.width) < 16 &&
      Math.abs((prevSent.stageHeight ?? 0) - stage.height) < 16
    ) {
      return
    }
    const payload = { width: vp.width, height: vp.height, dpr: vp.dpr, stageWidth: stage.width, stageHeight: stage.height, zoom: zoomRef.current }
    lastSentVpRef.current = payload
    wsRef.current?.resize(vp.width, vp.height, vp.dpr, stage.width, stage.height)
  }

  useEffect(() => {
    if (!editingUrl) {
      setDraftUrl(snap.navState.url || initialUrlRef.current || '')
    }
  }, [snap.navState.url, editingUrl])

  useEffect(() => {
    const client = new PilotBrowserWsClient({
      sessionId,
      tabId: tab.id,
      getTargetTabId: () => initialTargetTabIdRef.current,
      followActive: true,
      getViewport: () => {
        const rect = wrapRef.current?.getBoundingClientRect()
        const vp = computeRemoteViewport(
          rect?.width ?? 0,
          rect?.height ?? 0,
          window.devicePixelRatio || 1,
          viewportModeRef.current,
          zoomRef.current,
        )
        const stage = rect && rect.width >= 50 && rect.height >= 50
          ? computeFittedStageSize(rect.width, rect.height, vp.width, vp.height)
          : undefined
        const payload = {
          width: vp.width,
          height: vp.height,
          dpr: vp.dpr,
          ...(stage ? { stageWidth: stage.width, stageHeight: stage.height } : {}),
        }
        lastSentVpRef.current = payload
        return payload
      },
      getInitialUrl: () => initialUrlRef.current,
      onConnectedChange: (connected, detail) => {
        if (!connected) {
          lastSentVpRef.current = null
        }
        updateTabSnapshot(tab.id, (prev) => ({
          ...prev,
          connected,
          hud: connected
            ? prev.hud
            : { ...prev.hud, label: detail || '连接断开，正在重连…' },
        }))
      },
      onAttached: (msg) => {
        updateTabSnapshot(tab.id, (prev) => ({
          ...prev,
          connected: true,
          navState: msg.navState,
          hud: msg.hud,
          actionLog: msg.actionLog ?? prev.actionLog,
          tabs: msg.tabs ?? prev.tabs,
          activeTabId: msg.activeTabId ?? msg.tabId,
          dialog: msg.dialog ?? null,
          errorCount: msg.errorCount ?? 0,
          downloads: msg.downloads ?? prev.downloads,
          browser: msg.browser,
          settings: msg.settings ?? prev.settings,
          hostError: undefined,
        }))
        if (msg.cursor) {
          cursorRef.current?.pushEvent(msg.cursor)
        }
        wsRef.current?.setVisibility(tabVisibleRef.current)
        lastSentVpRef.current = null
        requestAnimationFrame(() => syncViewportSize(true))
      },
      onNavState: (msg) => {
        updateTabSnapshot(tab.id, (prev) => ({
          ...prev,
          navState: msg.navState,
          hostError: undefined,
        }))
      },
      onHudState: (msg) => {
        updateTabSnapshot(tab.id, (prev) => ({
          ...prev,
          hud: msg.hud,
        }))
      },
      onCursorEvent: (cursor) => {
        cursorRef.current?.pushEvent(cursor)
      },
      onActionLog: (entries) => {
        updateTabSnapshot(tab.id, (prev) => ({
          ...prev,
          actionLog: entries,
        }))
      },
      onTabsState: (tabs, activeTabId) => {
        updateTabSnapshot(tab.id, (prev) => ({
          ...prev,
          tabs,
          activeTabId,
        }))
      },
      onDialogState: (dialog) => {
        setPromptInput(dialog?.defaultValue ?? '')
        updateTabSnapshot(tab.id, (prev) => ({
          ...prev,
          dialog,
        }))
      },
      onInspectResult: (msg) => {
        if (!msg.element) {
          if (!msg.capture) setHoverPick(null)
          return
        }
        if (msg.capture) {
          setSelectedPick({ element: msg.element, screenshotPath: msg.screenshotPath })
          setPickNote('')
          setHoverPick(null)
          setPickMode(false)
        } else if (pickModeRef.current) {
          setHoverPick(msg.element)
        }
      },
      onCaptureResult: (msg) => {
        const text = formatScreenshotForChat(msg)
        void insertIntoChatComposer(sessionId, text).then((res) => {
          showToast(
            res.method === 'composer'
              ? '已将当前页面截图插入对话输入框'
              : res.method === 'clipboard'
                ? '已将截图引用复制到剪贴板'
                : '截图已保存至本地',
          )
        })
      },
      onClipboardText: (text) => {
        if (!text) return
        void navigator.clipboard?.writeText?.(text).then(
          () => showToast('已复制选中内容到剪贴板', 1600),
          () => showToast('剪贴板写入受限', 1800),
        )
      },
      onFindResult: (msg) => {
        setFindMeta({ activeIndex: msg.activeIndex, total: msg.total })
      },
      onContextMenuInfo: (info) => {
        const pos = pendingCtxPosRef.current
        if (!pos) return
        pendingCtxPosRef.current = null
        setCtxMenu({ x: pos.x, y: pos.y, info })
      },
      onBrowserInstallState: (installState, browser) => {
        updateTabSnapshot(tab.id, (prev) => ({
          ...prev,
          installState,
          ...(browser ? { browser } : {}),
        }))
      },
      onSettingsUpdated: (settings) => {
        setViewportModeOverride(null)
        updateTabSnapshot(tab.id, (prev) => ({
          ...prev,
          settings,
        }))
      },
      onErrorCount: (count) => {
        updateTabSnapshot(tab.id, (prev) => ({
          ...prev,
          errorCount: count,
        }))
      },
      onDiagnosticsState: (summary) => {
        updateTabSnapshot(tab.id, (prev) => ({
          ...prev,
          errorCount: summary.errorCount,
          diagnostics: summary,
        }))
      },
      onDownloadsState: (downloads) => {
        updateTabSnapshot(tab.id, (prev) => ({
          ...prev,
          downloads,
        }))
      },
      onHostError: (message) => {
        updateTabSnapshot(tab.id, (prev) => ({
          ...prev,
          hostError: message,
        }))
      },
      onFrame: ({ width, height, bitmap }) => {
        const nextW = Math.max(1, width)
        const nextH = Math.max(1, height)
        if (remoteVpRef.current.width !== nextW || remoteVpRef.current.height !== nextH) {
          remoteVpRef.current = { width: nextW, height: nextH }
          setRemoteVpSize({ width: nextW, height: nextH })
        }
        const canvas = canvasRef.current
        if (!canvas) {
          bitmap.close()
          return
        }
        if (canvas.width !== bitmap.width || canvas.height !== bitmap.height) {
          canvas.width = bitmap.width
          canvas.height = bitmap.height
        }
        let ctx = canvasCtxRef.current?.canvas === canvas ? canvasCtxRef.current.ctx : null
        if (!ctx) {
          ctx =
            canvas.getContext('2d', { alpha: false, desynchronized: true }) ??
            canvas.getContext('2d')
          if (ctx) {
            ctx.imageSmoothingEnabled = true
            ctx.imageSmoothingQuality = 'high'
            canvasCtxRef.current = { canvas, ctx }
          }
        }
        if (ctx) {
          ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
        }
        bitmap.close()
      },
    })
    wsRef.current = client

    return () => {
      client.dispose()
      if (wsRef.current === client) wsRef.current = null
    }
  }, [sessionId, tab.id])

  useEffect(() => {
    return tab.actions.bindCommands({ refresh: () => { wsRef.current?.reload() } })
  }, [tab.actions])

  useEffect(() => {
    wsRef.current?.setVisibility(tab.visible)
    if (tab.visible) {
      requestAnimationFrame(() => syncViewportSize())
    }
  }, [tab.visible])

  useEffect(() => {
    syncViewportSize(true)
  }, [viewportMode, zoom])

  useEffect(() => {
    const el = wrapRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const initialRect = el.getBoundingClientRect()
    if (initialRect.width >= 50 && initialRect.height >= 50) {
      setContainerSize({ width: Math.round(initialRect.width), height: Math.round(initialRect.height) })
    }
    let timer: ReturnType<typeof setTimeout> | null = null
    const ro = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect
      if (!rect || rect.width < 50 || rect.height < 50) return
      const cw = Math.round(rect.width)
      const ch = Math.round(rect.height)
      setContainerSize((prev) => (prev && prev.width === cw && prev.height === ch ? prev : { width: cw, height: ch }))
      if (timer !== null) clearTimeout(timer)
      timer = setTimeout(() => {
        timer = null
        syncViewportSize()
      }, 120)
    })
    ro.observe(el)
    return () => {
      if (timer !== null) clearTimeout(timer)
      ro.disconnect()
    }
  }, [])

  const toRemoteCoords = (e: MouseEvent<HTMLCanvasElement>): { x: number; y: number } => {
    const canvas = canvasRef.current
    if (!canvas) return { x: 0, y: 0 }
    const rect = canvas.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return { x: 0, y: 0 }
    const relX = (e.clientX - rect.left) / rect.width
    const relY = (e.clientY - rect.top) / rect.height
    return {
      x: Math.round(relX * remoteVpRef.current.width),
      y: Math.round(relY * remoteVpRef.current.height),
    }
  }

  const handleNavigateSubmit = (e: SyntheticEvent): void => {
    e.preventDefault()
    setEditingUrl(false)
    if (!draftUrl.trim()) return
    wsRef.current?.navigate(draftUrl)
    imeRef.current?.focus()
  }

  useEffect(() => {
    if (!pickMode) return
    const onKey = (ev: globalThis.KeyboardEvent): void => {
      if (ev.key === 'Escape') {
        setPickMode(false)
        setHoverPick(null)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [pickMode])

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        clearTimeout(toastTimerRef.current)
        toastTimerRef.current = null
      }
    }
  }, [])

  const { navState, hud, actionLog, tabs, activeTabId, dialog, errorCount, diagnostics, downloads, connected, browser, installState, settings, hostError } = snap
  const hasUrl = Boolean(navState.url)
  const displayError = navState.error || hostError
  const isPausedOrWaiting = hud.pausedByUser || hud.phase === 'paused_by_user' || hud.phase === 'waiting_human'
  const isAiWorking =
    hud.phase === 'thinking' || hud.phase === 'observing' || hud.phase === 'acting' || hud.phase === 'navigating'

  const triggerAutoTakeover = (): void => {
    if (!isAiWorking || isPausedOrWaiting) return
    wsRef.current?.takeover()
    showToast('已自动接管 · 完成后点击「交回 AI 继续」')
  }

  const handleMouseMove = (e: MouseEvent<HTMLCanvasElement>): void => {
    const { x, y } = toRemoteCoords(e)
    if (pickModeRef.current) {
      const now = performance.now()
      if (now - lastInspectAtRef.current < 90) return
      lastInspectAtRef.current = now
      wsRef.current?.inspectPoint(x, y, false)
      return
    }
    // Prevent passive cursor hover from interfering while AI is actively driving
    if (isAiWorking && !isPausedOrWaiting) return
    const now = performance.now()
    if (now - lastMoveAtRef.current < 16) return
    lastMoveAtRef.current = now
    wsRef.current?.sendMouse('move', x, y, { modifiers: eventModifiers(e) })
  }

  const handleMouseDown = (e: MouseEvent<HTMLCanvasElement>): void => {
    e.preventDefault()
    const { x, y } = toRemoteCoords(e)
    if (pickModeRef.current) {
      wsRef.current?.inspectPoint(x, y, true)
      return
    }
    imeRef.current?.focus()
    triggerAutoTakeover()
    wsRef.current?.sendMouse('down', x, y, {
      button: mapMouseButton(e.button),
      clickCount: Math.max(1, e.detail || 1),
      modifiers: eventModifiers(e),
    })
  }

  const handleMouseUp = (e: MouseEvent<HTMLCanvasElement>): void => {
    if (pickModeRef.current) return
    const { x, y } = toRemoteCoords(e)
    wsRef.current?.sendMouse('up', x, y, {
      button: mapMouseButton(e.button),
      clickCount: Math.max(1, e.detail || 1),
      modifiers: eventModifiers(e),
    })
  }

  const handleWheel = (e: WheelEvent<HTMLCanvasElement>): void => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault()
      stepZoom(e.deltaY < 0 ? 1 : -1)
      return
    }
    triggerAutoTakeover()
    const rect = canvasRef.current?.getBoundingClientRect()
    const scaleFactor = rect && rect.width > 0
      ? Math.max(1, Math.min(2.5, remoteVpRef.current.width / rect.width))
      : 1
    const { x, y } = toRemoteCoords(e)
    wsRef.current?.sendMouse('wheel', x, y, {
      deltaX: Math.round(e.deltaX * scaleFactor),
      deltaY: Math.round(e.deltaY * scaleFactor),
      modifiers: eventModifiers(e),
    })
  }

  const loadBookmarks = (): void => {
    void fetch(resolveHttpUrl(BOOKMARKS_PATH), { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { bookmarks?: BookmarkEntry[] } | null) => {
        if (d && Array.isArray(d.bookmarks)) setBookmarks(d.bookmarks)
      })
      .catch(() => undefined)
  }

  const loadHistory = (): void => {
    void fetch(resolveHttpUrl(HISTORY_PATH), { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { history?: HistoryEntry[] } | null) => {
        if (d && Array.isArray(d.history)) setHistory(d.history)
      })
      .catch(() => undefined)
  }

  useEffect(() => {
    loadBookmarks()
  }, [])

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (composingRef.current || e.nativeEvent.isComposing) return
    if (e.key === 'Escape' && isAiWorking) return
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v') return
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c') {
      e.preventDefault()
      wsRef.current?.copySelection()
      return
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
      e.preventDefault()
      setFindOpen(true)
      return
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'l') {
      e.preventDefault()
      addrInputRef.current?.focus()
      addrInputRef.current?.select()
      return
    }
    if (((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'r') || e.key === 'F5') {
      e.preventDefault()
      wsRef.current?.reload()
      return
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 't') {
      e.preventDefault()
      wsRef.current?.newTab()
      return
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'w') {
      e.preventDefault()
      wsRef.current?.closeTab(activeTabId ?? undefined)
      return
    }
    if ((e.ctrlKey || e.metaKey) && (e.key === '=' || e.key === '+')) {
      e.preventDefault()
      stepZoom(1)
      return
    }
    if ((e.ctrlKey || e.metaKey) && e.key === '-') {
      e.preventDefault()
      stepZoom(-1)
      return
    }
    if ((e.ctrlKey || e.metaKey) && e.key === '0') {
      e.preventDefault()
      setZoom(1)
      return
    }
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'p') {
      e.preventDefault()
      if (isPausedOrWaiting) {
        wsRef.current?.resumeAi()
        showToast('已交回 AI 继续执行', 1500)
      } else if (isAiWorking) {
        wsRef.current?.takeover()
        showToast('已暂停 AI 并由您接管', 1500)
      }
      return
    }
    if (e.key === 'Process' || e.key === 'Dead' || e.key === 'Unidentified') return
    e.preventDefault()
    const mods = eventModifiers(e)
    const isShortcut = e.metaKey || (e.ctrlKey && !e.altKey) || (e.altKey && !e.ctrlKey)
    if (e.key.length === 1 && !isShortcut) {
      wsRef.current?.sendKey('keyDown', e.key, e.code, mods, e.key)
      return
    }
    wsRef.current?.sendKey('keyDown', e.key, e.code, mods)
  }

  const handleKeyUp = (e: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (composingRef.current || e.nativeEvent.isComposing) return
    if (e.key === 'Process' || e.key === 'Dead' || e.key === 'Unidentified') return
    e.preventDefault()
    wsRef.current?.sendKey('keyUp', e.key, e.code, eventModifiers(e))
  }

  const handleCompositionStart = (): void => {
    composingRef.current = true
  }

  const handleCompositionEnd = (e: CompositionEvent<HTMLTextAreaElement>): void => {
    composingRef.current = false
    const text = e.data || imeRef.current?.value || ''
    if (imeRef.current) imeRef.current.value = ''
    if (text) {
      lastComposedRef.current = { text, at: performance.now() }
      wsRef.current?.insertText(text)
    }
  }

  const handlePaste = (e: ClipboardEvent<HTMLTextAreaElement>): void => {
    e.preventDefault()
    const text = e.clipboardData?.getData('text/plain')
    if (text) wsRef.current?.insertText(text)
  }

  const stageSize = containerSize
    ? computeFittedStageSize(containerSize.width, containerSize.height, remoteVpSize.width, remoteVpSize.height)
    : null
  const stageStyle = stageSize
    ? { width: `${stageSize.width}px`, height: `${stageSize.height}px` }
    : { width: '100%', height: '100%' }

  return (
    <div className="dpb-root">
      {tabs.length > 0 && (
        <TabStrip
          tabs={tabs}
          activeTabId={activeTabId}
          onSwitchTab={(id) => wsRef.current?.switchTab(id)}
          onCloseTab={(id) => wsRef.current?.closeTab(id)}
          onNewTab={() => wsRef.current?.newTab()}
        />
      )}

      <div className="dpb-toolbar">
        <div className="dpb-toolbar-nav">
          <button
            type="button"
            className="dpb-btn"
            title="后退"
            aria-label="后退"
            disabled={!navState.canGoBack}
            onClick={() => wsRef.current?.goBack()}
          >
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
              <path d="M10 3.5L5.5 8L10 12.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
          <button
            type="button"
            className="dpb-btn"
            title="前进"
            aria-label="前进"
            disabled={!navState.canGoForward}
            onClick={() => wsRef.current?.goForward()}
          >
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
              <path d="M6 3.5L10.5 8L6 12.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
          <button
            type="button"
            className="dpb-btn"
            title={navState.loading ? '停止加载' : '刷新'}
            aria-label={navState.loading ? '停止加载' : '刷新'}
            disabled={!hasUrl}
            onClick={() => (navState.loading ? wsRef.current?.stop() : wsRef.current?.reload())}
          >
            {navState.loading ? (
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
                <path d="M4.5 4.5L11.5 11.5M11.5 4.5L4.5 11.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
              </svg>
            ) : (
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
                <path d="M13 8a5 5 0 1 1-1.3-3.36M13 2.8v2.7h-2.7" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            )}
          </button>
        </div>

        <form className="dpb-addr-form" onSubmit={handleNavigateSubmit}>
          <input
            ref={addrInputRef}
            className="dpb-addr-input"
            value={draftUrl}
            placeholder="输入任意网址或搜索词，按回车打开…"
            aria-label="地址栏"
            spellCheck={false}
            onFocus={(e) => {
              setEditingUrl(true)
              e.currentTarget.select()
            }}
            onBlur={() => setEditingUrl(false)}
            onChange={(e) => setDraftUrl(e.currentTarget.value)}
          />
          <span
            className="dpb-conn-dot"
            data-connected={connected ? 'true' : 'false'}
            title={connected ? '浏览器内核已连接' : '正在连接浏览器内核…'}
          />
        </form>

        <div className="dpb-toolbar-actions">
          <button
            type="button"
            className="dpb-btn dpb-picker-btn"
            data-active={pickMode ? 'true' : 'false'}
            title={pickMode ? '退出元素拾取 (Esc)' : '拾取页面元素并批注发送到对话'}
            aria-label="拾取页面元素"
            disabled={!hasUrl}
            onClick={() => {
              setPickMode((v) => !v)
              setHoverPick(null)
            }}
          >
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
              <circle cx="8" cy="8" r="4.5" stroke="currentColor" strokeWidth="1.4" />
              <path d="M8 1.5v2.2M8 12.3v2.2M1.5 8h2.2M12.3 8h2.2" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
            </svg>
          </button>

          <button
            type="button"
            className="dpb-btn"
            title="截取当前页面并发送到对话"
            aria-label="截图发送到对话"
            disabled={!hasUrl}
            onClick={() => wsRef.current?.captureToChat()}
          >
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
              <rect x="2" y="4" width="12" height="9" rx="1.5" stroke="currentColor" strokeWidth="1.4" />
              <circle cx="8" cy="8.5" r="2.2" stroke="currentColor" strokeWidth="1.4" />
              <path d="M6 4l.8-1.5h2.4L10 4" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
            </svg>
          </button>

          <button
            type="button"
            className="dpb-btn dpb-star-btn"
            data-active={hasUrl && bookmarks.some((b) => b.url === navState.url) ? 'true' : 'false'}
            title={hasUrl && bookmarks.some((b) => b.url === navState.url) ? '取消收藏' : '收藏当前页面'}
            aria-label="收藏当前页面"
            disabled={!hasUrl}
            onClick={() => {
              const curUrl = navState.url
              if (!curUrl) return
              const isBookmarked = bookmarks.some((b) => b.url === curUrl)
              void fetch(resolveHttpUrl(BOOKMARKS_PATH), {
                method: isBookmarked ? 'DELETE' : 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ url: curUrl, title: navState.title || curUrl }),
              })
                .then((r) => (r.ok ? r.json() : null))
                .then((d: { bookmarks?: BookmarkEntry[] } | null) => {
                  if (d && Array.isArray(d.bookmarks)) setBookmarks(d.bookmarks)
                  showToast(isBookmarked ? '已取消收藏' : '已添加到书签', 1600)
                })
                .catch(() => undefined)
            }}
          >
            {hasUrl && bookmarks.some((b) => b.url === navState.url) ? '★' : '☆'}
          </button>

          <button
            type="button"
            className="dpb-btn dpb-picker-btn"
            data-active={bhOpen ? 'true' : 'false'}
            title="书签与历史记录"
            aria-label="书签与历史记录"
            onClick={() => {
              const next = !bhOpen
              setBhOpen(next)
              if (next) {
                loadBookmarks()
                loadHistory()
              }
            }}
          >
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
              <path d="M3 3h10v10.5L8 10.5 3 13.5V3z" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
            </svg>
          </button>

          <div className="dpb-zoom-group" aria-label="页面缩放">
            <button type="button" className="dpb-zoom-btn" title="缩小 (Ctrl+-)" onClick={() => stepZoom(-1)}>−</button>
            <button type="button" className="dpb-zoom-btn" title="重置为 100% (Ctrl+0)" onClick={() => setZoom(1)}>
              {Math.round(zoom * 100)}%
            </button>
            <button type="button" className="dpb-zoom-btn" title="放大 (Ctrl++)" onClick={() => stepZoom(1)}>+</button>
          </div>

          <button
            type="button"
            className="dpb-btn dpb-err-badge"
            data-active={diagOpen ? 'true' : 'false'}
            title={errorCount > 0 ? `${errorCount} 条控制台/网络报错` : '控制台与网络报错'}
            aria-label="控制台与网络报错"
            onClick={() => {
              const next = !diagOpen
              setDiagOpen(next)
              setDlOpen(false)
              if (next) wsRef.current?.getDiagnostics()
            }}
          >
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
              <path d="M8 2.2l6 11.1H2L8 2.2z" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
              <path d="M8 6.4v3.4M8 11.3v.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
            </svg>
            {errorCount > 0 && <span className="dpb-err-count">{errorCount > 99 ? '99+' : errorCount}</span>}
          </button>

          <button
            type="button"
            className="dpb-btn dpb-err-badge"
            data-active={dlOpen ? 'true' : 'false'}
            title="下载列表"
            aria-label="下载列表"
            onClick={() => {
              const next = !dlOpen
              setDlOpen(next)
              setDiagOpen(false)
              if (next) wsRef.current?.getDownloads()
            }}
          >
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
              <path d="M8 2.5v7.5M5 7.5l3 3 3-3M2.5 12.8h11" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            {downloads.length > 0 && <span className="dpb-err-count" style={{ background: '#2563eb' }}>{downloads.length}</span>}
          </button>

          <button
            type="button"
            className="dpb-vp-btn"
            data-active={viewportMode !== 'responsive' ? 'true' : 'false'}
            title="点击切换视口预设：桌面 (1366) / 1:1 / 手机 (390) / 平板 (820)"
            aria-label="切换视口适配模式"
            onClick={() => {
              const idx = VIEWPORT_CYCLE.indexOf(viewportMode)
              const next = VIEWPORT_CYCLE[(idx + 1) % VIEWPORT_CYCLE.length]
              setViewportModeOverride(next)
            }}
          >
            {VIEWPORT_LABELS[viewportMode] ?? '桌面'}
          </button>

          <button
            type="button"
            className="dpb-mode-pill"
            data-mode={hud.controlMode}
            data-paused={isPausedOrWaiting ? 'true' : 'false'}
            title={isPausedOrWaiting ? '交回 AI 继续执行' : isAiWorking ? '暂停 AI 并由您接管' : '当前处于自由浏览模式'}
            onClick={() => {
              if (isPausedOrWaiting) wsRef.current?.resumeAi()
              else if (isAiWorking) wsRef.current?.takeover()
            }}
          >
            {isPausedOrWaiting ? '交回 AI' : hud.controlMode === 'ai' ? 'AI 操控中' : '自由浏览'}
          </button>

          <button
            type="button"
            className="dpb-btn"
            title="在外部浏览器打开"
            aria-label="在外部浏览器打开"
            disabled={!hasUrl}
            onClick={() => {
              if (navState.url) window.open(navState.url, '_blank', 'noopener,noreferrer')
            }}
          >
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
              <path d="M6.5 3.5H4a1.5 1.5 0 0 0-1.5 1.5v7A1.5 1.5 0 0 0 4 13.5h7a1.5 1.5 0 0 0 1.5-1.5V9.5M9.5 2.5h4v4M13.3 2.7L7.5 8.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        </div>
      </div>

      <div className="dpb-progress-track">
        {navState.loading && <div className="dpb-progress-bar" />}
      </div>

      {displayError && (
        <div className="dpb-error-banner" role="alert">
          {displayError}
        </div>
      )}

      <div
        ref={wrapRef}
        className="dpb-viewport-wrap"
        data-phase={settings.showStatusHud ? hud.phase : 'idle'}
        onDragOver={(e: DragEvent<HTMLDivElement>) => {
          if (e.dataTransfer?.types?.includes('Files')) {
            e.preventDefault()
            if (!dragHover) setDragHover(true)
          }
        }}
        onDragLeave={() => {
          if (dragHover) setDragHover(false)
        }}
        onDrop={(e: DragEvent<HTMLDivElement>) => {
          setDragHover(false)
          const dropped = e.dataTransfer?.files
          if (!dropped || dropped.length === 0) return
          e.preventDefault()
          const canvasRect = canvasRef.current?.getBoundingClientRect()
          const x = canvasRect && canvasRect.width > 0
            ? Math.round(((e.clientX - canvasRect.left) / canvasRect.width) * remoteVpRef.current.width)
            : Math.round(remoteVpRef.current.width / 2)
          const y = canvasRect && canvasRect.height > 0
            ? Math.round(((e.clientY - canvasRect.top) / canvasRect.height) * remoteVpRef.current.height)
            : Math.round(remoteVpRef.current.height / 2)
          const fileList = Array.from(dropped).slice(0, 10)
          void Promise.all(
            fileList.map(async (f): Promise<DroppedFilePayload> => {
              const maybePath = (f as File & { path?: string }).path
              if (typeof maybePath === 'string' && maybePath.length > 0) {
                return { name: f.name, mimeType: f.type, localPath: maybePath }
              }
              const buf = await f.arrayBuffer()
              const bytes = new Uint8Array(buf)
              let binary = ''
              for (let i = 0; i < bytes.byteLength; i += 0x8000) {
                binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
              }
              return { name: f.name, mimeType: f.type, base64: btoa(binary) }
            }),
          ).then((payload) => {
            wsRef.current?.dropFiles(x, y, payload)
            showToast(`正在上传 ${payload.length} 个文件…`, 2000)
          }).catch(() => {
            showToast('读取拖入文件失败', 2000)
          })
        }}
      >
        <textarea
          ref={imeRef}
          className="dpb-ime-sink"
          aria-hidden="true"
          tabIndex={-1}
          onKeyDown={handleKeyDown}
          onKeyUp={handleKeyUp}
          onCompositionStart={handleCompositionStart}
          onCompositionEnd={handleCompositionEnd}
          onPaste={handlePaste}
          onChange={(e) => {
            if (composingRef.current) return
            const val = e.currentTarget.value
            e.currentTarget.value = ''
            if (!val) return
            if (val === lastComposedRef.current.text && performance.now() - lastComposedRef.current.at < 50) {
              return
            }
            wsRef.current?.insertText(val)
          }}
        />
        <div className="dpb-stage" style={stageStyle}>
          <canvas
            ref={canvasRef}
            className="dpb-canvas"
            tabIndex={0}
            onMouseMove={handleMouseMove}
            onMouseDown={handleMouseDown}
            onMouseUp={handleMouseUp}
            onWheel={handleWheel}
            onContextMenu={(e) => {
              e.preventDefault()
              const wrapRect = wrapRef.current?.getBoundingClientRect()
              const px = Math.min(Math.max(8, e.clientX - (wrapRect?.left ?? 0)), Math.max(8, (wrapRect?.width ?? 220) - 200))
              const py = Math.min(Math.max(8, e.clientY - (wrapRect?.top ?? 0)), Math.max(8, (wrapRect?.height ?? 240) - 220))
              pendingCtxPosRef.current = { x: px, y: py }
              const { x, y } = toRemoteCoords(e)
              wsRef.current?.queryContextMenu(x, y)
            }}
          />

          {settings.showVirtualCursor && (
            <VirtualCursorOverlay
              ref={cursorRef}
              aiActive={hud.controlMode === 'ai' || isAiWorking}
              getRemoteViewport={() => remoteVpRef.current}
            />
          )}

          {pickMode && hoverPick && (
            <div
              className="dpb-picker-box"
              style={{
                left: `${(hoverPick.bbox.x / Math.max(1, remoteVpSize.width)) * 100}%`,
                top: `${(hoverPick.bbox.y / Math.max(1, remoteVpSize.height)) * 100}%`,
                width: `${(hoverPick.bbox.width / Math.max(1, remoteVpSize.width)) * 100}%`,
                height: `${(hoverPick.bbox.height / Math.max(1, remoteVpSize.height)) * 100}%`,
              }}
            >
              <span className="dpb-picker-label">
                {`<${hoverPick.tag}> ${hoverPick.selector}`}
              </span>
            </div>
          )}
        </div>

        {selectedPick && (
          <div className="dpb-dialog-backdrop" role="dialog" aria-modal="true" aria-label="批注所选元素">
            <div className="dpb-dialog-card">
              <div className="dpb-dialog-title">批注元素发送到对话</div>
              <div className="dpb-dialog-message">
                <code>{selectedPick.element.selector}</code>
                {selectedPick.element.text ? ` — ${selectedPick.element.text.slice(0, 80)}` : ''}
              </div>
              <input
                className="dpb-dialog-input"
                placeholder="输入给 AI 的修改说明或问题（可选）…"
                value={pickNote}
                onChange={(e) => {
                  const val = e.currentTarget.value
                  setPickNote(val)
                }}
              />
              <div className="dpb-dialog-actions">
                <button
                  type="button"
                  className="dpb-settings-btn"
                  onClick={() => setSelectedPick(null)}
                >
                  取消
                </button>
                <button
                  type="button"
                  className="dpb-settings-btn dpb-settings-btn-primary"
                  onClick={() => {
                    const formatted = formatPickedElementForChat(
                      selectedPick.element,
                      pickNote,
                      selectedPick.screenshotPath,
                    )
                    setSelectedPick(null)
                    void insertIntoChatComposer(sessionId, formatted).then((res) => {
                      showToast(
                        res.method === 'composer'
                          ? '已将元素批注插入对话输入框'
                          : res.method === 'clipboard'
                            ? '已将元素批注复制到剪贴板'
                            : '插入失败，请重试',
                      )
                    })
                  }}
                >
                  插入对话
                </button>
              </div>
            </div>
          </div>
        )}

        {dragHover && (
          <div className="dpb-drop-overlay">松开上传文件到当前页面</div>
        )}

        {diagOpen && (
          <div className="dpb-mini-popover" role="dialog" aria-label="控制台与网络报错">
            <div className="dpb-mini-popover-hdr">
              <span>报错诊断 ({diagnostics?.errorCount ?? errorCount})</span>
              <span className="dpb-mini-actions">
                <button
                  type="button"
                  className="dpb-zoom-btn"
                  onClick={() => {
                    if (!diagnostics) return
                    const text = formatDiagnosticsForChat(diagnostics, navState.url)
                    void insertIntoChatComposer(sessionId, text).then((res) => {
                      showToast(res.method === 'composer' ? '已将报错发送至对话输入框' : '已复制报错信息')
                    })
                    setDiagOpen(false)
                  }}
                >
                  发给 AI
                </button>
                <button type="button" className="dpb-zoom-btn" onClick={() => wsRef.current?.clearDiagnostics()}>
                  清空
                </button>
                <button type="button" className="dpb-zoom-btn" onClick={() => setDiagOpen(false)}>×</button>
              </span>
            </div>
            <div className="dpb-mini-popover-body">
              {(!diagnostics || (diagnostics.consoleErrors.length === 0 && diagnostics.networkErrors.length === 0)) ? (
                <div className="dpb-mini-item">暂无报错记录</div>
              ) : (
                <>
                  {diagnostics.consoleErrors.map((c, idx) => (
                    <div key={`c-${idx}`} className="dpb-mini-item">
                      <strong>[{c.level}]</strong> {c.text}
                    </div>
                  ))}
                  {diagnostics.networkErrors.map((n, idx) => (
                    <div key={`n-${idx}`} className="dpb-mini-item">
                      <strong>{n.method} {n.error ?? n.status}</strong> {n.url}
                      {n.responseBody && <div style={{ opacity: 0.8, marginTop: 2 }}>{n.responseBody.slice(0, 180)}</div>}
                    </div>
                  ))}
                </>
              )}
            </div>
          </div>
        )}

        {dlOpen && (
          <div className="dpb-mini-popover" role="dialog" aria-label="下载列表">
            <div className="dpb-mini-popover-hdr">
              <span>下载记录 ({downloads.length})</span>
              <span className="dpb-mini-actions">
                <button type="button" className="dpb-zoom-btn" onClick={() => wsRef.current?.openDownloadDir()}>
                  打开目录
                </button>
                <button type="button" className="dpb-zoom-btn" onClick={() => setDlOpen(false)}>×</button>
              </span>
            </div>
            <div className="dpb-mini-popover-body">
              {downloads.length === 0 ? (
                <div className="dpb-mini-item">暂无下载文件</div>
              ) : (
                [...downloads].reverse().map((d) => (
                  <div key={d.id} className="dpb-mini-item" style={{ display: 'flex', justifyContent: 'space-between', gap: 6 }}>
                    <span>{d.filename}</span>
                    <button type="button" className="dpb-zoom-btn" onClick={() => wsRef.current?.openDownloadDir(d.path)}>
                      定位
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {!hasUrl && browser && !browser.found && (
          <div className="dpb-overlay-center">
            <p className="dpb-start-title">未检测到本机 Chromium 内核</p>
            <p className="dpb-start-sub">
              请安装 Chrome / Edge，或点击下方按钮自动下载 Chromium 内核：
            </p>
            <button
              type="button"
              className="dpb-install-btn"
              disabled={installState?.status === 'installing'}
              onClick={() => {
                void fetch(resolveHttpUrl(INSTALL_BROWSER_PATH), { method: 'POST' })
              }}
            >
              {installState?.status === 'installing'
                ? `正在下载 (${installState.percent}%)…`
                : '一键下载 Chromium 内核'}
            </button>
            {installState?.status === 'installing' && (
              <div className="dpb-install-progress">
                <div className="dpb-install-bar" style={{ width: `${installState.percent}%` }} />
              </div>
            )}
            {installState?.message && installState.status !== 'idle' && (
              <p className="dpb-install-msg">{installState.message}</p>
            )}
            <p className="dpb-start-sub">
              <code>{browser.installCommand}</code>
            </p>
          </div>
        )}

        {findOpen && (
          <FindBar
            query={findQuery}
            activeIndex={findMeta.activeIndex}
            total={findMeta.total}
            onQueryChange={(q) => {
              setFindQuery(q)
              if (q.trim()) wsRef.current?.findInPage(q, 'next')
              else {
                setFindMeta({ activeIndex: 0, total: 0 })
                wsRef.current?.findClear()
              }
            }}
            onNext={() => wsRef.current?.findInPage(findQuery, 'next')}
            onPrev={() => wsRef.current?.findInPage(findQuery, 'prev')}
            onClose={() => {
              setFindOpen(false)
              setFindQuery('')
              setFindMeta({ activeIndex: 0, total: 0 })
              wsRef.current?.findClear()
            }}
          />
        )}

        {bhOpen && (
          <BookmarksHistoryPopover
            bookmarks={bookmarks}
            history={history}
            onNavigate={(url) => wsRef.current?.navigate(url)}
            onOpenNewTab={(url) => wsRef.current?.newTab(url)}
            onRemoveBookmark={(id) => {
              void fetch(resolveHttpUrl(BOOKMARKS_PATH), {
                method: 'DELETE',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ id }),
              })
                .then((r) => (r.ok ? r.json() : null))
                .then((d: { bookmarks?: BookmarkEntry[] } | null) => {
                  if (d && Array.isArray(d.bookmarks)) setBookmarks(d.bookmarks)
                })
                .catch(() => undefined)
            }}
            onRemoveHistory={(id) => {
              void fetch(resolveHttpUrl(HISTORY_PATH), {
                method: 'DELETE',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify(id ? { id } : { all: true }),
              })
                .then((r) => (r.ok ? r.json() : null))
                .then((d: { history?: HistoryEntry[] } | null) => {
                  if (d && Array.isArray(d.history)) setHistory(d.history)
                })
                .catch(() => undefined)
            }}
            onClose={() => setBhOpen(false)}
          />
        )}

        {ctxMenu && (
          <ContextMenu
            x={ctxMenu.x}
            y={ctxMenu.y}
            info={ctxMenu.info}
            canGoBack={navState.canGoBack}
            canGoForward={navState.canGoForward}
            onClose={() => setCtxMenu(null)}
            onCopyText={(text) => {
              void navigator.clipboard?.writeText?.(text).then(
                () => showToast('已复制到剪贴板', 1600),
                () => undefined,
              )
            }}
            onOpenLinkNewTab={(url) => wsRef.current?.newTab(url)}
            onGoBack={() => wsRef.current?.goBack()}
            onGoForward={() => wsRef.current?.goForward()}
            onReload={() => wsRef.current?.reload()}
            onPickElement={() => {
              setPickMode(true)
              setHoverPick(null)
            }}
            onCaptureToChat={() => wsRef.current?.captureToChat()}
          />
        )}

        {autoTakeoverToast && (
          <div className="dpb-takeover-toast" role="status">
            {autoTakeoverToast}
          </div>
        )}

        {dialog && (
          <div className="dpb-dialog-backdrop" role="dialog" aria-modal="true" aria-label="页面对话框">
            <div className="dpb-dialog-card">
              <div className="dpb-dialog-title">
                {dialog.type === 'confirm'
                  ? '页面确认'
                  : dialog.type === 'prompt'
                    ? '页面输入'
                    : dialog.type === 'beforeunload'
                      ? '离开页面确认'
                      : '页面提示'}
              </div>
              <div className="dpb-dialog-message">{dialog.message}</div>
              {dialog.type === 'prompt' && (
                <input
                  className="dpb-dialog-input"
                  value={promptInput}
                  onChange={(e) => {
                    const val = e.currentTarget.value
                    setPromptInput(val)
                  }}
                />
              )}
              <div className="dpb-dialog-actions">
                {dialog.type !== 'alert' && (
                  <button
                    type="button"
                    className="dpb-settings-btn"
                    onClick={() => wsRef.current?.respondDialog(dialog.id, false)}
                  >
                    取消
                  </button>
                )}
                <button
                  type="button"
                  className="dpb-settings-btn dpb-settings-btn-primary"
                  onClick={() =>
                    wsRef.current?.respondDialog(
                      dialog.id,
                      true,
                      dialog.type === 'prompt' ? promptInput : undefined,
                    )
                  }
                >
                  确定
                </button>
              </div>
            </div>
          </div>
        )}

        {settings.showStatusHud && (
          <StatusHudBar
            hud={hud}
            actionLog={actionLog}
            onTakeover={() => wsRef.current?.takeover()}
            onResumeAi={() => wsRef.current?.resumeAi()}
          />
        )}
      </div>
    </div>
  )
}
