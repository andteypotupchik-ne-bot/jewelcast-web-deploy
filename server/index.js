import express from 'express'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { Transform } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { db, save, saveSoon, publicUser, hydrateFromPostgres, flushRemoteSave, isAdminUser, isOwnerUser, isDemoUser, sanitizePortfolioLinks } from './db.js'
import { initPostgres, isPgReady, pgConfigured, closePool, pingPostgres } from './pg.js'
import { createAdminRouter } from './admin.js'
import { createViewerSession, verifyViewerSession, createPreviewMaskStream, viewCookieName } from './viewer.js'
import { getPreviewToken } from './preview.js'
import { saveUploadFile, ensureLocalFile, deleteUploadFile, getFileStorageBackend } from './files.js'
import { sanitizeVisitorId, sanitizeImageDataUrl, sanitizeHttpUrl, safeThumbnail, sanitizeStonesTable, decodeBase64Strict, looksLikeStl, looksLikeStlPrefix, isValidEmailAddress } from './validation.js'
import { isS3Configured, headS3File, getS3FileRange, presignS3Put } from './s3.js'
import {
  initTelegram,
  ensureTelegramBotInfo,
  getTelegramBotUsername,
  getTelegramStatus,
  getTelegramWebhookSecret,
  getAppUrl,
  isTelegramConfigured,
  notifyNewComment,
  notifyNoEdits,
  sendTelegramMessage,
  sendTestTelegram,
  escapeHtml,
} from './telegram.js'
import { seedDemo, migrateSecurityState } from './seed.js'
import { canDeliverEmail, sendEmail } from './email.js'
import {
  createTwoFactorSecret,
  buildOtpAuthUrl,
  findValidTotpStep,
  verifyUserTwoFactor,
  generateRecoveryCodes,
  hashRecoveryCodes,
} from './twofactor.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.join(__dirname, '..')
const DIST = path.join(ROOT, 'dist')
const PORT = Number(process.env.PORT || 3001)
const isProductionLike = process.env.NODE_ENV === 'production' || Boolean(process.env.RENDER) || Boolean(process.env.RENDER_EXTERNAL_URL)
const DEMO_READONLY = process.env.DEMO_READONLY === '1' || (process.env.DEMO_READONLY !== '0' && isProductionLike)
const HOST = process.env.HOST || (isProductionLike ? '0.0.0.0' : '127.0.0.1')
const SESSION_COOKIE = 'jc_sid'
const SESSION_TTL = 1000 * 60 * 60 * 24 * 30

function envNumber(name, fallback) {
  const raw = String(process.env[name] ?? '').trim()
  if (!raw) return fallback
  const value = Number(raw)
  return Number.isFinite(value) && value >= 0 ? value : fallback
}

const MAX_COMMENTS_PER_MODEL = Math.floor(envNumber('MAX_COMMENTS_PER_MODEL', 2000))
const MAX_MODELS_PER_USER = Math.floor(envNumber('MAX_MODELS_PER_USER', 100))
const MAX_PORTFOLIO_WORKS = Math.max(1, Math.floor(envNumber('MAX_PORTFOLIO_WORKS', 12)))
const MAX_USER_STORAGE_BYTES = Math.floor(envNumber('MAX_USER_STORAGE_MB', 500) * 1024 * 1024)
const DELETED_MODEL_RETENTION_DAYS = Math.max(1, Math.floor(envNumber('DELETED_MODEL_RETENTION_DAYS', 30)))
const MAX_MODEL_SKETCH_BYTES = Math.floor(envNumber('MAX_MODEL_SKETCH_MB', 25) * 1024 * 1024)
const MAX_SKETCH_LENGTH = 600_000
const MAX_AVATAR_LENGTH = 600_000
const MAX_THUMBNAIL_LENGTH = 600_000
const DIRECT_UPLOAD_TTL_MS = Math.max(60_000, envNumber('DIRECT_UPLOAD_TTL_SEC', 30 * 60) * 1000)
const MAX_PENDING_UPLOAD_BYTES = Math.floor(envNumber('MAX_PENDING_UPLOAD_MB', 250) * 1024 * 1024)
const MAX_PENDING_UPLOADS = Math.floor(envNumber('MAX_PENDING_UPLOADS', 64))
const MAX_CONCURRENT_LARGE_UPLOADS = Math.max(1, Math.floor(envNumber('MAX_CONCURRENT_MODEL_UPLOADS', 1)))
const MAX_SESSIONS_PER_USER = Math.max(1, Math.floor(envNumber('MAX_SESSIONS_PER_USER', 50)))
const MAX_STONES_BYTES = Math.floor(envNumber('MAX_STONES_MB', 100) * 1024 * 1024)
const ADMIN_SESSION_TTL = Math.min(
  7 * 24 * 60 * 60 * 1000,
  Math.max(60 * 60 * 1000, Math.floor(envNumber('ADMIN_SESSION_TTL_HOURS', 12) * 60 * 60 * 1000)),
)
const ADMIN_2FA_REQUIRED = process.env.ADMIN_2FA_REQUIRED === '1' || process.env.ADMIN_2FA_REQUIRED === 'true'
  ? true
  : (process.env.ADMIN_2FA_REQUIRED === '0' || process.env.ADMIN_2FA_REQUIRED === 'false' ? false : isProductionLike)
const REGISTRATION_2FA_REQUIRED = process.env.REGISTRATION_2FA_REQUIRED === '1' || process.env.REGISTRATION_2FA_REQUIRED === 'true'
  ? true
  : (process.env.REGISTRATION_2FA_REQUIRED === '0' || process.env.REGISTRATION_2FA_REQUIRED === 'false' ? false : isProductionLike)
const TWO_FACTOR_CHALLENGE_TTL_MS = 5 * 60 * 1000
const TWO_FACTOR_SETUP_TTL_MS = 10 * 60 * 1000
const TWO_FACTOR_MAX_ATTEMPTS = 5
const PENDING_REGISTRATION_TTL_MS = 10 * 60 * 1000
const PENDING_REGISTRATION_MAX_ATTEMPTS = 5

const app = express()
app.disable('x-powered-by')
const trustProxyRaw = String(process.env.TRUST_PROXY ?? '').trim().toLowerCase()
const trustProxyExplicit = trustProxyRaw === '1' || trustProxyRaw === 'true' || trustProxyRaw === 'yes' || trustProxyRaw === 'on'
  ? true
  : (trustProxyRaw === '0' || trustProxyRaw === 'false' || trustProxyRaw === 'no' || trustProxyRaw === 'off' ? false : null)
const trustProxyDefault = isProductionLike && (
  Boolean(process.env.RENDER || process.env.RENDER_EXTERNAL_URL)
  || ['127.0.0.1', 'localhost', '::1'].includes(String(HOST).toLowerCase())
)
app.set('trust proxy', (trustProxyExplicit ?? trustProxyDefault) ? 1 : false)

let sentry = null
const metrics = {
  startedAt: Date.now(),
  requests: 0,
  apiRequests: 0,
  errors: 0,
  apiErrors: 0,
  byStatus: {},
}
const requestIdPattern = /^[A-Za-z0-9._-]{8,64}$/

function redactLogPath(pathname) {
  return String(pathname || '').replace(/^\/api\/public\/[^/]+/i, '/api/public/:token')
}

app.use((req, res, next) => {
  const startedAt = Date.now()
  const incomingId = String(req.headers['x-request-id'] || '')
  const requestId = requestIdPattern.test(incomingId) ? incomingId : crypto.randomUUID()
  req.requestId = requestId
  res.setHeader('X-Request-Id', requestId)
  const isApi = req.path.toLowerCase().startsWith('/api')
  metrics.requests += 1
  if (isApi) metrics.apiRequests += 1
  res.on('finish', () => {
    const ms = Date.now() - startedAt
    const status = res.statusCode
    metrics.byStatus[status] = (metrics.byStatus[status] || 0) + 1
    if (status >= 500) {
      metrics.errors += 1
      if (isApi) metrics.apiErrors += 1
    }
    const important = status >= 400 || ms >= 1500 || (isApi && req.method !== 'GET') || process.env.LOG_REQUESTS === '1'
    if (important) {
      console.log(`[req] ${requestId} ${req.method} ${redactLogPath(req.path)} ${status} ${ms}ms`)
    }
  })
  next()
})

function getUploadConnectOrigin() {
  if (!isS3Configured()) return ''
  const endpoint = String(process.env.S3_ENDPOINT || '').trim()
  if (endpoint) {
    try {
      return new URL(endpoint).origin
    } catch {
      return ''
    }
  }
  const bucket = String(process.env.S3_BUCKET || '').trim()
  const region = String(process.env.S3_REGION || 'us-east-1').trim()
  return `https://${bucket}.s3.${region}.amazonaws.com`
}

const uploadConnectOrigin = getUploadConnectOrigin()

let cspFileCache = { mtimeMs: -1, size: -1, hashes: null }
let cspPolicyCache = { checkedAt: 0, value: '' }

function cspAssetHashes() {
  try {
    const htmlPath = path.join(DIST, 'index.html')
    if (!fs.existsSync(htmlPath)) return { scripts: [], styles: [] }
    const stat = fs.statSync(htmlPath)
    if (cspFileCache.hashes && cspFileCache.mtimeMs === stat.mtimeMs && cspFileCache.size === stat.size) {
      return cspFileCache.hashes
    }
    const html = fs.readFileSync(htmlPath, 'utf8')
    const hash = (value) => `'sha256-${crypto.createHash('sha256').update(value).digest('base64')}'`
    const scripts = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map((match) => hash(match[1]))
    const styles = [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((match) => hash(match[1]))
    const hashes = { scripts: [...new Set(scripts)], styles: [...new Set(styles)] }
    cspFileCache = { mtimeMs: stat.mtimeMs, size: stat.size, hashes }
    return hashes
  } catch (error) {
    console.error('Не удалось вычислить CSP-хеши dist/index.html:', error.message)
    return { scripts: [], styles: [] }
  }
}

function currentContentSecurityPolicy() {
  const now = Date.now()
  if (cspPolicyCache.value && now - cspPolicyCache.checkedAt < 1000) return cspPolicyCache.value
  const hashes = cspAssetHashes()
  const scriptCsp = hashes.scripts.length
    ? `'self' ${hashes.scripts.join(' ')}`
    : "'self'"
  const styleCsp = hashes.styles.length
    ? `'self' ${hashes.styles.join(' ')}`
    : "'self'"
  const value = [
    "default-src 'self'",
    `script-src ${scriptCsp}`,
    `style-src ${styleCsp}`,
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    `connect-src 'self' blob:${uploadConnectOrigin ? ` ${uploadConnectOrigin}` : ''}`,
    "worker-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ')
  cspPolicyCache = { checkedAt: now, value }
  return value
}

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('X-Frame-Options', 'DENY')
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin')
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()')
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin')
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
  res.setHeader('Content-Security-Policy', currentContentSecurityPolicy())
  if (isProductionLike || process.env.COOKIE_SECURE === '1') {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains')
  }
  if (String(req.path || '').toLowerCase().startsWith('/api')) res.setHeader('Cache-Control', 'no-store')
  if (String(req.path || '').toLowerCase().startsWith('/api/public')) {
    res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive, nosnippet')
  }
  next()
})

// CSRF defense in depth: SameSite=Lax cookie + reject foreign Origin/Sec-Fetch-Site on mutating API calls
app.use('/api', (req, res, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next()
  if (String(req.headers['sec-fetch-site'] || '').toLowerCase() === 'cross-site') {
    return res.status(403).json({ error: 'bad_origin', message: 'Запрос с недопустимого источника' })
  }
  const origin = req.headers.origin
  if (origin) {
    try {
      const parsed = new URL(origin)
      if (parsed.host !== req.headers.host) {
        return res.status(403).json({ error: 'bad_origin', message: 'Запрос с недопустимого источника' })
      }
    } catch {
      return res.status(403).json({ error: 'bad_origin', message: 'Некорректный Origin' })
    }
  }
  next()
})

// Демо-аккаунт с публично известным паролем в production доступен только для чтения
app.use((req, res, next) => {
  if (!DEMO_READONLY || ['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next()
  const pathname = String(req.path || '').toLowerCase()
  if (!pathname.startsWith('/api/')) return next()
  const trickyPath = pathname.includes('..')
    || pathname.includes('\\')
    || pathname.includes('//')
    || pathname.includes('%2e')
    || pathname.includes('%2f')
    || pathname.includes('%5c')
  if (
    !trickyPath
    && (
      pathname.startsWith('/api/auth/')
      || pathname.startsWith('/api/public/')
      || pathname.startsWith('/api/telegram/')
    )
  ) {
    return next()
  }
  const user = currentUser(req)
  if (isDemoUser(user)) {
    return res.status(403).json({
      error: 'demo_readonly',
      message: 'Демо-аккаунт доступен только для просмотра. Зарегистрируйте свой кабинет, чтобы вносить изменения.',
    })
  }
  next()
})

const jsonSmall = express.json({ limit: '4mb' })
// В production с S3/R2 браузер грузит STL напрямую; большой base64-JSON оставляем только для локального фолбэка
const jsonUpload = express.json({ limit: isS3Configured() ? '12mb' : '280mb' })
const jsonStones = express.json({ limit: isS3Configured() ? '12mb' : '180mb' })
app.use((req, res, next) => {
  // Большой JSON принимаем только у авторизованных загрузок модели и STL камней (после requireUser)
  const normalized = req.path.replace(/\/+$/, '').toLowerCase()
  if (req.method === 'POST' && normalized === '/api/models') return next()
  if (req.method === 'POST' && /^\/api\/models\/[^/]+\/stones$/.test(normalized)) return next()
  // Дешёвый pre-body лимит для анонимных auth/public JSON, чтобы парсер не молотил тело впустую
  if (req.method === 'POST' && normalized.startsWith('/api/auth/')
    && !checkRateLimit(`prebody-auth:${req.ip}`, 300, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'rate_limited', message: 'Слишком много запросов. Попробуйте позже.' })
  }
  if (req.method === 'POST' && normalized.startsWith('/api/public/')
    && !checkRateLimit(`prebody-public:${req.ip}`, 600, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'rate_limited', message: 'Слишком много запросов. Попробуйте позже.' })
  }
  return jsonSmall(req, res, next)
})

/* ------------------------------- helpers ------------------------------- */

const modelStreams = new Map()
const ownerModelStreams = new Map()
const userStreams = new Map()
const rateBuckets = new Map()
const pendingUploads = new Map()
const uploadLocks = new Set()
const stonesLocks = new Set()
const activeLargeUploads = new Set()
const portfolioUploadLocks = new Set()
const twoFactorChallenges = new Map()
const pendingRegistrations = new Map()
const DUMMY_PASSWORD_SALT = '00000000000000000000000000000000'
const DUMMY_PASSWORD_HASH = crypto.scryptSync('dummy-password', DUMMY_PASSWORD_SALT, 64).toString('hex')

function pruneRateBuckets(now) {
  if (rateBuckets.size < 5000) return
  for (const [key, bucket] of rateBuckets) {
    if (now - bucket.startedAt > 60 * 60 * 1000) rateBuckets.delete(key)
  }
  // Жёсткий потолок памяти: при флуде уникальными ключами сбрасываем самые старые
  while (rateBuckets.size > 50_000) {
    const oldest = rateBuckets.keys().next().value
    if (oldest === undefined) break
    rateBuckets.delete(oldest)
  }
}

function checkRateLimit(key, limit, windowMs) {
  const now = Date.now()
  pruneRateBuckets(now)
  const bucket = rateBuckets.get(key)
  if (!bucket || now - bucket.startedAt > windowMs) {
    rateBuckets.set(key, { startedAt: now, count: 1 })
    return true
  }
  bucket.count += 1
  if (bucket.count > limit) return false
  return true
}

function isRateLimited(key, limit, windowMs) {
  const bucket = rateBuckets.get(key)
  if (!bucket) return false
  if (Date.now() - bucket.startedAt > windowMs) {
    rateBuckets.delete(key)
    return false
  }
  return bucket.count >= limit
}

function recordRateLimitFailure(key, windowMs) {
  const now = Date.now()
  pruneRateBuckets(now)
  const bucket = rateBuckets.get(key)
  if (!bucket || now - bucket.startedAt > windowMs) {
    rateBuckets.set(key, { startedAt: now, count: 1 })
    return
  }
  bucket.count += 1
}

function refundRateLimit(key) {
  const bucket = rateBuckets.get(key)
  if (bucket && bucket.count > 0) bucket.count -= 1
}

// Атомарно резервирует попытку во всех бакетах до await scrypt, чтобы
// параллельный залп не обошёл лимит; успешная проверка возвращает слот.
function reserveRateLimitAttempt(checks, windowMs) {
  const reserved = []
  let allowed = true
  for (const [key, limit] of checks) {
    if (checkRateLimit(key, limit, windowMs)) {
      reserved.push(key)
    } else {
      allowed = false
    }
  }
  if (!allowed) {
    for (const key of reserved) refundRateLimit(key)
    return null
  }
  return reserved
}

function sessionKey(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex')
}

function sessionTtlMs(session, user = undefined) {
  const admin = user === undefined
    ? session?.adminSession === true
    : (user ? isAdminUser(user) : (session?.adminSession === true))
  return admin ? ADMIN_SESSION_TTL : SESSION_TTL
}

function sessionExpiresAt(session, user = undefined) {
  const created = session?.createdAt ? new Date(session.createdAt).getTime() : NaN
  if (!Number.isFinite(created)) return 0
  return created + sessionTtlMs(session, user)
}

function modelUploadGate(req, res, next) {
  if (!checkRateLimit(`model-create:${req.user.id}`, 300, 60 * 60 * 1000)) {
    return res.status(429).json({ error: 'rate_limited', message: 'Слишком много загрузок. Попробуйте позже.' })
  }
  if (uploadLocks.has(req.user.id)) {
    return res.status(409).json({ error: 'upload_in_progress', message: 'Дождитесь завершения текущей загрузки модели' })
  }
  if (activeLargeUploads.size >= MAX_CONCURRENT_LARGE_UPLOADS) {
    return res.status(429).json({ error: 'too_many_uploads', message: 'Слишком много одновременных загрузок. Попробуйте позже.' })
  }
  uploadLocks.add(req.user.id)
  activeLargeUploads.add(req.user.id)
  let released = false
  const release = () => {
    if (released) return
    released = true
    uploadLocks.delete(req.user.id)
    activeLargeUploads.delete(req.user.id)
  }
  req.releaseModelUpload = release
  res.on('finish', release)
  res.on('close', release)
  next()
}

function stonesUploadGate(req, res, next) {
  const model = db.models.find((m) => m.id === req.params.id && m.ownerId === req.user.id && !m.deletedAt)
  if (!model) return res.status(404).json({ error: 'not_found' })
  if (!checkRateLimit(`stones-upload:${req.user.id}`, 60, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'rate_limited', message: 'Слишком много загрузок камней. Попробуйте позже.' })
  }
  if (uploadLocks.has(req.user.id)) {
    return res.status(409).json({ error: 'upload_in_progress', message: 'Дождитесь завершения другой загрузки' })
  }
  if (stonesLocks.has(model.id)) {
    return res.status(409).json({ error: 'upload_in_progress', message: 'Дождитесь завершения операции с камнями' })
  }
  if (activeLargeUploads.size >= MAX_CONCURRENT_LARGE_UPLOADS) {
    return res.status(429).json({ error: 'too_many_uploads', message: 'Слишком много одновременных загрузок. Попробуйте позже.' })
  }
  uploadLocks.add(req.user.id)
  stonesLocks.add(model.id)
  activeLargeUploads.add(req.user.id)
  req.stonesModel = model
  let released = false
  const release = () => {
    if (released) return
    released = true
    uploadLocks.delete(req.user.id)
    stonesLocks.delete(model.id)
    activeLargeUploads.delete(req.user.id)
  }
  req.releaseStonesUpload = release
  res.on('finish', release)
  res.on('close', release)
  next()
}

function pruneSessions() {
  const now = Date.now()
  let removed = 0
  const userById = new Map((db.users || []).map((user) => [user.id, user]))
  for (const [key, session] of Object.entries(db.sessions)) {
    const created = session?.createdAt ? new Date(session.createdAt).getTime() : NaN
    // Удаляем истёкшие, повреждённые и устаревшие сессии в старом формате (без хеша токена)
    if (!/^[0-9a-f]{64}$/.test(key) || !Number.isFinite(created) || now - created > sessionTtlMs(session, userById.get(session?.userId))) {
      delete db.sessions[key]
      removed += 1
    }
  }
  return removed
}

function attachStream(map, key, req, res, options = {}) {
  if (req.destroyed || res.destroyed || res.writableEnded) return false
  const { maxTotal = 200, maxPerIp = 0, userId = '', sessionToken = '', expiresAt = 0, visitorId = '' } = options
  const existing = map.get(key)
  if (existing && existing.size >= maxTotal) return false
  const ip = String(req.ip || '')
  if (existing && maxPerIp > 0) {
    let sameIp = 0
    for (const client of existing) {
      if (client.ip === ip) sameIp += 1
    }
    if (sameIp >= maxPerIp) return false
  }
  let set = existing
  if (!set) {
    set = new Set()
    map.set(key, set)
  }
  const client = {
    res,
    ip,
    userId: String(userId || ''),
    sessionToken: String(sessionToken || ''),
    visitorId: String(visitorId || ''),
    cleanup: null,
  }
  const socket = req.socket
  const teardown = [
    [req, 'close'],
    [req, 'aborted'],
    [req, 'error'],
    [res, 'close'],
    [res, 'error'],
  ]
  let cleaned = false
  let heartbeat = null
  let expiryTimer = null
  const onClose = () => cleanup()
  const cleanup = () => {
    if (cleaned) return
    cleaned = true
    if (heartbeat) clearInterval(heartbeat)
    if (expiryTimer) clearTimeout(expiryTimer)
    set.delete(client)
    if (set.size === 0 && map.get(key) === set) map.delete(key)
    for (const [target, event] of teardown) {
      try {
        if (typeof target.off === 'function') target.off(event, onClose)
        else target.removeListener?.(event, onClose)
      } catch {
        // ignore
      }
    }
    if (socket) {
      try {
        if (typeof socket.off === 'function') socket.off('error', onClose)
        else socket.removeListener?.('error', onClose)
      } catch {
        // ignore
      }
    }
  }
  client.cleanup = cleanup
  set.add(client)
  for (const [target, event] of teardown) target.on?.(event, onClose)
  socket?.on?.('error', onClose)
  try {
    res.setHeader('Content-Type', 'text/event-stream')
    res.setHeader('Cache-Control', 'no-store, no-transform')
    res.setHeader('Connection', 'keep-alive')
    res.setHeader('X-Accel-Buffering', 'no')
    res.flushHeaders?.()
    res.write('data: {"kind":"connected"}\n\n')
  } catch {
    cleanup()
    return false
  }
  heartbeat = setInterval(() => {
    try {
      res.write(': ping\n\n')
    } catch {
      cleanup()
      try { res.end() } catch { /* ignore */ }
    }
  }, 25_000)
  heartbeat.unref?.()
  const expiryMs = Number(expiresAt)
  if (Number.isFinite(expiryMs) && expiryMs > 0) {
    const scheduleExpiry = () => {
      const remaining = expiryMs - Date.now()
      if (remaining <= 0) {
        try {
          res.end()
        } catch {
          // соединение уже закрыто
        }
        cleanup()
        return
      }
      // setTimeout не поддерживает задержки больше 2^31-1 мс (~24.8 дня), а обычная сессия живёт 30 дней
      expiryTimer = setTimeout(scheduleExpiry, Math.min(remaining, 2_000_000_000))
      expiryTimer.unref?.()
    }
    scheduleExpiry()
  }
  return true
}

function broadcast(map, key, payload) {
  const set = map.get(key)
  if (!set || set.size === 0) return
  const chunk = `data: ${JSON.stringify(payload)}\n\n`
  for (const client of Array.from(set)) {
    if (client.res.writableEnded || client.res.destroyed) {
      try { client.cleanup?.() } catch { set.delete(client) }
      continue
    }
    try {
      client.res.write(chunk)
    } catch {
      try { client.cleanup?.() } catch { set.delete(client) }
    }
  }
  if (set.size === 0 && map.get(key) === set) map.delete(key)
}

