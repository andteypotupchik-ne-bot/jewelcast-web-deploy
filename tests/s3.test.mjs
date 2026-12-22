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
      if (req.method === 'GET' && url.searchParams.has('list-type')) {
        const prefix = url.searchParams.get('prefix') || ''
        const keys = [...objects.keys()].filter((name) => name.startsWith(prefix)).sort()
        const xml = `<?xml version="1.0" encoding="UTF-8"?><ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Name>test-bucket</Name><Prefix>${prefix}</Prefix><KeyCount>${keys.length}</KeyCount><MaxKeys>1000</MaxKeys><IsTruncated>false</IsTruncated>${keys.map((name) => `<Contents><Key>${name}</Key><LastModified>2026-01-01T00:00:00.000Z</LastModified><ETag>"test-etag"</ETag><Size>${objects.get(name).length}</Size></Contents>`).join('')}</ListBucketResult>`
        res.writeHead(200, { 'Content-Type': 'application/xml', 'Content-Length': String(Buffer.byteLength(xml)) })
        res.end(xml)
        return
      }
      const parts = url.pathname.split('/').filter(Boolean)
      const key = decodeURIComponent(parts.slice(1).join('/'))
      requests.push({ method: req.method, key })
      if (req.method === 'PUT') {
        objects.set(key, Buffer.concat(chunks))
        res.writeHead(200, { ETag: '"test-etag"', 'Content-Length': '0' })
        res.end()
        return
      }
      if (req.method === 'GET' || req.method === 'HEAD') {
        const body = objects.get(key)
        if (!body) {
          if (req.method === 'GET') {
            res.writeHead(404, { 'Content-Type': 'application/xml' })
            res.end('<Error><Code>NoSuchKey</Code></Error>')
          } else {
            res.writeHead(404)
            res.end()
          }
          return
        }
        res.writeHead(200, { 'Content-Type': 'model/stl', 'Content-Length': String(body.length), ETag: '"test-etag"' })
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
      try {
        data = text ? JSON.parse(text) : null
      } catch {
        data = null
      }
      return { status: response.status, text, data, headers: response.headers }
    },
  }
}

