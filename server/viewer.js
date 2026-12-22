import crypto from 'node:crypto'
import { Transform } from 'node:stream'

const VIEW_SESSION_TTL_MS = 15 * 60 * 1000
const MAX_VIEW_SESSIONS = 50_000
const viewSessions = new Map()

function digest(value) {
  return crypto.createHash('sha256').update(String(value || '')).digest()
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

export function createViewerSession({ modelId, accessToken, visitorId = '', userAgent = '', kind = 'model', cookieSecret = '' }) {
  prune()
  const viewerToken = crypto.randomBytes(24).toString('hex')
  viewSessions.set(viewerToken, {
    modelId: String(modelId || ''),
    accessTokenHash: digest(accessToken).toString('hex'),
    visitorId: String(visitorId || ''),
    userAgentHash: digest(userAgent).toString('hex'),
    kind: kind === 'stones' ? 'stones' : 'model',
    cookieHash: cookieSecret ? digest(cookieSecret).toString('hex') : '',
    expiresAt: Date.now() + VIEW_SESSION_TTL_MS,
  })
  return viewerToken
}

export function verifyViewerSession(viewerToken, { modelId, accessToken, visitorId = '', userAgent = '', kind = 'model', cookieSecret = '', consume = false }) {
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
