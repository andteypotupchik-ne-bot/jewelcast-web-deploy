import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import * as THREE from 'three'
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js'
import {
  DFM_THIN_WALL_MM,
  analyzeMeshData,
  hasDfmData,
  summarizeDfm,
  thicknessHeatColor,
} from '../src/dfm.js'
import { checkMesh } from '../src/utils.js'

function makeBox(sx, sy, sz, inverted = false) {
  const faces = [
    [[0, 0, 0], [0, sy, 0], [sx, sy, 0]], [[0, 0, 0], [sx, sy, 0], [sx, 0, 0]],
    [[0, 0, sz], [sx, 0, sz], [sx, sy, sz]], [[0, 0, sz], [sx, sy, sz], [0, sy, sz]],
    [[0, 0, 0], [sx, 0, 0], [sx, 0, sz]], [[0, 0, 0], [sx, 0, sz], [0, 0, sz]],
    [[0, sy, 0], [0, sy, sz], [sx, sy, sz]], [[0, sy, 0], [sx, sy, sz], [sx, sy, 0]],
    [[0, 0, 0], [0, 0, sz], [0, sy, sz]], [[0, 0, 0], [0, sy, sz], [0, sy, 0]],
    [[sx, 0, 0], [sx, sy, 0], [sx, sy, sz]], [[sx, 0, 0], [sx, sy, sz], [sx, 0, sz]],
  ]
  const arr = new Float32Array(faces.length * 9)
  faces.forEach((tri, i) => {
    const order = inverted ? [0, 2, 1] : [0, 1, 2]
    order.forEach((k, j) => {
      arr[i * 9 + j * 3] = tri[k][0]
      arr[i * 9 + j * 3 + 1] = tri[k][1]
      arr[i * 9 + j * 3 + 2] = tri[k][2]
    })
  })
  return arr
}

function appendMesh(...parts) {
  const total = parts.reduce((sum, part) => sum + part.length, 0)
  const out = new Float32Array(total)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

test('closed box: watertight and uniform wall thickness', () => {
  const res = analyzeMeshData(makeBox(10, 10, 10))
  assert.deepEqual(res, {
    isWatertight: true,
    openEdges: 0,
    totalEdges: 18,
    minWallThickness: 10,
    thinAreaPercent: 0,
    selfIntersections: 0,
    invertedNormals: false,
  })
})

test('thin plate reports thickness below 0.5 mm and thin area share', () => {
  const res = analyzeMeshData(makeBox(10, 10, 0.3))
  assert.equal(res.isWatertight, true)
  assert.ok(Math.abs(res.minWallThickness - 0.3) < 0.02, `thickness ${res.minWallThickness}`)
  // Две большие грани 10×10 из общей площади 212 мм² → ~94%.
  assert.ok(res.thinAreaPercent > 85 && res.thinAreaPercent < 100, `thin area ${res.thinAreaPercent}`)
  assert.equal(res.selfIntersections, 0)
})

test('inverted closed component flags flipped normals but still measures thickness', () => {
  const res = analyzeMeshData(makeBox(10, 10, 10, true))
  assert.equal(res.isWatertight, true)
  assert.equal(res.invertedNormals, true)
  assert.ok(Math.abs(res.minWallThickness - 10) < 0.1)
})

test('self-intersections: crossing triangles detected, adjacent triangles ignored', () => {
  const cross = new Float32Array([
    0, 0, 0, 10, 0, 0, 0, 10, 0,
    2, 2, -5, 2, 2, 5, 5, 2, 0,
  ])
  assert.equal(analyzeMeshData(cross).selfIntersections, 1)

  const adjacent = new Float32Array([
    0, 0, 0, 10, 0, 0, 0, 10, 0,
    10, 0, 0, 10, 10, 0, 0, 10, 0,
  ])
  assert.equal(analyzeMeshData(adjacent).selfIntersections, 0)

  // Копланарные треугольники: частичное перекрытие — да, соседние по границе — нет.
  const coplanarOverlap = new Float32Array([
    0, 0, 0, 10, 0, 0, 0, 10, 0,
    2, 2, 0, 12, 2, 0, 2, 12, 0,
  ])
  assert.equal(analyzeMeshData(coplanarOverlap).selfIntersections, 1)
  const coplanarApart = new Float32Array([
    0, 0, 0, 10, 0, 0, 0, 10, 0,
    20, 0, 0, 30, 0, 0, 20, 10, 0,
  ])
  assert.equal(analyzeMeshData(coplanarApart).selfIntersections, 0)
  // Тесселяция: копланарные треугольники соседних квадов по разные стороны
  // от общей линии шва (как на стыке граней низкополигональной оправы).
  const tessellated = new Float32Array([
    0, 0, 0, 0, 0, 5, 1, 0, 0,
    0, 0, 10, 1, 0, 10, 1, 0, 5,
  ])
  assert.equal(analyzeMeshData(tessellated).selfIntersections, 0)
})

test('overlapping closed boxes report intersections and the thinner wall', () => {
  const second = makeBox(10, 10, 10)
  for (let t = 0; t < 12; t++) {
    for (let k = 0; k < 3; k++) second[t * 9 + k * 3] += 5
  }
  const res = analyzeMeshData(appendMesh(makeBox(10, 10, 10), second))
  assert.equal(res.isWatertight, true)
  assert.ok(res.selfIntersections > 0)
  assert.ok(res.minWallThickness > 0 && res.minWallThickness <= 10)
})

test('open mesh is reported as non-watertight', () => {
  const open = new Float32Array([
    0, 0, 0, 10, 0, 0, 0, 10, 0,
    0, 0, 0, 0, 10, 0, 0, 0, 10,
  ])
  const res = analyzeMeshData(open)
  assert.equal(res.isWatertight, false)
  assert.ok(res.openEdges > 0)
  assert.equal(res.totalEdges, 5)
})

test('empty and degenerate inputs are safe', () => {
  const empty = analyzeMeshData(null)
  assert.equal(empty.isWatertight, false)
  assert.equal(empty.minWallThickness, null)
  assert.deepEqual(analyzeMeshData([NaN, NaN, NaN, 1, 2, 3, 4, 5, 6]).minWallThickness, null)
})

test('thickness field is per triangle (NaN for unknown) and heat colors are linear RGB', () => {
  const res = analyzeMeshData(makeBox(10, 10, 0.3), { includeThicknessField: true, selfIntersections: false })
  assert.equal(res.thicknessField.length, 12)
  assert.ok(Array.from(res.thicknessField).every((v) => Number.isFinite(v)))
  const thinTris = Array.from(res.thicknessField).filter((v) => Math.abs(v - 0.3) < 0.02)
  // Две большие грани по 2 треугольника — 0.3 мм, четыре боковые — 10 мм.
  assert.equal(thinTris.length, 4)
  assert.ok(Array.from(res.thicknessField).some((v) => Math.abs(v - 10) < 0.01))
  const unknown = analyzeMeshData(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), { includeThicknessField: true })
  assert.equal(unknown.thicknessField.length, 1)
  assert.equal(Number.isNaN(unknown.thicknessField[0]), true)

  const red = thicknessHeatColor(0.2)
  const blue = thicknessHeatColor(2)
  const gray = thicknessHeatColor(NaN)
  assert.ok(red.r > red.b)
  assert.ok(blue.b > blue.r)
  assert.ok(Math.abs(gray.r - gray.g) < 0.06 && Math.abs(gray.g - gray.b) < 0.06)
  assert.ok(gray.r < red.r && gray.r < blue.b)
})

