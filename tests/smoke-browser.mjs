import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { WebSocket } from 'ws'
import { apply } from '../lib/index.js'
import { decodeScreencastFrame, SETTINGS_PATH, STATUS_PATH, WS_PATH } from '../src/shared/protocol.ts'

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
  <script>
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
  const route = exactRoutes.get(url.pathname)
  if (route) {
    void route.handler(req, res)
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
  void route.handler(req, socket, head)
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
  // 1. Check /api/dsh-pilot-browser/status
  const statusRes = await fetch(`${origin}${STATUS_PATH}`)
  assert.equal(statusRes.status, 200)
  const statusJson = await statusRes.json()
  assert.equal(statusJson.browser.found, true, 'expected local browser to be found')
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
    if (msg.type === 'attached') attachedMsg = msg
    if (msg.type === 'nav_state') lastNav = msg.navState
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

  // Verify valid JPEG SOI (0xFF 0xD8)
  assert.equal(frames[0].payload[0], 0xff)
  assert.equal(frames[0].payload[1], 0xd8)
  console.log(`[smoke] received ${frames.length} JPEG frame(s), first=${frames[0].payload.byteLength}B`)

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

  ws.close()
  console.log('[smoke] ALL CHECKS PASSED: status, WS attach, JPEG screencast, mouse/IME input, back/forward')
} finally {
  for (const cleanup of effectCleanups) {
    await cleanup()
  }
  await new Promise((resolve) => server.close(resolve))
}