function closeStreamClients(set, predicate) {
  if (!set) return
  for (const client of Array.from(set)) {
    if (predicate && !predicate(client)) continue
    try {
      client.res.end()
    } catch {
      // уже закрыто
    }
    try {
      client.cleanup?.()
    } catch {
      // уже очищено
    }
  }
}

function closeStreamSet(map, key) {
  const set = map.get(key)
  if (!set) return
  closeStreamClients(set)
  set.clear()
  map.delete(key)
}

// Закрывает приватные SSE-потоки пользователя: все сессии или только одну (при выходе).
function closeUserAuthStreams(userId, sessionToken = '') {
  if (!userId) return
  const matches = (client) => (
    client.userId === userId && (!sessionToken || client.sessionToken === sessionToken)
  )
  const userSet = userStreams.get(userId)
  if (userSet) closeStreamClients(userSet, matches)
  for (const set of Array.from(ownerModelStreams.values())) {
    closeStreamClients(set, matches)
  }
  // Закрываем также preview/иные привязанные к пользователю клиенты публичных потоков
  for (const set of Array.from(modelStreams.values())) {
    closeStreamClients(set, (client) => (
      Boolean(client.userId) && client.userId === userId && (!sessionToken || client.sessionToken === sessionToken)
    ))
  }
}

function closeModelStreams(modelId) {
  if (!modelId) return
  closeStreamSet(modelStreams, modelId)
}

function broadcastModel(model, payload, options = {}) {
  if (!model) return
  const data = { ...payload, modelId: model.id, modelName: model.name }
  if (isLinkAlive(model)) {
    const publicData = options.publicPayload
      ? { ...options.publicPayload, modelId: model.id, modelName: model.name }
      : data
    broadcast(modelStreams, model.id, publicData)
  } else {
    // Ссылку отозвали, удалили или у неё истёк срок — закрываем публичные SSE-подписки
    closeStreamSet(modelStreams, model.id)
  }
  broadcast(ownerModelStreams, model.id, data)
  if (model.ownerId) broadcast(userStreams, model.ownerId, data)
}

function subscribeUser(userId, req, res, options = {}) {
  return attachStream(userStreams, userId, req, res, { maxTotal: 20, ...options })
}

/* --------------------------- public link access ------------------------- */

function isLinkExpired(model) {
  if (!model?.shareExpiresAt) return false
  const time = new Date(model.shareExpiresAt).getTime()
  return Number.isFinite(time) && time < Date.now()
}

async function linkPasswordOk(req, model) {
  if (!model?.sharePasswordHash && !model?.sharePasswordSalt) return true
  if (!model?.sharePasswordHash || !model?.sharePasswordSalt) return false
  const password = String(req.headers['x-link-password'] || '')
  if (!password || password.length > 100) return false
  return checkPassword(password, { salt: model.sharePasswordSalt, passwordHash: model.sharePasswordHash })
}

async function checkPublicAccess(req, res, model) {
  const token = req.params.token
  const preview = getPreviewToken(token)
  if (preview) {
    const session = currentSession(req)
    const viewer = session ? db.users.find((user) => user.id === session.userId) : null
    const twoFactorOk = !ADMIN_2FA_REQUIRED || Boolean(
      session?.twoFactorAt && twoFactorEnabled(viewer),
    )
    if (!model || !viewer || viewer.blocked || !isAdminUser(viewer) || !twoFactorOk || viewer.id !== preview.adminId || model.id !== preview.modelId) {
      res.status(403).json({ error: 'admin_preview_forbidden', message: 'Предпросмотр доступен только администратору' })
      return false
    }
    req.publicAccess = 'preview'
    return true
  }
  const owner = model?.ownerId ? db.users.find((user) => user.id === model.ownerId) : null
  if (owner?.blocked) {
    res.status(404).json({ error: 'not_found', message: 'Ссылка недействительна или модель удалена' })
    return false
  }
  if (isPortfolioToken(token)) {
    if (!model || !model.portfolioVisible || model.deletedAt) {
      res.status(404).json({ error: 'not_found', message: 'Модель не найдена в портфолио' })
      return false
    }
    req.publicAccess = 'portfolio'
    return true
  }
  const isShareToken = Boolean(model && model.shareToken && model.shareToken === token)
  if (!isShareToken || !isLinkAlive(model)) {
    if (isShareToken && model && !model.deletedAt && model.shareFinishedAt && !isLinkExpired(model)) {
      res.status(404).json({
        error: 'link_finished',
        message: 'Клиент нажал «Всё готово» — ссылка закрыта. Для новых правок попросите дизайнера создать новую ссылку.',
      })
      return false
    }
    res.status(404).json({
      error: 'not_found',
      message: isShareToken && isLinkExpired(model) ? 'Срок действия ссылки истёк' : 'Ссылка недействительна или модель удалена',
    })
    return false
  }
  req.publicAccess = 'share'
  if (!model.sharePasswordHash && !model.sharePasswordSalt) return true
  if (!model.sharePasswordHash || !model.sharePasswordSalt) {
    res.status(403).json({ error: 'link_damaged', message: 'Защита ссылки повреждена — попросите дизайнера создать новую' })
    return false
  }
  const provided = String(req.headers['x-link-password'] || '')
  if (!provided) {
    res.status(401).json({ error: 'password_required', message: 'Ссылка защищена паролем' })
    return false
  }
  // Счётчик попыток резервируется до await scrypt — параллельный залп не обходит лимит.
  const windowMs = 10 * 60 * 1000
  const reserved = reserveRateLimitAttempt([
    [`link-password-ip-model:${model.id}:${req.ip}`, 25],
    [`link-password-ip:${req.ip}`, 120],
    [`link-password-model:${model.id}`, 300],
  ], windowMs)
  if (!reserved) {
    res.status(429).json({ error: 'rate_limited', message: 'Слишком много попыток ввода пароля. Попробуйте позже.' })
    return false
  }
  if (!(await linkPasswordOk(req, model))) {
    res.status(401).json({ error: 'bad_password', message: 'Неверный пароль' })
    return false
  }
  for (const key of reserved) refundRateLimit(key)
  return true
}

function parseCookies(header = '') {
  const out = Object.create(null)
  for (const part of header.split(';')) {
    const idx = part.indexOf('=')
    if (idx < 0) continue
    const key = part.slice(0, idx).trim()
    const value = part.slice(idx + 1).trim()
    if (!key) continue
    try {
      out[key] = decodeURIComponent(value)
    } catch {
      // некорректная cookie — игнорируем
    }
  }
  return out
}

function createSession(userId, options = {}) {
  const token = crypto.randomBytes(32).toString('hex')
  pruneSessions()
  const owned = Object.entries(db.sessions).filter(([, session]) => session?.userId === userId)
  if (owned.length >= MAX_SESSIONS_PER_USER) {
    owned.sort((a, b) => new Date(a[1].createdAt).getTime() - new Date(b[1].createdAt).getTime())
    const evicted = owned.slice(0, owned.length - MAX_SESSIONS_PER_USER + 1)
    for (const [key] of evicted) {
      delete db.sessions[key]
      closeUserAuthStreams(userId, key)
    }
  }
  const user = db.users.find((item) => item.id === userId)
  const session = { userId, createdAt: new Date().toISOString() }
  if (user && isAdminUser(user)) session.adminSession = true
  if (options.twoFactor) session.twoFactorAt = new Date().toISOString()
  db.sessions[sessionKey(token)] = session
  saveSoon()
  return token
}

function currentSession(req) {
  const raw = parseCookies(req.headers.cookie || '')[SESSION_COOKIE]
  if (!raw) return null
  const token = sessionKey(raw)
  const session = db.sessions[token]
  if (!session) return null
  const created = new Date(session.createdAt).getTime()
  const user = db.users.find((item) => item.id === session.userId) || null
  if (!Number.isFinite(created) || Date.now() - created > sessionTtlMs(session, user)) {
    delete db.sessions[token]
    saveSoon()
    closeUserAuthStreams(session.userId, token)
    return null
  }
  const admin = Boolean(user && isAdminUser(user))
  if (admin && session.adminSession !== true) {
    session.adminSession = true
    saveSoon()
  } else if (!admin && session.adminSession === true) {
    delete session.adminSession
    saveSoon()
  }
  return { token, ...session }
}

function currentUser(req) {
  const session = currentSession(req)
  if (!session) return null
  const user = db.users.find((u) => u.id === session.userId) || null
  if (user?.blocked) {
    delete db.sessions[session.token]
    saveSoon()
    closeUserAuthStreams(user.id, session.token)
    return null
  }
  return user
}

function rotateUserSession(res, userId, options = {}) {
  for (const [token, session] of Object.entries(db.sessions || {})) {
    if (session?.userId === userId) delete db.sessions[token]
  }
  closeUserAuthStreams(userId)
  const token = createSession(userId, options)
  setSessionCookie(res, token)
  return token
}

function requireUser(req, res, next) {
  const user = currentUser(req)
  if (!user) return res.status(401).json({ error: 'unauthorized', message: 'Нужно войти в аккаунт' })
  req.user = user
  const session = currentSession(req)
  req.session = session
  req.sessionToken = session?.token || ''
  next()
}

function requireAdmin(req, res, next) {
  if (!req.user || !isAdminUser(req.user)) {
    return res.status(403).json({ error: 'admin_required', message: 'Недостаточно прав' })
  }
  if (ADMIN_2FA_REQUIRED) {
    if (!twoFactorEnabled(req.user)) {
      return res.status(403).json({
        error: 'two_factor_setup_required',
        message: 'Для доступа к админ-панели включите двухфакторную аутентификацию в профиле.',
      })
    }
    if (!req.session?.twoFactorAt) {
      return res.status(403).json({
        error: 'two_factor_required',
        message: 'Подтвердите вход кодом двухфакторной аутентификации.',
      })
    }
  }
  next()
}

function pruneTwoFactorChallenges(now = Date.now()) {
  for (const [key, challenge] of twoFactorChallenges) {
    if (!challenge || challenge.expiresAt <= now) twoFactorChallenges.delete(key)
  }
  while (twoFactorChallenges.size >= 10_000) {
    const oldest = twoFactorChallenges.keys().next().value
    if (oldest === undefined) break
    twoFactorChallenges.delete(oldest)
  }
}

function prunePendingRegistrations(now = Date.now()) {
  for (const [key, pending] of pendingRegistrations) {
    if (!pending || pending.expiresAt <= now) pendingRegistrations.delete(key)
  }
  while (pendingRegistrations.size >= 1000) {
    const oldest = pendingRegistrations.keys().next().value
    if (oldest === undefined) break
    pendingRegistrations.delete(oldest)
  }
}

function createPendingRegistration({ email, name, salt, passwordHash }) {
  prunePendingRegistrations()
  for (const [key, pending] of pendingRegistrations) {
    if (pending?.email === email) pendingRegistrations.delete(key)
  }
  const token = crypto.randomBytes(32).toString('hex')
  const code = generateEmailOtp()
  const now = Date.now()
  pendingRegistrations.set(hashToken(token), {
    email,
    name,
    salt,
    passwordHash,
    codeHash: hashToken(`register-2fa:${token}:${code}`),
    createdAt: now,
    expiresAt: now + PENDING_REGISTRATION_TTL_MS,
    attempts: 0,
  })
  return { token, code }
}

function revokeUserPendingSecrets(user) {
  if (!user) return
  delete user.resetTokenHash
  delete user.resetTokenExpiresAt
  delete user.verifyTokenHash
  delete user.verifyTokenExpiresAt
  user.telegramLinkCode = null
  user.telegramLinkCodeExpiresAt = null
  delete user.twoFactorPendingSecret
  delete user.twoFactorPendingExpiresAt
  delete user.twoFactorEmailPendingHash
  delete user.twoFactorEmailPendingExpiresAt
  delete user.twoFactorEmailDisableHash
  delete user.twoFactorEmailDisableExpiresAt
  for (const [key, challenge] of twoFactorChallenges) {
    if (challenge?.userId === user.id) twoFactorChallenges.delete(key)
  }
  for (const [key, pending] of pendingRegistrations) {
    if (pending?.email === user.email) pendingRegistrations.delete(key)
  }
}

function createTwoFactorChallenge(userId, options = {}) {
  pruneTwoFactorChallenges()
  const token = crypto.randomBytes(32).toString('hex')
  const now = Date.now()
  const method = options.method === 'email' ? 'email' : 'totp'
  twoFactorChallenges.set(hashToken(token), {
    userId,
    method,
    emailCodeHash: method === 'email' ? hashToken(`email-2fa:${token}:${options.emailCode || ''}`) : '',
    createdAt: now,
    expiresAt: now + TWO_FACTOR_CHALLENGE_TTL_MS,
    attempts: 0,
  })
  return token
}

function twoFactorMethod(user) {
  if (!user?.twoFactorEnabledAt) return null
  if (user.twoFactorMethod === 'email') return 'email'
  if (user.twoFactorSecret) return 'totp'
  return null
}

function twoFactorEnabled(user) {
  return Boolean(twoFactorMethod(user))
}

function generateEmailOtp() {
  return String(crypto.randomInt(0, 1_000_000)).padStart(6, '0')
}

function publicTwoFactorStatus(user) {
  return {
    enabled: twoFactorEnabled(user),
    method: twoFactorMethod(user),
    recoveryCodesLeft: Array.isArray(user?.twoFactorRecoveryHashes) ? user.twoFactorRecoveryHashes.length : 0,
  }
}

function markAdminSessions(userId) {
  let changed = false
  for (const session of Object.values(db.sessions || {})) {
    if (session?.userId === userId && session.adminSession !== true) {
      session.adminSession = true
      changed = true
    }
  }
  return changed
}

function cookieSecureFlag() {
  const explicit = String(process.env.COOKIE_SECURE ?? '').trim().toLowerCase()
  if (['0', 'false', 'no', 'off'].includes(explicit)) return ''
  if (['1', 'true', 'yes', 'on'].includes(explicit)) return '; Secure'
  return isProductionLike ? '; Secure' : ''
}

function setSessionCookie(res, token) {
  res.setHeader(
    'Set-Cookie',
    `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(SESSION_TTL / 1000)}${cookieSecureFlag()}`,
  )
}

function clearSessionCookie(res) {
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${cookieSecureFlag()}`)
}

function scryptAsync(password, salt) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(String(password), String(salt), 64, (error, derivedKey) => {
      if (error) reject(error)
      else resolve(derivedKey)
    })
  })
}

async function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const derived = await scryptAsync(password, salt)
  return { salt, hash: derived.toString('hex') }
}

async function checkPassword(password, user) {
  if (!user?.salt || !user?.passwordHash) return false
  let derived
  try {
    derived = await scryptAsync(password, user.salt)
  } catch {
    return false
  }
  const expected = Buffer.from(String(user.passwordHash), 'hex')
  return expected.length === derived.length && crypto.timingSafeEqual(expected, derived)
}

async function verifyLoginPassword(password, user) {
  if (!user) {
    await checkPassword(password, { salt: DUMMY_PASSWORD_SALT, passwordHash: DUMMY_PASSWORD_HASH })
    return false
  }
  return checkPassword(password, user)
}

function safeSecretEqual(a, b) {
  const left = Buffer.from(String(a || ''))
  const right = Buffer.from(String(b || ''))
  return left.length === right.length && crypto.timingSafeEqual(left, right)
}

async function handleTelegramUpdate(update) {
  const message = update?.message
  if (!message || message.chat?.type !== 'private' || !message.from || message.from.is_bot) return
  const chatId = String(message.chat?.id || '')
  const fromId = String(message.from?.id || '')
  if (!/^\d{5,20}$/.test(chatId) || (fromId && fromId !== chatId)) return
  const text = String(message.text || '').trim()
  if (!text.startsWith('/')) return
  const [rawCommand, ...args] = text.split(/\s+/)
  const command = rawCommand.split('@')[0].toLowerCase()
  const appUrl = getAppUrl()

  if (command === '/start' || command === '/link') {
    const rawCode = String(args[0] || '').trim().toUpperCase()
    if (!rawCode) {
      await sendTelegramMessage(
        chatId,
        `Привяжите этот чат к аккаунту JewelCast:\n1. Откройте профиль на ${escapeHtml(appUrl)}\n2. Нажмите «Подключить Telegram»\n3. Перейдите по ссылке или отправьте сюда код из профиля.`,
      )
      return
    }
    if (!checkRateLimit(`telegram-link:${chatId}`, 8, 10 * 60 * 1000)) {
      await sendTelegramMessage(chatId, 'Слишком много попыток. Попробуйте позже.')
      return
    }
    if (!/^[A-F0-9]{16}$/.test(rawCode)) {
      await sendTelegramMessage(chatId, 'Код не найден или истёк. Сгенерируйте новый код в профиле JewelCast.')
      return
    }
    const user = db.users.find((item) => (
      item.telegramLinkCode === rawCode
      && item.telegramLinkCodeExpiresAt
      && new Date(item.telegramLinkCodeExpiresAt).getTime() > Date.now()
    ))
    if (!user) {
      await sendTelegramMessage(chatId, 'Код не найден или истёк. Сгенерируйте новый код в профиле JewelCast.')
      return
    }
    const chatOwner = db.users.find((item) => item.telegramChatId === chatId && item.id !== user.id)
    if (chatOwner) {
      await sendTelegramMessage(chatId, 'Этот чат уже привязан к другому аккаунту JewelCast. Сначала отправьте /unlink.')
      return
    }
    const previousChatId = user.telegramChatId && user.telegramChatId !== chatId ? user.telegramChatId : null
    user.telegramChatId = chatId
    user.telegramLinkCode = null
    user.telegramLinkCodeExpiresAt = null
    save()
    await sendTelegramMessage(
      chatId,
      '✅ <b>Telegram подключён к JewelCast</b>\nСюда будут приходить уведомления о новых правках клиентов.\nОтключить: /unlink',
    )
    if (previousChatId) {
      sendTelegramMessage(previousChatId, 'Уведомления JewelCast перенесены на другой чат.').catch(() => {})
    }
    return
  }

  if (command === '/unlink' || command === '/stop') {
    const user = db.users.find((item) => item.telegramChatId === chatId)
    if (user) {
      user.telegramChatId = null
      user.telegramLinkCode = null
      user.telegramLinkCodeExpiresAt = null
      save()
      await sendTelegramMessage(chatId, 'Telegram отключён от JewelCast. Уведомления больше не будут приходить.')
    } else {
      await sendTelegramMessage(chatId, 'Этот чат не привязан ни к одному аккаунту JewelCast.')
    }
    return
  }

  if (command === '/status') {
    const user = db.users.find((item) => item.telegramChatId === chatId)
    await sendTelegramMessage(
      chatId,
      user
        ? `Уведомления включены для аккаунта «${escapeHtml(user.name)}».`
        : 'Чат не привязан. Откройте профиль JewelCast и нажмите «Подключить Telegram».',
    )
    return
  }

  await sendTelegramMessage(
    chatId,
    'Команды JewelCast:\n/status — статус подключения\n/unlink — отключить уведомления\n/start <код> — привязать чат из профиля',
  )
}

function setDeletedFor(model, visitorId) {
  model.deletedFor = model.deletedFor || {}
  const keys = Object.keys(model.deletedFor)
  if (!Object.prototype.hasOwnProperty.call(model.deletedFor, visitorId) && keys.length >= 5000) return false
  model.deletedFor[visitorId] = new Date().toISOString()
  return true
}

function normalizeEmail(value) {
  return String(value || '').trim().toLowerCase()
}

function parsePortfolioLinksInput(raw) {
  if (!Array.isArray(raw)) return { error: 'bad_link', message: 'Передайте список ссылок' }
  if (raw.length > 8) return { error: 'too_many_links', message: 'Можно добавить не больше 8 ссылок' }
  const links = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const label = String(item.label || '').trim().slice(0, 40)
    const rawUrl = String(item.url || '').trim()
    if (!rawUrl) {
      if (label) return { error: 'bad_link', message: 'Укажите ссылку или удалите строку' }
      continue
    }
    if (rawUrl.length > 500) return { error: 'bad_link', message: 'Ссылка слишком длинная' }
    if (!/^https?:\/\//i.test(rawUrl)) {
      return { error: 'bad_link', message: 'Ссылка должна начинаться с http:// или https://' }
    }
    const url = sanitizeHttpUrl(rawUrl, 500)
    if (!url) return { error: 'bad_link', message: 'Некорректная ссылка' }
    let host = ''
    try {
      host = new URL(url).hostname.replace(/^www\./i, '').slice(0, 40)
    } catch {
      return { error: 'bad_link', message: 'Некорректная ссылка' }
    }
    links.push({ label: label || host || 'Ссылка', url })
  }
  return { links }
}

function publicModel(model, user) {
  return {
    id: model.id,
    name: model.name,
    fileName: model.fileName,
    size: model.size,
    stats: model.stats,
    meshCheck: model.meshCheck,
    thumbnail: safeThumbnail(model.thumbnail),
    createdAt: model.createdAt,
    updatedAt: model.updatedAt,
    shareToken: model.shareToken || null,
    shareRevokedAt: model.shareRevokedAt || null,
    shareFinishedAt: model.shareFinishedAt || null,
    shareExpiresAt: model.shareExpiresAt || null,
    shareHasPassword: Boolean(model.sharePasswordHash),
    shareDownloadsDisabled: Boolean(model.shareDownloadsDisabled),
    shareAlive: isLinkAlive(model),
    commentsCount: (model.comments || []).filter((comment) => !comment.hidden).length,
    counts: modelCounts(model),
    smoothing: model.smoothing !== false,
    stones: model.stones
      ? {
          fileName: model.stones.fileName,
          size: model.stones.size,
          createdAt: model.stones.createdAt,
        }
      : null,
    stonesTable: sanitizeStonesTable(model.stonesTable),
    partsCount: (model.parts || []).length,
    parts: (model.parts || []).map((part) => ({
      id: part.id,
      name: part.name,
      fileName: part.fileName,
      size: part.size,
      stats: part.stats,
      meshCheck: part.meshCheck,
    })),
    ownerId: model.ownerId,
    ownerName: user?.name || model.ownerName || null,
  }
}

function resolveModelFile(model, rawPartId) {
  const partId = rawPartId ? String(rawPartId) : ''
  if (partId && partId !== 'assembly') {
    const part = (model.parts || []).find((p) => p.id === partId)
    if (!part) return null
    return { storedName: part.storedName, fileName: part.fileName, part }
  }
  return { storedName: model.storedName, fileName: model.fileName, part: null }
}

function resolvePartId(model, value) {
  const partId = String(value || 'assembly')
  if (partId === 'assembly') return 'assembly'
  return (model.parts || []).some((p) => p.id === partId) ? partId : null
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function directKeyPrefix(userId) {
  return String(userId || '').replace(/[^A-Za-z0-9_-]/g, '_')
}

const DIRECT_KEY_ANY_PATTERN = /^[A-Za-z0-9_-]+-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.stl$/

function persistedPendingUploads() {
  if (!db.pendingUploads || typeof db.pendingUploads !== 'object' || Array.isArray(db.pendingUploads)) {
    db.pendingUploads = {}
  }
  return db.pendingUploads
}

function forgetPendingUpload(key, options = {}) {
  const item = pendingUploads.get(key)
  let changed = false
  if (item) {
    if (item.timer) clearTimeout(item.timer)
    pendingUploads.delete(key)
    changed = true
  }
  const state = persistedPendingUploads()
  if (Object.prototype.hasOwnProperty.call(state, key)) {
    delete state[key]
    changed = true
  }
  if (changed && options.persist !== false) saveSoon()
}

async function discardPendingUpload(key) {
  forgetPendingUpload(key)
  try {
    await deleteUploadFile(key)
  } catch (error) {
    console.error('Не удалось удалить незавершённую загрузку:', error.message)
  }
}

function pendingUploadStats(userId) {
  let bytes = 0
  let count = 0
  const now = Date.now()
  for (const [key, item] of pendingUploads) {
    if (now - item.createdAt > DIRECT_UPLOAD_TTL_MS) {
      void discardPendingUpload(key)
      continue
    }
    if (item.userId !== userId) continue
    bytes += item.size
    count += 1
  }
  return { bytes, count }
}

function trackPendingUpload(userId, key, size, options = {}) {
  const createdAt = Number.isFinite(Number(options.createdAt)) ? Number(options.createdAt) : Date.now()
  const safeSize = Math.max(0, Number(size) || 0)
  forgetPendingUpload(key, { persist: false })
  const expiresIn = Math.max(1000, createdAt + DIRECT_UPLOAD_TTL_MS + 1000 - Date.now())
  const timer = setTimeout(() => {
    const item = pendingUploads.get(key)
    if (item && item.userId === userId) void discardPendingUpload(key)
  }, expiresIn)
  timer.unref?.()
  pendingUploads.set(key, { userId, size: safeSize, createdAt, timer })
  persistedPendingUploads()[key] = { userId, size: safeSize, createdAt }
  if (options.persist !== false) saveSoon()
}

// Восстанавливает незавершённые presigned-загрузки после рестарта пода и удаляет
// просроченные объекты (их таймеры в памяти были потеряны при остановке процесса).
async function hydratePendingUploads() {
  const state = persistedPendingUploads()
  const now = Date.now()
  let changed = false
  for (const [key, item] of Object.entries(state)) {
    const createdAt = Number(item?.createdAt)
    const userId = String(item?.userId || '')
    const valid = DIRECT_KEY_ANY_PATTERN.test(key)
      && userId
      && key.startsWith(`${directKeyPrefix(userId)}-`)
      && Number.isFinite(createdAt)
      && createdAt > 0
    if (!valid) {
      delete state[key]
      changed = true
      continue
    }
    if (now - createdAt > DIRECT_UPLOAD_TTL_MS) {
      await discardPendingUpload(key)
      changed = true
      continue
    }
    trackPendingUpload(userId, key, Number(item?.size) || 0, { createdAt, persist: false })
  }
  if (changed) saveSoon()
}

function modelReferencesDirectKey(key) {
  return db.models.some((model) => (
    model.storedName === key
    || (model.parts || []).some((part) => part.storedName === key)
    || model.stones?.storedName === key
  ))
}

function modelStoredFiles(model) {
  return [
    model?.storedName,
    ...(model?.parts || []).map((part) => part.storedName),
    model?.stones?.storedName,
  ].filter(Boolean)
}

function userStorageUsage(userId) {
  const active = db.models.filter((model) => model.ownerId === userId && !model.deletedAt)
  const usedBytes = active.reduce(
    (sum, model) => sum
      + (Number(model.size) || 0)
      + (model.parts || []).reduce((partSum, part) => partSum + (Number(part.size) || 0), 0)
      + (Number(model.stones?.size) || 0),
    0,
  )
  return { activeCount: active.length, usedBytes }
}

function isValidDirectKey(userId, key) {
  if (typeof key !== 'string' || key.length > 200) return false
  const pattern = new RegExp(
    `^${escapeRegExp(directKeyPrefix(userId))}-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\\.stl$`,
  )
  return pattern.test(key)
}

async function inspectDirectStl(key, maxBytes = 150 * 1024 * 1024) {
  const head = await headS3File(key)
  if (!head) return { error: 'missing' }
  if (head.size > maxBytes) return { error: 'too_large' }
  if (head.size < 15) return { error: 'bad_file' }
  const prefix = await getS3FileRange(key, 0, Math.min(4095, head.size - 1))
  if (!looksLikeStlPrefix(prefix, head.size)) return { error: 'bad_file' }
  return { size: head.size }
}

async function purgeExpiredDeletedModels() {
  const cutoff = Date.now() - DELETED_MODEL_RETENTION_DAYS * 24 * 60 * 60 * 1000
  const expired = db.models.filter((model) => {
    if (!model.deletedAt) return false
    const deletedAt = new Date(model.deletedAt).getTime()
    return Number.isFinite(deletedAt) && deletedAt < cutoff
  })
  if (expired.length === 0) return 0
  db.models = db.models.filter((model) => !expired.includes(model))
  save()
  const files = expired.flatMap((model) => modelStoredFiles(model))
  const results = await Promise.allSettled(files.map((name) => deleteUploadFile(name)))
  for (const result of results) {
    if (result.status === 'rejected') console.error('Не удалось удалить файл удалённой модели:', result.reason?.message || result.reason)
  }
  try {
    await flushRemoteSave()
  } catch (error) {
    console.error('Не удалось сохранить очистку удалённых моделей:', error.message)
  }
  console.log(`Удалено навсегда старых моделей: ${expired.length}`)
  return expired.length
}

function contentDisposition(fileName, inline = false) {
  const raw = String(fileName || 'model.stl').replace(/[\r\n"\\]/g, '_').slice(0, 200) || 'model.stl'
  const ascii = raw.replace(/[^\x20-\x7e]/g, '_')
  const encoded = encodeURIComponent(raw).replace(/['()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`)
  return `${inline ? 'inline' : 'attachment'}; filename="${ascii}"; filename*=UTF-8''${encoded}`
}

