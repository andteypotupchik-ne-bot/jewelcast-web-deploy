import express from 'express'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { Transform } from 'node:stream'
import { fileURLToPath } from 'node:url'
import {
  db,
  save,
  saveSoon,
  publicUser,
  hydrateFromPostgres,
  flushRemoteSave,
  isAdminUser,
  isOwnerUser,
  isDemoUser,
  sanitizePortfolioLinks,
  normalizeNotifyPrefs,
  NOTIFY_PREF_SCHEMA,
  emptyModelMetrics,
  metricsFromEvents,
  METRIC_EVENT_KEY,
  logNotify,
  recordSecurityEvent,
} from './db.mjs'
import { initPostgres, isPgReady, pgConfigured, closePool, pingPostgres } from './pg.mjs'
import { createAdminRouter } from './admin.mjs'
import {
  createViewerSession,
  verifyViewerSession,
  createPreviewMaskStream,
  viewCookieName,
  linkUnlockCookieName,
  viewerPasswordTag,
  createLinkUnlockToken,
  verifyLinkUnlockToken,
} from './viewer.mjs'
import { getPreviewToken } from './preview.mjs'
import { saveUploadFile, ensureLocalFile, deleteUploadFile, getFileStorageBackend } from './files.mjs'
import { createZipStream, sanitizeArchiveFileName } from './archive.mjs'
import {
  collectLinkExpiryNotices,
  markLinkExpiryNotified,
} from './reminders.mjs'
import { sanitizeVisitorId, sanitizeImageDataUrl, sanitizeHttpUrl, safeThumbnail, sanitizeStonesTable, decodeBase64Strict, looksLikeStl, looksLikeStlPrefix, isValidEmailAddress } from './validation.mjs'
import { appendModelHistory, materializeModelHistory, modelHistoryFor } from './history.mjs'
import { isS3Configured, headS3File, getS3FileRange, presignS3Put } from './s3.mjs'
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
  notifyLinkExpiry,
  notifyRequest3d,
  notifyLinkPasswordUpdated,
  buildLinkSettingsMessage,
  buildModelListMessage,
  buildPasswordListMessage,
  buildPasswordNotification,
  answerTelegramCallback,
  decodeSketchImage,
  sendTelegramMessage,
  sendTestTelegram,
  escapeHtml,
} from './telegram.mjs'
import { seedDemo, migrateSecurityState } from './seed.mjs'
import { canDeliverEmail, sendEmail } from './email.mjs'
import { getSharePasswordValue, setSharePasswordValue, migrateSharePasswords } from './secrets.mjs'
import {
  createTwoFactorSecret,
  buildOtpAuthUrl,
  findValidTotpStep,
  verifyUserTwoFactor,
  generateRecoveryCodes,
  hashRecoveryCodes,
} from './twofactor.mjs'
import { createCaptcha, hashCaptchaAnswer, verifyCaptchaHash } from './captcha.mjs'
import { loadTurnstileConfig, verifyTurnstileToken } from './turnstile.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.join(__dirname, '..')
const DIST = path.join(ROOT, 'dist')
let APP_VERSION = '0.1.0'
try {
  APP_VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version || '0.1.0'
} catch {
  APP_VERSION = '0.1.0'
}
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
const MAX_MODEL_VERSIONS = Math.max(2, Math.floor(envNumber('MAX_MODEL_VERSIONS', 20)))
const MAX_MODEL_VERSION_FILES_BYTES = 200 * 1024 * 1024
const MAX_PORTFOLIO_WORKS = Math.max(1, Math.floor(envNumber('MAX_PORTFOLIO_WORKS', 100)))
const MAX_PORTFOLIO_WORKS_PER_MODEL = Math.max(1, Math.floor(envNumber('MAX_PORTFOLIO_WORKS_PER_MODEL', 10)))
const MAX_USER_STORAGE_BYTES = Math.floor(envNumber('MAX_USER_STORAGE_MB', 500) * 1024 * 1024)
const REQUEST_3D_DAILY_CAP = Math.max(1, Math.floor(envNumber('REQUEST_3D_DAILY_CAP', 40)))
const DELETED_MODEL_RETENTION_DAYS = Math.max(1, Math.floor(envNumber('DELETED_MODEL_RETENTION_DAYS', 30)))
const LINK_EXPIRY_REMINDER_HOURS = Math.max(1, envNumber('LINK_EXPIRY_REMINDER_HOURS', 24))
const LINK_EXPIRY_CHECK_MIN = Math.max(1, envNumber('LINK_EXPIRY_CHECK_MIN', 15))
const LINK_EXPIRY_CHECK_SEC = Math.max(1, envNumber('LINK_EXPIRY_CHECK_SEC', LINK_EXPIRY_CHECK_MIN * 60))
const LINK_EXPIRY_INITIAL_DELAY_SEC = Math.max(0, envNumber('LINK_EXPIRY_INITIAL_DELAY_SEC', 20))
const LINK_EXPIRY_REMINDER_ENABLED = process.env.LINK_EXPIRY_REMINDER_ENABLED === '1'
  || (process.env.LINK_EXPIRY_REMINDER_ENABLED !== '0' && process.env.NODE_ENV !== 'test')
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
const IS_TEST_ENV = process.env.NODE_ENV === 'test'
const CAPTCHA_STORE_MAX = 20_000
const TURNSTILE_CONFIG = loadTurnstileConfig()
const TURNSTILE_ENABLED = TURNSTILE_CONFIG.enabled
const CAPTCHA_PROVIDER = TURNSTILE_ENABLED ? 'turnstile' : 'builtin'
const CAPTCHA_REQUIRED = process.env.CAPTCHA_REQUIRED === '1' || process.env.CAPTCHA_REQUIRED === 'true'
  ? true
  : (process.env.CAPTCHA_REQUIRED === '0' || process.env.CAPTCHA_REQUIRED === 'false'
    ? false
    : (isProductionLike || TURNSTILE_ENABLED))
const ANTI_DDOS_ENABLED = !(process.env.ANTI_DDOS === '0' || process.env.ANTI_DDOS === 'false')
const ANTI_DDOS_IP_PER_MIN = Math.max(1, Math.floor(envNumber('ANTI_DDOS_IP_PER_MIN', IS_TEST_ENV ? 100000 : 600)))
const ANTI_DDOS_GLOBAL_PER_MIN = Math.max(1, Math.floor(envNumber('ANTI_DDOS_GLOBAL_PER_MIN', IS_TEST_ENV ? 1000000 : 12000)))
const ANTI_DDOS_IP_CONCURRENCY = Math.max(1, Math.floor(envNumber('ANTI_DDOS_IP_CONCURRENCY', 128)))
const ANTI_DDOS_GLOBAL_CONCURRENCY = Math.max(1, Math.floor(envNumber('ANTI_DDOS_GLOBAL_CONCURRENCY', 1024)))
const MAX_CONNECTIONS = Math.max(16, Math.floor(envNumber('MAX_CONNECTIONS', 2048)))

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
function isLoopbackProxyAddress(address) {
  const value = String(address || '').trim().toLowerCase()
  return value === '::1'
    || value === 'localhost'
    || value.startsWith('127.')
    || value.startsWith('::ffff:127.')
}

