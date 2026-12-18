/** Live tab title component for DSH right sidebar tab strip. */

import { useSyncExternalStore, type ReactNode } from 'react'
import { getTabSnapshot, subscribeTabStore } from '../tab-store.ts'
import { PilotBrowserIcon } from './PilotBrowserIcon.tsx'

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
      <PilotBrowserIcon size={14} />
      <span className="dpb-title-text">{label}</span>
    </span>
  )
}
