/** 17 model-facing pilot_browser_* tools registered on DSH ctx.tools. */

import { raceWithSignal, raceWithTimeoutAndSignal } from './abort-utils.ts'
import type { AgentStatusTracker } from './agent-status-tracker.ts'
import type { BrowserSessionManager, ManagedTab } from './browser-session-manager.ts'
import {
  sampleCurvePoints,
  transformStrokePoints,
  type CoordSpace,
  type CurveMode,
  type Point2D,
} from './curve-math.ts'
import {
  capturePageSnapshot,
  capturePreActionState,
  computeObservedDelta,
  computeObservedDeltaWithCaptcha,
  findTargetByTextAndRole,
  formatObservedDelta,
  resolveRefTarget,
  waitForDomStable,
  waitForSpaContentIfEmpty,
  type SnapshotMode,
  type SnapshotRefTarget,
} from './dom-snapshot.ts'
import { captureTabScreenshot } from './element-inspector.ts'
import { detectInterstitialOnPage, type InterstitialDetection } from './interstitial-detect.ts'
import { readPageAsMarkdown } from './page-reader.ts'
import { aiClick, aiDrag, aiDrawCurve, aiHover, aiPress, aiScroll, aiType, sleepWithSignal } from './virtual-cursor.ts'

function pauseForDetectedCaptcha(
  manager: BrowserSessionManager,
  tab: ManagedTab,
  captcha: InterstitialDetection,
): { readonly kind: string; readonly reason: string } | undefined {
  if (!captcha.detected || !captcha.kind || !captcha.reason) return undefined
  manager.emitCursor(tab, { action: 'hide', x: tab.cursorPos.x, y: tab.cursorPos.y })
  tab.pausedByUser = true
  manager.setHud(tab, 'waiting_human', `检测到人机验证（${captcha.reason}），请完成后点击交回 AI`, 'human')
  manager.recordAction(tab, 'human', '检测到人机验证，等待用户接管', captcha.reason)
  return { kind: captcha.kind, reason: captcha.reason }
}

async function maybePauseForCaptcha(
  manager: BrowserSessionManager,
  tab: ManagedTab,
  signal?: AbortSignal,
): Promise<{ readonly kind: string; readonly reason: string } | undefined> {
  if (tab.page.isClosed() || tab.pendingDialog) return undefined
  const captcha: InterstitialDetection = await detectInterstitialOnPage(tab.page, signal)
  return pauseForDetectedCaptcha(manager, tab, captcha)
}

async function captureCompactSnapshotText(
  tab: ManagedTab,
  opts?: {
    readonly maxElements?: number
    readonly settleMs?: number
    readonly mode?: SnapshotMode
    readonly signal?: AbortSignal
  },
): Promise<string | undefined> {
  if (tab.page.isClosed() || tab.pendingDialog) return undefined
  try {
    if (opts?.settleMs && opts.settleMs > 0) {
      await sleepWithSignal(opts.settleMs, opts.signal)
    }
    if (tab.page.isClosed() || tab.pendingDialog) return undefined
    const snap = await capturePageSnapshot(tab, {
      maxElements: opts?.maxElements ?? 60,
      maxSummaryChars: 1200,
      mode: opts?.mode ?? 'full',
      signal: opts?.signal,
    })
    return snap.formattedText
  } catch (err) {
    if (opts?.signal?.aborted) throw err
    return undefined
  }
}

export interface ToolRunContextLike {
  readonly signal?: AbortSignal
  readonly sessionId?: string
  readonly agent?: {
    readonly id?: string
    readonly sessionId?: string
    readonly session?: { readonly id?: string }
  }
}

export interface ToolDefinitionLike {
  readonly name: string
  readonly description: string
  readonly parameters: Record<string, unknown>
  readonly output: {
    readonly schema: Record<string, unknown>
    render(args: unknown, value: unknown): Array<{ readonly type: 'text'; readonly text: string }>
  }
  execute(args: unknown, exec: ToolRunContextLike): Promise<unknown>
  presentCall?(args: unknown): {
    readonly card: 'generic'
    readonly title: string
    readonly kind?: 'other'
    readonly rawInput?: unknown
  }
}

export interface ToolRegistryLike {
  register(definition: ToolDefinitionLike): () => void
}

export const PILOT_TOOL_NAMES = [
  'pilot_browser_open',
  'pilot_browser_snapshot',
  'pilot_browser_read',
  'pilot_browser_click',
  'pilot_browser_type',
  'pilot_browser_hover',
  'pilot_browser_scroll',
  'pilot_browser_press',
  'pilot_browser_interact',
  'pilot_browser_draw_curve',
  'pilot_browser_batch',
  'pilot_browser_screenshot',
  'pilot_browser_diagnostics',
  'pilot_browser_tabs',
  'pilot_browser_wait',
  'pilot_browser_eval',
  'pilot_browser_request_human',
] as const

async function selectOptionOnTarget(
  tab: ManagedTab,
  target: SnapshotRefTarget,
  opts: { readonly value?: string; readonly label?: string },
  signal?: AbortSignal,
): Promise<{ readonly selectedValue: string; readonly selectedText: string }> {
  const fnBody = `function(opts) {
    if (!this || this.tagName?.toLowerCase() !== 'select') {
      throw new Error('目标元素不是 <select> 下拉框');
    }
    const options = Array.from(this.options || []);
    let idx = -1;
    if (opts.value !== undefined) idx = options.findIndex((o) => o.value === opts.value);
    if (idx === -1 && opts.label !== undefined) idx = options.findIndex((o) => (o.textContent || '').trim() === opts.label.trim());
    if (idx === -1 && opts.label !== undefined) idx = options.findIndex((o) => (o.textContent || '').includes(opts.label));
    if (idx === -1) throw new Error('未找到匹配的下拉选项');
    this.selectedIndex = idx;
    this.dispatchEvent(new Event('input', { bubbles: true }));
    this.dispatchEvent(new Event('change', { bubbles: true }));
    return { selectedValue: this.value, selectedText: (options[idx].textContent || '').trim() };
  }`

  if (target.backendNodeId) {
    const resolved = await raceWithTimeoutAndSignal(
      tab.cdp.send('DOM.resolveNode', { backendNodeId: target.backendNodeId }) as Promise<{ object?: { objectId?: string } }>,
      5_000,
      'selectOption:resolveNode',
      signal,
    )
    const objectId = resolved?.object?.objectId
    if (objectId) {
      const res = await raceWithTimeoutAndSignal(
        tab.cdp.send('Runtime.callFunctionOn', {
          objectId,
          functionDeclaration: fnBody,
          arguments: [{ value: opts }],
          returnByValue: true,
        }) as Promise<{ result?: { value?: { selectedValue: string; selectedText: string } }; exceptionDetails?: { text?: string } }>,
        5_000,
        'selectOption:callFunctionOn',
        signal,
      )
      if (res?.exceptionDetails) {
        throw new Error(res.exceptionDetails.text || '选择下拉选项失败')
      }
      if (res?.result?.value) return res.result.value
    }
  }

  if (target.selector) {
    return raceWithTimeoutAndSignal(
      tab.page.evaluate(
        ({ sel, opt }) => {
          const findDeep = (root: Document | ShadowRoot): Element | null => {
            const direct = root.querySelector(sel)
            if (direct) return direct
            for (const host of root.querySelectorAll('*')) {
              if (host.shadowRoot) {
                const inner = findDeep(host.shadowRoot)
                if (inner) return inner
              }
            }
            return null
          }
          const el = findDeep(document) as HTMLSelectElement | null
          if (!el || el.tagName.toLowerCase() !== 'select') throw new Error('目标元素不是 <select> 下拉框')
          const options = Array.from(el.options)
          let idx = -1
          if (opt.value !== undefined) idx = options.findIndex((o) => o.value === opt.value)
          if (idx === -1 && opt.label !== undefined) idx = options.findIndex((o) => (o.textContent || '').trim() === opt.label!.trim())
          if (idx === -1 && opt.label !== undefined) idx = options.findIndex((o) => (o.textContent || '').includes(opt.label!))
          if (idx === -1) throw new Error('未找到匹配的下拉选项')
          el.selectedIndex = idx
          el.dispatchEvent(new Event('input', { bubbles: true }))
          el.dispatchEvent(new Event('change', { bubbles: true }))
          return { selectedValue: el.value, selectedText: (options[idx].textContent || '').trim() }
        },
        { sel: target.selector, opt: opts },
      ),
      5_000,
      'selectOption:evaluate',
      signal,
    )
  }

  throw new Error('无法定位 <select> 元素')
}

export function resolveSessionId(exec: ToolRunContextLike | undefined): string {
  const candidates = [
    exec?.agent?.sessionId,
    exec?.agent?.id,
    exec?.agent?.session?.id,
    exec?.sessionId,
  ]
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim().length > 0) {
      return c.trim()
    }
  }
  return 'default'
}

function resolveEffectiveSessionId(
  exec: ToolRunContextLike | undefined,
  manager: BrowserSessionManager,
  tracker?: AgentStatusTracker,
): string {
  const raw = resolveSessionId(exec)
  tracker?.registerAgentFromExec(raw, exec?.agent)
  if (manager.getSettings().subagentInheritance && tracker) {
    return tracker.resolveRootSessionId(raw)
  }
  return raw
}

