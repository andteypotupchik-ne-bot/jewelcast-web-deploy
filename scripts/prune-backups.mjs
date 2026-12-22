import {
  S3Client,
  ListObjectsV2Command,
  DeleteObjectCommand,
} from '@aws-sdk/client-s3'

const args = process.argv.slice(2)
let keepRaw = ''
let bucketOverride = ''
let deleteMode = false
let argError = ''

function readOptionValue(name, index) {
  const arg = args[index]
  const prefix = `${name}=`
  if (arg.startsWith(prefix)) return { value: arg.slice(prefix.length), consumed: 0 }
  return { value: String(args[index + 1] ?? ''), consumed: 1 }
}

for (let index = 0; index < args.length; index++) {
  const arg = args[index]
  if (arg === '--delete') {
    deleteMode = true
    continue
  }
  if (arg === '--dry-run') continue
  if (arg === '--keep' || arg.startsWith('--keep=')) {
    const parsed = readOptionValue('--keep', index)
    if (parsed.value.startsWith('--') || parsed.value === '') {
      argError = 'Укажите целое число для --keep (например, --keep 7)'
      break
    }
    keepRaw = parsed.value.trim()
    index += parsed.consumed
    continue
  }
  if (arg === '--bucket' || arg.startsWith('--bucket=')) {
    const parsed = readOptionValue('--bucket', index)
    if (parsed.value.startsWith('--') || parsed.value === '') {
      argError = 'Укажите имя бакета для --bucket'
      break
    }
    bucketOverride = parsed.value.trim()
    index += parsed.consumed
    continue
  }
  argError = `Неизвестный параметр: ${arg}`
  break
}

