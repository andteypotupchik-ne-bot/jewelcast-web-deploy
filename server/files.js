import fs from 'node:fs'
import path from 'node:path'
import { UPLOAD_DIR } from './db.js'
import { isPgReady, writeRemoteFile, readRemoteFile, deleteRemoteFile } from './pg.js'

export function localFilePath(name) {
  const safeName = path.basename(String(name || ''))
  if (!safeName || safeName === '.' || safeName === '..') {
    throw new Error('Некорректное имя файла')
  }
  const resolved = path.resolve(UPLOAD_DIR, safeName)
  const root = path.resolve(UPLOAD_DIR)
  if (resolved !== root && !resolved.startsWith(`${root}${path.sep}`)) {
    throw new Error('Выход за пределы каталога загрузок')
  }
  return resolved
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

export async function deleteUploadFile(name) {
  const local = localFilePath(name)
  try {
    fs.rmSync(local, { force: true })
  } catch (error) {
    console.error('Не удалось удалить локальный файл:', error.message)
  }
  if (isPgReady()) {
    await deleteRemoteFile(name)
  }
}
