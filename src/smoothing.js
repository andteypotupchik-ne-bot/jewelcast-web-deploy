import * as THREE from 'three'
import { toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js'

// Как "Smooth by angle" в Fusion: рёбра с углом больше порога остаются острыми,
// более пологие переходы получают общие нормали и выглядят гладко.
export const AUTO_SMOOTH_ANGLE_DEG = 30

// Дополнительно сохраняем крупные плоские грани (фасетки камней): даже если
// соседние треугольники почти компланарны, вся грань остаётся плоской.
const COPLANAR_EPS_DEG = 0.08
const MIN_PATCH_AREA_RATIO = 0.0004

export function applyAutoSmoothNormals(geometry, angleDeg = AUTO_SMOOTH_ANGLE_DEG) {
  const result = toCreasedNormals(geometry, THREE.MathUtils.degToRad(angleDeg))
  const position = result.attributes?.position
  const normal = result.attributes?.normal
  if (!position || !normal) return result

  const triCount = Math.floor(position.count / 3)
  if (triCount < 4) return result

  const faceNormals = new Float32Array(triCount * 3)
  const faceAreas = new Float32Array(triCount)
  let totalArea = 0

  const a = new THREE.Vector3()
  const b = new THREE.Vector3()
  const c = new THREE.Vector3()
  const ab = new THREE.Vector3()
  const ac = new THREE.Vector3()
  const cross = new THREE.Vector3()

  for (let t = 0; t < triCount; t++) {
    a.fromBufferAttribute(position, t * 3)
    b.fromBufferAttribute(position, t * 3 + 1)
    c.fromBufferAttribute(position, t * 3 + 2)
    ab.subVectors(b, a)
    ac.subVectors(c, a)
    cross.crossVectors(ab, ac)
    const area = cross.length() * 0.5
    faceAreas[t] = area
    totalArea += area
    cross.normalize()
    faceNormals[t * 3] = cross.x
    faceNormals[t * 3 + 1] = cross.y
    faceNormals[t * 3 + 2] = cross.z
  }

  const minPatchArea = Math.max(totalArea * MIN_PATCH_AREA_RATIO, 1e-6)
  const quant = 10000
  const vertexKey = (index) =>
    `${Math.round(position.getX(index) * quant)},${Math.round(position.getY(index) * quant)},${Math.round(position.getZ(index) * quant)}`

  const parent = new Int32Array(triCount)
  for (let i = 0; i < triCount; i++) parent[i] = i
  const find = (x) => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]]
      x = parent[x]
    }
    return x
  }
  const union = (x, y) => {
    const aRoot = find(x)
    const bRoot = find(y)
    if (aRoot !== bRoot) parent[bRoot] = aRoot
  }

  const coplanarDot = Math.cos(THREE.MathUtils.degToRad(COPLANAR_EPS_DEG))
  const edgeMap = new Map()
  for (let t = 0; t < triCount; t++) {
    for (let i = 0; i < 3; i++) {
      const k1 = vertexKey(t * 3 + i)
      const k2 = vertexKey(t * 3 + ((i + 1) % 3))
      const key = k1 < k2 ? `${k1}|${k2}` : `${k2}|${k1}`
      const other = edgeMap.get(key)
      if (other === undefined) {
        edgeMap.set(key, t)
      } else {
        const dot =
          faceNormals[t * 3] * faceNormals[other * 3] +
          faceNormals[t * 3 + 1] * faceNormals[other * 3 + 1] +
          faceNormals[t * 3 + 2] * faceNormals[other * 3 + 2]
        if (dot >= coplanarDot) union(other, t)
      }
    }
  }

  const patchArea = new Float32Array(triCount)
  const patchTris = new Map()
  for (let t = 0; t < triCount; t++) {
    const root = find(t)
    patchArea[root] += faceAreas[t]
    let list = patchTris.get(root)
    if (!list) {
      list = []
      patchTris.set(root, list)
    }
    list.push(t)
  }

  for (const [root, tris] of patchTris) {
    if (patchArea[root] < minPatchArea) continue
    // Средняя нормаль плоской грани
    let nx = 0
    let ny = 0
    let nz = 0
    for (const t of tris) {
      nx += faceNormals[t * 3]
      ny += faceNormals[t * 3 + 1]
      nz += faceNormals[t * 3 + 2]
    }
    const length = Math.hypot(nx, ny, nz) || 1
    nx /= length
    ny /= length
    nz /= length
    for (const t of tris) {
      for (let i = 0; i < 3; i++) {
        normal.setXYZ(t * 3 + i, nx, ny, nz)
      }
    }
  }

  normal.needsUpdate = true
  return result
}
