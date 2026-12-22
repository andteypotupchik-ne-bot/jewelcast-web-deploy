import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import pg from 'pg'
import {
  S3Client,
  PutObjectCommand,
  ListObjectsV2Command,
  GetObjectCommand,
} from '@aws-sdk/client-s3'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
function argValue(name) {
  const prefix = `${name}=`
  const inline = args.find((arg) => arg.startsWith(prefix))
  if (inline) return inline.slice(prefix.length)
  const idx = args.indexOf(name)
  return idx >= 0 ? args[idx + 1] : null
}

const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+$/, '').replace('T', '-')
const outDir = path.resolve(argValue('--out') || path.join(ROOT, 'backups', `jewelcast-${stamp}`))
const connectionString = process.env.DATABASE_URL || ''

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

function normalizeBackupPrefix(value) {
  const raw = String(value ?? '').trim() || 'backups/'
  const stripped = raw.replace(/^\/+/, '').replace(/\/+$/, '')
  return stripped ? `${stripped}/` : 'backups/'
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

async function listS3Objects(client, config) {
  const objects = []
  const seen = new Set()
  let continuationToken
  do {
    const listed = await client.send(new ListObjectsV2Command({
      Bucket: config.bucket,
      Prefix: config.keyPrefix,
      ContinuationToken: continuationToken,
    }))
    for (const item of listed.Contents || []) {
      const key = String(item.Key || '')
      if (!key || key.endsWith('/') || !key.startsWith(config.keyPrefix)) continue
      let relative
      try {
        relative = normalizeRelativePath(key.slice(config.keyPrefix.length), `ключ S3 ${key}`)
      } catch (error) {
        console.warn(`Пропущен объект S3: ${error.message}`)
        continue
      }
      if (seen.has(relative)) continue
      seen.add(relative)
      objects.push({
        key,
        relative,
        lastModified: item.LastModified ? new Date(item.LastModified).toISOString() : null,
      })
    }
    continuationToken = listed.IsTruncated ? listed.NextContinuationToken : undefined
  } while (continuationToken)
  return objects
}

function collectStoredNames(value, out = new Set(), depth = 0) {
  if (!value || typeof value !== 'object' || depth > 20) return out
  if (Array.isArray(value)) {
    for (const item of value) collectStoredNames(item, out, depth + 1)
    return out
  }
  // Мягко удалённые модели остаются в состоянии для аналитики, но их файлы
  // уже удалены из хранилища — ссылки на них не считаем обязательными.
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

function assertStateFilesPresent(state, files, label) {
  let stateObject = state
  if (typeof stateObject === 'string') {
    try {
      stateObject = JSON.parse(stateObject)
    } catch {
      throw new Error(`${label}: не удалось разобрать состояние для проверки файлов`)
    }
  }
  const available = new Set(files.map((file) => file.name))
  const missing = [...collectStoredNames(stateObject)].filter((name) => !available.has(name))
  if (missing.length > 0) {
    const sample = missing.slice(0, 5).join(', ')
    throw new Error(`${label}: в состоянии есть ссылки на отсутствующие файлы (${missing.length}): ${sample}`)
  }
}

async function downloadS3Object(client, config, object, filesDir) {
  const response = await client.send(new GetObjectCommand({ Bucket: config.bucket, Key: object.key }))
  if (!response.Body) return null
  const buffer = Buffer.from(await response.Body.transformToByteArray())
  const target = resolveInside(filesDir, object.relative, 'путь объекта S3')
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, buffer)
  return {
    name: object.relative,
    path: `files/${object.relative}`,
    storage: 's3',
    size: buffer.length,
    sha256: sha256(buffer),
    updatedAt: object.lastModified,
  }
}

function expectedSizeValue(value) {
  if (value === null || value === undefined || value === '') return null
  const number = Number(value)
  return Number.isFinite(number) && number >= 0 ? Math.floor(number) : null
}

function isSha256Hex(value) {
  return /^[a-f0-9]{64}$/i.test(String(value ?? '').trim())
}

function readBackupFileChecked(filePath, expectedSize, expectedSha, label) {
  if (!fs.existsSync(filePath)) throw new Error(`В бэкапе нет ${label}: ${filePath}`)
  if (!fs.statSync(filePath).isFile()) throw new Error(`${label} не является файлом`)
  const buffer = fs.readFileSync(filePath)
  if (buffer.length !== expectedSize) {
    throw new Error(`Размер ${label} не совпадает с manifest.json: ожидалось ${expectedSize}, получено ${buffer.length}`)
  }
  if (sha256(buffer) !== expectedSha) {
    throw new Error(`SHA-256 ${label} не совпадает с manifest.json`)
  }
  return buffer
}

function manifestFilePathForVerify(dir, entry, source) {
  if (entry && typeof entry.path === 'string' && entry.path) {
    return resolveInside(dir, entry.path, 'путь файла из manifest.json')
  }
  const storage = entry?.storage || (source === 'local' ? 'local' : 'postgres')
  const normalizedName = normalizeRelativePath(entry?.name, 'имя файла в manifest.json')
  if (storage === 's3') return resolveInside(dir, `files/${normalizedName}`, 'путь файла из manifest.json')
  if (storage === 'local') {
    return resolveInside(dir, `uploads/${path.basename(normalizedName)}`, 'путь файла из manifest.json')
  }
  return resolveInside(dir, `files/${path.basename(normalizedName)}`, 'путь файла из manifest.json')
}

function verifyBackupDirectory(dir) {
  const manifestPath = path.join(dir, 'manifest.json')
  if (!fs.existsSync(manifestPath)) throw new Error('В бэкапе нет manifest.json')
  let manifest
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
  } catch {
    throw new Error('manifest.json повреждён: не удалось разобрать JSON')
  }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    throw new Error('manifest.json имеет неверный формат')
  }
  if (manifest.format !== 2) {
    throw new Error(`Неподдерживаемый формат manifest.json: ${String(manifest.format)} (ожидается 2)`)
  }
  const source = manifest.source
  if (source !== 'postgres' && source !== 'local') {
    throw new Error(`Неизвестный тип бэкапа в manifest.json: ${String(source)}`)
  }
  const mainLabel = source === 'postgres' ? 'state.json' : 'db.json'
  const mainEntry = source === 'postgres' ? manifest.state : manifest.db
  if (!mainEntry || typeof mainEntry !== 'object' || Array.isArray(mainEntry)) {
    throw new Error(`В manifest.json нет записи ${mainLabel}`)
  }
  const topSize = source === 'postgres' ? manifest.stateBytes : manifest.dbBytes
  const topSha = source === 'postgres' ? manifest.stateSha256 : manifest.dbSha256
  const mainSize = expectedSizeValue(mainEntry.size ?? topSize)
  const mainSha = String(mainEntry.sha256 ?? topSha ?? '').trim().toLowerCase()
  if (mainSize === null) throw new Error(`В manifest.json не указан размер ${mainLabel}`)
  if (!isSha256Hex(mainSha)) throw new Error(`В manifest.json не указан SHA-256 ${mainLabel}`)
  if (topSize !== undefined && expectedSizeValue(topSize) !== mainSize) {
    throw new Error(`Размер ${mainLabel} в manifest.json противоречит верхнеуровневому полю`)
  }
  if (topSha !== undefined && String(topSha).trim().toLowerCase() !== mainSha) {
    throw new Error(`SHA-256 ${mainLabel} в manifest.json противоречит верхнеуровневому полю`)
  }
  const mainPath = resolveInside(dir, mainEntry.file || mainLabel, `путь ${mainLabel}`)
  const mainBuffer = readBackupFileChecked(mainPath, mainSize, mainSha, mainLabel)
  let stateObject
  try {
    stateObject = JSON.parse(mainBuffer.toString('utf8'))
  } catch {
    throw new Error(`${mainLabel}: не удалось разобрать JSON`)
  }
  if (!stateObject || typeof stateObject !== 'object' || Array.isArray(stateObject)) {
    throw new Error(`${mainLabel}: ожидается JSON-объект`)
  }
  if (!manifestFilesValid(manifest)) throw new Error('manifest.json: поле files должно быть массивом')
  if (manifest.fileCount !== undefined && Number(manifest.fileCount) !== manifest.files.length) {
    throw new Error(`fileCount в manifest.json (${manifest.fileCount}) не совпадает с числом файлов (${manifest.files.length})`)
  }
  const seenNames = new Set()
  const verifiedFiles = []
  for (const entry of manifest.files) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error('Некорректная запись files в manifest.json')
    }
    const storage = entry.storage || (source === 'local' ? 'local' : 'postgres')
    if (!['postgres', 's3', 'local'].includes(storage)) {
      throw new Error(`Неизвестное хранилище файла в manifest.json: ${String(storage)}`)
    }
    const name = normalizeRelativePath(entry.name, 'имя файла в manifest.json')
    if (seenNames.has(name)) throw new Error(`Дубликат файла в manifest.json: ${name}`)
    seenNames.add(name)
    const size = expectedSizeValue(entry.size)
    const digest = String(entry.sha256 ?? '').trim().toLowerCase()
    if (size === null) throw new Error(`В manifest.json не указан размер файла ${name}`)
    if (!isSha256Hex(digest)) throw new Error(`В manifest.json не указан SHA-256 файла ${name}`)
    const filePath = manifestFilePathForVerify(dir, entry, source)
    readBackupFileChecked(filePath, size, digest, `файл ${name}`)
    verifiedFiles.push({ name, storage })
  }
  const available = new Set(verifiedFiles.map((file) => file.name))
  const missing = [...collectStoredNames(stateObject)].filter((name) => !available.has(name))
  if (missing.length > 0) {
    throw new Error(`В состоянии есть ссылки на отсутствующие файлы (${missing.length}): ${missing.slice(0, 5).join(', ')}`)
  }
  return { source, files: verifiedFiles.length, stateBytes: mainBuffer.length }
}