async function resolveTargetPoint(
  tab: ManagedTab,
  args: { readonly ref?: string; readonly text?: string; readonly role?: string; readonly x?: number; readonly y?: number },
  signal?: AbortSignal,
): Promise<{
  readonly x: number
  readonly y: number
  readonly bbox?: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
  readonly label?: string
}> {
  if (typeof args.ref === 'string' && args.ref.trim().length > 0) {
    const resolved = await resolveRefTarget(tab, args.ref, signal)
    if (!resolved) {
      throw new Error(`未找到引用元素 "${args.ref}"，请先调用 pilot_browser_snapshot 获取最新页面元素`)
    }
    return {
      x: resolved.cx,
      y: resolved.cy,
      bbox: resolved.bbox,
      label: resolved.name || resolved.role,
    }
  }
  if (typeof args.text === 'string' && args.text.trim().length > 0) {
    const found = await findTargetByTextAndRole(tab, { text: args.text, role: args.role }, signal)
    if (!found) {
      throw new Error(`未找到匹配文本 "${args.text}" 的可交互元素，请调用 pilot_browser_snapshot 检查当前页面`)
    }
    return {
      x: found.x,
      y: found.y,
      bbox: found.bbox,
      label: found.label,
    }
  }
  if (typeof args.x === 'number' && typeof args.y === 'number') {
    return { x: Math.round(args.x), y: Math.round(args.y) }
  }
  throw new Error('必须提供有效的 ref（如 "e1"）、text 或 (x, y) 坐标')
}

