import crypto from 'node:crypto'
import { Transform } from 'node:stream'

const VIEW_SESSION_TTL_MS = 2 * 60 * 60 * 1000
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

export function createViewerSession({ modelId, accessToken, visitorId = '' }) {
  prune()
  const viewerToken = crypto.randomBytes(24).toString('hex')
  viewSessions.set(viewerToken, {
    modelId: String(modelId || ''),
    accessTokenHash: digest(accessToken).toString('hex'),
    visitorId: String(visitorId || ''),
    expiresAt: Date.now() + VIEW_SESSION_TTL_MS,
  })
  return viewerToken
}

export function verifyViewerSession(viewerToken, { modelId, accessToken, visitorId = '' }) {
  if (typeof viewerToken !== 'string' || !/^[a-f0-9]{48}$/.test(viewerToken)) return false
  const item = viewSessions.get(viewerToken)
  if (!item) return false
  if (item.expiresAt <= Date.now()) {
    viewSessions.delete(viewerToken)
    return false
  }
  if (item.modelId !== String(modelId || '')) return false
  if (item.visitorId && item.visitorId !== String(visitorId || '')) return false
  const expected = Buffer.from(item.accessTokenHash, 'hex')
  const actual = digest(accessToken)
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual)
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
