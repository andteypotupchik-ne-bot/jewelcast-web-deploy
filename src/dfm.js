// DFM-анализ триангулированной сетки (STL): толщина стенок, самопересечения,
// вывернутые нормали. Модуль не зависит от three/DOM, поэтому работает в Web
// Worker и в Node-тестах.

export const DFM_THIN_WALL_MM = 0.5
export const DFM_MAX_SELF_INTERSECTIONS = 10_000

const WELD_SCALE = 1000
const MAX_CANDIDATE_PAIRS = 3_000_000
const MAX_GRID_RES = 64

const EMPTY_RESULT = Object.freeze({
  isWatertight: false,
  openEdges: 0,
  totalEdges: 0,
  minWallThickness: null,
  thinAreaPercent: 0,
  selfIntersections: 0,
  invertedNormals: false,
})

function round(value, digits) {
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}

function buildTopology(positions, triCount) {
  const tri = new Int32Array(triCount * 3)
  const vertexMap = new Map()
  let vertexCount = 0
  for (let t = 0; t < triCount; t++) {
    const base = t * 9
    for (let k = 0; k < 3; k++) {
      const o = base + k * 3
      const x = positions[o]
      const y = positions[o + 1]
      const z = positions[o + 2]
      const key = `${Math.round(x * WELD_SCALE)},${Math.round(y * WELD_SCALE)},${Math.round(z * WELD_SCALE)}`
      let id = vertexMap.get(key)
      if (id === undefined) {
        id = vertexCount++
        vertexMap.set(key, id)
      }
      tri[t * 3 + k] = id
    }
  }
  return { tri, vertexCount }
}

function buildComponents(triCount, tri, vertexCount) {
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
  for (let t = 0; t < triCount; t++) {
    const a = tri[t * 3]
    union(a, tri[t * 3 + 1])
    union(a, tri[t * 3 + 2])
  }
  const rootToComp = new Int32Array(vertexCount).fill(-1)
  const triComp = new Int32Array(triCount)
  let compCount = 0
  for (let t = 0; t < triCount; t++) {
    const root = find(tri[t * 3])
    let comp = rootToComp[root]
    if (comp === -1) {
      comp = compCount++
      rootToComp[root] = comp
    }
    triComp[t] = comp
  }
  return { triComp, compCount }
}

