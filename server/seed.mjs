import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { db, save, isDemoUser, envAdminEmails, DEMO_USER_ID, DEMO_USER_EMAIL, migrateDbDefaults, defaultNotifyPrefs, emptyModelMetrics } from './db.mjs'
import { saveUploadFile } from './files.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.join(__dirname, '..')
const DEMO_PASSWORD = 'jewelcast'
const DEMO_NAME = 'Анна Ювелир'
const DEMO_MODEL_ID = 'demo-model'
const DEMO_STORED_NAME = 'demo-model.stl'
const DEMO_SHARE_TOKEN = 'demo-link'
const DEMO_STRICT_MODEL_ID = 'demo-strict-model'
const DEMO_STRICT_OWNER_ID = 'demo-strict-owner'
const DEMO_STRICT_STORED_NAME = 'demo-strict-model.stl'
const DEMO_STRICT_SHARE_TOKEN = 'demo-strict'
const DEMO_STRICT_FRAMES_DIR = path.join(__dirname, 'demo-strict-frames')
const DEMO_STRICT_PROJECTION_COUNTS = { y: 16, x: 16, z: 16 }
const DEMO_STRICT_ORBIT = { yaw: 12, pitch: 5 }
const DEMO_STRICT_FRAME_TOTAL = DEMO_STRICT_PROJECTION_COUNTS.y + DEMO_STRICT_PROJECTION_COUNTS.x + DEMO_STRICT_PROJECTION_COUNTS.z + (DEMO_STRICT_ORBIT.yaw * DEMO_STRICT_ORBIT.pitch)
const DEMO_STATS = {
  volume: 16009.524386637995,
  bbox: { x: 59.65543746948242, y: 9, z: 88.28696823120117 },
  polygons: 1490,
}
const DEMO_MESH = {
  isWatertight: false,
  openEdges: 1,
  totalEdges: 2234,
  minWallThickness: 1.31,
  thinAreaPercent: 0,
  selfIntersections: 0,
  invertedNormals: false,
}

function demoPasswordFields() {
  const salt = crypto.randomBytes(16).toString('hex')
  const passwordHash = crypto.scryptSync(DEMO_PASSWORD, salt, 64).toString('hex')
  return { salt, passwordHash }
}

// Публичный демо-аккаунт всегда возвращается к известному паролю и нейтральному профилю,
// чтобы посетители не могли забрать его себе или сломать демо-доступ.
function ensureDemoUser() {
  const access = demoPasswordFields()
  let user = db.users.find((item) => isDemoUser(item))
  let created = false
  if (!user) {
    user = {
      id: DEMO_USER_ID,
      email: DEMO_USER_EMAIL,
      name: DEMO_NAME,
      avatar: null,
      portfolio: '',
      portfolioLink: '',
      portfolioLinks: [],
      portfolioWorks: [],
      portfolioCoverWorkId: null,
      notifyPrefs: { ...defaultNotifyPrefs(), email: { ...defaultNotifyPrefs().email, comments: false } },
      securityLog: [],
      ...access,
      emailVerified: true,
      notifyEmail: false,
      createdAt: new Date().toISOString(),
    }
    db.users.push(user)
    created = true
  } else {
    user.email = DEMO_USER_EMAIL
    user.name = DEMO_NAME
    user.avatar = null
    user.portfolio = ''
    user.portfolioLink = ''
    user.portfolioLinks = []
    user.portfolioWorks = []
    user.portfolioCoverWorkId = null
    user.notifyPrefs = { ...defaultNotifyPrefs(), email: { ...defaultNotifyPrefs().email, comments: false } }
    user.securityLog = []
    user.notifyEmail = false
    user.emailVerified = true
    user.salt = access.salt
    user.passwordHash = access.passwordHash
    delete user.isAdmin
    delete user.blocked
    delete user.blockedAt
    delete user.blockedReason
    delete user.twoFactorSecret
    delete user.twoFactorMethod
    delete user.twoFactorEnabledAt
    delete user.twoFactorLastUsedStep
    delete user.twoFactorRecoveryHashes
    delete user.twoFactorPendingSecret
    delete user.twoFactorPendingExpiresAt
    delete user.twoFactorEmailPendingHash
    delete user.twoFactorEmailPendingExpiresAt
    delete user.twoFactorEmailDisableHash
    delete user.twoFactorEmailDisableExpiresAt
    user.telegramChatId = null
    user.telegramLinkCode = null
    user.telegramLinkCodeExpiresAt = null
    delete user.resetTokenHash
    delete user.resetTokenExpiresAt
    delete user.verifyTokenHash
    delete user.verifyTokenExpiresAt
  }
  return { user, created }
}

