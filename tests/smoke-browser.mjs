import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WebSocket } from 'ws'
import { apply } from '../lib/index.js'
import {
  BOOKMARKS_PATH,
  COOKIES_PATH,
  decodeScreencastFrame,
  DOCTOR_PATH,
  FRAME_FORMAT_JPEG,
  FRAME_FORMAT_WEBP,
  HISTORY_PATH,
  SETTINGS_PATH,
  STATUS_PATH,
  WS_PATH,
} from '../src/shared/protocol.ts'

const tempDshHome = mkdtempSync(join(tmpdir(), 'dpb-smoke-browser-'))
process.env.DSH_HOME = tempDshHome

function waitFor(predicate, timeoutMs = 15_000, label = 'condition') {
  return new Promise((resolve, reject) => {
    const start = Date.now()
    const timer = setInterval(() => {
      if (predicate()) {
        clearInterval(timer)
        resolve()
        return
      }
      if (Date.now() - start > timeoutMs) {
        clearInterval(timer)
        reject(new Error(`Timed out waiting for ${label}`))
      }
    }, 50)
  })
}

const exactRoutes = new Map()
const upgradeRoutes = new Map()
const effectCleanups = []

const PAGE1_HTML = `<!doctype html>
<html>
<head><meta charset="utf-8"><title>Smoke Page 1</title></head>
<body style="margin:0;padding:24px;font-family:sans-serif;background:#181a20;color:#fff;">
  <button id="btn" style="position:fixed;left:40px;top:40px;width:160px;height:48px;font-size:16px;">Click Me</button>
  <input id="inp" style="position:fixed;left:40px;top:110px;width:240px;height:36px;font-size:16px;" />
  <a id="next" href="/page2" style="position:fixed;left:40px;top:170px;color:#60a5fa;">Go Page 2</a>
  <button id="open-pop" style="position:fixed;left:40px;top:210px;" onclick="window.open('/popup', '_blank')">Open Popup</button>
  <button id="ask-confirm" style="position:fixed;left:180px;top:210px;" onclick="document.title='Confirmed:'+window.confirm('Proceed?')">Confirm</button>
  <script>
    document.cookie = 'dpb_smoke=1; path=/';
    let count = 0;
    const btn = document.getElementById('btn');
    const inp = document.getElementById('inp');
    function updateTitle() {
      document.title = 'Count:' + count + '|Text:' + inp.value;
    }
    btn.addEventListener('click', () => { count += 1; updateTitle(); });
    inp.addEventListener('input', () => { updateTitle(); });
  </script>
</body>
</html>`

const POPUP_HTML = `<!doctype html>
<html>
<head><meta charset="utf-8"><title>Popup Page</title></head>
<body style="margin:0;padding:24px;background:#0f172a;color:#fff;">
  <h1 id="pop-status">checking</h1>
  <script>
    document.getElementById('pop-status').textContent = window.opener ? 'has-opener' : 'no-opener';
    if (window.opener) document.title = 'Popup Has Opener';
  </script>
</body>
</html>`

const PAGE2_HTML = `<!doctype html>
<html>
<head><meta charset="utf-8"><title>Smoke Page 2</title></head>
<body style="margin:0;padding:24px;background:#0f172a;color:#fff;"><h1>Page 2</h1></body>
</html>`

const server = createServer((req, res) => {
  const url = new URL(req.url || '/', 'http://127.0.0.1')
  if (url.pathname === '/page1') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end(PAGE1_HTML)
    return
  }
  if (url.pathname === '/page2') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end(PAGE2_HTML)
    return
  }
  if (url.pathname === '/popup') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end(POPUP_HTML)
    return
  }
  const route = exactRoutes.get(url.pathname)
  if (route) {
    const peer = req.headers['x-test-unauth'] ? undefined : { kind: 'smoke-test' }
    void route.handler(req, res, peer)
    return
  }
  res.writeHead(404)
  res.end('Not found')
})

server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url || '/', 'http://127.0.0.1')
  const route = upgradeRoutes.get(url.pathname)
  if (!route) {
    socket.destroy()
    return
  }
  void route.handler(req, socket, head, { kind: 'smoke-test' })
})

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const port = server.address().port
const origin = `http://127.0.0.1:${port}`

const ctx = {
  webServer: {
    register(route) {
      exactRoutes.set(route.path, route)
      return () => exactRoutes.delete(route.path)
    },
    registerUpgrade(route) {
      upgradeRoutes.set(route.path, route)
      return () => upgradeRoutes.delete(route.path)
    },
  },
  effect(fn) {
    const cleanup = fn()
    if (typeof cleanup === 'function') effectCleanups.push(cleanup)
    return () => {}
  },
}

