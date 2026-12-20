import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WebSocket } from 'ws'
import { apply } from '../lib/index.js'
import { PILOT_TOOL_NAMES } from '../src/host/pilot-tools.ts'
import { decodeScreencastFrame, WS_PATH } from '../src/shared/protocol.ts'

const tempDshHome = mkdtempSync(join(tmpdir(), 'dpb-smoke-ai-'))
process.env.DSH_HOME = tempDshHome

const SEARCH_HTML = `<!doctype html>
<html>
<head><meta charset="utf-8"><title>AI Search Portal</title></head>
<body style="margin:0;padding:24px;font-family:sans-serif;background:#111827;color:#f9fafb;">
  <h1>Search Portal</h1>
  <input id="q" aria-label="搜索关键词" placeholder="输入关键词" style="width:240px;height:36px;font-size:15px;" />
  <button id="go" style="height:38px;padding:0 16px;margin-left:8px;">搜索</button>
  <div id="results" style="margin-top:24px;"></div>
  <script>
    const q = document.getElementById('q');
    const go = document.getElementById('go');
    const results = document.getElementById('results');
    go.addEventListener('click', () => {
      const val = q.value.trim();
      results.innerHTML = '<a id="detail-link" href="/detail?q=' + encodeURIComponent(val) + '" style="color:#60a5fa;font-size:18px;">查看结果：' + val + '</a>';
    });
  </script>
</body>
</html>`

const DETAIL_HTML = `<!doctype html>
<html>
<head><meta charset="utf-8"><title>Detail Page</title></head>
<body style="margin:0;padding:24px;font-family:sans-serif;background:#0f172a;color:#f8fafc;height:2200px;">
  <h1 id="heading">Detail Ready</h1>
  <p>Long content for scroll verification.</p>
  <button id="key-btn" style="margin-top:20px;">Test Key</button>
  <script>
    window.__lastKey = '';
    window.addEventListener('keydown', (e) => { window.__lastKey = e.key; });
  </script>
</body>
</html>`

const CAPTCHA_HTML = `<!doctype html>
<html>
<head><meta charset="utf-8"><title>Just a moment...</title></head>
<body style="margin:0;padding:24px;font-family:sans-serif;background:#111827;color:#f9fafb;">
  <div class="cf-turnstile" style="width:300px;height:65px;">Cloudflare verification</div>
</body>
</html>`

const exactRoutes = new Map()
const upgradeRoutes = new Map()
const tools = new Map()
const cleanups = []

const server = createServer((req, res) => {
  const url = new URL(req.url || '/', 'http://127.0.0.1')
  if (url.pathname === '/search') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end(SEARCH_HTML)
    return
  }
  if (url.pathname === '/detail') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end(DETAIL_HTML)
    return
  }
  if (url.pathname === '/captcha') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end(CAPTCHA_HTML)
    return
  }
  const route = exactRoutes.get(url.pathname)
  if (route) {
    void route.handler(req, res, { kind: 'smoke-test' })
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
  inject(_deps, cb) {
    cb(ctx)
    return () => {}
  },
  tools: {
    register(def) {
      tools.set(def.name, def)
      return () => tools.delete(def.name)
    },
  },
  effect(fn) {
    const cleanup = fn()
    if (typeof cleanup === 'function') cleanups.push(cleanup)
    return () => {}
  },
}

apply(ctx)

const execCtx = {
  signal: new AbortController().signal,
  agent: { session: { id: 'ai-smoke-session' } },
}

async function runTool(name, args) {
  const def = tools.get(name)
  assert.ok(def, `tool ${name} not registered`)
  return def.execute(args, execCtx)
}

