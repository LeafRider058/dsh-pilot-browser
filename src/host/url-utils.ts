/** URL normalization and validation for the sidebar address bar. */

import type { SearchEngineId } from '../shared/protocol.ts'

const SEARCH_TEMPLATES: Readonly<Record<SearchEngineId, string>> = {
  bing: 'https://www.bing.com/search?q=',
  google: 'https://www.google.com/search?q=',
  baidu: 'https://www.baidu.com/s?wd=',
  duckduckgo: 'https://duckduckgo.com/?q=',
}

const BLOCKED_SCHEMES = new Set([
  'file:',
  'javascript:',
  'chrome:',
  'chrome-extension:',
  'edge:',
  'about:',
  'data:',
  'vbscript:',
])

const DOMAIN_LIKE_RE = /^(?:localhost|(?:[a-z0-9-]+\.)+[a-z]{2,}|(?:\d{1,3}\.){3}\d{1,3}|\[[0-9a-f:]+\])(?::\d{1,5})?(?:[/?#].*)?$/i
const LOCAL_HOST_RE = /^(?:localhost|127\.\d{1,3}\.\d{1,3}\.\d{1,3}|\[::1\])(?::\d{1,5})?(?:[/?#].*)?$/i

export type NormalizeUrlResult =
  | { readonly ok: true; readonly url: string }
  | { readonly ok: false; readonly reason: string }

/**
 * Normalize user-entered address bar text into an HTTP(S) URL.
 * Rejects dangerous/internal browser schemes (`file:`, `javascript:`, `chrome:`, etc.).
 */
export function normalizeAddressInput(
  raw: string,
  searchEngine: SearchEngineId = 'bing',
): NormalizeUrlResult {
  const trimmed = raw.trim()
  if (trimmed.length === 0) {
    return { ok: false, reason: '请输入有效的网址或搜索关键词' }
  }

  // Domain or localhost without scheme (check before scheme regex so `localhost:3000` isn't treated as scheme `localhost:`)
  if (!/\s/.test(trimmed) && !trimmed.includes('://') && DOMAIN_LIKE_RE.test(trimmed)) {
    const defaultScheme = LOCAL_HOST_RE.test(trimmed) ? 'http://' : 'https://'
    try {
      const parsed = new URL(`${defaultScheme}${trimmed}`)
      return { ok: true, url: parsed.toString() }
    } catch {
      return { ok: false, reason: '网址格式无效，请检查后重试' }
    }
  }

  // Explicit scheme check
  const schemeMatch = /^([a-z][a-z0-9+.-]*:)/i.exec(trimmed)
  if (schemeMatch) {
    const scheme = schemeMatch[1].toLowerCase()
    if (BLOCKED_SCHEMES.has(scheme)) {
      return { ok: false, reason: `出于安全策略，不支持打开 ${scheme} 协议` }
    }
    if (scheme !== 'http:' && scheme !== 'https:') {
      return { ok: false, reason: `仅支持 http:// 或 https:// 协议（收到 ${scheme}）` }
    }
    try {
      const parsed = new URL(trimmed)
      return { ok: true, url: parsed.toString() }
    } catch {
      return { ok: false, reason: '网址格式无效，请检查后重试' }
    }
  }

  // Fallback: treat as search query
  const prefix = SEARCH_TEMPLATES[searchEngine] ?? SEARCH_TEMPLATES.bing
  const searchUrl = `${prefix}${encodeURIComponent(trimmed)}`
  return { ok: true, url: searchUrl }
}

export function extractHostLabel(url: string): string {
  if (!url) return 'Pilot Browser'
  try {
    const parsed = new URL(url)
    return parsed.hostname || url
  } catch {
    return url
  }
}