let trustProxySetting = false
if (trustProxyExplicit !== null) {
  trustProxySetting = trustProxyExplicit ? 1 : false
} else if (trustProxyDefault) {
  trustProxySetting = 1
} else if (isProductionLike) {
  // За локальным reverse-proxy (nginx на том же хосте) доверяем X-Forwarded-For
  // только если TCP-соединение пришло с loopback; прямой внешний клиент подделать
  // заголовок не сможет.
  trustProxySetting = isLoopbackProxyAddress
}
app.set('trust proxy', trustProxySetting)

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
    const important = !res.locals?.jcProtectionRejected && (
      status >= 400 || ms >= 1500 || (isApi && req.method !== 'GET') || process.env.LOG_REQUESTS === '1'
    )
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
  const turnstileOrigin = TURNSTILE_ENABLED ? ' https://challenges.cloudflare.com' : ''
  const value = [
    "default-src 'self'",
    `script-src ${scriptCsp}${turnstileOrigin}`,
    `style-src ${styleCsp}`,
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    `connect-src 'self' blob:${uploadConnectOrigin ? ` ${uploadConnectOrigin}` : ''}${turnstileOrigin}`,
    ...(TURNSTILE_ENABLED ? ['frame-src https://challenges.cloudflare.com'] : []),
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

const ALLOWED_HTTP_METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'])
const MAX_URL_LENGTH = 4096
// Типовые пути сканеров и эксплуатации чужих CMS/панелей: отвечаем дешёвым 404
// до маршрутизации, парсинга тела и записи в журнал.
const BLOCKED_PATH_PATTERN = /(?:^|\/)(?:wp-admin|wp-login\.php|wp-content|wp-includes|wordpress|xmlrpc\.php|phpmyadmin|pma|myadmin|adminer|adminer\.php|cgi-bin|vendor\/phpunit|phpunit|actuator|server-status|server-info|boaform|hnap1|eval-stdin\.php|phpinfo\.php|test\.php|config\.php|config\.json|jenkins|solr|telescope|_ignition|__debug__|autodiscover|owa|ecp)(?:\/|$)/i
const BLOCKED_SCANNER_UA_PATTERN = /(?:sqlmap|nikto|nmap|masscan|zgrab|nuclei|acunetix|nessus|openvas|dirbuster|gobuster|ffuf|wpscan|whatweb|hydra|havij|sqlpowerinjector|libwww-perl|winhttp\.request)/i

// Защита от ботов и DDoS на уровне приложения (без внешних зависимостей):
// дешёвая отсечка сканеров, лимит частоты на IP и глобальный лимит, а также
// ограничение одновременных запросов. Волюметрический DDoS должен принимать
// reverse-proxy/хостинг, но прикладной флуд и медленные атаки гасятся здесь.
app.use((req, res, next) => {
  if (!ANTI_DDOS_ENABLED) return next()
  const ip = req.ip || req.socket?.remoteAddress || 'unknown'
  const rawUrl = String(req.originalUrl || req.url || '/')
  const queryIndex = rawUrl.indexOf('?')
  const rawPath = queryIndex >= 0 ? rawUrl.slice(0, queryIndex) : rawUrl
  const lowerPath = rawPath.toLowerCase()
  const isApi = lowerPath === '/api' || lowerPath.startsWith('/api/')

  // Лимиты считаем до отсечки сканеров и вредных путей: иначе флуд такими
  // запросами не троттлился бы прикладным лимитером и бил бы в Node без ограничений.
  if (!checkRateLimit(`antiddos-ip-min:${ip}`, ANTI_DDOS_IP_PER_MIN, 60 * 1000)) {
    return rejectProtection(res, 429, 'Слишком много запросов. Попробуйте позже.', { json: isApi, retryAfter: 60 })
  }
  if (!checkGlobalBurstLimit(ANTI_DDOS_GLOBAL_PER_MIN, 60 * 1000)) {
    return rejectProtection(res, 429, 'Сервер перегружен. Попробуйте через несколько секунд.', { json: isApi, retryAfter: 10 })
  }

  if (!ALLOWED_HTTP_METHODS.has(req.method)) {
    res.setHeader('Allow', 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS')
    return rejectProtection(res, 405, 'Method not allowed')
  }
  if (rawPath.length > MAX_URL_LENGTH) {
    res.setHeader('Connection', 'close')
    return rejectProtection(res, 414, 'URI too long', { json: isApi })
  }
  let decodedPath = ''
  try {
    decodedPath = decodeURIComponent(rawPath)
  } catch {
    res.setHeader('Connection', 'close')
    return rejectProtection(res, 400, 'Bad request', { json: isApi })
  }
  const suspiciousPath = decodedPath.includes('\0')
    || decodedPath.includes('\\')
    || /(?:^|\/)\.\.(?:\/|$)/.test(decodedPath)
    || /(?:^|\/)\.(?!well-known(?:\/|$))/.test(decodedPath)
    || BLOCKED_PATH_PATTERN.test(decodedPath)
  if (suspiciousPath) {
    res.setHeader('Connection', 'close')
    return rejectProtection(res, 404, 'Not found', { json: isApi })
  }
  const userAgent = String(req.headers['user-agent'] || '')
  if (BLOCKED_SCANNER_UA_PATTERN.test(userAgent)) {
    res.setHeader('Connection', 'close')
    return rejectProtection(res, 403, 'Forbidden', { json: isApi })
  }

  const ipInFlight = protectionState.inFlightByIp.get(ip) || 0
  if (protectionState.inFlightTotal >= ANTI_DDOS_GLOBAL_CONCURRENCY || ipInFlight >= ANTI_DDOS_IP_CONCURRENCY) {
    return rejectProtection(res, 503, 'Сервер перегружен. Попробуйте через несколько секунд.', { json: isApi, retryAfter: 5 })
  }
  protectionState.inFlightTotal += 1
  protectionState.inFlightByIp.set(ip, ipInFlight + 1)
  let released = false
  const releaseSlot = () => {
    if (released) return
    released = true
    protectionState.inFlightTotal = Math.max(0, protectionState.inFlightTotal - 1)
    const nextCount = (protectionState.inFlightByIp.get(ip) || 0) - 1
    if (nextCount > 0) protectionState.inFlightByIp.set(ip, nextCount)
    else protectionState.inFlightByIp.delete(ip)
  }
  res.on('finish', releaseSlot)
  res.on('close', releaseSlot)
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
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return res.status(403).json({ error: 'bad_origin', message: 'Запрос с недопустимого источника' })
      }
      const requestHost = String(req.headers.host || '').trim().toLowerCase()
      if (!requestHost || parsed.host.toLowerCase() !== requestHost) {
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
// Три проекции 2D-кадров + свободный обзор — отдельный лимит, парсится только после requireUser.
const jsonFrames = express.json({ limit: '32mb' })
// Пачка работ портфолио (до 10 кадров-изображений) — парсится только после requireUser и лимита частоты.
const jsonPortfolioBatch = express.json({ limit: '16mb' })
app.use((req, res, next) => {
  // Большой JSON принимаем только у авторизованных загрузок модели и STL камней (после requireUser)
  const normalized = req.path.replace(/\/+$/, '').toLowerCase()
  if (req.method === 'POST' && normalized === '/api/models') return next()
  if (req.method === 'POST' && /^\/api\/models\/[^/]+\/versions$/.test(normalized)) return next()
  if (req.method === 'POST' && /^\/api\/models\/[^/]+\/stones$/.test(normalized)) return next()
  if (req.method === 'POST' && /^\/api\/models\/[^/]+\/view-frames$/.test(normalized)) return next()
  if (req.method === 'POST' && normalized === '/api/me/portfolio/works/batch') return next()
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
const captchaChallenges = new Map()
const protectionState = { inFlightByIp: new Map(), inFlightTotal: 0, burstStartedAt: 0, burstCount: 0 }
const pendingUploads = new Map()
const uploadLocks = new Set()
const stonesLocks = new Set()
const activeLargeUploads = new Set()
const portfolioUploadLocks = new Set()
const viewFramesLocks = new Set()
const versionLocks = new Set()
const linkPasswordLocks = new Map()
const telegramSeenUpdates = new Map()
const FRAMES_TOKEN_SECRET = crypto.randomBytes(32)
const FRAMES_TOKEN_TTL_MS = 2 * 60 * 60 * 1000
const LINK_PASSWORD_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'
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

function rejectProtection(res, status, message, { json = false, retryAfter = null } = {}) {
  res.locals.jcProtectionRejected = true
  if (retryAfter) res.setHeader('Retry-After', String(retryAfter))
  if (json) {
    const error = status === 429 ? 'rate_limited' : status === 503 ? 'server_busy' : status === 404 ? 'not_found' : 'forbidden'
    return res.status(status).json({ error, message })
  }
  return res.status(status).type('text/plain; charset=utf-8').send(message)
}

// Отдельный глобальный счётчик не участвует в очистке rateBuckets и не может быть
// вытеснен потоком уникальных IP.
function checkGlobalBurstLimit(limit, windowMs) {
  const now = Date.now()
  if (!protectionState.burstStartedAt || now - protectionState.burstStartedAt > windowMs) {
    protectionState.burstStartedAt = now
    protectionState.burstCount = 1
    return true
  }
  protectionState.burstCount += 1
  return protectionState.burstCount <= limit
}

function pruneCaptchaChallenges(now) {
  if (captchaChallenges.size < 5000) return
  for (const [id, challenge] of captchaChallenges) {
    if (challenge.expiresAt <= now) captchaChallenges.delete(id)
  }
  while (captchaChallenges.size > CAPTCHA_STORE_MAX) {
    const oldest = captchaChallenges.keys().next().value
    if (oldest === undefined) break
    captchaChallenges.delete(oldest)
  }
}

async function requireCaptcha(req, res) {
  if (!CAPTCHA_REQUIRED) return true
  if (!checkRateLimit(`captcha-check:${req.ip}`, 120, 10 * 60 * 1000)) {
    res.status(429).json({ error: 'rate_limited', message: 'Слишком много проверок. Попробуйте позже.' })
    return false
  }
  if (TURNSTILE_ENABLED) {
    const token = String(req.body?.turnstileToken || '').trim()
    if (!token) {
      res.status(400).json({ error: 'bad_captcha', message: 'Подтвердите, что вы не робот.' })
      return false
    }
    const result = await verifyTurnstileToken({ token, config: TURNSTILE_CONFIG })
    if (result.ok) return true
    if (result.unavailable) {
      res.status(503).json({ error: 'captcha_unavailable', message: 'Проверка безопасности временно недоступна. Попробуйте через несколько секунд.' })
      return false
    }
    res.status(400).json({ error: 'bad_captcha', message: 'Проверка не пройдена. Подтвердите, что вы не робот, и попробуйте снова.' })
    return false
  }
  const id = String(req.body?.captchaId || '').trim().slice(0, 128)
  const challenge = id ? captchaChallenges.get(id) : null
  // Одноразовость: любая попытка проверки сжигает задание, даже если ответ неверный.
  if (id) captchaChallenges.delete(id)
  const valid = Boolean(challenge)
    && challenge.expiresAt > Date.now()
    && verifyCaptchaHash(challenge.answerHash, challenge.salt, req.body?.captchaAnswer)
  if (valid) return true
  res.status(400).json({
    error: 'bad_captcha',
    message: challenge
      ? 'Неверный проверочный код. Обновите картинку и попробуйте снова.'
      : 'Проверочный код устарел. Обновите картинку и попробуйте снова.',
  })
  return false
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

function viewFramesGate(req, res, next) {
  if (!checkRateLimit(`view-frames:${req.user.id}`, 20, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'rate_limited', message: 'Слишком часто. Попробуйте позже.' })
  }
  const modelId = req.params.id
  if (viewFramesLocks.has(modelId)) {
    return res.status(409).json({ error: 'frames_in_progress', message: 'Дождитесь завершения сохранения 2D-проекций' })
  }
  // Блокируем только свою существующую модель: иначе чужой id позволил бы
  // авторизованному пользователю держать блокировку чужой перегенерации.
  const ownsModel = db.models.some((m) => m.id === modelId && m.ownerId === req.user.id && !m.deletedAt)
  if (!ownsModel) return next()
  if (uploadLocks.has(req.user.id) || versionLocks.has(modelId)) {
    return res.status(409).json({ error: 'upload_in_progress', message: 'Дождитесь завершения операции с версиями модели' })
  }
  // Захватываем блокировку до чтения тела запроса: параллельные сохранения
  // не буферизуют мегабайты JSON одновременно и не перетирают кадры друг друга.
  viewFramesLocks.add(modelId)
  let released = false
  const release = () => {
    if (released) return
    released = true
    viewFramesLocks.delete(modelId)
  }
  res.on('finish', release)
  res.on('close', release)
  next()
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

function versionUploadGate(req, res, next) {
  const model = db.models.find((m) => m.id === req.params.id && m.ownerId === req.user.id && !m.deletedAt)
  if (!model) return res.status(404).json({ error: 'not_found', message: 'Модель не найдена' })
  if (DEMO_READONLY && isDemoUser(req.user)) {
    return res.status(403).json({ error: 'demo_readonly', message: 'В демо-режиме нельзя изменять модель.' })
  }
  if (!checkRateLimit(`version-upload:${req.user.id}`, 60, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'rate_limited', message: 'Слишком много загрузок версий. Попробуйте позже.' })
  }
  if (uploadLocks.has(req.user.id) || stonesLocks.has(model.id)) {
    return res.status(409).json({ error: 'upload_in_progress', message: 'Дождитесь завершения другой загрузки' })
  }
  if (versionLocks.has(model.id) || viewFramesLocks.has(model.id)) {
    return res.status(409).json({ error: 'version_in_progress', message: 'Дождитесь завершения операции с версиями модели' })
  }
  if (activeLargeUploads.size >= MAX_CONCURRENT_LARGE_UPLOADS) {
    return res.status(429).json({ error: 'too_many_uploads', message: 'Слишком много одновременных загрузок. Попробуйте позже.' })
  }
  uploadLocks.add(req.user.id)
  versionLocks.add(model.id)
  activeLargeUploads.add(req.user.id)
  req.versionModel = model
  let released = false
  const release = () => {
    if (released) return
    released = true
    uploadLocks.delete(req.user.id)
    versionLocks.delete(model.id)
    activeLargeUploads.delete(req.user.id)
  }
  req.releaseVersionUpload = release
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

// Публичные демо-ссылки нельзя закрывать/менять, чтобы пример всегда оставался доступен.
function isDemoLinkModel(model) {
  if (!model) return false
  return model.id === 'demo-model'
    || model.id === 'demo-strict-model'
    || model.shareToken === 'demo-link'
    || model.shareToken === 'demo-strict'
}

async function linkPasswordOk(req, model) {
  if (!model?.sharePasswordHash && !model?.sharePasswordSalt) return true
  if (!model?.sharePasswordHash || !model?.sharePasswordSalt) return false
  const password = String(req.headers['x-link-password'] || '')
  if (!password || password.length > 100) return false
  return checkPassword(password, { salt: model.sharePasswordSalt, passwordHash: model.sharePasswordHash })
}

function modelViewerPasswordTag(model) {
  return viewerPasswordTag(model?.sharePasswordSalt, model?.sharePasswordHash)
}

// Минимальные требования к паролю ссылки: 8+ символов, не только цифры/одна группа
// (или длинная фраза 12+), без очевидных слабых паролей.
const WEAK_LINK_PASSWORDS = new Set([
  '12345678', '123456789', '1234567890', '87654321', '11111111', '00000000',
  'password', 'password1', 'password123', 'qwerty123', 'qwertyui', 'qwerty12',
  'letmein1', 'iloveyou', 'jewelcast', 'jewelcast1', 'admin123', 'welcome1',
])
function validateLinkPassword(raw) {
  const password = String(raw ?? '').trim()
  if (password.length < 8) return { error: 'bad_password', message: 'Пароль на ссылку минимум 8 символов' }
  if (password.length > 100) return { error: 'bad_password', message: 'Пароль на ссылку слишком длинный' }
  if (WEAK_LINK_PASSWORDS.has(password.toLowerCase()) || /^(.)\1+$/.test(password)) {
    return { error: 'bad_password', message: 'Слишком простой пароль — придумайте более надёжный' }
  }
  const groups = [/[A-Za-zА-Яа-яЁё]/, /\d/, /[^0-9A-Za-zА-Яа-яЁё]/].filter((pattern) => pattern.test(password)).length
  if (groups < 2 && password.length < 12) {
    return { error: 'bad_password', message: 'Пароль на ссылку: 8+ символов и хотя бы две группы (буквы, цифры, символы) или 12+ символов' }
  }
  return { password }
}

function generateLinkPassword() {
  const pick = (length) => {
    let out = ''
    for (let index = 0; index < length; index += 1) {
      out += LINK_PASSWORD_ALPHABET[crypto.randomInt(0, LINK_PASSWORD_ALPHABET.length)]
    }
    return out
  }
  let password = ''
  do {
    password = `${pick(4)}-${pick(4)}-${pick(4)}`
  } while (!/[A-Za-z]/.test(password) || !/\d/.test(password))
  return password
}

async function applyModelLinkPassword(model, password, { oneTime = null } = {}) {
  const clean = String(password ?? '').trim()
  const { salt, hash } = await hashPassword(clean)
  model.sharePasswordSalt = salt
  model.sharePasswordHash = hash
  setSharePasswordValue(model, clean)
  model.sharePasswordOneTime = oneTime === null ? Boolean(model.sharePasswordOneTime) : Boolean(oneTime)
  model.sharePasswordRotatedAt = new Date().toISOString()
  model.updatedAt = model.sharePasswordRotatedAt
  return clean
}

// Сериализует проверку пароля и одноразовую ротацию по модели, чтобы
// параллельные запросы с одним и тем же паролем не меняли его дважды.
async function withLinkPasswordLock(modelId, task) {
  const key = String(modelId || '')
  const previous = linkPasswordLocks.get(key) || Promise.resolve()
  let release
  const current = new Promise((resolve) => { release = resolve })
  const queued = previous.catch(() => {}).then(() => current)
  linkPasswordLocks.set(key, queued)
  await previous.catch(() => {})
  try {
    return await task()
  } finally {
    release()
    if (linkPasswordLocks.get(key) === queued) linkPasswordLocks.delete(key)
  }
}

async function checkPublicAccess(req, res, model) {  const token = req.params.token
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
  if (String(req.headers['x-jc-owner-preview'] || '') === '1') {
    const ownerViewer = currentUser(req)
    if (ownerViewer && model && !model.deletedAt && ownerViewer.id === model.ownerId) {
      req.publicAccess = 'ownerPreview'
      return true
    }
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
    if (isShareToken && model && !model.deletedAt && !model.shareRevokedAt && isLinkExpired(model)) {
      res.status(404).json({ error: 'link_expired', message: 'Срок действия ссылки истёк' })
      return false
    }
    res.status(404).json({
      error: 'not_found',
      message: 'Ссылка недействительна или модель удалена',
    })
    return false
  }
  req.publicAccess = 'share'
  if (!model.sharePasswordHash && !model.sharePasswordSalt) return true
  if (!model.sharePasswordHash || !model.sharePasswordSalt) {
    res.status(403).json({ error: 'link_damaged', message: 'Защита ссылки повреждена — попросите дизайнера создать новую' })
    return false
  }
  // После успешного ввода пароля сервер выдаёт HttpOnly-cookie разблокировки
  // (живёт 12 часов, привязана к HMAC от текущего хеша пароля — смена/снятие
  // пароля сразу инвалидирует старые cookie). Пароль не нужно хранить в браузере.
  const hasUnlockCookie = () => {
    const raw = parseCookies(req.headers.cookie || '')[linkUnlockCookieName(token)] || ''
    return verifyLinkUnlockToken(raw, token, {
      passwordSalt: model.sharePasswordSalt,
      passwordHash: model.sharePasswordHash,
    })
  }
  if (hasUnlockCookie()) return true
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
  const unlocked = await withLinkPasswordLock(model.id, async () => {
    // Пароль могли снять/сменить, пока запрос ждал очередь.
    if (!model.sharePasswordHash || !model.sharePasswordSalt) {
      return { ok: true, passwordChanged: false, newPassword: null }
    }
    if (hasUnlockCookie()) return { ok: true, passwordChanged: false, newPassword: null }
    if (!(await linkPasswordOk(req, model))) return { ok: false }
    let newPassword = null
    if (model.sharePasswordOneTime) {
      newPassword = generateLinkPassword()
      await applyModelLinkPassword(model, newPassword, { oneTime: true })
    }
    return { ok: true, passwordChanged: Boolean(newPassword), newPassword }
  })
  if (!unlocked?.ok) {
    res.status(401).json({ error: 'bad_password', message: 'Неверный пароль' })
    return false
  }
  for (const key of reserved) refundRateLimit(key)
  if (unlocked.passwordChanged) {
    save()
    broadcastModel(model, { kind: 'model-updated' })
    closeModelStreams(model.id)
    const owner = db.users.find((user) => user.id === model.ownerId)
    if (owner && !owner.blocked && unlocked.newPassword) {
      void notifyLinkPasswordUpdated({
        model,
        owner,
        password: unlocked.newPassword,
        reason: 'used',
      }).catch((error) => {
        console.error('Telegram password rotation notification failed:', error.message)
      })
    }
  }
  const unlock = createLinkUnlockToken(token, {
    passwordSalt: model.sharePasswordSalt,
    passwordHash: model.sharePasswordHash,
  })
  if (unlock) {
    appendSetCookie(
      res,
      `${unlock.name}=${unlock.token}; Path=/api/public; HttpOnly; SameSite=Lax; Max-Age=${unlock.maxAgeSec}${cookieSecureFlag()}`,
    )
  }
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

function requestSessionMeta(options = {}) {
  const req = options.req
  const rawUa = options.userAgent !== undefined ? options.userAgent : (req?.headers?.['user-agent'] || '')
  const rawIp = options.ip !== undefined ? options.ip : (req?.ip || req?.socket?.remoteAddress || '')
  return {
    userAgent: String(rawUa || '').slice(0, 300),
    ip: String(rawIp || '').slice(0, 100),
    lastSeenAt: new Date().toISOString(),
  }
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
  const meta = requestSessionMeta(options)
  const session = {
    userId,
    createdAt: new Date().toISOString(),
    lastSeenAt: meta.lastSeenAt,
    ip: meta.ip,
    userAgent: meta.userAgent,
  }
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
  const now = Date.now()
  let touched = false
  const lastSeenMs = session.lastSeenAt ? new Date(session.lastSeenAt).getTime() : NaN
  if (!Number.isFinite(lastSeenMs) || now - lastSeenMs > 60_000) {
    session.lastSeenAt = new Date(now).toISOString()
    touched = true
  }
  if (!session.ip && req.ip) {
    session.ip = String(req.ip).slice(0, 100)
    touched = true
  }
  if (!session.userAgent && req.headers['user-agent']) {
    session.userAgent = String(req.headers['user-agent']).slice(0, 300)
    touched = true
  }
  if (touched) saveSoon()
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
  delete user.emailChangePendingEmail
  delete user.emailChangePendingHash
  delete user.emailChangePendingExpiresAt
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

function telegramLinkedUser(chatId) {
  return db.users.find((item) => item.telegramChatId === chatId) || null
}

function telegramOwnerModel(user, modelId) {
  if (!user || !modelId) return null
  return db.models.find((model) => (
    model.id === modelId && model.ownerId === user.id && !model.deletedAt
  )) || null
}

async function sendTelegramSettingsCard(chatId, model) {
  const built = buildLinkSettingsMessage({ model })
  await sendTelegramMessage(chatId, built.html, { replyMarkup: built.replyMarkup })
}

async function handleTelegramCallbackAction({ user, chatId, data, answer }) {
  const parts = String(data || '').split(':')
  const [scope, action] = parts
  let modelId = ''
  if (scope === 'info') modelId = parts.slice(1).join(':')
  else if (scope === 'mode') modelId = parts.slice(2).join(':')
  else if (scope === 'pw') {
    if (action === 'one') modelId = parts.slice(3).join(':')
    else modelId = parts.slice(2).join(':')
  } else {
    await answer('Неизвестное действие')
    return
  }
  const model = telegramOwnerModel(user, modelId)
  if (!model) {
    await answer('Модель не найдена', { showAlert: true })
    return
  }
  if (scope === 'info') {
    await answer('Настройки ссылки')
    await sendTelegramSettingsCard(chatId, model)
    return
  }
  if (scope === 'mode') {
    if (action !== 'on' && action !== 'off') {
      await answer('Неизвестное действие')
      return
    }
    if (!model.shareToken) {
      await answer('Сначала создайте ссылку в кабинете JewelCast', { showAlert: true })
      return
    }
    if (action === 'on') {
      if (!modelViewFramesSummary(model)) {
        await answer('Сначала сгенерируйте 2D-оборот в настройках ссылки в кабинете', { showAlert: true })
        return
      }
      if (!model.shareStrictMode || model.strictModeRequestedAt) {
        model.shareStrictMode = true
        model.strictModeRequestedAt = null
        model.updatedAt = new Date().toISOString()
        if (action === 'on') recordSecurityEvent(user, 'telegram-strict-on', model.name)
        save()
        broadcastModel(model, { kind: 'model-updated' })
      }
      await answer('Защищённый 2D-режим включён')
    } else {
      if (model.shareStrictMode || model.strictModeRequestedAt) {
        model.shareStrictMode = false
        model.strictModeRequestedAt = null
        model.updatedAt = new Date().toISOString()
        recordSecurityEvent(user, 'telegram-strict-off', model.name)
        save()
        broadcastModel(model, { kind: 'model-updated' })
      }
      await answer('3D-правки включены')
    }
    await sendTelegramSettingsCard(chatId, model)
    return
  }
  if (!model.shareToken) {
    await answer('Сначала создайте ссылку в кабинете JewelCast', { showAlert: true })
    return
  }
  if (action === 'show') {
    await answer('Пароль и настройки ссылки')
    await sendTelegramSettingsCard(chatId, model)
    return
  }
  if (action === 'new') {
    if (!checkRateLimit(`share-password:${user.id}`, 30, 10 * 60 * 1000)) {
      await answer('Слишком часто меняете пароль. Попробуйте позже.', { showAlert: true })
      return
    }
    const password = generateLinkPassword()
    await applyModelLinkPassword(model, password, { oneTime: Boolean(model.sharePasswordOneTime) })
    recordSecurityEvent(user, 'telegram-password-new', model.name)
    save()
    broadcastModel(model, { kind: 'model-updated' })
    closeModelStreams(model.id)
    await answer('Новый пароль создан')
    const built = buildPasswordNotification({ model, password, reason: 'generated' })
    await sendTelegramMessage(chatId, built.html, { replyMarkup: built.replyMarkup })
    return
  }
  if (action === 'one') {
    const rawFlag = parts[2]
    if (rawFlag !== '0' && rawFlag !== '1') {
      await answer('Неизвестное действие')
      return
    }
    const wantOneTime = rawFlag === '1'
    let passwordChanged = false
    let generatedPassword = ''
    if (wantOneTime) {
      if (!model.sharePasswordHash) {
        if (!checkRateLimit(`share-password:${user.id}`, 30, 10 * 60 * 1000)) {
          await answer('Слишком часто меняете пароль. Попробуйте позже.', { showAlert: true })
          return
        }
        generatedPassword = generateLinkPassword()
        await applyModelLinkPassword(model, generatedPassword, { oneTime: true })
        passwordChanged = true
      } else {
        model.sharePasswordOneTime = true
        model.updatedAt = new Date().toISOString()
      }
    } else {
      model.sharePasswordOneTime = false
      model.updatedAt = new Date().toISOString()
    }
    recordSecurityEvent(user, wantOneTime ? 'telegram-one-time-on' : 'telegram-one-time-off', model.name)
    save()
    broadcastModel(model, { kind: 'model-updated' })
    if (passwordChanged) closeModelStreams(model.id)
    await answer(wantOneTime ? 'Одноразовый пароль включён' : 'Одноразовый пароль выключен')
    const built = buildPasswordNotification({
      model,
      password: generatedPassword || getSharePasswordValue(model) || '',
      reason: wantOneTime ? 'one-time-on' : 'one-time-off',
    })
    await sendTelegramMessage(chatId, built.html, { replyMarkup: built.replyMarkup })
    return
  }
  await answer('Неизвестное действие')
}

async function handleTelegramCallbackQuery(query) {
  const callbackId = String(query?.id || '')
  const from = query?.from
  const message = query?.message
  const chatId = String(message?.chat?.id || '')
  const fromId = String(from?.id || '')
  const answer = (text = '', options = {}) => answerTelegramCallback(callbackId, text, options).catch(() => {})
  if (!query || from?.is_bot || !/^\d{5,20}$/.test(chatId) || (fromId && fromId !== chatId)
    || (message?.chat?.type && message.chat.type !== 'private')) {
    await answer('Недоступно', { showAlert: true })
    return
  }
  if (!checkRateLimit(`telegram-callback:${chatId}`, 60, 60 * 1000)) {
    await answer('Слишком много действий. Попробуйте позже.', { showAlert: true })
    return
  }
  const user = telegramLinkedUser(chatId)
  if (!user || user.blocked) {
    await answer('Чат не привязан к аккаунту JewelCast. Отправьте /start с кодом из профиля.', { showAlert: true })
    return
  }
  const data = String(query.data || '')
  if (!data || data.length > 64) {
    await answer('Неизвестное действие')
    return
  }
  try {
    await handleTelegramCallbackAction({ user, chatId, data, answer })
  } catch (error) {
    console.error('Telegram callback failed:', error.message)
    await answer('Не удалось выполнить действие. Попробуйте ещё раз.', { showAlert: true })
  }
}

async function handleTelegramUpdate(update) {
  if (update?.callback_query) {
    await handleTelegramCallbackQuery(update.callback_query)
    return
  }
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
    recordSecurityEvent(user, 'telegram-linked', 'Telegram подключён')
    save()
    await sendTelegramMessage(
      chatId,
      '✅ <b>Telegram подключён к JewelCast</b>\nСюда будут приходить уведомления о новых правках и запросах 3D.\nКоманды: /mode — режим ссылок, /password — пароли ссылок, /unlink — отключить.',
    )
    if (previousChatId) {
      sendTelegramMessage(previousChatId, 'Уведомления JewelCast перенесены на другой чат.').catch(() => {})
    }
    return
  }

  if (command === '/unlink' || command === '/stop') {
    const user = telegramLinkedUser(chatId)
    if (user) {
      user.telegramChatId = null
      user.telegramLinkCode = null
      user.telegramLinkCodeExpiresAt = null
      recordSecurityEvent(user, 'telegram-unlinked', 'Telegram отключён')
      save()
      await sendTelegramMessage(chatId, 'Telegram отключён от JewelCast. Уведомления больше не будут приходить.')
    } else {
      await sendTelegramMessage(chatId, 'Этот чат не привязан ни к одному аккаунту JewelCast.')
    }
    return
  }

  if (command === '/status') {
    const user = telegramLinkedUser(chatId)
    await sendTelegramMessage(
      chatId,
      user
        ? `Уведомления включены для аккаунта «${escapeHtml(user.name)}».`
        : 'Чат не привязан. Откройте профиль JewelCast и нажмите «Подключить Telegram».',
    )
    return
  }

  if (command === '/mode' || command === '/models' || command === '/links') {
    const user = telegramLinkedUser(chatId)
    if (!user) {
      await sendTelegramMessage(chatId, 'Чат не привязан. Откройте профиль JewelCast и нажмите «Подключить Telegram».')
      return
    }
    const models = db.models
      .filter((model) => model.ownerId === user.id && !model.deletedAt)
      .sort((a, b) => (
        (new Date(b.updatedAt || b.createdAt || 0).getTime() || 0)
        - (new Date(a.updatedAt || a.createdAt || 0).getTime() || 0)
      ))
    const built = buildModelListMessage({ models })
    await sendTelegramMessage(chatId, built.html, { replyMarkup: built.replyMarkup })
    return
  }

  if (command === '/password' || command === '/passwords' || command === '/pass') {
    const user = telegramLinkedUser(chatId)
    if (!user) {
      await sendTelegramMessage(chatId, 'Чат не привязан. Откройте профиль JewelCast и нажмите «Подключить Telegram».')
      return
    }
    const models = db.models
      .filter((model) => model.ownerId === user.id && !model.deletedAt && model.shareToken)
      .sort((a, b) => (
        (new Date(b.updatedAt || b.createdAt || 0).getTime() || 0)
        - (new Date(a.updatedAt || a.createdAt || 0).getTime() || 0)
      ))
    if (!models.length) {
      await sendTelegramMessage(chatId, 'У вас пока нет моделей со ссылкой. Создайте ссылку в кабинете JewelCast.')
      return
    }
    const built = buildPasswordListMessage({ models })
    await sendTelegramMessage(chatId, built.html, { replyMarkup: built.replyMarkup })
    return
  }

  await sendTelegramMessage(
    chatId,
    'Команды JewelCast:\n/mode — режим 3D/2D и настройки ссылок\n/password — пароли ссылок\n/status — статус подключения\n/unlink — отключить уведомления\n/start <код> — привязать чат из профиля',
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

function parseNotifyPrefsPatch(input, current) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { error: 'bad_notify_prefs', message: 'Некорректные настройки уведомлений' }
  }
  const next = normalizeNotifyPrefs(current)
  let explicitEmailComments = null
  for (const [channel, keys] of Object.entries(NOTIFY_PREF_SCHEMA)) {
    if (!Object.prototype.hasOwnProperty.call(input, channel)) continue
    const channelValue = input[channel]
    if (!channelValue || typeof channelValue !== 'object' || Array.isArray(channelValue)) {
      return { error: 'bad_notify_prefs', message: 'Некорректные настройки уведомлений' }
    }
    for (const key of keys) {
      if (!Object.prototype.hasOwnProperty.call(channelValue, key)) continue
      if (typeof channelValue[key] !== 'boolean') {
        return { error: 'bad_notify_prefs', message: 'Настройки уведомлений должны быть true или false' }
      }
      next[channel][key] = channelValue[key]
      if (channel === 'email' && key === 'comments') explicitEmailComments = channelValue[key]
    }
  }
  return { prefs: next, explicitEmailComments }
}

function parseTagsInput(value) {
  if (!Array.isArray(value) || value.length > 8) {
    return { error: 'bad_tags', message: 'Теги должны быть списком до 8 строк' }
  }
  const tags = []
  const seen = new Set()
  for (const raw of value) {
    if (typeof raw !== 'string') {
      return { error: 'bad_tags', message: 'Теги должны быть строками' }
    }
    let clean = ''
    for (const ch of raw) {
      const code = ch.codePointAt(0)
      if (code < 32 || code === 127) continue
      clean += ch
    }
    clean = clean.trim().slice(0, 24)
    if (!clean) continue
    const key = clean.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    tags.push(clean)
  }
  return { tags }
}

function parsePartsPatchInput(value, existingParts) {
  if (!Array.isArray(value)) {
    return { error: 'bad_parts', message: 'Некорректный список деталей' }
  }
  const current = Array.isArray(existingParts) ? existingParts : []
  if (value.length !== current.length) {
    return { error: 'bad_parts', message: 'Список деталей должен содержать все существующие детали' }
  }
  const byId = new Map(current.map((part) => [part.id, part]))
  const seen = new Set()
  const ordered = []
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return { error: 'bad_parts', message: 'Некорректная деталь в списке' }
    }
    const id = typeof item.id === 'string' ? item.id : ''
    if (!id || !byId.has(id) || seen.has(id)) {
      return { error: 'bad_parts', message: 'Список деталей должен быть точным перебором существующих деталей' }
    }
    seen.add(id)
    const original = byId.get(id)
    const rawName = typeof item.name === 'string' ? item.name : ''
    let name = ''
    for (const ch of rawName) {
      const code = ch.codePointAt(0)
      if (code < 32 || code === 127) continue
      name += ch
    }
    name = name.trim().slice(0, 160)
    ordered.push({ part: original, name: name || original.name })
  }
  if (seen.size !== current.length) {
    return { error: 'bad_parts', message: 'Список деталей должен содержать все существующие детали' }
  }
  return { ordered }
}

function classifyDevice(userAgent) {
  const ua = String(userAgent || '')
  if (/bot|crawler|spider|slurp|bingpreview|headless/i.test(ua)) return 'bot'
  if (/iPad|Tablet/i.test(ua) || (/Android/i.test(ua) && !/Mobile/i.test(ua))) return 'tablet'
  if (/Mobi|iPhone|iPod|Android.*Mobile|Windows Phone/i.test(ua)) return 'mobile'
  if (!ua) return 'other'
  return 'desktop'
}

function modelTagsForOutput(model) {
  if (!Array.isArray(model?.tags)) return []
  return model.tags.filter((tag) => typeof tag === 'string').map((tag) => tag.trim()).filter(Boolean).slice(0, 8)
}

function cleanVersionText(value, maxLength) {
  return String(value ?? '')
  // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .trim()
    .slice(0, maxLength)
}

function historyActorName(req, fallback = 'Дизайнер') {
  return cleanVersionText(req?.user?.name, 80) || fallback
}

function versionHistorySnapshot(stats, meshCheck) {
  const cleanStats = sanitizeStats(stats)
  const cleanMesh = sanitizeMeshCheck(meshCheck)
  return {
    volume: cleanStats.volume,
    bbox: { ...cleanStats.bbox },
    minWallThickness: cleanMesh.minWallThickness ?? null,
  }
}

function historyVersionContext(model) {
  return {
    versionId: currentVersionIdOf(model),
    versionLabel: currentVersionLabelOf(model),
  }
}

function commentHistoryDetail(comment) {
  const text = cleanVersionText(comment?.text, 300)
  if (text) return text
  return comment?.sketch ? 'Рисунок без текста' : 'Без текста'
}

function shareHistorySnapshot(model) {
  return {
    expiresAt: model?.shareExpiresAt || null,
    downloadsDisabled: Boolean(model?.shareDownloadsDisabled),
    strictMode: Boolean(model?.shareStrictMode),
    aiProtection: model?.shareAiProtection !== false,
    hasPassword: Boolean(model?.sharePasswordHash),
    passwordOneTime: Boolean(model?.sharePasswordOneTime),
    passwordRotatedAt: model?.sharePasswordRotatedAt || null,
  }
}

function describeShareHistoryChanges(before, after) {
  const changes = []
  if (before.hasPassword && !after.hasPassword) changes.push('пароль удалён')
  else if (!before.hasPassword && after.hasPassword) {
    changes.push(after.passwordOneTime ? 'установлен одноразовый пароль' : 'установлен пароль')
  } else if (after.hasPassword && before.passwordRotatedAt !== after.passwordRotatedAt) {
    changes.push('пароль изменён')
  }
  if (before.hasPassword === after.hasPassword && before.passwordOneTime !== after.passwordOneTime) {
    changes.push(after.passwordOneTime ? 'одноразовый пароль включён' : 'одноразовый пароль выключен')
  }
  if (before.strictMode !== after.strictMode) {
    changes.push(after.strictMode ? 'защищённый режим включён' : 'защищённый режим выключен')
  }
  if (before.downloadsDisabled !== after.downloadsDisabled) {
    changes.push(after.downloadsDisabled ? 'скачивание STL отключено' : 'скачивание STL включено')
  }
  if (before.aiProtection !== after.aiProtection) {
    changes.push(after.aiProtection ? 'защита от ИИ включена' : 'защита от ИИ выключена')
  }
  if ((before.expiresAt || null) !== (after.expiresAt || null)) {
    if (!after.expiresAt) {
      changes.push('срок действия ссылки снят')
    } else {
      const date = new Date(after.expiresAt)
      const text = Number.isFinite(date.getTime())
        ? date.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric' })
        : String(after.expiresAt).slice(0, 10)
      changes.push(`срок действия до ${text}`)
    }
  }
  return changes
}

function currentVersionIdOf(model) {
  return model?.currentVersionId || 'current'
}

function modelVersionSnapshots(model) {
  return Array.isArray(model?.versions) ? model.versions.filter((item) => item && typeof item === 'object' && item.id) : []
}

function currentVersionLabelOf(model) {
  const label = cleanVersionText(model?.versionLabel, 80)
  if (label) return label
  return `Версия ${modelVersionSnapshots(model).length + 1}`
}

function currentVersionCreatedAtOf(model) {
  return model?.versionCreatedAt || model?.createdAt || null
}

function currentVersionData(model) {
  return {
    storedName: model?.storedName || '',
    fileName: model?.fileName || 'model.stl',
    size: Number(model?.size) || 0,
    stats: model?.stats || null,
    meshCheck: model?.meshCheck || null,
    smoothing: model?.smoothing !== false,
    parts: Array.isArray(model?.parts) ? model.parts : [],
    stones: model?.stones?.storedName ? model.stones : null,
    stonesTable: Array.isArray(model?.stonesTable) ? model.stonesTable : [],
    viewFrames: model?.viewFrames || null,
  }
}

function snapshotVersionData(snapshot) {
  const stones = snapshot?.stones && typeof snapshot.stones === 'object'
    ? (snapshot.stones.storedName ? snapshot.stones : null)
    : null
  return {
    storedName: snapshot?.storedName || '',
    fileName: snapshot?.fileName || 'model.stl',
    size: Number(snapshot?.size) || 0,
    stats: snapshot?.stats || null,
    meshCheck: snapshot?.meshCheck || null,
    smoothing: snapshot?.smoothing !== false,
    parts: Array.isArray(snapshot?.parts) ? snapshot.parts : [],
    stones,
    stonesTable: Array.isArray(snapshot?.stonesTable) ? snapshot.stonesTable : [],
    viewFrames: snapshot?.viewFrames || null,
  }
}

function resolveModelVersion(model, rawVersion) {
  const requested = rawVersion === undefined || rawVersion === null ? '' : String(rawVersion).trim()
  const currentId = currentVersionIdOf(model)
  if (!requested || requested === currentId) {
    return { current: true, id: currentId, snapshot: null, data: currentVersionData(model) }
  }
  if (requested.length > 100) return null
  const snapshot = modelVersionSnapshots(model).find((item) => item.id === requested)
  if (!snapshot) return null
  return { current: false, id: snapshot.id, snapshot, data: snapshotVersionData(snapshot) }
}

function versionDescriptorForData(entry, { strict = false } = {}) {
  const data = entry.data
  const id = String(entry.id || 'current')
  const label = cleanVersionText(entry.label, 80)
  const note = cleanVersionText(entry.note, 400)
  if (strict) {
    return {
      id,
      label,
      note,
      createdAt: entry.createdAt || null,
      savedAt: entry.savedAt || entry.createdAt || null,
      isCurrent: Boolean(entry.isCurrent),
      dimensions: strictModelDimensions(data),
      hasStones: Boolean(data.stones),
      stonesTable: sanitizeStonesTable(data.stonesTable),
      viewFrames: modelViewFramesSummary({ viewFrames: data.viewFrames }),
    }
  }
  const parts = Array.isArray(data.parts) ? data.parts : []
  return {
    id,
    label,
    note,
    createdAt: entry.createdAt || null,
    savedAt: entry.savedAt || entry.createdAt || null,
    isCurrent: Boolean(entry.isCurrent),
    fileName: data.fileName || 'model.stl',
    size: Number(data.size) || 0,
    stats: sanitizeStats(data.stats),
    meshCheck: sanitizeMeshCheck(data.meshCheck),
    smoothing: data.smoothing !== false,
    hasStones: Boolean(data.stones),
    stones: data.stones
      ? {
          fileName: data.stones.fileName,
          size: data.stones.size,
          createdAt: data.stones.createdAt || null,
        }
      : null,
    stonesTable: sanitizeStonesTable(data.stonesTable),
    partsCount: parts.length,
    parts: parts.map((part) => ({
      id: part.id,
      name: part.name,
      fileName: part.fileName,
      size: part.size,
      stats: part.stats || null,
      meshCheck: part.meshCheck || null,
    })),
    viewFrames: modelViewFramesSummary({ viewFrames: data.viewFrames }),
  }
}

function modelPublicVersions(model, { strict = false } = {}) {
  const currentId = currentVersionIdOf(model)
  const current = versionDescriptorForData({
    id: currentId,
    label: currentVersionLabelOf(model),
    note: model?.versionNote || '',
    createdAt: currentVersionCreatedAtOf(model),
    savedAt: model?.updatedAt || currentVersionCreatedAtOf(model),
    isCurrent: true,
    data: currentVersionData(model),
  }, { strict })
  const allSnapshots = Array.isArray(model?.versions) ? model.versions : []
  const history = []
  for (let index = allSnapshots.length - 1; index >= 0; index -= 1) {
    const snapshot = allSnapshots[index]
    if (!snapshot || typeof snapshot !== 'object' || !snapshot.id) continue
    history.push(versionDescriptorForData({
      id: snapshot.id,
      label: snapshot.label || `Версия ${index + 1}`,
      note: snapshot.note || '',
      createdAt: snapshot.createdAt || snapshot.savedAt || model?.createdAt || null,
      savedAt: snapshot.savedAt || snapshot.createdAt || model?.updatedAt || null,
      isCurrent: false,
      data: snapshotVersionData(snapshot),
    }, { strict }))
  }
  return [current, ...history]
}

function publicModelVersionMeta(model, { strict = false } = {}) {
  return {
    currentVersionId: currentVersionIdOf(model),
    versionLabel: currentVersionLabelOf(model),
    versionNote: cleanVersionText(model?.versionNote, 400),
    versionCreatedAt: currentVersionCreatedAtOf(model),
    versions: modelPublicVersions(model, { strict }),
  }
}

function versionDataStoredFiles(data) {
  const files = new Set()
  if (data?.storedName) files.add(data.storedName)
  for (const part of data?.parts || []) {
    if (part?.storedName) files.add(part.storedName)
  }
  if (data?.stones?.storedName) files.add(data.stones.storedName)
  for (const item of data?.viewFrames?.files || []) {
    if (item?.storedName) files.add(item.storedName)
  }
  return [...files]
}

function cloneJsonValue(value) {
  if (value === undefined || value === null) return null
  try {
    return JSON.parse(JSON.stringify(value))
  } catch {
    return null
  }
}

function publicModel(model, user) {
  let lastClientAt = null
  let linkOpened = false
  for (const event of model.events || []) {
    if (!event?.visitorId) continue
    if (event.type === 'view') linkOpened = true
    if (event.at && (!lastClientAt || String(event.at) > lastClientAt)) lastClientAt = String(event.at)
  }
  return {
    id: model.id,
    name: model.name,
    fileName: model.fileName,
    size: model.size,
    stats: model.stats,
    meshCheck: model.meshCheck,
    thumbnail: safeThumbnail(model.thumbnail),
    tags: modelTagsForOutput(model),
    createdAt: model.createdAt,
    updatedAt: model.updatedAt,
    shareToken: model.shareToken || null,
    shareRevokedAt: model.shareRevokedAt || null,
    shareFinishedAt: model.shareFinishedAt || null,
    portfolioOfferSeenAt: model.portfolioOfferSeenAt || null,
    shareExpiresAt: model.shareExpiresAt || null,
    shareHasPassword: Boolean(model.sharePasswordHash),
    sharePassword: user && user.id === model.ownerId ? (getSharePasswordValue(model) || null) : undefined,
    sharePasswordOneTime: user && user.id === model.ownerId ? Boolean(model.sharePasswordOneTime) : undefined,
    sharePasswordRotatedAt: user && user.id === model.ownerId ? (model.sharePasswordRotatedAt || null) : undefined,
    shareDownloadsDisabled: Boolean(model.shareDownloadsDisabled),
    shareStrictMode: Boolean(model.shareStrictMode),
    shareAiProtection: model.shareAiProtection !== false,
    strictModeRequestedAt: model.strictModeRequestedAt || null,
    viewFrames: modelViewFramesSummary(model),
    ...publicModelVersionMeta(model),
    shareAlive: isLinkAlive(model),
    commentsCount: (model.comments || []).filter((comment) => !comment.hidden).length,
    counts: modelCounts(model),
    lastClientAt,
    linkOpened,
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

function storedFileReferenced(name, { ignoreCurrentStonesOf = null } = {}) {
  if (!name) return false
  for (const model of db.models) {
    if (model?.storedName === name) return true
    if ((model?.parts || []).some((part) => part?.storedName === name)) return true
    if (model !== ignoreCurrentStonesOf && model?.stones?.storedName === name) return true
    if (modelViewFrameFiles(model).includes(name)) return true
    for (const snapshot of modelVersionSnapshots(model)) {
      if (snapshot.storedName === name) return true
      if ((snapshot.parts || []).some((part) => part?.storedName === name)) return true
      if (snapshot.stones?.storedName === name) return true
      if (modelViewFrameFiles(snapshot).includes(name)) return true
    }
  }
  return false
}

function modelReferencesDirectKey(key) {
  return storedFileReferenced(key)
}

const VIEW_FRAME_AXES = ['y', 'x', 'z']
const VIEW_FRAME_MIN_PER_AXIS = 8
const VIEW_FRAME_MAX_PER_AXIS = 24
const VIEW_FRAME_MAX_TOTAL = 200
const VIEW_FRAME_MAX_TOTAL_BYTES = 20_000_000
const VIEW_FRAME_ORBIT_YAW_MIN = 8
const VIEW_FRAME_ORBIT_YAW_MAX = 16
const VIEW_FRAME_ORBIT_PITCH_MIN = 3
const VIEW_FRAME_ORBIT_PITCH_MAX = 7

function modelViewFramesSummary(model) {
  const frames = model?.viewFrames
  const files = Array.isArray(frames?.files) ? frames.files.filter((item) => item?.storedName) : []
  if (!files.length) return null
  const rawCounts = frames?.projectionCounts && typeof frames.projectionCounts === 'object'
    ? frames.projectionCounts
    : null
  const projections = {}
  let offset = 0
  if (rawCounts) {
    for (const axis of VIEW_FRAME_AXES) {
      const count = Number(rawCounts[axis])
      if (!Number.isInteger(count) || count <= 0) continue
      if (offset + count > files.length) break
      projections[axis] = { offset, count }
      offset += count
    }
  }
  let orbitSummary = null
  const rawOrbit = frames?.orbit
  if (rawCounts && rawOrbit && typeof rawOrbit === 'object' && Object.keys(projections).length) {
    const yaw = Number(rawOrbit.yaw)
    const pitch = Number(rawOrbit.pitch)
    if (
      Number.isInteger(yaw) && yaw >= VIEW_FRAME_ORBIT_YAW_MIN && yaw <= VIEW_FRAME_ORBIT_YAW_MAX
      && Number.isInteger(pitch) && pitch >= VIEW_FRAME_ORBIT_PITCH_MIN && pitch <= VIEW_FRAME_ORBIT_PITCH_MAX
    ) {
      const orbitCount = yaw * pitch
      if (offset + orbitCount <= files.length) {
        orbitSummary = { offset, count: orbitCount, yaw, pitch }
        offset += orbitCount
      }
    }
  }
  if (!Object.keys(projections).length) {
    // Старые модели и одиночный оборот: один набор кадров «оборот».
    projections.y = { offset: 0, count: files.length }
  } else if (offset < files.length) {
    projections.y.count += files.length - offset
  }
  const axes = VIEW_FRAME_AXES.filter((axis) => projections[axis])
  return {
    count: files.length,
    width: Number(frames.width) || 480,
    height: Number(frames.height) || 360,
    updatedAt: frames.updatedAt || null,
    aiProtection: frames.aiProtection !== false,
    axes,
    projections,
    ...(orbitSummary ? { orbit: orbitSummary } : {}),
  }
}

function modelViewFrameFiles(model) {
  return (Array.isArray(model?.viewFrames?.files) ? model.viewFrames.files : [])
    .map((item) => item?.storedName)
    .filter(Boolean)
}

function forEachModelFileEntry(model, callback) {
  const visit = (data) => {
    if (!data) return
    if (data.storedName) callback('models', data.storedName, Number(data.size) || 0)
    for (const part of data.parts || []) {
      if (part?.storedName) callback('parts', part.storedName, Number(part.size) || 0)
    }
    if (data.stones?.storedName) callback('stones', data.stones.storedName, Number(data.stones.size) || 0)
    for (const item of data.viewFrames?.files || []) {
      if (item?.storedName) callback('frames', item.storedName, Number(item?.size) || 0)
    }
  }
  visit(currentVersionData(model))
  for (const snapshot of modelVersionSnapshots(model)) visit(snapshotVersionData(snapshot))
}

function modelStoredFiles(model) {
  const files = new Set()
  forEachModelFileEntry(model, (_category, name) => {
    if (name) files.add(name)
  })
  return [...files]
}

function userStorageUsage(userId) {
  const active = db.models.filter((model) => model.ownerId === userId && !model.deletedAt)
  const user = db.users.find((item) => item.id === userId)
  const seen = new Set()
  let models = 0
  let parts = 0
  let stones = 0
  let frames = 0
  for (const model of active) {
    forEachModelFileEntry(model, (category, name, size) => {
      if (seen.has(name)) return
      seen.add(name)
      if (category === 'models') models += size
      else if (category === 'parts') parts += size
      else if (category === 'stones') stones += size
      else if (category === 'frames') frames += size
    })
  }
  const portfolio = (user?.portfolioWorks || []).reduce((sum, work) => sum + (Number(work?.size) || 0), 0)
  const breakdown = { models, parts, stones, frames, portfolio }
  return { activeCount: active.length, usedBytes: models + parts + stones + frames + portfolio, breakdown }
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

function modelMetricsSnapshot(model) {
  if (model?.metrics && model.metricsVersion === 1 && typeof model.metrics === 'object') {
    const base = emptyModelMetrics()
    for (const key of Object.keys(base)) {
      const value = Number(model.metrics[key])
      base[key] = Number.isFinite(value) && value >= 0 ? value : 0
    }
    return base
  }
  return metricsFromEvents(model?.events || [])
}

function ensureModelMetrics(model) {
  if (!model.metrics || model.metricsVersion !== 1 || typeof model.metrics !== 'object') {
    model.metrics = modelMetricsSnapshot(model)
    model.metricsVersion = 1
  }
  const base = emptyModelMetrics()
  for (const key of Object.keys(base)) {
    const value = Number(model.metrics[key])
    model.metrics[key] = Number.isFinite(value) && value >= 0 ? value : 0
  }
  return model.metrics
}

function modelStorageBytes(model) {
  const seen = new Set()
  let total = 0
  forEachModelFileEntry(model, (_category, name, size) => {
    if (seen.has(name)) return
    seen.add(name)
    total += size
  })
  return total
}

function modelCounts(model) {
  const events = model.events || []
  const metrics = modelMetricsSnapshot(model)
  const visibleComments = (model.comments || []).filter((comment) => !comment.hidden).length
  let comments = metrics.comments
  if (model.metricsVersion !== 1) {
    const commentEvents = events.filter((event) => event.type === 'comment').length
    comments = commentEvents > 0 ? commentEvents : visibleComments
  }
  return {
    views: metrics.views,
    downloads: metrics.downloadsModel,
    cards: metrics.downloadsCard,
    comments,
    visitors: Object.keys(model.visitors || {}).length,
  }
}

const ANALYTICS_DAYS_ALLOWED = [7, 30, 90]
const ANALYTICS_DAY_MS = 24 * 60 * 60 * 1000

function parseAnalyticsDays(value) {
  const requested = Number(value)
  return ANALYTICS_DAYS_ALLOWED.includes(requested) ? requested : 7
}

function parseAnalyticsCompare(value) {
  return value === '1' || value === 'true' || value === 1 || value === true
}

function emptyPeriodAnalyticsTotals() {
  return { views: 0, downloadsModel: 0, downloadsCard: 0, comments: 0, measures: 0, deletes: 0, noEdits: 0, events: 0 }
}

function addEventToPeriodTotals(target, type) {
  target.events += 1
  if (type === 'view') target.views += 1
  else if (type === 'download-model') target.downloadsModel += 1
  else if (type === 'download-card') target.downloadsCard += 1
  else if (type === 'comment') target.comments += 1
  else if (type === 'measure') target.measures += 1
  else if (type === 'delete') target.deletes += 1
  else if (type === 'no-edits') target.noEdits += 1
}

function buildAnalyticsForModels(models, days, compare) {
  const today = new Date()
  const todayStart = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate())
  const startMs = todayStart - (days - 1) * ANALYTICS_DAY_MS
  const endMs = todayStart + ANALYTICS_DAY_MS - 1
  const previousStartMs = startMs - days * ANALYTICS_DAY_MS
  const previousEndMs = startMs - 1
  const buckets = new Map()
  const series = []
  for (let index = 0; index < days; index++) {
    const key = new Date(startMs + index * ANALYTICS_DAY_MS).toISOString().slice(0, 10)
    const row = { date: key, views: 0, downloads: 0, comments: 0, events: 0 }
    buckets.set(key, row)
    series.push(row)
  }
  const totals = emptyPeriodAnalyticsTotals()
  const previous = compare ? emptyPeriodAnalyticsTotals() : null
  for (const model of models || []) {
    for (const event of model.events || []) {
      const time = new Date(event?.at || 0).getTime()
      if (!Number.isFinite(time)) continue
      const type = String(event.type || '')
      if (time >= startMs && time <= endMs) {
        addEventToPeriodTotals(totals, type)
        const row = buckets.get(new Date(time).toISOString().slice(0, 10))
        if (row) {
          row.events += 1
          if (type === 'view') row.views += 1
          else if (type === 'download-model' || type === 'download-card') row.downloads += 1
          else if (type === 'comment') row.comments += 1
        }
      } else if (previous && time >= previousStartMs && time <= previousEndMs) {
        addEventToPeriodTotals(previous, type)
      }
    }
  }
  return {
    days,
    range: {
      from: new Date(startMs).toISOString().slice(0, 10),
      to: new Date(todayStart).toISOString().slice(0, 10),
    },
    totals,
    previous,
    series,
  }
}

function lifetimeAnalyticsFor(models) {
  const lifetime = {
    views: 0,
    downloadsModel: 0,
    downloadsCard: 0,
    comments: 0,
    measures: 0,
    deletes: 0,
    noEdits: 0,
    visitors: 0,
  }
  for (const model of models || []) {
    const metrics = modelMetricsSnapshot(model)
    lifetime.views += metrics.views
    lifetime.downloadsModel += metrics.downloadsModel
    lifetime.downloadsCard += metrics.downloadsCard
    lifetime.comments += metrics.comments
    lifetime.measures += metrics.measures
    lifetime.deletes += metrics.deletes
    lifetime.noEdits += metrics.noEdits
    lifetime.visitors += Object.keys(model.visitors || {}).length
  }
  return lifetime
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
  const metricKey = METRIC_EVENT_KEY[type]
  const metrics = metricKey ? ensureModelMetrics(model) : null
  const event = {
    id: crypto.randomUUID(),
    visitorId: visitorId || null,
    type,
    at: new Date().toISOString(),
    ...extra,
  }
  events.push(event)
  if (events.length > 2000) events.splice(0, events.length - 2000)
  if (metrics && metricKey) metrics[metricKey] = (Number(metrics[metricKey]) || 0) + 1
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

function portfolioWorkSortValue(work) {
  const order = Number(work?.order)
  if (Number.isFinite(order)) return order
  const created = new Date(work?.createdAt || 0).getTime()
  return Number.isFinite(created) ? created : 0
}

function sortedPortfolioWorks(user) {
  const works = Array.isArray(user?.portfolioWorks) ? user.portfolioWorks : []
  return works.slice().sort((a, b) => (
    portfolioWorkSortValue(b) - portfolioWorkSortValue(a)
    || (new Date(b?.createdAt || 0).getTime() || 0) - (new Date(a?.createdAt || 0).getTime() || 0)
  ))
}

function portfolioCoverWorkIdFor(user) {
  const id = user?.portfolioCoverWorkId
  if (typeof id !== 'string' || !id) return null
  return (Array.isArray(user.portfolioWorks) ? user.portfolioWorks : []).some((work) => work?.id === id) ? id : null
}

function portfolioWorksFor(user, { includeSourceModelId = false } = {}) {
  if (!user || !Array.isArray(user.portfolioWorks)) return []
  return sortedPortfolioWorks(user).map((work) => ({
    id: work.id,
    title: String(work.title || '').slice(0, 80),
    description: String(work.description || '').slice(0, 400),
    imageUrl: `/api/portfolio/${encodeURIComponent(user.id)}/works/${encodeURIComponent(work.id)}/image`,
    width: Number.isFinite(Number(work.width)) ? Number(work.width) : null,
    height: Number.isFinite(Number(work.height)) ? Number(work.height) : null,
    mime: work.mime || null,
    ext: work.ext || null,
    size: Number.isFinite(Number(work.size)) ? Number(work.size) : null,
    order: typeof work.order === 'number' && Number.isFinite(work.order) ? work.order : null,
    createdAt: work.createdAt || null,
    updatedAt: work.updatedAt || work.createdAt || null,
    ...(includeSourceModelId ? { sourceModelId: work.sourceModelId || null } : {}),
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

function findModelForPublicRequest(req, token) {
  const direct = findModelByToken(token)
  if (direct) return direct
  if (String(req.headers['x-jc-owner-preview'] || '') === '1') {
    const owner = currentUser(req)
    if (owner) {
      const byId = db.models.find((m) => m.id === token && m.ownerId === owner.id)
      if (byId) return byId
    }
  }
  return null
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

// В защищённом 2D-режиме клиенту можно показывать только текст правок и ответы
// дизайнера — без координат точек, деталей и рисунков (3D-геометрия не передаётся).
function strictPublicComment(comment) {
  return {
    id: comment.id,
    authorType: comment.authorType,
    authorName: comment.authorName,
    partId: 'assembly',
    text: String(comment.text || '').slice(0, 4000),
    createdAt: comment.createdAt,
    resolved: Boolean(comment.resolved),
    reply: comment.reply || null,
    repliedAt: comment.repliedAt || null,
  }
}

function strictPublicComments(model) {
  return (model.comments || [])
    .filter((comment) => comment && !comment.hidden)
    .map(strictPublicComment)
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
  const result = {
    isWatertight: m.isWatertight === true,
    openEdges: boundedNumber(m.openEdges, { min: 0, max: 10_000_000, integer: true }),
    totalEdges: boundedNumber(m.totalEdges, { min: 0, max: 10_000_000, integer: true }),
  }
  // DFM-поля появились позже: у старых моделей их нет, и нельзя выдавать
  // отсутствие расчёта за «0 самопересечений / нормали в порядке».
  const hasDfm = m.minWallThickness !== undefined
    || m.thinAreaPercent !== undefined
    || m.selfIntersections !== undefined
    || m.invertedNormals !== undefined
  if (hasDfm) {
    const thickness = typeof m.minWallThickness === 'number' && Number.isFinite(m.minWallThickness) && m.minWallThickness > 0
      ? Math.min(10_000, Math.max(0.001, Math.round(m.minWallThickness * 100) / 100))
      : null
    result.minWallThickness = thickness
    result.thinAreaPercent = Math.round(boundedNumber(m.thinAreaPercent, { min: 0, max: 100 }) * 10) / 10
    result.selfIntersections = boundedNumber(m.selfIntersections, { min: 0, max: 10_000, integer: true })
    result.invertedNormals = m.invertedNormals === true
  }
  return result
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
    logNotify({ userId: user.id, modelId: model.id, channel: 'email', event: 'comment.created', status: 'sent' })
  } catch (error) {
    logNotify({ userId: user?.id, modelId: model?.id, channel: 'email', event: 'comment.created', status: 'failed', detail: error.message })
    console.error('Не удалось отправить письмо о новой правке:', error.message)
  }
}

async function sendNoEditsEmail(user, model, visitorLabel) {
  const modelName = String(model?.name || 'Модель').slice(0, 120)
  const who = String(visitorLabel || 'Клиент').slice(0, 120)
  try {
    const base = getAppUrl()
    if (!/^https?:\/\//i.test(base)) throw new Error('APP_URL не настроен')
    const link = `${base}/#/model/${encodeURIComponent(model.id)}`
    await sendEmail({
      to: user.email,
      subject: `JewelCast — клиент нажал «Всё готово» в «${modelName}»`,
      text: `Здравствуйте, ${user.name}!\n\nКлиент ${who} отметил, что правки в модели «${modelName}» не нужны. Ссылка закрыта и больше не открывается.\n\nОткрыть модель: ${link}`,
      html: buildEmailHtml({
        title: 'Клиент нажал «Всё готово»',
        paragraphs: [
          `Здравствуйте, ${user.name}!`,
          `Клиент ${who} отметил, что правки в модели «${modelName}» не нужны. Ссылка закрыта и больше не открывается.`,
          'Для новых правок создайте новую ссылку в кабинете.',
        ],
        link,
        linkLabel: 'Открыть модель',
      }),
    })
    logNotify({ userId: user.id, modelId: model.id, channel: 'email', event: 'no-edits', status: 'sent' })
  } catch (error) {
    logNotify({ userId: user?.id, modelId: model?.id, channel: 'email', event: 'no-edits', status: 'failed', detail: error.message })
    console.error('Не удалось отправить письмо «Всё готово»:', error.message)
  }
}

async function sendLinkExpiryEmail(user, model, notice) {
  const modelName = String(model?.name || 'Модель').slice(0, 120)
  const expiring = notice?.kind !== 'expired'
  const event = expiring ? 'link.expiring' : 'link.expired'
  try {
    const base = getAppUrl()
    if (!/^https?:\/\//i.test(base)) throw new Error('APP_URL не настроен')
    const link = `${base}/#/model/${encodeURIComponent(model.id)}`
    const expiresAt = new Date(model.shareExpiresAt)
    const expiresText = Number.isFinite(expiresAt.getTime())
      ? `${expiresAt.toISOString().slice(0, 16).replace('T', ' ')} UTC`
      : String(model.shareExpiresAt || '')
    const hoursLeft = Math.max(1, Math.ceil(Number(notice?.hoursLeft) || 1))
    const subject = expiring
      ? `JewelCast — ссылка на «${modelName}» скоро истекает`
      : `JewelCast — срок ссылки на «${modelName}» истёк`
    const intro = expiring
      ? `Ссылка для клиента на модель «${modelName}» действует ещё примерно ${hoursLeft} ч. (до ${expiresText}). После этого клиент не сможет открыть модель по этой ссылке.`
      : `Срок действия ссылки для клиента на модель «${modelName}» истёк (${expiresText}). Клиенты больше не могут открыть модель по этой ссылке.`
    const advice = 'Если клиенту ещё нужны просмотр или правки, создайте новую ссылку в кабинете. Отключить такие письма можно в профиле.'
    await sendEmail({
      to: user.email,
      subject,
      text: `Здравствуйте, ${user.name}!\n\n${intro}\n\n${advice}\n\nОткрыть модель: ${link}`,
      html: buildEmailHtml({
        title: expiring ? 'Ссылка скоро истекает' : 'Срок ссылки истёк',
        paragraphs: [`Здравствуйте, ${user.name}!`, intro, advice],
        link,
        linkLabel: 'Открыть модель',
      }),
    })
    logNotify({ userId: user.id, modelId: model.id, channel: 'email', event, status: 'sent' })
    return true
  } catch (error) {
    logNotify({ userId: user?.id, modelId: model?.id, channel: 'email', event, status: 'failed', detail: error.message })
    console.error('Не удалось отправить письмо об истечении ссылки:', error.message)
    return false
  }
}

async function processLinkExpiryNotices({ now = Date.now() } = {}) {
  const notices = collectLinkExpiryNotices(db.models, {
    now,
    reminderHours: LINK_EXPIRY_REMINDER_HOURS,
  })
  if (notices.length === 0) return { checked: 0, sent: 0 }
  let sent = 0
  let changed = false
  for (const notice of notices) {
    const model = notice.model
    const owner = db.users.find((item) => item.id === model.ownerId)
    if (!owner || owner.blocked) continue
    const prefs = normalizeNotifyPrefs(owner.notifyPrefs)
    const delivered = []
    try {
      const channels = await notifyLinkExpiry({
        model,
        owner,
        kind: notice.kind,
        hoursLeft: notice.hoursLeft,
        hoursAgo: notice.hoursAgo,
      })
      delivered.push(...channels)
    } catch (error) {
      console.error('Уведомление об истечении ссылки не отправлено:', error.message)
    }
    if (prefs.email.linkExpiry !== false && owner.emailVerified && owner.email && canDeliverEmail()) {
      const emailed = await sendLinkExpiryEmail(owner, model, notice)
      if (emailed) delivered.push('email')
    }
    if (delivered.length > 0) {
      markLinkExpiryNotified(model, notice)
      changed = true
      sent += 1
    }
  }
  if (changed) save()
  return { checked: notices.length, sent }
}

async function sendEmailChangeCodeEmail({ email, name, code }) {
  const minutes = Math.max(1, Math.round(TWO_FACTOR_SETUP_TTL_MS / 60000))
  const text = `Здравствуйте, ${name}!\n\nВы меняете email аккаунта JewelCast на ${email}.\n\nКод подтверждения: ${code}\nКод: ${code}\n\nКод действует ${minutes} мин. Если это были не вы, смените пароль и проигнорируйте письмо.`
  await sendEmail({
    to: email,
    subject: 'JewelCast — подтверждение нового email',
    text,
    html: buildEmailHtml({
      title: 'Подтвердите новый email',
      paragraphs: [
        `Здравствуйте, ${name}!`,
        `Вы меняете email аккаунта JewelCast на ${email}.`,
        `Код подтверждения: ${code}`,
        `Код действует ${minutes} мин. Если это были не вы, смените пароль и проигнорируйте письмо.`,
      ],
    }),
  })
}

/* -------------------------------- auth --------------------------------- */

app.get('/api/captcha', (req, res) => {
  if (!checkRateLimit(`captcha-issue:${req.ip}`, 120, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'rate_limited', message: 'Слишком много запросов проверочного кода. Попробуйте позже.' })
  }
  const now = Date.now()
  pruneCaptchaChallenges(now)
  const salt = crypto.randomBytes(16).toString('hex')
  const challenge = createCaptcha()
  captchaChallenges.set(challenge.id, {
    answerHash: hashCaptchaAnswer(challenge.answer, salt),
    salt,
    expiresAt: challenge.expiresAt,
  })
  res.setHeader('Cache-Control', 'no-store')
  res.json({
    id: challenge.id,
    image: challenge.image,
    expiresIn: Math.max(1, Math.floor((challenge.expiresAt - now) / 1000)),
  })
})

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
  if (!(await requireCaptcha(req, res))) return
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
    portfolioWorks: [],
    portfolioCoverWorkId: null,
    notifyPrefs: normalizeNotifyPrefs(),
    securityLog: [],
    salt,
    passwordHash: hash,
    emailVerified: false,
    notifyEmail: true,
    verifyTokenHash: verify.hash,
    verifyTokenExpiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
    createdAt: new Date().toISOString(),
  }
  db.users.push(user)
  const token = createSession(user.id, { req })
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
    portfolioWorks: [],
    portfolioCoverWorkId: null,
    notifyPrefs: normalizeNotifyPrefs(),
    securityLog: [],
    salt: pending.salt,
    passwordHash: pending.passwordHash,
    emailVerified: true,
    notifyEmail: true,
    twoFactorMethod: 'email',
    twoFactorEnabledAt: new Date().toISOString(),
    createdAt: new Date().toISOString(),
  }
  db.users.push(user)
  recordSecurityEvent(user, 'email_verified', 'registration')
  const token = createSession(user.id, { twoFactor: true, req })
  setSessionCookie(res, token)
  save()
  res.json({ user: publicUser(user) })
})

app.post('/api/auth/register/resend', async (req, res) => {
  if (!checkRateLimit(`register-resend-ip:${req.ip}`, 40, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'rate_limited', message: 'Слишком много попыток. Попробуйте позже.' })
  }
  const rawToken = String(req.body?.pendingToken || '').trim()
  const key = /^[a-f0-9]{64}$/.test(rawToken) ? hashToken(rawToken) : ''
  const pending = key ? pendingRegistrations.get(key) : null
  if (!pending || pending.expiresAt <= Date.now()) {
    if (key && pending) pendingRegistrations.delete(key)
    return res.status(401).json({ error: 'challenge_expired', message: 'Код истёк — зарегистрируйтесь заново' })
  }
  if (!checkRateLimit(`register-resend:${key}`, 5, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'rate_limited', message: 'Слишком часто запрашиваете код. Попробуйте позже.' })
  }
  const code = generateEmailOtp()
  try {
    await sendRegistrationCodeEmail({ email: pending.email, name: pending.name, code })
  } catch (error) {
    console.error('Не удалось отправить повторный код регистрации:', error.message)
    return res.status(503).json({ error: 'email_send_failed', message: 'Не удалось отправить код на email. Попробуйте позже.' })
  }
  pending.codeHash = hashToken(`register-2fa:${rawToken}:${code}`)
  pending.expiresAt = Date.now() + PENDING_REGISTRATION_TTL_MS
  res.json({ ok: true, expiresIn: Math.floor(PENDING_REGISTRATION_TTL_MS / 1000) })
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
  if (!(await requireCaptcha(req, res))) return
  if (!password || password.length > 200) {
    return res.status(401).json({ error: 'bad_credentials', message: 'Неверный email или пароль' })
  }
  const user = db.users.find((u) => u.email === email)
  if (!(await verifyLoginPassword(password, user))) {
    return res.status(401).json({ error: 'bad_credentials', message: 'Неверный email или пароль' })
  }
  if (user.blocked) {
    return res.status(403).json({ error: 'account_blocked', message: 'Аккаунт заблокирован администратором', reason: user.blockedReason || '' })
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
  const token = createSession(user.id, { req })
  setSessionCookie(res, token)
  recordSecurityEvent(user, 'login', 'password')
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
    return res.status(403).json({ error: 'account_blocked', message: 'Аккаунт заблокирован администратором', reason: user.blockedReason || '' })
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
    recordSecurityEvent(user, 'recovery_code', 'login')
  } else if (result.kind === 'totp' && Number.isFinite(result.step)) {
    user.twoFactorLastUsedStep = result.step
  }
  recordSecurityEvent(user, 'login_2fa', result.kind === 'recovery' ? 'recovery' : (result.kind === 'email' ? 'email' : 'totp'))
  const token = createSession(user.id, { twoFactor: true, req })
  setSessionCookie(res, token)
  save()
  res.json({
    user: publicUser(user),
    recoveryCodeUsed: result.kind === 'recovery',
    recoveryCodesLeft: Array.isArray(user.twoFactorRecoveryHashes) ? user.twoFactorRecoveryHashes.length : 0,
  })
})

app.post('/api/auth/2fa/resend', async (req, res) => {
  if (!checkRateLimit(`twofactor-resend-ip:${req.ip}`, 40, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'rate_limited', message: 'Слишком много попыток. Попробуйте позже.' })
  }
  const rawToken = String(req.body?.challengeToken || '').trim()
  const key = /^[a-f0-9]{64}$/.test(rawToken) ? hashToken(rawToken) : ''
  const challenge = key ? twoFactorChallenges.get(key) : null
  if (!challenge || challenge.expiresAt <= Date.now()) {
    if (key && challenge) twoFactorChallenges.delete(key)
    return res.status(401).json({ error: 'challenge_expired', message: 'Сессия входа истекла. Войдите заново.' })
  }
  if (challenge.method !== 'email') {
    return res.status(400).json({ error: 'resend_unavailable', message: 'Повторная отправка кода доступна только для входа по коду на email' })
  }
  const user = db.users.find((item) => item.id === challenge.userId)
  if (!user || !twoFactorEnabled(user) || twoFactorMethod(user) !== 'email') {
    twoFactorChallenges.delete(key)
    return res.status(401).json({ error: 'challenge_expired', message: 'Сессия входа истекла. Войдите заново.' })
  }
  if (user.blocked) {
    twoFactorChallenges.delete(key)
    return res.status(403).json({ error: 'account_blocked', message: 'Аккаунт заблокирован администратором', reason: user.blockedReason || '' })
  }
  if (!checkRateLimit(`twofactor-resend:${key}`, 5, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'rate_limited', message: 'Слишком часто запрашиваете код. Попробуйте позже.' })
  }
  const emailCode = generateEmailOtp()
  const previousHash = challenge.emailCodeHash
  const previousExpiresAt = challenge.expiresAt
  challenge.emailCodeHash = hashToken(`email-2fa:${rawToken}:${emailCode}`)
  challenge.expiresAt = Date.now() + TWO_FACTOR_CHALLENGE_TTL_MS
  try {
    await sendTwoFactorCodeEmail(user, emailCode, 'login')
  } catch (error) {
    challenge.emailCodeHash = previousHash
    challenge.expiresAt = previousExpiresAt
    console.error('Не удалось повторно отправить код 2FA на email:', error.message)
    return res.status(503).json({ error: 'email_send_failed', message: 'Не удалось отправить код на email. Попробуйте позже.' })
  }
  res.json({ ok: true, expiresIn: Math.floor(TWO_FACTOR_CHALLENGE_TTL_MS / 1000) })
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
  if (!(await requireCaptcha(req, res))) return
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
    return res.status(403).json({ error: 'account_blocked', message: 'Аккаунт заблокирован администратором', reason: user.blockedReason || '' })
  }
  const { salt, hash } = await hashPassword(password)
  // Токен мог быть использован параллельным запросом, пока считался хеш
  const still = findUserByEmailToken('resetTokenHash', 'resetTokenExpiresAt', rawToken)
  if (!still || still.id !== user.id) {
    return res.status(400).json({ error: 'bad_token', message: 'Ссылка устарела или недействительна. Запросите новую.' })
  }
  if (user.blocked) {
    return res.status(403).json({ error: 'account_blocked', message: 'Аккаунт заблокирован администратором', reason: user.blockedReason || '' })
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
  recordSecurityEvent(user, 'password_reset', 'email token')
  // Если включена 2FA, сброс пароля не должен создавать сессию в обход второго фактора:
  // пользователь войдёт заново с новым паролем и подтверждением 2FA.
  if (twoFactorEnabled(user)) {
    save()
    res.json({ ok: true, requiresLogin: true })
    return
  }
  const token = createSession(user.id, { req })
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
    return res.status(403).json({ error: 'account_blocked', message: 'Аккаунт заблокирован администратором', reason: user.blockedReason || '' })
  }
  user.emailVerified = true
  delete user.verifyTokenHash
  delete user.verifyTokenExpiresAt
  recordSecurityEvent(user, 'email_verified', 'email token')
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

app.post('/api/me/tour-seen', requireUser, (req, res) => {
  if (!req.user.tourSeenAt) {
    req.user.tourSeenAt = new Date().toISOString()
    save()
  }
  res.json({ ok: true, tourSeen: true })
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
  let nextNotifyPrefs = normalizeNotifyPrefs(req.user.notifyPrefs)
  let nextNotifyEmail = req.user.notifyEmail !== false
  if (Object.prototype.hasOwnProperty.call(body, 'notifyPrefs')) {
    const parsed = parseNotifyPrefsPatch(body.notifyPrefs, req.user.notifyPrefs)
    if (parsed.error) return res.status(400).json({ error: parsed.error, message: parsed.message })
    nextNotifyPrefs = parsed.prefs
    if (typeof parsed.explicitEmailComments === 'boolean') {
      nextNotifyEmail = parsed.explicitEmailComments
    }
  }
  if (typeof body.notifyEmail === 'boolean') {
    nextNotifyEmail = body.notifyEmail
    nextNotifyPrefs.email.comments = body.notifyEmail
  }
  let nextPortfolioCoverWorkId = portfolioCoverWorkIdFor(req.user)
  if (Object.prototype.hasOwnProperty.call(body, 'portfolioCoverWorkId')) {
    const rawCover = body.portfolioCoverWorkId
    if (rawCover === null || rawCover === '') {
      nextPortfolioCoverWorkId = null
    } else if (typeof rawCover === 'string'
      && (Array.isArray(req.user.portfolioWorks) ? req.user.portfolioWorks : []).some((work) => work?.id === rawCover)) {
      nextPortfolioCoverWorkId = rawCover
    } else {
      return res.status(400).json({ error: 'bad_cover', message: 'Укажите существующую работу портфолио' })
    }
  }
  req.user.name = nextName
  req.user.avatar = nextAvatar
  req.user.portfolio = nextPortfolio
  req.user.portfolioLink = nextPortfolioLink
  req.user.portfolioLinks = nextPortfolioLinks
  req.user.notifyEmail = nextNotifyEmail
  req.user.notifyPrefs = nextNotifyPrefs
  req.user.portfolioCoverWorkId = nextPortfolioCoverWorkId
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
  const token = createSession(req.user.id, { twoFactor: keepTwoFactor, req })
  setSessionCookie(res, token)
  recordSecurityEvent(req.user, 'password_change', 'sessions rotated')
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
  rotateUserSession(res, req.user.id, { twoFactor: true, req })
  recordSecurityEvent(req.user, '2fa_enabled', 'totp')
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
  rotateUserSession(res, req.user.id, { twoFactor: true, req })
  recordSecurityEvent(req.user, '2fa_enabled', 'email')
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
  rotateUserSession(res, req.user.id, { req })
  recordSecurityEvent(req.user, '2fa_disabled', method || '2fa')
  save()
  res.json({ ok: true, user: publicUser(req.user) })
})

app.post('/api/me/2fa/recovery-codes/regenerate', requireUser, async (req, res) => {
  if (!checkRateLimit(`2fa-recovery-regenerate:${req.user.id}`, 5, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'rate_limited', message: 'Слишком много попыток. Попробуйте позже.' })
  }
  const password = String(req.body?.password || '')
  if (!password || password.length > 200 || !(await checkPassword(password, req.user))) {
    return res.status(400).json({ error: 'bad_password', message: 'Неверный пароль' })
  }
  if (!twoFactorEnabled(req.user)) {
    return res.status(400).json({ error: 'not_enabled', message: 'Двухфакторная аутентификация не включена' })
  }
  const method = twoFactorMethod(req.user)
  if (method === 'email') {
    const pendingHash = req.user.twoFactorEmailDisableHash
    const pendingExpires = new Date(req.user.twoFactorEmailDisableExpiresAt || 0).getTime()
    if (!pendingHash || !Number.isFinite(pendingExpires) || pendingExpires <= Date.now()) {
      return res.status(400).json({ error: 'email_disable_code_required', message: 'Запросите код подтверждения на email' })
    }
    const cleanCode = String(req.body?.code || '').replace(/\s+/g, '')
    if (!cleanCode) {
      return res.status(400).json({ error: 'email_disable_code_required', message: 'Введите код подтверждения из письма' })
    }
    if (!/^\d{6}$/.test(cleanCode)
      || !safeSecretEqual(pendingHash, hashToken(`email-2fa-disable:${req.user.id}:${cleanCode}`))) {
      return res.status(400).json({ error: 'bad_two_factor_code', message: 'Неверный код из письма' })
    }
    delete req.user.twoFactorEmailDisableHash
    delete req.user.twoFactorEmailDisableExpiresAt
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
    } else if (result.kind === 'recovery' && result.recoveryHash) {
      req.user.twoFactorRecoveryHashes = (req.user.twoFactorRecoveryHashes || []).filter((hash) => hash !== result.recoveryHash)
      recordSecurityEvent(req.user, 'recovery_code', 'recovery codes regenerate')
    }
  }
  const recoveryCodes = generateRecoveryCodes(10)
  req.user.twoFactorRecoveryHashes = hashRecoveryCodes(recoveryCodes)
  recordSecurityEvent(req.user, 'recovery_regenerated', '10 codes')
  save()
  res.json({ ok: true, recoveryCodes })
})

app.get('/api/me/sessions', requireUser, (req, res) => {
  const now = Date.now()
  const sessions = []
  for (const [key, session] of Object.entries(db.sessions || {})) {
    if (session?.userId !== req.user.id) continue
    const expiresAt = sessionExpiresAt(session, req.user)
    if (expiresAt && expiresAt <= now) continue
    const current = key === req.session?.token
    sessions.push({
      id: key.slice(0, 12),
      createdAt: session.createdAt || null,
      lastSeenAt: session.lastSeenAt || session.createdAt || null,
      ip: session.ip || null,
      userAgent: session.userAgent || '',
      device: classifyDevice(session.userAgent),
      current,
      twoFactor: Boolean(session.twoFactorAt),
      admin: Boolean(session.adminSession),
    })
  }
  sessions.sort((a, b) => (
    Number(b.current) - Number(a.current)
    || (new Date(b.lastSeenAt || 0).getTime() || 0) - (new Date(a.lastSeenAt || 0).getTime() || 0)
  ))
  res.json({ sessions })
})

app.delete('/api/me/sessions/:id', requireUser, (req, res) => {
  const id = String(req.params.id || '')
  if (!/^[a-f0-9]{12}$/.test(id)) {
    return res.status(404).json({ error: 'not_found', message: 'Сессия не найдена' })
  }
  const entry = Object.entries(db.sessions || {}).find(([key, session]) => (
    session?.userId === req.user.id && key.slice(0, 12) === id
  ))
  if (!entry) return res.status(404).json({ error: 'not_found', message: 'Сессия не найдена' })
  const [key] = entry
  if (key === req.session?.token) {
    return res.status(400).json({ error: 'cannot_revoke_current', message: 'Нельзя завершить текущую сессию' })
  }
  delete db.sessions[key]
  closeUserAuthStreams(req.user.id, key)
  recordSecurityEvent(req.user, 'sessions_revoked', 'one session')
  save()
  res.json({ ok: true })
})

app.post('/api/me/sessions/revoke-others', requireUser, (req, res) => {
  const currentKey = req.session?.token || ''
  let revoked = 0
  for (const [key, session] of Object.entries(db.sessions || {})) {
    if (session?.userId !== req.user.id || key === currentKey) continue
    delete db.sessions[key]
    closeUserAuthStreams(req.user.id, key)
    revoked += 1
  }
  recordSecurityEvent(req.user, 'sessions_revoked', `other sessions: ${revoked}`)
  save()
  res.json({ ok: true, revoked })
})

app.get('/api/me/security', requireUser, (req, res) => {
  const rawLimit = Number(req.query.limit)
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(50, Math.floor(rawLimit)) : 50
  const entries = Array.isArray(req.user.securityLog) ? req.user.securityLog.slice(-limit).reverse() : []
  res.json({ entries })
})

app.post('/api/me/email/change/setup', requireUser, async (req, res) => {
  if (isDemoUser(req.user)) {
    return res.status(403).json({ error: 'demo_readonly', message: 'Демо-аккаунт доступен только для просмотра' })
  }
  if (isOwnerUser(req.user)) {
    return res.status(403).json({ error: 'owner_protected', message: 'Email владельца сервиса нельзя изменить из профиля' })
  }
  if (!checkRateLimit(`email-change-setup:${req.user.id}`, 5, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'rate_limited', message: 'Слишком часто. Попробуйте позже.' })
  }
  const newEmail = normalizeEmail(req.body?.email).slice(0, 254)
  if (!isValidEmailAddress(newEmail)) {
    return res.status(400).json({ error: 'bad_email', message: 'Укажите корректный email' })
  }
  if (db.users.some((u) => u.email === newEmail)) {
    return res.status(409).json({ error: 'email_taken', message: 'Такой email уже зарегистрирован' })
  }
  const password = String(req.body?.password || '')
  if (!password || password.length > 200 || !(await checkPassword(password, req.user))) {
    return res.status(400).json({ error: 'bad_password', message: 'Неверный пароль' })
  }
  if (!canDeliverEmail()) {
    return res.status(503).json({ error: 'email_not_configured', message: 'Отправка писем пока не настроена на сервере' })
  }
  const code = generateEmailOtp()
  const expiresAt = new Date(Date.now() + TWO_FACTOR_SETUP_TTL_MS).toISOString()
  req.user.emailChangePendingEmail = newEmail
  req.user.emailChangePendingHash = hashToken(`email-change:${req.user.id}:${newEmail}:${code}`)
  req.user.emailChangePendingExpiresAt = expiresAt
  save()
  try {
    await sendEmailChangeCodeEmail({ email: newEmail, name: req.user.name, code })
  } catch (error) {
    delete req.user.emailChangePendingEmail
    delete req.user.emailChangePendingHash
    delete req.user.emailChangePendingExpiresAt
    save()
    console.error('Не удалось отправить код смены email:', error.message)
    return res.status(502).json({ error: 'email_send_failed', message: 'Не удалось отправить код на новый email. Попробуйте позже.' })
  }
  res.json({ ok: true, email: newEmail, expiresIn: Math.floor(TWO_FACTOR_SETUP_TTL_MS / 1000) })
})

app.post('/api/me/email/change/confirm', requireUser, (req, res) => {
  if (!checkRateLimit(`email-change-confirm:${req.user.id}`, 10, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'rate_limited', message: 'Слишком часто. Попробуйте позже.' })
  }
  const pendingEmail = req.user.emailChangePendingEmail
  const pendingHash = req.user.emailChangePendingHash
  const pendingExpires = new Date(req.user.emailChangePendingExpiresAt || 0).getTime()
  if (!pendingEmail || !pendingHash || !Number.isFinite(pendingExpires) || pendingExpires <= Date.now()) {
    if (pendingEmail || pendingHash || req.user.emailChangePendingExpiresAt) {
      delete req.user.emailChangePendingEmail
      delete req.user.emailChangePendingHash
      delete req.user.emailChangePendingExpiresAt
      save()
    }
    return res.status(400).json({ error: 'email_change_required', message: 'Код подтверждения истёк — запросите новый' })
  }
  const code = String(req.body?.code || '').replace(/\s+/g, '')
  if (!/^\d{6}$/.test(code)) {
    return res.status(400).json({ error: 'bad_code', message: 'Введите код из письма' })
  }
  const expectedHash = hashToken(`email-change:${req.user.id}:${pendingEmail}:${code}`)
  if (!safeSecretEqual(pendingHash, expectedHash)) {
    return res.status(400).json({ error: 'bad_code', message: 'Неверный код из письма' })
  }
  if (db.users.some((u) => u.email === pendingEmail && u.id !== req.user.id)) {
    delete req.user.emailChangePendingEmail
    delete req.user.emailChangePendingHash
    delete req.user.emailChangePendingExpiresAt
    save()
    return res.status(409).json({ error: 'email_taken', message: 'Такой email уже зарегистрирован' })
  }
  const oldEmail = req.user.email
  req.user.email = pendingEmail
  req.user.emailVerified = true
  delete req.user.emailChangePendingEmail
  delete req.user.emailChangePendingHash
  delete req.user.emailChangePendingExpiresAt
  delete req.user.resetTokenHash
  delete req.user.resetTokenExpiresAt
  delete req.user.verifyTokenHash
  delete req.user.verifyTokenExpiresAt
  recordSecurityEvent(req.user, 'email_changed', `${oldEmail} -> ${pendingEmail}`)
  save()
  res.json({ ok: true, user: publicUser(req.user) })
})

app.get('/api/me/notify-log', requireUser, (req, res) => {
  const rawLimit = Number(req.query.limit)
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(200, Math.floor(rawLimit)) : 50
  const entries = (Array.isArray(db.notifyLog) ? db.notifyLog : [])
    .filter((entry) => entry?.userId === req.user.id)
    .slice(-limit)
    .reverse()
  res.json({ entries })
})

app.post('/api/me/notifications/test', requireUser, async (req, res) => {
  if (!checkRateLimit(`notify-test:${req.user.id}`, 5, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'rate_limited', message: 'Слишком часто. Попробуйте позже.' })
  }
  const prefs = normalizeNotifyPrefs(req.user.notifyPrefs)
  const channels = { telegram: false, email: false }
  const log = (channel, status, detail = '') => logNotify({
    userId: req.user.id,
    channel,
    event: 'test',
    status,
    detail,
  })
  let attempted = 0
  let failed = false
  if (isTelegramConfigured() && req.user.telegramChatId) {
    attempted += 1
    try {
      await sendTestTelegram(req.user)
      channels.telegram = true
      log('telegram', 'sent')
    } catch (error) {
      failed = true
      log('telegram', 'failed', error.message)
      console.error('Telegram test failed:', error.message)
    }
  }
  const emailPrefsEnabled = prefs.email.comments !== false
    || prefs.email.noEdits !== false
    || prefs.email.linkExpiry !== false
  if (canDeliverEmail() && req.user.email && emailPrefsEnabled) {
    attempted += 1
    try {
      await sendEmail({
        to: req.user.email,
        subject: 'JewelCast — проверка уведомлений',
        text: 'Здравствуйте! Это тестовое письмо JewelCast. Уведомления по email настроены и работают.',
        html: buildEmailHtml({
          title: 'Проверка уведомлений',
          paragraphs: ['Здравствуйте!', 'Это тестовое письмо JewelCast. Уведомления по email настроены и работают.'],
        }),
      })
      channels.email = true
      log('email', 'sent')
    } catch (error) {
      failed = true
      log('email', 'failed', error.message)
      console.error('Email test failed:', error.message)
    }
  }
  if (failed) {
    return res.status(502).json({ error: 'notification_failed', message: 'Не удалось отправить тестовое уведомление', channels })
  }
  if (attempted === 0) {
    return res.status(503).json({ error: 'notifications_unavailable', message: 'Нет доступных каналов: подключите Telegram или настройте email' })
  }
  res.json({ ok: true, channels, message: 'Тестовое уведомление отправлено' })
})

app.get('/api/me/storage', requireUser, (req, res) => {
  const usage = userStorageUsage(req.user.id)
  const pending = pendingUploadStats(req.user.id)
  res.json({
    usedBytes: usage.usedBytes,
    limitBytes: MAX_USER_STORAGE_BYTES,
    maxBytes: MAX_USER_STORAGE_BYTES,
    activeCount: usage.activeCount,
    maxModels: MAX_MODELS_PER_USER,
    breakdown: {
      ...usage.breakdown,
      pendingUploads: pending.bytes,
    },
  })
})

app.get('/api/me/analytics', requireUser, (req, res) => {
  if (!checkRateLimit(`me-analytics:${req.user.id}`, 120, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'rate_limited', message: 'Слишком много запросов. Попробуйте позже.' })
  }
  const models = db.models.filter((model) => model.ownerId === req.user.id && !model.deletedAt)
  const days = parseAnalyticsDays(req.query.days)
  const compare = parseAnalyticsCompare(req.query.compare)
  const base = buildAnalyticsForModels(models, days, compare)
  const topModels = models
    .map((model) => {
      const metrics = modelMetricsSnapshot(model)
      return {
        id: model.id,
        name: model.name,
        views: metrics.views,
        downloads: metrics.downloadsModel + metrics.downloadsCard,
        comments: metrics.comments,
      }
    })
    .sort((a, b) => (
      b.views - a.views
      || b.downloads - a.downloads
      || b.comments - a.comments
    ))
    .slice(0, 10)
  const payload = {
    days: base.days,
    range: base.range,
    lifetime: lifetimeAnalyticsFor(models),
    totals: base.totals,
    series: base.series,
    topModels,
  }
  if (compare) payload.previous = base.previous
  res.json(payload)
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
      ...publicModelVersionMeta(model),
      tags: modelTagsForOutput(model),
      metrics: modelMetricsSnapshot(model),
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
        aiProtection: model.shareAiProtection !== false,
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
    captcha: {
      required: CAPTCHA_REQUIRED,
      provider: CAPTCHA_PROVIDER,
      turnstileSiteKey: TURNSTILE_ENABLED ? TURNSTILE_CONFIG.siteKey : '',
    },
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
    const updateKey = req.body?.update_id != null
      ? `u:${req.body.update_id}`
      : (req.body?.callback_query?.id ? `c:${req.body.callback_query.id}` : '')
    if (updateKey) {
      const now = Date.now()
      if (telegramSeenUpdates.size > 2000) {
        for (const [key, at] of telegramSeenUpdates) {
          if (now - at > 10 * 60 * 1000) telegramSeenUpdates.delete(key)
        }
        while (telegramSeenUpdates.size > 5000) {
          const oldest = telegramSeenUpdates.keys().next().value
          if (oldest === undefined) break
          telegramSeenUpdates.delete(oldest)
        }
      }
      if (telegramSeenUpdates.has(updateKey)) {
        return res.json({ ok: true, duplicate: true })
      }
      await handleTelegramUpdate(req.body)
      telegramSeenUpdates.set(updateKey, now)
      return res.json({ ok: true })
    }
    await handleTelegramUpdate(req.body)
    res.json({ ok: true })
  } catch (error) {
    console.error('Telegram webhook handler failed:', error.message)
    res.status(500).json({ error: 'telegram_processing_failed' })
  }
})