test('S3/R2 file backend stores, serves and deletes STL files', async (t) => {
  const fake = await startFakeS3()
  const port = await freePort()
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jewelcast-s3-test-'))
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
    S3_BUCKET: 'test-bucket',
    S3_ENDPOINT: `http://127.0.0.1:${fake.port}`,
    S3_REGION: 'auto',
    S3_ACCESS_KEY_ID: 'test-access-key',
    S3_SECRET_ACCESS_KEY: 'test-secret-key',
    S3_FORCE_PATH_STYLE: 'true',
    MAX_PENDING_UPLOADS: '2',
  }
  const child = spawn(process.execPath, ['server/index.js'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] })
  let logs = ''
  child.stdout.on('data', (chunk) => { logs += chunk })
  child.stderr.on('data', (chunk) => { logs += chunk })
  const base = `http://127.0.0.1:${port}`
  t.after(async () => {
    if (child.exitCode === null) {
      const exited = new Promise((resolve) => child.once('exit', resolve))
      child.kill()
      await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 3000))])
    }
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    fake.server.closeAllConnections?.()
    fake.server.close()
  })

  const deadline = Date.now() + 15_000
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`Сервер завершился при запуске:\n${logs}`)
    try {
      const health = await fetch(`${base}/api/health`)
      if (health.ok) break
    } catch {
      // сервер ещё стартует
    }
    await new Promise((resolve) => setTimeout(resolve, 80))
  }

  const healthResponse = await fetch(`${base}/api/health`)
  const health = await healthResponse.json()
  assert.equal(health.ok, true)
  assert.equal(health.files, 's3')
  assert.match(healthResponse.headers.get('content-security-policy'), new RegExp(`connect-src[^;]*http://127\\.0\\.0\\.1:${fake.port}`))
  const config = await fetch(`${base}/api/config`).then((response) => response.json())
  assert.equal(config.uploads.direct, true)

  const client = createClient(base)
  const register = await client.request('/api/auth/register', {
    method: 'POST',
    json: { email: 's3@example.test', name: 'S3 Тест', password: 's3-password-1' },
  })
  assert.equal(register.status, 200)

  const stl = Buffer.alloc(84 + 50)
  stl.writeUInt32LE(1, 80)
  stl.writeUInt32LE(0x12345678, 84)
  const upload = await client.request('/api/models', {
    method: 'POST',
    json: { name: 'S3 Модель', fileName: 's3-model.stl', dataBase64: stl.toString('base64') },
  })
  assert.equal(upload.status, 200)
  const modelId = upload.data.model.id
  const s3Key = `uploads/${modelId}.stl`
  assert.equal(fake.objects.has(s3Key), true)
  assert.deepEqual(fake.objects.get(s3Key), stl)

  const localFile = path.join(dataDir, 'uploads', `${modelId}.stl`)
  assert.equal(fs.existsSync(localFile), true)
  fs.rmSync(localFile, { force: true })

  const downloaded = await fetch(`${base}/api/models/${modelId}/model`, {
    headers: { Cookie: client.cookie },
  })
  assert.equal(downloaded.status, 200)
  assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), stl)
  assert.equal(fs.existsSync(localFile), true)

  const share = await client.request(`/api/models/${modelId}/share`, { method: 'POST' })
  assert.equal(share.status, 200)
  const publicHeaders = { 'x-visitor-id': 's3-test-visitor-0001', 'sec-fetch-site': 'same-origin' }
  const publicDownloadBlocked = await fetch(`${base}/api/public/${share.data.token}/model?download=1`, { headers: publicHeaders })
  assert.equal(publicDownloadBlocked.status, 403)
  const allowPublicDownload = await client.request(`/api/models/${modelId}/share`, {
    method: 'PATCH',
    json: { downloadsDisabled: false },
  })
  assert.equal(allowPublicDownload.status, 200)
  const publicDownload = await fetch(`${base}/api/public/${share.data.token}/model?download=1`, { headers: publicHeaders })
  assert.equal(publicDownload.status, 200)
  const publicBytes = Buffer.from(await publicDownload.arrayBuffer())
  const downloadId = publicDownload.headers.get('x-jewelcast-download-id') || ''
  assert.match(downloadId, /^[a-f0-9]{12}$/)
  assert.equal(
    publicBytes.subarray(0, 80).toString('ascii').trim(),
    `JewelCast STL | visitor:${'s3-test-visitor-0001'.slice(0, 16)} | link:${share.data.token.slice(0, 8)} | dl:${downloadId}`,
  )
  assert.deepEqual(publicBytes.subarray(80), stl.subarray(80))

  const deleted = await client.request(`/api/models/${modelId}`, { method: 'DELETE' })
  assert.equal(deleted.status, 200)
  assert.match(deleted.data.restoreUntil || '', /^\d{4}-\d{2}-\d{2}T/)
  // Корзина: файлы сохраняются до истечения срока хранения, чтобы работало восстановление.
  assert.equal(fake.objects.has(s3Key), true)
  assert.equal(fs.existsSync(localFile), true)
  const restored = await client.request(`/api/models/${modelId}/restore`, { method: 'POST' })
  assert.equal(restored.status, 200)
  assert.equal(restored.data.model.id, modelId)
  const restoredFile = await fetch(`${base}/api/models/${modelId}/model`, {
    headers: { Cookie: client.cookie },
  })
  assert.equal(restoredFile.status, 200)
  assert.deepEqual(Buffer.from(await restoredFile.arrayBuffer()), stl)

  // Прямая загрузка по presigned URL (модель + деталь)
  assert.equal((await client.request('/api/uploads/presign', {
    method: 'POST',
    json: { fileName: 'direct.stl', size: 0 },
  })).status, 400)
  const presignRes = await client.request('/api/uploads/presign', {
    method: 'POST',
    json: { fileName: 'direct.stl', size: stl.length },
  })
  assert.equal(presignRes.status, 200)
  const presigned = presignRes.data
  assert.match(presigned.key, /\.stl$/)
  assert.match(presigned.uploadUrl, /X-Amz-Signature=/)
  const put = await fetch(presigned.uploadUrl, {
    method: presigned.method,
    headers: presigned.headers,
    body: stl,
  })
  assert.equal(put.status, 200)
  assert.equal(fake.objects.has(`uploads/${presigned.key}`), true)

  const partPresign = await client.request('/api/uploads/presign', {
    method: 'POST',
    json: { fileName: 'part.stl', size: stl.length },
  })
  assert.equal(partPresign.status, 200)
  const partPut = await fetch(partPresign.data.uploadUrl, {
    method: partPresign.data.method,
    headers: partPresign.data.headers,
    body: stl,
  })
  assert.equal(partPut.status, 200)

  // Незавершённые presign-загрузки ограничены по числу
  const thirdPresign = await client.request('/api/uploads/presign', {
    method: 'POST',
    json: { fileName: 'third.stl', size: stl.length },
  })
  assert.equal(thirdPresign.status, 429)
  assert.equal(thirdPresign.data.error, 'too_many_pending_uploads')

  const directUpload = await client.request('/api/models', {
    method: 'POST',
    json: {
      name: 'Direct модель',
      fileName: 'direct.stl',
      directKey: presigned.key,
      parts: [{
        name: 'Деталь 1',
        fileName: 'part.stl',
        storedKey: partPresign.data.key,
        stats: { volume: 1, polygons: 1, bbox: { x: 1, y: 1, z: 1 } },
      }],
    },
  })
  assert.equal(directUpload.status, 200)
  const directModel = directUpload.data.model

  // Ключ уже зарегистрированной модели нельзя повторно привязать к другой
  const reusedDirectKey = await client.request('/api/models', {
    method: 'POST',
    json: { name: 'Повтор ключа', fileName: 'reuse.stl', directKey: presigned.key },
  })
  assert.equal(reusedDirectKey.status, 400)
  assert.equal(reusedDirectKey.data.error, 'bad_key')
  assert.equal(fake.objects.has(`uploads/${presigned.key}`), true)

  assert.equal(directModel.size, stl.length)
  assert.equal(directModel.parts.length, 1)
  assert.equal(directModel.parts[0].size, stl.length)
  const directFile = await fetch(`${base}/api/models/${directModel.id}/model`, {
    headers: { Cookie: client.cookie },
  })
  assert.equal(directFile.status, 200)
  assert.deepEqual(Buffer.from(await directFile.arrayBuffer()), stl)
  const directPartFile = await fetch(`${base}/api/models/${directModel.id}/model?part=${directModel.parts[0].id}`, {
    headers: { Cookie: client.cookie },
  })
  assert.equal(directPartFile.status, 200)
  assert.deepEqual(Buffer.from(await directPartFile.arrayBuffer()), stl)

  // Прямая загрузка STL камней в S3 и замена камней
  const stonesPresign1 = await client.request(`/api/models/${directModel.id}/stones/presign`, {
    method: 'POST',
    json: { fileName: 'stones-1.stl', size: stl.length },
  })
  assert.equal(stonesPresign1.status, 200)
  const stonesPut1 = await fetch(stonesPresign1.data.uploadUrl, {
    method: stonesPresign1.data.method,
    headers: stonesPresign1.data.headers,
    body: stl,
  })
  assert.equal(stonesPut1.status, 200)
  const stonesUpload1 = await client.request(`/api/models/${directModel.id}/stones`, {
    method: 'POST',
    json: { fileName: 'stones-1.stl', directKey: stonesPresign1.data.key },
  })
  assert.equal(stonesUpload1.status, 200)
  assert.equal(stonesUpload1.data.model.stones.fileName, 'stones-1.stl')
  assert.equal(fake.objects.has(`uploads/${stonesPresign1.data.key}`), true)
  const stonesDownload = await fetch(`${base}/api/models/${directModel.id}/stones`, {
    headers: { Cookie: client.cookie },
  })
  assert.equal(stonesDownload.status, 200)
  assert.deepEqual(Buffer.from(await stonesDownload.arrayBuffer()), stl)

  const stonesPresign2 = await client.request(`/api/models/${directModel.id}/stones/presign`, {
    method: 'POST',
    json: { fileName: 'stones-2.stl', size: stl.length },
  })
  assert.equal(stonesPresign2.status, 200)
  await fetch(stonesPresign2.data.uploadUrl, {
    method: stonesPresign2.data.method,
    headers: stonesPresign2.data.headers,
    body: stl,
  })
  const stonesUpload2 = await client.request(`/api/models/${directModel.id}/stones`, {
    method: 'POST',
    json: { fileName: 'stones-2.stl', directKey: stonesPresign2.data.key },
  })
  assert.equal(stonesUpload2.status, 200)
  assert.equal(fake.objects.has(`uploads/${stonesPresign2.data.key}`), true)
  assert.equal(fake.objects.has(`uploads/${stonesPresign1.data.key}`), false)

  const badDirectKey = await client.request('/api/models', {
    method: 'POST',
    json: { name: 'Чужой ключ', fileName: 'bad.stl', directKey: 'other-user-00000000-0000-0000-0000-000000000000.stl' },
  })
  assert.equal(badDirectKey.status, 400)
  assert.equal(badDirectKey.data.error, 'bad_key')

  const deleteDirect = await client.request(`/api/models/${directModel.id}`, { method: 'DELETE' })
  assert.equal(deleteDirect.status, 200)
  // Удалённая модель остаётся в корзине вместе с файлами до истечения срока хранения.
  assert.equal(fake.objects.has(`uploads/${presigned.key}`), true)
  assert.equal(fake.objects.has(`uploads/${partPresign.data.key}`), true)
  assert.equal(fake.objects.has(`uploads/${stonesPresign2.data.key}`), true)

  // Бэкап локального режима в S3 через scripts/backup-db.mjs --s3
  const backupOut = path.join(dataDir, 'backup-run')
  const backupResult = await new Promise((resolve) => {
    const proc = spawn(
      process.execPath,
      ['scripts/backup-db.mjs', '--out', backupOut, '--s3'],
      { cwd: ROOT, env: { ...env, JEWELCAST_DATA_DIR: dataDir, DATABASE_URL: '' }, stdio: ['ignore', 'pipe', 'pipe'] },
    )
    let out = ''
    let err = ''
    proc.stdout.on('data', (chunk) => { out += chunk })
    proc.stderr.on('data', (chunk) => { err += chunk })
    proc.on('error', (error) => resolve({ status: -1, stdout: out, stderr: String(error) }))
    proc.on('exit', (code) => resolve({ status: code, stdout: out, stderr: err }))
  })
  assert.equal(backupResult.status, 0, backupResult.stderr || backupResult.stdout)
  const backupKeyPrefix = [...fake.objects.keys()]
    .filter((key) => /^backups\/[^/]+\/manifest\.json$/.test(key))
    .map((key) => key.slice(0, -'manifest.json'.length))
    .sort()
    .at(-1)
  assert.ok(backupKeyPrefix, 'backup must be uploaded to a unique timestamped prefix')
  assert.equal(fake.objects.has(`${backupKeyPrefix}db.json`), true)
  assert.equal(fake.objects.has(`${backupKeyPrefix}manifest.json`), true)
  assert.equal([...fake.objects.keys()].some((key) => key.startsWith(`${backupKeyPrefix}uploads/`)), true)

  // Восстановление локального бэкапа из S3 (--from-s3)
  const restoreTarget = path.join(dataDir, 'restored-data')
  const restoreResult = await new Promise((resolve) => {
    const proc = spawn(
      process.execPath,
      ['scripts/restore-db.mjs', '--from-s3', backupKeyPrefix.replace(/\/$/, ''), '--yes'],
      {
        cwd: ROOT,
        env: { ...env, JEWELCAST_DATA_DIR: restoreTarget, DATABASE_URL: '' },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    )
    let out = ''
    let err = ''
    proc.stdout.on('data', (chunk) => { out += chunk })
    proc.stderr.on('data', (chunk) => { err += chunk })
    proc.on('error', (error) => resolve({ status: -1, stdout: out, stderr: String(error) }))
    proc.on('exit', (code) => resolve({ status: code, stdout: out, stderr: err }))
  })
  assert.equal(restoreResult.status, 0, restoreResult.stderr || restoreResult.stdout)
  assert.equal(fs.existsSync(path.join(restoreTarget, 'db.json')), true)
  assert.equal(fs.existsSync(path.join(restoreTarget, 'uploads', 'demo-model.stl')), true)

  // Параллельные presign не обходят лимит незавершённых загрузок и подписывают Content-Length
  const concurrentPresigns = await Promise.all(Array.from({ length: 5 }, () => (
    client.request('/api/uploads/presign', { method: 'POST', json: { fileName: 'parallel.stl', size: stl.length } })
  )))
  const accepted = concurrentPresigns.filter((result) => result.status === 200)
  const rejected = concurrentPresigns.filter((result) => result.status === 429)
  assert.equal(accepted.length, 2)
  assert.equal(rejected.length, 3)
  for (const acceptedPresign of accepted) {
    const signedHeaders = new URL(acceptedPresign.data.uploadUrl).searchParams.get('X-Amz-SignedHeaders') || ''
    assert.match(signedHeaders, /content-length/)
    assert.match(signedHeaders, /content-type/)
  }
})
