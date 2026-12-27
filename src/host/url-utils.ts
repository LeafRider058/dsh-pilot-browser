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

function decodeBase64Url(raw: string): string | null {
  try {
    const normalized = raw.replace(/-/g, '+').replace(/_/g, '/')
    const padLen = (4 - (normalized.length % 4)) % 4
    const padded = normalized + '='.repeat(padLen)
    return Buffer.from(padded, 'base64').toString('utf8')
  } catch {
    return null
  }
}

/**
 * Unwrap known search-engine redirect trampolines (e.g. Bing `/ck/a?...&u=a1<base64url>`).
 * Returns the decoded HTTP(S) URL or `null` when not a recognized redirect wrapper.
 */
export function unwrapRedirectUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl)
    const host = parsed.hostname.toLowerCase()
    if ((host === 'bing.com' || host.endsWith('.bing.com')) && parsed.pathname.startsWith('/ck/a')) {
      const u = parsed.searchParams.get('u')
      if (u && u.startsWith('a1') && u.length > 2) {
        const decoded = decodeBase64Url(u.slice(2))
        if (decoded) {
          const target = new URL(decoded)
          if (target.protocol === 'http:' || target.protocol === 'https:') {
            return target.toString()
          }
        }
      }
    }
  } catch {
    // ignore invalid URLs
  }
  return null
}

/**
 * Return `true` when `rawUrl` is an intermediate search-engine redirect trampoline
 * that should settle before capturing the popup's final destination.
 */
export function isRedirectTrampolineUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl)
    const host = parsed.hostname.toLowerCase()
    const path = parsed.pathname
    if ((host === 'bing.com' || host.endsWith('.bing.com')) && path.startsWith('/ck/a')) return true
    if ((host === 'baidu.com' || host.endsWith('.baidu.com')) && path.startsWith('/link')) return true
    if ((host === 'google.com' || host.endsWith('.google.com')) && path === '/url') return true
    if ((host === 'sogou.com' || host.endsWith('.sogou.com')) && path.startsWith('/link')) return true
    if ((host === 'so.com' || host.endsWith('.so.com')) && path.startsWith('/link')) return true
  } catch {
    return false
  }
  return false
}

const BLOCKED_AD_TRACKER_DOMAINS = [
  'doubleclick.net',
  'googlesyndication.com',
  'googleadservices.com',
  'google-analytics.com',
  'googletagmanager.com',
  'adservice.google.com',
  'hm.baidu.com',
  'pos.baidu.com',
  'cpro.baidustatic.com',
  'cnzz.com',
  'umeng.com',
  'taboola.com',
  'outbrain.com',
  'hotjar.com',
  'mixpanel.com',
  'segment.io',
  'ads-twitter.com',
  'criteo.com',
  'adnxs.com',
]

/** Return `true` when `rawUrl` matches a known ad/tracker host or subdomain. */
export function isBlockedTrackerOrAdUrl(rawUrl: string): boolean {
  if (!rawUrl) return false
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false
    const host = parsed.hostname.toLowerCase()
    for (const domain of BLOCKED_AD_TRACKER_DOMAINS) {
      if (host === domain || host.endsWith(`.${domain}`)) return true
    }
    return false
  } catch {
    return false
  }
}

/** Return `true` when `rawUrl` points to a loopback or local-network host. */
export function isLoopbackHttpUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl)
    const host = parsed.hostname.toLowerCase()
    return (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host === '[::1]' ||
      host.startsWith('127.') ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
      host.endsWith('.local')
    )
  } catch {
    return false
  }
}
