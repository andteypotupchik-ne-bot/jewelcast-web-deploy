export function isValidEmailAddress(value) {
  const email = String(value || '').trim()
  if (!email || email.length > 254) return false
  const at = email.indexOf('@')
  if (at <= 0 || at !== email.lastIndexOf('@')) return false
  const local = email.slice(0, at)
  const domain = email.slice(at + 1)
  if (local.length > 64 || domain.length > 253) return false
  if (!/^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+$/.test(local)) return false
  if (local.startsWith('.') || local.endsWith('.') || local.includes('..')) return false
  if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/.test(domain)) return false
  return true
}

export function sanitizeVisitorId(value) {
  const raw = String(value || '').trim()
  if (!raw || ['__proto__', 'prototype', 'constructor'].includes(raw)) return null
  return /^[A-Za-z0-9][A-Za-z0-9_-]{7,99}$/.test(raw) ? raw : null
}

function imageSignatureOk(kind, payload) {
  // Проверяем только короткий префикс base64, чтобы не декодировать весь payload
  const buffer = Buffer.from(payload.slice(0, 32), 'base64')
  if (kind === 'png') {
    return buffer.length >= 8
      && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47
      && buffer[4] === 0x0d && buffer[5] === 0x0a && buffer[6] === 0x1a && buffer[7] === 0x0a
  }
  if (kind === 'jpeg' || kind === 'jpg') {
    return buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff
  }
  if (kind === 'webp') {
    return buffer.length >= 12
      && buffer.toString('ascii', 0, 4) === 'RIFF'
      && buffer.toString('ascii', 8, 12) === 'WEBP'
  }
  return false
}

export function sanitizeImageDataUrl(value, maxLength = 1_500_000) {
  if (typeof value !== 'string' || value.length > maxLength) return null
  const match = /^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/]+={0,2})$/i.exec(value)
  if (!match) return null
  const kind = match[1].toLowerCase()
  if (!imageSignatureOk(kind, match[2])) return null
  return value
}

