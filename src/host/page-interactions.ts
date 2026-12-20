/** Zero-DOM-mutation helpers for clipboard copy, right-click target info, and CSS Highlights find-in-page. */

import type { ContextMenuTargetInfo } from '../shared/protocol.ts'
import { raceWithSignal } from './abort-utils.ts'
import type { ManagedTab } from './browser-session-manager.ts'

export async function extractSelectedText(tab: ManagedTab, signal?: AbortSignal): Promise<string> {
  if (tab.page.isClosed()) return ''
  try {
    return await raceWithSignal(
      tab.page.evaluate(() => {
        const ae = document.activeElement
        if (ae instanceof HTMLInputElement || ae instanceof HTMLTextAreaElement) {
          const start = ae.selectionStart ?? 0
          const end = ae.selectionEnd ?? 0
          if (end > start && ae.type !== 'password') {
            return ae.value.slice(start, end)
          }
        }
        return window.getSelection()?.toString() || ''
      }),
      signal,
    )
  } catch {
    return ''
  }
}

export async function queryContextMenuTarget(
  tab: ManagedTab,
  x: number,
  y: number,
  signal?: AbortSignal,
): Promise<ContextMenuTargetInfo> {
  const fallback: ContextMenuTargetInfo = { x: Math.round(x), y: Math.round(y), selectedText: '' }
  if (tab.page.isClosed()) return fallback
  try {
    return await raceWithSignal(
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
          let selectedText = ''
          const ae = document.activeElement
          if (ae instanceof HTMLInputElement || ae instanceof HTMLTextAreaElement) {
            const start = ae.selectionStart ?? 0
            const end = ae.selectionEnd ?? 0
            if (end > start && ae.type !== 'password') selectedText = ae.value.slice(start, end)
          } else {
            selectedText = window.getSelection()?.toString() || ''
          }
          const anchor = el?.closest?.('a[href]') as HTMLAnchorElement | null
          const img = el && el.tagName.toLowerCase() === 'img' ? (el as HTMLImageElement) : (el?.closest?.('img') as HTMLImageElement | null)
          const selector = el
            ? (el.id ? `#${el.id}` : el.tagName.toLowerCase())
            : undefined
          return {
            x: px,
            y: py,
            selectedText,
            ...(anchor?.href ? { linkUrl: anchor.href } : {}),
            ...(img?.currentSrc || img?.src ? { imageUrl: img.currentSrc || img.src } : {}),
            ...(selector ? { selector } : {}),
            ...(el ? { tag: el.tagName.toLowerCase() } : {}),
          }
        },
        { px: Math.round(x), py: Math.round(y) },
      ),
      signal,
    )
  } catch {
    return fallback
  }
}

export async function findInPage(
  tab: ManagedTab,
  query: string,
  direction: 'next' | 'prev' = 'next',
  signal?: AbortSignal,
): Promise<{ readonly query: string; readonly activeIndex: number; readonly total: number }> {
  const cleanQuery = query.trim()
  if (!cleanQuery || tab.page.isClosed()) {
    await clearFindInPage(tab)
    return { query: cleanQuery, activeIndex: 0, total: 0 }
  }
  try {
    return await raceWithSignal(
      tab.page.evaluate(
        ({ needle, dir }) => {
          const w = window as unknown as {
            __dpbFindState?: { query: string; index: number }
            CSS?: { highlights?: Map<string, unknown> }
            Highlight?: new (...ranges: Range[]) => unknown
          }

          const lower = needle.toLowerCase()
          const ranges: Range[] = []
          const walker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_TEXT)
          let node: Node | null = walker.nextNode()
          const MAX_RANGES = 200
          while (node && ranges.length < MAX_RANGES) {
            const parent = node.parentElement
            if (parent) {
              const tag = parent.tagName.toLowerCase()
              if (tag !== 'script' && tag !== 'style' && tag !== 'noscript') {
                const text = node.textContent || ''
                const textLower = text.toLowerCase()
                let pos = 0
                while (pos < textLower.length && ranges.length < MAX_RANGES) {
                  const hit = textLower.indexOf(lower, pos)
                  if (hit === -1) break
                  const range = document.createRange()
                  range.setStart(node, hit)
                  range.setEnd(node, hit + lower.length)
                  ranges.push(range)
                  pos = hit + Math.max(1, lower.length)
                }
              }
            }
            node = walker.nextNode()
          }

          const total = ranges.length
          if (total === 0) {
            w.CSS?.highlights?.delete('dpb-find-all')
            w.CSS?.highlights?.delete('dpb-find-active')
            w.__dpbFindState = { query: needle, index: -1 }
            return { query: needle, activeIndex: 0, total: 0 }
          }

          const prev = w.__dpbFindState
          let idx = 0
          if (prev && prev.query === needle && prev.index >= 0) {
            idx = dir === 'prev' ? (prev.index - 1 + total) % total : (prev.index + 1) % total
          }
          w.__dpbFindState = { query: needle, index: idx }

          if (w.CSS?.highlights && typeof w.Highlight === 'function') {
            if (!document.getElementById('__dpb_find_style__')) {
              const style = document.createElement('style')
              style.id = '__dpb_find_style__'
              style.textContent =
                '::highlight(dpb-find-all){background:rgba(250,204,21,0.45);color:#111;}::highlight(dpb-find-active){background:rgba(249,115,22,0.85);color:#fff;}'
              document.head.appendChild(style)
            }
            w.CSS.highlights.set('dpb-find-all', new w.Highlight(...ranges))
            w.CSS.highlights.set('dpb-find-active', new w.Highlight(ranges[idx]))
          }

          const activeEl = ranges[idx].startContainer.parentElement
          activeEl?.scrollIntoView?.({ block: 'center', inline: 'nearest' })

          return { query: needle, activeIndex: idx + 1, total }
        },
        { needle: cleanQuery, dir: direction },
      ),
      signal,
    )
  } catch {
    return { query: cleanQuery, activeIndex: 0, total: 0 }
  }
}

export async function clearFindInPage(tab: ManagedTab): Promise<void> {
  if (tab.page.isClosed()) return
  try {
    await tab.page.evaluate(() => {
      const w = window as unknown as {
        __dpbFindState?: unknown
        CSS?: { highlights?: Map<string, unknown> }
      }
      w.CSS?.highlights?.delete('dpb-find-all')
      w.CSS?.highlights?.delete('dpb-find-active')
      delete w.__dpbFindState
      document.getElementById('__dpb_find_style__')?.remove()
    })
  } catch {
    // ignore
  }
}
