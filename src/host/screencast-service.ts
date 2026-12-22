/** CDP Page.startScreencast controller with ack-based backpressure and static snapshot fallback. */

import type { CDPSession } from 'playwright-core'
import {
  encodeScreencastFrame,
  FRAME_FORMAT_JPEG,
  FRAME_FORMAT_WEBP,
  type ScreencastFormat,
} from '../shared/protocol.ts'

export interface ScreencastOptions {
  readonly cdp: CDPSession
  readonly getViewport: () => { readonly width: number; readonly height: number }
  readonly getQuality?: () => number
  readonly getFormat?: () => ScreencastFormat
  readonly hasSubscribers?: () => boolean
  readonly isActive?: () => boolean
  readonly initialVisible?: boolean
  readonly onFrame: (encodedFrame: Uint8Array) => void
}

const MAX_IN_FLIGHT = 2
const ACK_TIMEOUT_MS = 500
const DEFERRED_FLUSH_MS = 45
const WATCHDOG_INTERVAL_MS = 1000
const ACTIVE_STALL_MS = 900
const SCREENSHOT_TIMEOUT_MS = 2000
const SCREENCAST_CMD_TIMEOUT_MS = 3000
const STREAM_MAX_WIDTH = 1280
const STREAM_MAX_HEIGHT = 1440

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      promise.catch(() => undefined)
      reject(new Error(`CDP timeout after ${ms}ms`))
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

export class ScreencastController {
  private readonly cdp: CDPSession
  private readonly getViewport: () => { readonly width: number; readonly height: number }
  private readonly getQuality: () => number
  private readonly getFormat: () => ScreencastFormat
  private readonly hasSubscribers?: () => boolean
  private readonly isActive?: () => boolean
  private readonly onFrame: (encodedFrame: Uint8Array) => void

  private fallbackToJpeg = false
  private running = false
  private visible = true
  private disposed = false
  private seq = 0
  private lastAckedSeq = 0
  private lastFrameAt = 0
  private restartTimer: ReturnType<typeof setTimeout> | null = null
  private deferredFrame: { readonly format: number; readonly width: number; readonly height: number; readonly payload: Buffer } | null = null
  private deferredTimer: ReturnType<typeof setTimeout> | null = null
  private watchdogTimer: ReturnType<typeof setInterval> | null = null
  private capturingSnapshot = false
  private snapshotQueued = false

  private clearDeferred(): void {
    this.deferredFrame = null
    if (this.deferredTimer !== null) {
      clearTimeout(this.deferredTimer)
      this.deferredTimer = null
    }
  }

  private flushDeferredFrame(): void {
    if (this.disposed || !this.visible || !this.deferredFrame) return
    if (this.hasSubscribers && !this.hasSubscribers()) {
      this.clearDeferred()
      return
    }
    const frame = this.deferredFrame
    this.clearDeferred()
    this.seq += 1
    this.lastFrameAt = Date.now()
    this.onFrame(encodeScreencastFrame(frame.format, this.seq, frame.width, frame.height, frame.payload))
  }

  private ensureWatchdog(): void {
    if (this.disposed || !this.visible || this.watchdogTimer !== null) return
    this.watchdogTimer = setInterval(() => {
      if (this.disposed || !this.visible) {
        this.stopWatchdog()
        return
      }
      if (this.hasSubscribers && !this.hasSubscribers()) return
      if (!this.running) {
        void this.start()
        return
      }
      if (this.isActive?.() && Date.now() - this.lastFrameAt >= ACTIVE_STALL_MS) {
        void this.captureSnapshotFrame()
      }
    }, WATCHDOG_INTERVAL_MS)
    this.watchdogTimer.unref?.()
  }

  private stopWatchdog(): void {
    if (this.watchdogTimer !== null) {
      clearInterval(this.watchdogTimer)
      this.watchdogTimer = null
    }
  }

  private readonly handleScreencastFrame = async (params: {
    data: string
    sessionId: number
    metadata?: { deviceWidth?: number; deviceHeight?: number }
  }): Promise<void> => {
    if (this.disposed) return
    try {
      await this.cdp.send('Page.screencastFrameAck', { sessionId: params.sessionId })
    } catch {
      return
    }
    if (!this.visible || !this.running) return
    if (this.hasSubscribers && !this.hasSubscribers()) return

    const vp = this.getViewport()
    const width = Math.round(params.metadata?.deviceWidth ?? vp.width)
    const height = Math.round(params.metadata?.deviceHeight ?? vp.height)
    const payload = Buffer.from(params.data, 'base64')

    const frameFormat = this.activeFormatCode()
    // Backpressure: defer the latest frame instead of permanently dropping the final painted frame
    const now = Date.now()
    if (this.seq - this.lastAckedSeq >= MAX_IN_FLIGHT && now - this.lastFrameAt < ACK_TIMEOUT_MS) {
      this.deferredFrame = { format: frameFormat, width, height, payload }
      if (this.deferredTimer === null) {
        this.deferredTimer = setTimeout(() => {
          this.deferredTimer = null
          this.flushDeferredFrame()
        }, DEFERRED_FLUSH_MS)
        this.deferredTimer.unref?.()
      }
      return
    }

    this.clearDeferred()
    this.seq += 1
    this.lastFrameAt = now
    this.onFrame(encodeScreencastFrame(frameFormat, this.seq, width, height, payload))
  }

