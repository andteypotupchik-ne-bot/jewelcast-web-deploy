import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import express from 'express'
import { db, save, flushRemoteSave, isAdminUser, isOwnerUser, isDemoUser } from './db.mjs'
import { isValidEmailAddress } from './validation.mjs'
import { deleteUploadFile, getFileStorageBackend } from './files.mjs'
import { pgConfigured, isPgReady } from './pg.mjs'
import { isS3Configured } from './s3.mjs'
import { canDeliverEmail, isSmtpConfigured, isResendConfigured } from './email.mjs'
import { isTelegramConfigured } from './telegram.mjs'
import { createPreviewToken } from './preview.mjs'

const DAY_MS = 24 * 60 * 60 * 1000
const SESSION_TTL = 30 * DAY_MS
const APP_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const AUDIT_CSV_COLUMNS = ['id', 'at', 'adminId', 'adminEmail', 'action', 'targetType', 'targetId', 'targetLabel', 'ip', 'meta']
const AUDIT_CSV_LIMIT = 5000
const USER_FILTERS = new Set(['blocked', 'unverified', 'no_2fa', 'admins', 'telegram', 'demo', 'with_models', 'eligible'])
const USER_SORTS = new Set(['newest', 'oldest', 'name', 'models'])
const BULK_USER_ACTIONS = new Set(['revoke_sessions', 'block', 'unblock'])
const BULK_MAX_IDS = 100

function adminSessionTtlMs() {
  const raw = String(process.env.ADMIN_SESSION_TTL_HOURS ?? '').trim()
  const hours = raw ? Number(raw) : 12
  const safeHours = Number.isFinite(hours) && hours >= 0 ? hours : 12
  return Math.min(7 * DAY_MS, Math.max(60 * 60 * 1000, Math.floor(safeHours * 60 * 60 * 1000)))
}

function isSessionActive(session, user, now = Date.now()) {
  if (!session?.userId) return false
  const created = dateMs(session.createdAt)
  if (!created) return false
  const isAdminSession = session.adminSession === true || isAdminUser(user)
  const age = now - created
  return age >= 0 && age <= (isAdminSession ? adminSessionTtlMs() : SESSION_TTL)
}

function dateMs(value) {
  const time = new Date(value).getTime()
  return Number.isFinite(time) ? time : 0
}

function dayKey(value) {
  const time = dateMs(value)
  return time ? new Date(time).toISOString().slice(0, 10) : null
}

function isLinkExpired(model) {
  if (!model?.shareExpiresAt) return false
  const time = new Date(model.shareExpiresAt).getTime()
  return Number.isFinite(time) && time < Date.now()
}

function isLinkAlive(model, owner = null) {
  return Boolean(
    model
    && model.shareToken
    && !model.shareRevokedAt
    && !model.deletedAt
    && !isLinkExpired(model)
    && !owner?.blocked,
  )
}

function forEachModelStorageFile(model, callback) {
  const visit = (data) => {
    if (!data) return
    if (data.storedName) callback(data.storedName, Number(data.size) || 0)
    for (const part of data.parts || []) {
      if (part?.storedName) callback(part.storedName, Number(part.size) || 0)
    }
    if (data.stones?.storedName) callback(data.stones.storedName, Number(data.stones.size) || 0)
    for (const item of data.viewFrames?.files || []) {
      if (item?.storedName) callback(item.storedName, Number(item?.size) || 0)
    }
  }
  visit(model)
  for (const version of Array.isArray(model?.versions) ? model.versions : []) {
    if (version && typeof version === 'object') visit(version)
  }
}

function modelStorageBytes(model) {
  const seen = new Set()
  let total = 0
  forEachModelStorageFile(model, (name, size) => {
    if (seen.has(name)) return
    seen.add(name)
    total += size
  })
  return total
}

function modelStoredFiles(model) {
  const files = new Set()
  forEachModelStorageFile(model, (name) => {
    if (name) files.add(name)
  })
  return [...files]
}

function modelCountsFor(model) {
  if (!model || typeof model !== 'object') {
    return { views: 0, downloads: 0, comments: 0, visitors: 0 }
  }
  const events = Array.isArray(model.events) ? model.events : []
  const metrics = model.metrics && typeof model.metrics === 'object' && !Array.isArray(model.metrics)
    ? model.metrics
    : null
  const metricNumber = (key) => {
    if (!metrics || metrics[key] === undefined || metrics[key] === null) return null
    const value = Number(metrics[key])
    return Number.isFinite(value) ? Math.max(0, Math.floor(value)) : null
  }
  const eventViews = events.filter((event) => event?.type === 'view').length
  const eventDownloads = events.filter((event) => event?.type === 'download-model' || event?.type === 'download-card').length
  const visibleComments = (Array.isArray(model.comments) ? model.comments : [])
    .filter((comment) => !comment?.hidden)
    .length
  const metricViews = metricNumber('views')
  const metricDownloadsModel = metricNumber('downloadsModel')
  const metricDownloadsCard = metricNumber('downloadsCard')
  const metricComments = metricNumber('comments')
  return {
    views: metricViews !== null ? metricViews : eventViews,
    downloads: metricDownloadsModel !== null || metricDownloadsCard !== null
      ? (metricDownloadsModel || 0) + (metricDownloadsCard || 0)
      : eventDownloads,
    comments: metricComments !== null ? metricComments : visibleComments,
    visitors: Object.keys(model.visitors || {}).length,
  }
}

function isTwoFactorEnabled(user) {
  return Boolean(user?.twoFactorEnabledAt && (user.twoFactorSecret || user.twoFactorMethod === 'email'))
}

function safeModelTags(model) {
  if (!Array.isArray(model?.tags)) return []
  const tags = []
  const seen = new Set()
  for (const item of model.tags) {
    if (typeof item !== 'string') continue
    const tag = item.trim().slice(0, 40)
    if (!tag) continue
    const key = tag.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    tags.push(tag)
    if (tags.length >= 20) break
  }
  return tags
}

function parsePaging(req, defaultLimit = 25, maxLimit = 100) {
  const page = Math.max(1, Math.floor(Number(req.query.page) || 1))
  const limit = Math.min(maxLimit, Math.max(1, Math.floor(Number(req.query.limit) || defaultLimit)))
  return { page, limit }
}

function paginate(items, page, limit) {
  const total = items.length
  const pages = Math.max(1, Math.ceil(total / limit))
  const safePage = Math.min(page, pages)
  const start = (safePage - 1) * limit
  return { items: items.slice(start, start + limit), total, page: safePage, pages, limit }
}

function safeUserRow(user, stats = {}, sessionsCount = 0) {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    createdAt: user.createdAt || null,
    emailVerified: Boolean(user.emailVerified),
    isAdmin: isAdminUser(user),
    isOwner: isOwnerUser(user),
    isDemo: isDemoUser(user),
    blocked: Boolean(user.blocked),
    blockedAt: user.blockedAt || null,
    blockedReason: user.blockedReason || null,
    telegramLinked: Boolean(user.telegramChatId),
    twoFactorEnabled: isTwoFactorEnabled(user),
    modelsCount: stats.models || 0,
    storageBytes: stats.storageBytes || 0,
    views: stats.views || 0,
    comments: stats.comments || 0,
    sessionsCount,
  }
}