function modelThumbnail(model) {
  return safeThumbnail(model?.thumbnail)
}

function modelSketchBytes(model) {
  let total = 0
  for (const comment of model?.comments || []) {
    if (typeof comment?.sketch === 'string') total += comment.sketch.length
  }
  return total
}

function parseCommentSketch(raw) {
  if (raw === undefined || raw === null || raw === '') return { sketch: null }
  const sketch = sanitizeImageDataUrl(raw, MAX_SKETCH_LENGTH)
  if (!sketch) return { error: 'bad_sketch', message: 'Рисунок слишком большой или неподдерживаемый формат' }
  return { sketch }
}

function ensureSketchQuota(model, sketch) {
  if (!sketch) return true
  return modelSketchBytes(model) + sketch.length <= MAX_MODEL_SKETCH_BYTES
}

function modelCounts(model) {
  const events = model.events || []
  return {
    views: events.filter((e) => e.type === 'view').length,
    downloads: events.filter((e) => e.type === 'download-model').length,
    cards: events.filter((e) => e.type === 'download-card').length,
    comments: (model.comments || []).filter((comment) => !comment.hidden).length,
    visitors: Object.keys(model.visitors || {}).length,
  }
}

function ensureVisitor(model, rawVisitorId, userAgent, referrer = '') {
  const visitorId = sanitizeVisitorId(rawVisitorId)
  if (!visitorId) return null
  const visitors = model.visitors || (model.visitors = {})
  let visitor = Object.prototype.hasOwnProperty.call(visitors, visitorId) ? visitors[visitorId] : null
  if (!visitor) {
    const keys = Object.keys(visitors)
    if (keys.length >= 5000) return null
    const number = keys.length + 1
    visitor = visitors[visitorId] = {
      id: visitorId,
      label: `Гость ${number}`,
      firstSeen: new Date().toISOString(),
      lastSeen: new Date().toISOString(),
      userAgent: String(userAgent || '').slice(0, 400),
      referrer: String(referrer || '').slice(0, 400),
    }
  }
  visitor.lastSeen = new Date().toISOString()
  return visitor
}

function addEvent(model, visitorId, type, extra = {}) {
  const events = model.events || (model.events = [])
  const event = {
    id: crypto.randomUUID(),
    visitorId: visitorId || null,
    type,
    at: new Date().toISOString(),
    ...extra,
  }
  events.push(event)
  if (events.length > 2000) events.splice(0, events.length - 2000)
  const visitorLabel = model.visitors?.[event.visitorId]?.label || (event.visitorId ? 'Гость' : 'Дизайнер')
  const eventMeta = event.kind || event.shrinkPct ? { kind: event.kind || null, shrinkPct: event.shrinkPct ?? null } : null
  // Публичным зрителям не отдаём visitorId: это фактически секрет гостя (по нему можно удалять его правки)
  const publicEvent = { id: event.id, type: event.type, at: event.at, meta: eventMeta }
  broadcastModel(
    model,
    {
      kind: 'event',
      event: {
        id: event.id,
        type: event.type,
        at: event.at,
        visitorId: event.visitorId,
        visitorLabel,
        meta: eventMeta,
      },
    },
    { publicPayload: { kind: 'event', event: publicEvent } },
  )
}

function portfolioWorksFor(user) {
  if (!user || !Array.isArray(user.portfolioWorks)) return []
  return user.portfolioWorks.map((work) => ({
    id: work.id,
    title: String(work.title || '').slice(0, 80),
    description: String(work.description || '').slice(0, 400),
    imageUrl: `/api/portfolio/${encodeURIComponent(user.id)}/works/${encodeURIComponent(work.id)}/image`,
    width: Number.isFinite(Number(work.width)) ? Number(work.width) : null,
    height: Number.isFinite(Number(work.height)) ? Number(work.height) : null,
    createdAt: work.createdAt || null,
  }))
}

function parsePortfolioImage(value) {
  if (typeof value !== 'string' || value.length > 2_800_000) return null
  const clean = sanitizeImageDataUrl(value, 2_800_000)
  if (!clean) return null
  const match = /^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/]+={0,2})$/i.exec(clean)
  if (!match) return null
  const buffer = Buffer.from(match[2], 'base64')
  if (!buffer.length || buffer.length > 2_200_000) return null
  const kind = match[1].toLowerCase()
  const ext = kind === 'jpeg' || kind === 'jpg' ? 'jpg' : kind
  const mime = kind === 'jpg' || kind === 'jpeg' ? 'image/jpeg' : `image/${kind}`
  return { buffer, ext, mime }
}

function portfolioDimension(value) {
  const number = Number(value)
  return Number.isInteger(number) && number > 0 && number <= 12_000 ? number : null
}

function ensurePortfolioWorks(user) {
  if (!Array.isArray(user.portfolioWorks)) user.portfolioWorks = []
  return user.portfolioWorks
}

function removeLegacyModelPortfolio() {
  let changed = false
  for (const model of db.models || []) {
    if (model.portfolioToken !== undefined) {
      delete model.portfolioToken
      changed = true
    }
    if (model.portfolioVisible) {
      model.portfolioVisible = false
      changed = true
    }
  }
  if (changed) save()
}

function isPortfolioToken(_token) {
  // Публичные 3D-модели в портфолио отключены: портфолио — только галерея изображений.
  return false
}

function findModelByToken(token) {
  const direct = db.models.find((m) => m.shareToken === token)
  if (direct) return direct
  const preview = getPreviewToken(token)
  if (!preview) return null
  return db.models.find((m) => m.id === preview.modelId) || null
}

function isLinkAlive(model) {
  return Boolean(model && model.shareToken && !model.shareRevokedAt && !model.deletedAt && !isLinkExpired(model))
}

function publicComment(comment) {
  return {
    id: comment.id,
    authorType: comment.authorType,
    authorName: comment.authorName,
    partId: comment.partId || 'assembly',
    text: comment.text,
    point: comment.point,
    sketch: sanitizeImageDataUrl(comment.sketch, 2_500_000),
    createdAt: comment.createdAt,
    resolved: Boolean(comment.resolved),
    hidden: Boolean(comment.hidden),
    hiddenAt: comment.hiddenAt || null,
    reply: comment.reply || null,
    repliedAt: comment.repliedAt || null,
  }
}

function sanitizePoint(point) {
  const p = point || {}
  const x = Number(p.x)
  const y = Number(p.y)
  const z = Number(p.z)
  if (![x, y, z].every(Number.isFinite)) return null
  return { x, y, z }
}

function boundedNumber(value, { min = 0, max = Infinity, integer = false } = {}) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0
  const bounded = Math.min(max, Math.max(min, value))
  return integer ? Math.floor(bounded) : bounded
}

function sanitizeStats(stats) {
  const s = stats && typeof stats === 'object' ? stats : {}
  const bbox = s.bbox && typeof s.bbox === 'object' ? s.bbox : {}
  return {
    volume: boundedNumber(s.volume, { min: 0, max: 1e12 }),
    polygons: boundedNumber(s.polygons, { min: 0, max: 3_000_000, integer: true }),
    bbox: {
      x: boundedNumber(bbox.x, { min: 0, max: 10_000 }),
      y: boundedNumber(bbox.y, { min: 0, max: 10_000 }),
      z: boundedNumber(bbox.z, { min: 0, max: 10_000 }),
    },
  }
}

function sanitizeMeshCheck(raw) {
  const m = raw && typeof raw === 'object' ? raw : {}
  return {
    isWatertight: m.isWatertight === true,
    openEdges: boundedNumber(m.openEdges, { min: 0, max: 10_000_000, integer: true }),
    totalEdges: boundedNumber(m.totalEdges, { min: 0, max: 10_000_000, integer: true }),
  }
}

function hashToken(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex')
}

function createEmailToken() {
  const raw = crypto.randomBytes(32).toString('hex')
  return { raw, hash: hashToken(raw) }
}

function escapeAttr(value) {
  return escapeHtml(value).replaceAll('"', '&quot;').replaceAll("'", '&#39;')
}

function buildEmailHtml({ title, paragraphs, link, linkLabel }) {
  const body = paragraphs.map((text) => `<p style="margin:0 0 12px;color:#2b2b30;font-size:14px;line-height:1.55">${escapeHtml(text)}</p>`).join('')
  const button = link
    ? `<p style="margin:20px 0"><a href="${escapeAttr(link)}" style="display:inline-block;background:#151518;color:#f4f4f5;text-decoration:none;padding:11px 18px;border-radius:8px;font-size:14px;font-weight:600">${escapeHtml(linkLabel || 'Открыть JewelCast')}</a></p><p style="margin:0 0 12px;color:#6b6b72;font-size:12px;line-height:1.5;word-break:break-all">Если кнопка не работает, скопируйте ссылку:<br />${escapeHtml(link)}</p>`
    : ''
  return `<div style="background:#f4f4f5;padding:24px;font-family:Arial,Helvetica,sans-serif"><div style="max-width:520px;margin:0 auto;background:#ffffff;border:1px solid #e4e4e7;border-radius:12px;padding:24px"><div style="font-size:12px;letter-spacing:0.14em;text-transform:uppercase;color:#71717a;margin-bottom:14px">JewelCast</div><h1 style="margin:0 0 16px;color:#151518;font-size:20px;line-height:1.25">${escapeHtml(title)}</h1>${body}${button}<p style="margin:18px 0 0;color:#a1a1aa;font-size:11px;line-height:1.5">Письмо отправлено автоматически. Если вы не запрашивали его, просто проигнорируйте.</p></div></div>`
}

async function sendVerificationEmail(user, rawToken) {
  const base = getAppUrl()
  if (!/^https?:\/\//i.test(base)) throw new Error('APP_URL не настроен')
  const link = `${base}/#/verify-email?token=${rawToken}`
  const text = `Здравствуйте, ${user.name}!\n\nПодтвердите email для аккаунта JewelCast:\n${link}\n\nСсылка действует 24 часа. Если вы не регистрировались, просто проигнорируйте письмо.`
  await sendEmail({
    to: user.email,
    subject: 'JewelCast — подтверждение email',
    text,
    html: buildEmailHtml({
      title: 'Подтвердите email',
      paragraphs: [`Здравствуйте, ${user.name}!`, 'Подтвердите email для аккаунта JewelCast. Ссылка действует 24 часа.'],
      link,
      linkLabel: 'Подтвердить email',
    }),
  })
}

async function sendPasswordResetEmail(user, rawToken) {
  try {
    const base = getAppUrl()
    if (!/^https?:\/\//i.test(base)) throw new Error('APP_URL не настроен')
    const link = `${base}/#/reset-password?token=${rawToken}`
    const text = `Здравствуйте, ${user.name}!\n\nВы запросили сброс пароля JewelCast. Перейдите по ссылке и задайте новый пароль:\n${link}\n\nСсылка действует 30 минут. Если вы не запрашивали сброс, просто проигнорируйте письмо.`
    await sendEmail({
      to: user.email,
      subject: 'JewelCast — сброс пароля',
      text,
      html: buildEmailHtml({
        title: 'Сброс пароля',
        paragraphs: [`Здравствуйте, ${user.name}!`, 'Вы запросили сброс пароля. Нажмите кнопку ниже и задайте новый пароль. Ссылка действует 30 минут.'],
        link,
        linkLabel: 'Задать новый пароль',
      }),
    })
  } catch (error) {
    console.error('Не удалось отправить письмо для сброса пароля:', error.message)
  }
}

async function sendRegistrationCodeEmail({ email, name, code }) {
  const minutes = Math.max(1, Math.round(PENDING_REGISTRATION_TTL_MS / 60000))
  const text = `Здравствуйте, ${name}!\n\nКод для завершения регистрации в JewelCast: ${code}\n\nОн также подтверждает email и включает обязательную двухфакторную аутентификацию по коду на почту. Код действует ${minutes} мин. Если вы не регистрировались, просто проигнорируйте письмо.`
  await sendEmail({
    to: email,
    subject: 'JewelCast — подтверждение регистрации',
    text,
    html: buildEmailHtml({
      title: 'Подтверждение регистрации',
      paragraphs: [
        `Здравствуйте, ${name}!`,
        'Введите этот код, чтобы завершить регистрацию. Он подтверждает email и включает обязательную двухфакторную аутентификацию по коду на почту.',
        `Код подтверждения: ${code}`,
        `Код действует ${minutes} мин.`,
      ],
    }),
  })
}

async function sendTwoFactorCodeEmail(user, code, purpose = 'login') {
  const isLogin = purpose === 'login'
  const isDisable = purpose === 'disable'
  const minutes = Math.max(1, Math.round((isLogin ? TWO_FACTOR_CHALLENGE_TTL_MS : TWO_FACTOR_SETUP_TTL_MS) / 60000))
  const title = isLogin ? 'Код для входа' : (isDisable ? 'Отключение 2FA по email' : 'Подключение 2FA по email')
  const intro = isLogin
    ? 'Кто-то входит в аккаунт JewelCast. Введите этот код на странице входа, чтобы завершить вход.'
    : (isDisable
        ? 'Вы отключаете двухфакторную аутентификацию по коду на email для аккаунта JewelCast. Введите этот код в настройках профиля.'
        : 'Вы включаете двухфакторную аутентификацию по коду на email для аккаунта JewelCast. Введите этот код в настройках профиля.')
  const text = `Здравствуйте, ${user.name}!\n\n${intro}\n\nКод: ${code}\n\nКод действует ${minutes} мин. Если это были не вы, смените пароль и проигнорируйте письмо.`
  await sendEmail({
    to: user.email,
    subject: isLogin ? 'JewelCast — код для входа' : (isDisable ? 'JewelCast — отключение 2FA' : 'JewelCast — подключение 2FA'),
    text,
    html: buildEmailHtml({
      title,
      paragraphs: [`Здравствуйте, ${user.name}!`, intro, `Код подтверждения: ${code}`, `Код действует ${minutes} мин.`],
    }),
  })
}

async function sendNewCommentEmail(user, model, comment, visitorLabel) {
  const modelName = String(model?.name || 'Модель').slice(0, 120)
  const who = String(visitorLabel || comment?.authorName || 'Клиент').slice(0, 120)
  const preview = (String(comment?.text || '').trim() || 'Без текста — оставлена метка или рисунок на модели').slice(0, 600)
  try {
    const base = getAppUrl()
    if (!/^https?:\/\//i.test(base)) throw new Error('APP_URL не настроен')
    const link = `${base}/#/model/${encodeURIComponent(model.id)}`
    await sendEmail({
      to: user.email,
      subject: `JewelCast — новая правка в «${modelName}»`,
      text: `Здравствуйте, ${user.name}!\n\nКлиент ${who} оставил новую правку в модели «${modelName}»:\n\n${preview}\n\nОткрыть модель: ${link}\n\nОтключить письма можно в профиле.`,
      html: buildEmailHtml({
        title: 'Новая правка клиента',
        paragraphs: [`Здравствуйте, ${user.name}!`, `Клиент ${who} оставил новую правку в модели «${modelName}»:`, preview],
        link,
        linkLabel: 'Открыть правку',
      }),
    })
  } catch (error) {
    console.error('Не удалось отправить письмо о новой правке:', error.message)
  }
}

/* -------------------------------- auth --------------------------------- */

app.post('/api/auth/register', async (req, res) => {
  const email = normalizeEmail(req.body?.email).slice(0, 254)
  const name = String(req.body?.name || '').trim().slice(0, 60)
  const password = String(req.body?.password || '')
  if (!checkRateLimit(`register:${req.ip}`, 20, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'rate_limited', message: 'Слишком много попыток. Попробуйте позже.' })
  }
  if (!isValidEmailAddress(email)) {
    return res.status(400).json({ error: 'bad_email', message: 'Укажите корректный email' })
  }
  if (name.length < 2) return res.status(400).json({ error: 'bad_name', message: 'Укажите имя' })
  if (password.length < 8) return res.status(400).json({ error: 'bad_password', message: 'Пароль минимум 8 символов' })
  if (password.length > 200) return res.status(400).json({ error: 'bad_password', message: 'Пароль слишком длинный' })
  if (!checkRateLimit(`register-email-ip:${email}:${req.ip}`, 5, 10 * 60 * 1000)
    || !checkRateLimit(`register-email-global:${email}`, 5, 60 * 60 * 1000)) {
    return res.status(429).json({ error: 'rate_limited', message: 'Слишком много попыток регистрации. Попробуйте позже.' })
  }
  if (db.users.some((u) => u.email === email)) {
    return res.status(409).json({ error: 'email_taken', message: 'Такой email уже зарегистрирован' })
  }
  const { salt, hash } = await hashPassword(password)
  // Повторная проверка после await: два параллельных запроса не должны создать дубль email
  if (db.users.some((u) => u.email === email)) {
    return res.status(409).json({ error: 'email_taken', message: 'Такой email уже зарегистрирован' })
  }
  if (REGISTRATION_2FA_REQUIRED) {
    if (!canDeliverEmail()) {
      return res.status(503).json({ error: 'email_not_configured', message: 'Регистрация временно недоступна: отправка писем не настроена' })
    }
    const pending = createPendingRegistration({ email, name, salt, passwordHash: hash })
    try {
      await sendRegistrationCodeEmail({ email, name, code: pending.code })
    } catch (error) {
      pendingRegistrations.delete(hashToken(pending.token))
      console.error('Не удалось отправить код регистрации:', error.message)
      return res.status(503).json({ error: 'email_send_failed', message: 'Не удалось отправить код на email. Попробуйте позже.' })
    }
    return res.json({
      registrationVerificationRequired: true,
      pendingToken: pending.token,
      email,
      expiresIn: Math.floor(PENDING_REGISTRATION_TTL_MS / 1000),
    })
  }
  const verify = createEmailToken()
  const user = {
    id: crypto.randomUUID(),
    email,
    name,
    avatar: null,
    portfolio: '',
    portfolioLink: '',
    salt,
    passwordHash: hash,
    emailVerified: false,
    notifyEmail: true,
    verifyTokenHash: verify.hash,
    verifyTokenExpiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
    createdAt: new Date().toISOString(),
  }
  db.users.push(user)
  const token = createSession(user.id)
  setSessionCookie(res, token)
  save()
  if (canDeliverEmail()) {
    void sendVerificationEmail(user, verify.raw).catch((error) => {
      console.error('Не удалось отправить письмо подтверждения:', error.message)
    })
  }
  res.json({ user: publicUser(user) })
})

app.post('/api/auth/register/verify', (req, res) => {
  if (!checkRateLimit(`register-verify:${req.ip}`, 30, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'rate_limited', message: 'Слишком много попыток. Попробуйте позже.' })
  }
  const rawToken = String(req.body?.pendingToken || '').trim()
  const key = /^[a-f0-9]{64}$/.test(rawToken) ? hashToken(rawToken) : ''
  const pending = key ? pendingRegistrations.get(key) : null
  if (!pending || pending.expiresAt <= Date.now()) {
    if (key) pendingRegistrations.delete(key)
    return res.status(401).json({ error: 'challenge_expired', message: 'Код истёк — зарегистрируйтесь заново' })
  }
  if (!checkRateLimit(`register-verify-email:${pending.email}`, 10, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'rate_limited', message: 'Слишком много попыток ввода кода. Запросите новый код позже.' })
  }
  const code = String(req.body?.code || '').replace(/\s+/g, '')
  const valid = /^\d{6}$/.test(code) && safeSecretEqual(pending.codeHash, hashToken(`register-2fa:${rawToken}:${code}`))
  if (!valid) {
    pending.attempts += 1
    if (pending.attempts >= PENDING_REGISTRATION_MAX_ATTEMPTS) {
      pendingRegistrations.delete(key)
      return res.status(429).json({ error: 'too_many_attempts', message: 'Слишком много попыток. Зарегистрируйтесь заново.' })
    }
    return res.status(401).json({ error: 'bad_two_factor_code', message: 'Неверный код из письма' })
  }
  if (db.users.some((u) => u.email === pending.email)) {
    pendingRegistrations.delete(key)
    return res.status(409).json({ error: 'email_taken', message: 'Такой email уже зарегистрирован' })
  }
  pendingRegistrations.delete(key)
  const user = {
    id: crypto.randomUUID(),
    email: pending.email,
    name: pending.name,
    avatar: null,
    portfolio: '',
    portfolioLink: '',
    salt: pending.salt,
    passwordHash: pending.passwordHash,
    emailVerified: true,
    notifyEmail: true,
    twoFactorMethod: 'email',
    twoFactorEnabledAt: new Date().toISOString(),
    createdAt: new Date().toISOString(),
  }
  db.users.push(user)
  const token = createSession(user.id, { twoFactor: true })
  setSessionCookie(res, token)
  save()
  res.json({ user: publicUser(user) })
})