try {
  assert.equal(tools.size, PILOT_TOOL_NAMES.length)

  // Connect WS observer to verify cursor_event, hud_state, and binary frames
  const ws = new WebSocket(`ws://127.0.0.1:${port}${WS_PATH}`)
  ws.binaryType = 'arraybuffer'
  const cursorEvents = []
  const hudPhases = []
  let attached = false
  let frameCount = 0

  ws.on('message', (data, isBinary) => {
    if (isBinary) {
      const decoded = decodeScreencastFrame(new Uint8Array(data))
      if (decoded) {
        frameCount += 1
        ws.send(JSON.stringify({ type: 'frame_ack', seq: decoded.seq }))
      }
      return
    }
    const msg = JSON.parse(data.toString('utf8'))
    if (msg.type === 'attached') attached = true
    if (msg.type === 'cursor_event') cursorEvents.push(msg.cursor)
    if (msg.type === 'hud_state') hudPhases.push(msg.hud.phase)
  })

  await new Promise((resolve, reject) => {
    ws.once('open', resolve)
    ws.once('error', reject)
  })

  ws.send(JSON.stringify({
    type: 'attach',
    sessionId: 'ai-smoke-session',
    tabId: 'pilot-main',
    width: 800,
    height: 600,
    dpr: 1,
  }))
  const waitStart = Date.now()
  while (!attached) {
    if (Date.now() - waitStart > 15_000) throw new Error('Timed out waiting for WS attached')
    await new Promise((r) => setTimeout(r, 30))
  }

  // 1. open
  const openRes = await runTool('pilot_browser_open', { url: `${origin}/search` })
  assert.equal(openRes.title, 'AI Search Portal')

  // 2. snapshot
  const snap1 = await runTool('pilot_browser_snapshot', {})
  assert.match(snap1.formattedText, /\[e1\].*搜索关键词/)
  assert.match(snap1.formattedText, /\[e2\].*搜索/)

  // 3. type Chinese text into [e1]
  const typeRes = await runTool('pilot_browser_type', { ref: 'e1', text: '智能浏览器', clear: true })
  assert.equal(typeRes.typed, true)

  // 4. click [e2] search button
  const click1 = await runTool('pilot_browser_click', { ref: 'e2' })
  assert.equal(click1.clicked, true)

  // 5. wait for dynamically rendered result text
  const waitRes = await runTool('pilot_browser_wait', { text: '查看结果：智能浏览器' })
  assert.equal(waitRes.satisfied, true)

  // 6. snapshot again -> find detail link [e3]
  const snap2 = await runTool('pilot_browser_snapshot', {})
  assert.match(snap2.formattedText, /查看结果：智能浏览器/)
  const linkMatch = /\[(e\d+)\]\s+link\s+"查看结果：智能浏览器"/.exec(snap2.formattedText)
  assert.ok(linkMatch, 'expected detail link ref in snapshot')
  const linkRef = linkMatch[1]

  // 7. hover then click detail link
  const hoverRes = await runTool('pilot_browser_hover', { ref: linkRef })
  assert.equal(hoverRes.hovered, true)
  await runTool('pilot_browser_click', { ref: linkRef })
  await runTool('pilot_browser_wait', { urlContains: '/detail' })

  // 8. scroll down
  const scrollRes = await runTool('pilot_browser_scroll', { direction: 'down', amount: 500 })
  assert.ok(scrollRes.scrollY > 0, `expected scrollY > 0, got ${scrollRes.scrollY}`)

  // 9. press key + eval
  await runTool('pilot_browser_press', { key: 'Escape' })
  const evalRes = await runTool('pilot_browser_eval', { expression: 'window.__lastKey' })
  assert.equal(JSON.parse(evalRes.resultJson), 'Escape')

  // 10. tabs management
  const tabNew = await runTool('pilot_browser_tabs', { action: 'new', tabId: 'tab-2', url: `${origin}/search` })
  assert.equal(tabNew.tabs.length, 2)
  await runTool('pilot_browser_tabs', { action: 'switch', tabId: 'pilot-main' })
  const tabClose = await runTool('pilot_browser_tabs', { action: 'close', tabId: 'tab-2' })
  assert.equal(tabClose.tabs.length, 1)

  // 11. request_human
  const humanRes = await runTool('pilot_browser_request_human', { reason: '请完成登录验证' })
  assert.equal(humanRes.status, 'waiting_human')

  // 12. Emergency Stop cancellation: abort({ kind: 'user' }) must reject immediately with exact reason
  const cancelAc = new AbortController()
  const cancelCause = { kind: 'user' }
  const waitDef = tools.get('pilot_browser_wait')
  const tCancel0 = Date.now()
  setTimeout(() => cancelAc.abort(cancelCause), 100)
  await assert.rejects(
    waitDef.execute({ ms: 10_000 }, { signal: cancelAc.signal, agent: { session: { id: 'ai-smoke-session' } } }),
    (err) => err === cancelCause,
  )
  assert.ok(Date.now() - tCancel0 < 1500, 'emergency stop cancellation must settle immediately')

  // Verify WS received cursor_events, hud_phases, and screencast frames
  await new Promise((r) => setTimeout(r, 150))
  const actions = new Set(cursorEvents.map((c) => c.action))
  assert.ok(actions.has('move'), 'expected move cursor_event')
  assert.ok(actions.has('click'), 'expected click cursor_event')
  assert.ok(actions.has('type'), 'expected type cursor_event')
  assert.ok(actions.has('hover'), 'expected hover cursor_event')
  assert.ok(actions.has('scroll'), 'expected scroll cursor_event')
  assert.ok(actions.has('hide'), 'expected hide cursor_event')
  assert.ok(hudPhases.includes('observing'), 'expected observing hud phase')
  assert.ok(hudPhases.includes('acting'), 'expected acting hud phase')
  assert.ok(hudPhases.includes('waiting_human'), 'expected waiting_human hud phase')
  assert.ok(frameCount > 0, 'expected screencast frames')

  // 13. DSH 0.3.0 session sync: exec.agent.id + subscribe_reveal + late sidebar attach + followActive
  const revealWs = new WebSocket(`ws://127.0.0.1:${port}${WS_PATH}`)
  const revealEvents = []
  revealWs.on('message', (data, isBin) => {
    if (isBin) return
    const msg = JSON.parse(data.toString('utf8'))
    if (msg.type === 'reveal_tab') revealEvents.push(msg)
  })
  await new Promise((resolve, reject) => {
    revealWs.once('open', resolve)
    revealWs.once('error', reject)
  })
  revealWs.send(JSON.stringify({ type: 'subscribe_reveal' }))

  const dsh030Exec = {
    signal: new AbortController().signal,
    agent: { id: 'dsh-030-session', session: {} },
  }
  const openDef = tools.get('pilot_browser_open')
  const clickDef = tools.get('pilot_browser_click')
  await openDef.execute({ url: `${origin}/search` }, dsh030Exec)
  await new Promise((r) => setTimeout(r, 120))
  assert.equal(revealEvents.length, 1, 'expected reveal_tab on first open in conversation')
  assert.equal(revealEvents[0].sessionId, 'dsh-030-session')

  // Second open in same conversation must NOT re-emit reveal_tab
  await openDef.execute({ url: `${origin}/detail` }, dsh030Exec)
  await new Promise((r) => setTimeout(r, 80))
  assert.equal(revealEvents.length, 1, 'expected reveal_tab only once per conversation')

  // Late sidebar attach with a UI-generated tabId + followActive adopts AI tab and syncs live
  const lateWs = new WebSocket(`ws://127.0.0.1:${port}${WS_PATH}`)
  lateWs.binaryType = 'arraybuffer'
  let lateAttached = null
  const lateNavs = []
  const lateCursors = []
  let lateFrames = 0
  lateWs.on('message', (data, isBin) => {
    if (isBin) {
      const dec = decodeScreencastFrame(new Uint8Array(data))
      if (dec) {
        lateFrames += 1
        lateWs.send(JSON.stringify({ type: 'frame_ack', seq: dec.seq }))
      }
      return
    }
    const msg = JSON.parse(data.toString('utf8'))
    if (msg.type === 'attached') lateAttached = msg
    if (msg.type === 'nav_state') lateNavs.push(msg.navState)
    if (msg.type === 'cursor_event') lateCursors.push(msg.cursor)
  })
  await new Promise((resolve, reject) => {
    lateWs.once('open', resolve)
    lateWs.once('error', reject)
  })
  lateWs.send(JSON.stringify({
    type: 'attach',
    sessionId: 'dsh-030-session',
    tabId: 'ui-generated-tab-id',
    followActive: true,
    width: 800,
    height: 600,
    dpr: 1,
  }))
  const lateStart = Date.now()
  while (!lateAttached) {
    if (Date.now() - lateStart > 10_000) throw new Error('Timed out waiting for lateWs attached')
    await new Promise((r) => setTimeout(r, 30))
  }
  assert.equal(lateAttached.tabId, 'pilot-main', 'should adopt AI live tab')
  assert.match(lateAttached.navState.url, /\/detail$/)
  assert.ok(lateAttached.cursor, 'should receive initial AI cursor snapshot on attach')

  // Subsequent AI navigate & click must stream live to the already-open sidebar
  await openDef.execute({ url: `${origin}/search` }, dsh030Exec)
  await clickDef.execute({ x: 120, y: 120 }, dsh030Exec)
  // Open a new tab and verify followActive rebinds lateWs automatically
  await openDef.execute({ url: `${origin}/detail`, newTab: true, tabId: 'ai-tab-2' }, dsh030Exec)
  await new Promise((r) => setTimeout(r, 200))
  assert.ok(lateNavs.some((n) => n.url.endsWith('/search')), 'expected live nav_state for subsequent AI navigation')
  assert.ok(lateCursors.some((c) => c.action === 'click'), 'expected live click cursor_event')
  assert.ok(lateFrames > 0, 'expected live screencast frames on adopted sidebar')

  // 14. Auto CAPTCHA detection pauses AI and surfaces waiting_human
  const captchaExec = {
    signal: new AbortController().signal,
    agent: { id: 'captcha-session', session: {} },
  }
  const captchaRes = await openDef.execute({ url: `${origin}/captcha` }, captchaExec)
  assert.equal(captchaRes.captchaDetected?.kind, 'cloudflare', 'expected cloudflare captchaDetected')

  lateWs.close()
  revealWs.close()
  ws.close()
  console.log(
    `[smoke-ai] ALL 11 TOOLS PASSED: cursorEvents=${cursorEvents.length}, hudEvents=${hudPhases.length}, frames=${frameCount}`,
  )
} finally {
  for (const cleanup of cleanups.reverse()) {
    await cleanup()
  }
  await new Promise((resolve) => server.close(resolve))
  rmSync(tempDshHome, { recursive: true, force: true })
}
