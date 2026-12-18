/** ARIA/DOM interactive element snapshot engine with [e1]..[eN] ref mapping and live bounding boxes. */

import type { ElementBBox } from '../shared/protocol.ts'
import { raceWithSignal } from './abort-utils.ts'
import type { ManagedTab } from './browser-session-manager.ts'

export interface SnapshotRefTarget {
  readonly ref: string
  readonly role: string
  readonly name: string
  readonly tag: string
  readonly value?: string
  readonly disabled?: boolean
  readonly checked?: boolean
  readonly bbox: ElementBBox
  readonly cx: number
  readonly cy: number
}

export interface PageSnapshotResult {
  readonly url: string
  readonly title: string
  readonly viewport: { readonly width: number; readonly height: number }
  readonly scroll: { readonly x: number; readonly y: number; readonly maxX: number; readonly maxY: number }
  readonly elements: readonly SnapshotRefTarget[]
  readonly summary: string
  readonly formattedText: string
}

interface RawEvaluateSnapshot {
  url: string
  title: string
  scroll: { x: number; y: number; maxX: number; maxY: number }
  elements: Array<{
    ref: string
    role: string
    name: string
    tag: string
    value?: string
    disabled?: boolean
    checked?: boolean
    bbox: ElementBBox
    cx: number
    cy: number
  }>
  summary: string
}

export async function capturePageSnapshot(
  tab: ManagedTab,
  options?: { readonly maxElements?: number; readonly maxSummaryChars?: number; readonly signal?: AbortSignal },
): Promise<PageSnapshotResult> {
  const maxElements = Math.max(10, Math.min(250, options?.maxElements ?? 120))
  const maxSummaryChars = Math.max(500, Math.min(8000, options?.maxSummaryChars ?? 3000))

  const raw = await raceWithSignal(
    tab.page.evaluate(
    ({ limit, summaryCap }) => {
      // Clear previous ref markers
      for (const prev of document.querySelectorAll('[data-dpb-ref]')) {
        prev.removeAttribute('data-dpb-ref')
      }

      const selector = [
        'a[href]',
        'button',
        'input:not([type="hidden"])',
        'textarea',
        'select',
        '[role="button"]',
        '[role="link"]',
        '[role="textbox"]',
        '[role="searchbox"]',
        '[role="combobox"]',
        '[role="checkbox"]',
        '[role="radio"]',
        '[role="tab"]',
        '[role="menuitem"]',
        '[contenteditable="true"]',
        '[onclick]',
        '[tabindex]:not([tabindex="-1"])',
      ].join(',')

      const isVisible = (el: Element): boolean => {
        const style = window.getComputedStyle(el)
        if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
          return false
        }
        const rect = el.getBoundingClientRect()
        return rect.width >= 2 && rect.height >= 2
      }

      const cleanText = (str: string | null | undefined, max = 90): string => {
        if (!str) return ''
        const collapsed = str.replace(/\s+/g, ' ').trim()
        return collapsed.length > max ? `${collapsed.slice(0, max - 1)}…` : collapsed
      }

      const inferRole = (el: Element): string => {
        const explicit = el.getAttribute('role')
        if (explicit) return explicit
        const tag = el.tagName.toLowerCase()
        if (tag === 'a') return 'link'
        if (tag === 'button') return 'button'
        if (tag === 'textarea') return 'textbox'
        if (tag === 'select') return 'combobox'
        if (tag === 'input') {
          const t = ((el as HTMLInputElement).type || 'text').toLowerCase()
          if (t === 'checkbox') return 'checkbox'
          if (t === 'radio') return 'radio'
          if (t === 'submit' || t === 'button' || t === 'reset') return 'button'
          if (t === 'search') return 'searchbox'
          return 'textbox'
        }
        if (el.getAttribute('contenteditable') === 'true') return 'textbox'
        return tag
      }

      const inferName = (el: Element): string => {
        const aria = el.getAttribute('aria-label')
        if (aria) return cleanText(aria)
        const labelledBy = el.getAttribute('aria-labelledby')
        if (labelledBy) {
          const parts = labelledBy
            .split(/\s+/)
            .map((id) => document.getElementById(id)?.textContent || '')
            .join(' ')
          if (parts.trim()) return cleanText(parts)
        }
        if (el.id) {
          const label = document.querySelector(`label[for="${CSS.escape(el.id)}"]`)
          if (label?.textContent) return cleanText(label.textContent)
        }
        const placeholder = el.getAttribute('placeholder')
        if (placeholder) return cleanText(placeholder)
        const title = el.getAttribute('title')
        if (title) return cleanText(title)
        const alt = el.getAttribute('alt')
        if (alt) return cleanText(alt)
        const text = cleanText((el as HTMLElement).innerText || el.textContent)
        if (text) return text
        if (el instanceof HTMLInputElement && el.value && el.type !== 'password') {
          return cleanText(el.value)
        }
        return ''
      }

      const elements: RawEvaluateSnapshot['elements'] = []
      const seen = new Set<Element>()
      let counter = 0

      for (const el of document.querySelectorAll(selector)) {
        if (seen.has(el)) continue
        seen.add(el)
        if (!isVisible(el)) continue

        const rect = el.getBoundingClientRect()
        // Keep elements inside or reasonably near the current scroll container
        if (rect.bottom < -40 || rect.top > window.innerHeight + 1200) continue

        counter += 1
        const ref = `e${counter}`
        el.setAttribute('data-dpb-ref', ref)

        const role = inferRole(el)
        const name = inferName(el)
        const tag = el.tagName.toLowerCase()
        const bbox = {
          x: Math.round(rect.left),
          y: Math.round(rect.top),
          width: Math.round(rect.width),
          height: Math.round(rect.height),
        }
        const cx = Math.round(rect.left + rect.width / 2)
        const cy = Math.round(rect.top + rect.height / 2)

        const item: RawEvaluateSnapshot['elements'][number] = {
          ref,
          role,
          name,
          tag,
          bbox,
          cx,
          cy,
        }

        if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) {
          if (el.type !== 'password' && el.value) {
            item.value = cleanText(el.value, 60)
          }
          if (el.disabled) item.disabled = true
          if (el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio')) {
            item.checked = el.checked
          }
        } else if (el.getAttribute('aria-disabled') === 'true') {
          item.disabled = true
        }

        elements.push(item)
        if (elements.length >= limit) break
      }

      const rawBodyText = (document.body?.innerText || '').replace(/\s+/g, ' ').trim()
      const summary = rawBodyText.length > summaryCap
        ? `${rawBodyText.slice(0, summaryCap - 1)}…`
        : rawBodyText

      const docEl = document.documentElement
      return {
        url: window.location.href,
        title: document.title || '',
        scroll: {
          x: Math.round(window.scrollX),
          y: Math.round(window.scrollY),
          maxX: Math.max(0, Math.round((docEl?.scrollWidth || 0) - window.innerWidth)),
          maxY: Math.max(0, Math.round((docEl?.scrollHeight || 0) - window.innerHeight)),
        },
        elements,
        summary,
      }
    },
    { limit: maxElements, summaryCap: maxSummaryChars },
  ),
    options?.signal,
  )

  tab.refMap.clear()
  for (const el of raw.elements) {
    tab.refMap.set(el.ref, el)
  }

  const lines: string[] = [
    `Page: ${raw.title || '(untitled)'}`,
    `URL: ${raw.url}`,
    `Viewport: ${tab.viewport.width}x${tab.viewport.height} | Scroll: (${raw.scroll.x}, ${raw.scroll.y}) / max (${raw.scroll.maxX}, ${raw.scroll.maxY})`,
    '',
    `Interactive Elements (${raw.elements.length}):`,
  ]

  for (const el of raw.elements) {
    const flags: string[] = []
    if (el.value !== undefined) flags.push(`value=${JSON.stringify(el.value)}`)
    if (el.checked !== undefined) flags.push(`checked=${String(el.checked)}`)
    if (el.disabled) flags.push('disabled')
    const flagStr = flags.length > 0 ? ` [${flags.join(', ')}]` : ''
    const labelStr = el.name ? ` ${JSON.stringify(el.name)}` : ''
    lines.push(`- [${el.ref}] ${el.role}${labelStr}${flagStr} @ (${el.cx}, ${el.cy})`)
  }

  if (raw.summary) {
    lines.push('', 'Page Text Summary:', raw.summary)
  }

  return {
    url: raw.url,
    title: raw.title,
    viewport: { width: tab.viewport.width, height: tab.viewport.height },
    scroll: raw.scroll,
    elements: raw.elements,
    summary: raw.summary,
    formattedText: lines.join('\n'),
  }
}

