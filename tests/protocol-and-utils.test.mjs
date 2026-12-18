import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

import {
  decodeScreencastFrame,
  encodeScreencastFrame,
  FRAME_FORMAT_JPEG,
} from '../src/shared/protocol.ts'
import { normalizeAddressInput, extractHostLabel } from '../src/host/url-utils.ts'
import { detectLocalBrowser } from '../src/host/browser-detect.ts'

const here = dirname(fileURLToPath(import.meta.url))
const root = dirname(here)

test('normalizeAddressInput handles URLs, bare domains, localhost, search, and blocked schemes', () => {
  assert.deepEqual(normalizeAddressInput('https://github.com/deepseek-ai'), {
    ok: true,
    url: 'https://github.com/deepseek-ai',
  })
  assert.deepEqual(normalizeAddressInput('github.com'), {
    ok: true,
    url: 'https://github.com/',
  })
  assert.deepEqual(normalizeAddressInput('localhost:3000/app'), {
    ok: true,
    url: 'http://localhost:3000/app',
  })
  const search = normalizeAddressInput('deepseek harness plugin')
  assert.equal(search.ok, true)
  if (search.ok) {
    assert.match(search.url, /^https:\/\/www\.bing\.com\/search\?q=/)
  }

  for (const bad of ['file:///etc/passwd', 'javascript:alert(1)', 'chrome://settings', 'data:text/html,hi']) {
    const res = normalizeAddressInput(bad)
    assert.equal(res.ok, false, `expected ${bad} to be rejected`)
  }
})

test('extractHostLabel returns hostname or fallback', () => {
  assert.equal(extractHostLabel('https://github.com/LeafRider058'), 'github.com')
  assert.equal(extractHostLabel(''), 'Pilot Browser')
})

test('screencast binary frame encode/decode round-trip', () => {
  const payload = new Uint8Array([0xff, 0xd8, 0x01, 0x02, 0xff, 0xd9])
  const encoded = encodeScreencastFrame(FRAME_FORMAT_JPEG, 42, 800, 600, payload)
  const decoded = decodeScreencastFrame(encoded)
  assert.ok(decoded)
  assert.equal(decoded.format, FRAME_FORMAT_JPEG)
  assert.equal(decoded.seq, 42)
  assert.equal(decoded.width, 800)
  assert.equal(decoded.height, 600)
  assert.deepEqual(Array.from(decoded.payload), Array.from(payload))
})

test('detectLocalBrowser finds a local browser on this machine', () => {
  const result = detectLocalBrowser()
  assert.equal(result.found, true)
  assert.ok(result.executablePath && result.executablePath.length > 0)
})

test('built lib/client.js loads via __ModuleLoader__ and registers DSH sidebar seats', () => {
  const clientCode = readFileSync(join(root, 'lib', 'client.js'), 'utf8')
  let loadedModule = null

  const mockWindow = {
    __ModuleLoader__: {
      load(entry) {
        loadedModule = entry
      },
    },
  }

  const sandbox = {
    window: mockWindow,
    globalThis: mockWindow,
    console,
    setTimeout,
    clearTimeout,
    URL,
  }

  vm.runInNewContext(clientCode, sandbox, { filename: 'lib/client.js' })
  assert.ok(loadedModule, 'expected __ModuleLoader__.load to be called')
  assert.equal(loadedModule.id, 'dsh-pilot-browser')

  const mockReact = {
    useState: (v) => [typeof v === 'function' ? v() : v, () => {}],
    useEffect: () => {},
    useRef: (v) => ({ current: v }),
    useSyncExternalStore: (_sub, snap) => snap(),
  }
  const mockJsx = {
    jsx: () => null,
    jsxs: () => null,
    Fragment: Symbol('Fragment'),
  }

  const exports = loadedModule.factory((id) => {
    if (id === 'react') return mockReact
    if (id === 'react/jsx-runtime') return mockJsx
    throw new Error(`Unexpected require: ${id}`)
  })

  assert.equal(exports.name, 'dsh-pilot-browser')
  assert.deepEqual(Array.from(exports.inject), ['slots', 'sidebarRight', 'sidebarRightTabs'])
  assert.equal(typeof exports.apply, 'function')

  const registeredTabs = []
  const registeredSlots = []
  const disposers = []

  const mockCtx = {
    sidebarRightTabs: {
      register(def) {
        registeredTabs.push(def)
        return () => { registeredTabs.pop() }
      },
    },
    slots: {
      inject(_name, factory) {
        return factory()
      },
      register(opts, comp) {
        registeredSlots.push({ opts, comp })
        return () => {}
      },
    },
    effect(fn) {
      const cleanup = fn()
      if (typeof cleanup === 'function') disposers.push(cleanup)
      return () => {}
    },
  }

  exports.apply(mockCtx)
  assert.equal(registeredTabs.length, 1)
  assert.equal(registeredTabs[0].id, 'dsh-pilot-browser')
  assert.equal(registeredTabs[0].kind, 'pilot-browser')
  assert.equal(registeredSlots.length, 2)
  assert.deepEqual(
    registeredSlots.map((s) => s.opts.name),
    ['sidebar.right.pane.tab', 'sidebar.right.pane.tab.title'],
  )

  for (const dispose of disposers) dispose()
  assert.equal(registeredTabs.length, 0)
})
