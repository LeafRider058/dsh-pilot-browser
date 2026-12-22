/** Zero-DOM-pollution CDP AXTree + Shadow DOM / OOPIF hybrid snapshot engine & observed delta helpers. */

import type { ElementBBox } from '../shared/protocol.ts'
import { raceWithTimeoutAndSignal } from './abort-utils.ts'
import type { ManagedTab } from './browser-session-manager.ts'
import {
  classifyInterstitialSignals,
  type InterstitialDetection,
  type RawInterstitialSignals,
} from './interstitial-detect.ts'

export interface SnapshotRefTarget {
  readonly ref: string
  readonly role: string
  readonly name: string
  readonly tag: string
  readonly value?: string
  readonly disabled?: boolean
  readonly checked?: boolean
  readonly offscreen?: boolean
  readonly backendNodeId?: number
  readonly selector?: string
  readonly frameIndex?: number
  readonly snapshotRev: number
  readonly bbox: ElementBBox
  readonly cx: number
  readonly cy: number
}

export interface PageSnapshotResult {
  readonly url: string
  readonly title: string
  readonly snapshotRev: number
  readonly viewport: { readonly width: number; readonly height: number }
  readonly scroll: { readonly x: number; readonly y: number; readonly maxX: number; readonly maxY: number }
  readonly elements: readonly SnapshotRefTarget[]
  readonly summary: string
  readonly formattedText: string
}

export interface ActionPreState {
  readonly url: string
  readonly title: string
  readonly scrollX: number
  readonly scrollY: number
  readonly tabCount: number
}

export interface ObservedChange {
  readonly urlChanged?: string
  readonly titleChanged?: string
  readonly scrollDelta?: { readonly dx: number; readonly dy: number }
  readonly newTabsOpened?: number
  readonly dialogOpened?: string
  readonly focused?: string
}

const INTERACTIVE_AX_ROLES = new Set([
  'button',
  'link',
  'textbox',
  'searchbox',
  'combobox',
  'checkbox',
  'radio',
  'switch',
  'tab',
  'menuitem',
  'menuitemcheckbox',
  'menuitemradio',
  'option',
  'slider',
  'spinbutton',
  'treeitem',
])

interface RawAxNode {
  ignored?: boolean
  role?: { value?: string }
  name?: { value?: string }
  value?: { value?: unknown }
  backendDOMNodeId?: number
  properties?: Array<{ name?: string; value?: { value?: unknown } }>
}

interface FrameTreeNode {
  frame?: { id?: string }
  childFrames?: FrameTreeNode[]
}

function cleanLabel(raw: unknown, max = 90): string {
  if (raw === undefined || raw === null) return ''
  const s = String(raw).replace(/\s+/g, ' ').trim()
  return s.length > max ? `${s.slice(0, max - 1)}…` : s
}

function collectFrameIds(node: FrameTreeNode | undefined, out: string[], limit = 8): void {
  if (!node || out.length >= limit) return
  if (node.childFrames) {
    for (const child of node.childFrames) {
      const id = child.frame?.id
      if (id && out.length < limit) out.push(id)
      collectFrameIds(child, out, limit)
    }
  }
}

