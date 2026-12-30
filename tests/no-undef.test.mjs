import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

// Browser/runtime globals that oxlint reports as undefined without a globals config.
const GLOBALS = new Set([
  'AbortController', 'AbortSignal', 'Blob', 'BroadcastChannel', 'cancelAnimationFrame', 'clearInterval',
  'clearTimeout', 'console', 'crypto', 'CustomEvent', 'document', 'DOMException', 'Element', 'EventSource',
  'fetch', 'File', 'FileReader', 'FormData', 'Image', 'localStorage', 'MutationObserver', 'navigator', 'Node',
  'performance', 'requestAnimationFrame', 'ResizeObserver', 'self', 'sessionStorage', 'setInterval', 'setTimeout',
  'TextDecoder', 'TextEncoder', 'URL', 'URLSearchParams', 'window', 'Worker', 'XMLHttpRequest', 'alert', 'confirm',
  'prompt', 'atob', 'btoa', 'history', 'location', 'getComputedStyle', 'matchMedia', 'queueMicrotask',
  'structuredClone', 'IntersectionObserver', 'HTMLElement', 'Event', 'DOMParser', 'OffscreenCanvas',
  'createImageBitmap', 'requestIdleCallback', 'cancelIdleCallback', 'caches', 'indexedDB', 'screen', 'globalThis',
  'process', 'Buffer', 'WebSocket', 'MessageChannel', 'ClipboardItem', 'DataTransfer', 'ImageData',
])

test('src has no references to undeclared variables (no-undef)', () => {
  const bin = path.join(ROOT, 'node_modules', 'oxlint', 'bin', 'oxlint')
  const res = spawnSync(process.execPath, [bin, '-D', 'no-undef', 'src'], { cwd: ROOT, encoding: 'utf8' })
  assert.equal(res.error, undefined, String(res.error))
  const out = (res.stdout || '') + (res.stderr || '')
  const re = /(src[\\/][^\r\n:]+):(\d+):\d+: error eslint\(no-undef\): '([^']+)'/g
  const bad = []
  for (const m of out.matchAll(re)) {
    if (!GLOBALS.has(m[3])) bad.push(m[1] + ':' + m[2] + ' ' + m[3])
  }
  assert.deepEqual(bad, [], 'Undeclared identifiers:\n' + bad.join('\n'))
})

test('Viewport and ModelViewer subscribe to modelStats, materials and activeMaterialId', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'components', 'Viewport.jsx'), 'utf8')
  const viewport = src.slice(src.indexOf('function Viewport('), src.indexOf('function useFitCamera('))
  const modelViewer = src.slice(src.indexOf('function ModelViewer('), src.indexOf('function StonesModel('))
  assert.ok(viewport.length > 0 && modelViewer.length > 0)
  for (const key of ['modelStats', 'materials', 'activeMaterialId']) {
    assert.match(viewport, new RegExp('const ' + key + ' = useStore\\('), 'Viewport must read ' + key + ' from the store')
  }
  for (const key of ['materials', 'activeMaterialId']) {
    assert.match(modelViewer, new RegExp('const ' + key + ' = useStore\\('), 'ModelViewer must read ' + key + ' from the store')
  }
})

test('every useStore selector in src references an existing store field or action', () => {
  const store = fs.readFileSync(path.join(ROOT, 'src', 'store.js'), 'utf8')
  const keys = new Set()
  for (const m of store.matchAll(/^\s{2}([A-Za-z0-9_]+):/gm)) keys.add(m[1])
  assert.ok(keys.has('meshCheck') && keys.has('modelStats') && keys.has('clearCompare'))
  const bad = []
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) { walk(full); continue }
      if (!/\.(?:jsx?|mjs)$/.test(entry.name)) continue
      const text = fs.readFileSync(full, 'utf8')
      for (const m of text.matchAll(/useStore\(\(s\) => s\.([A-Za-z0-9_]+)\)/g)) {
        if (!keys.has(m[1])) bad.push(`${path.relative(ROOT, full)}: s.${m[1]}`)
      }
      for (const m of text.matchAll(/useStore\.getState\(\)\.([A-Za-z0-9_]+)/g)) {
        if (!keys.has(m[1])) bad.push(`${path.relative(ROOT, full)}: getState().${m[1]}`)
      }
    }
  }
  walk(path.join(ROOT, 'src'))
  assert.deepEqual(bad, [], 'Unknown store keys:\n' + bad.join('\n'))
})

test('ModelWorkspace main component calls no hooks after early returns', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'pages', 'ModelWorkspace.jsx'), 'utf8').replace(/\r\n/g, '\n')
  const start = src.indexOf('export default function ModelWorkspace')
  const end = src.indexOf('\nfunction PanelTabs', start)
  assert.ok(start >= 0 && end > start)
  const body = src.slice(start, end)
  const earlyReturn = body.search(/\n  if \(!model[^\n]*\) \{\n    return \(/)
  assert.ok(earlyReturn > 0, 'expected a top-level loading early return')
  const tail = body.slice(earlyReturn)
  const hooks = [...tail.matchAll(/\n  (use[A-Z][A-Za-z]*)\(/g)].map((m) => m[1])
  assert.deepEqual(hooks, [], 'Hooks after early return:\n' + hooks.join('\n'))
})
