/** CDP Input Bridge: translates mouse, wheel, keyboard, and IME text events for a ManagedTab. */

import type { CDPSession } from 'playwright-core'
import type { ClientMessage } from '../shared/protocol.ts'

type MouseMsg = Extract<ClientMessage, { type: 'mouse' }>
type KeyMsg = Extract<ClientMessage, { type: 'key' }>

const SPECIAL_KEY_CODES: Readonly<Record<string, number>> = {
  Backspace: 8,
  Tab: 9,
  Enter: 13,
  Shift: 16,
  Control: 17,
  Alt: 18,
  Pause: 19,
  CapsLock: 20,
  Escape: 27,
  ' ': 32,
  PageUp: 33,
  PageDown: 34,
  End: 35,
  Home: 36,
  ArrowLeft: 37,
  ArrowUp: 38,
  ArrowRight: 39,
  ArrowDown: 40,
  Insert: 45,
  Delete: 46,
  Meta: 91,
  F1: 112,
  F2: 113,
  F3: 114,
  F4: 115,
  F5: 116,
  F6: 117,
  F7: 118,
  F8: 119,
  F9: 120,
  F10: 121,
  F11: 122,
  F12: 123,
}

function clampCoord(val: number, max: number): number {
  if (!Number.isFinite(val)) return 0
  return Math.max(0, Math.min(max, Math.round(val)))
}

function virtualKeyCode(key: string): number {
  if (key in SPECIAL_KEY_CODES) return SPECIAL_KEY_CODES[key]
  if (key.length === 1) return key.toUpperCase().charCodeAt(0)
  return 0
}

export async function dispatchMouseEvent(
  cdp: CDPSession,
  msg: MouseMsg,
  viewport: { readonly width: number; readonly height: number },
): Promise<void> {
  const x = clampCoord(msg.x, viewport.width)
  const y = clampCoord(msg.y, viewport.height)
  const modifiers = msg.modifiers ?? 0
  const button = msg.button ?? 'none'

  if (msg.action === 'move') {
    await cdp.send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x,
      y,
      button,
      modifiers,
    })
    return
  }

  if (msg.action === 'down') {
    await cdp.send('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x,
      y,
      button: button === 'none' ? 'left' : button,
      clickCount: msg.clickCount ?? 1,
      modifiers,
    })
    return
  }

  if (msg.action === 'up') {
    await cdp.send('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x,
      y,
      button: button === 'none' ? 'left' : button,
      clickCount: msg.clickCount ?? 1,
      modifiers,
    })
    return
  }

  if (msg.action === 'wheel') {
    await cdp.send('Input.dispatchMouseEvent', {
      type: 'mouseWheel',
      x,
      y,
      deltaX: msg.deltaX ?? 0,
      deltaY: msg.deltaY ?? 0,
      modifiers,
    })
  }
}

export async function dispatchKeyEvent(cdp: CDPSession, msg: KeyMsg): Promise<void> {
  const modifiers = msg.modifiers ?? 0
  const key = msg.key
  const code = msg.code || key
  const vk = virtualKeyCode(key)
  const isPrintable = key.length === 1 && (modifiers & 2) === 0 && (modifiers & 4) === 0 && (modifiers & 8) === 0

  if (msg.action === 'keyDown') {
    await cdp.send('Input.dispatchKeyEvent', {
      type: isPrintable ? 'keyDown' : 'rawKeyDown',
      key,
      code,
      windowsVirtualKeyCode: vk,
      nativeVirtualKeyCode: vk,
      modifiers,
      ...(isPrintable ? { text: msg.text ?? key, unmodifiedText: key } : {}),
      ...(key === 'Enter' ? { text: '\r' } : {}),
    })
    return
  }

  await cdp.send('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key,
    code,
    windowsVirtualKeyCode: vk,
    nativeVirtualKeyCode: vk,
    modifiers,
  })
}

export async function dispatchInsertText(cdp: CDPSession, text: string): Promise<void> {
  if (!text) return
  await cdp.send('Input.insertText', { text })
}
