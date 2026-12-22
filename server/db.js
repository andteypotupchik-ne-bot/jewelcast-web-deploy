import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { isPgReady, loadState, saveState } from './pg.js'
import { sanitizeImageDataUrl, sanitizeHttpUrl } from './validation.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
export const DATA_DIR = process.env.JEWELCAST_DATA_DIR
  ? path.resolve(process.env.JEWELCAST_DATA_DIR)
  : path.join(__dirname, 'data')
export const UPLOAD_DIR = path.join(DATA_DIR, 'uploads')
const DB_FILE = path.join(DATA_DIR, 'db.json')

const EMPTY_DB = { users: [], sessions: {}, models: [], auditLog: [], pendingUploads: {}, securityMigration: {} }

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
      auditLog: Array.isArray(parsed.auditLog) ? parsed.auditLog : [],
      pendingUploads: parsed.pendingUploads && typeof parsed.pendingUploads === 'object' ? parsed.pendingUploads : {},
      securityMigration: parsed.securityMigration && typeof parsed.securityMigration === 'object' ? parsed.securityMigration : {},
    }
  } catch (error) {
    console.error('Не удалось прочитать базу, создаю новую:', error.message)
    try {
      fs.copyFileSync(DB_FILE, `${DB_FILE}.corrupt-${Date.now()}.bak`)
    } catch {
      // не удалось сохранить копию повреждённого файла — продолжаем с пустой базой
    }
    return structuredClone(EMPTY_DB)
  }
}

export const db = load()

function applyState(state) {
  if (!state || typeof state !== 'object') return false
  db.users = Array.isArray(state.users) ? state.users : []
  db.sessions = state.sessions && typeof state.sessions === 'object' ? state.sessions : {}
  db.models = Array.isArray(state.models) ? state.models : []
  db.auditLog = Array.isArray(state.auditLog) ? state.auditLog : []
  db.pendingUploads = state.pendingUploads && typeof state.pendingUploads === 'object' ? state.pendingUploads : {}
  db.securityMigration = state.securityMigration && typeof state.securityMigration === 'object' ? state.securityMigration : {}
  return true
}

export async function hydrateFromPostgres() {
  if (!isPgReady()) return false
  let state
  try {
    state = await loadState()
  } catch (error) {
    console.error('Не удалось загрузить состояние из Postgres:', error.message)
    // Ошибка чтения не означает пустую базу: продолжать старт и сохранять
    // демо/пустое состояние поверх реального нельзя — fail closed.
    throw error
  }
  if (!state) {
    applyState(EMPTY_DB)
    console.log('Postgres: сохранённого состояния нет, будет создана демо-база')
    return false
  }
  applyState(state)
  console.log(`Postgres: загружено состояние — ${db.models.length} моделей, ${db.users.length} пользователей`)
  return true
}

let saveTimer = null
let remoteTimer = null
let remoteRetryTimer = null
let remoteQueue = Promise.resolve()
let remoteDirty = false

