/** Lightweight custom right-click context menu for the sidebar browser canvas. */

import { useEffect, useRef, type ReactNode } from 'react'
import type { ContextMenuTargetInfo } from '../../shared/protocol.ts'

export interface ContextMenuProps {
  readonly x: number
  readonly y: number
  readonly info: ContextMenuTargetInfo
  readonly canGoBack: boolean
  readonly canGoForward: boolean
  readonly onClose: () => void
  readonly onCopyText: (text: string) => void
  readonly onOpenLinkNewTab: (url: string) => void
  readonly onGoBack: () => void
  readonly onGoForward: () => void
  readonly onReload: () => void
  readonly onPickElement: () => void
  readonly onCaptureToChat: () => void
}

export function ContextMenu({
  x,
  y,
  info,
  canGoBack,
  canGoForward,
  onClose,
  onCopyText,
  onOpenLinkNewTab,
  onGoBack,
  onGoForward,
  onReload,
  onPickElement,
  onCaptureToChat,
}: ContextMenuProps): ReactNode {
  const menuRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    const onDocDown = (ev: MouseEvent): void => {
      const target = ev.target as Node | null
      if (menuRef.current && target && !menuRef.current.contains(target)) {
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

  return (
    <div
      ref={menuRef}
      className="dpb-ctx-menu"
      role="menu"
      style={{ left: `${x}px`, top: `${y}px` }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {info.selectedText && (
        <button
          type="button"
          className="dpb-ctx-item"
          onClick={() => {
            onCopyText(info.selectedText)
            onClose()
          }}
        >
          复制选中文本
        </button>
      )}
      {info.linkUrl && (
        <>
          <button
            type="button"
            className="dpb-ctx-item"
            onClick={() => {
              onOpenLinkNewTab(info.linkUrl!)
              onClose()
            }}
          >
            在新标签页打开链接
          </button>
          <button
            type="button"
            className="dpb-ctx-item"
            onClick={() => {
              onCopyText(info.linkUrl!)
              onClose()
            }}
          >
            复制链接地址
          </button>
        </>
      )}
      {info.imageUrl && (
        <button
          type="button"
          className="dpb-ctx-item"
          onClick={() => {
            onCopyText(info.imageUrl!)
            onClose()
          }}
        >
          复制图片地址
        </button>
      )}
      {(info.selectedText || info.linkUrl || info.imageUrl) && <div className="dpb-ctx-sep" />}
      <button
        type="button"
        className="dpb-ctx-item"
        disabled={!canGoBack}
        onClick={() => {
          onGoBack()
          onClose()
        }}
      >
        后退
      </button>
      <button
        type="button"
        className="dpb-ctx-item"
        disabled={!canGoForward}
        onClick={() => {
          onGoForward()
          onClose()
        }}
      >
        前进
      </button>
      <button
        type="button"
        className="dpb-ctx-item"
        onClick={() => {
          onReload()
          onClose()
        }}
      >
        重新加载
      </button>
      <div className="dpb-ctx-sep" />
      <button
        type="button"
        className="dpb-ctx-item"
        onClick={() => {
          onPickElement()
          onClose()
        }}
      >
        拾取元素发给 AI
      </button>
      <button
        type="button"
        className="dpb-ctx-item"
        onClick={() => {
          onCaptureToChat()
          onClose()
        }}
      >
        截图发送到对话
      </button>
    </div>
  )
}
