import pg from 'pg'

const { Pool } = pg
const connectionString = process.env.DATABASE_URL || ''
const useSsl = process.env.DATABASE_SSL !== 'false'
const rejectUnauthorized = process.env.DATABASE_SSL_REJECT_UNAUTHORIZED !== 'false'

export const pgConfigured = Boolean(connectionString)
export const pool = pgConfigured
  ? new Pool({
      connectionString,
      ssl: useSsl ? { rejectUnauthorized } : undefined,
      max: 5,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
      statement_timeout: 20_000,
      query_timeout: 20_000,
      application_name: 'jewelcast',
    })
  : null

let pgReady = false

pool?.on('error', (error) => {
  console.error('Postgres pool error:', error.message)
})

export function isPgReady() {
  return pgReady
}

export async function initPostgres() {
  if (!pool) return false
  try {
    await pool.query(`
      create table if not exists jewelcast_state (
        id text primary key,
        data jsonb not null,
        updated_at timestamptz not null default now()
      );
      create table if not exists jewelcast_files (
        name text primary key,
        data bytea not null,
        updated_at timestamptz not null default now()
      );
    `)
    pgReady = true
    console.log('Postgres: подключено, таблицы готовы')
    return true
  } catch (error) {
    console.error('Postgres init failed:', error.message)
    pgReady = false
    return false
  }
}

export async function loadState() {
  if (!pgReady) return null
  const result = await pool.query("select data from jewelcast_state where id = 'main'")
  return result.rows[0]?.data || null
}

export async function saveState(data) {
  if (!pgReady) return false
  await pool.query(
    `insert into jewelcast_state (id, data, updated_at)
     values ('main', $1::jsonb, now())
     on conflict (id) do update set data = excluded.data, updated_at = now()`,
    [JSON.stringify(data)],
  )
  return true
}

export async function writeRemoteFile(name, buffer) {
  if (!pgReady) return false
  await pool.query(
    `insert into jewelcast_files (name, data, updated_at)
     values ($1, $2, now())
     on conflict (name) do update set data = excluded.data, updated_at = now()`,
    [name, buffer],
  )
  return true
}

export async function readRemoteFile(name) {
  if (!pgReady) return null
  const result = await pool.query('select data from jewelcast_files where name = $1', [name])
  return result.rows[0]?.data || null
}

export async function deleteRemoteFile(name) {
  if (!pgReady) return false
  await pool.query('delete from jewelcast_files where name = $1', [name])
  return true
}

export async function closePool() {
  if (!pool) return
  await pool.end()
}

export async function pingPostgres(timeoutMs = 2000) {
  if (!pool || !pgReady) return false
  let timer = null
  try {
    await Promise.race([
      pool.query('select 1'),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('pg_ping_timeout')), timeoutMs)
      }),
    ])
    return true
  } catch {
    return false
  } finally {
    if (timer) clearTimeout(timer)
  }
}
