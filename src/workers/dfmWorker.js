import { analyzeMeshData } from '../dfm.js'

self.onmessage = (event) => {
  const { buffer } = event.data || {}
  try {
    const positions = new Float32Array(buffer)
    const result = analyzeMeshData(positions, {
      selfIntersections: false,
      wallThickness: true,
      includeThicknessField: true,
    })
    const field = result.thicknessField || new Float32Array(0)
    self.postMessage(
      {
        ok: true,
        thickness: field.buffer,
        minWallThickness: result.minWallThickness,
        thinAreaPercent: result.thinAreaPercent,
      },
      [field.buffer],
    )
  } catch (error) {
    self.postMessage({ ok: false, error: error?.message || 'Не удалось рассчитать толщину стенок' })
  }
}