app.post('/api/auth/login', async (req, res) => {
  const email = normalizeEmail(req.body?.email).slice(0, 254)
  const password = String(req.body?.password || '')
  if (
    !checkRateLimit(`login-ip:${req.ip}`, 100, 10 * 60 * 1000)
    || !checkRateLimit(`login:${req.ip}:${email}`, 20, 10 * 60 * 1000)
    || !checkRateLimit(`login-email:${email}`, 50, 10 * 60 * 1000)
  ) {
    return res.status(429).json({ error: 'rate_limited', message: 'Слишком много попыток входа. Попробуйте позже.' })
  }
  if (!password || password.length > 200) {
    return res.status(401).json({ error: 'bad_credentials', message: 'Неверный email или пароль' })
  }
  const user = db.users.find((u) => u.email === email)
  if (!(await verifyLoginPassword(password, user))) {
    return res.status(401).json({ error: 'bad_credentials', message: 'Неверный email или пароль' })
  }
  if (user.blocked) {
    return res.status(403).json({ error: 'account_blocked', message: 'Аккаунт заблокирован администратором' })
  }
  const factorMethod = twoFactorMethod(user)
  if (factorMethod) {
    if (factorMethod === 'email' && !checkRateLimit(`2fa-email-send:${user.id}`, 5, 10 * 60 * 1000)) {
      return res.status(429).json({ error: 'rate_limited', message: 'Слишком много попыток входа. Повторите позже.' })
    }
    const emailCode = factorMethod === 'email' ? generateEmailOtp() : ''
    const challengeToken = createTwoFactorChallenge(user.id, { method: factorMethod, emailCode })
    if (factorMethod === 'email') {
      try {
        await sendTwoFactorCodeEmail(user, emailCode, 'login')
      } catch (error) {
        twoFactorChallenges.delete(hashToken(challengeToken))
        console.error('Не удалось отправить код 2FA на email:', error.message)
        return res.status(503).json({ error: 'email_send_failed', message: 'Не удалось отправить код на email. Попробуйте позже.' })
      }
    }
    return res.json({
      twoFactorRequired: true,
      method: factorMethod,
      challengeToken,
      expiresIn: Math.floor(TWO_FACTOR_CHALLENGE_TTL_MS / 1000),
    })
  }
  const token = createSession(user.id)
  setSessionCookie(res, token)
  save()
  res.json({ user: publicUser(user) })
})

app.post('/api/auth/2fa', async (req, res) => {
  if (!checkRateLimit(`twofactor-ip:${req.ip}`, 40, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'rate_limited', message: 'Слишком много попыток. Попробуйте позже.' })
  }
  const rawToken = String(req.body?.challengeToken || '').trim()
  const key = /^[a-f0-9]{64}$/.test(rawToken) ? hashToken(rawToken) : ''
  const challenge = key ? twoFactorChallenges.get(key) : null
  if (!challenge || challenge.expiresAt <= Date.now()) {
    if (key) twoFactorChallenges.delete(key)
    return res.status(401).json({ error: 'challenge_expired', message: 'Сессия входа истекла. Войдите заново.' })
  }
  const user = db.users.find((item) => item.id === challenge.userId)
  if (!user || !twoFactorEnabled(user)) {
    twoFactorChallenges.delete(key)
    return res.status(401).json({ error: 'challenge_expired', message: 'Сессия входа истекла. Войдите заново.' })
  }
  if (user.blocked) {
    twoFactorChallenges.delete(key)
    return res.status(403).json({ error: 'account_blocked', message: 'Аккаунт заблокирован администратором' })
  }
  const userRateKey = `twofactor-user:${user.id}`
  if (isRateLimited(userRateKey, 20, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'rate_limited', message: 'Слишком много попыток ввода кода. Попробуйте позже.' })
  }
  const code = String(req.body?.code || '').trim()
  if (!code) return res.status(400).json({ error: 'bad_two_factor_code', message: 'Введите код подтверждения' })
  let result = { ok: false }
  if (challenge.method === 'email') {
    const cleanCode = code.replace(/\s+/g, '')
    if (/^\d{6}$/.test(cleanCode) && challenge.emailCodeHash) {
      result = safeSecretEqual(challenge.emailCodeHash, hashToken(`email-2fa:${rawToken}:${cleanCode}`))
        ? { ok: true, kind: 'email' }
        : { ok: false }
    }
  } else {
    result = verifyUserTwoFactor(user, code)
  }
  if (!result.ok) {
    recordRateLimitFailure(userRateKey, 10 * 60 * 1000)
    challenge.attempts += 1
    if (challenge.attempts >= TWO_FACTOR_MAX_ATTEMPTS) {
      twoFactorChallenges.delete(key)
      return res.status(429).json({ error: 'too_many_attempts', message: 'Слишком много попыток. Войдите заново.' })
    }
    return res.status(401).json({ error: 'bad_two_factor_code', message: challenge.method === 'email' ? 'Неверный код из письма' : 'Неверный код подтверждения' })
  }
  twoFactorChallenges.delete(key)
  if (result.kind === 'recovery') {
    user.twoFactorRecoveryHashes = (user.twoFactorRecoveryHashes || []).filter((hash) => hash !== result.recoveryHash)
  } else if (result.kind === 'totp' && Number.isFinite(result.step)) {
    user.twoFactorLastUsedStep = result.step
  }
  const token = createSession(user.id, { twoFactor: true })
  setSessionCookie(res, token)
  save()
  res.json({
    user: publicUser(user),
    recoveryCodeUsed: result.kind === 'recovery',
    recoveryCodesLeft: Array.isArray(user.twoFactorRecoveryHashes) ? user.twoFactorRecoveryHashes.length : 0,
  })
})

app.post('/api/auth/logout', (req, res) => {
  const session = currentSession(req)
  if (session) {
    delete db.sessions[session.token]
    saveSoon()
    closeUserAuthStreams(session.userId, session.token)
  }
  clearSessionCookie(res)
  res.json({ ok: true })
})

function findUserByEmailToken(hashField, expiresField, rawToken) {
  if (!/^[a-f0-9]{64}$/.test(rawToken)) return null
  const hash = hashToken(rawToken)
  for (const user of db.users) {
    if (!user[hashField] || !safeSecretEqual(user[hashField], hash)) continue
    const expiresAt = user[expiresField] ? new Date(user[expiresField]).getTime() : 0
    if (Number.isFinite(expiresAt) && expiresAt > Date.now()) return user
  }
  return null
}

app.post('/api/auth/forgot-password', async (req, res) => {
  if (!canDeliverEmail()) {
    return res.status(503).json({ error: 'email_not_configured', message: 'Восстановление пароля по почте пока не настроено на сервере' })
  }
  if (!checkRateLimit(`forgot-ip:${req.ip}`, 25, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'rate_limited', message: 'Слишком много запросов. Попробуйте позже.' })
  }
  const email = normalizeEmail(req.body?.email).slice(0, 254)
  if (!isValidEmailAddress(email)) {
    return res.status(400).json({ error: 'bad_email', message: 'Укажите корректный email' })
  }
  if (
    !checkRateLimit(`forgot-email:${req.ip}:${email}`, 5, 10 * 60 * 1000)
    || !checkRateLimit(`forgot-email-global:${email}`, 10, 60 * 60 * 1000)
  ) {
    return res.status(429).json({ error: 'rate_limited', message: 'Слишком много запросов. Попробуйте позже.' })
  }
  const generic = {
    ok: true,
    message: 'Если аккаунт с таким email существует, мы отправили на него ссылку для сброса пароля.',
  }
  const user = db.users.find((u) => u.email === email)
  if (user && !user.blocked) {
    const reset = createEmailToken()
    user.resetTokenHash = reset.hash
    user.resetTokenExpiresAt = new Date(Date.now() + 30 * 60 * 1000).toISOString()
    saveSoon()
    // Отправляем письмо в фоне, чтобы время ответа не зависело от наличия аккаунта и Resend
    void sendPasswordResetEmail(user, reset.raw)
  }
  res.json(generic)
})

app.post('/api/auth/reset-password', async (req, res) => {
  if (!checkRateLimit(`reset-ip:${req.ip}`, 20, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'rate_limited', message: 'Слишком много попыток. Попробуйте позже.' })
  }
  const rawToken = String(req.body?.token || '').trim().toLowerCase()
  const password = String(req.body?.password || '')
  if (!/^[a-f0-9]{64}$/.test(rawToken)) {
    return res.status(400).json({ error: 'bad_token', message: 'Ссылка устарела или недействительна. Запросите новую.' })
  }
  if (password.length < 8) {
    return res.status(400).json({ error: 'bad_password', message: 'Пароль минимум 8 символов' })
  }
  if (password.length > 200) {
    return res.status(400).json({ error: 'bad_password', message: 'Пароль слишком длинный' })
  }
  const user = findUserByEmailToken('resetTokenHash', 'resetTokenExpiresAt', rawToken)
  if (!user) {
    return res.status(400).json({ error: 'bad_token', message: 'Ссылка устарела или недействительна. Запросите новую.' })
  }
  if (user.blocked) {
    return res.status(403).json({ error: 'account_blocked', message: 'Аккаунт заблокирован администратором' })
  }
  const { salt, hash } = await hashPassword(password)
  // Токен мог быть использован параллельным запросом, пока считался хеш
  const still = findUserByEmailToken('resetTokenHash', 'resetTokenExpiresAt', rawToken)
  if (!still || still.id !== user.id) {
    return res.status(400).json({ error: 'bad_token', message: 'Ссылка устарела или недействительна. Запросите новую.' })
  }
  if (user.blocked) {
    return res.status(403).json({ error: 'account_blocked', message: 'Аккаунт заблокирован администратором' })
  }
  user.salt = salt
  user.passwordHash = hash
  user.emailVerified = true
  delete user.resetTokenHash
  delete user.resetTokenExpiresAt
  for (const [token, session] of Object.entries(db.sessions)) {
    if (session.userId === user.id) delete db.sessions[token]
  }
  closeUserAuthStreams(user.id)
  revokeUserPendingSecrets(user)
  // Если включена 2FA, сброс пароля не должен создавать сессию в обход второго фактора:
  // пользователь войдёт заново с новым паролем и подтверждением 2FA.
  if (twoFactorEnabled(user)) {
    save()
    res.json({ ok: true, requiresLogin: true })
    return
  }
  const token = createSession(user.id)
  setSessionCookie(res, token)
  save()
  res.json({ ok: true, user: publicUser(user) })
})

app.post('/api/auth/verify-email', (req, res) => {
  if (!checkRateLimit(`verify-email:${req.ip}`, 30, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'rate_limited', message: 'Слишком много попыток. Попробуйте позже.' })
  }
  const rawToken = String(req.body?.token || '').trim().toLowerCase()
  const user = findUserByEmailToken('verifyTokenHash', 'verifyTokenExpiresAt', rawToken)
  if (!user) {
    return res.status(400).json({ error: 'bad_token', message: 'Ссылка подтверждения устарела или недействительна' })
  }
  if (user.blocked) {
    return res.status(403).json({ error: 'account_blocked', message: 'Аккаунт заблокирован администратором' })
  }
  user.emailVerified = true
  delete user.verifyTokenHash
  delete user.verifyTokenExpiresAt
  // Если подтверждённый email совпал с ADMIN_EMAILS, пользователь становится владельцем:
  // его существующие сессии сразу получают короткий админский TTL, а старые SSE-потоки
  // закрываем, чтобы они переподключились с новым сроком.
  if (isAdminUser(user)) {
    markAdminSessions(user.id)
    closeUserAuthStreams(user.id)
  }
  save()
  res.json({ ok: true })
})

app.get('/api/me', (req, res) => {
  res.json({ user: publicUser(currentUser(req)) })
})

app.patch('/api/me', requireUser, (req, res) => {
  const body = req.body || {}
  let nextName = req.user.name
  if (typeof body.name === 'string') {
    nextName = body.name.trim().slice(0, 60)
    if (nextName.length < 2) {
      return res.status(400).json({ error: 'bad_name', message: 'Ник должен быть не короче 2 символов' })
    }
  }
  let nextAvatar = req.user.avatar || null
  if (Object.prototype.hasOwnProperty.call(body, 'avatar')) {
    if (body.avatar === null || body.avatar === '') {
      nextAvatar = null
    } else if (typeof body.avatar === 'string' && body.avatar.startsWith('data:image/')) {
      if (body.avatar.length > MAX_AVATAR_LENGTH) {
        return res.status(413).json({ error: 'avatar_too_large', message: 'Аватар слишком большой' })
      }
      const cleanAvatar = sanitizeImageDataUrl(body.avatar, MAX_AVATAR_LENGTH)
      if (!cleanAvatar) return res.status(400).json({ error: 'bad_avatar', message: 'Поддерживаются PNG, JPEG и WebP' })
      nextAvatar = cleanAvatar
    } else {
      return res.status(400).json({ error: 'bad_avatar', message: 'Некорректный файл аватара' })
    }
  }
  let nextPortfolio = req.user.portfolio || ''
  if (typeof body.portfolio === 'string') nextPortfolio = body.portfolio.trim().slice(0, 2000)
  let nextPortfolioLink = req.user.portfolioLink || ''
  let nextPortfolioLinks = sanitizePortfolioLinks(req.user.portfolioLinks, req.user.portfolioLink)
  if (Object.prototype.hasOwnProperty.call(body, 'portfolioLinks')) {
    const parsed = parsePortfolioLinksInput(body.portfolioLinks)
    if (parsed.error) return res.status(400).json(parsed)
    nextPortfolioLinks = parsed.links
    nextPortfolioLink = nextPortfolioLinks[0]?.url || ''
  }
  if (Object.prototype.hasOwnProperty.call(body, 'portfolioLink') && !Object.prototype.hasOwnProperty.call(body, 'portfolioLinks')) {
    const raw = String(body.portfolioLink || '').trim()
    const clean = sanitizeHttpUrl(raw, 300)
    if (raw && !clean) {
      return res.status(400).json({ error: 'bad_link', message: 'Ссылка должна начинаться с http:// или https://' })
    }
    nextPortfolioLink = clean || ''
    nextPortfolioLinks = nextPortfolioLink ? sanitizePortfolioLinks([{ label: 'Портфолио', url: nextPortfolioLink }]) : []
  }
  if (typeof body.notifyEmail === 'boolean') req.user.notifyEmail = body.notifyEmail
  req.user.name = nextName
  req.user.avatar = nextAvatar
  req.user.portfolio = nextPortfolio
  req.user.portfolioLink = nextPortfolioLink
  req.user.portfolioLinks = nextPortfolioLinks
  for (const model of db.models) {
    if (model.ownerId === req.user.id) model.ownerName = nextName
  }
  save()
  res.json({ user: publicUser(req.user) })
})

app.post('/api/me/password', requireUser, async (req, res) => {
  if (!checkRateLimit(`password-change:${req.ip}:${req.user.id}`, 20, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'rate_limited', message: 'Слишком много попыток. Попробуйте позже.' })
  }
  const current = String(req.body?.currentPassword || '')
  const next = String(req.body?.newPassword || '')
  if (!current || current.length > 200 || !(await checkPassword(current, req.user))) {
    return res.status(400).json({ error: 'bad_current_password', message: 'Неверный текущий пароль' })
  }
  if (next.length < 8) {
    return res.status(400).json({ error: 'bad_password', message: 'Новый пароль минимум 8 символов' })
  }
  if (next.length > 200) {
    return res.status(400).json({ error: 'bad_password', message: 'Пароль слишком длинный' })
  }
  const { salt, hash } = await hashPassword(next)
  req.user.salt = salt
  req.user.passwordHash = hash
  // Отзываем ранее выданные reset-ссылки, коды Telegram/2FA-челленджи и pending-настройки
  revokeUserPendingSecrets(req.user)
  // Завершаем все сессии пользователя и выдаём новую cookie (защита от перехваченной старой сессии)
  for (const [token, session] of Object.entries(db.sessions)) {
    if (session.userId === req.user.id) delete db.sessions[token]
  }
  // Старые сессии завершены — закрываем и их открытые приватные SSE-подписки
  const keepTwoFactor = Boolean(req.session?.twoFactorAt)
  closeUserAuthStreams(req.user.id)
  const token = createSession(req.user.id, { twoFactor: keepTwoFactor })
  setSessionCookie(res, token)
  save()
  res.json({ ok: true })
})

app.post('/api/me/verify-email/resend', requireUser, async (req, res) => {
  if (!canDeliverEmail()) {
    return res.status(503).json({ error: 'email_not_configured', message: 'Отправка писем пока не настроена на сервере' })
  }
  if (req.user.emailVerified) return res.json({ ok: true, alreadyVerified: true })
  if (!checkRateLimit(`verify-resend:${req.user.id}`, 3, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'rate_limited', message: 'Слишком часто. Попробуйте позже.' })
  }
  const verify = createEmailToken()
  try {
    await sendVerificationEmail(req.user, verify.raw)
  } catch (error) {
    console.error('Не удалось отправить письмо подтверждения:', error.message)
    return res.status(502).json({ error: 'email_send_failed', message: 'Не удалось отправить письмо. Попробуйте позже.' })
  }
  // Новый токен сохраняем только после успешной отправки, чтобы при сбое
  // почты прежняя ссылка подтверждения оставалась рабочей.
  req.user.verifyTokenHash = verify.hash
  req.user.verifyTokenExpiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString()
  save()
  res.json({ ok: true })
})

app.get('/api/me/2fa', requireUser, (req, res) => {
  res.json(publicTwoFactorStatus(req.user))
})

app.post('/api/me/2fa/setup', requireUser, async (req, res) => {
  if (!checkRateLimit(`2fa-setup:${req.user.id}`, 10, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'rate_limited', message: 'Слишком много попыток. Попробуйте позже.' })
  }
  if (twoFactorEnabled(req.user)) {
    return res.status(409).json({ error: 'already_enabled', message: 'Двухфакторная аутентификация уже включена' })
  }
  const password = String(req.body?.password || '')
  if (!password || password.length > 200 || !(await checkPassword(password, req.user))) {
    return res.status(400).json({ error: 'bad_password', message: 'Неверный пароль' })
  }
  const secret = createTwoFactorSecret()
  const expiresAt = new Date(Date.now() + TWO_FACTOR_SETUP_TTL_MS).toISOString()
  req.user.twoFactorPendingSecret = secret
  req.user.twoFactorPendingExpiresAt = expiresAt
  delete req.user.twoFactorEmailPendingHash
  delete req.user.twoFactorEmailPendingExpiresAt
  save()
  res.json({
    secret,
    otpauthUrl: buildOtpAuthUrl({ secret, email: req.user.email }),
    expiresAt,
  })
})

app.post('/api/me/2fa/enable', requireUser, (req, res) => {
  if (!checkRateLimit(`2fa-enable:${req.user.id}`, 20, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'rate_limited', message: 'Слишком много попыток. Попробуйте позже.' })
  }
  if (twoFactorEnabled(req.user)) {
    return res.status(409).json({ error: 'already_enabled', message: 'Двухфакторная аутентификация уже включена' })
  }
  const pendingSecret = req.user.twoFactorPendingSecret
  const pendingExpires = new Date(req.user.twoFactorPendingExpiresAt || 0).getTime()
  if (!pendingSecret || !Number.isFinite(pendingExpires) || pendingExpires <= Date.now()) {
    delete req.user.twoFactorPendingSecret
    delete req.user.twoFactorPendingExpiresAt
    save()
    return res.status(400).json({ error: 'setup_expired', message: 'Настройка истекла — начните заново' })
  }
  const code = String(req.body?.code || '')
  const usedStep = findValidTotpStep(pendingSecret, code)
  if (usedStep === null) {
    return res.status(400).json({ error: 'bad_two_factor_code', message: 'Неверный код из приложения-аутентификатора' })
  }
  const recoveryCodes = generateRecoveryCodes(10)
  req.user.twoFactorSecret = pendingSecret
  req.user.twoFactorMethod = 'totp'
  req.user.twoFactorLastUsedStep = usedStep
  req.user.twoFactorEnabledAt = new Date().toISOString()
  req.user.twoFactorRecoveryHashes = hashRecoveryCodes(recoveryCodes)
  delete req.user.twoFactorPendingSecret
  delete req.user.twoFactorPendingExpiresAt
  delete req.user.twoFactorEmailPendingHash
  delete req.user.twoFactorEmailPendingExpiresAt
  delete req.user.twoFactorEmailDisableHash
  delete req.user.twoFactorEmailDisableExpiresAt
  // Ротируем сессию: старая cookie (возможно украденная до включения 2FA) становится недействительной
  rotateUserSession(res, req.user.id, { twoFactor: true })
  save()
  res.json({ ok: true, method: 'totp', recoveryCodes, user: publicUser(req.user) })
})

app.post('/api/me/2fa/email/setup', requireUser, async (req, res) => {
  if (!checkRateLimit(`2fa-email-setup:${req.user.id}`, 5, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'rate_limited', message: 'Слишком много попыток. Попробуйте позже.' })
  }
  if (twoFactorEnabled(req.user)) {
    return res.status(409).json({ error: 'already_enabled', message: 'Двухфакторная аутентификация уже включена' })
  }
  if (!canDeliverEmail()) {
    return res.status(503).json({ error: 'email_not_configured', message: 'Отправка писем не настроена на сервере' })
  }
  if (req.user.emailVerified !== true) {
    return res.status(400).json({ error: 'email_not_verified', message: 'Сначала подтвердите email в профиле' })
  }
  const password = String(req.body?.password || '')
  if (!password || password.length > 200 || !(await checkPassword(password, req.user))) {
    return res.status(400).json({ error: 'bad_password', message: 'Неверный пароль' })
  }
  const code = generateEmailOtp()
  const expiresAt = new Date(Date.now() + TWO_FACTOR_SETUP_TTL_MS).toISOString()
  req.user.twoFactorEmailPendingHash = hashToken(`email-2fa-setup:${req.user.id}:${code}`)
  req.user.twoFactorEmailPendingExpiresAt = expiresAt
  delete req.user.twoFactorPendingSecret
  delete req.user.twoFactorPendingExpiresAt
  save()
  try {
    await sendTwoFactorCodeEmail(req.user, code, 'setup')
  } catch (error) {
    delete req.user.twoFactorEmailPendingHash
    delete req.user.twoFactorEmailPendingExpiresAt
    save()
    console.error('Не удалось отправить код подключения 2FA на email:', error.message)
    return res.status(503).json({ error: 'email_send_failed', message: 'Не удалось отправить код на email. Попробуйте позже.' })
  }
  res.json({ ok: true, sent: true, email: req.user.email, expiresAt })
})