const keep = keepRaw === '' ? 7 : Number(keepRaw)
if (!argError && (!Number.isInteger(keep) || keep < 1)) {
  argError = 'Параметр --keep должен быть целым числом не меньше 1'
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
  const bucket = bucketOverride || pick('BACKUP_S3_BUCKET', 'S3_BUCKET')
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

function normalizeBackupPrefix(value) {
  const raw = String(value ?? '').trim() || 'backups/'
  const stripped = raw.replace(/^\/+/, '').replace(/\/+$/, '')
  return stripped ? `${stripped}/` : 'backups/'
}

function formatBytes(bytes) {
  const value = Math.max(0, Number(bytes) || 0)
  if (value < 1024) return `${value} Б`
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} КБ`
  if (value < 1024 * 1024 * 1024) return `${(value / (1024 * 1024)).toFixed(1)} МБ`
  return `${(value / (1024 * 1024 * 1024)).toFixed(2)} ГБ`
}

async function listAllObjects(client, bucket, prefix) {
  const objects = []
  let continuationToken
  do {
    const listed = await client.send(new ListObjectsV2Command({
      Bucket: bucket,
      Prefix: prefix,
      ContinuationToken: continuationToken,
    }))
    for (const item of listed.Contents || []) {
      const key = String(item.Key || '')
      if (!key || key.endsWith('/')) continue
      if (!key.startsWith(prefix)) continue
      objects.push({
        key,
        size: Math.max(0, Number(item.Size) || 0),
        lastModified: item.LastModified ? new Date(item.LastModified).toISOString() : null,
      })
    }
    continuationToken = listed.IsTruncated ? listed.NextContinuationToken : undefined
  } while (continuationToken)
  return objects
}

function groupBackupObjects(objects, prefix) {
  const groups = new Map()
  for (const object of objects) {
    if (!object.key.startsWith(prefix)) continue
    const relative = object.key.slice(prefix.length)
    if (!relative) continue
    const slash = relative.indexOf('/')
    if (slash <= 0) continue
    const group = relative.slice(0, slash)
    if (!group || group === '.' || group === '..' || group.includes('\\')) continue
    if (!groups.has(group)) {
      groups.set(group, {
        group,
        dirPrefix: `${prefix}${group}/`,
        objects: [],
        totalBytes: 0,
        hasManifest: false,
      })
    }
    const entry = groups.get(group)
    entry.objects.push(object)
    entry.totalBytes += object.size
    if (relative === `${group}/manifest.json`) entry.hasManifest = true
  }
  return [...groups.values()]
}

async function main() {
  if (argError) throw new Error(argError)
  const config = readBackupS3Config()
  if (!config.configured) {
    throw new Error('Задайте BACKUP_S3_BUCKET, BACKUP_S3_ACCESS_KEY_ID и BACKUP_S3_SECRET_ACCESS_KEY (или S3_BUCKET, S3_ACCESS_KEY_ID и S3_SECRET_ACCESS_KEY)')
  }
  const prefix = normalizeBackupPrefix(process.env.BACKUP_S3_PREFIX || 'backups/')
  const client = createS3Client(config)
  try {
    const objects = await listAllObjects(client, config.bucket, prefix)
    const groups = groupBackupObjects(objects, prefix)
    const candidates = groups
      .filter((entry) => entry.hasManifest)
      .sort((a, b) => (a.group < b.group ? -1 : a.group > b.group ? 1 : 0))
    const withoutManifest = groups.filter((entry) => !entry.hasManifest)

    console.log(`Бакет: ${config.bucket}; префикс: ${prefix}; групп с manifest.json: ${candidates.length}; --keep: ${keep}`)
    if (withoutManifest.length > 0) {
      console.log(`Пропущено групп без manifest.json (не трогаем): ${withoutManifest.length}`)
    }

    if (candidates.length < keep) {
      console.error(`Отказ: найдено бэкапов ${candidates.length}, это меньше --keep ${keep}. Ничего не удалено.`)
      process.exitCode = 1
      return
    }

    const deleteCount = Math.max(0, candidates.length - keep)
    const toDelete = candidates.slice(0, deleteCount)
    const toKeep = candidates.slice(deleteCount)
    const keepSet = new Set(toKeep.map((entry) => entry.group))

    for (const entry of candidates) {
      const marker = keepSet.has(entry.group) ? 'keep  ' : 'delete'
      console.log(`  [${marker}] ${prefix}${entry.group}/ — объектов: ${entry.objects.length}, ${formatBytes(entry.totalBytes)}`)
    }

    if (toDelete.length === 0) {
      console.log('Удалять нечего: все найденные бэкапы попадают в --keep.')
      return
    }

    if (!deleteMode) {
      const bytes = toDelete.reduce((sum, entry) => sum + entry.totalBytes, 0)
      console.log(`[dry-run] Будет удалено групп: ${toDelete.length}, объектов: ${toDelete.reduce((sum, entry) => sum + entry.objects.length, 0)}, ${formatBytes(bytes)}. Добавьте --delete для удаления.`)
      return
    }

    let deletedGroups = 0
    let deletedObjects = 0
    let deletedBytes = 0
    for (const entry of toDelete) {
      if (keepSet.has(entry.group)) continue
      if (!entry.dirPrefix.startsWith(prefix) || !entry.dirPrefix.startsWith(`${prefix}${entry.group}/`)) continue
      const ordered = [...entry.objects].sort((a, b) => {
        const aManifest = a.key === `${entry.dirPrefix}manifest.json`
        const bManifest = b.key === `${entry.dirPrefix}manifest.json`
        return Number(aManifest) - Number(bManifest)
      })
      let groupDeleted = 0
      for (const object of ordered) {
        if (!object.key.startsWith(prefix) || !object.key.startsWith(entry.dirPrefix)) {
          console.warn(`Пропущен объект вне префикса бэкапа: ${object.key}`)
          continue
        }
        await client.send(new DeleteObjectCommand({ Bucket: config.bucket, Key: object.key }))
        groupDeleted += 1
        deletedObjects += 1
        deletedBytes += object.size
      }
      if (groupDeleted > 0) deletedGroups += 1
      console.log(`Удалена группа ${prefix}${entry.group}/ (${groupDeleted} объектов)`)
    }
    console.log(`Готово: удалено групп: ${deletedGroups}, объектов: ${deletedObjects}, ${formatBytes(deletedBytes)}.`)
  } finally {
    client.destroy()
  }
}

main().catch((error) => {
  console.error(`Ошибка: ${error?.message || 'не удалось очистить старые бэкапы'}`)
  process.exitCode = 1
})