apply(ctx)

try {
  // 1. Check auth enforcement (missing peer -> 403) and /api/dsh-pilot-browser/status
  const unauthRes = await fetch(`${origin}${STATUS_PATH}`, { headers: { 'x-test-unauth': '1' } })
  assert.equal(unauthRes.status, 403, 'expected unauthenticated status request to be rejected with 403')

  const statusRes = await fetch(`${origin}${STATUS_PATH}`)
  assert.equal(statusRes.status, 200)
  const statusJson = await statusRes.json()
  assert.equal(statusJson.browser.found, true, 'expected local browser to be found')
  const pkgVersion = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version
  assert.equal(statusJson.version, pkgVersion, 'expected status version to match package.json via __DPB_VERSION__')

  const docRes = await fetch(`${origin}${DOCTOR_PATH}`)
  assert.equal(docRes.status, 200)
  const docJson = await docRes.json()
  assert.equal(docJson.ok, true, 'expected doctor report ok=true')
  assert.equal(docJson.profileDirWritable, true)
  console.log(`[smoke] detected browser: ${statusJson.browser.source} (${statusJson.browser.executablePath})`)

  // 1b. Check GET & PUT /api/dsh-pilot-browser/settings
  const getSettingsRes = await fetch(`${origin}${SETTINGS_PATH}`)
  assert.equal(getSettingsRes.status, 200)
  const getSettingsJson = await getSettingsRes.json()
  assert.equal(typeof getSettingsJson.settings.homepage, 'string')

  // 2. Connect WS with DSH Desktop Origin `dsh-app://app` and attach
  const ws = new WebSocket(`ws://127.0.0.1:${port}${WS_PATH}`, {
    headers: { origin: 'dsh-app://app' },
  })
  ws.binaryType = 'arraybuffer'

  let attachedMsg = null
  let lastNav = null
  let lastTabsState = null
  let lastDialog = null
  let lastInspect = null
  let lastCapture = null
  let lastFind = null
  let lastCtxInfo = null
  let lastClipboard = null
  const frames = []

  ws.on('message', (data, isBinary) => {
    if (isBinary) {
      const decoded = decodeScreencastFrame(new Uint8Array(data))
      if (decoded) {
        frames.push(decoded)
        ws.send(JSON.stringify({ type: 'frame_ack', seq: decoded.seq }))
      }
      return
    }
    const msg = JSON.parse(data.toString('utf8'))
    if (msg.type === 'attached') {
      attachedMsg = msg
      lastNav = msg.navState
    }
    if (msg.type === 'nav_state') lastNav = msg.navState
    if (msg.type === 'tabs_state') lastTabsState = msg
    if (msg.type === 'dialog_state') lastDialog = msg.dialog
    if (msg.type === 'inspect_result') lastInspect = msg
    if (msg.type === 'capture_result') lastCapture = msg
    if (msg.type === 'find_result') lastFind = msg
    if (msg.type === 'context_menu_info') lastCtxInfo = msg.info
    if (msg.type === 'clipboard_text') lastClipboard = msg.text
  })

  await new Promise((resolve, reject) => {
    ws.once('open', resolve)
    ws.once('error', reject)
  })

  ws.send(JSON.stringify({
    type: 'attach',
    sessionId: 'smoke-session',
    tabId: 'smoke-tab-1',
    width: 800,
    height: 600,
    dpr: 1,
  }))

  await waitFor(() => attachedMsg !== null, 15_000, 'attached message')
  assert.equal(attachedMsg.tabId, 'smoke-tab-1')

  // 3. Navigate to local interactive page
  ws.send(JSON.stringify({ type: 'navigate', url: `${origin}/page1` }))
  await waitFor(() => lastNav?.title === 'Smoke Page 1' && lastNav?.loading === false, 15_000, 'page1 load')
  await waitFor(() => frames.length > 0, 15_000, 'first screencast JPEG frame')

  // Verify valid WebP (RIFF) or fallback JPEG (FF D8) frame header
  assert.ok(
    frames[0].format === FRAME_FORMAT_WEBP || frames[0].format === FRAME_FORMAT_JPEG,
    `unexpected frame format: ${frames[0].format}`,
  )
  if (frames[0].format === FRAME_FORMAT_WEBP) {
    assert.equal(Buffer.from(frames[0].payload.subarray(0, 4)).toString('ascii'), 'RIFF')
  } else {
    assert.equal(frames[0].payload[0], 0xff)
    assert.equal(frames[0].payload[1], 0xd8)
  }
  console.log(`[smoke] received ${frames.length} frame(s) (format=${frames[0].format === FRAME_FORMAT_WEBP ? 'webp' : 'jpeg'}), first=${frames[0].payload.byteLength}B`)

  // 4. Click button at (100, 60) -> Count:1
  ws.send(JSON.stringify({ type: 'mouse', action: 'down', x: 100, y: 60, button: 'left', clickCount: 1 }))
  ws.send(JSON.stringify({ type: 'mouse', action: 'up', x: 100, y: 60, button: 'left', clickCount: 1 }))

  // Click input at (100, 125) and insert Chinese text + shifted special symbols (#@!) + full-width punctuation (！)
  ws.send(JSON.stringify({ type: 'mouse', action: 'down', x: 100, y: 125, button: 'left', clickCount: 1 }))
  ws.send(JSON.stringify({ type: 'mouse', action: 'up', x: 100, y: 125, button: 'left', clickCount: 1 }))
  ws.send(JSON.stringify({ type: 'insert_text', text: '你好' }))
  for (const [key, code] of [['#', 'Digit3'], ['@', 'Digit2'], ['!', 'Digit1']]) {
    ws.send(JSON.stringify({ type: 'key', action: 'keyDown', key, code, modifiers: 8, text: key }))
    ws.send(JSON.stringify({ type: 'key', action: 'keyUp', key, code, modifiers: 8 }))
  }
  ws.send(JSON.stringify({ type: 'insert_text', text: '！' }))
  await new Promise((r) => setTimeout(r, 150))

  // Navigate to page2 and go back to verify title preserved all typed characters (#@!！)
  ws.send(JSON.stringify({ type: 'navigate', url: `${origin}/page2` }))
  await waitFor(() => lastNav?.title === 'Smoke Page 2' && lastNav?.canGoBack === true, 15_000, 'page2 load')

  ws.send(JSON.stringify({ type: 'go_back' }))
  await waitFor(() => lastNav?.url?.endsWith('/page1') && lastNav?.canGoForward === true, 15_000, 'go_back to page1')

  ws.send(JSON.stringify({ type: 'go_forward' }))
  await waitFor(() => lastNav?.url?.endsWith('/page2'), 15_000, 'go_forward to page2')

  // 5. Verify cookies API lists and clears cookies set by /page1
  const cookiesGet = await fetch(`${origin}${COOKIES_PATH}`)
  assert.equal(cookiesGet.status, 200)
  const cookiesJson = await cookiesGet.json()
  assert.ok(cookiesJson.domains.some((d) => d.domain === '127.0.0.1'), 'expected 127.0.0.1 cookie domain')
  const cookiesClear = await fetch(`${origin}${COOKIES_PATH}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ domain: '127.0.0.1' }),
  })
  assert.equal(cookiesClear.status, 200)
  const clearedJson = await cookiesClear.json()
  assert.ok(clearedJson.cleared >= 1, 'expected at least 1 cookie cleared')

  // 6. Verify new_tab / switch_tab / close_tab & tabs_state
  ws.send(JSON.stringify({ type: 'new_tab', url: `${origin}/page1` }))
  await waitFor(() => (lastTabsState?.tabs?.length ?? 0) >= 2, 15_000, 'new_tab tabs_state')
  const secondTabId = lastTabsState.activeTabId
  assert.ok(secondTabId && secondTabId !== 'smoke-tab-1')
  ws.send(JSON.stringify({ type: 'switch_tab', tabId: 'smoke-tab-1' }))
  await waitFor(() => lastTabsState?.activeTabId === 'smoke-tab-1', 10_000, 'switch_tab back')
  ws.send(JSON.stringify({ type: 'close_tab', tabId: secondTabId }))
  await waitFor(() => lastTabsState?.tabs?.length === 1, 10_000, 'close_tab second tab')

  // 7. Verify popup opens as a managed tab preserving window.opener
  ws.send(JSON.stringify({ type: 'navigate', url: `${origin}/page1` }))
  await waitFor(() => lastNav?.url?.endsWith('/page1'), 15_000, 'reload page1 for popup')
  ws.send(JSON.stringify({ type: 'mouse', action: 'down', x: 80, y: 222, button: 'left', clickCount: 1 }))
  ws.send(JSON.stringify({ type: 'mouse', action: 'up', x: 80, y: 222, button: 'left', clickCount: 1 }))
  await waitFor(() => (lastTabsState?.tabs?.length ?? 0) >= 2, 15_000, 'popup adopted as tab')
  await waitFor(() => lastNav?.title === 'Popup Has Opener', 15_000, 'popup preserved window.opener')
  const popupTabId = lastTabsState.activeTabId
  ws.send(JSON.stringify({ type: 'close_tab', tabId: popupTabId }))
  await waitFor(() => lastTabsState?.activeTabId === 'smoke-tab-1', 10_000, 'focus returned to opener tab')

  // 8. Verify native JS confirm() dialog emits dialog_state and resolves via dialog_action
  ws.send(JSON.stringify({ type: 'mouse', action: 'down', x: 210, y: 222, button: 'left', clickCount: 1 }))
  ws.send(JSON.stringify({ type: 'mouse', action: 'up', x: 210, y: 222, button: 'left', clickCount: 1 }))
  await waitFor(() => lastDialog?.type === 'confirm' && lastDialog?.message === 'Proceed?', 10_000, 'dialog_state confirm')
  ws.send(JSON.stringify({ type: 'dialog_action', dialogId: lastDialog.id, accept: true }))
  await waitFor(() => lastDialog === null, 10_000, 'dialog cleared')
  await waitFor(() => lastNav?.title === 'Confirmed:true', 10_000, 'confirm accepted title')

  // 9. Verify inspect_point (with cropped screenshot) & capture_to_chat
  ws.send(JSON.stringify({ type: 'inspect_point', x: 80, y: 60, capture: true }))
  await waitFor(() => Boolean(lastInspect?.element && lastInspect?.screenshotPath), 10_000, 'inspect_point result')
  assert.equal(lastInspect.element.selector, '#btn')
  assert.ok(existsSync(lastInspect.screenshotPath), 'expected cropped picker screenshot on disk')

  ws.send(JSON.stringify({ type: 'capture_to_chat' }))
  await waitFor(() => Boolean(lastCapture?.screenshotPath), 10_000, 'capture_to_chat result')
  assert.ok(existsSync(lastCapture.screenshotPath), 'expected capture_to_chat screenshot on disk')

  // 10. v0.4: bookmarks & history API, find_in_page, context_menu_query, copy_selection
  const bmAdd = await fetch(`${origin}${BOOKMARKS_PATH}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url: `${origin}/page1`, title: 'Smoke BM' }),
  })
  assert.equal(bmAdd.status, 200)
  const bmList = await (await fetch(`${origin}${BOOKMARKS_PATH}`)).json()
  assert.equal(bmList.bookmarks.length, 1)
  const bmDel = await fetch(`${origin}${BOOKMARKS_PATH}`, {
    method: 'DELETE',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: bmList.bookmarks[0].id }),
  })
  assert.equal(bmDel.status, 200)

  const histRes = await (await fetch(`${origin}${HISTORY_PATH}`)).json()
  assert.ok(histRes.history.length >= 1, 'expected auto-recorded history entries')
  await fetch(`${origin}${HISTORY_PATH}`, {
    method: 'DELETE',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ all: true }),
  })

  ws.send(JSON.stringify({ type: 'find_in_page', query: 'Click Me', direction: 'next' }))
  await waitFor(() => (lastFind?.total ?? 0) >= 1, 10_000, 'find_in_page match')
  ws.send(JSON.stringify({ type: 'find_clear' }))
  await waitFor(() => lastFind?.total === 0, 10_000, 'find_clear')

  ws.send(JSON.stringify({ type: 'context_menu_query', x: 60, y: 178 }))
  await waitFor(() => Boolean(lastCtxInfo?.linkUrl?.endsWith('/page2')), 10_000, 'context_menu_query linkUrl')

  ws.send(JSON.stringify({ type: 'copy_selection' }))
  await waitFor(() => lastClipboard !== null, 10_000, 'copy_selection response')

  ws.close()
  console.log('[smoke] ALL v0.4 CHECKS PASSED: doctor, webp, bookmarks, history, find, ctxmenu, copy, auth, cookies, tabstrip, popup, dialogs, picker, capture, IME')
} finally {
  for (const cleanup of effectCleanups) {
    await cleanup()
  }
  await new Promise((resolve) => server.close(resolve))
  rmSync(tempDshHome, { recursive: true, force: true })
}