async function getBBoxByBackendNodeId(
  tab: ManagedTab,
  backendNodeId: number,
  signal?: AbortSignal,
): Promise<ElementBBox | null> {
  if (tab.page.isClosed() || tab.pendingDialog) return null
  try {
    const model = await raceWithTimeoutAndSignal(
      tab.cdp.send('DOM.getBoxModel', { backendNodeId }) as Promise<{
        model?: { border?: number[]; content?: number[] }
      }>,
      1_200,
      'DOM.getBoxModel',
      signal,
    )
    const quad = model?.model?.border ?? model?.model?.content
    if (Array.isArray(quad) && quad.length >= 8) {
      const xs = [quad[0], quad[2], quad[4], quad[6]]
      const ys = [quad[1], quad[3], quad[5], quad[7]]
      const minX = Math.min(...xs)
      const minY = Math.min(...ys)
      const width = Math.max(0, Math.max(...xs) - minX)
      const height = Math.max(0, Math.max(...ys) - minY)
      if (width >= 2 && height >= 2) {
        return {
          x: Math.round(minX),
          y: Math.round(minY),
          width: Math.round(width),
          height: Math.round(height),
        }
      }
    }
  } catch (err) {
    if (signal?.aborted) throw err
    // Fallback below
  }

  try {
    const resolved = await raceWithTimeoutAndSignal(
      tab.cdp.send('DOM.resolveNode', { backendNodeId }) as Promise<{
        object?: { objectId?: string }
      }>,
      1_200,
      'DOM.resolveNode',
      signal,
    )
    const objectId = resolved?.object?.objectId
    if (!objectId) return null
    const evalRes = await raceWithTimeoutAndSignal(
      tab.cdp.send('Runtime.callFunctionOn', {
        objectId,
        functionDeclaration: `function() {
          const r = this.getBoundingClientRect ? this.getBoundingClientRect() : null;
          if (!r || r.width < 2 || r.height < 2) return null;
          return { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) };
        }`,
        returnByValue: true,
      }) as Promise<{ result?: { value?: ElementBBox | null } }>,
      1_200,
      'Runtime.callFunctionOn',
      signal,
    )
    return evalRes?.result?.value ?? null
  } catch (err) {
    if (signal?.aborted) throw err
    return null
  }
}

export async function capturePreActionState(
  tab: ManagedTab,
  tabCount: number,
  signal?: AbortSignal,
): Promise<ActionPreState> {
  let scrollX = 0
  let scrollY = 0
  let title = tab.navState.title
  if (!tab.page.isClosed() && !tab.pendingDialog) {
    try {
      const st = await raceWithTimeoutAndSignal(
        tab.page.evaluate(() => ({
          x: Math.round(window.scrollX),
          y: Math.round(window.scrollY),
          title: document.title || '',
        })),
        2_000,
        'capturePreActionState',
        signal,
      )
      scrollX = st.x
      scrollY = st.y
      title = st.title || title
    } catch (err) {
      if (signal?.aborted) throw err
    }
  }
  return {
    url: tab.page.isClosed() ? tab.navState.url : tab.page.url(),
    title,
    scrollX,
    scrollY,
    tabCount,
  }
}

