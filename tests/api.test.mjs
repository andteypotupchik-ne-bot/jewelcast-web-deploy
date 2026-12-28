import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import http from 'node:http'
import crypto from 'node:crypto'
import { generateTotp } from '../server/twofactor.mjs'
import { crc32 } from '../server/archive.mjs'
import { CAPTCHA_GLYPHS, CAPTCHA_PIXEL_SIZE } from '../server/captcha.mjs'
import { decodePreviewBuffer } from '../src/previewCodec.js'
import { fileURLToPath } from 'node:url'

function decodePreviewResponse(bytes, viewerToken) {
  return Buffer.from(decodePreviewBuffer(new Uint8Array(bytes), viewerToken, 'jc1'))
}

function assertPreviewGeometry(bytes, viewerToken, original) {
  const decoded = decodePreviewResponse(bytes, viewerToken)
  const header = decoded.subarray(0, 80).toString('ascii').trim()
  assert.match(header, /^JewelCast preview \| visitor:/)
  assert.ok(header.includes('link:'))
  assert.deepEqual(decoded.subarray(80), original.subarray(80))
  return decoded
}

function assertPublicWatermark(headers, bytes, visitor, token) {
  const header = bytes.subarray(0, 80).toString('ascii').trim()
  const downloadId = headers.get('x-jewelcast-download-id') || ''
  assert.match(downloadId, /^[a-f0-9]{12}$/)
  assert.equal(
    header,
    `JewelCast STL | visitor:${String(visitor).slice(0, 16)} | link:${String(token).slice(0, 8)} | dl:${downloadId}`,
  )
}

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

// Разбирает пиксельные глифы тестовой капчи так же, как это мог бы сделать OCR:
// проверяем, что картинка действительно кодирует ответ и его можно ввести.
function solveCaptcha(dataUrl) {
  assert.match(dataUrl, /^data:image\/svg\+xml;base64,/)
  const svg = Buffer.from(dataUrl.split(',')[1], 'base64').toString('utf8')
  const lookup = new Map(Object.entries(CAPTCHA_GLYPHS).map(([char, rows]) => [rows.join(''), char]))
  const groups = [...svg.matchAll(/<g transform="[^"]+" fill="[^"]+">([\s\S]*?)<\/g>/g)]
  let answer = ''
  for (const group of groups) {
    const grid = Array.from({ length: 7 }, () => Array(5).fill('.'))
    for (const rect of group[1].matchAll(/<rect x="([\d.]+)" y="([\d.]+)"/g)) {
      const col = Math.round(Number(rect[1]) / CAPTCHA_PIXEL_SIZE)
      const row = Math.round(Number(rect[2]) / CAPTCHA_PIXEL_SIZE)
      if (row >= 0 && row < 7 && col >= 0 && col < 5) grid[row][col] = '#'
    }
    const char = lookup.get(grid.map((line) => line.join('')).join(''))
    assert.ok(char, 'captcha glyph recognized')
    answer += char
  }
  assert.equal(answer.length, 5)
  return answer
}

async function fetchSolvedCaptcha(base) {
  const response = await fetch(`${base}/api/captcha`)
  assert.equal(response.status, 200)
  assert.match(response.headers.get('cache-control') || '', /no-store/)
  const data = await response.json()
  assert.ok(data.id)
  assert.ok(data.expiresIn > 0)
  assert.match(data.image, /^data:image\/svg\+xml;base64,/)
  const svg = Buffer.from(data.image.split(',')[1], 'base64').toString('utf8')
  assert.match(svg, /^<svg /)
  const answer = solveCaptcha(data.image)
  assert.equal(svg.includes('<text'), false, 'answer is rendered as pixel rects, not text')
  assert.match(svg, /feDisplacementMap/)
  return { id: data.id, answer }
}

function readStoredZipEntries(buffer) {
  let eocd = -1
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 22 - 0xffff); i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) { eocd = i; break }
  }
  assert.ok(eocd >= 0, 'ZIP EOCD not found')
  const total = buffer.readUInt16LE(eocd + 10)
  const centralSize = buffer.readUInt32LE(eocd + 12)
  const centralOffset = buffer.readUInt32LE(eocd + 16)
  assert.equal(centralOffset + centralSize, eocd)
  const entries = new Map()
  let ptr = centralOffset
  for (let index = 0; index < total; index += 1) {
    assert.equal(buffer.readUInt32LE(ptr), 0x02014b50)
    const flags = buffer.readUInt16LE(ptr + 8)
    const method = buffer.readUInt16LE(ptr + 10)
    const crc = buffer.readUInt32LE(ptr + 16)
    const compressedSize = buffer.readUInt32LE(ptr + 20)
    const size = buffer.readUInt32LE(ptr + 24)
    const nameLen = buffer.readUInt16LE(ptr + 28)
    const extraLen = buffer.readUInt16LE(ptr + 30)
    const commentLen = buffer.readUInt16LE(ptr + 32)
    const localOffset = buffer.readUInt32LE(ptr + 42)
    const name = buffer.subarray(ptr + 46, ptr + 46 + nameLen).toString('utf8')
    assert.equal(method, 0)
    assert.equal(flags & 0x0800, 0x0800)
    assert.equal(buffer.readUInt32LE(localOffset), 0x04034b50)
    const localNameLen = buffer.readUInt16LE(localOffset + 26)
    const localExtraLen = buffer.readUInt16LE(localOffset + 28)
    const dataStart = localOffset + 30 + localNameLen + localExtraLen
    const data = buffer.subarray(dataStart, dataStart + compressedSize)
    assert.equal(data.length, size)
    assert.equal(compressedSize, size)
    assert.equal(crc32(data), crc)
    entries.set(name, data)
    ptr += 46 + nameLen + extraLen + commentLen
  }
  assert.equal(ptr, eocd)
  return entries
}

const rawFetch = globalThis.fetch
const viewCookieJar = new Map()

// Тесты браузерных публичных эндпоинтов по умолчанию шлют браузерные заголовки
// и сохраняют HttpOnly-cookie просмотра; для проверки запрета прямых запросов используется rawFetch.
async function fetch(url, options = {}) {
  const href = typeof url === 'string' ? url : String(url?.url || url)
  if (!href.includes('/api/public/')) return rawFetch(url, options)
  const headers = new Headers(options.headers || {})
  if (!headers.has('sec-fetch-site')) headers.set('sec-fetch-site', 'same-origin')
  if (!headers.has('x-visitor-id')) headers.set('x-visitor-id', 'test-default-visitor-0001')
  const existingCookie = headers.get('cookie') || ''
  const viewCookies = [...viewCookieJar.entries()].map(([name, value]) => `${name}=${value}`).join('; ')
  if (viewCookies) headers.set('cookie', existingCookie ? `${existingCookie}; ${viewCookies}` : viewCookies)
  const response = await rawFetch(url, { ...options, headers })
  const setCookies = response.headers.getSetCookie?.() || []
  for (const raw of setCookies) {
    const pair = raw.split(';')[0] || ''
    const index = pair.indexOf('=')
    if (index < 0) continue
    const name = pair.slice(0, index).trim()
    const value = pair.slice(index + 1).trim()
    if (!name.startsWith('jcv_')) continue
    if (value) viewCookieJar.set(name, value)
    else viewCookieJar.delete(name)
  }
  return response
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })
}

async function waitForHealth(base, child, source) {
  const deadline = Date.now() + 15_000
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`Сервер завершился при запуске:\n${source()}`)
    try {
      const response = await fetch(`${base}/api/health`)
      if (response.ok) return
    } catch {
      // сервер ещё стартует
    }
    await new Promise((resolve) => setTimeout(resolve, 80))
  }
  throw new Error(`Сервер не ответил на /api/health:\n${source()}`)
}

async function startServer(extraEnv = {}, existingDataDir = null) {
  const port = await freePort()
  const dataDir = existingDataDir || fs.mkdtempSync(path.join(os.tmpdir(), 'jewelcast-test-'))
  const env = {
    ...process.env,
    PORT: String(port),
    HOST: '127.0.0.1',
    NODE_ENV: 'test',
    JEWELCAST_DATA_DIR: dataDir,
    DATABASE_URL: '',
    TELEGRAM_BOT_TOKEN: '',
    TELEGRAM_AUTO_WEBHOOK: 'false',
    EMAIL_DEV_MODE: '1',
    CAPTCHA_REQUIRED: '',
    TURNSTILE_SITE_KEY: '',
    TURNSTILE_SECRET_KEY: '',
    TURNSTILE_VERIFY_URL: '',
    TURNSTILE_ALLOWED_HOSTNAMES: '',
    ANTI_DDOS: '',
    ANTI_DDOS_IP_PER_MIN: '',
    ANTI_DDOS_GLOBAL_PER_MIN: '',
    ...extraEnv,
  }
  const child = spawn(process.execPath, ['server/index.mjs'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] })
  let logs = ''
  child.stdout.on('data', (chunk) => { logs += chunk })
  child.stderr.on('data', (chunk) => { logs += chunk })
  const base = `http://127.0.0.1:${port}`
  await waitForHealth(base, child, () => logs)
  return {
    base,
    dataDir,
    logs: () => logs,
    async stop() {
      if (child.exitCode === null) {
        const exited = new Promise((resolve) => child.once('exit', resolve))
        child.kill()
        await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 3000))])
      }
      try {
        fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
      } catch {
        // временная папка останется в ОС — не влияет на результат теста
      }
    },
  }
}

async function startTelegramMockApi() {
  const requests = []
  const server = http.createServer((req, res) => {
    const chunks = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => {
      let body = null
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      } catch {
        body = null
      }
      const method = String(req.url || '').split('/').pop()
      requests.push({ method, url: req.url, body })
      res.writeHead(200, { 'Content-Type': 'application/json' })
      if (method === 'getMe') {
        res.end(JSON.stringify({ ok: true, result: { id: 1, is_bot: true, username: 'jc_test_bot' } }))
      } else if (method === 'answerCallbackQuery') {
        res.end(JSON.stringify({ ok: true, result: true }))
      } else {
        res.end(JSON.stringify({ ok: true, result: { message_id: requests.length } }))
      }
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    requests,
    async waitFor(predicate, { from = 0, timeoutMs = 3000 } = {}) {
      const deadline = Date.now() + timeoutMs
      while (Date.now() < deadline) {
        const found = requests.slice(from).find(predicate)
        if (found) return found
        await new Promise((resolve) => setTimeout(resolve, 25))
      }
      return null
    },
    close() {
      return new Promise((resolve) => {
        server.closeAllConnections?.()
        server.close(resolve)
      })
    },
  }
}

function rawHttpRequest(base, { method = 'GET', path = '/', headers = {}, body = null } = {}) {
  const url = new URL(base)
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: url.hostname,
      port: url.port,
      method,
      path,
      headers,
    }, (res) => {
      const chunks = []
      res.on('data', (chunk) => chunks.push(chunk))
      res.on('end', () => resolve({
        status: res.statusCode,
        headers: res.headers,
        text: Buffer.concat(chunks).toString('utf8'),
      }))
    })
    req.on('error', reject)
    if (body) req.write(body)
    req.end()
  })
}

function createClient(base) {
  let cookie = ''
  return {
    get cookie() {
      return cookie
    },
    async request(pathname, options = {}) {
      const headers = { ...options.headers }
      if (options.json !== undefined) headers['Content-Type'] = 'application/json'
      if (cookie) headers.Cookie = cookie
      if (options.origin) headers.Origin = options.origin
      const response = await fetch(`${base}${pathname}`, {
        method: options.method || 'GET',
        headers,
        body: options.json !== undefined ? JSON.stringify(options.json) : options.body,
      })
      const setCookie = response.headers.getSetCookie ? response.headers.getSetCookie() : []
      for (const raw of setCookie) {
        if (!raw.startsWith('jc_sid=')) continue
        const value = raw.split(';')[0]
        cookie = value === 'jc_sid=' ? '' : value
      }
      const text = await response.text()
      let data = null
      try {
        data = text ? JSON.parse(text) : null
      } catch {
        data = null
      }
      return { status: response.status, headers: response.headers, setCookie, text, data }
    },
  }
}

async function openSSE(url, headers) {
  const controller = new AbortController()
  const response = await fetch(url, { headers, signal: controller.signal })
  const frames = []
  const waiters = new Set()
  const notify = () => {
    for (const resolve of waiters) resolve()
    waiters.clear()
  }
  const decoder = new TextDecoder()
  if (response.ok && response.body) {
    const reader = response.body.getReader()
    let buffer = ''
    const pump = (async () => {
      try {
        while (true) {
          const { value, done } = await reader.read()
          if (done) break
          buffer += decoder.decode(value, { stream: true })
          let index
          while ((index = buffer.indexOf('\n\n')) >= 0) {
            const raw = buffer.slice(0, index)
            buffer = buffer.slice(index + 2)
            const line = raw.split('\n').find((item) => item.startsWith('data: '))
            if (!line) continue
            try {
              frames.push(JSON.parse(line.slice(6)))
            } catch {
              // некорректный кадр игнорируем
            }
            notify()
          }
        }
      } catch {
        // соединение прервано (abort или закрытие сервером)
      } finally {
        frames.push({ __closed: true })
        notify()
      }
    })()
    void pump
  } else {
    frames.push({ __closed: true })
  }
  const waitFor = async (predicate, timeoutMs = 3000) => {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      const found = frames.find(predicate)
      if (found) return found
      await new Promise((resolve) => {
        waiters.add(resolve)
        setTimeout(resolve, 50)
      })
    }
    return null
  }
  return {
    response,
    frames,
    waitFor,
    async waitClosed(timeoutMs = 3000) {
      return Boolean(await waitFor((frame) => frame.__closed, timeoutMs))
    },
    close() {
      controller.abort()
    },
  }
}

const VISITOR_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const VISITOR_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const VISITOR_C = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'

function tinyBinaryStl() {
  const buffer = Buffer.alloc(84 + 50)
  buffer.writeUInt32LE(1, 80)
  return buffer
}

async function waitForEmailToken(srv, email, kind, timeoutMs = 3000) {
  const needle = `[email:dev] to=${email} `
  const pattern = new RegExp(`#/${kind}\\?token=([a-f0-9]{64})`)
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const logs = srv.logs()
    const idx = logs.lastIndexOf(needle)
    if (idx >= 0) {
      const match = logs.slice(idx, idx + 2000).match(pattern)
      if (match) return match[1]
    }
    await new Promise((resolve) => setTimeout(resolve, 30))
  }
  return null
}

async function verifyEmailFor(srv, client, email) {
  const token = await waitForEmailToken(srv, email, 'verify-email')
  assert.ok(token, `verification token for ${email}`)
  const verified = await client.request('/api/auth/verify-email', {
    method: 'POST',
    json: { token },
  })
  assert.equal(verified.status, 200)
}