app.post('/api/me/2fa/email/enable', requireUser, (req, res) => {
  if (!checkRateLimit(`2fa-email-enable:${req.user.id}`, 20, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'rate_limited', message: 'Слишком много попыток. Попробуйте позже.' })
  }
  if (twoFactorEnabled(req.user)) {
    return res.status(409).json({ error: 'already_enabled', message: 'Двухфакторная аутентификация уже включена' })
  }
  const pendingHash = req.user.twoFactorEmailPendingHash
  const pendingExpires = new Date(req.user.twoFactorEmailPendingExpiresAt || 0).getTime()
  if (!pendingHash || !Number.isFinite(pendingExpires) || pendingExpires <= Date.now()) {
    delete req.user.twoFactorEmailPendingHash
    delete req.user.twoFactorEmailPendingExpiresAt
    save()
    return res.status(400).json({ error: 'setup_expired', message: 'Настройка истекла — начните заново' })
  }
  const code = String(req.body?.code || '').replace(/\s+/g, '')
  if (!/^\d{6}$/.test(code) || !safeSecretEqual(pendingHash, hashToken(`email-2fa-setup:${req.user.id}:${code}`))) {
    return res.status(400).json({ error: 'bad_two_factor_code', message: 'Неверный код из письма' })
  }
  req.user.twoFactorMethod = 'email'
  req.user.twoFactorEnabledAt = new Date().toISOString()
  delete req.user.twoFactorSecret
  delete req.user.twoFactorRecoveryHashes
  delete req.user.twoFactorPendingSecret
  delete req.user.twoFactorPendingExpiresAt
  delete req.user.twoFactorEmailPendingHash
  delete req.user.twoFactorEmailPendingExpiresAt
  delete req.user.twoFactorEmailDisableHash
  delete req.user.twoFactorEmailDisableExpiresAt
  rotateUserSession(res, req.user.id, { twoFactor: true })
  save()
  res.json({ ok: true, method: 'email', user: publicUser(req.user) })
})

app.post('/api/me/2fa/email/disable/setup', requireUser, async (req, res) => {
  if (!checkRateLimit(`2fa-email-disable-setup:${req.user.id}`, 5, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'rate_limited', message: 'Слишком много попыток. Попробуйте позже.' })
  }
  if (!twoFactorEnabled(req.user) || twoFactorMethod(req.user) !== 'email') {
    return res.status(400).json({ error: 'not_email_two_factor', message: 'Включена другая двухфакторная аутентификация' })
  }
  if (!req.session?.twoFactorAt) {
    return res.status(403).json({ error: 'two_factor_required', message: 'Войдите заново с подтверждением 2FA, чтобы изменить защиту аккаунта' })
  }
  if (!canDeliverEmail()) {
    return res.status(503).json({ error: 'email_not_configured', message: 'Отправка писем не настроена на сервере' })
  }
  const password = String(req.body?.password || '')
  if (!password || password.length > 200 || !(await checkPassword(password, req.user))) {
    return res.status(400).json({ error: 'bad_password', message: 'Неверный пароль' })
  }
  const code = generateEmailOtp()
  const expiresAt = new Date(Date.now() + TWO_FACTOR_SETUP_TTL_MS).toISOString()
  req.user.twoFactorEmailDisableHash = hashToken(`email-2fa-disable:${req.user.id}:${code}`)
  req.user.twoFactorEmailDisableExpiresAt = expiresAt
  save()
  try {
    await sendTwoFactorCodeEmail(req.user, code, 'disable')
  } catch (error) {
    delete req.user.twoFactorEmailDisableHash
    delete req.user.twoFactorEmailDisableExpiresAt
    save()
    console.error('Не удалось отправить код отключения 2FA на email:', error.message)
    return res.status(503).json({ error: 'email_send_failed', message: 'Не удалось отправить код на email. Попробуйте позже.' })
  }
  res.json({ ok: true, sent: true, email: req.user.email, expiresAt })
})

app.post('/api/me/2fa/disable', requireUser, async (req, res) => {
  if (!checkRateLimit(`2fa-disable:${req.user.id}`, 10, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'rate_limited', message: 'Слишком много попыток. Попробуйте позже.' })
  }
  if (!twoFactorEnabled(req.user)) {
    return res.status(400).json({ error: 'not_enabled', message: 'Двухфакторная аутентификация не включена' })
  }
  if (!req.session?.twoFactorAt) {
    return res.status(403).json({ error: 'two_factor_required', message: 'Войдите заново с подтверждением 2FA, чтобы изменить защиту аккаунта' })
  }
  const password = String(req.body?.password || '')
  if (!password || password.length > 200 || !(await checkPassword(password, req.user))) {
    return res.status(400).json({ error: 'bad_password', message: 'Неверный пароль' })
  }
  const method = twoFactorMethod(req.user)
  if (method === 'email') {
    const pendingHash = req.user.twoFactorEmailDisableHash
    const pendingExpires = new Date(req.user.twoFactorEmailDisableExpiresAt || 0).getTime()
    if (!pendingHash || !Number.isFinite(pendingExpires) || pendingExpires <= Date.now()) {
      return res.status(400).json({ error: 'disable_code_required', message: 'Запросите код подтверждения на email' })
    }
    const cleanCode = String(req.body?.code || '').replace(/\s+/g, '')
    if (!cleanCode) {
      return res.status(400).json({ error: 'disable_code_required', message: 'Введите код подтверждения из письма' })
    }
    if (!/^\d{6}$/.test(cleanCode)
      || !safeSecretEqual(pendingHash, hashToken(`email-2fa-disable:${req.user.id}:${cleanCode}`))) {
      return res.status(400).json({ error: 'bad_two_factor_code', message: 'Неверный код из письма' })
    }
  } else {
    const result = verifyUserTwoFactor(req.user, req.body?.code)
    if (!result.ok) {
      return res.status(400).json({
        error: 'bad_two_factor_code',
        message: result.replay ? 'Этот код уже использован — дождитесь следующего' : 'Неверный код подтверждения',
      })
    }
    if (result.kind === 'totp' && Number.isFinite(result.step)) {
      req.user.twoFactorLastUsedStep = result.step
    }
  }
  delete req.user.twoFactorMethod
  delete req.user.twoFactorSecret
  delete req.user.twoFactorEnabledAt
  delete req.user.twoFactorRecoveryHashes
  delete req.user.twoFactorLastUsedStep
  delete req.user.twoFactorPendingSecret
  delete req.user.twoFactorPendingExpiresAt
  delete req.user.twoFactorEmailPendingHash
  delete req.user.twoFactorEmailPendingExpiresAt
  delete req.user.twoFactorEmailDisableHash
  delete req.user.twoFactorEmailDisableExpiresAt
  revokeUserPendingSecrets(req.user)
  rotateUserSession(res, req.user.id)
  save()
  res.json({ ok: true, user: publicUser(req.user) })
})

app.get('/api/me/export', requireUser, (req, res) => {
  if (DEMO_READONLY && isDemoUser(req.user)) {
    return res.status(403).json({ error: 'demo_readonly', message: 'Демо-аккаунт доступен только для просмотра.' })
  }
  if (!checkRateLimit(`export:${req.user.id}`, 10, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'rate_limited', message: 'Слишком часто. Попробуйте позже.' })
  }
  const models = db.models
    .filter((m) => m.ownerId === req.user.id)
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
    .map((model) => ({
      id: model.id,
      name: model.name,
      fileName: model.fileName,
      size: model.size,
      stats: model.stats,
      meshCheck: model.meshCheck,
      smoothing: model.smoothing !== false,
      stones: model.stones
        ? { fileName: model.stones.fileName, size: model.stones.size, createdAt: model.stones.createdAt }
        : null,
      stonesTable: sanitizeStonesTable(model.stonesTable),
      createdAt: model.createdAt,
      updatedAt: model.updatedAt,
      deletedAt: model.deletedAt || null,
      share: {
        token: model.shareToken || null,
        revokedAt: model.shareRevokedAt || null,
        finishedAt: model.shareFinishedAt || null,
        expiresAt: model.shareExpiresAt || null,
        hasPassword: Boolean(model.sharePasswordHash),
        downloadsDisabled: Boolean(model.shareDownloadsDisabled),
      },
      parts: (model.parts || []).map((part) => ({
        id: part.id,
        name: part.name,
        fileName: part.fileName,
        size: part.size,
        stats: part.stats,
        meshCheck: part.meshCheck,
      })),
      counts: modelCounts(model),
      comments: (model.comments || []).map((comment) => ({
        id: comment.id,
        authorType: comment.authorType,
        authorName: comment.authorName,
        partId: comment.partId || 'assembly',
        text: comment.text,
        point: comment.point,
        sketch: sanitizeImageDataUrl(comment.sketch, 2_500_000),
        createdAt: comment.createdAt,
        resolved: Boolean(comment.resolved),
        hidden: Boolean(comment.hidden),
        hiddenAt: comment.hiddenAt || null,
        reply: comment.reply || null,
        repliedAt: comment.repliedAt || null,
      })),
      events: (model.events || []).map((event) => ({
        id: event.id,
        type: event.type,
        at: event.at,
        visitorLabel: model.visitors?.[event.visitorId]?.label || null,
        kind: event.kind || null,
        shrinkPct: event.shrinkPct ?? null,
      })),
    }))
  const payload = {
    exportedAt: new Date().toISOString(),
    service: 'JewelCast',
    user: publicUser(req.user),
    telegramLinked: Boolean(req.user.telegramChatId),
    twoFactorEnabled: twoFactorEnabled(req.user),
    models,
  }
  res.setHeader('Content-Disposition', contentDisposition('jewelcast-data-export.json', false))
  res.json(payload)
})

app.delete('/api/me', requireUser, async (req, res) => {
  if (!checkRateLimit(`account-delete:${req.user.id}`, 5, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'rate_limited', message: 'Слишком часто. Попробуйте позже.' })
  }
  if (isOwnerUser(req.user)) {
    return res.status(403).json({ error: 'owner_protected', message: 'Аккаунт владельца сервиса нельзя удалить из профиля' })
  }
  if (isAdminUser(req.user) && !db.users.some((u) => u.id !== req.user.id && isAdminUser(u))) {
    return res.status(400).json({ error: 'last_admin', message: 'Нельзя удалить последнего администратора' })
  }
  const password = String(req.body?.password || '')
  if (!password || password.length > 200 || !(await checkPassword(password, req.user))) {
    return res.status(400).json({ error: 'bad_password', message: 'Неверный пароль' })
  }
  const userId = req.user.id
  const owned = db.models.filter((m) => m.ownerId === userId)
  const storedFiles = [
    ...owned.flatMap((m) => modelStoredFiles(m)),
    ...(req.user.portfolioWorks || []).map((work) => work.storedName).filter(Boolean),
  ]
  const pendingKeys = Array.from(pendingUploads.entries())
    .filter(([, item]) => item.userId === userId)
    .map(([key]) => key)
  db.models = db.models.filter((m) => m.ownerId !== userId)
  db.users = db.users.filter((u) => u.id !== userId)
  for (const [token, session] of Object.entries(db.sessions)) {
    if (session.userId === userId) delete db.sessions[token]
  }
  clearSessionCookie(res)
  save()
  for (const model of owned) {
    closeModelStreams(model.id)
    closeStreamSet(ownerModelStreams, model.id)
  }
  closeStreamSet(userStreams, userId)
  const results = await Promise.allSettled([
    ...storedFiles.map((name) => deleteUploadFile(name)),
    ...pendingKeys.map((key) => discardPendingUpload(key)),
  ])
  for (const result of results) {
    if (result.status === 'rejected') console.error('Не удалось удалить файл при удалении аккаунта:', result.reason?.message || result.reason)
  }
  save()
  try {
    await flushRemoteSave()
  } catch (error) {
    console.error('Не удалось сохранить удаление аккаунта в Postgres:', error.message)
  }
  res.json({ ok: true })
})

app.get('/api/stream', requireUser, (req, res) => {
  if (!subscribeUser(req.user.id, req, res, {
    userId: req.user.id,
    sessionToken: req.sessionToken,
    expiresAt: sessionExpiresAt(req.session),
  })) {
    return res.status(429).json({ error: 'too_many_streams', message: 'Слишком много открытых подключений. Закройте лишние вкладки.' })
  }
})

/* ------------------------------ telegram bot ---------------------------- */

app.get('/api/config', (req, res) => {
  const status = getTelegramStatus(null)
  res.json({
    telegram: { configured: status.configured, botUsername: status.botUsername },
    email: { configured: canDeliverEmail() },
    uploads: { direct: isS3Configured() },
    supportEmail: process.env.SUPPORT_EMAIL || '',
  })
})

app.get('/api/me/telegram', requireUser, async (req, res) => {
  if (isTelegramConfigured() && !getTelegramBotUsername()) {
    await ensureTelegramBotInfo()
  }
  res.json(getTelegramStatus(req.user))
})

app.post('/api/me/telegram/link', requireUser, async (req, res) => {
  if (!isTelegramConfigured()) {
    return res.status(503).json({ error: 'telegram_not_configured', message: 'Telegram-бот не настроен' })
  }
  if (!checkRateLimit(`telegram-link-request:${req.user.id}`, 20, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'rate_limited', message: 'Слишком много запросов кода. Попробуйте позже.' })
  }
  await ensureTelegramBotInfo()
  const code = crypto.randomBytes(8).toString('hex').toUpperCase()
  const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString()
  req.user.telegramLinkCode = code
  req.user.telegramLinkCodeExpiresAt = expiresAt
  save()
  const username = getTelegramBotUsername()
  res.json({
    code,
    expiresAt,
    botUsername: username || null,
    deepLink: username ? `https://t.me/${encodeURIComponent(username)}?start=${code}` : null,
    linked: Boolean(req.user.telegramChatId),
  })
})

app.post('/api/me/telegram/unlink', requireUser, (req, res) => {
  req.user.telegramChatId = null
  req.user.telegramLinkCode = null
  req.user.telegramLinkCodeExpiresAt = null
  save()
  res.json(getTelegramStatus(req.user))
})

app.post('/api/me/telegram/test', requireUser, async (req, res) => {
  if (!req.user.telegramChatId) {
    return res.status(400).json({ error: 'telegram_not_linked', message: 'Сначала подключите Telegram' })
  }
  if (!checkRateLimit(`telegram-test:${req.user.id}`, 5, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'rate_limited', message: 'Слишком часто. Попробуйте позже.' })
  }
  try {
    await sendTestTelegram(req.user)
    res.json({ ok: true })
  } catch (error) {
    console.error('Telegram test failed:', error.message)
    res.status(502).json({ error: 'telegram_failed', message: 'Не удалось отправить сообщение в Telegram' })
  }
})

app.post('/api/telegram/webhook', async (req, res) => {
  if (!isTelegramConfigured()) {
    return res.status(404).json({ error: 'telegram_not_configured' })
  }
  const provided = req.headers['x-telegram-bot-api-secret-token'] || ''
  if (!safeSecretEqual(provided, getTelegramWebhookSecret())) {
    return res.status(403).json({ error: 'forbidden' })
  }
  try {
    await handleTelegramUpdate(req.body)
    res.json({ ok: true })
  } catch (error) {
    console.error('Telegram webhook handler failed:', error.message)
    res.status(500).json({ error: 'telegram_processing_failed' })
  }
})

/* ------------------------------- models -------------------------------- */

app.get('/api/models', requireUser, (req, res) => {
  const models = db.models
    .filter((m) => m.ownerId === req.user.id && !m.deletedAt)
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
  const totals = models.reduce(
    (acc, m) => {
      const counts = modelCounts(m)
      acc.views += counts.views
      acc.downloads += counts.downloads
      acc.comments += counts.comments
      return acc
    },
    { views: 0, downloads: 0, comments: 0 },
  )
  res.json({ models: models.map((m) => publicModel(m, req.user)), totals })
})

app.post('/api/uploads/presign', requireUser, async (req, res) => {
  if (!isS3Configured()) {
    return res.status(409).json({ error: 'direct_upload_unavailable', message: 'Прямая загрузка недоступна: S3/R2 не настроен' })
  }
  if (!checkRateLimit(`presign:${req.user.id}`, 300, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'rate_limited', message: 'Слишком много загрузок. Попробуйте позже.' })
  }
  const size = Number(req.body?.size)
  if (!Number.isInteger(size) || size <= 0) {
    return res.status(400).json({ error: 'bad_file', message: 'Некорректный размер файла' })
  }
  if (size > 150 * 1024 * 1024) {
    return res.status(413).json({ error: 'too_large', message: 'Файл слишком большой (макс. 150 МБ)' })
  }
  const { activeCount, usedBytes } = userStorageUsage(req.user.id)
  if (activeCount >= MAX_MODELS_PER_USER) {
    return res.status(409).json({ error: 'too_many_models', message: `Достигнут лимит моделей (макс. ${MAX_MODELS_PER_USER})` })
  }
  if (usedBytes >= MAX_USER_STORAGE_BYTES) {
    return res.status(413).json({ error: 'storage_quota', message: 'Недостаточно места в хранилище. Удалите старые модели.' })
  }
  const pending = pendingUploadStats(req.user.id)
  if (pending.count >= MAX_PENDING_UPLOADS || pending.bytes + size > MAX_PENDING_UPLOAD_BYTES) {
    return res.status(429).json({
      error: 'too_many_pending_uploads',
      message: 'Слишком много незавершённых загрузок. Дождитесь их окончания или попробуйте позже.',
    })
  }
  if (usedBytes + pending.bytes + size > MAX_USER_STORAGE_BYTES) {
    return res.status(413).json({ error: 'storage_quota', message: 'Недостаточно места в хранилище. Удалите старые модели.' })
  }
  // Резервируем место в pending до await: параллельные presign-запросы не обойдут лимит
  const key = `${directKeyPrefix(req.user.id)}-${crypto.randomUUID()}.stl`
  trackPendingUpload(req.user.id, key, size)
  try {
    const uploadUrl = await presignS3Put(key, 300, size)
    res.json({
      key,
      uploadUrl,
      method: 'PUT',
      headers: { 'Content-Type': 'model/stl' },
      expiresIn: 300,
    })
  } catch (error) {
    forgetPendingUpload(key)
    console.error('Не удалось подготовить presigned URL:', error.message)
    res.status(502).json({ error: 'storage_unavailable', message: 'Не удалось подготовить загрузку в хранилище' })
  }
})

app.post('/api/models', requireUser, modelUploadGate, jsonUpload, async (req, res) => {
  try {
    await createModel(req, res)
  } finally {
    req.releaseModelUpload?.()
  }
})

