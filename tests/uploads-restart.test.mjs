import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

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

function startFakeS3() {
  const objects = new Map()
  const requests = []
  const server = http.createServer((req, res) => {
    const chunks = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => {
      const url = new URL(req.url, 'http://127.0.0.1')
      const parts = url.pathname.split('/').filter(Boolean)
      const key = decodeURIComponent(parts.slice(1).join('/'))
      requests.push({ method: req.method, key })
      if (req.method === 'PUT') {
        objects.set(key, Buffer.concat(chunks))
        res.writeHead(200, { ETag: '"test-etag"', 'Content-Length': '0' })
        res.end()
        return
      }
      if (req.method === 'HEAD' || req.method === 'GET') {
        const body = objects.get(key)
        if (!body) {
          res.writeHead(404)
          res.end()
          return
        }
        res.writeHead(200, { 'Content-Type': 'model/stl', 'Content-Length': String(body.length) })
        res.end(req.method === 'HEAD' ? undefined : body)
        return
      }
      if (req.method === 'DELETE') {
        objects.delete(key)
        res.writeHead(204)
        res.end()
        return
      }
      res.writeHead(400)
      res.end()
    })
  })
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, objects, requests, port: server.address().port }))
  })
}

async function startServer(dataDir, env) {
  const port = await freePort()
  const child = spawn(process.execPath, ['server/index.mjs'], {
    cwd: ROOT,
    env: {
      ...process.env,
      ...env,
      PORT: String(port),
      HOST: '127.0.0.1',
      NODE_ENV: 'test',
      JEWELCAST_DATA_DIR: dataDir,
      DATABASE_URL: '',
      TELEGRAM_BOT_TOKEN: '',
      TELEGRAM_AUTO_WEBHOOK: 'false',
      EMAIL_DEV_MODE: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let logs = ''
  child.stdout.on('data', (chunk) => { logs += chunk })
  child.stderr.on('data', (chunk) => { logs += chunk })
  const base = `http://127.0.0.1:${port}`
  const deadline = Date.now() + 15_000
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`Сервер завершился при запуске:\n${logs}`)
    try {
      const response = await fetch(`${base}/api/health`)
      if (response.ok) return { base, child, logs: () => logs }
    } catch {
      // сервер ещё стартует
    }
    await new Promise((resolve) => setTimeout(resolve, 80))
  }
  throw new Error(`Сервер не ответил на /api/health:\n${logs}`)
}

async function stopServer(child) {
  if (!child || child.exitCode !== null) return
  const exited = new Promise((resolve) => child.once('exit', resolve))
  child.kill()
  await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 3000))])
}

function createClient(base) {
  let cookie = ''
  return {
    get cookie() { return cookie },
    async request(pathname, options = {}) {
      const headers = { ...options.headers }
      if (options.json !== undefined) headers['Content-Type'] = 'application/json'
      if (cookie) headers.Cookie = cookie
      const response = await fetch(`${base}${pathname}`, {
        method: options.method || 'GET',
        headers,
        body: options.json !== undefined ? JSON.stringify(options.json) : undefined,
      })
      for (const raw of response.headers.getSetCookie?.() || []) {
        if (!raw.startsWith('jc_sid=')) continue
        const value = raw.split(';')[0]
        cookie = value === 'jc_sid=' ? '' : value
      }
      const text = await response.text()
      let data = null
      try { data = text ? JSON.parse(text) : null } catch { data = null }
      return { status: response.status, data, text, headers: response.headers }
    },
  }
}

test('pending presigned uploads persist across restart and expired ones are deleted from S3', async (t) => {
  const fake = await startFakeS3()
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jewelcast-restart-test-'))
  const env = {
    S3_BUCKET: 'test-bucket',
    S3_ENDPOINT: `http://127.0.0.1:${fake.port}`,
    S3_REGION: 'auto',
    S3_ACCESS_KEY_ID: 'test-access-key',
    S3_SECRET_ACCESS_KEY: 'test-secret-key',
    S3_FORCE_PATH_STYLE: 'true',
    DIRECT_UPLOAD_TTL_SEC: '60',
    MAX_PENDING_UPLOADS: '1',
  }
  let first = null
  let second = null
  t.after(async () => {
    await stopServer(first?.child)
    await stopServer(second?.child)
    fake.server.closeAllConnections?.()
    fake.server.close()
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  })

  first = await startServer(dataDir, env)
  const client = createClient(first.base)
  const register = await client.request('/api/auth/register', {
    method: 'POST',
    json: { email: 'restart@example.test', name: 'Restart Tester', password: 'restart-pass-123' },
  })
  assert.equal(register.status, 200)
  const stl = Buffer.alloc(84 + 50)
  stl.writeUInt32LE(1, 80)
  const presign = await client.request('/api/uploads/presign', {
    method: 'POST',
    json: { fileName: 'restart.stl', size: stl.length },
  })
  assert.equal(presign.status, 200)
  const key = presign.data.key
  const put = await fetch(presign.data.uploadUrl, {
    method: 'PUT',
    headers: presign.data.headers,
    body: stl,
  })
  assert.equal(put.status, 200)
  assert.equal(fake.objects.has(`uploads/${key}`), true)

  // Даём saveSoon записать pending-состояние на диск, затем имитируем рестарт пода
  await new Promise((resolve) => setTimeout(resolve, 350))
  const dbPath = path.join(dataDir, 'db.json')
  const saved = JSON.parse(fs.readFileSync(dbPath, 'utf8'))
  assert.equal(saved.pendingUploads[key]?.userId, register.data.user.id)
  await stopServer(first.child)
  first = null
  saved.pendingUploads[key].createdAt = Date.now() - 120_000
  fs.writeFileSync(dbPath, JSON.stringify(saved, null, 2))

  second = await startServer(dataDir, env)
  const deadline = Date.now() + 5000
  while (Date.now() < deadline && fake.objects.has(`uploads/${key}`)) {
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  assert.equal(fake.objects.has(`uploads/${key}`), false, 'expired pending S3 object must be deleted on startup')
  assert.equal(fake.requests.some((request) => request.method === 'DELETE' && request.key === `uploads/${key}`), true)
  let stateAfter = null
  const stateDeadline = Date.now() + 3000
  while (Date.now() < stateDeadline) {
    try {
      const current = JSON.parse(fs.readFileSync(dbPath, 'utf8'))
      stateAfter = current
      if (!current.pendingUploads || current.pendingUploads[key] === undefined) break
    } catch {
      // файл ещё перезаписывается
    }
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  assert.equal(stateAfter?.pendingUploads?.[key], undefined)

  // Просроченный pending больше не занимает лимит MAX_PENDING_UPLOADS=1
  const client2 = createClient(second.base)
  const login2 = await client2.request('/api/auth/login', {
    method: 'POST',
    json: { email: 'restart@example.test', password: 'restart-pass-123' },
  })
  assert.equal(login2.status, 200)
  const nextPresign = await client2.request('/api/uploads/presign', {
    method: 'POST',
    json: { fileName: 'next.stl', size: stl.length },
  })
  assert.equal(nextPresign.status, 200)
  assert.notEqual(nextPresign.data.key, key)
})