test('backend API: auth, security, SSE and public link flow', async (t) => {
  const server = await startServer({ MAX_MODELS_PER_USER: '3', MAX_PORTFOLIO_WORKS: '2', METRICS_TOKEN: 'test-metrics-token', ADMIN_EMAILS: 'admin@example.test' })
  t.after(() => server.stop())
  const { base } = server

  await t.test('health, metrics, API 404 and security headers work', async () => {
    const health = await fetch(`${base}/api/health`)
    assert.equal(health.status, 200)
    assert.deepEqual(await health.json(), { ok: true, storage: 'local', db: 'local', files: 'local' })
    assert.match(health.headers.get('x-request-id'), /^[0-9a-f-]{36}$/)
    assert.match(health.headers.get('content-security-policy'), /default-src 'self'/)
    const cspHeader = health.headers.get('content-security-policy') || ''
    if (fs.existsSync(path.join(ROOT, 'dist', 'index.html'))) {
      assert.match(cspHeader, /script-src 'self'/)
      assert.equal(/'unsafe-inline'/.test(cspHeader), false, 'production CSP must not allow unsafe-inline')
    }
    assert.equal(health.headers.get('x-frame-options'), 'DENY')
    assert.equal(health.headers.get('x-content-type-options'), 'nosniff')
    assert.equal(health.headers.get('cache-control'), 'no-store')

    const metricsNoAuth = await fetch(`${base}/api/metrics`)
    assert.equal(metricsNoAuth.status, 401)
    const metricsWrong = await fetch(`${base}/api/metrics`, { headers: { Authorization: 'Bearer wrong' } })
    assert.equal(metricsWrong.status, 401)
    const metricsOk = await fetch(`${base}/api/metrics`, { headers: { Authorization: 'Bearer test-metrics-token' } })
    assert.equal(metricsOk.status, 200)
    const metricsBody = await metricsOk.json()
    assert.equal(metricsBody.ok, true)
    assert.equal(metricsBody.storage.files, 'local')
    assert.equal(typeof metricsBody.streams.public, 'number')
    assert.equal(metricsBody.data.users >= 1, true)

    const missing = await fetch(`${base}/api/does-not-exist`)
    assert.equal(missing.status, 404)
    assert.equal((await missing.json()).error, 'not_found')

    const unauth = await fetch(`${base}/api/models`)
    assert.equal(unauth.status, 401)
    if (fs.existsSync(path.join(ROOT, 'dist', 'index.html'))) {
      const asset = await fetch(`${base}/missing-asset.js`)
      assert.equal(asset.status, 404)
      if (fs.existsSync(path.join(ROOT, 'dist', 'robots.txt'))) {
        const robots = await fetch(`${base}/robots.txt`)
        assert.equal(robots.status, 200)
        const robotsText = await robots.text()
        assert.match(robotsText, /Disallow: \/api\//)
        assert.match(robotsText, /Allow: \/api\/portfolio\//)
        assert.match(robotsText, /Sitemap: .*\/sitemap\.xml/)
      }
      if (fs.existsSync(path.join(ROOT, 'dist', 'index.html'))) {
        const home = await fetch(`${base}/`)
        assert.equal(home.status, 200)
        const homeHtml = await home.text()
        assert.match(homeHtml, /<link rel="canonical" href="[^"]+\/"\s*\/?>/)
        assert.match(homeHtml, /<meta name="robots" content="index, follow/)
        assert.match(homeHtml, /application\/ld\+json/)
        assert.match(homeHtml, /"@type":"FAQPage"|"@type": "FAQPage"/)
        assert.match(homeHtml, /"@type":"SoftwareApplication"|"@type": "SoftwareApplication"/)
        // SEO-контент лендинга пререндерен в HTML и доступен без выполнения JavaScript.
        assert.match(homeHtml, /data-jc-prerender="landing"/)
        assert.ok(homeHtml.includes('Что умеет JewelCast'))
        assert.ok(homeHtml.includes('Частые вопросы о JewelCast'))
        assert.ok(homeHtml.includes('Нужна ли регистрация клиенту?'))
        assert.equal((homeHtml.match(/<h1\b/g) || []).length, 1)
      }
    }
  })

  await t.test('CSRF origin check blocks foreign mutating requests', async () => {
    const client = createClient(base)
    const response = await client.request('/api/auth/login', {
      method: 'POST',
      origin: 'https://evil.example',
      json: { email: 'demo@jewelcast.local', password: 'jewelcast' },
    })
    assert.equal(response.status, 403)
    assert.equal(response.data.error, 'bad_origin')
    const crossSite = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'cross-site' },
      body: JSON.stringify({ email: 'demo@jewelcast.local', password: 'jewelcast' }),
    })
    assert.equal(crossSite.status, 403)
    assert.equal((await crossSite.json()).error, 'bad_origin')

    // Сравнение Host/Origin регистронезависимое, но чужие и не-HTTP origin отклоняются.
    const sameHostOtherCase = await rawHttpRequest(base, {
      method: 'POST',
      path: '/api/auth/logout',
      headers: { Host: 'Example.Test:8080', Origin: 'http://example.test:8080' },
    })
    assert.equal(sameHostOtherCase.status, 200)
    const foreignHost = await rawHttpRequest(base, {
      method: 'POST',
      path: '/api/auth/logout',
      headers: { Host: 'example.test:8080', Origin: 'https://evil.test:8080' },
    })
    assert.equal(foreignHost.status, 403)
    assert.equal(JSON.parse(foreignHost.text).error, 'bad_origin')
    const badProtocol = await rawHttpRequest(base, {
      method: 'POST',
      path: '/api/auth/logout',
      headers: { Host: 'example.test:8080', Origin: 'ftp://example.test:8080' },
    })
    assert.equal(badProtocol.status, 403)
  })

  await t.test('register, duplicate email, cookies, logout and password rotation', async () => {
    const first = createClient(base)
    const register = await first.request('/api/auth/register', {
      method: 'POST',
      json: { email: 'Auth.Test@Example.com', name: 'Тест Тестов', password: 'old-password-1' },
    })
    assert.equal(register.status, 200)
    assert.equal(register.data.user.email, 'auth.test@example.com')
    assert.equal(register.data.user.passwordHash, undefined)
    assert.equal(register.data.user.tourSeen, false)
    const tourSeen = await first.request('/api/me/tour-seen', { method: 'POST' })
    assert.equal(tourSeen.status, 200)
    assert.equal(tourSeen.data.tourSeen, true)
    assert.equal((await first.request('/api/me')).data.user.tourSeen, true)
    const rawCookie = register.setCookie.find((item) => item.startsWith('jc_sid='))
    assert.ok(rawCookie)
    assert.match(rawCookie, /HttpOnly/)
    assert.match(rawCookie, /SameSite=Lax/)
    assert.match(rawCookie, /Path=\//)

    const duplicate = await createClient(base).request('/api/auth/register', {
      method: 'POST',
      json: { email: 'auth.test@example.com', name: 'Дубль', password: 'old-password-1' },
    })
    assert.equal(duplicate.status, 409)
    assert.equal(duplicate.data.error, 'email_taken')

    const me = await first.request('/api/me')
    assert.equal(me.data.user.name, 'Тест Тестов')

    // Вторая сессия того же пользователя
    const second = createClient(base)
    const login = await second.request('/api/auth/login', {
      method: 'POST',
      json: { email: 'auth.test@example.com', password: 'old-password-1' },
    })
    assert.equal(login.status, 200)

    const wrongCurrent = await second.request('/api/me/password', {
      method: 'POST',
      json: { currentPassword: 'wrong-password', newPassword: 'new-password-2' },
    })
    assert.equal(wrongCurrent.status, 400)

    const changed = await second.request('/api/me/password', {
      method: 'POST',
      json: { currentPassword: 'old-password-1', newPassword: 'new-password-2' },
    })
    assert.equal(changed.status, 200)
    assert.ok(changed.setCookie.some((item) => item.startsWith('jc_sid=') && !item.startsWith('jc_sid=;')))
    assert.equal((await first.request('/api/me')).data.user, null)
    assert.equal((await second.request('/api/me')).data.user.email, 'auth.test@example.com')

    const oldLogin = await createClient(base).request('/api/auth/login', {
      method: 'POST',
      json: { email: 'auth.test@example.com', password: 'old-password-1' },
    })
    assert.equal(oldLogin.status, 401)
    const newLogin = await createClient(base).request('/api/auth/login', {
      method: 'POST',
      json: { email: 'auth.test@example.com', password: 'new-password-2' },
    })
    assert.equal(newLogin.status, 200)

    const logout = await second.request('/api/auth/logout', { method: 'POST' })
    assert.equal(logout.status, 200)
    assert.equal((await second.request('/api/me')).data.user, null)
  })

  await t.test('login attempts are rate limited per email and IP', async () => {
    const client = createClient(base)
    let lastStatus = 0
    for (let attempt = 0; attempt < 21; attempt++) {
      const response = await client.request('/api/auth/login', {
        method: 'POST',
        json: { email: 'ratelimit@example.test', password: 'wrong-password' },
      })
      lastStatus = response.status
    }
    assert.equal(lastStatus, 429)
  })

  await t.test('email verification and password reset work', async () => {
    const config = await fetch(`${base}/api/config`).then((response) => response.json())
    assert.equal(config.email.configured, true)
    assert.equal(typeof config.supportEmail, 'string')

    // Регистрация отправляет письмо подтверждения (в тестовом режиме — в лог сервера)
    const verifyClient = createClient(base)
    const register = await verifyClient.request('/api/auth/register', {
      method: 'POST',
      json: { email: 'verify@example.test', name: 'Верифай', password: 'verify-pass-1' },
    })
    assert.equal(register.status, 200)
    assert.equal(register.data.user.emailVerified, false)
    const verifyToken = await waitForEmailToken(server, 'verify@example.test', 'verify-email')
    assert.ok(verifyToken)

    const verify = await fetch(`${base}/api/auth/verify-email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: verifyToken }),
    })
    assert.equal(verify.status, 200)
    assert.equal((await verifyClient.request('/api/me')).data.user.emailVerified, true)
    const verifyAgain = await fetch(`${base}/api/auth/verify-email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: verifyToken }),
    })
    assert.equal(verifyAgain.status, 400)
    const resendVerified = await verifyClient.request('/api/me/verify-email/resend', { method: 'POST' })
    assert.equal(resendVerified.status, 200)
    assert.equal(resendVerified.data.alreadyVerified, true)

    // Сброс пароля: письмо, одноразовый токен, инвалидация старых сессий
    const resetClient = createClient(base)
    const resetRegister = await resetClient.request('/api/auth/register', {
      method: 'POST',
      json: { email: 'reset@example.test', name: 'Сброс', password: 'reset-old-1' },
    })
    assert.equal(resetRegister.status, 200)
    // ждём письмо подтверждения, чтобы не перепутать его с письмом сброса
    assert.ok(await waitForEmailToken(server, 'reset@example.test', 'verify-email'))

    const forgotUnknown = await createClient(base).request('/api/auth/forgot-password', {
      method: 'POST',
      json: { email: 'nobody@example.test' },
    })
    assert.equal(forgotUnknown.status, 200)
    assert.equal(forgotUnknown.data.ok, true)

    const forgotBad = await createClient(base).request('/api/auth/forgot-password', {
      method: 'POST',
      json: { email: 'not-an-email' },
    })
    assert.equal(forgotBad.status, 400)

    const forgot = await createClient(base).request('/api/auth/forgot-password', {
      method: 'POST',
      json: { email: 'reset@example.test' },
    })
    assert.equal(forgot.status, 200)
    assert.equal(forgot.data.ok, true)
    const resetToken = await waitForEmailToken(server, 'reset@example.test', 'reset-password')
    assert.ok(resetToken)

    const badReset = await createClient(base).request('/api/auth/reset-password', {
      method: 'POST',
      json: { token: resetToken, password: 'short' },
    })
    assert.equal(badReset.status, 400)

    const reset = await createClient(base).request('/api/auth/reset-password', {
      method: 'POST',
      json: { token: resetToken, password: 'reset-new-2' },
    })
    assert.equal(reset.status, 200)
    assert.equal(reset.data.user.email, 'reset@example.test')
    assert.equal(reset.data.user.emailVerified, true)
    assert.equal((await resetClient.request('/api/me')).data.user, null)

    const reused = await createClient(base).request('/api/auth/reset-password', {
      method: 'POST',
      json: { token: resetToken, password: 'reset-new-3' },
    })
    assert.equal(reused.status, 400)

    const oldLogin = await createClient(base).request('/api/auth/login', {
      method: 'POST',
      json: { email: 'reset@example.test', password: 'reset-old-1' },
    })
    assert.equal(oldLogin.status, 401)
    const newLogin = await createClient(base).request('/api/auth/login', {
      method: 'POST',
      json: { email: 'reset@example.test', password: 'reset-new-2' },
    })
    assert.equal(newLogin.status, 200)
  })

  await t.test('account data export and account deletion work', async () => {
    const client = createClient(base)
    const register = await client.request('/api/auth/register', {
      method: 'POST',
      json: { email: 'delete@example.test', name: 'Удаляемый', password: 'delete-pass-1' },
    })
    assert.equal(register.status, 200)
    const upload = await client.request('/api/models', {
      method: 'POST',
      json: { name: 'Модель на удаление', fileName: 'bye.stl', dataBase64: tinyBinaryStl().toString('base64') },
    })
    assert.equal(upload.status, 200)
    const modelId = upload.data.model.id
    const storedFile = path.join(server.dataDir, 'uploads', `${modelId}.stl`)
    assert.equal(fs.existsSync(storedFile), true)

    const unauthorizedExport = await fetch(`${base}/api/me/export`)
    assert.equal(unauthorizedExport.status, 401)

    const exported = await client.request('/api/me/export')
    assert.equal(exported.status, 200)
    assert.match(exported.headers.get('content-disposition'), /jewelcast-data-export\.json/)
    assert.equal(exported.data.user.email, 'delete@example.test')
    assert.equal(exported.data.models.length, 1)
    assert.equal(exported.data.models[0].id, modelId)
    assert.equal(Array.isArray(exported.data.models[0].comments), true)
    assert.equal(Array.isArray(exported.data.models[0].events), true)
    for (const secret of ['passwordHash', 'resetTokenHash', 'verifyTokenHash', 'visitorId', '"salt"']) {
      assert.equal(exported.text.includes(secret), false, `export must not contain ${secret}`)
    }

    const wrongPassword = await client.request('/api/me', {
      method: 'DELETE',
      json: { password: 'wrong-password' },
    })
    assert.equal(wrongPassword.status, 400)

    const deleted = await client.request('/api/me', {
      method: 'DELETE',
      json: { password: 'delete-pass-1' },
    })
    assert.equal(deleted.status, 200)
    assert.equal(fs.existsSync(storedFile), false)
    assert.equal((await client.request('/api/me')).data.user, null)
    const afterLogin = await createClient(base).request('/api/auth/login', {
      method: 'POST',
      json: { email: 'delete@example.test', password: 'delete-pass-1' },
    })
    assert.equal(afterLogin.status, 401)
  })

  await t.test('new client comment sends email notification and respects notifyEmail', async () => {
    const client = createClient(base)
    const email = 'owner-notify@example.test'
    const register = await client.request('/api/auth/register', {
      method: 'POST',
      json: { email, name: 'Владелец', password: 'notify-pass-1' },
    })
    assert.equal(register.status, 200)
    assert.equal(register.data.user.notifyEmail, true)
    const verifyToken = await waitForEmailToken(server, email, 'verify-email')
    assert.ok(verifyToken)
    const verify = await fetch(`${base}/api/auth/verify-email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: verifyToken }),
    })
    assert.equal(verify.status, 200)

    const upload = await client.request('/api/models', {
      method: 'POST',
      json: { name: 'Модель для письма', fileName: 'mail.stl', dataBase64: tinyBinaryStl().toString('base64') },
    })
    assert.equal(upload.status, 200)
    const modelId = upload.data.model.id
    const share = await client.request(`/api/models/${modelId}/share`, { method: 'POST' })
    assert.equal(share.status, 200)
    const shareToken = share.data.token
    const postComment = (text) => fetch(`${base}/api/public/${shareToken}/comments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-visitor-id': VISITOR_A },
      body: JSON.stringify({ visitorId: VISITOR_A, point: { x: 1, y: 2, z: 3 }, text, partId: 'assembly' }),
    })
    const first = await postComment('Первая правка')
    assert.equal(first.status, 200)
    const subject = `to=${email} subject=JewelCast — новая правка`
    assert.equal(server.logs().includes(subject), true)
    assert.equal(server.logs().split(subject).length - 1, 1)

    const patch = await client.request('/api/me', { method: 'PATCH', json: { notifyEmail: false } })
    assert.equal(patch.status, 200)
    assert.equal(patch.data.user.notifyEmail, false)
    const second = await postComment('Вторая правка')
    assert.equal(second.status, 200)
    assert.equal(server.logs().split(subject).length - 1, 1)
  })

  const owner = createClient(base)
  let modelId = ''
  let shareToken = ''
  const ownerLogin = await owner.request('/api/auth/login', {
    method: 'POST',
    json: { email: 'demo@jewelcast.local', password: 'jewelcast' },
  })
  assert.equal(ownerLogin.status, 200)

  await t.test('upload validation, quotas, share link and SSE do not leak visitorId', async () => {
    const badUpload = await owner.request('/api/models', {
      method: 'POST',
      json: {
        name: 'Плохой файл',
        fileName: 'bad.stl',
        dataBase64: Buffer.from('this is definitely not an stl file').toString('base64'),
      },
    })
    assert.equal(badUpload.status, 400)
    assert.equal(badUpload.data.error, 'bad_file')

    const upload = await owner.request('/api/models', {
      method: 'POST',
      json: {
        name: 'QA Кольцо',
        fileName: 'qa ring.stl',
        dataBase64: tinyBinaryStl().toString('base64'),
        stats: { volume: 1, polygons: 1, bbox: { x: 1, y: 1, z: 1 } },
        meshCheck: {
          isWatertight: true,
          openEdges: 0,
          totalEdges: 18,
          minWallThickness: 1.234,
          thinAreaPercent: 12.34,
          selfIntersections: 5,
          invertedNormals: false,
          sneaky: 'ignored',
        },
      },
    })
    assert.equal(upload.status, 200)
    modelId = upload.data.model.id
    assert.equal(fs.existsSync(path.join(server.dataDir, 'uploads', `${modelId}.stl`)), true)
    assert.deepEqual(upload.data.model.meshCheck, {
      isWatertight: true,
      openEdges: 0,
      totalEdges: 18,
      minWallThickness: 1.23,
      thinAreaPercent: 12.3,
      selfIntersections: 5,
      invertedNormals: false,
    })
    assert.equal('sneaky' in upload.data.model.meshCheck, false)

    // Лимит MAX_MODELS_PER_USER=3: у демо-аккаунта уже есть демо-модель
    const upload2 = await owner.request('/api/models', {
      method: 'POST',
      json: {
        name: 'QA 2',
        fileName: 'qa2.stl',
        dataBase64: tinyBinaryStl().toString('base64'),
        // Старый клиент без DFM-полей: не выдумываем нули и сохраняем только 3 поля.
        meshCheck: { isWatertight: false, openEdges: 2, totalEdges: 9 },
      },
    })
    assert.equal(upload2.status, 200)
    assert.deepEqual(upload2.data.model.meshCheck, { isWatertight: false, openEdges: 2, totalEdges: 9 })
    const upload3 = await owner.request('/api/models', {
      method: 'POST',
      json: { name: 'QA 3', fileName: 'qa3.stl', dataBase64: tinyBinaryStl().toString('base64') },
    })
    assert.equal(upload3.status, 409)
    assert.equal(upload3.data.error, 'too_many_models')

    // Камни: отдельный STL, таблица вручную, не меняет геометрию/основной файл
    const uploadsDir = path.join(server.dataDir, 'uploads')
    const stoneFiles = () => fs.readdirSync(uploadsDir).filter((name) => name.startsWith(`${modelId}-stones-`))
    const mainBytes = tinyBinaryStl()
    const stonesA = tinyBinaryStl()
    stonesA[84] = 0x11
    const stonesB = tinyBinaryStl()
    stonesB[84] = 0x22
    const firstStones = await owner.request(`/api/models/${modelId}/stones`, {
      method: 'POST',
      json: { fileName: 'stones-a.stl', dataBase64: stonesA.toString('base64') },
    })
    assert.equal(firstStones.status, 200)
    assert.equal(firstStones.data.model.stones.fileName, 'stones-a.stl')
    assert.equal(firstStones.data.model.stones.size, stonesA.length)
    assert.equal(firstStones.data.model.stats.volume, 1)
    assert.equal(stoneFiles().length, 1)
    const ownerStonesFile = await fetch(`${base}/api/models/${modelId}/stones`, { headers: { Cookie: owner.cookie } })
    assert.equal(ownerStonesFile.status, 200)
    assert.deepEqual(Buffer.from(await ownerStonesFile.arrayBuffer()), stonesA)
    const replaceStones = await owner.request(`/api/models/${modelId}/stones`, {
      method: 'POST',
      json: { fileName: 'stones-b.stl', dataBase64: stonesB.toString('base64') },
    })
    assert.equal(replaceStones.status, 200)
    assert.equal(replaceStones.data.model.stones.fileName, 'stones-b.stl')
    assert.equal(stoneFiles().length, 1)
    const badStones = await owner.request(`/api/models/${modelId}/stones`, {
      method: 'POST',
      json: { fileName: 'bad.stl', dataBase64: Buffer.from('not an stl file at all').toString('base64') },
    })
    assert.equal(badStones.status, 400)
    assert.equal(badStones.data.error, 'bad_file')
    assert.equal(stoneFiles().length, 1)
    const tablePatch = await owner.request(`/api/models/${modelId}`, {
      method: 'PATCH',
      json: {
        stonesTable: [
          { size: '1.2 мм', count: '4' },
          { size: '', count: '' },
          { size: '2.0\u0000 мм', count: '2' },
          { label: 'ignored' },
        ],
      },
    })
    assert.equal(tablePatch.status, 200)
    assert.deepEqual(tablePatch.data.model.stonesTable, [
      { size: '1.2 мм', count: '4' },
      { size: '2.0 мм', count: '2' },
    ])
    const badTable = await owner.request(`/api/models/${modelId}`, {
      method: 'PATCH',
      json: { stonesTable: 'oops' },
    })
    assert.equal(badTable.status, 400)
    assert.equal(badTable.data.error, 'bad_stones_table')

    const share = await owner.request(`/api/models/${modelId}/share`, { method: 'POST' })
    assert.equal(share.status, 200)
    shareToken = share.data.token
    assert.match(shareToken, /^[0-9a-f]{40}$/)

    const meta = await fetch(`${base}/api/public/${shareToken}`, { headers: { 'x-visitor-id': VISITOR_A } })
    assert.equal(meta.status, 200)
    const metaCookies = meta.headers.getSetCookie()
    assert.ok(metaCookies.some((raw) => raw.startsWith('jcv_') && raw.includes('HttpOnly')))
    const metaBody = await meta.json()
    assert.equal(metaBody.model.name, 'QA Кольцо')
    assert.equal(metaBody.model.shareToken, undefined)
    assert.equal(metaBody.model.hasStones, true)
    assert.equal(metaBody.model.stones.fileName, 'stones-b.stl')
    assert.deepEqual(metaBody.model.stonesTable, [
      { size: '1.2 мм', count: '4' },
      { size: '2.0 мм', count: '2' },
    ])
    assert.equal(metaBody.model.stats.volume, 1)
    assert.match(metaBody.viewerToken, /^[a-f0-9]{48}$/)
    assert.match(metaBody.stonesToken, /^[a-f0-9]{48}$/)
    assert.notEqual(metaBody.stonesToken, metaBody.viewerToken)
    const noViewerToken = await fetch(`${base}/api/public/${shareToken}/model`, { headers: { 'x-visitor-id': VISITOR_A } })
    assert.equal(noViewerToken.status, 403)
    assert.equal((await noViewerToken.json()).error, 'viewer_session_required')
    const headlessMeta = await rawFetch(`${base}/api/public/${shareToken}`, { headers: { 'x-visitor-id': VISITOR_A } })
    assert.equal(headlessMeta.status, 403)
    const headlessViewer = await rawFetch(`${base}/api/public/${shareToken}/model`, {
      headers: { 'x-visitor-id': VISITOR_A, 'x-jewelcast-view': metaBody.viewerToken },
    })
    assert.equal(headlessViewer.status, 403)
    const noCookieViewer = await rawFetch(`${base}/api/public/${shareToken}/model`, {
      headers: { 'x-visitor-id': VISITOR_A, 'x-jewelcast-view': metaBody.viewerToken, 'sec-fetch-site': 'same-origin' },
    })
    assert.equal(noCookieViewer.status, 403)
    const foreignViewerToken = await fetch(`${base}/api/public/${shareToken}/model`, {
      headers: { 'x-visitor-id': VISITOR_B, 'x-jewelcast-view': metaBody.viewerToken, 'sec-fetch-site': 'same-origin' },
    })
    assert.equal(foreignViewerToken.status, 403)
    const publicStones = await fetch(`${base}/api/public/${shareToken}/stones`, {
      headers: { 'x-visitor-id': VISITOR_A, 'x-jewelcast-view': metaBody.stonesToken, 'sec-fetch-site': 'same-origin' },
    })
    assert.equal(publicStones.status, 200)
    assert.equal(publicStones.headers.get('content-type'), 'application/octet-stream')
    assert.equal(publicStones.headers.get('x-jewelcast-encoding'), 'jc1')
    const rawStones = Buffer.from(await publicStones.arrayBuffer())
    assert.notDeepEqual(rawStones, stonesB)
    assertPreviewGeometry(rawStones, metaBody.stonesToken, stonesB)
    // Одноразовые токены: повтор с тем же токеном отклоняется, нужен свежий из meta
    const reusedStonesToken = await fetch(`${base}/api/public/${shareToken}/stones`, {
      headers: { 'x-visitor-id': VISITOR_A, 'x-jewelcast-view': metaBody.stonesToken },
    })
    assert.equal(reusedStonesToken.status, 403)
    const freshModel = await fetch(`${base}/api/public/${shareToken}/model`, {
      headers: { 'x-visitor-id': VISITOR_A, 'x-jewelcast-view': metaBody.viewerToken },
    })
    assert.equal(freshModel.status, 200)
    assert.equal(freshModel.headers.get('x-jewelcast-encoding'), 'jc1')
    assertPreviewGeometry(await freshModel.arrayBuffer(), metaBody.viewerToken, mainBytes)
    const reusedViewer = await fetch(`${base}/api/public/${shareToken}/model`, {
      headers: { 'x-visitor-id': VISITOR_A, 'x-jewelcast-view': metaBody.viewerToken },
    })
    assert.equal(reusedViewer.status, 403)
    const freshMeta = await fetch(`${base}/api/public/${shareToken}`, { headers: { 'x-visitor-id': VISITOR_A } }).then((r) => r.json())
    assert.match(freshMeta.viewerToken, /^[a-f0-9]{48}$/)
    assert.notEqual(freshMeta.viewerToken, metaBody.viewerToken)
    assert.match(freshMeta.stonesToken, /^[a-f0-9]{48}$/)
    assert.notEqual(freshMeta.stonesToken, metaBody.stonesToken)
    const mainModelFile = await fetch(`${base}/api/models/${modelId}/model`, { headers: { Cookie: owner.cookie } })
    assert.equal(mainModelFile.status, 200)
    assert.deepEqual(Buffer.from(await mainModelFile.arrayBuffer()), mainBytes)

    const deletedStones = await owner.request(`/api/models/${modelId}/stones`, { method: 'DELETE' })
    assert.equal(deletedStones.status, 200)
    assert.equal(deletedStones.data.model.stones, null)
    assert.equal(stoneFiles().length, 0)
    assert.equal((await fetch(`${base}/api/public/${shareToken}/stones`)).status, 404)
    const finalStones = await owner.request(`/api/models/${modelId}/stones`, {
      method: 'POST',
      json: { fileName: 'stones-final.stl', dataBase64: stonesA.toString('base64') },
    })
    assert.equal(finalStones.status, 200)
    assert.equal(stoneFiles().length, 1)

    // Публичный SSE и SSE владельца модели
    const publicStream = await openSSE(`${base}/api/public/${shareToken}/stream`, { 'x-visitor-id': VISITOR_A })
    assert.equal(publicStream.response.status, 200)
    assert.ok(await publicStream.waitFor((frame) => frame.kind === 'connected'))

    const ownerStream = await openSSE(`${base}/api/models/${modelId}/stream`, { Cookie: owner.cookie })
    assert.equal(ownerStream.response.status, 200)
    assert.ok(await ownerStream.waitFor((frame) => frame.kind === 'connected'))

    const event = await fetch(`${base}/api/public/${shareToken}/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-visitor-id': VISITOR_B },
      body: JSON.stringify({ visitorId: VISITOR_B, type: 'measure', kind: 'probe' }),
    })
    assert.equal(event.status, 200)

    const publicEvent = await publicStream.waitFor((frame) => frame.kind === 'event' && frame.event?.type === 'measure')
    assert.ok(publicEvent)
    assert.equal(publicEvent.event.visitorId, undefined)
    assert.equal(Object.hasOwn(publicEvent.event, 'visitorId'), false)
    assert.equal(JSON.stringify(publicStream.frames).includes(VISITOR_B), false)
    assert.equal(publicEvent.event.meta.kind, 'probe')

    const ownerEvent = await ownerStream.waitFor((frame) => frame.kind === 'event' && frame.event?.type === 'measure')
    assert.ok(ownerEvent)
    assert.equal(ownerEvent.event.visitorId, VISITOR_B)
    assert.equal(typeof ownerEvent.event.visitorLabel, 'string')

    // Защита паролем закрывает старые публичные SSE и требует заголовок
    const protect = await owner.request(`/api/models/${modelId}/share`, {
      method: 'PATCH',
      json: { password: 'secret-pass' },
    })
    assert.equal(protect.status, 200)
    assert.equal(protect.data.shareHasPassword, true)
    assert.equal(await publicStream.waitClosed(), true)

    const noPassword = await fetch(`${base}/api/public/${shareToken}`, { headers: { 'x-visitor-id': VISITOR_A } })
    assert.equal(noPassword.status, 401)
    assert.equal((await noPassword.json()).error, 'password_required')
    const wrongPassword = await fetch(`${base}/api/public/${shareToken}`, {
      headers: { 'x-visitor-id': VISITOR_A, 'x-link-password': 'wrong' },
    })
    assert.equal(wrongPassword.status, 401)
    const withPassword = await fetch(`${base}/api/public/${shareToken}`, {
      headers: { 'x-visitor-id': VISITOR_A, 'x-link-password': 'secret-pass' },
    })
    assert.equal(withPassword.status, 200)

    // Комментарии: чужой гость не может удалить правку
    const linkHeaders = (visitorId) => ({
      'Content-Type': 'application/json',
      'x-visitor-id': visitorId,
      'x-link-password': 'secret-pass',
    })
    const protectedStream = await openSSE(`${base}/api/public/${shareToken}/stream`, {
      'x-visitor-id': VISITOR_B,
      'x-link-password': 'secret-pass',
    })
    assert.equal(protectedStream.response.status, 200)

    const comment = await fetch(`${base}/api/public/${shareToken}/comments`, {
      method: 'POST',
      headers: linkHeaders(VISITOR_B),
      body: JSON.stringify({ visitorId: VISITOR_B, point: { x: 1, y: 2, z: 3 }, text: 'Правка QA', partId: 'assembly' }),
    })
    assert.equal(comment.status, 200)
    const commentId = (await comment.json()).comment.id
    const commentEvent = await protectedStream.waitFor((frame) => frame.kind === 'event' && frame.event?.type === 'comment')
    assert.ok(commentEvent)
    assert.equal(JSON.stringify(commentEvent).includes(VISITOR_B), false)

    const foreignDelete = await fetch(`${base}/api/public/${shareToken}/comments/${commentId}`, {
      method: 'DELETE',
      headers: linkHeaders(VISITOR_C),
      body: JSON.stringify({ visitorId: VISITOR_C }),
    })
    assert.equal(foreignDelete.status, 403)

    const ownDelete = await fetch(`${base}/api/public/${shareToken}/comments/${commentId}`, {
      method: 'DELETE',
      headers: linkHeaders(VISITOR_B),
      body: JSON.stringify({ visitorId: VISITOR_B }),
    })
    assert.equal(ownDelete.status, 200)

    // Гость может скрыть ссылку для себя (право на забвение на уровне гостя)
    const hideForVisitor = await fetch(`${base}/api/public/${shareToken}/delete`, {
      method: 'POST',
      headers: linkHeaders(VISITOR_B),
      body: JSON.stringify({ visitorId: VISITOR_B }),
    })
    assert.equal(hideForVisitor.status, 200)
    const hiddenMeta = await fetch(`${base}/api/public/${shareToken}`, {
      headers: { 'x-visitor-id': VISITOR_B, 'x-link-password': 'secret-pass' },
    })
    assert.equal(hiddenMeta.status, 200)
    assert.equal((await hiddenMeta.json()).deleted, true)
    const hiddenModel = await fetch(`${base}/api/public/${shareToken}/model`, {
      headers: { 'x-visitor-id': VISITOR_B, 'x-link-password': 'secret-pass' },
    })
    assert.equal(hiddenModel.status, 410)

    // Рисунок правки проверяется по сигнатуре изображения
    const badSketch = await fetch(`${base}/api/public/${shareToken}/comments`, {
      method: 'POST',
      headers: linkHeaders(VISITOR_C),
      body: JSON.stringify({
        visitorId: VISITOR_C,
        point: { x: 1, y: 2, z: 3 },
        text: 'с рисунком',
        partId: 'assembly',
        sketch: 'data:image/png;base64,AAAA',
      }),
    })
    assert.equal(badSketch.status, 400)
    assert.equal((await badSketch.json()).error, 'bad_sketch')
    const goodSketchValue = 'data:image/png;base64,iVBORw0KGgo='
    const goodSketch = await fetch(`${base}/api/public/${shareToken}/comments`, {
      method: 'POST',
      headers: linkHeaders(VISITOR_C),
      body: JSON.stringify({
        visitorId: VISITOR_C,
        point: { x: 1, y: 2, z: 3 },
        partId: 'assembly',
        sketch: goodSketchValue,
      }),
    })
    assert.equal(goodSketch.status, 200)
    assert.equal((await goodSketch.json()).comment.sketch, goodSketchValue)

    // Защита от перебора пароля ссылки: после 25 неудач (включая одну выше) приходит 429
    let bruteStatus = 0
    let rejectedBeforeLimit = 0
    for (let attempt = 0; attempt < 35; attempt++) {
      const brute = await fetch(`${base}/api/public/${shareToken}`, {
        headers: { 'x-visitor-id': VISITOR_A, 'x-link-password': `wrong-${attempt}` },
      })
      bruteStatus = brute.status
      if (bruteStatus === 429) break
      assert.equal(brute.status, 401)
      rejectedBeforeLimit += 1
    }
    assert.equal(bruteStatus, 429)
    assert.ok(rejectedBeforeLimit >= 20 && rejectedBeforeLimit <= 25)
    protectedStream.close()

    // Отзыв ссылки закрывает SSE и блокирует доступ
    const beforeRevoke = await openSSE(`${base}/api/public/${shareToken}/stream`, {
      'x-visitor-id': VISITOR_A,
      'x-link-password': 'secret-pass',
    })
    const revoke = await owner.request(`/api/models/${modelId}/share/revoke`, { method: 'POST' })
    assert.equal(revoke.status, 200)
    assert.equal(await beforeRevoke.waitClosed(), true)
    const revokedMeta = await fetch(`${base}/api/public/${shareToken}`, {
      headers: { 'x-visitor-id': VISITOR_A, 'x-link-password': 'secret-pass' },
    })
    assert.equal(revokedMeta.status, 404)
    publicStream.close()
    ownerStream.close()

    // Клиент нажимает «Всё готово»: ссылка закрывается, событие уходит владельцу, публичный SSE закрывается
    const clearPassword = await owner.request(`/api/models/${modelId}/share`, {
      method: 'PATCH',
      json: { password: null },
    })
    assert.equal(clearPassword.status, 200)
    const finishShare = await owner.request(`/api/models/${modelId}/share`, { method: 'POST' })
    assert.equal(finishShare.status, 200)
    const finishToken = finishShare.data.token
    assert.notEqual(finishToken, shareToken)
    const finishPublicStream = await openSSE(`${base}/api/public/${finishToken}/stream`, {
      'x-visitor-id': VISITOR_A,
    })
    assert.equal(finishPublicStream.response.status, 200)
    const finishOwnerStream = await openSSE(`${base}/api/models/${modelId}/stream`, { Cookie: owner.cookie })
    assert.equal(finishOwnerStream.response.status, 200)
    const finishEvent = await fetch(`${base}/api/public/${finishToken}/events`, {
      method: 'POST',
      headers: linkHeaders(VISITOR_C),
      body: JSON.stringify({ visitorId: VISITOR_C, type: 'no-edits' }),
    })
    assert.equal(finishEvent.status, 200)
    assert.equal((await finishEvent.json()).linkClosed, true)
    const publicFinish = await finishPublicStream.waitFor((frame) => frame.kind === 'event' && frame.event?.type === 'no-edits')
    assert.ok(publicFinish)
    assert.equal(JSON.stringify(publicFinish).includes(VISITOR_C), false)
    const ownerFinish = await finishOwnerStream.waitFor((frame) => frame.kind === 'event' && frame.event?.type === 'no-edits')
    assert.ok(ownerFinish)
    assert.equal(ownerFinish.event.visitorId, VISITOR_C)
    assert.equal(await finishPublicStream.waitClosed(), true)
    const finishedMeta = await fetch(`${base}/api/public/${finishToken}`, {
      headers: { 'x-visitor-id': VISITOR_A },
    })
    assert.equal(finishedMeta.status, 404)
    assert.equal((await finishedMeta.json()).error, 'link_finished')
    const ownerAfterFinish = await owner.request(`/api/models/${modelId}`)
    assert.equal(ownerAfterFinish.data.model.shareAlive, false)
    assert.equal(typeof ownerAfterFinish.data.model.shareFinishedAt, 'string')
    const replayFinish = await fetch(`${base}/api/public/${finishToken}/events`, {
      method: 'POST',
      headers: linkHeaders(VISITOR_C),
      body: JSON.stringify({ visitorId: VISITOR_C, type: 'no-edits' }),
    })
    assert.equal(replayFinish.status, 404)

    // После «Всё готово» дизайнер создаёт новую ссылку — старая остаётся закрытой
    const nextShare = await owner.request(`/api/models/${modelId}/share`, { method: 'POST' })
    assert.equal(nextShare.status, 200)
    assert.notEqual(nextShare.data.token, finishToken)
    const nextMeta = await fetch(`${base}/api/public/${nextShare.data.token}`, {
      headers: { 'x-visitor-id': VISITOR_A },
    })
    assert.equal(nextMeta.status, 200)
    finishPublicStream.close()
    finishOwnerStream.close()
  })

  await t.test('model archive export packs source files, sketches and metadata', async () => {
    const archive = await fetch(`${base}/api/models/${modelId}/export/archive`, {
      headers: { Cookie: owner.cookie },
    })
    assert.equal(archive.status, 200)
    assert.equal(archive.headers.get('content-type'), 'application/zip')
    assert.match(archive.headers.get('content-disposition'), /^attachment; filename="JewelCast_/)
    assert.equal(archive.headers.get('cache-control'), 'no-store')
    const entries = readStoredZipEntries(Buffer.from(await archive.arrayBuffer()))
    assert.equal(entries.has('README.txt'), true)
    assert.equal(entries.has('files/qa ring.stl'), true)
    assert.deepEqual(entries.get('files/qa ring.stl'), Buffer.from(tinyBinaryStl()))
    assert.equal(entries.has('stones/stones-final.stl'), true)
    const meta = JSON.parse(entries.get('model.json').toString('utf8'))
    assert.equal(meta.format, 'jewelcast-model-archive')
    assert.equal(meta.model.name, 'QA Кольцо')
    assert.equal(meta.model.fileName, 'qa ring.stl')
    assert.equal(meta.model.stones.archivePath, 'stones/stones-final.stl')
    assert.equal(meta.model.share.hasLink, true)
    assert.equal(meta.model.share.alive, true)
    assert.equal(meta.model.comments.length, 1)
    assert.equal(meta.model.comments[0].authorType, 'client')
    assert.equal(typeof meta.model.comments[0].text, 'string')
    assert.match(meta.model.comments[0].sketchFile, /^comments\/[A-Za-z0-9_-]+\.png$/)
    assert.equal(entries.has(meta.model.comments[0].sketchFile), true)
    assert.equal(JSON.stringify(meta).includes('shareToken'), false)
    assert.equal(JSON.stringify(meta).includes('visitorId'), false)

    const anonymous = await fetch(`${base}/api/models/${modelId}/export/archive`)
    assert.equal(anonymous.status, 401)
    const stranger = createClient(base)
    const registered = await stranger.request('/api/auth/register', {
      method: 'POST',
      json: { email: 'archive-stranger@example.test', name: 'Чужой', password: 'stranger-pass-1' },
    })
    assert.equal(registered.status, 200)
    const foreign = await stranger.request(`/api/models/${modelId}/export/archive`)
    assert.equal(foreign.status, 404)
  })

  await t.test('deleting a model moves it to trash and keeps its files until retention ends', async () => {
    const storedFile = path.join(server.dataDir, 'uploads', `${modelId}.stl`)
    const stonesBefore = fs.readdirSync(path.join(server.dataDir, 'uploads')).filter((name) => name.startsWith(`${modelId}-stones-`))
    assert.equal(fs.existsSync(storedFile), true)
    assert.equal(stonesBefore.length, 1)
    const deleted = await owner.request(`/api/models/${modelId}`, { method: 'DELETE' })
    assert.equal(deleted.status, 200)
    assert.match(deleted.data.restoreUntil || '', /^\d{4}-\d{2}-\d{2}T/)
    // Файлы сохраняются в корзине до истечения срока хранения, чтобы работало восстановление.
    assert.equal(fs.existsSync(storedFile), true)
    const stonesAfter = fs.readdirSync(path.join(server.dataDir, 'uploads')).filter((name) => name.startsWith(`${modelId}-stones-`))
    assert.equal(stonesAfter.length, 1)
    const trash = await owner.request('/api/models?trash=1')
    assert.equal(trash.status, 200)
    assert.equal(trash.data.models.some((model) => model.id === modelId), true)
    const missing = await owner.request(`/api/models/${modelId}`)
    assert.equal(missing.status, 404)
  })

  await t.test('portfolio: external links, direct upload and view-only models', async () => {
    const designer = createClient(base)
    const registered = await designer.request('/api/auth/register', {
      method: 'POST',
      json: { email: 'portfolio@example.test', name: 'Портфолио Тест', password: 'portfolio-pass-123' },
    })
    assert.equal(registered.status, 200)
    const designerId = registered.data.user.id

    const profile = await designer.request('/api/me', {
      method: 'PATCH',
      json: {
        portfolio: 'Делаю кольца и серьги на заказ.',
        portfolioLinks: [
          { label: 'Kwork', url: 'https://kwork.ru/user/test' },
          { label: '', url: 'https://www.fl.ru/users/test' },
        ],
      },
    })
    assert.equal(profile.status, 200)
    assert.equal(profile.data.user.portfolioLinks.length, 2)
    assert.deepEqual(profile.data.user.portfolioLinks[0], { label: 'Kwork', url: 'https://kwork.ru/user/test' })
    assert.deepEqual(profile.data.user.portfolioLinks[1], { label: 'fl.ru', url: 'https://www.fl.ru/users/test' })

    const badLink = await designer.request('/api/me', {
      method: 'PATCH',
      json: { portfolioLinks: [{ label: 'XSS', url: 'javascript:alert(1)' }] },
    })
    assert.equal(badLink.status, 400)
    assert.equal(badLink.data.error, 'bad_link')
    const tooManyLinks = await designer.request('/api/me', {
      method: 'PATCH',
      json: {
        portfolioLinks: Array.from({ length: 9 }, (_, index) => ({
          label: `Ссылка ${index + 1}`,
          url: `https://example.com/${index + 1}`,
        })),
      },
    })
    assert.equal(tooManyLinks.status, 400)
    assert.equal(tooManyLinks.data.error, 'too_many_links')

    const badAvatar = await designer.request('/api/me', {
      method: 'PATCH',
      json: { avatar: 'data:image/png;base64,AAAA' },
    })
    assert.equal(badAvatar.status, 400)
    assert.equal(badAvatar.data.error, 'bad_avatar')

    const galleryUpload = await designer.request('/api/models', {
      method: 'POST',
      json: {
        name: '??????? ????',
        fileName: 'showcase.stl',
        dataBase64: tinyBinaryStl().toString('base64'),
      },
    })
    assert.equal(galleryUpload.status, 200)
    assert.equal(galleryUpload.data.model.portfolioVisible, undefined)
    const hiddenUpload = await designer.request('/api/models', {
      method: 'POST',
      json: {
        name: '??????? ??????',
        fileName: 'hidden.stl',
        dataBase64: tinyBinaryStl().toString('base64'),
      },
    })
    assert.equal(hiddenUpload.status, 200)
    const hiddenId = hiddenUpload.data.model.id

    const pngBytes = Buffer.from('iVBORw0KGgo=', 'base64')
    const emptyGallery = await fetch(`${base}/api/portfolio/${designerId}`).then((r) => r.json())
    assert.deepEqual(emptyGallery.works, [])
    assert.equal(emptyGallery.models, undefined)

    const badWork = await designer.request('/api/me/portfolio/works', {
      method: 'POST',
      json: { imageDataUrl: 'data:image/svg+xml;base64,PHN2Zz4=', title: 'bad' },
    })
    assert.equal(badWork.status, 400)
    assert.equal(badWork.data.error, 'bad_image')

    const firstWork = await designer.request('/api/me/portfolio/works', {
      method: 'POST',
      json: {
        imageDataUrl: `data:image/png;base64,${pngBytes.toString('base64')}`,
        title: '?????? ? ???????????',
        description: '????????? ??????',
        width: 1200,
        height: 1500,
      },
    })
    assert.equal(firstWork.status, 200)
    assert.equal(firstWork.data.user.portfolioWorks.length, 1)
    const workId = firstWork.data.work.id
    assert.match(firstWork.data.work.imageUrl, new RegExp(`^/api/portfolio/${designerId}/works/${workId}/image$`))

    const publicPortfolio = await fetch(`${base}/api/portfolio/${designerId}`)
    assert.equal(publicPortfolio.status, 200)
    const portfolioData = await publicPortfolio.json()
    assert.equal(portfolioData.designer.portfolio, profile.data.user.portfolio)
    assert.equal(portfolioData.designer.portfolioLinks.length, 2)
    assert.equal(portfolioData.designer.portfolioLinks[0].label, 'Kwork')
    assert.equal(portfolioData.models, undefined)
    assert.equal(portfolioData.works.length, 1)
    assert.equal(portfolioData.works[0].id, workId)
    assert.equal(portfolioData.works[0].title, '?????? ? ???????????')
    assert.equal(portfolioData.works[0].storedName, undefined)

    const workImage = await fetch(`${base}${portfolioData.works[0].imageUrl}`)
    assert.equal(workImage.status, 200)
    assert.equal(workImage.headers.get('content-type'), 'image/png')
    assert.deepEqual(Buffer.from(await workImage.arrayBuffer()), pngBytes)

    const editWork = await designer.request(`/api/me/portfolio/works/${workId}`, {
      method: 'PATCH',
      json: { title: '?????? (?????????)', description: '????? ????????' },
    })
    assert.equal(editWork.status, 200)
    assert.equal(editWork.data.work.title, '?????? (?????????)')

    const secondWork = await designer.request('/api/me/portfolio/works', {
      method: 'POST',
      json: { imageDataUrl: `data:image/png;base64,${pngBytes.toString('base64')}`, title: '?????? ??????' },
    })
    assert.equal(secondWork.status, 200)
    const limitWork = await designer.request('/api/me/portfolio/works', {
      method: 'POST',
      json: { imageDataUrl: `data:image/png;base64,${pngBytes.toString('base64')}`, title: '?????? ??????' },
    })
    assert.equal(limitWork.status, 409)
    assert.equal(limitWork.data.error, 'too_many_works')

    const otherClient = createClient(base)
    const otherReg = await otherClient.request('/api/auth/register', {
      method: 'POST',
      json: { email: 'portfolio-other@example.test', name: '??????', password: 'other-pass-123' },
    })
    assert.equal(otherReg.status, 200)
    const foreignEdit = await otherClient.request(`/api/me/portfolio/works/${workId}`, {
      method: 'PATCH',
      json: { title: '?????' },
    })
    assert.equal(foreignEdit.status, 404)
    const foreignDelete = await otherClient.request(`/api/me/portfolio/works/${workId}`, { method: 'DELETE' })
    assert.equal(foreignDelete.status, 404)

    const deleteWork = await designer.request(`/api/me/portfolio/works/${workId}`, { method: 'DELETE' })
    assert.equal(deleteWork.status, 200)
    assert.equal(deleteWork.data.user.portfolioWorks.length, 1)
    const deletedImage = await fetch(`${base}/api/portfolio/${designerId}/works/${workId}/image`)
    assert.equal(deletedImage.status, 404)

    // ?????? 3D-????????? ??????? ?????????: portfolioVisible/portfolioToken ?? ????????? ??????
    const legacyShow = await designer.request(`/api/models/${hiddenId}`, {
      method: 'PATCH',
      json: { portfolioVisible: true },
    })
    assert.equal(legacyShow.status, 200)
    assert.equal(legacyShow.data.model.portfolioVisible, undefined)
    const portfolioAfterLegacy = await fetch(`${base}/api/portfolio/${designerId}`).then((r) => r.json())
    assert.equal(portfolioAfterLegacy.models, undefined)
    assert.equal(portfolioAfterLegacy.works.length, 1)

    // Демо-ссылка разрешает скачивание по умолчанию
    const share = await designer.request(`/api/models/${hiddenId}/share`, { method: 'POST' })
    assert.equal(share.status, 200)
    assert.equal(share.data.shareDownloadsDisabled, false)
    const shareDownload = await fetch(`${base}/api/public/${share.data.token}/model?download=1`)
    assert.equal(shareDownload.status, 200)
    assert.match(shareDownload.headers.get('content-disposition') || '', /^attachment;/)
    const shareDownloadBytes = Buffer.from(await shareDownload.arrayBuffer())
    assertPublicWatermark(shareDownload.headers, shareDownloadBytes, 'test-default-visitor-0001', share.data.token)
    const blockShareDownload = await designer.request(`/api/models/${hiddenId}/share`, {
      method: 'PATCH',
      json: { downloadsDisabled: true },
    })
    assert.equal(blockShareDownload.status, 200)
    const shareDownloadBlocked = await fetch(`${base}/api/public/${share.data.token}/model?download=1`)
    assert.equal(shareDownloadBlocked.status, 403)
    assert.equal((await shareDownloadBlocked.json()).error, 'downloads_disabled')
  })

  await t.test('admin panel: access control, analytics, moderation and audit', async () => {
    const admin = createClient(base)
    const adminRegister = await admin.request('/api/auth/register', {
      method: 'POST',
      json: { email: 'admin@example.test', name: 'Администратор', password: 'admin-pass-123' },
    })
    assert.equal(adminRegister.status, 200)
    // Неподтверждённый email из ADMIN_EMAILS не даёт прав владельца
    assert.equal(adminRegister.data.user.isAdmin, false)
    assert.equal((await admin.request('/api/admin/overview')).status, 403)
    await verifyEmailFor(server, admin, 'admin@example.test')
    assert.equal((await admin.request('/api/me')).data.user.isAdmin, true)

    const victim = createClient(base)
    const victimRegister = await victim.request('/api/auth/register', {
      method: 'POST',
      json: { email: 'victim@example.test', name: 'Тестовый клиент', password: 'victim-pass-123' },
    })
    assert.equal(victimRegister.status, 200)
    assert.equal(victimRegister.data.user.isAdmin, false)
    await verifyEmailFor(server, victim, 'victim@example.test')

    // Доступ только для администратора
    assert.equal((await fetch(`${base}/api/admin/overview`)).status, 401)
    assert.equal((await victim.request('/api/admin/overview')).status, 403)
    assert.equal((await victim.request('/api/admin/users')).status, 403)
    assert.equal((await victim.request('/api/admin/analytics?days=7')).status, 403)

    const overview = await admin.request('/api/admin/overview')
    assert.equal(overview.status, 200)
    assert.equal(overview.data.system.storage, 'local')
    assert.equal(overview.data.system.files, 'local')
    assert.ok(overview.data.users.total >= 2)
    assert.ok(overview.data.models.active >= 1)
    assert.ok(Array.isArray(overview.data.recentUsers))
    assert.ok(Array.isArray(overview.data.recentModels))
    for (const secretField of ['passwordHash', 'resetTokenHash', 'verifyTokenHash', 'telegramLinkCode', 'storedName', 'shareToken']) {
      assert.equal(overview.text.includes(secretField), false, `overview must not expose ${secretField}`)
    }

    const analytics = await admin.request('/api/admin/analytics?days=7')
    assert.equal(analytics.status, 200)
    assert.equal(analytics.data.days, 7)
    assert.equal(analytics.data.series.length, 7)
    assert.equal(analytics.data.series[0].weight, undefined)
    assert.ok(Array.isArray(analytics.data.topModels))
    assert.ok(Array.isArray(analytics.data.topDesigners))
    assert.ok(Array.isArray(analytics.data.devices))
    assert.ok(Array.isArray(analytics.data.referrers))
    const analyticsFallback = await admin.request('/api/admin/analytics?days=999')
    assert.equal(analyticsFallback.data.days, 7)

    // Управление администраторами: владелец защищён, остальных можно добавлять и снимать
    const adminsList = await admin.request('/api/admin/admins')
    assert.equal(adminsList.status, 200)
    const ownerRow = adminsList.data.admins.find((item) => item.email === 'admin@example.test')
    assert.equal(ownerRow.isOwner, true)
    assert.equal(ownerRow.removable, false)
    assert.equal(adminsList.data.ownerEmails, undefined)
    assert.equal((await victim.request('/api/admin/admins')).status, 403)
    assert.equal(
      (await victim.request('/api/admin/admins', { method: 'POST', json: { email: 'nobody@example.test' } })).status,
      403,
    )
    assert.equal(
      (await victim.request(`/api/admin/admins/${adminRegister.data.user.id}`, { method: 'DELETE' })).status,
      403,
    )

    const addUnknown = await admin.request('/api/admin/admins', { method: 'POST', json: { email: 'nobody@example.test' } })
    assert.equal(addUnknown.status, 404)
    assert.equal(addUnknown.data.error, 'user_not_found')
    const addOwnerAgain = await admin.request('/api/admin/admins', { method: 'POST', json: { email: 'admin@example.test' } })
    assert.equal(addOwnerAgain.status, 409)
    assert.equal(addOwnerAgain.data.error, 'already_admin')
    const addDemoAdmin = await admin.request('/api/admin/admins', { method: 'POST', json: { email: 'demo@jewelcast.local' } })
    assert.equal(addDemoAdmin.status, 400)
    assert.equal(addDemoAdmin.data.error, 'demo_protected')

    const addVictimAdmin = await admin.request('/api/admin/admins', { method: 'POST', json: { email: 'victim@example.test' } })
    assert.equal(addVictimAdmin.status, 200)
    assert.equal(addVictimAdmin.data.admin.email, 'victim@example.test')
    assert.equal((await victim.request('/api/admin/overview')).status, 200)
    assert.equal((await victim.request('/api/me')).data.user.isAdmin, true)

    // Владельца нельзя снять даже другому админу; его сессии тоже защищены; себя снять нельзя; обычный админ снимается владельцем
    const ownerSessionsAttempt = await victim.request(`/api/admin/users/${adminRegister.data.user.id}/revoke-sessions`, { method: 'POST' })
    assert.equal(ownerSessionsAttempt.status, 403)
    assert.equal(ownerSessionsAttempt.data.error, 'owner_protected')
    const ownerRemoveAttempt = await victim.request(`/api/admin/admins/${adminRegister.data.user.id}`, { method: 'DELETE' })
    assert.equal(ownerRemoveAttempt.status, 403)
    assert.equal(ownerRemoveAttempt.data.error, 'owner_protected')
    const selfRemoveAttempt = await victim.request(`/api/admin/admins/${victimRegister.data.user.id}`, { method: 'DELETE' })
    assert.equal(selfRemoveAttempt.status, 400)
    assert.equal(selfRemoveAttempt.data.error, 'cannot_modify_self')
    assert.equal(
      (await victim.request(`/api/admin/users/${adminRegister.data.user.id}/block`, { method: 'POST', json: { blocked: true } })).status,
      403,
    )
    const removeVictimAdmin = await admin.request(`/api/admin/admins/${victimRegister.data.user.id}`, { method: 'DELETE' })
    assert.equal(removeVictimAdmin.status, 200)
    assert.equal(removeVictimAdmin.data.revokedSessions >= 1, true)
    // Снятие админ-прав также завершает сессии бывшего админа
    assert.equal((await victim.request('/api/admin/overview')).status, 401)
    assert.equal((await victim.request('/api/me')).data.user, null)
    const victimRelogin = await victim.request('/api/auth/login', {
      method: 'POST',
      json: { email: 'victim@example.test', password: 'victim-pass-123' },
    })
    assert.equal(victimRelogin.status, 200)
    assert.equal(victimRelogin.data.user.isAdmin, false)
    assert.equal((await victim.request('/api/admin/overview')).status, 403)
    const removeVictimAgain = await admin.request(`/api/admin/admins/${victimRegister.data.user.id}`, { method: 'DELETE' })
    assert.equal(removeVictimAgain.status, 400)
    assert.equal(removeVictimAgain.data.error, 'not_admin')

    const users = await admin.request('/api/admin/users?limit=100')
    assert.equal(users.status, 200)
    for (const secretField of ['passwordHash', 'resetTokenHash', 'verifyTokenHash', 'telegramChatId']) {
      assert.equal(users.text.includes(secretField), false, `users must not expose ${secretField}`)
    }
    const victimRow = users.data.users.find((user) => user.email === 'victim@example.test')
    const adminRow = users.data.users.find((user) => user.email === 'admin@example.test')
    assert.equal(victimRow.isAdmin, false)
    assert.equal(adminRow.isAdmin, true)
    assert.equal(adminRow.isOwner, true)
    assert.ok(victimRow.sessionsCount >= 1)
    const search = await admin.request('/api/admin/users?q=victim')
    assert.equal(search.status, 200)
    assert.ok(search.data.users.every((user) => `${user.email} ${user.name}`.toLowerCase().includes('victim')))

    // Жертва загружает модель и создаёт публичную ссылку
    const victimUpload = await victim.request('/api/models', {
      method: 'POST',
      json: { name: 'Модель для модерации', fileName: 'moderation.stl', dataBase64: tinyBinaryStl().toString('base64') },
    })
    assert.equal(victimUpload.status, 200)
    const moderatedModelId = victimUpload.data.model.id
    const moderatedFile = path.join(server.dataDir, 'uploads', `${moderatedModelId}.stl`)
    assert.equal(fs.existsSync(moderatedFile), true)
    const victimShare = await victim.request(`/api/models/${moderatedModelId}/share`, { method: 'POST' })
    assert.equal(victimShare.status, 200)
    const victimToken = victimShare.data.token

    // Предпросмотр модели администратором: ссылка-как-по-ссылке, только для этого админа и только чтение
    const adminPreview = await admin.request(`/api/admin/models/${moderatedModelId}/preview`, { method: 'POST' })
    assert.equal(adminPreview.status, 200)
    assert.ok(adminPreview.data.token.startsWith('pv_'))
    assert.equal(adminPreview.data.url, `/#/v/${adminPreview.data.token}`)
    const previewToken = adminPreview.data.token
    assert.equal((await fetch(`${base}/api/public/${previewToken}`)).status, 403)
    assert.equal((await victim.request(`/api/public/${previewToken}`)).status, 403)
    assert.equal((await victim.request(`/api/admin/models/${moderatedModelId}/preview`, { method: 'POST' })).status, 403)
    const previewMeta = await admin.request(`/api/public/${previewToken}`)
    assert.equal(previewMeta.status, 200)
    assert.equal(previewMeta.data.adminPreview, true)
    assert.equal(previewMeta.data.model.name, 'Модель для модерации')
    assert.match(previewMeta.data.viewerToken, /^[a-f0-9]{48}$/)
    const previewDownload = await fetch(`${base}/api/public/${previewToken}/model?download=1`, { headers: { cookie: admin.cookie } })
    assert.equal(previewDownload.status, 403)
    assert.equal((await fetch(`${base}/api/public/${previewToken}/model`, { headers: { cookie: admin.cookie } })).status, 403)
    const previewFile = await fetch(`${base}/api/public/${previewToken}/model`, {
      headers: { cookie: admin.cookie, 'x-jewelcast-view': previewMeta.data.viewerToken, 'sec-fetch-site': 'same-origin' },
    })
    assert.equal(previewFile.status, 200)
    assert.equal(previewFile.headers.get('content-type'), 'application/octet-stream')
    assert.equal(previewFile.headers.get('x-jewelcast-encoding'), 'jc1')
    const previewBytes = Buffer.from(await previewFile.arrayBuffer())
    assertPreviewGeometry(previewBytes, previewMeta.data.viewerToken, tinyBinaryStl())
    const previewComment = await admin.request(`/api/public/${previewToken}/comments`, {
      method: 'POST',
      json: { visitorId: VISITOR_A, text: 'нельзя', point: { x: 0, y: 0, z: 0 } },
    })
    assert.equal(previewComment.status, 403)
    assert.equal(previewComment.data.error, 'admin_preview_readonly')
    assert.equal(
      (await admin.request(`/api/public/${previewToken}/events`, { method: 'POST', json: { visitorId: VISITOR_A, type: 'view' } })).status,
      403,
    )
    assert.equal(
      (await admin.request(`/api/public/${previewToken}/delete`, { method: 'POST', json: { visitorId: VISITOR_A } })).status,
      403,
    )

    const adminModels = await admin.request(`/api/admin/models?q=${encodeURIComponent('модерации')}`)
    assert.equal(adminModels.status, 200)
    assert.equal(adminModels.data.models.length, 1)
    assert.equal(adminModels.data.models[0].id, moderatedModelId)
    assert.equal(adminModels.data.models[0].ownerEmail, 'victim@example.test')
    assert.equal(adminModels.text.includes(victimToken), false)
    assert.equal(adminModels.text.includes('storedName'), false)

    // Нельзя заблокировать себя
    const selfBlock = await admin.request(`/api/admin/users/${adminRegister.data.user.id}/block`, {
      method: 'POST',
      json: { blocked: true },
    })
    assert.equal(selfBlock.status, 400)

    // Блокировка: сессии завершаются, вход запрещён, публичная ссылка не ломается
    const block = await admin.request(`/api/admin/users/${victimRegister.data.user.id}/block`, {
      method: 'POST',
      json: { blocked: true, reason: 'Проверка модерации' },
    })
    assert.equal(block.status, 200)
    assert.equal(block.data.user.blocked, true)
    assert.ok(block.data.revokedSessions >= 1)
    assert.equal((await victim.request('/api/me')).data.user, null)
    const blockedLogin = await createClient(base).request('/api/auth/login', {
      method: 'POST',
      json: { email: 'victim@example.test', password: 'victim-pass-123' },
    })
    assert.equal(blockedLogin.status, 403)
    assert.equal(blockedLogin.data.error, 'account_blocked')
    const publicBlockedByOwner = await fetch(`${base}/api/public/${victimToken}`, { headers: { 'x-visitor-id': VISITOR_A } })
    assert.equal(publicBlockedByOwner.status, 404)

    const unblock = await admin.request(`/api/admin/users/${victimRegister.data.user.id}/block`, {
      method: 'POST',
      json: { blocked: false },
    })
    assert.equal(unblock.status, 200)
    assert.equal(unblock.data.user.blocked, false)
    const publicRestored = await fetch(`${base}/api/public/${victimToken}`, { headers: { 'x-visitor-id': VISITOR_A } })
    assert.equal(publicRestored.status, 200)

    const victimSecond = createClient(base)
    const relogin = await victimSecond.request('/api/auth/login', {
      method: 'POST',
      json: { email: 'victim@example.test', password: 'victim-pass-123' },
    })
    assert.equal(relogin.status, 200)
    const revoked = await admin.request(`/api/admin/users/${victimRegister.data.user.id}/revoke-sessions`, { method: 'POST' })
    assert.equal(revoked.status, 200)
    assert.ok(revoked.data.revokedSessions >= 1)
    assert.equal((await victimSecond.request('/api/me')).data.user, null)

    // Отзыв публичной ссылки и удаление модели администратором
    const revokeLink = await admin.request(`/api/admin/models/${moderatedModelId}/revoke-link`, { method: 'POST' })
    assert.equal(revokeLink.status, 200)
    const revokedPublic = await fetch(`${base}/api/public/${victimToken}`)
    assert.equal(revokedPublic.status, 404)
    const previewAfterRevoke = await admin.request(`/api/public/${previewToken}`)
    assert.equal(previewAfterRevoke.status, 200)
    assert.equal(previewAfterRevoke.data.adminPreview, true)
    const deleteModel = await admin.request(`/api/admin/models/${moderatedModelId}`, { method: 'DELETE' })
    assert.equal(deleteModel.status, 200)
    assert.equal(fs.existsSync(moderatedFile), false)
    const activeModels = await admin.request('/api/admin/models?limit=100')
    assert.equal(activeModels.data.models.some((model) => model.id === moderatedModelId), false)
    const allModels = await admin.request('/api/admin/models?limit=100&includeDeleted=1')
    assert.equal(allModels.data.models.some((model) => model.id === moderatedModelId && model.deletedAt), true)

    // Журнал действий

    const audit = await admin.request('/api/admin/audit')
    assert.equal(audit.status, 200)
    const actions = audit.data.entries.map((entry) => entry.action)
    for (const expected of ['user.block', 'user.unblock', 'user.revoke_sessions', 'model.revoke_link', 'model.delete', 'model.preview', 'admin.add', 'admin.remove']) {
      assert.ok(actions.includes(expected), `audit should contain ${expected}`)
    }
    const firstEntry = audit.data.entries[0]
    assert.equal(firstEntry.adminEmail, 'admin@example.test')
    assert.equal(typeof firstEntry.at, 'string')
    assert.equal(audit.text.includes('admin-pass-123'), false)
    assert.equal(audit.text.includes('victim-pass-123'), false)
  })
})

