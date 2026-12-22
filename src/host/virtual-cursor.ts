/** Host-side AI virtual pointer orchestrator: drives background CDP inputs & broadcasts cursor events. */

import type { ElementBBox, MouseButtonKind } from '../shared/protocol.ts'
import {
  abortReasonOf,
  createTimeoutError,
  raceWithDialogOrTimeout,
  raceWithTimeoutAndSignal,
  throwIfAborted,
} from './abort-utils.ts'
import type { BrowserSessionManager, ManagedTab } from './browser-session-manager.ts'
import type { Point2D } from './curve-math.ts'
import { dispatchInsertText, dispatchKeyEvent, dispatchMouseEvent } from './input-bridge.ts'

const INPUT_TIMEOUT_MS = 4_000
const DRAG_STEP_TIMEOUT_MS = 3_000

interface ActionTimings {
  readonly clickPreMs: number
  readonly clickPostMs: number
  readonly hoverPreMs: number
  readonly hoverPostMs: number
  readonly typePostMs: number
  readonly typeSubmitPostMs: number
  readonly scrollPostMs: number
  readonly pressPostMs: number
  readonly dragPreMs: number
  readonly dragStepMs: number
  readonly dragPostMs: number
  readonly drawStartMs: number
  readonly drawInterStrokeMs: number
  readonly drawDefaultStepMs: number
}

function getActionTimings(manager: BrowserSessionManager, tab: ManagedTab): ActionTimings {
  const fast = manager.getSettings().actionSpeed !== 'smooth'
  const hasViewer = manager.hasTabListeners(tab)
  if (!hasViewer) {
    return {
      clickPreMs: 0,
      clickPostMs: fast ? 20 : 40,
      hoverPreMs: 0,
      hoverPostMs: 15,
      typePostMs: fast ? 20 : 40,
      typeSubmitPostMs: fast ? 60 : 120,
      scrollPostMs: fast ? 40 : 100,
      pressPostMs: fast ? 25 : 80,
      dragPreMs: 0,
      dragStepMs: fast ? 10 : 25,
      dragPostMs: fast ? 30 : 100,
      drawStartMs: 0,
      drawInterStrokeMs: fast ? 15 : 40,
      drawDefaultStepMs: fast ? 4 : 8,
    }
  }
  if (fast) {
    return {
      clickPreMs: 45,
      clickPostMs: 30,
      hoverPreMs: 40,
      hoverPostMs: 20,
      typePostMs: 25,
      typeSubmitPostMs: 80,
      scrollPostMs: 50,
      pressPostMs: 30,
      dragPreMs: 45,
      dragStepMs: 12,
      dragPostMs: 40,
      drawStartMs: 25,
      drawInterStrokeMs: 20,
      drawDefaultStepMs: 4,
    }
  }
  return {
    clickPreMs: 180,
    clickPostMs: 100,
    hoverPreMs: 160,
    hoverPostMs: 50,
    typePostMs: 70,
    typeSubmitPostMs: 150,
    scrollPostMs: 120,
    pressPostMs: 80,
    dragPreMs: 150,
    dragStepMs: 28,
    dragPostMs: 100,
    drawStartMs: 70,
    drawInterStrokeMs: 40,
    drawDefaultStepMs: 8,
  }
}

function assertNoPendingDialog(tab: ManagedTab): void {
  if (tab.pendingDialog) {
    throw new Error(`页面存在未处理的原生对话框 (${tab.pendingDialog.info.type})，请先等待用户在侧边栏处理`)
  }
}

function triggerBestEffortFrame(tab: ManagedTab): void {
  if (tab.page.isClosed() || tab.pendingDialog || !tab.screencast.isVisible()) return
  void tab.screencast.captureSnapshotFrame()
}

function resetAiHud(manager: BrowserSessionManager, tab: ManagedTab): void {
  if (!tab.page.isClosed() && !tab.pendingDialog && !tab.pausedByUser) {
    manager.setHud(tab, 'idle', 'AI 操控就绪', 'ai')
  }
}

function buttonMask(button: MouseButtonKind): number {
  if (button === 'left') return 1
  if (button === 'right') return 2
  if (button === 'middle') return 4
  return 0
}

