/** DSH Client Plugin entry for dsh-pilot-browser. */

import { PilotBrowserBody, type PilotBrowserBodyProps } from './components/PilotBrowserBody.tsx'
import { PilotBrowserTitle, type PilotBrowserTitleProps } from './components/PilotBrowserTitle.tsx'
import { PLUGIN_ID, TAB_KIND, WS_PATH, type HostMessage } from '../shared/protocol.ts'

export const name = PLUGIN_ID
export const inject = ['slots', 'sidebarRight', 'sidebarRightTabs']

export interface ClientContextLike {
  slots: {
    inject(slotName: string, factory: () => () => void): () => void
    register(options: Record<string, unknown>, component: unknown): () => void
  }
  sidebarRight?: {
    openTab?(kind: string, options?: { params?: { url?: string } }): void
  }
  sidebarRightTabs: {
    register(definition: Record<string, unknown>): () => void
  }
  effect(fn: () => (() => void) | void, label?: string): () => void
}

export function apply(ctx: ClientContextLike): void {
  ctx.effect(() => {
    const disposeTabType = ctx.sidebarRightTabs.register({
      id: PLUGIN_ID,
      kind: TAB_KIND,
      multiple: true,
      priority: 'extension',
      title: () => 'Pilot Browser',
      guide: [
        {
          id: 'new',
          order: 25,
          title: () => 'Pilot Browser',
          description: () => '打开真实 Chromium 侧边浏览器，无视跨域限制并支持后续 AI 协同操控',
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

    // Optional auto-reveal listener when running in live browser with sidebarRight.openTab
    let disposeReveal: (() => void) | undefined
    if (typeof WebSocket !== 'undefined' && typeof window !== 'undefined' && ctx.sidebarRight?.openTab) {
      let ws: WebSocket | null = null
      let closed = false
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
      try {
        ws = new WebSocket(`${proto}//${window.location.host}${WS_PATH}`)
        ws.onmessage = (ev) => {
          if (closed || typeof ev.data !== 'string') return
          try {
            const msg = JSON.parse(ev.data) as HostMessage
            if (msg.type === 'reveal_tab') {
              ctx.sidebarRight?.openTab?.(TAB_KIND, { params: { url: msg.url } })
            }
          } catch {
            // ignore
          }
        }
      } catch {
        // ignore in restricted environments
      }
      disposeReveal = () => {
        closed = true
        try {
          ws?.close()
        } catch {
          // ignore
        }
      }
    }

    return () => {
      disposeReveal?.()
      disposeTitle()
      disposeBody()
      disposeTabType()
    }
  }, 'dsh-pilot-browser: client')
}

export default { name, inject, apply }