test('public demo account is read-only in protected mode', async (t) => {
  const server = await startServer({ DEMO_READONLY: '1' })
  t.after(() => server.stop())
  const { base } = server
  const client = createClient(base)
  const login = await client.request('/api/auth/login', {
    method: 'POST',
    json: { email: 'demo@jewelcast.local', password: 'jewelcast' },
  })
  assert.equal(login.status, 200)
  assert.equal(login.data.user.isAdmin, false)
  assert.equal(login.data.user.name, 'Анна Ювелир')

  const patchProfile = await client.request('/api/me', { method: 'PATCH', json: { name: 'Взлом' } })
  assert.equal(patchProfile.status, 403)
  assert.equal(patchProfile.data.error, 'demo_readonly')
  const upload = await client.request('/api/models', {
    method: 'POST',
    json: { name: 'Лишнее', fileName: 'extra.stl', dataBase64: tinyBinaryStl().toString('base64') },
  })
  assert.equal(upload.status, 403)
  assert.equal(upload.data.error, 'demo_readonly')
  const changePassword = await client.request('/api/me/password', {
    method: 'POST',
    json: { currentPassword: 'jewelcast', newPassword: 'hacked-pass-1' },
  })
  assert.equal(changePassword.status, 403)
  const deleteAccount = await client.request('/api/me', { method: 'DELETE', json: { password: 'jewelcast' } })
  assert.equal(deleteAccount.status, 403)
  const demoMeta = await fetch(`${base}/api/public/demo-link`).then((response) => response.json())
  assert.equal(demoMeta.model?.name, 'JewelCast')
  assert.equal(demoMeta.demoLink, true)
  assert.equal(demoMeta.model?.fileUrl, '/api/public/demo-link/model')
  const demoFinish = await fetch(`${base}/api/public/demo-link/events`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-visitor-id': VISITOR_A },
    body: JSON.stringify({ visitorId: VISITOR_A, type: 'no-edits' }),
  })
  assert.equal(demoFinish.status, 403)
  assert.equal((await demoFinish.json()).error, 'demo_protected')

  // Постоянная демо-ссылка строгого 2D-просмотра: 3 проекции, без геометрии.
  const demoStrictRes = await fetch(`${base}/api/public/demo-strict`)
  assert.equal(demoStrictRes.status, 200)
  const demoStrictMeta = await demoStrictRes.json()
  assert.equal(demoStrictMeta.strictMode, true)
  assert.equal(demoStrictMeta.demoLink, true)
  assert.equal(demoStrictMeta.viewerToken, undefined)
  assert.equal(demoStrictMeta.model?.name, 'JewelCast · защищённый 2D')
  assert.equal(demoStrictMeta.model?.fileUrl, undefined)
  assert.equal(demoStrictMeta.model?.viewFrames?.count, 108)
  assert.deepEqual(demoStrictMeta.model?.viewFrames?.axes, ['y', 'x', 'z'])
  assert.deepEqual(demoStrictMeta.model?.viewFrames?.projections, {
    y: { offset: 0, count: 16 },
    x: { offset: 16, count: 16 },
    z: { offset: 32, count: 16 },
  })
  assert.deepEqual(demoStrictMeta.model?.viewFrames?.orbit, {
    offset: 48,
    count: 60,
    yaw: 12,
    pitch: 5,
  })
  assert.equal(demoStrictMeta.model?.viewFrames?.width, 800)
  assert.equal(demoStrictMeta.model?.viewFrames?.height, 600)
  assert.equal(demoStrictMeta.model?.stats, undefined)
  assert.equal(demoStrictMeta.model?.meshCheck, undefined)
  assert.ok(demoStrictMeta.model?.dimensions?.x > 0)
  assert.equal(demoStrictMeta.model?.aiProtection, true)
  assert.equal(demoStrictMeta.model?.viewFrames?.aiProtection, true)
  assert.ok(demoStrictMeta.model?.dimensions?.y > 0)
  assert.ok(demoStrictMeta.model?.dimensions?.z > 0)
  assert.ok(demoStrictMeta.framesToken, 'strict meta issues a short-lived frames token')
  const demoStrictModel = await fetch(`${base}/api/public/demo-strict/model`)
  assert.equal(demoStrictModel.status, 403)
  assert.equal((await demoStrictModel.json()).error, 'strict_mode')
  const demoStrictFrameNoToken = await fetch(`${base}/api/public/demo-strict/view/0`)
  assert.equal(demoStrictFrameNoToken.status, 403)
  assert.equal((await demoStrictFrameNoToken.json()).error, 'frames_token_required')
  const demoStrictFrame = await fetch(`${base}/api/public/demo-strict/view/0`, {
    headers: { 'x-jc-frames-token': demoStrictMeta.framesToken },
  })
  assert.equal(demoStrictFrame.status, 200)
  assert.equal(demoStrictFrame.headers.get('content-type'), 'image/webp')
  const demoStrictFrameBytes = Buffer.from(await demoStrictFrame.arrayBuffer())
  assert.equal(demoStrictFrameBytes.subarray(0, 4).toString('ascii'), 'RIFF')
  const demoStrictOrbitFrame = await fetch(`${base}/api/public/demo-strict/view/107`, {
    headers: { 'x-jc-frames-token': demoStrictMeta.framesToken },
  })
  assert.equal(demoStrictOrbitFrame.status, 200)
  await demoStrictOrbitFrame.arrayBuffer()
  const demoStrictRequest = await fetch(`${base}/api/public/demo-strict/request-3d`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ visitorId: VISITOR_A }),
  })
  assert.equal(demoStrictRequest.status, 403)
  assert.equal((await demoStrictRequest.json()).error, 'demo_protected')
  const demoStrictFinish = await fetch(`${base}/api/public/demo-strict/events`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-visitor-id': VISITOR_A },
    body: JSON.stringify({ visitorId: VISITOR_A, type: 'no-edits' }),
  })
  assert.equal(demoStrictFinish.status, 403)
  assert.equal((await demoStrictFinish.json()).error, 'demo_protected')
  const logout = await client.request('/api/auth/logout', { method: 'POST' })
  assert.equal(logout.status, 200)
})

