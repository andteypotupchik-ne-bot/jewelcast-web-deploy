import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DATA_DIR = process.env.JEWELCAST_DATA_DIR
  ? path.resolve(process.env.JEWELCAST_DATA_DIR)
  : path.join(__dirname, 'data')
const KEY_FILE = path.join(DATA_DIR, '.jc-secret.key')
const PREFIX = 'enc:v1:'

let cachedKey = null

function loadSecretKey() {
  if (cachedKey) return cachedKey
  const envKey = String(process.env.JEWELCAST_SECRET_KEY || '').trim()
  if (envKey) {
    cachedKey = crypto.createHash('sha256').update(envKey).digest()
    return cachedKey
  }
  try {
    if (fs.existsSync(KEY_FILE)) {
      const raw = fs.readFileSync(KEY_FILE)
      if (raw.length === 32) {
        cachedKey = raw
        return cachedKey
      }
    }
  } catch {
    // Ниже создадим новый ключ: старые зашифрованные значения не расшифруются,
    // но сервер продолжит работать и сгенерирует пароль заново при необходимости.
  }
  const key = crypto.randomBytes(32)
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true })
    fs.writeFileSync(KEY_FILE, key, { mode: 0o600 })
    try {
      fs.chmodSync(KEY_FILE, 0o600)
    } catch {
      // chmod может быть недоступен на Windows
    }
  } catch (error) {
    console.error('Не удалось сохранить ключ шифрования секретов:', error.message)
  }
  cachedKey = key
  return cachedKey
}

export function isEncryptedSecret(value) {
  return typeof value === 'string' && value.startsWith(PREFIX)
}

export function encryptSecret(value) {
  const text = typeof value === 'string' ? value : String(value ?? '')
  if (!text) return null
  const iv = crypto.randomBytes(12)
  const cipher = crypto.createCipheriv('aes-256-gcm', loadSecretKey(), iv)
  const encrypted = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return `${PREFIX}${iv.toString('base64url')}:${tag.toString('base64url')}:${encrypted.toString('base64url')}`
}

export function decryptSecret(value) {
  if (typeof value !== 'string' || !value) return null
  // Значения, записанные до включения шифрования (или в тестовых фикстурах),
  // остаются читаемыми — миграция при старте зашифрует их на диске.
  if (!isEncryptedSecret(value)) return value
  const parts = value.slice(PREFIX.length).split(':')
  if (parts.length !== 3) return null
  try {
    const iv = Buffer.from(parts[0], 'base64url')
    const tag = Buffer.from(parts[1], 'base64url')
    const encrypted = Buffer.from(parts[2], 'base64url')
    if (iv.length !== 12 || tag.length !== 16 || !encrypted.length) return null
    const decipher = crypto.createDecipheriv('aes-256-gcm', loadSecretKey(), iv)
    decipher.setAuthTag(tag)
    return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8')
  } catch {
    return null
  }
}

export function getSharePasswordValue(model) {
  const raw = model?.sharePasswordValue
  if (typeof raw !== 'string' || !raw) return ''
  return decryptSecret(raw) || ''
}

export function setSharePasswordValue(model, plaintext) {
  if (!model || typeof model !== 'object') return
  const text = typeof plaintext === 'string' ? plaintext : String(plaintext ?? '')
  model.sharePasswordValue = text ? encryptSecret(text) : null
}

export function migrateSharePasswords(models) {
  let changed = false
  for (const model of Array.isArray(models) ? models : []) {
    if (!model || typeof model !== 'object') continue
    const value = model.sharePasswordValue
    if (typeof value === 'string' && value && !isEncryptedSecret(value)) {
      model.sharePasswordValue = encryptSecret(value)
      changed = true
    }
  }
  return changed
}
