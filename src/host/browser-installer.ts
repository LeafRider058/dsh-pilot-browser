/** One-click Chromium fallback installer over playwright-core CLI with progress streaming. */

import { spawn, type ChildProcess } from 'node:child_process'
import { createRequire } from 'node:module'
import type { BrowserDetectResult, BrowserInstallState } from '../shared/protocol.ts'
import { detectLocalBrowser } from './browser-detect.ts'

export type InstallRunner = (handlers: {
  readonly onProgress: (percent: number, message: string) => void
  readonly registerProcess?: (proc: ChildProcess) => void
}) => Promise<void>

export function parseInstallPercent(line: string): number | null {
  const match = /(\d{1,3})\s*%/.exec(line)
  if (!match) return null
  const val = Number(match[1])
  if (!Number.isFinite(val)) return null
  return Math.max(0, Math.min(100, val))
}

export function resolvePlaywrightCliPath(): string | null {
  try {
    const req = createRequire(import.meta.url)
    return req.resolve('playwright-core/cli.js')
  } catch {
    return null
  }
}

function defaultInstallRunner(): InstallRunner {
  return ({ onProgress, registerProcess }) =>
    new Promise((resolve, reject) => {
      const cliPath = resolvePlaywrightCliPath()
      if (!cliPath) {
        reject(new Error('无法定位 playwright-core/cli.js，请手动执行 npx playwright-core install chromium'))
        return
      }
      const proc = spawn(process.execPath, [cliPath, 'install', 'chromium'], {
        shell: false,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env },
      })
      registerProcess?.(proc)

      let lastErr = ''
      const handleChunk = (chunk: Buffer): void => {
        const text = chunk.toString('utf8')
        for (const rawLine of text.split(/\r?\n/)) {
          const line = rawLine.trim()
          if (!line) continue
          lastErr = line
          const pct = parseInstallPercent(line)
          if (pct !== null) {
            onProgress(pct, `正在下载 Chromium 内核 (${pct}%)…`)
          } else if (/downloading/i.test(line)) {
            onProgress(5, '正在下载 Chromium 内核…')
          }
        }
      }

      proc.stdout?.on('data', handleChunk)
      proc.stderr?.on('data', handleChunk)
      proc.on('error', (err) => reject(err))
      proc.on('close', (code) => {
        if (code === 0) resolve()
        else reject(new Error(lastErr || `Chromium 安装进程退出码 ${String(code)}`))
      })
    })
}

export class BrowserInstaller {
  private state: BrowserInstallState = {
    status: 'idle',
    percent: 0,
    message: '未开始下载',
  }
  private inFlight: Promise<BrowserInstallState> | null = null
  private activeProc: ChildProcess | null = null
  private disposed = false
  private readonly listeners = new Set<(state: BrowserInstallState, browser?: BrowserDetectResult) => void>()
  private readonly runner: InstallRunner
  private readonly detector: () => BrowserDetectResult

  constructor(options?: { readonly runner?: InstallRunner; readonly detector?: () => BrowserDetectResult }) {
    this.runner = options?.runner ?? defaultInstallRunner()
    this.detector = options?.detector ?? detectLocalBrowser
  }

  getState(): BrowserInstallState {
    return this.state
  }

  subscribe(listener: (state: BrowserInstallState, browser?: BrowserDetectResult) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private updateState(next: BrowserInstallState, browser?: BrowserDetectResult): void {
    this.state = next
    for (const fn of this.listeners) {
      try {
        fn(next, browser)
      } catch {
        // ignore listener errors
      }
    }
  }

  startInstall(): Promise<BrowserInstallState> {
    if (this.inFlight) return this.inFlight
    if (this.disposed) {
      return Promise.resolve({
        status: 'failed',
        percent: 0,
        message: '安装器已释放',
        error: 'disposed',
      })
    }

    const already = this.detector()
    if (already.found) {
      this.updateState(
        { status: 'succeeded', percent: 100, message: `已检测到可用浏览器 (${already.source})` },
        already,
      )
      return Promise.resolve(this.state)
    }

    this.updateState({ status: 'installing', percent: 1, message: '正在准备下载 Chromium 内核…' })

    this.inFlight = (async () => {
      try {
        await this.runner({
          onProgress: (percent, message) => {
            if (!this.disposed) {
              this.updateState({ status: 'installing', percent, message })
            }
          },
          registerProcess: (proc) => {
            this.activeProc = proc
          },
        })
        const detected = this.detector()
        if (detected.found) {
          this.updateState(
            { status: 'succeeded', percent: 100, message: 'Chromium 内核安装完成，已就绪' },
            detected,
          )
        } else {
          this.updateState({
            status: 'failed',
            percent: 0,
            message: '下载完成但未检测到可执行文件',
            error: 'executable not found after install',
          })
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        this.updateState({
          status: 'failed',
          percent: 0,
          message: `下载失败：${msg}`,
          error: msg,
        })
      } finally {
        this.activeProc = null
        this.inFlight = null
      }
      return this.state
    })()

    return this.inFlight
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    if (this.activeProc && !this.activeProc.killed) {
      try {
        this.activeProc.kill()
      } catch {
        // ignore
      }
    }
    this.activeProc = null
    this.listeners.clear()
  }
}