export function sanitizeHttpUrl(value, maxLength = 500) {
  if (typeof value !== 'string') return null
  const raw = value.trim()
  if (!raw || raw.length > maxLength) return null
  for (let index = 0; index < raw.length; index++) {
    const code = raw.charCodeAt(index)
    if (code <= 0x20 || code === 0x7f) return null
  }
  if (!/^https?:\/\//i.test(raw)) return null
  try {
    const parsed = new URL(raw)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
  } catch {
    return null
  }
  return raw
}

export function safeThumbnail(value) {
  if (typeof value !== 'string' || !value || value.length > 1_500_000) return null
  if (
    value.startsWith('/')
    && !value.startsWith('//')
    && !value.includes('..')
    && /^\/[A-Za-z0-9._/-]{1,200}$/.test(value)
  ) {
    return value
  }
  return sanitizeImageDataUrl(value)
}

function cleanTableCell(value, maxLength) {
  let out = ''
  for (const ch of String(value ?? '')) {
    const code = ch.codePointAt(0)
    if (code === 9 || code === 10 || code === 13) out += ' '
    else if (code < 32 || code === 127) continue
    else out += ch
    if (out.length >= maxLength) break
  }
  return out.replace(/\s+/g, ' ').trim()
}

export function sanitizeStonesTable(value, maxRows = 30) {
  if (!Array.isArray(value)) return []
  const rows = []
  for (const item of value) {
    if (rows.length >= maxRows) break
    if (!item || typeof item !== 'object') continue
    const size = cleanTableCell(item.size, 40)
    const count = cleanTableCell(item.count, 20)
    if (!size && !count) continue
    rows.push({ size, count })
  }
  return rows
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

const MAX_STL_TRIANGLES = 3_000_000

function parseFiniteNumber(token) {
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(token)) return null
  const value = Number(token)
  return Number.isFinite(value) ? value : null
}

function validateAsciiStl(buffer, complete = true) {
  let index = 0
  let sawSolid = false
  let ended = false
  let state = 0 // 0 outside facet, 1 expect outer loop, 2 expect vertex/endloop, 3 expect endloop, 4 expect endfacet
  let vertices = 0
  let facets = 0
  let solidOpen = false
  while (index < buffer.length) {
    let end = buffer.indexOf(0x0a, index)
    const lineIncomplete = end === -1
    if (lineIncomplete) end = buffer.length
    if (end - index > 2048) return false
    let lineEnd = end
    if (lineEnd > index && buffer[lineEnd - 1] === 0x0d) lineEnd -= 1
    const raw = buffer.toString('latin1', index, lineEnd).trim()
    index = lineIncomplete ? buffer.length : end + 1
    if (!raw) continue
    if (lineIncomplete && !complete) break
    if (state === 0) {
      const solidMatch = /^solid(?:\s+(.*))?$/i.exec(raw)
      if (solidMatch) {
        if (solidOpen) return false
        solidOpen = true
        sawSolid = true
        ended = false
        continue
      }
      const endSolidMatch = /^endsolid(?:\s+(.*))?$/i.exec(raw)
      if (endSolidMatch) {
        if (!solidOpen) return false
        solidOpen = false
        ended = true
        continue
      }
      if (!solidOpen) return false
      const facetMatch = /^facet\s+normal\s+(\S+)\s+(\S+)\s+(\S+)$/i.exec(raw)
      if (facetMatch) {
        const values = [facetMatch[1], facetMatch[2], facetMatch[3]].map(parseFiniteNumber)
        if (values.some((value) => value === null)) return false
        facets += 1
        if (facets > MAX_STL_TRIANGLES) return false
        state = 1
        continue
      }
      // Прочие строки внутри solid допускаем только как комментарии/атрибуты, но не произвольный мусор
      if (/^(?:#|\/\/)/.test(raw)) continue
      return false
    }
    if (state === 1) {
      if (!/^outer\s+loop$/i.test(raw)) return false
      state = 2
      vertices = 0
      continue
    }
    if (state === 2) {
      const vertexMatch = /^vertex\s+(\S+)\s+(\S+)\s+(\S+)$/i.exec(raw)
      if (vertexMatch) {
        const values = [vertexMatch[1], vertexMatch[2], vertexMatch[3]].map(parseFiniteNumber)
        if (values.some((value) => value === null)) return false
        vertices += 1
        if (vertices > 3) return false
        if (vertices === 3) state = 3
        continue
      }
      if (/^endloop$/i.test(raw) && vertices === 3) {
        state = 4
        continue
      }
      return false
    }
    if (state === 3) {
      if (!/^endloop$/i.test(raw)) return false
      state = 4
      continue
    }
    if (state === 4) {
      if (!/^endfacet$/i.test(raw)) return false
      state = 0
      continue
    }
    return false
  }
  if (!complete) return sawSolid && facets > 0 && state === 0
  return sawSolid && ended && !solidOpen && state === 0 && facets > 0
}

export function looksLikeStl(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 15) return false
  if (buffer.length >= 84) {
    const triangles = buffer.readUInt32LE(80)
    if (triangles > 0 && triangles <= MAX_STL_TRIANGLES && 84 + triangles * 50 === buffer.length) return true
  }
  return validateAsciiStl(buffer, true)
}

// Проверка STL по первым байтам и полному размеру объекта (для прямой загрузки в S3)
export function looksLikeStlPrefix(head, totalSize) {
  if (!Buffer.isBuffer(head) || head.length < 15) return false
  if (!Number.isFinite(totalSize) || totalSize < 15) return false
  if (head.length >= 84 && totalSize >= 84) {
    const triangles = head.readUInt32LE(80)
    if (triangles > 0 && triangles <= MAX_STL_TRIANGLES && 84 + triangles * 50 === totalSize) return true
  }
  const text = head.subarray(0, Math.min(head.length, 4096)).toString('utf8')
  if (!/^\s*solid\b/i.test(text)) return false
  return /\bfacet\s+normal\b/i.test(text) && /\bouter\s+loop\b/i.test(text) && /\bvertex\b/i.test(text)
}