async function createModel(req, res) {
  const { name, fileName, dataBase64, directKey, thumbnail, stats, meshCheck, smoothing, parts } = req.body || {}
  const activeModels = db.models.filter((m) => m.ownerId === req.user.id && !m.deletedAt)
  if (activeModels.length >= MAX_MODELS_PER_USER) {
    return res.status(409).json({ error: 'too_many_models', message: `Достигнут лимит моделей (макс. ${MAX_MODELS_PER_USER})` })
  }
  const usedBytes = activeModels.reduce(
    (sum, m) => sum
      + (Number(m.size) || 0)
      + (m.parts || []).reduce((partSum, p) => partSum + (Number(p.size) || 0), 0)
      + (Number(m.stones?.size) || 0),
    0,
  )
  const cleanName = String(name || fileName || 'Без названия').trim().slice(0, 160) || 'Без названия'
  const cleanFileName = String(fileName || 'model.stl').replace(/[\\/:*?"<>|]/g, '_').slice(0, 200)
  const partInputs = Array.isArray(parts) ? parts : []
  if (partInputs.length > 40) {
    return res.status(400).json({ error: 'too_many_parts', message: 'Слишком много деталей (макс. 40)' })
  }

  const directMode = typeof directKey === 'string' && directKey.length > 0
  const ownedDirectKeys = []
  const cleanupDirectUploads = async () => {
    const keys = ownedDirectKeys.splice(0)
    if (keys.length === 0) return
    await Promise.allSettled(keys.map((key) => discardPendingUpload(key)))
  }

  if (directMode) {
    if (!isS3Configured()) {
      return res.status(400).json({ error: 'direct_upload_unavailable', message: 'Прямая загрузка недоступна: S3/R2 не настроен' })
    }
    const requestedKeys = [String(directKey)]
    for (let index = 0; index < partInputs.length; index++) {
      const part = partInputs[index] || {}
      const partKey = typeof part.storedKey === 'string' ? part.storedKey : ''
      if (!partKey) {
        return res.status(400).json({ error: 'bad_file', message: `Деталь ${index + 1}: не передан ключ загрузки` })
      }
      requestedKeys.push(partKey)
    }
    const seenKeys = new Set()
    for (let index = 0; index < requestedKeys.length; index++) {
      const key = requestedKeys[index]
      if (!isValidDirectKey(req.user.id, key)) {
        return res.status(400).json({
          error: 'bad_key',
          message: index === 0 ? 'Некорректный ключ загруженного файла' : `Деталь ${index}: некорректный ключ`,
        })
      }
      if (seenKeys.has(key)) {
        return res.status(400).json({ error: 'bad_key', message: 'Ключи файлов не должны повторяться' })
      }
      if (modelReferencesDirectKey(key)) {
        return res.status(400).json({ error: 'bad_key', message: 'Этот файл уже используется другой моделью' })
      }
      seenKeys.add(key)
    }
    ownedDirectKeys.push(...requestedKeys)
  }

  let buffer = null
  let storedName = null
  let mainSize = 0
  let decodedParts = []

  if (directMode) {
    storedName = String(directKey)
    const info = await inspectDirectStl(storedName)
    if (info.error === 'missing') {
      await cleanupDirectUploads()
      return res.status(400).json({ error: 'upload_not_found', message: 'Загруженный файл не найден в хранилище' })
    }
    if (info.error === 'too_large') {
      await cleanupDirectUploads()
      return res.status(413).json({ error: 'too_large', message: 'Файл слишком большой (макс. 150 МБ)' })
    }
    if (info.error === 'bad_file') {
      await cleanupDirectUploads()
      return res.status(400).json({ error: 'bad_file', message: 'Файл не похож на STL' })
    }
    mainSize = info.size
  } else {
    const decoded = decodeBase64Strict(dataBase64, 150 * 1024 * 1024)
    if (decoded.error === 'too_large') {
      return res.status(413).json({ error: 'too_large', message: 'Файл слишком большой (макс. 150 МБ)' })
    }
    if (!decoded.buffer) {
      return res.status(400).json({ error: 'no_file', message: 'Не передан корректный файл модели' })
    }
    buffer = decoded.buffer
    if (!looksLikeStl(buffer)) {
      return res.status(400).json({ error: 'bad_file', message: 'Файл не похож на STL' })
    }
    mainSize = buffer.length
  }

  let totalSize = mainSize
  for (let index = 0; index < partInputs.length; index++) {
    const part = partInputs[index] || {}
    if (directMode) {
      const partKey = String(part.storedKey)
      const info = await inspectDirectStl(partKey)
      if (info.error === 'missing') {
        await cleanupDirectUploads()
        return res.status(400).json({ error: 'upload_not_found', message: `Деталь ${index + 1} не найдена в хранилище` })
      }
      if (info.error === 'too_large') {
        await cleanupDirectUploads()
        return res.status(413).json({ error: 'too_large', message: `Деталь ${index + 1} слишком большая` })
      }
      if (info.error === 'bad_file') {
        await cleanupDirectUploads()
        return res.status(400).json({ error: 'bad_file', message: `Деталь ${index + 1} не похожа на STL` })
      }
      totalSize += info.size
      if (totalSize > 200 * 1024 * 1024) {
        await cleanupDirectUploads()
        return res.status(413).json({ error: 'too_large', message: 'Суммарный размер модели и деталей больше 200 МБ' })
      }
      decodedParts.push({ part, index, storedKey: partKey, size: info.size })
      continue
    }
    if (typeof part.dataBase64 !== 'string' || part.dataBase64.length < 100) continue
    const decodedPart = decodeBase64Strict(part.dataBase64, 150 * 1024 * 1024)
    if (decodedPart.error === 'too_large') {
      return res.status(413).json({ error: 'too_large', message: 'Деталь слишком большая' })
    }
    if (!decodedPart.buffer || !looksLikeStl(decodedPart.buffer)) {
      return res.status(400).json({ error: 'bad_file', message: `Деталь ${index + 1} не похожа на STL` })
    }
    totalSize += decodedPart.buffer.length
    if (totalSize > 200 * 1024 * 1024) {
      return res.status(413).json({ error: 'too_large', message: 'Суммарный размер модели и деталей больше 200 МБ' })
    }
    decodedParts.push({ part, index, buffer: decodedPart.buffer, size: decodedPart.buffer.length })
  }
  if (usedBytes + totalSize > MAX_USER_STORAGE_BYTES) {
    await cleanupDirectUploads()
    const limitMb = Math.round(MAX_USER_STORAGE_BYTES / (1024 * 1024))
    return res.status(413).json({
      error: 'storage_quota',
      message: `Недостаточно места в хранилище (лимит ${limitMb} МБ на аккаунт). Удалите старые модели.`,
    })
  }

  const accountOwner = db.users.find((u) => u.id === req.user.id)
  if (!accountOwner || accountOwner.blocked) {
    await cleanupDirectUploads()
    return res.status(403).json({ error: 'account_blocked', message: 'Аккаунт недоступен' })
  }

  const id = crypto.randomUUID()
  const savedUploads = []
  let insertedModel = null
  try {
    if (!directMode) {
      storedName = `${id}.stl`
      await saveUploadFile(storedName, buffer)
      savedUploads.push(storedName)
    }

    const savedParts = []
    for (const item of decodedParts) {
      const { part, index } = item
      const partId = crypto.randomUUID()
      let partStoredName
      if (directMode) {
        partStoredName = item.storedKey
      } else {
        partStoredName = `${id}-part-${partId}.stl`
        await saveUploadFile(partStoredName, item.buffer)
        savedUploads.push(partStoredName)
      }
      const partFileName = String(part.fileName || `part-${index + 1}.stl`).replace(/[\\/:*?"<>|]/g, '_').slice(0, 200)
      const partName = String(part.name || partFileName.replace(/\.stl$/i, '') || `Деталь ${index + 1}`).trim().slice(0, 160)
      savedParts.push({
        id: partId,
        name: partName,
        fileName: partFileName,
        storedName: partStoredName,
        size: item.size,
        stats: sanitizeStats(part.stats),
        meshCheck: sanitizeMeshCheck(part.meshCheck),
      })
    }

    const liveOwner = db.users.find((u) => u.id === req.user.id && !u.blocked)
    if (!liveOwner) throw new Error('account_unavailable')

    const model = {
      id,
      ownerId: req.user.id,
      ownerName: req.user.name,
      name: cleanName,
      fileName: cleanFileName,
      storedName,
      size: mainSize,
      stats: sanitizeStats(stats),
      meshCheck: sanitizeMeshCheck(meshCheck),
      smoothing: smoothing !== false,
      parts: savedParts,
      stones: null,
      stonesTable: [],
      thumbnail: sanitizeImageDataUrl(thumbnail, MAX_THUMBNAIL_LENGTH),
      shareToken: null,
      shareRevokedAt: null,
      shareExpiresAt: null,
      sharePasswordSalt: null,
      sharePasswordHash: null,
      shareDownloadsDisabled: true,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      comments: [],
      events: [],
      visitors: {},
      deletedFor: {},
      deletedAt: null,
    }
    db.models.push(model)
    insertedModel = model
    for (const key of ownedDirectKeys) forgetPendingUpload(key)
    save()
    try {
      await flushRemoteSave()
    } catch (error) {
      console.error('Не удалось сохранить модель в Postgres (будет повтор):', error.message)
    }
    res.json({ model: publicModel(model, req.user) })
  } catch (error) {
    if (insertedModel) {
      db.models = db.models.filter((item) => item !== insertedModel)
    }
    await Promise.allSettled(savedUploads.map((name) => deleteUploadFile(name)))
    await cleanupDirectUploads()
    console.error('Не удалось сохранить модель:', error.message)
    if (!res.headersSent) {
      const blocked = error.message === 'account_unavailable'
      res.status(blocked ? 403 : 500).json({
        error: blocked ? 'account_blocked' : 'server_error',
        message: blocked ? 'Аккаунт недоступен' : 'Не удалось сохранить модель',
      })
    }
  }
}

app.get('/api/models/:id', requireUser, (req, res) => {
  const model = db.models.find((m) => m.id === req.params.id && m.ownerId === req.user.id && !m.deletedAt)
  if (!model) return res.status(404).json({ error: 'not_found', message: 'Модель не найдена' })
  const visitors = Object.values(model.visitors || {})
  const events = (model.events || [])
    .slice()
    .reverse()
    .slice(0, 2000)
    .map((e) => ({
      id: e.id,
      type: e.type,
      at: e.at,
      visitorId: e.visitorId,
      visitorLabel: model.visitors?.[e.visitorId]?.label || (e.visitorId ? 'Гость' : 'Дизайнер'),
      meta: e.kind || e.shrinkPct ? { kind: e.kind || null, shrinkPct: e.shrinkPct ?? null } : null,
    }))
  res.json({
    model: {
      ...publicModel(model, req.user),
      comments: (model.comments || []).map(publicComment),
      visitors,
      events,
      counts: modelCounts(model),
    },
  })
})

app.patch('/api/models/:id', requireUser, (req, res) => {
  const model = db.models.find((m) => m.id === req.params.id && m.ownerId === req.user.id && !m.deletedAt)
  if (!model) return res.status(404).json({ error: 'not_found' })
  const body = req.body || {}
  let nextStonesTable = null
  const hasStonesTable = Object.prototype.hasOwnProperty.call(body, 'stonesTable')
  if (hasStonesTable) {
    if (body.stonesTable !== null && !Array.isArray(body.stonesTable)) {
      return res.status(400).json({ error: 'bad_stones_table', message: 'Таблица камней должна быть списком строк' })
    }
    nextStonesTable = sanitizeStonesTable(body.stonesTable || [])
  }
  const name = String(body.name || '').trim()
  if (name) model.name = name.slice(0, 160)
  if (typeof body.smoothing === 'boolean') model.smoothing = body.smoothing
  if (hasStonesTable) model.stonesTable = nextStonesTable
  model.updatedAt = new Date().toISOString()
  save()
  broadcastModel(model, { kind: 'model-updated' })
  res.json({ model: publicModel(model, req.user) })
})

app.get('/api/models/:id/stream', requireUser, (req, res) => {
  const model = db.models.find((m) => m.id === req.params.id && m.ownerId === req.user.id && !m.deletedAt)
  if (!model) return res.status(404).json({ error: 'not_found' })
  if (!attachStream(ownerModelStreams, model.id, req, res, {
    maxTotal: 20,
    userId: req.user.id,
    sessionToken: req.sessionToken,
    expiresAt: sessionExpiresAt(req.session),
  })) {
    return res.status(429).json({ error: 'too_many_streams', message: 'Слишком много открытых подключений. Закройте лишние вкладки.' })
  }
})

app.delete('/api/models/:id', requireUser, async (req, res) => {
  const model = db.models.find((m) => m.id === req.params.id && m.ownerId === req.user.id && !m.deletedAt)
  if (!model) return res.status(404).json({ error: 'not_found' })
  if (uploadLocks.has(req.user.id) || stonesLocks.has(model.id)) {
    return res.status(409).json({ error: 'upload_in_progress', message: 'Дождитесь завершения загрузки перед удалением модели' })
  }
  model.deletedAt = new Date().toISOString()
  model.shareRevokedAt = model.shareRevokedAt || model.deletedAt
  const storedFiles = modelStoredFiles(model)
  save()
  broadcastModel(model, { kind: 'model-deleted' })
  closeModelStreams(model.id)
  closeStreamSet(ownerModelStreams, model.id)
  const results = await Promise.allSettled(storedFiles.map((storedName) => deleteUploadFile(storedName)))
  for (const result of results) {
    if (result.status === 'rejected') console.error('Не удалось удалить файл модели:', result.reason?.message || result.reason)
  }
  res.json({ ok: true })
})

app.get('/api/models/:id/model', requireUser, async (req, res) => {
  if (DEMO_READONLY && isDemoUser(req.user)) {
    return res.status(403).json({ error: 'demo_readonly', message: 'В демо-режиме исходный файл из кабинета недоступен — используйте публичную демо-ссылку.' })
  }
  const model = db.models.find((m) => m.id === req.params.id && m.ownerId === req.user.id && !m.deletedAt)
  if (!model) return res.status(404).json({ error: 'not_found' })
  const resolved = resolveModelFile(model, req.query.part)
  if (!resolved) return res.status(404).json({ error: 'part_not_found' })
  const localFile = await ensureLocalFile(resolved.storedName)
  if (!localFile) return res.status(404).json({ error: 'file_missing' })
  res.setHeader('Content-Type', 'model/stl')
  res.setHeader('Content-Disposition', contentDisposition(resolved.fileName, true))
  res.sendFile(localFile)
})

app.get('/api/models/:id/stones', requireUser, async (req, res) => {
  if (DEMO_READONLY && isDemoUser(req.user)) {
    return res.status(403).json({ error: 'demo_readonly', message: 'В демо-режиме файлы из кабинета недоступны.' })
  }
  const model = db.models.find((m) => m.id === req.params.id && m.ownerId === req.user.id && !m.deletedAt)
  if (!model) return res.status(404).json({ error: 'not_found' })
  if (!model.stones?.storedName) return res.status(404).json({ error: 'stones_not_found', message: 'Камни не загружены' })
  const localFile = await ensureLocalFile(model.stones.storedName)
  if (!localFile) return res.status(404).json({ error: 'file_missing', message: 'Файл камней не найден' })
  res.setHeader('Content-Type', 'model/stl')
  res.setHeader('Content-Disposition', contentDisposition(model.stones.fileName || 'stones.stl', true))
  res.sendFile(localFile)
})

app.post('/api/models/:id/stones/presign', requireUser, async (req, res) => {
  const model = db.models.find((m) => m.id === req.params.id && m.ownerId === req.user.id && !m.deletedAt)
  if (!model) return res.status(404).json({ error: 'not_found' })
  if (!isS3Configured()) {
    return res.status(409).json({ error: 'direct_upload_unavailable', message: 'Прямая загрузка недоступна: S3/R2 не настроен' })
  }
  if (!checkRateLimit(`stones-presign:${req.user.id}`, 120, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'rate_limited', message: 'Слишком много загрузок. Попробуйте позже.' })
  }
  const size = Number(req.body?.size)
  if (!Number.isInteger(size) || size <= 0) {
    return res.status(400).json({ error: 'bad_file', message: 'Некорректный размер файла' })
  }
  if (size > MAX_STONES_BYTES) {
    return res.status(413).json({ error: 'too_large', message: `Файл камней слишком большой (макс. ${Math.round(MAX_STONES_BYTES / (1024 * 1024))} МБ)` })
  }
  const { usedBytes } = userStorageUsage(req.user.id)
  const usedWithoutOld = Math.max(0, usedBytes - (Number(model.stones?.size) || 0))
  if (usedWithoutOld >= MAX_USER_STORAGE_BYTES) {
    return res.status(413).json({ error: 'storage_quota', message: 'Недостаточно места в хранилище. Удалите старые модели.' })
  }
  const pending = pendingUploadStats(req.user.id)
  if (pending.count >= MAX_PENDING_UPLOADS || pending.bytes + size > MAX_PENDING_UPLOAD_BYTES) {
    return res.status(429).json({
      error: 'too_many_pending_uploads',
      message: 'Слишком много незавершённых загрузок. Дождитесь их окончания или попробуйте позже.',
    })
  }
  if (usedWithoutOld + pending.bytes + size > MAX_USER_STORAGE_BYTES) {
    return res.status(413).json({ error: 'storage_quota', message: 'Недостаточно места в хранилище. Удалите старые модели.' })
  }
  const key = `${directKeyPrefix(req.user.id)}-${crypto.randomUUID()}.stl`
  trackPendingUpload(req.user.id, key, size)
  try {
    const uploadUrl = await presignS3Put(key, 300, size)
    res.json({
      key,
      uploadUrl,
      method: 'PUT',
      headers: { 'Content-Type': 'model/stl' },
      expiresIn: 300,
    })
  } catch (error) {
    forgetPendingUpload(key)
    console.error('Не удалось подготовить presigned URL для камней:', error.message)
    res.status(502).json({ error: 'storage_unavailable', message: 'Не удалось подготовить загрузку в хранилище' })
  }
})

app.post('/api/models/:id/stones', requireUser, stonesUploadGate, jsonStones, async (req, res) => {
  const model = req.stonesModel
  const { fileName, dataBase64, directKey } = req.body || {}
  const cleanFileName = String(fileName || 'stones.stl').replace(/[\\/:*?"<>|]/g, '_').slice(0, 200) || 'stones.stl'
  const directMode = typeof directKey === 'string' && directKey.length > 0
  let storedName = null
  let size = 0
  let committed = false
  const cleanupNew = async () => {
    if (!storedName) return
    const target = storedName
    storedName = null
    if (directMode) await discardPendingUpload(target)
    else {
      try {
        await deleteUploadFile(target)
      } catch (error) {
        console.error('Не удалось удалить файл камней:', error.message)
      }
    }
  }
  try {
    if (directMode) {
      if (!isS3Configured()) {
        return res.status(400).json({ error: 'direct_upload_unavailable', message: 'Прямая загрузка недоступна: S3/R2 не настроен' })
      }
      const key = String(directKey)
      if (!isValidDirectKey(req.user.id, key)) {
        return res.status(400).json({ error: 'bad_key', message: 'Некорректный ключ загруженного файла' })
      }
      if (modelReferencesDirectKey(key)) {
        return res.status(400).json({ error: 'bad_key', message: 'Этот файл уже используется другой моделью' })
      }
      storedName = key
      const info = await inspectDirectStl(key, MAX_STONES_BYTES)
      if (info.error === 'missing') {
        await cleanupNew()
        return res.status(400).json({ error: 'upload_not_found', message: 'Загруженный файл не найден в хранилище' })
      }
      if (info.error === 'too_large' || info.size > MAX_STONES_BYTES) {
        await cleanupNew()
        return res.status(413).json({ error: 'too_large', message: 'Файл камней слишком большой' })
      }
      if (info.error === 'bad_file') {
        await cleanupNew()
        return res.status(400).json({ error: 'bad_file', message: 'Файл камней не похож на STL' })
      }
      size = info.size
    } else {
      const decoded = decodeBase64Strict(dataBase64, MAX_STONES_BYTES)
      if (decoded.error === 'too_large') {
        return res.status(413).json({ error: 'too_large', message: 'Файл камней слишком большой' })
      }
      if (!decoded.buffer || !looksLikeStl(decoded.buffer)) {
        return res.status(400).json({ error: 'bad_file', message: 'Файл камней не похож на STL' })
      }
      storedName = `${model.id}-stones-${crypto.randomUUID()}.stl`
      size = decoded.buffer.length
      await saveUploadFile(storedName, decoded.buffer)
    }
    if (!db.models.includes(model) || model.deletedAt || !db.users.some((u) => u.id === req.user.id && !u.blocked)) {
      await cleanupNew()
      return res.status(404).json({ error: 'not_found', message: 'Модель или аккаунт уже удалены' })
    }
    const { usedBytes } = userStorageUsage(req.user.id)
    const usedWithoutOld = Math.max(0, usedBytes - (Number(model.stones?.size) || 0))
    if (usedWithoutOld + size > MAX_USER_STORAGE_BYTES) {
      await cleanupNew()
      const limitMb = Math.round(MAX_USER_STORAGE_BYTES / (1024 * 1024))
      return res.status(413).json({
        error: 'storage_quota',
        message: `Недостаточно места в хранилище (лимит ${limitMb} МБ на аккаунт). Удалите старые модели.`,
      })
    }
    const oldStoredName = model.stones?.storedName || null
    model.stones = {
      storedName,
      fileName: cleanFileName,
      size,
      createdAt: new Date().toISOString(),
    }
    model.updatedAt = new Date().toISOString()
    if (directMode) forgetPendingUpload(storedName)
    save()
    committed = true
    if (oldStoredName && oldStoredName !== model.stones.storedName) {
      try {
        await deleteUploadFile(oldStoredName)
      } catch (error) {
        console.error('Не удалось удалить старый файл камней:', error.message)
      }
    }
    broadcastModel(model, { kind: 'model-updated' })
    res.json({ ok: true, model: publicModel(model, req.user) })
  } catch (error) {
    console.error('Не удалось сохранить камни:', error.message)
    if (!committed) await cleanupNew()
    if (!res.headersSent) res.status(500).json({ error: 'server_error', message: 'Не удалось сохранить файл камней' })
  } finally {
    req.releaseStonesUpload?.()
  }
})

app.delete('/api/models/:id/stones', requireUser, async (req, res) => {
  const model = db.models.find((m) => m.id === req.params.id && m.ownerId === req.user.id && !m.deletedAt)
  if (!model) return res.status(404).json({ error: 'not_found' })
  if (stonesLocks.has(model.id) || uploadLocks.has(req.user.id)) {
    return res.status(409).json({ error: 'upload_in_progress', message: 'Дождитесь завершения операции с камнями' })
  }
  stonesLocks.add(model.id)
  try {
    if (!model.stones) return res.status(404).json({ error: 'no_stones', message: 'Камни не загружены' })
    const storedName = model.stones.storedName
    model.stones = null
    model.updatedAt = new Date().toISOString()
    save()
    broadcastModel(model, { kind: 'model-updated' })
    if (storedName) {
      try {
        await deleteUploadFile(storedName)
      } catch (error) {
        console.error('Не удалось удалить файл камней:', error.message)
      }
    }
    res.json({ ok: true, model: publicModel(model, req.user) })
  } finally {
    stonesLocks.delete(model.id)
  }
})

app.post('/api/models/:id/share', requireUser, (req, res) => {
  const model = db.models.find((m) => m.id === req.params.id && m.ownerId === req.user.id && !m.deletedAt)
  if (!model) return res.status(404).json({ error: 'not_found' })
  if (!model.shareToken || model.shareRevokedAt || isLinkExpired(model)) {
    model.shareToken = crypto.randomBytes(20).toString('hex')
    model.shareRevokedAt = null
    model.shareFinishedAt = null
    if (isLinkExpired(model)) model.shareExpiresAt = null
    // Новая ссылка по умолчанию создаётся без возможности скачивания STL и техкарты
    model.shareDownloadsDisabled = true
  }
  model.updatedAt = new Date().toISOString()
  save()
  broadcastModel(model, { kind: 'model-updated' })
  res.json({
    token: model.shareToken,
    shareExpiresAt: model.shareExpiresAt || null,
    shareHasPassword: Boolean(model.sharePasswordHash),
    shareDownloadsDisabled: Boolean(model.shareDownloadsDisabled),
  })
})

app.patch('/api/models/:id/share', requireUser, async (req, res) => {
  const model = db.models.find((m) => m.id === req.params.id && m.ownerId === req.user.id && !m.deletedAt)
  if (!model) return res.status(404).json({ error: 'not_found' })
  if (!model.shareToken) return res.status(400).json({ error: 'no_link', message: 'Сначала создайте ссылку' })
  const body = req.body || {}
  const hasExpires = Object.prototype.hasOwnProperty.call(body, 'expiresAt')
  const hasPassword = Object.prototype.hasOwnProperty.call(body, 'password')
  const hasDownloadsDisabled = Object.prototype.hasOwnProperty.call(body, 'downloadsDisabled')
  let nextExpiresAt = model.shareExpiresAt || null
  if (hasExpires) {
    const raw = body.expiresAt
    if (!raw) {
      nextExpiresAt = null
    } else {
      const time = new Date(raw).getTime()
      if (!Number.isFinite(time)) return res.status(400).json({ error: 'bad_expires', message: 'Некорректная дата окончания' })
      nextExpiresAt = new Date(time).toISOString()
    }
  }
  let nextDownloadsDisabled = Boolean(model.shareDownloadsDisabled)
  if (hasDownloadsDisabled) {
    if (typeof body.downloadsDisabled !== 'boolean') {
      return res.status(400).json({ error: 'bad_request', message: 'Параметр downloadsDisabled должен быть true или false' })
    }
    nextDownloadsDisabled = body.downloadsDisabled
  }
  let nextPasswordSalt = model.sharePasswordSalt || null
  let nextPasswordHash = model.sharePasswordHash || null
  if (hasPassword) {
    const raw = body.password
    if (raw === null || raw === '') {
      nextPasswordSalt = null
      nextPasswordHash = null
    } else {
      const password = String(raw).trim()
      if (password.length < 8) return res.status(400).json({ error: 'bad_password', message: 'Пароль на ссылку минимум 8 символов' })
      if (password.length > 100) return res.status(400).json({ error: 'bad_password', message: 'Пароль на ссылку слишком длинный' })
      if (!checkRateLimit(`share-password:${req.user.id}`, 30, 10 * 60 * 1000)) {
        return res.status(429).json({ error: 'rate_limited', message: 'Слишком часто меняете пароль ссылки. Попробуйте позже.' })
      }
      const { salt, hash } = await hashPassword(password)
      nextPasswordSalt = salt
      nextPasswordHash = hash
    }
  }
  // Применяем изменения только после успешной валидации всех полей
  if (hasExpires) model.shareExpiresAt = nextExpiresAt
  if (hasPassword) {
    model.sharePasswordSalt = nextPasswordSalt
    model.sharePasswordHash = nextPasswordHash
  }
  if (hasDownloadsDisabled) model.shareDownloadsDisabled = nextDownloadsDisabled
  model.updatedAt = new Date().toISOString()
  save()
  // Сообщаем открытым вкладкам новые условия (в т.ч. запрет скачивания), затем при смене
  // пароля/срока закрываем публичные SSE — клиенты переподключатся и проверят доступ заново
  broadcastModel(model, { kind: 'model-updated' })
  if (hasPassword || hasExpires) {
    closeModelStreams(model.id)
  }
  res.json({
    ok: true,
    shareExpiresAt: model.shareExpiresAt || null,
    shareHasPassword: Boolean(model.sharePasswordHash),
    shareDownloadsDisabled: Boolean(model.shareDownloadsDisabled),
  })
})

app.post('/api/models/:id/share/revoke', requireUser, (req, res) => {
  const model = db.models.find((m) => m.id === req.params.id && m.ownerId === req.user.id && !m.deletedAt)
  if (!model) return res.status(404).json({ error: 'not_found' })
  model.shareRevokedAt = new Date().toISOString()
  model.updatedAt = model.shareRevokedAt
  save()
  broadcastModel(model, { kind: 'model-updated' })
  closeModelStreams(model.id)
  res.json({ ok: true })
})

app.post('/api/models/:id/comments', requireUser, (req, res) => {
  const model = db.models.find((m) => m.id === req.params.id && m.ownerId === req.user.id && !m.deletedAt)
  if (!model) return res.status(404).json({ error: 'not_found' })
  if ((model.comments || []).length >= MAX_COMMENTS_PER_MODEL) {
    return res.status(409).json({ error: 'too_many_comments', message: 'У модели слишком много правок — удалите старые' })
  }
  const point = sanitizePoint(req.body?.point)
  const text = String(req.body?.text || '').trim().slice(0, 4000)
  const rawSketch = req.body?.sketch
  const parsedSketch = parseCommentSketch(rawSketch)
  if (parsedSketch.error) return res.status(400).json({ error: parsedSketch.error, message: parsedSketch.message })
  const sketch = parsedSketch.sketch
  const partId = resolvePartId(model, req.body?.partId)
  if (!point) return res.status(400).json({ error: 'bad_point', message: 'Нет точки на модели' })
  if (!partId) return res.status(400).json({ error: 'bad_part', message: 'Деталь не найдена' })
  if (!text && !sketch) return res.status(400).json({ error: 'empty', message: 'Добавьте текст или рисунок' })
  if (!ensureSketchQuota(model, sketch)) {
    return res.status(413).json({ error: 'sketch_quota', message: 'Слишком много рисунков в правках. Удалите старые правки или оставьте текстовый комментарий.' })
  }
  const comment = {
    id: crypto.randomUUID(),
    authorType: 'designer',
    authorName: req.user.name,
    partId,
    text,
    point,
    sketch,
    createdAt: new Date().toISOString(),
    resolved: false,
  }
  model.comments.push(comment)
  model.updatedAt = comment.createdAt
  addEvent(model, null, 'comment', { kind: 'designer' })
  save()
  broadcastModel(model, { kind: 'comment-added', commentId: comment.id, authorType: 'designer' })
  res.json({ comment: publicComment(comment) })
})

app.patch('/api/models/:id/comments/:commentId', requireUser, (req, res) => {
  const model = db.models.find((m) => m.id === req.params.id && m.ownerId === req.user.id && !m.deletedAt)
  if (!model) return res.status(404).json({ error: 'not_found' })
  const comment = (model.comments || []).find((c) => c.id === req.params.commentId)
  if (!comment) return res.status(404).json({ error: 'not_found' })
  if (typeof req.body?.resolved === 'boolean') comment.resolved = req.body.resolved
  if (typeof req.body?.hidden === 'boolean') {
    comment.hidden = req.body.hidden
    comment.hiddenAt = req.body.hidden ? new Date().toISOString() : null
  }
  if (Object.prototype.hasOwnProperty.call(req.body || {}, 'reply')) {
    const raw = String(req.body.reply || '').trim().slice(0, 2000)
    comment.reply = raw || null
    comment.repliedAt = raw ? new Date().toISOString() : null
  }
  model.updatedAt = new Date().toISOString()
  save()
  broadcastModel(model, { kind: 'comment-updated', commentId: comment.id, authorType: 'designer' })
  res.json({ comment: publicComment(comment) })
})

app.delete('/api/models/:id/comments/:commentId', requireUser, (req, res) => {
  const model = db.models.find((m) => m.id === req.params.id && m.ownerId === req.user.id && !m.deletedAt)
  if (!model) return res.status(404).json({ error: 'not_found' })
  const index = (model.comments || []).findIndex((c) => c.id === req.params.commentId)
  if (index < 0) return res.status(404).json({ error: 'not_found' })
  model.comments.splice(index, 1)
  model.updatedAt = new Date().toISOString()
  save()
  broadcastModel(model, { kind: 'comment-deleted', commentId: req.params.commentId, authorType: 'designer' })
  res.json({ ok: true })
})

/* ------------------------------- public -------------------------------- */

// Дешёвый общий лимит до поиска токена по моделям (защита от перебора/флуда невалидными токенами)
app.use('/api/public', (req, res, next) => {
  if (!checkRateLimit(`public-gate:${req.ip}`, 600, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'rate_limited', message: 'Слишком много запросов. Попробуйте позже.' })
  }
  next()
})

app.get('/api/public/:token/stream', async (req, res) => {
  if (!requireBrowserContext(req, res)) return
  const model = findModelByToken(req.params.token)
  if (!(await checkPublicAccess(req, res, model))) return
  if (req.publicAccess === 'portfolio') {
    return res.status(403).json({ error: 'portfolio_view_readonly', message: 'Портфолио доступно только для просмотра' })
  }
  if (!checkRateLimit(`public-stream:${req.ip}`, 120, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'rate_limited', message: 'Слишком много подключений. Попробуйте позже.' })
  }
  const previewToken = req.publicAccess === 'preview' ? getPreviewToken(req.params.token) : null
  if (req.publicAccess === 'preview' && !previewToken) {
    return res.status(403).json({ error: 'admin_preview_forbidden', message: 'Предпросмотр истёк' })
  }
  const previewSession = previewToken ? currentSession(req) : null
  if (previewToken && !previewSession) {
    return res.status(403).json({ error: 'admin_preview_forbidden', message: 'Предпросмотр доступен только администратору' })
  }
  const streamVisitorId = sanitizeVisitorId(req.headers['x-visitor-id'] || req.query.vid || '')
  if (req.publicAccess === 'share' && streamVisitorId
    && Object.prototype.hasOwnProperty.call(model.deletedFor || {}, streamVisitorId)) {
    return res.status(410).json({ error: 'deleted_for_visitor' })
  }
  const rawExpiresAt = req.publicAccess === 'share' && model.shareExpiresAt
    ? new Date(model.shareExpiresAt).getTime()
    : 0
  const streamOptions = { maxTotal: 500, maxPerIp: 6, visitorId: streamVisitorId || '' }
  if (Number.isFinite(rawExpiresAt) && rawExpiresAt > 0) streamOptions.expiresAt = rawExpiresAt
  if (previewToken && previewSession) {
    streamOptions.userId = previewSession.userId
    streamOptions.sessionToken = previewSession.token
    const previewExpiry = Number(previewToken.expiresAt) || 0
    const sessionExpiry = sessionExpiresAt(previewSession)
    const expiries = [previewExpiry, sessionExpiry].filter((value) => Number.isFinite(value) && value > 0)
    streamOptions.expiresAt = expiries.length ? Math.min(...expiries) : previewExpiry
  }
  if (!attachStream(modelStreams, model.id, req, res, streamOptions)) {
    return res.status(429).json({ error: 'too_many_streams', message: 'Слишком много открытых подключений. Попробуйте позже.' })
  }
})

function createPreviewHeaderStampStream(watermark) {
  const label = Buffer.alloc(80, 0x20)
  label.write(String(watermark || 'JewelCast preview').replace(/[^\x20-\x7E]/g, ' ').slice(0, 80), 0, 'ascii')
  let pending = Buffer.alloc(0)
  let stamped = false
  return new Transform({
    transform(chunk, encoding, callback) {
      if (stamped) {
        callback(null, chunk)
        return
      }
      pending = Buffer.concat([pending, chunk])
      if (pending.length < 80) {
        callback()
        return
      }
      const out = Buffer.allocUnsafe(pending.length)
      label.copy(out, 0, 0, 80)
      pending.copy(out, 80, 80, pending.length)
      pending = Buffer.alloc(0)
      stamped = true
      callback(null, out)
    },
    flush(callback) {
      if (!stamped && pending.length) callback(null, pending)
      else callback()
    },
  })
}

function createPreviewAsciiStampStream(watermark) {
  const label = String(watermark || 'JewelCast preview').replace(/[^\x20-\x7E]/g, ' ').slice(0, 72)
  let buffered = Buffer.alloc(0)
  let done = false
  return new Transform({
    transform(chunk, encoding, callback) {
      if (done) {
        callback(null, chunk)
        return
      }
      buffered = Buffer.concat([buffered, chunk])
      const newline = buffered.indexOf(0x0a)
      if (newline < 0 && buffered.length < 4096) {
        callback()
        return
      }
      done = true
      if (newline < 0) {
        const out = buffered
        buffered = Buffer.alloc(0)
        callback(null, out)
        return
      }
      const rawFirst = buffered.subarray(0, newline)
      const firstText = rawFirst.toString('utf8').replace(/\r$/, '')
      if (!/^\s*solid\b/i.test(firstText)) {
        const out = buffered
        buffered = Buffer.alloc(0)
        callback(null, out)
        return
      }
      const eol = rawFirst.length > 0 && rawFirst[rawFirst.length - 1] === 0x0d ? '\r\n' : '\n'
      const rest = buffered.subarray(newline + 1)
      buffered = Buffer.alloc(0)
      const out = Buffer.concat([Buffer.from(`solid ${label}`, 'ascii'), Buffer.from(eol, 'ascii'), rest])
      callback(null, out)
    },
    flush(callback) {
      if (!done && buffered.length) callback(null, buffered)
      else callback()
    },
  })
}

async function streamProtectedPreview(res, localFile, viewerToken, watermark = '') {
  let isBinary = false
  let isAscii = false
  try {
    const stat = await fs.promises.stat(localFile)
    if (stat.size >= 15) {
      const handle = await fs.promises.open(localFile, 'r')
      try {
        const maxProbe = Math.min(4096, stat.size)
        const probe = Buffer.alloc(maxProbe)
        const { bytesRead } = await handle.read(probe, 0, maxProbe, 0)
        const head = probe.subarray(0, bytesRead)
        if (bytesRead >= 84 && stat.size >= 84) {
          const triangles = probe.readUInt32LE(80)
          isBinary = triangles >= 0 && 84 + triangles * 50 === stat.size
        }
        if (!isBinary) {
          const text = head.toString('utf8')
          isAscii = /^\s*solid\b/i.test(text) && /\bfacet\s+normal\b/i.test(text)
        }
      } finally {
        await handle.close()
      }
    }
  } catch {
    isBinary = false
    isAscii = false
  }
  res.setHeader('Content-Type', 'application/octet-stream')
  res.setHeader('X-JewelCast-Encoding', 'jc1')
  res.setHeader('Cache-Control', 'no-store')
  const source = fs.createReadStream(localFile)
  const mask = createPreviewMaskStream(viewerToken)
  source.on('error', () => {
    if (!res.headersSent) res.status(404).end()
    else res.destroy()
  })
  mask.on('error', () => res.destroy())
  if (isBinary && watermark) {
    const stamp = createPreviewHeaderStampStream(watermark)
    stamp.on('error', () => res.destroy())
    source.pipe(stamp).pipe(mask).pipe(res)
    return
  }
  if (isAscii && watermark) {
    const stamp = createPreviewAsciiStampStream(watermark)
    stamp.on('error', () => res.destroy())
    source.pipe(stamp).pipe(mask).pipe(res)
    return
  }
  source.pipe(mask).pipe(res)
}

function isSameOriginBrowserRequest(req) {
  const site = String(req.headers['sec-fetch-site'] || '').toLowerCase()
  if (site) return site === 'same-origin'
  const referer = String(req.headers.referer || '')
  if (!referer) return false
  try {
    return new URL(referer).host === String(req.headers.host || '')
  } catch {
    return false
  }
}

function requireBrowserContext(req, res) {
  if (isSameOriginBrowserRequest(req)) return true
  res.status(403).json({ error: 'browser_context_required', message: 'Откройте ссылку в браузере' })
  return false
}

function publicStlWatermark(visitorId, accessToken, downloadId = '') {
  const visitor = String(visitorId || '').replace(/[^\x20-\x7E]/g, ' ').trim().slice(0, 16)
  const link = String(accessToken || '').replace(/[^\x20-\x7E]/g, ' ').trim().slice(0, 8)
  const id = String(downloadId || '').replace(/[^a-f0-9]/gi, '').slice(0, 12)
  return `JewelCast STL | visitor:${visitor} | link:${link}${id ? ` | dl:${id}` : ''}`.slice(0, 80)
}

// Явно разрешённое скачивание тоже помечается водяным знаком в 80-байтном
// заголовке бинарного STL или в имени solid для ASCII-STL. Геометрия не меняется.
async function streamPublicStl(res, localFile, fileName, watermark) {
  let handle = null
  try {
    handle = await fs.promises.open(localFile, 'r')
    const stat = await handle.stat()
    const probe = Buffer.alloc(84)
    const { bytesRead } = await handle.read(probe, 0, 84, 0)
    const triangles = bytesRead === 84 ? probe.readUInt32LE(80) : -1
    const isBinaryStl = bytesRead === 84
      && stat.size >= 84
      && triangles >= 0
      && triangles <= 3_000_000
      && 84 + triangles * 50 === stat.size
    res.setHeader('Content-Type', 'model/stl')
    res.setHeader('Content-Disposition', contentDisposition(fileName, false))
    res.setHeader('Cache-Control', 'no-store')
    if (!isBinaryStl) {
      const head = Buffer.alloc(4096)
      const { bytesRead: headBytes } = await handle.read(head, 0, head.length, 0)
      const headBuf = head.subarray(0, headBytes)
      const preview = headBuf.toString('utf8')
      if (/^\s*solid\b/i.test(preview) && /\bfacet\s+normal\b/i.test(preview)) {
        let solidPos = 0
        while (solidPos < headBuf.length && [0x09, 0x0a, 0x0d, 0x20].includes(headBuf[solidPos])) solidPos += 1
        if (headBuf.subarray(solidPos, solidPos + 5).toString('ascii').toLowerCase() !== 'solid') solidPos = -1
        const newline = solidPos >= 0 ? headBuf.indexOf(0x0a, solidPos) : -1
        if (newline > solidPos) {
          const rawFirst = headBuf.subarray(solidPos, newline)
          const eol = rawFirst.length > 0 && rawFirst[rawFirst.length - 1] === 0x0d ? '\r\n' : '\n'
          const label = String(watermark || 'JewelCast STL').replace(/[^\x20-\x7E]/g, ' ').slice(0, 72)
          const newFirst = Buffer.from(`solid ${label}`, 'ascii')
          const tailStart = newline + 1
          const newLength = stat.size - tailStart + newFirst.length + Buffer.byteLength(eol)
          res.setHeader('Content-Length', String(newLength))
          res.write(newFirst)
          res.write(eol)
          const tail = handle.createReadStream({ start: tailStart, autoClose: true })
          handle = null
          res.on('close', () => tail.destroy())
          tail.on('error', () => res.destroy())
          tail.pipe(res)
          return
        }
      }
      await handle.close()
      handle = null
      res.sendFile(localFile)
      return
    }
    const label = String(watermark || 'JewelCast STL').replace(/[^\x20-\x7E]/g, ' ').slice(0, 80)
    const header = Buffer.alloc(84, 0x20)
    header.write(label, 0, 'ascii')
    probe.copy(header, 80, 80, 84)
    res.setHeader('Content-Length', String(stat.size))
    res.write(header)
    const tail = handle.createReadStream({ start: 84, autoClose: true })
    handle = null
    res.on('close', () => tail.destroy())
    tail.on('error', () => res.destroy())
    tail.pipe(res)
  } catch {
    if (handle) {
      try {
        await handle.close()
      } catch {
        // файл уже закрыт
      }
    }
    if (!res.headersSent) res.status(404).json({ error: 'file_missing', message: 'Файл модели не найден' })
    else res.destroy()
  }
}

function setViewCookie(res, accessToken, cookieSecret) {
  res.setHeader(
    'Set-Cookie',
    `${viewCookieName(accessToken)}=${cookieSecret}; Path=/api/public; HttpOnly; SameSite=Lax; Max-Age=900${cookieSecureFlag()}`,
  )
}

function requireViewerSession(req, res, model, visitorId, kind = 'model') {
  const viewerToken = String(req.headers['x-jewelcast-view'] || '')
  if (!isSameOriginBrowserRequest(req)) {
    res.status(403).json({ error: 'viewer_session_required', message: 'Обновите страницу, чтобы продолжить просмотр' })
    return null
  }
  const cookieSecret = parseCookies(req.headers.cookie || '')[viewCookieName(req.params.token)] || ''
  const ok = verifyViewerSession(viewerToken, {
    modelId: model.id,
    accessToken: req.params.token,
    visitorId: visitorId || '',
    userAgent: req.headers['user-agent'] || '',
    kind,
    cookieSecret,
    consume: true,
  })
  if (!ok) {
    res.status(403).json({ error: 'viewer_session_required', message: 'Обновите страницу, чтобы продолжить просмотр' })
    return null
  }
  return viewerToken
}

app.get('/api/public/:token', async (req, res) => {
  if (!requireBrowserContext(req, res)) return
  const model = findModelByToken(req.params.token)
  if (!(await checkPublicAccess(req, res, model))) return
  if (!checkRateLimit(`public-meta:${req.ip}`, 600, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'rate_limited', message: 'Слишком много запросов. Попробуйте позже.' })
  }
  const preview = req.publicAccess === 'preview'
  const portfolioView = req.publicAccess === 'portfolio'
  const rawVisitor = req.headers['x-visitor-id'] || req.query.vid || ''
  const visitorId = sanitizeVisitorId(rawVisitor)
  if (!visitorId) return res.status(400).json({ error: 'bad_visitor', message: 'Некорректный идентификатор гостя' })
  if (!checkRateLimit(`public-meta-visitor-global:${visitorId}`, 240, 10 * 60 * 1000)
    || !checkRateLimit(`public-meta-visitor:${model.id}:${visitorId}`, 180, 10 * 60 * 1000)
    || !checkRateLimit(`public-meta-model:${model.id}`, 3000, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'rate_limited', message: 'Слишком много запросов. Попробуйте позже.' })
  }
  if (preview || portfolioView) {
    const cookieSecret = crypto.randomBytes(16).toString('hex')
    const userAgent = req.headers['user-agent'] || ''
    const viewerToken = createViewerSession({ modelId: model.id, accessToken: req.params.token, visitorId, userAgent, kind: 'model', cookieSecret })
    const stonesToken = createViewerSession({ modelId: model.id, accessToken: req.params.token, visitorId, userAgent, kind: 'stones', cookieSecret })
    setViewCookie(res, req.params.token, cookieSecret)
    return res.json({
      deleted: false,
      viewerToken,
      stonesToken,
      adminPreview: preview || undefined,
      portfolioView: portfolioView || undefined,
      model: {
        name: model.name,
        fileName: model.fileName,
        size: model.size,
        stats: model.stats,
        meshCheck: model.meshCheck,
        thumbnail: modelThumbnail(model),
        createdAt: model.createdAt,
        ownerName: model.ownerName,
        ownerId: portfolioView ? model.ownerId : undefined,
        smoothing: model.smoothing !== false,
        downloadsDisabled: Boolean(model.shareDownloadsDisabled),
        hasStones: Boolean(model.stones),
        stones: model.stones
          ? { fileName: model.stones.fileName, size: model.stones.size, createdAt: model.stones.createdAt }
          : null,
        stonesTable: sanitizeStonesTable(model.stonesTable),
        fileUrl: `/api/public/${req.params.token}/model`,
        parts: (model.parts || []).map((part) => ({
          id: part.id,
          name: part.name,
          fileName: part.fileName,
          size: part.size,
          stats: part.stats,
          meshCheck: part.meshCheck,
        })),
        comments: portfolioView
          ? []
          : (model.comments || []).filter((comment) => !comment.hidden).map(publicComment),
      },
      visitor: null,
    })
  }
  const visitor = ensureVisitor(model, visitorId, req.headers['user-agent'], req.headers['x-referrer'])
  if (visitorId && Object.prototype.hasOwnProperty.call(model.deletedFor || {}, visitorId)) {
    return res.json({ deleted: true, model: { name: model.name } })
  }
  if (visitor) {
    const lastView = (model.events || []).filter((e) => e.type === 'view' && e.visitorId === visitorId).at(-1)
    if (!lastView || Date.now() - new Date(lastView.at).getTime() > 60_000) {
      addEvent(model, visitorId, 'view')
    }
    saveSoon()
  }
  const cookieSecret = crypto.randomBytes(16).toString('hex')
  const userAgent = req.headers['user-agent'] || ''
  const viewerToken = createViewerSession({ modelId: model.id, accessToken: req.params.token, visitorId, userAgent, kind: 'model', cookieSecret })
  const stonesToken = createViewerSession({ modelId: model.id, accessToken: req.params.token, visitorId, userAgent, kind: 'stones', cookieSecret })
  setViewCookie(res, req.params.token, cookieSecret)
  res.json({
    deleted: false,
    viewerToken,
    stonesToken,
    demoLink: model.shareToken === 'demo-link',
    model: {
      name: model.name,
      fileName: model.fileName,
      size: model.size,
      stats: model.stats,
      meshCheck: model.meshCheck,
      thumbnail: modelThumbnail(model),
      createdAt: model.createdAt,
      ownerName: model.ownerName,
      smoothing: model.smoothing !== false,
      downloadsDisabled: Boolean(model.shareDownloadsDisabled),
      hasStones: Boolean(model.stones),
      stones: model.stones
        ? { fileName: model.stones.fileName, size: model.stones.size, createdAt: model.stones.createdAt }
        : null,
      stonesTable: sanitizeStonesTable(model.stonesTable),
      fileUrl: `/api/public/${model.shareToken}/model`,
      parts: (model.parts || []).map((part) => ({
        id: part.id,
        name: part.name,
        fileName: part.fileName,
        size: part.size,
        stats: part.stats,
        meshCheck: part.meshCheck,
      })),
      comments: (model.comments || []).filter((comment) => !comment.hidden).map(publicComment),
    },
    visitor: visitor ? { label: visitor.label } : null,
  })
})

app.get('/api/public/:token/model', async (req, res) => {
  if (!requireBrowserContext(req, res)) return
  const model = findModelByToken(req.params.token)
  if (!(await checkPublicAccess(req, res, model))) return
  if (!checkRateLimit(`public-file:${req.ip}`, 600, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'rate_limited', message: 'Слишком много скачиваний. Попробуйте позже.' })
  }
  const previewView = req.publicAccess === 'preview'
  const portfolioView = req.publicAccess === 'portfolio'
  const rawVisitor = req.headers['x-visitor-id'] || req.query.vid || ''
  const visitorId = sanitizeVisitorId(rawVisitor)
  if (!visitorId) return res.status(400).json({ error: 'bad_visitor', message: 'Некорректный идентификатор гостя' })
  if (!previewView && !portfolioView && Object.prototype.hasOwnProperty.call(model.deletedFor || {}, visitorId)) {
    return res.status(410).json({ error: 'deleted_for_visitor' })
  }
  if (!checkRateLimit(`public-file-visitor:${model.id}:${visitorId}`, 120, 10 * 60 * 1000)
    || !checkRateLimit(`public-file-visitor-global:${visitorId}`, 180, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'rate_limited', message: 'Слишком много запросов модели. Попробуйте позже.' })
  }
  const downloadRequested = req.query.download === '1'
  if (downloadRequested) {
    if (portfolioView || previewView) {
      return res.status(403).json({ error: 'download_disabled', message: 'Скачивание моделей из портфолио и предпросмотра отключено' })
    }
    if (model.shareDownloadsDisabled) {
      return res.status(403).json({ error: 'downloads_disabled', message: 'Скачивание по этой ссылке отключено дизайнером' })
    }
    if (!checkRateLimit(`public-download:${model.id}:${visitorId}`, 60, 10 * 60 * 1000)
      || !checkRateLimit(`public-download-visitor:${visitorId}`, 60, 10 * 60 * 1000)) {
      return res.status(429).json({ error: 'rate_limited', message: 'Слишком много скачиваний. Попробуйте позже.' })
    }
  }
  const viewerToken = downloadRequested ? null : requireViewerSession(req, res, model, visitorId)
  if (!downloadRequested && !viewerToken) return
  const resolved = resolveModelFile(model, req.query.part)
  if (!resolved) return res.status(404).json({ error: 'part_not_found' })
  const localFile = await ensureLocalFile(resolved.storedName)
  if (!localFile) return res.status(404).json({ error: 'file_missing' })
  if (downloadRequested) {
    const downloadId = crypto.randomBytes(6).toString('hex')
    const rawShrink = Number(req.query.shrinkPct)
    const shrinkPct = Number.isFinite(rawShrink) && rawShrink >= 0 && rawShrink <= 25 ? rawShrink : null
    ensureVisitor(model, visitorId, req.headers['user-agent'], req.headers['x-referrer'])
    addEvent(model, visitorId, 'download-model', {
      kind: 'public-download',
      downloadId,
      ...(shrinkPct !== null ? { shrinkPct } : {}),
    })
    saveSoon()
    res.setHeader('X-JewelCast-Download-Id', downloadId)
    await streamPublicStl(res, localFile, resolved.fileName, publicStlWatermark(visitorId, req.params.token, downloadId))
    return
  }
  const partTag = req.query.part && req.query.part !== 'assembly'
    ? `part:${String(req.query.part).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 12)}`
    : 'model'
  const previewMark = `JewelCast preview | visitor:${visitorId.slice(0, 16)} | link:${req.params.token.slice(0, 8)} | ${partTag}`
  await streamProtectedPreview(res, localFile, viewerToken, previewMark)
})