function prepareMesh(positions, triCount) {
  let minX = Infinity
  let minY = Infinity
  let minZ = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let maxZ = -Infinity
  for (let t = 0; t < triCount; t++) {
    const base = t * 9
    for (let k = 0; k < 3; k++) {
      const o = base + k * 3
      const x = positions[o]
      const y = positions[o + 1]
      const z = positions[o + 2]
      if (x < minX) minX = x
      if (x > maxX) maxX = x
      if (y < minY) minY = y
      if (y > maxY) maxY = y
      if (z < minZ) minZ = z
      if (z > maxZ) maxZ = z
    }
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minY) || !Number.isFinite(minZ)
    || !Number.isFinite(maxX) || !Number.isFinite(maxY) || !Number.isFinite(maxZ)) {
    return null
  }
  const extent = Math.max(maxX - minX, maxY - minY, maxZ - minZ)
  const topology = buildTopology(positions, triCount)
  const { tri, vertexCount } = topology
  const { triComp, compCount } = buildComponents(triCount, tri, vertexCount)

  const normals = new Float64Array(triCount * 3)
  const areas = new Float64Array(triCount)
  const triBounds = new Float32Array(triCount * 6)
  const compVolume = new Float64Array(compCount)
  // Опорная точка рядом с моделью, чтобы формула объёма не теряла точность
  // на больших координатах.
  const refX = positions[0]
  const refY = positions[1]
  const refZ = positions[2]
  let totalArea = 0

  for (let t = 0; t < triCount; t++) {
    const base = t * 9
    const ax = positions[base]
    const ay = positions[base + 1]
    const az = positions[base + 2]
    const bx = positions[base + 3]
    const by = positions[base + 4]
    const bz = positions[base + 5]
    const cx = positions[base + 6]
    const cy = positions[base + 7]
    const cz = positions[base + 8]
    const e1x = bx - ax
    const e1y = by - ay
    const e1z = bz - az
    const e2x = cx - ax
    const e2y = cy - ay
    const e2z = cz - az
    const nx = e1y * e2z - e1z * e2y
    const ny = e1z * e2x - e1x * e2z
    const nz = e1x * e2y - e1y * e2x
    const len = Math.sqrt(nx * nx + ny * ny + nz * nz)
    if (len > 1e-18) {
      const inv = 1 / len
      normals[t * 3] = nx * inv
      normals[t * 3 + 1] = ny * inv
      normals[t * 3 + 2] = nz * inv
      const area = len * 0.5
      areas[t] = area
      totalArea += area
    }
    const bo = t * 6
    triBounds[bo] = Math.min(ax, bx, cx)
    triBounds[bo + 1] = Math.min(ay, by, cy)
    triBounds[bo + 2] = Math.min(az, bz, cz)
    triBounds[bo + 3] = Math.max(ax, bx, cx)
    triBounds[bo + 4] = Math.max(ay, by, cy)
    triBounds[bo + 5] = Math.max(az, bz, cz)

    const rax = ax - refX
    const ray = ay - refY
    const raz = az - refZ
    const rbx = bx - refX
    const rby = by - refY
    const rbz = bz - refZ
    const rcx = cx - refX
    const rcy = cy - refY
    const rcz = cz - refZ
    const triVolume = (
      rax * (rby * rcz - rbz * rcy)
      - ray * (rbx * rcz - rbz * rcx)
      + raz * (rbx * rcy - rby * rcx)
    ) / 6
    compVolume[triComp[t]] += triVolume
  }

  // Рёбра: count + суммарное направление обхода. Для замкнутой ориентированной
  // поверхности каждое ребро встречается ровно дважды в противоположных
  // направлениях. Заодно помечаем компоненты, у которых есть проблемные рёбра.
  const maxEdges = triCount * 3
  const edgeMap = new Map()
  const edgeCounts = new Int32Array(maxEdges)
  const edgeDirs = new Int16Array(maxEdges)
  const edgeOwner = new Int32Array(maxEdges)
  let edgeLen = 0
  const addEdge = (a, b, ownerTri) => {
    let lo = a
    let hi = b
    let dir = 1
    if (a > b) {
      lo = b
      hi = a
      dir = -1
    }
    const key = lo * vertexCount + hi
    let index = edgeMap.get(key)
    if (index === undefined) {
      index = edgeLen++
      edgeMap.set(key, index)
      edgeCounts[index] = 1
      edgeDirs[index] = dir
      edgeOwner[index] = ownerTri
    } else {
      edgeCounts[index] += 1
      edgeDirs[index] += dir
    }
  }
  for (let t = 0; t < triCount; t++) {
    const a = tri[t * 3]
    const b = tri[t * 3 + 1]
    const c = tri[t * 3 + 2]
    addEdge(a, b, t)
    addEdge(b, c, t)
    addEdge(c, a, t)
  }

  const compOpen = new Uint8Array(compCount)
  let openEdges = 0
  for (let e = 0; e < edgeLen; e++) {
    if (edgeCounts[e] !== 2 || edgeDirs[e] !== 0) {
      openEdges++
      compOpen[triComp[edgeOwner[e]]] = 1
    }
  }
  const isWatertight = edgeLen > 0 && openEdges === 0

  const flippedComp = new Uint8Array(compCount)
  let invertedNormals = false
  const volumeEps = Math.max(1e-9, extent * extent * extent * 1e-12)
  for (let c = 0; c < compCount; c++) {
    if (!compOpen[c] && compVolume[c] < -volumeEps) {
      flippedComp[c] = 1
      invertedNormals = true
    }
  }

  return {
    triCount,
    tri,
    triComp,
    compCount,
    flippedComp,
    normals,
    areas,
    triBounds,
    totalArea,
    minX,
    minY,
    minZ,
    maxX,
    maxY,
    maxZ,
    extent,
    isWatertight,
    openEdges,
    totalEdges: edgeLen,
    invertedNormals,
  }
}

