import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import pg from 'pg'
import {
  S3Client,
  ListObjectsV2Command,
  GetObjectCommand,
  PutObjectCommand,
} from '@aws-sdk/client-s3'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const confirmed = args.includes('--yes')
const s3Index = args.indexOf('--from-s3')
const s3ArgValue = s3Index >= 0 ? String(args[s3Index + 1] || '').trim() : ''
const flagValues = new Set(s3Index >= 0 ? [args[s3Index + 1]] : [])
let backupDir = path.resolve(args.find((arg) => !arg.startsWith('--') && !flagValues.has(arg)) || '')
let tempRestoreDir = null

function normalizeS3Prefix(value) {
  const trimmed = String(value || '').trim().replace(/^\/+/, '').replace(/\/+$/, '')
  return trimmed ? `${trimmed}/` : ''
}

const s3Prefix = s3Index >= 0 ? normalizeS3Prefix(s3ArgValue) : ''

function envBoolean(name, fallback) {
  const raw = String(process.env[name] ?? '').trim().toLowerCase()
  if (!raw) return fallback
  if (['1', 'true', 'yes', 'on'].includes(raw)) return true
  if (['0', 'false', 'no', 'off'].includes(raw)) return false
  return fallback
}

function readS3Config() {
  const bucket = String(process.env.S3_BUCKET || '').trim()
  const accessKeyId = String(process.env.S3_ACCESS_KEY_ID || '').trim()
  const secretAccessKey = String(process.env.S3_SECRET_ACCESS_KEY || '').trim()
  const endpoint = String(process.env.S3_ENDPOINT || '').trim()
  const region = String(process.env.S3_REGION || (endpoint ? 'auto' : 'us-east-1')).trim()
  const forcePathStyle = envBoolean('S3_FORCE_PATH_STYLE', Boolean(endpoint))
  const keyPrefix = String(process.env.S3_KEY_PREFIX || 'uploads/').replace(/^\/+/, '').replace(/\/?$/, '/')
  return {
    bucket,
    accessKeyId,
    secretAccessKey,
    endpoint,
    region,
    forcePathStyle,
    keyPrefix,
    configured: Boolean(bucket && accessKeyId && secretAccessKey),
  }
}

function createS3Client(config) {
  return new S3Client({
    region: config.region,
    credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
    ...(config.endpoint ? { endpoint: config.endpoint, forcePathStyle: config.forcePathStyle } : {}),
  })
}

function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex')
}

function normalizeRelativePath(value, label = 'путь') {
  const raw = String(value ?? '')
  if (!raw || raw.includes('\0')) throw new Error(`Некорректный ${label}: пустое имя`)
  const unified = raw.replace(/\\/g, '/')
  if (unified.startsWith('/')) throw new Error(`Некорректный ${label}: абсолютный путь`)
  const parts = unified.split('/')
  for (const part of parts) {
    if (!part || part === '.' || part === '..' || part.includes(':') || part.includes('\0')) {
      throw new Error(`Некорректный ${label}: ${raw}`)
    }
  }
  return parts.join('/')
}

function resolveInside(baseDir, relativePath, label = 'путь') {
  const relative = normalizeRelativePath(relativePath, label)
  const base = path.resolve(baseDir)
  const resolved = path.resolve(base, ...relative.split('/'))
  const rel = path.relative(base, resolved)
  if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    throw new Error(`Некорректный ${label}: выход за пределы каталога`)
  }
  return resolved
}

function expectedSize(value) {
  if (value === null || value === undefined || value === '') return null
  const number = Number(value)
  return Number.isFinite(number) ? number : null
}

function readVerifiedFile(filePath, expected = {}, label = 'файл') {
  if (!fs.existsSync(filePath)) throw new Error(`В бэкапе нет ${label}: ${filePath}`)
  const buffer = fs.readFileSync(filePath)
  const size = expectedSize(expected.size)
  if (size !== null && buffer.length !== size) {
    throw new Error(`Размер ${label} не совпадает с manifest.json: ожидалось ${size}, получено ${buffer.length}`)
  }
  if (expected.sha256) {
    const actual = sha256(buffer)
    if (actual !== String(expected.sha256).trim().toLowerCase()) {
      throw new Error(`SHA-256 ${label} не совпадает с manifest.json`)
    }
  }
  return buffer
}

