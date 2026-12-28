
import test from 'node:test'
import assert from 'node:assert/strict'
import * as THREE from 'three'
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js'
import { zipSync, strToU8 } from 'three/examples/jsm/libs/fflate.module.js'
import {
  MODEL_ACCEPT,
  isSupportedModelFile,
  isConvertibleModelFile,
  extractModelComponents,
  convertModelFileToStl,
} from '../src/components3d.js'

function boxTriangles(ox = 0, size = 2) {
  const g = new THREE.BoxGeometry(size, size, size)
  g.translate(ox, 0, 0)
  const pos = g.toNonIndexed().attributes.position
  const tris = []
  for (let i = 0; i < pos.count; i += 3) {
    tris.push([0, 1, 2].map((k) => [pos.getX(i + k), pos.getY(i + k), pos.getZ(i + k)]))
  }
  g.dispose()
  return tris
}

async function stlVolume(file) {
  const geo = new STLLoader().parse(await file.arrayBuffer())
  geo.computeBoundingBox()
  const size = new THREE.Vector3()
  geo.boundingBox.getSize(size)
  const count = geo.attributes.position.count
  geo.dispose()
  return { size, count }
}

function objText() {
  const lines = []
  let offset = 1
  for (const [name, ox] of [['shank', 0], ['diamond_stone', 5]]) {
    lines.push('o ' + name)
    const tris = boxTriangles(ox)
    for (const tri of tris) for (const v of tri) lines.push('v ' + v.join(' '))
    for (let i = 0; i < tris.length; i++) lines.push('f ' + (offset + i * 3) + ' ' + (offset + i * 3 + 1) + ' ' + (offset + i * 3 + 2))
    offset += tris.length * 3
  }
  return lines.join('\n') + '\n'
}

function plyAscii() {
  const tris = boxTriangles(0, 4)
  const verts = tris.flat()
  const out = ['ply', 'format ascii 1.0', 'element vertex ' + verts.length, 'property float x', 'property float y', 'property float z', 'element face ' + tris.length, 'property list uchar int vertex_indices', 'end_header']
  for (const v of verts) out.push(v.join(' '))
  for (let i = 0; i < tris.length; i++) out.push('3 ' + i * 3 + ' ' + (i * 3 + 1) + ' ' + (i * 3 + 2))
  return out.join('\n') + '\n'
}

function meshXml(tris) {
  const verts = tris.flat()
  const v = verts.map((p) => '<vertex x="' + p[0] + '" y="' + p[1] + '" z="' + p[2] + '"/>').join('')
  const t = tris.map((_, i) => '<triangle v1="' + i * 3 + '" v2="' + (i * 3 + 1) + '" v3="' + (i * 3 + 2) + '"/>').join('')
  return '<mesh><vertices>' + v + '</vertices><triangles>' + t + '</triangles></mesh>'
}

function threeMf(unit = 'millimeter') {
  const model = '<?xml version="1.0" encoding="UTF-8"?>'
    + '<model unit="' + unit + '" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">'
    + '<resources>'
    + '<object id="1" name="shank" type="model">' + meshXml(boxTriangles(0)) + '</object>'
    + '<object id="2" name="gem_stone" type="model">' + meshXml(boxTriangles(5)) + '</object>'
    + '</resources><build><item objectid="1"/><item objectid="2"/></build></model>'
  const rels = '<?xml version="1.0" encoding="UTF-8"?>'
    + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    + '<Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>'
    + '</Relationships>'
  const types = '<?xml version="1.0" encoding="UTF-8"?>'
    + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
    + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
    + '<Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>'
    + '</Types>'
  return zipSync({
    '[Content_Types].xml': strToU8(types),
    '_rels/.rels': strToU8(rels),
    '3D/3dmodel.model': strToU8(model),
  })
}

function amfText() {
  const tris = boxTriangles(0, 3)
  const verts = tris.flat()
  return '<?xml version="1.0"?><amf unit="millimeter"><object id="0"><mesh><vertices>'
    + verts.map((p) => '<vertex><coordinates><x>' + p[0] + '</x><y>' + p[1] + '</y><z>' + p[2] + '</z></coordinates></vertex>').join('')
    + '</vertices><volume>'
    + tris.map((_, i) => '<triangle><v1>' + i * 3 + '</v1><v2>' + (i * 3 + 1) + '</v2><v3>' + (i * 3 + 2) + '</v3></triangle>').join('')
    + '</volume></mesh></object></amf>'
}

test('supported model formats are recognized by extension', () => {
  for (const ext of ['stl', 'obj', '3mf', 'ply', 'glb', 'gltf', 'fbx', 'amf']) {
    assert.equal(isSupportedModelFile({ name: 'ring.' + ext.toUpperCase() }), true, ext)
    assert.ok(MODEL_ACCEPT.includes('.' + ext))
  }
  assert.equal(isSupportedModelFile({ name: 'ring.step' }), false)
  assert.equal(isConvertibleModelFile({ name: 'ring.stl' }), false)
  assert.equal(isConvertibleModelFile({ name: 'ring.obj' }), true)
})

test('OBJ with two objects splits into metal and stone components', async () => {
  const file = new File([objText()], 'ring_set.obj')
  const result = await extractModelComponents(file)
  assert.equal(result.components.length, 2)
  assert.deepEqual(result.components.map((c) => c.role), ['metal', 'stone'])
  assert.equal(result.components[0].name, 'shank')
  const { size, count } = await stlVolume(result.assemblyFile)
  assert.equal(count, 36, 'assembly keeps only the metal box')
  assert.ok(size.x < 3, 'stone box at x=5 is excluded from assembly, got ' + size.x)
  const full = await stlVolume(result.fullFile)
  assert.equal(full.count, 72)
})

test('PLY single mesh converts to STL with the same geometry', async () => {
  const file = new File([plyAscii()], 'scan.ply')
  const stl = await convertModelFileToStl(file)
  assert.equal(stl.name, 'scan.stl')
  const { size, count } = await stlVolume(stl)
  assert.equal(count, 36)
  assert.ok(Math.abs(size.x - 4) < 1e-4)
})

test('3MF splits objects and respects inch units', async () => {
  const mm = await extractModelComponents(new File([threeMf('millimeter')], 'ring.3mf'))
  assert.equal(mm.components.length, 2)
  assert.deepEqual(mm.components.map((c) => c.role).sort(), ['metal', 'stone'])
  const a = await stlVolume(mm.assemblyFile)
  assert.ok(Math.abs(a.size.x - 2) < 1e-4, 'mm size ' + a.size.x)

  const inch = await extractModelComponents(new File([threeMf('inch')], 'ring_inch.3mf'))
  const b = await stlVolume(inch.assemblyFile)
  assert.ok(Math.abs(b.size.x - 2 * 25.4) < 1e-3, 'inch size ' + b.size.x)
})

test('AMF converts to STL', async () => {
  const stl = await convertModelFileToStl(new File([amfText()], 'pendant.amf'))
  assert.equal(stl.name, 'pendant.stl')
  const { size, count } = await stlVolume(stl)
  assert.equal(count, 36)
  assert.ok(Math.abs(size.y - 3) < 1e-4)
})

test('unsupported and broken files give clear errors', async () => {
  await assert.rejects(() => extractModelComponents(new File(['x'], 'model.step')), /Поддерживаются файлы STL/)
  await assert.rejects(() => extractModelComponents(new File(['not a zip at all'], 'broken.3mf')), /Не удалось прочитать 3MF/)
})
