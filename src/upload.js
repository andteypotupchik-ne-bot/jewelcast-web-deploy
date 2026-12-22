import { STLLoader } from 'three/examples/jsm/loaders/STLLoader'
import * as THREE from 'three'
import { analyzeGeometry, checkMesh } from './utils'
import { makeThumbnail } from './thumbnail'

export const MAX_FILE_BYTES = 150 * 1024 * 1024
export const MAX_MODEL_TOTAL_BYTES = 200 * 1024 * 1024
export const MAX_MODEL_PARTS = 40

export function createAbortError(message = 'Операция отменена') {
  if (typeof DOMException === 'function') {
    try {
      return new DOMException(message, 'AbortError')
    } catch {
      // fallback ниже
    }
  }
  const error = new Error(message)
  error.name = 'AbortError'
  return error
}

export function isAbortError(error) {
  return Boolean(
    error
    && (error.name === 'AbortError' || error.code === 'ABORTED' || error.aborted === true),
  )
}

function resolveSignal(options) {
  if (!options) return undefined
  if (typeof AbortSignal !== 'undefined' && options instanceof AbortSignal) return options
  return options.signal
}

function readAsDataUrl(file, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(createAbortError())
      return
    }
    const reader = new FileReader()
    let settled = false
    const cleanup = () => {
      signal?.removeEventListener?.('abort', onAbort)
    }
    const finish = (fn, value) => {
      if (settled) return
      settled = true
      cleanup()
      fn(value)
    }
    const onAbort = () => {
      try {
        reader.abort()
      } catch {
        // чтение уже завершилось
      }
      finish(reject, createAbortError())
    }
    reader.onload = () => finish(resolve, String(reader.result))
    reader.onerror = () => finish(reject, new Error('Не удалось прочитать файл'))
    reader.onabort = () => finish(reject, createAbortError())
    if (signal) signal.addEventListener('abort', onAbort, { once: true })
    try {
      reader.readAsDataURL(file)
    } catch {
      finish(reject, new Error('Не удалось прочитать файл'))
    }
  })
}

function readFileBuffer(file, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(createAbortError())
      return
    }
    const reader = new FileReader()
    let settled = false
    const cleanup = () => {
      signal?.removeEventListener?.('abort', onAbort)
    }
    const finish = (fn, value) => {
      if (settled) return
      settled = true
      cleanup()
      fn(value)
    }
    const onAbort = () => {
      try {
        reader.abort()
      } catch {
        // чтение уже завершилось
      }
      finish(reject, createAbortError())
    }
    reader.onload = () => finish(resolve, reader.result)
    reader.onerror = () => finish(reject, new Error('Не удалось прочитать файл'))
    reader.onabort = () => finish(reject, createAbortError())
    if (signal) signal.addEventListener('abort', onAbort, { once: true })
    try {
      reader.readAsArrayBuffer(file)
    } catch {
      finish(reject, new Error('Не удалось прочитать файл'))
    }
  })
}

function stlParseError(message) {
  const error = new Error(message || 'Не удалось прочитать STL')
  error.stlParseError = true
  return error
}

function processInWorker(buffer, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(createAbortError())
      return
    }
    let worker
    try {
      worker = new Worker(new URL('./workers/stlWorker.js', import.meta.url), { type: 'module' })
    } catch (error) {
      reject(error)
      return
    }
    let settled = false
    const onAbort = () => finish(reject, createAbortError())
    const finish = (fn, value) => {
      if (settled) return
      settled = true
      signal?.removeEventListener?.('abort', onAbort)
      worker.onmessage = null
      worker.onerror = null
      worker.onmessageerror = null
      try {
        worker.terminate()
      } catch {
        // Воркер мог уже завершиться
      }
      fn(value)
    }
    worker.onmessage = (event) => {
      const data = event.data || {}
      if (!data.ok) {
        // Это ошибка разбора STL, а не доступности воркера — повторять её на главном потоке не нужно
        finish(reject, stlParseError(data.error))
        return
      }
      try {
        if (!data.position || !data.position.byteLength) throw new Error('Пустая геометрия')
        const geometry = new THREE.BufferGeometry()
        geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(data.position), 3))
        if (!geometry.attributes.position.count) {
          geometry.dispose()
          finish(reject, stlParseError('В модели нет геометрии'))
          return
        }
        finish(resolve, { stats: data.stats, meshCheck: data.meshCheck, geometry })
      } catch (error) {
        finish(reject, error?.message ? error : new Error('Не удалось прочитать STL'))
      }
    }
    worker.onerror = (event) => {
      event?.preventDefault?.()
      finish(reject, new Error('Ошибка обработки STL'))
    }
    worker.onmessageerror = () => finish(reject, new Error('Ошибка обработки STL'))
    if (signal) signal.addEventListener('abort', onAbort, { once: true })
    try {
      worker.postMessage({ buffer }, [buffer])
    } catch (error) {
      finish(reject, error)
    }
  })
}

function processOnMainThread(buffer) {
  const geometry = new STLLoader().parse(buffer)
  if (!geometry?.attributes?.position?.count) {
    geometry?.dispose?.()
    throw new Error('В модели нет геометрии')
  }
  return {
    stats: analyzeGeometry(geometry),
    meshCheck: checkMesh(geometry),
    geometry,
  }
}