function createGrid(mesh) {
  const { triCount, triBounds, minX, minY, minZ, maxX, maxY, maxZ } = mesh
  const extent = Math.max(mesh.extent, 1e-6)
  const pad = Math.max(extent * 1e-4, 1e-3)
  const gx0 = minX - pad
  const gy0 = minY - pad
  const gz0 = minZ - pad
  const res = Math.max(2, Math.min(MAX_GRID_RES, Math.ceil(Math.cbrt(Math.max(1, triCount)) * 1.5)))
  const cellSize = (extent + pad * 2) / res
  const nx = Math.max(1, Math.min(res, Math.ceil((maxX - minX + pad * 2) / cellSize)))
  const ny = Math.max(1, Math.min(res, Math.ceil((maxY - minY + pad * 2) / cellSize)))
  const nz = Math.max(1, Math.min(res, Math.ceil((maxZ - minZ + pad * 2) / cellSize)))
  const cellCount = nx * ny * nz
  const cellStart = new Int32Array(cellCount + 1)

  const clampCell = (value, limit) => (value < 0 ? 0 : (value >= limit ? limit - 1 : value))
  const triCellRange = (t) => {
    const bo = t * 6
    return {
      x0: clampCell(Math.floor((triBounds[bo] - gx0) / cellSize), nx),
      x1: clampCell(Math.floor((triBounds[bo + 3] - gx0) / cellSize), nx),
      y0: clampCell(Math.floor((triBounds[bo + 1] - gy0) / cellSize), ny),
      y1: clampCell(Math.floor((triBounds[bo + 4] - gy0) / cellSize), ny),
      z0: clampCell(Math.floor((triBounds[bo + 2] - gz0) / cellSize), nz),
      z1: clampCell(Math.floor((triBounds[bo + 5] - gz0) / cellSize), nz),
    }
  }

  for (let t = 0; t < triCount; t++) {
    const range = triCellRange(t)
    for (let z = range.z0; z <= range.z1; z++) {
      for (let y = range.y0; y <= range.y1; y++) {
        const row = nx * (y + ny * z)
        for (let x = range.x0; x <= range.x1; x++) {
          cellStart[row + x + 1]++
        }
      }
    }
  }
  for (let i = 1; i <= cellCount; i++) cellStart[i] += cellStart[i - 1]
  const cellItems = new Int32Array(cellStart[cellCount])
  const cursor = cellStart.slice(0, cellCount)
  for (let t = 0; t < triCount; t++) {
    const range = triCellRange(t)
    for (let z = range.z0; z <= range.z1; z++) {
      for (let y = range.y0; y <= range.y1; y++) {
        const row = nx * (y + ny * z)
        for (let x = range.x0; x <= range.x1; x++) {
          cellItems[cursor[row + x]++] = t
        }
      }
    }
  }

  return { gx0, gy0, gz0, cellSize, nx, ny, nz, cellCount, cellStart, cellItems }
}

function sharesVertex(tri, i0, j0) {
  for (let a = 0; a < 3; a++) {
    const va = tri[i0 + a]
    if (va === tri[j0] || va === tri[j0 + 1] || va === tri[j0 + 2]) return true
  }
  return false
}

