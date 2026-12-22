import fs from 'node:fs'
import path from 'node:path'
import { UPLOAD_DIR } from './db.mjs'
import { isPgReady, writeRemoteFile, readRemoteFile, deleteRemoteFile } from './pg.mjs'
import { isS3Configured, putS3File, downloadS3FileToFile, deleteS3File } from './s3.mjs'

const localFileLoads = new Map()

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

function writeLocalAtomic(target, buffer) {
  const temp = `${target}.${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.tmp`
  try {
    fs.writeFileSync(temp, buffer)
    fs.renameSync(temp, target)
  } catch (error) {
    try { fs.rmSync(temp, { force: true }) } catch { /* ignore */ }
    throw error
  }
}

export async function saveUploadFile(name, buffer) {
  fs.mkdirSync(UPLOAD_DIR, { recursive: true })
  const local = localFilePath(name)
  writeLocalAtomic(local, buffer)
  try {
    if (isS3Configured()) {
      await putS3File(name, buffer)
      return
    }
    if (isPgReady()) {
      await writeRemoteFile(name, buffer)
    }
  } catch (error) {
    // Локальная копия не должна оставаться сиротой, если удалённое хранилище не приняло файл.
    try {
      fs.rmSync(local, { force: true })
    } catch {
      // ignore
    }
    throw error
  }
}

export async function ensureLocalFile(name) {
  const local = localFilePath(name)
  if (fs.existsSync(local)) return local
  const existing = localFileLoads.get(local)
  if (existing) return existing
  const task = (async () => {
    fs.mkdirSync(UPLOAD_DIR, { recursive: true })
    const temp = `${local}.${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.download`
    try {
      if (isS3Configured()) {
        try {
          if (await downloadS3FileToFile(name, temp)) {
            fs.renameSync(temp, local)
            return local
          }
        } catch (error) {
          console.error('Не удалось скачать файл из S3:', error.message)
        }
      }
      // Фолбэк на старые файлы в Postgres — упрощает переезд с bytea на S3/R2
      if (isPgReady()) {
        try {
          const buffer = await readRemoteFile(name)
          if (buffer) {
            writeLocalAtomic(local, buffer)
            return local
          }
        } catch (error) {
          console.error('Не удалось скачать файл из Postgres:', error.message)
        }
      }
      return null
    } finally {
      try { fs.rmSync(temp, { force: true }) } catch { /* ignore */ }
    }
  })()
  localFileLoads.set(local, task)
  try {
    return await task
  } finally {
    if (localFileLoads.get(local) === task) localFileLoads.delete(local)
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
