/** DSH Client Plugin entry for dsh-pilot-browser. */

import { PilotBrowserBody, type PilotBrowserBodyProps } from './components/PilotBrowserBody.tsx'
import { PilotBrowserIcon } from './components/PilotBrowserIcon.tsx'
import { PilotBrowserSettingsSection } from './components/PilotBrowserSettingsSection.tsx'
import { PilotBrowserTitle, type PilotBrowserTitleProps } from './components/PilotBrowserTitle.tsx'
import { resolveWsUrl } from './transport-url.ts'
import { PLUGIN_ID, TAB_KIND, WS_PATH, type HostMessage } from '../shared/protocol.ts'

export const name = PLUGIN_ID
export const inject = ['slots', 'sidebarRight', 'sidebarRightTabs']

export interface ClientContextLike {
  slots: {
    inject(slotName: string, factory: () => () => void): () => void
    register(options: Record<string, unknown>, component: unknown): () => void
  }
  sidebarRight?: {
    openTab?(
      kind: string,
      options?: {
        readonly params?: Record<string, unknown>
        readonly revealIfOpened?: boolean
        readonly preferNewPane?: boolean
      },
    ): void
    focus?(tabId: string): void
    isExpanded?(): boolean
    toggleExpanded?(): void
    openTabs?: {
      getSnapshot(): readonly { readonly sessionId: string; readonly tabId: string; readonly kind: string }[]
    }
    mounted?: {
      getSnapshot(): string | undefined
      subscribe?(listener: () => void): () => void
    }
  }
  sidebarRightTabs: {
    register(definition: Record<string, unknown>): () => void
  }
  effect(fn: () => (() => void) | void, label?: string): () => void
}

function PilotBrowserSettingsIcon({ size = 16 }: { readonly size?: number }) {
  return <PilotBrowserIcon size={size} />
}