export function save() {
  if (saveTimer) {
    clearTimeout(saveTimer)
    saveTimer = null
  }
  ensureDirs()
  const tmp = `${DB_FILE}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2))
  fs.renameSync(tmp, DB_FILE)
  scheduleRemoteSave()
}

export function saveSoon() {
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    saveTimer = null
    save()
  }, 150)
}

function takeSnapshot() {
  return JSON.parse(JSON.stringify(db))
}

function scheduleRemoteRetry() {
  if (remoteRetryTimer || !isPgReady()) return
  remoteRetryTimer = setTimeout(() => {
    remoteRetryTimer = null
    if (remoteDirty) void pushLatestToRemote()
  }, 5000)
}

function pushLatestToRemote() {
  if (!isPgReady() || !remoteDirty) return remoteQueue
  remoteDirty = false
  const snapshot = takeSnapshot()
  const task = remoteQueue.then(() => saveState(snapshot))
  remoteQueue = task.catch((error) => {
    console.error('Postgres save failed:', error.message)
    remoteDirty = true
    scheduleRemoteRetry()
  })
  return remoteQueue
}

function scheduleRemoteSave() {
  if (!isPgReady()) return
  remoteDirty = true
  // throttle, а не debounce: при непрерывном потоке событий состояние всё равно уходит в Postgres
  if (remoteTimer || remoteRetryTimer) return
  remoteTimer = setTimeout(() => {
    remoteTimer = null
    void pushLatestToRemote()
  }, 400)
}

export async function flushRemoteSave() {
  if (!isPgReady()) return
  if (remoteTimer) {
    clearTimeout(remoteTimer)
    remoteTimer = null
  }
  if (remoteRetryTimer) {
    clearTimeout(remoteRetryTimer)
    remoteRetryTimer = null
  }
  remoteDirty = false
  const snapshot = takeSnapshot()
  const task = remoteQueue.then(() => saveState(snapshot))
  remoteQueue = task.catch(() => {})
  try {
    await task
  } catch (error) {
    remoteDirty = true
    scheduleRemoteRetry()
    throw error
  }
}

function safeAvatar(value) {
  return sanitizeImageDataUrl(value)
}

function cleanPortfolioLink(value) {
  return sanitizeHttpUrl(value, 500) || ''
}

function adminEmails() {
  return new Set(
    String(process.env.ADMIN_EMAILS || '')
      .split(',')
      .map((item) => item.trim().toLowerCase())
      .filter(Boolean),
  )
}

export function envAdminEmails() {
  return [...adminEmails()]
}

export const DEMO_USER_ID = 'demo-designer'
export const DEMO_USER_EMAIL = 'demo@jewelcast.local'

// Публичный демо-аккаунт с известным паролем: только просмотр, никогда не администратор
export function isDemoUser(user) {
  if (!user) return false
  return user.id === DEMO_USER_ID || String(user.email || '').trim().toLowerCase() === DEMO_USER_EMAIL
}

// Владелец сервиса задаётся через ADMIN_EMAILS. Автоповышение по одному email
// работает только для аккаунта с подтверждённым email — иначе злоумышленник мог бы
// зарегистрировать чужой адрес до владельца и получить админку без доступа к почте.
export function isOwnerUser(user) {
  if (!user) return false
  if (isDemoUser(user)) return false
  if (user.emailVerified !== true) return false
  return adminEmails().has(String(user.email || '').trim().toLowerCase())
}

export function isAdminUser(user) {
  if (!user) return false
  if (isDemoUser(user)) return false
  if (isOwnerUser(user)) return true
  return user.isAdmin === true
}

export function sanitizePortfolioLinks(value, legacyLink = '') {
  const source = Array.isArray(value) ? value : []
  const links = []
  for (const item of source) {
    if (!item || typeof item !== 'object') continue
    const url = sanitizeHttpUrl(item.url, 500)
    if (!url) continue
    let host = ''
    try {
      const parsed = new URL(url)
      host = parsed.hostname.replace(/^www\./i, '')
    } catch {
      continue
    }
    const label = String(item.label || '').trim().slice(0, 40) || host.slice(0, 40) || 'Ссылка'
    links.push({ label, url })
    if (links.length >= 8) break
  }
  if (links.length === 0 && typeof legacyLink === 'string') {
    const url = sanitizeHttpUrl(legacyLink, 500)
    if (url) {
      links.push({ label: 'Портфолио', url })
    }
  }
  return links
}

export function publicUser(user) {
  if (!user) return null
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    avatar: safeAvatar(user.avatar),
    portfolio: user.portfolio || '',
    portfolioLink: cleanPortfolioLink(user.portfolioLink),
    portfolioLinks: sanitizePortfolioLinks(user.portfolioLinks, user.portfolioLink),
    portfolioWorks: (Array.isArray(user.portfolioWorks) ? user.portfolioWorks : []).map((work) => ({
      id: work.id,
      title: String(work.title || '').slice(0, 80),
      description: String(work.description || '').slice(0, 400),
      imageUrl: `/api/portfolio/${user.id}/works/${work.id}/image`,
      width: Number.isFinite(Number(work.width)) ? Number(work.width) : null,
      height: Number.isFinite(Number(work.height)) ? Number(work.height) : null,
      createdAt: work.createdAt || null,
    })),
    notifyEmail: user.notifyEmail !== false,
    createdAt: user.createdAt,
    emailVerified: Boolean(user.emailVerified),
    twoFactorEnabled: Boolean(user.twoFactorEnabledAt && (user.twoFactorMethod === 'email' || user.twoFactorSecret)),
    isAdmin: isAdminUser(user),
    isOwner: isOwnerUser(user),
    isDemo: isDemoUser(user),
  }
}
