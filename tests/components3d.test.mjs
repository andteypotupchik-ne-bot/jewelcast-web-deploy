import test from 'node:test'
import assert from 'node:assert/strict'
import * as THREE from 'three'
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js'
import {
  STONE_TYPES,
  CARATS_PER_GRAM,
  calculateStoneCarats,
  guessComponentRole,
  isGltfFile,
  isStlOrGltfFile,
  geometryToStlFile,
  mergeGeometriesToStlFile,
} from '../src/components3d.js'

test('calculateStoneCarats computes diamond (3.52) and CZ (5.80) accurately', () => {
  assert.equal(CARATS_PER_GRAM, 5)
  assert.equal(STONE_TYPES.length, 2)

  // 100 mm3 = 0.1 cm3 -> diamond: 0.352 g -> 1.76 ct
  const d = calculateStoneCarats(100, 'diamond')
  assert.equal(d.stoneType.id, 'diamond')
  assert.ok(Math.abs(d.grams - 0.352) < 1e-6)
  assert.ok(Math.abs(d.carats - 1.76) < 1e-6)

  // 100 mm3 = 0.1 cm3 -> CZ (фианит): 0.58 g -> 2.90 ct
  const cz = calculateStoneCarats(100, 'cz')
  assert.equal(cz.stoneType.id, 'cz')
  assert.ok(Math.abs(cz.grams - 0.58) < 1e-6)
  assert.ok(Math.abs(cz.carats - 2.9) < 1e-6)

  // Zero / invalid volume returns 0
  const zero = calculateStoneCarats(0, 'diamond')
  assert.equal(zero.carats, 0)
  assert.equal(zero.grams, 0)
})

test('guessComponentRole distinguishes metal and stone names (RU & EN)', () => {
  assert.equal(guessComponentRole('diamond_center.stl'), 'stone')
  assert.equal(guessComponentRole('Камни_паве'), 'stone')
  assert.equal(guessComponentRole('Фианит_3мм'), 'stone')
  assert.equal(guessComponentRole('вставка_овал'), 'stone')
  assert.equal(guessComponentRole('shank_ring.stl'), 'metal')
  assert.equal(guessComponentRole('Шинка_585'), 'metal')
  assert.equal(guessComponentRole('Каст_основной'), 'metal')
  assert.equal(guessComponentRole(''), 'metal')
})

test('isGltfFile and isStlOrGltfFile recognize supported extensions', () => {
  assert.equal(isGltfFile({ name: 'ring.glb' }), true)
  assert.equal(isGltfFile({ name: 'Ring.GLTF' }), true)
  assert.equal(isGltfFile({ name: 'ring.stl' }), false)
  assert.equal(isStlOrGltfFile({ name: 'ring.stl' }), true)
  assert.equal(isStlOrGltfFile({ name: 'ring.glb' }), true)
  assert.equal(isStlOrGltfFile({ name: 'ring.obj' }), false)
})

test('geometryToStlFile and mergeGeometriesToStlFile produce valid binary STL', async () => {
  const b1 = new THREE.BoxGeometry(2, 2, 2)
  const b2 = new THREE.BoxGeometry(2, 2, 2)
  b2.translate(5, 0, 0)
  try {
    const single = geometryToStlFile(b1, 'gem')
    assert.equal(single.name, 'gem.stl')
    assert.ok(single.size > 84)

    const { file, stats } = mergeGeometriesToStlFile([b1, b2], 'stones.stl')
    assert.equal(file.name, 'stones.stl')
    assert.ok(Math.abs(stats.volume - 16) < 0.2, `expected ~16 mm3, got ${stats.volume}`)
    const loader = new STLLoader()
    const parsed = loader.parse(await file.arrayBuffer())
    assert.equal(parsed.attributes.position.count, 72)
    parsed.dispose()
  } finally {
    b1.dispose()
    b2.dispose()
  }
})
