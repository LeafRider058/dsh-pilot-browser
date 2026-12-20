/** Per-tab console & network error diagnostics collector (redacts sensitive headers). */

import type { Page } from 'playwright-core'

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
  readonly ts: number
}

export interface DiagnosticsSnapshot {
  readonly consoleEntries: readonly ConsoleEntry[]
  readonly networkEntries: readonly NetworkEntry[]
}

const MAX_ENTRIES = 100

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

  attach(page: Page): () => void {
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
    }

    const onResponse = (res: { url(): string; status(): number; request(): { method(): string; resourceType(): string } }): void => {
      const status = res.status()
      const req = res.request()
      const rt = req.resourceType()
      if (status >= 400 || rt === 'fetch' || rt === 'xhr') {
        this.networkEntries.push({
          url: redactUrl(res.url()),
          method: req.method(),
          resourceType: rt,
          status,
          ts: Date.now(),
        })
        if (this.networkEntries.length > MAX_ENTRIES) {
          this.networkEntries.splice(0, this.networkEntries.length - MAX_ENTRIES)
        }
      }
    }

    page.on('console', onConsole)
    page.on('pageerror', onPageError)
    page.on('requestfailed', onRequestFailed)
    page.on('response', onResponse)

    return () => {
      page.off('console', onConsole)
      page.off('pageerror', onPageError)
      page.off('requestfailed', onRequestFailed)
      page.off('response', onResponse)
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
    }
    return snap
  }
}