/* ------------------------------- models -------------------------------- */

app.get('/api/models', requireUser, (req, res) => {
  if (req.query.trash === '1' || req.query.trash === 'true') {
    const retentionMs = DELETED_MODEL_RETENTION_DAYS * 24 * 60 * 60 * 1000
    const models = db.models
      .filter((m) => m.ownerId === req.user.id && m.deletedAt)
      .sort((a, b) => (new Date(b.deletedAt || 0).getTime() || 0) - (new Date(a.deletedAt || 0).getTime() || 0))
      .map((model) => {
        const deletedMs = new Date(model.deletedAt || 0).getTime()
        return {
          ...publicModel(model, req.user),
          deletedAt: model.deletedAt || null,
          restoreUntil: Number.isFinite(deletedMs) ? new Date(deletedMs + retentionMs).toISOString() : null,
        }
      })
    return res.json({ models })
  }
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
  const usage = userStorageUsage(req.user.id)
  res.json({
    models: models.map((m) => publicModel(m, req.user)),
    totals,
    usage: {
      activeCount: usage.activeCount,
      maxModels: MAX_MODELS_PER_USER,
      usedBytes: usage.usedBytes,
      maxBytes: MAX_USER_STORAGE_BYTES,
    },
  })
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
  const usedBytes = userStorageUsage(req.user.id).usedBytes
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
    return res.status(403).json({ error: 'account_blocked', message: 'Аккаунт недоступен', reason: accountOwner?.blockedReason || '' })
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

    const now = new Date().toISOString()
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
      versions: [],
      currentVersionId: crypto.randomUUID(),
      versionCreatedAt: now,
      versionLabel: 'Версия 1',
      versionNote: '',
      parts: savedParts,
      stones: null,
      stonesTable: [],
      thumbnail: sanitizeImageDataUrl(thumbnail, MAX_THUMBNAIL_LENGTH),
      tags: [],
      history: [],
      metrics: emptyModelMetrics(),
      metricsVersion: 1,
      shareToken: null,
      shareRevokedAt: null,
      shareExpiresAt: null,
      sharePasswordSalt: null,
      sharePasswordHash: null,
      sharePasswordValue: null,
      sharePasswordOneTime: false,
      sharePasswordRotatedAt: null,
      shareDownloadsDisabled: false,
      shareStrictMode: false,
      shareAiProtection: true,
      strictModeRequestedAt: null,
      portfolioOfferSeenAt: null,
      viewFrames: null,
      createdAt: now,
      updatedAt: now,
      comments: [],
      events: [],
      visitors: {},
      deletedFor: {},
      deletedAt: null,
    }
    appendModelHistory(model, {
      type: 'model-create',
      actorType: 'designer',
      actorName: historyActorName(req, model.ownerName),
      summary: 'Модель загружена',
      detail: model.versionNote || '',
      versionId: model.currentVersionId,
      versionLabel: model.versionLabel,
      legacyRef: `legacy:create:${model.currentVersionId}`,
      meta: { after: versionHistorySnapshot(model.stats, model.meshCheck) },
      at: now,
    })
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
      const blockedUser = db.users.find((u) => u.id === req.user?.id)
      res.status(blocked ? 403 : 500).json(blocked
        ? { error: 'account_blocked', message: 'Аккаунт недоступен', reason: blockedUser?.blockedReason || '' }
        : { error: 'server_error', message: 'Не удалось сохранить модель' })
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
      metrics: modelMetricsSnapshot(model),
      history: modelHistoryFor(model),
    },
  })
})