export function fileToBase64(file, options) {
  const signal = resolveSignal(options)
  return readAsDataUrl(file, signal).then((dataUrl) => {
    const comma = dataUrl.indexOf(',')
    if (comma < 0) throw new Error('Не удалось прочитать файл')
    return dataUrl.slice(comma + 1)
  })
}

export async function prepareModelUpload(file, options = {}) {
  const { withThumbnail = true, signal } = options
  if (signal?.aborted) throw createAbortError()
  if (!file) throw new Error('Файл не выбран')
  const fileName = typeof file.name === 'string' ? file.name : ''
  if (!fileName.toLowerCase().endsWith('.stl')) throw new Error('Поддерживаются только STL-файлы')
  if (!file.size) throw new Error('Файл пустой')
  if (file.size > MAX_FILE_BYTES) throw new Error('Файл больше 150 МБ')

  let result
  try {
    const buffer = await readFileBuffer(file, signal)
    if (signal?.aborted) throw createAbortError()
    try {
      result = await processInWorker(buffer, signal)
    } catch (error) {
      if (isAbortError(error) || error?.stlParseError) throw error
      if (signal?.aborted) throw createAbortError()
      // Fallback для окружений без module workers
      const fallbackBuffer = await readFileBuffer(file, signal)
      if (signal?.aborted) throw createAbortError()
      result = processOnMainThread(fallbackBuffer)
    }
  } catch (error) {
    if (isAbortError(error)) throw error
    if (error?.message) throw error
    throw new Error('Не удалось прочитать STL')
  }
  if (signal?.aborted) throw createAbortError()
  const { geometry } = result
  if (!geometry?.attributes?.position?.count) {
    geometry?.dispose?.()
    throw new Error('В модели нет геометрии')
  }

  let thumbnail = null
  try {
    if (signal?.aborted) throw createAbortError()
    thumbnail = withThumbnail ? makeThumbnail(geometry, '#C0C5CE') : null
  } finally {
    geometry.dispose()
  }
  if (signal?.aborted) throw createAbortError()

  const name = fileName.replace(/\.stl$/i, '').replace(/[_-]+/g, ' ').trim() || 'Без названия'

  return {
    name,
    fileName: file.name,
    file,
    thumbnail,
    stats: result.stats,
    meshCheck: result.meshCheck,
  }
}

// Прямая загрузка файла в S3/R2 по presigned URL через XHR: даёт прогресс
// (upload.onprogress) и поддерживает отмену через AbortSignal.
export function uploadFileWithProgress(url, file, headers = {}, options = {}) {
  const { onProgress, signal } = options
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(createAbortError())
      return
    }
    if (typeof XMLHttpRequest === 'undefined') {
      reject(new Error('Браузер не поддерживает загрузку с прогрессом'))
      return
    }
    const xhr = new XMLHttpRequest()
    let settled = false
    const cleanup = () => {
      signal?.removeEventListener?.('abort', onAbort)
    }
    const finish = (fn, value) => {
      if (settled) return
      settled = true
      cleanup()
      fn(value)
    }
    const onAbort = () => {
      try {
        xhr.abort()
      } catch {
        // запрос уже завершён
      }
      finish(reject, createAbortError())
    }

    try {
      xhr.open('PUT', url, true)
    } catch (error) {
      finish(reject, error)
      return
    }
    for (const [key, value] of Object.entries(headers || {})) {
      if (value == null) continue
      try {
        xhr.setRequestHeader(key, String(value))
      } catch {
        // некоторые заголовки браузер может запретить — не валим загрузку
      }
    }
    const totalBytes = Number(file?.size) || 0
    if (xhr.upload) {
      xhr.upload.onprogress = (event) => {
        if (typeof onProgress !== 'function') return
        const total = event.lengthComputable && event.total > 0 ? event.total : totalBytes
        const loaded = Math.max(0, Math.min(event.loaded || 0, total || event.loaded || 0))
        const percent = total > 0 ? Math.min(100, Math.round((loaded / total) * 100)) : 0
        onProgress({ loaded, total, percent, lengthComputable: Boolean(event.lengthComputable) })
      }
    }
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        finish(resolve, { status: xhr.status, ok: true })
        return
      }
      let message = `Не удалось загрузить файл в хранилище (${xhr.status})`
      try {
        const payload = JSON.parse(xhr.responseText)
        if (payload && typeof payload.message === 'string' && payload.message) message = payload.message
      } catch {
        // тело ответа не JSON — оставляем общий текст
      }
      const error = new Error(message)
      error.status = xhr.status
      finish(reject, error)
    }
    xhr.onerror = () => {
      const error = new Error('Сетевая ошибка при загрузке файла в хранилище')
      finish(reject, error)
    }
    xhr.onabort = () => finish(reject, createAbortError())
    xhr.ontimeout = () => {
      const error = new Error('Сервер не дождался загрузки файла. Попробуйте ещё раз.')
      finish(reject, error)
    }
    if (signal) signal.addEventListener('abort', onAbort, { once: true })
    try {
      xhr.send(file)
    } catch (error) {
      finish(reject, error)
    }
  })
}
