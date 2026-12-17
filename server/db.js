import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { isPgReady, loadState, saveState } from './pg.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
export const DATA_DIR = path.join(__dirname, 'data')
export const UPLOAD_DIR = path.join(DATA_DIR, 'uploads')
const DB_FILE = path.join(DATA_DIR, 'db.json')

const EMPTY_DB = { users: [], sessions: {}, models: [] }

function ensureDirs() {
  fs.mkdirSync(UPLOAD_DIR, { recursive: true })
}

function load() {
  ensureDirs()
  if (!fs.existsSync(DB_FILE)) return structuredClone(EMPTY_DB)
  try {
    const parsed = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'))
    return {
      users: parsed.users || [],
      sessions: parsed.sessions || {},
      models: parsed.models || [],
    }
  } catch (error) {
    console.error('Не удалось прочитать базу, создаю новую:', error.message)
    return structuredClone(EMPTY_DB)
  }
}

export const db = load()

function applyState(state) {
  if (!state || typeof state !== 'object') return false
  db.users = Array.isArray(state.users) ? state.users : []
  db.sessions = state.sessions && typeof state.sessions === 'object' ? state.sessions : {}
  db.models = Array.isArray(state.models) ? state.models : []
  return true
}

export async function hydrateFromPostgres() {
  if (!isPgReady()) return false
  try {
    const state = await loadState()
    if (!state) {
      applyState(EMPTY_DB)
      console.log('Postgres: сохранённого состояния нет, будет создана демо-база')
      return false
    }
    applyState(state)
    console.log(`Postgres: загружено состояние — ${db.models.length} моделей, ${db.users.length} пользователей`)
    return true
  } catch (error) {
    console.error('Не удалось загрузить состояние из Postgres:', error.message)
    return false
  }
}

let saveTimer = null
let remoteTimer = null
let remoteQueue = Promise.resolve()

export function save() {
  ensureDirs()
  const tmp = `${DB_FILE}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2))
  fs.renameSync(tmp, DB_FILE)
  scheduleRemoteSave()
}

export function saveSoon() {
  clearTimeout(saveTimer)
  saveTimer = setTimeout(save, 150)
}

function scheduleRemoteSave() {
  if (!isPgReady()) return
  clearTimeout(remoteTimer)
  remoteTimer = setTimeout(() => {
    const snapshot = JSON.parse(JSON.stringify(db))
    remoteQueue = remoteQueue
      .then(() => saveState(snapshot))
      .catch((error) => console.error('Postgres save failed:', error.message))
  }, 400)
}

export async function flushRemoteSave() {
  if (!isPgReady()) return
  clearTimeout(remoteTimer)
  const snapshot = JSON.parse(JSON.stringify(db))
  remoteQueue = remoteQueue
    .then(() => saveState(snapshot))
    .catch((error) => console.error('Postgres flush failed:', error.message))
  await remoteQueue
}

function safeAvatar(value) {
  if (typeof value !== 'string') return null
  return /^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/]+={0,2}$/i.test(value) ? value : null
}

export function publicUser(user) {
  if (!user) return null
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    avatar: safeAvatar(user.avatar),
    portfolio: user.portfolio || '',
    portfolioLink: user.portfolioLink || '',
    createdAt: user.createdAt,
  }
}
