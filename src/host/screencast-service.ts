/** CDP Page.startScreencast controller with ack-based backpressure and static snapshot fallback. */

import type { CDPSession } from 'playwright-core'
import { encodeScreencastFrame, FRAME_FORMAT_JPEG } from '../shared/protocol.ts'

export interface ScreencastOptions {
  readonly cdp: CDPSession
  readonly getViewport: () => { readonly width: number; readonly height: number }
  readonly getQuality?: () => number
  readonly onFrame: (encodedFrame: Uint8Array) => void
}

const MAX_IN_FLIGHT = 2
const ACK_TIMEOUT_MS = 500

export class ScreencastController {
  private readonly cdp: CDPSession
  private readonly getViewport: () => { readonly width: number; readonly height: number }
  private readonly getQuality: () => number
  private readonly onFrame: (encodedFrame: Uint8Array) => void

  private running = false
  private visible = true
  private disposed = false
  private seq = 0
  private lastAckedSeq = 0
  private lastFrameAt = 0
  private restartTimer: ReturnType<typeof setTimeout> | null = null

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

    // Backpressure: drop frames if client hasn't acked recent frames within safety window
    const now = Date.now()
    if (this.seq - this.lastAckedSeq >= MAX_IN_FLIGHT && now - this.lastFrameAt < ACK_TIMEOUT_MS) {
      return
    }

    this.seq += 1
    this.lastFrameAt = now
    const vp = this.getViewport()
    const width = Math.round(params.metadata?.deviceWidth ?? vp.width)
    const height = Math.round(params.metadata?.deviceHeight ?? vp.height)
    const payload = Buffer.from(params.data, 'base64')
    this.onFrame(encodeScreencastFrame(FRAME_FORMAT_JPEG, this.seq, width, height, payload))
  }

  constructor(options: ScreencastOptions) {
    this.cdp = options.cdp
    this.getViewport = options.getViewport
    this.getQuality = options.getQuality ?? (() => 80)
    this.onFrame = options.onFrame
    this.cdp.on('Page.screencastFrame', this.handleScreencastFrame)
  }

  async start(): Promise<void> {
    if (this.disposed || !this.visible) return
    if (this.running) return
    const vp = this.getViewport()
    const quality = Math.max(50, Math.min(95, Math.round(this.getQuality())))
    this.running = true
    try {
      await this.cdp.send('Page.startScreencast', {
        format: 'jpeg',
        quality,
        maxWidth: Math.max(320, Math.min(1920, Math.round(vp.width))),
        maxHeight: Math.max(240, Math.min(2000, Math.round(vp.height))),
        everyNthFrame: 1,
      })
    } catch {
      this.running = false
    }
  }

  async stop(): Promise<void> {
    if (!this.running) return
    this.running = false
    if (this.disposed) return
    try {
      await this.cdp.send('Page.stopScreencast')
    } catch {
      // ignore if target already closed
    }
  }

  async setVisible(visible: boolean): Promise<void> {
    if (this.disposed || this.visible === visible) return
    this.visible = visible
    if (visible) {
      await this.start()
      await this.captureSnapshotFrame()
    } else {
      await this.stop()
    }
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
  }

  ack(seq: number): void {
    if (seq > this.lastAckedSeq) {
      this.lastAckedSeq = seq
    }
  }

  /** Capture a single JPEG screenshot immediately so static pages never stay blank on attach/load. */
  async captureSnapshotFrame(): Promise<void> {
    if (this.disposed || !this.visible) return
    try {
      const quality = Math.max(50, Math.min(95, Math.round(this.getQuality())))
      const res = await this.cdp.send('Page.captureScreenshot', {
        format: 'jpeg',
        quality,
      }) as { data?: string }
      if (!res?.data || this.disposed) return
      this.seq += 1
      this.lastFrameAt = Date.now()
      const vp = this.getViewport()
      const payload = Buffer.from(res.data, 'base64')
      this.onFrame(encodeScreencastFrame(FRAME_FORMAT_JPEG, this.seq, vp.width, vp.height, payload))
    } catch {
      // page may still be navigating or closing
    }
  }

  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    if (this.restartTimer !== null) {
      clearTimeout(this.restartTimer)
      this.restartTimer = null
    }
    this.cdp.off('Page.screencastFrame', this.handleScreencastFrame)
    await this.stop()
  }
}
