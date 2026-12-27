/** Shadow-DOM-piercing element inspector & screenshot capture with optional [eN] SoM annotation. */

import { mkdirSync, readdirSync, statSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import type { ElementBBox, PickedElementInfo } from '../shared/protocol.ts'
import { raceWithTimeoutAndSignal } from './abort-utils.ts'
import type { ManagedTab } from './browser-session-manager.ts'
import { capturePageSnapshot } from './dom-snapshot.ts'
import { defaultScreenshotsDir } from './settings-store.ts'

let shotSeq = 0
const SHOT_FILE_RE = /^shot-\d+-\d+\.(png|jpe?g|webp)$/i

export function pruneOldScreenshots(
  dir: string,
  opts?: { readonly maxFiles?: number; readonly maxAgeMs?: number },
): number {
  const maxFiles = Math.max(1, opts?.maxFiles ?? 50)
  const maxAgeMs = Math.max(0, opts?.maxAgeMs ?? 7 * 24 * 60 * 60 * 1000)
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch {
    return 0
  }
  const entries: Array<{ path: string; mtimeMs: number }> = []
  for (const name of names) {
    if (!SHOT_FILE_RE.test(name)) continue
    const full = join(dir, name)
    try {
      const st = statSync(full)
      if (st.isFile()) entries.push({ path: full, mtimeMs: st.mtimeMs })
    } catch {
      // ignore vanished files
    }
  }
  entries.sort((a, b) => b.mtimeMs - a.mtimeMs)
  const now = Date.now()
  let removed = 0
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i]
    if (i >= maxFiles || (maxAgeMs > 0 && now - entry.mtimeMs > maxAgeMs)) {
      try {
        unlinkSync(entry.path)
        removed += 1
      } catch {
        // ignore deletion failure
      }
    }
  }
  return removed
}

export async function inspectElementAtPoint(
  tab: ManagedTab,
  x: number,
  y: number,
  signal?: AbortSignal,
): Promise<PickedElementInfo | null> {
  if (tab.page.isClosed() || tab.pendingDialog) return null
  try {
    const info = await raceWithTimeoutAndSignal(
      tab.page.evaluate(
        ({ px, py }) => {
          const deepElementFromPoint = (root: Document | ShadowRoot, cx: number, cy: number): Element | null => {
            const el = root.elementFromPoint(cx, cy)
            if (!el) return null
            if (el.shadowRoot) {
              const inner = deepElementFromPoint(el.shadowRoot, cx, cy)
              if (inner) return inner
            }
            return el
          }

          const el = deepElementFromPoint(document, px, py)
          if (!el) return null

          const buildSelector = (node: Element): string => {
            if (node.id && /^[a-zA-Z][\w-]*$/.test(node.id)) {
              return `#${node.id}`
            }
            const parts: string[] = []
            let cur: Element | null = node
            let depth = 0
            while (cur && cur !== document.body && cur !== document.documentElement && depth < 5) {
              let part = cur.tagName.toLowerCase()
              if (cur.id && /^[a-zA-Z][\w-]*$/.test(cur.id)) {
                parts.unshift(`#${cur.id}`)
                break
              }
              const cls = [...cur.classList].filter((c) => /^[a-zA-Z][\w-]*$/.test(c)).slice(0, 2)
              if (cls.length > 0) part += `.${cls.join('.')}`
              const parent: Element | null = cur.parentElement
              if (parent) {
                const siblings = [...parent.children].filter((c) => c.tagName === cur!.tagName)
                if (siblings.length > 1) {
                  part += `:nth-of-type(${siblings.indexOf(cur) + 1})`
                }
              }
              parts.unshift(part)
              cur = parent
              depth += 1
            }
            return parts.join(' > ') || node.tagName.toLowerCase()
          }

          const rect = el.getBoundingClientRect()
          const cs = window.getComputedStyle(el)
          const role = el.getAttribute('role') || el.tagName.toLowerCase()
          const text = ((el as HTMLElement).innerText || el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 240)
          const htmlSnippet = (el.outerHTML || '').replace(/\s+/g, ' ').trim().slice(0, 500)
          const styles: Record<string, string> = {
            display: cs.display,
            position: cs.position,
            color: cs.color,
            backgroundColor: cs.backgroundColor,
            fontSize: cs.fontSize,
            fontWeight: cs.fontWeight,
            padding: cs.padding,
            margin: cs.margin,
            borderRadius: cs.borderRadius,
            width: `${Math.round(rect.width)}px`,
            height: `${Math.round(rect.height)}px`,
          }

          return {
            selector: buildSelector(el),
            tag: el.tagName.toLowerCase(),
            role,
            text,
            htmlSnippet,
            styles,
            bbox: {
              x: Math.round(rect.left),
              y: Math.round(rect.top),
              width: Math.round(rect.width),
              height: Math.round(rect.height),
            },
            url: window.location.href,
            title: document.title || '',
          }
        },
        { px: Math.round(x), py: Math.round(y) },
      ),
      3_000,
      'inspectElementAtPoint',
      signal,
    )
    return info
  } catch {
    return null
  }
}