function segmentIntersectsTriangle(
  p0x, p0y, p0z, p1x, p1y, p1z,
  ax, ay, az, bx, by, bz, cx, cy, cz,
  epsBary,
) {
  const dx = p1x - p0x
  const dy = p1y - p0y
  const dz = p1z - p0z
  const e1x = bx - ax
  const e1y = by - ay
  const e1z = bz - az
  const e2x = cx - ax
  const e2y = cy - ay
  const e2z = cz - az
  const px = dy * e2z - dz * e2y
  const py = dz * e2x - dx * e2z
  const pz = dx * e2y - dy * e2x
  const det = e1x * px + e1y * py + e1z * pz
  const detScale = Math.sqrt(dx * dx + dy * dy + dz * dz)
    * Math.sqrt(e1x * e1x + e1y * e1y + e1z * e1z)
    * Math.sqrt(e2x * e2x + e2y * e2y + e2z * e2z)
  if (Math.abs(det) < Math.max(1e-14, detScale * 1e-12)) return false
  const inv = 1 / det
  const tx = p0x - ax
  const ty = p0y - ay
  const tz = p0z - az
  const u = (tx * px + ty * py + tz * pz) * inv
  if (u < -epsBary || u > 1 + epsBary) return false
  const qx = ty * e1z - tz * e1y
  const qy = tz * e1x - tx * e1z
  const qz = tx * e1y - ty * e1x
  const v = (dx * qx + dy * qy + dz * qz) * inv
  if (v < -epsBary || u + v > 1 + epsBary) return false
  const t = (e2x * qx + e2y * qy + e2z * qz) * inv
  return t >= -epsBary && t <= 1 + epsBary
}

function coplanarTrianglesOverlap(positions, i, j, n1x, n1y, n1z, epsLen) {
  const ax = Math.abs(n1x)
  const ay = Math.abs(n1y)
  const az = Math.abs(n1z)
  let axis = 0
  if (ay > ax && ay >= az) axis = 1
  else if (az > ax && az > ay) axis = 2
  const project = (index) => {
    const o = index * 3
    if (axis === 0) return [positions[o + 1], positions[o + 2]]
    if (axis === 1) return [positions[o], positions[o + 2]]
    return [positions[o], positions[o + 1]]
  }
  const projA = [project(i * 3), project(i * 3 + 1), project(i * 3 + 2)]
  const projB = [project(j * 3), project(j * 3 + 1), project(j * 3 + 2)]
  const axes = []
  for (let k = 0; k < 3; k++) {
    const p = projA[k]
    const q = projA[(k + 1) % 3]
    axes.push([q[1] - p[1], p[0] - q[0]])
    const r = projB[k]
    const s = projB[(k + 1) % 3]
    axes.push([s[1] - r[1], r[0] - s[0]])
  }
  for (const [sx, sy] of axes) {
    const len = Math.sqrt(sx * sx + sy * sy)
    if (len < 1e-12) continue
    let minA = Infinity
    let maxA = -Infinity
    let minB = Infinity
    let maxB = -Infinity
    for (let k = 0; k < 3; k++) {
      const pa = projA[k][0] * sx + projA[k][1] * sy
      const pb = projB[k][0] * sx + projB[k][1] * sy
      if (pa < minA) minA = pa
      if (pa > maxA) maxA = pa
      if (pb < minB) minB = pb
      if (pb > maxB) maxB = pb
    }
    const tol = epsLen * len
    if (maxA <= minB + tol || maxB <= minA + tol) return false
  }
  return true
}

