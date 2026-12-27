import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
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

const DIALOG_HTML = `<!doctype html>
<html>
<head><meta charset="utf-8"><title>Dialog Click Test</title></head>
<body style="margin:0;padding:24px;font-family:sans-serif;background:#111827;color:#f9fafb;">
  <button id="alert-btn" style="width:160px;height:44px;" onclick="alert('hello from click')">Trigger Alert</button>
</body>
</html>`

const CANVAS_HTML = `<!doctype html>
<html>
<head><meta charset="utf-8"><title>Canvas Curve Test</title></head>
<body style="margin:0;padding:24px;background:#ffffff;">
  <canvas id="pad" width="400" height="300" role="img" aria-label="Drawing Pad" style="border:1px solid #333;display:block;"></canvas>
  <script>
    const canvas = document.getElementById('pad');
    const ctx = canvas.getContext('2d');
    ctx.lineWidth = 4;
    ctx.strokeStyle = '#e11d48';
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    window.__drawStats = { downs: 0, movesWithBtn: 0, ups: 0 };
    let drawing = false;
    const pos = (e) => {
      const r = canvas.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    canvas.addEventListener('pointerdown', (e) => {
      drawing = true;
      window.__drawStats.downs += 1;
      const p = pos(e);
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!drawing) return;
      if (e.buttons === 1) window.__drawStats.movesWithBtn += 1;
      const p = pos(e);
      ctx.lineTo(p.x, p.y);
      ctx.stroke();
    });
    window.addEventListener('pointerup', () => {
      if (drawing) {
        drawing = false;
        window.__drawStats.ups += 1;
      }
    });
    window.__countPaintedPixels = () => {
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      let count = 0;
      for (let i = 3; i < data.length; i += 4) if (data[i] > 0) count += 1;
      return count;
    };
  </script>
</body>
</html>`

const V3_HTML = `<!doctype html>
<html>
<head><meta charset="utf-8"><title>V3 Features Lab</title></head>
<body style="margin:0;padding:24px;font-family:sans-serif;background:#0f172a;color:#f8fafc;">
  <main>
    <h1>V3 Lab</h1>
    <p>${'Unrelated introductory prose about history and design tokens. '.repeat(25)}</p>
    <h2>Quantum Billing</h2>
    <p>Billing cycles reset every 30 days with automatic invoice PDF generation.</p>
    <p>${'More trailing documentation unrelated to billing or uploads. '.repeat(25)}</p>
    <select id="plan">
      <option value="free">Free Plan</option>
      <option value="pro">Pro Plan</option>
    </select>
    <input id="uploader" type="file" />
    <div id="shadow-host"></div>
  </main>
  <script>
    const host = document.getElementById('shadow-host');
    const root = host.attachShadow({ mode: 'open' });
    const sbtn = document.createElement('button');
    sbtn.id = 'shadow-btn';
    sbtn.textContent = 'Shadow Action';
    sbtn.onclick = () => { document.title = 'Shadow Clicked'; };
    root.appendChild(sbtn);
    console.error('V3 deliberate console error');
    fetch('/missing-404').catch(() => {});
  </script>
</body>
</html>`

const SPA_DELAY_HTML = `<!doctype html>
<html>
<head><meta charset="utf-8"><title>SPA Delay Test</title></head>
<body style="margin:0;padding:24px;font-family:sans-serif;background:#0f172a;color:#f8fafc;">
  <div id="app"></div>
  <script>
    setTimeout(() => {
      document.getElementById('app').innerHTML =
        '<h1>Hydrated SPA Heading</h1><p>This content arrived after initial domcontentloaded.</p><button id="spa-btn">Launch Workspace</button>';
    }, 180);
  </script>
</body>
</html>`

