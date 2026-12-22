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
const dryRun = args.includes('--dry-run')
let s3Requested = false
let s3ArgValue = ''
let positional = ''
for (let index = 0; index < args.length; index++) {
  const arg = args[index]
  if (arg === '--yes' || arg === '--dry-run') continue
  if (arg === '--from-s3') {
    s3Requested = true
    s3ArgValue = String(args[index + 1] || '').trim()
    index += 1
    continue
  }
  if (arg.startsWith('--from-s3=')) {
    s3Requested = true
    s3ArgValue = arg.slice('--from-s3='.length).trim()
    continue
  }
  if (arg.startsWith('--')) continue
  if (!positional) positional = arg
}
let backupDir = positional ? path.resolve(positional) : ''
let tempRestoreDir = null
const connectionString = process.env.DATABASE_URL || ''

function normalizeS3Prefix(value) {
  const trimmed = String(value || '').trim().replace(/^\/+/, '').replace(/\/+$/, '')
  return trimmed ? `${trimmed}/` : ''
}

const s3Prefix = s3Requested ? normalizeS3Prefix(s3ArgValue) : ''

function envValue(name) {
  return String(process.env[name] ?? '').trim()
}

function parseBoolean(raw, fallback) {
  const value = String(raw ?? '').trim().toLowerCase()
  if (!value) return fallback
  if (['1', 'true', 'yes', 'on'].includes(value)) return true
  if (['0', 'false', 'no', 'off'].includes(value)) return false
  return fallback
}

function readS3Config(options = {}) {
  const useBackup = options.backup === true
  const pick = (backupName, plainName) => (useBackup ? (envValue(backupName) || envValue(plainName)) : envValue(plainName))
  const bucket = pick('BACKUP_S3_BUCKET', 'S3_BUCKET')
  const accessKeyId = pick('BACKUP_S3_ACCESS_KEY_ID', 'S3_ACCESS_KEY_ID')
  const secretAccessKey = pick('BACKUP_S3_SECRET_ACCESS_KEY', 'S3_SECRET_ACCESS_KEY')
  const endpoint = pick('BACKUP_S3_ENDPOINT', 'S3_ENDPOINT')
  const region = pick('BACKUP_S3_REGION', 'S3_REGION') || (endpoint ? 'auto' : 'us-east-1')
  const forceRaw = useBackup ? (envValue('BACKUP_S3_FORCE_PATH_STYLE') || envValue('S3_FORCE_PATH_STYLE')) : envValue('S3_FORCE_PATH_STYLE')
  const forcePathStyle = parseBoolean(forceRaw, Boolean(endpoint))
  const rawKeyPrefix = envValue('S3_KEY_PREFIX') || 'uploads/'
  const keyPrefix = `${rawKeyPrefix.replace(/^\/+/, '').replace(/\/+$/, '')}/`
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
  return Number.isFinite(number) && number >= 0 ? Math.floor(number) : null
}

function isSha256Hex(value) {
  return /^[a-f0-9]{64}$/i.test(String(value ?? '').trim())
}

function readVerifiedFile(filePath, expected = {}, label = 'файл') {
  if (!fs.existsSync(filePath)) throw new Error(`В бэкапе нет ${label}: ${filePath}`)
  if (!fs.statSync(filePath).isFile()) throw new Error(`${label} не является файлом`)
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
  const config = readS3Config({ backup: true })
  if (!config.configured) {
    throw new Error('Для --from-s3 задайте BACKUP_S3_BUCKET, BACKUP_S3_ACCESS_KEY_ID и BACKUP_S3_SECRET_ACCESS_KEY (или S3_BUCKET, S3_ACCESS_KEY_ID и S3_SECRET_ACCESS_KEY)')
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
          console.warn('Пропущен объект S3 с недопустимым путём')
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

function validateMainEntry(entry, label) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    throw new Error(`В manifest.json нет записи ${label}`)
  }
  if (expectedSize(entry.size) === null) throw new Error(`В manifest.json не указан размер ${label}`)
  if (!isSha256Hex(entry.sha256)) throw new Error(`В manifest.json не указан SHA-256 ${label}`)
}