export async function computeObservedDeltaWithCaptcha(
  tab: ManagedTab,
  before: ActionPreState,
  tabCount: number,
  options?: { readonly checkCaptcha?: boolean; readonly signal?: AbortSignal },
): Promise<{ readonly delta: ObservedChange; readonly captcha: InterstitialDetection }> {
  const signal = options?.signal
  const checkCaptcha = options?.checkCaptcha === true
  const afterUrl = tab.page.isClosed() ? tab.navState.url : tab.page.url()
  let afterTitle = before.title
  let afterScrollX = before.scrollX
  let afterScrollY = before.scrollY
  let focused = ''
  let captcha: InterstitialDetection = { detected: false }

  if (!tab.page.isClosed() && !tab.pendingDialog) {
    try {
      const st = await raceWithTimeoutAndSignal(
        tab.page.evaluate((includeCaptcha: boolean) => {
          const ae = document.activeElement
          let focusDesc = ''
          if (ae && ae !== document.body && ae !== document.documentElement) {
            focusDesc = ae.tagName.toLowerCase()
            if (ae.id) focusDesc += `#${ae.id}`
            const lbl = ae.getAttribute('aria-label') || ae.getAttribute('placeholder') || ''
            if (lbl) focusDesc += `[${lbl.slice(0, 30)}]`
          }
          let signals: RawInterstitialSignals | undefined
          if (includeCaptcha) {
            const isShown = (el: Element): boolean => {
              const style = window.getComputedStyle(el)
              if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
                return false
              }
              const rect = el.getBoundingClientRect()
              return rect.width >= 20 && rect.height >= 20
            }
            const visibleIframes: string[] = []
            for (const frame of document.querySelectorAll('iframe')) {
              if (!isShown(frame)) continue
              const src = frame.getAttribute('src') || ''
              if (src) visibleIframes.push(src)
            }
            const widgetSelectors: Array<[string, string]> = [
              ['cf-turnstile', '.cf-turnstile, [data-sitekey][class*="turnstile"], input[name="cf-turnstile-response"]'],
              ['cf-challenge', '#challenge-form, #cf-challenge-running, .cf-browser-verification'],
              ['g-recaptcha', '.g-recaptcha, [data-sitekey].g-recaptcha'],
              ['h-captcha', '.h-captcha'],
              ['geetest', '.geetest_holder, .geetest_panel, .geetest_widget, .geetest_popup_box'],
              ['tcaptcha', '#tcaptcha_transform, #tcaptcha_iframe, .tcaptcha-transform'],
              ['aliyun-nc', '#nc_1_wrapper, .nc-container, .aliyun-captcha'],
              ['yidun', '.yidun_popup, .yidun_panel, .yidun_bgimg'],
            ]
            const matchedWidgets: string[] = []
            for (const [id, sel] of widgetSelectors) {
              const nodes = document.querySelectorAll(sel)
              for (const node of nodes) {
                if (isShown(node)) {
                  matchedWidgets.push(id)
                  break
                }
              }
            }
            const rawText = (document.body?.innerText || '').replace(/\s+/g, ' ').trim()
            signals = {
              url: window.location.href,
              title: document.title || '',
              bodyTextLen: rawText.length,
              bodySample: rawText.slice(0, 600),
              visibleIframes,
              matchedWidgets,
            }
          }
          return {
            title: document.title || '',
            x: Math.round(window.scrollX),
            y: Math.round(window.scrollY),
            focusDesc,
            ...(signals ? { signals } : {}),
          }
        }, checkCaptcha),
        2_500,
        'computeObservedDelta',
        signal,
      )
      afterTitle = st.title
      afterScrollX = st.x
      afterScrollY = st.y
      focused = st.focusDesc
      if (st.signals) {
        captcha = classifyInterstitialSignals(st.signals)
      }
    } catch (err) {
      if (signal?.aborted) throw err
    }
  }

  const dx = afterScrollX - before.scrollX
  const dy = afterScrollY - before.scrollY
  return {
    delta: {
      ...(afterUrl !== before.url ? { urlChanged: afterUrl } : {}),
      ...(afterTitle !== before.title ? { titleChanged: afterTitle } : {}),
      ...(Math.abs(dx) > 10 || Math.abs(dy) > 10 ? { scrollDelta: { dx, dy } } : {}),
      ...(tabCount > before.tabCount ? { newTabsOpened: tabCount - before.tabCount } : {}),
      ...(tab.pendingDialog ? { dialogOpened: `${tab.pendingDialog.info.type}: ${tab.pendingDialog.info.message.slice(0, 60)}` } : {}),
      ...(focused ? { focused } : {}),
    },
    captcha,
  }
}

export async function computeObservedDelta(
  tab: ManagedTab,
  before: ActionPreState,
  tabCount: number,
  signal?: AbortSignal,
): Promise<ObservedChange> {
  const { delta } = await computeObservedDeltaWithCaptcha(tab, before, tabCount, { checkCaptcha: false, signal })
  return delta
}

export function formatObservedDelta(delta: ObservedChange): string {
  const parts: string[] = []
  if (delta.urlChanged) parts.push(`url->${delta.urlChanged}`)
  if (delta.titleChanged) parts.push(`title=${JSON.stringify(delta.titleChanged)}`)
  if (delta.scrollDelta) parts.push(`scroll(${delta.scrollDelta.dx >= 0 ? '+' : ''}${delta.scrollDelta.dx},${delta.scrollDelta.dy >= 0 ? '+' : ''}${delta.scrollDelta.dy})`)
  if (delta.newTabsOpened) parts.push(`+${delta.newTabsOpened} tab(s)`)
  if (delta.dialogOpened) parts.push(`dialog(${delta.dialogOpened})`)
  if (delta.focused) parts.push(`focus=${delta.focused}`)
  return parts.join('; ')
}

