import test from 'node:test'
import assert from 'node:assert/strict'
import { calculateWeight, shrinkFactor, scaledStats } from '../src/utils.js'

test('shrinkFactor returns 1 for zero and clamps range', () => {
  assert.equal(shrinkFactor(0), 1)
  assert.equal(shrinkFactor(-5), 1)
  assert.equal(shrinkFactor(99), 1 / (1 - 0.25))
  assert.ok(Math.abs(shrinkFactor(4) - 1 / 0.96) < 1e-12)
})

test('scaledStats scales length linearly and volume cubically', () => {
  const stats = { volume: 1000, bbox: { x: 10, y: 20, z: 30 }, polygons: 12 }
  const scaled = scaledStats(stats, 2)
  assert.equal(scaled.volume, 8000)
  assert.deepEqual(scaled.bbox, { x: 20, y: 40, z: 60 })
  assert.equal(scaled.polygons, 12)
  assert.equal(scaledStats(stats, 1), stats)
})

test('calculateWeight uses density in g/cm3', () => {
  assert.ok(Math.abs(calculateWeight(1000, 10.4) - 10.4) < 1e-12)
  assert.equal(calculateWeight(0, 15.5), 0)
})