app.get('/api/models/:id/analytics', requireUser, (req, res) => {
  if (!checkRateLimit(`model-analytics:${req.user.id}`, 180, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'rate_limited', message: 'Слишком много запросов. Попробуйте позже.' })
  }
  const model = db.models.find((m) => m.id === req.params.id && m.ownerId === req.user.id && !m.deletedAt)
  if (!model) return res.status(404).json({ error: 'not_found', message: 'Модель не найдена' })
  const days = parseAnalyticsDays(req.query.days)
  const compare = parseAnalyticsCompare(req.query.compare)
  const base = buildAnalyticsForModels([model], days, compare)
  const payload = {
    days: base.days,
    range: base.range,
    lifetime: lifetimeAnalyticsFor([model]),
    totals: base.totals,
    series: base.series,
  }
  if (compare) payload.previous = base.previous
  res.json(payload)
})

app.patch('/api/models/:id', requireUser, (req, res) => {
  const model = db.models.find((m) => m.id === req.params.id && m.ownerId === req.user.id && !m.deletedAt)
  if (!model) return res.status(404).json({ error: 'not_found' })
  const body = req.body || {}
  materializeModelHistory(model)
  const beforeName = model.name || ''
  const beforeSmoothing = model.smoothing !== false
  const beforeTags = JSON.stringify(modelTagsForOutput(model))
  const beforeStonesTable = JSON.stringify(sanitizeStonesTable(model.stonesTable))
  const beforeParts = JSON.stringify((model.parts || []).map((part) => [part.id, part.name || '']))
  const hasStonesTable = Object.prototype.hasOwnProperty.call(body, 'stonesTable')
  let nextStonesTable = null
  if (hasStonesTable) {
    if (body.stonesTable !== null && !Array.isArray(body.stonesTable)) {
      return res.status(400).json({ error: 'bad_stones_table', message: 'Таблица камней должна быть списком строк' })
    }
    nextStonesTable = sanitizeStonesTable(body.stonesTable || [])
  }
  let nextTags = null
  if (Object.prototype.hasOwnProperty.call(body, 'tags')) {
    const parsedTags = parseTagsInput(body.tags)
    if (parsedTags.error) return res.status(400).json({ error: parsedTags.error, message: parsedTags.message })
    nextTags = parsedTags.tags
  }
  let nextParts = null
  if (Object.prototype.hasOwnProperty.call(body, 'parts')) {
    const parsedParts = parsePartsPatchInput(body.parts, model.parts || [])
    if (parsedParts.error) return res.status(400).json({ error: parsedParts.error, message: parsedParts.message })
    nextParts = parsedParts.ordered
  }
  const name = String(body.name || '').trim()
  if (name) model.name = name.slice(0, 160)
  if (typeof body.smoothing === 'boolean') model.smoothing = body.smoothing
  if (hasStonesTable) model.stonesTable = nextStonesTable
  if (nextTags) model.tags = nextTags
  if (nextParts) {
    model.parts = nextParts.map(({ part, name: partName }) => {
      part.name = partName
      return part
    })
  }
  const changedAt = new Date().toISOString()
  const actorName = historyActorName(req, model.ownerName)
  const historyEntries = []
  if (model.name !== beforeName) {
    historyEntries.push({
      type: 'rename',
      actorType: 'designer',
      actorName,
      summary: 'Модель переименована',
      detail: `«${cleanVersionText(beforeName, 160)}» → «${cleanVersionText(model.name, 160)}»`,
      at: changedAt,
    })
  }
  if ((model.smoothing !== false) !== beforeSmoothing) {
    historyEntries.push({
      type: 'smoothing',
      actorType: 'designer',
      actorName,
      summary: model.smoothing !== false ? 'Сглаживание при экспорте включено' : 'Сглаживание при экспорте выключено',
      at: changedAt,
    })
  }
  if (JSON.stringify(sanitizeStonesTable(model.stonesTable)) !== beforeStonesTable) {
    const rows = sanitizeStonesTable(model.stonesTable)
    historyEntries.push({
      type: 'stones-table',
      actorType: 'designer',
      actorName,
      summary: 'Таблица камней обновлена',
      detail: rows.length ? `Позиций: ${rows.length}` : 'Таблица очищена',
      meta: { rows: rows.length },
      at: changedAt,
    })
  }
  if (JSON.stringify(modelTagsForOutput(model)) !== beforeTags) {
    const nextTags = modelTagsForOutput(model)
    historyEntries.push({
      type: 'tags',
      actorType: 'designer',
      actorName,
      summary: nextTags.length ? 'Теги модели обновлены' : 'Теги модели удалены',
      detail: nextTags.map((tag) => `#${tag}`).join(' '),
      meta: { count: nextTags.length },
      at: changedAt,
    })
  }
  const nextPartsKey = JSON.stringify((model.parts || []).map((part) => [part.id, part.name || '']))
  if (nextPartsKey !== beforeParts) {
    const nextParts = model.parts || []
    historyEntries.push({
      type: 'parts',
      actorType: 'designer',
      actorName,
      summary: 'Детали модели изменены',
      detail: nextParts.map((part) => cleanVersionText(part.name, 80)).filter(Boolean).join(', ').slice(0, 300),
      meta: { count: nextParts.length },
      at: changedAt,
    })
  }
  for (const entry of historyEntries) appendModelHistory(model, entry)
  model.updatedAt = changedAt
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
  if (uploadLocks.has(req.user.id) || stonesLocks.has(model.id) || viewFramesLocks.has(model.id) || versionLocks.has(model.id)) {
    return res.status(409).json({ error: 'upload_in_progress', message: 'Дождитесь завершения загрузки перед удалением модели' })
  }
  materializeModelHistory(model)
  model.deletedAt = new Date().toISOString()
  model.shareRevokedAt = model.shareRevokedAt || model.deletedAt
  model.updatedAt = model.deletedAt
  appendModelHistory(model, {
    type: 'model-delete',
    actorType: 'designer',
    actorName: historyActorName(req, model.ownerName),
    summary: 'Модель перемещена в корзину',
    at: model.deletedAt,
  })
  // Файлы сохраняем на время корзины (DELETED_MODEL_RETENTION_DAYS), чтобы работало
  // восстановление; окончательно их удаляет purgeExpiredDeletedModels().
  save()
  broadcastModel(model, { kind: 'model-deleted' })
  closeModelStreams(model.id)
  closeStreamSet(ownerModelStreams, model.id)
  const restoreUntil = new Date(
    new Date(model.deletedAt).getTime() + DELETED_MODEL_RETENTION_DAYS * 24 * 60 * 60 * 1000,
  ).toISOString()
  res.json({ ok: true, deletedAt: model.deletedAt, restoreUntil })
})

app.post('/api/models/:id/restore', requireUser, (req, res) => {
  const model = db.models.find((m) => m.id === req.params.id && m.ownerId === req.user.id)
  if (!model) return res.status(404).json({ error: 'not_found', message: 'Модель не найдена' })
  if (!model.deletedAt) return res.status(400).json({ error: 'not_deleted', message: 'Модель не находится в корзине' })
  const deletedMs = new Date(model.deletedAt).getTime()
  const retentionMs = DELETED_MODEL_RETENTION_DAYS * 24 * 60 * 60 * 1000
  if (!Number.isFinite(deletedMs) || Date.now() - deletedMs > retentionMs) {
    return res.status(400).json({ error: 'restore_expired', message: 'Срок хранения удалённой модели истёк' })
  }
  const usage = userStorageUsage(req.user.id)
  if (usage.activeCount >= MAX_MODELS_PER_USER) {
    return res.status(409).json({ error: 'too_many_models', message: `Достигнут лимит моделей (макс. ${MAX_MODELS_PER_USER})` })
  }
  if (usage.usedBytes + modelStorageBytes(model) > MAX_USER_STORAGE_BYTES) {
    return res.status(409).json({ error: 'storage_quota', message: 'Недостаточно места в хранилище. Удалите старые модели.' })
  }
  materializeModelHistory(model)
  const restoredAt = new Date().toISOString()
  model.deletedAt = null
  model.updatedAt = restoredAt
  appendModelHistory(model, {
    type: 'model-restore',
    actorType: 'designer',
    actorName: historyActorName(req, model.ownerName),
    summary: 'Модель восстановлена из корзины',
    at: restoredAt,
  })
  save()
  broadcastModel(model, { kind: 'model-updated' })
  res.json({ ok: true, model: publicModel(model, req.user) })
})

app.post('/api/models/:id/duplicate', requireUser, async (req, res) => {
  if (DEMO_READONLY && isDemoUser(req.user)) {
    return res.status(403).json({ error: 'demo_readonly', message: 'Демо-аккаунт доступен только для просмотра.' })
  }
  const source = db.models.find((m) => m.id === req.params.id && m.ownerId === req.user.id && !m.deletedAt)
  if (!source) return res.status(404).json({ error: 'not_found', message: 'Модель не найдена' })
  if (uploadLocks.has(req.user.id)) {
    return res.status(409).json({ error: 'upload_in_progress', message: 'Дождитесь завершения текущей загрузки модели' })
  }
  uploadLocks.add(req.user.id)
  const copiedUploads = []
  let inserted = null
  try {
    const activeModels = db.models.filter((m) => m.ownerId === req.user.id && !m.deletedAt)
    if (activeModels.length >= MAX_MODELS_PER_USER) {
      return res.status(409).json({ error: 'too_many_models', message: `Достигнут лимит моделей (макс. ${MAX_MODELS_PER_USER})` })
    }
    const usage = userStorageUsage(req.user.id)
    const sourceCurrentBytes = (Number(source.size) || 0)
      + (source.parts || []).reduce((sum, part) => sum + (Number(part.size) || 0), 0)
      + (Number(source.stones?.size) || 0)
    if (usage.usedBytes + sourceCurrentBytes > MAX_USER_STORAGE_BYTES) {
      const limitMb = Math.round(MAX_USER_STORAGE_BYTES / (1024 * 1024))
      return res.status(413).json({
        error: 'storage_quota',
        message: `Недостаточно места в хранилище (лимит ${limitMb} МБ на аккаунт). Удалите старые модели.`,
      })
    }
    const newId = crypto.randomUUID()
    const copyFile = async (sourceName, targetName) => {
      const localFile = await ensureLocalFile(sourceName)
      if (!localFile) throw new Error('file_missing')
      const buffer = await fs.promises.readFile(localFile)
      await saveUploadFile(targetName, buffer)
      copiedUploads.push(targetName)
    }
    const mainStoredName = `${newId}.stl`
    await copyFile(source.storedName, mainStoredName)

    const parts = []
    for (const part of source.parts || []) {
      const newPartId = crypto.randomUUID()
      const partStoredName = `${newId}-part-${newPartId}.stl`
      await copyFile(part.storedName, partStoredName)
      parts.push({
        id: newPartId,
        name: String(part.name || '').trim().slice(0, 160) || part.fileName || `Деталь`,
        fileName: String(part.fileName || 'part.stl').slice(0, 200),
        storedName: partStoredName,
        size: Number(part.size) || 0,
        stats: sanitizeStats(part.stats),
        meshCheck: sanitizeMeshCheck(part.meshCheck),
      })
    }

    let stones = null
    if (source.stones?.storedName) {
      const stonesStoredName = `${newId}-stones-${crypto.randomUUID()}.stl`
      await copyFile(source.stones.storedName, stonesStoredName)
      stones = {
        storedName: stonesStoredName,
        fileName: String(source.stones.fileName || 'stones.stl').slice(0, 200),
        size: Number(source.stones.size) || 0,
        createdAt: new Date().toISOString(),
      }
    }

    const liveOwner = db.users.find((u) => u.id === req.user.id && !u.blocked)
    if (!liveOwner) {
      return res.status(403).json({ error: 'account_blocked', message: 'Аккаунт недоступен', reason: req.user.blockedReason || '' })
    }

    const now = new Date().toISOString()
    const copy = {
      id: newId,
      ownerId: liveOwner.id,
      ownerName: liveOwner.name,
      name: source.name,
      fileName: source.fileName,
      storedName: mainStoredName,
      size: Number(source.size) || 0,
      stats: sanitizeStats(source.stats),
      meshCheck: sanitizeMeshCheck(source.meshCheck),
      smoothing: source.smoothing !== false,
      versions: [],
      currentVersionId: crypto.randomUUID(),
      versionCreatedAt: now,
      versionLabel: 'Версия 1',
      versionNote: '',
      parts,
      stones,
      stonesTable: sanitizeStonesTable(source.stonesTable),
      thumbnail: safeThumbnail(source.thumbnail),
      tags: modelTagsForOutput(source),
      metrics: emptyModelMetrics(),
      metricsVersion: 1,
      shareToken: null,
      shareRevokedAt: null,
      shareFinishedAt: null,
      shareExpiresAt: null,
      sharePasswordSalt: null,
      sharePasswordHash: null,
      sharePasswordValue: null,
      sharePasswordOneTime: false,
      sharePasswordRotatedAt: null,
      shareDownloadsDisabled: false,
      shareStrictMode: false,
      shareAiProtection: true,
      strictModeRequestedAt: null,
      portfolioOfferSeenAt: null,
      viewFrames: null,
      createdAt: now,
      updatedAt: now,
      comments: [],
      events: [],
      visitors: {},
      deletedFor: {},
      deletedAt: null,
      history: [],
    }
    appendModelHistory(copy, {
      type: 'model-create',
      actorType: 'designer',
      actorName: cleanVersionText(liveOwner.name, 80) || 'Дизайнер',
      summary: 'Создана копия модели',
      detail: `Копия модели «${cleanVersionText(source.name, 160) || 'Модель'}»`,
      versionId: copy.currentVersionId,
      versionLabel: copy.versionLabel,
      legacyRef: `legacy:create:${copy.currentVersionId}`,
      meta: { after: versionHistorySnapshot(copy.stats, copy.meshCheck), copiedFrom: source.id },
      at: now,
    })
    db.models.push(copy)
    inserted = copy
    save()
    res.json({ ok: true, model: publicModel(copy, liveOwner) })
  } catch (error) {
    if (inserted) db.models = db.models.filter((item) => item !== inserted)
    await Promise.allSettled(copiedUploads.map((name) => deleteUploadFile(name)))
    if (error?.message === 'file_missing') {
      if (!res.headersSent) res.status(404).json({ error: 'file_missing', message: 'Файл модели недоступен для копирования' })
      return
    }
    console.error('Не удалось скопировать модель:', error.message)
    if (!res.headersSent) res.status(500).json({ error: 'server_error', message: 'Не удалось создать копию модели' })
  } finally {
    uploadLocks.delete(req.user.id)
  }
})

