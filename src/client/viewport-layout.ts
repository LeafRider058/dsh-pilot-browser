/** Pure viewport sizing and aspect-preserving stage layout helpers for the sidebar browser. */

import type { ViewportMode } from '../shared/protocol.ts'

export const DESKTOP_TARGET_WIDTH = 1366
export const MIN_REMOTE_WIDTH = 320
export const MAX_REMOTE_WIDTH = 1920
export const MIN_REMOTE_HEIGHT = 240
export const MAX_REMOTE_HEIGHT = 2000

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val))
}

/**
 * Compute the remote Chromium viewport dimensions for a given sidebar container size.
 * - `'desktop'` mode ensures at least `1366px` logical width so desktop sites render without horizontal clipping,
 *   while matching the container's aspect ratio up to `2000px` height.
 * - `'responsive'` mode maps 1:1 to the container's CSS pixels.
 */
export function computeRemoteViewport(
  containerW: number,
  containerH: number,
  dpr: number,
  mode: ViewportMode = 'desktop',
  zoom = 1,
): { readonly width: number; readonly height: number; readonly dpr: number } {
  const safeDpr = Number.isFinite(dpr) ? clamp(dpr, 1, 2) : 1
  const safeZoom = Number.isFinite(zoom) ? clamp(zoom, 0.5, 2.0) : 1
  const scaleZoom = (w: number, h: number): { readonly width: number; readonly height: number; readonly dpr: number } => {
    if (safeZoom === 1) return { width: w, height: h, dpr: safeDpr }
    return {
      width: clamp(Math.round(w / safeZoom), MIN_REMOTE_WIDTH, MAX_REMOTE_WIDTH),
      height: clamp(Math.round(h / safeZoom), MIN_REMOTE_HEIGHT, MAX_REMOTE_HEIGHT),
      dpr: safeDpr,
    }
  }
  if (!Number.isFinite(containerW) || !Number.isFinite(containerH) || containerW < 50 || containerH < 50) {
    return mode === 'desktop'
      ? scaleZoom(DESKTOP_TARGET_WIDTH, 900)
      : scaleZoom(800, 720)
  }

  if (mode === 'mobile') {
    const z = scaleZoom(390, 844)
    return { width: z.width, height: z.height, dpr: Math.min(2, safeDpr) }
  }
  if (mode === 'tablet') {
    const z = scaleZoom(820, 1180)
    return { width: z.width, height: z.height, dpr: Math.min(2, safeDpr) }
  }

  const cw = Math.round(containerW)
  const ch = Math.round(containerH)

  if (mode === 'responsive' || cw >= DESKTOP_TARGET_WIDTH) {
    return scaleZoom(
      clamp(cw, MIN_REMOTE_WIDTH, MAX_REMOTE_WIDTH),
      clamp(ch, MIN_REMOTE_HEIGHT, MAX_REMOTE_HEIGHT),
    )
  }

  const width = DESKTOP_TARGET_WIDTH
  const aspectH = Math.round(containerH * (width / containerW))
  return scaleZoom(
    width,
    clamp(aspectH, Math.max(360, ch), MAX_REMOTE_HEIGHT),
  )
}

/**
 * Compute the aspect-preserving CSS stage size inside the sidebar viewport container
 * so the rendered canvas + virtual cursor overlay never stretch or distort.
 */
export function computeFittedStageSize(
  containerW: number,
  containerH: number,
  remoteW: number,
  remoteH: number,
): { readonly width: number; readonly height: number } {
  if (
    !Number.isFinite(containerW) ||
    !Number.isFinite(containerH) ||
    !Number.isFinite(remoteW) ||
    !Number.isFinite(remoteH) ||
    containerW <= 0 ||
    containerH <= 0 ||
    remoteW <= 0 ||
    remoteH <= 0
  ) {
    return {
      width: Math.max(0, Math.round(Number.isFinite(containerW) ? containerW : 0)),
      height: Math.max(0, Math.round(Number.isFinite(containerH) ? containerH : 0)),
    }
  }
  const scale = Math.min(containerW / remoteW, containerH / remoteH)
  return {
    width: Math.max(1, Math.round(remoteW * scale)),
    height: Math.max(1, Math.round(remoteH * scale)),
  }
}
