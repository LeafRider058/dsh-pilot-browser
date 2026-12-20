/** Pure tab search filter helper shared by TabStrip UI and unit tests. */

import type { TabSummary } from '../shared/protocol.ts'

export function filterTabsByQuery(
  tabs: readonly TabSummary[],
  query: string,
): readonly TabSummary[] {
  const q = query.trim().toLowerCase()
  if (!q) return tabs
  return tabs.filter(
    (t) =>
      (t.title || '').toLowerCase().includes(q) ||
      (t.url || '').toLowerCase().includes(q),
  )
}