function manifestFilesValid(manifest) {
  return Array.isArray(manifest.files)
}

fs.mkdirSync(outDir, { recursive: true })
const s3Config = readS3Config()

if (connectionString) {
  const useSsl = process.env.DATABASE_SSL !== 'false'
  const rejectUnauthorized = process.env.DATABASE_SSL_REJECT_UNAUTHORIZED !== 'false'
  const pool = new pg.Pool({
    connectionString,
    ssl: useSsl ? { rejectUnauthorized } : undefined,
    connectionTimeoutMillis: 15_000,
    statement_timeout: 60_000,
    application_name: 'jewelcast-backup',
  })
  let sourceClient = null
  let txClient = null
  try {
    // Снимаем состояние и таблицу файлов в одном согласованном снимке Postgres.
    txClient = await pool.connect()
    await txClient.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
    const stateResult = await txClient.query("select data, updated_at from jewelcast_state where id = 'main'")
    const filesResult = await txClient.query('select name, data, updated_at from jewelcast_files order by name')
    await txClient.query('COMMIT')
    txClient.release()
    txClient = null
    const stateRow = stateResult.rows[0]
    if (!stateRow) throw new Error('В Postgres нет состояния jewelcast_state (id=main)')
    const stateBuffer = Buffer.from(JSON.stringify(stateRow.data, null, 2))
    fs.writeFileSync(path.join(outDir, 'state.json'), stateBuffer)

    const filesDir = path.join(outDir, 'files')
    fs.mkdirSync(filesDir, { recursive: true })

    let s3Objects = []
    if (s3Config.configured) {
      sourceClient = createS3Client(s3Config)
      s3Objects = await listS3Objects(sourceClient, s3Config)
    }
    const s3Names = new Set(s3Objects.map((object) => object.relative))
    const files = []
    const savedNames = new Set()

    for (const row of filesResult.rows) {
      const safeName = path.basename(String(row.name || ''))
      if (!safeName || safeName === '.' || safeName === '..') continue
      // Не дублируем объект, если его актуальная копия уже лежит в S3.
      if (s3Names.has(safeName) || savedNames.has(safeName)) continue
      let target
      try {
        target = resolveInside(filesDir, safeName, 'имя файла')
      } catch {
        continue
      }
      const buffer = Buffer.isBuffer(row.data) ? row.data : Buffer.from(row.data)
      fs.writeFileSync(target, buffer)
      savedNames.add(safeName)
      files.push({
        name: safeName,
        path: `files/${safeName}`,
        storage: 'postgres',
        size: buffer.length,
        sha256: sha256(buffer),
        updatedAt: row.updated_at,
      })
    }

    if (sourceClient) {
      for (const object of s3Objects) {
        const entry = await downloadS3Object(sourceClient, s3Config, object, filesDir)
        if (entry) files.push(entry)
      }
    }

    assertStateFilesPresent(stateRow.data, files, 'Бэкап Postgres')
    const stateSha256 = sha256(stateBuffer)
    fs.writeFileSync(
      path.join(outDir, 'manifest.json'),
      JSON.stringify({
        format: 2,
        createdAt: new Date().toISOString(),
        source: 'postgres',
        stateUpdatedAt: stateRow.updated_at,
        stateBytes: stateBuffer.length,
        stateSha256,
        state: { file: 'state.json', size: stateBuffer.length, sha256: stateSha256 },
        files,
        ...(s3Config.configured ? { s3KeyPrefix: s3Config.keyPrefix } : {}),
      }, null, 2),
    )
    const fromS3 = files.filter((file) => file.storage === 's3').length
    console.log(`Бэкап Postgres сохранён: ${outDir}`)
    console.log(`Файлов: ${files.length} (из S3: ${fromS3}), размер состояния: ${stateBuffer.length} байт`)
  } finally {
    if (txClient) {
      try {
        await txClient.query('ROLLBACK')
      } catch {
        // транзакция уже завершена
      }
      txClient.release()
    }
    sourceClient?.destroy()
    await pool.end()
  }
} else {
  const dataDir = process.env.JEWELCAST_DATA_DIR
    ? path.resolve(process.env.JEWELCAST_DATA_DIR)
    : path.join(ROOT, 'server', 'data')
  const dbFile = path.join(dataDir, 'db.json')
  if (!fs.existsSync(dbFile)) throw new Error(`Локальная база не найдена: ${dbFile}`)
  const dbBuffer = fs.readFileSync(dbFile)
  fs.writeFileSync(path.join(outDir, 'db.json'), dbBuffer)
  const uploadsSource = path.join(dataDir, 'uploads')
  const uploadsTarget = path.join(outDir, 'uploads')
  const files = []
  const localNames = new Set()
  if (fs.existsSync(uploadsSource)) {
    fs.mkdirSync(uploadsTarget, { recursive: true })
    for (const entry of fs.readdirSync(uploadsSource, { withFileTypes: true })) {
      if (!entry.isFile()) continue
      let relative
      try {
        relative = normalizeRelativePath(entry.name, 'имя файла')
      } catch {
        continue
      }
      const source = resolveInside(uploadsSource, relative, 'имя файла')
      const buffer = fs.readFileSync(source)
      const target = resolveInside(uploadsTarget, relative, 'имя файла')
      fs.writeFileSync(target, buffer)
      localNames.add(relative)
      files.push({
        name: relative,
        path: `uploads/${relative}`,
        storage: 'local',
        size: buffer.length,
        sha256: sha256(buffer),
      })
    }
  }
  let fromS3 = 0
  if (s3Config.configured) {
    const client = createS3Client(s3Config)
    const filesDir = path.join(outDir, 'files')
    fs.mkdirSync(filesDir, { recursive: true })
    try {
      const s3Objects = await listS3Objects(client, s3Config)
      for (const object of s3Objects) {
        // Уже сохранённая локальная копия с тем же именем не дублируется.
        if (localNames.has(object.relative)) continue
        const entry = await downloadS3Object(client, s3Config, object, filesDir)
        if (!entry) continue
        files.push(entry)
        fromS3 += 1
      }
    } finally {
      client.destroy()
    }
  }
  let dbObject
  try {
    dbObject = JSON.parse(dbBuffer.toString('utf8'))
  } catch {
    throw new Error('Локальная база повреждена: не удалось разобрать db.json')
  }
  assertStateFilesPresent(dbObject, files, 'Локальный бэкап')
  const dbSha256 = sha256(dbBuffer)
  fs.writeFileSync(
    path.join(outDir, 'manifest.json'),
    JSON.stringify({
      format: 2,
      createdAt: new Date().toISOString(),
      source: 'local',
      dbBytes: dbBuffer.length,
      dbSha256,
      db: { file: 'db.json', size: dbBuffer.length, sha256: dbSha256 },
      fileCount: files.length,
      files,
      ...(s3Config.configured ? { s3KeyPrefix: s3Config.keyPrefix } : {}),
    }, null, 2),
  )
  console.log(`Локальный бэкап сохранён: ${outDir}`)
  console.log(`Файлов: ${files.length}${fromS3 ? ` (из S3: ${fromS3})` : ''}`)
}

