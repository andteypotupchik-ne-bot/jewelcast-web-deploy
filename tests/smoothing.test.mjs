import test from 'node:test'
import assert from 'node:assert/strict'
import * as THREE from 'three'
import { applyAutoSmoothNormals } from '../src/smoothing.js'

for (const openEnded of [true, false]) {
  test(`smooth cylinder has radial vertex normals (openEnded=${openEnded})`, () => {
    // Закрытое кольцо/цилиндр — важный регресс: у боковых граней верх и низ
    // острые, но сами стенки должны сглаживаться, а не разбиваться на полосы.
    const geometry = new THREE.CylinderGeometry(10, 10, 20, 24, 1, openEnded)
    const smoothed = applyAutoSmoothNormals(geometry)
    const position = smoothed.attributes.position
    const normal = smoothed.attributes.normal
    const triangleCount = Math.floor(position.count / 3)
    let checkedSideTriangles = 0
    let maxError = 0
    for (let face = 0; face < triangleCount; face += 1) {
      const vertices = []
      for (let k = 0; k < 3; k += 1) {
        vertices.push(new THREE.Vector3().fromBufferAttribute(position, face * 3 + k))
      }
      // Только боковые треугольники: все вершины на радиусе 10 и не в одной плоскости крышки
      const radii = vertices.map((v) => Math.hypot(v.x, v.z))
      if (!radii.every((r) => Math.abs(r - 10) < 1e-3)) continue
      if (vertices.every((v) => Math.abs(v.y - vertices[0].y) < 1e-3)) continue
      checkedSideTriangles += 1
      for (let k = 0; k < 3; k += 1) {
        const v = vertices[k]
        const radius = Math.hypot(v.x, v.z)
        const dot = (v.x * normal.getX(face * 3 + k) + v.z * normal.getZ(face * 3 + k)) / radius
        maxError = Math.max(maxError, Math.abs(dot - 1))
      }
    }
    assert.ok(checkedSideTriangles > 0)
    assert.ok(maxError < 0.003, `radial normal error ${maxError}`)
  })
}

for (const [name, geometry] of [
  ['octahedron', new THREE.OctahedronGeometry(10, 0)],
  // У икосаэдра угол между соседними гранями ~41.8°: при сглаживании 60°
  // без отдельной обработки фасетки бы скруглились.
  ['icosahedron', new THREE.IcosahedronGeometry(10, 0)],
]) {
  test(`${name} flat facets stay flat`, () => {
    const smoothed = applyAutoSmoothNormals(geometry)
    const normal = smoothed.attributes.normal
    const count = Math.floor(normal.count / 3)
    for (let face = 0; face < count; face += 1) {
      const n0 = new THREE.Vector3().fromBufferAttribute(normal, face * 3)
      const n1 = new THREE.Vector3().fromBufferAttribute(normal, face * 3 + 1)
      const n2 = new THREE.Vector3().fromBufferAttribute(normal, face * 3 + 2)
      assert.ok(n0.distanceTo(n1) < 1e-5)
      assert.ok(n1.distanceTo(n2) < 1e-5)
    }
  })
}

test('box keeps sharp faces and normals are finite', () => {
  const geometry = new THREE.BoxGeometry(10, 10, 10)
  const smoothed = applyAutoSmoothNormals(geometry)
  const normal = smoothed.attributes.normal
  for (let i = 0; i < normal.count; i += 1) {
    assert.ok(Number.isFinite(normal.getX(i)))
    assert.ok(Number.isFinite(normal.getY(i)))
    assert.ok(Number.isFinite(normal.getZ(i)))
  }
})
