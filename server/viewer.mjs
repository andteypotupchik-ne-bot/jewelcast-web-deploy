import crypto from 'node:crypto'
import { Transform } from 'node:stream'

const VIEW_SESSION_TTL_MS = 15 * 60 * 1000
const LINK_UNLOCK_TTL_MS = 12 * 60 * 60 * 1000
const MAX_VIEW_SESSIONS = 50_000
const viewSessions = new Map()

function digest(value) {
  return crypto.createHash('sha256').update(String(value || '')).digest()
}

function safeHexEqual(left, right) {
  const a = Buffer.from(String(left || ''), 'utf8')
  const b = Buffer.from(String(right || ''), 'utf8')
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}

function prune(now = Date.now()) {
  for (const [key, item] of viewSessions) {
    if (!item || item.expiresAt <= now) viewSessions.delete(key)
  }
  while (viewSessions.size > MAX_VIEW_SESSIONS) {
    const oldest = viewSessions.keys().next().value
    if (oldest === undefined) break
    viewSessions.delete(oldest)
  }
}

export function viewCookieName(accessToken) {
  return `jcv_${digest(accessToken).toString('hex').slice(0, 16)}`
}

export function linkUnlockCookieName(accessToken) {
  return `jcu_${digest(accessToken).toString('hex').slice(0, 16)}`
}

// Отпечаток пароля ссылки: при смене/снятии пароля старые viewer-сессии и
// unlock-cookie перестают действовать без хранения пароля в открытом виде.
export function viewerPasswordTag(passwordSalt = '', passwordHash = '') {
  if (!passwordHash) return ''
  return digest(`${passwordSalt || ''}:${passwordHash}`).toString('hex')
}

export function createLinkUnlockToken(accessToken, {
  passwordSalt = '',
  passwordHash = '',
  now = Date.now(),
  ttlMs = LINK_UNLOCK_TTL_MS,
} = {}) {
  if (!accessToken || !passwordHash) return null
  const safeTtl = Math.max(1000, Number.isFinite(Number(ttlMs)) ? Number(ttlMs) : LINK_UNLOCK_TTL_MS)
  const expiresAt = Math.floor((now + safeTtl) / 1000)
  const key = digest(`${passwordSalt || ''}:${passwordHash}`)
  const mac = crypto.createHmac('sha256', key).update(`unlock|${accessToken}|${expiresAt}`).digest('hex')
  return {
    name: linkUnlockCookieName(accessToken),
    token: `${expiresAt}.${mac}`,
    maxAgeSec: Math.max(1, expiresAt - Math.floor(now / 1000)),
    expiresAt: expiresAt * 1000,
  }
}

export function verifyLinkUnlockToken(rawValue, accessToken, {
  passwordSalt = '',
  passwordHash = '',
  now = Date.now(),
} = {}) {
  if (!accessToken || !passwordHash) return false
  const raw = String(rawValue || '')
  const dot = raw.indexOf('.')
  if (dot <= 0 || dot !== raw.lastIndexOf('.')) return false
  const expText = raw.slice(0, dot)
  const macText = raw.slice(dot + 1)
  if (!/^\d{9,12}$/.test(expText) || !/^[a-f0-9]{64}$/.test(macText)) return false
  const expiresAt = Number(expText)
  if (!Number.isFinite(expiresAt) || expiresAt * 1000 <= Number(now)) return false
  const key = digest(`${passwordSalt || ''}:${passwordHash}`)
  const expected = crypto.createHmac('sha256', key).update(`unlock|${accessToken}|${expText}`).digest('hex')
  return safeHexEqual(expected, macText)
}

export function createViewerSession({ modelId, accessToken, visitorId = '', userAgent = '', kind = 'model', cookieSecret = '', passwordTag = '' }) {
  prune()
  const viewerToken = crypto.randomBytes(24).toString('hex')
  viewSessions.set(viewerToken, {
    modelId: String(modelId || ''),
    accessTokenHash: digest(accessToken).toString('hex'),
    visitorId: String(visitorId || ''),
    userAgentHash: digest(userAgent).toString('hex'),
    kind: kind === 'stones' ? 'stones' : 'model',
    cookieHash: cookieSecret ? digest(cookieSecret).toString('hex') : '',
    passwordTag: String(passwordTag || ''),
    expiresAt: Date.now() + VIEW_SESSION_TTL_MS,
  })
  return viewerToken
}

export function verifyViewerSession(viewerToken, { modelId, accessToken, visitorId = '', userAgent = '', kind = 'model', cookieSecret = '', passwordTag = '', consume = false }) {
  if (typeof viewerToken !== 'string' || !/^[a-f0-9]{48}$/.test(viewerToken)) return false
  const item = viewSessions.get(viewerToken)
  if (!item) return false
  if (item.expiresAt <= Date.now()) {
    viewSessions.delete(viewerToken)
    return false
  }
  if (item.modelId !== String(modelId || '')) return false
  if (item.kind !== (kind === 'stones' ? 'stones' : 'model')) return false
  if (!item.visitorId || item.visitorId !== String(visitorId || '')) return false
  if (item.userAgentHash !== digest(userAgent).toString('hex')) return false
  if (String(item.passwordTag || '') !== String(passwordTag || '')) return false
  if (item.cookieHash) {
    if (!cookieSecret) return false
    const actualCookie = digest(cookieSecret).toString('hex')
    if (actualCookie !== item.cookieHash) return false
  }
  const expected = Buffer.from(item.accessTokenHash, 'hex')
  const actual = digest(accessToken)
  const ok = expected.length === actual.length && crypto.timingSafeEqual(expected, actual)
  // Viewer-токен одноразовый: после выдачи геометрии он сразу погашается,
  // чтобы его нельзя было переиспользовать для повторного скачивания.
  if (ok && consume) viewSessions.delete(viewerToken)
  return ok
}

export function createPreviewMaskStream(viewerToken) {
  let state = (Number.parseInt(String(viewerToken || '').slice(0, 8), 16) >>> 0) || 0x9e3779b9
  return new Transform({
    transform(chunk, encoding, callback) {
      const out = Buffer.allocUnsafe(chunk.length)
      for (let index = 0; index < chunk.length; index += 1) {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0
        out[index] = chunk[index] ^ (state >>> 24)
      }
      callback(null, out)
    },
  })
}
