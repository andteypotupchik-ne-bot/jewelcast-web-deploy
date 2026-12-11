import express from 'express'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { db, save, saveSoon, publicUser, hydrateFromPostgres, flushRemoteSave } from './db.js'
import { initPostgres } from './pg.js'
import { saveUploadFile, ensureLocalFile } from './files.js'
import { seedDemo } from './seed.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.join(__dirname, '..')
const DIST = path.join(ROOT, 'dist')
const PORT = Number(process.env.PORT || 3001)
const HOST = process.env.HOST || '127.0.0.1'
const SESSION_COOKIE = 'jc_sid'
const SESSION_TTL = 1000 * 60 * 60 * 24 * 30

const app = express()
app.disable('x-powered-by')
app.use(express.json({ limit: '250mb' }))

/* ------------------------------- helpers ------------------------------- */

function parseCookies(header = '') {
  const out = {}
  for (const part of header.split(';')) {
    const idx = part.indexOf('=')
    if (idx < 0) continue
    const key = part.slice(0, idx).trim()
    const value = part.slice(idx + 1).trim()
    if (key) out[key] = decodeURIComponent(value)
  }
  return out
}

function createSession(userId) {
  const token = crypto.randomBytes(24).toString('hex')
  db.sessions[token] = { userId, createdAt: new Date().toISOString() }
  saveSoon()
  return token
}

function currentSession(req) {
  const token = parseCookies(req.headers.cookie || '')[SESSION_COOKIE]
  if (!token) return null
  const session = db.sessions[token]
  if (!session) return null
  if (Date.now() - new Date(session.createdAt).getTime() > SESSION_TTL) {
    delete db.sessions[token]
    saveSoon()
    return null
  }
  return { token, ...session }
}

function currentUser(req) {
  const session = currentSession(req)
  if (!session) return null
  return db.users.find((u) => u.id === session.userId) || null
}

function requireUser(req, res, next) {
  const user = currentUser(req)
  if (!user) return res.status(401).json({ error: 'unauthorized', message: 'Нужно войти в аккаунт' })
  req.user = user
  next()
}

function setSessionCookie(res, token) {
  res.setHeader(
    'Set-Cookie',
    `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(SESSION_TTL / 1000)}`,
  )
}

