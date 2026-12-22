/** Curve sampling and coordinate transformation helpers for pilot_browser_draw_curve. */

import type { ElementBBox } from '../shared/protocol.ts'

export interface Point2D {
  readonly x: number
  readonly y: number
}

export type CurveMode = 'catmull_rom' | 'quadratic' | 'cubic' | 'polyline'
export type CoordSpace = 'viewport' | 'element' | 'element_normalized'

export interface CurveStrokeSpec {
  readonly points: readonly Point2D[]
  readonly mode?: CurveMode
  readonly closed?: boolean
  readonly steps?: number
  readonly label?: string
}

function assertFinitePoint(p: Point2D, index: number): void {
  if (!p || typeof p.x !== 'number' || typeof p.y !== 'number' || !Number.isFinite(p.x) || !Number.isFinite(p.y)) {
    throw new Error(`曲线点 [${index}] 必须包含有限的数值坐标 (x, y)`)
  }
}

export function transformStrokePoints(
  points: readonly Point2D[],
  coordSpace: CoordSpace,
  bbox?: ElementBBox,
): Point2D[] {
  if (!Array.isArray(points) || points.length < 2) {
    throw new Error('每条曲线至少需要 2 个控制点')
  }
  const out: Point2D[] = []
  for (let i = 0; i < points.length; i += 1) {
    const p = points[i]
    assertFinitePoint(p, i)
    if (coordSpace === 'viewport') {
      out.push({ x: p.x, y: p.y })
    } else if (coordSpace === 'element') {
      if (!bbox) throw new Error('coordSpace="element" 需要同时提供目标元素 ref')
      out.push({ x: bbox.x + p.x, y: bbox.y + p.y })
    } else {
      if (!bbox) throw new Error('coordSpace="element_normalized" 需要同时提供目标元素 ref')
      out.push({ x: bbox.x + p.x * bbox.width, y: bbox.y + p.y * bbox.height })
    }
  }
  return out
}

function dist(a: Point2D, b: Point2D): number {
  return Math.hypot(b.x - a.x, b.y - a.y)
}

function estimateLength(points: readonly Point2D[], closed: boolean): number {
  let total = 0
  for (let i = 1; i < points.length; i += 1) {
    total += dist(points[i - 1], points[i])
  }
  if (closed && points.length >= 2) {
    total += dist(points[points.length - 1], points[0])
  }
  return total
}

function evalCatmullRomCentripetal(
  p0: Point2D,
  p1: Point2D,
  p2: Point2D,
  p3: Point2D,
  tNormalized: number,
): Point2D {
  const alpha = 0.5
  const eps = 1e-4
  const t0 = 0
  const t1 = t0 + Math.pow(Math.max(eps, dist(p0, p1)), alpha)
  const t2 = t1 + Math.pow(Math.max(eps, dist(p1, p2)), alpha)
  const t3 = t2 + Math.pow(Math.max(eps, dist(p2, p3)), alpha)
  const t = t1 + (t2 - t1) * tNormalized

  const lerp = (a: Point2D, b: Point2D, ta: number, tb: number): Point2D => {
    const denom = tb - ta
    if (Math.abs(denom) < eps) return a
    const w1 = (tb - t) / denom
    const w2 = (t - ta) / denom
    return { x: w1 * a.x + w2 * b.x, y: w1 * a.y + w2 * b.y }
  }

  const a1 = lerp(p0, p1, t0, t1)
  const a2 = lerp(p1, p2, t1, t2)
  const a3 = lerp(p2, p3, t2, t3)
  const b1 = lerp(a1, a2, t0, t2)
  const b2 = lerp(a2, a3, t1, t3)
  return lerp(b1, b2, t1, t2)
}

function evalQuadratic(p0: Point2D, p1: Point2D, p2: Point2D, t: number): Point2D {
  const u = 1 - t
  return {
    x: u * u * p0.x + 2 * u * t * p1.x + t * t * p2.x,
    y: u * u * p0.y + 2 * u * t * p1.y + t * t * p2.y,
  }
}

function evalCubic(p0: Point2D, p1: Point2D, p2: Point2D, p3: Point2D, t: number): Point2D {
  const u = 1 - t
  const uu = u * u
  const tt = t * t
  return {
    x: uu * u * p0.x + 3 * uu * t * p1.x + 3 * u * tt * p2.x + tt * t * p3.x,
    y: uu * u * p0.y + 3 * uu * t * p1.y + 3 * u * tt * p2.y + tt * t * p3.y,
  }
}

function finalizePoints(
  raw: readonly Point2D[],
  viewport?: { readonly width: number; readonly height: number },
): Point2D[] {
  const clamp = (v: number, max: number): number => Math.max(0, Math.min(max, Math.round(v)))
  const mapPt = (p: Point2D): Point2D =>
    viewport
      ? { x: clamp(p.x, viewport.width), y: clamp(p.y, viewport.height) }
      : { x: Math.round(p.x), y: Math.round(p.y) }

  const out: Point2D[] = []
  for (const p of raw) {
    const mp = mapPt(p)
    const prev = out[out.length - 1]
    if (!prev || prev.x !== mp.x || prev.y !== mp.y) {
      out.push(mp)
    }
  }
  if (raw.length >= 2) {
    const start = mapPt(raw[0])
    const end = mapPt(raw[raw.length - 1])
    if (out.length === 0) {
      out.push(start, end)
    } else if (out.length === 1) {
      out.push(end)
    } else {
      out[0] = start
      out[out.length - 1] = end
    }
  }
  return out
}

