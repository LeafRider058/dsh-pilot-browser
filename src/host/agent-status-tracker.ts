/** Subscribes to DSH Cordis agent lifecycle events and drives Antigravity-style HUD & handback. */

import type { BrowserSessionManager, ManagedTab } from './browser-session-manager.ts'

export interface AgentLike {
  readonly id?: string
  readonly sessionId?: string
  readonly parentSessionId?: string
  readonly parentId?: string
  readonly rootSessionId?: string
  readonly parent?: { readonly id?: string; readonly sessionId?: string }
  readonly session?: { readonly id?: string; readonly parentId?: string }
  followup?(message: unknown): void
}

export interface AgentEventBusLike {
  on?(event: string, listener: (...args: any[]) => void, options?: { global?: boolean }): () => void
}

const STREAM_THROTTLE_MS = 180
const MAX_DETAIL_CHARS = 72

function resolveAgentSessionId(agent: AgentLike | undefined): string | undefined {
  return agent?.sessionId || agent?.id || agent?.session?.id
}

function resolveParentSessionId(agent: AgentLike | undefined): string | undefined {
  return (
    agent?.parentSessionId ||
    agent?.parentId ||
    agent?.rootSessionId ||
    agent?.parent?.sessionId ||
    agent?.parent?.id ||
    agent?.session?.parentId
  )
}

function cleanSnippet(raw: string): string {
  const collapsed = raw.replace(/\s+/g, ' ').trim()
  if (collapsed.length <= MAX_DETAIL_CHARS) return collapsed
  return `…${collapsed.slice(-(MAX_DETAIL_CHARS - 1))}`
}

function extractThinkingText(frame: unknown): { isThinking: boolean; isToolCall: boolean; text: string } {
  if (!frame || typeof frame !== 'object') {
    return { isThinking: false, isToolCall: false, text: '' }
  }
  const f = frame as Record<string, unknown>
  const chunk = (f.chunk && typeof f.chunk === 'object' ? f.chunk : f) as Record<string, unknown>
  const type = typeof chunk.type === 'string' ? chunk.type.toLowerCase() : ''

  const isToolCall = type.includes('tool')
  const isThinking = type.includes('thinking') || type.includes('reasoning') || f.kind === 'start'

  const rawText =
    (typeof chunk.thinking === 'string' && chunk.thinking) ||
    (typeof chunk.reasoning === 'string' && chunk.reasoning) ||
    (typeof chunk.delta === 'string' && chunk.delta) ||
    (typeof chunk.text === 'string' && chunk.text) ||
    ''

  return { isThinking, isToolCall, text: rawText }
}

export class AgentStatusTracker {
  private readonly agents = new Map<string, AgentLike>()
  private readonly parentSessionMap = new Map<string, string>()
  private readonly thinkingBuffer = new Map<string, string>()
  private readonly lastEmitAt = new Map<string, number>()
  private readonly lastStatus = new Map<string, 'idle' | 'running'>()
  private readonly lastClaimedTurn = new Map<string, number>()
  private readonly bumpedOnRunning = new Map<string, boolean>()

  private readonly manager: BrowserSessionManager

  constructor(manager: BrowserSessionManager) {
    this.manager = manager
  }

  private isSubagent(sid: string, agent?: AgentLike): boolean {
    if (resolveParentSessionId(agent)) return true
    return this.resolveRootSessionId(sid) !== sid
  }

  recordParentLink(childSessionId: string, parentSessionId: string): void {
    const child = childSessionId.trim()
    const parent = parentSessionId.trim()
    if (!child || !parent || child === parent) return
    this.parentSessionMap.set(child, parent)
  }

  resolveRootSessionId(sessionId: string): string {
    let cur = sessionId
    const visited = new Set<string>([cur])
    for (let i = 0; i < 12; i += 1) {
      const parent = this.parentSessionMap.get(cur)
      if (!parent || visited.has(parent)) break
      visited.add(parent)
      cur = parent
    }
    return cur
  }

