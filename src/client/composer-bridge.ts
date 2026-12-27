/** Helpers for formatting picked elements & screenshots and inserting them into DSH chat composer. */

import type { DiagnosticsSummary, PickedElementInfo } from '../shared/protocol.ts'

export function formatPickedElementForChat(
  el: PickedElementInfo,
  note?: string,
  screenshotPath?: string,
): string {
  const lines: string[] = [
    '[PILOT-BROWSER ELEMENT]',
    `页面: ${el.title || el.url}`,
    `URL: ${el.url}`,
    `元素: <${el.tag}> (role=${el.role})`,
    `选择器: \`${el.selector}\``,
    `位置: (${el.bbox.x}, ${el.bbox.y}, ${el.bbox.width}x${el.bbox.height})`,
  ]
  if (el.text) lines.push(`文本: ${el.text.slice(0, 200)}`)
  if (el.styles?.fontSize || el.styles?.color) {
    lines.push(
      `样式: font=${el.styles.fontSize || '-'}, color=${el.styles.color || '-'}, bg=${el.styles.backgroundColor || '-'}, display=${el.styles.display || '-'}`,
    )
  }
  if (screenshotPath) lines.push(`截图: ${screenshotPath}`)
  if (note && note.trim()) lines.push(`批注: ${note.trim()}`)
  lines.push(`HTML: \`${el.htmlSnippet.slice(0, 320)}\``)
  return `${lines.join('\n')}\n`
}

export function formatScreenshotForChat(info: {
  readonly screenshotPath: string
  readonly url: string
  readonly title: string
  readonly width: number
  readonly height: number
}): string {
  return [
    '[PILOT-BROWSER SCREENSHOT]',
    `页面: ${info.title || info.url}`,
    `URL: ${info.url}`,
    `尺寸: ${info.width}x${info.height}`,
    `路径: ${info.screenshotPath}`,
    '',
  ].join('\n')
}

export function formatDiagnosticsForChat(summary: DiagnosticsSummary, url: string): string {
  const lines: string[] = [
    '[PILOT-BROWSER DIAGNOSTICS]',
    `URL: ${url}`,
    `错误总数: ${summary.errorCount}`,
  ]
  if (summary.consoleErrors.length > 0) {
    lines.push('控制台报错:')
    for (const c of summary.consoleErrors.slice(-10)) {
      lines.push(`- [${c.level}] ${c.text.slice(0, 300)}`)
    }
  }
  if (summary.networkErrors.length > 0) {
    lines.push('网络/接口失败:')
    for (const n of summary.networkErrors.slice(-10)) {
      lines.push(`- ${n.method} ${n.url} -> ${n.error ? `ERROR(${n.error})` : n.status}`)
      if (n.responseBody) {
        lines.push(`  body: ${n.responseBody.replace(/\s+/g, ' ').slice(0, 400)}`)
      }
    }
  }
  lines.push('请结合以上报错信息排查问题原因。', '')
  return lines.join('\n')
}

export async function insertIntoChatComposer(
  sessionId: string,
  text: string,
): Promise<{ readonly ok: boolean; readonly method: 'composer' | 'clipboard' | 'failed' }> {
  try {
    if (typeof document !== 'undefined') {
      const escaped = typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
        ? CSS.escape(sessionId)
        : sessionId.replace(/["\\]/g, '\\$&')
      const editor =
        document.querySelector<HTMLElement>(`[data-conversation-session="${escaped}"] [data-composer-input]`) ??
        document.querySelector<HTMLElement>('[data-composer-input]')

      if (editor) {
        editor.focus()
        if (editor instanceof HTMLTextAreaElement || editor instanceof HTMLInputElement) {
          const proto = editor instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
          const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
          const next = editor.value ? `${editor.value}\n${text}` : text
          if (setter) setter.call(editor, next)
          else editor.value = next
          editor.dispatchEvent(new Event('input', { bubbles: true }))
          return { ok: true, method: 'composer' }
        }
        if (editor.isContentEditable) {
          const sel = window.getSelection?.()
          if (sel) {
            const range = document.createRange()
            range.selectNodeContents(editor)
            range.collapse(false)
            sel.removeAllRanges()
            sel.addRange(range)
          }
          const ok = document.execCommand?.('insertText', false, text)
          if (ok) return { ok: true, method: 'composer' }
        }
      }
    }
  } catch {
    // Fall through to clipboard fallback
  }

  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return { ok: true, method: 'clipboard' }
    }
  } catch {
    // ignore
  }
  return { ok: false, method: 'failed' }
}