const PHASE2_HTML = `<!doctype html>
<html>
<head><meta charset="utf-8"><title>Phase 2 Lab</title></head>
<body style="margin:0;padding:24px;font-family:sans-serif;background:#111827;color:#f9fafb;">
  <h1>Phase 2 Lab</h1>
  <button id="keep-btn" onclick="window.__keepClicks = (window.__keepClicks || 0) + 1">Keep Action</button>
  <button id="heal-btn" onclick="window.__healClicks = (window.__healClicks || 0) + 1">Self Heal Target</button>
  <button id="text-btn" onclick="window.__textClicks = (window.__textClicks || 0) + 1">Direct Text Click</button>
  <a id="to-spa" href="/spa-delay" style="margin-left:12px;color:#60a5fa;">Go To SPA</a>
  <div id="dyn"></div>
  <script>
    window.__keepClicks = 0;
    window.__healClicks = 0;
    window.__textClicks = 0;
    window.__addButtons = () => {
      const d = document.getElementById('dyn');
      d.innerHTML = '<button id="new-btn">Dynamic Added</button>';
    };
    window.__replaceHealBtn = () => {
      const oldBtn = document.getElementById('heal-btn');
      oldBtn.outerHTML = '<button id="heal-btn-v2" onclick="window.__healClicks += 1">Self Heal Target</button>';
    };
  </script>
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
  if (url.pathname === '/dialog-click') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end(DIALOG_HTML)
    return
  }
  if (url.pathname === '/canvas') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end(CANVAS_HTML)
    return
  }
  if (url.pathname === '/v3') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end(V3_HTML)
    return
  }
  if (url.pathname === '/spa-delay') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end(SPA_DELAY_HTML)
    return
  }
  if (url.pathname === '/phase2') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end(PHASE2_HTML)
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

  // 1. open (includes compact snapshot by default)
  const openRes = await runTool('pilot_browser_open', { url: `${origin}/search` })
  assert.equal(openRes.title, 'AI Search Portal')
  assert.ok(typeof openRes.snapshot === 'string', 'expected default compact snapshot on pilot_browser_open')
  assert.match(openRes.snapshot, /\[e1\].*搜索关键词/)
  assert.match(openRes.snapshot, /\[e2\].*搜索/)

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
  const dsh030Reveals = revealEvents.filter((e) => e.sessionId === 'dsh-030-session')
  assert.equal(dsh030Reveals.length, 1, 'expected reveal_tab on first open in conversation')
  assert.equal(dsh030Reveals[0].sessionId, 'dsh-030-session')

  // Second open in same conversation turn must NOT re-emit reveal_tab
  await openDef.execute({ url: `${origin}/detail` }, dsh030Exec)
  await new Promise((r) => setTimeout(r, 80))
  assert.equal(revealEvents.filter((e) => e.sessionId === 'dsh-030-session').length, 1, 'expected reveal_tab only once per turn')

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

  // 15. v0.3 verification: zero data-dpb-ref pollution, Shadow DOM, stale ref rejection, read(query), screenshot(annotate), batch, interact, diagnostics
  const v3Exec = { signal: new AbortController().signal, agent: { id: 'v3-session', session: {} } }
  await openDef.execute({ url: `${origin}/v3` }, v3Exec)
  const v3Snap = await tools.get('pilot_browser_snapshot').execute({}, v3Exec)
  assert.match(v3Snap.formattedText, /SnapshotRev: #/)
  // Zero DOM mutation check
  const mutatedCount = await tools.get('pilot_browser_eval').execute({ expression: 'document.querySelectorAll("[data-dpb-ref]").length' }, v3Exec)
  assert.equal(JSON.parse(mutatedCount.resultJson), 0, 'snapshot must NOT inject data-dpb-ref attributes')
  // Shadow DOM button discovered
  const shadowMatch = /\[(e\d+)\].*Shadow Action/.exec(v3Snap.formattedText)
  assert.ok(shadowMatch, `expected Shadow Action button in snapshot:\n${v3Snap.formattedText}`)
  // Read(query) filters relevant section and saves tokens
  const readRes = await tools.get('pilot_browser_read').execute({ query: 'invoice PDF billing', maxChars: 600 }, v3Exec)
  assert.match(readRes.markdown, /invoice PDF/i)
  assert.ok(readRes.savedPercent >= 50, `expected >=50% token savings, got ${readRes.savedPercent}%`)
  // Annotated screenshot cleans up overlay
  const shotRes = await tools.get('pilot_browser_screenshot').execute({ annotate: true }, v3Exec)
  assert.ok(existsSync(shotRes.path), 'expected annotated screenshot saved')
  const overlayLeft = await tools.get('pilot_browser_eval').execute({ expression: 'Boolean(document.getElementById("__dpb_som_overlay__"))' }, v3Exec)
  assert.equal(JSON.parse(overlayLeft.resultJson), false, 'SoM overlay must be removed after screenshot')
  // Diagnostics captures console error & 404 fetch (with response body)
  const diagRes = await tools.get('pilot_browser_diagnostics').execute({ onlyErrors: true, includeResponseBodies: true }, v3Exec)
  assert.ok(diagRes.consoleCount >= 1, 'expected console error captured')
  assert.ok(diagRes.networkCount >= 1, 'expected 404 network error captured')
  assert.match(diagRes.report, /body:\s*Not found/i, `expected 404 response body in diagnostics report:\n${diagRes.report}`)
  // interact select_option & upload & download_list
  const selectMatch = /\[(e\d+)\]\s+combobox/.exec(v3Snap.formattedText)
  assert.ok(selectMatch, 'expected <select> combobox in snapshot')
  const selRes = await tools.get('pilot_browser_interact').execute({ action: 'select_option', ref: selectMatch[1], value: 'pro' }, v3Exec)
  assert.equal(selRes.ok, true)
  const planVal = await tools.get('pilot_browser_eval').execute({ expression: 'document.getElementById("plan").value' }, v3Exec)
  assert.equal(JSON.parse(planVal.resultJson), 'pro')
  const sampleFile = join(tempDshHome, 'upload-sample.txt')
  writeFileSync(sampleFile, 'hello v0.3', 'utf8')
  const fileMatch = /\[(e\d+)\].*uploader|\[(e\d+)\]\s+button\s+"选择文件"/.exec(v3Snap.formattedText)
  if (fileMatch) {
    const upRef = fileMatch[1] || fileMatch[2]
    const upRes = await tools.get('pilot_browser_interact').execute({ action: 'upload', ref: upRef, files: [sampleFile] }, v3Exec)
    assert.equal(upRes.ok, true)
  }
  const dlList = await tools.get('pilot_browser_interact').execute({ action: 'download_list' }, v3Exec)
  assert.equal(dlList.ok, true)
  // batch clicks shadow button, checks title change via observed, and returns snapshot when requested
  const batchRes = await tools.get('pilot_browser_batch').execute({
    steps: [
      { action: 'click', ref: shadowMatch[1] },
      { action: 'wait', ms: 50 },
    ],
    withSnapshot: true,
  }, v3Exec)
  assert.equal(batchRes.completed, 2)
  assert.ok(typeof batchRes.snapshot === 'string' && batchRes.snapshot.includes('SnapshotRev: #'), 'expected snapshot on batch withSnapshot:true')
  const sTitle = await tools.get('pilot_browser_eval').execute({ expression: 'document.title' }, v3Exec)
  assert.equal(JSON.parse(sTitle.resultJson), 'Shadow Clicked')
  // Stale ref rejected after navigation (includeSnapshot: false so refMap is empty)
  await openDef.execute({ url: `${origin}/search`, includeSnapshot: false }, v3Exec)
  await assert.rejects(
    clickDef.execute({ ref: shadowMatch[1] }, v3Exec),
    /未找到引用元素/,
  )

  // 16. Clicking a button that triggers window.alert MUST return quickly instead of hanging
  const dlgExec = { signal: new AbortController().signal, agent: { id: 'dlg-session', session: {} } }
  await openDef.execute({ url: `${origin}/dialog-click` }, dlgExec)
  const dlgSnap = await tools.get('pilot_browser_snapshot').execute({}, dlgExec)
  const alertBtnMatch = /\[(e\d+)\].*Trigger Alert/.exec(dlgSnap.formattedText)
  assert.ok(alertBtnMatch, 'expected Trigger Alert button ref')
  const tDlg0 = Date.now()
  const dlgClickRes = await clickDef.execute({ ref: alertBtnMatch[1] }, dlgExec)
  const dlgElapsed = Date.now() - tDlg0
  assert.ok(dlgElapsed < 3500, `alert click must not hang (took ${dlgElapsed}ms)`)
  assert.match(dlgClickRes.observed || '', /dialog\(alert/i, `expected dialog in observed, got: ${dlgClickRes.observed}`)

  // 17. pilot_browser_draw_curve paints a smooth curve on <canvas> with buttons=1
  const canvasExec = { signal: new AbortController().signal, agent: { id: 'canvas-session', session: {} } }
  await openDef.execute({ url: `${origin}/canvas` }, canvasExec)
  const drawRes = await tools.get('pilot_browser_draw_curve').execute({
    strokes: [
      {
        mode: 'catmull_rom',
        points: [
          { x: 40, y: 180 },
          { x: 140, y: 60 },
          { x: 260, y: 240 },
          { x: 360, y: 120 },
        ],
      },
      {
        mode: 'cubic',
        points: [
          { x: 60, y: 220 },
          { x: 150, y: 100 },
          { x: 250, y: 280 },
          { x: 340, y: 180 },
        ],
      },
    ],
    stepDelayMs: 4,
  }, canvasExec)
  assert.equal(drawRes.drew, true)
  assert.equal(drawRes.strokeCount, 2)
  assert.ok(drawRes.totalPoints >= 40)
  const statsJson = await tools.get('pilot_browser_eval').execute({ expression: 'window.__drawStats' }, canvasExec)
  const stats = JSON.parse(statsJson.resultJson)
  assert.equal(stats.downs, 2, 'expected 2 pointerdown events')
  assert.equal(stats.ups, 2, 'expected 2 pointerup events')
  assert.ok(stats.movesWithBtn >= 20, `expected >=20 pointermove with buttons=1, got ${stats.movesWithBtn}`)
  const pxJson = await tools.get('pilot_browser_eval').execute({ expression: 'window.__countPaintedPixels()' }, canvasExec)
  const painted = JSON.parse(pxJson.resultJson)
  assert.ok(painted > 500, `expected >500 painted canvas pixels, got ${painted}`)

  // 18. Phase 2: SPA smart settle on open
  const p2Exec = { signal: new AbortController().signal, agent: { id: 'phase2-session', session: {} } }
  const spaOpen = await openDef.execute({ url: `${origin}/spa-delay` }, p2Exec)
  assert.match(spaOpen.snapshot || '', /Launch Workspace/, 'expected open() to wait briefly for empty SPA hydration')

  // 19. Phase 2: diff snapshot preserves unchanged refs, ref self-healing on DOM replace, direct text targeting, domStable wait
  const p2Open = await openDef.execute({ url: `${origin}/phase2` }, p2Exec)
  const keepMatch = /\[(e\d+)\].*Keep Action/.exec(p2Open.snapshot || '')
  const healMatch = /\[(e\d+)\].*Self Heal Target/.exec(p2Open.snapshot || '')
  assert.ok(keepMatch && healMatch, `expected Keep/Heal refs in phase2 open snapshot:\n${p2Open.snapshot}`)
  const keepRef = keepMatch[1]
  const healRef = healMatch[1]

  await tools.get('pilot_browser_eval').execute({ expression: 'window.__addButtons()' }, p2Exec)
  const diffSnap = await tools.get('pilot_browser_snapshot').execute({ mode: 'diff' }, p2Exec)
  assert.match(diffSnap.formattedText, /diff vs #/, 'expected diff snapshot header')
  assert.match(diffSnap.formattedText, /Dynamic Added/, 'expected newly added button in diff snapshot')

  // Unchanged ref remains clickable after diff snapshot
  await clickDef.execute({ ref: keepRef }, p2Exec)
  const keepClicks = JSON.parse((await tools.get('pilot_browser_eval').execute({ expression: 'window.__keepClicks' }, p2Exec)).resultJson)
  assert.equal(keepClicks, 1, 'expected unchanged ref to remain clickable after diff snapshot')

  // Self-healing ref after same-page DOM node replacement
  await tools.get('pilot_browser_eval').execute({ expression: 'window.__replaceHealBtn()' }, p2Exec)
  await clickDef.execute({ ref: healRef }, p2Exec)
  const healClicks = JSON.parse((await tools.get('pilot_browser_eval').execute({ expression: 'window.__healClicks' }, p2Exec)).resultJson)
  assert.equal(healClicks, 1, 'expected self-healed ref click to succeed after DOM replacement')

  // Direct text targeting without ref
  await clickDef.execute({ text: 'Direct Text Click', role: 'button' }, p2Exec)
  const textClicks = JSON.parse((await tools.get('pilot_browser_eval').execute({ expression: 'window.__textClicks' }, p2Exec)).resultJson)
  assert.equal(textClicks, 1, 'expected direct text click to succeed')

  // wait with domStableMs + withSnapshot
  const stableWait = await tools.get('pilot_browser_wait').execute({ domStableMs: 120, withSnapshot: true }, p2Exec)
  assert.equal(stableWait.satisfied, true)
  assert.ok(typeof stableWait.snapshot === 'string' && stableWait.snapshot.includes('SnapshotRev: #'))

  // click triggering SPA navigation with withSnapshot auto-waits for hydration
  const spaNavClick = await clickDef.execute({ text: 'Go To SPA', withSnapshot: true }, p2Exec)
  assert.match(spaNavClick.snapshot || '', /Launch Workspace/, 'expected click(withSnapshot) on URL change to settle SPA content')

  lateWs.close()
  revealWs.close()
  ws.close()
  console.log(
    `[smoke-ai] ALL ${PILOT_TOOL_NAMES.length} TOOLS PASSED: cursorEvents=${cursorEvents.length}, hudEvents=${hudPhases.length}, frames=${frameCount}, paintedPx=${painted}`,
  )
} finally {
  for (const cleanup of cleanups.reverse()) {
    await cleanup()
  }
  await new Promise((resolve) => server.close(resolve))
  rmSync(tempDshHome, { recursive: true, force: true })
}
