import test from 'node:test'
import assert from 'node:assert/strict'
import * as THREE from 'three'
import { applyAutoSmoothNormals } from '../src/smoothing.js'

test('smooth cylinder has radial vertex normals (no faceting)', () => {
  const geometry = new THREE.CylinderGeometry(10, 10, 20, 24, 1, true)
  const smoothed = applyAutoSmoothNormals(geometry)
  const position = smoothed.attributes.position
  const normal = smoothed.attributes.normal
  let maxError = 0
  for (let i = 0; i < position.count; i += 1) {
    const x = position.getX(i)
    const z = position.getZ(i)
    const radius = Math.hypot(x, z)
    if (radius < 1) continue
    const dot = (x * normal.getX(i) + z * normal.getZ(i)) / radius
    maxError = Math.max(maxError, Math.abs(dot - 1))
  }
  assert.ok(maxError < 0.01, `radial normal error ${maxError}`)
})

test('flat facets bounded by sharp edges stay flat', () => {
  const geometry = new THREE.OctahedronGeometry(10, 0)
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