function newDemoModel(user, buffer) {
  const now = new Date().toISOString()
  const id = db.models.some((item) => item.id === DEMO_MODEL_ID)
    ? `demo-model-${crypto.randomBytes(4).toString('hex')}`
    : DEMO_MODEL_ID
  return {
    id,
    ownerId: user.id,
    ownerName: user.name,
    name: 'JewelCast',
    fileName: 'test-model.stl',
    storedName: DEMO_STORED_NAME,
    size: buffer.length,
    stats: structuredClone(DEMO_STATS),
    meshCheck: { ...DEMO_MESH },
    smoothing: true,
    versions: [],
    currentVersionId: crypto.randomUUID(),
    versionCreatedAt: now,
    versionLabel: 'Версия 1',
    versionNote: '',
    parts: [],
    stones: null,
    stonesTable: [],
    thumbnail: '/demo-thumb.png',
    tags: [],
    metrics: emptyModelMetrics(),
    metricsVersion: 1,
    shareToken: DEMO_SHARE_TOKEN,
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
    createdAt: now,
    updatedAt: now,
    comments: [],
    events: [],
    visitors: {},
    deletedFor: {},
    deletedAt: null,
  }
}

function demoStrictModelFields(user, buffer, frames, now) {
  return {
    ownerId: DEMO_STRICT_OWNER_ID,
    ownerName: user.name,
    name: 'JewelCast · защищённый 2D',
    fileName: 'test-model.stl',
    storedName: DEMO_STRICT_STORED_NAME,
    size: buffer.length,
    stats: structuredClone(DEMO_STATS),
    meshCheck: { ...DEMO_MESH },
    smoothing: true,
    versions: [],
    currentVersionId: crypto.randomUUID(),
    versionCreatedAt: now,
    versionLabel: 'Версия 1',
    versionNote: '',
    parts: [],
    stones: null,
    stonesTable: [],
    thumbnail: '/demo-thumb.png',
    tags: [],
    metrics: emptyModelMetrics(),
    metricsVersion: 1,
    shareToken: DEMO_STRICT_SHARE_TOKEN,
    shareRevokedAt: null,
    shareFinishedAt: null,
    shareExpiresAt: null,
    sharePasswordSalt: null,
    sharePasswordHash: null,
    sharePasswordValue: null,
    sharePasswordOneTime: false,
    sharePasswordRotatedAt: null,
    shareDownloadsDisabled: true,
    shareStrictMode: true,
    shareAiProtection: true,
    strictModeRequestedAt: null,
    viewFrames: {
      width: 800,
      height: 600,
      updatedAt: now,
      projectionCounts: { ...DEMO_STRICT_PROJECTION_COUNTS },
      orbit: { ...DEMO_STRICT_ORBIT },
      aiProtection: true,
      files: frames.map(({ storedName, size, mime }) => ({ storedName, size, mime })),
    },
    deletedAt: null,
    updatedAt: now,
    comments: [],
    events: [],
    visitors: {},
    deletedFor: {},
  }
}

function demoStrictModelRecord(user, buffer, frames) {
  const now = new Date().toISOString()
  return {
    id: DEMO_STRICT_MODEL_ID,
    ...demoStrictModelFields(user, buffer, frames, now),
    createdAt: now,
  }
}

function readDemoStrictFrames() {
  if (!fs.existsSync(DEMO_STRICT_FRAMES_DIR)) return []
  const names = fs.readdirSync(DEMO_STRICT_FRAMES_DIR)
    .filter((name) => /^frame-\d{3}\.bin$/.test(name))
    .sort()
  if (names.length !== DEMO_STRICT_FRAME_TOTAL) return []
  const frames = []
  for (let index = 0; index < names.length; index += 1) {
    const expected = `frame-${String(index).padStart(3, '0')}.bin`
    if (names[index] !== expected) return []
    let buffer
    try {
      buffer = fs.readFileSync(path.join(DEMO_STRICT_FRAMES_DIR, names[index]))
    } catch {
      return []
    }
    if (!buffer.length || buffer.length > 400_000) return []
    frames.push({
      storedName: `demo-strict-view-${index}.bin`,
      buffer,
      size: buffer.length,
      mime: 'image/webp',
    })
  }
  return frames
}

// Однократная миграция: владельцы, которые уже были зарегистрированы до введения
// требования подтверждённого email, сохраняют доступ. Новые аккаунты с email из
// ADMIN_EMAILS получают права только после подтверждения почты.
export function migrateSecurityState() {
  const defaultsChanged = migrateDbDefaults()
  if (db.securityMigration?.ownerVerificationDone) return defaultsChanged
  const ownerEmails = new Set(envAdminEmails())
  for (const user of db.users) {
    if (!ownerEmails.has(String(user.email || '').trim().toLowerCase())) continue
    if (isDemoUser(user)) continue
    if (!user.emailVerified) user.emailVerified = true
    for (const session of Object.values(db.sessions || {})) {
      if (session?.userId === user.id) session.adminSession = true
    }
  }
  db.securityMigration = {
    ...db.securityMigration,
    ownerVerificationDone: true,
    ownerVerificationAt: new Date().toISOString(),
  }
  save()
  return true
}

