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
    openTab?(kind: string, options?: { params?: { url?: string } }): void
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

    // Optional auto-reveal listener when running in live browser with sidebarRight.openTab
    let disposeReveal: (() => void) | undefined
    if (typeof WebSocket !== 'undefined' && typeof window !== 'undefined' && ctx.sidebarRight?.openTab) {
      let ws: WebSocket | null = null
      let closed = false
      try {
        ws = new WebSocket(resolveWsUrl(WS_PATH))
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
      disposeSettingsIcon()
      disposeSettings()
      disposeTitle()
      disposeBody()
      disposeTabType()
    }
  }, 'dsh-pilot-browser: client')
}

export default { name, inject, apply }