app.post('/api/models/:id/versions/presign', requireUser, async (req, res) => {
  if (DEMO_READONLY && isDemoUser(req.user)) {
    return res.status(403).json({ error: 'demo_readonly', message: 'В демо-режиме нельзя изменять модель.' })
  }
  const model = db.models.find((m) => m.id === req.params.id && m.ownerId === req.user.id && !m.deletedAt)
  if (!model) return res.status(404).json({ error: 'not_found', message: 'Модель не найдена' })
  if (!isS3Configured()) {
    return res.status(409).json({ error: 'direct_upload_unavailable', message: 'Прямая загрузка недоступна: S3/R2 не настроен' })
  }
  if (!checkRateLimit(`version-presign:${req.user.id}`, 120, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'rate_limited', message: 'Слишком много загрузок. Попробуйте позже.' })
  }
  const size = Number(req.body?.size)
  if (!Number.isInteger(size) || size <= 0) {
    return res.status(400).json({ error: 'bad_file', message: 'Некорректный размер файла' })
  }
  if (size > 150 * 1024 * 1024) {
    return res.status(413).json({ error: 'too_large', message: 'Файл слишком большой (макс. 150 МБ)' })
  }
  if (modelVersionSnapshots(model).length + 1 >= MAX_MODEL_VERSIONS) {
    return res.status(409).json({ error: 'too_many_versions', message: `Достигнут лимит версий модели (макс. ${MAX_MODEL_VERSIONS})` })
  }
  const { usedBytes } = userStorageUsage(req.user.id)
  if (usedBytes >= MAX_USER_STORAGE_BYTES) {
    return res.status(413).json({ error: 'storage_quota', message: 'Недостаточно места в хранилище. Удалите старые модели или версии.' })
  }
  const pending = pendingUploadStats(req.user.id)
  if (pending.count >= MAX_PENDING_UPLOADS || pending.bytes + size > MAX_PENDING_UPLOAD_BYTES) {
    return res.status(429).json({
      error: 'too_many_pending_uploads',
      message: 'Слишком много незавершённых загрузок. Дождитесь их окончания или попробуйте позже.',
    })
  }
  if (usedBytes + pending.bytes + size > MAX_USER_STORAGE_BYTES) {
    return res.status(413).json({ error: 'storage_quota', message: 'Недостаточно места в хранилище. Удалите старые модели или версии.' })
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
    console.error('Не удалось подготовить presigned URL для версии:', error.message)
    res.status(502).json({ error: 'storage_unavailable', message: 'Не удалось подготовить загрузку в хранилище' })
  }
})

app.post('/api/models/:id/versions', requireUser, versionUploadGate, jsonUpload, async (req, res) => {
  try {
    await createModelVersion(req, res)
  } finally {
    req.releaseVersionUpload?.()
  }
})

