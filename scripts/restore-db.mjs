import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import pg from 'pg'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const backupDir = path.resolve(args.find((arg) => !arg.startsWith('--')) || '')
const confirmed = args.includes('--yes')

if (!args.length || backupDir === ROOT || !fs.existsSync(backupDir)) {
  console.error('Использование: node scripts/restore-db.mjs <папка-бэкапа> --yes')
  process.exit(1)
}
const manifestPath = path.join(backupDir, 'manifest.json')
if (!fs.existsSync(manifestPath)) {
  console.error(`В папке нет manifest.json: ${backupDir}`)
  process.exit(1)
}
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