function trianglesIntersect(positions, normals, i, j, epsLen) {
  const i9 = i * 9
  const j9 = j * 9
  const ax = positions[i9]
  const ay = positions[i9 + 1]
  const az = positions[i9 + 2]
  const bx = positions[i9 + 3]
  const by = positions[i9 + 4]
  const bz = positions[i9 + 5]
  const cx = positions[i9 + 6]
  const cy = positions[i9 + 7]
  const cz = positions[i9 + 8]
  const dx = positions[j9]
  const dy = positions[j9 + 1]
  const dz = positions[j9 + 2]
  const ex = positions[j9 + 3]
  const ey = positions[j9 + 4]
  const ez = positions[j9 + 5]
  const fx = positions[j9 + 6]
  const fy = positions[j9 + 7]
  const fz = positions[j9 + 8]

  const n1x = normals[i * 3]
  const n1y = normals[i * 3 + 1]
  const n1z = normals[i * 3 + 2]
  const n2x = normals[j * 3]
  const n2y = normals[j * 3 + 1]
  const n2z = normals[j * 3 + 2]

  const dA0 = n2x * (ax - dx) + n2y * (ay - dy) + n2z * (az - dz)
  const dA1 = n2x * (bx - dx) + n2y * (by - dy) + n2z * (bz - dz)
  const dA2 = n2x * (cx - dx) + n2y * (cy - dy) + n2z * (cz - dz)
  if ((dA0 > epsLen && dA1 > epsLen && dA2 > epsLen)
    || (dA0 < -epsLen && dA1 < -epsLen && dA2 < -epsLen)) return false

  const dB0 = n1x * (dx - ax) + n1y * (dy - ay) + n1z * (dz - az)
  const dB1 = n1x * (ex - ax) + n1y * (ey - ay) + n1z * (ez - az)
  const dB2 = n1x * (fx - ax) + n1y * (fy - ay) + n1z * (fz - az)
  if ((dB0 > epsLen && dB1 > epsLen && dB2 > epsLen)
    || (dB0 < -epsLen && dB1 < -epsLen && dB2 < -epsLen)) return false

  if (Math.abs(dA0) <= epsLen && Math.abs(dA1) <= epsLen && Math.abs(dA2) <= epsLen
    && Math.abs(dB0) <= epsLen && Math.abs(dB1) <= epsLen && Math.abs(dB2) <= epsLen) {
    return coplanarTrianglesOverlap(positions, i, j, n1x, n1y, n1z, epsLen)
  }

  const epsBary = 1e-6
  if (segmentIntersectsTriangle(ax, ay, az, bx, by, bz, dx, dy, dz, ex, ey, ez, fx, fy, fz, epsBary)) return true
  if (segmentIntersectsTriangle(bx, by, bz, cx, cy, cz, dx, dy, dz, ex, ey, ez, fx, fy, fz, epsBary)) return true
  if (segmentIntersectsTriangle(cx, cy, cz, ax, ay, az, dx, dy, dz, ex, ey, ez, fx, fy, fz, epsBary)) return true
  if (segmentIntersectsTriangle(dx, dy, dz, ex, ey, ez, ax, ay, az, bx, by, bz, cx, cy, cz, epsBary)) return true
  if (segmentIntersectsTriangle(ex, ey, ez, fx, fy, fz, ax, ay, az, bx, by, bz, cx, cy, cz, epsBary)) return true
  if (segmentIntersectsTriangle(fx, fy, fz, dx, dy, dz, ax, ay, az, bx, by, bz, cx, cy, cz, epsBary)) return true
  return false
}

function countSelfIntersections(positions, mesh, grid) {
  const { triCount, tri, triBounds, normals, extent } = mesh
  if (triCount < 2) return 0
  const epsLen = Math.max(1e-6, extent * 1e-7)
  const epsBox = Math.max(1e-5, extent * 1e-6)
  const { cellStart, cellItems, cellCount } = grid
  const seen = new Set()
  let count = 0
  let capped = false

  for (let cell = 0; cell < cellCount && !capped; cell++) {
    const start = cellStart[cell]
    const end = cellStart[cell + 1]
    for (let ii = start; ii < end && !capped; ii++) {
      const i = cellItems[ii]
      const i0 = i * 3
      const bi = i * 6
      for (let jj = ii + 1; jj < end; jj++) {
        const j = cellItems[jj]
        if (sharesVertex(tri, i0, j * 3)) continue
        const bj = j * 6
        if (triBounds[bi] > triBounds[bj + 3] + epsBox
          || triBounds[bj] > triBounds[bi + 3] + epsBox
          || triBounds[bi + 1] > triBounds[bj + 4] + epsBox
          || triBounds[bj + 1] > triBounds[bi + 4] + epsBox
          || triBounds[bi + 2] > triBounds[bj + 5] + epsBox
          || triBounds[bj + 2] > triBounds[bi + 5] + epsBox) continue
        const key = i * triCount + j
        if (seen.has(key)) continue
        seen.add(key)
        if (seen.size > MAX_CANDIDATE_PAIRS) {
          capped = true
          break
        }
        if (trianglesIntersect(positions, normals, i, j, epsLen)) {
          count++
          if (count >= DFM_MAX_SELF_INTERSECTIONS) {
            capped = true
            break
          }
        }
      }
    }
  }
  return count
}

