import { STLLoader } from 'three/examples/jsm/loaders/STLLoader'
import * as THREE from 'three'
import { analyzeGeometry, checkMesh } from './utils'
import { makeThumbnail } from './thumbnail'

export const MAX_FILE_BYTES = 150 * 1024 * 1024
export const MAX_MODEL_TOTAL_BYTES = 200 * 1024 * 1024
export const MAX_MODEL_PARTS = 40

function readAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(new Error('Не удалось прочитать файл'))
    reader.onabort = () => reject(new Error('Чтение файла прервано'))
    try {
      reader.readAsDataURL(file)
    } catch {
      reject(new Error('Не удалось прочитать файл'))
    }
  })
}

function readFileBuffer(file) {
  return file.arrayBuffer().catch(() => {
    throw new Error('Не удалось прочитать файл')
  })
}

function stlParseError(message) {
  const error = new Error(message || 'Не удалось прочитать STL')
  error.stlParseError = true
  return error
}

function processInWorker(buffer) {
  return new Promise((resolve, reject) => {
    let worker
    try {
      worker = new Worker(new URL('./workers/stlWorker.js', import.meta.url), { type: 'module' })
    } catch (error) {
      reject(error)
      return
    }
    let settled = false
    const finish = (fn, value) => {
      if (settled) return
      settled = true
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

export function fileToBase64(file) {
  return readAsDataUrl(file).then((dataUrl) => {
    const comma = dataUrl.indexOf(',')
    if (comma < 0) throw new Error('Не удалось прочитать файл')
    return dataUrl.slice(comma + 1)
  })
}

export async function prepareModelUpload(file, options = {}) {
  const { withThumbnail = true } = options
  if (!file) throw new Error('Файл не выбран')
  const fileName = typeof file.name === 'string' ? file.name : ''
  if (!fileName.toLowerCase().endsWith('.stl')) throw new Error('Поддерживаются только STL-файлы')
  if (!file.size) throw new Error('Файл пустой')
  if (file.size > MAX_FILE_BYTES) throw new Error('Файл больше 150 МБ')

  let result
  try {
    const buffer = await readFileBuffer(file)
    try {
      result = await processInWorker(buffer)
    } catch (error) {
      if (error?.stlParseError) throw error
      // Fallback для окружений без module workers
      const fallbackBuffer = await readFileBuffer(file)
      result = processOnMainThread(fallbackBuffer)
    }
  } catch (error) {
    if (error?.message) throw error
    throw new Error('Не удалось прочитать STL')
  }
  const { geometry } = result
  if (!geometry?.attributes?.position?.count) {
    geometry?.dispose?.()
    throw new Error('В модели нет геометрии')
  }

  let thumbnail = null
  try {
    thumbnail = withThumbnail ? makeThumbnail(geometry, '#C0C5CE') : null
  } finally {
    geometry.dispose()
  }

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