function clearSessionCookie(res) {
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`)
}

function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.scryptSync(password, salt, 64).toString('hex')
  return { salt, hash }
}

function checkPassword(password, user) {
  const { hash } = hashPassword(password, user.salt)
  const a = Buffer.from(hash, 'hex')
  const b = Buffer.from(user.passwordHash, 'hex')
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}

function normalizeEmail(value) {
  return String(value || '').trim().toLowerCase()
}

function publicModel(model, user) {
  return {
    id: model.id,
    name: model.name,
    fileName: model.fileName,
    size: model.size,
    stats: model.stats,
    meshCheck: model.meshCheck,
    thumbnail: model.thumbnail || null,
    createdAt: model.createdAt,
    updatedAt: model.updatedAt,
    shareToken: model.shareToken || null,
    shareRevokedAt: model.shareRevokedAt || null,
    commentsCount: (model.comments || []).length,
    counts: modelCounts(model),
    smoothing: model.smoothing !== false,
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

function modelCounts(model) {
  const events = model.events || []
  return {
    views: events.filter((e) => e.type === 'view').length,
    downloads: events.filter((e) => e.type === 'download-model').length,
    cards: events.filter((e) => e.type === 'download-card').length,
    comments: (model.comments || []).length,
    visitors: Object.keys(model.visitors || {}).length,
  }
}

function ensureVisitor(model, visitorId, userAgent) {
  if (!visitorId) return null
  const visitors = model.visitors || (model.visitors = {})
  let visitor = visitors[visitorId]
  if (!visitor) {
    const number = Object.keys(visitors).length + 1
    visitor = visitors[visitorId] = {
      id: visitorId,
      label: `Гость ${number}`,
      firstSeen: new Date().toISOString(),
      lastSeen: new Date().toISOString(),
      userAgent: String(userAgent || '').slice(0, 400),
    }
  }
  visitor.lastSeen = new Date().toISOString()
  return visitor
}

function addEvent(model, visitorId, type, meta = {}) {
  const events = model.events || (model.events = [])
  events.push({
    id: crypto.randomUUID(),
    visitorId: visitorId || null,
    type,
    at: new Date().toISOString(),
    ...meta,
  })
  if (events.length > 2000) events.splice(0, events.length - 2000)
}

function findModelByToken(token) {
  return db.models.find((m) => m.shareToken === token)
}

function isLinkAlive(model) {
  return Boolean(model && model.shareToken && !model.shareRevokedAt && !model.deletedAt)
}

function publicComment(comment) {
  return {
    id: comment.id,
    authorType: comment.authorType,
    authorName: comment.authorName,
    partId: comment.partId || 'assembly',
    text: comment.text,
    point: comment.point,
    sketch: comment.sketch || null,
    createdAt: comment.createdAt,
    resolved: Boolean(comment.resolved),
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

function sanitizeStats(stats) {
  const s = stats || {}
  const volume = Number(s.volume)
  const polygons = Number(s.polygons)
  const bbox = s.bbox || {}
  return {
    volume: Number.isFinite(volume) ? volume : 0,
    polygons: Number.isFinite(polygons) ? polygons : 0,
    bbox: {
      x: Number(bbox.x) || 0,
      y: Number(bbox.y) || 0,
      z: Number(bbox.z) || 0,
    },
  }
}

/* -------------------------------- auth --------------------------------- */

app.post('/api/auth/register', (req, res) => {
  const email = normalizeEmail(req.body?.email)
  const name = String(req.body?.name || '').trim()
  const password = String(req.body?.password || '')
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ error: 'bad_email', message: 'Укажите корректный email' })
  }
  if (name.length < 2) return res.status(400).json({ error: 'bad_name', message: 'Укажите имя' })
  if (password.length < 6) return res.status(400).json({ error: 'bad_password', message: 'Пароль минимум 6 символов' })
  if (db.users.some((u) => u.email === email)) {
    return res.status(409).json({ error: 'email_taken', message: 'Такой email уже зарегистрирован' })
  }
  const { salt, hash } = hashPassword(password)
  const user = {
    id: crypto.randomUUID(),
    email,
    name,
    salt,
    passwordHash: hash,
    createdAt: new Date().toISOString(),
  }
  db.users.push(user)
  const token = createSession(user.id)
  setSessionCookie(res, token)
  save()
  res.json({ user: publicUser(user) })
})

app.post('/api/auth/login', (req, res) => {
  const email = normalizeEmail(req.body?.email)
  const password = String(req.body?.password || '')
  const user = db.users.find((u) => u.email === email)
  if (!user || !checkPassword(password, user)) {
    return res.status(401).json({ error: 'bad_credentials', message: 'Неверный email или пароль' })
  }
  const token = createSession(user.id)
  setSessionCookie(res, token)
  save()
  res.json({ user: publicUser(user) })
})

app.post('/api/auth/logout', (req, res) => {
  const session = currentSession(req)
  if (session) {
    delete db.sessions[session.token]
    saveSoon()
  }
  clearSessionCookie(res)
  res.json({ ok: true })
})

app.get('/api/me', (req, res) => {
  res.json({ user: publicUser(currentUser(req)) })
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

app.post('/api/models', requireUser, async (req, res) => {
  const { name, fileName, dataBase64, thumbnail, stats, meshCheck, smoothing, parts } = req.body || {}
  const cleanName = String(name || fileName || 'Без названия').trim().slice(0, 160)
  const cleanFileName = String(fileName || 'model.stl').replace(/[\\/:*?"<>|]/g, '_').slice(0, 200)
  if (typeof dataBase64 !== 'string' || dataBase64.length < 100) {
    return res.status(400).json({ error: 'no_file', message: 'Не передан файл модели' })
  }
  const buffer = Buffer.from(dataBase64, 'base64')
  if (!buffer.length || buffer.length > 150 * 1024 * 1024) {
    return res.status(400).json({ error: 'bad_file', message: 'Файл пустой или слишком большой (макс. 150 МБ)' })
  }
  const partInputs = Array.isArray(parts) ? parts : []
  if (partInputs.length > 40) {
    return res.status(400).json({ error: 'too_many_parts', message: 'Слишком много деталей (макс. 40)' })
  }
  const id = crypto.randomUUID()
  const storedName = `${id}.stl`
  await saveUploadFile(storedName, buffer)

  const savedParts = []
  let totalSize = buffer.length
  for (let index = 0; index < partInputs.length; index++) {
    const part = partInputs[index] || {}
    if (typeof part.dataBase64 !== 'string' || part.dataBase64.length < 100) continue
    const partBuffer = Buffer.from(part.dataBase64, 'base64')
    if (!partBuffer.length) continue
    totalSize += partBuffer.length
    if (totalSize > 200 * 1024 * 1024) {
      return res.status(413).json({ error: 'too_large', message: 'Суммарный размер модели и деталей больше 200 МБ' })
    }
    const partId = crypto.randomUUID()
    const partStoredName = `${id}-part-${partId}.stl`
    await saveUploadFile(partStoredName, partBuffer)
    const partFileName = String(part.fileName || `part-${index + 1}.stl`).replace(/[\\/:*?"<>|]/g, '_').slice(0, 200)
    const partName = String(part.name || partFileName.replace(/\.stl$/i, '') || `Деталь ${index + 1}`).trim().slice(0, 160)
    savedParts.push({
      id: partId,
      name: partName,
      fileName: partFileName,
      storedName: partStoredName,
      size: partBuffer.length,
      stats: sanitizeStats(part.stats),
      meshCheck: {
        isWatertight: Boolean(part.meshCheck?.isWatertight),
        openEdges: Number(part.meshCheck?.openEdges) || 0,
        totalEdges: Number(part.meshCheck?.totalEdges) || 0,
      },
    })
  }

  const model = {
    id,
    ownerId: req.user.id,
    ownerName: req.user.name,
    name: cleanName,
    fileName: cleanFileName,
    storedName,
    size: buffer.length,
    stats: sanitizeStats(stats),
    meshCheck: {
      isWatertight: Boolean(meshCheck?.isWatertight),
      openEdges: Number(meshCheck?.openEdges) || 0,
      totalEdges: Number(meshCheck?.totalEdges) || 0,
    },
    smoothing: smoothing !== false,
    parts: savedParts,
    thumbnail: typeof thumbnail === 'string' && thumbnail.startsWith('data:image/') ? thumbnail.slice(0, 1_500_000) : null,
    shareToken: null,
    shareRevokedAt: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    comments: [],
    events: [],
    visitors: {},
    deletedFor: {},
    deletedAt: null,
  }
  db.models.push(model)
  save()
  await flushRemoteSave()
  res.json({ model: publicModel(model, req.user) })
})

app.get('/api/models/:id', requireUser, (req, res) => {
  const model = db.models.find((m) => m.id === req.params.id && m.ownerId === req.user.id && !m.deletedAt)
  if (!model) return res.status(404).json({ error: 'not_found', message: 'Модель не найдена' })
  const visitors = Object.values(model.visitors || {})
  const events = (model.events || [])
    .slice()
    .reverse()
    .slice(0, 100)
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
  const name = String(req.body?.name || '').trim()
  if (name) model.name = name.slice(0, 160)
  if (typeof req.body?.smoothing === 'boolean') model.smoothing = req.body.smoothing
  model.updatedAt = new Date().toISOString()
  save()
  res.json({ model: publicModel(model, req.user) })
})

app.delete('/api/models/:id', requireUser, (req, res) => {
  const model = db.models.find((m) => m.id === req.params.id && m.ownerId === req.user.id && !m.deletedAt)
  if (!model) return res.status(404).json({ error: 'not_found' })
  model.deletedAt = new Date().toISOString()
  model.shareRevokedAt = model.shareRevokedAt || model.deletedAt
  save()
  res.json({ ok: true })
})

app.get('/api/models/:id/model', requireUser, async (req, res) => {
  const model = db.models.find((m) => m.id === req.params.id && m.ownerId === req.user.id && !m.deletedAt)
  if (!model) return res.status(404).json({ error: 'not_found' })
  const resolved = resolveModelFile(model, req.query.part)
  if (!resolved) return res.status(404).json({ error: 'part_not_found' })
  const localFile = await ensureLocalFile(resolved.storedName)
  if (!localFile) return res.status(404).json({ error: 'file_missing' })
  res.setHeader('Content-Type', 'model/stl')
  res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(resolved.fileName || 'model.stl')}"`)
  res.sendFile(localFile)
})