export function sleepWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve()
  throwIfAborted(signal)
  return new Promise((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(abortReasonOf(signal))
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
    readonly skipPostSleep?: boolean
    readonly skipPostFrame?: boolean
    readonly signal?: AbortSignal
  },
): Promise<void> {
  const button = opts.button ?? 'left'
  const clickCount = Math.max(1, Math.min(3, opts.clickCount ?? 1))
  const desc = opts.label ? `「${opts.label}」` : `(${opts.x}, ${opts.y})`
  const timings = getActionTimings(manager, tab)
  assertNoPendingDialog(tab)

  manager.setHud(tab, 'acting', `正在点击${desc}…`, 'ai')
  try {
    manager.emitCursor(tab, {
      action: 'move',
      x: opts.x,
      y: opts.y,
      bbox: opts.bbox,
      label: opts.label,
      durationMs: Math.max(40, timings.clickPreMs),
    })
    if (timings.clickPreMs > 0) {
      await sleepWithSignal(timings.clickPreMs, opts.signal)
    }

    manager.emitCursor(tab, {
      action: 'click',
      x: opts.x,
      y: opts.y,
      bbox: opts.bbox,
      label: opts.label,
      button,
      durationMs: 180,
    })

    const moveRes = await raceWithDialogOrTimeout(
      dispatchMouseEvent(tab.cdp, { type: 'mouse', action: 'move', x: opts.x, y: opts.y, button: 'none', buttons: 0 }, tab.viewport),
      tab,
      INPUT_TIMEOUT_MS,
      'click:move',
      opts.signal,
    )
    if (moveRes.status === 'dialog') return
    if (moveRes.status === 'timeout') throw createTimeoutError('click:move', INPUT_TIMEOUT_MS)

    for (let i = 1; i <= clickCount; i += 1) {
      throwIfAborted(opts.signal)
      const downRes = await raceWithDialogOrTimeout(
        dispatchMouseEvent(
          tab.cdp,
          { type: 'mouse', action: 'down', x: opts.x, y: opts.y, button, clickCount: i },
          tab.viewport,
        ),
        tab,
        INPUT_TIMEOUT_MS,
        'click:down',
        opts.signal,
      )
      if (downRes.status === 'dialog') return
      if (downRes.status === 'timeout') throw createTimeoutError('click:down', INPUT_TIMEOUT_MS)

      const upRes = await raceWithDialogOrTimeout(
        dispatchMouseEvent(
          tab.cdp,
          { type: 'mouse', action: 'up', x: opts.x, y: opts.y, button, clickCount: i },
          tab.viewport,
        ),
        tab,
        INPUT_TIMEOUT_MS,
        'click:up',
        opts.signal,
      )
      if (upRes.status === 'dialog' || upRes.status === 'timeout') return
    }

    if (!opts.skipPostSleep && timings.clickPostMs > 0) {
      await sleepWithSignal(timings.clickPostMs, opts.signal)
    }
    if (!opts.skipPostFrame) {
      triggerBestEffortFrame(tab)
      if (manager.hasTabListeners(tab)) {
        setTimeout(() => {
          triggerBestEffortFrame(tab)
        }, 220).unref?.()
      }
    }
  } finally {
    resetAiHud(manager, tab)
  }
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
  const timings = getActionTimings(manager, tab)
  manager.setHud(tab, 'acting', `正在悬停${desc}…`, 'ai')
  try {
    manager.emitCursor(tab, {
      action: 'hover',
      x: opts.x,
      y: opts.y,
      bbox: opts.bbox,
      label: opts.label,
      durationMs: Math.max(40, timings.hoverPreMs),
    })
    if (timings.hoverPreMs > 0) {
      await sleepWithSignal(timings.hoverPreMs, opts.signal)
    }
    const moveRes = await raceWithDialogOrTimeout(
      dispatchMouseEvent(tab.cdp, { type: 'mouse', action: 'move', x: opts.x, y: opts.y, button: 'none', buttons: 0 }, tab.viewport),
      tab,
      INPUT_TIMEOUT_MS,
      'hover:move',
      opts.signal,
    )
    if (moveRes.status === 'dialog') return
    if (moveRes.status === 'timeout') throw createTimeoutError('hover:move', INPUT_TIMEOUT_MS)
    if (timings.hoverPostMs > 0) {
      await sleepWithSignal(timings.hoverPostMs, opts.signal)
    }
    triggerBestEffortFrame(tab)
  } finally {
    resetAiHud(manager, tab)
  }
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
  assertNoPendingDialog(tab)
  const timings = getActionTimings(manager, tab)
  if (opts.target) {
    await aiClick(manager, tab, {
      x: opts.target.x,
      y: opts.target.y,
      bbox: opts.target.bbox,
      label: opts.target.label,
      skipPostSleep: true,
      skipPostFrame: true,
      signal: opts.signal,
    })
    if (tab.pendingDialog) return
  }

  const cursorX = opts.target?.x ?? tab.cursorPos.x
  const cursorY = opts.target?.y ?? tab.cursorPos.y
  manager.setHud(tab, 'acting', '正在输入文本…', 'ai')
  try {
    manager.emitCursor(tab, {
      action: 'type',
      x: cursorX,
      y: cursorY,
      bbox: opts.target?.bbox,
      label: '⌨ 输入中…',
    })

    if (opts.clear) {
      await raceWithDialogOrTimeout(
        tab.page.keyboard.press('Control+A').catch(() => undefined),
        tab,
        INPUT_TIMEOUT_MS,
        'type:clearSelect',
        opts.signal,
      )
      if (tab.pendingDialog) return
      const kd = await raceWithDialogOrTimeout(
        dispatchKeyEvent(tab.cdp, { type: 'key', action: 'keyDown', key: 'Backspace', code: 'Backspace' }),
        tab,
        INPUT_TIMEOUT_MS,
        'type:backspaceDown',
        opts.signal,
      )
      if (kd.status === 'dialog') return
      const ku = await raceWithDialogOrTimeout(
        dispatchKeyEvent(tab.cdp, { type: 'key', action: 'keyUp', key: 'Backspace', code: 'Backspace' }),
        tab,
        INPUT_TIMEOUT_MS,
        'type:backspaceUp',
        opts.signal,
      )
      if (ku.status === 'dialog') return
    }

    const ins = await raceWithDialogOrTimeout(
      dispatchInsertText(tab.cdp, opts.text),
      tab,
      5_000,
      'type:insertText',
      opts.signal,
    )
    if (ins.status === 'dialog') return
    if (ins.status === 'timeout') throw createTimeoutError('type:insertText', 5_000)

    if (opts.submit) {
      const ekd = await raceWithDialogOrTimeout(
        dispatchKeyEvent(tab.cdp, { type: 'key', action: 'keyDown', key: 'Enter', code: 'Enter' }),
        tab,
        INPUT_TIMEOUT_MS,
        'type:enterDown',
        opts.signal,
      )
      if (ekd.status === 'dialog') return
      const eku = await raceWithDialogOrTimeout(
        dispatchKeyEvent(tab.cdp, { type: 'key', action: 'keyUp', key: 'Enter', code: 'Enter' }),
        tab,
        INPUT_TIMEOUT_MS,
        'type:enterUp',
        opts.signal,
      )
      if (eku.status === 'dialog') return
      if (timings.typeSubmitPostMs > 0) {
        await sleepWithSignal(timings.typeSubmitPostMs, opts.signal)
      }
    } else if (timings.typePostMs > 0) {
      await sleepWithSignal(timings.typePostMs, opts.signal)
    }

    triggerBestEffortFrame(tab)
  } finally {
    resetAiHud(manager, tab)
  }
}

