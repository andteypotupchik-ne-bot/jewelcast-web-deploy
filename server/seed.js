import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { db, save } from './db.js'
import { saveUploadFile } from './files.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.join(__dirname, '..')
const DEMO_EMAIL = 'demo@jewelcast.local'
const DEMO_PASSWORD = 'jewelcast'

export async function seedDemo() {
  if (db.users.length > 0) {
    let changed = false
    for (const model of db.models) {
      if (
        model.name === 'Кольцо «Волна»'
        && (model.shareToken === 'demo-link' || model.fileName === 'test-model.stl')
      ) {
        model.name = 'JewelCast'
        model.updatedAt = new Date().toISOString()
        changed = true
      }
    }
    const demo = db.models.find((m) => m.shareToken === 'demo-link')
    if (demo) {
      if (!demo.thumbnail) {
        demo.thumbnail = '/demo-thumb.png'
        changed = true
      }
      if (demo.smoothing === undefined) {
        demo.smoothing = true
        changed = true
      }
      if (!Array.isArray(demo.parts)) {
        demo.parts = []
        changed = true
      }
    }
    if (changed) save()
    return
  }
  const source = path.join(ROOT, 'public', 'test-model.stl')
  if (!fs.existsSync(source)) return

  const salt = crypto.randomBytes(16).toString('hex')
  const passwordHash = crypto.scryptSync(DEMO_PASSWORD, salt, 64).toString('hex')
  const user = {
    id: 'demo-designer',
    email: DEMO_EMAIL,
    name: 'Анна Ювелир',
    salt,
    passwordHash,
    emailVerified: true,
    notifyEmail: false,
    createdAt: new Date().toISOString(),
  }
  db.users.push(user)

  const id = 'demo-model'
  const storedName = 'demo-model.stl'
  await saveUploadFile(storedName, fs.readFileSync(source))
  db.models.push({
    id,
    ownerId: user.id,
    ownerName: user.name,
    name: 'JewelCast',
    fileName: 'test-model.stl',
    storedName,
    size: fs.statSync(source).size,
    stats: {
      volume: 16009.524386637995,
      bbox: { x: 59.65543746948242, y: 9, z: 88.28696823120117 },
      polygons: 1490,
    },
    meshCheck: { isWatertight: true, openEdges: 0, totalEdges: 2234 },
    smoothing: true,
    parts: [],
    thumbnail: '/demo-thumb.png',
    shareToken: 'demo-link',
    shareRevokedAt: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    comments: [],
    events: [],
    visitors: {},
    deletedFor: {},
    deletedAt: null,
  })
  save()
  console.log(`Демо-доступ: ${DEMO_EMAIL} / ${DEMO_PASSWORD}`)
}
