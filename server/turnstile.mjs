import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DEFAULT_VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify'
const DEFAULT_ALLOWED_HOSTNAMES = ['jewelcast.by', 'www.jewelcast.by']

function configFilePath() {
  const dataDir = process.env.JEWELCAST_DATA_DIR
    ? path.resolve(process.env.JEWELCAST_DATA_DIR)
    : path.join(__dirname, 'data')
  return path.join(dataDir, 'turnstile.json')
}

function readConfigFile() {
  try {
    const file = configFilePath()
    if (!fs.existsSync(file)) return {}
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    return {
      siteKey: String(parsed.siteKey || '').trim(),
      secretKey: String(parsed.secretKey || '').trim(),
    }
  } catch {
    return {}
  }
}

export function loadTurnstileConfig() {
  const fromFile = readConfigFile()
  const siteKey = String(process.env.TURNSTILE_SITE_KEY || fromFile.siteKey || '').trim().slice(0, 200)
  const secretKey = String(process.env.TURNSTILE_SECRET_KEY || fromFile.secretKey || '').trim().slice(0, 200)
  const verifyUrl = String(process.env.TURNSTILE_VERIFY_URL || DEFAULT_VERIFY_URL).trim() || DEFAULT_VERIFY_URL
  const rawAllowed = String(process.env.TURNSTILE_ALLOWED_HOSTNAMES ?? '').trim()
  const allowedHostnames = (rawAllowed
    ? rawAllowed.split(',')
    : DEFAULT_ALLOWED_HOSTNAMES)
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean)
  return {
    siteKey,
    secretKey,
    verifyUrl,
    allowedHostnames,
    enabled: Boolean(siteKey && secretKey),
  }
}

export async function verifyTurnstileToken({
  token,
  config,
  fetchImpl = fetch,
  timeoutMs = 8000,
}) {
  const value = String(token || '').trim()
  if (!value || value.length > 4096) return { ok: false, errorCodes: ['missing-input-response'] }
  if (!config?.enabled) return { ok: false, unavailable: true, errorCodes: ['not_configured'] }
  const remote = typeof config.verifyUrl === 'string' && /^https?:\/\//i.test(config.verifyUrl)
    ? config.verifyUrl
    : DEFAULT_VERIFY_URL
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), Math.max(1000, Math.min(15000, Number(timeoutMs) || 8000)))
  let response
  try {
    response = await fetchImpl(remote, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ secret: config.secretKey, response: value }).toString(),
      signal: controller.signal,
    })
  } catch (error) {
    return {
      ok: false,
      unavailable: true,
      errorCodes: [error?.name === 'AbortError' ? 'timeout' : 'network_error'],
    }
  } finally {
    clearTimeout(timer)
  }
  if (!response || !response.ok) {
    return { ok: false, unavailable: true, errorCodes: [`http_${response?.status || 0}`] }
  }
  let data = null
  try {
    data = await response.json()
  } catch {
    return { ok: false, unavailable: true, errorCodes: ['invalid_response'] }
  }
  if (!data || data.success !== true) {
    const errorCodes = Array.isArray(data?.['error-codes'])
      ? data['error-codes'].map((item) => String(item)).slice(0, 10)
      : ['verification_failed']
    return { ok: false, errorCodes }
  }
  const hostname = String(data.hostname || '').trim().toLowerCase()
  if (Array.isArray(config.allowedHostnames) && config.allowedHostnames.length > 0) {
    if (!hostname || !config.allowedHostnames.includes(hostname)) {
      return { ok: false, errorCodes: ['hostname_mismatch'] }
    }
  }
  return {
    ok: true,
    hostname,
    action: String(data.action || '').slice(0, 100),
  }
}