export async function capturePageSnapshot(
  tab: ManagedTab,
  options?: { readonly maxElements?: number; readonly maxSummaryChars?: number; readonly signal?: AbortSignal },
): Promise<PageSnapshotResult> {
  const maxElements = Math.max(10, Math.min(250, options?.maxElements ?? 80))
  const maxSummaryChars = Math.max(500, Math.min(8000, options?.maxSummaryChars ?? 2000))

  tab.snapshotRev += 1
  const rev = tab.snapshotRev
  const collected: Array<Omit<SnapshotRefTarget, 'ref'>> = []

  if (tab.pendingDialog) {
    const dlg = tab.pendingDialog.info
    const formattedText = [
      `Page: ${tab.navState.title || '(untitled)'}`,
      `URL: ${tab.navState.url || tab.page.url()}`,
      `SnapshotRev: #${rev} | Viewport: ${tab.viewport.width}x${tab.viewport.height}`,
      '',
      `[WAITING_HUMAN] 页面存在未处理的原生对话框 (${dlg.type}): ${dlg.message}`,
      '请先等待用户在侧边栏确认或取消该对话框后再继续操作。',
    ].join('\n')
    return {
      url: tab.navState.url || tab.page.url(),
      title: tab.navState.title || '',
      snapshotRev: rev,
      viewport: { width: tab.viewport.width, height: tab.viewport.height },
      scroll: { x: 0, y: 0, maxX: 0, maxY: 0 },
      elements: [],
      summary: '',
      formattedText,
    }
  }

  // 1. Primary pass: CDP Accessibility Tree (zero DOM mutation, supports OOPIF child frames)
  const axDeadline = Date.now() + 8_000
  try {
    if (!tab.cdpDomainsEnabled) {
      await Promise.all([
        raceWithTimeoutAndSignal(
          tab.cdp.send('Accessibility.enable').catch(() => undefined),
          2_000,
          'Accessibility.enable',
          options?.signal,
        ).catch((err) => { if (options?.signal?.aborted) throw err }),
        raceWithTimeoutAndSignal(
          tab.cdp.send('DOM.enable').catch(() => undefined),
          2_000,
          'DOM.enable',
          options?.signal,
        ).catch((err) => { if (options?.signal?.aborted) throw err }),
      ])
      tab.cdpDomainsEnabled = true
    }

    const axFrames: Array<{ frameIndex: number; nodes: RawAxNode[] }> = []
    const [mainAx, frameTree] = await Promise.all([
      raceWithTimeoutAndSignal(
        tab.cdp.send('Accessibility.getFullAXTree') as Promise<{ nodes?: RawAxNode[] }>,
        6_000,
        'Accessibility.getFullAXTree',
        options?.signal,
      ),
      raceWithTimeoutAndSignal(
        tab.cdp.send('Page.getFrameTree') as Promise<{ frameTree?: FrameTreeNode }>,
        3_000,
        'Page.getFrameTree',
        options?.signal,
      ).catch(() => null),
    ])
    if (Array.isArray(mainAx?.nodes)) {
      axFrames.push({ frameIndex: 0, nodes: mainAx.nodes })
    }

    const childFrameIds: string[] = []
    collectFrameIds(frameTree?.frameTree, childFrameIds, 6)
    if (childFrameIds.length > 0 && Date.now() <= axDeadline) {
      const subResults = await Promise.allSettled(
        childFrameIds.map((frameId) =>
          raceWithTimeoutAndSignal(
            tab.cdp.send('Accessibility.getFullAXTree', { frameId }) as Promise<{ nodes?: RawAxNode[] }>,
            3_000,
            'Accessibility.getFullAXTree:child',
            options?.signal,
          ),
        ),
      )
      for (let i = 0; i < subResults.length; i += 1) {
        const res = subResults[i]
        if (res.status === 'rejected') {
          if (options?.signal?.aborted) throw res.reason
          continue
        }
        if (Array.isArray(res.value?.nodes)) {
          axFrames.push({ frameIndex: i + 1, nodes: res.value.nodes })
        }
      }
    }

    const candidates: Array<{ frameIndex: number; node: RawAxNode; role: string; backendNodeId: number }> = []
    for (const frame of axFrames) {
      for (const node of frame.nodes) {
        if (node.ignored || !node.backendDOMNodeId) continue
        const role = String(node.role?.value || '').toLowerCase()
        if (!INTERACTIVE_AX_ROLES.has(role)) continue
        candidates.push({ frameIndex: frame.frameIndex, node, role, backendNodeId: node.backendDOMNodeId })
      }
    }

    const BBOX_CONCURRENCY = 16
    for (let start = 0; start < candidates.length; start += BBOX_CONCURRENCY) {
      if (collected.length >= maxElements || Date.now() > axDeadline) break
      const chunk = candidates.slice(start, start + BBOX_CONCURRENCY)
      const bboxes = await Promise.all(
        chunk.map((c) => getBBoxByBackendNodeId(tab, c.backendNodeId, options?.signal)),
      )
      for (let i = 0; i < chunk.length; i += 1) {
        if (collected.length >= maxElements) break
        const bbox = bboxes[i]
        if (!bbox) continue
        if (bbox.y + bbox.height < -40 || bbox.y > tab.viewport.height + 1200) continue
        const { frameIndex, node, role, backendNodeId } = chunk[i]

        const cx = Math.round(bbox.x + bbox.width / 2)
        const cy = Math.round(bbox.y + bbox.height / 2)
        const offscreen =
          bbox.y + bbox.height < 0 ||
          bbox.y > tab.viewport.height ||
          bbox.x + bbox.width < 0 ||
          bbox.x > tab.viewport.width

        const propMap = new Map<string, unknown>()
        for (const p of node.properties ?? []) {
          if (p.name) propMap.set(p.name, p.value?.value)
        }
        const disabled = propMap.get('disabled') === true ? true : undefined
        const checkedRaw = propMap.get('checked')
        const checked = checkedRaw === true || checkedRaw === 'true'
          ? true
          : checkedRaw === false || checkedRaw === 'false'
            ? false
            : undefined
        const rawVal = node.value?.value
        const value = typeof rawVal === 'string' && rawVal.length > 0 ? cleanLabel(rawVal, 60) : undefined

        collected.push({
          role,
          name: cleanLabel(node.name?.value),
          tag: role,
          ...(value !== undefined ? { value } : {}),
          ...(disabled ? { disabled } : {}),
          ...(checked !== undefined ? { checked } : {}),
          ...(offscreen ? { offscreen } : {}),
          backendNodeId,
          frameIndex,
          snapshotRev: rev,
          bbox,
          cx,
          cy,
        })
      }
    }
  } catch {
    // Proceed cleanly with read-only Shadow DOM JS scan below
  }

  // 2. Read-only Shadow-DOM-piercing JS scan (no DOM attributes written!) + page summary
  const domScan = await raceWithTimeoutAndSignal(
    tab.page.evaluate(
      ({ limit, summaryCap }) => {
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

        const inferName = (el: Element, root: Document | ShadowRoot): string => {
          const aria = el.getAttribute('aria-label')
          if (aria) return cleanText(aria)
          const labelledBy = el.getAttribute('aria-labelledby')
          if (labelledBy) {
            const parts = labelledBy
              .split(/\s+/)
              .map((id) => (root as Document).getElementById?.(id)?.textContent || document.getElementById(id)?.textContent || '')
              .join(' ')
            if (parts.trim()) return cleanText(parts)
          }
          if (el.id) {
            const label = root.querySelector(`label[for="${CSS.escape(el.id)}"]`)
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

        const buildSelector = (node: Element): string => {
          if (node.id && /^[a-zA-Z][\w-]*$/.test(node.id)) return `#${node.id}`
          const parts: string[] = []
          let cur: Element | null = node
          let depth = 0
          while (cur && cur !== document.body && cur !== document.documentElement && depth < 5) {
            if (cur.id && /^[a-zA-Z][\w-]*$/.test(cur.id)) {
              parts.unshift(`#${cur.id}`)
              break
            }
            let part = cur.tagName.toLowerCase()
            const parent: Element | null = cur.parentElement
            if (parent) {
              const sibs = [...parent.children].filter((c) => c.tagName === cur!.tagName)
              if (sibs.length > 1) part += `:nth-of-type(${sibs.indexOf(cur) + 1})`
            }
            parts.unshift(part)
            cur = parent
            depth += 1
          }
          return parts.join(' > ') || node.tagName.toLowerCase()
        }

        const found: Array<{
          role: string
          name: string
          tag: string
          selector: string
          value?: string
          disabled?: boolean
          checked?: boolean
          offscreen?: boolean
          bbox: { x: number; y: number; width: number; height: number }
          cx: number
          cy: number
          frameIndex: number
        }> = []

        const seen = new Set<Element>()
        const collectFromRoot = (root: Document | ShadowRoot, ox: number, oy: number, frameIdx: number): void => {
          if (found.length >= limit) return
          for (const el of root.querySelectorAll(selector)) {
            if (found.length >= limit) break
            if (seen.has(el)) continue
            seen.add(el)
            if (!isVisible(el)) continue
            const rect = el.getBoundingClientRect()
            const x = Math.round(rect.left + ox)
            const y = Math.round(rect.top + oy)
            const width = Math.round(rect.width)
            const height = Math.round(rect.height)
            if (y + height < -40 || y > window.innerHeight + 1200) continue
            const offscreen = y + height < 0 || y > window.innerHeight || x + width < 0 || x > window.innerWidth

            const item: (typeof found)[number] = {
              role: inferRole(el),
              name: inferName(el, root),
              tag: el.tagName.toLowerCase(),
              selector: buildSelector(el),
              ...(offscreen ? { offscreen } : {}),
              bbox: { x, y, width, height },
              cx: Math.round(x + width / 2),
              cy: Math.round(y + height / 2),
              frameIndex: frameIdx,
            }
            if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) {
              if (el.type !== 'password' && el.value) item.value = cleanText(el.value, 60)
              if (el.disabled) item.disabled = true
              if (el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio')) {
                item.checked = el.checked
              }
            } else if (el.getAttribute('aria-disabled') === 'true') {
              item.disabled = true
            }
            found.push(item)
          }

          // Traverse open Shadow DOM hosts
          for (const host of root.querySelectorAll('*')) {
            if (found.length >= limit) break
            if (host.shadowRoot) {
              collectFromRoot(host.shadowRoot, ox, oy, frameIdx)
            }
          }

          // Traverse same-origin iframes (best effort)
          for (const iframe of root.querySelectorAll('iframe')) {
            if (found.length >= limit) break
            try {
              const doc = (iframe as HTMLIFrameElement).contentDocument
              if (doc) {
                const r = iframe.getBoundingClientRect()
                collectFromRoot(doc, ox + r.left, oy + r.top, frameIdx + 1)
              }
            } catch {
              // cross-origin iframe handled by CDP OOPIF pass
            }
          }
        }

        collectFromRoot(document, 0, 0, 0)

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
          elements: found,
          summary,
        }
      },
      { limit: maxElements, summaryCap: maxSummaryChars },
    ),
    6_000,
    'capturePageSnapshot:domScan',
    options?.signal,
  )

  // Merge Shadow DOM / same-origin iframe supplement deduplicating against AX nodes
  for (const el of domScan.elements) {
    if (collected.length >= maxElements) break
    const isDup = collected.some(
      (existing) =>
        Math.abs(existing.cx - el.cx) <= 6 &&
        Math.abs(existing.cy - el.cy) <= 6,
    )
    if (isDup) continue
    collected.push({
      ...el,
      snapshotRev: rev,
    })
  }

  const elements: SnapshotRefTarget[] = collected.map((el, idx) => ({
    ...el,
    ref: `e${idx + 1}`,
  }))

  tab.refMap.clear()
  for (const el of elements) {
    tab.refMap.set(el.ref, el)
  }

  const lines: string[] = [
    `Page: ${domScan.title || '(untitled)'}`,
    `URL: ${domScan.url}`,
    `SnapshotRev: #${rev} | Viewport: ${tab.viewport.width}x${tab.viewport.height} | Scroll: (${domScan.scroll.x}, ${domScan.scroll.y}) / max (${domScan.scroll.maxX}, ${domScan.scroll.maxY})`,
    '',
    `Interactive Elements (${elements.length}):`,
  ]

  for (const el of elements) {
    const flags: string[] = []
    if (el.value !== undefined) flags.push(`value=${JSON.stringify(el.value)}`)
    if (el.checked !== undefined) flags.push(`checked=${String(el.checked)}`)
    if (el.disabled) flags.push('disabled')
    if (el.offscreen) flags.push('offscreen')
    const flagStr = flags.length > 0 ? ` [${flags.join(', ')}]` : ''
    const labelStr = el.name ? ` ${JSON.stringify(el.name)}` : ''
    lines.push(`- [${el.ref}] ${el.role}${labelStr}${flagStr} @ (${el.cx}, ${el.cy})`)
  }

  if (domScan.summary) {
    lines.push('', 'Page Text Summary:', domScan.summary)
  }

  return {
    url: domScan.url,
    title: domScan.title,
    snapshotRev: rev,
    viewport: { width: tab.viewport.width, height: tab.viewport.height },
    scroll: domScan.scroll,
    elements,
    summary: domScan.summary,
    formattedText: lines.join('\n'),
  }
}

