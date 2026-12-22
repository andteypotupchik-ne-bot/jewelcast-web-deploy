import * as THREE from 'three'

export function analyzeGeometry(geometry) {
  let geom = geometry.index ? geometry.toNonIndexed() : geometry
  const position = geom.attributes.position
  const array = position.array
  let volume = 0

  for (let i = 0; i < array.length; i += 9) {
    const ax = array[i], ay = array[i + 1], az = array[i + 2]
    const bx = array[i + 3], by = array[i + 4], bz = array[i + 5]
    const cx = array[i + 6], cy = array[i + 7], cz = array[i + 8]
    volume += (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6
  }

  volume = Math.abs(volume)
  geom.computeBoundingBox()
  const size = new THREE.Vector3()
  geom.boundingBox.getSize(size)

  return {
    volume,
    bbox: { x: size.x, y: size.y, z: size.z },
    polygons: position.count / 3,
  }
}

export function checkMesh(geometry) {
  let geom = geometry.index ? geometry.toNonIndexed() : geometry
  const position = geom.attributes.position
  const array = position.array
  const edgeMap = new Map()

  const addEdge = (ax, ay, az, bx, by, bz) => {
    const r = 1000
    const a = `${Math.round(ax * r)},${Math.round(ay * r)},${Math.round(az * r)}`
    const b = `${Math.round(bx * r)},${Math.round(by * r)},${Math.round(bz * r)}`
    const key = a < b ? `${a}|${b}` : `${b}|${a}`
    edgeMap.set(key, (edgeMap.get(key) || 0) + 1)
  }

  for (let i = 0; i < array.length; i += 9) {
    const ax = array[i], ay = array[i + 1], az = array[i + 2]
    const bx = array[i + 3], by = array[i + 4], bz = array[i + 5]
    const cx = array[i + 6], cy = array[i + 7], cz = array[i + 8]
    addEdge(ax, ay, az, bx, by, bz)
    addEdge(bx, by, bz, cx, cy, cz)
    addEdge(cx, cy, cz, ax, ay, az)
  }

  let openEdges = 0
  edgeMap.forEach((count) => { if (count === 1) openEdges++ })

  return { isWatertight: openEdges === 0, openEdges, totalEdges: edgeMap.size }
}

export function calculateWeight(volumeMm3, density) {
  return (volumeMm3 * density) / 1000
}

export function shrinkFactor(percent) {
  const p = Math.min(Math.max(Number(percent) || 0, 0), 25)
  if (p <= 0) return 1
  return 1 / (1 - p / 100)
}

export function scaledStats(stats, factor) {
  if (!stats || factor === 1) return stats
  return {
    ...stats,
    volume: stats.volume * factor ** 3,
    bbox: {
      x: stats.bbox.x * factor,
      y: stats.bbox.y * factor,
      z: stats.bbox.z * factor,
    },
  }
}

export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

export function geometryToBinarySTL(geometry, scale = 1, header = 'JewelCast binary STL') {
  const geo = geometry.clone()
  if (scale !== 1) geo.scale(scale, scale, scale)
  const source = geo.index ? geo.toNonIndexed() : geo
  const position = source.attributes.position
  const triCount = Math.floor(position.count / 3)
  const buffer = new ArrayBuffer(84 + triCount * 50)
  const view = new DataView(buffer)

  // Заголовок бинарного STL (80 байт) не участвует в геометрии: используем его
  // для водяного знака, чтобы скачанный файл можно было отследить до источника.
  const headerText = String(header || 'JewelCast binary STL').replace(/[^\x20-\x7E]/g, ' ').slice(0, 80)
  new Uint8Array(buffer, 0, 80).fill(0x20)
  for (let i = 0; i < headerText.length; i++) view.setUint8(i, headerText.charCodeAt(i))
  view.setUint32(80, triCount, true)

  const a = new THREE.Vector3()
  const b = new THREE.Vector3()
  const c = new THREE.Vector3()
  const ab = new THREE.Vector3()
  const ac = new THREE.Vector3()
  const normal = new THREE.Vector3()
  let offset = 84

  for (let i = 0; i < triCount; i++) {
    a.fromBufferAttribute(position, i * 3)
    b.fromBufferAttribute(position, i * 3 + 1)
    c.fromBufferAttribute(position, i * 3 + 2)
    ab.subVectors(b, a)
    ac.subVectors(c, a)
    normal.crossVectors(ab, ac).normalize()

    view.setFloat32(offset, normal.x, true)
    view.setFloat32(offset + 4, normal.y, true)
    view.setFloat32(offset + 8, normal.z, true)
    offset += 12
    for (const v of [a, b, c]) {
      view.setFloat32(offset, v.x, true)
      view.setFloat32(offset + 4, v.y, true)
      view.setFloat32(offset + 8, v.z, true)
      offset += 12
    }
    view.setUint16(offset, 0, true)
    offset += 2
  }

  return new Blob([buffer], { type: 'model/stl' })
}

export function downloadSTL(geometry, scale, filename, header) {
  const blob = geometryToBinarySTL(geometry, scale, header)
  downloadBlob(blob, filename)
}