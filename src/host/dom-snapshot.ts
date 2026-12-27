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

export type SnapshotMode = 'full' | 'diff' | 'viewport'

export interface LastSnapshotState {
  readonly url: string
  readonly title: string
  readonly snapshotRev: number
  readonly elements: readonly SnapshotRefTarget[]
  readonly summary: string
}

export interface PageSnapshotResult {
  readonly url: string
  readonly title: string
  readonly snapshotRev: number
  readonly mode?: SnapshotMode
  readonly isDiff?: boolean
  readonly viewport: { readonly width: number; readonly height: number }
  readonly scroll: { readonly x: number; readonly y: number; readonly maxX: number; readonly maxY: number }
  readonly elements: readonly SnapshotRefTarget[]
  readonly summary: string
  readonly formattedText: string
  readonly captcha?: InterstitialDetection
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

const INTERACTIVE_DOM_SELECTOR = [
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

const CAPTCHA_WIDGET_SELECTORS: ReadonlyArray<readonly [string, string]> = [
  ['cf-turnstile', '.cf-turnstile, [data-sitekey][class*="turnstile"], input[name="cf-turnstile-response"]'],
  ['cf-challenge', '#challenge-form, #cf-challenge-running, .cf-browser-verification'],
  ['g-recaptcha', '.g-recaptcha, [data-sitekey].g-recaptcha'],
  ['h-captcha', '.h-captcha'],
  ['geetest', '.geetest_holder, .geetest_panel, .geetest_widget, .geetest_popup_box'],
  ['tcaptcha', '#tcaptcha_transform, #tcaptcha_iframe, .tcaptcha-transform'],
  ['aliyun-nc', '#nc_1_wrapper, .nc-container, .aliyun-captcha'],
  ['yidun', '.yidun_popup, .yidun_panel, .yidun_bgimg'],
]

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
  allowResolveFallback = false,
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
    const msg = err instanceof Error ? err.message : String(err)
    if (!allowResolveFallback || /Could not compute box model/i.test(msg)) {
      return null
    }
    // Fallback below
  }

  if (!allowResolveFallback) return null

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
  opts?: { readonly requireFreshScroll?: boolean },
): Promise<ActionPreState> {
  if (!opts?.requireFreshScroll && tab.lastScroll !== undefined && tab.navState.title) {
    return {
      url: tab.page.isClosed() ? tab.navState.url : tab.page.url(),
      title: tab.navState.title,
      scrollX: tab.lastScroll.x,
      scrollY: tab.lastScroll.y,
      tabCount,
    }
  }
  let scrollX = tab.lastScroll?.x ?? 0
  let scrollY = tab.lastScroll?.y ?? 0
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
      tab.lastScroll = { x: scrollX, y: scrollY }
      if (st.title) tab.navState = { ...tab.navState, title: st.title }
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
        tab.page.evaluate(({ includeCaptcha, widgetSelectors }) => {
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
        }, { includeCaptcha: checkCaptcha, widgetSelectors: CAPTCHA_WIDGET_SELECTORS }),
        2_500,
        'computeObservedDelta',
        signal,
      )
      afterTitle = st.title
      afterScrollX = st.x
      afterScrollY = st.y
      tab.lastScroll = { x: st.x, y: st.y }
      if (st.title) tab.navState = { ...tab.navState, title: st.title }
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

function formatElementLine(el: SnapshotRefTarget, prefix = '- '): string {
  const flags: string[] = []
  if (el.value !== undefined) flags.push(`value=${JSON.stringify(el.value)}`)
  if (el.checked !== undefined) flags.push(`checked=${String(el.checked)}`)
  if (el.disabled) flags.push('disabled')
  if (el.offscreen) flags.push('offscreen')
  const flagStr = flags.length > 0 ? ` [${flags.join(', ')}]` : ''
  const labelStr = el.name ? ` ${JSON.stringify(el.name)}` : ''
  return `${prefix}[${el.ref}] ${el.role}${labelStr}${flagStr} @ (${el.cx}, ${el.cy})`
}

