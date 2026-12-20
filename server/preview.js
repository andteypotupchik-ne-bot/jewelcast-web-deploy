import crypto from 'node:crypto'

const PREVIEW_TTL_MS = 30 * 60 * 1000
const MAX_PREVIEW_TOKENS = 500
const previewTokens = new Map()

function cleanup() {
  const now = Date.now()
  for (const [token, item] of previewTokens) {
    if (!item || item.expiresAt <= now) previewTokens.delete(token)
  }
  while (previewTokens.size >= MAX_PREVIEW_TOKENS) {
    const oldest = previewTokens.keys().next().value
    if (oldest === undefined) break
    previewTokens.delete(oldest)
  }
}

export function createPreviewToken({ adminId, modelId }) {
  cleanup()
  const token = `pv_${crypto.randomBytes(24).toString('hex')}`
  const expiresAt = Date.now() + PREVIEW_TTL_MS
  previewTokens.set(token, { adminId, modelId, expiresAt })
  return { token, expiresAt }
}

export function getPreviewToken(token) {
  if (typeof token !== 'string' || !token.startsWith('pv_')) return null
  const item = previewTokens.get(token)
  if (!item) return null
  if (item.expiresAt <= Date.now()) {
    previewTokens.delete(token)
    return null
  }
  return item
}

export function isPreviewToken(token) {
  return Boolean(getPreviewToken(token))
}