export function sampleCurvePoints(
  points: readonly Point2D[],
  mode: CurveMode = 'catmull_rom',
  opts?: {
    readonly closed?: boolean
    readonly steps?: number
    readonly viewport?: { readonly width: number; readonly height: number }
  },
): Point2D[] {
  if (!Array.isArray(points) || points.length < 2) {
    throw new Error('每条曲线至少需要 2 个控制点')
  }
  for (let i = 0; i < points.length; i += 1) {
    assertFinitePoint(points[i], i)
  }

  const closed = Boolean(opts?.closed)
  const totalLen = estimateLength(points, closed)
  const totalSteps =
    typeof opts?.steps === 'number' && Number.isFinite(opts.steps)
      ? Math.max(4, Math.min(300, Math.round(opts.steps)))
      : Math.max(16, Math.min(180, Math.round(totalLen / 6)))

  const raw: Point2D[] = []

  if (mode === 'polyline' || points.length === 2) {
    const segs: Array<{ a: Point2D; b: Point2D; len: number }> = []
    for (let i = 1; i < points.length; i += 1) {
      segs.push({ a: points[i - 1], b: points[i], len: dist(points[i - 1], points[i]) })
    }
    if (closed && points.length >= 3) {
      segs.push({ a: points[points.length - 1], b: points[0], len: dist(points[points.length - 1], points[0]) })
    }
    const lenSum = segs.reduce((s, x) => s + x.len, 0)
    raw.push(points[0])
    for (const seg of segs) {
      const segSteps = Math.max(1, lenSum > 0 ? Math.round((seg.len / lenSum) * totalSteps) : Math.round(totalSteps / segs.length))
      for (let s = 1; s <= segSteps; s += 1) {
        const t = s / segSteps
        raw.push({
          x: seg.a.x + (seg.b.x - seg.a.x) * t,
          y: seg.a.y + (seg.b.y - seg.a.y) * t,
        })
      }
    }
    return finalizePoints(raw, opts?.viewport)
  }

  if (mode === 'quadratic') {
    const segCount = Math.max(1, Math.floor((points.length - 1) / 2))
    const perSeg = Math.max(4, Math.round(totalSteps / segCount))
    raw.push(points[0])
    let idx = 0
    while (idx + 2 < points.length) {
      const p0 = points[idx]
      const p1 = points[idx + 1]
      const p2 = points[idx + 2]
      for (let s = 1; s <= perSeg; s += 1) {
        raw.push(evalQuadratic(p0, p1, p2, s / perSeg))
      }
      idx += 2
    }
    if (idx < points.length - 1) {
      const p0 = points[idx]
      const p1 = points[points.length - 1]
      for (let s = 1; s <= perSeg; s += 1) {
        const t = s / perSeg
        raw.push({ x: p0.x + (p1.x - p0.x) * t, y: p0.y + (p1.y - p0.y) * t })
      }
    }
    return finalizePoints(raw, opts?.viewport)
  }

  if (mode === 'cubic') {
    if (points.length === 3) {
      raw.push(points[0])
      for (let s = 1; s <= totalSteps; s += 1) {
        raw.push(evalQuadratic(points[0], points[1], points[2], s / totalSteps))
      }
      return finalizePoints(raw, opts?.viewport)
    }
    const segCount = Math.max(1, Math.floor((points.length - 1) / 3))
    const perSeg = Math.max(4, Math.round(totalSteps / segCount))
    raw.push(points[0])
    let idx = 0
    while (idx + 3 < points.length) {
      const p0 = points[idx]
      const p1 = points[idx + 1]
      const p2 = points[idx + 2]
      const p3 = points[idx + 3]
      for (let s = 1; s <= perSeg; s += 1) {
        raw.push(evalCubic(p0, p1, p2, p3, s / perSeg))
      }
      idx += 3
    }
    if (idx + 2 === points.length - 1) {
      const p0 = points[idx]
      const p1 = points[idx + 1]
      const p2 = points[idx + 2]
      for (let s = 1; s <= perSeg; s += 1) {
        raw.push(evalQuadratic(p0, p1, p2, s / perSeg))
      }
    } else if (idx < points.length - 1) {
      const p0 = points[idx]
      const p1 = points[points.length - 1]
      for (let s = 1; s <= perSeg; s += 1) {
        const t = s / perSeg
        raw.push({ x: p0.x + (p1.x - p0.x) * t, y: p0.y + (p1.y - p0.y) * t })
      }
    }
    return finalizePoints(raw, opts?.viewport)
  }

  // Default: centripetal Catmull-Rom spline through all waypoints
  const n = points.length
  const segCount = closed ? n : n - 1
  const perSeg = Math.max(3, Math.round(totalSteps / segCount))
  raw.push(points[0])

  const getPt = (i: number): Point2D => {
    if (closed) {
      return points[((i % n) + n) % n]
    }
    if (i < 0) {
      return { x: 2 * points[0].x - points[1].x, y: 2 * points[0].y - points[1].y }
    }
    if (i >= n) {
      return { x: 2 * points[n - 1].x - points[n - 2].x, y: 2 * points[n - 1].y - points[n - 2].y }
    }
    return points[i]
  }

  for (let i = 0; i < segCount; i += 1) {
    const p0 = getPt(i - 1)
    const p1 = getPt(i)
    const p2 = getPt(i + 1)
    const p3 = getPt(i + 2)
    for (let s = 1; s <= perSeg; s += 1) {
      raw.push(evalCatmullRomCentripetal(p0, p1, p2, p3, s / perSeg))
    }
  }
  return finalizePoints(raw, opts?.viewport)
}
