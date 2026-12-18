/** Native SVG icon for Pilot Browser (used in sidebar guide, tab title, and Settings). */

import type { ReactNode } from 'react'

export interface PilotBrowserIconProps {
  readonly size?: number
  readonly className?: string
}

export function PilotBrowserIcon({ size = 16, className }: PilotBrowserIconProps): ReactNode {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="1.35" />
      <path
        d="M10.8 5.2L9.2 9.2L5.2 10.8L6.8 6.8L10.8 5.2Z"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinejoin="round"
      />
      <circle cx="8" cy="8" r="0.8" fill="currentColor" />
    </svg>
  )
}