export async function aiScroll(
  manager: BrowserSessionManager,
  tab: ManagedTab,
  opts: {
    readonly direction: 'up' | 'down' | 'left' | 'right'
    readonly amount?: number
    readonly x?: number
    readonly y?: number
    readonly target?: { readonly x: number; readonly y: number; readonly bbox?: ElementBBox; readonly label?: string }
    readonly signal?: AbortSignal
  },
): Promise<{ readonly scrollX: number; readonly scrollY: number; readonly maxScrollY: number }> {
  const amount = Math.max(40, Math.min(3000, Math.round(opts.amount ?? 480)))
  const x = opts.target?.x ?? opts.x ?? Math.round(tab.viewport.width / 2)
  const y = opts.target?.y ?? opts.y ?? Math.round(tab.viewport.height / 2)

  const deltaX = opts.direction === 'left' ? -amount : opts.direction === 'right' ? amount : 0
  const deltaY = opts.direction === 'up' ? -amount : opts.direction === 'down' ? amount : 0
  const dirLabel =
    opts.direction === 'up' ? '向上' : opts.direction === 'down' ? '向下' : opts.direction === 'left' ? '向左' : '向右'

  const timings = getActionTimings(manager, tab)
  manager.setHud(tab, 'acting', `正在${dirLabel}滚动${opts.target?.label ? `「${opts.target.label}」` : '页面'}…`, 'ai')
  try {
    manager.emitCursor(tab, {
      action: 'scroll',
      x,
      y,
      ...(opts.target?.bbox ? { bbox: opts.target.bbox } : {}),
      deltaY,
      label: `${dirLabel}滚动`,
      durationMs: 120,
    })

    const wheelRes = await raceWithDialogOrTimeout(
      dispatchMouseEvent(
        tab.cdp,
        { type: 'mouse', action: 'wheel', x, y, deltaX, deltaY },
        tab.viewport,
      ),
      tab,
      INPUT_TIMEOUT_MS,
      'scroll:wheel',
      opts.signal,
    )
    if (wheelRes.status === 'dialog') {
      return { scrollX: 0, scrollY: 0, maxScrollY: 0 }
    }
    if (wheelRes.status === 'timeout') {
      throw createTimeoutError('scroll:wheel', INPUT_TIMEOUT_MS)
    }
    if (timings.scrollPostMs > 0) {
      await sleepWithSignal(timings.scrollPostMs, opts.signal)
    }
    triggerBestEffortFrame(tab)

    if (tab.page.isClosed() || tab.pendingDialog) {
      return { scrollX: 0, scrollY: 0, maxScrollY: 0 }
    }
    try {
      const scroll = await raceWithTimeoutAndSignal(
        tab.page.evaluate(() => ({
          scrollX: Math.round(window.scrollX),
          scrollY: Math.round(window.scrollY),
          maxScrollY: Math.max(0, Math.round((document.documentElement?.scrollHeight || 0) - window.innerHeight)),
        })),
        2_500,
        'scroll:readPos',
        opts.signal,
      )
      return scroll
    } catch (err) {
      if (opts.signal?.aborted) throw err
      return { scrollX: 0, scrollY: 0, maxScrollY: 0 }
    }
  } finally {
    resetAiHud(manager, tab)
  }
}