test('owner streams close on logout and password rotation; PATCH validation is atomic; demo cannot be blocked', async (t) => {
  const server = await startServer({ ADMIN_EMAILS: 'admin@example.test' })
  t.after(() => server.stop())
  const { base } = server

  const client = createClient(base)
  const email = 'streams@example.test'
  const register = await client.request('/api/auth/register', {
    method: 'POST',
    json: { email, name: 'Streams Tester', password: 'streams-pass-123' },
  })
  assert.equal(register.status, 200)
  const upload = await client.request('/api/models', {
    method: 'POST',
    json: { name: 'Streams Model', fileName: 'streams.stl', dataBase64: tinyBinaryStl().toString('base64') },
  })
  assert.equal(upload.status, 200)
  const modelId = upload.data.model.id
  const share = await client.request(`/api/models/${modelId}/share`, { method: 'POST' })
  assert.equal(share.status, 200)

  // PATCH модели: невалидная таблица камней не должна применять новое имя
  const badModelPatch = await client.request(`/api/models/${modelId}`, {
    method: 'PATCH',
    json: { name: 'SHOULD NOT APPLY', stonesTable: 'bad' },
  })
  assert.equal(badModelPatch.status, 400)
  assert.equal(badModelPatch.data.error, 'bad_stones_table')
  const afterBadModelPatch = await client.request(`/api/models/${modelId}`)
  assert.equal(afterBadModelPatch.data.model.name, 'Streams Model')

  // PATCH ссылки: короткий пароль не должен применять новый срок
  const futureIso = new Date(Date.now() + 60 * 60 * 1000).toISOString()
  const badSharePatch = await client.request(`/api/models/${modelId}/share`, {
    method: 'PATCH',
    json: { expiresAt: futureIso, password: 'x' },
  })
  assert.equal(badSharePatch.status, 400)
  const afterBadSharePatch = await client.request(`/api/models/${modelId}`)
  assert.equal(afterBadSharePatch.data.model.shareExpiresAt, null)
  assert.equal(afterBadSharePatch.data.model.shareHasPassword, false)

  const openOwnerStreams = async () => {
    const userStream = await openSSE(`${base}/api/stream`, { Cookie: client.cookie })
    assert.equal(userStream.response.status, 200)
    assert.ok(await userStream.waitFor((frame) => frame.kind === 'connected'))
    const modelStream = await openSSE(`${base}/api/models/${modelId}/stream`, { Cookie: client.cookie })
    assert.equal(modelStream.response.status, 200)
    assert.ok(await modelStream.waitFor((frame) => frame.kind === 'connected'))
    return { userStream, modelStream }
  }

  // Выход закрывает SSE только текущей сессии
  const afterLoginStreams = await openOwnerStreams()
  assert.equal((await client.request('/api/auth/logout', { method: 'POST' })).status, 200)
  assert.equal(await afterLoginStreams.userStream.waitClosed(), true)
  assert.equal(await afterLoginStreams.modelStream.waitClosed(), true)

  // Смена пароля завершает все сессии и закрывает их SSE
  assert.equal((await client.request('/api/auth/login', {
    method: 'POST',
    json: { email, password: 'streams-pass-123' },
  })).status, 200)
  const afterChangeStreams = await openOwnerStreams()
  const changePassword = await client.request('/api/me/password', {
    method: 'POST',
    json: { currentPassword: 'streams-pass-123', newPassword: 'streams-pass-456' },
  })
  assert.equal(changePassword.status, 200)
  assert.equal(await afterChangeStreams.userStream.waitClosed(), true)
  assert.equal(await afterChangeStreams.modelStream.waitClosed(), true)

  // Сброс пароля по почте тоже закрывает старые SSE
  const afterResetStreams = await openOwnerStreams()
  assert.equal((await client.request('/api/auth/forgot-password', {
    method: 'POST',
    json: { email },
  })).status, 200)
  const resetToken = await waitForEmailToken(server, email, 'reset-password')
  assert.ok(resetToken)
  const reset = await client.request('/api/auth/reset-password', {
    method: 'POST',
    json: { token: resetToken, password: 'streams-pass-789' },
  })
  assert.equal(reset.status, 200)
  assert.equal(await afterResetStreams.userStream.waitClosed(), true)
  assert.equal(await afterResetStreams.modelStream.waitClosed(), true)

  // Демо-аккаунт нельзя заблокировать из админки
  const admin = createClient(base)
  const adminRegister = await admin.request('/api/auth/register', {
    method: 'POST',
    json: { email: 'admin@example.test', name: 'Admin Tester', password: 'admin-pass-123' },
  })
  assert.equal(adminRegister.status, 200)
  assert.equal(adminRegister.data.user.isAdmin, false)
  await verifyEmailFor(server, admin, 'admin@example.test')
  const blockDemo = await admin.request('/api/admin/users/demo-designer/block', {
    method: 'POST',
    json: { blocked: true },
  })
  assert.equal(blockDemo.status, 400)
  assert.equal(blockDemo.data.error, 'demo_protected')
})