function rayTriangleDistance(ox, oy, oz, dx, dy, dz, positions, triIndex) {
  const o = triIndex * 9
  const ax = positions[o]
  const ay = positions[o + 1]
  const az = positions[o + 2]
  const e1x = positions[o + 3] - ax
  const e1y = positions[o + 4] - ay
  const e1z = positions[o + 5] - az
  const e2x = positions[o + 6] - ax
  const e2y = positions[o + 7] - ay
  const e2z = positions[o + 8] - az
  const px = dy * e2z - dz * e2y
  const py = dz * e2x - dx * e2z
  const pz = dx * e2y - dy * e2x
  const det = e1x * px + e1y * py + e1z * pz
  if (Math.abs(det) < 1e-14) return -1
  const inv = 1 / det
  const tx = ox - ax
  const ty = oy - ay
  const tz = oz - az
  const u = (tx * px + ty * py + tz * pz) * inv
  if (u < -1e-7 || u > 1 + 1e-7) return -1
  const qx = ty * e1z - tz * e1y
  const qy = tz * e1x - tx * e1z
  const qz = tx * e1y - ty * e1x
  const v = (dx * qx + dy * qy + dz * qz) * inv
  if (v < -1e-7 || u + v > 1 + 1e-7) return -1
  const t = (e2x * qx + e2y * qy + e2z * qz) * inv
  return t > 1e-9 ? t : -1
}

function clampCellIndex(value, limit) {
  if (value < 0) return 0
  if (value >= limit) return limit - 1
  return value
}

