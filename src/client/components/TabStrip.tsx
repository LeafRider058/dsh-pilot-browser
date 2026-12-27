/** Modern browser tab strip: elastic shrinking, overflow scroll buttons, wheel scroll, and tab search dropdown. */

import { useCallback, useEffect, useRef, useState, type ReactNode, type WheelEvent } from 'react'
import type { TabSummary } from '../../shared/protocol.ts'
import { filterTabsByQuery } from '../tab-filter.ts'

export interface TabStripProps {
  readonly tabs: readonly TabSummary[]
  readonly activeTabId: string | null
  readonly onSwitchTab: (tabId: string) => void
  readonly onCloseTab: (tabId: string) => void
  readonly onNewTab: () => void
}

function shortHost(rawUrl: string): string {
  if (!rawUrl) return ''
  try {
    return new URL(rawUrl).hostname || rawUrl
  } catch {
    return rawUrl
  }
}

export function TabStrip({
  tabs,
  activeTabId,
  onSwitchTab,
  onCloseTab,
  onNewTab,
}: TabStripProps): ReactNode {
  const rootRef = useRef<HTMLDivElement | null>(null)
  const listRef = useRef<HTMLDivElement | null>(null)
  const searchInputRef = useRef<HTMLInputElement | null>(null)

  const [overflow, setOverflow] = useState<{ canLeft: boolean; canRight: boolean }>({
    canLeft: false,
    canRight: false,
  })
  const [menuOpen, setMenuOpen] = useState(false)
  const [query, setQuery] = useState('')

  const measureOverflow = useCallback((): void => {
    const el = listRef.current
    if (!el) return
    const canLeft = el.scrollLeft > 2
    const canRight = el.scrollLeft + el.clientWidth < el.scrollWidth - 2
    setOverflow((prev) =>
      prev.canLeft === canLeft && prev.canRight === canRight ? prev : { canLeft, canRight },
    )
  }, [])

  useEffect(() => {
    measureOverflow()
    const el = listRef.current
    if (!el) return
    const onScroll = (): void => measureOverflow()
    el.addEventListener('scroll', onScroll, { passive: true })
    let ro: ResizeObserver | null = null
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => measureOverflow())
      ro.observe(el)
    }
    return () => {
      el.removeEventListener('scroll', onScroll)
      ro?.disconnect()
    }
  }, [measureOverflow, tabs.length])

  // Auto-reveal active tab when switching or when AI opens a new tab
  useEffect(() => {
    const list = listRef.current
    if (!list || !activeTabId) return
    const safeId =
      typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
        ? CSS.escape(activeTabId)
        : activeTabId.replace(/["\\]/g, '\\$&')
    const activeEl = list.querySelector<HTMLElement>(`[data-tab-id="${safeId}"]`)
    if (activeEl && typeof activeEl.scrollIntoView === 'function') {
      activeEl.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' })
    }
    measureOverflow()
  }, [activeTabId, tabs.length, measureOverflow])

  // Close overview dropdown on outside click or Escape
  useEffect(() => {
    if (!menuOpen) return
    requestAnimationFrame(() => searchInputRef.current?.focus())
    const onDocDown = (ev: MouseEvent): void => {
      const target = ev.target as Node | null
      if (rootRef.current && target && !rootRef.current.contains(target)) {
        setMenuOpen(false)
      }
    }
    const onKey = (ev: KeyboardEvent): void => {
      if (ev.key === 'Escape') {
        setMenuOpen(false)
      }
    }
    document.addEventListener('mousedown', onDocDown)
    window.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDocDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [menuOpen])

  const handleWheel = (e: WheelEvent<HTMLDivElement>): void => {
    const el = listRef.current
    if (!el || el.scrollWidth <= el.clientWidth + 2) return
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
      e.preventDefault()
      el.scrollLeft += e.deltaY
    }
  }

  const scrollListBy = (delta: number): void => {
    const el = listRef.current
    if (!el) return
    if (typeof el.scrollBy === 'function') {
      el.scrollBy({ left: delta, behavior: 'smooth' })
    } else {
      el.scrollLeft += delta
    }
  }

  const isCompact = tabs.length >= 5
  const showScrollBtns = overflow.canLeft || overflow.canRight
  const filteredTabs = filterTabsByQuery(tabs, query)

  return (
    <div
      ref={rootRef}
      className="dpb-tabstrip"
      data-compact={isCompact ? 'true' : 'false'}
      role="tablist"
      aria-label="会话浏览器标签页"
    >
      {showScrollBtns && (
        <button
          type="button"
          className="dpb-tab-scroll-btn"
          title="向左滚动标签页"
          aria-label="向左滚动标签页"
          disabled={!overflow.canLeft}
          onClick={() => scrollListBy(-160)}
        >
          ‹
        </button>
      )}

      <div
        ref={listRef}
        className="dpb-tabstrip-list"
        data-fade-left={overflow.canLeft ? 'true' : 'false'}
        data-fade-right={overflow.canRight ? 'true' : 'false'}
        onWheel={handleWheel}
      >
        {tabs.map((t) => {
          const isActive = t.tabId === activeTabId || t.active
          return (
            <div
              key={t.tabId}
              data-tab-id={t.tabId}
              role="tab"
              aria-selected={isActive}
              className="dpb-tab-item"
              data-active={isActive ? 'true' : 'false'}
              data-sleeping={t.sleeping ? 'true' : 'false'}
              title={
                (t.url ? `${t.title || '新标签页'}\n${t.url}` : t.title || '新标签页') +
                (t.sleeping ? '\n（已休眠，点击恢复）' : '')
              }
              onClick={() => {
                if (!isActive) onSwitchTab(t.tabId)
              }}
              onMouseDown={(e) => {
                if (e.button === 1) {
                  e.preventDefault()
                  onCloseTab(t.tabId)
                }
              }}
            >
              <span
                className="dpb-tab-dot"
                data-state={t.aiBusy ? 'ai' : t.loading ? 'loading' : 'idle'}
              />
              <span className="dpb-tab-title">{t.title || '新标签页'}</span>
              <button
                type="button"
                className="dpb-tab-close"
                aria-label={`关闭 ${t.title || '标签页'}`}
                onClick={(e) => {
                  e.stopPropagation()
                  onCloseTab(t.tabId)
                }}
              >
                ×
              </button>
            </div>
          )
        })}
      </div>

      {showScrollBtns && (
        <button
          type="button"
          className="dpb-tab-scroll-btn"
          title="向右滚动标签页"
          aria-label="向右滚动标签页"
          disabled={!overflow.canRight}
          onClick={() => scrollListBy(160)}
        >
          ›
        </button>
      )}

      {tabs.length > 1 && (
        <button
          type="button"
          className="dpb-tab-overview-btn"
          data-active={menuOpen ? 'true' : 'false'}
          title="搜索或切换所有标签页"
          aria-label={`查看全部 ${tabs.length} 个标签页`}
          aria-expanded={menuOpen}
          onClick={() => {
            setQuery('')
            setMenuOpen((v) => !v)
          }}
        >
          <span className="dpb-tab-count">{tabs.length}</span>
          <svg width="10" height="10" viewBox="0 0 12 12" fill="none" aria-hidden="true">
            <path d="M2.5 4.5L6 8L9.5 4.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      )}

      <button
        type="button"
        className="dpb-tab-add"
        title="新建标签页"
        aria-label="新建标签页"
        onClick={onNewTab}
      >
        +
      </button>

      {menuOpen && (
        <div className="dpb-tab-menu" role="dialog" aria-label="全部标签页">
          <div className="dpb-tab-menu-search-wrap">
            <input
              ref={searchInputRef}
              className="dpb-tab-menu-search"
              placeholder="搜索标签页标题或网址…"
              value={query}
              onChange={(e) => {
                const val = e.currentTarget.value
                setQuery(val)
              }}
            />
          </div>
          <div className="dpb-tab-menu-list">
            {filteredTabs.length === 0 ? (
              <div className="dpb-tab-menu-empty">未找到匹配的标签页</div>
            ) : (
              filteredTabs.map((t) => {
                const isActive = t.tabId === activeTabId || t.active
                return (
                  <div
                    key={t.tabId}
                    className="dpb-tab-menu-item"
                    data-active={isActive ? 'true' : 'false'}
                    data-sleeping={t.sleeping ? 'true' : 'false'}
                    onClick={() => {
                      if (!isActive) onSwitchTab(t.tabId)
                      setMenuOpen(false)
                    }}
                  >
                    <span
                      className="dpb-tab-dot"
                      data-state={t.aiBusy ? 'ai' : t.loading ? 'loading' : 'idle'}
                    />
                    <div className="dpb-tab-menu-meta">
                      <span className="dpb-tab-menu-title">{t.title || '新标签页'}</span>
                      {t.url && <span className="dpb-tab-menu-url">{shortHost(t.url)}</span>}
                    </div>
                    <button
                      type="button"
                      className="dpb-tab-close"
                      aria-label={`关闭 ${t.title || '标签页'}`}
                      onClick={(e) => {
                        e.stopPropagation()
                        onCloseTab(t.tabId)
                      }}
                    >
                      ×
                    </button>
                  </div>
                )
              })
            )}
          </div>
          <div className="dpb-tab-menu-footer">
            <button
              type="button"
              className="dpb-tab-menu-action"
              onClick={() => {
                setMenuOpen(false)
                onNewTab()
              }}
            >
              + 新建标签页
            </button>
            {tabs.length > 1 && (
              <button
                type="button"
                className="dpb-tab-menu-action"
                onClick={() => {
                  const targetActive = activeTabId ?? tabs.find((x) => x.active)?.tabId
                  for (const t of tabs) {
                    if (t.tabId !== targetActive) onCloseTab(t.tabId)
                  }
                  setMenuOpen(false)
                }}
              >
                关闭其他
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
