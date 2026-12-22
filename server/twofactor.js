import crypto from 'node:crypto'

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
const RECOVERY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

export function encodeBase32(buffer) {
  let bits = 0
  let value = 0
  let output = ''
  for (const byte of buffer) {
    value = (value << 8) | byte
    bits += 8
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31]
      bits -= 5
    }
  }
  if (bits > 0) output += BASE32_ALPHABET[(value << (5 - bits)) & 31]
  return output
}

export function decodeBase32(input) {
  const clean = String(input || '').toUpperCase().replace(/[\s=-]+/g, '')
  if (!clean || /[^A-Z2-7]/.test(clean)) return null
  let bits = 0
  let value = 0
  const bytes = []
  for (const char of clean) {
    const index = BASE32_ALPHABET.indexOf(char)
    if (index < 0) return null
    value = (value << 5) | index
    bits += 5
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff)
      bits -= 8
    }
  }
  return Buffer.from(bytes)
}

export function createTwoFactorSecret() {
  return encodeBase32(crypto.randomBytes(20))
}

export function buildOtpAuthUrl({ secret, email, issuer = 'JewelCast' }) {
  const label = encodeURIComponent(`${issuer}:${String(email || 'user')}`)
  const params = new URLSearchParams({
    secret,
    issuer,
    algorithm: 'SHA1',
    digits: '6',
    period: '30',
  })
  return `otpauth://totp/${label}?${params.toString()}`
}

export function hotp(secret, counter, digits = 6) {
  const key = decodeBase32(secret)
  if (!key || key.length === 0) return null
  const message = Buffer.alloc(8)
  message.writeBigUInt64BE(BigInt(counter))
  const digest = crypto.createHmac('sha1', key).update(message).digest()
  const offset = digest[digest.length - 1] & 0x0f
  const binary = ((digest[offset] & 0x7f) << 24)
    | ((digest[offset + 1] & 0xff) << 16)
    | ((digest[offset + 2] & 0xff) << 8)
    | (digest[offset + 3] & 0xff)
  return String(binary % (10 ** digits)).padStart(digits, '0')
}

export function generateTotp(secret, { timestamp = Date.now(), period = 30, digits = 6, offset = 0 } = {}) {
  const counter = Math.floor(timestamp / 1000 / period) + offset
  return hotp(secret, counter, digits)
}

export function findValidTotpStep(secret, code, { timestamp = Date.now(), period = 30, digits = 6, window = 1 } = {}) {
  const clean = String(code || '').replace(/\s+/g, '')
  if (!new RegExp(`^\\d{${digits}}$`).test(clean)) return null
  if (!decodeBase32(secret)) return null
  const provided = Buffer.from(clean, 'utf8')
  const baseCounter = Math.floor(timestamp / 1000 / period)
  for (let offset = -window; offset <= window; offset += 1) {
    const counter = baseCounter + offset
    const expected = hotp(secret, counter, digits)
    if (!expected) continue
    const target = Buffer.from(expected, 'utf8')
    if (provided.length === target.length && crypto.timingSafeEqual(provided, target)) return counter
  }
  return null
}

export function verifyTotp(secret, code, options = {}) {
  return findValidTotpStep(secret, code, options) !== null
}

function randomRecoveryCode() {
  const bytes = crypto.randomBytes(8)
  let raw = ''
  for (const byte of bytes) raw += RECOVERY_ALPHABET[byte % RECOVERY_ALPHABET.length]
  return `${raw.slice(0, 4)}-${raw.slice(4)}`
}

export function generateRecoveryCodes(count = 10) {
  const codes = new Set()
  while (codes.size < count) codes.add(randomRecoveryCode())
  return [...codes]
}

export function normalizeRecoveryCode(value) {
  return String(value || '').toUpperCase().replace(/[^A-Z0-9]/g, '')
}

export function hashRecoveryCode(value) {
  const normalized = normalizeRecoveryCode(value)
  return crypto.createHash('sha256').update(`jewelcast-recovery:${normalized}`).digest('hex')
}

export function hashRecoveryCodes(codes) {
  return codes.map((code) => hashRecoveryCode(code))
}

function timingSafeStringEqual(left, right) {
  const a = Buffer.from(String(left || ''), 'utf8')
  const b = Buffer.from(String(right || ''), 'utf8')
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}

export function findRecoveryCodeHash(user, value) {
  const raw = String(value || '').trim()
  if (!raw) return null
  const hash = hashRecoveryCode(raw)
  for (const stored of user?.twoFactorRecoveryHashes || []) {
    if (timingSafeStringEqual(stored, hash)) return stored
  }
  return null
}

export function verifyUserTwoFactor(user, code) {
  const raw = String(code || '').trim()
  if (!raw) return { ok: false }
  if (/^\d{6}$/.test(raw.replace(/\s+/g, '')) && user?.twoFactorSecret) {
    const step = findValidTotpStep(user.twoFactorSecret, raw)
    if (step !== null) {
      const lastUsed = Number(user.twoFactorLastUsedStep)
      if (Number.isFinite(lastUsed) && lastUsed > 0 && step <= lastUsed) {
        return { ok: false, replay: true }
      }
      return { ok: true, kind: 'totp', step }
    }
  }
  const recoveryHash = findRecoveryCodeHash(user, raw)
  if (recoveryHash) return { ok: true, kind: 'recovery', recoveryHash }
  return { ok: false }
}
