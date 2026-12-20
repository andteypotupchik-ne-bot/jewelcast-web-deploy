import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import pg from 'pg'
import { S3Client, ListObjectsV2Command, GetObjectCommand } from '@aws-sdk/client-s3'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const confirmed = args.includes('--yes')
const s3Index = args.indexOf('--from-s3')
const s3Prefix = s3Index >= 0 ? String(args[s3Index + 1] || '').replace(/^\/+/, '').replace(/\/?$/, '/') : ''
const flagValues = new Set(s3Index >= 0 ? [args[s3Index + 1]] : [])
let backupDir = path.resolve(args.find((arg) => !arg.startsWith('--') && !flagValues.has(arg)) || '')
let tempRestoreDir = null

async function downloadBackupFromS3(prefix) {
  const bucket = String(process.env.S3_BUCKET || '').trim()
  const accessKeyId = String(process.env.S3_ACCESS_KEY_ID || '').trim()
  const secretAccessKey = String(process.env.S3_SECRET_ACCESS_KEY || '').trim()
  if (!bucket || !accessKeyId || !secretAccessKey) {
    throw new Error('Для --from-s3 задайте S3_BUCKET, S3_ACCESS_KEY_ID и S3_SECRET_ACCESS_KEY')
  }
  const endpoint = String(process.env.S3_ENDPOINT || '').trim()
  const region = String(process.env.S3_REGION || (endpoint ? 'auto' : 'us-east-1')).trim()
  const forcePathStyle = process.env.S3_FORCE_PATH_STYLE
    ? process.env.S3_FORCE_PATH_STYLE !== 'false'
    : Boolean(endpoint)
  const client = new S3Client({
    region,
    credentials: { accessKeyId, secretAccessKey },
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
    ...(endpoint ? { endpoint, forcePathStyle } : {}),
  })
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jewelcast-restore-'))
  try {
    let continuationToken
    let count = 0
    do {
      const listed = await client.send(new ListObjectsV2Command({
        Bucket: bucket,
        Prefix: prefix,
        ContinuationToken: continuationToken,
      }))
      for (const item of listed.Contents || []) {
        const key = String(item.Key || '')
        if (!key || key.endsWith('/')) continue
        const relative = key.slice(prefix.length)
        if (!relative || relative.split('/').some((part) => part === '..' || part === '.' || part === '')) continue
        const target = path.join(dir, relative)
        fs.mkdirSync(path.dirname(target), { recursive: true })
        const object = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }))
        if (!object.Body) continue
        const buffer = Buffer.from(await object.Body.transformToByteArray())
        fs.writeFileSync(target, buffer)
        count += 1
      }
      continuationToken = listed.IsTruncated ? listed.NextContinuationToken : undefined
    } while (continuationToken)
    if (count === 0) throw new Error(`В s3://${bucket}/${prefix} не найдено файлов бэкапа`)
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
  if (s3Prefix) {
    if (s3Prefix === 'undefined/') throw new Error('Укажите префикс бэкапа в S3: --from-s3 backups/<имя>')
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

const connectionString = process.env.DATABASE_URL || ''

if (manifest.source === 'postgres') {
  if (!connectionString) {
    console.error('Бэкап из Postgres, но DATABASE_URL не задан.')
    process.exit(1)
  }
  const stateFile = path.join(backupDir, 'state.json')
  if (!fs.existsSync(stateFile)) {
    console.error('В бэкапе нет state.json')
    process.exit(1)
  }
  const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'))
  const useSsl = process.env.DATABASE_SSL !== 'false'
  const rejectUnauthorized = process.env.DATABASE_SSL_REJECT_UNAUTHORIZED !== 'false'
  const pool = new pg.Pool({
    connectionString,
    ssl: useSsl ? { rejectUnauthorized } : undefined,
    connectionTimeoutMillis: 15_000,
    statement_timeout: 120_000,
    application_name: 'jewelcast-restore',
  })
  const client = await pool.connect()
  try {
    await client.query('begin')
    await client.query(
      `insert into jewelcast_state (id, data, updated_at)
       values ('main', $1::jsonb, now())
       on conflict (id) do update set data = excluded.data, updated_at = now()`,
      [JSON.stringify(state)],
    )
    const filesDir = path.join(backupDir, 'files')
    let restored = 0
    if (fs.existsSync(filesDir)) {
      for (const entry of fs.readdirSync(filesDir, { withFileTypes: true })) {
        if (!entry.isFile()) continue
        const buffer = fs.readFileSync(path.join(filesDir, entry.name))
        await client.query(
          `insert into jewelcast_files (name, data, updated_at)
           values ($1, $2, now())
           on conflict (name) do update set data = excluded.data, updated_at = now()`,
          [entry.name, buffer],
        )
        restored += 1
      }
    }
    await client.query('commit')
    console.log(`Postgres восстановлен из ${backupDir}: состояние и ${restored} файлов.`)
  } catch (error) {
    await client.query('rollback').catch(() => {})
    throw error
  } finally {
    client.release()
    await pool.end()
  }
} else if (manifest.source === 'local') {
  const dataDir = process.env.JEWELCAST_DATA_DIR
    ? path.resolve(process.env.JEWELCAST_DATA_DIR)
    : path.join(ROOT, 'server', 'data')
  const dbBackup = path.join(backupDir, 'db.json')
  if (!fs.existsSync(dbBackup)) {
    console.error('В бэкапе нет db.json')
    process.exit(1)
  }
  fs.mkdirSync(dataDir, { recursive: true })
  fs.copyFileSync(dbBackup, path.join(dataDir, 'db.json'))
  const uploadsBackup = path.join(backupDir, 'uploads')
  let restored = 0
  if (fs.existsSync(uploadsBackup)) {
    const uploadsTarget = path.join(dataDir, 'uploads')
    fs.mkdirSync(uploadsTarget, { recursive: true })
    for (const entry of fs.readdirSync(uploadsBackup, { withFileTypes: true })) {
      if (!entry.isFile()) continue
      fs.copyFileSync(path.join(uploadsBackup, entry.name), path.join(uploadsTarget, entry.name))
      restored += 1
    }
  }
  console.log(`Локальная база восстановлена из ${backupDir} (${restored} файлов). Перезапустите сервер.`)
} else {
  console.error(`Неизвестный тип бэкапа: ${manifest.source}`)
  process.exit(1)
}
