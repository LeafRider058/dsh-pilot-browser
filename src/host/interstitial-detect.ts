/** Heuristic detector for visible CAPTCHA / bot-verification interstitials requiring human takeover. */

import type { Page } from 'playwright-core'
import { raceWithTimeoutAndSignal } from './abort-utils.ts'

export type InterstitialKind =
  | 'cloudflare'
  | 'recaptcha'
  | 'hcaptcha'
  | 'geetest'
  | 'tencent_captcha'
  | 'aliyun_captcha'
  | 'yidun_captcha'
  | 'generic_captcha'

export interface InterstitialDetection {
  readonly detected: boolean
  readonly kind?: InterstitialKind
  readonly reason?: string
}

export interface RawInterstitialSignals {
  readonly url: string
  readonly title: string
  readonly bodyTextLen: number
  readonly bodySample: string
  readonly visibleIframes: readonly string[]
  readonly matchedWidgets: readonly string[]
}

export function classifyInterstitialSignals(signals: RawInterstitialSignals): InterstitialDetection {
  const title = signals.title || ''
  const sample = signals.bodySample || ''
  const iframes = signals.visibleIframes || []
  const widgets = new Set(signals.matchedWidgets || [])

  if (
    /just a moment|attention required|请稍候/i.test(title) ||
    widgets.has('cf-turnstile') ||
    widgets.has('cf-challenge') ||
    iframes.some((src) => /challenges\.cloudflare\.com/i.test(src))
  ) {
    return { detected: true, kind: 'cloudflare', reason: 'Cloudflare 人机验证' }
  }

  if (
    iframes.some((src) => /recaptcha\/(?:api2|enterprise)\/bframe/i.test(src)) ||
    (widgets.has('g-recaptcha') && signals.bodyTextLen < 2500)
  ) {
    return { detected: true, kind: 'recaptcha', reason: 'reCAPTCHA 人机验证' }
  }

  if (
    iframes.some((src) => /hcaptcha\.com/i.test(src) && /challenge|checkbox/i.test(src)) ||
    (widgets.has('h-captcha') && signals.bodyTextLen < 2500)
  ) {
    return { detected: true, kind: 'hcaptcha', reason: 'hCaptcha 人机验证' }
  }

  if (widgets.has('geetest')) {
    return { detected: true, kind: 'geetest', reason: '极验滑动/点选验证' }
  }

  if (
    widgets.has('tcaptcha') ||
    iframes.some((src) => /captcha\.qq\.com|tcaptcha/i.test(src))
  ) {
    return { detected: true, kind: 'tencent_captcha', reason: '腾讯防水墙验证码' }
  }

  if (widgets.has('aliyun-nc')) {
    return { detected: true, kind: 'aliyun_captcha', reason: '阿里云滑块验证' }
  }

  if (widgets.has('yidun')) {
    return { detected: true, kind: 'yidun_captcha', reason: '网易易盾验证码' }
  }

  const headText = `${title} ${sample.slice(0, 300)}`
  if (
    signals.bodyTextLen < 1200 &&
    /人机验证|安全验证|滑块验证|请完成验证|verify you are human|are you a robot|bot verification/i.test(headText)
  ) {
    return { detected: true, kind: 'generic_captcha', reason: '站点安全/人机验证' }
  }

  return { detected: false }
}

export async function detectInterstitialOnPage(
  page: Page,
  signal?: AbortSignal,
): Promise<InterstitialDetection> {
  if (page.isClosed() || signal?.aborted) {
    return { detected: false }
  }
  try {
    const signals = await raceWithTimeoutAndSignal(
      page.evaluate((): RawInterstitialSignals => {
        const isShown = (el: Element): boolean => {
          const style = window.getComputedStyle(el)
          if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
            return false
          }
          const rect = el.getBoundingClientRect()
          return rect.width >= 20 && rect.height >= 20
        }

        const visibleIframes: string[] = []
        for (const frame of document.querySelectorAll('iframe')) {
          if (!isShown(frame)) continue
          const src = frame.getAttribute('src') || ''
          if (src) visibleIframes.push(src)
        }

        const widgetSelectors: Array<[string, string]> = [
          ['cf-turnstile', '.cf-turnstile, [data-sitekey][class*="turnstile"], input[name="cf-turnstile-response"]'],
          ['cf-challenge', '#challenge-form, #cf-challenge-running, .cf-browser-verification'],
          ['g-recaptcha', '.g-recaptcha, [data-sitekey].g-recaptcha'],
          ['h-captcha', '.h-captcha'],
          ['geetest', '.geetest_holder, .geetest_panel, .geetest_widget, .geetest_popup_box'],
          ['tcaptcha', '#tcaptcha_transform, #tcaptcha_iframe, .tcaptcha-transform'],
          ['aliyun-nc', '#nc_1_wrapper, .nc-container, .aliyun-captcha'],
          ['yidun', '.yidun_popup, .yidun_panel, .yidun_bgimg'],
        ]

        const matchedWidgets: string[] = []
        for (const [id, sel] of widgetSelectors) {
          const nodes = document.querySelectorAll(sel)
          for (const node of nodes) {
            if (isShown(node)) {
              matchedWidgets.push(id)
              break
            }
          }
        }

        const rawText = (document.body?.innerText || '').replace(/\s+/g, ' ').trim()
        return {
          url: window.location.href,
          title: document.title || '',
          bodyTextLen: rawText.length,
          bodySample: rawText.slice(0, 600),
          visibleIframes,
          matchedWidgets,
        }
      }),
      2_500,
      'detectInterstitial',
      signal,
    )
    return classifyInterstitialSignals(signals)
  } catch {
    return { detected: false }
  }
}