  registerAgentFromExec(sessionId: string, agent: unknown, parentHint?: string): void {
    if (parentHint) {
      this.recordParentLink(sessionId, parentHint)
    }
    if (!agent || typeof agent !== 'object') return
    const a = agent as AgentLike
    if (!this.agents.has(sessionId)) {
      this.agents.set(sessionId, a)
    }
    const parent = resolveParentSessionId(a)
    if (parent) {
      this.recordParentLink(sessionId, parent)
    }
  }

  attach(bus: AgentEventBusLike): () => void {
    if (typeof bus.on !== 'function') return () => {}

    const unsubs: Array<() => void> = []

    const add = (event: string, listener: (...args: any[]) => void): void => {
      const safeListener = (...args: any[]): void => {
        try {
          listener(...args)
        } catch {
          // Never interfere with DSH agent-loop event dispatch or cancellation
        }
      }
      const unsub = bus.on!(event, safeListener, { global: true })
      if (typeof unsub === 'function') unsubs.push(unsub)
    }

    add('agent/created', (payload: { agent?: AgentLike } | undefined) => {
      const sid = resolveAgentSessionId(payload?.agent)
      if (sid && payload?.agent) {
        this.agents.set(sid, payload.agent)
        const parent = resolveParentSessionId(payload.agent)
        if (parent) this.recordParentLink(sid, parent)
      }
    })

    add('agent/disposed', (payload: { agent?: AgentLike } | undefined) => {
      const sid = resolveAgentSessionId(payload?.agent)
      if (!sid) return
      this.agents.delete(sid)
      this.thinkingBuffer.delete(sid)
      this.lastEmitAt.delete(sid)
      this.lastStatus.delete(sid)
      this.lastClaimedTurn.delete(sid)
      this.bumpedOnRunning.delete(sid)
      void this.manager.closeSession(sid)
    })

    add('agent/status', (payload: { agent?: AgentLike; status?: 'idle' | 'running' } | undefined) => {
      const sid = resolveAgentSessionId(payload?.agent)
      if (!sid || !payload?.status) return
      if (payload.agent) {
        this.agents.set(sid, payload.agent)
        const parent = resolveParentSessionId(payload.agent)
        if (parent) this.recordParentLink(sid, parent)
      }

      const prev = this.lastStatus.get(sid)
      this.lastStatus.set(sid, payload.status)

      const tabs = this.manager.getSessionTabs(sid)
      if (payload.status === 'running') {
        if (prev !== 'running' && !this.isSubagent(sid, payload.agent)) {
          this.bumpedOnRunning.set(sid, true)
          this.manager.beginTurnReveal?.(sid)
        }
        this.thinkingBuffer.set(sid, '')
        for (const tab of tabs) {
          if (tab.pausedByUser) continue
          if (
            tab.hud.phase === 'waiting_human' ||
            tab.hud.phase === 'acting' ||
            tab.hud.phase === 'observing' ||
            tab.hud.phase === 'navigating'
          ) {
            continue
          }
          this.manager.setHud(tab, 'thinking', '正在深度思考…', 'ai')
        }
        return
      }

      this.bumpedOnRunning.set(sid, false)
      this.thinkingBuffer.delete(sid)
      for (const tab of tabs) {
        if (tab.pausedByUser || tab.hud.phase === 'waiting_human') continue
        this.manager.emitCursor(tab, { action: 'hide', x: tab.cursorPos.x, y: tab.cursorPos.y })
        this.manager.setHud(tab, 'idle', '就绪 · 自由浏览模式', 'human')
      }
    })

    add('agent/inbox/claimed', (payload: { agent?: AgentLike; message?: unknown; turn?: number } | undefined) => {
      const sid = resolveAgentSessionId(payload?.agent)
      if (!sid) return
      if (payload?.agent) {
        this.agents.set(sid, payload.agent)
        const parent = resolveParentSessionId(payload.agent)
        if (parent) this.recordParentLink(sid, parent)
      }
      if (this.isSubagent(sid, payload?.agent)) return
      if (typeof payload?.turn !== 'number') return
      const prevTurn = this.lastClaimedTurn.get(sid)
      if (payload.turn === prevTurn) {
        // Interjection (steer / next-step inside the same turn): do NOT reset auto-reveal
        return
      }
      this.lastClaimedTurn.set(sid, payload.turn)
      if (this.bumpedOnRunning.get(sid) === true) {
        this.bumpedOnRunning.set(sid, false)
        return
      }
      // Queued followup rolling straight into a new turn while agent remained running
      this.manager.beginTurnReveal?.(sid)
    })

    add('agent/assistant-stream', (payload: { agent?: AgentLike; frame?: unknown } | undefined) => {
      const sid = resolveAgentSessionId(payload?.agent)
      if (!sid) return
      const tabs = this.manager.getSessionTabs(sid)
      if (tabs.length === 0) return

      const { isThinking, isToolCall, text } = extractThinkingText(payload?.frame)
      if (!isThinking && !isToolCall) return

      if (isToolCall) {
        for (const tab of tabs) {
          if (tab.pausedByUser || tab.hud.phase === 'waiting_human' || tab.hud.phase === 'acting') continue
          this.manager.setHud(tab, 'thinking', '正在规划下一步操作…', 'ai')
        }
        return
      }

      if (text) {
        const nextBuf = ((this.thinkingBuffer.get(sid) ?? '') + text).slice(-240)
        this.thinkingBuffer.set(sid, nextBuf)
      }

      const now = Date.now()
      const prevAt = this.lastEmitAt.get(sid) ?? 0
      if (now - prevAt < STREAM_THROTTLE_MS) return
      this.lastEmitAt.set(sid, now)

      const snippet = cleanSnippet(this.thinkingBuffer.get(sid) ?? '')
      for (const tab of tabs) {
        if (tab.pausedByUser || tab.hud.phase === 'waiting_human' || tab.hud.phase === 'acting' || tab.hud.phase === 'observing') {
          continue
        }
        this.manager.setHud(tab, 'thinking', '正在深度思考…', 'ai', snippet || undefined)
      }
    })

    add('agent/error', (payload: { agent?: AgentLike } | undefined) => {
      const sid = resolveAgentSessionId(payload?.agent)
      if (!sid) return
      this.thinkingBuffer.delete(sid)
      for (const tab of this.manager.getSessionTabs(sid)) {
        if (tab.pausedByUser) continue
        this.manager.emitCursor(tab, { action: 'hide', x: tab.cursorPos.x, y: tab.cursorPos.y })
        this.manager.setHud(tab, 'idle', '请求中断 · 已就绪', 'human')
      }
    })

    return () => {
      for (const unsub of unsubs.reverse()) {
        try {
          unsub()
        } catch {
          // ignore
        }
      }
      this.agents.clear()
      this.parentSessionMap.clear()
      this.thinkingBuffer.clear()
      this.lastEmitAt.clear()
      this.lastStatus.clear()
      this.lastClaimedTurn.clear()
      this.bumpedOnRunning.clear()
    }
  }

  handbackToAgent(sessionId: string, tab: ManagedTab, note?: string): boolean {
    const wasWaitingHuman = tab.hud.phase === 'waiting_human'
    const hadBlockedTool = tab.resumeWaiters.size > 0
    this.manager.setPausedByUser(tab, false, note)

    if ((wasWaitingHuman || !hadBlockedTool)) {
      const agent = this.agents.get(sessionId)
      if (agent && typeof agent.followup === 'function') {
        const text = note?.trim()
          ? `用户在侧边浏览器中完成了操作并交回控制权（备注：${note.trim()}），当前页面：${tab.page.url()}。请继续执行任务。`
          : `用户在侧边浏览器中完成了操作并交回控制权，当前页面：${tab.page.url()}。请先观察页面状态并继续执行任务。`
        agent.followup({
          role: 'user',
          content: [{ type: 'text', text }],
        })
        return true
      }
    }
    return false
  }
}
