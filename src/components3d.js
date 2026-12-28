import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js'
import { STLExporter } from 'three/examples/jsm/exporters/STLExporter.js'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { analyzeGeometry } from './utils.js'

export const CARATS_PER_GRAM = 5

export const STONE_TYPES = [
  { id: 'diamond', name: 'Бриллиант', shortName: 'Бриллиант', density: 3.52 },
  { id: 'cz', name: 'Фианит (CZ)', shortName: 'Фианит', density: 5.8 },
]

export function getStoneType(stoneTypeId = 'diamond') {
  return STONE_TYPES.find((item) => item.id === stoneTypeId) || STONE_TYPES[0]
}

export function calculateStoneCarats(volumeMm3, stoneTypeId = 'diamond') {
  const stoneType = getStoneType(stoneTypeId)
  const volume = Number(volumeMm3)
  if (!Number.isFinite(volume) || volume <= 0) {
    return { volumeMm3: 0, grams: 0, carats: 0, stoneType }
  }
  const grams = (volume / 1000) * stoneType.density
  const carats = grams * CARATS_PER_GRAM
  return { volumeMm3: volume, grams, carats, stoneType }
}

const STONE_NAME_RE = /(?:^|[^a-zа-яё0-9])(stone|stones|gem|gems|diamond|diamonds|brilliant|cz|zircon|zirconia|fianit|ruby|emerald|sapphire|pearl|камень|камни|камн|вставк|брилл|фианит|рубин|сапфир|изумруд|жемчуг)/i

export function guessComponentRole(name = '') {
  if (typeof name !== 'string' || !name.trim()) return 'metal'
  return STONE_NAME_RE.test(name) ? 'stone' : 'metal'
}

export function isGltfFile(file) {
  const name = typeof file?.name === 'string' ? file.name.toLowerCase() : ''
  return name.endsWith('.glb') || name.endsWith('.gltf')
}

export function isStlOrGltfFile(file) {
  const name = typeof file?.name === 'string' ? file.name.toLowerCase() : ''
  return name.endsWith('.stl') || name.endsWith('.glb') || name.endsWith('.gltf')
}

function normalizeForMerge(source) {
  const geo = source.index ? source.toNonIndexed() : source.clone()
  for (const attr of Object.keys(geo.attributes)) {
    if (attr !== 'position' && attr !== 'normal') {
      geo.deleteAttribute(attr)
    }
  }
  if (!geo.attributes.normal) {
    geo.computeVertexNormals()
  }
  return geo
}

export function geometryToStlFile(geometry, fileName = 'component.stl') {
  const exporter = new STLExporter()
  const mesh = new THREE.Mesh(geometry)
  const result = exporter.parse(mesh, { binary: true })
  const buffer = result instanceof DataView
    ? result.buffer.slice(result.byteOffset, result.byteOffset + result.byteLength)
    : result
  const safeName = fileName.toLowerCase().endsWith('.stl') ? fileName : fileName.replace(/\.[^.]+$/, '') + '.stl'
  return new File([buffer], safeName, { type: 'model/stl' })
}

export function mergeGeometriesToStlFile(geometries, fileName = 'merged.stl') {
  const list = (Array.isArray(geometries) ? geometries : []).filter(Boolean)
  if (!list.length) throw new Error('Нет геометрии для объединения')
  const normalized = list.map(normalizeForMerge)
  try {
    const merged = normalized.length === 1 ? normalized[0] : mergeGeometries(normalized, false)
    if (!merged) throw new Error('Не удалось объединить сетки компонентов')
    const stats = analyzeGeometry(merged)
    const file = geometryToStlFile(merged, fileName)
    if (merged !== normalized[0]) merged.dispose()
    return { file, stats }
  } finally {
    for (const g of normalized) g.dispose()
  }
}

export async function mergeStlFilesToOne(files, fileName = 'stones.stl') {
  const loader = new STLLoader()
  const geometries = []
  try {
    for (const file of files) {
      const buffer = await file.arrayBuffer()
      geometries.push(loader.parse(buffer))
    }
    return mergeGeometriesToStlFile(geometries, fileName)
  } finally {
    for (const g of geometries) g.dispose()
  }
}

export async function extractGltfComponents(file) {
  const buffer = await file.arrayBuffer()
  const loader = new GLTFLoader()
  const gltf = await new Promise((resolve, reject) => {
    loader.parse(
      buffer,
      '',
      (parsed) => resolve(parsed),
      (err) => reject(err instanceof Error ? err : new Error('Не удалось прочитать GLB/GLTF')),
    )
  })
  const scene = gltf?.scene || (Array.isArray(gltf?.scenes) ? gltf.scenes[0] : null)
  if (!scene) throw new Error('GLB/GLTF не содержит 3D-сцены')
  scene.updateMatrixWorld(true)

  const components = []
  const metalGeos = []
  let index = 0

  scene.traverse((obj) => {
    if (!obj?.isMesh || !obj.geometry?.attributes?.position) return
    index += 1
    const baked = obj.geometry.clone()
    baked.applyMatrix4(obj.matrixWorld)
    const stats = analyzeGeometry(baked)
    if (!stats || stats.polygons <= 0) {
      baked.dispose()
      return
    }
    const matName = Array.isArray(obj.material)
      ? obj.material.map((m) => m?.name || '').join(' ')
      : (obj.material?.name || '')
    const rawName = (obj.name || matName || `Компонент ${index}`).trim()
    const role = guessComponentRole(`${rawName} ${matName}`)
    const stlFile = geometryToStlFile(baked, `${rawName.replace(/[^a-zA-Z0-9а-яА-ЯёЁ_-]+/g, '_') || 'part_' + index}.stl`)
    components.push({
      id: `glb-${index}`,
      name: rawName.slice(0, 80),
      role,
      file: stlFile,
      stats,
    })
    if (role === 'metal') {
      metalGeos.push(baked)
    } else {
      baked.dispose()
    }
  })

  if (!components.length) {
    throw new Error('В GLB/GLTF не найдено ни одной 3D-сетки')
  }

  let assemblyFile = null
  try {
    if (metalGeos.length > 0) {
      const baseName = (file.name || 'model').replace(/\.(glb|gltf)$/i, '')
      assemblyFile = mergeGeometriesToStlFile(metalGeos, `${baseName}.stl`).file
    } else {
      // Все компоненты помечены как камни — берём первый как основу, пользователь может переключить роль
      components[0].role = 'metal'
      assemblyFile = components[0].file
    }
  } finally {
    for (const g of metalGeos) g.dispose()
  }

  return {
    assemblyFile,
    components,
  }
}