export function apply(ctx: ClientContextLike): void {
  ctx.effect(() => {
    const disposeTabType = ctx.sidebarRightTabs.register({
      id: PLUGIN_ID,
      kind: TAB_KIND,
      multiple: true,
      keepMounted: true,
      priority: 'extension',
      title: () => 'Pilot Browser',
      guide: [
        {
          id: 'new',
          order: 25,
          title: () => 'Pilot Browser',
          description: () => 'AI 交互式侧边浏览器',
          icon: PilotBrowserIcon,
        },
      ],
    })

    const disposeBody = ctx.slots.inject('sidebar.right.pane.tab', () =>
      ctx.slots.register(
        {
          name: 'sidebar.right.pane.tab',
          key: PLUGIN_ID,
          inject: (sessionId: string): Pick<PilotBrowserBodyProps, 'sessionId'> => ({ sessionId }),
        },
        PilotBrowserBody as unknown as (props: PilotBrowserBodyProps) => unknown,
      ),
    )

    const disposeTitle = ctx.slots.inject('sidebar.right.pane.tab.title', () =>
      ctx.slots.register(
        {
          name: 'sidebar.right.pane.tab.title',
          key: PLUGIN_ID,
        },
        PilotBrowserTitle as unknown as (props: PilotBrowserTitleProps) => unknown,
      ),
    )

    // Register dedicated section in DSH Settings panel (and its navigation icon)
    const disposeSettings = ctx.slots.inject('settings.section', () =>
      ctx.slots.register(
        {
          name: 'settings.section',
          id: 'pilot-browser',
          order: 45,
          label: () => 'Pilot Browser',
        },
        PilotBrowserSettingsSection as unknown as () => unknown,
      ),
    )

    const disposeSettingsIcon = ctx.slots.inject('settings.section.icon', () =>
      ctx.slots.register(
        {
          name: 'settings.section.icon',
          id: 'pilot-browser',
          order: 0,
        },
        PilotBrowserSettingsIcon as unknown as (props: { readonly size?: number }) => unknown,
      ),
    )

    // Auto-reveal right sidebar once per conversation on first AI browser page open
    let disposeReveal: (() => void) | undefined
    if (typeof WebSocket !== 'undefined' && ctx.sidebarRight?.openTab) {
      let ws: WebSocket | null = null
      let closed = false
      let reconnectTimer: ReturnType<typeof setTimeout> | null = null
      let backoffMs = 1000
      const lastRevealedSeqBySession = new Map<string, number>()
      const pendingReveals = new Map<string, Extract<HostMessage, { type: 'reveal_tab' }>>()

      const tryReveal = (msg: Extract<HostMessage, { type: 'reveal_tab' }>): void => {
        const seq = typeof msg.revealSeq === 'number' ? msg.revealSeq : 0
        if (closed || lastRevealedSeqBySession.get(msg.sessionId) === seq) return
        const mounted = ctx.sidebarRight?.mounted?.getSnapshot?.()
        if (
          typeof mounted === 'string' &&
          mounted.length > 0 &&
          msg.sessionId !== 'default' &&
          mounted !== msg.sessionId
        ) {
          pendingReveals.set(msg.sessionId, msg)
          return
        }

        lastRevealedSeqBySession.set(msg.sessionId, seq)
        pendingReveals.delete(msg.sessionId)

        const existing = ctx.sidebarRight?.openTabs?.getSnapshot?.().find(
          (t) => t.sessionId === msg.sessionId && t.kind === TAB_KIND,
        )
        if (existing) {
          ctx.sidebarRight?.focus?.(existing.tabId)
          if (typeof ctx.sidebarRight?.isExpanded === 'function' && !ctx.sidebarRight.isExpanded()) {
            ctx.sidebarRight.toggleExpanded?.()
          }
          return
        }

        ctx.sidebarRight?.openTab?.(TAB_KIND, {
          params: {
            tabId: msg.tabId,
            ...(msg.url ? { url: msg.url } : {}),
          },
          revealIfOpened: true,
        })
      }

      const unsubMounted = ctx.sidebarRight?.mounted?.subscribe?.(() => {
        const current = ctx.sidebarRight?.mounted?.getSnapshot?.()
        if (!current) return
        const queued = pendingReveals.get(current)
        if (queued) tryReveal(queued)
      })

      const connectReveal = (): void => {
        if (closed) return
        try {
          const socket = new WebSocket(resolveWsUrl(WS_PATH))
          ws = socket
          socket.onopen = () => {
            if (closed || ws !== socket) return
            backoffMs = 1000
            socket.send(JSON.stringify({ type: 'subscribe_reveal' }))
          }
          socket.onmessage = (ev) => {
            if (closed || typeof ev.data !== 'string') return
            try {
              const msg = JSON.parse(ev.data) as HostMessage
              if (msg.type === 'reveal_tab') {
                tryReveal(msg)
              }
            } catch {
              // ignore
            }
          }
          socket.onclose = () => {
            if (ws === socket) ws = null
            if (closed || reconnectTimer !== null) return
            const delay = backoffMs
            backoffMs = Math.min(8000, Math.round(backoffMs * 1.6))
            reconnectTimer = setTimeout(() => {
              reconnectTimer = null
              connectReveal()
            }, delay)
          }
          socket.onerror = () => {
            // onclose handles reconnect
          }
        } catch {
          // ignore in restricted environments
        }
      }

      connectReveal()

      disposeReveal = () => {
        closed = true
        unsubMounted?.()
        if (reconnectTimer !== null) {
          clearTimeout(reconnectTimer)
          reconnectTimer = null
        }
        try {
          ws?.close()
        } catch {
          // ignore
        }
        ws = null
      }
    }

    return () => {
      disposeReveal?.()
      disposeSettingsIcon()
      disposeSettings()
      disposeTitle()
      disposeBody()
      disposeTabType()
    }
  }, 'dsh-pilot-browser: client')
}

export default { name, inject, apply }
