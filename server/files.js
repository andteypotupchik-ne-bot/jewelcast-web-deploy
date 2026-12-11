import fs from 'node:fs'
import path from 'node:path'
import { UPLOAD_DIR } from './db.js'
import { isPgReady, writeRemoteFile, readRemoteFile } from './pg.js'

export function localFilePath(name) {
  return path.join(UPLOAD_DIR, name)
}

export async function saveUploadFile(name, buffer) {
  fs.mkdirSync(UPLOAD_DIR, { recursive: true })
  fs.writeFileSync(localFilePath(name), buffer)
  if (isPgReady()) {
    await writeRemoteFile(name, buffer)
  }
}

export async function ensureLocalFile(name) {
  const local = localFilePath(name)
  if (fs.existsSync(local)) return local
  if (!isPgReady()) return null
  try {
    const buffer = await readRemoteFile(name)
    if (!buffer) return null
    fs.mkdirSync(UPLOAD_DIR, { recursive: true })
    fs.writeFileSync(local, buffer)
    return local
  } catch (error) {
    console.error('Не удалось скачать файл из Postgres:', error.message)
    return null
  }
}