function computeThickness(positions, mesh, grid, includeField) {
  const {
    triCount, normals, areas, triComp, flippedComp, totalArea, extent,
  } = mesh
  const {
    gx0, gy0, gz0, cellSize, nx, ny, nz, cellStart, cellItems,
  } = grid
  const thicknessField = includeField ? new Float32Array(triCount) : null
  if (thicknessField) thicknessField.fill(NaN)
  const offset = Math.max(1e-4, Math.min(0.005, extent * 1e-5))
  const seen = new Int32Array(triCount)
  let stamp = 0
  let minThickness = Infinity
  let thinArea = 0

  for (let t = 0; t < triCount; t++) {
    const area = areas[t]
    if (!(area > 0)) continue
    const nxv = normals[t * 3]
    const nyv = normals[t * 3 + 1]
    const nzv = normals[t * 3 + 2]
    // У вывернутой замкнутой оболочки нормаль смотрит внутрь материала —
    // инвертируем направление луча, чтобы толщина считалась так же верно.
    const sign = flippedComp[triComp[t]] ? 1 : -1
    const dx = nxv * sign
    const dy = nyv * sign
    const dz = nzv * sign
    const base = t * 9
    const cx = (positions[base] + positions[base + 3] + positions[base + 6]) / 3
    const cy = (positions[base + 1] + positions[base + 4] + positions[base + 7]) / 3
    const cz = (positions[base + 2] + positions[base + 5] + positions[base + 8]) / 3
    const ox = cx + dx * offset
    const oy = cy + dy * offset
    const oz = cz + dz * offset

    let ix = clampCellIndex(Math.floor((ox - gx0) / cellSize), nx)
    let iy = clampCellIndex(Math.floor((oy - gy0) / cellSize), ny)
    let iz = clampCellIndex(Math.floor((oz - gz0) / cellSize), nz)

    const stepX = dx > 0 ? 1 : (dx < 0 ? -1 : 0)
    const stepY = dy > 0 ? 1 : (dy < 0 ? -1 : 0)
    const stepZ = dz > 0 ? 1 : (dz < 0 ? -1 : 0)
    let tMaxX = Infinity
    let tDeltaX = Infinity
    if (stepX > 0) {
      tMaxX = ((ix + 1) * cellSize + gx0 - ox) / dx
      tDeltaX = cellSize / dx
    } else if (stepX < 0) {
      tMaxX = (ix * cellSize + gx0 - ox) / dx
      tDeltaX = cellSize / -dx
    }
    let tMaxY = Infinity
    let tDeltaY = Infinity
    if (stepY > 0) {
      tMaxY = ((iy + 1) * cellSize + gy0 - oy) / dy
      tDeltaY = cellSize / dy
    } else if (stepY < 0) {
      tMaxY = (iy * cellSize + gy0 - oy) / dy
      tDeltaY = cellSize / -dy
    }
    let tMaxZ = Infinity
    let tDeltaZ = Infinity
    if (stepZ > 0) {
      tMaxZ = ((iz + 1) * cellSize + gz0 - oz) / dz
      tDeltaZ = cellSize / dz
    } else if (stepZ < 0) {
      tMaxZ = (iz * cellSize + gz0 - oz) / dz
      tDeltaZ = cellSize / -dz
    }

    stamp++
    let bestT = Infinity
    let guard = 0
    const maxSteps = 3 * (nx + ny + nz) + 8
    while (true) {
      const cell = ix + nx * (iy + ny * iz)
      const start = cellStart[cell]
      const end = cellStart[cell + 1]
      for (let k = start; k < end; k++) {
        const other = cellItems[k]
        if (other === t || seen[other] === stamp) continue
        seen[other] = stamp
        const hit = rayTriangleDistance(ox, oy, oz, dx, dy, dz, positions, other)
        if (hit > 0 && hit < bestT) bestT = hit
      }
      let axis = 0
      let nextT = tMaxX
      if (tMaxY < nextT) {
        nextT = tMaxY
        axis = 1
      }
      if (tMaxZ < nextT) {
        nextT = tMaxZ
        axis = 2
      }
      if (bestT <= nextT || nextT === Infinity) break
      if (axis === 0) {
        ix += stepX
        if (ix < 0 || ix >= nx) break
        tMaxX += tDeltaX
      } else if (axis === 1) {
        iy += stepY
        if (iy < 0 || iy >= ny) break
        tMaxY += tDeltaY
      } else {
        iz += stepZ
        if (iz < 0 || iz >= nz) break
        tMaxZ += tDeltaZ
      }
      if (++guard > maxSteps) break
    }

    if (bestT < Infinity) {
      const thickness = bestT + offset
      if (thicknessField) thicknessField[t] = thickness
      if (thickness < minThickness) minThickness = thickness
      if (thickness < DFM_THIN_WALL_MM) thinArea += area
    }
  }

  return {
    minWallThickness: Number.isFinite(minThickness) ? round(minThickness, 2) : null,
    thinAreaPercent: totalArea > 0 ? round((thinArea / totalArea) * 100, 1) : 0,
    thicknessField,
  }
}

// Полный анализ сетки. positions — non-indexed Float32Array/Float64Array
// (по 9 чисел на треугольник, как отдаёт STLLoader).
export function analyzeMeshData(positions, options = {}) {
  const {
    selfIntersections = true,
    wallThickness = true,
    includeThicknessField = false,
  } = options
  const triCount = Math.floor((positions?.length || 0) / 9)
  if (triCount < 1) {
    return {
      ...EMPTY_RESULT,
      ...(includeThicknessField ? { thicknessField: new Float32Array(0) } : {}),
    }
  }
  const mesh = prepareMesh(positions, triCount)
  if (!mesh) {
    return {
      ...EMPTY_RESULT,
      ...(includeThicknessField ? { thicknessField: new Float32Array(0) } : {}),
    }
  }
  const result = {
    isWatertight: mesh.isWatertight,
    openEdges: mesh.openEdges,
    totalEdges: mesh.totalEdges,
    minWallThickness: null,
    thinAreaPercent: 0,
    selfIntersections: 0,
    invertedNormals: mesh.invertedNormals,
  }
  let thicknessField = null
  if ((selfIntersections || wallThickness || includeThicknessField) && mesh.extent > 1e-9) {
    const grid = createGrid(mesh)
    if (selfIntersections) result.selfIntersections = countSelfIntersections(positions, mesh, grid)
    if (wallThickness || includeThicknessField) {
      const thickness = computeThickness(positions, mesh, grid, includeThicknessField)
      result.minWallThickness = thickness.minWallThickness
      result.thinAreaPercent = thickness.thinAreaPercent
      thicknessField = thickness.thicknessField
    }
  }
  if (includeThicknessField) {
    result.thicknessField = thicknessField || new Float32Array(triCount).fill(NaN)
  }
  return result
}

