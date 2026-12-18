/** 60fps cubic-Bezier virtual cursor, element focus ring, and click ripple overlay. */

import { useEffect, useImperativeHandle, useRef, useState, type ReactNode, type Ref } from 'react'
import type { CursorEventPayload, ElementBBox } from '../../shared/protocol.ts'

export interface VirtualCursorHandle {
  pushEvent(cursor: CursorEventPayload): void
}

export interface VirtualCursorOverlayProps {
  readonly ref?: Ref<VirtualCursorHandle>
  readonly aiActive?: boolean
  readonly getRemoteViewport: () => { readonly width: number; readonly height: number }
}

interface RippleEntry {
  readonly id: number
  readonly xPct: number
  readonly yPct: number
}

function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3)
}

function cubicBezierPoint(
  t: number,
  p0: { x: number; y: number },
  p1: { x: number; y: number },
  p2: { x: number; y: number },
  p3: { x: number; y: number },
): { x: number; y: number } {
  const u = 1 - t
  const tt = t * t
  const uu = u * u
  const uuu = uu * u
  const ttt = tt * t
  return {
    x: uuu * p0.x + 3 * uu * t * p1.x + 3 * u * tt * p2.x + ttt * p3.x,
    y: uuu * p0.y + 3 * uu * t * p1.y + 3 * u * tt * p2.y + ttt * p3.y,
  }
}

