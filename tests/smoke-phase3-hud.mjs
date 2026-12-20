import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WebSocket } from 'ws'
import { apply } from '../lib/index.js'
import { WS_PATH } from '../src/shared/protocol.ts'

const tempDshHome = mkdtempSync(join(tmpdir(), 'dpb-smoke-hud-'))
process.env.DSH_HOME = tempDshHome

const PAGE_HTML = `<!doctype html>
<html>
<head><meta charset="utf-8"><title>HUD Takeover Test</title></head>
<body style="margin:0;padding:24px;background:#111827;color:#fff;">
  <button id="btn" style="width:140px;height:40px;">Continue</button>
</body>
</html>`

const exactRoutes = new Map()
const upgradeRoutes = new Map()
const tools = new Map()
const listeners = new Map()
const cleanups = []

const server = createServer((req, res) => {
  const url = new URL(req.url || '/', 'http://127.0.0.1')
  if (url.pathname === '/page') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end(PAGE_HTML)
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
  on(event, fn) {
    listeners.set(event, fn)
    return () => listeners.delete(event)
  },
  effect(fn) {
    const cleanup = fn()
    if (typeof cleanup === 'function') cleanups.push(cleanup)
    return () => {}
  },
}

apply(ctx)

const followups = []
const sessionId = 'hud-smoke-session'
const mockAgent = {
  id: sessionId,
  session: { id: sessionId },
  followup(msg) {
    followups.push(msg)
  },
}

const execCtx = {
  signal: new AbortController().signal,
  agent: mockAgent,
}

async function runTool(name, args) {
  return tools.get(name).execute(args, execCtx)
}

try {
  listeners.get('agent/created')({ agent: mockAgent })

  // 1. Session subscriber WS for reveal_tab
  const sessionWs = new WebSocket(`ws://127.0.0.1:${port}${WS_PATH}`)
  const revealEvents = []
  sessionWs.on('message', (data, isBinary) => {
    if (isBinary) return
    const msg = JSON.parse(data.toString('utf8'))
    if (msg.type === 'reveal_tab') revealEvents.push(msg)
  })
  await new Promise((r) => sessionWs.once('open', r))
  sessionWs.send(JSON.stringify({ type: 'subscribe_session', sessionId }))

  // 2. Tab WS for hud_state & action_log
  const tabWs = new WebSocket(`ws://127.0.0.1:${port}${WS_PATH}`)
  let attached = false
  const hudEvents = []
  const actionLogs = []
  tabWs.on('message', (data, isBinary) => {
    if (isBinary) return
    const msg = JSON.parse(data.toString('utf8'))
    if (msg.type === 'attached') attached = true
    if (msg.type === 'hud_state') hudEvents.push(msg.hud)
    if (msg.type === 'action_log') actionLogs.push(msg.entries)
  })
  await new Promise((r) => tabWs.once('open', r))
  tabWs.send(JSON.stringify({ type: 'attach', sessionId, tabId: 'pilot-main', width: 800, height: 600, dpr: 1 }))

  const t0 = Date.now()
  while (!attached) {
    if (Date.now() - t0 > 15_000) throw new Error('Timed out waiting for attach')
    await new Promise((r) => setTimeout(r, 30))
  }

  // 3. Open page -> verify reveal_tab and action_log
  await runTool('pilot_browser_open', { url: `${origin}/page` })
  await runTool('pilot_browser_snapshot', {})
  await new Promise((r) => setTimeout(r, 120))
  assert.ok(revealEvents.length >= 1, 'expected reveal_tab event')
  assert.ok(actionLogs.length >= 2, 'expected action_log updates')

  // 4. Emit agent/status running + thinking stream -> verify HUD shows "正在深度思考…"
  listeners.get('agent/status')({ agent: mockAgent, status: 'running' })
  listeners.get('agent/assistant-stream')({
    agent: mockAgent,
    frame: { kind: 'chunk', chunk: { type: 'thinking', thinking: '准备点击 Continue 按钮' } },
  })
  await new Promise((r) => setTimeout(r, 80))
  assert.ok(
    hudEvents.some((h) => h.phase === 'thinking' && h.label.includes('正在深度思考')),
    'expected thinking HUD event',
  )

  // 5. User takeover pauses concurrent AI click until resume_ai
  tabWs.send(JSON.stringify({ type: 'takeover' }))
  await new Promise((r) => setTimeout(r, 80))
  assert.ok(hudEvents.some((h) => h.phase === 'paused_by_user'), 'expected paused_by_user HUD')

  let clickFinished = false
  const clickPromise = runTool('pilot_browser_click', { ref: 'e1' }).then((res) => {
    clickFinished = true
    return res
  })
  await new Promise((r) => setTimeout(r, 200))
  assert.equal(clickFinished, false, 'AI click must remain paused while user took over')

  tabWs.send(JSON.stringify({ type: 'resume_ai' }))
  const clickRes = await clickPromise
  assert.equal(clickRes.clicked, true, 'AI click must complete after resume_ai')

  // 6. request_human -> resume_ai triggers agent.followup
  await runTool('pilot_browser_request_human', { reason: '请完成扫码登录' })
  tabWs.send(JSON.stringify({ type: 'resume_ai', note: '已登录' }))
  await new Promise((r) => setTimeout(r, 120))
  assert.equal(followups.length, 1, 'expected agent.followup after waiting_human handback')
  assert.match(followups[0].content[0].text, /已登录/)

  // 7. agent/status idle
  listeners.get('agent/status')({ agent: mockAgent, status: 'idle' })
  await new Promise((r) => setTimeout(r, 80))
  assert.equal(hudEvents[hudEvents.length - 1].phase, 'idle')

  tabWs.close()
  sessionWs.close()
  console.log(
    `[smoke-hud] ALL PHASE 3 CHECKS PASSED: reveals=${revealEvents.length}, hudEvents=${hudEvents.length}, actionLogs=${actionLogs.length}, followups=${followups.length}`,
  )
} finally {
  for (const cleanup of cleanups.reverse()) {
    await cleanup()
  }
  await new Promise((resolve) => server.close(resolve))
  rmSync(tempDshHome, { recursive: true, force: true })
}