/**
 * Resolve a `[ref]` target strictly against the current snapshotRev.
 * Returns null if missing, stale after navigation, or detached from DOM (never blindly clicks stale coords).
 */
export async function resolveRefTarget(
  tab: ManagedTab,
  ref: string,
  signal?: AbortSignal,
): Promise<SnapshotRefTarget | null> {
  if (tab.page.isClosed() || tab.pendingDialog) return null
  const cleanRef = ref.trim().replace(/^\[|\]$/g, '')
  const cached = tab.refMap.get(cleanRef)
  if (!cached || cached.snapshotRev !== tab.snapshotRev) {
    return null
  }

  if (cached.backendNodeId) {
    try {
      let liveBBox: ElementBBox | null = null
      if (!cached.offscreen) {
        liveBBox = await raceWithTimeoutAndSignal(
          getBBoxByBackendNodeId(tab, cached.backendNodeId, signal),
          2_000,
          'resolveRefTarget:bbox',
          signal,
        )
        const inViewport = liveBBox !== null &&
          liveBBox.x + liveBBox.width >= 0 &&
          liveBBox.x <= tab.viewport.width &&
          liveBBox.y + liveBBox.height >= 0 &&
          liveBBox.y <= tab.viewport.height
        if (inViewport) {
          const updated: SnapshotRefTarget = {
            ...cached,
            bbox: liveBBox!,
            cx: Math.round(liveBBox!.x + liveBBox!.width / 2),
            cy: Math.round(liveBBox!.y + liveBBox!.height / 2),
          }
          tab.refMap.set(cleanRef, updated)
          return updated
        }
      }
      await raceWithTimeoutAndSignal(
        tab.cdp.send('DOM.scrollIntoViewIfNeeded', { backendNodeId: cached.backendNodeId }).catch(() => undefined),
        2_500,
        'DOM.scrollIntoViewIfNeeded',
        signal,
      )
      liveBBox = await raceWithTimeoutAndSignal(
        getBBoxByBackendNodeId(tab, cached.backendNodeId, signal),
        2_000,
        'resolveRefTarget:bbox',
        signal,
      )
      if (!liveBBox) return null
      const updated: SnapshotRefTarget = {
        ...cached,
        bbox: liveBBox,
        cx: Math.round(liveBBox.x + liveBBox.width / 2),
        cy: Math.round(liveBBox.y + liveBBox.height / 2),
      }
      tab.refMap.set(cleanRef, updated)
      return updated
    } catch (err) {
      if (signal?.aborted) throw err
      return null
    }
  }

  if (cached.selector) {
    try {
      const live = await raceWithTimeoutAndSignal(
        tab.page.evaluate((sel) => {
          const findDeep = (root: Document | ShadowRoot): Element | null => {
            try {
              const direct = root.querySelector(sel)
              if (direct) return direct
            } catch {
              return null
            }
            for (const host of root.querySelectorAll('*')) {
              if (host.shadowRoot) {
                const inner = findDeep(host.shadowRoot)
                if (inner) return inner
              }
            }
            return null
          }
          const el = findDeep(document)
          if (!el) return null
          let rect = el.getBoundingClientRect()
          if (rect.top < 0 || rect.bottom > window.innerHeight || rect.left < 0 || rect.right > window.innerWidth) {
            el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' as ScrollBehavior })
            rect = el.getBoundingClientRect()
          }
          if (rect.width < 2 || rect.height < 2) return null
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
        }, cached.selector),
        3_000,
        'resolveRefTarget:selector',
        signal,
      )
      if (!live) return null
      const updated: SnapshotRefTarget = {
        ...cached,
        bbox: live.bbox,
        cx: live.cx,
        cy: live.cy,
      }
      tab.refMap.set(cleanRef, updated)
      return updated
    } catch (err) {
      if (signal?.aborted) throw err
      return null
    }
  }

  return null
}