export async function aiPress(
  manager: BrowserSessionManager,
  tab: ManagedTab,
  opts: { readonly key: string; readonly signal?: AbortSignal },
): Promise<void> {
  assertNoPendingDialog(tab)
  const timings = getActionTimings(manager, tab)
  manager.setHud(tab, 'acting', `正在按下 ${opts.key}…`, 'ai')
  try {
    manager.emitCursor(tab, {
      action: 'type',
      x: tab.cursorPos.x,
      y: tab.cursorPos.y,
      label: `⌨ ${opts.key}`,
    })
    const res = await raceWithDialogOrTimeout(
      tab.page.keyboard.press(opts.key),
      tab,
      INPUT_TIMEOUT_MS,
      'press',
      opts.signal,
    )
    if (res.status === 'dialog') return
    if (res.status === 'timeout') throw createTimeoutError('press', INPUT_TIMEOUT_MS)
    if (timings.pressPostMs > 0) {
      await sleepWithSignal(timings.pressPostMs, opts.signal)
    }
    triggerBestEffortFrame(tab)
  } finally {
    resetAiHud(manager, tab)
  }
}

export async function aiDrag(
  manager: BrowserSessionManager,
  tab: ManagedTab,
  opts: {
    readonly from: { readonly x: number; readonly y: number; readonly bbox?: ElementBBox; readonly label?: string }
    readonly to: { readonly x: number; readonly y: number; readonly bbox?: ElementBBox; readonly label?: string }
    readonly signal?: AbortSignal
  },
): Promise<void> {
  assertNoPendingDialog(tab)
  const timings = getActionTimings(manager, tab)
  manager.setHud(tab, 'acting', `正在拖拽${opts.from.label ? `「${opts.from.label}」` : ''}…`, 'ai')
  let pressed = false
  let lastX = opts.from.x
  let lastY = opts.from.y
  try {
    manager.emitCursor(tab, {
      action: 'move',
      x: opts.from.x,
      y: opts.from.y,
      bbox: opts.from.bbox,
      label: opts.from.label || '拖拽起点',
      durationMs: Math.max(40, timings.dragPreMs),
    })
    if (timings.dragPreMs > 0) {
      await sleepWithSignal(timings.dragPreMs, opts.signal)
    }
    const move0 = await raceWithDialogOrTimeout(
      dispatchMouseEvent(tab.cdp, { type: 'mouse', action: 'move', x: opts.from.x, y: opts.from.y, button: 'none', buttons: 0 }, tab.viewport),
      tab,
      INPUT_TIMEOUT_MS,
      'drag:moveStart',
      opts.signal,
    )
    if (move0.status === 'dialog') return
    if (move0.status === 'timeout') throw createTimeoutError('drag:moveStart', INPUT_TIMEOUT_MS)

    const down = await raceWithDialogOrTimeout(
      dispatchMouseEvent(tab.cdp, { type: 'mouse', action: 'down', x: opts.from.x, y: opts.from.y, button: 'left', buttons: 1, clickCount: 1 }, tab.viewport),
      tab,
      INPUT_TIMEOUT_MS,
      'drag:down',
      opts.signal,
    )
    if (down.status === 'dialog') return
    if (down.status === 'timeout') throw createTimeoutError('drag:down', INPUT_TIMEOUT_MS)
    pressed = true

    const steps = 6
    for (let i = 1; i <= steps; i += 1) {
      throwIfAborted(opts.signal)
      if (tab.pendingDialog) break
      const t = i / steps
      const cx = Math.round(opts.from.x + (opts.to.x - opts.from.x) * t)
      const cy = Math.round(opts.from.y + (opts.to.y - opts.from.y) * t)
      lastX = cx
      lastY = cy
      const stepRes = await raceWithDialogOrTimeout(
        dispatchMouseEvent(tab.cdp, { type: 'mouse', action: 'move', x: cx, y: cy, button: 'left', buttons: 1 }, tab.viewport),
        tab,
        DRAG_STEP_TIMEOUT_MS,
        'drag:move',
        opts.signal,
      )
      if (stepRes.status === 'dialog') break
      if (stepRes.status === 'timeout') throw createTimeoutError('drag:move', DRAG_STEP_TIMEOUT_MS)
      if (timings.dragStepMs > 0) {
        await sleepWithSignal(timings.dragStepMs, opts.signal)
      }
    }
    manager.emitCursor(tab, {
      action: 'move',
      x: lastX,
      y: lastY,
      bbox: opts.to.bbox,
      label: opts.to.label || '拖拽终点',
      durationMs: 120,
    })
  } finally {
    if (pressed && !tab.page.isClosed()) {
      await raceWithTimeoutAndSignal(
        dispatchMouseEvent(tab.cdp, { type: 'mouse', action: 'up', x: lastX, y: lastY, button: 'left', buttons: 0, clickCount: 1 }, tab.viewport),
        INPUT_TIMEOUT_MS,
        'drag:up',
      ).catch(() => undefined)
    }
    resetAiHud(manager, tab)
  }
  if (timings.dragPostMs > 0) {
    await sleepWithSignal(timings.dragPostMs, opts.signal)
  }
  triggerBestEffortFrame(tab)
}

