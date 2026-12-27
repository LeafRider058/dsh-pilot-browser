/** Per-tab console & network error diagnostics collector (redacts sensitive headers). */

import type { Page } from 'playwright-core'
import type { DiagnosticsSummary } from '../shared/protocol.ts'

export interface ConsoleEntry {
  readonly level: string
  readonly text: string
  readonly ts: number
}

export interface NetworkEntry {
  readonly url: string
  readonly method: string
  readonly resourceType: string
  readonly status?: number
  readonly error?: string
  responseBody?: string
  readonly ts: number
}

export interface DiagnosticsSnapshot {
  readonly consoleEntries: readonly ConsoleEntry[]
  readonly networkEntries: readonly NetworkEntry[]
}

const MAX_ENTRIES = 100
const MAX_BODY_CHARS = 1800
const SECRET_JSON_RE = /("(?:token|access_token|refresh_token|password|passwd|secret|api_key|apikey|authorization)"\s*:\s*")([^"]*)(")/gi

function redactResponseBody(raw: string): string {
  const redacted = raw.replace(SECRET_JSON_RE, '$1***$3')
  return redacted.length > MAX_BODY_CHARS ? `${redacted.slice(0, MAX_BODY_CHARS)}…` : redacted
}

function isTextualContentType(ct: string): boolean {
  if (!ct) return true
  const low = ct.toLowerCase()
  return (
    low.includes('json') ||
    low.includes('text/') ||
    low.includes('xml') ||
    low.includes('javascript') ||
    low.includes('x-www-form-urlencoded')
  )
}

function withBodyTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      promise.catch(() => undefined)
      reject(new Error('timeout'))
    }, ms)
    timer.unref?.()
    promise.then(
      (v) => {
        clearTimeout(timer)
        resolve(v)
      },
      (err) => {
        clearTimeout(timer)
        reject(err)
      },
    )
  })
}

function redactUrl(rawUrl: string): string {
  try {
    const u = new URL(rawUrl)
    for (const key of ['token', 'access_token', 'key', 'api_key', 'apikey', 'secret', 'password']) {
      if (u.searchParams.has(key)) u.searchParams.set(key, '***')
    }
    return u.toString()
  } catch {
    return rawUrl.slice(0, 300)
  }
}

export class TabDiagnosticsCollector {
  private readonly consoleEntries: ConsoleEntry[] = []
  private readonly networkEntries: NetworkEntry[] = []
  private onErrorCountChange?: (count: number) => void

  private notifyErrorCount(): void {
    this.onErrorCountChange?.(this.getErrorCount())
  }

  getErrorCount(): number {
    let count = 0
    for (const e of this.consoleEntries) {
      if (e.level === 'error' || e.level === 'pageerror') count += 1
    }
    for (const e of this.networkEntries) {
      if (Boolean(e.error) || (e.status ?? 0) >= 400) count += 1
    }
    return count
  }

  attach(page: Page, onErrorCountChange?: (count: number) => void): () => void {
    this.onErrorCountChange = onErrorCountChange
    const onConsole = (msg: { type(): string; text(): string }): void => {
      const level = msg.type()
      this.consoleEntries.push({
        level,
        text: msg.text().slice(0, 600),
        ts: Date.now(),
      })
      if (this.consoleEntries.length > MAX_ENTRIES) {
        this.consoleEntries.splice(0, this.consoleEntries.length - MAX_ENTRIES)
      }
      if (level === 'error') this.notifyErrorCount()
    }

    const onPageError = (err: Error): void => {
      this.consoleEntries.push({
        level: 'pageerror',
        text: (err?.message || String(err)).slice(0, 600),
        ts: Date.now(),
      })
      if (this.consoleEntries.length > MAX_ENTRIES) {
        this.consoleEntries.splice(0, this.consoleEntries.length - MAX_ENTRIES)
      }
      this.notifyErrorCount()
    }

    const onRequestFailed = (req: { url(): string; method(): string; resourceType(): string; failure(): { errorText?: string } | null }): void => {
      this.networkEntries.push({
        url: redactUrl(req.url()),
        method: req.method(),
        resourceType: req.resourceType(),
        error: req.failure()?.errorText || 'failed',
        ts: Date.now(),
      })
      if (this.networkEntries.length > MAX_ENTRIES) {
        this.networkEntries.splice(0, this.networkEntries.length - MAX_ENTRIES)
      }
      this.notifyErrorCount()
    }

    const onResponse = (res: {
      url(): string
      status(): number
      headers?(): Record<string, string>
      text?(): Promise<string>
      request(): { method(): string; resourceType(): string }
    }): void => {
      const status = res.status()
      const req = res.request()
      const rt = req.resourceType()
      if (status >= 400 || rt === 'fetch' || rt === 'xhr') {
        const entry: NetworkEntry = {
          url: redactUrl(res.url()),
          method: req.method(),
          resourceType: rt,
          status,
          ts: Date.now(),
        }
        this.networkEntries.push(entry)
        if (this.networkEntries.length > MAX_ENTRIES) {
          this.networkEntries.splice(0, this.networkEntries.length - MAX_ENTRIES)
        }
        if (status >= 400) {
          this.notifyErrorCount()
          if (typeof res.text === 'function' && (rt === 'fetch' || rt === 'xhr' || rt === 'document')) {
            const headers = typeof res.headers === 'function' ? res.headers() : {}
            const ct = headers?.['content-type'] || headers?.['Content-Type'] || ''
            if (isTextualContentType(ct)) {
              void withBodyTimeout(res.text(), 1500)
                .then((body) => {
                  const trimmed = (body || '').trim()
                  if (trimmed) entry.responseBody = redactResponseBody(trimmed)
                })
                .catch(() => undefined)
            }
          }
        }
      }
    }

    page.on('console', onConsole)
    page.on('pageerror', onPageError)
    page.on('requestfailed', onRequestFailed)
    page.on('response', onResponse)

    return () => {
      this.onErrorCountChange = undefined
      page.off('console', onConsole)
      page.off('pageerror', onPageError)
      page.off('requestfailed', onRequestFailed)
      page.off('response', onResponse)
    }
  }

  getErrorSummary(limit = 20): DiagnosticsSummary {
    const cap = Math.max(1, Math.min(50, Math.round(limit)))
    const consoleErrors = this.consoleEntries
      .filter((e) => e.level === 'error' || e.level === 'pageerror')
      .slice(-cap)
    const networkErrors = this.networkEntries
      .filter((e) => Boolean(e.error) || (e.status ?? 0) >= 400)
      .slice(-cap)
    return {
      errorCount: this.getErrorCount(),
      consoleErrors,
      networkErrors,
    }
  }

  getSnapshot(opts?: { readonly onlyErrors?: boolean; readonly limit?: number; readonly clear?: boolean }): DiagnosticsSnapshot {
    const limit = Math.max(1, Math.min(100, Math.round(opts?.limit ?? 40)))
    const onlyErrors = Boolean(opts?.onlyErrors)

    const consoleFiltered = onlyErrors
      ? this.consoleEntries.filter((e) => e.level === 'error' || e.level === 'pageerror')
      : this.consoleEntries
    const networkFiltered = onlyErrors
      ? this.networkEntries.filter((e) => Boolean(e.error) || (e.status ?? 0) >= 400)
      : this.networkEntries

    const snap: DiagnosticsSnapshot = {
      consoleEntries: consoleFiltered.slice(-limit),
      networkEntries: networkFiltered.slice(-limit),
    }

    if (opts?.clear) {
      this.consoleEntries.length = 0
      this.networkEntries.length = 0
      this.notifyErrorCount()
    }
    return snap
  }
}