app.get('/api/public/:token/stones', async (req, res) => {
  if (!requireBrowserContext(req, res)) return
  const model = findModelByToken(req.params.token)
  if (!(await checkPublicAccess(req, res, model))) return
  if (!checkRateLimit(`public-stones:${req.ip}`, 600, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'rate_limited', message: 'Слишком много запросов. Попробуйте позже.' })
  }
  if (!model.stones?.storedName) {
    return res.status(404).json({ error: 'stones_not_found', message: 'Камни не загружены' })
  }
  const previewView = req.publicAccess === 'preview'
  const portfolioView = req.publicAccess === 'portfolio'
  const rawVisitor = req.headers['x-visitor-id'] || req.query.vid || ''
  const visitorId = sanitizeVisitorId(rawVisitor)
  if (!visitorId) return res.status(400).json({ error: 'bad_visitor', message: 'Некорректный идентификатор гостя' })
  if (!previewView && !portfolioView && Object.prototype.hasOwnProperty.call(model.deletedFor || {}, visitorId)) {
    return res.status(410).json({ error: 'deleted_for_visitor' })
  }
  if (!checkRateLimit(`public-stones-visitor:${model.id}:${visitorId}`, 120, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'rate_limited', message: 'Слишком много запросов камней. Попробуйте позже.' })
  }
  const viewerToken = requireViewerSession(req, res, model, visitorId, 'stones')
  if (!viewerToken) return
  const localFile = await ensureLocalFile(model.stones.storedName)
  if (!localFile) return res.status(404).json({ error: 'file_missing', message: 'Файл камней не найден' })
  const previewMark = `JewelCast preview | visitor:${visitorId.slice(0, 16)} | link:${req.params.token.slice(0, 8)} | stones`
  await streamProtectedPreview(res, localFile, viewerToken, previewMark)
})