function safeModelRow(model, owner) {
  return {
    id: model.id,
    name: model.name,
    fileName: model.fileName,
    size: modelStorageBytes(model),
    partsCount: (model.parts || []).length,
    stats: model.stats || null,
    counts: modelCountsFor(model),
    tags: safeModelTags(model),
    ownerId: model.ownerId,
    ownerName: owner?.name || model.ownerName || '',
    ownerEmail: owner?.email || '',
    createdAt: model.createdAt || null,
    updatedAt: model.updatedAt || null,
    deletedAt: model.deletedAt || null,
    shareAlive: isLinkAlive(model, owner),
    shareHasPassword: Boolean(model.sharePasswordHash),
    shareDownloadsDisabled: Boolean(model.shareDownloadsDisabled),
    shareExpiresAt: model.shareExpiresAt || null,
    demoProtected: Boolean(owner && isDemoUser(owner)),
  }
}

function classifyDevice(userAgent) {
  const ua = String(userAgent || '')
  if (/bot|crawler|spider|slurp|bingpreview|headless/i.test(ua)) return 'bot'
  if (/iPad|Tablet/i.test(ua) || (/Android/i.test(ua) && !/Mobile/i.test(ua))) return 'tablet'
  if (/Mobi|iPhone|iPod|Android.*Mobile|Windows Phone/i.test(ua)) return 'mobile'
  if (!ua) return 'other'
  return 'desktop'
}

function addAudit(req, action, target = {}, meta = {}) {
  if (!Array.isArray(db.auditLog)) db.auditLog = []
  const entry = {
    id: crypto.randomUUID(),
    at: new Date().toISOString(),
    adminId: req.user.id,
    adminEmail: req.user.email,
    action,
    targetType: target.type || null,
    targetId: target.id || null,
    targetLabel: target.label ? String(target.label).slice(0, 200) : null,
    meta: meta && typeof meta === 'object' ? meta : {},
    ip: req.ip || null,
  }
  db.auditLog.push(entry)
  if (db.auditLog.length > 5000) db.auditLog.splice(0, db.auditLog.length - 5000)
  return entry
}

async function persistNow() {
  save()
  await flushRemoteSave()
}

function safeAuditRow(entry) {
  return {
    id: entry?.id || null,
    at: entry?.at || null,
    adminId: entry?.adminId || null,
    adminEmail: entry?.adminEmail || null,
    action: entry?.action || '',
    targetType: entry?.targetType || null,
    targetId: entry?.targetId || null,
    targetLabel: entry?.targetLabel || null,
    meta: entry?.meta && typeof entry.meta === 'object' ? entry.meta : {},
    ip: entry?.ip || null,
  }
}

function nonNegativeInt(value, fallback = 0) {
  const number = Number(value)
  return Number.isFinite(number) && number >= 0 ? Math.floor(number) : fallback
}

function isProductionLike() {
  return process.env.NODE_ENV === 'production'
    || Boolean(process.env.RENDER)
    || Boolean(process.env.RENDER_EXTERNAL_URL)
}

function envFlag(name, fallback) {
  const raw = String(process.env[name] ?? '').trim().toLowerCase()
  if (!raw) return fallback
  if (['1', 'true', 'yes', 'on'].includes(raw)) return true
  if (['0', 'false', 'no', 'off'].includes(raw)) return false
  return fallback
}

function demoReadonlyEnabled() {
  const raw = String(process.env.DEMO_READONLY ?? '').trim()
  return raw === '1' || (raw !== '0' && isProductionLike())
}

function appVersion() {
  const fromEnv = String(process.env.APP_VERSION || '').trim()
  if (fromEnv) return fromEnv.slice(0, 64)
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(APP_ROOT, 'package.json'), 'utf8'))
    return String(pkg.version || '0.0.0').slice(0, 64)
  } catch {
    return '0.0.0'
  }
}

function appCommit() {
  const raw = process.env.GIT_SHA
    || process.env.GIT_COMMIT
    || process.env.COMMIT_SHA
    || process.env.RENDER_GIT_COMMIT
    || process.env.SOURCE_VERSION
    || process.env.VERCEL_GIT_COMMIT_SHA
    || ''
  return String(raw).trim().slice(0, 64) || 'unknown'
}

function fallbackEmailProvider() {
  const disabledRaw = String(process.env.EMAIL_ENABLED ?? '').trim().toLowerCase()
  if (['false', '0', 'off'].includes(disabledRaw)) return 'none'
  if (isSmtpConfigured()) return 'smtp'
  if (isResendConfigured()) return 'resend'
  if (canDeliverEmail()) return 'dev'
  return 'none'
}

function buildFallbackDiagnostics(metrics = {}) {
  const now = Date.now()
  const users = Array.isArray(db.users) ? db.users : []
  const models = Array.isArray(db.models) ? db.models : []
  const activeModels = models.filter((model) => !model.deletedAt)
  const pendingState = db.pendingUploads && typeof db.pendingUploads === 'object' ? db.pendingUploads : {}
  const pendingEntries = Object.values(pendingState).filter((item) => item && typeof item === 'object')
  const pendingUploads = {
    count: pendingEntries.length,
    bytes: pendingEntries.reduce((sum, item) => sum + Math.max(0, Number(item.size) || 0), 0),
  }
  const retentionRaw = Number(process.env.DELETED_MODEL_RETENTION_DAYS)
  const retentionDays = Number.isFinite(retentionRaw) && retentionRaw >= 1 ? Math.floor(retentionRaw) : 30
  const cutoff = now - retentionDays * DAY_MS
  const deletedDue = models.filter((model) => {
    if (!model.deletedAt) return false
    const time = dateMs(model.deletedAt)
    return time > 0 && time < cutoff
  }).length
  const modelsBytes = activeModels.reduce((sum, model) => sum + modelStorageBytes(model), 0)
  let portfolioWorksBytes = 0
  for (const user of users) {
    for (const work of Array.isArray(user?.portfolioWorks) ? user.portfolioWorks : []) {
      portfolioWorksBytes += Math.max(0, Number(work?.size) || 0)
    }
  }
  const startedAt = Number(metrics?.startedAt)
  const uptimeSec = Number.isFinite(startedAt) && startedAt > 0
    ? Math.max(0, Math.round((now - startedAt) / 1000))
    : Math.max(0, Math.round(process.uptime()))
  const provider = fallbackEmailProvider()
  return {
    version: appVersion(),
    commit: appCommit(),
    uptimeSec,
    db: { configured: Boolean(pgConfigured), ok: pgConfigured ? Boolean(isPgReady()) : true },
    files: { backend: getFileStorageBackend(), s3Configured: isS3Configured() },
    pendingUploads,
    deletedDue,
    storage: { modelsBytes, portfolioWorks: portfolioWorksBytes, totalBytes: modelsBytes + portfolioWorksBytes },
    integrations: {
      emailConfigured: provider !== 'none' && canDeliverEmail(),
      emailProvider: provider,
      telegramConfigured: isTelegramConfigured(),
      admin2faRequired: envFlag('ADMIN_2FA_REQUIRED', isProductionLike()),
      registration2faRequired: envFlag('REGISTRATION_2FA_REQUIRED', isProductionLike()),
      demoReadonly: demoReadonlyEnabled(),
    },
  }
}