export async function seedDemo() {
  const { user, created } = ensureDemoUser()
  const source = path.join(ROOT, 'public', 'test-model.stl')
  if (fs.existsSync(source)) {
    const buffer = fs.readFileSync(source)
    let model = db.models.find((item) => item.shareToken === DEMO_SHARE_TOKEN)
      || db.models.find((item) => item.id === DEMO_MODEL_ID && item.ownerId === user.id)
    if (!model) model = newDemoModel(user, buffer)
    if (!db.models.includes(model)) db.models.push(model)
    const storedName = model.storedName || DEMO_STORED_NAME
    // Восстанавливаем файл, даже если модель или её файлы удалили через демо-аккаунт
    try {
      await saveUploadFile(storedName, buffer)
    } catch (error) {
      console.error('Не удалось сохранить файл демо-модели:', error.message)
    }
    model.ownerId = user.id
    model.ownerName = user.name
    model.name = 'JewelCast'
    model.fileName = 'test-model.stl'
    model.storedName = storedName
    model.size = buffer.length
    if (!model.stats) model.stats = structuredClone(DEMO_STATS)
    if (!model.meshCheck) {
      model.meshCheck = { ...DEMO_MESH }
    } else if (model.meshCheck.minWallThickness === undefined) {
      // Демо-модель всегда одна и та же: досчитываем DFM-поля для старых БД.
      model.meshCheck = { ...DEMO_MESH }
    }
    model.smoothing = true
    model.parts = []
    model.stones = null
    model.stonesTable = []
    if (!Array.isArray(model.tags)) model.tags = []
    if (!model.metrics || typeof model.metrics !== 'object' || model.metricsVersion !== 1) {
      model.metrics = emptyModelMetrics()
      model.metricsVersion = 1
    }
    if (!model.thumbnail) model.thumbnail = '/demo-thumb.png'
    model.shareToken = DEMO_SHARE_TOKEN
    model.shareRevokedAt = null
    model.shareFinishedAt = null
    model.shareExpiresAt = null
    model.sharePasswordSalt = null
    model.sharePasswordHash = null
    model.sharePasswordValue = null
    model.sharePasswordOneTime = false
    model.sharePasswordRotatedAt = null
    model.shareDownloadsDisabled = false
    model.shareStrictMode = false
    model.shareAiProtection = true
    model.strictModeRequestedAt = null
    model.deletedAt = null
    model.updatedAt = new Date().toISOString()
    if (!model.createdAt) model.createdAt = model.updatedAt
    if (!Array.isArray(model.comments)) model.comments = []
    if (!Array.isArray(model.events)) model.events = []
    if (!model.visitors || typeof model.visitors !== 'object') model.visitors = {}
    if (!model.deletedFor || typeof model.deletedFor !== 'object') model.deletedFor = {}
    if (!Array.isArray(model.versions)) model.versions = []
    if (!model.currentVersionId) model.currentVersionId = crypto.randomUUID()
    if (!model.versionCreatedAt) model.versionCreatedAt = model.createdAt || model.updatedAt
    if (!model.versionLabel) model.versionLabel = 'Версия 1'
    if (typeof model.versionNote !== 'string') model.versionNote = ''

    // Постоянная демо-ссылка строгого 2D-просмотра (3 проекции, анти-ИИ кадры).
    const strictFrames = readDemoStrictFrames()
    let strictModel = db.models.find((item) => item.id === DEMO_STRICT_MODEL_ID)
      || db.models.find((item) => item.shareToken === DEMO_STRICT_SHARE_TOKEN)
    if (strictFrames.length) {
      const strictNow = new Date().toISOString()
      if (!strictModel) {
        strictModel = demoStrictModelRecord(user, buffer, strictFrames)
        db.models.push(strictModel)
      } else {
        const createdAt = strictModel.createdAt || strictNow
        Object.assign(strictModel, demoStrictModelFields(user, buffer, strictFrames, strictNow), { createdAt })
      }
      try {
        await saveUploadFile(DEMO_STRICT_STORED_NAME, buffer)
      } catch (error) {
        console.error('Не удалось сохранить файл строгой демо-модели:', error.message)
      }
      for (const frame of strictFrames) {
        try {
          await saveUploadFile(frame.storedName, frame.buffer)
        } catch (error) {
          console.error('Не удалось сохранить кадр строгой демо-модели:', error.message)
        }
      }
    }

    // У публичного демо-аккаунта не должно быть других активных моделей: всё лишнее закрываем.
    let extrasChanged = false
    for (const extra of db.models) {
      if (extra === model || extra === strictModel || extra.ownerId !== user.id) continue
      if (extra.id === DEMO_STRICT_MODEL_ID || extra.shareToken === DEMO_STRICT_SHARE_TOKEN) continue
      if (!extra.deletedAt) {
        extra.deletedAt = new Date().toISOString()
        extra.shareRevokedAt = extra.shareRevokedAt || extra.deletedAt
        extra.updatedAt = extra.deletedAt
        extrasChanged = true
      }
    }
    if (extrasChanged) save()
  }
  save()
  if (created) console.log(`Демо-доступ: ${DEMO_USER_EMAIL} / ${DEMO_PASSWORD}`)
}