test('admin 2FA: setup, login challenge, recovery codes, disable and admin gate', async (t) => {
  const server = await startServer({ ADMIN_EMAILS: 'owner2fa@example.test', ADMIN_2FA_REQUIRED: '1' })
  t.after(() => server.stop())
  const { base } = server
  const email = 'owner2fa@example.test'
  const password = 'owner-2fa-pass-123'
  const owner = createClient(base)

  const register = await owner.request('/api/auth/register', {
    method: 'POST',
    json: { email, name: 'Owner 2FA', password },
  })
  assert.equal(register.status, 200)
  assert.equal(register.data.user.isAdmin, false)
  await verifyEmailFor(server, owner, email)
  assert.equal((await owner.request('/api/me')).data.user.isAdmin, true)

  // Без включённой 2FA админка недоступна
  const beforeSetup = await owner.request('/api/admin/overview')
  assert.equal(beforeSetup.status, 403)
  assert.equal(beforeSetup.data.error, 'two_factor_setup_required')

  const badSetup = await owner.request('/api/me/2fa/setup', { method: 'POST', json: { password: 'wrong-password' } })
  assert.equal(badSetup.status, 400)
  assert.equal(badSetup.data.error, 'bad_password')
  const setup = await owner.request('/api/me/2fa/setup', { method: 'POST', json: { password } })
  assert.equal(setup.status, 200)
  assert.match(setup.data.secret, /^[A-Z2-7]{32}$/)
  assert.match(setup.data.otpauthUrl, /^otpauth:\/\/totp\//)

  const badEnable = await owner.request('/api/me/2fa/enable', { method: 'POST', json: { code: '000000' } })
  assert.equal(badEnable.status, 400)
  assert.equal(badEnable.data.error, 'bad_two_factor_code')

  const enable = await owner.request('/api/me/2fa/enable', {
    method: 'POST',
    json: { code: generateTotp(setup.data.secret, { offset: -1 }) },
  })
  assert.equal(enable.status, 200)
  assert.equal(enable.data.recoveryCodes.length, 10)
  assert.equal(enable.data.user.twoFactorEnabled, true)
  assert.equal((await owner.request('/api/admin/overview')).status, 200)

  // Предпросмотр модели тоже требует 2FA-подтверждённую админскую сессию
  const modelCreate = await owner.request('/api/models', {
    method: 'POST',
    json: { name: '2FA Preview Model', fileName: 'twofa.stl', dataBase64: tinyBinaryStl().toString('base64') },
  })
  assert.equal(modelCreate.status, 200)
  const preview = await owner.request(`/api/admin/models/${modelCreate.data.model.id}/preview`, { method: 'POST' })
  assert.equal(preview.status, 200)
  assert.equal((await owner.request(`/api/public/${preview.data.token}`)).status, 200)

  const status = await owner.request('/api/me/2fa')
  assert.equal(status.data.enabled, true)
  assert.equal(status.data.recoveryCodesLeft, 10)
  assert.equal(JSON.stringify(status.data).includes(setup.data.secret), false)

  assert.equal((await owner.request('/api/auth/logout', { method: 'POST' })).status, 200)

  // Вход с включённой 2FA не создаёт сессию до подтверждения кода
  const login = await owner.request('/api/auth/login', { method: 'POST', json: { email, password } })
  assert.equal(login.status, 200)
  assert.equal(login.data.twoFactorRequired, true)
  assert.match(login.data.challengeToken, /^[a-f0-9]{64}$/)
  assert.equal((await owner.request('/api/me')).data.user, null)

  const wrongCode = await owner.request('/api/auth/2fa', {
    method: 'POST',
    json: { challengeToken: login.data.challengeToken, code: '000000' },
  })
  assert.equal(wrongCode.status, 401)
  assert.equal(wrongCode.data.error, 'bad_two_factor_code')

  const verified = await owner.request('/api/auth/2fa', {
    method: 'POST',
    json: { challengeToken: login.data.challengeToken, code: generateTotp(setup.data.secret) },
  })
  assert.equal(verified.status, 200)
  assert.equal(verified.data.user.email, email)
  assert.equal((await owner.request('/api/admin/overview')).status, 200)
  assert.equal((await owner.request('/api/auth/logout', { method: 'POST' })).status, 200)

  // Вход по резервному коду; повторно тот же код не срабатывает
  const loginRecovery = await owner.request('/api/auth/login', { method: 'POST', json: { email, password } })
  const recoveryLogin = await owner.request('/api/auth/2fa', {
    method: 'POST',
    json: { challengeToken: loginRecovery.data.challengeToken, code: enable.data.recoveryCodes[0] },
  })
  assert.equal(recoveryLogin.status, 200)
  assert.equal(recoveryLogin.data.recoveryCodeUsed, true)
  assert.equal(recoveryLogin.data.recoveryCodesLeft, 9)
  assert.deepEqual(await owner.request('/api/me/2fa').then((r) => r.data), { enabled: true, method: 'totp', recoveryCodesLeft: 9 })
  assert.equal((await owner.request('/api/auth/logout', { method: 'POST' })).status, 200)

  const loginReuse = await owner.request('/api/auth/login', { method: 'POST', json: { email, password } })
  const reuse = await owner.request('/api/auth/2fa', {
    method: 'POST',
    json: { challengeToken: loginReuse.data.challengeToken, code: enable.data.recoveryCodes[0] },
  })
  assert.equal(reuse.status, 401)
  const secondRecovery = await owner.request('/api/auth/2fa', {
    method: 'POST',
    json: { challengeToken: loginReuse.data.challengeToken, code: enable.data.recoveryCodes[1] },
  })
  assert.equal(secondRecovery.status, 200)

  // Отключение требует пароль и действующий код
  const badDisable = await owner.request('/api/me/2fa/disable', {
    method: 'POST',
    json: { password: 'wrong-password', code: generateTotp(setup.data.secret) },
  })
  assert.equal(badDisable.status, 400)
  assert.equal(badDisable.data.error, 'bad_password')
  const disable = await owner.request('/api/me/2fa/disable', {
    method: 'POST',
    json: { password, code: generateTotp(setup.data.secret, { offset: 1 }) },
  })
  assert.equal(disable.status, 200)
  assert.equal(disable.data.user.twoFactorEnabled, false)
  const afterDisable = await owner.request('/api/admin/overview')
  assert.equal(afterDisable.status, 403)
  assert.equal(afterDisable.data.error, 'two_factor_setup_required')
  const previewAfterDisable = await owner.request(`/api/public/${preview.data.token}`)
  assert.equal(previewAfterDisable.status, 403)
  assert.equal(previewAfterDisable.data.error, 'admin_preview_forbidden')

  assert.equal((await owner.request('/api/auth/logout', { method: 'POST' })).status, 200)
  const simpleLogin = await owner.request('/api/auth/login', { method: 'POST', json: { email, password } })
  assert.equal(simpleLogin.status, 200)
  assert.equal(simpleLogin.data.user.email, email)
  assert.equal(simpleLogin.data.twoFactorRequired, undefined)
})

test('email 2FA: enable by email code, login without authenticator app and disable', async (t) => {
  const server = await startServer({ ADMIN_EMAILS: 'owner-mail-2fa@example.test', ADMIN_2FA_REQUIRED: '1' })
  t.after(() => server.stop())
  const { base } = server
  const email = 'owner-mail-2fa@example.test'
  const password = 'owner-mail-2fa-pass-123'
  const owner = createClient(base)

  function lastEmailCode(to, subjectPart, fromIndex = 0) {
    const chunks = String(server.logs()).slice(fromIndex).split('[email:dev] ')
    for (let i = chunks.length - 1; i >= 0; i -= 1) {
      const chunk = chunks[i]
      if (!chunk.includes(`to=${to} `) || !chunk.includes(subjectPart)) continue
      const match = chunk.match(/Код: (\d{6})/)
      if (match) return match[1]
    }
    return ''
  }

  async function waitForEmailCode(to, subjectPart, fromIndex, timeoutMs = 3000) {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      const code = lastEmailCode(to, subjectPart, fromIndex)
      if (code) return code
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    return ''
  }

  const register = await owner.request('/api/auth/register', {
    method: 'POST',
    json: { email, name: 'Owner Mail 2FA', password },
  })
  assert.equal(register.status, 200)

  // Без подтверждённого email код на почту включить нельзя
  const unverified = await owner.request('/api/me/2fa/email/setup', { method: 'POST', json: { password } })
  assert.equal(unverified.status, 400)
  assert.equal(unverified.data.error, 'email_not_verified')

  await verifyEmailFor(server, owner, email)
  assert.equal((await owner.request('/api/admin/overview')).status, 403)

  const badPassword = await owner.request('/api/me/2fa/email/setup', { method: 'POST', json: { password: 'wrong-password' } })
  assert.equal(badPassword.status, 400)
  assert.equal(badPassword.data.error, 'bad_password')

  const logStart = server.logs().length
  const setup = await owner.request('/api/me/2fa/email/setup', { method: 'POST', json: { password } })
  assert.equal(setup.status, 200)
  assert.equal(setup.data.sent, true)
  const setupCode = await waitForEmailCode(email, 'подключение 2FA', logStart)
  assert.match(setupCode, /^\d{6}$/)

  const badEnable = await owner.request('/api/me/2fa/email/enable', { method: 'POST', json: { code: '000000' } })
  assert.equal(badEnable.status, 400)
  assert.equal(badEnable.data.error, 'bad_two_factor_code')
  const enable = await owner.request('/api/me/2fa/email/enable', { method: 'POST', json: { code: setupCode } })
  assert.equal(enable.status, 200)
  assert.equal(enable.data.method, 'email')
  assert.equal(enable.data.user.twoFactorEnabled, true)
  assert.deepEqual(await owner.request('/api/me/2fa').then((r) => r.data), { enabled: true, method: 'email', recoveryCodesLeft: 0 })
  assert.equal((await owner.request('/api/admin/overview')).status, 200)

  assert.equal((await owner.request('/api/auth/logout', { method: 'POST' })).status, 200)
  const loginLogStart = server.logs().length
  const login = await owner.request('/api/auth/login', { method: 'POST', json: { email, password } })
  assert.equal(login.status, 200)
  assert.equal(login.data.twoFactorRequired, true)
  assert.equal(login.data.method, 'email')
  assert.match(login.data.challengeToken, /^[a-f0-9]{64}$/)
  assert.equal((await owner.request('/api/me')).data.user, null)
  const loginCode = await waitForEmailCode(email, 'код для входа', loginLogStart)
  assert.match(loginCode, /^\d{6}$/)

  const wrongCode = await owner.request('/api/auth/2fa', {
    method: 'POST',
    json: { challengeToken: login.data.challengeToken, code: '000000' },
  })
  assert.equal(wrongCode.status, 401)
  assert.equal(wrongCode.data.error, 'bad_two_factor_code')
  const verified = await owner.request('/api/auth/2fa', {
    method: 'POST',
    json: { challengeToken: login.data.challengeToken, code: loginCode },
  })
  assert.equal(verified.status, 200)
  assert.equal(verified.data.user.email, email)
  assert.equal((await owner.request('/api/admin/overview')).status, 200)

  const badDisable = await owner.request('/api/me/2fa/disable', { method: 'POST', json: { password: 'wrong-password' } })
  assert.equal(badDisable.status, 400)
  assert.equal(badDisable.data.error, 'bad_password')
  const disableStart = server.logs().length
  const disableSetup = await owner.request('/api/me/2fa/email/disable/setup', { method: 'POST', json: { password } })
  assert.equal(disableSetup.status, 200)
  assert.equal(disableSetup.data.sent, true)
  const disableCode = await waitForEmailCode(email, 'отключение 2FA', disableStart)
  assert.match(disableCode, /^\d{6}$/)
  const disableWithoutCode = await owner.request('/api/me/2fa/disable', { method: 'POST', json: { password } })
  assert.equal(disableWithoutCode.status, 400)
  assert.equal(disableWithoutCode.data.error, 'disable_code_required')
  const disableBadCode = await owner.request('/api/me/2fa/disable', {
    method: 'POST',
    json: { password, code: '000000' },
  })
  assert.equal(disableBadCode.status, 400)
  assert.equal(disableBadCode.data.error, 'bad_two_factor_code')
  const disable = await owner.request('/api/me/2fa/disable', { method: 'POST', json: { password, code: disableCode } })
  assert.equal(disable.status, 200)
  assert.equal(disable.data.user.twoFactorEnabled, false)
  const afterDisable = await owner.request('/api/admin/overview')
  assert.equal(afterDisable.status, 403)
  assert.equal(afterDisable.data.error, 'two_factor_setup_required')
})

test('registration requires email 2FA confirmation and creates protected account', async (t) => {
  const server = await startServer({
    REGISTRATION_2FA_REQUIRED: '1',
    ADMIN_EMAILS: 'reg-2fa@example.test',
    ADMIN_2FA_REQUIRED: '1',
  })
  t.after(() => server.stop())
  const { base } = server
  const email = 'reg-2fa@example.test'
  const password = 'reg-2fa-pass-123'
  const client = createClient(base)

  const register = await client.request('/api/auth/register', {
    method: 'POST',
    json: { email, name: 'Reg 2FA', password },
  })
  assert.equal(register.status, 200)
  assert.equal(register.data.registrationVerificationRequired, true)
  assert.match(register.data.pendingToken, /^[a-f0-9]{64}$/)
  assert.equal(register.data.user, undefined)
  assert.equal((await client.request('/api/me')).data.user, null)

  let code = ''
  const deadline = Date.now() + 3000
  while (Date.now() < deadline && !code) {
    const chunks = String(server.logs()).split('[email:dev] ')
    for (const chunk of chunks.reverse()) {
      if (!chunk.includes(`to=${email} `) || !chunk.includes('подтверждение регистрации')) continue
      const match = chunk.match(/Код для завершения регистрации в JewelCast: (\d{6})/)
      if (match) { code = match[1]; break }
    }
    if (!code) await new Promise((resolve) => setTimeout(resolve, 50))
  }
  assert.match(code, /^\d{6}$/)

  const wrong = await client.request('/api/auth/register/verify', {
    method: 'POST',
    json: { pendingToken: register.data.pendingToken, code: '000000' },
  })
  assert.equal(wrong.status, 401)
  assert.equal(wrong.data.error, 'bad_two_factor_code')

  const verified = await client.request('/api/auth/register/verify', {
    method: 'POST',
    json: { pendingToken: register.data.pendingToken, code },
  })
  assert.equal(verified.status, 200)
  assert.equal(verified.data.user.email, email)
  assert.equal(verified.data.user.emailVerified, true)
  assert.equal(verified.data.user.twoFactorEnabled, true)
  assert.equal(verified.data.user.isOwner, true)
  assert.deepEqual(await client.request('/api/me/2fa').then((r) => r.data), { enabled: true, method: 'email', recoveryCodesLeft: 0 })
  assert.equal((await client.request('/api/admin/overview')).status, 200)

  const reuse = await client.request('/api/auth/register/verify', {
    method: 'POST',
    json: { pendingToken: register.data.pendingToken, code },
  })
  assert.equal(reuse.status, 401)
  assert.equal(reuse.data.error, 'challenge_expired')

  assert.equal((await client.request('/api/auth/logout', { method: 'POST' })).status, 200)
  const login = await client.request('/api/auth/login', { method: 'POST', json: { email, password } })
  assert.equal(login.status, 200)
  assert.equal(login.data.twoFactorRequired, true)
  assert.equal(login.data.method, 'email')
})

test('share link download prohibition: settings, public meta, 403 on download/events, live SSE and restore', async (t) => {
  const server = await startServer({})
  t.after(() => server.stop())
  const { base } = server
  const owner = createClient(base)
  const register = await owner.request('/api/auth/register', {
    method: 'POST',
    json: { email: 'downloads-owner@example.test', name: 'Downloads Owner', password: 'downloads-pass-123' },
  })
  assert.equal(register.status, 200)
  const upload = await owner.request('/api/models', {
    method: 'POST',
    json: { name: 'Download Test Ring', fileName: 'downloads.stl', dataBase64: tinyBinaryStl().toString('base64') },
  })
  assert.equal(upload.status, 200)
  const modelId = upload.data.model.id
  assert.equal(upload.data.model.shareDownloadsDisabled, false)

  const share = await owner.request(`/api/models/${modelId}/share`, { method: 'POST' })
  assert.equal(share.status, 200)
  assert.equal(share.data.shareDownloadsDisabled, false, 'new link allows downloads by default')
  const token = share.data.token
  const visitor = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
  const publicMeta = (headers = {}) => fetch(`${base}/api/public/${token}`, { headers: { 'x-visitor-id': visitor, ...headers } })

  // Новая ссылка по умолчанию разрешает скачивание STL
  const firstMeta = await publicMeta().then((r) => r.json())
  assert.equal(firstMeta.model.downloadsDisabled, false)
  assert.match(firstMeta.viewerToken, /^[a-f0-9]{48}$/)
  const defaultDownload = await fetch(`${base}/api/public/${token}/model?download=1`, {
    headers: { 'x-visitor-id': visitor },
  })
  assert.equal(defaultDownload.status, 200)
  assert.match(defaultDownload.headers.get('content-disposition') || '', /^attachment;/)
  const defaultDownloadBytes = Buffer.from(await defaultDownload.arrayBuffer())
  assertPublicWatermark(defaultDownload.headers, defaultDownloadBytes, visitor, token)
  const headlessDownload = await rawFetch(`${base}/api/public/${token}/model?download=1`, {
    headers: { 'x-visitor-id': visitor },
  })
  assert.equal(headlessDownload.status, 403)
  assert.equal((await headlessDownload.json()).error, 'browser_context_required')
  const headlessEvent = await rawFetch(`${base}/api/public/${token}/events`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-visitor-id': visitor },
    body: JSON.stringify({ visitorId: visitor, type: 'view' }),
  })
  assert.equal(headlessEvent.status, 403)
  assert.equal((await headlessEvent.json()).error, 'browser_context_required')
  const headlessComment = await rawFetch(`${base}/api/public/${token}/comments`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-visitor-id': visitor },
    body: JSON.stringify({ visitorId: visitor, point: { x: 0, y: 0, z: 0 }, text: 'test' }),
  })
  assert.equal(headlessComment.status, 403)
  assert.equal((await headlessComment.json()).error, 'browser_context_required')
  const headlessStream = await rawFetch(`${base}/api/public/${token}/stream`, {
    headers: { 'x-visitor-id': visitor },
  })
  assert.equal(headlessStream.status, 403)
  assert.equal((await headlessStream.json()).error, 'browser_context_required')
  const noViewerToken = await fetch(`${base}/api/public/${token}/model`, {
    headers: { 'x-visitor-id': visitor },
  })
  assert.equal(noViewerToken.status, 403)
  assert.equal((await noViewerToken.json()).error, 'viewer_session_required')
  const viewerGeometry = await fetch(`${base}/api/public/${token}/model`, {
    headers: { 'x-visitor-id': visitor, 'x-jewelcast-view': firstMeta.viewerToken, 'sec-fetch-site': 'same-origin' },
  })
  assert.equal(viewerGeometry.status, 200, '3D viewer still needs geometry without download=1')
  assert.equal(viewerGeometry.headers.get('content-type'), 'application/octet-stream')
  assert.equal(viewerGeometry.headers.get('x-jewelcast-encoding'), 'jc1')
  const garbledGeometry = Buffer.from(await viewerGeometry.arrayBuffer())
  assert.notDeepEqual(garbledGeometry, tinyBinaryStl())
  assertPreviewGeometry(garbledGeometry, firstMeta.viewerToken, tinyBinaryStl())
  const defaultAllowedEvent = await fetch(`${base}/api/public/${token}/events`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-visitor-id': visitor },
    body: JSON.stringify({ visitorId: visitor, type: 'download-model' }),
  })
  assert.equal(defaultAllowedEvent.status, 200)
  const measureEvent = await fetch(`${base}/api/public/${token}/events`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-visitor-id': visitor },
    body: JSON.stringify({ visitorId: visitor, type: 'measure' }),
  })
  assert.equal(measureEvent.status, 200)
  const exported = await owner.request('/api/me/export')
  assert.equal(exported.data.models.find((m) => m.id === modelId).share.downloadsDisabled, false)

  // Невалидное значение не должно менять срок/настройку
  const futureIso = new Date(Date.now() + 60 * 60 * 1000).toISOString()
  const badPatch = await owner.request(`/api/models/${modelId}/share`, {
    method: 'PATCH',
    json: { expiresAt: futureIso, downloadsDisabled: 'yes' },
  })
  assert.equal(badPatch.status, 400)
  assert.equal(badPatch.data.error, 'bad_request')
  const afterBad = await owner.request(`/api/models/${modelId}`)
  assert.equal(afterBad.data.model.shareExpiresAt, null)
  assert.equal(afterBad.data.model.shareDownloadsDisabled, false)

  const stream = await openSSE(`${base}/api/public/${token}/stream`, { 'x-visitor-id': visitor })
  assert.equal(stream.response.status, 200)
  assert.ok(await stream.waitFor((frame) => frame.kind === 'connected'))

  // Запрет скачивания в настройках открытой ссылки и live-обновление вкладки клиента
  const disable = await owner.request(`/api/models/${modelId}/share`, {
    method: 'PATCH',
    json: { downloadsDisabled: true },
  })
  assert.equal(disable.status, 200)
  assert.equal(disable.data.shareDownloadsDisabled, true)
  assert.ok(await stream.waitFor((frame) => frame.kind === 'model-updated'), 'open public viewer must get model-updated on setting change')
  assert.equal((await owner.request(`/api/models/${modelId}`)).data.model.shareDownloadsDisabled, true)
  assert.equal((await publicMeta().then((r) => r.json())).model.downloadsDisabled, true)
  const blockedDownload = await fetch(`${base}/api/public/${token}/model?download=1`, {
    headers: { 'x-visitor-id': visitor },
  })
  assert.equal(blockedDownload.status, 403)
  assert.equal((await blockedDownload.json()).error, 'downloads_disabled')
  const blockedEvent = await fetch(`${base}/api/public/${token}/events`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-visitor-id': visitor },
    body: JSON.stringify({ visitorId: visitor, type: 'download-model' }),
  })
  assert.equal(blockedEvent.status, 403)
  assert.equal((await blockedEvent.json()).error, 'downloads_disabled')

  // Разрешение скачивания обратно в настройках открытой ссылки
  const enable = await owner.request(`/api/models/${modelId}/share`, {
    method: 'PATCH',
    json: { downloadsDisabled: false },
  })
  assert.equal(enable.status, 200)
  assert.equal(enable.data.shareDownloadsDisabled, false)
  assert.equal((await owner.request(`/api/models/${modelId}`)).data.model.shareDownloadsDisabled, false)
  assert.equal((await publicMeta().then((r) => r.json())).model.downloadsDisabled, false)
  const allowedDownload = await fetch(`${base}/api/public/${token}/model?download=1`, {
    headers: { 'x-visitor-id': visitor },
  })
  assert.equal(allowedDownload.status, 200)
  assert.match(allowedDownload.headers.get('content-disposition') || '', /attachment/)
  const allowedBytes = Buffer.from(await allowedDownload.arrayBuffer())
  assertPublicWatermark(allowedDownload.headers, allowedBytes, visitor, token)
  assert.deepEqual(allowedBytes.subarray(80), tinyBinaryStl().subarray(80))
  const allowedEvent = await fetch(`${base}/api/public/${token}/events`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-visitor-id': visitor },
    body: JSON.stringify({ visitorId: visitor, type: 'download-model' }),
  })
  assert.equal(allowedEvent.status, 200)

  // Повторный POST для активной ссылки не пересоздаёт её и не сбрасывает разрешённое скачивание
  const activeAgain = await owner.request(`/api/models/${modelId}/share`, { method: 'POST' })
  assert.equal(activeAgain.status, 200)
  assert.equal(activeAgain.data.token, token)
  assert.equal(activeAgain.data.shareDownloadsDisabled, false)
  stream.close()

  // Новая ссылка после отзыва снова создаётся с разрешённым скачиванием по умолчанию
  await owner.request(`/api/models/${modelId}/share/revoke`, { method: 'POST' })
  const fresh = await owner.request(`/api/models/${modelId}/share`, { method: 'POST' })
  assert.equal(fresh.status, 200)
  assert.notEqual(fresh.data.token, token)
  assert.equal(fresh.data.shareDownloadsDisabled, false)
  const freshPublic = await fetch(`${base}/api/public/${fresh.data.token}`, { headers: { 'x-visitor-id': visitor } }).then((r) => r.json())
  assert.equal(freshPublic.model.downloadsDisabled, false)
  const foreign = createClient(base)
  await foreign.request('/api/auth/register', {
    method: 'POST',
    json: { email: 'downloads-foreign@example.test', name: 'Foreign', password: 'foreign-pass-123' },
  })
  const foreignPatch = await foreign.request(`/api/models/${modelId}/share`, {
    method: 'PATCH',
    json: { downloadsDisabled: false },
  })
  assert.equal(foreignPatch.status, 404)
})