export async function aiDrawCurve(
  manager: BrowserSessionManager,
  tab: ManagedTab,
  opts: {
    readonly strokes: readonly { readonly points: readonly Point2D[]; readonly label?: string }[]
    readonly button?: MouseButtonKind
    readonly stepDelayMs?: number
    readonly signal?: AbortSignal
  },
): Promise<{ readonly strokeCount: number; readonly totalPoints: number }> {
  assertNoPendingDialog(tab)
  const timings = getActionTimings(manager, tab)
  const button: MouseButtonKind = opts.button === 'right' || opts.button === 'middle' ? opts.button : 'left'
  const mask = buttonMask(button)
  const stepDelayMs = Math.max(0, Math.min(40, Math.round(opts.stepDelayMs ?? timings.drawDefaultStepMs)))
  let strokeCount = 0
  let totalPoints = 0

  manager.setHud(tab, 'acting', '正在绘制曲线…', 'ai')
  try {
    for (let sIdx = 0; sIdx < opts.strokes.length; sIdx += 1) {
      throwIfAborted(opts.signal)
      if (tab.pendingDialog) break
      const stroke = opts.strokes[sIdx]
      if (!stroke.points || stroke.points.length < 2) continue

      const start = stroke.points[0]
      let lastX = start.x
      let lastY = start.y
      let pressed = false

      manager.emitCursor(tab, {
        action: 'move',
        x: start.x,
        y: start.y,
        label: stroke.label || `绘制曲线 ${sIdx + 1}/${opts.strokes.length}`,
        durationMs: Math.max(30, timings.drawStartMs),
      })
      if (timings.drawStartMs > 0) {
        await sleepWithSignal(timings.drawStartMs, opts.signal)
      }

      const move0 = await raceWithDialogOrTimeout(
        dispatchMouseEvent(tab.cdp, { type: 'mouse', action: 'move', x: start.x, y: start.y, button: 'none', buttons: 0 }, tab.viewport),
        tab,
        INPUT_TIMEOUT_MS,
        'draw:moveStart',
        opts.signal,
      )
      if (move0.status === 'dialog') break
      if (move0.status === 'timeout') throw createTimeoutError('draw:moveStart', INPUT_TIMEOUT_MS)

      const down = await raceWithDialogOrTimeout(
        dispatchMouseEvent(tab.cdp, { type: 'mouse', action: 'down', x: start.x, y: start.y, button, buttons: mask, clickCount: 1 }, tab.viewport),
        tab,
        INPUT_TIMEOUT_MS,
        'draw:down',
        opts.signal,
      )
      if (down.status === 'dialog') break
      if (down.status === 'timeout') throw createTimeoutError('draw:down', INPUT_TIMEOUT_MS)
      pressed = true
      totalPoints += 1

      try {
        let lastEmitAt = 0
        for (let i = 1; i < stroke.points.length; i += 1) {
          throwIfAborted(opts.signal)
          if (tab.pendingDialog) break
          const pt = stroke.points[i]
          lastX = pt.x
          lastY = pt.y
          const mv = await raceWithDialogOrTimeout(
            dispatchMouseEvent(tab.cdp, { type: 'mouse', action: 'move', x: pt.x, y: pt.y, button, buttons: mask }, tab.viewport),
            tab,
            DRAG_STEP_TIMEOUT_MS,
            'draw:move',
            opts.signal,
          )
          if (mv.status === 'dialog') break
          if (mv.status === 'timeout') throw createTimeoutError('draw:move', DRAG_STEP_TIMEOUT_MS)
          totalPoints += 1
          const now = Date.now()
          if (now - lastEmitAt >= 50 || i === stroke.points.length - 1) {
            lastEmitAt = now
            manager.emitCursor(tab, {
              action: 'move',
              x: pt.x,
              y: pt.y,
              label: stroke.label || `绘制中 ${sIdx + 1}/${opts.strokes.length}`,
              durationMs: 50,
            })
          }
          if (stepDelayMs > 0) {
            await sleepWithSignal(stepDelayMs, opts.signal)
          }
        }
      } finally {
        if (pressed && !tab.page.isClosed()) {
          await raceWithTimeoutAndSignal(
            dispatchMouseEvent(tab.cdp, { type: 'mouse', action: 'up', x: lastX, y: lastY, button, buttons: 0, clickCount: 1 }, tab.viewport),
            INPUT_TIMEOUT_MS,
            'draw:up',
          ).catch(() => undefined)
        }
      }
      strokeCount += 1
      if (tab.pendingDialog) break
      if (sIdx < opts.strokes.length - 1 && timings.drawInterStrokeMs > 0) {
        await sleepWithSignal(timings.drawInterStrokeMs, opts.signal)
      }
    }

    triggerBestEffortFrame(tab)
    return { strokeCount, totalPoints }
  } finally {
    resetAiHud(manager, tab)
  }
}
