import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function xmlEscape(value) {
  return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function startFakeS3() {
  const objects = new Map() // `${bucket}/${key}` -> Buffer
  const requests = []
  const server = http.createServer((req, res) => {
    const chunks = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => {
      const url = new URL(req.url, 'http://127.0.0.1')
      const parts = url.pathname.split('/').filter(Boolean)
      const bucket = decodeURIComponent(parts[0] || '')
      if (req.method === 'GET' && url.searchParams.has('list-type')) {
        const prefix = url.searchParams.get('prefix') || ''
        const bucketPrefix = `${bucket}/`
        const keys = [...objects.keys()]
          .filter((full) => full.startsWith(bucketPrefix))
          .map((full) => full.slice(bucketPrefix.length))
          .filter((name) => name.startsWith(prefix))
          .sort()
        const xml = `<?xml version="1.0" encoding="UTF-8"?><ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Name>${xmlEscape(bucket)}</Name><Prefix>${xmlEscape(prefix)}</Prefix><KeyCount>${keys.length}</KeyCount><MaxKeys>1000</MaxKeys><IsTruncated>false</IsTruncated>${keys.map((name) => `<Contents><Key>${xmlEscape(name)}</Key><LastModified>2026-01-01T00:00:00.000Z</LastModified><ETag>"test-etag"</ETag><Size>${objects.get(`${bucket}/${name}`).length}</Size></Contents>`).join('')}</ListBucketResult>`
        res.writeHead(200, { 'Content-Type': 'application/xml', 'Content-Length': String(Buffer.byteLength(xml)) })
        res.end(xml)
        return
      }
      const key = decodeURIComponent(parts.slice(1).join('/'))
      const full = `${bucket}/${key}`
      requests.push({ method: req.method, bucket, key })
      if (req.method === 'PUT') {
        objects.set(full, Buffer.concat(chunks))
        res.writeHead(200, { ETag: '"test-etag"', 'Content-Length': '0' })
        res.end()
        return
      }
      if (req.method === 'GET' || req.method === 'HEAD') {
        const body = objects.get(full)
        if (!body) {
          res.writeHead(req.method === 'GET' ? 404 : 404, { 'Content-Type': 'application/xml' })
          if (req.method === 'GET') res.end('<Error><Code>NoSuchKey</Code></Error>')
          else res.end()
          return
        }
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': String(body.length), ETag: '"test-etag"' })
        res.end(req.method === 'HEAD' ? undefined : body)
        return
      }
      if (req.method === 'DELETE') {
        objects.delete(full)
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

function cleanEnv(extra = {}) {
  const env = { ...process.env }
  for (const key of Object.keys(env)) {
    if (/^(S3_|BACKUP_S3_|DATABASE_URL$|DATABASE_SSL|JEWELCAST_DATA_DIR$)/.test(key) && !(key in extra)) delete env[key]
  }
  return { ...env, ...extra }
}

function s3Env(fake, bucket, prefix = {}) {
  return {
    S3_BUCKET: bucket,
    S3_ENDPOINT: `http://127.0.0.1:${fake.port}`,
    S3_REGION: 'auto',
    S3_ACCESS_KEY_ID: 'test-access-key',
    S3_SECRET_ACCESS_KEY: 'test-secret-key',
    S3_FORCE_PATH_STYLE: 'true',
    ...prefix,
  }
}

function backupS3Env(fake, bucket, extra = {}) {
  return {
    BACKUP_S3_BUCKET: bucket,
    BACKUP_S3_ENDPOINT: `http://127.0.0.1:${fake.port}`,
    BACKUP_S3_REGION: 'auto',
    BACKUP_S3_ACCESS_KEY_ID: 'backup-access-key',
    BACKUP_S3_SECRET_ACCESS_KEY: 'backup-secret-key',
    BACKUP_S3_FORCE_PATH_STYLE: 'true',
    ...extra,
  }
}

function runScript(script, args, env) {
  return new Promise((resolve) => {
    const proc = spawn(process.execPath, [script, ...args], {
      cwd: ROOT,
      env: cleanEnv(env),
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    proc.stdout.on('data', (chunk) => { stdout += chunk })
    proc.stderr.on('data', (chunk) => { stderr += chunk })
    proc.on('error', (error) => resolve({ status: -1, stdout, stderr: `${stderr}${String(error)}` }))
    proc.on('exit', (code) => resolve({ status: code ?? -1, stdout, stderr }))
  })
}

function tempDir(t, prefix = 'jewelcast-backup-tools-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))
  return dir
}

function createLocalData(dir) {
  const dataDir = path.join(dir, 'data')
  const uploads = path.join(dataDir, 'uploads')
  fs.mkdirSync(uploads, { recursive: true })
  const now = new Date().toISOString()
  const state = {
    users: [
      {
        id: 'user-1',
        email: 'user@example.test',
        emailVerified: true,
        portfolioWorks: [{
          id: 'work-1',
          storedName: 'portfolio-user-1-work-1.png',
          size: 4,
          mime: 'image/png',
        }],
      },
    ],
    models: [
      {
        id: 'model-active',
        ownerId: 'user-1',
        storedName: 'active-model.stl',
        size: 3,
        parts: [{ id: 'part-1', storedName: 'active-part.stl', size: 3 }],
        stones: { storedName: 'active-stones.stl', size: 3 },
        comments: [],
        events: [],
        visitors: {},
        createdAt: now,
      },
      {
        id: 'model-deleted',
        ownerId: 'user-1',
        storedName: 'deleted-model.stl',
        size: 6,
        // Срок хранения в корзине истёк — файл можно считать сиротой.
        deletedAt: new Date(Date.now() - 31 * 24 * 60 * 60 * 1000).toISOString(),
        comments: [],
        events: [],
        visitors: {},
        createdAt: now,
      },
    ],
    pendingUploads: {
      'user-1-pending-key.stl': { userId: 'user-1', size: 3, createdAt: Date.now() },
    },
    auditLog: [],
    sessions: {},
    securityMigration: {},
  }
  fs.writeFileSync(path.join(dataDir, 'db.json'), JSON.stringify(state, null, 2))
  fs.writeFileSync(path.join(uploads, 'active-model.stl'), 'aaa')
  fs.writeFileSync(path.join(uploads, 'active-part.stl'), 'bbb')
  fs.writeFileSync(path.join(uploads, 'active-stones.stl'), 'ccc')
  fs.writeFileSync(path.join(uploads, 'portfolio-user-1-work-1.png'), 'png!')
  fs.writeFileSync(path.join(uploads, 'user-1-pending-key.stl'), 'ppp')
  fs.writeFileSync(path.join(uploads, 'deleted-model.stl'), 'orphan')
  fs.writeFileSync(path.join(uploads, 'orphan-local.stl'), 'orphan-local')
  return { dataDir, state }
}

function writeBackupGroup(objects, bucket, group, { withManifest = true } = {}) {
  const base = `backups/${group}/`
  objects.set(`${bucket}/${base}manifest.json`, Buffer.from(JSON.stringify({ format: 2, group })))
  objects.set(`${bucket}/${base}db.json`, Buffer.from(`db-${group}`))
  objects.set(`${bucket}/${base}uploads/file-${group}.stl`, Buffer.from(`file-${group}`))
  if (!withManifest) objects.delete(`${bucket}/${base}manifest.json`)
  return base
}

test('verify-backup, backup-db separate backup bucket and restore --dry-run', async (t) => {
  const fake = await startFakeS3()
  t.after(() => { fake.server.closeAllConnections?.(); fake.server.close() })
  const dir = tempDir(t)
  const { dataDir } = createLocalData(dir)
  // Файл, который есть только в S3 приложения (не в локальных uploads)
  fake.objects.set('app-bucket/uploads/from-s3-only.stl', Buffer.from('s3-only'))
  const statePath = path.join(dataDir, 'db.json')
  const state = JSON.parse(fs.readFileSync(statePath, 'utf8'))
  state.models[0].parts.push({ id: 'part-2', storedName: 'from-s3-only.stl', size: 7 })
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2))

  const env = {
    ...s3Env(fake, 'app-bucket'),
    ...backupS3Env(fake, 'backup-bucket'),
    JEWELCAST_DATA_DIR: dataDir,
    DATABASE_URL: '',
  }
  const backupOut = path.join(dir, 'backup-out')
  const backup = await runScript('scripts/backup-db.mjs', ['--out', backupOut, '--s3'], env)
  assert.equal(backup.status, 0, backup.stderr || backup.stdout)
  assert.equal(fake.objects.has('app-bucket/backups/'), false)
  const backupKeys = [...fake.objects.keys()].filter((key) => key.startsWith('backup-bucket/backups/'))
  const prefix = backupKeys
    .filter((key) => /^backup-bucket\/backups\/[^/]+\/manifest\.json$/.test(key))
    .map((key) => key.slice('backup-bucket/'.length, -'manifest.json'.length))
    .sort()
    .at(-1)
  assert.ok(prefix, 'backup must be uploaded to separate backup bucket')
  assert.equal(fake.requests.some((req) => req.bucket === 'app-bucket' && req.method === 'PUT'), false)
  assert.equal(fake.objects.has(`backup-bucket/${prefix}manifest.json`), true)
  assert.equal(fake.objects.has(`backup-bucket/${prefix}files/from-s3-only.stl`), true)
  assert.equal(fake.objects.has('app-bucket/uploads/from-s3-only.stl'), true)

  // Локальная проверка и --json
  const verifyLocal = await runScript('scripts/verify-backup.mjs', [backupOut, '--json'], env)
  assert.equal(verifyLocal.status, 0, verifyLocal.stderr || verifyLocal.stdout)
  const verifyJson = JSON.parse(verifyLocal.stdout)
  assert.equal(verifyJson.ok, true)
  assert.equal(verifyJson.source, 'local')
  assert.ok(verifyJson.files >= 5)

  // Проверка из S3 только с BACKUP_S3_* (без S3_*)
  const backupOnlyEnv = {
    ...backupS3Env(fake, 'backup-bucket'),
    DATABASE_URL: '',
  }
  const verifyS3 = await runScript('scripts/verify-backup.mjs', ['--from-s3', prefix.replace(/\/$/, '')], backupOnlyEnv)
  assert.equal(verifyS3.status, 0, verifyS3.stderr || verifyS3.stdout)

  // restore --dry-run без --yes не требует подтверждения и не трогает целевую папку
  const restoreTarget = path.join(dir, 'restore-target')
  const dryRun = await runScript(
    'scripts/restore-db.mjs',
    ['--from-s3', prefix.replace(/\/$/, ''), '--dry-run'],
    { ...backupOnlyEnv, JEWELCAST_DATA_DIR: restoreTarget },
  )
  assert.equal(dryRun.status, 0, dryRun.stderr || dryRun.stdout)
  assert.match(dryRun.stdout, /dry-run/i)
  assert.equal(fs.existsSync(restoreTarget), false)

  const restoreWithoutYes = await runScript(
    'scripts/restore-db.mjs',
    [backupOut],
    { ...env, JEWELCAST_DATA_DIR: restoreTarget },
  )
  assert.notEqual(restoreWithoutYes.status, 0)
  assert.equal(fs.existsSync(restoreTarget), false)

  const restoreActual = await runScript(
    'scripts/restore-db.mjs',
    [backupOut, '--yes'],
    { ...env, JEWELCAST_DATA_DIR: restoreTarget },
  )
  assert.equal(restoreActual.status, 0, restoreActual.stderr || restoreActual.stdout)
  assert.equal(fs.existsSync(path.join(restoreTarget, 'db.json')), true)
  assert.equal(fs.existsSync(path.join(restoreTarget, 'uploads', 'active-model.stl')), true)

  // Повреждённый файл: verify и dry-run завершаются ошибкой
  fs.writeFileSync(path.join(backupOut, 'uploads', 'active-model.stl'), 'corrupted')
  const verifyBroken = await runScript('scripts/verify-backup.mjs', [backupOut, '--json'], env)
  assert.notEqual(verifyBroken.status, 0)
  const brokenJson = JSON.parse(verifyBroken.stdout)
  assert.equal(brokenJson.ok, false)
  assert.equal(typeof brokenJson.error, 'string')
  const dryBroken = await runScript('scripts/restore-db.mjs', [backupOut, '--dry-run'], { ...env, JEWELCAST_DATA_DIR: path.join(dir, 'never') })
  assert.notEqual(dryBroken.status, 0)
  assert.equal(fs.existsSync(path.join(dir, 'never')), false)

  // Подмена manifest: путь наружу, дубликат и ссылка на отсутствующий storedName
  const manifestFile = path.join(backupOut, 'manifest.json')
  const originalManifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'))
  const traversal = structuredClone(originalManifest)
  traversal.files[0].path = '../outside.stl'
  fs.writeFileSync(manifestFile, JSON.stringify(traversal))
  assert.notEqual((await runScript('scripts/verify-backup.mjs', [backupOut], env)).status, 0)

  const duplicate = structuredClone(originalManifest)
  duplicate.files.push({ ...duplicate.files[0] })
  fs.writeFileSync(manifestFile, JSON.stringify(duplicate))
  assert.notEqual((await runScript('scripts/verify-backup.mjs', [backupOut], env)).status, 0)

  const missingRef = structuredClone(originalManifest)
  missingRef.files = missingRef.files.filter((entry) => entry.name !== 'active-model.stl')
  fs.writeFileSync(manifestFile, JSON.stringify(missingRef))
  assert.notEqual((await runScript('scripts/verify-backup.mjs', [backupOut], env)).status, 0)

  const wrongFormat = structuredClone(originalManifest)
  wrongFormat.format = 1
  fs.writeFileSync(manifestFile, JSON.stringify(wrongFormat))
  assert.notEqual((await runScript('scripts/verify-backup.mjs', [backupOut], env)).status, 0)
})

test('prune-backups keeps newest N, dry-runs by default and never touches objects outside backup prefix', async (t) => {
  const fake = await startFakeS3()
  t.after(() => { fake.server.closeAllConnections?.(); fake.server.close() })
  const env = backupS3Env(fake, 'backup-bucket')
  const groups = ['20260101-000000000', '20260102-000000000', '20260103-000000000', '20260104-000000000']
  for (const group of groups) writeBackupGroup(fake.objects, 'backup-bucket', group)
  fake.objects.set('backup-bucket/backups/20251231-000000000/orphan.bin', Buffer.from('no manifest'))
  fake.objects.set('backup-bucket/other/20250101-000000000/manifest.json', Buffer.from('{}'))
  fake.objects.set('app-bucket/backups/20250101-000000000/manifest.json', Buffer.from('{}'))

  // dry-run по умолчанию: ничего не удаляется
  const dry = await runScript('scripts/prune-backups.mjs', ['--keep', '2'], env)
  assert.equal(dry.status, 0, dry.stderr || dry.stdout)
  for (const group of groups) {
    assert.equal(fake.objects.has(`backup-bucket/backups/${group}/manifest.json`), true)
  }
  assert.match(dry.stdout, /dry-run/i)

  // --keep больше числа групп: отказ, ничего не удаляется
  const refuse = await runScript('scripts/prune-backups.mjs', ['--keep', '10', '--delete'], env)
  assert.notEqual(refuse.status, 0)
  for (const group of groups) {
    assert.equal(fake.objects.has(`backup-bucket/backups/${group}/manifest.json`), true)
  }

  const prune = await runScript('scripts/prune-backups.mjs', ['--keep', '2', '--delete'], env)
  assert.equal(prune.status, 0, prune.stderr || prune.stdout)
  for (const group of groups.slice(0, 2)) {
    assert.equal(fake.objects.has(`backup-bucket/backups/${group}/manifest.json`), false)
    assert.equal(fake.objects.has(`backup-bucket/backups/${group}/db.json`), false)
  }
  for (const group of groups.slice(2)) {
    assert.equal(fake.objects.has(`backup-bucket/backups/${group}/manifest.json`), true)
    assert.equal(fake.objects.has(`backup-bucket/backups/${group}/db.json`), true)
  }
  assert.equal(fake.objects.has('backup-bucket/backups/20251231-000000000/orphan.bin'), true)
  assert.equal(fake.objects.has('backup-bucket/other/20250101-000000000/manifest.json'), true)
  assert.equal(fake.objects.has('app-bucket/backups/20250101-000000000/manifest.json'), true)

  // --bucket переопределяет бакет
  const override = await runScript(
    'scripts/prune-backups.mjs',
    ['--keep', '1', '--bucket', 'backup-bucket'],
    { ...env, BACKUP_S3_BUCKET: 'wrong-bucket' },
  )
  assert.equal(override.status, 0, override.stderr || override.stdout)
  assert.match(override.stdout, /20260104-000000000/)
})

test('storage-cleanup removes only unreferenced local and S3 uploads', async (t) => {
  const fake = await startFakeS3()
  t.after(() => { fake.server.closeAllConnections?.(); fake.server.close() })
  const dir = tempDir(t)
  const { dataDir } = createLocalData(dir)
  const uploads = path.join(dataDir, 'uploads')
  const statePath = path.join(dataDir, 'db.json')
  const cleanupState = JSON.parse(fs.readFileSync(statePath, 'utf8'))
  cleanupState.models[0].parts.push({ id: 'part-s3-only', storedName: 'from-s3-only.stl', size: 12 })
  fs.writeFileSync(statePath, JSON.stringify(cleanupState, null, 2))

  // S3 приложения: ссылки + сирота + файлы бэкапа (их трогать нельзя)
  for (const name of [
    'active-model.stl', 'active-part.stl', 'active-stones.stl',
    'portfolio-user-1-work-1.png', 'user-1-pending-key.stl', 'from-s3-only.stl',
  ]) {
    fake.objects.set(`app-bucket/uploads/${name}`, Buffer.from('referenced'))
  }
  fake.objects.set('app-bucket/uploads/orphan-s3.stl', Buffer.from('orphan-s3'))
  fake.objects.set('app-bucket/backups/20260101-000000000/manifest.json', Buffer.from('{}'))
  const appEnv = {
    ...s3Env(fake, 'app-bucket'),
    JEWELCAST_DATA_DIR: dataDir,
    DATABASE_URL: '',
  }

  const dry = await runScript('scripts/storage-cleanup.mjs', [], appEnv)
  assert.equal(dry.status, 0, dry.stderr || dry.stdout)
  assert.equal(fs.existsSync(path.join(uploads, 'orphan-local.stl')), true)
  assert.equal(fs.existsSync(path.join(uploads, 'deleted-model.stl')), true)
  assert.equal(fake.objects.has('app-bucket/uploads/orphan-s3.stl'), true)

  const dbBefore = fs.readFileSync(path.join(dataDir, 'db.json'))
  const remove = await runScript('scripts/storage-cleanup.mjs', ['--delete'], appEnv)
  assert.equal(remove.status, 0, remove.stderr || remove.stdout)
  assert.equal(fs.existsSync(path.join(uploads, 'orphan-local.stl')), false)
  assert.equal(fs.existsSync(path.join(uploads, 'deleted-model.stl')), false)
  for (const name of [
    'active-model.stl', 'active-part.stl', 'active-stones.stl',
    'portfolio-user-1-work-1.png', 'user-1-pending-key.stl',
  ]) {
    assert.equal(fs.existsSync(path.join(uploads, name)), true, `${name} must stay`)
  }
  assert.equal(fake.objects.has('app-bucket/uploads/orphan-s3.stl'), false)
  for (const name of [
    'active-model.stl', 'active-part.stl', 'active-stones.stl',
    'portfolio-user-1-work-1.png', 'user-1-pending-key.stl', 'from-s3-only.stl',
  ]) {
    assert.equal(fake.objects.has(`app-bucket/uploads/${name}`), true, `S3 ${name} must stay`)
  }
  assert.equal(fake.objects.has('app-bucket/backups/20260101-000000000/manifest.json'), true)
  assert.deepEqual(fs.readFileSync(path.join(dataDir, 'db.json')), dbBefore)

  // Даже если S3_KEY_PREFIX указывает на backups/, скрипт не удаляет бэкапы
  const backupPrefixRun = await runScript('scripts/storage-cleanup.mjs', ['--delete'], {
    ...appEnv,
    S3_KEY_PREFIX: 'backups/',
  })
  assert.equal(backupPrefixRun.status, 0, backupPrefixRun.stderr || backupPrefixRun.stdout)
  assert.equal(fake.objects.has('app-bucket/backups/20260101-000000000/manifest.json'), true)
})