export async function captureTabScreenshot(
  tab: ManagedTab,
  opts?: {
    readonly fullPage?: boolean
    readonly clip?: ElementBBox
    readonly annotate?: boolean
    readonly format?: 'png' | 'jpeg'
    readonly quality?: number
    readonly signal?: AbortSignal
  },
): Promise<{ readonly path: string; readonly width: number; readonly height: number; readonly bytes: number; readonly annotated: boolean }> {
  const dir = defaultScreenshotsDir()
  mkdirSync(dir, { recursive: true })
  const format = opts?.format === 'png' ? 'png' : 'jpeg'
  const quality = Math.max(40, Math.min(95, Math.round(opts?.quality ?? 84)))
  shotSeq += 1
  const outPath = join(dir, `shot-${Date.now()}-${shotSeq}.${format}`)

  const annotate = Boolean(opts?.annotate)
  let overlayInjected = false

  if (annotate) {
    if (tab.refMap.size === 0) {
      await capturePageSnapshot(tab, { maxElements: 80, signal: opts?.signal }).catch(() => undefined)
    }
    const items = [...tab.refMap.values()].slice(0, 60).map((el) => ({
      ref: el.ref,
      x: el.bbox.x,
      y: el.bbox.y,
      w: el.bbox.width,
      h: el.bbox.height,
    }))
    if (items.length > 0) {
      overlayInjected = true
      await raceWithTimeoutAndSignal(
        tab.page.evaluate((boxes) => {
          const prev = document.getElementById('__dpb_som_overlay__')
          if (prev) prev.remove()
          const host = document.createElement('div')
          host.id = '__dpb_som_overlay__'
          host.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647;'
          for (const b of boxes) {
            if (b.w < 4 || b.h < 4) continue
            if (b.y + b.h < 0 || b.y > window.innerHeight) continue
            const rect = document.createElement('div')
            rect.style.cssText = `position:fixed;left:${b.x}px;top:${b.y}px;width:${b.w}px;height:${b.h}px;border:1.5px solid #0ea5e9;background:rgba(14,165,233,0.08);box-sizing:border-box;`
            const tag = document.createElement('span')
            tag.textContent = b.ref
            tag.style.cssText = 'position:absolute;left:0;top:-15px;background:#0284c7;color:#fff;font:bold 10px/14px monospace;padding:0 3px;border-radius:2px;'
            rect.appendChild(tag)
            host.appendChild(rect)
          }
          document.documentElement.appendChild(host)
        }, items),
        2_000,
        'screenshot:overlay',
        opts?.signal,
      ).catch(() => {
        overlayInjected = false
      })
    }
  }

  let clipRect: { x: number; y: number; width: number; height: number } | undefined
  if (opts?.clip && !opts.fullPage) {
    const x = Math.max(0, Math.min(tab.viewport.width - 1, Math.round(opts.clip.x)))
    const y = Math.max(0, Math.min(tab.viewport.height - 1, Math.round(opts.clip.y)))
    const width = Math.max(1, Math.min(tab.viewport.width - x, Math.round(opts.clip.width)))
    const height = Math.max(1, Math.min(tab.viewport.height - y, Math.round(opts.clip.height)))
    clipRect = { x, y, width, height }
  }

  try {
    await raceWithTimeoutAndSignal(
      tab.page.screenshot({
        path: outPath,
        type: format,
        timeout: 10_000,
        ...(format === 'jpeg' ? { quality } : {}),
        ...(opts?.fullPage ? { fullPage: true } : {}),
        ...(clipRect ? { clip: clipRect } : {}),
      }),
      12_000,
      'screenshot',
      opts?.signal,
    )
  } finally {
    if (overlayInjected && !tab.page.isClosed()) {
      await raceWithTimeoutAndSignal(
        tab.page.evaluate(() => {
          document.getElementById('__dpb_som_overlay__')?.remove()
        }),
        2_000,
        'screenshot:removeOverlay',
      ).catch(() => undefined)
    }
  }

  let bytes = 0
  try {
    bytes = statSync(outPath).size
  } catch {
    bytes = 0
  }

  try {
    pruneOldScreenshots(dir)
  } catch {
    // ignore cleanup error
  }

  return {
    path: outPath,
    width: clipRect ? clipRect.width : tab.viewport.width,
    height: clipRect ? clipRect.height : tab.viewport.height,
    bytes,
    annotated: overlayInjected,
  }
}
