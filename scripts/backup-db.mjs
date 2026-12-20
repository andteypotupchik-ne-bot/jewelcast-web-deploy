import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import pg from 'pg'
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
function argValue(name) {
  const idx = args.indexOf(name)
  return idx >= 0 ? args[idx + 1] : null
}

const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+$/, '').replace('T', '-')
const outDir = path.resolve(argValue('--out') || path.join(ROOT, 'backups', `jewelcast-${stamp}`))
const connectionString = process.env.DATABASE_URL || ''

fs.mkdirSync(outDir, { recursive: true })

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
  try {
    const stateResult = await pool.query("select data, updated_at from jewelcast_state where id = 'main'")
    const stateRow = stateResult.rows[0]
    if (!stateRow) throw new Error('В Postgres нет состояния jewelcast_state (id=main)')
    fs.writeFileSync(path.join(outDir, 'state.json'), JSON.stringify(stateRow.data, null, 2))

    const filesResult = await pool.query('select name, data, updated_at from jewelcast_files order by name')
    const filesDir = path.join(outDir, 'files')
    fs.mkdirSync(filesDir, { recursive: true })
    const files = []
    for (const row of filesResult.rows) {
      const safeName = path.basename(String(row.name || ''))
      if (!safeName || safeName === '.' || safeName === '..') continue
      const buffer = Buffer.isBuffer(row.data) ? row.data : Buffer.from(row.data)
      fs.writeFileSync(path.join(filesDir, safeName), buffer)
      files.push({ name: safeName, size: buffer.length, updatedAt: row.updated_at })
    }
    fs.writeFileSync(
      path.join(outDir, 'manifest.json'),
      JSON.stringify({
        format: 1,
        createdAt: new Date().toISOString(),
        source: 'postgres',
        stateUpdatedAt: stateRow.updated_at,
        stateBytes: fs.statSync(path.join(outDir, 'state.json')).size,
        files,
      }, null, 2),
    )
    console.log(`Бэкап Postgres сохранён: ${outDir}`)
    console.log(`Файлов: ${files.length}, размер состояния: ${fs.statSync(path.join(outDir, 'state.json')).size} байт`)
  } finally {
    await pool.end()
  }
} else {
  const dataDir = process.env.JEWELCAST_DATA_DIR
    ? path.resolve(process.env.JEWELCAST_DATA_DIR)
    : path.join(ROOT, 'server', 'data')
  const dbFile = path.join(dataDir, 'db.json')
  if (!fs.existsSync(dbFile)) throw new Error(`Локальная база не найдена: ${dbFile}`)
  fs.copyFileSync(dbFile, path.join(outDir, 'db.json'))
  const uploadsSource = path.join(dataDir, 'uploads')
  let fileCount = 0
  if (fs.existsSync(uploadsSource)) {
    const uploadsTarget = path.join(outDir, 'uploads')
    fs.mkdirSync(uploadsTarget, { recursive: true })
    for (const entry of fs.readdirSync(uploadsSource, { withFileTypes: true })) {
      if (!entry.isFile()) continue
      fs.copyFileSync(path.join(uploadsSource, entry.name), path.join(uploadsTarget, entry.name))
      fileCount += 1
    }
  }
  fs.writeFileSync(
    path.join(outDir, 'manifest.json'),
    JSON.stringify({ format: 1, createdAt: new Date().toISOString(), source: 'local', files: fileCount }, null, 2),
  )
  console.log(`Локальный бэкап сохранён: ${outDir}`)
  console.log(`Файлов: ${fileCount}`)
}

async function uploadBackupToS3(dir) {
  const bucket = String(process.env.S3_BUCKET || '').trim()
  const accessKeyId = String(process.env.S3_ACCESS_KEY_ID || '').trim()
  const secretAccessKey = String(process.env.S3_SECRET_ACCESS_KEY || '').trim()
  if (!bucket || !accessKeyId || !secretAccessKey) {
    throw new Error('Для --s3 задайте S3_BUCKET, S3_ACCESS_KEY_ID и S3_SECRET_ACCESS_KEY')
  }
  const endpoint = String(process.env.S3_ENDPOINT || '').trim()
  const region = String(process.env.S3_REGION || (endpoint ? 'auto' : 'us-east-1')).trim()
  const forcePathStyle = process.env.S3_FORCE_PATH_STYLE
    ? process.env.S3_FORCE_PATH_STYLE !== 'false'
    : Boolean(endpoint)
  const prefix = String(process.env.BACKUP_S3_PREFIX || 'backups/').replace(/^\/+/, '').replace(/\/?$/, '/')
  const runPrefix = `${prefix}${path.basename(dir)}/`
  const client = new S3Client({
    region,
    credentials: { accessKeyId, secretAccessKey },
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
    ...(endpoint ? { endpoint, forcePathStyle } : {}),
  })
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
        Bucket: bucket,
        Key: `${runPrefix}${relPath}`,
        Body: fs.readFileSync(fullPath),
        ContentType: entry.name.endsWith('.json') ? 'application/json' : 'application/octet-stream',
      }))
      uploaded += 1
    }
  }
  try {
    await walk(dir)
    console.log(`Бэкап загружен в S3: s3://${bucket}/${runPrefix} (${uploaded} файлов)`)
  } finally {
    client.destroy()
  }
}

if (args.includes('--s3')) {
  await uploadBackupToS3(outDir)
}