function validateManifestBasics(manifest) {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    throw new Error('manifest.json имеет неверный формат')
  }
  if (manifest.format !== undefined && manifest.format !== 1 && manifest.format !== 2) {
    throw new Error(`Неподдерживаемый формат manifest.json: ${String(manifest.format)}`)
  }
  if (manifest.source !== 'postgres' && manifest.source !== 'local') {
    throw new Error(`Неизвестный тип бэкапа: ${String(manifest.source)}`)
  }
  if (manifest.format !== 2) return
  const isPg = manifest.source === 'postgres'
  const mainEntry = isPg ? manifest.state : manifest.db
  const mainTopSize = isPg ? manifest.stateBytes : manifest.dbBytes
  const mainTopSha = isPg ? manifest.stateSha256 : manifest.dbSha256
  const mainLabel = isPg ? 'state.json' : 'db.json'
  validateMainEntry(mainEntry, mainLabel)
  if (mainTopSize !== undefined && expectedSize(mainTopSize) !== expectedSize(mainEntry.size)) {
    throw new Error(`Размер ${mainLabel} в manifest.json противоречит верхнеуровневому полю`)
  }
  if (mainTopSha !== undefined && String(mainTopSha).trim().toLowerCase() !== String(mainEntry.sha256).trim().toLowerCase()) {
    throw new Error(`SHA-256 ${mainLabel} в manifest.json противоречит верхнеуровневому полю`)
  }
  if (!Array.isArray(manifest.files)) {
    throw new Error('manifest.json: поле files должно быть массивом')
  }
  for (const entry of manifest.files) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error('Некорректная запись files в manifest.json')
    }
    const name = normalizeRelativePath(entry.name, 'имя файла в manifest.json')
    if (expectedSize(entry.size) === null) throw new Error(`В manifest.json не указан размер файла ${name}`)
    if (!isSha256Hex(entry.sha256)) throw new Error(`В manifest.json не указан SHA-256 файла ${name}`)
  }
}

function collectStoredNames(value, out = new Set(), depth = 0) {
  if (!value || typeof value !== 'object' || depth > 20) return out
  if (Array.isArray(value)) {
    for (const item of value) collectStoredNames(item, out, depth + 1)
    return out
  }
  // Мягко удалённые модели остаются в состоянии, но их файлы уже удалены.
  if (value.deletedAt) return out
  for (const [key, entry] of Object.entries(value)) {
    if (key === 'storedName' && typeof entry === 'string' && entry) {
      out.add(entry)
    } else if (entry && typeof entry === 'object') {
      collectStoredNames(entry, out, depth + 1)
    }
  }
  return out
}

function assertReferencedFilesPresent(stateObject, files, label) {
  const available = new Set(files.map((file) => file.name))
  const missing = [...collectStoredNames(stateObject)].filter((name) => !available.has(name))
  if (missing.length > 0) {
    throw new Error(`${label}: в состоянии есть ссылки на отсутствующие файлы (${missing.length}): ${missing.slice(0, 5).join(', ')}`)
  }
}