function normalizeDiagnostics(raw, metrics = {}) {
  const fallback = buildFallbackDiagnostics(metrics)
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null
  if (!src) return fallback
  const dbSrc = src.db && typeof src.db === 'object' && !Array.isArray(src.db) ? src.db : {}
  const filesSrc = src.files && typeof src.files === 'object' && !Array.isArray(src.files) ? src.files : {}
  const pendingSrc = src.pendingUploads && typeof src.pendingUploads === 'object' && !Array.isArray(src.pendingUploads) ? src.pendingUploads : {}
  const storageSrc = src.storage && typeof src.storage === 'object' && !Array.isArray(src.storage) ? src.storage : {}
  const intSrc = src.integrations && typeof src.integrations === 'object' && !Array.isArray(src.integrations) ? src.integrations : {}
  const mergeBool = (value, fallbackValue) => (typeof value === 'boolean' ? value : fallbackValue)
  const backend = ['s3', 'postgres', 'local'].includes(filesSrc.backend) ? filesSrc.backend : fallback.files.backend
  const providerRaw = String(intSrc.emailProvider ?? '').trim().toLowerCase()
  const provider = /^[a-z0-9_-]{1,24}$/.test(providerRaw) ? providerRaw : fallback.integrations.emailProvider
  const version = String(src.version ?? fallback.version).trim().slice(0, 64) || fallback.version
  const commit = src.commit === null
    ? null
    : (typeof src.commit === 'string' ? src.commit.trim().slice(0, 64) : fallback.commit)
  return {
    version,
    commit,
    uptimeSec: nonNegativeInt(src.uptimeSec, fallback.uptimeSec),
    db: {
      configured: mergeBool(dbSrc.configured, fallback.db.configured),
      ok: mergeBool(dbSrc.ok, fallback.db.ok),
    },
    files: {
      backend,
      s3Configured: mergeBool(filesSrc.s3Configured, fallback.files.s3Configured),
    },
    pendingUploads: {
      count: nonNegativeInt(pendingSrc.count, fallback.pendingUploads.count),
      bytes: nonNegativeInt(pendingSrc.bytes, fallback.pendingUploads.bytes),
    },
    deletedDue: nonNegativeInt(src.deletedDue, fallback.deletedDue),
    storage: {
      modelsBytes: nonNegativeInt(storageSrc.modelsBytes, fallback.storage.modelsBytes),
      portfolioWorks: nonNegativeInt(storageSrc.portfolioWorks, fallback.storage.portfolioWorks),
      totalBytes: nonNegativeInt(storageSrc.totalBytes, fallback.storage.totalBytes),
    },
    integrations: {
      emailConfigured: mergeBool(intSrc.emailConfigured, fallback.integrations.emailConfigured),
      emailProvider: provider,
      telegramConfigured: mergeBool(intSrc.telegramConfigured, fallback.integrations.telegramConfigured),
      admin2faRequired: mergeBool(intSrc.admin2faRequired, fallback.integrations.admin2faRequired),
      registration2faRequired: mergeBool(intSrc.registration2faRequired, fallback.integrations.registration2faRequired),
      demoReadonly: mergeBool(intSrc.demoReadonly, fallback.integrations.demoReadonly),
    },
  }
}

function resolveDiagnostics(getDiagnostics, metrics) {
  if (typeof getDiagnostics === 'function') {
    try {
      return normalizeDiagnostics(getDiagnostics(), metrics)
    } catch {
      // fall through to the safe local fallback
    }
  }
  return buildFallbackDiagnostics(metrics)
}

function resolveAdminSessionExpiresAt(req, callback) {
  if (typeof callback === 'function') {
    try {
      const raw = callback(req)
      const value = typeof raw === 'number'
        ? raw
        : (raw instanceof Date ? raw.getTime() : (typeof raw === 'string' && raw.trim() ? Date.parse(raw) : NaN))
      if (Number.isFinite(value) && value > 0) return value
    } catch {
      // fall through to the session-based fallback
    }
  }
  const session = req?.session
  const created = dateMs(session?.createdAt)
  if (!created) return null
  const admin = session?.adminSession === true || isAdminUser(req?.user)
  return created + (admin ? adminSessionTtlMs() : SESSION_TTL)
}

function buildOverview({ metrics, streamCounts, req = null, getDiagnostics, adminSessionExpiresAt }) {
  const now = Date.now()
  const users = Array.isArray(db.users) ? db.users : []
  const models = Array.isArray(db.models) ? db.models : []
  const activeModels = models.filter((model) => !model.deletedAt)
  const usersById = new Map(users.map((user) => [user.id, user]))
  const activeSessions = Object.values(db.sessions || {}).filter((session) => (
    isSessionActive(session, usersById.get(session?.userId), now)
  )).length
  const diagnostics = resolveDiagnostics(getDiagnostics, metrics)

  let views = 0
  let downloads = 0
  let comments = 0
  let visitors = 0
  let storageBytes = 0
  let activeLinks = 0
  let passwordLinks = 0
  for (const model of activeModels) {
    const counts = modelCountsFor(model)
    views += counts.views
    downloads += counts.downloads
    comments += counts.comments
    visitors += counts.visitors
    storageBytes += modelStorageBytes(model)
    if (isLinkAlive(model, usersById.get(model.ownerId))) {
      activeLinks += 1
      if (model.sharePasswordHash) passwordLinks += 1
    }
  }
  const portfolioWorks = users.reduce(
    (sum, user) => sum + (Array.isArray(user.portfolioWorks) ? user.portfolioWorks.length : 0),
    0,
  )

  const recentUsers = [...users]
    .sort((a, b) => dateMs(b.createdAt) - dateMs(a.createdAt))
    .slice(0, 5)
    .map((user) => ({
      id: user.id,
      email: user.email,
      name: user.name,
      createdAt: user.createdAt || null,
      isAdmin: isAdminUser(user),
      blocked: Boolean(user.blocked),
    }))
  const ownerById = new Map(users.map((user) => [user.id, user]))
  const recentModels = [...models]
    .sort((a, b) => dateMs(b.createdAt) - dateMs(a.createdAt))
    .slice(0, 5)
    .map((model) => ({
      id: model.id,
      name: model.name,
      ownerId: model.ownerId,
      ownerName: ownerById.get(model.ownerId)?.name || model.ownerName || '',
      size: modelStorageBytes(model),
      createdAt: model.createdAt || null,
      deletedAt: model.deletedAt || null,
    }))
  const streamSnapshot = typeof streamCounts === 'function' ? streamCounts() : {}

  return {
    generatedAt: new Date().toISOString(),
    users: {
      total: users.length,
      new7d: users.filter((user) => dateMs(user.createdAt) >= now - 7 * DAY_MS).length,
      new30d: users.filter((user) => dateMs(user.createdAt) >= now - 30 * DAY_MS).length,
      verified: users.filter((user) => user.emailVerified).length,
      telegram: users.filter((user) => user.telegramChatId).length,
      admins: users.filter((user) => isAdminUser(user)).length,
      blocked: users.filter((user) => user.blocked).length,
      sessions: activeSessions,
    },
    models: {
      active: activeModels.length,
      deleted: models.length - activeModels.length,
      publicLinks: activeLinks,
      passwordLinks,
      portfolioWorks,
      storageBytes,
    },
    engagement: { views, downloads, comments, visitors },
    recentUsers,
    recentModels,
    system: {
      storage: pgConfigured ? (isPgReady() ? 'postgres' : 'degraded') : 'local',
      db: pgConfigured ? (isPgReady() ? 'ok' : 'degraded') : 'local',
      files: getFileStorageBackend(),
      storageBackend: diagnostics.files.backend,
      version: diagnostics.version,
      commit: diagnostics.commit,
      uptimeSec: diagnostics.uptimeSec ?? Math.round((Date.now() - metrics.startedAt) / 1000),
      memoryRssBytes: process.memoryUsage().rss,
      streams: streamSnapshot,
      metrics: {
        requests: metrics.requests,
        apiRequests: metrics.apiRequests,
        errors: metrics.errors,
        apiErrors: metrics.apiErrors,
        byStatus: metrics.byStatus,
      },
      auditEntries: Array.isArray(db.auditLog) ? db.auditLog.length : 0,
      emailConfigured: diagnostics.integrations.emailConfigured,
      emailProvider: diagnostics.integrations.emailProvider,
      telegramConfigured: diagnostics.integrations.telegramConfigured,
      s3Configured: diagnostics.files.s3Configured,
      integrations: { ...diagnostics.integrations },
      adminSessionExpiresAt: resolveAdminSessionExpiresAt(req, adminSessionExpiresAt),
      pendingUploads: { ...diagnostics.pendingUploads },
      deletedDue: diagnostics.deletedDue,
    },
  }
}