app.post('/api/models/:id/share', requireUser, (req, res) => {
  const model = db.models.find((m) => m.id === req.params.id && m.ownerId === req.user.id && !m.deletedAt)
  if (!model) return res.status(404).json({ error: 'not_found' })
  if (!model.shareToken || model.shareRevokedAt) {
    model.shareToken = crypto.randomBytes(10).toString('hex')
    model.shareRevokedAt = null
  }
  model.updatedAt = new Date().toISOString()
  save()
  res.json({ token: model.shareToken })
})

app.post('/api/models/:id/share/revoke', requireUser, (req, res) => {
  const model = db.models.find((m) => m.id === req.params.id && m.ownerId === req.user.id && !m.deletedAt)
  if (!model) return res.status(404).json({ error: 'not_found' })
  model.shareRevokedAt = new Date().toISOString()
  save()
  res.json({ ok: true })
})

app.post('/api/models/:id/comments', requireUser, (req, res) => {
  const model = db.models.find((m) => m.id === req.params.id && m.ownerId === req.user.id && !m.deletedAt)
  if (!model) return res.status(404).json({ error: 'not_found' })
  const point = sanitizePoint(req.body?.point)
  const text = String(req.body?.text || '').trim().slice(0, 4000)
  const sketch = typeof req.body?.sketch === 'string' && req.body.sketch.startsWith('data:image/') ? req.body.sketch.slice(0, 2_000_000) : null
  const partId = resolvePartId(model, req.body?.partId)
  if (!point) return res.status(400).json({ error: 'bad_point', message: 'Нет точки на модели' })
  if (!partId) return res.status(400).json({ error: 'bad_part', message: 'Деталь не найдена' })
  if (!text && !sketch) return res.status(400).json({ error: 'empty', message: 'Добавьте текст или рисунок' })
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
  addEvent(model, null, 'comment', { kind: 'designer' })
  save()
  res.json({ comment: publicComment(comment) })
})