function loadBackupFiles() {
  const source = manifest.source
  const result = []
  const seen = new Set()
  if (Array.isArray(manifest.files)) {
    for (const entry of manifest.files) {
      if (!entry || typeof entry !== 'object') throw new Error('Некорректная запись files в manifest.json')
      const storage = entry.storage || (source === 'local' ? 'local' : 'postgres')
      if (!['postgres', 's3', 'local'].includes(storage)) {
        throw new Error(`Неизвестное хранилище файла в manifest.json: ${storage}`)
      }
      const name = normalizeRelativePath(entry.name, 'имя файла в manifest.json')
      if (seen.has(name)) throw new Error(`Дубликат файла в manifest.json: ${name}`)
      seen.add(name)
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
      if (seen.has(name)) continue
      seen.add(name)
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
    if (seen.has(name)) continue
    seen.add(name)
    const buffer = fs.readFileSync(resolveInside(filesDir, name, 'имя файла в бэкапе'))
    result.push({ name, storage: 'postgres', buffer, updatedAt: null })
  }
  return result
}

let manifest = null

function printDryRunSummary(source, { stateBytes, files }) {
  const byStorage = { s3: 0, postgres: 0, local: 0 }
  for (const file of files) {
    if (Object.prototype.hasOwnProperty.call(byStorage, file.storage)) byStorage[file.storage] += 1
  }
  const details = Object.entries(byStorage)
    .filter(([, count]) => count > 0)
    .map(([storage, count]) => `${storage}: ${count}`)
    .join(', ')
  console.log('DRY-RUN: проверка бэкапа пройдена, изменения не вносились.')
  console.log(`Тип бэкапа: ${source}; состояние/база: ${stateBytes} байт; файлов: ${files.length}${details ? ` (${details})` : ''}.`)
  console.log('Данные, uploads и S3 не изменены. Для фактического восстановления добавьте --yes без --dry-run.')
}

async function main() {
  if (s3Requested) {
    if (!s3ArgValue || s3ArgValue.startsWith('--') || s3ArgValue === 'undefined' || !s3Prefix) {
      throw new Error('Укажите префикс бэкапа в S3: --from-s3 backups/<имя>')
    }
    tempRestoreDir = await downloadBackupFromS3(s3Prefix)
    backupDir = tempRestoreDir
    process.on('exit', () => {
      try {
        if (tempRestoreDir) fs.rmSync(tempRestoreDir, { recursive: true, force: true })
      } catch {
        // временная папка останется в ОС
      }
    })
  }

  if (!args.length || !backupDir || !fs.existsSync(backupDir) || !fs.existsSync(path.join(backupDir, 'manifest.json'))) {
    console.error('Использование: node scripts/restore-db.mjs <папка-бэкапа> --yes')
    console.error('        или: node scripts/restore-db.mjs --from-s3 backups/<имя> --yes')
    console.error('        проверить без изменений: --dry-run (флаг --yes не требуется)')
    process.exit(1)
  }
  const manifestPath = path.join(backupDir, 'manifest.json')
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
  } catch {
    throw new Error('manifest.json повреждён: не удалось разобрать JSON')
  }
  validateManifestBasics(manifest)
  if (!dryRun && !confirmed) {
    console.error('Восстановление перезапишет текущие данные. Добавьте флаг --yes, чтобы подтвердить (или --dry-run для проверки).')
    process.exit(1)
  }

  if (manifest.source === 'postgres') {
    if (!dryRun && !connectionString) {
      console.error('Бэкап из Postgres, но DATABASE_URL не задан.')
      process.exit(1)
    }
    const stateEntry = manifest.state && typeof manifest.state === 'object' ? manifest.state : null
    const statePath = resolveInside(backupDir, stateEntry?.file || 'state.json', 'путь state.json')
    const stateBuffer = readVerifiedFile(statePath, {
      size: stateEntry?.size ?? manifest.stateBytes,
      sha256: stateEntry?.sha256 ?? manifest.stateSha256,
    }, 'state.json')
    let state
    try {
      state = JSON.parse(stateBuffer.toString('utf8'))
    } catch {
      throw new Error('state.json повреждён: не удалось разобрать JSON')
    }
    if (!state || typeof state !== 'object' || Array.isArray(state)) {
      throw new Error('state.json повреждён: ожидается JSON-объект')
    }
    const backupFiles = loadBackupFiles()
    assertReferencedFilesPresent(state, backupFiles, 'Бэкап Postgres')
    if (dryRun) {
      printDryRunSummary('postgres', { stateBytes: stateBuffer.length, files: backupFiles })
      return
    }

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
    return
  }

  if (manifest.source === 'local') {
    const dataDir = process.env.JEWELCAST_DATA_DIR
      ? path.resolve(process.env.JEWELCAST_DATA_DIR)
      : path.join(ROOT, 'server', 'data')
    const dbEntry = manifest.db && typeof manifest.db === 'object' ? manifest.db : null
    const dbPath = resolveInside(backupDir, dbEntry?.file || 'db.json', 'путь db.json')
    const dbBuffer = readVerifiedFile(dbPath, {
      size: dbEntry?.size ?? manifest.dbBytes,
      sha256: dbEntry?.sha256 ?? manifest.dbSha256,
    }, 'db.json')
    let dbObject
    try {
      dbObject = JSON.parse(dbBuffer.toString('utf8'))
    } catch {
      throw new Error('db.json повреждён: не удалось разобрать JSON')
    }
    if (!dbObject || typeof dbObject !== 'object' || Array.isArray(dbObject)) {
      throw new Error('db.json повреждён: ожидается JSON-объект')
    }
    const backupFiles = loadBackupFiles()
    assertReferencedFilesPresent(dbObject, backupFiles, 'Локальный бэкап')
    if (dryRun) {
      printDryRunSummary('local', { stateBytes: dbBuffer.length, files: backupFiles })
      return
    }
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
    return
  }

  console.error(`Неизвестный тип бэкапа: ${manifest.source}`)
  process.exit(1)
}

main().catch((error) => {
  console.error(error?.message || 'Ошибка восстановления')
  process.exit(1)
})