test('summarizeDfm separates legacy meshCheck from DFM data', () => {
  const legacy = { isWatertight: true, openEdges: 0, totalEdges: 3 }
  assert.equal(hasDfmData(legacy), false)
  assert.equal(summarizeDfm(legacy).known, false)
  assert.equal(summarizeDfm(null).known, false)

  const clean = summarizeDfm({
    isWatertight: true,
    minWallThickness: 1.2,
    thinAreaPercent: 0,
    selfIntersections: 0,
    invertedNormals: false,
  })
  assert.equal(clean.known, true)
  assert.equal(clean.hasIssues, false)

  const bad = summarizeDfm({
    isWatertight: true,
    minWallThickness: 0.3,
    thinAreaPercent: 12.5,
    selfIntersections: 4,
    invertedNormals: true,
  })
  assert.equal(bad.hasThinWall, true)
  assert.equal(bad.hasIssues, true)
  assert.equal(DFM_THIN_WALL_MM, 0.5)
})

test('checkMesh works on indexed BufferGeometry and returns DFM metrics', () => {
  const geometry = new THREE.BoxGeometry(2, 4, 6)
  const res = checkMesh(geometry)
  geometry.dispose()
  assert.equal(res.isWatertight, true)
  assert.equal(res.openEdges, 0)
  assert.ok(Math.abs(res.minWallThickness - 2) < 0.02, `thickness ${res.minWallThickness}`)
  assert.equal(res.invertedNormals, false)
  assert.equal(res.selfIntersections, 0)
})

test('demo STL metrics match server demo seed', async () => {
  const buf = fs.readFileSync(new URL('../public/test-model.stl', import.meta.url))
  const geometry = new STLLoader().parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength))
  const res = checkMesh(geometry)
  geometry.dispose()
  const seed = fs.readFileSync(new URL('../server/seed.mjs', import.meta.url), 'utf8')
  assert.match(seed, /DEMO_MESH = \{/)
  assert.equal(res.totalEdges, 2234)
  assert.equal(res.openEdges, 1)
  assert.equal(res.isWatertight, false)
  assert.equal(res.minWallThickness, 1.31)
  assert.equal(res.thinAreaPercent, 0)
  assert.equal(res.selfIntersections, 0)
  assert.equal(res.invertedNormals, false)
  assert.ok(seed.includes('totalEdges: 2234'))
  assert.ok(seed.includes('minWallThickness: 1.31'))
  assert.ok(seed.includes('selfIntersections: 0'))
})
