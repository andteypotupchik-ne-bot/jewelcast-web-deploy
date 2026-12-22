import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import pg from 'pg'
import {
  S3Client,
  ListObjectsV2Command,
  DeleteObjectCommand,
} from '@aws-sdk/client-s3'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DATA_DIR = process.env.JEWELCAST_DATA_DIR
  ? path.resolve(process.env.JEWELCAST_DATA_DIR)
  : path.join(ROOT, 'server', 'data')

const args = process.argv.slice(2)
let deleteMode = false
let argError = ''
for (const arg of args) {
  if (arg === '--delete') {
    deleteMode = true
    continue
  }
  if (arg === '--dry-run') continue
  argError = `Неизвестный параметр: ${arg}`
  break
}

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

function normalizePrefix(value, fallback = '') {
  const stripped = String(value ?? '').trim().replace(/^\/+/, '').replace(/\/+$/, '')
  if (!stripped) return fallback
  return `${stripped}/`
}

function readAppS3Config() {
  const bucket = envValue('S3_BUCKET')
  const accessKeyId = envValue('S3_ACCESS_KEY_ID')
  const secretAccessKey = envValue('S3_SECRET_ACCESS_KEY')
  const endpoint = envValue('S3_ENDPOINT')
  const region = envValue('S3_REGION') || (endpoint ? 'auto' : 'us-east-1')
  const forcePathStyle = parseBoolean(envValue('S3_FORCE_PATH_STYLE'), Boolean(endpoint))
  const rawPrefix = envValue('S3_KEY_PREFIX') || 'uploads/'
  const keyPrefix = `${rawPrefix.replace(/^\/+/, '').replace(/\/+$/, '')}/`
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

function formatBytes(bytes) {
  const value = Math.max(0, Number(bytes) || 0)
  if (value < 1024) return `${value} Б`
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} КБ`
  if (value < 1024 * 1024 * 1024) return `${(value / (1024 * 1024)).toFixed(1)} МБ`
  return `${(value / (1024 * 1024 * 1024)).toFixed(2)} ГБ`
}

async function loadState() {
  const connectionString = envValue('DATABASE_URL')
  if (connectionString) {
    const useSsl = process.env.DATABASE_SSL !== 'false'
    const rejectUnauthorized = process.env.DATABASE_SSL_REJECT_UNAUTHORIZED !== 'false'
    const pool = new pg.Pool({
      connectionString,
      ssl: useSsl ? { rejectUnauthorized } : undefined,
      connectionTimeoutMillis: 15_000,
      statement_timeout: 60_000,
      application_name: 'jewelcast-storage-cleanup',
    })
    try {
      const result = await pool.query("select data from jewelcast_state where id = 'main'")
      if (!result.rows[0]) throw new Error('В Postgres нет состояния jewelcast_state (id=main)')
      return { state: result.rows[0].data, source: 'postgres' }
    } finally {
      await pool.end()
    }
  }
  const dbFile = path.join(DATA_DIR, 'db.json')
  if (!fs.existsSync(dbFile)) throw new Error(`Локальная база не найдена: ${dbFile}`)
  try {
    return { state: JSON.parse(fs.readFileSync(dbFile, 'utf8')), source: 'local' }
  } catch {
    throw new Error('Локальная база повреждена: не удалось разобрать db.json')
  }
}

function collectReferencedNames(state) {
  const referenced = new Set()
  const add = (value) => {
    if (typeof value !== 'string') return
    const name = value.trim()
    if (name) referenced.add(name)
  }
  const retentionRaw = Number(envValue('DELETED_MODEL_RETENTION_DAYS') || 30)
  const retentionDays = Number.isFinite(retentionRaw) && retentionRaw >= 1 ? retentionRaw : 30
  const retentionMs = retentionDays * 24 * 60 * 60 * 1000
  for (const model of Array.isArray(state?.models) ? state.models : []) {
    if (!model) continue
    if (model.deletedAt) {
      // Файлы мягко удалённой модели нужны для восстановления из корзины до истечения срока.
      const deletedMs = new Date(model.deletedAt).getTime()
      if (!Number.isFinite(deletedMs) || Date.now() - deletedMs > retentionMs) continue
    }
    add(model.storedName)
    for (const part of Array.isArray(model.parts) ? model.parts : []) add(part?.storedName)
    add(model.stones?.storedName)
    for (const frame of Array.isArray(model.viewFrames?.files) ? model.viewFrames.files : []) add(frame?.storedName)
  }
  for (const user of Array.isArray(state?.users) ? state.users : []) {
    for (const work of Array.isArray(user?.portfolioWorks) ? user.portfolioWorks : []) add(work?.storedName)
  }
  if (state?.pendingUploads && typeof state.pendingUploads === 'object' && !Array.isArray(state.pendingUploads)) {
    for (const key of Object.keys(state.pendingUploads)) add(key)
  }
  return referenced
}

function scanLocalUploads(referenced) {
  const uploadsDir = path.join(DATA_DIR, 'uploads')
  const items = []
  if (!fs.existsSync(uploadsDir)) return { uploadsDir, exists: false, items }
  const base = path.resolve(uploadsDir)
  for (const entry of fs.readdirSync(uploadsDir, { withFileTypes: true })) {
    if (!entry.isFile()) continue
    const name = entry.name
    if (!name || name === '.' || name === '..' || path.basename(name) !== name) continue
    const full = path.resolve(base, name)
    if (!full.startsWith(`${base}${path.sep}`)) continue
    if (referenced.has(name)) continue
    try {
      const stat = fs.lstatSync(full)
      if (!stat.isFile()) continue
      items.push({ name, path: full, size: stat.size })
    } catch {
      // файл мог исчезнуть во время сканирования
    }
  }
  return { uploadsDir, exists: true, items }
}

async function scanS3Uploads(referenced, config, backupPrefix) {
  if (!config.configured) return { configured: false, items: [] }
  const client = createS3Client(config)
  const items = []
  try {
    let continuationToken
    do {
      const listed = await client.send(new ListObjectsV2Command({
        Bucket: config.bucket,
        Prefix: config.keyPrefix,
        ContinuationToken: continuationToken,
      }))
      for (const item of listed.Contents || []) {
        const key = String(item.Key || '')
        if (!key || key.endsWith('/')) continue
        if (!key.startsWith(config.keyPrefix)) continue
        // Никогда не трогаем префикс бэкапов, даже если S3_KEY_PREFIX очень широкий.
        if (key === backupPrefix.slice(0, -1) || key.startsWith(backupPrefix) || key.startsWith(`/${backupPrefix}`)) continue
        const relative = key.slice(config.keyPrefix.length)
        if (!relative) continue
        if (referenced.has(relative)) continue
        items.push({
          key,
          name: relative,
          size: Math.max(0, Number(item.Size) || 0),
          lastModified: item.LastModified ? new Date(item.LastModified).toISOString() : null,
        })
      }
      continuationToken = listed.IsTruncated ? listed.NextContinuationToken : undefined
    } while (continuationToken)
  } catch (error) {
    client.destroy()
    throw error
  }
  return { configured: true, client, items }
}

async function main() {
  if (argError) throw new Error(argError)
  const backupPrefix = normalizePrefix(envValue('BACKUP_S3_PREFIX') || 'backups/', 'backups/')
  const { state, source } = await loadState()
  const referenced = collectReferencedNames(state)
  const local = scanLocalUploads(referenced)
  const s3Config = readAppS3Config()
  const s3 = await scanS3Uploads(referenced, s3Config, backupPrefix)

  const localBytes = local.items.reduce((sum, item) => sum + item.size, 0)
  const s3Bytes = s3.items.reduce((sum, item) => sum + item.size, 0)

  console.log(`Режим: ${deleteMode ? 'УДАЛЕНИЕ (--delete)' : 'dry-run (--delete не указан)'}`)
  console.log(`Состояние: ${source}; ссылок на файлы: ${referenced.size}`)
  console.log(`Локальные uploads (${local.uploadsDir}): неиспользуемых файлов ${local.items.length} (${formatBytes(localBytes)})`)
  for (const item of local.items) console.log(`  - ${item.name} (${formatBytes(item.size)})`)
  if (s3.configured) {
    console.log(`S3 s3://${s3Config.bucket}/${s3Config.keyPrefix}: неиспользуемых объектов ${s3.items.length} (${formatBytes(s3Bytes)})`)
    for (const item of s3.items) console.log(`  - ${item.key} (${formatBytes(item.size)})`)
  } else {
    console.log('S3 не настроен (S3_BUCKET/S3_ACCESS_KEY_ID/S3_SECRET_ACCESS_KEY) — проверялись только локальные uploads.')
  }

  let deletedLocal = 0
  let deletedLocalBytes = 0
  let deletedS3 = 0
  let deletedS3Bytes = 0
  let failed = 0
  if (!deleteMode) {
    s3.client?.destroy()
    console.log('[dry-run] Ничего не удалено. Для удаления запустите скрипт с флагом --delete.')
    return
  }

  const uploadsBase = path.resolve(local.uploadsDir)
  for (const item of local.items) {
    try {
      if (referenced.has(item.name) || path.basename(item.name) !== item.name) continue
      const target = path.resolve(uploadsBase, item.name)
      if (!target.startsWith(`${uploadsBase}${path.sep}`) || !fs.existsSync(target) || !fs.lstatSync(target).isFile()) continue
      fs.rmSync(target, { force: true })
      deletedLocal += 1
      deletedLocalBytes += item.size
    } catch (error) {
      failed += 1
      console.error(`Не удалось удалить локальный файл ${item.name}: ${error?.message || 'ошибка'}`)
    }
  }
  if (s3.configured && s3.client) {
    for (const item of s3.items) {
      try {
        if (referenced.has(item.name)) continue
        if (!item.key.startsWith(s3Config.keyPrefix)) continue
        if (item.key === backupPrefix.slice(0, -1) || item.key.startsWith(backupPrefix) || item.key.startsWith(`/${backupPrefix}`)) continue
        await s3.client.send(new DeleteObjectCommand({ Bucket: s3Config.bucket, Key: item.key }))
        deletedS3 += 1
        deletedS3Bytes += item.size
      } catch (error) {
        failed += 1
        console.error(`Не удалось удалить объект S3 ${item.key}: ${error?.message || 'ошибка'}`)
      }
    }
  }
  s3.client?.destroy()

  console.log(`Удалено локально: ${deletedLocal} файлов (${formatBytes(deletedLocalBytes)})`)
  if (s3.configured) console.log(`Удалено в S3: ${deletedS3} объектов (${formatBytes(deletedS3Bytes)})`)
  if (failed > 0) {
    console.error(`Ошибок удаления: ${failed}`)
    process.exitCode = 1
  }
}

main().catch((error) => {
  console.error(`Ошибка: ${error?.message || 'не удалось выполнить очистку хранилища'}`)
  process.exitCode = 1
})