export function createPilotBrowserTools(
  manager: BrowserSessionManager,
  tracker?: AgentStatusTracker,
): ToolDefinitionLike[] {
  const openTool: ToolDefinitionLike = {
    name: 'pilot_browser_open',
    description: 'Open an HTTP(S) URL in the sidebar browser without stealing OS focus.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        url: { type: 'string', description: 'URL or domain.' },
        tabId: { type: 'string', description: 'Target tab ID.' },
        newTab: { type: 'boolean', description: 'Open in a new tab.' },
        includeSnapshot: { type: 'boolean', description: 'Include initial snapshot (default true).' },
        maxElements: { type: 'number', description: 'Max elements (default 60).' },
      },
      required: ['url'],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          tabId: { type: 'string' },
          url: { type: 'string' },
          title: { type: 'string' },
          error: { type: 'string' },
          snapshot: { type: 'string' },
          captchaDetected: {
            type: 'object',
            additionalProperties: false,
            properties: {
              kind: { type: 'string' },
              reason: { type: 'string' },
            },
            required: ['kind', 'reason'],
          },
        },
        required: ['tabId', 'url', 'title'],
      },
      render: (_args, val) => {
        const v = val as {
          tabId: string
          url: string
          title: string
          error?: string
          snapshot?: string
          captchaDetected?: { kind: string; reason: string }
        }
        if (v.error) return [{ type: 'text', text: `Failed to open ${v.url} (tab ${v.tabId}): ${v.error}` }]
        const base = `Opened "${v.title}" (${v.url}) in tab ${v.tabId}.`
        if (v.captchaDetected) {
          return [{
            type: 'text',
            text: `${base}\n[WAITING_HUMAN] 检测到人机验证（${v.captchaDetected.reason}）。已自动暂停 AI 并等待用户在侧边栏手动完成验证，请勿尝试绕过，直接提示用户在侧边浏览器完成验证后点击「交回 AI 继续」。`,
          }]
        }
        return [{ type: 'text', text: v.snapshot ? `${base}\n\n${v.snapshot}` : base }]
      },
    },
    presentCall: (args) => {
      const a = args as { url?: string }
      return { card: 'generic', title: `打开网页 ${a?.url ?? ''}`, kind: 'other', rawInput: args }
    },
    async execute(args, exec) {
      const a = args as {
        url: string
        tabId?: string
        newTab?: boolean
        includeSnapshot?: boolean
        maxElements?: number
      }
      const sessionId = resolveEffectiveSessionId(exec, manager, tracker)
      tracker?.registerAgentFromExec(sessionId, exec.agent)
      const targetTabId = a.newTab
        ? (a.tabId || `pilot-${Date.now().toString(36)}`)
        : a.tabId
      const tab = await manager.ensureActiveTab(sessionId, targetTabId, exec.signal)
      await manager.waitIfPaused(tab, exec.signal)
      manager.setActiveTab(sessionId, tab.tabId)
      manager.setHud(tab, 'navigating', `正在打开 ${a.url}…`, 'ai')
      manager.emitCursor(tab, {
        action: 'move',
        x: Math.round(tab.viewport.width / 2),
        y: Math.round(tab.viewport.height / 2),
        label: 'AI 正在打开网页…',
        durationMs: 120,
      })
      manager.revealTabOnce(sessionId, tab.tabId, a.url)
      await manager.navigate(tab, a.url, exec.signal)
      let captchaDetected: { readonly kind: string; readonly reason: string } | undefined
      let snapshot: string | undefined
      if (a.includeSnapshot !== false && !tab.navState.error && !tab.pendingDialog) {
        await waitForSpaContentIfEmpty(tab, { maxWaitMs: 650, quietMs: 120, signal: exec.signal })
        try {
          const snap = await capturePageSnapshot(tab, {
            maxElements: a.maxElements ?? 60,
            maxSummaryChars: 1200,
            includeCaptcha: true,
            signal: exec.signal,
          })
          captchaDetected = snap.captcha ? pauseForDetectedCaptcha(manager, tab, snap.captcha) : undefined
          if (!captchaDetected) snapshot = snap.formattedText
        } catch (err) {
          if (exec.signal?.aborted) throw err
        }
      } else {
        captchaDetected = await maybePauseForCaptcha(manager, tab, exec.signal)
      }
      if (!captchaDetected) {
        manager.setHud(tab, 'idle', 'AI 操控就绪', 'ai')
        manager.emitCursor(tab, {
          action: 'hover',
          x: tab.cursorPos.x,
          y: tab.cursorPos.y,
          label: 'AI 已就绪',
          durationMs: 100,
        })
      }
      manager.recordAction(tab, 'navigate', `打开 ${tab.navState.title || a.url}`, tab.navState.url || a.url)
      return {
        tabId: tab.tabId,
        url: tab.navState.url,
        title: tab.navState.title,
        ...(tab.navState.error ? { error: tab.navState.error } : {}),
        ...(snapshot ? { snapshot } : {}),
        ...(captchaDetected ? { captchaDetected } : {}),
      }
    },
  }

  const snapshotTool: ToolDefinitionLike = {
    name: 'pilot_browser_snapshot',
    description:
      'Inspect page structure, returning interactive elements with [eN] refs and text summary.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        tabId: { type: 'string', description: 'Tab ID.' },
        maxElements: { type: 'number', description: 'Max elements (10-250, default 120).' },
        mode: {
          type: 'string',
          enum: ['full', 'diff', 'viewport'],
          description: 'full (default), diff (delta vs last snapshot on same URL), or viewport.',
        },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          url: { type: 'string' },
          title: { type: 'string' },
          elementCount: { type: 'number' },
          formattedText: { type: 'string' },
        },
        required: ['url', 'title', 'elementCount', 'formattedText'],
      },
      render: (_args, val) => {
        const v = val as { formattedText: string }
        return [{ type: 'text', text: v.formattedText }]
      },
    },
    presentCall: () => ({ card: 'generic', title: '观察页面结构与可交互元素', kind: 'other' }),
    async execute(args, exec) {
      const a = (args ?? {}) as { tabId?: string; maxElements?: number; mode?: SnapshotMode }
      const sessionId = resolveEffectiveSessionId(exec, manager, tracker)
      tracker?.registerAgentFromExec(sessionId, exec.agent)
      const tab = await manager.ensureActiveTab(sessionId, a.tabId, exec.signal)
      await manager.waitIfPaused(tab, exec.signal)
      manager.setActiveTab(sessionId, tab.tabId)
      manager.revealTabOnce(sessionId, tab.tabId, tab.navState.url || undefined)
      manager.setHud(tab, 'observing', '正在观察页面结构…', 'ai')
      manager.emitCursor(tab, {
        action: 'hover',
        x: tab.cursorPos.x,
        y: tab.cursorPos.y,
        label: '正在观察页面…',
        durationMs: 120,
      })
      try {
        const snap = await capturePageSnapshot(tab, {
          maxElements: a.maxElements,
          mode: a.mode,
          includeCaptcha: true,
          signal: exec.signal,
        })
        if (tab.screencast.isVisible()) {
          void tab.screencast.captureSnapshotFrame()
        }
        manager.recordAction(tab, 'snapshot', `观察页面结构 (${snap.elements.length} 个元素${snap.isDiff ? ', diff' : ''})`)
        const captchaDetected = snap.captcha ? pauseForDetectedCaptcha(manager, tab, snap.captcha) : undefined
        if (!captchaDetected) {
          manager.setHud(tab, 'idle', 'AI 操控就绪', 'ai')
        }
        const formattedText = captchaDetected
          ? `[WAITING_HUMAN] 检测到人机验证（${captchaDetected.reason}），请暂停操作并提示用户在侧边浏览器手动完成。\n\n${snap.formattedText}`
          : snap.formattedText
        return {
          url: snap.url,
          title: snap.title,
          elementCount: snap.elements.length,
          formattedText,
        }
      } catch (err) {
        manager.setHud(tab, 'idle', '页面观察失败', 'ai')
        throw err
      }
    },
  }

  const clickTool: ToolDefinitionLike = {
    name: 'pilot_browser_click',
    description: 'Click an element by [ref], text, or (x, y) coordinates.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        ref: { type: 'string', description: 'Snapshot ref (e.g. "e1").' },
        text: { type: 'string', description: 'Target text/aria-label without ref.' },
        role: { type: 'string', description: 'ARIA role filter for text.' },
        x: { type: 'number', description: 'Fallback X.' },
        y: { type: 'number', description: 'Fallback Y.' },
        button: { type: 'string', enum: ['left', 'right', 'middle'], description: 'Button (default left).' },
        clickCount: { type: 'number', description: '1 single, 2 double.' },
        withSnapshot: { type: 'boolean', description: 'Append diff snapshot after click.' },
        tabId: { type: 'string' },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          clicked: { type: 'boolean' },
          x: { type: 'number' },
          y: { type: 'number' },
          label: { type: 'string' },
          url: { type: 'string' },
          observed: { type: 'string' },
          snapshot: { type: 'string' },
          captchaDetected: {
            type: 'object',
            additionalProperties: false,
            properties: {
              kind: { type: 'string' },
              reason: { type: 'string' },
            },
            required: ['kind', 'reason'],
          },
        },
        required: ['clicked', 'x', 'y', 'url'],
      },
      render: (_args, val) => {
        const v = val as {
          x: number
          y: number
          label?: string
          url: string
          observed?: string
          snapshot?: string
          captchaDetected?: { kind: string; reason: string }
        }
        const base = `Clicked ${v.label ? `"${v.label}" ` : ''}at (${v.x}, ${v.y}). Current URL: ${v.url}${v.observed ? ` | Observed: ${v.observed}` : ''}`
        if (v.captchaDetected) {
          return [{
            type: 'text',
            text: `${base}\n[WAITING_HUMAN] 检测到人机验证（${v.captchaDetected.reason}）。已自动暂停 AI 并等待用户在侧边栏手动完成验证，请勿尝试绕过。`,
          }]
        }
        return [{ type: 'text', text: v.snapshot ? `${base}\n\n${v.snapshot}` : base }]
      },
    },
    presentCall: (args) => {
      const a = args as { ref?: string; x?: number; y?: number }
      return { card: 'generic', title: `点击元素 ${a?.ref ?? `(${a?.x}, ${a?.y})`}`, kind: 'other', rawInput: args }
    },
    async execute(args, exec) {
      const a = (args ?? {}) as {
        ref?: string
        text?: string
        role?: string
        x?: number
        y?: number
        button?: 'left' | 'right' | 'middle'
        clickCount?: number
        withSnapshot?: boolean
        tabId?: string
      }
      const sessionId = resolveEffectiveSessionId(exec, manager, tracker)
      tracker?.registerAgentFromExec(sessionId, exec.agent)
      const tab = await manager.ensureActiveTab(sessionId, a.tabId, exec.signal)
      await manager.waitIfPaused(tab, exec.signal)
      manager.setActiveTab(sessionId, tab.tabId)
      manager.revealTabOnce(sessionId, tab.tabId, tab.navState.url || undefined)
      const target = await resolveTargetPoint(tab, a, exec.signal)
      const before = await capturePreActionState(tab, manager.listTabs(sessionId).length, exec.signal)
      await aiClick(manager, tab, {
        x: target.x,
        y: target.y,
        bbox: target.bbox,
        label: target.label,
        button: a.button,
        clickCount: a.clickCount,
        signal: exec.signal,
      })
      const { delta, captcha } = await computeObservedDeltaWithCaptcha(tab, before, manager.listTabs(sessionId).length, {
        checkCaptcha: true,
        signal: exec.signal,
      })
      const observed = formatObservedDelta(delta)
      manager.recordAction(tab, 'click', `点击${target.label ? `「${target.label}」` : ` (${target.x}, ${target.y})`}`)
      const captchaDetected = pauseForDetectedCaptcha(manager, tab, captcha)
      let snapshot: string | undefined
      if (a.withSnapshot === true && !captchaDetected && !tab.pendingDialog) {
        if (delta.urlChanged) {
          await waitForSpaContentIfEmpty(tab, { maxWaitMs: 650, quietMs: 120, signal: exec.signal })
          snapshot = await captureCompactSnapshotText(tab, { mode: 'diff', settleMs: 0, signal: exec.signal })
        } else {
          snapshot = await captureCompactSnapshotText(tab, { mode: 'diff', settleMs: 25, signal: exec.signal })
        }
      }
      return {
        clicked: true,
        x: target.x,
        y: target.y,
        ...(target.label ? { label: target.label } : {}),
        url: tab.page.url(),
        ...(observed ? { observed } : {}),
        ...(snapshot ? { snapshot } : {}),
        ...(captchaDetected ? { captchaDetected } : {}),
      }
    },
  }

  const typeTool: ToolDefinitionLike = {
    name: 'pilot_browser_type',
    description: 'Type Unicode text into [ref], targetText, or focus; optional clear/submit.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        text: { type: 'string', description: 'Text to type.' },
        ref: { type: 'string', description: 'Element ref.' },
        targetText: { type: 'string', description: 'Input label/placeholder without ref.' },
        role: { type: 'string', description: 'ARIA role filter.' },
        clear: { type: 'boolean', description: 'Clear before typing.' },
        submit: { type: 'boolean', description: 'Press Enter after typing.' },
        withSnapshot: { type: 'boolean', description: 'Append diff snapshot after typing.' },
        tabId: { type: 'string' },
      },
      required: ['text'],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          typed: { type: 'boolean' },
          length: { type: 'number' },
          submitted: { type: 'boolean' },
          observed: { type: 'string' },
          snapshot: { type: 'string' },
        },
        required: ['typed', 'length', 'submitted'],
      },
      render: (_args, val) => {
        const v = val as { length: number; submitted: boolean; observed?: string; snapshot?: string }
        const base = `Typed ${v.length} character(s)${v.submitted ? ' and pressed Enter' : ''}.${v.observed ? ` | Observed: ${v.observed}` : ''}`
        return [{ type: 'text', text: v.snapshot ? `${base}\n\n${v.snapshot}` : base }]
      },
    },
    presentCall: (args) => {
      const a = args as { ref?: string }
      return { card: 'generic', title: `输入文本${a?.ref ? ` -> ${a.ref}` : ''}`, kind: 'other', rawInput: args }
    },
    async execute(args, exec) {
      const a = args as {
        text: string
        ref?: string
        targetText?: string
        role?: string
        clear?: boolean
        submit?: boolean
        withSnapshot?: boolean
        tabId?: string
      }
      const sessionId = resolveEffectiveSessionId(exec, manager, tracker)
      tracker?.registerAgentFromExec(sessionId, exec.agent)
      const tab = await manager.ensureActiveTab(sessionId, a.tabId, exec.signal)
      await manager.waitIfPaused(tab, exec.signal)
      manager.setActiveTab(sessionId, tab.tabId)
      manager.revealTabOnce(sessionId, tab.tabId, tab.navState.url || undefined)
      const target = a.ref || a.targetText
        ? await resolveTargetPoint(tab, { ref: a.ref, text: a.targetText, role: a.role }, exec.signal)
        : undefined
      const before = await capturePreActionState(tab, manager.listTabs(sessionId).length, exec.signal)
      await aiType(manager, tab, {
        text: a.text,
        target,
        clear: a.clear,
        submit: a.submit,
        signal: exec.signal,
      })
      const delta = await computeObservedDelta(tab, before, manager.listTabs(sessionId).length, exec.signal)
      const observed = formatObservedDelta(delta)
      manager.recordAction(tab, 'type', `输入文本${target?.label ? `「${target.label}」` : ''}`, a.text.slice(0, 32))
      let snapshot: string | undefined
      if (a.withSnapshot === true && !tab.pendingDialog) {
        if (delta.urlChanged) {
          await waitForSpaContentIfEmpty(tab, { maxWaitMs: 650, quietMs: 120, signal: exec.signal })
          snapshot = await captureCompactSnapshotText(tab, { mode: 'diff', settleMs: 0, signal: exec.signal })
        } else {
          snapshot = await captureCompactSnapshotText(tab, { mode: 'diff', settleMs: 25, signal: exec.signal })
        }
      }
      return {
        typed: true,
        length: a.text.length,
        submitted: Boolean(a.submit),
        ...(observed ? { observed } : {}),
        ...(snapshot ? { snapshot } : {}),
      }
    },
  }

  const hoverTool: ToolDefinitionLike = {
    name: 'pilot_browser_hover',
    description: 'Move the virtual mouse to hover over an element by [ref] or (x, y) coordinates.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        ref: { type: 'string' },
        text: { type: 'string', description: 'Optional visible text / aria-label to target directly without ref.' },
        role: { type: 'string', description: 'Optional ARIA role filter when targeting by text.' },
        x: { type: 'number' },
        y: { type: 'number' },
        tabId: { type: 'string' },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: { hovered: { type: 'boolean' }, x: { type: 'number' }, y: { type: 'number' } },
        required: ['hovered', 'x', 'y'],
      },
      render: (_args, val) => {
        const v = val as { x: number; y: number }
        return [{ type: 'text', text: `Hovered at (${v.x}, ${v.y}).` }]
      },
    },
    presentCall: () => ({ card: 'generic', title: '悬停目标元素', kind: 'other' }),
    async execute(args, exec) {
      const a = (args ?? {}) as { ref?: string; text?: string; role?: string; x?: number; y?: number; tabId?: string }
      const sessionId = resolveEffectiveSessionId(exec, manager, tracker)
      tracker?.registerAgentFromExec(sessionId, exec.agent)
      const tab = await manager.ensureActiveTab(sessionId, a.tabId, exec.signal)
      await manager.waitIfPaused(tab, exec.signal)
      manager.setActiveTab(sessionId, tab.tabId)
      manager.revealTabOnce(sessionId, tab.tabId, tab.navState.url || undefined)
      const target = await resolveTargetPoint(tab, a, exec.signal)
      await aiHover(manager, tab, {
        x: target.x,
        y: target.y,
        bbox: target.bbox,
        label: target.label,
        signal: exec.signal,
      })
      manager.recordAction(tab, 'hover', `悬停${target.label ? `「${target.label}」` : ` (${target.x}, ${target.y})`}`)
      return { hovered: true, x: target.x, y: target.y }
    },
  }

  const scrollTool: ToolDefinitionLike = {
    name: 'pilot_browser_scroll',
    description: 'Scroll the page or a specific [ref] container up, down, left, or right using the virtual mouse wheel.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        direction: { type: 'string', enum: ['down', 'up', 'left', 'right'], description: 'Scroll direction (default down).' },
        amount: { type: 'number', description: 'Scroll distance in pixels (default 480).' },
        ref: { type: 'string', description: 'Optional scrollable container ref.' },
        x: { type: 'number' },
        y: { type: 'number' },
        withSnapshot: { type: 'boolean', description: 'If true, append a compact snapshot with refreshed [eN] refs after scrolling.' },
        tabId: { type: 'string' },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          scrollX: { type: 'number' },
          scrollY: { type: 'number' },
          maxScrollY: { type: 'number' },
          snapshot: { type: 'string' },
        },
        required: ['scrollX', 'scrollY', 'maxScrollY'],
      },
      render: (_args, val) => {
        const v = val as { scrollX: number; scrollY: number; maxScrollY: number; snapshot?: string }
        const base = `Scrolled to (${v.scrollX}, ${v.scrollY}) / maxY=${v.maxScrollY}.`
        return [{ type: 'text', text: v.snapshot ? `${base}\n\n${v.snapshot}` : base }]
      },
    },
    presentCall: (args) => {
      const a = args as { direction?: string }
      return { card: 'generic', title: `滚动页面 (${a?.direction ?? 'down'})`, kind: 'other' }
    },
    async execute(args, exec) {
      const a = (args ?? {}) as {
        direction?: 'up' | 'down' | 'left' | 'right'
        amount?: number
        ref?: string
        x?: number
        y?: number
        withSnapshot?: boolean
        tabId?: string
      }
      const sessionId = resolveEffectiveSessionId(exec, manager, tracker)
      tracker?.registerAgentFromExec(sessionId, exec.agent)
      const tab = await manager.ensureActiveTab(sessionId, a.tabId, exec.signal)
      await manager.waitIfPaused(tab, exec.signal)
      manager.setActiveTab(sessionId, tab.tabId)
      manager.revealTabOnce(sessionId, tab.tabId, tab.navState.url || undefined)
      const target = a.ref ? await resolveTargetPoint(tab, { ref: a.ref }, exec.signal) : undefined
      const res = await aiScroll(manager, tab, {
        direction: a.direction ?? 'down',
        amount: a.amount,
        x: a.x,
        y: a.y,
        target,
        signal: exec.signal,
      })
      manager.recordAction(tab, 'scroll', `向${a.direction === 'up' ? '上' : a.direction === 'left' ? '左' : a.direction === 'right' ? '右' : '下'}滚动`)
      const snapshot =
        a.withSnapshot === true && !tab.pendingDialog
          ? await captureCompactSnapshotText(tab, { mode: 'diff', settleMs: 25, signal: exec.signal })
          : undefined
      return {
        ...res,
        ...(snapshot ? { snapshot } : {}),
      }
    },
  }

  const pressTool: ToolDefinitionLike = {
    name: 'pilot_browser_press',
    description: 'Press a keyboard key or shortcut (e.g. Enter, Escape, Tab, ArrowDown, Control+a).',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        key: { type: 'string', description: 'Playwright key name, e.g. "Enter", "Escape", "Control+a".' },
        tabId: { type: 'string' },
      },
      required: ['key'],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: { pressed: { type: 'string' }, observed: { type: 'string' } },
        required: ['pressed'],
      },
      render: (_args, val) => {
        const v = val as { pressed: string; observed?: string }
        return [{ type: 'text', text: `Pressed key ${v.pressed}.${v.observed ? ` | Observed: ${v.observed}` : ''}` }]
      },
    },
    presentCall: (args) => ({ card: 'generic', title: `按键 ${(args as { key?: string })?.key ?? ''}`, kind: 'other' }),
    async execute(args, exec) {
      const a = args as { key: string; tabId?: string }
      const sessionId = resolveEffectiveSessionId(exec, manager, tracker)
      tracker?.registerAgentFromExec(sessionId, exec.agent)
      const tab = await manager.ensureActiveTab(sessionId, a.tabId, exec.signal)
      await manager.waitIfPaused(tab, exec.signal)
      manager.setActiveTab(sessionId, tab.tabId)
      manager.revealTabOnce(sessionId, tab.tabId, tab.navState.url || undefined)
      const before = await capturePreActionState(tab, manager.listTabs(sessionId).length, exec.signal)
      await aiPress(manager, tab, { key: a.key, signal: exec.signal })
      const observed = formatObservedDelta(await computeObservedDelta(tab, before, manager.listTabs(sessionId).length, exec.signal))
      manager.recordAction(tab, 'press', `按键 ${a.key}`)
      return { pressed: a.key, ...(observed ? { observed } : {}) }
    },
  }

  const tabsTool: ToolDefinitionLike = {
    name: 'pilot_browser_tabs',
    description: 'List, create, switch, or close browser tabs in the current session.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: { type: 'string', enum: ['list', 'new', 'switch', 'close'] },
        tabId: { type: 'string', description: 'Target tab ID for new/switch/close.' },
        url: { type: 'string', description: 'Optional URL to open when action is "new".' },
      },
      required: ['action'],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          tabs: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                tabId: { type: 'string' },
                url: { type: 'string' },
                title: { type: 'string' },
                active: { type: 'boolean' },
              },
              required: ['tabId', 'url', 'title', 'active'],
            },
          },
        },
        required: ['tabs'],
      },
      render: (_args, val) => {
        const tabs = (val as { tabs: Array<{ tabId: string; title: string; url: string; active: boolean }> }).tabs
        if (tabs.length === 0) return [{ type: 'text', text: 'No open browser tabs.' }]
        return [{
          type: 'text',
          text: tabs.map((t) => `${t.active ? '*' : '-'} [${t.tabId}] ${t.title} (${t.url || 'about:blank'})`).join('\n'),
        }]
      },
    },
    presentCall: (args) => ({ card: 'generic', title: `管理标签页 (${(args as { action?: string })?.action ?? ''})`, kind: 'other' }),
    async execute(args, exec) {
      const a = args as { action: 'list' | 'new' | 'switch' | 'close'; tabId?: string; url?: string }
      const sessionId = resolveEffectiveSessionId(exec, manager, tracker)
      if (a.action === 'new') {
        const id = a.tabId || `pilot-${Date.now().toString(36)}`
        const tab = await manager.ensureTab(sessionId, id, undefined, exec.signal)
        manager.setActiveTab(sessionId, id)
        manager.revealTabOnce(sessionId, id, a.url || tab.navState.url || undefined)
        if (a.url) {
          await manager.navigate(tab, a.url, exec.signal)
        }
      } else if (a.action === 'switch') {
        if (!a.tabId) throw new Error('switch 操作必须提供 tabId')
        const switched = manager.setActiveTab(sessionId, a.tabId)
        if (!switched) throw new Error(`未找到标签页 "${a.tabId}"`)
        manager.revealTabOnce(sessionId, switched.tabId, switched.navState.url || undefined)
      } else if (a.action === 'close') {
        const target = a.tabId || manager.getActiveTab(sessionId)?.tabId
        if (target) await manager.closeTab(sessionId, target)
      } else if (a.action === 'list') {
        const active = manager.getActiveTab(sessionId)
        if (active) manager.revealTabOnce(sessionId, active.tabId, active.navState.url || undefined)
      }
      return { tabs: manager.listTabs(sessionId) }
    },
  }

  const waitTool: ToolDefinitionLike = {
    name: 'pilot_browser_wait',
    description: 'Wait for a CSS selector, visible text, URL substring, DOM stability, network idle, or fixed milliseconds.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        selector: { type: 'string' },
        text: { type: 'string' },
        urlContains: { type: 'string' },
        domStableMs: { type: 'number', description: 'Wait until no DOM mutations occur for this many ms (50-3000).' },
        networkIdle: { type: 'boolean', description: 'Wait for networkidle load state (bounded by timeoutMs).' },
        ms: { type: 'number' },
        timeoutMs: { type: 'number', description: 'Timeout in ms (default 10000).' },
        withSnapshot: { type: 'boolean', description: 'If true, append a compact diff snapshot after wait completes.' },
        tabId: { type: 'string' },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: { satisfied: { type: 'boolean' }, url: { type: 'string' }, snapshot: { type: 'string' } },
        required: ['satisfied', 'url'],
      },
      render: (_args, val) => {
        const v = val as { url: string; snapshot?: string }
        const base = `Wait satisfied. URL: ${v.url}`
        return [{ type: 'text', text: v.snapshot ? `${base}\n\n${v.snapshot}` : base }]
      },
    },
    presentCall: () => ({ card: 'generic', title: '等待页面条件就绪', kind: 'other' }),
    async execute(args, exec) {
      const a = (args ?? {}) as {
        selector?: string
        text?: string
        urlContains?: string
        domStableMs?: number
        networkIdle?: boolean
        ms?: number
        timeoutMs?: number
        withSnapshot?: boolean
        tabId?: string
      }
      const sessionId = resolveEffectiveSessionId(exec, manager, tracker)
      const tab = await manager.ensureActiveTab(sessionId, a.tabId, exec.signal)
      manager.setActiveTab(sessionId, tab.tabId)
      manager.revealTabOnce(sessionId, tab.tabId, tab.navState.url || undefined)
      const timeout = Math.max(200, Math.min(30_000, a.timeoutMs ?? 10_000))
      manager.setHud(tab, 'observing', '正在等待页面响应…', 'ai')
      try {
        if (typeof a.ms === 'number' && a.ms > 0) {
          await sleepWithSignal(Math.min(15_000, a.ms), exec.signal)
        }
        if (a.selector) {
          await raceWithSignal(
            tab.page.waitForSelector(a.selector, { state: 'visible', timeout }),
            exec.signal,
          )
        }
        if (a.text) {
          await raceWithSignal(
            tab.page.waitForFunction(
              (needle) => (document.body?.innerText || '').includes(needle),
              a.text,
              { timeout },
            ),
            exec.signal,
          )
        }
        if (a.urlContains) {
          await raceWithSignal(
            tab.page.waitForFunction(
              (sub) => window.location.href.includes(sub),
              a.urlContains,
              { timeout },
            ),
            exec.signal,
          )
        }
        if (a.networkIdle) {
          await raceWithSignal(
            tab.page.waitForLoadState('networkidle', { timeout }).catch(() => undefined),
            exec.signal,
          )
        }
        if (typeof a.domStableMs === 'number' && a.domStableMs > 0) {
          await waitForDomStable(tab, a.domStableMs, timeout, exec.signal)
        }
        if (tab.screencast.isVisible()) {
          void tab.screencast.captureSnapshotFrame()
        }
        const snapshot =
          a.withSnapshot === true && !tab.pendingDialog
            ? await captureCompactSnapshotText(tab, { mode: 'diff', signal: exec.signal })
            : undefined
        manager.setHud(tab, 'idle', 'AI 操控就绪', 'ai')
        return { satisfied: true, url: tab.page.url(), ...(snapshot ? { snapshot } : {}) }
      } catch (err) {
        manager.setHud(tab, 'idle', exec.signal?.aborted ? '操作已取消' : '等待超时', 'ai')
        throw err
      }
    },
  }

  const evalTool: ToolDefinitionLike = {
    name: 'pilot_browser_eval',
    description: 'Evaluate a JavaScript expression in the active browser page context and return its JSON-serializable result.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        expression: { type: 'string', description: 'JS expression or IIFE body returning a serializable value.' },
        tabId: { type: 'string' },
      },
      required: ['expression'],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: { resultJson: { type: 'string' } },
        required: ['resultJson'],
      },
      render: (_args, val) => [{ type: 'text', text: (val as { resultJson: string }).resultJson }],
    },
    presentCall: () => ({ card: 'generic', title: '执行页面脚本检查', kind: 'other' }),
    async execute(args, exec) {
      const a = args as { expression: string; tabId?: string }
      const sessionId = resolveEffectiveSessionId(exec, manager, tracker)
      const tab = await manager.ensureActiveTab(sessionId, a.tabId, exec.signal)
      manager.setActiveTab(sessionId, tab.tabId)
      manager.revealTabOnce(sessionId, tab.tabId, tab.navState.url || undefined)
      if (tab.pendingDialog) {
        throw new Error(`页面存在未处理的原生对话框 (${tab.pendingDialog.info.type})，无法执行 eval`)
      }
      const value = await raceWithTimeoutAndSignal(
        tab.page.evaluate((expr) => {
          // eslint-disable-next-line no-eval
          return (0, eval)(expr)
        }, a.expression),
        15_000,
        'eval',
        exec.signal,
      )
      void tab.screencast.captureSnapshotFrame()
      let json = JSON.stringify(value ?? null)
      if (json.length > 16_000) json = `${json.slice(0, 15_999)}…`
      return { resultJson: json }
    },
  }

  const requestHumanTool: ToolDefinitionLike = {
    name: 'pilot_browser_request_human',
    description:
      'Pause AI browser control and ask the user to take over manually in the sidebar browser (e.g. for login, 2FA, CAPTCHA, or payment confirmation).',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        reason: { type: 'string', description: 'Clear explanation of what the user needs to do.' },
        tabId: { type: 'string' },
      },
      required: ['reason'],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          status: { type: 'string' },
          reason: { type: 'string' },
          url: { type: 'string' },
        },
        required: ['status', 'reason', 'url'],
      },
      render: (_args, val) => {
        const v = val as { reason: string; url: string }
        return [{ type: 'text', text: `Handed browser control to user (${v.url}): ${v.reason}` }]
      },
    },
    presentCall: (args) => ({
      card: 'generic',
      title: `请求人工接管：${(args as { reason?: string })?.reason ?? ''}`,
      kind: 'other',
    }),
    async execute(args, exec) {
      const a = args as { reason: string; tabId?: string }
      const sessionId = resolveEffectiveSessionId(exec, manager, tracker)
      tracker?.registerAgentFromExec(sessionId, exec.agent)
      const tab = await manager.ensureActiveTab(sessionId, a.tabId)
      manager.setActiveTab(sessionId, tab.tabId)
      manager.revealTabOnce(sessionId, tab.tabId, tab.navState.url || undefined)
      manager.emitCursor(tab, { action: 'hide', x: tab.cursorPos.x, y: tab.cursorPos.y })
      manager.setHud(tab, 'waiting_human', `等待您接管：${a.reason}`, 'human')
      manager.recordAction(tab, 'human', '请求用户接管操作', a.reason)
      return {
        status: 'waiting_human',
        reason: a.reason,
        url: tab.page.url(),
      }
    },
  }

  const readTool: ToolDefinitionLike = {
    name: 'pilot_browser_read',
    description:
      'Read the main content as clean Markdown. Pass a query to rank only relevant paragraphs via local BM25 (saves 80%+ tokens). Supports acrossTabs search.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        query: { type: 'string', description: 'Optional question or keywords to filter relevant paragraphs.' },
        maxChars: { type: 'number', description: 'Max characters to return (400-16000, default 4500).' },
        acrossTabs: { type: 'boolean', description: 'When true with query, search across all open tabs in this session.' },
        tabId: { type: 'string' },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          url: { type: 'string' },
          title: { type: 'string' },
          markdown: { type: 'string' },
          savedPercent: { type: 'number' },
          matchedBlocks: { type: 'number' },
          totalBlocks: { type: 'number' },
        },
        required: ['url', 'title', 'markdown', 'savedPercent'],
      },
      render: (_args, val) => {
        const v = val as { url: string; title: string; markdown: string; savedPercent: number }
        return [{ type: 'text', text: `# ${v.title || v.url}\nURL: ${v.url} (token-saved ~${v.savedPercent}%)\n\n${v.markdown}` }]
      },
    },
    presentCall: (args) => ({
      card: 'generic',
      title: `阅读页面正文${(args as { query?: string })?.query ? `（${(args as { query?: string }).query}）` : ''}`,
      kind: 'other',
    }),
    async execute(args, exec) {
      const a = (args ?? {}) as { query?: string; maxChars?: number; acrossTabs?: boolean; tabId?: string }
      const sessionId = resolveEffectiveSessionId(exec, manager, tracker)
      tracker?.registerAgentFromExec(sessionId, exec.agent)
      const tab = await manager.ensureActiveTab(sessionId, a.tabId, exec.signal)
      await manager.waitIfPaused(tab, exec.signal)
      manager.setActiveTab(sessionId, tab.tabId)
      manager.revealTabOnce(sessionId, tab.tabId, tab.navState.url || undefined)
      manager.setHud(tab, 'observing', a.query ? `正在检索「${a.query.slice(0, 18)}」…` : '正在提取页面正文…', 'ai')
      try {
        if (a.acrossTabs && a.query?.trim()) {
          const allTabs = manager.getSessionTabs(sessionId)
          const sections: string[] = []
          let totalChars = 0
          let returnedChars = 0
          let matchedBlocks = 0
          let totalBlocks = 0
          for (const t of allTabs) {
            const res = await readPageAsMarkdown(t, { query: a.query, maxChars: Math.max(800, Math.floor((a.maxChars ?? 4500) / Math.max(1, allTabs.length))), signal: exec.signal })
            totalChars += res.totalChars
            returnedChars += res.returnedChars
            matchedBlocks += res.matchedBlocks
            totalBlocks += res.totalBlocks
            if (res.matchedBlocks > 0 || allTabs.length === 1) {
              sections.push(`## [Tab ${t.tabId}] ${res.title || res.url}\n${res.markdown}`)
            }
          }
          const markdown = sections.join('\n\n---\n\n') || `未在 ${allTabs.length} 个标签页中找到与「${a.query}」匹配的内容。`
          const savedPercent = totalChars > 0 ? Math.max(0, Math.round((1 - returnedChars / totalChars) * 100)) : 0
          manager.recordAction(tab, 'read', `跨标签检索正文 (${allTabs.length} 页)`, a.query)
          manager.setHud(tab, 'idle', 'AI 操控就绪', 'ai')
          return { url: tab.page.url(), title: tab.navState.title, markdown, savedPercent, matchedBlocks, totalBlocks }
        }
        const res = await readPageAsMarkdown(tab, { query: a.query, maxChars: a.maxChars, signal: exec.signal })
        manager.recordAction(tab, 'read', `提取页面正文 (省 ${res.savedPercent}%)`, a.query)
        manager.setHud(tab, 'idle', 'AI 操控就绪', 'ai')
        return {
          url: res.url,
          title: res.title,
          markdown: res.markdown,
          savedPercent: res.savedPercent,
          matchedBlocks: res.matchedBlocks,
          totalBlocks: res.totalBlocks,
        }
      } catch (err) {
        manager.setHud(tab, 'idle', '正文提取失败', 'ai')
        throw err
      }
    },
  }

  const screenshotTool: ToolDefinitionLike = {
    name: 'pilot_browser_screenshot',
    description: 'Capture a screenshot (viewport, fullPage, or ref crop) to disk; pass annotate=true for [eN] badges.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        fullPage: { type: 'boolean' },
        ref: { type: 'string', description: 'Optional element ref to crop around.' },
        annotate: { type: 'boolean', description: 'Overlay [eN] Set-of-Marks boxes during capture.' },
        format: { type: 'string', enum: ['png', 'jpeg'], description: 'Defaults to settings.screenshotFormat (jpeg).' },
        quality: { type: 'number', description: 'JPEG quality 40-95 (default 84).' },
        tabId: { type: 'string' },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          path: { type: 'string' },
          width: { type: 'number' },
          height: { type: 'number' },
          bytes: { type: 'number' },
          annotated: { type: 'boolean' },
        },
        required: ['path', 'width', 'height', 'bytes', 'annotated'],
      },
      render: (_args, val) => {
        const v = val as { path: string; width: number; height: number; bytes: number; annotated: boolean }
        return [{ type: 'text', text: `Saved screenshot (${v.width}x${v.height}, ${v.bytes}B${v.annotated ? ', annotated' : ''}): ${v.path}` }]
      },
    },
    presentCall: () => ({ card: 'generic', title: '截取页面画面', kind: 'other' }),
    async execute(args, exec) {
      const a = (args ?? {}) as { fullPage?: boolean; ref?: string; annotate?: boolean; format?: 'png' | 'jpeg'; quality?: number; tabId?: string }
      const sessionId = resolveEffectiveSessionId(exec, manager, tracker)
      tracker?.registerAgentFromExec(sessionId, exec.agent)
      const tab = await manager.ensureActiveTab(sessionId, a.tabId, exec.signal)
      manager.setActiveTab(sessionId, tab.tabId)
      manager.revealTabOnce(sessionId, tab.tabId, tab.navState.url || undefined)
      let clip = undefined
      if (a.ref) {
        const target = await resolveTargetPoint(tab, { ref: a.ref }, exec.signal)
        clip = target.bbox
      }
      const res = await captureTabScreenshot(tab, {
        fullPage: a.fullPage,
        clip,
        annotate: a.annotate,
        format: a.format ?? manager.getSettings().screenshotFormat,
        quality: a.quality,
        signal: exec.signal,
      })
      manager.recordAction(tab, 'screenshot', `截图保存 (${res.width}x${res.height})`, res.path)
      return res
    },
  }

  const interactTool: ToolDefinitionLike = {
    name: 'pilot_browser_interact',
    description: 'Advanced page interactions: select_option (<select>), drag, upload local files, download_list, or download_url with session cookies.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: { type: 'string', enum: ['select_option', 'drag', 'upload', 'download_list', 'download_url'] },
        ref: { type: 'string' },
        targetRef: { type: 'string' },
        value: { type: 'string' },
        label: { type: 'string' },
        fromX: { type: 'number' },
        fromY: { type: 'number' },
        toX: { type: 'number' },
        toY: { type: 'number' },
        files: { type: 'array', items: { type: 'string' } },
        url: { type: 'string' },
        filename: { type: 'string' },
        tabId: { type: 'string' },
      },
      required: ['action'],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean' },
          summary: { type: 'string' },
          observed: { type: 'string' },
          json: { type: 'string' },
        },
        required: ['ok', 'summary'],
      },
      render: (_args, val) => {
        const v = val as { summary: string; observed?: string; json?: string }
        return [{ type: 'text', text: `${v.summary}${v.observed ? ` | Observed: ${v.observed}` : ''}${v.json ? `\n${v.json}` : ''}` }]
      },
    },
    presentCall: (args) => ({ card: 'generic', title: `高级交互 (${(args as { action?: string })?.action ?? ''})`, kind: 'other' }),
    async execute(args, exec) {
      const a = args as {
        action: 'select_option' | 'drag' | 'upload' | 'download_list' | 'download_url'
        ref?: string
        targetRef?: string
        value?: string
        label?: string
        fromX?: number
        fromY?: number
        toX?: number
        toY?: number
        files?: string[]
        url?: string
        filename?: string
        tabId?: string
      }
      const sessionId = resolveEffectiveSessionId(exec, manager, tracker)
      tracker?.registerAgentFromExec(sessionId, exec.agent)
      const tab = await manager.ensureActiveTab(sessionId, a.tabId, exec.signal)
      await manager.waitIfPaused(tab, exec.signal)
      manager.setActiveTab(sessionId, tab.tabId)
      manager.revealTabOnce(sessionId, tab.tabId, tab.navState.url || undefined)

      if (a.action === 'download_list') {
        return { ok: true, summary: `${tab.downloads.length} download(s)`, json: JSON.stringify(tab.downloads) }
      }

      if (a.action === 'download_url') {
        if (!a.url) throw new Error('download_url 需要提供 url')
        const rec = await manager.downloadUrlWithSession(tab, a.url, a.filename, exec.signal)
        return { ok: true, summary: `Downloaded ${rec.filename} (${rec.bytes ?? 0}B) -> ${rec.path}`, json: JSON.stringify(rec) }
      }

      if (a.action === 'select_option') {
        if (!a.ref) throw new Error('select_option 需要提供 <select> 元素的 ref')
        const target = await resolveRefTarget(tab, a.ref, exec.signal)
        if (!target) throw new Error(`未找到或已过期的引用元素 "${a.ref}"，请重新 snapshot`)
        const before = await capturePreActionState(tab, manager.listTabs(sessionId).length, exec.signal)
        const res = await selectOptionOnTarget(tab, target, { value: a.value, label: a.label }, exec.signal)
        const observed = formatObservedDelta(await computeObservedDelta(tab, before, manager.listTabs(sessionId).length, exec.signal))
        manager.recordAction(tab, 'click', `选择下拉项「${res.selectedText || res.selectedValue}」`)
        return { ok: true, summary: `Selected "${res.selectedText}" (value=${res.selectedValue})`, ...(observed ? { observed } : {}) }
      }

      if (a.action === 'drag') {
        const from = await resolveTargetPoint(tab, { ref: a.ref, x: a.fromX, y: a.fromY }, exec.signal)
        const to = await resolveTargetPoint(tab, { ref: a.targetRef, x: a.toX, y: a.toY }, exec.signal)
        const before = await capturePreActionState(tab, manager.listTabs(sessionId).length, exec.signal)
        await aiDrag(manager, tab, { from, to, signal: exec.signal })
        const observed = formatObservedDelta(await computeObservedDelta(tab, before, manager.listTabs(sessionId).length, exec.signal))
        manager.recordAction(tab, 'click', '执行拖拽操作')
        return { ok: true, summary: `Dragged (${from.x},${from.y}) -> (${to.x},${to.y})`, ...(observed ? { observed } : {}) }
      }

      if (a.action === 'upload') {
        if (!a.ref) throw new Error('upload 需要提供目标 ref')
        if (!Array.isArray(a.files) || a.files.length === 0) throw new Error('upload 需要提供非空 files 数组')
        const target = await resolveRefTarget(tab, a.ref, exec.signal)
        if (!target) throw new Error(`未找到或已过期的引用元素 "${a.ref}"，请重新 snapshot`)
        const res = await manager.uploadFilesToTarget(tab, target, a.files, exec.signal)
        manager.recordAction(tab, 'type', `上传 ${res.uploaded} 个文件`)
        return { ok: true, summary: `Uploaded ${res.uploaded} file(s)`, json: JSON.stringify(res.files) }
      }

      throw new Error(`Unsupported interact action: ${a.action}`)
    },
  }

  const batchTool: ToolDefinitionLike = {
    name: 'pilot_browser_batch',
    description: 'Execute up to 12 sequential browser actions (open, click, type, press, hover, scroll, select_option, wait) in a single turn. Stops immediately on error, dialog, user takeover, or CAPTCHA.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        steps: {
          type: 'array',
          minItems: 1,
          maxItems: 12,
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              action: { type: 'string', enum: ['open', 'click', 'type', 'press', 'hover', 'scroll', 'select_option', 'wait'] },
              url: { type: 'string' },
              ref: { type: 'string' },
              role: { type: 'string' },
              x: { type: 'number' },
              y: { type: 'number' },
              text: { type: 'string' },
              clear: { type: 'boolean' },
              submit: { type: 'boolean' },
              key: { type: 'string' },
              direction: { type: 'string', enum: ['up', 'down', 'left', 'right'] },
              amount: { type: 'number' },
              value: { type: 'string' },
              label: { type: 'string' },
              ms: { type: 'number' },
              domStableMs: { type: 'number' },
              selector: { type: 'string' },
            },
            required: ['action'],
          },
        },
        withSnapshot: { type: 'boolean', description: 'If true, append a compact snapshot with refreshed [eN] refs after the batch completes.' },
        tabId: { type: 'string' },
      },
      required: ['steps'],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          completed: { type: 'number' },
          total: { type: 'number' },
          stoppedReason: { type: 'string' },
          results: { type: 'array', items: { type: 'string' } },
          observed: { type: 'string' },
          snapshot: { type: 'string' },
        },
        required: ['completed', 'total', 'results'],
      },
      render: (_args, val) => {
        const v = val as { completed: number; total: number; stoppedReason?: string; results: string[]; observed?: string; snapshot?: string }
        const header = `Batch ${v.completed}/${v.total}${v.stoppedReason ? ` (stopped: ${v.stoppedReason})` : ''}${v.observed ? ` | Observed: ${v.observed}` : ''}`
        const body = `${header}\n${v.results.map((r, i) => `${i + 1}. ${r}`).join('\n')}`
        return [{ type: 'text', text: v.snapshot ? `${body}\n\n${v.snapshot}` : body }]
      },
    },
    presentCall: (args) => ({
      card: 'generic',
      title: `批量执行 ${(args as { steps?: unknown[] })?.steps?.length ?? 0} 步操作`,
      kind: 'other',
    }),
    async execute(args, exec) {
      const a = args as {
        steps: Array<{
          action: 'open' | 'click' | 'type' | 'press' | 'hover' | 'scroll' | 'select_option' | 'wait'
          url?: string
          ref?: string
          role?: string
          x?: number
          y?: number
          text?: string
          clear?: boolean
          submit?: boolean
          key?: string
          direction?: 'up' | 'down' | 'left' | 'right'
          amount?: number
          value?: string
          label?: string
          ms?: number
          domStableMs?: number
          selector?: string
        }>
        withSnapshot?: boolean
        tabId?: string
      }
      const sessionId = resolveEffectiveSessionId(exec, manager, tracker)
      tracker?.registerAgentFromExec(sessionId, exec.agent)
      const tab = await manager.ensureActiveTab(sessionId, a.tabId, exec.signal)
      await manager.waitIfPaused(tab, exec.signal)
      manager.setActiveTab(sessionId, tab.tabId)
      manager.revealTabOnce(sessionId, tab.tabId, tab.navState.url || undefined)

      const before = await capturePreActionState(tab, manager.listTabs(sessionId).length, exec.signal)
      const results: string[] = []
      let stoppedReason: string | undefined

      for (const step of a.steps.slice(0, 12)) {
        if (exec.signal?.aborted) {
          stoppedReason = 'aborted'
          break
        }
        if (tab.pausedByUser) {
          stoppedReason = 'paused_by_user'
          break
        }
        if (tab.pendingDialog) {
          stoppedReason = `dialog(${tab.pendingDialog.info.type})`
          break
        }
        const prevStepUrl = tab.page.isClosed() ? '' : tab.page.url()
        try {
          if (step.action === 'open') {
            if (!step.url) throw new Error('open 缺少 url')
            await manager.navigate(tab, step.url, exec.signal)
            await waitForSpaContentIfEmpty(tab, { maxWaitMs: 650, quietMs: 120, signal: exec.signal })
            results.push(`opened ${tab.navState.url || step.url}`)
          } else if (step.action === 'click') {
            const target = await resolveTargetPoint(tab, { ref: step.ref, text: step.text, role: step.role, x: step.x, y: step.y }, exec.signal)
            await aiClick(manager, tab, { x: target.x, y: target.y, bbox: target.bbox, label: target.label, signal: exec.signal })
            results.push(`clicked ${step.ref ?? step.text ?? `(${target.x},${target.y})`}`)
          } else if (step.action === 'type') {
            if (typeof step.text !== 'string') throw new Error('type 缺少 text')
            const target = step.ref ? await resolveTargetPoint(tab, { ref: step.ref }, exec.signal) : undefined
            await aiType(manager, tab, { text: step.text, target, clear: step.clear, submit: step.submit, signal: exec.signal })
            results.push(`typed ${step.text.length} chars${step.ref ? ` -> ${step.ref}` : ''}`)
          } else if (step.action === 'press') {
            if (!step.key) throw new Error('press 缺少 key')
            await aiPress(manager, tab, { key: step.key, signal: exec.signal })
            results.push(`pressed ${step.key}`)
          } else if (step.action === 'hover') {
            const target = await resolveTargetPoint(tab, { ref: step.ref, text: step.text, role: step.role, x: step.x, y: step.y }, exec.signal)
            await aiHover(manager, tab, { x: target.x, y: target.y, bbox: target.bbox, label: target.label, signal: exec.signal })
            results.push(`hovered ${step.ref ?? step.text ?? `(${target.x},${target.y})`}`)
          } else if (step.action === 'scroll') {
            const target = step.ref ? await resolveTargetPoint(tab, { ref: step.ref }, exec.signal) : undefined
            await aiScroll(manager, tab, { direction: step.direction ?? 'down', amount: step.amount, x: step.x, y: step.y, target, signal: exec.signal })
            results.push(`scrolled ${step.direction ?? 'down'}`)
          } else if (step.action === 'select_option') {
            if (!step.ref) throw new Error('select_option 缺少 ref')
            const resolved = await resolveRefTarget(tab, step.ref, exec.signal)
            if (!resolved) throw new Error(`未找到或已过期的引用元素 "${step.ref}"`)
            const sres = await selectOptionOnTarget(tab, resolved, { value: step.value, label: step.label }, exec.signal)
            results.push(`selected ${sres.selectedValue}`)
          } else if (step.action === 'wait') {
            if (step.ms && step.ms > 0) await sleepWithSignal(Math.min(10_000, step.ms), exec.signal)
            if (step.selector) await raceWithSignal(tab.page.waitForSelector(step.selector, { state: 'visible', timeout: 8000 }), exec.signal)
            if (step.text) {
              await raceWithSignal(
                tab.page.waitForFunction(
                  (needle) => (document.body?.innerText || '').includes(needle),
                  step.text,
                  { timeout: 8000 },
                ),
                exec.signal,
              )
            }
            if (step.domStableMs && step.domStableMs > 0) {
              await waitForDomStable(tab, step.domStableMs, 8000, exec.signal)
            }
            results.push('waited')
          }
          const nextStepUrl = tab.page.isClosed() ? '' : tab.page.url()
          if (step.action === 'open' || step.submit === true || nextStepUrl !== prevStepUrl) {
            const captcha = await maybePauseForCaptcha(manager, tab, exec.signal)
            if (captcha) {
              stoppedReason = `captcha(${captcha.kind})`
              break
            }
          }
        } catch (err) {
          stoppedReason = err instanceof Error ? err.message : String(err)
          break
        }
      }

      const { delta, captcha } = await computeObservedDeltaWithCaptcha(tab, before, manager.listTabs(sessionId).length, {
        checkCaptcha: true,
        signal: exec.signal,
      })
      const observed = formatObservedDelta(delta)
      const captchaDetected = pauseForDetectedCaptcha(manager, tab, captcha)
      if (captchaDetected && !stoppedReason) {
        stoppedReason = `captcha(${captchaDetected.kind})`
      }
      let snapshot: string | undefined
      if (a.withSnapshot === true && !stoppedReason && !tab.pendingDialog) {
        if (delta.urlChanged) {
          await waitForSpaContentIfEmpty(tab, { maxWaitMs: 650, quietMs: 120, signal: exec.signal })
          snapshot = await captureCompactSnapshotText(tab, { mode: 'diff', settleMs: 0, signal: exec.signal })
        } else {
          snapshot = await captureCompactSnapshotText(tab, { mode: 'diff', settleMs: 25, signal: exec.signal })
        }
      }
      manager.recordAction(tab, 'batch', `批量执行 ${results.length}/${a.steps.length} 步`, stoppedReason)
      return {
        completed: results.length,
        total: a.steps.length,
        ...(stoppedReason ? { stoppedReason } : {}),
        results,
        ...(observed ? { observed } : {}),
        ...(snapshot ? { snapshot } : {}),
      }
    },
  }

  const diagnosticsTool: ToolDefinitionLike = {
    name: 'pilot_browser_diagnostics',
    description: 'Inspect recent console logs/errors and failed or 4xx/5xx network requests (plus fetch/XHR) for the active browser tab.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        onlyErrors: { type: 'boolean', description: 'When true, only return console errors/pageerrors and failed/4xx+ network requests.' },
        includeResponseBodies: { type: 'boolean', description: 'Include truncated failed HTTP response bodies (default true when onlyErrors=true).' },
        limit: { type: 'number', description: 'Max entries per category (1-100, default 40).' },
        clear: { type: 'boolean', description: 'Clear buffers after reading.' },
        tabId: { type: 'string' },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          consoleCount: { type: 'number' },
          networkCount: { type: 'number' },
          report: { type: 'string' },
        },
        required: ['consoleCount', 'networkCount', 'report'],
      },
      render: (_args, val) => [{ type: 'text', text: (val as { report: string }).report }],
    },
    presentCall: () => ({ card: 'generic', title: '检查控制台与网络诊断', kind: 'other' }),
    async execute(args, exec) {
      const a = (args ?? {}) as { onlyErrors?: boolean; includeResponseBodies?: boolean; limit?: number; clear?: boolean; tabId?: string }
      const sessionId = resolveEffectiveSessionId(exec, manager, tracker)
      tracker?.registerAgentFromExec(sessionId, exec.agent)
      const tab = await manager.ensureActiveTab(sessionId, a.tabId, exec.signal)
      manager.revealTabOnce(sessionId, tab.tabId, tab.navState.url || undefined)
      const includeBodies = a.includeResponseBodies ?? Boolean(a.onlyErrors)
      const snap = tab.diagnostics.getSnapshot({ onlyErrors: a.onlyErrors, limit: a.limit, clear: a.clear })
      const lines: string[] = [
        `Console (${snap.consoleEntries.length}):`,
        ...(snap.consoleEntries.length > 0
          ? snap.consoleEntries.map((c) => `- [${c.level}] ${c.text}`)
          : ['- (none)']),
        '',
        `Network (${snap.networkEntries.length}):`,
        ...(snap.networkEntries.length > 0
          ? snap.networkEntries.map((n) => {
              const base = `- ${n.method} ${n.url} -> ${n.error ? `ERROR(${n.error})` : n.status}`
              return includeBodies && n.responseBody ? `${base}\n  body: ${n.responseBody.replace(/\s+/g, ' ').slice(0, 600)}` : base
            })
          : ['- (none)']),
      ]
      return {
        consoleCount: snap.consoleEntries.length,
        networkCount: snap.networkEntries.length,
        report: lines.join('\n'),
      }
    },
  }

  const drawCurveTool: ToolDefinitionLike = {
    name: 'pilot_browser_draw_curve',
    description:
      'Draw one or more smooth curves or freehand strokes on a canvas/whiteboard using virtual pointer drag events (supports catmull_rom, quadratic, cubic Bezier, and polyline). Pass ref + coordSpace="element_normalized" (0..1) or "element" (local px) for accurate target drawing.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        points: {
          type: 'array',
          description: 'Single stroke control points [{x, y}, ...]. Use either points or strokes.',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              x: { type: 'number' },
              y: { type: 'number' },
            },
            required: ['x', 'y'],
          },
        },
        mode: {
          type: 'string',
          enum: ['catmull_rom', 'quadratic', 'cubic', 'polyline'],
          description: 'Curve interpolation mode (default catmull_rom).',
        },
        closed: { type: 'boolean', description: 'Close the curve loop (catmull_rom/polyline).' },
        steps: { type: 'number', description: 'Total sampled points per stroke (4-300, auto when omitted).' },
        strokes: {
          type: 'array',
          minItems: 1,
          maxItems: 20,
          description: 'Multiple strokes drawn sequentially (lifting pointer between strokes).',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              points: {
                type: 'array',
                minItems: 2,
                items: {
                  type: 'object',
                  additionalProperties: false,
                  properties: {
                    x: { type: 'number' },
                    y: { type: 'number' },
                  },
                  required: ['x', 'y'],
                },
              },
              mode: { type: 'string', enum: ['catmull_rom', 'quadratic', 'cubic', 'polyline'] },
              closed: { type: 'boolean' },
              steps: { type: 'number' },
              label: { type: 'string' },
            },
            required: ['points'],
          },
        },
        ref: { type: 'string', description: 'Optional target canvas/element ref from pilot_browser_snapshot.' },
        coordSpace: {
          type: 'string',
          enum: ['viewport', 'element', 'element_normalized'],
          description: 'Coordinate space: defaults to "element" when ref is given, otherwise "viewport".',
        },
        stepDelayMs: { type: 'number', description: 'Delay between move samples in ms (0-40, default 8).' },
        button: { type: 'string', enum: ['left', 'right', 'middle'], description: 'Mouse button (default left).' },
        tabId: { type: 'string' },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          drew: { type: 'boolean' },
          strokeCount: { type: 'number' },
          totalPoints: { type: 'number' },
          observed: { type: 'string' },
        },
        required: ['drew', 'strokeCount', 'totalPoints'],
      },
      render: (_args, val) => {
        const v = val as { strokeCount: number; totalPoints: number; observed?: string }
        return [{
          type: 'text',
          text: `Drew ${v.strokeCount} stroke(s) (${v.totalPoints} sampled points).${v.observed ? ` | Observed: ${v.observed}` : ''}`,
        }]
      },
    },
    presentCall: (args) => {
      const a = args as { strokes?: unknown[] }
      const count = Array.isArray(a?.strokes) ? a.strokes.length : 1
      return { card: 'generic', title: `绘制 ${count} 条曲线笔画`, kind: 'other', rawInput: args }
    },
    async execute(args, exec) {
      const a = (args ?? {}) as {
        points?: Point2D[]
        mode?: CurveMode
        closed?: boolean
        steps?: number
        strokes?: Array<{
          points: Point2D[]
          mode?: CurveMode
          closed?: boolean
          steps?: number
          label?: string
        }>
        ref?: string
        coordSpace?: CoordSpace
        stepDelayMs?: number
        button?: 'left' | 'right' | 'middle'
        tabId?: string
      }
      const sessionId = resolveEffectiveSessionId(exec, manager, tracker)
      tracker?.registerAgentFromExec(sessionId, exec.agent)
      const tab = await manager.ensureActiveTab(sessionId, a.tabId, exec.signal)
      await manager.waitIfPaused(tab, exec.signal)
      manager.setActiveTab(sessionId, tab.tabId)
      manager.revealTabOnce(sessionId, tab.tabId, tab.navState.url || undefined)

      const rawStrokes = Array.isArray(a.strokes) && a.strokes.length > 0
        ? a.strokes.slice(0, 20)
        : Array.isArray(a.points) && a.points.length >= 2
          ? [{ points: a.points, mode: a.mode, closed: a.closed, steps: a.steps }]
          : []
      if (rawStrokes.length === 0) {
        throw new Error('必须提供 points（至少 2 个点）或非空 strokes 数组')
      }

      const coordSpace: CoordSpace = a.coordSpace ?? (a.ref ? 'element' : 'viewport')
      let bbox: { readonly x: number; readonly y: number; readonly width: number; readonly height: number } | undefined
      if (a.ref) {
        const resolved = await resolveTargetPoint(tab, { ref: a.ref }, exec.signal)
        bbox = resolved.bbox
      } else if (coordSpace !== 'viewport') {
        throw new Error(`coordSpace="${coordSpace}" 需要同时提供目标元素 ref`)
      }

      const sampled = rawStrokes.map((s) => {
        const transformed = transformStrokePoints(s.points, coordSpace, bbox)
        const pts = sampleCurvePoints(transformed, s.mode ?? a.mode ?? 'catmull_rom', {
          closed: s.closed ?? a.closed,
          steps: s.steps ?? a.steps,
          viewport: tab.viewport,
        })
        return { points: pts, label: s.label }
      })

      const before = await capturePreActionState(tab, manager.listTabs(sessionId).length, exec.signal)
      const drawRes = await aiDrawCurve(manager, tab, {
        strokes: sampled,
        button: a.button,
        stepDelayMs: a.stepDelayMs,
        signal: exec.signal,
      })
      const { delta, captcha } = await computeObservedDeltaWithCaptcha(tab, before, manager.listTabs(sessionId).length, {
        checkCaptcha: true,
        signal: exec.signal,
      })
      const observed = formatObservedDelta(delta)
      manager.recordAction(tab, 'draw', `绘制 ${drawRes.strokeCount} 条曲线 (${drawRes.totalPoints} 点)`)
      pauseForDetectedCaptcha(manager, tab, captcha)
      return {
        drew: true,
        strokeCount: drawRes.strokeCount,
        totalPoints: drawRes.totalPoints,
        ...(observed ? { observed } : {}),
      }
    },
  }

  return [
    openTool,
    snapshotTool,
    readTool,
    clickTool,
    typeTool,
    hoverTool,
    scrollTool,
    pressTool,
    interactTool,
    drawCurveTool,
    batchTool,
    screenshotTool,
    diagnosticsTool,
    tabsTool,
    waitTool,
    evalTool,
    requestHumanTool,
  ]
}

