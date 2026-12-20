/** Loopback and Origin admission helpers for host routes and WebSocket upgrades. */

import { existsSync, statSync } from 'node:fs'
import type { IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1'])

export interface ConnectionTrustLike {
  requestRejection?(req: IncomingMessage): number | undefined
  admit?(req: IncomingMessage): { readonly rejection?: number }
}

export function isLoopbackAddress(remoteAddress: string | undefined): boolean {
  if (!remoteAddress) return false
  if (remoteAddress === '127.0.0.1' || remoteAddress === '::1') return true
  if (remoteAddress.startsWith('::ffff:127.')) return true
  if (remoteAddress.startsWith('127.')) return true
  return false
}

export function parseExtraOrigins(raw: string | undefined): ReadonlySet<string> {
  if (!raw) return new Set()
  const out = new Set<string>()
  for (const item of raw.split(',')) {
    const trimmed = item.trim()
    if (trimmed) out.add(trimmed)
  }
  return out
}

export type LocalAccessResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly status: 401 | 403; readonly reason: string }

/**
 * Verify route / upgrade authorization across both DSH 0.3.x and 0.2.x hosts.
 * - On DSH 0.3.x (`auth: 'required'`), the host authenticates before invoking our handler
 *   and passes `peer !== undefined`. NEVER call `connection.admit(req)` when `peer !== undefined`.
 * - On DSH 0.2.x (`peer === undefined`), fall back to `connection.requestRejection` / `admit`.
 * - If neither is present, fail closed with 403.
 */
export function checkRouteAccess(
  ctx: { readonly connection?: ConnectionTrustLike },
  req: IncomingMessage,
  peer?: unknown,
): LocalAccessResult {
  if (peer !== undefined) return { ok: true }
  const conn = ctx.connection
  if (typeof conn?.requestRejection === 'function') {
    const status = conn.requestRejection(req)
    if (status === undefined) return { ok: true }
    return {
      ok: false,
      status: status === 401 ? 401 : 403,
      reason: status === 401 ? 'unauthorized' : 'forbidden',
    }
  }
  if (typeof conn?.admit === 'function') {
    const res = conn.admit(req)
    if (res?.rejection === undefined) return { ok: true }
    return {
      ok: false,
      status: res.rejection === 401 ? 401 : 403,
      reason: res.rejection === 401 ? 'unauthorized' : 'forbidden',
    }
  }
  return { ok: false, status: 403, reason: 'dsh authentication required' }
}

/** Validate a user-supplied custom browser executablePath before saving or launching. */
export function validateExecutablePath(
  raw: string,
): { readonly ok: true; readonly path: string } | { readonly ok: false; readonly reason: string } {
  const trimmed = raw.trim()
  if (trimmed === '') return { ok: true, path: '' }
  if (/[\0\r\n]/.test(trimmed)) {
    return { ok: false, reason: '浏览器可执行文件路径包含非法控制字符' }
  }
  if (!existsSync(trimmed)) {
    return { ok: false, reason: `未找到指定的浏览器可执行文件：${trimmed}` }
  }
  try {
    const st = statSync(trimmed)
    if (!st.isFile()) {
      return { ok: false, reason: `指定路径不是可执行文件：${trimmed}` }
    }
  } catch {
    return { ok: false, reason: `无法读取指定的浏览器路径：${trimmed}` }
  }
  return { ok: true, path: trimmed }
}

/** Validate an optional external CDP endpoint — restricted to loopback hosts to prevent SSRF. */
export function validateCdpEndpoint(
  raw: string,
): { readonly ok: true; readonly endpoint: string } | { readonly ok: false; readonly reason: string } {
  const trimmed = raw.trim()
  if (trimmed === '') return { ok: true, endpoint: '' }
  try {
    const parsed = new URL(trimmed)
    const protocol = parsed.protocol.toLowerCase()
    if (protocol !== 'http:' && protocol !== 'https:' && protocol !== 'ws:' && protocol !== 'wss:') {
      return { ok: false, reason: 'CDP 地址仅支持 http/https/ws/wss 协议' }
    }
    if (!LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) {
      return { ok: false, reason: '出于安全考虑，CDP 附着地址仅允许本机回环地址（127.0.0.1 / localhost / ::1）' }
    }
    return { ok: true, endpoint: parsed.toString() }
  } catch {
    return { ok: false, reason: `无效的 CDP 地址：${trimmed}` }
  }
}

export function checkLocalAccess(
  req: IncomingMessage,
  extraOrigins: ReadonlySet<string> = new Set(),
): LocalAccessResult {
  if (!isLoopbackAddress(req.socket?.remoteAddress)) {
    return { ok: false, status: 403, reason: 'non-loopback peer rejected' }
  }
  const origin = req.headers.origin
  if (typeof origin === 'string' && origin.length > 0) {
    if (origin === 'null') {
      return { ok: false, status: 403, reason: 'opaque null origin rejected' }
    }
    if (extraOrigins.has(origin)) return { ok: true }
    try {
      const parsed = new URL(origin)
      // DSH Desktop Electron renderer runs on custom scheme `dsh-app://app`
      if (parsed.protocol === 'dsh-app:') return { ok: true }
      if (!LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) {
        return { ok: false, status: 403, reason: `foreign origin rejected: ${origin}` }
      }
    } catch {
      return { ok: false, status: 403, reason: 'invalid origin header' }
    }
  }
  return { ok: true }
}

export function refuseUpgrade(socket: Duplex, status = 403, reason = 'Forbidden'): void {
  try {
    socket.write(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
  } catch {
    // ignore write errors on closing socket
  }
  try {
    socket.destroy()
  } catch {
    // ignore
  }
}