const verifiedBackup = verifyBackupDirectory(outDir)
console.log(`Проверка бэкапа пройдена: ${verifiedBackup.source}, файлов: ${verifiedBackup.files}, состояние: ${verifiedBackup.stateBytes} байт`)

async function uploadBackupToS3(dir) {
  const config = readS3Config({ backup: true })
  if (!config.configured) {
    throw new Error('Для --s3 задайте BACKUP_S3_BUCKET, BACKUP_S3_ACCESS_KEY_ID и BACKUP_S3_SECRET_ACCESS_KEY (или S3_BUCKET, S3_ACCESS_KEY_ID и S3_SECRET_ACCESS_KEY)')
  }
  const prefix = normalizeBackupPrefix(process.env.BACKUP_S3_PREFIX || 'backups/')
  // Уникальный префикс на каждый запуск: backups/<timestamp с миллисекундами>/
  const runStamp = new Date().toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.(\d{3})Z$/, '$1')
    .replace('T', '-')
  const runPrefix = `${prefix}${runStamp}/`
  const client = createS3Client(config)
  let uploaded = 0
  async function walk(currentDir, relative = '') {
    for (const entry of fs.readdirSync(currentDir, { withFileTypes: true })) {
      const fullPath = path.join(currentDir, entry.name)
      const relPath = relative ? `${relative}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        await walk(fullPath, relPath)
        continue
      }
      await client.send(new PutObjectCommand({
        Bucket: config.bucket,
        Key: `${runPrefix}${relPath}`,
        Body: fs.readFileSync(fullPath),
        ContentType: entry.name.endsWith('.json') ? 'application/json' : 'application/octet-stream',
      }))
      uploaded += 1
    }
  }
  try {
    await walk(dir)
    console.log(`Бэкап загружен в S3: s3://${config.bucket}/${runPrefix} (${uploaded} файлов)`)
    return runPrefix
  } finally {
    client.destroy()
  }
}

if (args.includes('--s3')) {
  try {
    await uploadBackupToS3(outDir)
  } catch (error) {
    console.error(`Не удалось загрузить бэкап в S3: ${error?.message || 'неизвестная ошибка'}`)
    process.exit(1)
  }
}
