export function sanitizeVisitorId(value) {
  const raw = String(value || '').trim()
  if (!raw || ['__proto__', 'prototype', 'constructor'].includes(raw)) return null
  return /^[A-Za-z0-9][A-Za-z0-9_-]{7,99}$/.test(raw) ? raw : null
}

export function sanitizeImageDataUrl(value, maxLength = 1_500_000) {
  if (typeof value !== 'string' || value.length > maxLength) return null
  if (!/^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/]+={0,2}$/i.test(value)) return null
  return value
}

export function decodeBase64Strict(value, maxBytes) {
  if (typeof value !== 'string') return { error: 'bad_file' }
  const clean = value.trim()
  if (!clean || !/^[A-Za-z0-9+/]+={0,2}$/.test(clean)) return { error: 'bad_file' }
  if (clean.length > Math.ceil((maxBytes * 4) / 3) + 4) return { error: 'too_large' }
  const buffer = Buffer.from(clean, 'base64')
  if (!buffer.length) return { error: 'bad_file' }
  if (buffer.length > maxBytes) return { error: 'too_large' }
  return { buffer }
}

export function looksLikeStl(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 15) return false
  if (buffer.length >= 84) {
    const triangles = buffer.readUInt32LE(80)
    if (triangles > 0 && triangles <= 20_000_000 && 84 + triangles * 50 <= buffer.length) return true
  }
  const head = buffer.subarray(0, Math.min(buffer.length, 4096)).toString('utf8')
  return /^\s*solid\b/i.test(head) && /\bfacet\s+normal\b/i.test(head)
}