app.post('/api/public/:token/events', async (req, res) => {
  if (!requireBrowserContext(req, res)) return
  const model = findModelByToken(req.params.token)
  if (!(await checkPublicAccess(req, res, model))) return
  if (req.publicAccess === 'preview') return res.status(403).json({ error: 'admin_preview_readonly', message: 'Предпросмотр доступен только для просмотра' })
  if (req.publicAccess === 'portfolio') return res.status(403).json({ error: 'portfolio_view_readonly', message: 'Портфолио доступно только для просмотра' })
  if (!checkRateLimit(`public-events:${model.id}:${req.ip}`, 400, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'rate_limited', message: 'Слишком много событий. Попробуйте позже.' })
  }
  const visitorId = sanitizeVisitorId(req.body?.visitorId || req.headers['x-visitor-id'])
  if (!visitorId) return res.status(400).json({ error: 'bad_visitor', message: 'Некорректный идентификатор гостя' })
  if (!checkRateLimit(`public-events-visitor:${model.id}:${visitorId}`, 180, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'rate_limited', message: 'Слишком много событий. Попробуйте позже.' })
  }
  if (Object.prototype.hasOwnProperty.call(model.deletedFor || {}, visitorId)) {
    return res.status(410).json({ error: 'deleted_for_visitor' })
  }
  const type = String(req.body?.type || '')
  if (!['download-model', 'download-card', 'measure', 'view', 'no-edits'].includes(type)) {
    return res.status(400).json({ error: 'bad_type' })
  }
  if (model.shareDownloadsDisabled && (type === 'download-model' || type === 'download-card')) {
    return res.status(403).json({ error: 'downloads_disabled', message: 'Скачивание по этой ссылке отключено дизайнером' })
  }
  const visitor = ensureVisitor(model, visitorId, req.headers['user-agent'], req.headers['x-referrer'])
  // Дедупликация: защищает аналитику от двойных кликов и случайных повторов
  const dedupeWindowMs = type === 'view' ? 60_000 : type === 'measure' ? 2_000 : type === 'no-edits' ? 60_000 : 5_000
  const lastSame = (model.events || []).filter((e) => e.type === type && e.visitorId === visitorId).at(-1)
  if (lastSame && Date.now() - new Date(lastSame.at).getTime() < dedupeWindowMs) {
    return res.json({ ok: true, deduped: true })
  }
  if (type === 'no-edits' && (model.shareToken === 'demo-link' || model.id === 'demo-model')) {
    return res.status(403).json({ error: 'demo_protected', message: 'Демо-ссылка всегда остаётся доступной для просмотра.' })
  }
  if (type === 'no-edits' && !checkRateLimit(`public-no-edits:${model.id}`, 12, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'rate_limited', message: 'Слишком много уведомлений. Попробуйте позже.' })
  }
  const rawShrink = Number(req.body?.shrinkPct)
  const shrinkPct = Number.isFinite(rawShrink) && rawShrink >= 0 && rawShrink <= 25 ? rawShrink : null
  addEvent(model, visitorId, type, {
    shrinkPct,
    kind: req.body?.kind ? String(req.body.kind).slice(0, 40) : null,
  })
  if (type === 'no-edits') {
    const finishedAt = new Date().toISOString()
    model.shareRevokedAt = finishedAt
    model.shareFinishedAt = finishedAt
    model.updatedAt = finishedAt
    closeModelStreams(model.id)
    const owner = db.users.find((item) => item.id === model.ownerId)
    if (owner && !owner.blocked) {
      void notifyNoEdits({ model, owner, visitorLabel: visitor?.label }).catch((error) => {
        console.error('No-edits notification failed:', error.message)
      })
    }
    save()
    res.json({ ok: true, linkClosed: true })
    return
  }
  saveSoon()
  res.json({ ok: true })
})

app.post('/api/public/:token/comments', async (req, res) => {
  if (!requireBrowserContext(req, res)) return
  const model = findModelByToken(req.params.token)
  if (!(await checkPublicAccess(req, res, model))) return
  if (req.publicAccess === 'preview') return res.status(403).json({ error: 'admin_preview_readonly', message: 'В предпросмотре нельзя оставлять правки' })
  if (req.publicAccess === 'portfolio') return res.status(403).json({ error: 'portfolio_view_readonly', message: 'В портфолио нельзя оставлять правки' })
  if (!checkRateLimit(`public-comment:${req.ip}:${model.id}`, 60, 10 * 60 * 1000)
    || !checkRateLimit(`public-comment-model:${model.id}`, 120, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'rate_limited', message: 'Слишком много правок подряд. Попробуйте позже.' })
  }
  const visitorId = sanitizeVisitorId(req.body?.visitorId)
  if (!visitorId) return res.status(400).json({ error: 'bad_visitor', message: 'Некорректный идентификатор гостя' })
  if (!checkRateLimit(`public-comment-visitor:${model.id}:${visitorId}`, 40, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'rate_limited', message: 'Слишком много правок подряд. Попробуйте позже.' })
  }
  if (Object.prototype.hasOwnProperty.call(model.deletedFor || {}, visitorId)) return res.status(410).json({ error: 'deleted_for_visitor' })
  if ((model.comments || []).length >= MAX_COMMENTS_PER_MODEL) {
    return res.status(409).json({ error: 'too_many_comments', message: 'У модели слишком много правок — дизайнер должен разобрать старые' })
  }
  const point = sanitizePoint(req.body?.point)
  const text = String(req.body?.text || '').trim().slice(0, 4000)
  const rawSketch = req.body?.sketch
  const parsedSketch = parseCommentSketch(rawSketch)
  if (parsedSketch.error) return res.status(400).json({ error: parsedSketch.error, message: parsedSketch.message })
  const sketch = parsedSketch.sketch
  const partId = resolvePartId(model, req.body?.partId)
  if (!point) return res.status(400).json({ error: 'bad_point', message: 'Нет точки на модели' })
  if (!partId) return res.status(400).json({ error: 'bad_part', message: 'Деталь не найдена' })
  if (!text && !sketch) return res.status(400).json({ error: 'empty', message: 'Добавьте текст или рисунок' })
  if (!ensureSketchQuota(model, sketch)) {
    return res.status(413).json({ error: 'sketch_quota', message: 'Слишком много рисунков в правках. Попробуйте позже.' })
  }
  const visitor = ensureVisitor(model, visitorId, req.headers['user-agent'], req.headers['x-referrer'])
  const comment = {
    id: crypto.randomUUID(),
    authorType: 'client',
    authorName: visitor?.label || 'Клиент',
    visitorId,
    partId,
    text,
    point,
    sketch,
    createdAt: new Date().toISOString(),
    resolved: false,
    reply: null,
    repliedAt: null,
  }
  model.comments.push(comment)
  model.updatedAt = comment.createdAt
  addEvent(model, visitorId, 'comment', { kind: 'client' })
  save()
  broadcastModel(model, { kind: 'comment-added', commentId: comment.id, authorType: 'client' })
  const owner = db.users.find((item) => item.id === model.ownerId)
  if (owner && !owner.blocked) {
    void notifyNewComment({ model, comment, owner, visitorLabel: visitor?.label }).catch((error) => {
      console.error('Comment notification failed:', error.message)
    })
    if (owner.notifyEmail !== false && owner.emailVerified && canDeliverEmail()) {
      void sendNewCommentEmail(owner, model, comment, visitor?.label)
    }
  }
  res.json({ comment: publicComment(comment), visitor: visitor ? { label: visitor.label } : null })
})

app.delete('/api/public/:token/comments/:commentId', async (req, res) => {
  if (!requireBrowserContext(req, res)) return
  const model = findModelByToken(req.params.token)
  if (!(await checkPublicAccess(req, res, model))) return
  if (req.publicAccess === 'preview') return res.status(403).json({ error: 'admin_preview_readonly', message: 'В предпросмотре нельзя изменять правки' })
  if (req.publicAccess === 'portfolio') return res.status(403).json({ error: 'portfolio_view_readonly', message: 'В портфолио нельзя изменять правки' })
  if (!checkRateLimit(`public-comment-delete:${req.ip}`, 120, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'rate_limited', message: 'Слишком много запросов. Попробуйте позже.' })
  }
  const visitorId = sanitizeVisitorId(req.body?.visitorId || req.headers['x-visitor-id'])
  if (!visitorId) return res.status(400).json({ error: 'bad_visitor', message: 'Некорректный идентификатор гостя' })
  if (Object.prototype.hasOwnProperty.call(model.deletedFor || {}, visitorId)) return res.status(410).json({ error: 'deleted_for_visitor' })
  const index = (model.comments || []).findIndex((c) => c.id === req.params.commentId)
  if (index < 0) return res.status(404).json({ error: 'not_found' })
  if (model.comments[index].visitorId !== visitorId) {
    return res.status(403).json({ error: 'forbidden', message: 'Можно удалить только свою правку' })
  }
  model.comments.splice(index, 1)
  model.updatedAt = new Date().toISOString()
  save()
  broadcastModel(model, { kind: 'comment-deleted', commentId: req.params.commentId, authorType: 'client' })
  res.json({ ok: true })
})

app.post('/api/public/:token/delete', async (req, res) => {
  if (!requireBrowserContext(req, res)) return
  const model = findModelByToken(req.params.token)
  if (!(await checkPublicAccess(req, res, model))) return
  if (req.publicAccess === 'preview') return res.status(403).json({ error: 'admin_preview_readonly', message: 'В предпросмотре нельзя удалять модель' })
  if (req.publicAccess === 'portfolio') return res.status(403).json({ error: 'portfolio_view_readonly', message: 'В портфолио нельзя удалять модель' })
  if (!checkRateLimit(`public-delete:${req.ip}`, 60, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'rate_limited', message: 'Слишком много запросов. Попробуйте позже.' })
  }
  const visitorId = sanitizeVisitorId(req.body?.visitorId || req.headers['x-visitor-id'])
  if (!visitorId) return res.status(400).json({ error: 'bad_visitor', message: 'Некорректный идентификатор гостя' })
  if (!setDeletedFor(model, visitorId)) {
    return res.status(429).json({ error: 'too_many_visitors', message: 'Слишком много гостей для этой ссылки' })
  }
  ensureVisitor(model, visitorId, req.headers['user-agent'], req.headers['x-referrer'])
  addEvent(model, visitorId, 'delete')
  const streamSet = modelStreams.get(model.id)
  if (streamSet) {
    closeStreamClients(streamSet, (client) => client.visitorId === visitorId)
  }
  save()
  res.json({ ok: true })
})

app.get('/api/portfolio/:userId/works/:workId/image', async (req, res) => {
  if (!checkRateLimit(`portfolio-image:${req.ip}`, 1200, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'rate_limited', message: 'Слишком много запросов. Попробуйте позже.' })
  }
  const user = db.users.find((item) => item.id === req.params.userId)
  if (!user || user.blocked) return res.status(404).json({ error: 'not_found', message: 'Работа не найдена' })
  const work = (user.portfolioWorks || []).find((item) => item.id === req.params.workId)
  if (!work?.storedName) return res.status(404).json({ error: 'not_found', message: 'Работа не найдена' })
  const localFile = await ensureLocalFile(work.storedName)
  if (!localFile) return res.status(404).json({ error: 'file_missing', message: 'Файл работы не найден' })
  res.setHeader('Content-Type', work.mime || 'image/jpeg')
  res.setHeader('Cache-Control', 'public, max-age=300')
  res.setHeader('Content-Disposition', `inline; filename="work-${String(work.id).replace(/[^a-zA-Z0-9_-]/g, '')}.${work.ext || 'jpg'}"`)
  res.sendFile(localFile)
})

app.get('/api/portfolio/:userId', (req, res) => {
  if (!checkRateLimit(`portfolio:${req.ip}`, 300, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'rate_limited', message: 'Слишком много запросов. Попробуйте позже.' })
  }
  const user = db.users.find((item) => item.id === req.params.userId)
  if (!user || user.blocked) return res.status(404).json({ error: 'not_found', message: 'Дизайнер не найден' })
  const pub = publicUser(user)
  const works = portfolioWorksFor(user).sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0))
  res.json({
    designer: {
      id: pub.id,
      name: pub.name,
      avatar: pub.avatar,
      portfolio: pub.portfolio,
      portfolioLink: pub.portfolioLink,
      portfolioLinks: pub.portfolioLinks,
      createdAt: pub.createdAt,
    },
    works,
  })
})

app.post('/api/me/portfolio/works', requireUser, async (req, res) => {
  if (!checkRateLimit(`portfolio-work-upload:${req.user.id}`, 12, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'rate_limited', message: 'Слишком много загрузок работ. Попробуйте позже.' })
  }
  const parsed = parsePortfolioImage(req.body?.imageDataUrl)
  if (!parsed) {
    return res.status(400).json({ error: 'bad_image', message: 'Загрузите изображение JPEG, PNG или WebP до 2 МБ' })
  }
  if (portfolioUploadLocks.has(req.user.id)) {
    return res.status(409).json({ error: 'upload_in_progress', message: 'Дождитесь завершения другой загрузки' })
  }
  portfolioUploadLocks.add(req.user.id)
  let storedName = ''
  let stored = false
  try {
    const works = ensurePortfolioWorks(req.user)
    if (works.length >= MAX_PORTFOLIO_WORKS) {
      return res.status(409).json({ error: 'too_many_works', message: `Можно добавить не больше ${MAX_PORTFOLIO_WORKS} работ` })
    }
    const title = String(req.body?.title || '').trim().slice(0, 80) || 'Работа'
    const description = String(req.body?.description || '').trim().slice(0, 400)
    const width = portfolioDimension(req.body?.width)
    const height = portfolioDimension(req.body?.height)
    const id = crypto.randomUUID()
    storedName = `portfolio-${req.user.id}-${id}.${parsed.ext}`
    await saveUploadFile(storedName, parsed.buffer)
    stored = true
    if (!db.users.includes(req.user)) {
      await deleteUploadFile(storedName).catch(() => {})
      return res.status(404).json({ error: 'not_found', message: 'Аккаунт уже удалён' })
    }
    const work = {
      id,
      title,
      description,
      storedName,
      mime: parsed.mime,
      ext: parsed.ext,
      size: parsed.buffer.length,
      width,
      height,
      createdAt: new Date().toISOString(),
    }
    works.push(work)
    save()
    res.json({
      ok: true,
      work: portfolioWorksFor(req.user).find((item) => item.id === id),
      user: publicUser(req.user),
    })
  } catch (error) {
    if (stored && storedName) {
      await deleteUploadFile(storedName).catch(() => {})
    }
    console.error('Не удалось сохранить работу портфолио:', error.message)
    if (!res.headersSent) {
      res.status(502).json({ error: 'storage_unavailable', message: 'Не удалось сохранить изображение. Попробуйте позже.' })
    }
  } finally {
    portfolioUploadLocks.delete(req.user.id)
  }
})

app.patch('/api/me/portfolio/works/:workId', requireUser, (req, res) => {
  const works = ensurePortfolioWorks(req.user)
  const work = works.find((item) => item.id === req.params.workId)
  if (!work) return res.status(404).json({ error: 'not_found', message: 'Работа не найдена' })
  const body = req.body || {}
  if (typeof body.title === 'string') work.title = body.title.trim().slice(0, 80) || 'Работа'
  if (typeof body.description === 'string') work.description = body.description.trim().slice(0, 400)
  save()
  res.json({
    ok: true,
    work: portfolioWorksFor(req.user).find((item) => item.id === work.id),
    user: publicUser(req.user),
  })
})

app.delete('/api/me/portfolio/works/:workId', requireUser, async (req, res) => {
  const works = ensurePortfolioWorks(req.user)
  const index = works.findIndex((item) => item.id === req.params.workId)
  if (index < 0) return res.status(404).json({ error: 'not_found', message: 'Работа не найдена' })
  const [work] = works.splice(index, 1)
  save()
  if (work?.storedName) {
    try {
      await deleteUploadFile(work.storedName)
    } catch (error) {
      console.error('Не удалось удалить файл работы портфолио:', error.message)
    }
  }
  res.json({ ok: true, user: publicUser(req.user) })
})

/* ------------------------------ static --------------------------------- */

let healthPingCache = { at: 0, ok: true }

app.get('/api/health', async (req, res) => {
  let dbOk = true
  if (pgConfigured) {
    const now = Date.now()
    if (now - healthPingCache.at > 5000) {
      healthPingCache = { at: now, ok: await pingPostgres() }
    }
    dbOk = healthPingCache.ok
  }
  const healthy = !pgConfigured || (isPgReady() && dbOk)
  res.status(healthy ? 200 : 503).json({
    ok: healthy,
    storage: pgConfigured ? (isPgReady() ? 'postgres' : 'degraded') : 'local',
    db: pgConfigured ? (dbOk && isPgReady() ? 'ok' : 'error') : 'local',
    files: getFileStorageBackend(),
  })
})

function streamClientCount(map) {
  let total = 0
  for (const set of map.values()) total += set.size
  return total
}

app.get('/api/metrics', (req, res) => {
  const expected = String(process.env.METRICS_TOKEN || '')
  if (!expected) return res.status(404).json({ error: 'not_found' })
  const auth = String(req.headers.authorization || '')
  const provided = auth.startsWith('Bearer ') ? auth.slice(7) : String(req.headers['x-metrics-token'] || '')
  if (!safeSecretEqual(provided, expected)) return res.status(401).json({ error: 'unauthorized' })
  res.json({
    ok: true,
    uptimeSec: Math.round((Date.now() - metrics.startedAt) / 1000),
    requests: metrics.requests,
    apiRequests: metrics.apiRequests,
    errors: metrics.errors,
    apiErrors: metrics.apiErrors,
    byStatus: metrics.byStatus,
    streams: {
      public: streamClientCount(modelStreams),
      ownerModels: streamClientCount(ownerModelStreams),
      users: streamClientCount(userStreams),
    },
    storage: {
      db: pgConfigured ? (isPgReady() ? 'postgres' : 'degraded') : 'local',
      files: getFileStorageBackend(),
    },
    data: {
      users: db.users.length,
      models: db.models.filter((m) => !m.deletedAt).length,
    },
    memoryRssBytes: process.memoryUsage().rss,
  })
})

function adminStreamCounts() {
  return {
    public: streamClientCount(modelStreams),
    ownerModels: streamClientCount(ownerModelStreams),
    users: streamClientCount(userStreams),
  }
}

app.use('/api/admin', (req, res, next) => {
  const user = currentUser(req)
  if (!user) return res.status(401).json({ error: 'unauthorized', message: 'Нужно войти в аккаунт' })
  if (!isAdminUser(user)) return res.status(403).json({ error: 'admin_required', message: 'Недостаточно прав' })
  if (!checkRateLimit(`admin-api:${user.id}`, 120, 60 * 1000)) {
    return res.status(429).json({ error: 'rate_limited', message: 'Слишком много запросов. Попробуйте позже.' })
  }
  const session = currentSession(req)
  req.user = user
  req.session = session
  req.sessionToken = session?.token || ''
  next()
})

app.use('/api/admin', requireAdmin, createAdminRouter({
  metrics,
  streamCounts: adminStreamCounts,
  closeUserStreams: (userId) => closeUserAuthStreams(userId),
  closeOwnerModelStreams: (modelId) => closeStreamSet(ownerModelStreams, modelId),
  closeModelStreams,
  checkRateLimit,
  revokeUserSecrets: (user) => revokeUserPendingSecrets(user),
  isModelUploadBusy: (model) => uploadLocks.has(model.ownerId) || stonesLocks.has(model.id) || activeLargeUploads.has(model.ownerId),
}))

app.use('/api', (req, res) => {
  res.status(404).json({ error: 'not_found' })
})

if (fs.existsSync(DIST)) {
  app.use(express.static(DIST, { index: false }))
  app.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next()
    if (req.path.startsWith('/api')) return next()
    // Отсутствующие файлы с расширением (js/css/png/stl/...) должны давать 404, а не HTML приложения
    if (/\.[A-Za-z0-9]{1,8}$/.test(req.path)) return res.status(404).type('text/plain').send('Not found')
    const isRootDocument = req.path === '/' || req.path === '/index.html'
    res.status(isRootDocument ? 200 : 404)
    res.setHeader('Cache-Control', 'no-cache')
    res.sendFile(path.join(DIST, 'index.html'))
  })
} else {
  app.get('/', (req, res) => {
    res.type('text/plain').send('JewelCast API работает. Запустите Vite: npm run dev')
  })
}

app.use((error, req, res, next) => {
  if (res.headersSent) return next(error)
  if (error?.type === 'entity.too.large') {
    return res.status(413).json({ error: 'too_large', message: 'Файл слишком большой' })
  }
  if (error?.type === 'entity.parse.failed' || error instanceof SyntaxError) {
    return res.status(400).json({ error: 'bad_json', message: 'Некорректный JSON' })
  }
  console.error(`[error] ${req.requestId || '-'}`, error)
  try {
    sentry?.captureException?.(error, { tags: { requestId: req.requestId || '' } })
  } catch {
    // ошибка Sentry не должна ломать обработчик ошибок
  }
  res.status(500).json({ error: 'server_error', message: 'Внутренняя ошибка сервера', requestId: req.requestId || null })
})

async function initMonitoring() {
  if (!process.env.SENTRY_DSN) return
  try {
    sentry = await import('@sentry/node')
    sentry.init({
      dsn: process.env.SENTRY_DSN,
      environment: process.env.SENTRY_ENVIRONMENT || process.env.NODE_ENV || 'production',
      tracesSampleRate: envNumber('SENTRY_TRACES_SAMPLE_RATE', 0),
    })
    console.log('Sentry: подключён')
  } catch (error) {
    sentry = null
    console.error('Не удалось подключить Sentry:', error.message)
  }
}

async function initStorage() {
  let ok = await initPostgres()
  if (ok || !pgConfigured) return
  for (let attempt = 1; attempt <= 4 && !ok; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 1500 * attempt))
    ok = await initPostgres()
    if (!ok) console.error(`Postgres: повторная попытка ${attempt}/4 не удалась`)
  }
  if (!ok) {
    console.error('Postgres недоступна при запуске — останавливаю сервер, чтобы не работать с пустой базой')
    process.exit(1)
  }
}

await initMonitoring()
await initStorage()
await hydrateFromPostgres()
if (pruneSessions()) save()
migrateSecurityState()
await seedDemo()
removeLegacyModelPortfolio()
await purgeExpiredDeletedModels()
await hydratePendingUploads()
await flushRemoteSave()
const purgeTimer = setInterval(() => {
  void purgeExpiredDeletedModels().catch((error) => console.error('Очистка удалённых моделей не удалась:', error.message))
}, 6 * 60 * 60 * 1000)
purgeTimer.unref?.()

const server = app.listen(PORT, HOST, () => {
  console.log(
    `JewelCast API: http://${HOST}:${PORT} (db: ${pgConfigured ? 'postgres' : 'local'}, files: ${getFileStorageBackend()})`,
  )
  if (isProductionLike && !app.get('trust proxy') && String(HOST) === '0.0.0.0') {
    console.warn('TRUST_PROXY не включён: за reverse-proxy задайте TRUST_PROXY=1, иначе IP-лимиты будут общими для всех клиентов')
  }
  if (isTelegramConfigured()) {
    void initTelegram().catch((error) => console.error('Telegram init failed:', error.message))
  }
})
server.headersTimeout = 20_000
server.requestTimeout = 180_000
server.keepAliveTimeout = 65_000

let shuttingDown = false
async function shutdown(signal) {
  if (shuttingDown) return
  shuttingDown = true
  console.log(`JewelCast: получен ${signal}, завершаю работу`)
  const forceExit = setTimeout(() => process.exit(0), 8000)
  forceExit.unref()
  clearInterval(purgeTimer)
  for (const map of [modelStreams, ownerModelStreams, userStreams]) {
    for (const key of Array.from(map.keys())) closeStreamSet(map, key)
  }
  if (server) server.close()
  if (process.env.SKIP_SHUTDOWN_SAVE === '1') {
    console.log('JewelCast: сохранение при остановке пропущено (SKIP_SHUTDOWN_SAVE=1)')
  } else {
    try {
      save()
      await flushRemoteSave()
    } catch (error) {
      console.error('Финальное сохранение не удалось:', error.message)
    }
  }
  try {
    await closePool()
  } catch (error) {
    console.error('Не удалось закрыть пул Postgres:', error.message)
  }
  process.exit(0)
}
process.on('SIGTERM', () => { void shutdown('SIGTERM') })
process.on('SIGINT', () => { void shutdown('SIGINT') })
