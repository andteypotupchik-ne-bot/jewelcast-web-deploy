import * as THREE from 'three'
import { applyAutoSmoothNormals } from '../smoothing'

self.onmessage = (event) => {
  const { positions, normals } = event.data || {}
  try {
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(positions), 3))
    geometry.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(normals), 3))
    const smoothed = applyAutoSmoothNormals(geometry)
    const result = smoothed.attributes.normal.array
    self.postMessage({ ok: true, normals: result.buffer }, [result.buffer])
  } catch (error) {
    self.postMessage({ ok: false, error: error?.message || String(error) })
  }
}