async function createModelVersion(req, res) {
  const model = req.versionModel
  if (!model) return res.status(404).json({ error: 'not_found', message: 'Модель не найдена' })
  if (DEMO_READONLY && isDemoUser(req.user)) {
    return res.status(403).json({ error: 'demo_readonly', message: 'В демо-режиме нельзя изменять модель.' })
  }
  const existingVersions = Array.isArray(model.versions) ? model.versions : []
  if (modelVersionSnapshots(model).length + 1 >= MAX_MODEL_VERSIONS) {
    return res.status(409).json({ error: 'too_many_versions', message: `Достигнут лимит версий модели (макс. ${MAX_MODEL_VERSIONS})` })
  }
  const { fileName, dataBase64, directKey, stats, meshCheck, smoothing, parts, label, note, thumbnail } = req.body || {}
  const cleanFileName = String(fileName || 'model.stl').replace(/[\\/:*?"<>|]/g, '_').slice(0, 200) || 'model.stl'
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
    for (let index = 0; index < partInputs.length; index += 1) {
      const part = partInputs[index] || {}
      const partKey = typeof part.storedKey === 'string' ? part.storedKey : ''
      if (!partKey) {
        return res.status(400).json({ error: 'bad_file', message: `Деталь ${index + 1}: не передан ключ загрузки` })
      }
      requestedKeys.push(partKey)
    }
    const seenKeys = new Set()
    for (let index = 0; index < requestedKeys.length; index += 1) {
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
  const decodedParts = []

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
  for (let index = 0; index < partInputs.length; index += 1) {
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
      if (totalSize > MAX_MODEL_VERSION_FILES_BYTES) {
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
    if (totalSize > MAX_MODEL_VERSION_FILES_BYTES) {
      return res.status(413).json({ error: 'too_large', message: 'Суммарный размер модели и деталей больше 200 МБ' })
    }
    decodedParts.push({ part, index, buffer: decodedPart.buffer, size: decodedPart.buffer.length })
  }
  const usedBytes = userStorageUsage(req.user.id).usedBytes
  if (usedBytes + totalSize > MAX_USER_STORAGE_BYTES) {
    await cleanupDirectUploads()
    const limitMb = Math.round(MAX_USER_STORAGE_BYTES / (1024 * 1024))
    return res.status(413).json({
      error: 'storage_quota',
      message: `Недостаточно места в хранилище (лимит ${limitMb} МБ на аккаунт). Удалите старые модели или версии.`,
    })
  }

  const accountOwner = db.users.find((u) => u.id === req.user.id)
  if (!accountOwner || accountOwner.blocked) {
    await cleanupDirectUploads()
    return res.status(403).json({ error: 'account_blocked', message: 'Аккаунт недоступен', reason: accountOwner?.blockedReason || '' })
  }

  materializeModelHistory(model)
  const beforeVersionHistory = versionHistorySnapshot(model.stats, model.meshCheck)
  const versionId = crypto.randomUUID()
  const snapshotId = model.currentVersionId || crypto.randomUUID()
  const now = new Date().toISOString()
  const cleanLabel = cleanVersionText(label, 80) || `Версия ${existingVersions.length + 2}`
  const cleanNote = cleanVersionText(note, 400)
  const snapshotViewFrames = model.viewFrames && Array.isArray(model.viewFrames.files) && model.viewFrames.files.length
    ? {
        width: model.viewFrames.width,
        height: model.viewFrames.height,
        updatedAt: model.viewFrames.updatedAt || null,
        ...(model.viewFrames.projectionCounts ? { projectionCounts: { ...model.viewFrames.projectionCounts } } : {}),
        ...(model.viewFrames.orbit ? { orbit: { ...model.viewFrames.orbit } } : {}),
        aiProtection: model.viewFrames.aiProtection !== false,
        files: model.viewFrames.files
          .filter((item) => item?.storedName)
          .map((item) => ({
            storedName: item.storedName,
            size: Number(item.size) || 0,
            mime: item.mime || 'image/webp',
          })),
      }
    : null
  const snapshot = {
    id: snapshotId,
    label: currentVersionLabelOf(model),
    note: cleanVersionText(model.versionNote, 400),
    createdAt: currentVersionCreatedAtOf(model),
    savedAt: now,
    fileName: model.fileName,
    storedName: model.storedName,
    size: Number(model.size) || 0,
    stats: cloneJsonValue(model.stats),
    meshCheck: cloneJsonValue(model.meshCheck),
    smoothing: model.smoothing !== false,
    parts: (model.parts || []).map((part) => ({
      id: part.id,
      name: part.name,
      fileName: part.fileName,
      storedName: part.storedName,
      size: Number(part.size) || 0,
      stats: cloneJsonValue(part.stats),
      meshCheck: cloneJsonValue(part.meshCheck),
    })),
    stones: model.stones?.storedName
      ? {
          storedName: model.stones.storedName,
          fileName: model.stones.fileName,
          size: Number(model.stones.size) || 0,
          createdAt: model.stones.createdAt || null,
        }
      : null,
    stonesTable: sanitizeStonesTable(model.stonesTable),
    viewFrames: snapshotViewFrames,
  }

  const savedNewFiles = []
  const previous = {
    versions: model.versions,
    currentVersionId: model.currentVersionId,
    versionLabel: model.versionLabel,
    versionNote: model.versionNote,
    versionCreatedAt: model.versionCreatedAt,
    fileName: model.fileName,
    storedName: model.storedName,
    size: model.size,
    stats: model.stats,
    meshCheck: model.meshCheck,
    smoothing: model.smoothing,
    parts: model.parts,
    viewFrames: model.viewFrames,
    thumbnail: model.thumbnail,
    updatedAt: model.updatedAt,
    history: model.history,
  }
  let committed = false
  try {
    if (!directMode) {
      storedName = `${model.id}-v-${versionId}.stl`
      await saveUploadFile(storedName, buffer)
      savedNewFiles.push(storedName)
    }

    const newParts = []
    for (const item of decodedParts) {
      const { part, index } = item
      const partId = crypto.randomUUID()
      let partStoredName
      if (directMode) {
        partStoredName = item.storedKey
      } else {
        partStoredName = `${model.id}-v-${versionId}-part-${partId}.stl`
        await saveUploadFile(partStoredName, item.buffer)
        savedNewFiles.push(partStoredName)
      }
      const partFileName = String(part.fileName || `part-${index + 1}.stl`).replace(/[\\/:*?"<>|]/g, '_').slice(0, 200)
      const partName = String(part.name || partFileName.replace(/\.stl$/i, '') || `Деталь ${index + 1}`).trim().slice(0, 160)
      newParts.push({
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

    model.versions = [...existingVersions, snapshot]
    model.currentVersionId = versionId
    model.versionLabel = cleanLabel
    model.versionNote = cleanNote
    model.versionCreatedAt = now
    model.fileName = cleanFileName
    model.storedName = storedName
    model.size = mainSize
    model.stats = sanitizeStats(stats)
    model.meshCheck = sanitizeMeshCheck(meshCheck)
    if (typeof smoothing === 'boolean') model.smoothing = smoothing
    model.parts = newParts
    model.viewFrames = null
    if (typeof thumbnail === 'string' && thumbnail) {
      const nextThumbnail = sanitizeImageDataUrl(thumbnail, MAX_THUMBNAIL_LENGTH)
      if (nextThumbnail) model.thumbnail = nextThumbnail
    }
    model.updatedAt = now
    appendModelHistory(model, {
      type: 'version-upload',
      actorType: 'designer',
      actorName: historyActorName(req, model.ownerName),
      summary: `Загружена версия «${cleanLabel}»`,
      detail: cleanNote,
      versionId,
      versionLabel: cleanLabel,
      legacyRef: `legacy:version:${versionId}`,
      meta: {
        before: beforeVersionHistory,
        after: versionHistorySnapshot(model.stats, model.meshCheck),
      },
      at: now,
    })
    for (const key of ownedDirectKeys) forgetPendingUpload(key)
    save()
    committed = true
    try {
      await flushRemoteSave()
    } catch (error) {
      console.error('Не удалось сохранить версию модели в Postgres (будет повтор):', error.message)
    }
    broadcastModel(model, { kind: 'model-updated' })
    res.json({
      ok: true,
      model: { ...publicModel(model, req.user), history: modelHistoryFor(model) },
    })
  } catch (error) {
    if (!committed) {
      Object.assign(model, previous)
      if (previous.versions === undefined) delete model.versions
      if (previous.history === undefined) delete model.history
      await Promise.allSettled(savedNewFiles.map((name) => deleteUploadFile(name)))
      await cleanupDirectUploads()
    }
    console.error('Не удалось сохранить версию модели:', error.message)
    if (!res.headersSent) {
      const blocked = error.message === 'account_unavailable'
      const blockedUser = db.users.find((u) => u.id === req.user?.id)
      res.status(blocked ? 403 : 500).json(blocked
        ? { error: 'account_blocked', message: 'Аккаунт недоступен', reason: blockedUser?.blockedReason || '' }
        : { error: 'server_error', message: 'Не удалось сохранить версию модели' })
    }
  }
}

app.delete('/api/models/:id/versions/:versionId', requireUser, async (req, res) => {
  if (DEMO_READONLY && isDemoUser(req.user)) {
    return res.status(403).json({ error: 'demo_readonly', message: 'В демо-режиме нельзя изменять модель.' })
  }
  const model = db.models.find((m) => m.id === req.params.id && m.ownerId === req.user.id && !m.deletedAt)
  if (!model) return res.status(404).json({ error: 'not_found', message: 'Модель не найдена' })
  const versionId = String(req.params.versionId || '')
  if (versionId === currentVersionIdOf(model)) {
    return res.status(400).json({ error: 'cannot_delete_current', message: 'Нельзя удалить текущую версию модели' })
  }
  const snapshots = Array.isArray(model.versions) ? model.versions : []
  const snapshotIndex = snapshots.findIndex((item) => item?.id === versionId)
  if (snapshotIndex < 0) return res.status(404).json({ error: 'version_not_found', message: 'Версия не найдена' })
  if (uploadLocks.has(req.user.id) || versionLocks.has(model.id) || viewFramesLocks.has(model.id) || stonesLocks.has(model.id)) {
    return res.status(409).json({ error: 'upload_in_progress', message: 'Дождитесь завершения операции с моделью' })
  }
  versionLocks.add(model.id)
  try {
    materializeModelHistory(model)
    const [removed] = model.versions.splice(snapshotIndex, 1)
    const removedAt = new Date().toISOString()
    const removedData = snapshotVersionData(removed)
    model.updatedAt = removedAt
    appendModelHistory(model, {
      type: 'version-delete',
      actorType: 'designer',
      actorName: historyActorName(req, model.ownerName),
      summary: `Удалена версия «${cleanVersionText(removed?.label, 80) || 'Версия'}»`,
      detail: cleanVersionText(removed?.note, 400),
      versionId: removed?.id || versionId,
      versionLabel: cleanVersionText(removed?.label, 80),
      meta: { before: versionHistorySnapshot(removedData?.stats, removedData?.meshCheck) },
      at: removedAt,
    })
    save()
    const candidates = versionDataStoredFiles(snapshotVersionData(removed))
    const toDelete = candidates.filter((name) => !storedFileReferenced(name))
    broadcastModel(model, { kind: 'model-updated' })
    await Promise.allSettled(toDelete.map((name) => deleteUploadFile(name)))
    try {
      await flushRemoteSave()
    } catch (error) {
      console.error('Не удалось сохранить удаление версии в Postgres:', error.message)
    }
    res.json({
      ok: true,
      model: { ...publicModel(model, req.user), history: modelHistoryFor(model) },
    })
  } finally {
    versionLocks.delete(model.id)
  }
})

app.get('/api/models/:id/model', requireUser, async (req, res) => {
  if (DEMO_READONLY && isDemoUser(req.user)) {
    return res.status(403).json({ error: 'demo_readonly', message: 'В демо-режиме исходный файл из кабинета недоступен — используйте публичную демо-ссылку.' })
  }
  const model = db.models.find((m) => m.id === req.params.id && m.ownerId === req.user.id && !m.deletedAt)
  if (!model) return res.status(404).json({ error: 'not_found' })
  const selectedVersion = resolveModelVersion(model, req.query.version)
  if (!selectedVersion) return res.status(404).json({ error: 'version_not_found', message: 'Версия не найдена' })
  const resolved = resolveModelFile(selectedVersion.data, req.query.part)
  if (!resolved) return res.status(404).json({ error: 'part_not_found' })
  const localFile = await ensureLocalFile(resolved.storedName)
  if (!localFile) return res.status(404).json({ error: 'file_missing' })
  res.setHeader('Content-Type', 'model/stl')
  res.setHeader('Content-Disposition', contentDisposition(resolved.fileName, true))
  res.sendFile(localFile)
})

app.post('/api/models/:id/view-frames', requireUser, viewFramesGate, jsonFrames, async (req, res) => {
  if (DEMO_READONLY && isDemoUser(req.user)) {
    return res.status(403).json({ error: 'demo_readonly', message: 'В демо-режиме нельзя изменять модель.' })
  }
  const model = db.models.find((m) => m.id === req.params.id && m.ownerId === req.user.id && !m.deletedAt)
  if (!model) return res.status(404).json({ error: 'not_found', message: 'Модель не найдена' })
  const frames = req.body?.frames
  const rawProjections = req.body?.projections
  const rawOrbit = req.body?.orbit
  const rawAiProtection = req.body?.aiProtection
  if (rawAiProtection !== undefined && typeof rawAiProtection !== 'boolean') {
    return res.status(400).json({ error: 'bad_frames', message: 'Параметр aiProtection должен быть true или false' })
  }
  const aiProtection = rawAiProtection !== false
  let projectionCounts
  let orbit = null
  if (rawProjections === undefined || rawProjections === null) {
    if (rawOrbit !== undefined && rawOrbit !== null) {
      return res.status(400).json({ error: 'bad_frames', message: 'Свободный обзор требует проекции y, x и z' })
    }
    if (!Array.isArray(frames) || frames.length < VIEW_FRAME_MIN_PER_AXIS || frames.length > VIEW_FRAME_MAX_PER_AXIS) {
      return res.status(400).json({ error: 'bad_frames', message: 'Нужно от 8 до 24 кадров 2D-оборота (или проекции y/x/z по 8–24 кадра)' })
    }
    projectionCounts = { y: frames.length, x: 0, z: 0 }
  } else {
    if (typeof rawProjections !== 'object' || Array.isArray(rawProjections)) {
      return res.status(400).json({ error: 'bad_frames', message: 'Некорректное описание проекций 2D-кадров' })
    }
    const keys = Object.keys(rawProjections)
    if (!keys.length || keys.some((axis) => !VIEW_FRAME_AXES.includes(axis))) {
      return res.status(400).json({ error: 'bad_frames', message: 'Проекции 2D-кадров: допустимы только y, x и z' })
    }
    const counts = {}
    let total = 0
    for (const axis of keys) {
      const rawCount = rawProjections[axis]
      if (!Number.isInteger(rawCount) || rawCount < VIEW_FRAME_MIN_PER_AXIS || rawCount > VIEW_FRAME_MAX_PER_AXIS) {
        return res.status(400).json({ error: 'bad_frames', message: `В проекции ${axis} должно быть от 8 до 24 кадров` })
      }
      counts[axis] = rawCount
      total += rawCount
    }
    if (rawOrbit !== undefined && rawOrbit !== null) {
      if (typeof rawOrbit !== 'object' || Array.isArray(rawOrbit)) {
        return res.status(400).json({ error: 'bad_frames', message: 'Некорректное описание свободного обзора' })
      }
      const yaw = Number(rawOrbit.yaw)
      const pitch = Number(rawOrbit.pitch)
      if (!Number.isInteger(yaw) || yaw < VIEW_FRAME_ORBIT_YAW_MIN || yaw > VIEW_FRAME_ORBIT_YAW_MAX
        || !Number.isInteger(pitch) || pitch < VIEW_FRAME_ORBIT_PITCH_MIN || pitch > VIEW_FRAME_ORBIT_PITCH_MAX) {
        return res.status(400).json({ error: 'bad_frames', message: 'Свободный обзор: yaw 8–16, pitch 3–7' })
      }
      orbit = { yaw, pitch }
      total += yaw * pitch
    }
    if (total > VIEW_FRAME_MAX_TOTAL || !Array.isArray(frames) || frames.length !== total) {
      return res.status(400).json({
        error: 'bad_frames',
        message: 'Количество кадров не совпадает с проекциями (порядок: y, x, z, затем свободный обзор)',
      })
    }
    projectionCounts = {
      y: Number.isInteger(counts.y) ? counts.y : 0,
      x: Number.isInteger(counts.x) ? counts.x : 0,
      z: Number.isInteger(counts.z) ? counts.z : 0,
    }
  }
  const width = Number(req.body?.width)
  const height = Number(req.body?.height)
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 160 || width > 1024 || height < 120 || height > 1024) {
    return res.status(400).json({ error: 'bad_frames', message: 'Некорректный размер кадров 2D-проекций' })
  }
  const parsedFrames = []
  let totalBytes = 0
  for (let index = 0; index < frames.length; index += 1) {
    const raw = frames[index]
    if (typeof raw !== 'string' || raw.length > 700_000) {
      return res.status(400).json({ error: 'bad_frames', message: `Кадр ${index + 1} слишком большой или не является изображением` })
    }
    const parsed = parsePortfolioImage(raw)
    if (!parsed || parsed.buffer.length > 400_000) {
      return res.status(400).json({ error: 'bad_frames', message: `Кадр ${index + 1} должен быть PNG/JPEG/WebP до 400 КБ` })
    }
    totalBytes += parsed.buffer.length
    if (totalBytes > VIEW_FRAME_MAX_TOTAL_BYTES) {
      return res.status(413).json({ error: 'too_large', message: 'Суммарный размер 2D-кадров больше 20 МБ' })
    }
    parsedFrames.push(parsed)
  }
  const usage = userStorageUsage(req.user.id)
  const oldFramesBytes = (model.viewFrames?.files || []).reduce((sum, item) => sum + (Number(item?.size) || 0), 0)
  if (usage.usedBytes - oldFramesBytes + totalBytes > MAX_USER_STORAGE_BYTES) {
    return res.status(413).json({ error: 'storage_quota', message: 'Недостаточно места в хранилище для 2D-проекций. Удалите старые модели.' })
  }
  const savedNames = []
  try {
    const version = crypto.randomBytes(4).toString('hex')
    const files = []
    for (let index = 0; index < parsedFrames.length; index += 1) {
      const frame = parsedFrames[index]
      const storedName = `${model.id}-view-${version}-${index}.bin`
      await saveUploadFile(storedName, frame.buffer)
      savedNames.push(storedName)
      files.push({ storedName, size: frame.buffer.length, mime: frame.mime })
    }
    materializeModelHistory(model)
    const oldFiles = modelViewFrameFiles(model)
    model.viewFrames = {
      width,
      height,
      updatedAt: new Date().toISOString(),
      projectionCounts,
      aiProtection,
      ...(orbit ? { orbit } : {}),
      files,
    }
    // В активном защищённом режиме настройка «Защита от ИИ» на ссылке и
    // сгенерированные кадры всегда должны совпадать: владелец мог перегенерировать
    // кадры под переключатель до нажатия «Сохранить настройки».
    if (model.shareStrictMode && (model.shareAiProtection !== false) !== aiProtection) {
      model.shareAiProtection = aiProtection
    }
    appendModelHistory(model, {
      type: 'frames-update',
      actorType: 'designer',
      actorName: historyActorName(req, model.ownerName),
      summary: 'Обновлены 2D-кадры для защищённого режима',
      detail: `Кадров: ${files.length} · защита от ИИ ${aiProtection ? 'включена' : 'выключена'}`,
      meta: { frames: files.length, aiProtection },
      at: model.viewFrames.updatedAt,
    })
    model.updatedAt = model.viewFrames.updatedAt
    save()
    broadcastModel(model, { kind: 'model-updated' })
    const removableOldFiles = oldFiles.filter((name) => !storedFileReferenced(name))
    await Promise.allSettled(removableOldFiles.map((name) => deleteUploadFile(name)))
    res.json({
      ok: true,
      viewFrames: modelViewFramesSummary(model),
      shareAiProtection: model.shareAiProtection !== false,
    })
  } catch (error) {
    await Promise.allSettled(savedNames.map((name) => deleteUploadFile(name)))
    console.error('Не удалось сохранить 2D-проекции модели:', error.message)
    if (!res.headersSent) res.status(500).json({ error: 'server_error', message: 'Не удалось сохранить 2D-проекции модели' })
  }
})

app.get('/api/models/:id/export/archive', requireUser, async (req, res) => {
  if (DEMO_READONLY && isDemoUser(req.user)) {
    return res.status(403).json({ error: 'demo_readonly', message: 'В демо-режиме архив модели из кабинета недоступен.' })
  }
  if (!checkRateLimit(`model-archive:${req.user.id}`, 20, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'rate_limited', message: 'Слишком часто. Попробуйте позже.' })
  }
  const model = db.models.find((m) => m.id === req.params.id && m.ownerId === req.user.id && !m.deletedAt)
  if (!model) return res.status(404).json({ error: 'not_found', message: 'Модель не найдена' })

  const usedNames = new Set()
  const uniqueEntryName = (prefix, fileName, fallback) => {
    const safe = sanitizeArchiveFileName(fileName, fallback)
    const dot = safe.lastIndexOf('.')
    const base = dot > 0 ? safe.slice(0, dot) : safe
    const ext = dot > 0 ? safe.slice(dot) : ''
    let candidate = `${prefix}/${safe}`
    let counter = 2
    while (usedNames.has(candidate.toLowerCase())) {
      candidate = `${prefix}/${base}-${counter}${ext}`
      counter += 1
    }
    usedNames.add(candidate.toLowerCase())
    return candidate
  }
  const sourceFiles = []
  const addSourceFile = async (prefix, storedName, fileName, fallback) => {
    const localPath = await ensureLocalFile(storedName)
    if (!localPath) {
      const error = new Error('file_missing')
      error.code = 'file_missing'
      throw error
    }
    const entryName = uniqueEntryName(prefix, fileName, fallback)
    sourceFiles.push({ entryName, localPath })
    return entryName
  }

  const parts = []
  const versions = []
  let mainEntryName = ''
  let stonesEntry = null
  try {
    mainEntryName = await addSourceFile('files', model.storedName, model.fileName, 'model.stl')
    for (let index = 0; index < (model.parts || []).length; index += 1) {
      const part = model.parts[index] || {}
      const archivePath = await addSourceFile('parts', part.storedName, part.fileName, `part-${index + 1}.stl`)
      parts.push({
        id: part.id,
        name: part.name,
        fileName: part.fileName,
        size: part.size,
        stats: part.stats || null,
        meshCheck: part.meshCheck || null,
        archivePath,
      })
    }
    if (model.stones?.storedName) {
      const archivePath = await addSourceFile('stones', model.stones.storedName, model.stones.fileName, 'stones.stl')
      stonesEntry = {
        fileName: model.stones.fileName,
        size: model.stones.size,
        createdAt: model.stones.createdAt || null,
        archivePath,
      }
    }
    const rawVersions = Array.isArray(model.versions) ? model.versions : []
    for (let index = 0; index < rawVersions.length; index += 1) {
      const snapshot = rawVersions[index]
      if (!snapshot || typeof snapshot !== 'object' || !snapshot.id) continue
      const safeVersionId = /^[A-Za-z0-9_-]{1,80}$/.test(String(snapshot.id)) ? String(snapshot.id) : `version-${index + 1}`
      const versionPrefix = `versions/${safeVersionId}`
      const versionParts = []
      const versionEntry = {
        id: snapshot.id,
        label: snapshot.label || `Версия ${index + 1}`,
        note: snapshot.note || '',
        isCurrent: false,
        createdAt: snapshot.createdAt || null,
        savedAt: snapshot.savedAt || null,
        fileName: snapshot.fileName,
        size: snapshot.size,
        smoothing: snapshot.smoothing !== false,
        stats: snapshot.stats || null,
        meshCheck: snapshot.meshCheck || null,
        parts: versionParts,
        stones: null,
        stonesTable: sanitizeStonesTable(snapshot.stonesTable),
        archivePath: await addSourceFile(`${versionPrefix}/files`, snapshot.storedName, snapshot.fileName, 'model.stl'),
      }
      for (let partIndex = 0; partIndex < (snapshot.parts || []).length; partIndex += 1) {
        const part = snapshot.parts[partIndex] || {}
        const archivePath = await addSourceFile(`${versionPrefix}/parts`, part.storedName, part.fileName, `part-${partIndex + 1}.stl`)
        versionParts.push({
          id: part.id,
          name: part.name,
          fileName: part.fileName,
          size: part.size,
          stats: part.stats || null,
          meshCheck: part.meshCheck || null,
          archivePath,
        })
      }
      if (snapshot.stones?.storedName) {
        const archivePath = await addSourceFile(`${versionPrefix}/stones`, snapshot.stones.storedName, snapshot.stones.fileName, 'stones.stl')
        versionEntry.stones = {
          fileName: snapshot.stones.fileName,
          size: snapshot.stones.size,
          createdAt: snapshot.stones.createdAt || null,
          archivePath,
        }
      }
      versions.push(versionEntry)
    }
  } catch (error) {
    if (error?.code === 'file_missing') {
      return res.status(404).json({ error: 'file_missing', message: 'Файл модели не найден в хранилище — архив не собран' })
    }
    throw error
  }

  const comments = []
  const commentFiles = []
  for (let index = 0; index < (model.comments || []).length; index += 1) {
    const comment = model.comments[index] || {}
    const sketch = decodeSketchImage(comment.sketch)
    let sketchFile = null
    if (sketch?.buffer?.length) {
      const safeId = /^[A-Za-z0-9_-]{1,80}$/.test(String(comment.id || '')) ? comment.id : `comment-${index + 1}`
      sketchFile = `comments/${safeId}.${sketch.ext}`
      if (usedNames.has(sketchFile.toLowerCase())) sketchFile = `comments/${safeId}-${index + 1}.${sketch.ext}`
      usedNames.add(sketchFile.toLowerCase())
      commentFiles.push({ entryName: sketchFile, buffer: sketch.buffer })
    }
    comments.push({
      id: comment.id || null,
      authorType: comment.authorType || 'client',
      authorName: comment.authorName || '',
      partId: comment.partId || 'assembly',
      text: comment.text || '',
      point: comment.point || null,
      sketchFile,
      resolved: Boolean(comment.resolved),
      hidden: Boolean(comment.hidden),
      reply: comment.reply || null,
      repliedAt: comment.repliedAt || null,
      createdAt: comment.createdAt || null,
    })
  }

  const exportedAt = new Date().toISOString()
  const archivePayload = {
    format: 'jewelcast-model-archive',
    version: 1,
    exportedAt,
    app: { name: 'JewelCast', version: APP_VERSION },
    model: {
      id: model.id,
      name: model.name,
      fileName: model.fileName,
      archivePath: mainEntryName,
      size: model.size,
      tags: modelTagsForOutput(model),
      smoothing: model.smoothing !== false,
      stats: model.stats || null,
      meshCheck: model.meshCheck || null,
      parts,
      stones: stonesEntry,
      stonesTable: sanitizeStonesTable(model.stonesTable),
      currentVersionId: currentVersionIdOf(model),
      versionLabel: currentVersionLabelOf(model),
      versionNote: cleanVersionText(model.versionNote, 400),
      versionCreatedAt: currentVersionCreatedAtOf(model),
      versions,
      counts: modelCounts(model),
      metrics: modelMetricsSnapshot(model),
      share: {
        hasLink: Boolean(model.shareToken),
        alive: isLinkAlive(model),
        expiresAt: model.shareExpiresAt || null,
        hasPassword: Boolean(model.sharePasswordHash),
        downloadsDisabled: Boolean(model.shareDownloadsDisabled),
        aiProtection: model.shareAiProtection !== false,
        finishedAt: model.shareFinishedAt || null,
        revokedAt: model.shareRevokedAt || null,
      },
      comments,
      createdAt: model.createdAt,
      updatedAt: model.updatedAt,
    },
  }
  const readme = [
    'JewelCast — архив модели',
    `Модель: «${String(model.name || 'Модель')}»`,
    `Экспортировано: ${exportedAt}`,
    '',
    'Состав архива:',
    '- model.json — параметры модели, детали, камни, таблица камней, правки и статистика;',
    '- files/ — исходный STL модели;',
    '- parts/ — исходные STL деталей (если есть);',
    '- stones/ — исходный STL камней (если загружен);',
    '- versions/ — исходные STL предыдущих версий модели (если есть);',
    '- comments/ — рисунки к правкам (если есть).',
    '',
    'Файлы STL в архиве — исходные: без водяных знаков и без компенсации усадки.',
    'Публичная ссылка в архив не входит: токен ссылки и пароль не выгружаются.',
    '',
  ].join('\n')
  const zipFileName = `JewelCast_${sanitizeArchiveFileName(String(model.name || model.fileName || 'model').replace(/\.stl$/i, ''), 'model').slice(0, 80)}.zip`

  res.status(200)
  res.setHeader('Content-Type', 'application/zip')
  res.setHeader('Content-Disposition', contentDisposition(zipFileName, false))
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  const zip = createZipStream(res)
  try {
    const stamp = new Date()
    await zip.addBuffer('README.txt', Buffer.from(readme, 'utf8'), stamp)
    await zip.addBuffer('model.json', Buffer.from(JSON.stringify(archivePayload, null, 2), 'utf8'), stamp)
    for (const file of sourceFiles) {
      await zip.addFile(file.entryName, file.localPath, stamp)
    }
    for (const file of commentFiles) {
      await zip.addBuffer(file.entryName, file.buffer, stamp)
    }
    await zip.finish()
    res.end()
  } catch (error) {
    console.error('Не удалось сформировать архив модели:', error.message)
    if (!res.destroyed) res.destroy()
  }
})

app.get('/api/models/:id/stones', requireUser, async (req, res) => {
  if (DEMO_READONLY && isDemoUser(req.user)) {
    return res.status(403).json({ error: 'demo_readonly', message: 'В демо-режиме файлы из кабинета недоступны.' })
  }
  const model = db.models.find((m) => m.id === req.params.id && m.ownerId === req.user.id && !m.deletedAt)
  if (!model) return res.status(404).json({ error: 'not_found' })
  const selectedVersion = resolveModelVersion(model, req.query.version)
  if (!selectedVersion) return res.status(404).json({ error: 'version_not_found', message: 'Версия не найдена' })
  const selectedStones = selectedVersion.data.stones
  if (!selectedStones?.storedName) return res.status(404).json({ error: 'stones_not_found', message: 'Камни не загружены' })
  const localFile = await ensureLocalFile(selectedStones.storedName)
  if (!localFile) return res.status(404).json({ error: 'file_missing', message: 'Файл камней не найден' })
  res.setHeader('Content-Type', 'model/stl')
  res.setHeader('Content-Disposition', contentDisposition(selectedStones.fileName || 'stones.stl', true))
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
  const oldStonesName = model.stones?.storedName || null
  const oldStonesBytes = oldStonesName && !storedFileReferenced(oldStonesName, { ignoreCurrentStonesOf: model })
    ? (Number(model.stones?.size) || 0)
    : 0
  const usedWithoutOld = Math.max(0, usedBytes - oldStonesBytes)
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
    const previousStonesName = model.stones?.storedName || null
    const previousStonesBytes = previousStonesName && !storedFileReferenced(previousStonesName, { ignoreCurrentStonesOf: model })
      ? (Number(model.stones?.size) || 0)
      : 0
    const usedWithoutOld = Math.max(0, usedBytes - previousStonesBytes)
    if (usedWithoutOld + size > MAX_USER_STORAGE_BYTES) {
      await cleanupNew()
      const limitMb = Math.round(MAX_USER_STORAGE_BYTES / (1024 * 1024))
      return res.status(413).json({
        error: 'storage_quota',
        message: `Недостаточно места в хранилище (лимит ${limitMb} МБ на аккаунт). Удалите старые модели.`,
      })
    }
    materializeModelHistory(model)
    const oldStoredName = model.stones?.storedName || null
    const stonesAt = new Date().toISOString()
    model.stones = {
      storedName,
      fileName: cleanFileName,
      size,
      createdAt: stonesAt,
    }
    model.updatedAt = stonesAt
    appendModelHistory(model, {
      type: 'stones-upload',
      actorType: 'designer',
      actorName: historyActorName(req, model.ownerName),
      summary: oldStoredName ? 'Файл камней заменён' : 'Импортированы камни',
      detail: cleanFileName,
      meta: { size, replaced: Boolean(oldStoredName) },
      at: stonesAt,
    })
    if (directMode) forgetPendingUpload(storedName)
    save()
    committed = true
    if (oldStoredName && oldStoredName !== model.stones.storedName && !storedFileReferenced(oldStoredName)) {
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
    materializeModelHistory(model)
    const storedName = model.stones.storedName
    const stonesFileName = cleanVersionText(model.stones.fileName, 200)
    const stonesRemovedAt = new Date().toISOString()
    model.stones = null
    model.updatedAt = stonesRemovedAt
    appendModelHistory(model, {
      type: 'stones-delete',
      actorType: 'designer',
      actorName: historyActorName(req, model.ownerName),
      summary: 'Камни удалены',
      detail: stonesFileName,
      at: stonesRemovedAt,
    })
    save()
    broadcastModel(model, { kind: 'model-updated' })
    if (storedName && !storedFileReferenced(storedName)) {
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

function shareSettingsResponse(model) {
  return {
    ok: true,
    token: model.shareToken || null,
    shareExpiresAt: model.shareExpiresAt || null,
    shareHasPassword: Boolean(model.sharePasswordHash),
    sharePassword: getSharePasswordValue(model) || null,
    sharePasswordOneTime: Boolean(model.sharePasswordOneTime),
    sharePasswordRotatedAt: model.sharePasswordRotatedAt || null,
    shareDownloadsDisabled: Boolean(model.shareDownloadsDisabled),
    shareStrictMode: Boolean(model.shareStrictMode),
    shareAiProtection: model.shareAiProtection !== false,
    strictModeRequestedAt: model.strictModeRequestedAt || null,
    viewFrames: modelViewFramesSummary(model),
  }
}

async function prepareShareUpdate(model, rawBody, user, { newLink = false } = {}) {
  const body = rawBody && typeof rawBody === 'object' && !Array.isArray(rawBody) ? rawBody : {}
  const hasOwn = (key) => Object.prototype.hasOwnProperty.call(body, key)
  const hasExpires = hasOwn('expiresAt')
  const hasPassword = hasOwn('password')
  const hasGeneratePassword = hasOwn('generatePassword')
  const hasPasswordOneTime = hasOwn('passwordOneTime')
  const hasDownloadsDisabled = hasOwn('downloadsDisabled')
  const hasStrictMode = hasOwn('strictMode')
  const hasAiProtection = hasOwn('aiProtection')

  let nextExpiresAt = model.shareExpiresAt || null
  if (hasExpires) {
    const raw = body.expiresAt
    if (!raw) {
      nextExpiresAt = null
    } else {
      const time = new Date(raw).getTime()
      if (!Number.isFinite(time)) return { ok: false, status: 400, error: 'bad_expires', message: 'Некорректная дата окончания' }
      nextExpiresAt = new Date(time).toISOString()
    }
  } else if (newLink && isLinkExpired(model)) {
    nextExpiresAt = null
  }

  let nextDownloadsDisabled = newLink ? false : Boolean(model.shareDownloadsDisabled)
  if (hasDownloadsDisabled) {
    if (typeof body.downloadsDisabled !== 'boolean') {
      return { ok: false, status: 400, error: 'bad_request', message: 'Параметр downloadsDisabled должен быть true или false' }
    }
    nextDownloadsDisabled = body.downloadsDisabled
  }

  let nextAiProtection = model.shareAiProtection !== false
  if (hasAiProtection) {
    if (typeof body.aiProtection !== 'boolean') {
      return { ok: false, status: 400, error: 'bad_request', message: 'Параметр aiProtection должен быть true или false' }
    }
    nextAiProtection = body.aiProtection
  }

  let nextStrictMode = Boolean(model.shareStrictMode)
  if (hasStrictMode) {
    if (typeof body.strictMode !== 'boolean') {
      return { ok: false, status: 400, error: 'bad_request', message: 'Параметр strictMode должен быть true или false' }
    }
    nextStrictMode = body.strictMode
  }
  if (nextStrictMode) {
    const framesSummary = modelViewFramesSummary(model)
    if (!framesSummary) {
      return {
        ok: false,
        status: 409,
        error: 'frames_required',
        message: 'Сначала сгенерируйте 2D-оборот модели для защищённого режима',
      }
    }
    if (framesSummary.aiProtection !== nextAiProtection) {
      return {
        ok: false,
        status: 409,
        error: 'frames_required',
        message: 'Перегенерируйте 2D-кадры под выбранную настройку «Защита от ИИ»',
      }
    }
  }
  if (hasGeneratePassword && typeof body.generatePassword !== 'boolean') {
    return { ok: false, status: 400, error: 'bad_request', message: 'Параметр generatePassword должен быть true или false' }
  }
  if (hasPasswordOneTime && typeof body.passwordOneTime !== 'boolean') {
    return { ok: false, status: 400, error: 'bad_request', message: 'Параметр passwordOneTime должен быть true или false' }
  }
  if (hasGeneratePassword && body.generatePassword === true && hasPassword) {
    return { ok: false, status: 400, error: 'bad_request', message: 'Нельзя одновременно передать пароль и generatePassword' }
  }

  const prevPasswordOneTime = Boolean(model.sharePasswordOneTime)
  let nextPasswordSalt = model.sharePasswordSalt || null
  let nextPasswordHash = model.sharePasswordHash || null
  let nextPasswordValue = getSharePasswordValue(model)
  let nextPasswordRotatedAt = model.sharePasswordRotatedAt || null
  let nextPasswordOneTime = prevPasswordOneTime
  let passwordTouched = false
  let passwordGenerated = false
  let passwordRemoved = false

  const generateAndHashPassword = async () => {
    if (!checkRateLimit(`share-password:${user.id}`, 30, 10 * 60 * 1000)) {
      return { error: 'rate_limited' }
    }
    const password = generateLinkPassword()
    const { salt, hash } = await hashPassword(password)
    return { salt, hash, password }
  }

  if (hasPassword) {
    const raw = body.password
    if (raw === null || raw === '') {
      nextPasswordSalt = null
      nextPasswordHash = null
      nextPasswordValue = null
      nextPasswordRotatedAt = null
      nextPasswordOneTime = false
      passwordTouched = true
      passwordRemoved = true
    } else {
      const password = String(raw ?? '').trim()
      const validation = validateLinkPassword(password)
      if (validation.error) {
        return { ok: false, status: 400, error: validation.error, message: validation.message }
      }
      if (!checkRateLimit(`share-password:${user.id}`, 30, 10 * 60 * 1000)) {
        return { ok: false, status: 429, error: 'rate_limited', message: 'Слишком часто меняете пароль ссылки. Попробуйте позже.' }
      }
      const { salt, hash } = await hashPassword(password)
      nextPasswordSalt = salt
      nextPasswordHash = hash
      nextPasswordValue = password
      nextPasswordRotatedAt = new Date().toISOString()
      passwordTouched = true
    }
  } else if (hasGeneratePassword && body.generatePassword === true) {
    const generated = await generateAndHashPassword()
    if (generated.error) {
      return { ok: false, status: 429, error: 'rate_limited', message: 'Слишком часто меняете пароль ссылки. Попробуйте позже.' }
    }
    nextPasswordSalt = generated.salt
    nextPasswordHash = generated.hash
    nextPasswordValue = generated.password
    nextPasswordRotatedAt = new Date().toISOString()
    passwordTouched = true
    passwordGenerated = true
  }

  if (hasPasswordOneTime) {
    if (body.passwordOneTime) {
      if (passwordRemoved) {
        return { ok: false, status: 400, error: 'password_required', message: 'Одноразовый режим требует пароль' }
      }
      if (!nextPasswordHash) {
        const generated = await generateAndHashPassword()
        if (generated.error) {
          return { ok: false, status: 429, error: 'rate_limited', message: 'Слишком часто меняете пароль ссылки. Попробуйте позже.' }
        }
        nextPasswordSalt = generated.salt
        nextPasswordHash = generated.hash
        nextPasswordValue = generated.password
        nextPasswordRotatedAt = new Date().toISOString()
        passwordTouched = true
        passwordGenerated = true
      }
      nextPasswordOneTime = true
    } else {
      nextPasswordOneTime = false
    }
  }
  if (!nextPasswordHash) nextPasswordOneTime = false
  const oneTimeChanged = nextPasswordOneTime !== prevPasswordOneTime

  return {
    ok: true,
    values: {
      expiresAt: nextExpiresAt,
      downloadsDisabled: nextDownloadsDisabled,
      strictMode: nextStrictMode,
      aiProtection: nextAiProtection,
      passwordSalt: nextPasswordSalt,
      passwordHash: nextPasswordHash,
      passwordValue: nextPasswordValue,
      passwordRotatedAt: nextPasswordRotatedAt,
      passwordOneTime: nextPasswordOneTime,
    },
    hasExpires,
    hasDownloadsDisabled,
    hasStrictMode,
    hasAiProtection,
    hasPasswordOneTime,
    passwordTouched,
    passwordGenerated,
    passwordRemoved,
    oneTimeChanged,
  }
}

function commitShareUpdate(model, prepared) {
  const values = prepared.values
  if (prepared.hasExpires) model.shareExpiresAt = values.expiresAt
  if (prepared.passwordTouched) {
    model.sharePasswordSalt = values.passwordSalt
    model.sharePasswordHash = values.passwordHash
    setSharePasswordValue(model, values.passwordHash ? values.passwordValue : null)
    model.sharePasswordRotatedAt = values.passwordRotatedAt
    model.sharePasswordOneTime = values.passwordOneTime
  } else if (prepared.hasPasswordOneTime) {
    model.sharePasswordOneTime = values.passwordOneTime
  }
  if (prepared.hasDownloadsDisabled) model.shareDownloadsDisabled = values.downloadsDisabled
  if (prepared.hasStrictMode) {
    model.shareStrictMode = values.strictMode
    model.strictModeRequestedAt = null
  }
  if (prepared.hasAiProtection) model.shareAiProtection = values.aiProtection
  model.updatedAt = new Date().toISOString()
}

function broadcastShareUpdate(model, prepared, { createdLink = false } = {}) {
  broadcastModel(model, { kind: 'model-updated' })
  // При смене пароля/срока закрываем публичные SSE — клиенты переподключатся
  // и проверят доступ заново. Новый токен тоже закрывает старые подключения.
  if (prepared.passwordTouched || prepared.hasExpires || createdLink) {
    closeModelStreams(model.id)
  }
  const owner = db.users.find((item) => item.id === model.ownerId)
  if (owner && !owner.blocked) {
    let reason = ''
    if (prepared.passwordRemoved) reason = 'removed'
    else if (prepared.passwordTouched) reason = prepared.passwordGenerated ? 'generated' : 'changed'
    else if (prepared.oneTimeChanged) reason = prepared.values.passwordOneTime ? 'one-time-on' : 'one-time-off'
    if (reason) {
      void notifyLinkPasswordUpdated({
        model,
        owner,
        password: getSharePasswordValue(model) || '',
        reason,
      }).catch((error) => {
        console.error('Telegram password notification failed:', error.message)
      })
    }
  }
}

function recordShareHistory(model, req, before, { newLink = false } = {}) {
  const actorName = historyActorName(req, model.ownerName)
  const at = new Date().toISOString()
  if (newLink) {
    const changes = describeShareHistoryChanges(before, shareHistorySnapshot(model))
    appendModelHistory(model, {
      type: 'share-create',
      actorType: 'designer',
      actorName,
      summary: 'Создана публичная ссылка',
      detail: changes.join(' · '),
      meta: { strictMode: Boolean(model.shareStrictMode), hasPassword: Boolean(model.sharePasswordHash) },
      at,
    })
    return
  }
  const changes = describeShareHistoryChanges(before, shareHistorySnapshot(model))
  if (!changes.length) return
  appendModelHistory(model, {
    type: 'share-update',
    actorType: 'designer',
    actorName,
    summary: 'Настройки публичной ссылки изменены',
    detail: changes.join(' · '),
    meta: {
      strictMode: Boolean(model.shareStrictMode),
      downloadsDisabled: Boolean(model.shareDownloadsDisabled),
      aiProtection: model.shareAiProtection !== false,
    },
    at,
  })
}

app.post('/api/models/:id/share', requireUser, async (req, res) => {
  const model = db.models.find((m) => m.id === req.params.id && m.ownerId === req.user.id && !m.deletedAt)
  if (!model) return res.status(404).json({ error: 'not_found' })
  const newLink = !model.shareToken || Boolean(model.shareRevokedAt) || isLinkExpired(model)
  const prepared = await prepareShareUpdate(model, req.body || {}, req.user, { newLink })
  if (!prepared.ok) {
    return res.status(prepared.status || 400).json({ error: prepared.error, message: prepared.message })
  }
  materializeModelHistory(model)
  const beforeShare = shareHistorySnapshot(model)
  if (newLink) {
    model.shareToken = crypto.randomBytes(20).toString('hex')
    model.shareRevokedAt = null
    model.shareFinishedAt = null
    model.portfolioOfferSeenAt = null
    // Новая ссылка по умолчанию разрешает скачивание STL и техкарты (если в запросе не указано иное).
    model.shareExpiresAt = prepared.values.expiresAt
    model.shareDownloadsDisabled = prepared.values.downloadsDisabled
  }
  commitShareUpdate(model, prepared)
  recordShareHistory(model, req, beforeShare, { newLink })
  save()
  broadcastShareUpdate(model, prepared, { createdLink: newLink })
  res.json(shareSettingsResponse(model))
})

app.patch('/api/models/:id/share', requireUser, async (req, res) => {
  const model = db.models.find((m) => m.id === req.params.id && m.ownerId === req.user.id && !m.deletedAt)
  if (!model) return res.status(404).json({ error: 'not_found' })
  if (!model.shareToken) return res.status(400).json({ error: 'no_link', message: 'Сначала создайте ссылку' })
  const prepared = await prepareShareUpdate(model, req.body || {}, req.user)
  if (!prepared.ok) {
    return res.status(prepared.status || 400).json({ error: prepared.error, message: prepared.message })
  }
  materializeModelHistory(model)
  const beforeShare = shareHistorySnapshot(model)
  commitShareUpdate(model, prepared)
  recordShareHistory(model, req, beforeShare)
  save()
  broadcastShareUpdate(model, prepared)
  res.json(shareSettingsResponse(model))
})

app.post('/api/models/:id/share/revoke', requireUser, (req, res) => {
  const model = db.models.find((m) => m.id === req.params.id && m.ownerId === req.user.id && !m.deletedAt)
  if (!model) return res.status(404).json({ error: 'not_found' })
  materializeModelHistory(model)
  model.shareRevokedAt = new Date().toISOString()
  model.updatedAt = model.shareRevokedAt
  appendModelHistory(model, {
    type: 'share-revoke',
    actorType: 'designer',
    actorName: historyActorName(req, model.ownerName),
    summary: 'Публичная ссылка отозвана',
    at: model.shareRevokedAt,
  })
  save()
  broadcastModel(model, { kind: 'model-updated' })
  closeModelStreams(model.id)
  res.json({ ok: true })
})

// Владелец закрывает окно «Работа принята — добавить в портфолио?», чтобы
// предложение не повторялось при каждом заходе (в т.ч. с других устройств).
app.post('/api/models/:id/portfolio-offer-seen', requireUser, (req, res) => {
  if (DEMO_READONLY && isDemoUser(req.user)) {
    return res.status(403).json({ error: 'demo_readonly', message: 'Демо-аккаунт доступен только для просмотра.' })
  }
  const model = db.models.find((m) => m.id === req.params.id && m.ownerId === req.user.id && !m.deletedAt)
  if (!model) return res.status(404).json({ error: 'not_found', message: 'Модель не найдена' })
  if (!model.portfolioOfferSeenAt) {
    model.portfolioOfferSeenAt = new Date().toISOString()
    save()
  }
  res.json({ ok: true, portfolioOfferSeenAt: model.portfolioOfferSeenAt, model: publicModel(model, req.user) })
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
  materializeModelHistory(model)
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
  appendModelHistory(model, {
    type: 'comment-add',
    actorType: 'designer',
    actorName: historyActorName(req, model.ownerName),
    summary: 'Дизайнер добавил правку',
    detail: commentHistoryDetail(comment),
    legacyRef: `legacy:comment-add:${comment.id}`,
    meta: {
      commentId: comment.id,
      partId: comment.partId || 'assembly',
      hasSketch: Boolean(comment.sketch),
      ...historyVersionContext(model),
    },
    at: comment.createdAt,
  })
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
  materializeModelHistory(model)
  const patchAt = new Date().toISOString()
  const actorName = historyActorName(req, model.ownerName)
  const beforeResolved = Boolean(comment.resolved)
  const beforeHidden = Boolean(comment.hidden)
  const beforeReply = comment.reply || ''
  const historyChanges = []
  if (typeof req.body?.resolved === 'boolean') {
    comment.resolved = req.body.resolved
    if (comment.resolved !== beforeResolved) {
      if (comment.resolved) comment.resolvedAt = patchAt
      historyChanges.push({
        type: comment.resolved ? 'comment-resolve' : 'comment-reopen',
        summary: comment.resolved ? 'Правка отмечена решённой' : 'Правка возвращена в работу',
        legacyRef: comment.resolved ? `legacy:comment-resolve:${comment.id}` : null,
      })
    }
  }
  if (typeof req.body?.hidden === 'boolean') {
    comment.hidden = req.body.hidden
    comment.hiddenAt = req.body.hidden ? patchAt : null
    if (comment.hidden !== beforeHidden) {
      historyChanges.push({
        type: comment.hidden ? 'comment-hide' : 'comment-unhide',
        summary: comment.hidden ? 'Правка скрыта от клиента' : 'Правка снова видна клиенту',
        legacyRef: comment.hidden ? `legacy:comment-hide:${comment.id}` : null,
      })
    }
  }
  if (Object.prototype.hasOwnProperty.call(req.body || {}, 'reply')) {
    const raw = String(req.body.reply || '').trim().slice(0, 2000)
    comment.reply = raw || null
    comment.repliedAt = raw ? patchAt : null
    if (raw !== beforeReply) {
      if (raw) {
        historyChanges.push({
          type: 'comment-reply',
          summary: beforeReply ? 'Дизайнер изменил ответ на правку' : 'Дизайнер ответил на правку',
          detail: cleanVersionText(raw, 400),
          legacyRef: `legacy:comment-reply:${comment.id}`,
        })
      } else {
        historyChanges.push({
          type: 'comment-reply-remove',
          summary: 'Дизайнер удалил ответ на правку',
          legacyRef: null,
        })
      }
    }
  }
  const commentMeta = {
    commentId: comment.id,
    partId: comment.partId || 'assembly',
    ...historyVersionContext(model),
  }
  for (const change of historyChanges) {
    appendModelHistory(model, {
      ...change,
      actorType: 'designer',
      actorName,
      detail: change.detail || commentHistoryDetail(comment),
      meta: commentMeta,
      at: patchAt,
    })
  }
  model.updatedAt = patchAt
  save()
  broadcastModel(model, { kind: 'comment-updated', commentId: comment.id, authorType: 'designer' })
  res.json({ comment: publicComment(comment) })
})

app.delete('/api/models/:id/comments/:commentId', requireUser, (req, res) => {
  const model = db.models.find((m) => m.id === req.params.id && m.ownerId === req.user.id && !m.deletedAt)
  if (!model) return res.status(404).json({ error: 'not_found' })
  const index = (model.comments || []).findIndex((c) => c.id === req.params.commentId)
  if (index < 0) return res.status(404).json({ error: 'not_found' })
  materializeModelHistory(model)
  const removedComment = model.comments[index]
  model.comments.splice(index, 1)
  const deletedAt = new Date().toISOString()
  appendModelHistory(model, {
    type: 'comment-delete',
    actorType: 'designer',
    actorName: historyActorName(req, model.ownerName),
    summary: 'Дизайнер удалил правку',
    detail: commentHistoryDetail(removedComment),
    meta: { commentId: removedComment?.id || req.params.commentId, partId: removedComment?.partId || 'assembly' },
    at: deletedAt,
  })
  model.updatedAt = deletedAt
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
  const model = findModelForPublicRequest(req, req.params.token)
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
  const ownerPreviewSession = req.publicAccess === 'ownerPreview' ? currentSession(req) : null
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
  if (ownerPreviewSession) {
    streamOptions.userId = ownerPreviewSession.userId
    streamOptions.sessionToken = ownerPreviewSession.token
    const sessionExpiry = sessionExpiresAt(ownerPreviewSession)
    if (Number.isFinite(sessionExpiry) && sessionExpiry > 0) streamOptions.expiresAt = sessionExpiry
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
  let fileSize = null
  try {
    const stat = await fs.promises.stat(localFile)
    fileSize = stat.size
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
  if (isBinary && Number.isFinite(fileSize)) {
    res.setHeader('Content-Length', String(fileSize))
  }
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
    const parsed = new URL(referer)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false
    const requestHost = String(req.headers.host || '').trim().toLowerCase()
    return Boolean(requestHost) && parsed.host.toLowerCase() === requestHost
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

function appendSetCookie(res, cookie) {
  if (!cookie) return
  const existing = typeof res.getHeader === 'function' ? res.getHeader('Set-Cookie') : null
  if (!existing) {
    res.setHeader('Set-Cookie', cookie)
    return
  }
  const list = Array.isArray(existing) ? existing.slice() : [String(existing)]
  list.push(cookie)
  res.setHeader('Set-Cookie', list)
}

function setViewCookie(res, accessToken, cookieSecret) {
  appendSetCookie(
    res,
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
    passwordTag: modelViewerPasswordTag(model),
    consume: true,
  })
  if (!ok) {
    res.status(403).json({ error: 'viewer_session_required', message: 'Обновите страницу, чтобы продолжить просмотр' })
    return null
  }
  return viewerToken
}

function createFramesToken(model, visitorId) {
  const payload = Buffer.from(JSON.stringify({
    m: String(model?.id || ''),
    v: String(visitorId || ''),
    e: Date.now() + FRAMES_TOKEN_TTL_MS,
  })).toString('base64url')
  const sig = crypto.createHmac('sha256', FRAMES_TOKEN_SECRET).update(payload).digest('base64url')
  return `${payload}.${sig}`
}

function verifyFramesToken(token, model, visitorId) {
  if (typeof token !== 'string' || !token || token.length > 1024) return false
  const dot = token.lastIndexOf('.')
  if (dot <= 0 || dot === token.length - 1) return false
  const payload = token.slice(0, dot)
  const sig = token.slice(dot + 1)
  const expected = crypto.createHmac('sha256', FRAMES_TOKEN_SECRET).update(payload).digest('base64url')
  const left = Buffer.from(sig)
  const right = Buffer.from(expected)
  if (left.length !== right.length || !crypto.timingSafeEqual(left, right)) return false
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
    if (!data || data.m !== model?.id || String(data.v || '') !== String(visitorId || '')) return false
    return Number.isFinite(Number(data.e)) && Number(data.e) >= Date.now()
  } catch {
    return false
  }
}

// В защищённом 2D-режиме показываем только габариты по осям (для справки о размерах),
// без объёма, полигонов, сетки и координат точек.
function strictModelDimensions(model) {
  const bbox = model?.stats?.bbox
  if (!bbox || typeof bbox !== 'object') return null
  const axes = ['x', 'y', 'z'].map((axis) => Number(bbox[axis]))
  if (!axes.every((value) => Number.isFinite(value) && value >= 0)) return null
  const [x, y, z] = axes.map((value) => Math.round(value * 100) / 100)
  return { x, y, z }
}

function strictPublicModelPayload(model, { includeComments = true, version = null } = {}) {
  // Производные габариты/объём/проверка сетки в защищённом 2D-режиме не нужны
  // просмотрщику и не должны раскрывать размеры изделия.
  const selected = version || resolveModelVersion(model)
  const data = selected?.data || currentVersionData(model)
  return {
    name: model.name,
    createdAt: model.createdAt,
    ownerName: model.ownerName,
    smoothing: data.smoothing !== false,
    downloadsDisabled: true,
    strictMode: true,
    aiProtection: model.shareAiProtection !== false,
    dimensions: strictModelDimensions(data),
    hasStones: Boolean(data.stones),
    stonesTable: sanitizeStonesTable(data.stonesTable),
    viewFrames: modelViewFramesSummary({ viewFrames: data.viewFrames }),
    strictRequested: Boolean(model.strictModeRequestedAt),
    ...publicModelVersionMeta(model, { strict: true }),
    selectedVersionId: selected?.id || currentVersionIdOf(model),
    ...(includeComments ? { comments: strictPublicComments(model) } : {}),
  }
}

function publicMetaModelPayload(model, selectedVersion, { token, portfolioView = false } = {}) {
  const data = selectedVersion.data
  return {
    name: model.name,
    fileName: data.fileName,
    size: data.size,
    stats: data.stats,
    meshCheck: data.meshCheck,
    createdAt: model.createdAt,
    ownerName: model.ownerName,
    ownerId: portfolioView ? model.ownerId : undefined,
    smoothing: data.smoothing !== false,
    downloadsDisabled: Boolean(model.shareDownloadsDisabled),
    hasStones: Boolean(data.stones),
    stones: data.stones
      ? { fileName: data.stones.fileName, size: data.stones.size, createdAt: data.stones.createdAt }
      : null,
    stonesTable: sanitizeStonesTable(data.stonesTable),
    fileUrl: `/api/public/${token}/model`,
    parts: (data.parts || []).map((part) => ({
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
    ...publicModelVersionMeta(model),
    selectedVersionId: selectedVersion.id,
  }
}

app.get('/api/public/:token', async (req, res) => {
  if (!requireBrowserContext(req, res)) return
  const model = findModelForPublicRequest(req, req.params.token)
  if (!(await checkPublicAccess(req, res, model))) return
  if (!checkRateLimit(`public-meta:${req.ip}`, 600, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'rate_limited', message: 'Слишком много запросов. Попробуйте позже.' })
  }
  const preview = req.publicAccess === 'preview'
  const portfolioView = req.publicAccess === 'portfolio'
  const ownerPreview = req.publicAccess === 'ownerPreview'
  const rawVisitor = req.headers['x-visitor-id'] || req.query.vid || ''
  const visitorId = sanitizeVisitorId(rawVisitor)
  if (!visitorId) return res.status(400).json({ error: 'bad_visitor', message: 'Некорректный идентификатор гостя' })
  if (!checkRateLimit(`public-meta-visitor-global:${visitorId}`, 240, 10 * 60 * 1000)
    || !checkRateLimit(`public-meta-visitor:${model.id}:${visitorId}`, 180, 10 * 60 * 1000)
    || !checkRateLimit(`public-meta-model:${model.id}`, 3000, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'rate_limited', message: 'Слишком много запросов. Попробуйте позже.' })
  }
  const selectedVersion = resolveModelVersion(model, req.query.version)
  if (!selectedVersion) {
    return res.status(404).json({ error: 'version_not_found', message: 'Версия не найдена' })
  }
  if (preview || portfolioView || ownerPreview) {
    if (model.shareStrictMode) {
      return res.json({
        deleted: false,
        strictMode: true,
        adminPreview: preview || undefined,
        portfolioView: portfolioView || undefined,
        ownerPreview: ownerPreview || undefined,
        framesToken: createFramesToken(model, visitorId),
        model: strictPublicModelPayload(model, { includeComments: !portfolioView, version: selectedVersion }),
        visitor: null,
      })
    }
    const cookieSecret = crypto.randomBytes(16).toString('hex')
    const userAgent = req.headers['user-agent'] || ''
    const viewerToken = createViewerSession({ modelId: model.id, accessToken: req.params.token, visitorId, userAgent, kind: 'model', cookieSecret, passwordTag: modelViewerPasswordTag(model) })
    const stonesToken = createViewerSession({ modelId: model.id, accessToken: req.params.token, visitorId, userAgent, kind: 'stones', cookieSecret, passwordTag: modelViewerPasswordTag(model) })
    setViewCookie(res, req.params.token, cookieSecret)
    return res.json({
      deleted: false,
      viewerToken,
      stonesToken,
      adminPreview: preview || undefined,
      portfolioView: portfolioView || undefined,
      ownerPreview: ownerPreview || undefined,
      model: publicMetaModelPayload(model, selectedVersion, {
        token: req.params.token,
        portfolioView,
      }),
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
  if (model.shareStrictMode) {
    return res.json({
      deleted: false,
      strictMode: true,
      demoLink: isDemoLinkModel(model),
      framesToken: createFramesToken(model, visitorId),
      model: strictPublicModelPayload(model, { version: selectedVersion }),
      visitor: visitor ? { label: visitor.label } : null,
    })
  }
  const cookieSecret = crypto.randomBytes(16).toString('hex')
  const userAgent = req.headers['user-agent'] || ''
  const viewerToken = createViewerSession({ modelId: model.id, accessToken: req.params.token, visitorId, userAgent, kind: 'model', cookieSecret, passwordTag: modelViewerPasswordTag(model) })
  const stonesToken = createViewerSession({ modelId: model.id, accessToken: req.params.token, visitorId, userAgent, kind: 'stones', cookieSecret, passwordTag: modelViewerPasswordTag(model) })
  setViewCookie(res, req.params.token, cookieSecret)
  res.json({
    deleted: false,
    viewerToken,
    stonesToken,
    demoLink: isDemoLinkModel(model),
    model: publicMetaModelPayload(model, selectedVersion, { token: model.shareToken || req.params.token }),
    visitor: visitor ? { label: visitor.label } : null,
  })
})

app.get('/api/public/:token/view/:index', async (req, res) => {
  if (!requireBrowserContext(req, res)) return
  const model = findModelForPublicRequest(req, req.params.token)
  // Предпросмотр владельца открывается по обычному токену с заголовком
  // x-jc-owner-preview (его нельзя передать в <img>), поэтому владельцу
  // активной модели разрешаем кадры по сессии — это всё равно только 2D.
  const ownerViewer = currentUser(req)
  const ownerBypass = Boolean(ownerViewer && model && !model.deletedAt && ownerViewer.id === model.ownerId)
  if (!ownerBypass && !(await checkPublicAccess(req, res, model))) return
  const visitorId = sanitizeVisitorId(req.headers['x-visitor-id'] || req.query.vid || '')
  if (!ownerBypass) {
    const frameToken = String(req.headers['x-jc-frames-token'] || '')
    if (!verifyFramesToken(frameToken, model, visitorId)) {
      return res.status(403).json({ error: 'frames_token_required', message: 'Обновите страницу, чтобы загрузить 2D-кадры' })
    }
  }
  if (!checkRateLimit(`public-view:${req.ip}`, 600, 10 * 60 * 1000)
    || !checkRateLimit(`public-view-model:${model.id}`, 3000, 10 * 60 * 1000)
    || (visitorId && !checkRateLimit(`public-view-visitor:${model.id}:${visitorId}`, 360, 10 * 60 * 1000))) {
    return res.status(429).json({ error: 'rate_limited', message: 'Слишком много запросов. Попробуйте позже.' })
  }
  const selectedVersion = resolveModelVersion(model, req.query.version)
  if (!selectedVersion) {
    return res.status(404).json({ error: 'version_not_found', message: 'Версия не найдена' })
  }
  const frames = Array.isArray(selectedVersion.data.viewFrames?.files) ? selectedVersion.data.viewFrames.files : []
  const index = Number(req.params.index)
  if (!Number.isInteger(index) || index < 0 || index >= frames.length) {
    return res.status(404).json({ error: 'frame_not_found', message: 'Кадр не найден' })
  }
  const frame = frames[index]
  const localFile = await ensureLocalFile(frame.storedName)
  if (!localFile) return res.status(404).json({ error: 'file_missing', message: 'Файл кадра не найден' })
  res.setHeader('Content-Type', frame.mime || 'image/webp')
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Content-Disposition', `inline; filename="view-${index}.webp"`)
  res.sendFile(localFile)
})

app.post('/api/public/:token/request-3d', async (req, res) => {
  if (!requireBrowserContext(req, res)) return
  const model = findModelForPublicRequest(req, req.params.token)
  if (!(await checkPublicAccess(req, res, model))) return
  if (req.publicAccess !== 'share') {
    return res.status(403).json({ error: 'readonly', message: 'Запросить 3D-правки можно только по публичной ссылке' })
  }
  if (!model.shareStrictMode) {
    return res.status(400).json({ error: 'not_strict', message: 'Ссылка уже открыта в 3D-режиме' })
  }
  if (isDemoLinkModel(model)) {
    return res.status(403).json({
      error: 'demo_protected',
      message: 'Демо-ссылка: запрос 3D-правок отключён, чтобы пример оставался доступен всем.',
    })
  }
  const visitorId = sanitizeVisitorId(req.body?.visitorId || req.headers['x-visitor-id'])
  if (!visitorId) return res.status(400).json({ error: 'bad_visitor', message: 'Некорректный идентификатор гостя' })
  if (Object.prototype.hasOwnProperty.call(model.deletedFor || {}, visitorId)) return res.status(410).json({ error: 'deleted_for_visitor' })
  // Анти-спам: один запрос от гостя на модель/за 15 минут, не больше 3 от гостя и
  // 8 с IP на все модели, 6 на модель+IP и 30 на модель за 10 минут.
  const requestWindowMs = 10 * 60 * 1000
  if (!checkRateLimit(`public-request3d-visitor:${model.id}:${visitorId}`, 1, 15 * 60 * 1000)
    || !checkRateLimit(`public-request3d-visitor-global:${visitorId}`, 3, 15 * 60 * 1000)
    || !checkRateLimit(`public-request3d-ip:${req.ip}`, 8, requestWindowMs)
    || !checkRateLimit(`public-request3d:${model.id}:${req.ip}`, 6, requestWindowMs)
    || !checkRateLimit(`public-request3d-model:${model.id}`, 30, requestWindowMs)) {
    return res.status(429).json({ error: 'rate_limited', message: 'Слишком много запросов. Попробуйте позже.' })
  }
  const previousRequestedAt = model.strictModeRequestedAt || null
  const previousMs = new Date(previousRequestedAt || 0).getTime()
  const notifyCooldownMs = 15 * 60 * 1000
  // Повторные запросы по уже отправленному запросу — идемпотентны: не плодим
  // события в аналитике и не спамим дизайнеру в Telegram/webhook 15 минут.
  if (Number.isFinite(previousMs) && Date.now() - previousMs < notifyCooldownMs) {
    return res.json({ ok: true, requestedAt: previousRequestedAt, alreadyRequested: true })
  }
  // Суточный потолок уведомлений на модель: сохраняется в событиях и переживает рестарт.
  const requestDayAgo = Date.now() - 24 * 60 * 60 * 1000
  const requestDailyCount = (model.events || []).filter((event) => (
    event?.type === 'request-3d' && (new Date(event.at || 0).getTime() || 0) >= requestDayAgo
  )).length
  if (requestDailyCount >= REQUEST_3D_DAILY_CAP) {
    return res.status(429).json({
      error: 'daily_limit',
      message: 'На эту модель уже отправлено максимум запросов 3D-правок за сутки. Попробуйте позже.',
    })
  }
  materializeModelHistory(model)
  const visitor = ensureVisitor(model, visitorId, req.headers['user-agent'], req.headers['x-referrer'])
  const requestedAt = new Date().toISOString()
  model.strictModeRequestedAt = requestedAt
  appendModelHistory(model, {
    type: 'request-3d',
    actorType: 'client',
    actorName: visitor?.label || 'Клиент',
    summary: 'Клиент запросил 3D-правки',
    detail: 'Защищённый режим открыт по запросу клиента',
    at: requestedAt,
  })
  addEvent(model, visitorId, 'request-3d')
  save()
  const owner = db.users.find((item) => item.id === model.ownerId)
  if (owner && !owner.blocked) {
    void notifyRequest3d({ model, owner, visitorLabel: visitor?.label }).catch((error) => {
      console.error('Request-3d notification failed:', error.message)
    })
  }
  res.json({ ok: true, requestedAt })
})

app.get('/api/public/:token/model', async (req, res) => {
  if (!requireBrowserContext(req, res)) return
  const model = findModelForPublicRequest(req, req.params.token)
  if (!(await checkPublicAccess(req, res, model))) return
  if (model.shareStrictMode) {
    return res.status(403).json({ error: 'strict_mode', message: 'Модель открыта в защищённом режиме — 3D-геометрия не передаётся' })
  }
  if (!checkRateLimit(`public-file:${req.ip}`, 600, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'rate_limited', message: 'Слишком много скачиваний. Попробуйте позже.' })
  }
  const previewView = req.publicAccess === 'preview'
  const portfolioView = req.publicAccess === 'portfolio'
  const ownerPreview = req.publicAccess === 'ownerPreview'
  const rawVisitor = req.headers['x-visitor-id'] || req.query.vid || ''
  const visitorId = sanitizeVisitorId(rawVisitor)
  if (!visitorId) return res.status(400).json({ error: 'bad_visitor', message: 'Некорректный идентификатор гостя' })
  if (!previewView && !portfolioView && !ownerPreview && Object.prototype.hasOwnProperty.call(model.deletedFor || {}, visitorId)) {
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
  const selectedVersion = resolveModelVersion(model, req.query.version)
  if (!selectedVersion) {
    return res.status(404).json({ error: 'version_not_found', message: 'Версия не найдена' })
  }
  const viewerToken = downloadRequested ? null : requireViewerSession(req, res, model, visitorId)
  if (!downloadRequested && !viewerToken) return
  const resolved = resolveModelFile(selectedVersion.data, req.query.part)
  if (!resolved) return res.status(404).json({ error: 'part_not_found' })
  const localFile = await ensureLocalFile(resolved.storedName)
  if (!localFile) return res.status(404).json({ error: 'file_missing' })
  if (downloadRequested) {
    const downloadId = crypto.randomBytes(6).toString('hex')
    const rawShrink = Number(req.query.shrinkPct)
    const shrinkPct = Number.isFinite(rawShrink) && rawShrink >= 0 && rawShrink <= 25 ? rawShrink : null
    if (!ownerPreview) {
      ensureVisitor(model, visitorId, req.headers['user-agent'], req.headers['x-referrer'])
      addEvent(model, visitorId, 'download-model', {
        kind: 'public-download',
        downloadId,
        ...(shrinkPct !== null ? { shrinkPct } : {}),
      })
      saveSoon()
    }
    res.setHeader('X-JewelCast-Download-Id', downloadId)
    await streamPublicStl(res, localFile, resolved.fileName, publicStlWatermark(visitorId, req.params.token, downloadId))
    return
  }
  const partTag = req.query.part && req.query.part !== 'assembly'
    ? `part:${String(req.query.part).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 12)}`
    : 'model'
  const previewMark = `JewelCast preview | visitor:${visitorId.slice(0, 16)} | link:${req.params.token.slice(0, 8)}${ownerPreview ? ' | owner-preview' : ''} | ${partTag}`
  await streamProtectedPreview(res, localFile, viewerToken, previewMark)
})

app.get('/api/public/:token/stones', async (req, res) => {
  if (!requireBrowserContext(req, res)) return
  const model = findModelForPublicRequest(req, req.params.token)
  if (!(await checkPublicAccess(req, res, model))) return
  if (model.shareStrictMode) {
    return res.status(403).json({ error: 'strict_mode', message: 'Модель открыта в защищённом режиме — 3D-геометрия не передаётся' })
  }
  if (!checkRateLimit(`public-stones:${req.ip}`, 600, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'rate_limited', message: 'Слишком много запросов. Попробуйте позже.' })
  }
  const selectedVersion = resolveModelVersion(model, req.query.version)
  if (!selectedVersion) {
    return res.status(404).json({ error: 'version_not_found', message: 'Версия не найдена' })
  }
  const selectedStones = selectedVersion.data.stones
  if (!selectedStones?.storedName) {
    return res.status(404).json({ error: 'stones_not_found', message: 'Камни не загружены' })
  }
  const previewView = req.publicAccess === 'preview'
  const portfolioView = req.publicAccess === 'portfolio'
  const ownerPreview = req.publicAccess === 'ownerPreview'
  const rawVisitor = req.headers['x-visitor-id'] || req.query.vid || ''
  const visitorId = sanitizeVisitorId(rawVisitor)
  if (!visitorId) return res.status(400).json({ error: 'bad_visitor', message: 'Некорректный идентификатор гостя' })
  if (!previewView && !portfolioView && !ownerPreview && Object.prototype.hasOwnProperty.call(model.deletedFor || {}, visitorId)) {
    return res.status(410).json({ error: 'deleted_for_visitor' })
  }
  if (!checkRateLimit(`public-stones-visitor:${model.id}:${visitorId}`, 120, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'rate_limited', message: 'Слишком много запросов камней. Попробуйте позже.' })
  }
  const viewerToken = requireViewerSession(req, res, model, visitorId, 'stones')
  if (!viewerToken) return
  const localFile = await ensureLocalFile(selectedStones.storedName)
  if (!localFile) return res.status(404).json({ error: 'file_missing', message: 'Файл камней не найден' })
  const previewMark = `JewelCast preview | visitor:${visitorId.slice(0, 16)} | link:${req.params.token.slice(0, 8)}${ownerPreview ? ' | owner-preview' : ''} | stones`
  await streamProtectedPreview(res, localFile, viewerToken, previewMark)
})

app.post('/api/public/:token/events', async (req, res) => {
  if (!requireBrowserContext(req, res)) return
  const model = findModelForPublicRequest(req, req.params.token)
  if (!(await checkPublicAccess(req, res, model))) return
  if (req.publicAccess === 'ownerPreview') return res.status(403).json({ error: 'owner_preview_readonly', message: 'В предпросмотре изменения не сохраняются' })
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
  if (model.shareStrictMode && ['download-model', 'download-card', 'measure'].includes(type)) {
    return res.status(403).json({ error: 'strict_mode', message: 'В защищённом режиме доступны только просмотр и закрытие ссылки' })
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
  if (type === 'no-edits' && isDemoLinkModel(model)) {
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
    materializeModelHistory(model)
    const finishedAt = new Date().toISOString()
    model.shareRevokedAt = finishedAt
    model.shareFinishedAt = finishedAt
    model.portfolioOfferSeenAt = null
    model.updatedAt = finishedAt
    appendModelHistory(model, {
      type: 'no-edits',
      actorType: 'client',
      actorName: visitor?.label || 'Клиент',
      summary: 'Клиент закрыл ссылку — правок нет',
      detail: 'Публичная ссылка завершена клиентом',
      at: finishedAt,
    })
    closeModelStreams(model.id)
    const owner = db.users.find((item) => item.id === model.ownerId)
    if (owner && !owner.blocked) {
      const ownerPrefs = normalizeNotifyPrefs(owner.notifyPrefs)
      void notifyNoEdits({ model, owner, visitorLabel: visitor?.label }).catch((error) => {
        console.error('No-edits notification failed:', error.message)
      })
      if (owner.emailVerified && owner.email && canDeliverEmail() && ownerPrefs.email.noEdits !== false) {
        void sendNoEditsEmail(owner, model, visitor?.label)
      }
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
  const model = findModelForPublicRequest(req, req.params.token)
  if (!(await checkPublicAccess(req, res, model))) return
  if (req.publicAccess === 'ownerPreview') return res.status(403).json({ error: 'owner_preview_readonly', message: 'В предпросмотре изменения не сохраняются' })
  if (req.publicAccess === 'preview') return res.status(403).json({ error: 'admin_preview_readonly', message: 'В предпросмотре нельзя оставлять правки' })
  if (req.publicAccess === 'portfolio') return res.status(403).json({ error: 'portfolio_view_readonly', message: 'В портфолио нельзя оставлять правки' })
  const strictMode = Boolean(model.shareStrictMode)
  if (strictMode && isDemoLinkModel(model)) {
    return res.status(403).json({ error: 'demo_protected', message: 'Демо-ссылка всегда остаётся доступной для просмотра.' })
  }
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
  if (strictMode && (req.body?.point != null || req.body?.sketch != null)) {
    return res.status(403).json({
      error: 'strict_mode',
      message: 'В защищённом режиме точки на модели и рисунки недоступны — оставьте правку текстом',
    })
  }
  const point = strictMode ? null : sanitizePoint(req.body?.point)
  const text = String(req.body?.text || '').trim().slice(0, 4000)
  const rawSketch = strictMode ? null : req.body?.sketch
  const parsedSketch = parseCommentSketch(rawSketch)
  if (parsedSketch.error) return res.status(400).json({ error: parsedSketch.error, message: parsedSketch.message })
  const sketch = parsedSketch.sketch
  const partId = strictMode ? 'assembly' : resolvePartId(model, req.body?.partId)
  if (!strictMode && !point) return res.status(400).json({ error: 'bad_point', message: 'Нет точки на модели' })
  if (!strictMode && !partId) return res.status(400).json({ error: 'bad_part', message: 'Деталь не найдена' })
  if (!text && !sketch) return res.status(400).json({ error: 'empty', message: 'Добавьте текст или рисунок' })
  if (sketch && !ensureSketchQuota(model, sketch)) {
    return res.status(413).json({ error: 'sketch_quota', message: 'Слишком много рисунков в правках. Попробуйте позже.' })
  }
  materializeModelHistory(model)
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
    ...(strictMode ? { strictText: true } : {}),
    createdAt: new Date().toISOString(),
    resolved: false,
    reply: null,
    repliedAt: null,
  }
  model.comments.push(comment)
  model.updatedAt = comment.createdAt
  appendModelHistory(model, {
    type: 'comment-add',
    actorType: 'client',
    actorName: visitor?.label || 'Клиент',
    summary: 'Клиент оставил правку',
    detail: commentHistoryDetail(comment),
    legacyRef: `legacy:comment-add:${comment.id}`,
    meta: {
      commentId: comment.id,
      partId: comment.partId || 'assembly',
      hasSketch: Boolean(comment.sketch),
      ...historyVersionContext(model),
    },
    at: comment.createdAt,
  })
  addEvent(model, visitorId, 'comment', { kind: 'client' })
  save()
  broadcastModel(model, { kind: 'comment-added', commentId: comment.id, authorType: 'client' })
  const owner = db.users.find((item) => item.id === model.ownerId)
  if (owner && !owner.blocked) {
    const ownerPrefs = normalizeNotifyPrefs(owner.notifyPrefs)
    void notifyNewComment({ model, comment, owner, visitorLabel: visitor?.label }).catch((error) => {
      console.error('Comment notification failed:', error.message)
    })
    if (owner.notifyEmail !== false && ownerPrefs.email.comments !== false && owner.emailVerified && canDeliverEmail()) {
      void sendNewCommentEmail(owner, model, comment, visitor?.label)
    }
  }
  res.json({ comment: publicComment(comment), visitor: visitor ? { label: visitor.label } : null })
})

app.delete('/api/public/:token/comments/:commentId', async (req, res) => {
  if (!requireBrowserContext(req, res)) return
  const model = findModelForPublicRequest(req, req.params.token)
  if (!(await checkPublicAccess(req, res, model))) return
  if (req.publicAccess === 'ownerPreview') return res.status(403).json({ error: 'owner_preview_readonly', message: 'В предпросмотре изменения не сохраняются' })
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
  if (model.shareStrictMode && (model.comments[index].point || model.comments[index].sketch)) {
    return res.status(403).json({ error: 'strict_mode', message: 'В защищённом режиме можно удалить только текстовые правки' })
  }
  if (model.comments[index].visitorId !== visitorId) {
    return res.status(403).json({ error: 'forbidden', message: 'Можно удалить только свою правку' })
  }
  materializeModelHistory(model)
  const removedComment = model.comments[index]
  model.comments.splice(index, 1)
  const deletedAt = new Date().toISOString()
  appendModelHistory(model, {
    type: 'comment-delete',
    actorType: 'client',
    actorName: cleanVersionText(removedComment?.authorName, 80) || 'Клиент',
    summary: 'Клиент удалил свою правку',
    detail: commentHistoryDetail(removedComment),
    meta: { commentId: removedComment?.id || req.params.commentId, partId: removedComment?.partId || 'assembly' },
    at: deletedAt,
  })
  model.updatedAt = deletedAt
  save()
  broadcastModel(model, { kind: 'comment-deleted', commentId: req.params.commentId, authorType: 'client' })
  res.json({ ok: true })
})

app.post('/api/public/:token/delete', async (req, res) => {
  if (!requireBrowserContext(req, res)) return
  const model = findModelForPublicRequest(req, req.params.token)
  if (!(await checkPublicAccess(req, res, model))) return
  if (req.publicAccess === 'ownerPreview') return res.status(403).json({ error: 'owner_preview_readonly', message: 'В предпросмотре изменения не сохраняются' })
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
  materializeModelHistory(model)
  const visitor = ensureVisitor(model, visitorId, req.headers['user-agent'], req.headers['x-referrer'])
  appendModelHistory(model, {
    type: 'client-delete',
    actorType: 'client',
    actorName: visitor?.label || 'Клиент',
    summary: 'Клиент удалил модель у себя',
    detail: 'Модель скрыта для этого гостя по его запросу',
    at: new Date().toISOString(),
  })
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
  const viewer = currentUser(req)
  const isOwnerViewer = Boolean(viewer && viewer.id === user.id)
  const works = portfolioWorksFor(user, { includeSourceModelId: isOwnerViewer })
  res.json({
    designer: {
      id: pub.id,
      name: pub.name,
      avatar: pub.avatar,
      portfolio: pub.portfolio,
      portfolioLink: pub.portfolioLink,
      portfolioLinks: pub.portfolioLinks,
      coverWorkId: portfolioCoverWorkIdFor(user),
      maxWorks: MAX_PORTFOLIO_WORKS,
      maxWorksPerModel: MAX_PORTFOLIO_WORKS_PER_MODEL,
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
  if (userStorageUsage(req.user.id).usedBytes + parsed.buffer.length > MAX_USER_STORAGE_BYTES) {
    return res.status(413).json({ error: 'storage_quota', message: 'Недостаточно места в хранилище для новой работы портфолио.' })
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
    storedName = `portfolio-${req.user.id}-${id}.bin`
    await saveUploadFile(storedName, parsed.buffer)
    stored = true
    if (!db.users.includes(req.user)) {
      await deleteUploadFile(storedName).catch(() => {})
      return res.status(404).json({ error: 'not_found', message: 'Аккаунт уже удалён' })
    }
    const maxExistingOrder = works.reduce((max, item) => {
      const value = Number(item?.order)
      return Number.isFinite(value) && value > max ? value : max
    }, 0)
    let order = Date.now()
    if (order <= maxExistingOrder) order = maxExistingOrder + 1
    const now = new Date().toISOString()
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
      order,
      createdAt: now,
      updatedAt: now,
    }
    works.push(work)
    save()
    res.json({
      ok: true,
      work: portfolioWorksFor(req.user, { includeSourceModelId: true }).find((item) => item.id === id),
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

function portfolioBatchGate(req, res, next) {
  if (!checkRateLimit(`portfolio-batch:${req.user.id}`, 6, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'rate_limited', message: 'Слишком много добавлений работ. Попробуйте позже.' })
  }
  if (portfolioUploadLocks.has(req.user.id)) {
    return res.status(409).json({ error: 'upload_in_progress', message: 'Дождитесь завершения другой загрузки' })
  }
  next()
}

app.post('/api/me/portfolio/works/batch', requireUser, portfolioBatchGate, jsonPortfolioBatch, async (req, res) => {
  const rawWorks = req.body?.works
  if (!Array.isArray(rawWorks) || rawWorks.length < 1 || rawWorks.length > MAX_PORTFOLIO_WORKS) {
    return res.status(400).json({ error: 'bad_works', message: `Передайте от 1 до ${MAX_PORTFOLIO_WORKS} работ` })
  }
  const works = ensurePortfolioWorks(req.user)
  if (works.length + rawWorks.length > MAX_PORTFOLIO_WORKS) {
    const free = Math.max(0, MAX_PORTFOLIO_WORKS - works.length)
    return res.status(409).json({
      error: 'too_many_works',
      message: free > 0
        ? `В портфолио можно добавить не больше ${MAX_PORTFOLIO_WORKS} работ. Свободно ещё ${free}.`
        : `Достигнут лимит: в портфолио уже ${MAX_PORTFOLIO_WORKS} работ. Удалите одну, чтобы добавить новую.`,
    })
  }
  const items = []
  for (let index = 0; index < rawWorks.length; index += 1) {
    const raw = rawWorks[index]
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return res.status(400).json({ error: 'bad_works', message: `Работа ${index + 1}: некорректные данные` })
    }
    const parsed = parsePortfolioImage(raw.imageDataUrl)
    if (!parsed) {
      return res.status(400).json({ error: 'bad_image', message: `Работа ${index + 1}: загрузите изображение JPEG, PNG или WebP до 2 МБ` })
    }
    let sourceModelId = null
    if (raw.sourceModelId !== undefined && raw.sourceModelId !== null && raw.sourceModelId !== '') {
      const candidate = typeof raw.sourceModelId === 'string' ? raw.sourceModelId : ''
      const ownedModel = candidate
        ? db.models.find((model) => model.id === candidate && model.ownerId === req.user.id && !model.deletedAt)
        : null
      if (!ownedModel) {
        return res.status(400).json({ error: 'bad_model', message: `Работа ${index + 1}: модель-источник не найдена` })
      }
      sourceModelId = candidate
    }
    items.push({
      parsed,
      title: String(raw.title || '').trim().slice(0, 80) || 'Работа',
      description: String(raw.description || '').trim().slice(0, 400),
      width: portfolioDimension(raw.width),
      height: portfolioDimension(raw.height),
      sourceModelId,
    })
  }
  const incomingPerModel = new Map()
  for (const item of items) {
    if (!item.sourceModelId) continue
    incomingPerModel.set(item.sourceModelId, (incomingPerModel.get(item.sourceModelId) || 0) + 1)
  }
  for (const [sourceModelId, incomingCount] of incomingPerModel) {
    const existingCount = works.filter((work) => work?.sourceModelId === sourceModelId).length
    if (existingCount + incomingCount > MAX_PORTFOLIO_WORKS_PER_MODEL) {
      return res.status(409).json({
        error: 'too_many_model_works',
        message: `Из одной модели можно добавить в портфолио не больше ${MAX_PORTFOLIO_WORKS_PER_MODEL} фото (сейчас ${existingCount}, выбрано ${incomingCount}).`,
      })
    }
  }
  const incomingBytes = items.reduce((sum, item) => sum + item.parsed.buffer.length, 0)
  const usage = userStorageUsage(req.user.id)
  if (usage.usedBytes + incomingBytes > MAX_USER_STORAGE_BYTES) {
    return res.status(413).json({ error: 'storage_quota', message: 'Недостаточно места в хранилище для новых работ портфолио.' })
  }
  portfolioUploadLocks.add(req.user.id)
  const savedNames = []
  const pushed = []
  try {
    if (!db.users.includes(req.user)) {
      return res.status(404).json({ error: 'not_found', message: 'Аккаунт уже удалён' })
    }
    const maxExistingOrder = works.reduce((max, item) => {
      const value = Number(item?.order)
      return Number.isFinite(value) && value > max ? value : max
    }, 0)
    const baseOrder = Math.max(Date.now(), maxExistingOrder + 1)
    const now = new Date().toISOString()
    const createdIds = []
    for (let index = 0; index < items.length; index += 1) {
      const item = items[index]
      const id = crypto.randomUUID()
      const storedName = `portfolio-${req.user.id}-${id}.bin`
      await saveUploadFile(storedName, item.parsed.buffer)
      savedNames.push(storedName)
      if (!db.users.includes(req.user)) {
        return res.status(404).json({ error: 'not_found', message: 'Аккаунт уже удалён' })
      }
      const work = {
        id,
        title: item.title,
        description: item.description,
        storedName,
        mime: item.parsed.mime,
        ext: item.parsed.ext,
        size: item.parsed.buffer.length,
        width: item.width,
        height: item.height,
        order: baseOrder + (items.length - 1 - index),
        createdAt: now,
        updatedAt: now,
        ...(item.sourceModelId ? { sourceModelId: item.sourceModelId } : {}),
      }
      works.push(work)
      pushed.push(work)
      createdIds.push(id)
    }
    save()
    const ids = new Set(createdIds)
    res.json({
      ok: true,
      works: portfolioWorksFor(req.user, { includeSourceModelId: true }).filter((work) => ids.has(work.id)),
      user: publicUser(req.user),
    })
  } catch (error) {
    for (const work of pushed) {
      const index = works.indexOf(work)
      if (index >= 0) works.splice(index, 1)
    }
    await Promise.allSettled(savedNames.map((name) => deleteUploadFile(name)))
    console.error('Не удалось сохранить работы портфолио:', error.message)
    if (!res.headersSent) {
      res.status(502).json({ error: 'storage_unavailable', message: 'Не удалось сохранить изображения. Попробуйте позже.' })
    }
  } finally {
    portfolioUploadLocks.delete(req.user.id)
  }
})

app.patch('/api/me/portfolio/works/reorder', requireUser, (req, res) => {
  const works = ensurePortfolioWorks(req.user)
  const ids = req.body?.ids
  if (!Array.isArray(ids) || ids.length !== works.length || ids.some((id) => typeof id !== 'string')) {
    return res.status(400).json({ error: 'bad_order', message: 'Передайте точный список работ в нужном порядке' })
  }
  const byId = new Map(works.map((work) => [work.id, work]))
  const seen = new Set()
  for (const id of ids) {
    if (!byId.has(id) || seen.has(id)) {
      return res.status(400).json({ error: 'bad_order', message: 'Передайте точный список работ в нужном порядке' })
    }
    seen.add(id)
  }
  ids.forEach((id, index) => {
    byId.get(id).order = (ids.length - index) * 1000
  })
  save()
  res.json({ ok: true, works: portfolioWorksFor(req.user, { includeSourceModelId: true }) })
})

app.patch('/api/me/portfolio/works/:workId', requireUser, async (req, res) => {
  const works = ensurePortfolioWorks(req.user)
  const work = works.find((item) => item.id === req.params.workId)
  if (!work) return res.status(404).json({ error: 'not_found', message: 'Работа не найдена' })
  const body = req.body || {}
  const hasImage = Object.prototype.hasOwnProperty.call(body, 'imageDataUrl') && body.imageDataUrl !== undefined
  if (!hasImage) {
    if (typeof body.title === 'string') work.title = body.title.trim().slice(0, 80) || 'Работа'
    if (typeof body.description === 'string') work.description = body.description.trim().slice(0, 400)
    save()
    return res.json({
      ok: true,
      work: portfolioWorksFor(req.user, { includeSourceModelId: true }).find((item) => item.id === work.id),
      user: publicUser(req.user),
    })
  }
  const parsed = parsePortfolioImage(body.imageDataUrl)
  if (!parsed) {
    return res.status(400).json({ error: 'bad_image', message: 'Загрузите изображение JPEG, PNG или WebP до 2 МБ' })
  }
  if (portfolioUploadLocks.has(req.user.id)) {
    return res.status(409).json({ error: 'upload_in_progress', message: 'Дождитесь завершения другой загрузки' })
  }
  portfolioUploadLocks.add(req.user.id)
  const newStoredName = `portfolio-${req.user.id}-${work.id}-${crypto.randomBytes(4).toString('hex')}.bin`
  let stored = false
  try {
    await saveUploadFile(newStoredName, parsed.buffer)
    stored = true
    if (!db.users.includes(req.user)) {
      await deleteUploadFile(newStoredName).catch(() => {})
      return res.status(404).json({ error: 'not_found', message: 'Аккаунт уже удалён' })
    }
    const oldStoredName = work.storedName
    if (typeof body.title === 'string') work.title = body.title.trim().slice(0, 80) || 'Работа'
    if (typeof body.description === 'string') work.description = body.description.trim().slice(0, 400)
    work.storedName = newStoredName
    work.mime = parsed.mime
    work.ext = parsed.ext
    work.size = parsed.buffer.length
    work.width = portfolioDimension(body.width)
    work.height = portfolioDimension(body.height)
    work.updatedAt = new Date().toISOString()
    save()
    if (oldStoredName && oldStoredName !== newStoredName) {
      try {
        await deleteUploadFile(oldStoredName)
      } catch (error) {
        console.error('Не удалось удалить старый файл работы портфолио:', error.message)
      }
    }
    res.json({
      ok: true,
      work: portfolioWorksFor(req.user, { includeSourceModelId: true }).find((item) => item.id === work.id),
      user: publicUser(req.user),
    })
  } catch (error) {
    if (stored) await deleteUploadFile(newStoredName).catch(() => {})
    console.error('Не удалось заменить изображение работы портфолио:', error.message)
    if (!res.headersSent) {
      res.status(502).json({ error: 'storage_unavailable', message: 'Не удалось сохранить изображение. Попробуйте позже.' })
    }
  } finally {
    portfolioUploadLocks.delete(req.user.id)
  }
})

app.delete('/api/me/portfolio/works/:workId', requireUser, async (req, res) => {
  const works = ensurePortfolioWorks(req.user)
  const index = works.findIndex((item) => item.id === req.params.workId)
  if (index < 0) return res.status(404).json({ error: 'not_found', message: 'Работа не найдена' })
  const [work] = works.splice(index, 1)
  if (req.user.portfolioCoverWorkId && req.user.portfolioCoverWorkId === work?.id) {
    req.user.portfolioCoverWorkId = null
  }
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

function countExpiredDeletedModels() {
  const cutoff = Date.now() - DELETED_MODEL_RETENTION_DAYS * 24 * 60 * 60 * 1000
  let count = 0
  for (const model of db.models || []) {
    if (!model?.deletedAt) continue
    const deletedMs = new Date(model.deletedAt).getTime()
    if (Number.isFinite(deletedMs) && deletedMs < cutoff) count += 1
  }
  return count
}

function pendingUploadsSummary() {
  const now = Date.now()
  let count = 0
  let bytes = 0
  for (const item of pendingUploads.values()) {
    if (!item) continue
    if (!(now - item.createdAt <= DIRECT_UPLOAD_TTL_MS)) continue
    count += 1
    bytes += Number(item.size) || 0
  }
  return { count, bytes }
}

async function purgeExpiredPendingUploads() {
  const now = Date.now()
  const keys = new Set()
  for (const [key, item] of pendingUploads) {
    if (!item || !(now - item.createdAt <= DIRECT_UPLOAD_TTL_MS)) keys.add(key)
  }
  const state = persistedPendingUploads()
  for (const [key, item] of Object.entries(state)) {
    const createdAt = Number(item?.createdAt)
    if (!Number.isFinite(createdAt) || !(now - createdAt <= DIRECT_UPLOAD_TTL_MS)) keys.add(key)
  }
  for (const key of keys) await discardPendingUpload(key)
  return keys.size
}

function adminDiagnostics() {
  const activeModels = (db.models || []).filter((model) => !model.deletedAt)
  const modelsBytes = activeModels.reduce((sum, model) => sum + modelStorageBytes(model), 0)
  const portfolioWorksBytes = (db.users || []).reduce(
    (sum, user) => sum + (Array.isArray(user.portfolioWorks) ? user.portfolioWorks : [])
      .reduce((workSum, work) => workSum + (Number(work?.size) || 0), 0),
    0,
  )
  return {
    version: APP_VERSION,
    commit: process.env.GIT_SHA || '',
    uptimeSec: Math.floor(process.uptime()),
    db: { configured: pgConfigured, ok: pgConfigured ? isPgReady() : true },
    files: { backend: getFileStorageBackend(), s3Configured: isS3Configured() },
    pendingUploads: pendingUploadsSummary(),
    deletedDue: countExpiredDeletedModels(),
    storage: {
      modelsBytes,
      portfolioWorks: portfolioWorksBytes,
      totalBytes: modelsBytes + portfolioWorksBytes,
    },
    integrations: {
      emailConfigured: canDeliverEmail(),
      emailProvider: process.env.RESEND_API_KEY ? 'resend' : (process.env.SMTP_HOST ? 'smtp' : 'none'),
      telegramConfigured: isTelegramConfigured(),
      admin2faRequired: ADMIN_2FA_REQUIRED,
      registration2faRequired: REGISTRATION_2FA_REQUIRED,
      demoReadonly: DEMO_READONLY,
    },
  }
}

async function runMaintenance(action) {
  const name = String(action || '').trim().toLowerCase()
  if (name !== 'purge') {
    return { ok: false, error: 'bad_action', message: 'Неизвестное действие обслуживания' }
  }
  const purgedModels = await purgeExpiredDeletedModels()
  const purgedPendingUploads = await purgeExpiredPendingUploads()
  try {
    await flushRemoteSave()
  } catch (error) {
    console.error('Не удалось сохранить обслуживание в Postgres:', error.message)
  }
  return {
    ok: true,
    action: 'purge',
    purgedModels,
    purgedPendingUploads,
    deletedDue: countExpiredDeletedModels(),
    pendingUploads: pendingUploadsSummary().count,
  }
}

async function sendAdminTestEmail(user) {
  if (!canDeliverEmail()) throw new Error('email_not_configured')
  const email = normalizeEmail(user?.email)
  if (!isValidEmailAddress(email)) throw new Error('bad_email')
  await sendEmail({
    to: email,
    subject: 'JewelCast — тестовое письмо администратора',
    text: 'Здравствуйте! Это тестовое письмо из административной панели JewelCast. Доставка почты настроена и работает.',
    html: buildEmailHtml({
      title: 'Проверка почты',
      paragraphs: ['Здравствуйте!', 'Это тестовое письмо из административной панели JewelCast. Доставка почты настроена и работает.'],
    }),
  })
  return { ok: true, to: email }
}

// Канонический адрес продакшена для SEO-ссылок, если APP_URL не задан в env.
// Не строим canonical/OG/sitemap из заголовка Host: иначе он подменяется атакующим.
const PUBLIC_SITE_ORIGIN = 'https://jewelcast.by'

function publicAppBase(req) {
  const appUrl = getAppUrl()
  if (/^https?:\/\//i.test(appUrl)) return appUrl.replace(/\/+$/, '')
  if (isProductionLike) return PUBLIC_SITE_ORIGIN
  const rawHost = String(req.get('host') || '').trim().toLowerCase()
  const host = /^[a-z0-9.-]+(?::\d{1,5})?$/.test(rawHost) ? rawHost : 'localhost'
  return `http://${host}`
}

function renderShareHtml({ title, description, pageUrl, imageUrl, noscriptHref, robots = 'noindex, nofollow, noarchive, nosnippet', canonical = '', jsonLd = '', bodyHtml = '' }) {
  const safeTitle = escapeAttr(title)
  const safeDescription = escapeAttr(description)
  const safeUrl = escapeAttr(pageUrl)
  const safeImage = escapeAttr(imageUrl)
  const robotsTag = robots ? `<meta name="robots" content="${escapeAttr(robots)}">` : ''
  const canonicalTag = canonical ? `<link rel="canonical" href="${escapeAttr(canonical)}">` : ''
  const jsonLdTag = jsonLd ? `<script type="application/ld+json">${jsonLd.replace(/</g, '\\u003c')}</script>` : ''
  return `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<meta name="description" content="${safeDescription}">
${robotsTag}
${canonicalTag}
<meta property="og:site_name" content="JewelCast">
<meta property="og:type" content="website">
<meta property="og:url" content="${safeUrl}">
<meta property="og:title" content="${safeTitle}">
<meta property="og:description" content="${safeDescription}">
<meta property="og:image" content="${safeImage}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${safeTitle}">
<meta name="twitter:description" content="${safeDescription}">
<meta name="twitter:image" content="${safeImage}">
${jsonLdTag}
</head>
<body>
<script src="/share-redirect.js"></script>
${bodyHtml || `<noscript><a href="${escapeAttr(noscriptHref)}">Открыть JewelCast</a></noscript>`}
</body>
</html>`
}

function renderPortfolioHtml({ user, base }) {
  const name = String(user.name || 'Дизайнер').trim().slice(0, 80) || 'Дизайнер'
  const title = `Портфолио ${name} — JewelCast`
  const bio = String(user.portfolio || '').trim().slice(0, 600)
  const description = (bio || `Портфолио ювелирного дизайнера ${name} в JewelCast: работы, украшения и ссылки.`).slice(0, 180)
  const canonical = `${base}/p/${encodeURIComponent(user.id)}`
  const works = sortedPortfolioWorks(user)
    .filter((work) => work?.id && work?.storedName)
    .slice(0, 24)
  const imageUrl = works[0]
    ? `${base}/api/portfolio/${encodeURIComponent(user.id)}/works/${encodeURIComponent(works[0].id)}/image`
    : `${base}/og-cover.png`
  const links = sanitizePortfolioLinks(user.portfolioLinks, user.portfolioLink)
  const linksHtml = links.length
    ? `<ul>${links.map((link) => `<li><a href="${escapeAttr(link.url)}" rel="nofollow noopener noreferrer">${escapeHtml(link.label || link.url)}</a></li>`).join('')}</ul>`
    : ''
  const worksHtml = works.length
    ? works.map((work) => {
      const workTitle = String(work.title || 'Работа').trim().slice(0, 80) || 'Работа'
      const workDescription = String(work.description || '').trim().slice(0, 400)
      const workImage = `${base}/api/portfolio/${encodeURIComponent(user.id)}/works/${encodeURIComponent(work.id)}/image`
      const width = Number.isFinite(Number(work.width)) && Number(work.width) > 0 ? ` width="${Math.round(Number(work.width))}"` : ''
      const height = Number.isFinite(Number(work.height)) && Number(work.height) > 0 ? ` height="${Math.round(Number(work.height))}"` : ''
      return `<li><img src="${escapeAttr(workImage)}" alt="${escapeAttr(`${workTitle} — работа ювелирного дизайнера ${name}`)}"${width}${height} loading="lazy"><h3>${escapeHtml(workTitle)}</h3>${workDescription ? `<p>${escapeHtml(workDescription)}</p>` : ''}</li>`
    }).join('')
    : '<li>Работы скоро появятся.</li>'
  const jsonLd = JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'ProfilePage',
    url: canonical,
    name: title,
    description,
    inLanguage: 'ru-RU',
    isPartOf: { '@type': 'WebSite', name: 'JewelCast', url: `${base}/` },
    mainEntity: {
      '@type': 'Person',
      name,
      description: bio || `Ювелирный дизайнер ${name}`,
      url: canonical,
      image: imageUrl,
      sameAs: links.map((link) => link.url).slice(0, 8),
    },
    ...(works.length ? {
      hasPart: {
        '@type': 'ItemList',
        itemListElement: works.map((work, index) => ({
          '@type': 'ListItem',
          position: index + 1,
          item: {
            '@type': 'ImageObject',
            name: String(work.title || 'Работа').trim().slice(0, 80) || 'Работа',
            contentUrl: `${base}/api/portfolio/${encodeURIComponent(user.id)}/works/${encodeURIComponent(work.id)}/image`,
          },
        })),
      },
    } : {}),
  })
  const bodyHtml = `<main>
<header><a href="/">JewelCast</a></header>
<h1>Портфолио ${escapeHtml(name)}</h1>
${bio ? `<p>${escapeHtml(bio)}</p>` : ''}
${linksHtml}
<h2>Работы дизайнера</h2>
<ul>${worksHtml}</ul>
<p><a href="/">JewelCast — 3D-просмотр ювелирных моделей и правки клиента онлайн</a></p>
</main>`
  return renderShareHtml({
    title,
    description,
    pageUrl: canonical,
    imageUrl,
    canonical,
    robots: 'index, follow, max-image-preview:large, max-snippet:-1',
    jsonLd,
    bodyHtml,
  })
}

function renderNotFoundPortfolioHtml(base) {
  return `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="robots" content="noindex, nofollow">
<title>Портфолио не найдено — JewelCast</title>
</head>
<body>
<h1>Портфолио не найдено</h1>
<p>Возможно, страница удалена или ссылка неверна.</p>
<p><a href="${escapeAttr(base)}/">Перейти на главную JewelCast</a></p>
</body>
</html>`
}

app.get('/share-redirect.js', (req, res) => {
  const script = `(function () {
  try {
    var path = String(location.pathname || '');
    var match = /^\\/(v|p)\\/([^/]+)\\/?$/.exec(path);
    if (!match) return;
    var target = '/#/' + match[1] + '/' + match[2];
    if (location.search) target += location.search;
    if (location.hash) target += location.hash;
    if (typeof location.replace === 'function') location.replace(target);
    else location.href = target;
  } catch (error) {}
})();\n`
  res.setHeader('Content-Type', 'application/javascript')
  res.setHeader('Cache-Control', 'public, max-age=300')
  res.end(script)
})

app.get('/v/:token', (req, res) => {
  const token = String(req.params.token || '')
  const base = publicAppBase(req)
  const encodedToken = encodeURIComponent(token)
  let title = 'JewelCast — 3D-просмотр украшения'
  let description = 'Откройте 3D-модель украшения в JewelCast: просмотр в браузере и правки от клиента.'
  let found = null
  const model = (db.models || []).find((item) => item.shareToken && item.shareToken === token)
  if (model) {
    const owner = (db.users || []).find((user) => user.id === model.ownerId)
    const active = !model.deletedAt
      && !model.shareRevokedAt
      && !model.shareFinishedAt
      && !isLinkExpired(model)
      && !model.sharePasswordHash
      && !model.sharePasswordSalt
      && owner
      && !owner.blocked
    if (active) found = model
  }
  if (found) {
    const modelName = String(found.name || 'Модель').slice(0, 160)
    title = `Просмотр модели «${modelName}» — JewelCast`
    description = `3D-просмотр ювелирной модели «${modelName}» в JewelCast. Вращайте модель и оставляйте правки прямо в браузере.`
  }
  const html = renderShareHtml({
    title,
    description,
    pageUrl: `${base}/v/${encodedToken}`,
    imageUrl: `${base}/og-cover.png`,
    noscriptHref: `/#/v/${encodedToken}`,
  })
  res.setHeader('Content-Type', 'text/html; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('X-Robots-Tag', 'noindex, nofollow')
  res.send(html)
})

app.get('/p/:userId', (req, res) => {
  const userId = String(req.params.userId || '')
  const base = publicAppBase(req)
  const user = (db.users || []).find((item) => item.id === userId)
  if (!user || user.blocked) {
    res.status(404).setHeader('Content-Type', 'text/html; charset=utf-8')
    res.setHeader('Cache-Control', 'no-cache')
    res.setHeader('X-Robots-Tag', 'noindex, nofollow')
    res.send(renderNotFoundPortfolioHtml(base))
    return
  }
  const html = renderPortfolioHtml({ user, base })
  res.setHeader('Content-Type', 'text/html; charset=utf-8')
  res.setHeader('Cache-Control', 'public, max-age=60')
  res.send(html)
})

const SEO_AI_BOTS = [
  'GPTBot',
  'OAI-SearchBot',
  'ChatGPT-User',
  'ClaudeBot',
  'Claude-Web',
  'anthropic-ai',
  'CCBot',
  'Google-Extended',
  'Applebot-Extended',
  'Bytespider',
  'Amazonbot',
  'meta-externalagent',
  'PerplexityBot',
  'DuckAssistBot',
  'cohere-ai',
  'Diffbot',
  'ImagesiftBot',
  'YouBot',
]

function seoRobotsText(base) {
  const lines = [
    'User-agent: *',
    'Allow: /',
    'Allow: /api/portfolio/',
    'Allow: /api/config',
    'Disallow: /api/',
    'Disallow: /library',
    'Disallow: /model/',
    'Disallow: /v/',
    'Disallow: /reset-password',
    'Disallow: /verify-email',
    'Disallow: /admin',
  ]
  for (const bot of SEO_AI_BOTS) lines.push('', `User-agent: ${bot}`, 'Disallow: /')
  lines.push('', `Sitemap: ${base}/sitemap.xml`, '')
  return lines.join('\n')
}

function seoXmlEscape(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')
}

function seoSitemapXml(base) {
  const entries = [{
    loc: `${base}/`,
    lastmod: null,
    changefreq: 'weekly',
    priority: '1.0',
  }]
  for (const user of db.users || []) {
    if (!user || user.blocked || !user.id) continue
    const works = sortedPortfolioWorks(user).filter((work) => work?.id && work?.storedName)
    if (!works.length) continue
    const dates = works
      .map((work) => String(work.updatedAt || work.createdAt || ''))
      .filter(Boolean)
      .sort()
    entries.push({
      loc: `${base}/p/${encodeURIComponent(user.id)}`,
      lastmod: dates.length ? dates[dates.length - 1] : null,
      changefreq: 'weekly',
      priority: '0.8',
    })
  }
  const urls = entries.map((entry) => [
    '  <url>',
    `    <loc>${seoXmlEscape(entry.loc)}</loc>`,
    entry.lastmod ? `    <lastmod>${seoXmlEscape(entry.lastmod)}</lastmod>` : '',
    `    <changefreq>${entry.changefreq}</changefreq>`,
    `    <priority>${entry.priority}</priority>`,
    '  </url>',
  ].filter(Boolean).join('\n')).join('\n')
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`
}

app.get('/robots.txt', (req, res) => {
  res.setHeader('Content-Type', 'text/plain; charset=utf-8')
  res.setHeader('Cache-Control', 'public, max-age=3600')
  res.send(seoRobotsText(publicAppBase(req)))
})

app.get('/sitemap.xml', (req, res) => {
  res.setHeader('Content-Type', 'application/xml; charset=utf-8')
  res.setHeader('Cache-Control', 'public, max-age=600')
  res.send(seoSitemapXml(publicAppBase(req)))
})

app.use('/api/admin', requireAdmin, createAdminRouter({
  metrics,
  streamCounts: adminStreamCounts,
  closeUserStreams: (userId) => closeUserAuthStreams(userId),
  closeOwnerModelStreams: (modelId) => closeStreamSet(ownerModelStreams, modelId),
  closeModelStreams,
  checkRateLimit,
  revokeUserSecrets: (user) => revokeUserPendingSecrets(user),
  isModelUploadBusy: (model) => uploadLocks.has(model.ownerId) || stonesLocks.has(model.id) || viewFramesLocks.has(model.id) || versionLocks.has(model.id) || activeLargeUploads.has(model.ownerId),
  getDiagnostics: adminDiagnostics,
  runMaintenance,
  sendAdminTestEmail,
  adminSessionExpiresAt: (req) => sessionExpiresAt(req.session, req.user),
}))

app.use('/api', (req, res) => {
  res.status(404).json({ error: 'not_found' })
})

if (fs.existsSync(DIST)) {
  app.use(express.static(DIST, {
    index: false,
    setHeaders(res, filePath) {
      const normalized = String(filePath).replace(/\\/g, '/')
      if (normalized.includes('/assets/')) {
        // Хешированные файлы Vite неизменяемы
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable')
      } else if (/\/(index\.html|sw\.js)$/i.test(normalized)) {
        res.setHeader('Cache-Control', 'no-cache')
      }
    },
  }))
  app.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next()
    if (req.path.startsWith('/api')) return next()
    // Отсутствующие файлы с расширением (js/css/png/stl/...) должны давать 404, а не HTML приложения
    if (/\.[A-Za-z0-9]{1,8}$/.test(req.path)) return res.status(404).type('text/plain').send('Not found')
    const isRootDocument = req.path === '/' || req.path === '/index.html'
    res.status(isRootDocument ? 200 : 404)
    res.setHeader('Cache-Control', isRootDocument ? 'no-cache' : 'no-store')
    if (!isRootDocument) res.setHeader('X-Robots-Tag', 'noindex, nofollow')
    let html = fs.readFileSync(path.join(DIST, 'index.html'), 'utf8')
    if (isRootDocument) {
      const verification = String(process.env.GOOGLE_SITE_VERIFICATION || '').replace(/[^A-Za-z0-9_-]/g, '')
      if (verification && !html.includes('name="google-site-verification"')) {
        html = html.replace('</head>', `  <meta name="google-site-verification" content="${verification}" />\n  </head>`)
      }
    }
    res.type('html').send(html)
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
if (migrateSharePasswords(db.models)) save()
await purgeExpiredDeletedModels()
await hydratePendingUploads()
await flushRemoteSave()
const purgeTimer = setInterval(() => {
  void purgeExpiredDeletedModels().catch((error) => console.error('Очистка удалённых моделей не удалась:', error.message))
}, 6 * 60 * 60 * 1000)
purgeTimer.unref?.()

let linkExpiryInterval = null
let linkExpiryInitialTimer = null
let linkExpiryRunning = false
function runLinkExpiryCheck() {
  if (linkExpiryRunning || shuttingDown) return
  linkExpiryRunning = true
  processLinkExpiryNotices()
    .then((result) => {
      if (result.sent > 0) console.log(`Напоминания об истечении ссылок: отправлено ${result.sent}`)
    })
    .catch((error) => console.error('Напоминания об истечении ссылок не выполнены:', error.message))
    .finally(() => { linkExpiryRunning = false })
}
function scheduleLinkExpiryChecks() {
  if (!LINK_EXPIRY_REMINDER_ENABLED) return
  linkExpiryInitialTimer = setTimeout(runLinkExpiryCheck, LINK_EXPIRY_INITIAL_DELAY_SEC * 1000)
  linkExpiryInitialTimer.unref?.()
  linkExpiryInterval = setInterval(runLinkExpiryCheck, LINK_EXPIRY_CHECK_SEC * 1000)
  linkExpiryInterval.unref?.()
}
scheduleLinkExpiryChecks()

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
server.headersTimeout = 15_000
server.requestTimeout = 180_000
server.keepAliveTimeout = 65_000
server.maxHeadersCount = 100
server.maxRequestsPerSocket = 500
server.maxConnections = MAX_CONNECTIONS

let shuttingDown = false
async function shutdown(signal) {
  if (shuttingDown) return
  shuttingDown = true
  console.log(`JewelCast: получен ${signal}, завершаю работу`)
  const forceExit = setTimeout(() => process.exit(0), 8000)
  forceExit.unref()
  clearInterval(purgeTimer)
  if (linkExpiryInitialTimer) clearTimeout(linkExpiryInitialTimer)
  if (linkExpiryInterval) clearInterval(linkExpiryInterval)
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
