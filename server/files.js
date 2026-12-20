import fs from 'node:fs'
import path from 'node:path'
import { UPLOAD_DIR } from './db.js'
import { isPgReady, writeRemoteFile, readRemoteFile, deleteRemoteFile } from './pg.js'
import { isS3Configured, putS3File, getS3File, deleteS3File } from './s3.js'

export function getFileStorageBackend() {
  if (isS3Configured()) return 's3'
  if (isPgReady()) return 'postgres'
  return 'local'
}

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
  if (isS3Configured()) {
    await putS3File(name, buffer)
    return
  }
  if (isPgReady()) {
    await writeRemoteFile(name, buffer)
  }
}

export async function ensureLocalFile(name) {
  const local = localFilePath(name)
  if (fs.existsSync(local)) return local
  let buffer = null
  if (isS3Configured()) {
    try {
      buffer = await getS3File(name)
    } catch (error) {
      console.error('Не удалось скачать файл из S3:', error.message)
    }
  }
  // Фолбэк на старые файлы в Postgres — упрощает переезд с bytea на S3/R2
  if (!buffer && isPgReady()) {
    try {
      buffer = await readRemoteFile(name)
    } catch (error) {
      console.error('Не удалось скачать файл из Postgres:', error.message)
    }
  }
  if (!buffer) return null
  try {
    fs.mkdirSync(UPLOAD_DIR, { recursive: true })
    fs.writeFileSync(local, buffer)
    return local
  } catch (error) {
    console.error('Не удалось сохранить локальный кэш файла:', error.message)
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
  if (isS3Configured()) {
    try {
      await deleteS3File(name)
    } catch (error) {
      console.error('Не удалось удалить файл из S3:', error.message)
    }
  }
  if (isPgReady()) {
    await deleteRemoteFile(name)
  }
}
