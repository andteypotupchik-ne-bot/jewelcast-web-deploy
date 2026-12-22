import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { isPgReady, loadState, saveState } from './pg.mjs'
import { sanitizeImageDataUrl, sanitizeHttpUrl } from './validation.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
export const DATA_DIR = process.env.JEWELCAST_DATA_DIR
  ? path.resolve(process.env.JEWELCAST_DATA_DIR)
  : path.join(__dirname, 'data')
export const UPLOAD_DIR = path.join(DATA_DIR, 'uploads')
const DB_FILE = path.join(DATA_DIR, 'db.json')

const EMPTY_DB = { users: [], sessions: {}, models: [], auditLog: [], pendingUploads: {}, securityMigration: {}, notifyLog: [] }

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
      notifyLog: Array.isArray(parsed.notifyLog) ? parsed.notifyLog : [],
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

export const NOTIFY_PREF_SCHEMA = {
  email: ['comments', 'noEdits', 'linkExpiry'],
  telegram: ['comments', 'noEdits', 'linkExpiry'],
  webhook: ['comments', 'noEdits', 'linkExpiry'],
}

export function defaultNotifyPrefs() {
  return {
    email: { comments: true, noEdits: true, linkExpiry: true },
    telegram: { comments: true, noEdits: true, linkExpiry: true },
    webhook: { comments: true, noEdits: true, linkExpiry: true },
  }
}

export function normalizeNotifyPrefs(value) {
  const out = defaultNotifyPrefs()
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const [channel, keys] of Object.entries(NOTIFY_PREF_SCHEMA)) {
      const src = value[channel]
      if (!src || typeof src !== 'object' || Array.isArray(src)) continue
      for (const key of keys) {
        if (typeof src[key] === 'boolean') out[channel][key] = src[key]
      }
    }
  }
  return out
}

export const METRIC_EVENT_KEY = {
  view: 'views',
  'download-model': 'downloadsModel',
  'download-card': 'downloadsCard',
  comment: 'comments',
  measure: 'measures',
  delete: 'deletes',
  'no-edits': 'noEdits',
}

export function emptyModelMetrics() {
  return { views: 0, downloadsModel: 0, downloadsCard: 0, comments: 0, measures: 0, deletes: 0, noEdits: 0 }
}

export function metricsFromEvents(events) {
  const metrics = emptyModelMetrics()
  for (const event of Array.isArray(events) ? events : []) {
    const key = METRIC_EVENT_KEY[event?.type]
    if (key) metrics[key] += 1
  }
  return metrics
}

function portfolioWorkSortValue(work) {
  const order = Number(work?.order)
  if (Number.isFinite(order)) return order
  const time = new Date(work?.createdAt || 0).getTime()
  return Number.isFinite(time) ? time : 0
}

function sortPortfolioWorks(works) {
  return (Array.isArray(works) ? works : []).slice().sort((a, b) => (
    portfolioWorkSortValue(b) - portfolioWorkSortValue(a)
    || (new Date(b?.createdAt || 0).getTime() || 0) - (new Date(a?.createdAt || 0).getTime() || 0)
  ))
}

export function migrateDbDefaults() {
  let changed = false
  if (!Array.isArray(db.users)) db.users = []
  if (!Array.isArray(db.models)) db.models = []
  if (!Array.isArray(db.notifyLog)) { db.notifyLog = []; changed = true }
  for (const user of db.users) {
    if (!user || typeof user !== 'object') continue
    const normalized = normalizeNotifyPrefs(user.notifyPrefs)
    if (user.notifyEmail === false && !(user.notifyPrefs && user.notifyPrefs.email && typeof user.notifyPrefs.email.comments === 'boolean')) {
      normalized.email.comments = false
    }
    if (JSON.stringify(user.notifyPrefs) !== JSON.stringify(normalized)) {
      user.notifyPrefs = normalized
      changed = true
    }
    if (!Array.isArray(user.securityLog)) {
      user.securityLog = []
      changed = true
    }
    if (!Array.isArray(user.portfolioWorks)) {
      user.portfolioWorks = []
      changed = true
    } else {
      const works = user.portfolioWorks.filter((work) => work && typeof work === 'object')
      if (works.length !== user.portfolioWorks.length) { user.portfolioWorks = works; changed = true }
      const missing = works.filter((work) => typeof work.order !== 'number' || !Number.isFinite(work.order))
      if (missing.length > 0) {
        if (missing.length === works.length) {
          // Сохраняем прежний порядок (новые сверху) при первом назначении order
          const sorted = works.slice().sort((a, b) => (
            (new Date(b?.createdAt || 0).getTime() || 0) - (new Date(a?.createdAt || 0).getTime() || 0)
          ))
          const total = sorted.length
          sorted.forEach((work, index) => { work.order = (total - index) * 1000 })
        } else {
          let minOrder = Math.min(...works
            .map((work) => Number(work.order))
            .filter((value) => Number.isFinite(value)))
          if (!Number.isFinite(minOrder)) minOrder = works.length * 1000
          const total = works.length
          works.slice()
            .sort((a, b) => (new Date(b?.createdAt || 0).getTime() || 0) - (new Date(a?.createdAt || 0).getTime() || 0))
            .forEach((work, index) => {
              if (typeof work.order !== 'number' || !Number.isFinite(work.order)) {
                minOrder -= 1000
                work.order = Math.min(minOrder, (total - index) * 1000)
              }
            })
        }
        changed = true
      }
    }
    const works = user.portfolioWorks
    if (user.portfolioCoverWorkId !== null && user.portfolioCoverWorkId !== undefined) {
      if (typeof user.portfolioCoverWorkId !== 'string' || !works.some((work) => work.id === user.portfolioCoverWorkId)) {
        user.portfolioCoverWorkId = null
        changed = true
      }
    } else if (user.portfolioCoverWorkId === undefined) {
      user.portfolioCoverWorkId = null
      changed = true
    }
  }
  for (const model of db.models) {
    if (!model || typeof model !== 'object') continue
    if (!Array.isArray(model.tags)) {
      model.tags = []
      changed = true
    }
    if (model.metricsVersion !== 1 || !model.metrics || typeof model.metrics !== 'object') {
      model.metrics = metricsFromEvents(model.events || [])
      model.metricsVersion = 1
      changed = true
    }
    if (typeof model.shareAiProtection !== 'boolean') {
      model.shareAiProtection = true
      changed = true
    }
  }
  if (changed) save()
  return changed
}