export function hasDfmData(meshCheck) {
  if (!meshCheck || typeof meshCheck !== 'object') return false
  return meshCheck.minWallThickness !== undefined
    || meshCheck.thinAreaPercent !== undefined
    || meshCheck.selfIntersections !== undefined
    || meshCheck.invertedNormals !== undefined
}

export function summarizeDfm(meshCheck) {
  const known = hasDfmData(meshCheck)
  const minRaw = Number(meshCheck?.minWallThickness)
  const minWallThickness = known && meshCheck.minWallThickness != null && Number.isFinite(minRaw) && minRaw > 0
    ? minRaw
    : null
  const thinRaw = Number(meshCheck?.thinAreaPercent)
  const thinAreaPercent = known && Number.isFinite(thinRaw) ? Math.max(0, thinRaw) : 0
  const selfRaw = Number(meshCheck?.selfIntersections)
  const selfIntersections = known && Number.isFinite(selfRaw) ? Math.max(0, Math.floor(selfRaw)) : 0
  const invertedNormals = known && meshCheck.invertedNormals === true
  const hasThinWall = minWallThickness != null && minWallThickness < DFM_THIN_WALL_MM
  return {
    known,
    minWallThickness,
    thinAreaPercent,
    selfIntersections,
    invertedNormals,
    hasThinWall,
    hasThinArea: thinAreaPercent > 0,
    hasIssues: hasThinWall || thinAreaPercent > 0 || selfIntersections > 0 || invertedNormals,
  }
}

// Тепловая карта: линейные RGB-компоненты для вершинного цвета three.js.
const HEAT_STOPS = [
  [0, [255, 45, 45]],
  [0.4, [255, 120, 0]],
  [0.6, [250, 204, 21]],
  [1.0, [34, 197, 94]],
  [1.5, [59, 130, 246]],
]

function srgbToLinear(value) {
  const c = value / 255
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
}

export function thicknessHeatColor(mm) {
  if (!Number.isFinite(mm)) {
    return {
      r: srgbToLinear(142),
      g: srgbToLinear(146),
      b: srgbToLinear(154),
    }
  }
  const value = Math.max(0, mm)
  let lo = HEAT_STOPS[0]
  let hi = HEAT_STOPS[HEAT_STOPS.length - 1]
  if (value <= lo[0]) hi = lo
  else if (value >= hi[0]) lo = hi
  else {
    for (let i = 0; i < HEAT_STOPS.length - 1; i++) {
      if (value >= HEAT_STOPS[i][0] && value <= HEAT_STOPS[i + 1][0]) {
        lo = HEAT_STOPS[i]
        hi = HEAT_STOPS[i + 1]
        break
      }
    }
  }
  const span = hi[0] - lo[0]
  const t = span > 0 ? (value - lo[0]) / span : 0
  const r = lo[1][0] + (hi[1][0] - lo[1][0]) * t
  const g = lo[1][1] + (hi[1][1] - lo[1][1]) * t
  const b = lo[1][2] + (hi[1][2] - lo[1][2]) * t
  return {
    r: srgbToLinear(r),
    g: srgbToLinear(g),
    b: srgbToLinear(b),
  }
}