test('link expiry reminders email the owner once for expiring and expired links', async (t) => {
  const server = await startServer({
    LINK_EXPIRY_REMINDER_ENABLED: '1',
    LINK_EXPIRY_INITIAL_DELAY_SEC: '0',
    LINK_EXPIRY_CHECK_SEC: '1',
  })
  t.after(() => server.stop())
  const { base } = server
  const client = createClient(base)
  const email = 'expiry-owner@example.test'
  const registered = await client.request('/api/auth/register', {
    method: 'POST',
    json: { email, name: 'Владелец ссылки', password: 'expiry-pass-1' },
  })
  assert.equal(registered.status, 200)
  await verifyEmailFor(server, client, email)
  const upload = await client.request('/api/models', {
    method: 'POST',
    json: { name: 'Срочное кольцо', fileName: 'exp.stl', dataBase64: tinyBinaryStl().toString('base64') },
  })
  assert.equal(upload.status, 200)
  const modelId = upload.data.model.id
  const share = await client.request(`/api/models/${modelId}/share`, { method: 'POST' })
  assert.equal(share.status, 200)
  const expiringPatch = await client.request(`/api/models/${modelId}/share`, {
    method: 'PATCH',
    json: { expiresAt: new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString() },
  })
  assert.equal(expiringPatch.status, 200)

  const waitForLog = async (needle, timeoutMs = 6000) => {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      if (server.logs().includes(needle)) return true
      await new Promise((resolve) => setTimeout(resolve, 120))
    }
    return false
  }
  const expiringMarker = `to=${email} subject=JewelCast — ссылка на «Срочное кольцо» скоро истекает`
  assert.equal(await waitForLog(expiringMarker), true, server.logs().slice(-1500))
  assert.equal(server.logs().split(expiringMarker).length - 1, 1)
  const notifyLog = await client.request('/api/me/notify-log?limit=10')
  assert.equal(notifyLog.status, 200)
  assert.equal(notifyLog.data.entries.some((entry) => entry.event === 'link.expiring' && entry.channel === 'email' && entry.status === 'sent'), true)
  // Повторные тики фоновой проверки не дублируют письмо.
  await new Promise((resolve) => setTimeout(resolve, 1600))
  assert.equal(server.logs().split(expiringMarker).length - 1, 1)

  // Новая ссылка с уже истёкшим сроком — уведомление об истечении один раз.
  const renewed = await client.request(`/api/models/${modelId}/share`, { method: 'POST' })
  assert.equal(renewed.status, 200)
  const expiredPatch = await client.request(`/api/models/${modelId}/share`, {
    method: 'PATCH',
    json: { expiresAt: new Date(Date.now() - 60 * 1000).toISOString() },
  })
  assert.equal(expiredPatch.status, 200)
  const expiredMarker = `to=${email} subject=JewelCast — срок ссылки на «Срочное кольцо» истёк`
  assert.equal(await waitForLog(expiredMarker), true, server.logs().slice(-1500))
  assert.equal(server.logs().split(expiredMarker).length - 1, 1)
  await new Promise((resolve) => setTimeout(resolve, 1600))
  assert.equal(server.logs().split(expiredMarker).length - 1, 1)
})

test('password-protected link: unlock cookie, policy, rotation and viewer binding', async (t) => {
  const server = await startServer({})
  t.after(() => server.stop())
  const { base } = server
  const owner = createClient(base)
  const email = 'password-owner@example.test'
  const register = await owner.request('/api/auth/register', {
    method: 'POST',
    json: { email, name: 'Password Owner', password: 'owner-pass-123' },
  })
  assert.equal(register.status, 200)
  await verifyEmailFor(server, owner, email)
  const upload = await owner.request('/api/models', {
    method: 'POST',
    json: {
      name: 'Секретное кольцо',
      fileName: 'secret-ring.stl',
      dataBase64: tinyBinaryStl().toString('base64'),
      thumbnail: '/demo-thumb.png',
    },
  })
  assert.equal(upload.status, 200)
  const modelId = upload.data.model.id
  const share = await owner.request(`/api/models/${modelId}/share`, { method: 'POST' })
  assert.equal(share.status, 200)
  const token = share.data.token

  // Политика паролей: слишком простые/короткие отклоняются до сохранения.
  for (const weak of ['12345678', 'password', 'abcdefgh', 'aaaaaaaa', 'short']) {
    const rejected = await owner.request(`/api/models/${modelId}/share`, {
      method: 'PATCH',
      json: { password: weak },
    })
    assert.equal(rejected.status, 400, weak)
    assert.equal(rejected.data.error, 'bad_password', weak)
  }
  const protect = await owner.request(`/api/models/${modelId}/share`, {
    method: 'PATCH',
    json: { password: 'Secret-Pass-9' },
  })
  assert.equal(protect.status, 200)
  assert.equal(protect.data.shareHasPassword, true)

  const visitor = 'password-visitor-0001'
  const pfetch = (path, { method = 'GET', headers = {}, body } = {}) => rawFetch(`${base}${path}`, {
    method,
    headers: {
      'x-visitor-id': visitor,
      'sec-fetch-site': 'same-origin',
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })

  // OG-страница парольной ссылки не раскрывает имя модели.
  const og = await rawFetch(`${base}/v/${token}`)
  assert.equal(og.status, 200)
  const ogHtml = await og.text()
  assert.equal(ogHtml.includes('Секретное кольцо'), false)
  assert.ok(ogHtml.includes('og:title'))
  assert.equal(ogHtml.includes('share-redirect.js'), true)

  // Без пароля модель, метаданные и файл закрыты.
  const metaNoPassword = await pfetch(`/api/public/${token}`)
  assert.equal(metaNoPassword.status, 401)
  assert.equal((await metaNoPassword.json()).error, 'password_required')
  const fileNoPassword = await pfetch(`/api/public/${token}/model`)
  assert.equal(fileNoPassword.status, 401)
  assert.equal((await fileNoPassword.json()).error, 'password_required')
  const streamNoPassword = await pfetch(`/api/public/${token}/stream`)
  assert.equal(streamNoPassword.status, 401)

  const wrong = await pfetch(`/api/public/${token}`, { headers: { 'x-link-password': 'Wrong-Pass-9' } })
  assert.equal(wrong.status, 401)
  assert.equal((await wrong.json()).error, 'bad_password')
  assert.equal(wrong.headers.getSetCookie().some((raw) => raw.startsWith('jcu_')), false)

  const okMeta = await pfetch(`/api/public/${token}`, { headers: { 'x-link-password': 'Secret-Pass-9' } })
  assert.equal(okMeta.status, 200)
  const meta = await okMeta.json()
  assert.equal(meta.model.name, 'Секретное кольцо')
  assert.equal(meta.model.thumbnail, undefined)
  assert.equal(okMeta.headers.get('cache-control'), 'no-store')
  const loginCookies = okMeta.headers.getSetCookie()
  const unlockCookie = loginCookies.find((raw) => raw.startsWith('jcu_'))?.split(';')[0] || ''
  const viewCookie = loginCookies.find((raw) => raw.startsWith('jcv_'))?.split(';')[0] || ''
  assert.ok(unlockCookie.includes('='))
  assert.ok(viewCookie.includes('='))
  const unlockRaw = loginCookies.find((raw) => raw.startsWith('jcu_'))
  assert.match(unlockRaw, /HttpOnly/i)
  assert.match(unlockRaw, /SameSite=Lax/i)
  assert.match(unlockRaw, /Path=\/api\/public/i)
  assert.equal(loginCookies.filter((raw) => raw.startsWith('jcu_')).length, 1)
  assert.equal(loginCookies.filter((raw) => raw.startsWith('jcv_')).length, 1)

  // Дальше пароль не нужен: браузер использует HttpOnly-cookie разблокировки.
  const metaByCookie = await pfetch(`/api/public/${token}`, { headers: { Cookie: unlockCookie } })
  assert.equal(metaByCookie.status, 200)
  const meta2 = await metaByCookie.json()
  const viewCookie2 = metaByCookie.headers.getSetCookie().find((raw) => raw.startsWith('jcv_'))?.split(';')[0] || ''
  assert.ok(viewCookie2.includes('='))
  assert.equal(metaByCookie.headers.getSetCookie().some((raw) => raw.startsWith('jcu_')), false)

  const fileByCookie = await pfetch(`/api/public/${token}/model`, {
    headers: {
      Cookie: `${unlockCookie}; ${viewCookie2}`,
      'x-jewelcast-view': meta2.viewerToken,
    },
  })
  assert.equal(fileByCookie.status, 200)
  assert.equal(fileByCookie.headers.get('x-jewelcast-encoding'), 'jc1')
  await fileByCookie.arrayBuffer()

  // Смена пароля инвалидирует старую unlock-cookie и выданные viewer-токены.
  const rotated = await owner.request(`/api/models/${modelId}/share`, {
    method: 'PATCH',
    json: { password: 'Another-Pass-7' },
  })
  assert.equal(rotated.status, 200)
  const staleCookie = await pfetch(`/api/public/${token}`, { headers: { Cookie: unlockCookie } })
  assert.equal(staleCookie.status, 401)
  assert.equal((await staleCookie.json()).error, 'password_required')
  // Свежий viewer-токен, полученный до смены пароля, с новым паролем уже не работает.
  const staleViewer = await pfetch(`/api/public/${token}/model`, {
    headers: {
      Cookie: unlockCookie,
      'x-link-password': 'Another-Pass-7',
      'x-jewelcast-view': meta2.viewerToken,
    },
  })
  assert.equal(staleViewer.status, 403)
  assert.equal((await staleViewer.json()).error, 'viewer_session_required')

  const newMeta = await pfetch(`/api/public/${token}`, { headers: { 'x-link-password': 'Another-Pass-7' } })
  assert.equal(newMeta.status, 200)
  const newUnlock = newMeta.headers.getSetCookie().find((raw) => raw.startsWith('jcu_'))?.split(';')[0] || ''
  assert.ok(newUnlock.includes('='))
  assert.notEqual(newUnlock, unlockCookie)
  const newByCookie = await pfetch(`/api/public/${token}`, { headers: { Cookie: newUnlock } })
  assert.equal(newByCookie.status, 200)
})

test('strict mode: 2D turntable, no geometry, request 3D edits and switch back', async (t) => {
  const server = await startServer({})
  t.after(() => server.stop())
  const { base } = server
  const owner = createClient(base)
  const email = 'strict-owner@example.test'
  const register = await owner.request('/api/auth/register', {
    method: 'POST',
    json: { email, name: 'Strict Owner', password: 'owner-pass-123' },
  })
  assert.equal(register.status, 200)
  await verifyEmailFor(server, owner, email)
  const upload = await owner.request('/api/models', {
    method: 'POST',
    json: {
      name: 'Строгое кольцо',
      fileName: 'strict-ring.stl',
      dataBase64: tinyBinaryStl().toString('base64'),
    },
  })
  assert.equal(upload.status, 200)
  const modelId = upload.data.model.id
  const share = await owner.request(`/api/models/${modelId}/share`, { method: 'POST' })
  assert.equal(share.status, 200)
  const token = share.data.token

  // Без 2D-оборота строгий режим включить нельзя.
  const noFrames = await owner.request(`/api/models/${modelId}/share`, {
    method: 'PATCH',
    json: { strictMode: true },
  })
  assert.equal(noFrames.status, 409)
  assert.equal(noFrames.data.error, 'frames_required')

  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZBQAAAABJRU5ErkJggg=='
  const tooFew = await owner.request(`/api/models/${modelId}/view-frames`, {
    method: 'POST',
    json: { frames: [png, png], width: 480, height: 360 },
  })
  assert.equal(tooFew.status, 400)
  const badFrame = await owner.request(`/api/models/${modelId}/view-frames`, {
    method: 'POST',
    json: { frames: Array(8).fill('data:image/svg+xml;base64,PHN2Zz4='), width: 480, height: 360 },
  })
  assert.equal(badFrame.status, 400)
  const frames = await owner.request(`/api/models/${modelId}/view-frames`, {
    method: 'POST',
    json: { frames: Array(8).fill(png), width: 480, height: 360 },
  })
  assert.equal(frames.status, 200)
  assert.equal(frames.data.viewFrames.count, 8)
  const ownerModel = await owner.request(`/api/models/${modelId}`)
  assert.equal(ownerModel.data.model.viewFrames.count, 8)
  assert.equal(ownerModel.data.model.shareStrictMode, false)

  const strictOn = await owner.request(`/api/models/${modelId}/share`, {
    method: 'PATCH',
    json: { strictMode: true },
  })
  assert.equal(strictOn.status, 200)
  assert.equal(strictOn.data.shareStrictMode, true)

  const visitor = 'strict-visitor-0001'
  const pheaders = { 'x-visitor-id': visitor }
  const publicMeta = await fetch(`${base}/api/public/${token}`, { headers: pheaders })
  assert.equal(publicMeta.status, 200)
  const strictMeta = await publicMeta.json()
  assert.equal(strictMeta.strictMode, true)
  assert.equal(strictMeta.viewerToken, undefined)
  assert.equal(strictMeta.stonesToken, undefined)
  assert.equal(strictMeta.model.fileUrl, undefined)
  assert.equal(strictMeta.model.thumbnail, undefined)
  assert.equal(strictMeta.model.strictMode, true)
  assert.equal(strictMeta.model.viewFrames.count, 8)
  assert.equal(strictMeta.model.strictRequested, false)
  assert.equal(strictMeta.model.stats, undefined)
  assert.equal(strictMeta.model.meshCheck, undefined)
  assert.ok(strictMeta.framesToken)
  assert.equal(publicMeta.headers.getSetCookie().some((raw) => raw.startsWith('jcv_')), false)

  const geometry = await fetch(`${base}/api/public/${token}/model`, { headers: pheaders })
  assert.equal(geometry.status, 403)
  assert.equal((await geometry.json()).error, 'strict_mode')
  const stones = await fetch(`${base}/api/public/${token}/stones`, { headers: pheaders })
  assert.equal(stones.status, 403)
  assert.equal((await stones.json()).error, 'strict_mode')
  const comment = await fetch(`${base}/api/public/${token}/comments`, {
    method: 'POST',
    headers: { ...pheaders, 'Content-Type': 'application/json' },
    body: JSON.stringify({ visitorId: visitor, point: { x: 1, y: 2, z: 3 }, text: 'нельзя', partId: 'assembly' }),
  })
  assert.equal(comment.status, 403)
  assert.equal((await comment.json()).error, 'strict_mode')
  // В защищённом просмотре можно оставить текстовую правку (без точки и рисунка).
  const textEdit = await fetch(`${base}/api/public/${token}/comments`, {
    method: 'POST',
    headers: { ...pheaders, 'Content-Type': 'application/json' },
    body: JSON.stringify({ visitorId: visitor, text: 'Уменьшите толщину шинки на 0,4 мм' }),
  })
  assert.equal(textEdit.status, 200)
  const textEditBody = await textEdit.json()
  assert.equal(textEditBody.comment.text, 'Уменьшите толщину шинки на 0,4 мм')
  assert.equal(textEditBody.comment.point, null)
  assert.equal(textEditBody.comment.sketch, null)
  const strictMetaWithText = await fetch(`${base}/api/public/${token}`, { headers: pheaders }).then((r) => r.json())
  assert.equal(strictMetaWithText.model.comments.length, 1)
  assert.equal(strictMetaWithText.model.comments[0].text, 'Уменьшите толщину шинки на 0,4 мм')
  assert.equal(strictMetaWithText.model.comments[0].point, undefined)
  assert.equal(strictMetaWithText.model.comments[0].sketch, undefined)
  const textEditDelete = await fetch(`${base}/api/public/${token}/comments/${textEditBody.comment.id}`, {
    method: 'DELETE',
    headers: { ...pheaders, 'Content-Type': 'application/json' },
    body: JSON.stringify({ visitorId: visitor }),
  })
  assert.equal(textEditDelete.status, 200)
  const measure = await fetch(`${base}/api/public/${token}/events`, {
    method: 'POST',
    headers: { ...pheaders, 'Content-Type': 'application/json' },
    body: JSON.stringify({ visitorId: visitor, type: 'measure' }),
  })
  assert.equal(measure.status, 403)
  assert.equal((await measure.json()).error, 'strict_mode')

  const frameNoToken = await fetch(`${base}/api/public/${token}/view/0`, { headers: pheaders })
  assert.equal(frameNoToken.status, 403)
  assert.equal((await frameNoToken.json()).error, 'frames_token_required')
  const frameHeaders = { ...pheaders, 'x-jc-frames-token': strictMeta.framesToken }
  const frame0 = await fetch(`${base}/api/public/${token}/view/0`, { headers: frameHeaders })
  assert.equal(frame0.status, 200)
  assert.equal(frame0.headers.get('content-type'), 'image/png')
  assert.equal(frame0.headers.get('cache-control'), 'no-store')
  const frameBytes = Buffer.from(await frame0.arrayBuffer())
  assert.equal(frameBytes[0], 0x89)
  const frameBad = await fetch(`${base}/api/public/${token}/view/99`, { headers: frameHeaders })
  assert.equal(frameBad.status, 404)

  const request3d = await fetch(`${base}/api/public/${token}/request-3d`, {
    method: 'POST',
    headers: { ...pheaders, 'Content-Type': 'application/json' },
    body: JSON.stringify({ visitorId: visitor }),
  })
  assert.equal(request3d.status, 200)
  const request3dBody = await request3d.json()
  assert.match(request3dBody.requestedAt, /^\d{4}-\d{2}-\d{2}T/)
  const requestedModel = await owner.request(`/api/models/${modelId}`)
  assert.match(requestedModel.data.model.strictModeRequestedAt || '', /^\d{4}-\d{2}-\d{2}T/)
  assert.equal(requestedModel.data.model.events.some((event) => event.type === 'request-3d'), true)
  const metaAfterRequest = await fetch(`${base}/api/public/${token}`, { headers: pheaders }).then((r) => r.json())
  assert.equal(metaAfterRequest.model.strictRequested, true)

  // Анти-спам запросами: повтор от того же гостя ограничен, другой гость получает
  // идемпотентный ответ без нового события и без повторного уведомления.
  const duplicateRequest = await fetch(`${base}/api/public/${token}/request-3d`, {
    method: 'POST',
    headers: { ...pheaders, 'Content-Type': 'application/json' },
    body: JSON.stringify({ visitorId: visitor }),
  })
  assert.equal(duplicateRequest.status, 429)
  assert.equal((await duplicateRequest.json()).error, 'rate_limited')
  const otherVisitor = 'strict-visitor-0002'
  const duplicateOther = await fetch(`${base}/api/public/${token}/request-3d`, {
    method: 'POST',
    headers: { 'x-visitor-id': otherVisitor, 'sec-fetch-site': 'same-origin', 'Content-Type': 'application/json' },
    body: JSON.stringify({ visitorId: otherVisitor }),
  })
  assert.equal(duplicateOther.status, 200)
  const duplicateOtherBody = await duplicateOther.json()
  assert.equal(duplicateOtherBody.alreadyRequested, true)
  assert.equal(duplicateOtherBody.requestedAt, request3dBody.requestedAt)
  const afterDuplicates = await owner.request(`/api/models/${modelId}`)
  assert.equal(afterDuplicates.data.model.events.filter((event) => event.type === 'request-3d').length, 1)

  // Возврат к интерактивному 3D и правкам по той же ссылке.
  const strictOff = await owner.request(`/api/models/${modelId}/share`, {
    method: 'PATCH',
    json: { strictMode: false },
  })
  assert.equal(strictOff.status, 200)
  assert.equal(strictOff.data.shareStrictMode, false)
  assert.equal(strictOff.data.strictModeRequestedAt, null)
  const interactiveMetaRes = await fetch(`${base}/api/public/${token}`, { headers: pheaders })
  assert.equal(interactiveMetaRes.status, 200)
  const interactiveMeta = await interactiveMetaRes.json()
  assert.equal(interactiveMeta.strictMode, undefined)
  assert.equal(Boolean(interactiveMeta.viewerToken), true)
  assert.equal(interactiveMeta.model.fileUrl, `/api/public/${token}/model`)
  const interactiveFile = await fetch(`${base}/api/public/${token}/model`, {
    headers: { ...pheaders, 'x-jewelcast-view': interactiveMeta.viewerToken },
  })
  assert.equal(interactiveFile.status, 200)
  assert.equal(interactiveFile.headers.get('x-jewelcast-encoding'), 'jc1')
  await interactiveFile.arrayBuffer()

  // Три проекции строгого просмотра: y (оборот), x (наклон), z (поворот в плоскости экрана).
  const badProjection = await owner.request(`/api/models/${modelId}/view-frames`, {
    method: 'POST',
    json: { frames: Array(16).fill(png), projections: { y: 8, x: 8, z: 8 }, width: 480, height: 360 },
  })
  assert.equal(badProjection.status, 400)
  assert.equal(badProjection.data.error, 'bad_frames')
  const badAxis = await owner.request(`/api/models/${modelId}/view-frames`, {
    method: 'POST',
    json: { frames: Array(8).fill(png), projections: { w: 8 }, width: 480, height: 360 },
  })
  assert.equal(badAxis.status, 400)
  const tooManyAxis = await owner.request(`/api/models/${modelId}/view-frames`, {
    method: 'POST',
    json: { frames: Array(25).fill(png), projections: { y: 25 }, width: 480, height: 360 },
  })
  assert.equal(tooManyAxis.status, 400)
  const threeProjections = await owner.request(`/api/models/${modelId}/view-frames`, {
    method: 'POST',
    json: {
      frames: Array(24).fill(png),
      projections: { y: 8, x: 8, z: 8 },
      width: 480,
      height: 360,
    },
  })
  assert.equal(threeProjections.status, 200)
  const summary3 = threeProjections.data.viewFrames
  assert.equal(summary3.count, 24)
  assert.deepEqual(summary3.axes, ['y', 'x', 'z'])
  assert.deepEqual(summary3.projections, {
    y: { offset: 0, count: 8 },
    x: { offset: 8, count: 8 },
    z: { offset: 16, count: 8 },
  })
  const ownerWithThree = await owner.request(`/api/models/${modelId}`)
  assert.equal(ownerWithThree.data.model.viewFrames.count, 24)
  assert.deepEqual(ownerWithThree.data.model.viewFrames.projections.z, { offset: 16, count: 8 })
  const zFrame = await fetch(`${base}/api/public/${token}/view/23`, {
    headers: { ...pheaders, 'x-jc-frames-token': strictMeta.framesToken },
  })
  assert.equal(zFrame.status, 200)
  assert.equal(zFrame.headers.get('content-type'), 'image/png')
  await zFrame.arrayBuffer()

  // Свободный обзор (сетка yaw × pitch) для одновременного поворота и наклона.
  const toggledOrbit = await owner.request(`/api/models/${modelId}/view-frames`, {
    method: 'POST',
    json: {
      frames: Array(32).fill(png),
      projections: { y: 8 },
      orbit: { yaw: 8, pitch: 3 },
      width: 800,
      height: 600,
    },
  })
  assert.equal(toggledOrbit.status, 200)
  const orbitSummary = toggledOrbit.data.viewFrames
  assert.equal(orbitSummary.count, 32)
  assert.equal(orbitSummary.width, 800)
  assert.equal(orbitSummary.height, 600)
  assert.deepEqual(orbitSummary.projections, { y: { offset: 0, count: 8 } })
  assert.deepEqual(orbitSummary.orbit, { offset: 8, count: 24, yaw: 8, pitch: 3 })
  const badOrbit = await owner.request(`/api/models/${modelId}/view-frames`, {
    method: 'POST',
    json: {
      frames: Array(32).fill(png),
      projections: { y: 8 },
      orbit: { yaw: 4, pitch: 3 },
      width: 800,
      height: 600,
    },
  })
  assert.equal(badOrbit.status, 400)
  assert.equal(badOrbit.data.error, 'bad_frames')
  const orbitOnly = await owner.request(`/api/models/${modelId}/view-frames`, {
    method: 'POST',
    json: { frames: Array(24).fill(png), orbit: { yaw: 8, pitch: 3 }, width: 800, height: 600 },
  })
  assert.equal(orbitOnly.status, 400)

  // Тумблер «Защита от ИИ»: по умолчанию включён; смена настройки требует
  // перегенерировать кадры под неё и сохраняется на ссылке.
  const shareBeforeAi = await owner.request(`/api/models/${modelId}`)
  assert.equal(shareBeforeAi.data.model.shareAiProtection, true)
  assert.equal(shareBeforeAi.data.model.viewFrames.aiProtection, true)
  const badAiFrames = await owner.request(`/api/models/${modelId}/view-frames`, {
    method: 'POST',
    json: { frames: Array(8).fill(png), width: 480, height: 360, aiProtection: 'yes' },
  })
  assert.equal(badAiFrames.status, 400)
  assert.equal(badAiFrames.data.error, 'bad_frames')
  const badAiShare = await owner.request(`/api/models/${modelId}/share`, {
    method: 'PATCH',
    json: { aiProtection: 'yes' },
  })
  assert.equal(badAiShare.status, 400)
  assert.equal(badAiShare.data.error, 'bad_request')
  const noRegen = await owner.request(`/api/models/${modelId}/share`, {
    method: 'PATCH',
    json: { strictMode: true, aiProtection: false },
  })
  assert.equal(noRegen.status, 409)
  assert.equal(noRegen.data.error, 'frames_required')
  const cleanFrames = await owner.request(`/api/models/${modelId}/view-frames`, {
    method: 'POST',
    json: { frames: Array(8).fill(png), width: 800, height: 600, aiProtection: false },
  })
  assert.equal(cleanFrames.status, 200)
  assert.equal(cleanFrames.data.viewFrames.aiProtection, false)
  const cleanStrict = await owner.request(`/api/models/${modelId}/share`, {
    method: 'PATCH',
    json: { strictMode: true, aiProtection: false },
  })
  assert.equal(cleanStrict.status, 200)
  assert.equal(cleanStrict.data.shareStrictMode, true)
  assert.equal(cleanStrict.data.shareAiProtection, false)
  const cleanMeta = await fetch(`${base}/api/public/${token}`, { headers: pheaders }).then((r) => r.json())
  assert.equal(cleanMeta.strictMode, true)
  assert.equal(cleanMeta.model.aiProtection, false)
  assert.equal(cleanMeta.model.viewFrames.aiProtection, false)
  const aiMismatch = await owner.request(`/api/models/${modelId}/share`, {
    method: 'PATCH',
    json: { aiProtection: true },
  })
  assert.equal(aiMismatch.status, 409)
  assert.equal(aiMismatch.data.error, 'frames_required')
  // Перегенерация кадров под другой тумблер при активном строгом режиме
  // синхронизирует настройку ссылки с кадрами, не выключая защищённый режим.
  const regenProtected = await owner.request(`/api/models/${modelId}/view-frames`, {
    method: 'POST',
    json: { frames: Array(8).fill(png), width: 800, height: 600, aiProtection: true },
  })
  assert.equal(regenProtected.status, 200)
  assert.equal(regenProtected.data.viewFrames.aiProtection, true)
  assert.equal(regenProtected.data.shareAiProtection, true)
  const syncedMeta = await fetch(`${base}/api/public/${token}`, { headers: pheaders }).then((r) => r.json())
  assert.equal(syncedMeta.strictMode, true)
  assert.equal(syncedMeta.model.aiProtection, true)
  assert.equal(syncedMeta.model.viewFrames.aiProtection, true)
  const aiOffAgain = await owner.request(`/api/models/${modelId}/share`, {
    method: 'PATCH',
    json: { strictMode: false, aiProtection: true },
  })
  assert.equal(aiOffAgain.status, 200)
  assert.equal(aiOffAgain.data.shareStrictMode, false)
  assert.equal(aiOffAgain.data.shareAiProtection, true)
})

test('view-frames regeneration locks per model before body parsing and releases on abort', async (t) => {
  const server = await startServer({})
  t.after(() => server.stop())
  const { base } = server
  const owner = createClient(base)
  const email = 'frames-lock-owner@example.test'
  const register = await owner.request('/api/auth/register', {
    method: 'POST',
    json: { email, name: 'Frames Lock', password: 'owner-pass-123' },
  })
  assert.equal(register.status, 200)
  await verifyEmailFor(server, owner, email)
  const upload = await owner.request('/api/models', {
    method: 'POST',
    json: {
      name: 'Кольцо с блокировкой',
      fileName: 'lock-ring.stl',
      dataBase64: tinyBinaryStl().toString('base64'),
    },
  })
  assert.equal(upload.status, 200)
  const modelId = upload.data.model.id
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZBQAAAABJRU5ErkJggg=='
  const seed = await owner.request(`/api/models/${modelId}/view-frames`, {
    method: 'POST',
    json: { frames: Array(8).fill(png), width: 480, height: 360 },
  })
  assert.equal(seed.status, 200)

  const partial = '{"frames":["'
  const url = new URL(base)
  const slow = http.request({
    host: url.hostname,
    port: url.port,
    method: 'POST',
    path: `/api/models/${modelId}/view-frames`,
    headers: {
      Cookie: owner.cookie,
      'Content-Type': 'application/json',
      'Sec-Fetch-Site': 'same-origin',
      'Content-Length': String(partial.length + 100_000),
    },
  })
  slow.on('error', () => {})
  slow.write(partial)
  await new Promise((resolve) => setTimeout(resolve, 200))
  const during = await owner.request(`/api/models/${modelId}/view-frames`, {
    method: 'POST',
    json: { frames: Array(8).fill(png), width: 480, height: 360 },
  })
  assert.equal(during.status, 409)
  assert.equal(during.data.error, 'frames_in_progress')
  slow.destroy()
  let afterAbort = null
  for (let attempt = 0; attempt < 25; attempt += 1) {
    afterAbort = await owner.request(`/api/models/${modelId}/view-frames`, {
      method: 'POST',
      json: { frames: Array(8).fill(png), width: 480, height: 360 },
    })
    if (afterAbort.status !== 409) break
    await new Promise((resolve) => setTimeout(resolve, 40))
  }
  assert.equal(afterAbort.status, 200)

  // Ошибочный запрос тоже освобождает блокировку.
  const invalid = await owner.request(`/api/models/${modelId}/view-frames`, {
    method: 'POST',
    json: { frames: [png], width: 480, height: 360 },
  })
  assert.equal(invalid.status, 400)
  const valid = await owner.request(`/api/models/${modelId}/view-frames`, {
    method: 'POST',
    json: { frames: Array(8).fill(png), width: 480, height: 360 },
  })
  assert.equal(valid.status, 200)
})

test('production SEO and share pages ignore spoofed Host header', async (t) => {
  const server = await startServer({
    NODE_ENV: 'production',
    APP_URL: '',
    RENDER_EXTERNAL_URL: '',
    DEMO_READONLY: '0',
    CAPTCHA_REQUIRED: '0',
    ADMIN_2FA_REQUIRED: '0',
    REGISTRATION_2FA_REQUIRED: '0',
  })
  t.after(() => server.stop())
  const spoofed = 'evil.example'
  const robots = await rawHttpRequest(server.base, { path: '/robots.txt', headers: { Host: spoofed } })
  assert.equal(robots.status, 200)
  assert.match(robots.text, /Sitemap: https:\/\/jewelcast\.by\/sitemap\.xml/)
  const sitemap = await rawHttpRequest(server.base, { path: '/sitemap.xml', headers: { Host: spoofed } })
  assert.equal(sitemap.status, 200)
  assert.match(sitemap.text, /<loc>https:\/\/jewelcast\.by\/<\/loc>/)
  const share = await rawHttpRequest(server.base, { path: '/v/unknown-token', headers: { Host: spoofed } })
  assert.equal(share.status, 200)
  assert.ok(share.text.includes('https://jewelcast.by/v/unknown-token'))
  const portfolio = await rawHttpRequest(server.base, { path: '/p/no-such-user', headers: { Host: spoofed } })
  assert.equal(portfolio.status, 404)
  for (const body of [robots.text, sitemap.text, share.text, portfolio.text]) {
    assert.equal(body.includes(spoofed), false)
  }
})

test('existing unverified owner account is approved once by startup migration', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jewelcast-owner-migration-'))
  fs.mkdirSync(path.join(dataDir, 'uploads'), { recursive: true })
  const email = 'legacy-owner@example.test'
  const password = 'legacy-owner-pass-123'
  const salt = '0123456789abcdef0123456789abcdef'
  const passwordHash = crypto.scryptSync(password, salt, 64).toString('hex')
  fs.writeFileSync(path.join(dataDir, 'db.json'), JSON.stringify({
    users: [{
      id: 'legacy-owner-id',
      email,
      name: 'Legacy Owner',
      salt,
      passwordHash,
      emailVerified: false,
      createdAt: new Date().toISOString(),
    }],
    sessions: {},
    models: [],
    auditLog: [],
  }, null, 2))

  const server = await startServer({ ADMIN_EMAILS: email }, dataDir)
  t.after(() => server.stop())
  const client = createClient(server.base)
  const login = await client.request('/api/auth/login', {
    method: 'POST',
    json: { email, password },
  })
  assert.equal(login.status, 200)
  assert.equal(login.data.user.isOwner, true)
  assert.equal(login.data.user.isAdmin, true)
  assert.equal(login.data.user.emailVerified, true)
  assert.equal((await client.request('/api/admin/overview')).status, 200)

  // Флаг миграции сохраняется, чтобы при следующих запусках не подтверждать новых владельцев автоматически
  const state = JSON.parse(fs.readFileSync(path.join(dataDir, 'db.json'), 'utf8'))
  assert.equal(state.securityMigration?.ownerVerificationDone, true)
})

