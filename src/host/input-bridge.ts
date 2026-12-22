/** CDP Input Bridge: translates mouse, wheel, keyboard, and IME text events for a ManagedTab. */

import type { CDPSession } from 'playwright-core'
import type { ClientMessage, MouseButtonKind } from '../shared/protocol.ts'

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

const CODE_TO_VK: Readonly<Record<string, number>> = {
  Digit0: 48,
  Digit1: 49,
  Digit2: 50,
  Digit3: 51,
  Digit4: 52,
  Digit5: 53,
  Digit6: 54,
  Digit7: 55,
  Digit8: 56,
  Digit9: 57,
  KeyA: 65,
  KeyB: 66,
  KeyC: 67,
  KeyD: 68,
  KeyE: 69,
  KeyF: 70,
  KeyG: 71,
  KeyH: 72,
  KeyI: 73,
  KeyJ: 74,
  KeyK: 75,
  KeyL: 76,
  KeyM: 77,
  KeyN: 78,
  KeyO: 79,
  KeyP: 80,
  KeyQ: 81,
  KeyR: 82,
  KeyS: 83,
  KeyT: 84,
  KeyU: 85,
  KeyV: 86,
  KeyW: 87,
  KeyX: 88,
  KeyY: 89,
  KeyZ: 90,
  Space: 32,
  Numpad0: 96,
  Numpad1: 97,
  Numpad2: 98,
  Numpad3: 99,
  Numpad4: 100,
  Numpad5: 101,
  Numpad6: 102,
  Numpad7: 103,
  Numpad8: 104,
  Numpad9: 105,
  NumpadMultiply: 106,
  NumpadAdd: 107,
  NumpadSubtract: 109,
  NumpadDecimal: 110,
  NumpadDivide: 111,
  NumpadEnter: 13,
  Semicolon: 186,
  Equal: 187,
  Comma: 188,
  Minus: 189,
  Period: 190,
  Slash: 191,
  Backquote: 192,
  BracketLeft: 219,
  Backslash: 220,
  BracketRight: 221,
  Quote: 222,
  IntlBackslash: 226,
}

function clampCoord(val: number, max: number): number {
  if (!Number.isFinite(val)) return 0
  return Math.max(0, Math.min(max, Math.round(val)))
}

function virtualKeyCode(key: string, code?: string): number {
  if (key in SPECIAL_KEY_CODES) return SPECIAL_KEY_CODES[key]
  if (code && code in CODE_TO_VK) return CODE_TO_VK[code]
  if (/^[a-zA-Z0-9]$/.test(key)) return key.toUpperCase().charCodeAt(0)
  return 0
}

function buttonToMask(button: MouseButtonKind): number {
  if (button === 'left') return 1
  if (button === 'right') return 2
  if (button === 'middle') return 4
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
      buttons: msg.buttons ?? buttonToMask(button),
      modifiers,
    })
    return
  }

  if (msg.action === 'down') {
    const effectiveButton = button === 'none' ? 'left' : button
    await cdp.send('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x,
      y,
      button: effectiveButton,
      buttons: msg.buttons ?? buttonToMask(effectiveButton),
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
      buttons: msg.buttons ?? 0,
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
  const vk = virtualKeyCode(key, code)
  const hasAlt = (modifiers & 1) !== 0
  const hasCtrl = (modifiers & 2) !== 0
  const hasMeta = (modifiers & 4) !== 0
  // Allow Shift (bit 8) and AltGr (Ctrl+Alt) printable characters, while treating Ctrl/Meta/Alt shortcuts as non-printable.
  const isShortcut = hasMeta || (hasCtrl && !hasAlt) || (hasAlt && !hasCtrl)
  const printableText = msg.text ?? (key.length === 1 ? key : '')

  if (msg.action === 'keyDown') {
    if (!isShortcut && printableText.length > 0) {
      const hasNonAscii = [...printableText].some((ch) => ch.charCodeAt(0) > 0x7f)
      if (printableText.length > 1 || hasNonAscii) {
        await cdp.send('Input.insertText', { text: printableText })
        return
      }
      await cdp.send('Input.dispatchKeyEvent', {
        type: 'keyDown',
        key,
        code,
        windowsVirtualKeyCode: vk,
        nativeVirtualKeyCode: vk,
        modifiers,
        text: printableText,
        unmodifiedText: printableText,
      })
      return
    }

    await cdp.send('Input.dispatchKeyEvent', {
      type: 'rawKeyDown',
      key,
      code,
      windowsVirtualKeyCode: vk,
      nativeVirtualKeyCode: vk,
      modifiers,
      ...(key === 'Enter' ? { text: '\r' } : {}),
    })
    return
  }

  const keyHasNonAscii = [...key].some((ch) => ch.charCodeAt(0) > 0x7f)
  if (keyHasNonAscii && vk === 0) return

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
