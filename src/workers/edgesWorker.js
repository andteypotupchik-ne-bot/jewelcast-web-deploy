import * as THREE from 'three'

self.onmessage = (event) => {
  const { positions, threshold = 6 } = event.data || {}
  try {
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(positions), 3))
    const edges = new THREE.EdgesGeometry(geometry, threshold)
    const attr = edges.attributes?.position
    const result = attr ? attr.array.slice() : new Float32Array(0)
    geometry.dispose()
    edges.dispose()
    self.postMessage({ ok: true, positions: result.buffer }, [result.buffer])
  } catch (error) {
    self.postMessage({ ok: false, error: error?.message || String(error) })
  }
}