test('telegram control, request-3d notification and one-time link password rotation', async (t) => {
  const telegram = await startTelegramMockApi()
  const server = await startServer({
    TELEGRAM_BOT_TOKEN: '123:test',
    TELEGRAM_API_BASE: telegram.baseUrl,
    TELEGRAM_AUTO_WEBHOOK: 'false',
    APP_URL: 'https://jewelcast.test',
  })
  t.after(async () => {
    await server.stop()
    await telegram.close()
  })
  const { base } = server
  const owner = createClient(base)
  const email = 'telegram-owner@example.test'
  const register = await owner.request('/api/auth/register', {
    method: 'POST',
    json: { email, name: 'Telegram Owner', password: 'owner-pass-123' },
  })
  assert.equal(register.status, 200)
  await verifyEmailFor(server, owner, email)

  const linkStart = await owner.request('/api/me/telegram/link', { method: 'POST' })
  assert.equal(linkStart.status, 200)
  const chatId = 900123456
  const webhookSecret = crypto.createHmac('sha256', '123:test')
    .update('jewelcast-telegram-webhook')
    .digest('hex')
  const sendTelegramUpdate = async (update) => {
    const response = await rawFetch(`${base}/api/telegram/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-telegram-bot-api-secret-token': webhookSecret },
      body: JSON.stringify(update),
    })
    assert.equal(response.status, 200)
    return response.json().catch(() => null)
  }
  await sendTelegramUpdate({
    update_id: 1,
    message: {
      message_id: 10,
      chat: { id: chatId, type: 'private' },
      from: { id: chatId, is_bot: false, first_name: 'Owner' },
      text: `/start ${linkStart.data.code}`,
    },
  })
  const linked = await owner.request('/api/me/telegram')
  assert.equal(linked.status, 200)
  assert.equal(linked.data.linked, true)

  const upload = await owner.request('/api/models', {
    method: 'POST',
    json: {
      name: 'Одноразовое кольцо',
      fileName: 'otp-ring.stl',
      dataBase64: tinyBinaryStl().toString('base64'),
    },
  })
  assert.equal(upload.status, 200)
  const modelId = upload.data.model.id
  const share = await owner.request(`/api/models/${modelId}/share`, { method: 'POST' })
  assert.equal(share.status, 200)
  const token = share.data.token
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZBQAAAABJRU5ErkJggg=='
  const frames = await owner.request(`/api/models/${modelId}/view-frames`, {
    method: 'POST',
    json: { frames: Array(8).fill(png), width: 480, height: 360 },
  })
  assert.equal(frames.status, 200)

  const pfetch = (pathname, { method = 'GET', headers = {}, body } = {}) => rawFetch(`${base}${pathname}`, {
    method,
    headers: {
      'sec-fetch-site': 'same-origin',
      'x-visitor-id': 'otp-visitor-0001',
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })

  const beforeProtect = telegram.requests.length
  const protect = await owner.request(`/api/models/${modelId}/share`, {
    method: 'PATCH',
    json: { strictMode: true, password: 'One-Time-Pass-9', passwordOneTime: true },
  })
  assert.equal(protect.status, 200)
  assert.equal(protect.data.shareStrictMode, true)
  assert.equal(protect.data.shareHasPassword, true)
  assert.equal(protect.data.sharePassword, 'One-Time-Pass-9')
  assert.equal(protect.data.sharePasswordOneTime, true)
  assert.match(protect.data.sharePasswordRotatedAt || '', /^\d{4}-\d{2}-\d{2}T/)
  const notifiedPassword = await telegram.waitFor(
    (request) => request.method === 'sendMessage' && String(request.body?.text || '').includes('One-Time-Pass-9'),
    { from: beforeProtect },
  )
  assert.ok(notifiedPassword, 'password change is delivered to Telegram with the password')
  assert.ok(JSON.stringify(notifiedPassword.body.reply_markup).includes(`pw:new:${modelId}`))

  const ownerModel = await owner.request(`/api/models/${modelId}`)
  assert.equal(ownerModel.data.model.sharePassword, 'One-Time-Pass-9')
  assert.equal(ownerModel.data.model.sharePasswordOneTime, true)
  const metaNoPwd = await pfetch(`/api/public/${token}`)
  assert.equal(metaNoPwd.status, 401)
  assert.equal((await metaNoPwd.json()).error, 'password_required')
  const wrongPwd = await pfetch(`/api/public/${token}`, { headers: { 'x-link-password': 'Wrong-Pass-9' } })
  assert.equal(wrongPwd.status, 401)
  assert.equal((await wrongPwd.json()).error, 'bad_password')

  const unlock1Before = telegram.requests.length
  const unlock1 = await pfetch(`/api/public/${token}`, { headers: { 'x-link-password': 'One-Time-Pass-9' } })
  assert.equal(unlock1.status, 200)
  const meta1 = await unlock1.json()
  assert.equal(meta1.strictMode, true)
  assert.equal(meta1.model.name, 'Одноразовое кольцо')
  assert.equal(meta1.model.sharePassword, undefined)
  assert.equal(meta1.viewerToken, undefined)
  const unlockCookie1 = unlock1.headers.getSetCookie().find((raw) => raw.startsWith('jcu_'))?.split(';')[0] || ''
  assert.ok(unlockCookie1.includes('='))

  const stalePassword = await pfetch(`/api/public/${token}`, { headers: { 'x-link-password': 'One-Time-Pass-9' } })
  assert.equal(stalePassword.status, 401)
  assert.equal((await stalePassword.json()).error, 'bad_password')
  const afterRotate = await owner.request(`/api/models/${modelId}`)
  const rotatedPassword = afterRotate.data.model.sharePassword
  assert.ok(rotatedPassword)
  assert.notEqual(rotatedPassword, 'One-Time-Pass-9')
  assert.equal(afterRotate.data.model.sharePasswordOneTime, true)
  // Пароль ссылки хранится на диске зашифрованным, а ключ лежит отдельным файлом.
  const dbOnDisk = fs.readFileSync(path.join(server.dataDir, 'db.json'), 'utf8')
  assert.equal(dbOnDisk.includes(rotatedPassword), false)
  assert.equal(dbOnDisk.includes('enc:v1:'), true)
  assert.equal(fs.existsSync(path.join(server.dataDir, '.jc-secret.key')), true)
  const rotatedNotice = await telegram.waitFor(
    (request) => request.method === 'sendMessage'
      && String(request.body?.text || '').includes('Одноразовый пароль использован')
      && String(request.body?.text || '').includes(rotatedPassword),
    { from: unlock1Before },
  )
  assert.ok(rotatedNotice, 'one-time rotation password is delivered to Telegram')

  const metaByCookie = await pfetch(`/api/public/${token}`, { headers: { Cookie: unlockCookie1 } })
  assert.equal(metaByCookie.status, 200)
  const cookieMeta = await metaByCookie.json()
  assert.equal(cookieMeta.strictMode, true)
  assert.equal(cookieMeta.model.name, 'Одноразовое кольцо')

  const unlock2 = await pfetch(`/api/public/${token}`, { headers: { 'x-link-password': rotatedPassword } })
  assert.equal(unlock2.status, 200)
  const unlockCookie2 = unlock2.headers.getSetCookie().find((raw) => raw.startsWith('jcu_'))?.split(';')[0] || ''
  assert.ok(unlockCookie2.includes('='))
  const staleCookie = await pfetch(`/api/public/${token}`, { headers: { Cookie: unlockCookie1 } })
  assert.equal(staleCookie.status, 401)
  assert.equal((await staleCookie.json()).error, 'password_required')
  const afterRotate2 = await owner.request(`/api/models/${modelId}`)
  const rotatedPassword2 = afterRotate2.data.model.sharePassword
  assert.notEqual(rotatedPassword2, rotatedPassword)

  const requestBefore = telegram.requests.length
  const request3d = await pfetch(`/api/public/${token}/request-3d`, {
    method: 'POST',
    headers: { Cookie: unlockCookie2 },
    body: { visitorId: 'otp-visitor-0001' },
  })
  assert.equal(request3d.status, 200)
  const requestNotice = await telegram.waitFor(
    (request) => request.method === 'sendMessage' && String(request.body?.text || '').includes('Клиент просит 3D-правки'),
    { from: requestBefore },
  )
  assert.ok(requestNotice, 'request-3d notification is sent to Telegram')
  assert.ok(String(requestNotice.body.text).includes('Одноразовое кольцо'))
  assert.ok(JSON.stringify(requestNotice.body.reply_markup).includes(`mode:off:${modelId}`))
  assert.ok(JSON.stringify(requestNotice.body.reply_markup).includes(`pw:show:${modelId}`))

  const callbackBefore = telegram.requests.length
  await sendTelegramUpdate({
    update_id: 2,
    callback_query: {
      id: 'cb-mode-3d',
      from: { id: chatId, is_bot: false, first_name: 'Owner' },
      message: { message_id: 11, chat: { id: chatId, type: 'private' } },
      data: `mode:off:${modelId}`,
    },
  })
  const callbackAnswer = await telegram.waitFor(
    (request) => request.method === 'answerCallbackQuery' && request.body?.callback_query_id === 'cb-mode-3d',
    { from: callbackBefore },
  )
  assert.ok(callbackAnswer)
  assert.match(String(callbackAnswer.body.text), /3D/)
  const settingsAfterToggle = await telegram.waitFor(
    (request) => request.method === 'sendMessage'
      && String(request.body?.text || '').includes('Настройки ссылки JewelCast')
      && String(request.body?.text || '').includes('интерактивный 3D'),
    { from: callbackBefore },
  )
  assert.ok(settingsAfterToggle)
  const afterMode = await owner.request(`/api/models/${modelId}`)
  assert.equal(afterMode.data.model.shareStrictMode, false)
  assert.equal(afterMode.data.model.strictModeRequestedAt, null)
  const interactiveMeta = await pfetch(`/api/public/${token}`, { headers: { Cookie: unlockCookie2 } })
  assert.equal(interactiveMeta.status, 200)
  const interactiveBody = await interactiveMeta.json()
  assert.equal(interactiveBody.strictMode, undefined)
  assert.equal(Boolean(interactiveBody.viewerToken), true)
  assert.equal(interactiveBody.model.fileUrl, `/api/public/${token}/model`)

  const commentBefore = telegram.requests.length
  const comment = await pfetch(`/api/public/${token}/comments`, {
    method: 'POST',
    headers: { Cookie: unlockCookie2 },
    body: { visitorId: 'otp-visitor-0001', point: { x: 1, y: 2, z: 3 }, text: 'Поправьте камень', partId: 'assembly' },
  })
  assert.equal(comment.status, 200)
  const commentNotice = await telegram.waitFor(
    (request) => request.method === 'sendMessage' && String(request.body?.text || '').includes('Новая правка в JewelCast'),
    { from: commentBefore },
  )
  assert.ok(commentNotice, 'new client edit is delivered to Telegram')
  const commentMarkup = JSON.stringify(commentNotice.body.reply_markup)
  assert.ok(commentMarkup.includes(`mode:on:${modelId}`))
  assert.ok(commentMarkup.includes(`pw:show:${modelId}`))

  const modeBefore = telegram.requests.length
  await sendTelegramUpdate({
    update_id: 3,
    message: { message_id: 12, chat: { id: chatId, type: 'private' }, from: { id: chatId, is_bot: false }, text: '/mode' },
  })
  const modeList = await telegram.waitFor(
    (request) => request.method === 'sendMessage' && String(request.body?.text || '').includes('Режим 3D / 2D'),
    { from: modeBefore },
  )
  assert.ok(modeList)
  assert.ok(JSON.stringify(modeList.body.reply_markup).includes(`info:${modelId}`))
  const passwordBefore = telegram.requests.length
  await sendTelegramUpdate({
    update_id: 4,
    message: { message_id: 13, chat: { id: chatId, type: 'private' }, from: { id: chatId, is_bot: false }, text: '/password' },
  })
  const passwordList = await telegram.waitFor(
    (request) => request.method === 'sendMessage'
      && String(request.body?.text || '').includes('Пароли ссылок')
      && String(request.body?.text || '').includes(rotatedPassword2),
    { from: passwordBefore },
  )
  assert.ok(passwordList)
  assert.ok(JSON.stringify(passwordList.body.reply_markup).includes(`info:${modelId}`))

  const newPassBefore = telegram.requests.length
  await sendTelegramUpdate({
    update_id: 5,
    callback_query: {
      id: 'cb-new-password',
      from: { id: chatId, is_bot: false },
      message: { message_id: 14, chat: { id: chatId, type: 'private' } },
      data: `pw:new:${modelId}`,
    },
  })
  const newPassNotice = await telegram.waitFor(
    (request) => request.method === 'sendMessage'
      && String(request.body?.text || '').includes('Новый пароль ссылки')
      && String(request.body?.text || '').includes('Пароль:'),
    { from: newPassBefore },
  )
  assert.ok(newPassNotice)
  const afterTelegramNew = await owner.request(`/api/models/${modelId}`)
  const thirdPassword = afterTelegramNew.data.model.sharePassword
  assert.ok(thirdPassword)
  assert.notEqual(thirdPassword, rotatedPassword2)
  assert.ok(String(newPassNotice.body.text).includes(thirdPassword))
  // Повторная доставка того же Telegram-обновления не генерирует пароль заново.
  const duplicateUpdate = await sendTelegramUpdate({
    update_id: 5,
    callback_query: {
      id: 'cb-new-password',
      from: { id: chatId, is_bot: false },
      message: { message_id: 14, chat: { id: chatId, type: 'private' } },
      data: `pw:new:${modelId}`,
    },
  })
  assert.equal(duplicateUpdate?.duplicate, true)
  const afterDuplicate = await owner.request(`/api/models/${modelId}`)
  assert.equal(afterDuplicate.data.model.sharePassword, thirdPassword)
  const securityLogAfterTelegram = (await owner.request('/api/me/security')).data.entries || []
  assert.equal(securityLogAfterTelegram.some((entry) => entry.type === 'telegram-strict-off'), true)

  await sendTelegramUpdate({
    update_id: 6,
    callback_query: {
      id: 'cb-mode-2d',
      from: { id: chatId, is_bot: false },
      message: { message_id: 15, chat: { id: chatId, type: 'private' } },
      data: `mode:on:${modelId}`,
    },
  })
  const afterStrictAgain = await owner.request(`/api/models/${modelId}`)
  assert.equal(afterStrictAgain.data.model.shareStrictMode, true)

  const staticSet = await owner.request(`/api/models/${modelId}/share`, {
    method: 'PATCH',
    json: { passwordOneTime: false, password: 'Static-Pass-77' },
  })
  assert.equal(staticSet.status, 200)
  assert.equal(staticSet.data.sharePassword, 'Static-Pass-77')
  assert.equal(staticSet.data.sharePasswordOneTime, false)
  const staticUnlock1 = await pfetch(`/api/public/${token}`, { headers: { 'x-link-password': 'Static-Pass-77' } })
  assert.equal(staticUnlock1.status, 200)
  await staticUnlock1.arrayBuffer()
  const staticUnlock2 = await pfetch(`/api/public/${token}`, { headers: { 'x-link-password': 'Static-Pass-77' } })
  assert.equal(staticUnlock2.status, 200)
  await staticUnlock2.arrayBuffer()
  const afterStatic = await owner.request(`/api/models/${modelId}`)
  assert.equal(afterStatic.data.model.sharePassword, 'Static-Pass-77')

  const removed = await owner.request(`/api/models/${modelId}/share`, {
    method: 'PATCH',
    json: { password: null },
  })
  assert.equal(removed.status, 200)
  assert.equal(removed.data.shareHasPassword, false)
  assert.equal(removed.data.sharePasswordOneTime, false)
  const autoOneTime = await owner.request(`/api/models/${modelId}/share`, {
    method: 'PATCH',
    json: { passwordOneTime: true },
  })
  assert.equal(autoOneTime.status, 200)
  assert.equal(autoOneTime.data.shareHasPassword, true)
  assert.equal(autoOneTime.data.sharePasswordOneTime, true)
  assert.ok(autoOneTime.data.sharePassword)
  const conflict = await owner.request(`/api/models/${modelId}/share`, {
    method: 'PATCH',
    json: { password: 'Another-Pass-8', generatePassword: true },
  })
  assert.equal(conflict.status, 400)
})

test('portfolio batch: per-model works limit, source model ownership and sourceModelId privacy', async (t) => {
  const server = await startServer({ MAX_PORTFOLIO_WORKS: '3', MAX_PORTFOLIO_WORKS_PER_MODEL: '2' })
  t.after(() => server.stop())
  const { base } = server
  const owner = createClient(base)
  const foreign = createClient(base)
  const email = 'batch-owner@example.test'
  const reg = await owner.request('/api/auth/register', {
    method: 'POST',
    json: { email, name: 'Batch Owner', password: 'batch-pass-123' },
  })
  assert.equal(reg.status, 200)
  const ownerId = reg.data.user.id
  await foreign.request('/api/auth/register', {
    method: 'POST',
    json: { email: 'batch-foreign@example.test', name: 'Foreign', password: 'foreign-pass-123' },
  })
  const uploadModel = async (client, name) => {
    const res = await client.request('/api/models', {
      method: 'POST',
      json: { name, fileName: `${name}.stl`, dataBase64: tinyBinaryStl().toString('base64') },
    })
    assert.equal(res.status, 200)
    return res.data.model.id
  }
  const modelA = await uploadModel(owner, 'model-a')
  const modelB = await uploadModel(owner, 'model-b')
  const foreignModel = await uploadModel(foreign, 'model-foreign')
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZBQAAAABJRU5ErkJggg=='

  const badSource = await owner.request('/api/me/portfolio/works/batch', {
    method: 'POST',
    json: { works: [{ imageDataUrl: png, title: 'Чужая модель', sourceModelId: foreignModel }] },
  })
  assert.equal(badSource.status, 400)
  assert.equal(badSource.data.error, 'bad_model')

  const batchA = await owner.request('/api/me/portfolio/works/batch', {
    method: 'POST',
    json: {
      works: [
        { imageDataUrl: png, title: 'A1', sourceModelId: modelA, width: 800, height: 600 },
        { imageDataUrl: png, title: 'A2', sourceModelId: modelA, width: 800, height: 600 },
      ],
    },
  })
  assert.equal(batchA.status, 200)
  assert.equal(batchA.data.works.length, 2)
  assert.equal(batchA.data.works[0].sourceModelId, modelA)
  assert.equal(batchA.data.user.portfolioWorks.every((work) => work.sourceModelId === modelA), true)

  const overModel = await owner.request('/api/me/portfolio/works/batch', {
    method: 'POST',
    json: { works: [{ imageDataUrl: png, title: 'A3', sourceModelId: modelA }] },
  })
  assert.equal(overModel.status, 409)
  assert.equal(overModel.data.error, 'too_many_model_works')

  const batchB = await owner.request('/api/me/portfolio/works/batch', {
    method: 'POST',
    json: { works: [{ imageDataUrl: png, title: 'B1', sourceModelId: modelB }] },
  })
  assert.equal(batchB.status, 200)
  assert.equal(batchB.data.works[0].sourceModelId, modelB)

  const overTotal = await owner.request('/api/me/portfolio/works/batch', {
    method: 'POST',
    json: { works: [{ imageDataUrl: png, title: 'B2', sourceModelId: modelB }] },
  })
  assert.equal(overTotal.status, 409)
  assert.equal(overTotal.data.error, 'too_many_works')

  const publicPortfolio = await fetch(`${base}/api/portfolio/${ownerId}`).then((r) => r.json())
  assert.equal(publicPortfolio.designer.maxWorks, 3)
  assert.equal(publicPortfolio.designer.maxWorksPerModel, 2)
  assert.equal(publicPortfolio.works.length, 3)
  assert.equal(publicPortfolio.works.every((work) => !('sourceModelId' in work)), true)
  const ownerPortfolio = await owner.request(`/api/portfolio/${ownerId}`)
  assert.equal(ownerPortfolio.status, 200)
  assert.equal(ownerPortfolio.data.works.every((work) => typeof work.sourceModelId === 'string'), true)
})

test('captcha protects registration, login and password reset', async (t) => {
  const server = await startServer({ CAPTCHA_REQUIRED: '1', REGISTRATION_2FA_REQUIRED: '0', EMAIL_DEV_MODE: '1' })
  t.after(() => server.stop())
  const { base } = server

  const config = await fetch(`${base}/api/config`).then((response) => response.json())
  assert.equal(config.captcha.required, true)

  const client = createClient(base)
  const payload = { email: 'captcha-user@example.test', name: 'Капча Тест', password: 'captcha-pass-123' }

  const missing = await client.request('/api/auth/register', { method: 'POST', json: payload })
  assert.equal(missing.status, 400)
  assert.equal(missing.data.error, 'bad_captcha')

  const first = await fetchSolvedCaptcha(base)
  const wrong = await client.request('/api/auth/register', {
    method: 'POST',
    json: { ...payload, captchaId: first.id, captchaAnswer: 'ZZZZZ' },
  })
  assert.equal(wrong.status, 400)
  assert.equal(wrong.data.error, 'bad_captcha')

  // Одноразовость: после неверной попытки задание уже сгорело.
  const replay = await client.request('/api/auth/register', {
    method: 'POST',
    json: { ...payload, captchaId: first.id, captchaAnswer: first.answer },
  })
  assert.equal(replay.status, 400)
  assert.equal(replay.data.error, 'bad_captcha')

  const regCaptcha = await fetchSolvedCaptcha(base)
  const registered = await client.request('/api/auth/register', {
    method: 'POST',
    json: {
      ...payload,
      captchaId: regCaptcha.id,
      captchaAnswer: regCaptcha.answer.toLowerCase(),
    },
  })
  assert.equal(registered.status, 200)
  assert.equal(registered.data.user.email, payload.email)

  await client.request('/api/auth/logout', { method: 'POST' })
  const loginClient = createClient(base)
  const loginNoCaptcha = await loginClient.request('/api/auth/login', {
    method: 'POST',
    json: { email: payload.email, password: payload.password },
  })
  assert.equal(loginNoCaptcha.status, 400)
  assert.equal(loginNoCaptcha.data.error, 'bad_captcha')

  const badLoginCaptcha = await fetchSolvedCaptcha(base)
  const badLogin = await loginClient.request('/api/auth/login', {
    method: 'POST',
    json: {
      email: payload.email,
      password: 'wrong-password',
      captchaId: badLoginCaptcha.id,
      captchaAnswer: badLoginCaptcha.answer,
    },
  })
  assert.equal(badLogin.status, 401)
  assert.equal(badLogin.data.error, 'bad_credentials')

  const reusedForLogin = await loginClient.request('/api/auth/login', {
    method: 'POST',
    json: {
      email: payload.email,
      password: payload.password,
      captchaId: badLoginCaptcha.id,
      captchaAnswer: badLoginCaptcha.answer,
    },
  })
  assert.equal(reusedForLogin.status, 400)
  assert.equal(reusedForLogin.data.error, 'bad_captcha')

  const loginCaptcha = await fetchSolvedCaptcha(base)
  const loggedIn = await loginClient.request('/api/auth/login', {
    method: 'POST',
    json: {
      email: payload.email,
      password: payload.password,
      captchaId: loginCaptcha.id,
      captchaAnswer: loginCaptcha.answer,
    },
  })
  assert.equal(loggedIn.status, 200)
  assert.equal(loggedIn.data.user.email, payload.email)

  const forgotNoCaptcha = await createClient(base).request('/api/auth/forgot-password', {
    method: 'POST',
    json: { email: payload.email },
  })
  assert.equal(forgotNoCaptcha.status, 400)
  assert.equal(forgotNoCaptcha.data.error, 'bad_captcha')

  const forgotCaptcha = await fetchSolvedCaptcha(base)
  const forgot = await createClient(base).request('/api/auth/forgot-password', {
    method: 'POST',
    json: {
      email: payload.email,
      captchaId: forgotCaptcha.id,
      captchaAnswer: forgotCaptcha.answer,
    },
  })
  assert.equal(forgot.status, 200)
  assert.equal(forgot.data.ok, true)
})

test('Cloudflare Turnstile protects registration, login and password reset', async (t) => {
  const verifyRequests = []
  const mock = http.createServer((req, res) => {
    if (req.method !== 'POST' || req.url !== '/siteverify') {
      res.writeHead(404, { 'Content-Type': 'application/json' }).end('{"success":false}')
      return
    }
    const chunks = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => {
      const params = new URLSearchParams(Buffer.concat(chunks).toString('utf8'))
      const secret = params.get('secret') || ''
      const response = params.get('response') || ''
      verifyRequests.push({ secret, response })
      res.setHeader('Content-Type', 'application/json')
      if (response === 'unavailable') {
        res.writeHead(503).end('{"success":false}')
        return
      }
      if (secret !== 'turnstile-test-secret') {
        res.end(JSON.stringify({ success: false, 'error-codes': ['invalid-input-secret'] }))
        return
      }
      if (response === 'valid-token') {
        res.end(JSON.stringify({ success: true, hostname: 'jewelcast.by', action: 'jewelcast-auth' }))
        return
      }
      if (response === 'wrong-host') {
        res.end(JSON.stringify({ success: true, hostname: 'evil.example', action: 'jewelcast-auth' }))
        return
      }
      res.end(JSON.stringify({ success: false, 'error-codes': ['invalid-input-response'] }))
    })
  })
  await new Promise((resolve) => mock.listen(0, '127.0.0.1', resolve))
  const mockPort = mock.address().port
  t.after(() => new Promise((resolve) => mock.close(resolve)))

  const server = await startServer({
    CAPTCHA_REQUIRED: '1',
    REGISTRATION_2FA_REQUIRED: '0',
    EMAIL_DEV_MODE: '1',
    TURNSTILE_SITE_KEY: 'turnstile-test-site',
    TURNSTILE_SECRET_KEY: 'turnstile-test-secret',
    TURNSTILE_ALLOWED_HOSTNAMES: 'jewelcast.by',
    TURNSTILE_VERIFY_URL: `http://127.0.0.1:${mockPort}/siteverify`,
  })
  t.after(() => server.stop())
  const { base } = server

  const configResponse = await fetch(`${base}/api/config`)
  const config = await configResponse.json()
  assert.equal(config.captcha.required, true)
  assert.equal(config.captcha.provider, 'turnstile')
  assert.equal(config.captcha.turnstileSiteKey, 'turnstile-test-site')
  assert.equal(JSON.stringify(config).includes('turnstile-test-secret'), false)

  const csp = (await fetch(`${base}/api/health`)).headers.get('content-security-policy') || ''
  assert.match(csp, /script-src[^;]*https:\/\/challenges\.cloudflare\.com/)
  assert.match(csp, /frame-src https:\/\/challenges\.cloudflare\.com/)
  assert.equal(/'unsafe-inline'/.test(csp), false)

  const client = createClient(base)
  const payload = { email: 'turnstile-user@example.test', name: 'Тёрнстил Тест', password: 'turnstile-pass-123' }

  const missing = await client.request('/api/auth/register', { method: 'POST', json: payload })
  assert.equal(missing.status, 400)
  assert.equal(missing.data.error, 'bad_captcha')

  const wrong = await client.request('/api/auth/register', {
    method: 'POST',
    json: { ...payload, turnstileToken: 'wrong-token' },
  })
  assert.equal(wrong.status, 400)
  assert.equal(wrong.data.error, 'bad_captcha')
  assert.equal(verifyRequests.at(-1).secret, 'turnstile-test-secret')
  assert.equal(verifyRequests.at(-1).response, 'wrong-token')

  const wrongHost = await client.request('/api/auth/register', {
    method: 'POST',
    json: { ...payload, turnstileToken: 'wrong-host' },
  })
  assert.equal(wrongHost.status, 400)
  assert.equal(wrongHost.data.error, 'bad_captcha')

  const unavailable = await client.request('/api/auth/register', {
    method: 'POST',
    json: { ...payload, turnstileToken: 'unavailable' },
  })
  assert.equal(unavailable.status, 503)
  assert.equal(unavailable.data.error, 'captcha_unavailable')

  const registered = await client.request('/api/auth/register', {
    method: 'POST',
    json: { ...payload, turnstileToken: 'valid-token' },
  })
  assert.equal(registered.status, 200)
  assert.equal(registered.data.user.email, payload.email)

  await client.request('/api/auth/logout', { method: 'POST' })
  const loginClient = createClient(base)
  const loginNoToken = await loginClient.request('/api/auth/login', {
    method: 'POST',
    json: { email: payload.email, password: payload.password },
  })
  assert.equal(loginNoToken.status, 400)
  assert.equal(loginNoToken.data.error, 'bad_captcha')

  const loggedIn = await loginClient.request('/api/auth/login', {
    method: 'POST',
    json: { email: payload.email, password: payload.password, turnstileToken: 'valid-token' },
  })
  assert.equal(loggedIn.status, 200)
  assert.equal(loggedIn.data.user.email, payload.email)

  const forgotNoToken = await createClient(base).request('/api/auth/forgot-password', {
    method: 'POST',
    json: { email: payload.email },
  })
  assert.equal(forgotNoToken.status, 400)
  assert.equal(forgotNoToken.data.error, 'bad_captcha')

  const forgot = await createClient(base).request('/api/auth/forgot-password', {
    method: 'POST',
    json: { email: payload.email, turnstileToken: 'valid-token' },
  })
  assert.equal(forgot.status, 200)
  assert.equal(forgot.data.ok, true)
})