export function buildSnapshotDiff(
  prev: LastSnapshotState,
  nextRaw: readonly Omit<SnapshotRefTarget, 'ref'>[],
  nextUrl: string,
  nextTitle: string,
  nextRev: number,
  nextSummary: string,
  startNextRefId: number,
  viewport: { readonly width: number; readonly height: number },
  scroll: { readonly x: number; readonly y: number; readonly maxX: number; readonly maxY: number },
): {
  readonly useDiff: boolean
  readonly elements: SnapshotRefTarget[]
  readonly nextRefId: number
  readonly formattedText: string
} {
  if (prev.url !== nextUrl || prev.elements.length === 0) {
    return { useDiff: false, elements: [], nextRefId: startNextRefId, formattedText: '' }
  }

  const makeKeyBase = (el: { role: string; name: string; tag: string; frameIndex?: number }): string =>
    `${el.role}|${el.name}|${el.tag}|${el.frameIndex ?? 0}`

  const prevCounts = new Map<string, number>()
  const prevByKey = new Map<string, SnapshotRefTarget>()
  for (const el of prev.elements) {
    const base = makeKeyBase(el)
    const idx = prevCounts.get(base) ?? 0
    prevCounts.set(base, idx + 1)
    prevByKey.set(`${base}#${idx}`, el)
  }

  const nextCounts = new Map<string, number>()
  const matchedPrevKeys = new Set<string>()
  const elements: SnapshotRefTarget[] = []
  const added: SnapshotRefTarget[] = []
  const changed: SnapshotRefTarget[] = []
  let unchangedCount = 0
  let nextRefId = Math.max(1, startNextRefId)

  for (const raw of nextRaw) {
    const base = makeKeyBase(raw)
    const idx = nextCounts.get(base) ?? 0
    nextCounts.set(base, idx + 1)
    const key = `${base}#${idx}`
    const prevEl = prevByKey.get(key)
    if (prevEl) {
      matchedPrevKeys.add(key)
      const nextEl: SnapshotRefTarget = { ...raw, ref: prevEl.ref, snapshotRev: nextRev }
      elements.push(nextEl)
      const stateChanged =
        prevEl.value !== nextEl.value ||
        prevEl.checked !== nextEl.checked ||
        prevEl.disabled !== nextEl.disabled
      if (stateChanged) {
        changed.push(nextEl)
      } else {
        unchangedCount += 1
      }
    } else {
      const nextEl: SnapshotRefTarget = { ...raw, ref: `e${nextRefId}`, snapshotRev: nextRev }
      nextRefId += 1
      elements.push(nextEl)
      added.push(nextEl)
    }
  }

  const removed: SnapshotRefTarget[] = []
  for (const [key, prevEl] of prevByKey.entries()) {
    if (!matchedPrevKeys.has(key)) removed.push(prevEl)
  }

  const totalDelta = added.length + changed.length + removed.length
  const rewriteThreshold = Math.max(8, Math.ceil(Math.max(prev.elements.length, nextRaw.length) * 0.7))
  if (totalDelta >= rewriteThreshold) {
    return { useDiff: false, elements: [], nextRefId: startNextRefId, formattedText: '' }
  }

  const lines: string[] = [
    `Page: ${nextTitle || '(untitled)'}`,
    `URL: ${nextUrl}`,
    `SnapshotRev: #${nextRev} (diff vs #${prev.snapshotRev}; ${unchangedCount} unchanged refs still valid) | Viewport: ${viewport.width}x${viewport.height} | Scroll: (${scroll.x}, ${scroll.y}) / max (${scroll.maxX}, ${scroll.maxY})`,
    '',
  ]

  if (totalDelta === 0) {
    lines.push(`Interactive Elements: no changes (${elements.length} refs still valid).`)
  } else {
    if (added.length > 0) {
      lines.push(`+ Added Elements (${added.length}):`)
      for (const el of added) lines.push(formatElementLine(el, '+ '))
    }
    if (changed.length > 0) {
      if (added.length > 0) lines.push('')
      lines.push(`~ Changed Elements (${changed.length}):`)
      for (const el of changed) lines.push(formatElementLine(el, '~ '))
    }
    if (removed.length > 0) {
      if (added.length > 0 || changed.length > 0) lines.push('')
      lines.push(`- Removed Elements (${removed.length}):`)
      for (const el of removed) lines.push(formatElementLine(el, '- '))
    }
  }

  if (nextSummary && nextSummary !== prev.summary) {
    lines.push('', 'Page Text Summary (updated):', nextSummary)
  }

  return {
    useDiff: true,
    elements,
    nextRefId,
    formattedText: lines.join('\n'),
  }
}