function buildAnalytics(days) {
  const now = Date.now()
  const today = new Date()
  const todayStart = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate())
  const startMs = todayStart - (days - 1) * DAY_MS
  const buckets = new Map()
  const series = []
  for (let index = 0; index < days; index++) {
    const key = new Date(startMs + index * DAY_MS).toISOString().slice(0, 10)
    const row = { date: key, users: 0, models: 0, views: 0, downloads: 0, comments: 0, events: 0 }
    buckets.set(key, row)
    series.push(row)
  }

  for (const user of db.users || []) {
    const key = dayKey(user.createdAt)
    const row = key ? buckets.get(key) : null
    if (row) row.users += 1
  }
  for (const model of db.models || []) {
    const createdKey = dayKey(model.createdAt)
    const createdRow = createdKey ? buckets.get(createdKey) : null
    if (createdRow) createdRow.models += 1
    for (const event of model.events || []) {
      const time = dateMs(event.at)
      if (!time || time < startMs || time > todayStart + DAY_MS - 1) continue
      const row = buckets.get(dayKey(event.at))
      if (!row) continue
      row.events += 1
      if (event.type === 'view') row.views += 1
      else if (event.type === 'download-model' || event.type === 'download-card') row.downloads += 1
      else if (event.type === 'comment') row.comments += 1
    }
  }

  const totals = series.reduce(
    (acc, row) => {
      acc.users += row.users
      acc.models += row.models
      acc.views += row.views
      acc.downloads += row.downloads
      acc.comments += row.comments
      acc.events += row.events
      return acc
    },
    { users: 0, models: 0, views: 0, downloads: 0, comments: 0, events: 0 },
  )

  const ownerById = new Map((db.users || []).map((user) => [user.id, user]))
  const topModels = (db.models || [])
    .filter((model) => !model.deletedAt)
    .map((model) => {
      const counts = modelCountsFor(model)
      const owner = ownerById.get(model.ownerId)
      return {
        id: model.id,
        name: model.name,
        ownerId: model.ownerId,
        ownerName: owner?.name || model.ownerName || '',
        ownerEmail: owner?.email || '',
        views: counts.views,
        downloads: counts.downloads,
        comments: counts.comments,
        visitors: counts.visitors,
        storageBytes: modelStorageBytes(model),
        createdAt: model.createdAt || null,
      }
    })
    .sort((a, b) => (b.views + b.downloads * 2 + b.comments * 2) - (a.views + a.downloads * 2 + a.comments * 2))
    .slice(0, 10)

  const designerStats = new Map()
  for (const model of db.models || []) {
    if (model.deletedAt) continue
    const current = designerStats.get(model.ownerId) || { models: 0, views: 0, downloads: 0, comments: 0, storageBytes: 0 }
    const counts = modelCountsFor(model)
    current.models += 1
    current.views += counts.views
    current.downloads += counts.downloads
    current.comments += counts.comments
    current.storageBytes += modelStorageBytes(model)
    designerStats.set(model.ownerId, current)
  }
  const topDesigners = [...designerStats.entries()]
    .map(([ownerId, stats]) => {
      const owner = ownerById.get(ownerId)
      return {
        id: ownerId,
        name: owner?.name || '',
        email: owner?.email || '',
        ...stats,
      }
    })
    .sort((a, b) => (b.views + b.models * 5) - (a.views + a.models * 5))
    .slice(0, 8)

  const deviceCounts = { desktop: 0, mobile: 0, tablet: 0, bot: 0, other: 0 }
  const referrerCounts = new Map()
  for (const model of db.models || []) {
    for (const visitor of Object.values(model.visitors || {})) {
      deviceCounts[classifyDevice(visitor.userAgent)] += 1
      let source = 'Прямые переходы'
      if (visitor.referrer) {
        try {
          source = new URL(visitor.referrer).hostname.replace(/^www\./, '') || source
        } catch {
          source = 'Другое'
        }
      }
      referrerCounts.set(source, (referrerCounts.get(source) || 0) + 1)
    }
  }
  const devices = Object.entries(deviceCounts)
    .map(([device, count]) => ({ device, count }))
    .filter((item) => item.count > 0)
  const referrers = [...referrerCounts.entries()]
    .map(([source, count]) => ({ source, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 8)

  return {
    generatedAt: new Date(now).toISOString(),
    days,
    range: {
      from: new Date(startMs).toISOString().slice(0, 10),
      to: new Date(todayStart).toISOString().slice(0, 10),
    },
    series,
    totals,
    topModels,
    topDesigners,
    devices,
    referrers,
  }
}

function collectUserStats() {
  const stats = new Map()
  for (const model of db.models || []) {
    const current = stats.get(model.ownerId) || { models: 0, storageBytes: 0, views: 0, comments: 0 }
    const counts = modelCountsFor(model)
    current.views += counts.views
    if (!model.deletedAt) {
      current.models += 1
      current.storageBytes += modelStorageBytes(model)
      current.comments += counts.comments
    }
    stats.set(model.ownerId, current)
  }
  const usersById = new Map((db.users || []).map((user) => [user.id, user]))
  const now = Date.now()
  const sessionsByUser = new Map()
  for (const session of Object.values(db.sessions || {})) {
    if (!isSessionActive(session, usersById.get(session?.userId), now)) continue
    sessionsByUser.set(session.userId, (sessionsByUser.get(session.userId) || 0) + 1)
  }
  return { stats, sessionsByUser }
}

function userMatchesFilter(user, filter, stats) {
  switch (filter) {
    case 'blocked':
      return Boolean(user.blocked)
    case 'unverified':
      return user.emailVerified !== true
    case 'no_2fa':
      return !isTwoFactorEnabled(user)
    case 'admins':
      return isAdminUser(user)
    case 'telegram':
      return Boolean(user.telegramChatId)
    case 'demo':
      return isDemoUser(user)
    case 'with_models':
      return (stats?.models || 0) > 0
    case 'eligible':
      return user.emailVerified === true && !isAdminUser(user) && !isDemoUser(user) && !user.blocked
    default:
      return true
  }
}

function buildUserSegments(users, stats) {
  const segments = {
    all: users.length,
    blocked: 0,
    unverified: 0,
    no_2fa: 0,
    admins: 0,
    telegram: 0,
    demo: 0,
    with_models: 0,
    eligible: 0,
  }
  for (const user of users) {
    if (user.blocked) segments.blocked += 1
    if (user.emailVerified !== true) segments.unverified += 1
    if (!isTwoFactorEnabled(user)) segments.no_2fa += 1
    if (isAdminUser(user)) segments.admins += 1
    if (user.telegramChatId) segments.telegram += 1
    if (isDemoUser(user)) segments.demo += 1
    if ((stats.get(user.id)?.models || 0) > 0) segments.with_models += 1
    if (user.emailVerified === true && !isAdminUser(user) && !isDemoUser(user) && !user.blocked) segments.eligible += 1
  }
  return segments
}

function sortAdminUsers(users, sort, stats) {
  const nameValue = (user) => String(user.name || user.email || '').trim().toLowerCase()
  const newest = (a, b) => (dateMs(b.createdAt) - dateMs(a.createdAt))
    || nameValue(a).localeCompare(nameValue(b))
    || String(a.id || '').localeCompare(String(b.id || ''))
  switch (sort) {
    case 'oldest':
      return users.sort((a, b) => (dateMs(a.createdAt) - dateMs(b.createdAt))
        || nameValue(a).localeCompare(nameValue(b))
        || String(a.id || '').localeCompare(String(b.id || '')))
    case 'name':
      return users.sort((a, b) => nameValue(a).localeCompare(nameValue(b), 'ru')
        || (dateMs(b.createdAt) - dateMs(a.createdAt)))
    case 'models':
      return users.sort((a, b) => ((stats.get(b.id)?.models || 0) - (stats.get(a.id)?.models || 0)) || newest(a, b))
    case 'newest':
    default:
      return users.sort(newest)
  }
}

function parseAuditTime(value, endOfDay = false) {
  if (value === undefined || value === null) return null
  const raw = String(value).trim()
  if (!raw) return null
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw)
  if (dateOnly) {
    const year = Number(dateOnly[1])
    const month = Number(dateOnly[2])
    const day = Number(dateOnly[3])
    const time = Date.UTC(
      year,
      month - 1,
      day,
      endOfDay ? 23 : 0,
      endOfDay ? 59 : 0,
      endOfDay ? 59 : 0,
      endOfDay ? 999 : 0,
    )
    const check = new Date(time)
    if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null
    return time
  }
  const isoMatch = /^(\d{4})-(\d{2})-(\d{2})[T ]/.exec(raw)
  if (!isoMatch) return null
  const year = Number(isoMatch[1])
  const month = Number(isoMatch[2])
  const day = Number(isoMatch[3])
  const check = new Date(Date.UTC(year, month - 1, day))
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null
  const normalized = raw.includes(' ') && !raw.includes('T') ? raw.replace(' ', 'T') : raw
  const time = Date.parse(normalized)
  return Number.isFinite(time) ? time : null
}