export function registerPilotBrowserTools(
  toolsRegistry: ToolRegistryLike,
  manager: BrowserSessionManager,
  tracker?: AgentStatusTracker,
  options?: { readonly progressive?: boolean },
): () => void {
  const allTools = createPilotBrowserTools(manager, tracker)
  const disposers: Array<() => void> = []

  if (!options?.progressive) {
    for (const def of allTools) disposers.push(toolsRegistry.register(def))
    return () => {
      for (const dispose of disposers.reverse()) {
        try { dispose() } catch { /* ignore */ }
      }
    }
  }

  // Progressive disclosure: keep only pilot_browser_activate + pilot_browser_open resident
  let unlocked = false
  const unlockAll = (): number => {
    if (unlocked) return allTools.length
    unlocked = true
    for (const def of allTools) {
      if (def.name === 'pilot_browser_open') continue
      disposers.push(toolsRegistry.register(def))
    }
    return allTools.length
  }

  const openBase = allTools.find((d) => d.name === 'pilot_browser_open')!
  const wrappedOpen: ToolDefinitionLike = {
    ...openBase,
    async execute(args, exec) {
      unlockAll()
      return openBase.execute(args, exec)
    },
  }

  const activateTool: ToolDefinitionLike = {
    name: 'pilot_browser_activate',
    description: `Unlock all ${PILOT_TOOL_NAMES.length} Pilot Browser tools (snapshot, read, click, type, draw_curve, batch, screenshot, diagnostics, etc.) for this session.`,
    parameters: { type: 'object', additionalProperties: false, properties: {} },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: { unlocked: { type: 'number' }, tools: { type: 'array', items: { type: 'string' } } },
        required: ['unlocked', 'tools'],
      },
      render: (_args, val) => {
        const v = val as { unlocked: number; tools: string[] }
        return [{ type: 'text', text: `Unlocked ${v.unlocked} Pilot Browser tools: ${v.tools.join(', ')}` }]
      },
    },
    async execute() {
      const count = unlockAll()
      return { unlocked: count, tools: [...PILOT_TOOL_NAMES] }
    },
  }

  disposers.push(toolsRegistry.register(activateTool))
  disposers.push(toolsRegistry.register(wrappedOpen))

  return () => {
    for (const dispose of disposers.reverse()) {
      try { dispose() } catch { /* ignore */ }
    }
  }
}
