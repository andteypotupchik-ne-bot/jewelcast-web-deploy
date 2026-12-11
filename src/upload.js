import { STLLoader } from 'three/examples/jsm/loaders/STLLoader'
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

export async function prepareModelUpload(file, options = {}) {
  const { smoothing = true, withThumbnail = true } = options
  if (!file) throw new Error('Файл не выбран')
  if (!file.name.toLowerCase().endsWith('.stl')) throw new Error('Поддерживаются только STL-файлы')
  if (file.size > 150 * 1024 * 1024) throw new Error('Файл больше 150 МБ')

  const buffer = await file.arrayBuffer()
  const loader = new STLLoader()
  const geometry = loader.parse(buffer)
  if (!geometry?.attributes?.position?.count) throw new Error('В модели нет геометрии')

  const stats = analyzeGeometry(geometry)
  const meshCheck = checkMesh(geometry)
  const thumbnail = withThumbnail ? makeThumbnail(geometry, '#C0C5CE', smoothing) : null
  const dataUrl = await readAsDataUrl(file)
  const dataBase64 = dataUrl.slice(dataUrl.indexOf(',') + 1)

  const name = file.name.replace(/\.stl$/i, '').replace(/[_-]+/g, ' ').trim() || 'Без названия'

  return {
    name,
    fileName: file.name,
    dataBase64,
    thumbnail,
    stats,
    meshCheck,
    smoothing,
  }
}
