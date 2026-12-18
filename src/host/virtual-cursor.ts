/** Host-side AI virtual pointer orchestrator: drives background CDP inputs & broadcasts cursor events. */

import type { ElementBBox, MouseButtonKind } from '../shared/protocol.ts'
import type { BrowserSessionManager, ManagedTab } from './browser-session-manager.ts'
import { dispatchInsertText, dispatchKeyEvent, dispatchMouseEvent } from './input-bridge.ts'

export function sleepWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve()
  if (signal?.aborted) {
    return Promise.reject(signal.reason instanceof Error ? signal.reason : new Error('Aborted'))
  }
  return new Promise((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(signal?.reason instanceof Error ? signal.reason : new Error('Aborted'))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

export async function aiClick(
  manager: BrowserSessionManager,
  tab: ManagedTab,
  opts: {
    readonly x: number
    readonly y: number
    readonly bbox?: ElementBBox
    readonly label?: string
    readonly button?: MouseButtonKind
    readonly clickCount?: number
    readonly signal?: AbortSignal
  },
): Promise<void> {
  const button = opts.button ?? 'left'
  const clickCount = Math.max(1, Math.min(3, opts.clickCount ?? 1))
  const desc = opts.label ? `「${opts.label}」` : `(${opts.x}, ${opts.y})`

  manager.setHud(tab, 'acting', `正在点击${desc}…`, 'ai')
  manager.emitCursor(tab, {
    action: 'move',
    x: opts.x,
    y: opts.y,
    bbox: opts.bbox,
    label: opts.label,
    durationMs: 220,
  })
  await sleepWithSignal(220, opts.signal)

  manager.emitCursor(tab, {
    action: 'click',
    x: opts.x,
    y: opts.y,
    bbox: opts.bbox,
    label: opts.label,
    button,
  })

  await dispatchMouseEvent(tab.cdp, { type: 'mouse', action: 'move', x: opts.x, y: opts.y }, tab.viewport)
  for (let i = 1; i <= clickCount; i += 1) {
    await dispatchMouseEvent(
      tab.cdp,
      { type: 'mouse', action: 'down', x: opts.x, y: opts.y, button, clickCount: i },
      tab.viewport,
    )
    await dispatchMouseEvent(
      tab.cdp,
      { type: 'mouse', action: 'up', x: opts.x, y: opts.y, button, clickCount: i },
      tab.viewport,
    )
  }

  await sleepWithSignal(90, opts.signal)
  await tab.screencast.captureSnapshotFrame()
  manager.setHud(tab, 'idle', 'AI 操控就绪', 'ai')
}

export async function aiHover(
  manager: BrowserSessionManager,
  tab: ManagedTab,
  opts: {
    readonly x: number
    readonly y: number
    readonly bbox?: ElementBBox
    readonly label?: string
    readonly signal?: AbortSignal
  },
): Promise<void> {
  const desc = opts.label ? `「${opts.label}」` : `(${opts.x}, ${opts.y})`
  manager.setHud(tab, 'acting', `正在悬停${desc}…`, 'ai')
  manager.emitCursor(tab, {
    action: 'hover',
    x: opts.x,
    y: opts.y,
    bbox: opts.bbox,
    label: opts.label,
    durationMs: 200,
  })
  await sleepWithSignal(200, opts.signal)
  await dispatchMouseEvent(tab.cdp, { type: 'mouse', action: 'move', x: opts.x, y: opts.y }, tab.viewport)
  await sleepWithSignal(60, opts.signal)
  await tab.screencast.captureSnapshotFrame()
  manager.setHud(tab, 'idle', 'AI 操控就绪', 'ai')
}

export async function aiType(
  manager: BrowserSessionManager,
  tab: ManagedTab,
  opts: {
    readonly text: string
    readonly target?: { readonly x: number; readonly y: number; readonly bbox?: ElementBBox; readonly label?: string }
    readonly clear?: boolean
    readonly submit?: boolean
    readonly signal?: AbortSignal
  },
): Promise<void> {
  if (opts.target) {
    await aiClick(manager, tab, {
      x: opts.target.x,
      y: opts.target.y,
      bbox: opts.target.bbox,
      label: opts.target.label,
      signal: opts.signal,
    })
  }

  const cursorX = opts.target?.x ?? tab.cursorPos.x
  const cursorY = opts.target?.y ?? tab.cursorPos.y
  manager.setHud(tab, 'acting', '正在输入文本…', 'ai')
  manager.emitCursor(tab, {
    action: 'type',
    x: cursorX,
    y: cursorY,
    bbox: opts.target?.bbox,
    label: '⌨ 输入中…',
  })

  if (opts.clear) {
    await tab.page.keyboard.press('Control+A').catch(() => undefined)
    await dispatchKeyEvent(tab.cdp, { type: 'key', action: 'keyDown', key: 'Backspace', code: 'Backspace' })
    await dispatchKeyEvent(tab.cdp, { type: 'key', action: 'keyUp', key: 'Backspace', code: 'Backspace' })
  }

  await dispatchInsertText(tab.cdp, opts.text)

  if (opts.submit) {
    await dispatchKeyEvent(tab.cdp, { type: 'key', action: 'keyDown', key: 'Enter', code: 'Enter' })
    await dispatchKeyEvent(tab.cdp, { type: 'key', action: 'keyUp', key: 'Enter', code: 'Enter' })
    await sleepWithSignal(150, opts.signal)
  } else {
    await sleepWithSignal(80, opts.signal)
  }

  await tab.screencast.captureSnapshotFrame()
  manager.setHud(tab, 'idle', 'AI 操控就绪', 'ai')
}

export async function aiScroll(
  manager: BrowserSessionManager,
  tab: ManagedTab,
  opts: {
    readonly direction: 'up' | 'down' | 'left' | 'right'
    readonly amount?: number
    readonly x?: number
    readonly y?: number
    readonly signal?: AbortSignal
  },
): Promise<{ readonly scrollX: number; readonly scrollY: number; readonly maxScrollY: number }> {
  const amount = Math.max(40, Math.min(3000, Math.round(opts.amount ?? 480)))
  const x = opts.x ?? Math.round(tab.viewport.width / 2)
  const y = opts.y ?? Math.round(tab.viewport.height / 2)

  const deltaX = opts.direction === 'left' ? -amount : opts.direction === 'right' ? amount : 0
  const deltaY = opts.direction === 'up' ? -amount : opts.direction === 'down' ? amount : 0
  const dirLabel =
    opts.direction === 'up' ? '向上' : opts.direction === 'down' ? '向下' : opts.direction === 'left' ? '向左' : '向右'

  manager.setHud(tab, 'acting', `正在${dirLabel}滚动页面…`, 'ai')
  manager.emitCursor(tab, {
    action: 'scroll',
    x,
    y,
    deltaY,
    label: `${dirLabel}滚动`,
    durationMs: 120,
  })

  await dispatchMouseEvent(
    tab.cdp,
    { type: 'mouse', action: 'wheel', x, y, deltaX, deltaY },
    tab.viewport,
  )
  await sleepWithSignal(150, opts.signal)
  await tab.screencast.captureSnapshotFrame()

  const scroll = await tab.page.evaluate(() => ({
    scrollX: Math.round(window.scrollX),
    scrollY: Math.round(window.scrollY),
    maxScrollY: Math.max(0, Math.round((document.documentElement?.scrollHeight || 0) - window.innerHeight)),
  }))

  manager.setHud(tab, 'idle', 'AI 操控就绪', 'ai')
  return scroll
}

export async function aiPress(
  manager: BrowserSessionManager,
  tab: ManagedTab,
  opts: { readonly key: string; readonly signal?: AbortSignal },
): Promise<void> {
  manager.setHud(tab, 'acting', `正在按下 ${opts.key}…`, 'ai')
  manager.emitCursor(tab, {
    action: 'type',
    x: tab.cursorPos.x,
    y: tab.cursorPos.y,
    label: `⌨ ${opts.key}`,
  })
  await tab.page.keyboard.press(opts.key)
  await sleepWithSignal(100, opts.signal)
  await tab.screencast.captureSnapshotFrame()
  manager.setHud(tab, 'idle', 'AI 操控就绪', 'ai')
}