test('anti-bot and anti-DDoS guard blocks scanners and enforces per-IP burst limit', async (t) => {
  const server = await startServer({ ANTI_DDOS_IP_PER_MIN: '6', ANTI_DDOS_GLOBAL_PER_MIN: '1000' })
  t.after(() => server.stop())
  const { base } = server

  const blockedLogin = await fetch(`${base}/wp-login.php`)
  assert.equal(blockedLogin.status, 404)
  assert.equal((await blockedLogin.text()).trim(), 'Not found')

  const blockedEnv = await fetch(`${base}/.env`)
  assert.equal(blockedEnv.status, 404)

  const blockedTraversal = await fetch(`${base}/%2e%2e%2f%2e%2e%2fetc/passwd`)
  assert.equal(blockedTraversal.status, 404)

  const scannerUa = await fetch(`${base}/api/health`, { headers: { 'user-agent': 'sqlmap/1.8.1' } })
  assert.equal(scannerUa.status, 403)
  assert.equal((await scannerUa.json()).error, 'forbidden')

  // /api/health при старте уже израсходовал один запрос из лимита 6.
  let limited = null
  for (let attempt = 0; attempt < 12; attempt += 1) {
    const response = await fetch(`${base}/api/health`)
    if (response.status === 429) {
      limited = response
      break
    }
    assert.equal(response.status, 200)
  }
  assert.ok(limited, 'per-IP burst limit returns 429')
  assert.equal(limited.headers.get('retry-after'), '60')
  const limitedBody = await limited.json()
  assert.equal(limitedBody.error, 'rate_limited')
  // Отсечённые сканеры/вредные пути тоже упираются в лимит, а не обрабатываются бесконечно.
  const limitedScanner = await fetch(`${base}/wp-login.php`)
  assert.equal(limitedScanner.status, 429)
  assert.equal(limitedScanner.headers.get('retry-after'), '60')
})
