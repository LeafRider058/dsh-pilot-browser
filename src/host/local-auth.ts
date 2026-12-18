/** Loopback and Origin admission helpers for host routes and WebSocket upgrades. */

import type { IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1'])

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
  | { readonly ok: false; readonly status: 403; readonly reason: string }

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