function parseAuditFilters(query = {}) {
  const action = String(query.action || '').trim().slice(0, 100)
  const q = String(query.q || '').trim().toLowerCase().slice(0, 100)
  const adminId = String(query.adminId || '').trim().slice(0, 100)
  const fromRaw = String(query.from || '').trim().slice(0, 64)
  const toRaw = String(query.to || '').trim().slice(0, 64)
  const fromMs = parseAuditTime(fromRaw, false)
  const toMs = parseAuditTime(toRaw, true)
  return { action, q, adminId, fromMs, toMs, fromRaw, toRaw }
}

function filterAuditEntries(entries, filters) {
  const { action, q, adminId, fromMs, toMs } = filters
  return entries.filter((entry) => {
    if (action && String(entry?.action || '').toLowerCase() !== action.toLowerCase()) return false
    if (adminId && String(entry?.adminId || '') !== adminId) return false
    if (q) {
      const haystack = `${entry?.adminEmail || ''} ${entry?.targetLabel || ''} ${entry?.targetId || ''} ${entry?.action || ''}`.toLowerCase()
      if (!haystack.includes(q)) return false
    }
    if (fromMs !== null || toMs !== null) {
      const time = dateMs(entry?.at)
      if (!time) return false
      if (fromMs !== null && time < fromMs) return false
      if (toMs !== null && time > toMs) return false
    }
    return true
  })
}

function csvCell(value) {
  let text = ''
  if (value !== null && value !== undefined) {
    if (typeof value === 'string') text = value
    else if (typeof value === 'object') {
      try {
        text = JSON.stringify(value)
      } catch {
        text = ''
      }
    } else {
      text = String(value)
    }
  }
  if (text === undefined || text === null) text = ''
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`
  if (/[",\r\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`
  return text
}