function writeFileAtomic(target, buffer) {
  const dir = path.dirname(target)
  fs.mkdirSync(dir, { recursive: true })
  const temp = path.join(
    dir,
    `.${path.basename(target)}.${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.tmp`,
  )
  try {
    fs.writeFileSync(temp, buffer)
    fs.renameSync(temp, target)
  } catch (error) {
    try {
      fs.rmSync(temp, { force: true })
    } catch {
      // временный файл останется в каталоге
    }
    throw error
  }
}

function s3ContentType(name) {
  return String(name).toLowerCase().endsWith('.stl') ? 'model/stl' : 'application/octet-stream'
}

async function putS3Object(client, config, name, buffer) {
  const relative = normalizeRelativePath(name, 'имя файла S3')
  await client.send(new PutObjectCommand({
    Bucket: config.bucket,
    Key: `${config.keyPrefix}${relative}`,
    Body: buffer,
    ContentType: s3ContentType(relative),
  }))
}

async function downloadBackupFromS3(prefix) {
  const config = readS3Config()
  if (!config.configured) {
    throw new Error('Для --from-s3 задайте S3_BUCKET, S3_ACCESS_KEY_ID и S3_SECRET_ACCESS_KEY')
  }
  const client = createS3Client(config)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jewelcast-restore-'))
  try {
    let continuationToken
    let count = 0
    do {
      const listed = await client.send(new ListObjectsV2Command({
        Bucket: config.bucket,
        Prefix: prefix,
        ContinuationToken: continuationToken,
      }))
      for (const item of listed.Contents || []) {
        const key = String(item.Key || '')
        if (!key || key.endsWith('/') || !key.startsWith(prefix)) continue
        const relative = key.slice(prefix.length)
        let target
        try {
          target = resolveInside(dir, relative, 'путь объекта в S3')
        } catch {
          console.warn(`Пропущен объект S3 с недопустимым путём: ${key}`)
          continue
        }
        fs.mkdirSync(path.dirname(target), { recursive: true })
        const object = await client.send(new GetObjectCommand({ Bucket: config.bucket, Key: key }))
        if (!object.Body) continue
        const buffer = Buffer.from(await object.Body.transformToByteArray())
        fs.writeFileSync(target, buffer)
        count += 1
      }
      continuationToken = listed.IsTruncated ? listed.NextContinuationToken : undefined
    } while (continuationToken)
    if (count === 0) throw new Error(`В s3://${config.bucket}/${prefix} не найдено файлов бэкапа`)
    console.log(`Скачано из S3: ${count} файлов бэкапа`)
    return dir
  } catch (error) {
    fs.rmSync(dir, { recursive: true, force: true })
    throw error
  } finally {
    client.destroy()
  }
}

try {
  if (s3Index >= 0) {
    if (!s3ArgValue || s3ArgValue.startsWith('--') || s3ArgValue === 'undefined' || !s3Prefix) {
      throw new Error('Укажите префикс бэкапа в S3: --from-s3 backups/<имя>')
    }
    tempRestoreDir = await downloadBackupFromS3(s3Prefix)
    backupDir = tempRestoreDir
    process.on('exit', () => {
      try {
        fs.rmSync(tempRestoreDir, { recursive: true, force: true })
      } catch {
        // временная папка останется в ОС
      }
    })
  }
} catch (error) {
  console.error(error.message)
  process.exit(1)
}

if (!args.length || !backupDir || !fs.existsSync(backupDir) || !fs.existsSync(path.join(backupDir, 'manifest.json'))) {
  console.error('Использование: node scripts/restore-db.mjs <папка-бэкапа> --yes')
  console.error('        или: node scripts/restore-db.mjs --from-s3 backups/<имя> --yes')
  process.exit(1)
}
const manifestPath = path.join(backupDir, 'manifest.json')
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
if (!confirmed) {
  console.error('Восстановление перезапишет текущие данные. Добавьте флаг --yes, чтобы подтвердить.')
  process.exit(1)
}

