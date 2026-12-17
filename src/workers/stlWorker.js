import { STLLoader } from 'three/examples/jsm/loaders/STLLoader'
import { analyzeGeometry, checkMesh } from '../utils'

self.onmessage = (event) => {
  const { buffer } = event.data || {}
  try {
    const geometry = new STLLoader().parse(buffer)
    const position = geometry?.attributes?.position
    if (!position?.count) {
      self.postMessage({ ok: false, error: 'В модели нет геометрии' })
      return
    }
    const stats = analyzeGeometry(geometry)
    const meshCheck = checkMesh(geometry)
    const copy = new Float32Array(position.array)
    self.postMessage(
      { ok: true, stats, meshCheck, position: copy.buffer, count: position.count },
      [copy.buffer],
    )
  } catch (error) {
    self.postMessage({ ok: false, error: error?.message || 'Не удалось прочитать STL' })
  }
}
