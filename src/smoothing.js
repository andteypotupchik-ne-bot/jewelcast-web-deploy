import * as THREE from 'three'
import { toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js'

// Как "Smooth by angle" в Fusion: рёбра с углом больше порога остаются острыми,
// более пологие переходы получают общие нормали и выглядят гладко.
export const AUTO_SMOOTH_ANGLE_DEG = 60

// Дополнительно сохраняем крупные плоские грани (фасетки камней): даже если
// соседние треугольники почти компланарны, вся грань остаётся плоской.
// Но только если грань реально ограничена острыми рёбрами: иначе каждая
// плоская ячейка тесселяции цилиндра (кольцо, шинка) превращается в фасетку.
const COPLANAR_EPS_DEG = 0.08
const MIN_PATCH_AREA_RATIO = 0.0004
// Граница плоской фасетки камня должна заметно отличаться от соседних граней.
// Это отдельный, более мягкий порог, чем угол сглаживания: на металле пологие
// переходы до 60° сглаживаются, а крупные плоские фасетки камней сохраняются.
const FACET_BORDER_ANGLE_DEG = 18
// Почти весь контур должен состоять из заметных рёбер. Иначе боковые стенки
// цилиндра/кольца (у них верх и низ — острые кромки, а боковые стороны — нет)
// ошибочно считаются плоской фасеткой и превращаются в вертикальные полосы.
const MIN_SHARP_BORDER_RATIO = 0.98

export function applyAutoSmoothNormals(geometry, angleDeg = AUTO_SMOOTH_ANGLE_DEG) {
  const creaseAngle = THREE.MathUtils.degToRad(angleDeg)
  // toCreasedNormals возвращает новую non-indexed геометрию для indexed-входа
  // и тот же объект для уже non-indexed входа. Исходную geometry здесь не
  // dispose'им: ей владеет вызывающий код (Viewport/воркер).
  const result = toCreasedNormals(geometry, creaseAngle)
  try {
    return applyFacetNormals(result)
  } catch (error) {
    // Если toCreasedNormals создал новый буфер, освобождаем его при ошибке;
    // переданный вызывающим geometry не трогаем.
    if (result && result !== geometry) result.dispose()
    throw error
  }
}

function applyFacetNormals(result) {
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
  const facetBorderDot = Math.cos(THREE.MathUtils.degToRad(FACET_BORDER_ANGLE_DEG))
  const edgeMap = new Map()
  const edgePairs = []
  for (let t = 0; t < triCount; t++) {
    for (let i = 0; i < 3; i++) {
      const ia = t * 3 + i
      const ib = t * 3 + ((i + 1) % 3)
      const k1 = vertexKey(ia)
      const k2 = vertexKey(ib)
      const key = k1 < k2 ? `${k1}|${k2}` : `${k2}|${k1}`
      const other = edgeMap.get(key)
      if (other === undefined) {
        a.fromBufferAttribute(position, ia)
        b.fromBufferAttribute(position, ib)
        edgeMap.set(key, { tri: t, len: a.distanceTo(b) })
      } else {
        edgePairs.push([other.tri, t, other.len])
        const dot =
          faceNormals[t * 3] * faceNormals[other.tri * 3] +
          faceNormals[t * 3 + 1] * faceNormals[other.tri * 3 + 1] +
          faceNormals[t * 3 + 2] * faceNormals[other.tri * 3 + 2]
        if (dot >= coplanarDot) union(other.tri, t)
      }
    }
  }

  const patchArea = new Float32Array(triCount)
  const perimeter = new Float32Array(triCount)
  const sharpPerimeter = new Float32Array(triCount)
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

  for (const [t1, t2, len] of edgePairs) {
    const r1 = find(t1)
    const r2 = find(t2)
    if (r1 === r2) continue
    const dot =
      faceNormals[t1 * 3] * faceNormals[t2 * 3] +
      faceNormals[t1 * 3 + 1] * faceNormals[t2 * 3 + 1] +
      faceNormals[t1 * 3 + 2] * faceNormals[t2 * 3 + 2]
    const sharp = dot <= facetBorderDot + 1e-6
    perimeter[r1] += len
    perimeter[r2] += len
    if (sharp) {
      sharpPerimeter[r1] += len
      sharpPerimeter[r2] += len
    }
  }

  for (const [root, tris] of patchTris) {
    if (patchArea[root] < minPatchArea) continue
    // Фасетку камня делаем плоской только когда её контур в основном состоит
    // из острых рёбер. Плоские ячейки гладкой поверхности (стенка кольца)
    // остаются с усреднёнными нормалями и выглядят без полос.
    if (perimeter[root] <= 0) continue
    if (sharpPerimeter[root] / perimeter[root] < MIN_SHARP_BORDER_RATIO) continue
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
