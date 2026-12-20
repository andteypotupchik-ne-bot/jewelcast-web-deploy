import { STLLoader } from 'three/examples/jsm/loaders/STLLoader'
import * as THREE from 'three'
import { analyzeGeometry, checkMesh } from './utils'
import { makeThumbnail } from './thumbnail'

function readAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(new Error('Не удалось прочитать файл'))
    reader.readAsDataURL(file)
  })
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
    const finish = (fn, value) => {
      worker.terminate()
      fn(value)
    }
    worker.onmessage = (event) => {
      const data = event.data || {}
      if (!data.ok) {
        finish(reject, new Error(data.error || 'Не удалось прочитать STL'))
        return
      }
      const geometry = new THREE.BufferGeometry()
      geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(data.position), 3))
      finish(resolve, { stats: data.stats, meshCheck: data.meshCheck, geometry })
    }
    worker.onerror = () => finish(reject, new Error('Ошибка обработки STL'))
    worker.postMessage({ buffer }, [buffer])
  })
}

function processOnMainThread(buffer) {
  const geometry = new STLLoader().parse(buffer)
  if (!geometry?.attributes?.position?.count) throw new Error('В модели нет геометрии')
  return {
    stats: analyzeGeometry(geometry),
    meshCheck: checkMesh(geometry),
    geometry,
  }
}

export function fileToBase64(file) {
  return readAsDataUrl(file).then((dataUrl) => dataUrl.slice(dataUrl.indexOf(',') + 1))
}

export async function prepareModelUpload(file, options = {}) {
  const { withThumbnail = true } = options
  if (!file) throw new Error('Файл не выбран')
  if (!file.name.toLowerCase().endsWith('.stl')) throw new Error('Поддерживаются только STL-файлы')
  if (file.size > 150 * 1024 * 1024) throw new Error('Файл больше 150 МБ')

  const buffer = await file.arrayBuffer()
  let result
  try {
    result = await processInWorker(buffer)
  } catch {
    // Fallback для окружений без module workers
    const fallbackBuffer = await file.arrayBuffer()
    result = processOnMainThread(fallbackBuffer)
  }
  const { geometry } = result
  if (!geometry?.attributes?.position?.count) throw new Error('В модели нет геометрии')

  const thumbnail = withThumbnail ? makeThumbnail(geometry, '#C0C5CE') : null
  geometry.dispose()

  const name = file.name.replace(/\.stl$/i, '').replace(/[_-]+/g, ' ').trim() || 'Без названия'

  return {
    name,
    fileName: file.name,
    file,
    thumbnail,
    stats: result.stats,
    meshCheck: result.meshCheck,
  }
}
