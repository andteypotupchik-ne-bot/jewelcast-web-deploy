import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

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

let saveTimer = null
export function save() {
  ensureDirs()
  const tmp = `${DB_FILE}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2))
  fs.renameSync(tmp, DB_FILE)
}

export function saveSoon() {
  clearTimeout(saveTimer)
  saveTimer = setTimeout(save, 150)
}

export function publicUser(user) {
  if (!user) return null
  return { id: user.id, email: user.email, name: user.name, createdAt: user.createdAt }
}
