/** Two-tab Bookmarks & History popover panel in the sidebar toolbar. */

import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { BookmarkEntry, HistoryEntry } from '../../shared/protocol.ts'

export interface BookmarksHistoryPopoverProps {
  readonly bookmarks: readonly BookmarkEntry[]
  readonly history: readonly HistoryEntry[]
  readonly onNavigate: (url: string) => void
  readonly onOpenNewTab: (url: string) => void
  readonly onRemoveBookmark: (id: string) => void
  readonly onRemoveHistory: (id?: string) => void
  readonly onClose: () => void
}

function shortHost(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname || rawUrl
  } catch {
    return rawUrl
  }
}

export function BookmarksHistoryPopover({
  bookmarks,
  history,
  onNavigate,
  onOpenNewTab,
  onRemoveBookmark,
  onRemoveHistory,
  onClose,
}: BookmarksHistoryPopoverProps): ReactNode {
  const [tab, setTab] = useState<'bookmarks' | 'history'>('bookmarks')
  const [query, setQuery] = useState('')
  const rootRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    const onDocDown = (ev: MouseEvent): void => {
      const target = ev.target as Node | null
      if (rootRef.current && target && !rootRef.current.contains(target)) {
        onClose()
      }
    }
    const onKey = (ev: KeyboardEvent): void => {
      if (ev.key === 'Escape') onClose()
    }
    document.addEventListener('mousedown', onDocDown)
    window.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDocDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [onClose])

  const q = query.trim().toLowerCase()
  const filteredBookmarks = q
    ? bookmarks.filter((b) => b.title.toLowerCase().includes(q) || b.url.toLowerCase().includes(q))
    : bookmarks
  const filteredHistory = q
    ? history.filter((h) => h.title.toLowerCase().includes(q) || h.url.toLowerCase().includes(q))
    : history

  return (
    <div ref={rootRef} className="dpb-bh-popover" role="dialog" aria-label="书签与历史记录">
      <div className="dpb-bh-tabs">
        <button
          type="button"
          className="dpb-bh-tab"
          data-active={tab === 'bookmarks' ? 'true' : 'false'}
          onClick={() => setTab('bookmarks')}
        >
          书签 ({bookmarks.length})
        </button>
        <button
          type="button"
          className="dpb-bh-tab"
          data-active={tab === 'history' ? 'true' : 'false'}
          onClick={() => setTab('history')}
        >
          历史 ({history.length})
        </button>
        {tab === 'history' && history.length > 0 && (
          <button
            type="button"
            className="dpb-bh-clear"
            onClick={() => onRemoveHistory(undefined)}
          >
            清空
          </button>
        )}
      </div>

      <div className="dpb-tab-menu-search-wrap">
        <input
          className="dpb-tab-menu-search"
          placeholder={tab === 'bookmarks' ? '搜索书签…' : '搜索历史记录…'}
          value={query}
          onChange={(e) => {
            const val = e.currentTarget.value
            setQuery(val)
          }}
        />
      </div>

      <div className="dpb-bh-list">
        {tab === 'bookmarks' ? (
          filteredBookmarks.length === 0 ? (
            <div className="dpb-tab-menu-empty">暂无书签，点击地址栏右侧 ☆ 添加</div>
          ) : (
            filteredBookmarks.map((b) => (
              <div
                key={b.id}
                className="dpb-bh-row"
                onClick={() => {
                  onNavigate(b.url)
                  onClose()
                }}
              >
                <div className="dpb-tab-menu-meta">
                  <span className="dpb-tab-menu-title">{b.title || b.url}</span>
                  <span className="dpb-tab-menu-url">{shortHost(b.url)}</span>
                </div>
                <button
                  type="button"
                  className="dpb-tab-close"
                  title="在新标签页打开"
                  onClick={(e) => {
                    e.stopPropagation()
                    onOpenNewTab(b.url)
                    onClose()
                  }}
                >
                  ↗
                </button>
                <button
                  type="button"
                  className="dpb-tab-close"
                  title="删除书签"
                  onClick={(e) => {
                    e.stopPropagation()
                    onRemoveBookmark(b.id)
                  }}
                >
                  ×
                </button>
              </div>
            ))
          )
        ) : filteredHistory.length === 0 ? (
          <div className="dpb-tab-menu-empty">暂无浏览历史</div>
        ) : (
          filteredHistory.map((h) => (
            <div
              key={h.id}
              className="dpb-bh-row"
              onClick={() => {
                onNavigate(h.url)
                onClose()
              }}
            >
              <div className="dpb-tab-menu-meta">
                <span className="dpb-tab-menu-title">{h.title || h.url}</span>
                <span className="dpb-tab-menu-url">{shortHost(h.url)}</span>
              </div>
              <button
                type="button"
                className="dpb-tab-close"
                title="删除此条记录"
                onClick={(e) => {
                  e.stopPropagation()
                  onRemoveHistory(h.id)
                }}
              >
                ×
              </button>
            </div>
          ))
        )}
      </div>
    </div>
  )
}
