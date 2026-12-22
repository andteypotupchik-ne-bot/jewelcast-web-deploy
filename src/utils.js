import * as THREE from 'three'

function disposeGeometry(geometry) {
  try {
    geometry?.dispose?.()
  } catch {
    // временная геометрия уже могла быть освобождена
  }
}

function withNonIndexed(geometry, callback) {
  const source = geometry?.index ? geometry.toNonIndexed() : geometry
  try {
    return callback(source)
  } finally {
    if (source !== geometry) disposeGeometry(source)
  }
}

export function analyzeGeometry(geometry) {
  return withNonIndexed(geometry, (geom) => {
    const position = geom?.attributes?.position
    if (!position || position.count < 3) {
      return { volume: 0, bbox: { x: 0, y: 0, z: 0 }, polygons: 0 }
    }
    const array = position.array
    const vertexCount = position.count
    const parent = new Int32Array(vertexCount)
    for (let i = 0; i < vertexCount; i++) parent[i] = i
    const find = (x) => {
      let root = x
      while (parent[root] !== root) root = parent[root]
      while (parent[x] !== x) {
        const next = parent[x]
        parent[x] = root
        x = next
      }
      return root
    }
    const union = (a, b) => {
      const ra = find(a)
      const rb = find(b)
      if (ra !== rb) parent[rb] = ra
    }

    // Объединяем вершины с одинаковыми координатами, чтобы найти связные
    // оболочки. Для каждой оболочки объём берём по модулю: так разнонаправленные
    // (перевёрнутые) замкнутые компоненты не вычитаются друг из друга.
    const r = 1000
    const spatial = new Map()
    const vertexIndex = new Int32Array(vertexCount)
    for (let i = 0; i < vertexCount; i++) {
      const offset = i * 3
      const key = `${Math.round(array[offset] * r)},${Math.round(array[offset + 1] * r)},${Math.round(array[offset + 2] * r)}`
      const existing = spatial.get(key)
      if (existing === undefined) {
        spatial.set(key, i)
        vertexIndex[i] = i
      } else {
        vertexIndex[i] = existing
      }
    }
    for (let i = 0; i + 2 < vertexCount; i += 3) {
      const a = vertexIndex[i]
      union(a, vertexIndex[i + 1])
      union(a, vertexIndex[i + 2])
    }

    const componentVolumes = new Map()
    for (let i = 0; i + 2 < vertexCount; i += 3) {
      const i0 = i * 3
      const i1 = (i + 1) * 3
      const i2 = (i + 2) * 3
      const ax = array[i0], ay = array[i0 + 1], az = array[i0 + 2]
      const bx = array[i1], by = array[i1 + 1], bz = array[i1 + 2]
      const cx = array[i2], cy = array[i2 + 1], cz = array[i2 + 2]
      const triVolume = (
        ax * (by * cz - bz * cy)
        - ay * (bx * cz - bz * cx)
        + az * (bx * cy - by * cx)
      ) / 6
      const root = find(vertexIndex[i])
      componentVolumes.set(root, (componentVolumes.get(root) || 0) + triVolume)
    }

    let volume = 0
    for (const componentVolume of componentVolumes.values()) {
      volume += Math.abs(componentVolume)
    }

    geom.computeBoundingBox()
    const size = new THREE.Vector3()
    geom.boundingBox?.getSize(size)

    return {
      volume,
      bbox: { x: size.x, y: size.y, z: size.z },
      polygons: Math.floor(vertexCount / 3),
    }
  })
}

export function checkMesh(geometry) {
  return withNonIndexed(geometry, (geom) => {
    const position = geom?.attributes?.position
    if (!position || position.count < 3) {
      return { isWatertight: false, openEdges: 0, totalEdges: 0 }
    }
    const array = position.array
    const edgeMap = new Map()

    const addEdge = (ax, ay, az, bx, by, bz) => {
      const r = 1000
      const a = `${Math.round(ax * r)},${Math.round(ay * r)},${Math.round(az * r)}`
      const b = `${Math.round(bx * r)},${Math.round(by * r)},${Math.round(bz * r)}`
      const forward = a < b
      const key = forward ? `${a}|${b}` : `${b}|${a}`
      const entry = edgeMap.get(key)
      if (entry) {
        entry.count += 1
        entry.dir += forward ? 1 : -1
      } else {
        edgeMap.set(key, { count: 1, dir: forward ? 1 : -1 })
      }
    }

    for (let i = 0; i + 8 < array.length; i += 9) {
      const ax = array[i], ay = array[i + 1], az = array[i + 2]
      const bx = array[i + 3], by = array[i + 4], bz = array[i + 5]
      const cx = array[i + 6], cy = array[i + 7], cz = array[i + 8]
      addEdge(ax, ay, az, bx, by, bz)
      addEdge(bx, by, bz, cx, cy, cz)
      addEdge(cx, cy, cz, ax, ay, az)
    }

    let openEdges = 0
    for (const { count, dir } of edgeMap.values()) {
      // Замкнутая ориентированная поверхность: каждое ребро ровно у двух
      // треугольников и обходится ими в противоположных направлениях.
      if (count !== 2 || dir !== 0) openEdges++
    }

    return {
      isWatertight: edgeMap.size > 0 && openEdges === 0,
      openEdges,
      totalEdges: edgeMap.size,
    }
  })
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
  let source = geo
  try {
    if (scale !== 1) geo.scale(scale, scale, scale)
    if (geo.index) source = geo.toNonIndexed()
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
  } finally {
    if (source !== geo) disposeGeometry(source)
    disposeGeometry(geo)
  }
}

export function downloadSTL(geometry, scale, filename, header) {
  const blob = geometryToBinarySTL(geometry, scale, header)
  downloadBlob(blob, filename)
}