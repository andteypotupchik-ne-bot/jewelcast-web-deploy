import crypto from 'node:crypto'
import express from 'express'
import { db, save, flushRemoteSave, isAdminUser, isOwnerUser, isDemoUser } from './db.js'
import { isValidEmailAddress } from './validation.js'
import { deleteUploadFile, getFileStorageBackend } from './files.js'
import { pgConfigured, isPgReady } from './pg.js'
import { createPreviewToken } from './preview.js'

const DAY_MS = 24 * 60 * 60 * 1000
const SESSION_TTL = 30 * DAY_MS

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

function modelStorageBytes(model) {
  return (Number(model.size) || 0)
    + (model.parts || []).reduce((sum, part) => sum + (Number(part.size) || 0), 0)
    + (Number(model.stones?.size) || 0)
}

function modelCountsFor(model) {
  const events = model.events || []
  return {
    views: events.filter((event) => event.type === 'view').length,
    downloads: events.filter((event) => event.type === 'download-model' || event.type === 'download-card').length,
    comments: (model.comments || []).filter((comment) => !comment.hidden).length,
    visitors: Object.keys(model.visitors || {}).length,
  }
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
    twoFactorEnabled: Boolean(user.twoFactorEnabledAt && (user.twoFactorSecret || user.twoFactorMethod === 'email')),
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

function buildOverview({ metrics, streamCounts }) {
  const now = Date.now()
  const users = Array.isArray(db.users) ? db.users : []
  const models = Array.isArray(db.models) ? db.models : []
  const activeModels = models.filter((model) => !model.deletedAt)
  const usersById = new Map(users.map((user) => [user.id, user]))
  const activeSessions = Object.values(db.sessions || {}).filter((session) => (
    isSessionActive(session, usersById.get(session?.userId), now)
  )).length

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
      uptimeSec: Math.round((Date.now() - metrics.startedAt) / 1000),
      memoryRssBytes: process.memoryUsage().rss,
      streams: streamCounts(),
      metrics: {
        requests: metrics.requests,
        apiRequests: metrics.apiRequests,
        errors: metrics.errors,
        apiErrors: metrics.apiErrors,
        byStatus: metrics.byStatus,
      },
      auditEntries: Array.isArray(db.auditLog) ? db.auditLog.length : 0,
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

export function createAdminRouter({ metrics, streamCounts, closeUserStreams, closeOwnerModelStreams, closeModelStreams, checkRateLimit, revokeUserSecrets = () => {}, isModelUploadBusy = () => false }) {
  const router = express.Router()

  const writeLimit = (req, res, next) => {
    if (!checkRateLimit(`admin-write:${req.user.id}`, 60, 60 * 1000)) {
      return res.status(429).json({ error: 'rate_limited', message: 'Слишком много действий. Попробуйте позже.' })
    }
    next()
  }

  const collectUserStats = () => {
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

  router.get('/overview', (req, res) => {
    res.json(buildOverview({ metrics, streamCounts }))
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
    const { stats, sessionsByUser } = collectUserStats()
    let users = [...(db.users || [])].sort((a, b) => dateMs(b.createdAt) - dateMs(a.createdAt))
    if (query) {
      users = users.filter((user) => `${user.email || ''} ${user.name || ''} ${user.id || ''}`.toLowerCase().includes(query))
    }
    const result = paginate(users, page, limit)
    res.json({
      users: result.items.map((user) => safeUserRow(user, stats.get(user.id), sessionsByUser.get(user.id) || 0)),
      total: result.total,
      page: result.page,
      pages: result.pages,
      limit: result.limit,
      query,
    })
  })

  router.get('/models', (req, res) => {
    const { page, limit } = parsePaging(req, 25, 100)
    const query = String(req.query.q || '').trim().toLowerCase().slice(0, 100)
    const ownerId = String(req.query.ownerId || '').trim().slice(0, 100)
    const includeDeleted = req.query.includeDeleted === '1' || req.query.includeDeleted === 'true'
    const ownerById = new Map((db.users || []).map((user) => [user.id, user]))
    let models = [...(db.models || [])]
    if (!includeDeleted) models = models.filter((model) => !model.deletedAt)
    if (ownerId) models = models.filter((model) => model.ownerId === ownerId)
    if (query) {
      models = models.filter((model) => {
        const owner = ownerById.get(model.ownerId)
        return `${model.name || ''} ${model.fileName || ''} ${model.ownerName || ''} ${owner?.email || ''} ${model.id || ''}`.toLowerCase().includes(query)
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
      includeDeleted,
    })
  })

  router.get('/admins', (req, res) => {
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
      }))
    res.json({
      admins,
      total: admins.length,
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
    const entries = [...(db.auditLog || [])].reverse()
    const result = paginate(entries, page, limit)
    res.json({
      entries: result.items.map((entry) => ({
        id: entry.id,
        at: entry.at,
        adminId: entry.adminId,
        adminEmail: entry.adminEmail,
        action: entry.action,
        targetType: entry.targetType,
        targetId: entry.targetId,
        targetLabel: entry.targetLabel,
        meta: entry.meta || {},
        ip: entry.ip || null,
      })),
      total: result.total,
      page: result.page,
      pages: result.pages,
      limit: result.limit,
    })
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
      revokeUserSecrets(target)
      for (const [token, session] of Object.entries(db.sessions || {})) {
        if (session?.userId === target.id) {
          if (isSessionActive(session, target)) revokedSessions += 1
          delete db.sessions[token]
        }
      }
      closeUserStreams(target.id)
      for (const model of db.models || []) {
        if (model.ownerId === target.id) closeOwnerModelStreams(model.id)
      }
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
    const storedFiles = [model.storedName, ...(model.parts || []).map((part) => part.storedName), model.stones?.storedName].filter(Boolean)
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
