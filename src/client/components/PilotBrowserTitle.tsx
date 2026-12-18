/** Live tab title component for DSH right sidebar tab strip. */

import { useSyncExternalStore, type ReactNode } from 'react'
import { getTabSnapshot, subscribeTabStore } from '../tab-store.ts'

export interface PilotBrowserTitleProps {
  readonly useTabInfo: () => {
    readonly tab: {
      readonly id: string
      readonly title: string
    }
  }
}

export function PilotBrowserTitle({ useTabInfo }: PilotBrowserTitleProps): ReactNode {
  const { tab } = useTabInfo()
  const snap = useSyncExternalStore(subscribeTabStore, () => getTabSnapshot(tab.id))
  const label = snap.navState.title || tab.title || 'Pilot Browser'

  return (
    <span className="dpb-title-wrap">
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden>
        <circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="1.3" />
        <ellipse cx="8" cy="8" rx="2.7" ry="6" stroke="currentColor" strokeWidth="1.1" />
        <path d="M2.3 8h11.4" stroke="currentColor" strokeWidth="1.1" />
      </svg>
      <span className="dpb-title-text">{label}</span>
    </span>
  )
}