function cleanLogText(value, maxLength = 200) {
  let out = ''
  for (const char of String(value ?? '')) {
    const code = char.codePointAt(0)
    if (code === 0 || code === 127 || (code > 0 && code < 32)) out += ' '
    else out += char
  }
  return out.trim().slice(0, maxLength)
}

export function recordSecurityEvent(user, type, detail = '') {
  if (!user || typeof user !== 'object') return null
  if (!Array.isArray(user.securityLog)) user.securityLog = []
  const entry = {
    at: new Date().toISOString(),
    type: String(type || 'event').slice(0, 40),
    detail: cleanLogText(detail, 200),
  }
  user.securityLog.push(entry)
  if (user.securityLog.length > 50) user.securityLog.splice(0, user.securityLog.length - 50)
  return entry
}

export function logNotify({ userId = null, modelId = null, channel = '', event = '', status = '', detail = '' } = {}) {
  if (!Array.isArray(db.notifyLog)) db.notifyLog = []
  const entry = {
    id: crypto.randomUUID(),
    at: new Date().toISOString(),
    userId: userId || null,
    modelId: modelId || null,
    channel: String(channel || '').slice(0, 20),
    event: String(event || '').slice(0, 40),
    status: String(status || '').slice(0, 20),
    detail: cleanLogText(String(detail ?? '').replace(/\d{5,}:[A-Za-z0-9_-]{10,}/g, '[redacted]'), 200),
  }
  db.notifyLog.push(entry)
  if (db.notifyLog.length > 200) db.notifyLog.splice(0, db.notifyLog.length - 200)
  saveSoon()
  return entry
}

function applyState(state) {
  if (!state || typeof state !== 'object') return false
  db.users = Array.isArray(state.users) ? state.users : []
  db.sessions = state.sessions && typeof state.sessions === 'object' ? state.sessions : {}
  db.models = Array.isArray(state.models) ? state.models : []
  db.auditLog = Array.isArray(state.auditLog) ? state.auditLog : []
  db.pendingUploads = state.pendingUploads && typeof state.pendingUploads === 'object' ? state.pendingUploads : {}
  db.securityMigration = state.securityMigration && typeof state.securityMigration === 'object' ? state.securityMigration : {}
  db.notifyLog = Array.isArray(state.notifyLog) ? state.notifyLog : []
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
  const works = Array.isArray(user.portfolioWorks) ? user.portfolioWorks : []
  const coverWorkId = typeof user.portfolioCoverWorkId === 'string'
    && works.some((work) => work?.id === user.portfolioCoverWorkId)
    ? user.portfolioCoverWorkId
    : null
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    avatar: safeAvatar(user.avatar),
    portfolio: user.portfolio || '',
    portfolioLink: cleanPortfolioLink(user.portfolioLink),
    portfolioLinks: sanitizePortfolioLinks(user.portfolioLinks, user.portfolioLink),
    portfolioWorks: sortPortfolioWorks(works).map((work) => ({
      id: work.id,
      title: String(work.title || '').slice(0, 80),
      description: String(work.description || '').slice(0, 400),
      imageUrl: `/api/portfolio/${user.id}/works/${work.id}/image`,
      width: Number.isFinite(Number(work.width)) ? Number(work.width) : null,
      height: Number.isFinite(Number(work.height)) ? Number(work.height) : null,
      order: typeof work.order === 'number' && Number.isFinite(work.order) ? work.order : null,
      ...(work.sourceModelId ? { sourceModelId: work.sourceModelId } : {}),
      createdAt: work.createdAt || null,
    })),
    portfolioCoverWorkId: coverWorkId,
    notifyPrefs: normalizeNotifyPrefs(user.notifyPrefs),
    notifyEmail: user.notifyEmail !== false,
    createdAt: user.createdAt,
    emailVerified: Boolean(user.emailVerified),
    twoFactorEnabled: Boolean(user.twoFactorEnabledAt && (user.twoFactorMethod === 'email' || user.twoFactorSecret)),
    isAdmin: isAdminUser(user),
    isOwner: isOwnerUser(user),
    isDemo: isDemoUser(user),
    tourSeen: Boolean(user.tourSeenAt),
  }
}