/**
 * Resolve a `[ref]` target to live viewport coordinates, scrolling into view if needed.
 */
export async function resolveRefTarget(
  tab: ManagedTab,
  ref: string,
  signal?: AbortSignal,
): Promise<SnapshotRefTarget | null> {
  const cleanRef = ref.trim().replace(/^\[|\]$/g, '')
  const cached = tab.refMap.get(cleanRef)
  if (!cached) return null

  try {
    const live = await raceWithSignal(
      tab.page.evaluate((targetRef) => {
      const el = document.querySelector(`[data-dpb-ref="${targetRef}"]`)
      if (!el) return null
      let rect = el.getBoundingClientRect()
      if (rect.top < 0 || rect.bottom > window.innerHeight || rect.left < 0 || rect.right > window.innerWidth) {
        el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' as ScrollBehavior })
        rect = el.getBoundingClientRect()
      }
      return {
        bbox: {
          x: Math.round(rect.left),
          y: Math.round(rect.top),
          width: Math.round(rect.width),
          height: Math.round(rect.height),
        },
        cx: Math.round(rect.left + rect.width / 2),
        cy: Math.round(rect.top + rect.height / 2),
      }
    }, cleanRef),
      signal,
    )

    if (!live) return cached
    const updated: SnapshotRefTarget = {
      ...cached,
      bbox: live.bbox,
      cx: live.cx,
      cy: live.cy,
    }
    tab.refMap.set(cleanRef, updated)
    return updated
  } catch {
    return cached
  }
}