export async function waitForSpaContentIfEmpty(
  tab: ManagedTab,
  opts?: { readonly maxWaitMs?: number; readonly quietMs?: number; readonly signal?: AbortSignal },
): Promise<boolean> {
  if (tab.page.isClosed() || tab.pendingDialog) return false
  const maxWaitMs = Math.max(100, Math.min(2_000, opts?.maxWaitMs ?? 650))
  const quietMs = Math.max(40, Math.min(400, opts?.quietMs ?? 120))
  const runProbe = async (): Promise<boolean> =>
    raceWithTimeoutAndSignal(
      tab.page.evaluate(
        ({ maxWaitMs: limit, quietMs: quiet }) =>
          new Promise<boolean>((resolve) => {
            const interactiveSelector =
              'a[href],button,input:not([type="hidden"]),textarea,select,[role="button"],[role="link"]'
            const hasContent = (): boolean => {
              const textLen = (document.body?.innerText || '').trim().length
              if (textLen >= 40) return true
              return document.querySelectorAll(interactiveSelector).length >= 3
            }
            if (hasContent()) {
              resolve(false)
              return
            }
            let finished = false
            let quietTimer: ReturnType<typeof setTimeout> | null = null
            let hardTimer: ReturnType<typeof setTimeout> | null = null
            const observer = new MutationObserver(() => {
              if (finished) return
              if (hasContent()) {
                if (quietTimer !== null) clearTimeout(quietTimer)
                quietTimer = setTimeout(() => finish(true), quiet)
              }
            })
            const finish = (waited: boolean): void => {
              if (finished) return
              finished = true
              observer.disconnect()
              if (quietTimer !== null) clearTimeout(quietTimer)
              if (hardTimer !== null) clearTimeout(hardTimer)
              resolve(waited)
            }
            const root = document.documentElement
            if (!root) {
              resolve(false)
              return
            }
            observer.observe(root, { childList: true, subtree: true, characterData: true })
            hardTimer = setTimeout(() => finish(hasContent()), limit)
          }),
        { maxWaitMs, quietMs },
      ),
      maxWaitMs + 500,
      'waitForSpaContentIfEmpty',
      opts?.signal,
    )
  try {
    await raceWithTimeoutAndSignal(
      tab.page.waitForLoadState('domcontentloaded', { timeout: 1_500 }).catch(() => undefined),
      1_600,
      'waitForSpaContentIfEmpty:dcl',
      opts?.signal,
    )
    return await runProbe()
  } catch (err) {
    if (opts?.signal?.aborted) throw err
    try {
      await raceWithTimeoutAndSignal(
        tab.page.waitForLoadState('domcontentloaded', { timeout: 1_000 }).catch(() => undefined),
        1_100,
        'waitForSpaContentIfEmpty:dclRetry',
        opts?.signal,
      )
      return await runProbe()
    } catch (retryErr) {
      if (opts?.signal?.aborted) throw retryErr
      return false
    }
  }
}

