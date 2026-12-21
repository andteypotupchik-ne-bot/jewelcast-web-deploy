import test from 'node:test'
import assert from 'node:assert/strict'
import { MATERIALS, MATERIAL_GROUPS, DEFAULT_MATERIAL_ID } from '../src/materials.js'

test('materials library has unique ids and valid casting data', () => {
  const ids = new Set()
  const groupIds = new Set(MATERIAL_GROUPS.map((group) => group.id))
  for (const material of MATERIALS) {
    assert.ok(material.id, 'material id is required')
    assert.ok(!ids.has(material.id), `duplicate material id: ${material.id}`)
    ids.add(material.id)
    assert.ok(material.name, `${material.id}: name is required`)
    assert.ok(groupIds.has(material.group), `${material.id}: unknown group ${material.group}`)
    assert.equal(typeof material.density, 'number', `${material.id}: density`)
    assert.ok(material.density > 0 && material.density < 25, `${material.id}: density range`)
    assert.equal(typeof material.shrinkage, 'number', `${material.id}: shrinkage`)
    assert.ok(material.shrinkage >= 0 && material.shrinkage <= 10, `${material.id}: shrinkage range`)
    assert.match(material.color, /^#[0-9A-F]{6}$/i, `${material.id}: color`)
  }
  assert.ok(ids.has(DEFAULT_MATERIAL_ID), 'default material must exist')
})

test('materials library covers all groups and precious/base metals', () => {
  assert.ok(MATERIALS.length >= 20)
  for (const group of MATERIAL_GROUPS) {
    assert.ok(MATERIALS.some((material) => material.group === group.id), `empty group: ${group.id}`)
  }
  const ids = new Set(MATERIALS.map((material) => material.id))
  for (const id of ['au375', 'au500', 'au585', 'au750', 'au999', 'ag925', 'ag999', 'pt950', 'pd950', 'brass', 'bronze', 'copper', 'wax']) {
    assert.ok(ids.has(id), `missing material: ${id}`)
  }
})