  private activeFormatName(): ScreencastFormat {
    if (this.fallbackToJpeg) return 'jpeg'
    return this.getFormat() === 'jpeg' ? 'jpeg' : 'webp'
  }

  private activeFormatCode(): number {
    return this.activeFormatName() === 'webp' ? FRAME_FORMAT_WEBP : FRAME_FORMAT_JPEG
  }

  constructor(options: ScreencastOptions) {
    this.cdp = options.cdp
    this.getViewport = options.getViewport
    this.getQuality = options.getQuality ?? (() => 80)
    this.getFormat = options.getFormat ?? (() => 'webp')
    this.hasSubscribers = options.hasSubscribers
    this.isActive = options.isActive
    this.onFrame = options.onFrame
    this.visible = options.initialVisible ?? true
    this.cdp.on('Page.screencastFrame', this.handleScreencastFrame)
  }

  isVisible(): boolean {
    return this.visible
  }

  async start(): Promise<void> {
    if (this.disposed || !this.visible) return
    this.ensureWatchdog()
    if (this.running) return
    const vp = this.getViewport()
    const quality = Math.max(50, Math.min(95, Math.round(this.getQuality())))
    const format = this.activeFormatName()
    this.running = true
    try {
      await withTimeout(
        this.cdp.send('Page.startScreencast', {
          format: format as 'jpeg',
          quality,
          maxWidth: Math.max(320, Math.min(STREAM_MAX_WIDTH, Math.round(vp.width))),
          maxHeight: Math.max(240, Math.min(STREAM_MAX_HEIGHT, Math.round(vp.height))),
          everyNthFrame: 1,
        }),
        SCREENCAST_CMD_TIMEOUT_MS,
      )
    } catch {
      if (format === 'webp' && !this.fallbackToJpeg) {
        this.fallbackToJpeg = true
        try {
          await withTimeout(
            this.cdp.send('Page.startScreencast', {
              format: 'jpeg',
              quality,
              maxWidth: Math.max(320, Math.min(STREAM_MAX_WIDTH, Math.round(vp.width))),
              maxHeight: Math.max(240, Math.min(STREAM_MAX_HEIGHT, Math.round(vp.height))),
              everyNthFrame: 1,
            }),
            SCREENCAST_CMD_TIMEOUT_MS,
          )
          return
        } catch {
          // fall through
        }
      }
      this.running = false
    }
  }

  async stop(): Promise<void> {
    this.clearDeferred()
    if (!this.running) return
    this.running = false
    if (this.disposed) return
    try {
      await withTimeout(this.cdp.send('Page.stopScreencast'), SCREENCAST_CMD_TIMEOUT_MS)
    } catch {
      // ignore if target already closed
    }
  }

  async setVisible(visible: boolean): Promise<void> {
    if (this.disposed) return
    if (visible) {
      const wasVisible = this.visible
      this.visible = true
      this.ensureWatchdog()
      if (!this.running) {
        await this.start()
      }
      if (!wasVisible || !this.lastFrameAt) {
        await this.captureSnapshotFrame()
      }
      return
    }
    if (!this.visible) return
    this.visible = false
    this.stopWatchdog()
    await this.stop()
  }

  scheduleRestart(): void {
    if (this.disposed || !this.visible) return
    if (this.restartTimer !== null) clearTimeout(this.restartTimer)
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null
      void (async () => {
        await this.stop()
        await this.start()
        await this.captureSnapshotFrame()
      })()
    }, 120)
    this.restartTimer.unref?.()
  }

  ack(seq: number): void {
    if (seq > this.lastAckedSeq) {
      this.lastAckedSeq = seq
    }
    if (this.deferredFrame && this.seq - this.lastAckedSeq < MAX_IN_FLIGHT) {
      this.flushDeferredFrame()
    }
  }

  resetBackpressure(): void {
    this.lastAckedSeq = this.seq
    this.lastFrameAt = 0
    this.clearDeferred()
  }

  /** Capture a single JPEG screenshot immediately so static pages never stay blank on attach/load. */
  async captureSnapshotFrame(): Promise<void> {
    if (this.disposed || !this.visible) return
    if (this.capturingSnapshot) {
      this.snapshotQueued = true
      return
    }
    this.capturingSnapshot = true
    try {
      do {
        this.snapshotQueued = false
        if (this.disposed || !this.visible) break
        try {
          const quality = Math.max(50, Math.min(95, Math.round(this.getQuality())))
          const format = this.activeFormatName()
          const res = await withTimeout(
            this.cdp.send('Page.captureScreenshot', {
              format,
              quality,
            }) as Promise<{ data?: string }>,
            SCREENSHOT_TIMEOUT_MS,
          )
          if (!res?.data || this.disposed || !this.visible) continue
          this.clearDeferred()
          this.seq += 1
          this.lastFrameAt = Date.now()
          const vp = this.getViewport()
          const payload = Buffer.from(res.data, 'base64')
          this.onFrame(encodeScreencastFrame(this.activeFormatCode(), this.seq, vp.width, vp.height, payload))
        } catch {
          // page may still be navigating or closing
        }
      } while (this.snapshotQueued && !this.disposed && this.visible)
    } finally {
      this.capturingSnapshot = false
    }
  }

  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    this.stopWatchdog()
    this.clearDeferred()
    if (this.restartTimer !== null) {
      clearTimeout(this.restartTimer)
      this.restartTimer = null
    }
    this.cdp.off('Page.screencastFrame', this.handleScreencastFrame)
    await this.stop()
  }
}
