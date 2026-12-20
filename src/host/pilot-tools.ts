/** 11 model-facing pilot_browser_* tools registered on DSH ctx.tools. */

import { raceWithSignal } from './abort-utils.ts'
import type { AgentStatusTracker } from './agent-status-tracker.ts'
import type { BrowserSessionManager, ManagedTab } from './browser-session-manager.ts'
import { capturePageSnapshot, resolveRefTarget } from './dom-snapshot.ts'
import { detectInterstitialOnPage, type InterstitialDetection } from './interstitial-detect.ts'
import { aiClick, aiHover, aiPress, aiScroll, aiType, sleepWithSignal } from './virtual-cursor.ts'

async function maybePauseForCaptcha(
  manager: BrowserSessionManager,
  tab: ManagedTab,
  signal?: AbortSignal,
): Promise<{ readonly kind: string; readonly reason: string } | undefined> {
  const captcha: InterstitialDetection = await detectInterstitialOnPage(tab.page, signal)
  if (!captcha.detected || !captcha.kind || !captcha.reason) return undefined
  manager.emitCursor(tab, { action: 'hide', x: tab.cursorPos.x, y: tab.cursorPos.y })
  tab.pausedByUser = true
  manager.setHud(tab, 'waiting_human', `检测到人机验证（${captcha.reason}），请完成后点击交回 AI`, 'human')
  manager.recordAction(tab, 'human', '检测到人机验证，等待用户接管', captcha.reason)
  return { kind: captcha.kind, reason: captcha.reason }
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
  'pilot_browser_click',
  'pilot_browser_type',
  'pilot_browser_hover',
  'pilot_browser_scroll',
  'pilot_browser_press',
  'pilot_browser_tabs',
  'pilot_browser_wait',
  'pilot_browser_eval',
  'pilot_browser_request_human',
] as const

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

async function resolveTargetPoint(
  tab: ManagedTab,
  args: { readonly ref?: string; readonly x?: number; readonly y?: number },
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
  if (typeof args.x === 'number' && typeof args.y === 'number') {
    return { x: Math.round(args.x), y: Math.round(args.y) }
  }
  throw new Error('必须提供有效的 ref（如 "e1"）或 (x, y) 坐标')
}

