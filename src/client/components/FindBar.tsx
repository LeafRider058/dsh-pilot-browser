/** Floating Chrome-style find-in-page bar (Ctrl+F). */

import { useEffect, useRef, type ReactNode } from 'react'

export interface FindBarProps {
  readonly query: string
  readonly activeIndex: number
  readonly total: number
  readonly onQueryChange: (query: string) => void
  readonly onNext: () => void
  readonly onPrev: () => void
  readonly onClose: () => void
}

export function FindBar({
  query,
  activeIndex,
  total,
  onQueryChange,
  onNext,
  onPrev,
  onClose,
}: FindBarProps): ReactNode {
  const inputRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    inputRef.current?.focus()
    inputRef.current?.select()
  }, [])

  return (
    <div className="dpb-findbar" role="search" aria-label="页内查找">
      <input
        ref={inputRef}
        className="dpb-find-input"
        placeholder="查找页面内容…"
        value={query}
        onChange={(e) => {
          const val = e.currentTarget.value
          onQueryChange(val)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault()
            onClose()
          } else if (e.key === 'Enter') {
            e.preventDefault()
            if (e.shiftKey) onPrev()
            else onNext()
          }
        }}
      />
      <span className="dpb-find-count">
        {query.trim() ? `${total > 0 ? activeIndex : 0}/${total}` : ''}
      </span>
      <button type="button" className="dpb-find-btn" title="上一个 (Shift+Enter)" aria-label="上一个" disabled={total === 0} onClick={onPrev}>
        ↑
      </button>
      <button type="button" className="dpb-find-btn" title="下一个 (Enter)" aria-label="下一个" disabled={total === 0} onClick={onNext}>
        ↓
      </button>
      <button type="button" className="dpb-find-btn" title="关闭 (Esc)" aria-label="关闭查找" onClick={onClose}>
        ×
      </button>
    </div>
  )
}