app.patch('/api/models/:id/comments/:commentId', requireUser, (req, res) => {
  const model = db.models.find((m) => m.id === req.params.id && m.ownerId === req.user.id && !m.deletedAt)
  if (!model) return res.status(404).json({ error: 'not_found' })
  const comment = (model.comments || []).find((c) => c.id === req.params.commentId)
  if (!comment) return res.status(404).json({ error: 'not_found' })
  if (typeof req.body?.resolved === 'boolean') comment.resolved = req.body.resolved
  save()
  res.json({ comment: publicComment(comment) })
})

/* ------------------------------- public -------------------------------- */

app.get('/api/public/:token', (req, res) => {
  const model = findModelByToken(req.params.token)
  if (!isLinkAlive(model)) {
    return res.status(404).json({ error: 'not_found', message: 'Ссылка недействительна или модель удалена' })
  }
  const visitorId = String(req.headers['x-visitor-id'] || req.query.vid || '').slice(0, 100)
  const visitor = ensureVisitor(model, visitorId, req.headers['user-agent'])
  if (visitor && model.deletedFor?.[visitorId]) {
    return res.json({ deleted: true, model: { name: model.name } })
  }
  if (visitor) {
    const lastView = (model.events || []).filter((e) => e.type === 'view' && e.visitorId === visitorId).at(-1)
    if (!lastView || Date.now() - new Date(lastView.at).getTime() > 60_000) {
      addEvent(model, visitorId, 'view')
    }
    saveSoon()
  }
  res.json({
    deleted: false,
    model: {
      name: model.name,
      fileName: model.fileName,
      size: model.size,
      stats: model.stats,
      meshCheck: model.meshCheck,
      thumbnail: model.thumbnail || null,
      createdAt: model.createdAt,
      ownerName: model.ownerName,
      smoothing: model.smoothing !== false,
      fileUrl: `/api/public/${model.shareToken}/model`,
      parts: (model.parts || []).map((part) => ({
        id: part.id,
        name: part.name,
        fileName: part.fileName,
        size: part.size,
        stats: part.stats,
        meshCheck: part.meshCheck,
      })),
      comments: (model.comments || []).map(publicComment),
    },
    visitor: visitor ? { label: visitor.label } : null,
  })
})

app.get('/api/public/:token/model', async (req, res) => {
  const model = findModelByToken(req.params.token)
  if (!isLinkAlive(model)) return res.status(404).json({ error: 'not_found' })
  const visitorId = String(req.headers['x-visitor-id'] || req.query.vid || '').slice(0, 100)
  if (visitorId && model.deletedFor?.[visitorId]) return res.status(410).json({ error: 'deleted_for_visitor' })
  const resolved = resolveModelFile(model, req.query.part)
  if (!resolved) return res.status(404).json({ error: 'part_not_found' })
  const localFile = await ensureLocalFile(resolved.storedName)
  if (!localFile) return res.status(404).json({ error: 'file_missing' })
  const asDownload = req.query.download === '1'
  res.setHeader('Content-Type', 'model/stl')
  if (asDownload) {
    res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(resolved.fileName || 'model.stl')}"`)
  }
  res.sendFile(localFile)
})