function manifestFilePath(entry, source) {
  if (entry && typeof entry.path === 'string' && entry.path) {
    return resolveInside(backupDir, entry.path, 'путь файла из manifest.json')
  }
  const storage = entry?.storage || (source === 'local' ? 'local' : 'postgres')
  const rawName = String(entry?.name || '')
  const baseName = path.basename(rawName.replace(/\\/g, '/'))
  if (storage === 's3') {
    return resolveInside(backupDir, `files/${rawName}`, 'путь файла из manifest.json')
  }
  if (storage === 'local') {
    return resolveInside(backupDir, `uploads/${baseName}`, 'путь файла из manifest.json')
  }
  return resolveInside(backupDir, `files/${baseName}`, 'путь файла из manifest.json')
}

function loadBackupFiles() {
  const source = manifest.source
  const result = []
  if (Array.isArray(manifest.files)) {
    for (const entry of manifest.files) {
      if (!entry || typeof entry !== 'object') throw new Error('Некорректная запись files в manifest.json')
      const storage = entry.storage || (source === 'local' ? 'local' : 'postgres')
      if (!['postgres', 's3', 'local'].includes(storage)) {
        throw new Error(`Неизвестное хранилище файла в manifest.json: ${storage}`)
      }
      const name = normalizeRelativePath(entry.name, 'имя файла в manifest.json')
      const filePath = manifestFilePath(entry, source)
      const buffer = readVerifiedFile(filePath, { size: entry.size, sha256: entry.sha256 }, `файла ${name}`)
      result.push({ name, storage, buffer, updatedAt: entry.updatedAt || null })
    }
    return result
  }
  if (source === 'local') {
    const uploadsDir = path.join(backupDir, 'uploads')
    if (!fs.existsSync(uploadsDir)) return result
    for (const entry of fs.readdirSync(uploadsDir, { withFileTypes: true })) {
      if (!entry.isFile()) continue
      const name = normalizeRelativePath(entry.name, 'имя файла в бэкапе')
      const buffer = fs.readFileSync(resolveInside(uploadsDir, name, 'имя файла в бэкапе'))
      result.push({ name, storage: 'local', buffer, updatedAt: null })
    }
    return result
  }
  const filesDir = path.join(backupDir, 'files')
  if (!fs.existsSync(filesDir)) return result
  for (const entry of fs.readdirSync(filesDir, { withFileTypes: true })) {
    if (!entry.isFile()) continue
    const name = normalizeRelativePath(entry.name, 'имя файла в бэкапе')
    const buffer = fs.readFileSync(resolveInside(filesDir, name, 'имя файла в бэкапе'))
    result.push({ name, storage: 'postgres', buffer, updatedAt: null })
  }
  return result
}

const connectionString = process.env.DATABASE_URL || ''