export function createAdminRouter({
  metrics,
  streamCounts,
  closeUserStreams = () => {},
  closeOwnerModelStreams = () => {},
  closeModelStreams = () => {},
  checkRateLimit,
  revokeUserSecrets = () => {},
  isModelUploadBusy = () => false,
  getDiagnostics,
  runMaintenance,
  sendAdminTestEmail,
  adminSessionExpiresAt,
}) {
  const router = express.Router()

  const writeLimit = (req, res, next) => {
    if (!checkRateLimit(`admin-write:${req.user.id}`, 60, 60 * 1000)) {
      return res.status(429).json({ error: 'rate_limited', message: 'Слишком много действий. Попробуйте позже.' })
    }
    next()
  }

  const revokeAllUserSessions = (target) => {
    let revokedSessions = 0
    for (const [token, session] of Object.entries(db.sessions || {})) {
      if (session?.userId === target.id) {
        if (isSessionActive(session, target)) revokedSessions += 1
        delete db.sessions[token]
      }
    }
    revokeUserSecrets(target)
    closeUserStreams(target.id)
    for (const model of db.models || []) {
      if (model.ownerId === target.id) closeOwnerModelStreams(model.id)
    }
    return revokedSessions
  }

  router.get('/overview', (req, res) => {
    res.json(buildOverview({
      metrics,
      streamCounts,
      req,
      getDiagnostics,
      adminSessionExpiresAt,
    }))
  })

  router.get('/diagnostics', (req, res) => {
    res.json(resolveDiagnostics(getDiagnostics, metrics))
  })

  router.post('/diagnostics/test-email', writeLimit, async (req, res) => {
    if (!checkRateLimit(`admin-test-email:${req.user.id}`, 5, 10 * 60 * 1000)) {
      return res.status(429).json({ error: 'rate_limited', message: 'Слишком часто. Попробуйте позже.' })
    }
    if (typeof sendAdminTestEmail !== 'function') {
      return res.status(503).json({ error: 'email_not_configured', message: 'Почта не настроена' })
    }
    let sendError = null
    try {
      await sendAdminTestEmail(req.user)
    } catch (error) {
      sendError = error
    }
    if (sendError) {
      const message = String(sendError?.message || '')
      const notConfigured = /email_not_configured|not\s*configured|disabled/i.test(message)
      const code = notConfigured ? 'email_not_configured' : 'email_send_failed'
      addAudit(req, 'admin.test_email_failed', { type: 'user', id: req.user.id, label: req.user.email }, {
        delivered: false,
        error: code,
      })
      try {
        await persistNow()
      } catch {
        // ошибка сохранения аудита не должна скрывать результат отправки
      }
      if (notConfigured) {
        return res.status(503).json({ error: 'email_not_configured', message: 'Почта не настроена' })
      }
      return res.status(502).json({ error: 'email_send_failed', message: 'Не удалось отправить тестовое письмо. Проверьте настройки почты.' })
    }
    addAudit(req, 'admin.test_email', { type: 'user', id: req.user.id, label: req.user.email }, {
      delivered: true,
      to: req.user.email,
    })
    try {
      await persistNow()
    } catch {
      // письмо уже отправлено; ошибка сохранения аудита не должна превращать успех в 502
    }
    return res.json({ ok: true, to: req.user.email })
  })

  router.post('/maintenance/purge', writeLimit, async (req, res) => {
    let result
    if (typeof runMaintenance === 'function') {
      try {
        result = await runMaintenance('purge')
      } catch {
        return res.status(502).json({ error: 'maintenance_failed', message: 'Не удалось выполнить обслуживание' })
      }
    } else {
      result = { ok: true, purgedModels: 0, deletedFiles: 0, clearedPending: 0 }
    }
    const counts = {
      purgedModels: nonNegativeInt(result?.purgedModels, 0),
      deletedFiles: nonNegativeInt(result?.deletedFiles, 0),
      clearedPending: nonNegativeInt(result?.clearedPending ?? result?.purgedPendingUploads, 0),
    }
    addAudit(req, 'admin.maintenance_purge', { type: 'system', label: 'purge' }, counts)
    await persistNow()
    res.json({ ok: true, ...counts })
  })

  router.get('/analytics', (req, res) => {
    const allowed = [7, 30, 90]
    const requested = Number(req.query.days)
    const days = allowed.includes(requested) ? requested : 7
    res.json(buildAnalytics(days))
  })

  router.get('/users', (req, res) => {
    const { page, limit } = parsePaging(req, 25, 100)
    const query = String(req.query.q || '').trim().toLowerCase().slice(0, 100)
    const filterRaw = String(req.query.filter || '').trim().toLowerCase()
    const activeFilter = USER_FILTERS.has(filterRaw) ? filterRaw : ''
    const sortRaw = String(req.query.sort || '').trim().toLowerCase()
    const activeSort = USER_SORTS.has(sortRaw) ? sortRaw : 'newest'
    const { stats, sessionsByUser } = collectUserStats()
    const allUsers = Array.isArray(db.users) ? db.users : []
    const segments = buildUserSegments(allUsers, stats)
    let users = allUsers.filter((user) => !activeFilter || userMatchesFilter(user, activeFilter, stats.get(user.id)))
    if (query) {
      users = users.filter((user) => `${user.email || ''} ${user.name || ''} ${user.id || ''}`.toLowerCase().includes(query))
    }
    sortAdminUsers(users, activeSort, stats)
    const result = paginate(users, page, limit)
    res.json({
      users: result.items.map((user) => safeUserRow(user, stats.get(user.id), sessionsByUser.get(user.id) || 0)),
      total: result.total,
      page: result.page,
      pages: result.pages,
      limit: result.limit,
      query,
      filter: activeFilter || null,
      sort: activeSort,
      segments,
    })
  })

  router.get('/users/:id/sessions', (req, res) => {
    const target = (db.users || []).find((user) => user.id === req.params.id)
    if (!target) return res.status(404).json({ error: 'not_found', message: 'Пользователь не найден' })
    const now = Date.now()
    const currentHash = String(req.session?.token || req.sessionToken || '')
    const sessions = []
    for (const [key, session] of Object.entries(db.sessions || {})) {
      if (session?.userId !== target.id) continue
      if (!isSessionActive(session, target, now)) continue
      const isAdminSession = session.adminSession === true || isAdminUser(target)
      const created = dateMs(session.createdAt)
      const prefix = String(key).slice(0, 8)
      sessions.push({
        id: prefix,
        idPrefix: prefix,
        device: classifyDevice(session.userAgent),
        ip: session.ip ? String(session.ip).slice(0, 64) : null,
        createdAt: session.createdAt || null,
        lastSeenAt: session.lastSeenAt || session.createdAt || null,
        current: Boolean(currentHash && String(key) === currentHash),
        twoFactor: Boolean(session.twoFactorAt || session.twoFactor),
        admin: Boolean(isAdminSession),
        expiresAt: created
          ? new Date(created + (isAdminSession ? adminSessionTtlMs() : SESSION_TTL)).toISOString()
          : null,
      })
    }
    sessions.sort((a, b) => dateMs(b.createdAt) - dateMs(a.createdAt))
    res.json({ ok: true, userId: target.id, sessions, total: sessions.length })
  })

  router.get('/models', (req, res) => {
    const { page, limit } = parsePaging(req, 25, 100)
    const query = String(req.query.q || '').trim().toLowerCase().slice(0, 100)
    const ownerId = String(req.query.ownerId || '').trim().slice(0, 100)
    const tag = String(req.query.tag || '').trim().toLowerCase().slice(0, 40)
    const includeDeleted = req.query.includeDeleted === '1' || req.query.includeDeleted === 'true'
    const ownerById = new Map((db.users || []).map((user) => [user.id, user]))
    let models = [...(db.models || [])]
    if (!includeDeleted) models = models.filter((model) => !model.deletedAt)
    if (ownerId) models = models.filter((model) => model.ownerId === ownerId)
    if (tag) {
      models = models.filter((model) => safeModelTags(model).some((item) => item.toLowerCase() === tag))
    }
    if (query) {
      models = models.filter((model) => {
        const owner = ownerById.get(model.ownerId)
        const tagsText = safeModelTags(model).join(' ')
        return `${model.name || ''} ${model.fileName || ''} ${model.ownerName || ''} ${owner?.email || ''} ${model.id || ''} ${tagsText}`.toLowerCase().includes(query)
      })
    }
    models.sort((a, b) => dateMs(b.createdAt) - dateMs(a.createdAt))
    const result = paginate(models, page, limit)
    res.json({
      models: result.items.map((model) => safeModelRow(model, ownerById.get(model.ownerId))),
      total: result.total,
      page: result.page,
      pages: result.pages,
      limit: result.limit,
      query,
      tag: tag || null,
      includeDeleted,
    })
  })

  router.get('/admins', (req, res) => {
    const { sessionsByUser } = collectUserStats()
    const admins = (db.users || [])
      .filter((user) => isAdminUser(user))
      .sort((a, b) => dateMs(a.createdAt) - dateMs(b.createdAt))
      .map((user) => ({
        id: user.id,
        name: user.name || '',
        email: user.email || '',
        createdAt: user.createdAt || null,
        isOwner: isOwnerUser(user),
        isSelf: user.id === req.user.id,
        removable: !isOwnerUser(user) && user.id !== req.user.id,
        twoFactorEnabled: isTwoFactorEnabled(user),
        sessionsCount: sessionsByUser.get(user.id) || 0,
        ownerActive: isOwnerUser(user) && !user.blocked,
      }))
    res.json({
      admins,
      total: admins.length,
      ownerActive: admins.some((admin) => admin.ownerActive),
    })
  })

  router.post('/admins', writeLimit, async (req, res) => {
    const email = String(req.body?.email || '').trim().toLowerCase().slice(0, 254)
    if (!isValidEmailAddress(email)) {
      return res.status(400).json({ error: 'bad_email', message: 'Укажите корректный email' })
    }
    const target = (db.users || []).find((user) => String(user.email || '').toLowerCase() === email)
    if (!target) {
      return res.status(404).json({
        error: 'user_not_found',
        message: 'Пользователь с таким email ещё не зарегистрирован. Попросите его создать аккаунт и повторите.',
      })
    }
    if (isDemoUser(target)) {
      return res.status(400).json({ error: 'demo_protected', message: 'Демо-аккаунт нельзя назначить администратором' })
    }
    if (isAdminUser(target)) {
      return res.status(409).json({ error: 'already_admin', message: 'Этот пользователь уже администратор' })
    }
    if (target.blocked) {
      return res.status(400).json({ error: 'user_blocked', message: 'Нельзя назначить администратором заблокированного пользователя' })
    }
    if (target.emailVerified !== true) {
      return res.status(400).json({ error: 'email_not_verified', message: 'Нельзя назначить администратором пользователя без подтверждённого email' })
    }
    target.isAdmin = true
    for (const session of Object.values(db.sessions || {})) {
      if (session?.userId === target.id) session.adminSession = true
    }
    // У уже открытых SSE-потоков мог истечь старый (длинный) срок — закрываем,
    // чтобы клиент переподключился с админским TTL.
    closeUserStreams(target.id)
    addAudit(req, 'admin.add', { type: 'user', id: target.id, label: target.email }, { email: target.email })
    await persistNow()
    res.json({
      ok: true,
      admin: {
        id: target.id,
        name: target.name || '',
        email: target.email || '',
        createdAt: target.createdAt || null,
        isOwner: false,
        isSelf: target.id === req.user.id,
        removable: target.id !== req.user.id,
      },
    })
  })

  router.delete('/admins/:id', writeLimit, async (req, res) => {
    const target = (db.users || []).find((user) => user.id === req.params.id)
    if (!target) return res.status(404).json({ error: 'not_found', message: 'Пользователь не найден' })
    if (isOwnerUser(target)) {
      return res.status(403).json({ error: 'owner_protected', message: 'Владельца сервиса нельзя снять с роли администратора' })
    }
    if (target.id === req.user.id) {
      return res.status(400).json({ error: 'cannot_modify_self', message: 'Нельзя снять с себя права администратора' })
    }
    if (!isAdminUser(target)) {
      return res.status(400).json({ error: 'not_admin', message: 'Пользователь не является администратором' })
    }
    const remaining = (db.users || []).filter((user) => user.id !== target.id && isAdminUser(user))
    if (remaining.length === 0) {
      return res.status(400).json({ error: 'last_admin', message: 'Нельзя снять последнего администратора' })
    }
    delete target.isAdmin
    const revokedKeys = []
    for (const [token, session] of Object.entries(db.sessions || {})) {
      if (session?.userId === target.id) {
        delete db.sessions[token]
        revokedKeys.push(token)
      }
    }
    revokeUserSecrets(target)
    closeUserStreams(target.id)
    for (const model of db.models || []) {
      if (model.ownerId === target.id) closeOwnerModelStreams(model.id)
    }
    addAudit(req, 'admin.remove', { type: 'user', id: target.id, label: target.email }, { email: target.email, revokedSessions: revokedKeys.length })
    await persistNow()
    res.json({ ok: true, revokedSessions: revokedKeys.length })
  })

  router.get('/audit', (req, res) => {
    const { page, limit } = parsePaging(req, 30, 100)
    const filters = parseAuditFilters(req.query)
    const entries = filterAuditEntries([...(db.auditLog || [])].reverse(), filters)
    const result = paginate(entries, page, limit)
    res.json({
      entries: result.items.map(safeAuditRow),
      total: result.total,
      page: result.page,
      pages: result.pages,
      limit: result.limit,
    })
  })

  router.get('/audit/export', async (req, res) => {
    const filters = parseAuditFilters(req.query)
    const filtered = filterAuditEntries([...(db.auditLog || [])].reverse(), filters)
    const rows = filtered.slice(0, AUDIT_CSV_LIMIT)
    const lines = [AUDIT_CSV_COLUMNS.join(',')]
    for (const entry of rows) {
      const row = safeAuditRow(entry)
      lines.push(AUDIT_CSV_COLUMNS.map((column) => csvCell(column === 'meta' ? row.meta : row[column])).join(','))
    }
    const csv = `\uFEFF${lines.join('\n')}`
    addAudit(req, 'admin.audit_export', { type: 'audit', label: 'csv' }, {
      exported: rows.length,
      truncated: filtered.length > rows.length,
      action: filters.action || null,
      q: filters.q || null,
      adminId: filters.adminId || null,
      from: filters.fromMs !== null ? filters.fromRaw : null,
      to: filters.toMs !== null ? filters.toRaw : null,
    })
    try {
      await persistNow()
    } catch {
      // Экспорт не должен терять CSV из-за ошибки сохранения аудита
    }
    res.setHeader('Content-Type', 'text/csv; charset=utf-8')
    res.setHeader('Content-Disposition', `attachment; filename="jewelcast-audit-${Date.now()}.csv"`)
    res.setHeader('Cache-Control', 'no-store')
    res.status(200).send(csv)
  })

  router.post('/users/bulk', writeLimit, async (req, res) => {
    const action = String(req.body?.action || '').trim()
    if (!BULK_USER_ACTIONS.has(action)) {
      return res.status(400).json({ error: 'bad_action', message: 'Неизвестное массовое действие' })
    }
    const rawIds = req.body?.ids
    if (!Array.isArray(rawIds) || rawIds.length === 0) {
      return res.status(400).json({ error: 'bad_request', message: 'Передайте список ids' })
    }
    if (rawIds.length > 1000) {
      return res.status(400).json({ error: 'too_many_ids', message: 'Слишком много идентификаторов за один раз' })
    }
    const ids = []
    const seen = new Set()
    for (const raw of rawIds) {
      if (typeof raw !== 'string') {
        return res.status(400).json({ error: 'bad_request', message: 'Некорректный список ids' })
      }
      const id = raw.trim()
      if (!id || id.length > 200) {
        return res.status(400).json({ error: 'bad_request', message: 'Некорректный список ids' })
      }
      if (seen.has(id)) continue
      seen.add(id)
      ids.push(id)
    }
    if (ids.length === 0) {
      return res.status(400).json({ error: 'bad_request', message: 'Передайте список ids' })
    }
    if (ids.length > BULK_MAX_IDS) {
      return res.status(400).json({ error: 'too_many_ids', message: 'Максимум 100 пользователей за один раз' })
    }
    const reasonRaw = String(req.body?.reason ?? '').trim().slice(0, 200)
    const blockReason = reasonRaw || 'Нарушение правил сервиса'
    const batchId = crypto.randomUUID()
    const results = []
    let changed = false

    for (const id of ids) {
      try {
        const target = (db.users || []).find((user) => user.id === id)
        if (!target) {
          results.push({ id, ok: false, error: 'not_found', message: 'Пользователь не найден' })
          continue
        }
        if (action === 'revoke_sessions') {
          if (target.id === req.user.id) {
            results.push({ id, ok: false, error: 'cannot_modify_self', message: 'Нельзя завершить текущую сессию через админку' })
            continue
          }
          if (isOwnerUser(target)) {
            results.push({ id, ok: false, error: 'owner_protected', message: 'Сессии владельца сервиса нельзя завершить из панели' })
            continue
          }
          const revokedSessions = revokeAllUserSessions(target)
          addAudit(req, 'user.revoke_sessions', { type: 'user', id: target.id, label: target.email }, {
            revokedSessions,
            bulk: true,
            batchId,
          })
          changed = true
          results.push({ id, ok: true, revokedSessions })
          continue
        }

        const blocked = action === 'block'
        if (target.id === req.user.id) {
          results.push({
            id,
            ok: false,
            error: 'cannot_modify_self',
            message: blocked ? 'Нельзя заблокировать себя' : 'Нельзя разблокировать себя',
          })
          continue
        }
        if (isAdminUser(target)) {
          results.push({ id, ok: false, error: 'cannot_modify_admin', message: 'Нельзя заблокировать администратора' })
          continue
        }
        if (blocked && isDemoUser(target)) {
          results.push({ id, ok: false, error: 'demo_protected', message: 'Демо-аккаунт нельзя заблокировать' })
          continue
        }
        let revokedSessions = 0
        if (blocked) {
          target.blocked = true
          target.blockedAt = new Date().toISOString()
          target.blockedReason = blockReason
          revokedSessions = revokeAllUserSessions(target)
        } else {
          target.blocked = false
          delete target.blockedAt
          delete target.blockedReason
        }
        addAudit(req, blocked ? 'user.block' : 'user.unblock', { type: 'user', id: target.id, label: target.email }, {
          blocked,
          reason: blocked ? target.blockedReason : null,
          revokedSessions,
          bulk: true,
          batchId,
        })
        changed = true
        results.push({ id, ok: true, revokedSessions })
      } catch {
        results.push({ id, ok: false, error: 'internal_error', message: 'Не удалось выполнить действие' })
      }
    }

    if (changed) await persistNow()
    const processed = results.filter((item) => item.ok).length
    const failed = results.length - processed
    res.json({ ok: true, results, processed, failed, total: results.length })
  })

  router.post('/users/:id/block', writeLimit, async (req, res) => {
    if (typeof req.body?.blocked !== 'boolean') {
      return res.status(400).json({ error: 'bad_request', message: 'Нужно передать blocked: true/false' })
    }
    const target = (db.users || []).find((user) => user.id === req.params.id)
    if (!target) return res.status(404).json({ error: 'not_found', message: 'Пользователь не найден' })
    if (target.id === req.user.id) return res.status(400).json({ error: 'cannot_modify_self', message: 'Нельзя заблокировать себя' })
    if (isAdminUser(target)) return res.status(403).json({ error: 'cannot_modify_admin', message: 'Нельзя заблокировать администратора' })
    const blocked = req.body.blocked
    if (blocked && isDemoUser(target)) {
      return res.status(400).json({ error: 'demo_protected', message: 'Демо-аккаунт нельзя заблокировать' })
    }
    let revokedSessions = 0
    if (blocked) {
      target.blocked = true
      target.blockedAt = new Date().toISOString()
      target.blockedReason = String(req.body?.reason || '').trim().slice(0, 200) || 'Нарушение правил сервиса'
      revokedSessions = revokeAllUserSessions(target)
    } else {
      target.blocked = false
      delete target.blockedAt
      delete target.blockedReason
    }
    addAudit(req, blocked ? 'user.block' : 'user.unblock', { type: 'user', id: target.id, label: target.email }, {
      blocked,
      reason: target.blockedReason || null,
      revokedSessions,
    })
    await persistNow()
    const { stats, sessionsByUser } = collectUserStats()
    res.json({ ok: true, user: safeUserRow(target, stats.get(target.id), sessionsByUser.get(target.id) || 0), revokedSessions })
  })

  router.post('/users/:id/revoke-sessions', writeLimit, async (req, res) => {
    const target = (db.users || []).find((user) => user.id === req.params.id)
    if (!target) return res.status(404).json({ error: 'not_found', message: 'Пользователь не найден' })
    if (target.id === req.user.id) return res.status(400).json({ error: 'cannot_modify_self', message: 'Нельзя завершить текущую сессию через админку' })
    if (isOwnerUser(target)) {
      return res.status(403).json({ error: 'owner_protected', message: 'Сессии владельца сервиса нельзя завершить из панели' })
    }
    const revokedSessions = revokeAllUserSessions(target)
    addAudit(req, 'user.revoke_sessions', { type: 'user', id: target.id, label: target.email }, { revokedSessions })
    await persistNow()
    res.json({ ok: true, revokedSessions })
  })

  router.post('/models/:id/revoke-link', writeLimit, async (req, res) => {
    const model = (db.models || []).find((item) => item.id === req.params.id && !item.deletedAt)
    if (!model) return res.status(404).json({ error: 'not_found', message: 'Модель не найдена' })
    const owner = (db.users || []).find((user) => user.id === model.ownerId)
    if (owner && isDemoUser(owner)) {
      return res.status(403).json({ error: 'demo_protected', message: 'Ссылку демо-модели нельзя отозвать из админки' })
    }
    if (!model.shareToken) return res.status(400).json({ error: 'no_link', message: 'У модели нет публичной ссылки' })
    model.shareRevokedAt = new Date().toISOString()
    model.updatedAt = model.shareRevokedAt
    closeModelStreams(model.id)
    addAudit(req, 'model.revoke_link', { type: 'model', id: model.id, label: model.name }, { ownerId: model.ownerId })
    await persistNow()
    res.json({ ok: true })
  })

  router.post('/models/:id/preview', writeLimit, async (req, res) => {
    const model = (db.models || []).find((item) => item.id === req.params.id)
    if (!model) return res.status(404).json({ error: 'not_found', message: 'Модель не найдена' })
    const { token, expiresAt } = createPreviewToken({ adminId: req.user.id, modelId: model.id })
    addAudit(req, 'model.preview', { type: 'model', id: model.id, label: model.name }, {
      ownerId: model.ownerId,
      deleted: Boolean(model.deletedAt),
      tokenExpiresAt: new Date(expiresAt).toISOString(),
    })
    await persistNow()
    res.json({
      ok: true,
      token,
      url: `/#/v/${token}`,
      expiresAt: new Date(expiresAt).toISOString(),
    })
  })

  router.delete('/models/:id', writeLimit, async (req, res) => {
    const model = (db.models || []).find((item) => item.id === req.params.id && !item.deletedAt)
    if (!model) return res.status(404).json({ error: 'not_found', message: 'Модель не найдена' })
    const owner = (db.users || []).find((user) => user.id === model.ownerId)
    if (owner && isDemoUser(owner)) {
      return res.status(403).json({ error: 'demo_protected', message: 'Демо-модель защищена и восстанавливается при запуске' })
    }
    if (isModelUploadBusy(model)) {
      return res.status(409).json({ error: 'upload_in_progress', message: 'Дождитесь завершения загрузки файлов модели' })
    }
    model.deletedAt = new Date().toISOString()
    model.shareRevokedAt = model.shareRevokedAt || model.deletedAt
    model.updatedAt = model.deletedAt
    const storedFiles = modelStoredFiles(model)
    closeModelStreams(model.id)
    closeOwnerModelStreams(model.id)
    addAudit(req, 'model.delete', { type: 'model', id: model.id, label: model.name }, {
      ownerId: model.ownerId,
      size: modelStorageBytes(model),
    })
    await persistNow()
    const results = await Promise.allSettled(storedFiles.map((name) => deleteUploadFile(name)))
    for (const result of results) {
      if (result.status === 'rejected') console.error('Admin: не удалось удалить файл модели:', result.reason?.message || result.reason)
    }
    res.json({ ok: true })
  })

  router.get('/me', (req, res) => {
    res.json({ admin: { id: req.user.id, email: req.user.email, name: req.user.name } })
  })

  return router
}
