// Локальный центр уведомлений дизайнера: хранит события в localStorage
// отдельно для каждого пользователя, поддерживает подписку из Library и
// ModelWorkspace (оба экрана пишут в одно хранилище).

const STORAGE_PREFIX = 'jewelcast_notifications_v1:'
export const MAX_NOTIFICATIONS = 50

const memoryStore = new Map()
const listeners = new Map()

function storageKey(userId) {
  return `${STORAGE_PREFIX}${String(userId ?? '')}`
}

function toIsoDate(value, fallback) {
  if (!value) return fallback
  const date = new Date(value)
  return Number.isFinite(date.getTime()) ? date.toISOString() : fallback
}

function sanitizeItems(raw) {
  if (!Array.isArray(raw)) return []
  const seen = new Set()
  const items = []
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue
    const id = entry.id == null ? '' : String(entry.id).trim()
    if (!id || seen.has(id)) continue
    const text = typeof entry.text === 'string' ? entry.text.trim() : ''
    if (!text) continue
    seen.add(id)
    const item = {
      id,
      text,
      at: toIsoDate(entry.at, new Date().toISOString()),
      read: Boolean(entry.read),
    }
    if (entry.modelId) item.modelId = String(entry.modelId)
    if (entry.token) item.token = String(entry.token)
    if (entry.kind) item.kind = String(entry.kind)
    if (entry.url) item.url = String(entry.url)
    items.push(item)
    if (items.length >= MAX_NOTIFICATIONS) break
  }
  return items
}

function writeItems(userId, items) {
  const key = storageKey(userId)
  memoryStore.set(key, items)
  try {
    localStorage.setItem(key, JSON.stringify(items))
  } catch {
    // localStorage недоступен или переполнен — работаем из памяти вкладки
  }
}

function removeItems(userId) {
  const key = storageKey(userId)
  memoryStore.set(key, [])
  try {
    localStorage.removeItem(key)
  } catch {
    // ignore
  }
}

function notify(userId, items) {
  const set = listeners.get(String(userId))
  if (!set) return
  for (const callback of set) {
    try {
      callback(items)
    } catch {
      // ошибка подписчика не должна ломать остальных
    }
  }
}

export function getNotifications(userId) {
  if (!userId) return []
  const key = storageKey(userId)
  let raw = null
  let hasStored = false
  try {
    raw = localStorage.getItem(key)
    hasStored = raw !== null
  } catch {
    hasStored = false
  }
  if (hasStored) {
    let parsed = []
    try {
      parsed = JSON.parse(raw)
    } catch {
      parsed = []
    }
    const items = sanitizeItems(parsed)
    memoryStore.set(key, items)
    return items
  }
  if (memoryStore.has(key)) return memoryStore.get(key)
  return []
}

export function getUnreadCount(userId) {
  return getNotifications(userId).filter((item) => !item.read).length
}

export function subscribeNotifications(userId, callback) {
  if (!userId || typeof callback !== 'function') return () => {}
  const key = String(userId)
  let set = listeners.get(key)
  if (!set) {
    set = new Set()
    listeners.set(key, set)
  }
  set.add(callback)
  callback(getNotifications(key))

  let onStorage = null
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    onStorage = (event) => {
      if (event.key !== storageKey(key)) return
      if (event.newValue == null) {
        memoryStore.set(storageKey(key), [])
        callback([])
        return
      }
      try {
        const items = sanitizeItems(JSON.parse(event.newValue))
        memoryStore.set(storageKey(key), items)
        callback(items)
      } catch {
        // повреждённые данные из другой вкладки игнорируем
      }
    }
    window.addEventListener('storage', onStorage)
  }

  return () => {
    set.delete(callback)
    if (set.size === 0) listeners.delete(key)
    if (onStorage) window.removeEventListener('storage', onStorage)
  }
}

export function pushNotification(userId, item) {
  if (!userId || !item || typeof item !== 'object') return null
  const text = String(item.text ?? item.message ?? '').trim()
  if (!text) return null
  const now = new Date().toISOString()
  const id = item.id != null && String(item.id).trim()
    ? String(item.id).trim()
    : `n-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
  const current = getNotifications(userId)
  const existing = current.find((entry) => entry.id === id)
  if (existing) return existing
  const next = {
    id,
    text,
    at: toIsoDate(item.at, now),
    read: Boolean(item.read),
  }
  if (item.modelId) next.modelId = String(item.modelId)
  if (item.token) next.token = String(item.token)
  if (item.kind) next.kind = String(item.kind)
  if (item.url) next.url = String(item.url)
  const items = [next, ...current].slice(0, MAX_NOTIFICATIONS)
  writeItems(userId, items)
  notify(userId, items)
  return next
}

export function markAllRead(userId) {
  if (!userId) return []
  const current = getNotifications(userId)
  if (!current.some((item) => !item.read)) return current
  const items = current.map((item) => (item.read ? item : { ...item, read: true }))
  writeItems(userId, items)
  notify(userId, items)
  return items
}

export function clearNotifications(userId) {
  if (!userId) return
  removeItems(userId)
  notify(userId, [])
}