export function VirtualCursorOverlay({ ref, aiActive = false, getRemoteViewport }: VirtualCursorOverlayProps): ReactNode {
  const [visible, setVisible] = useState(false)
  const [posPct, setPosPct] = useState<{ x: number; y: number }>({ x: 50, y: 50 })
  const [badge, setBadge] = useState<string | undefined>(undefined)
  const [focusBBox, setFocusBBox] = useState<ElementBBox | undefined>(undefined)
  const [ripples, setRipples] = useState<RippleEntry[]>([])
  const [clickPulseSeq, setClickPulseSeq] = useState(0)

  const posRef = useRef<{ x: number; y: number }>({ x: 400, y: 360 })
  const aiActiveRef = useRef(aiActive)
  aiActiveRef.current = aiActive
  const animRef = useRef<number | null>(null)
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const focusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const rippleIdRef = useRef(0)

  const clearHideTimer = (): void => {
    if (hideTimerRef.current !== null) {
      clearTimeout(hideTimerRef.current)
      hideTimerRef.current = null
    }
  }

  const scheduleAutoHide = (): void => {
    clearHideTimer()
    if (aiActiveRef.current) return
    hideTimerRef.current = setTimeout(() => {
      hideTimerRef.current = null
      setVisible(false)
      setBadge(undefined)
    }, 5000)
  }

  useEffect(() => {
    if (aiActive) {
      clearHideTimer()
      return
    }
    if (visible) {
      scheduleAutoHide()
    }
  }, [aiActive, visible])

  const toPct = (x: number, y: number): { x: number; y: number } => {
    const vp = getRemoteViewport()
    const w = Math.max(1, vp.width)
    const h = Math.max(1, vp.height)
    return {
      x: Math.max(0, Math.min(100, (x / w) * 100)),
      y: Math.max(0, Math.min(100, (y / h) * 100)),
    }
  }

  useImperativeHandle(ref, () => ({
    pushEvent(cursor: CursorEventPayload): void {
      if (cursor.action === 'hide') {
        setVisible(false)
        setBadge(undefined)
        setFocusBBox(undefined)
        return
      }

      setVisible(true)
      scheduleAutoHide()

      if (cursor.label) {
        setBadge(cursor.label)
      }

      if (cursor.bbox) {
        setFocusBBox(cursor.bbox)
        if (focusTimerRef.current !== null) clearTimeout(focusTimerRef.current)
        focusTimerRef.current = setTimeout(() => {
          focusTimerRef.current = null
          setFocusBBox(undefined)
        }, 900)
      }

      if (cursor.action === 'click') {
        posRef.current = { x: cursor.x, y: cursor.y }
        const pct = toPct(cursor.x, cursor.y)
        setPosPct(pct)
        setClickPulseSeq((s) => s + 1)
        rippleIdRef.current += 1
        const id = rippleIdRef.current
        setRipples((prev) => [...prev.slice(-4), { id, xPct: pct.x, yPct: pct.y }])
        setTimeout(() => {
          setRipples((prev) => prev.filter((r) => r.id !== id))
        }, 680)
        return
      }

      if (cursor.action === 'type' || cursor.action === 'scroll') {
        posRef.current = { x: cursor.x, y: cursor.y }
        setPosPct(toPct(cursor.x, cursor.y))
        return
      }

      // Smooth cubic-Bezier glide for 'move' and 'hover'
      if (animRef.current !== null) {
        cancelAnimationFrame(animRef.current)
        animRef.current = null
      }
      const start = { ...posRef.current }
      const end = { x: cursor.x, y: cursor.y }
      const dx = end.x - start.x
      const dy = end.y - start.y
      const duration = Math.max(80, Math.min(500, cursor.durationMs ?? 220))
      const arcOffset = Math.max(-36, Math.min(36, dx * 0.12))
      const p1 = { x: start.x + dx * 0.35, y: start.y + dy * 0.15 - arcOffset }
      const p2 = { x: start.x + dx * 0.75, y: start.y + dy * 0.9 + arcOffset * 0.5 }
      const t0 = performance.now()

      const tick = (now: number): void => {
        const rawT = Math.min(1, (now - t0) / duration)
        const eased = easeOutCubic(rawT)
        const pt = cubicBezierPoint(eased, start, p1, p2, end)
        posRef.current = pt
        setPosPct(toPct(pt.x, pt.y))
        if (rawT < 1) {
          animRef.current = requestAnimationFrame(tick)
        } else {
          animRef.current = null
        }
      }
      animRef.current = requestAnimationFrame(tick)
    },
  }), [getRemoteViewport])

  useEffect(() => {
    return () => {
      if (animRef.current !== null) cancelAnimationFrame(animRef.current)
      if (hideTimerRef.current !== null) clearTimeout(hideTimerRef.current)
      if (focusTimerRef.current !== null) clearTimeout(focusTimerRef.current)
    }
  }, [])

  const vp = getRemoteViewport()
  const vpW = Math.max(1, vp.width)
  const vpH = Math.max(1, vp.height)

  return (
    <div className="dpb-cursor-layer" aria-hidden="true">
      {focusBBox && (
        <div
          className="dpb-focus-ring"
          style={{
            left: `${(focusBBox.x / vpW) * 100}%`,
            top: `${(focusBBox.y / vpH) * 100}%`,
            width: `${(focusBBox.width / vpW) * 100}%`,
            height: `${(focusBBox.height / vpH) * 100}%`,
          }}
        />
      )}

      {ripples.map((r) => (
        <div
          key={r.id}
          className="dpb-click-burst"
          style={{ left: `${r.xPct}%`, top: `${r.yPct}%` }}
        >
          <span className="dpb-click-ring dpb-click-ring-1" />
          <span className="dpb-click-ring dpb-click-ring-2" />
          <span className="dpb-click-dot" />
        </div>
      ))}

      {(visible || aiActive) && (
        <div
          className="dpb-cursor-pointer"
          style={{ left: `${posPct.x}%`, top: `${posPct.y}%` }}
        >
          <svg
            key={clickPulseSeq}
            className={clickPulseSeq > 0 ? 'dpb-cursor-svg dpb-cursor-press' : 'dpb-cursor-svg'}
            width="22"
            height="24"
            viewBox="0 0 22 24"
            fill="none"
          >
            <path
              d="M3 2.2L18.8 11.4L11.4 13.3L8.2 20.6L3 2.2Z"
              fill="#38bdf8"
              stroke="#ffffff"
              strokeWidth="1.8"
              strokeLinejoin="round"
            />
          </svg>
          <span className="dpb-cursor-badge">{badge ? `AI · ${badge}` : 'AI'}</span>
        </div>
      )}
    </div>
  )
}