export function createPilotBrowserTools(
  manager: BrowserSessionManager,
  tracker?: AgentStatusTracker,
): ToolDefinitionLike[] {
  const openTool: ToolDefinitionLike = {
    name: 'pilot_browser_open',
    description: 'Open an HTTP(S) URL in the DSH right-sidebar browser without stealing host OS mouse/keyboard focus.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        url: { type: 'string', description: 'Target URL or domain (e.g. https://github.com)' },
        tabId: { type: 'string', description: 'Optional tab ID; defaults to the active sidebar tab.' },
        newTab: { type: 'boolean', description: 'If true, open in a new tab.' },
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
        return [{ type: 'text', text: base }]
      },
    },
    presentCall: (args) => {
      const a = args as { url?: string }
      return { card: 'generic', title: `打开网页 ${a?.url ?? ''}`, kind: 'other', rawInput: args }
    },
    async execute(args, exec) {
      const a = args as { url: string; tabId?: string; newTab?: boolean }
      const sessionId = resolveSessionId(exec)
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
        durationMs: 180,
      })
      manager.revealTabOnce(sessionId, tab.tabId, a.url)
      await manager.navigate(tab, a.url, exec.signal)
      const captchaDetected = await maybePauseForCaptcha(manager, tab, exec.signal)
      if (!captchaDetected) {
        manager.setHud(tab, 'idle', 'AI 操控就绪', 'ai')
        manager.emitCursor(tab, {
          action: 'hover',
          x: tab.cursorPos.x,
          y: tab.cursorPos.y,
          label: 'AI 已就绪',
          durationMs: 120,
        })
      }
      manager.recordAction(tab, 'navigate', `打开 ${tab.navState.title || a.url}`, tab.navState.url || a.url)
      return {
        tabId: tab.tabId,
        url: tab.navState.url,
        title: tab.navState.title,
        ...(tab.navState.error ? { error: tab.navState.error } : {}),
        ...(captchaDetected ? { captchaDetected } : {}),
      }
    },
  }

  const snapshotTool: ToolDefinitionLike = {
    name: 'pilot_browser_snapshot',
    description:
      'Inspect the current page structure, returning compact ARIA/DOM interactive elements with [ref] IDs (e1, e2...) and readable text summary.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        tabId: { type: 'string', description: 'Optional tab ID.' },
        maxElements: { type: 'number', description: 'Max interactive elements to return (10-250, default 120).' },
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
      const a = (args ?? {}) as { tabId?: string; maxElements?: number }
      const sessionId = resolveSessionId(exec)
      tracker?.registerAgentFromExec(sessionId, exec.agent)
      const tab = await manager.ensureActiveTab(sessionId, a.tabId, exec.signal)
      await manager.waitIfPaused(tab, exec.signal)
      manager.setActiveTab(sessionId, tab.tabId)
      manager.setHud(tab, 'observing', '正在观察页面结构…', 'ai')
      manager.emitCursor(tab, {
        action: 'hover',
        x: tab.cursorPos.x,
        y: tab.cursorPos.y,
        label: '正在观察页面…',
        durationMs: 120,
      })
      try {
        const snap = await capturePageSnapshot(tab, { maxElements: a.maxElements, signal: exec.signal })
        void tab.screencast.captureSnapshotFrame()
        manager.recordAction(tab, 'snapshot', `观察页面结构 (${snap.elements.length} 个元素)`)
        const captchaDetected = await maybePauseForCaptcha(manager, tab, exec.signal)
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
    description: 'Click an interactive element by [ref] from snapshot (preferred) or (x, y) viewport coordinates using the virtual mouse.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        ref: { type: 'string', description: 'Element ref from pilot_browser_snapshot, e.g. "e1".' },
        x: { type: 'number', description: 'Fallback viewport X coordinate.' },
        y: { type: 'number', description: 'Fallback viewport Y coordinate.' },
        button: { type: 'string', enum: ['left', 'right', 'middle'], description: 'Mouse button (default left).' },
        clickCount: { type: 'number', description: '1 for single click, 2 for double click.' },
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
          captchaDetected?: { kind: string; reason: string }
        }
        const base = `Clicked ${v.label ? `"${v.label}" ` : ''}at (${v.x}, ${v.y}). Current URL: ${v.url}`
        if (v.captchaDetected) {
          return [{
            type: 'text',
            text: `${base}\n[WAITING_HUMAN] 检测到人机验证（${v.captchaDetected.reason}）。已自动暂停 AI 并等待用户在侧边栏手动完成验证，请勿尝试绕过。`,
          }]
        }
        return [{ type: 'text', text: base }]
      },
    },
    presentCall: (args) => {
      const a = args as { ref?: string; x?: number; y?: number }
      return { card: 'generic', title: `点击元素 ${a?.ref ?? `(${a?.x}, ${a?.y})`}`, kind: 'other', rawInput: args }
    },
    async execute(args, exec) {
      const a = (args ?? {}) as {
        ref?: string
        x?: number
        y?: number
        button?: 'left' | 'right' | 'middle'
        clickCount?: number
        tabId?: string
      }
      const sessionId = resolveSessionId(exec)
      tracker?.registerAgentFromExec(sessionId, exec.agent)
      const tab = await manager.ensureActiveTab(sessionId, a.tabId, exec.signal)
      await manager.waitIfPaused(tab, exec.signal)
      manager.setActiveTab(sessionId, tab.tabId)
      const target = await resolveTargetPoint(tab, a, exec.signal)
      await aiClick(manager, tab, {
        x: target.x,
        y: target.y,
        bbox: target.bbox,
        label: target.label,
        button: a.button,
        clickCount: a.clickCount,
        signal: exec.signal,
      })
      manager.recordAction(tab, 'click', `点击${target.label ? `「${target.label}」` : ` (${target.x}, ${target.y})`}`)
      const captchaDetected = await maybePauseForCaptcha(manager, tab, exec.signal)
      return {
        clicked: true,
        x: target.x,
        y: target.y,
        ...(target.label ? { label: target.label } : {}),
        url: tab.page.url(),
        ...(captchaDetected ? { captchaDetected } : {}),
      }
    },
  }

  const typeTool: ToolDefinitionLike = {
    name: 'pilot_browser_type',
    description: 'Type text (supports Chinese/Unicode) into an element by [ref] or current focus, optionally clearing first or pressing Enter.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        text: { type: 'string', description: 'Text to type.' },
        ref: { type: 'string', description: 'Optional element ref to focus first.' },
        clear: { type: 'boolean', description: 'Clear existing input before typing.' },
        submit: { type: 'boolean', description: 'Press Enter after typing.' },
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
        },
        required: ['typed', 'length', 'submitted'],
      },
      render: (_args, val) => {
        const v = val as { length: number; submitted: boolean }
        return [{ type: 'text', text: `Typed ${v.length} character(s)${v.submitted ? ' and pressed Enter' : ''}.` }]
      },
    },
    presentCall: (args) => {
      const a = args as { ref?: string }
      return { card: 'generic', title: `输入文本${a?.ref ? ` -> ${a.ref}` : ''}`, kind: 'other', rawInput: args }
    },
    async execute(args, exec) {
      const a = args as { text: string; ref?: string; clear?: boolean; submit?: boolean; tabId?: string }
      const sessionId = resolveSessionId(exec)
      tracker?.registerAgentFromExec(sessionId, exec.agent)
      const tab = await manager.ensureActiveTab(sessionId, a.tabId, exec.signal)
      await manager.waitIfPaused(tab, exec.signal)
      manager.setActiveTab(sessionId, tab.tabId)
      const target = a.ref ? await resolveTargetPoint(tab, { ref: a.ref }, exec.signal) : undefined
      await aiType(manager, tab, {
        text: a.text,
        target,
        clear: a.clear,
        submit: a.submit,
        signal: exec.signal,
      })
      manager.recordAction(tab, 'type', `输入文本${target?.label ? `「${target.label}」` : ''}`, a.text.slice(0, 32))
      return {
        typed: true,
        length: a.text.length,
        submitted: Boolean(a.submit),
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
      const a = (args ?? {}) as { ref?: string; x?: number; y?: number; tabId?: string }
      const sessionId = resolveSessionId(exec)
      tracker?.registerAgentFromExec(sessionId, exec.agent)
      const tab = await manager.ensureActiveTab(sessionId, a.tabId, exec.signal)
      await manager.waitIfPaused(tab, exec.signal)
      manager.setActiveTab(sessionId, tab.tabId)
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
    description: 'Scroll the page up, down, left, or right using the virtual mouse wheel.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        direction: { type: 'string', enum: ['down', 'up', 'left', 'right'], description: 'Scroll direction (default down).' },
        amount: { type: 'number', description: 'Scroll distance in pixels (default 480).' },
        x: { type: 'number' },
        y: { type: 'number' },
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
        },
        required: ['scrollX', 'scrollY', 'maxScrollY'],
      },
      render: (_args, val) => {
        const v = val as { scrollX: number; scrollY: number; maxScrollY: number }
        return [{ type: 'text', text: `Scrolled to (${v.scrollX}, ${v.scrollY}) / maxY=${v.maxScrollY}.` }]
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
        x?: number
        y?: number
        tabId?: string
      }
      const sessionId = resolveSessionId(exec)
      tracker?.registerAgentFromExec(sessionId, exec.agent)
      const tab = await manager.ensureActiveTab(sessionId, a.tabId, exec.signal)
      await manager.waitIfPaused(tab, exec.signal)
      manager.setActiveTab(sessionId, tab.tabId)
      const res = await aiScroll(manager, tab, {
        direction: a.direction ?? 'down',
        amount: a.amount,
        x: a.x,
        y: a.y,
        signal: exec.signal,
      })
      manager.recordAction(tab, 'scroll', `向${a.direction === 'up' ? '上' : a.direction === 'left' ? '左' : a.direction === 'right' ? '右' : '下'}滚动`)
      return res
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
        properties: { pressed: { type: 'string' } },
        required: ['pressed'],
      },
      render: (_args, val) => [{ type: 'text', text: `Pressed key ${(val as { pressed: string }).pressed}.` }],
    },
    presentCall: (args) => ({ card: 'generic', title: `按键 ${(args as { key?: string })?.key ?? ''}`, kind: 'other' }),
    async execute(args, exec) {
      const a = args as { key: string; tabId?: string }
      const sessionId = resolveSessionId(exec)
      tracker?.registerAgentFromExec(sessionId, exec.agent)
      const tab = await manager.ensureActiveTab(sessionId, a.tabId, exec.signal)
      await manager.waitIfPaused(tab, exec.signal)
      manager.setActiveTab(sessionId, tab.tabId)
      await aiPress(manager, tab, { key: a.key, signal: exec.signal })
      manager.recordAction(tab, 'press', `按键 ${a.key}`)
      return { pressed: a.key }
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
      const sessionId = resolveSessionId(exec)
      if (a.action === 'new') {
        const id = a.tabId || `pilot-${Date.now().toString(36)}`
        const tab = await manager.ensureTab(sessionId, id, undefined, exec.signal)
        manager.setActiveTab(sessionId, id)
        if (a.url) {
          manager.revealTabOnce(sessionId, id, a.url)
          await manager.navigate(tab, a.url, exec.signal)
        }
      } else if (a.action === 'switch') {
        if (!a.tabId) throw new Error('switch 操作必须提供 tabId')
        const switched = manager.setActiveTab(sessionId, a.tabId)
        if (!switched) throw new Error(`未找到标签页 "${a.tabId}"`)
      } else if (a.action === 'close') {
        const target = a.tabId || manager.getActiveTab(sessionId)?.tabId
        if (target) await manager.closeTab(sessionId, target)
      }
      return { tabs: manager.listTabs(sessionId) }
    },
  }

  const waitTool: ToolDefinitionLike = {
    name: 'pilot_browser_wait',
    description: 'Wait for a CSS selector, visible text, URL substring, or fixed milliseconds.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        selector: { type: 'string' },
        text: { type: 'string' },
        urlContains: { type: 'string' },
        ms: { type: 'number' },
        timeoutMs: { type: 'number', description: 'Timeout in ms (default 10000).' },
        tabId: { type: 'string' },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: { satisfied: { type: 'boolean' }, url: { type: 'string' } },
        required: ['satisfied', 'url'],
      },
      render: (_args, val) => [{ type: 'text', text: `Wait satisfied. URL: ${(val as { url: string }).url}` }],
    },
    presentCall: () => ({ card: 'generic', title: '等待页面条件就绪', kind: 'other' }),
    async execute(args, exec) {
      const a = (args ?? {}) as {
        selector?: string
        text?: string
        urlContains?: string
        ms?: number
        timeoutMs?: number
        tabId?: string
      }
      const sessionId = resolveSessionId(exec)
      const tab = await manager.ensureActiveTab(sessionId, a.tabId, exec.signal)
      manager.setActiveTab(sessionId, tab.tabId)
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
        await raceWithSignal(tab.screencast.captureSnapshotFrame(), exec.signal)
        manager.setHud(tab, 'idle', 'AI 操控就绪', 'ai')
        return { satisfied: true, url: tab.page.url() }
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
      const sessionId = resolveSessionId(exec)
      const tab = await manager.ensureActiveTab(sessionId, a.tabId, exec.signal)
      manager.setActiveTab(sessionId, tab.tabId)
      const value = await raceWithSignal(
        tab.page.evaluate((expr) => {
          // eslint-disable-next-line no-eval
          return (0, eval)(expr)
        }, a.expression),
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
      const sessionId = resolveSessionId(exec)
      tracker?.registerAgentFromExec(sessionId, exec.agent)
      const tab = await manager.ensureActiveTab(sessionId, a.tabId)
      manager.setActiveTab(sessionId, tab.tabId)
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

  return [
    openTool,
    snapshotTool,
    clickTool,
    typeTool,
    hoverTool,
    scrollTool,
    pressTool,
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
): () => void {
  const disposers = createPilotBrowserTools(manager, tracker).map((def) => toolsRegistry.register(def))
  return () => {
    for (const dispose of disposers.reverse()) {
      try {
        dispose()
      } catch {
        // ignore
      }
    }
  }
}