app.post('/api/public/:token/events', (req, res) => {
  const model = findModelByToken(req.params.token)
  if (!isLinkAlive(model)) return res.status(404).json({ error: 'not_found' })
  const visitorId = String(req.body?.visitorId || '').slice(0, 100)
  const type = String(req.body?.type || '')
  if (!['download-model', 'download-card', 'measure', 'view'].includes(type)) {
    return res.status(400).json({ error: 'bad_type' })
  }
  ensureVisitor(model, visitorId, req.headers['user-agent'])
  if (type === 'view') {
    const lastView = (model.events || []).filter((e) => e.type === 'view' && e.visitorId === visitorId).at(-1)
    if (lastView && Date.now() - new Date(lastView.at).getTime() < 60_000) return res.json({ ok: true })
  }
  addEvent(model, visitorId, type, {
    shrinkPct: Number.isFinite(Number(req.body?.shrinkPct)) ? Number(req.body.shrinkPct) : null,
    kind: req.body?.kind ? String(req.body.kind).slice(0, 40) : null,
  })
  save()
  res.json({ ok: true })
})

app.post('/api/public/:token/comments', (req, res) => {
  const model = findModelByToken(req.params.token)
  if (!isLinkAlive(model)) return res.status(404).json({ error: 'not_found' })
  const visitorId = String(req.body?.visitorId || '').slice(0, 100)
  if (!visitorId) return res.status(400).json({ error: 'no_visitor' })
  if (model.deletedFor?.[visitorId]) return res.status(410).json({ error: 'deleted_for_visitor' })
  const point = sanitizePoint(req.body?.point)
  const text = String(req.body?.text || '').trim().slice(0, 4000)
  const sketch = typeof req.body?.sketch === 'string' && req.body.sketch.startsWith('data:image/') ? req.body.sketch.slice(0, 2_000_000) : null
  const partId = resolvePartId(model, req.body?.partId)
  if (!point) return res.status(400).json({ error: 'bad_point', message: 'Нет точки на модели' })
  if (!partId) return res.status(400).json({ error: 'bad_part', message: 'Деталь не найдена' })
  if (!text && !sketch) return res.status(400).json({ error: 'empty', message: 'Добавьте текст или рисунок' })
  const visitor = ensureVisitor(model, visitorId, req.headers['user-agent'])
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
  }
  model.comments.push(comment)
  addEvent(model, visitorId, 'comment', { kind: 'client' })
  save()
  res.json({ comment: publicComment(comment), visitor: visitor ? { label: visitor.label } : null })
})

app.post('/api/public/:token/delete', (req, res) => {
  const model = findModelByToken(req.params.token)
  if (!isLinkAlive(model)) return res.status(404).json({ error: 'not_found' })
  const visitorId = String(req.body?.visitorId || '').slice(0, 100)
  if (!visitorId) return res.status(400).json({ error: 'no_visitor' })
  model.deletedFor = model.deletedFor || {}
  model.deletedFor[visitorId] = new Date().toISOString()
  ensureVisitor(model, visitorId, req.headers['user-agent'])
  addEvent(model, visitorId, 'delete')
  save()
  res.json({ ok: true })
})

/* ------------------------------ static --------------------------------- */

app.use('/api', (req, res) => {
  res.status(404).json({ error: 'not_found' })
})

if (fs.existsSync(DIST)) {
  app.use(express.static(DIST))
  app.use((req, res, next) => {
    if (req.method !== 'GET' || req.path.startsWith('/api')) return next()
    res.sendFile(path.join(DIST, 'index.html'))
  })
} else {
  app.get('/', (req, res) => {
    res.type('text/plain').send('JewelCast API работает. Запустите Vite: npm run dev')
  })
}

app.use((error, req, res, next) => {
  console.error(error)
  if (res.headersSent) return next(error)
  const status = error?.type === 'entity.too.large' ? 413 : 500
  res.status(status).json({
    error: status === 413 ? 'too_large' : 'server_error',
    message: status === 413 ? 'Файл слишком большой' : 'Внутренняя ошибка сервера',
  })
})

await initPostgres()
await hydrateFromPostgres()
await seedDemo()
await flushRemoteSave()

app.listen(PORT, HOST, () => {
  console.log(`JewelCast API: http://${HOST}:${PORT}`)
})