export async function waitForDomStable(
  tab: ManagedTab,
  stableMs: number,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<void> {
  if (tab.page.isClosed() || tab.pendingDialog) return
  const quiet = Math.max(50, Math.min(3_000, Math.round(stableMs)))
  const timeout = Math.max(quiet + 100, Math.min(30_000, Math.round(timeoutMs)))
  await raceWithTimeoutAndSignal(
    tab.page.evaluate(
      ({ quietMs, limitMs }) =>
        new Promise<void>((resolve) => {
          const root = document.documentElement
          if (!root) {
            resolve()
            return
          }
          let done = false
          let quietTimer: ReturnType<typeof setTimeout> | null = null
          let hardTimer: ReturnType<typeof setTimeout> | null = null
          const finish = (): void => {
            if (done) return
            done = true
            observer.disconnect()
            if (quietTimer !== null) clearTimeout(quietTimer)
            if (hardTimer !== null) clearTimeout(hardTimer)
            resolve()
          }
          const armQuiet = (): void => {
            if (quietTimer !== null) clearTimeout(quietTimer)
            quietTimer = setTimeout(finish, quietMs)
          }
          const observer = new MutationObserver(() => {
            if (!done) armQuiet()
          })
          observer.observe(root, { childList: true, subtree: true, attributes: true, characterData: true })
          armQuiet()
          hardTimer = setTimeout(finish, limitMs)
        }),
      { quietMs: quiet, limitMs: timeout },
    ),
    timeout + 500,
    'waitForDomStable',
    signal,
  )
}

export async function findTargetByTextAndRole(
  tab: ManagedTab,
  opts: {
    readonly text: string
    readonly role?: string
    readonly exactOnly?: boolean
    readonly preferNear?: { readonly x: number; readonly y: number }
    readonly maxDistance?: number
  },
  signal?: AbortSignal,
): Promise<{ readonly x: number; readonly y: number; readonly bbox: ElementBBox; readonly label: string } | null> {
  const needle = opts.text.replace(/\s+/g, ' ').trim().toLowerCase()
  if (!needle || tab.page.isClosed() || tab.pendingDialog) return null
  const roleFilter = opts.role ? opts.role.trim().toLowerCase() : ''
  try {
    return await raceWithTimeoutAndSignal(
      tab.page.evaluate(
        ({ query, roleWanted, exactOnly, preferNear, maxDistance, selector }) => {

          const cleanText = (str: string | null | undefined, max = 120): string => {
            if (!str) return ''
            const collapsed = str.replace(/\s+/g, ' ').trim()
            return collapsed.length > max ? collapsed.slice(0, max) : collapsed
          }

          const inferRole = (el: Element): string => {
            const explicit = el.getAttribute('role')
            if (explicit) return explicit.toLowerCase()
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

          const isVisible = (el: Element): boolean => {
            const style = window.getComputedStyle(el)
            if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
              return false
            }
            const rect = el.getBoundingClientRect()
            return rect.width >= 2 && rect.height >= 2
          }

          const exactMatches: Array<{ el: Element; label: string; cx: number; cy: number; inView: boolean }> = []
          const partialMatches: Array<{ el: Element; label: string; cx: number; cy: number; inView: boolean }> = []
          let shadowNodesVisited = 0
          const SHADOW_NODE_CAP = 4000

          const scanRoot = (root: Document | ShadowRoot): void => {
            for (const el of root.querySelectorAll(selector)) {
              if (!isVisible(el)) continue
              const role = inferRole(el)
              if (roleWanted && role !== roleWanted) continue
              const label = inferName(el, root)
              if (!label) continue
              const low = label.toLowerCase()
              const rect = el.getBoundingClientRect()
              const cx = rect.left + rect.width / 2
              const cy = rect.top + rect.height / 2
              const inView =
                rect.bottom >= 0 &&
                rect.top <= window.innerHeight &&
                rect.right >= 0 &&
                rect.left <= window.innerWidth
              if (low === query) {
                exactMatches.push({ el, label, cx, cy, inView })
              } else if (!exactOnly && low.includes(query)) {
                partialMatches.push({ el, label, cx, cy, inView })
              }
            }
            if (shadowNodesVisited >= SHADOW_NODE_CAP) return
            const walkerRoot = root instanceof Document ? (root.body || root.documentElement) : root
            if (!walkerRoot) return
            const walker = document.createTreeWalker(walkerRoot, NodeFilter.SHOW_ELEMENT, {
              acceptNode: (n) => (n instanceof SVGElement ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
            })
            let cur = walker.nextNode()
            while (cur && shadowNodesVisited < SHADOW_NODE_CAP) {
              shadowNodesVisited += 1
              const host = cur as Element
              if (host.shadowRoot) scanRoot(host.shadowRoot)
              cur = walker.nextNode()
            }
          }

          scanRoot(document)
          const pool = exactMatches.length > 0 ? exactMatches : partialMatches
          if (pool.length === 0) return null

          let chosen = pool[0]
          if (preferNear) {
            let bestDist = Infinity
            for (const cand of pool) {
              const dist = Math.hypot(cand.cx - preferNear.x, cand.cy - preferNear.y)
              if (dist < bestDist) {
                bestDist = dist
                chosen = cand
              }
            }
            if (typeof maxDistance === 'number' && bestDist > maxDistance) {
              return null
            }
          } else {
            const firstInView = pool.find((c) => c.inView)
            if (firstInView) chosen = firstInView
          }

          let rect = chosen.el.getBoundingClientRect()
          if (rect.top < 0 || rect.bottom > window.innerHeight || rect.left < 0 || rect.right > window.innerWidth) {
            chosen.el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' as ScrollBehavior })
            rect = chosen.el.getBoundingClientRect()
          }
          if (rect.width < 2 || rect.height < 2) return null
          return {
            x: Math.round(rect.left + rect.width / 2),
            y: Math.round(rect.top + rect.height / 2),
            bbox: {
              x: Math.round(rect.left),
              y: Math.round(rect.top),
              width: Math.round(rect.width),
              height: Math.round(rect.height),
            },
            label: chosen.label,
          }
        },
        {
          query: needle,
          roleWanted: roleFilter,
          exactOnly: opts.exactOnly === true,
          preferNear: opts.preferNear ?? null,
          maxDistance: opts.maxDistance ?? null,
          selector: INTERACTIVE_DOM_SELECTOR,
        },
      ),
      3_000,
      'findTargetByTextAndRole',
      signal,
    )
  } catch (err) {
    if (signal?.aborted) throw err
    return null
  }
}

export async function capturePageSnapshot(
  tab: ManagedTab,
  options?: {
    readonly maxElements?: number
    readonly maxSummaryChars?: number
    readonly mode?: SnapshotMode
    readonly includeCaptcha?: boolean
    readonly signal?: AbortSignal
  },
): Promise<PageSnapshotResult> {
  const maxElements = Math.max(10, Math.min(250, options?.maxElements ?? 80))
  const maxSummaryChars = Math.max(500, Math.min(8000, options?.maxSummaryChars ?? 2000))
  const mode: SnapshotMode = options?.mode ?? 'full'
  const includeCaptcha = options?.includeCaptcha === true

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
      mode,
      viewport: { width: tab.viewport.width, height: tab.viewport.height },
      scroll: { x: 0, y: 0, maxX: 0, maxY: 0 },
      elements: [],
      summary: '',
      formattedText,
    }
  }

  // Launch read-only Shadow-DOM-piercing JS scan in parallel with CDP AXTree pass
  const domScanPromise = raceWithTimeoutAndSignal(
    tab.page.evaluate(
      ({ limit, summaryCap, withCaptcha, selector, widgetSelectors }) => {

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
        let shadowNodesVisited = 0
        const SHADOW_NODE_CAP = 4000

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

          // Traverse open Shadow DOM hosts with bounded SVG-skipping TreeWalker
          if (found.length < limit && shadowNodesVisited < SHADOW_NODE_CAP) {
            const walkerRoot = root instanceof Document ? (root.body || root.documentElement) : root
            if (walkerRoot) {
              const walker = document.createTreeWalker(walkerRoot, NodeFilter.SHOW_ELEMENT, {
                acceptNode: (n) => (n instanceof SVGElement ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
              })
              let cur = walker.nextNode()
              while (cur && found.length < limit && shadowNodesVisited < SHADOW_NODE_CAP) {
                shadowNodesVisited += 1
                const host = cur as Element
                if (host.shadowRoot) {
                  collectFromRoot(host.shadowRoot, ox, oy, frameIdx)
                }
                cur = walker.nextNode()
              }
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

        let captchaSignals: RawInterstitialSignals | undefined
        if (withCaptcha) {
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
          captchaSignals = {
            url: window.location.href,
            title: document.title || '',
            bodyTextLen: rawBodyText.length,
            bodySample: rawBodyText.slice(0, 600),
            visibleIframes,
            matchedWidgets,
          }
        }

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
          ...(captchaSignals ? { captchaSignals } : {}),
        }
      },
      {
        limit: maxElements,
        summaryCap: maxSummaryChars,
        withCaptcha: includeCaptcha,
        selector: INTERACTIVE_DOM_SELECTOR,
        widgetSelectors: CAPTCHA_WIDGET_SELECTORS,
      },
    ),
    6_000,
    'capturePageSnapshot:domScan',
    options?.signal,
  )
  // Prevent unhandled rejection while AXTree pass executes
  void domScanPromise.catch(() => undefined)

  // 1. Primary pass: CDP Accessibility Tree (zero DOM mutation, supports OOPIF child frames)
  // Wait for parallel domScan first so main-frame candidates can reuse domScan geometry and skip DOM.getBoxModel RPCs.
  let domScan: Awaited<typeof domScanPromise> | null = null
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

    domScan = await domScanPromise
    const domByRoleName = new Map<string, Array<(typeof domScan.elements)[number] & { backendNodeId?: number }>>()
    for (const el of domScan.elements) {
      const k = `${el.role.toLowerCase()}|${el.name.toLowerCase()}`
      const bucket = domByRoleName.get(k)
      if (bucket) bucket.push(el)
      else domByRoleName.set(k, [el])
    }

    const needBoxModel: typeof candidates = []
    for (const c of candidates) {
      if (c.frameIndex === 0) {
        const axName = cleanLabel(c.node.name?.value).toLowerCase()
        const k = `${c.role}|${axName}`
        const bucket = domByRoleName.get(k)
        const match = bucket?.find((d) => !d.backendNodeId)
        if (match) {
          match.backendNodeId = c.backendNodeId
          continue
        }
        // Only fall back to DOM.getBoxModel for main-frame nodes that domScan might have missed (capped)
        if (axName && needBoxModel.length < 24) {
          needBoxModel.push(c)
        }
        continue
      }
      needBoxModel.push(c)
    }

    const BBOX_CONCURRENCY = 16
    for (let start = 0; start < needBoxModel.length; start += BBOX_CONCURRENCY) {
      if (collected.length >= maxElements || Date.now() > axDeadline) break
      const chunk = needBoxModel.slice(start, start + BBOX_CONCURRENCY)
      const bboxes = await Promise.all(
        chunk.map((c) => getBBoxByBackendNodeId(tab, c.backendNodeId, options?.signal, c.frameIndex > 0)),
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
  } catch (err) {
    if (options?.signal?.aborted) {
      await domScanPromise.catch(() => undefined)
      throw err
    }
    // Proceed cleanly with read-only Shadow DOM JS scan result
  }

  const resolvedDomScan = domScan ?? await domScanPromise
  tab.lastScroll = { x: resolvedDomScan.scroll.x, y: resolvedDomScan.scroll.y }
  if (resolvedDomScan.title) tab.navState = { ...tab.navState, title: resolvedDomScan.title }
  const captcha = resolvedDomScan.captchaSignals ? classifyInterstitialSignals(resolvedDomScan.captchaSignals) : undefined

  // Prefer main-frame domScan elements (preserving visual DOM order) + OOPIF / unmatched AX nodes
  const merged: Array<Omit<SnapshotRefTarget, 'ref'>> = []
  for (const el of resolvedDomScan.elements) {
    if (merged.length >= maxElements) break
    merged.push({
      ...el,
      snapshotRev: rev,
    })
  }
  for (const axEl of collected) {
    if (merged.length >= maxElements) break
    const isDup = merged.some(
      (existing) =>
        Math.abs(existing.cx - axEl.cx) <= 6 &&
        Math.abs(existing.cy - axEl.cy) <= 6,
    )
    if (isDup) continue
    merged.push(axEl)
  }

  const filtered = mode === 'viewport' ? merged.filter((el) => !el.offscreen) : merged

  if (mode === 'diff' && tab.lastSnapshot) {
    const diffRes = buildSnapshotDiff(
      tab.lastSnapshot,
      filtered,
      resolvedDomScan.url,
      resolvedDomScan.title,
      rev,
      resolvedDomScan.summary,
      tab.nextRefId,
      tab.viewport,
      resolvedDomScan.scroll,
    )
    if (diffRes.useDiff) {
      tab.refMap.clear()
      for (const el of diffRes.elements) {
        tab.refMap.set(el.ref, el)
      }
      tab.nextRefId = diffRes.nextRefId
      tab.lastSnapshot = {
        url: resolvedDomScan.url,
        title: resolvedDomScan.title,
        snapshotRev: rev,
        elements: diffRes.elements,
        summary: resolvedDomScan.summary,
      }
      return {
        url: resolvedDomScan.url,
        title: resolvedDomScan.title,
        snapshotRev: rev,
        mode,
        isDiff: true,
        viewport: { width: tab.viewport.width, height: tab.viewport.height },
        scroll: resolvedDomScan.scroll,
        elements: diffRes.elements,
        summary: resolvedDomScan.summary,
        formattedText: diffRes.formattedText,
        ...(captcha ? { captcha } : {}),
      }
    }
  }

  const elements: SnapshotRefTarget[] = filtered.map((el, idx) => ({
    ...el,
    ref: `e${idx + 1}`,
  }))

  tab.refMap.clear()
  for (const el of elements) {
    tab.refMap.set(el.ref, el)
  }
  tab.nextRefId = elements.length + 1
  tab.lastSnapshot = {
    url: resolvedDomScan.url,
    title: resolvedDomScan.title,
    snapshotRev: rev,
    elements,
    summary: resolvedDomScan.summary,
  }

  const lines: string[] = [
    `Page: ${resolvedDomScan.title || '(untitled)'}`,
    `URL: ${resolvedDomScan.url}`,
    `SnapshotRev: #${rev} | Viewport: ${tab.viewport.width}x${tab.viewport.height} | Scroll: (${resolvedDomScan.scroll.x}, ${resolvedDomScan.scroll.y}) / max (${resolvedDomScan.scroll.maxX}, ${resolvedDomScan.scroll.maxY})`,
    '',
    `Interactive Elements (${elements.length}${mode === 'viewport' ? ', viewport only' : ''}):`,
  ]

  for (const el of elements) {
    lines.push(formatElementLine(el))
  }

  if (resolvedDomScan.summary) {
    lines.push('', 'Page Text Summary:', resolvedDomScan.summary)
  }

  return {
    url: resolvedDomScan.url,
    title: resolvedDomScan.title,
    snapshotRev: rev,
    mode,
    isDiff: false,
    viewport: { width: tab.viewport.width, height: tab.viewport.height },
    scroll: resolvedDomScan.scroll,
    elements,
    summary: resolvedDomScan.summary,
    formattedText: lines.join('\n'),
    ...(captcha ? { captcha } : {}),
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
          getBBoxByBackendNodeId(tab, cached.backendNodeId, signal, true),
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
        getBBoxByBackendNodeId(tab, cached.backendNodeId, signal, true),
        2_000,
        'resolveRefTarget:bbox',
        signal,
      )
      if (liveBBox) {
        const updated: SnapshotRefTarget = {
          ...cached,
          bbox: liveBBox,
          cx: Math.round(liveBBox.x + liveBBox.width / 2),
          cy: Math.round(liveBBox.y + liveBBox.height / 2),
        }
        tab.refMap.set(cleanRef, updated)
        return updated
      }
    } catch (err) {
      if (signal?.aborted) throw err
    }
  }

  if (cached.selector) {
    try {
      const live = await raceWithTimeoutAndSignal(
        tab.page.evaluate((sel) => {
          let shadowNodesVisited = 0
          const SHADOW_NODE_CAP = 4000
          const findDeep = (root: Document | ShadowRoot): Element | null => {
            try {
              const direct = root.querySelector(sel)
              if (direct) return direct
            } catch {
              return null
            }
            if (shadowNodesVisited >= SHADOW_NODE_CAP) return null
            const walkerRoot = root instanceof Document ? (root.body || root.documentElement) : root
            if (!walkerRoot) return null
            const walker = document.createTreeWalker(walkerRoot, NodeFilter.SHOW_ELEMENT, {
              acceptNode: (n) => (n instanceof SVGElement ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
            })
            let cur = walker.nextNode()
            while (cur && shadowNodesVisited < SHADOW_NODE_CAP) {
              shadowNodesVisited += 1
              const host = cur as Element
              if (host.shadowRoot) {
                const inner = findDeep(host.shadowRoot)
                if (inner) return inner
              }
              cur = walker.nextNode()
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
      if (live) {
        const updated: SnapshotRefTarget = {
          ...cached,
          bbox: live.bbox,
          cx: live.cx,
          cy: live.cy,
        }
        tab.refMap.set(cleanRef, updated)
        return updated
      }
    } catch (err) {
      if (signal?.aborted) throw err
    }
  }

  // Same-snapshotRev self-healing when DOM node was replaced/re-rendered in place
  if (cached.name) {
    const healed = await findTargetByTextAndRole(
      tab,
      {
        text: cached.name,
        role: cached.role,
        exactOnly: true,
        preferNear: { x: cached.cx, y: cached.cy },
        maxDistance: 300,
      },
      signal,
    )
    if (healed) {
      const updated: SnapshotRefTarget = {
        ...cached,
        bbox: healed.bbox,
        cx: healed.x,
        cy: healed.y,
      }
      tab.refMap.set(cleanRef, updated)
      return updated
    }
  }

  return null
}
