import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  S3Client,
  ListObjectsV2Command,
  GetObjectCommand,
} from '@aws-sdk/client-s3'

const args = process.argv.slice(2)
const jsonOutput = args.includes('--json')
let s3Requested = false
let s3ArgValue = ''
let positional = ''
let argError = ''
for (let index = 0; index < args.length; index++) {
  const arg = args[index]
  if (arg === '--json') continue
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
  if (arg.startsWith('--')) {
    argError = `Неизвестный параметр: ${arg}`
    break
  }
  if (!positional) positional = arg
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

function readBackupS3Config() {
  const pick = (backupName, plainName) => envValue(backupName) || envValue(plainName)
  const bucket = pick('BACKUP_S3_BUCKET', 'S3_BUCKET')
  const accessKeyId = pick('BACKUP_S3_ACCESS_KEY_ID', 'S3_ACCESS_KEY_ID')
  const secretAccessKey = pick('BACKUP_S3_SECRET_ACCESS_KEY', 'S3_SECRET_ACCESS_KEY')
  const endpoint = pick('BACKUP_S3_ENDPOINT', 'S3_ENDPOINT')
  const region = pick('BACKUP_S3_REGION', 'S3_REGION') || (endpoint ? 'auto' : 'us-east-1')
  const forceRaw = envValue('BACKUP_S3_FORCE_PATH_STYLE') || envValue('S3_FORCE_PATH_STYLE')
  const forcePathStyle = parseBoolean(forceRaw, Boolean(endpoint))
  return {
    bucket,
    accessKeyId,
    secretAccessKey,
    endpoint,
    region,
    forcePathStyle,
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

function normalizeS3Prefix(value) {
  const trimmed = String(value || '').trim().replace(/^\/+/, '').replace(/\/+$/, '')
  return trimmed ? `${trimmed}/` : ''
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

function readFileChecked(filePath, expectedBytes, expectedSha, label) {
  if (!fs.existsSync(filePath)) throw new Error(`В бэкапе нет ${label}`)
  if (!fs.statSync(filePath).isFile()) throw new Error(`${label} не является файлом`)
  const buffer = fs.readFileSync(filePath)
  if (buffer.length !== expectedBytes) {
    throw new Error(`Размер ${label} не совпадает с manifest.json: ожидалось ${expectedBytes}, получено ${buffer.length}`)
  }
  if (sha256(buffer) !== expectedSha) {
    throw new Error(`SHA-256 ${label} не совпадает с manifest.json`)
  }
  return buffer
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

async function downloadBackupFromS3(prefix) {
  const config = readBackupS3Config()
  if (!config.configured) {
    throw new Error('Для --from-s3 задайте BACKUP_S3_BUCKET, BACKUP_S3_ACCESS_KEY_ID и BACKUP_S3_SECRET_ACCESS_KEY (или S3_BUCKET, S3_ACCESS_KEY_ID и S3_SECRET_ACCESS_KEY)')
  }
  const client = createS3Client(config)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jewelcast-verify-'))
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
    return dir
  } catch (error) {
    fs.rmSync(dir, { recursive: true, force: true })
    throw error
  } finally {
    client.destroy()
  }
}

function manifestFilePathForVerify(dir, entry, source) {
  if (entry && typeof entry.path === 'string' && entry.path) {
    return resolveInside(dir, entry.path, 'путь файла из manifest.json')
  }
  const storage = entry?.storage || (source === 'local' ? 'local' : 'postgres')
  const normalizedName = normalizeRelativePath(entry?.name, 'имя файла в manifest.json')
  if (storage === 's3') return resolveInside(dir, `files/${normalizedName}`, 'путь файла из manifest.json')
  if (storage === 'local') return resolveInside(dir, `uploads/${path.basename(normalizedName)}`, 'путь файла из manifest.json')
  return resolveInside(dir, `files/${path.basename(normalizedName)}`, 'путь файла из manifest.json')
}

function verifyBackupDirectory(dir) {
  if (!dir || !fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
    throw new Error(`Каталог бэкапа не найден: ${dir || '(не указан)'}`)
  }
  const manifestPath = path.join(dir, 'manifest.json')
  if (!fs.existsSync(manifestPath)) throw new Error('В каталоге бэкапа нет manifest.json')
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
  const isPg = source === 'postgres'
  const mainLabel = isPg ? 'state.json' : 'db.json'
  const mainEntry = isPg ? manifest.state : manifest.db
  if (!mainEntry || typeof mainEntry !== 'object' || Array.isArray(mainEntry)) {
    throw new Error(`В manifest.json нет записи ${mainLabel}`)
  }
  const topSize = isPg ? manifest.stateBytes : manifest.dbBytes
  const topSha = isPg ? manifest.stateSha256 : manifest.dbSha256
  const mainSize = expectedSize(mainEntry.size ?? topSize)
  const mainSha = String(mainEntry.sha256 ?? topSha ?? '').trim().toLowerCase()
  if (mainSize === null) throw new Error(`В manifest.json не указан размер ${mainLabel}`)
  if (!isSha256Hex(mainSha)) throw new Error(`В manifest.json не указан SHA-256 ${mainLabel}`)
  if (topSize !== undefined && expectedSize(topSize) !== mainSize) {
    throw new Error(`Размер ${mainLabel} в manifest.json противоречит верхнеуровневому полю`)
  }
  if (topSha !== undefined && String(topSha).trim().toLowerCase() !== mainSha) {
    throw new Error(`SHA-256 ${mainLabel} в manifest.json противоречит верхнеуровневому полю`)
  }
  const mainPath = resolveInside(dir, mainEntry.file || mainLabel, `путь ${mainLabel}`)
  const mainBuffer = readFileChecked(mainPath, mainSize, mainSha, mainLabel)
  let stateObject
  try {
    stateObject = JSON.parse(mainBuffer.toString('utf8'))
  } catch {
    throw new Error(`${mainLabel}: не удалось разобрать JSON`)
  }
  if (!stateObject || typeof stateObject !== 'object' || Array.isArray(stateObject)) {
    throw new Error(`${mainLabel}: ожидается JSON-объект`)
  }
  if (!Array.isArray(manifest.files)) throw new Error('manifest.json: поле files должно быть массивом')
  if (manifest.fileCount !== undefined && Number(manifest.fileCount) !== manifest.files.length) {
    throw new Error(`fileCount в manifest.json (${manifest.fileCount}) не совпадает с числом файлов (${manifest.files.length})`)
  }
  const seenNames = new Set()
  const verifiedFiles = []
  let totalFileBytes = 0
  for (const entry of manifest.files) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error('Некорректная запись files в manifest.json')
    }
    const storage = entry.storage || (source === 'local' ? 'local' : 'postgres')
    if (!['postgres', 's3', 'local'].includes(storage)) {
      throw new Error(`Неизвестное хранилище файла в manifest.json: ${String(storage)}`)
    }
    if (source === 'local' && storage === 'postgres') {
      throw new Error(`Недопустимое хранилище файла для локального бэкапа: ${storage}`)
    }
    if (source === 'postgres' && storage === 'local') {
      throw new Error(`Недопустимое хранилище файла для бэкапа Postgres: ${storage}`)
    }
    const name = normalizeRelativePath(entry.name, 'имя файла в manifest.json')
    if (seenNames.has(name)) throw new Error(`Дубликат файла в manifest.json: ${name}`)
    seenNames.add(name)
    const size = expectedSize(entry.size)
    const digest = String(entry.sha256 ?? '').trim().toLowerCase()
    if (size === null) throw new Error(`В manifest.json не указан размер файла ${name}`)
    if (!isSha256Hex(digest)) throw new Error(`В manifest.json не указан SHA-256 файла ${name}`)
    const filePath = manifestFilePathForVerify(dir, entry, source)
    readFileChecked(filePath, size, digest, `файл ${name}`)
    totalFileBytes += size
    verifiedFiles.push({ name, storage })
  }
  const available = new Set(verifiedFiles.map((file) => file.name))
  const missing = [...collectStoredNames(stateObject)].filter((name) => !available.has(name))
  if (missing.length > 0) {
    throw new Error(`В состоянии есть ссылки на отсутствующие файлы (${missing.length}): ${missing.slice(0, 5).join(', ')}`)
  }
  return {
    ok: true,
    source,
    files: verifiedFiles.length,
    s3Files: verifiedFiles.filter((file) => file.storage === 's3').length,
    stateBytes: mainBuffer.length,
    totalFileBytes,
  }
}

async function main() {
  let tempDir = null
  try {
    if (argError) throw new Error(argError)
    if (s3Requested) {
      if (!s3ArgValue || s3ArgValue.startsWith('--')) {
        throw new Error('Укажите префикс бэкапа в S3: --from-s3 backups/<имя>')
      }
      const prefix = normalizeS3Prefix(s3ArgValue)
      if (!prefix) throw new Error('Укажите префикс бэкапа в S3: --from-s3 backups/<имя>')
      tempDir = await downloadBackupFromS3(prefix)
    } else if (!positional) {
      throw new Error('Использование: node scripts/verify-backup.mjs <папка-бэкапа> [--json] или --from-s3 backups/<имя>')
    }
    const summary = verifyBackupDirectory(tempDir || path.resolve(positional))
    if (jsonOutput) {
      console.log(JSON.stringify(summary))
    } else {
      console.log(
        `OK: бэкап корректен (${summary.source}, файлов: ${summary.files}, из них S3: ${summary.s3Files}, `
        + `состояние/база: ${summary.stateBytes} байт, файлы: ${summary.totalFileBytes} байт).`,
      )
    }
  } catch (error) {
    const message = error?.message || 'Ошибка проверки бэкапа'
    if (jsonOutput) console.log(JSON.stringify({ ok: false, error: message }))
    else console.error(`ОШИБКА: ${message}`)
    process.exitCode = 1
  } finally {
    if (tempDir) {
      try {
        fs.rmSync(tempDir, { recursive: true, force: true })
      } catch {
        // временная папка останется в ОС
      }
    }
  }
}

await main()