if (manifest.source === 'postgres') {
  if (!connectionString) {
    console.error('Бэкап из Postgres, но DATABASE_URL не задан.')
    process.exit(1)
  }
  const stateEntry = manifest.state && typeof manifest.state === 'object' ? manifest.state : null
  const statePath = resolveInside(backupDir, stateEntry?.file || 'state.json', 'путь state.json')
  const stateBuffer = readVerifiedFile(statePath, {
    size: stateEntry?.size ?? manifest.stateBytes,
    sha256: stateEntry?.sha256 ?? manifest.stateSha256,
  }, 'state.json')
  const state = JSON.parse(stateBuffer.toString('utf8'))
  const backupFiles = loadBackupFiles()

  const s3Config = readS3Config()
  const needsS3 = backupFiles.some((file) => file.storage === 's3')
  const s3Client = s3Config.configured && needsS3 ? createS3Client(s3Config) : null
  const useSsl = process.env.DATABASE_SSL !== 'false'
  const rejectUnauthorized = process.env.DATABASE_SSL_REJECT_UNAUTHORIZED !== 'false'
  const pool = new pg.Pool({
    connectionString,
    ssl: useSsl ? { rejectUnauthorized } : undefined,
    connectionTimeoutMillis: 15_000,
    statement_timeout: 120_000,
    application_name: 'jewelcast-restore',
  })
  let client = null
  try {
    client = await pool.connect()
    await client.query('begin')
    try {
      await client.query(
        `insert into jewelcast_state (id, data, updated_at)
         values ('main', $1::jsonb, now())
         on conflict (id) do update set data = excluded.data, updated_at = now()`,
        [JSON.stringify(state)],
      )
      let restoredPg = 0
      let restoredS3 = 0
      let restoredFallback = 0
      for (const file of backupFiles) {
        if (file.storage === 's3' && s3Client) {
          await putS3Object(s3Client, s3Config, file.name, file.buffer)
          restoredS3 += 1
          continue
        }
        await client.query(
          `insert into jewelcast_files (name, data, updated_at)
           values ($1, $2, now())
           on conflict (name) do update set data = excluded.data, updated_at = now()`,
          [file.name, file.buffer],
        )
        if (file.storage === 's3') restoredFallback += 1
        else restoredPg += 1
      }
      await client.query('commit')
      const fallbackNote = restoredFallback
        ? `, ${restoredFallback} из S3 — в jewelcast_files (S3 не настроен)`
        : ''
      console.log(`Postgres восстановлен из ${backupDir}: состояние, ${restoredPg} файлов в jewelcast_files, ${restoredS3} в S3${fallbackNote}.`)
    } catch (error) {
      await client.query('rollback').catch(() => {})
      throw error
    }
  } finally {
    client?.release()
    await pool.end()
    s3Client?.destroy()
  }
} else if (manifest.source === 'local') {
  const dataDir = process.env.JEWELCAST_DATA_DIR
    ? path.resolve(process.env.JEWELCAST_DATA_DIR)
    : path.join(ROOT, 'server', 'data')
  const dbEntry = manifest.db && typeof manifest.db === 'object' ? manifest.db : null
  const dbPath = resolveInside(backupDir, dbEntry?.file || 'db.json', 'путь db.json')
  const dbBuffer = readVerifiedFile(dbPath, {
    size: dbEntry?.size ?? manifest.dbBytes,
    sha256: dbEntry?.sha256 ?? manifest.dbSha256,
  }, 'db.json')
  const backupFiles = loadBackupFiles()
  const s3Config = readS3Config()
  const s3Client = s3Config.configured ? createS3Client(s3Config) : null
  try {
    fs.mkdirSync(dataDir, { recursive: true })
    const uploadsTarget = path.join(dataDir, 'uploads')
    let restoredLocal = 0
    let restoredS3 = 0
    let restoredFallback = 0
    for (const file of backupFiles) {
      if (file.storage === 's3' && s3Client) {
        await putS3Object(s3Client, s3Config, file.name, file.buffer)
        restoredS3 += 1
        continue
      }
      const target = resolveInside(uploadsTarget, file.name, 'имя файла')
      fs.mkdirSync(path.dirname(target), { recursive: true })
      fs.writeFileSync(target, file.buffer)
      if (file.storage === 's3') {
        restoredFallback += 1
      } else {
        restoredLocal += 1
        if (s3Client) {
          await putS3Object(s3Client, s3Config, file.name, file.buffer)
          restoredS3 += 1
        }
      }
    }
    writeFileAtomic(path.join(dataDir, 'db.json'), dbBuffer)
    const s3Note = restoredS3 ? `, ${restoredS3} файлов в S3` : ''
    const fallbackNote = restoredFallback ? `, ${restoredFallback} из S3 — локально` : ''
    console.log(`Локальная база восстановлена из ${backupDir} (${restoredLocal} файлов${s3Note}${fallbackNote}). Перезапустите сервер.`)
  } finally {
    s3Client?.destroy()
  }
} else {
  console.error(`Неизвестный тип бэкапа: ${manifest.source}`)
  process.exit(1)
}
