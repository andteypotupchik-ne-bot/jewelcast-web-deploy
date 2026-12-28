import * as THREE from 'three'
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


export const MODEL_FORMATS = ['stl', 'obj', '3mf', 'ply', 'glb', 'gltf', 'fbx', 'amf']
export const MODEL_ACCEPT = MODEL_FORMATS.map((ext) => '.' + ext).join(',')
export const MODEL_FORMATS_LABEL = 'STL, OBJ, 3MF, PLY, GLB, GLTF, FBX, AMF'
export const UNSUPPORTED_MODEL_MESSAGE = 'Поддерживаются файлы ' + MODEL_FORMATS_LABEL

export function modelFileExtension(file) {
  const name = typeof file?.name === 'string' ? file.name.toLowerCase() : ''
  const match = name.match(/\.([a-z0-9]+)$/)
  return match ? match[1] : ''
}

export function isStlModelFile(file) {
  return modelFileExtension(file) === 'stl'
}

export function isSupportedModelFile(file) {
  return MODEL_FORMATS.includes(modelFileExtension(file))
}

// Форматы, которые перед загрузкой конвертируются в STL прямо в браузере
export function isConvertibleModelFile(file) {
  const ext = modelFileExtension(file)
  return ext !== 'stl' && MODEL_FORMATS.includes(ext)
}

function baseModelName(file) {
  const name = typeof file?.name === 'string' ? file.name : 'model'
  return name.replace(/\.[^.]+$/, '') || 'model'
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

function collectSceneComponents(scene, idPrefix) {
  scene.updateMatrixWorld(true)
  const components = []
  const metalGeos = []
  const allGeos = []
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
    const parentName = obj.parent && !obj.parent.isScene ? (obj.parent.name || '') : ''
    const rawName = (obj.name || matName || parentName || ('Компонент ' + index)).trim()
    const role = guessComponentRole(rawName + ' ' + matName + ' ' + parentName)
    const safe = rawName.replace(/[^a-zA-Z0-9а-яА-ЯёЁ_-]+/g, '_') || 'part_' + index
    const stlFile = geometryToStlFile(baked, safe + '.stl')
    components.push({
      id: idPrefix + '-' + index,
      name: rawName.slice(0, 80),
      role,
      file: stlFile,
      stats,
    })
    allGeos.push(baked)
    if (role === 'metal') metalGeos.push(baked)
  })
  return { components, metalGeos, allGeos }
}

function buildExtraction(file, ext, collected) {
  const { components, metalGeos, allGeos } = collected
  if (!components.length) {
    for (const g of allGeos) g.dispose()
    throw new Error('В файле ' + ext.toUpperCase() + ' не найдено ни одной 3D-сетки')
  }
  const baseName = baseModelName(file)
  let assemblyFile = null
  let fullFile = null
  try {
    if (metalGeos.length > 0) {
      assemblyFile = mergeGeometriesToStlFile(metalGeos, baseName + '.stl').file
    } else {
      // Все компоненты помечены как камни — берём первый как основу, пользователь может переключить роль
      components[0].role = 'metal'
      assemblyFile = components[0].file
    }
    fullFile = components.length === 1
      ? components[0].file
      : mergeGeometriesToStlFile(allGeos, baseName + '.stl').file
  } finally {
    for (const g of allGeos) g.dispose()
  }
  return { assemblyFile, fullFile, components, sourceName: file.name }
}

async function parseGltfScene(buffer) {
  const { GLTFLoader } = await import('three/examples/jsm/loaders/GLTFLoader.js')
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
  return scene
}

function geometryScene(geometry, name) {
  if (!geometry?.attributes?.position?.count) {
    geometry?.dispose?.()
    throw new Error('В модели нет геометрии')
  }
  const faces = geometry.index ? geometry.index.count : geometry.attributes.position.count
  if (faces < 3) {
    geometry.dispose()
    throw new Error('В файле только точки, без полигонов')
  }
  const mesh = new THREE.Mesh(geometry)
  mesh.name = name
  const group = new THREE.Group()
  group.add(mesh)
  return group
}

const UNIT_TO_MM = {
  micron: 0.001,
  millimeter: 1,
  centimeter: 10,
  inch: 25.4,
  foot: 304.8,
  meter: 1000,
}

// Минимальный разбор XML для Node (юнит-тесты): 3MFLoader и AMFLoader используют DOMParser,
// который есть в браузере, но отсутствует в Node.
function decodeXmlEntities(value) {
  return String(value).replace(/&(#x[0-9a-f]+|#\d+|lt|gt|amp|quot|apos);/gi, (all, ent) => {
    if (ent[0] === '#') {
      const code = ent[1] === 'x' || ent[1] === 'X' ? parseInt(ent.slice(2), 16) : parseInt(ent.slice(1), 10)
      return Number.isFinite(code) ? String.fromCodePoint(code) : all
    }
    return { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }[ent.toLowerCase()] ?? all
  })
}

function localName(name) {
  const idx = name.indexOf(':')
  return idx >= 0 ? name.slice(idx + 1) : name
}

function parseXmlLite(text) {
  const src = String(text)
  const makeElement = (name) => {
    const el = {
      nodeType: 1,
      nodeName: name,
      childNodes: [],
      attributes: [],
      get children() { return this.childNodes.filter((n) => n.nodeType === 1) },
      get textContent() {
        return this.childNodes.map((n) => n.textContent).join('')
      },
      getElementsByTagNameNS(ns, tag) { return this.getElementsByTagName(localName(tag)) },
      getAttributeNS(ns, attr) { return this.getAttribute(localName(attr)) },
      get firstElementChild() { return this.children[0] || null },
      get nextElementSibling() {
        if (!this.parentNode) return null
        const sibs = this.parentNode.children
        return sibs[sibs.indexOf(this) + 1] || null
      },
      getAttribute(attr) {
        const found = this.attributes.find((a) => a.name === attr || localName(a.name) === attr)
        return found ? found.value : null
      },
      getElementsByTagName(tag) {
        const out = []
        const walk = (node) => {
          for (const child of node.childNodes) {
            if (child.nodeType !== 1) continue
            if (tag === '*' || localName(child.nodeName) === tag) out.push(child)
            walk(child)
          }
        }
        walk(this)
        return out
      },
      querySelectorAll(selector) {
        const parts = String(selector).trim().split(/\s+/).map(localName)
        let scope = [this]
        for (const part of parts) {
          const next = []
          for (const node of scope) {
            for (const found of node.getElementsByTagName(part)) next.push(found)
          }
          scope = next
        }
        return scope
      },
      querySelector(selector) {
        return this.querySelectorAll(selector)[0] || null
      },
    }
    el.attributes.item = (i) => el.attributes[i] || null
    return el
  }
  const doc = makeElement('#document')
  const stack = [doc]
  const tagRe = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[([\s\S]*?)\]\]>|<![^>]*>|<\/\s*([^\s>]+)\s*>|<([^\s/>]+)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|[^<]+/g
  const attrRe = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g
  let m
  while ((m = tagRe.exec(src))) {
    const token = m[0]
    const parent = stack[stack.length - 1]
    if (token.startsWith('<!--') || token.startsWith('<?') || /^<!doctype/i.test(token)) continue
    if (m[1] !== undefined) {
      parent.childNodes.push({ nodeType: 4, nodeName: '#cdata', textContent: m[1], childNodes: [] })
      continue
    }
    if (m[2] !== undefined) {
      if (stack.length > 1) stack.pop()
      continue
    }
    if (m[3] !== undefined) {
      const el = makeElement(localName(m[3]))
      const attrReLocal = new RegExp(attrRe.source, 'g')
      let a
      while ((a = attrReLocal.exec(m[4] || ''))) {
        const value = decodeXmlEntities(a[2] !== undefined ? a[2] : a[3])
        const attr = { name: a[1], value, nodeValue: value, textContent: value }
        el.attributes.push(attr)
        el.attributes[a[1]] = attr
        el.attributes[localName(a[1])] = attr
      }
      el.parentNode = parent
      parent.childNodes.push(el)
      if (!m[5]) stack.push(el)
      continue
    }
    if (token.startsWith('<!')) continue
    parent.childNodes.push({ nodeType: 3, nodeName: '#text', textContent: decodeXmlEntities(token), childNodes: [] })
  }
  const root = doc.children[0] || makeElement('#empty')
  return {
    documentElement: root,
    querySelector: (q) => (localName(root.nodeName) === localName(q) ? root : root.querySelector(q)),
    querySelectorAll: (q) => {
      const inner = root.querySelectorAll(q)
      return localName(root.nodeName) === localName(String(q).trim()) ? [root, ...inner] : inner
    },
  }
}

function ensureDomParser() {
  if (typeof globalThis.DOMParser === 'function') return
  globalThis.DOMParser = class {
    parseFromString(text) {
      return parseXmlLite(text)
    }
  }
}

// ThreeMFLoader не переводит единицы 3MF в миллиметры — делаем это сами
async function read3mfUnitScale(buffer) {
  try {
    const { unzipSync } = await import('three/examples/jsm/libs/fflate.module.js')
    const zip = unzipSync(new Uint8Array(buffer))
    for (const [name, data] of Object.entries(zip)) {
      if (!/\.model$/i.test(name)) continue
      const text = new TextDecoder().decode(data)
      const unit = text.match(/<model\b[^>]*\bunit\s*=\s*["']([^"']+)["']/i)?.[1]?.toLowerCase()
      if (unit && UNIT_TO_MM[unit]) return UNIT_TO_MM[unit]
    }
  } catch {
    // без единиц считаем миллиметры
  }
  return 1
}

async function withBlobUrlCleanup(task) {
  if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return task()
  const created = []
  const original = URL.createObjectURL
  URL.createObjectURL = function patchedCreateObjectURL(obj) {
    const url = original.call(URL, obj)
    created.push(url)
    return url
  }
  try {
    return await task()
  } finally {
    URL.createObjectURL = original
    for (const url of created) {
      try { URL.revokeObjectURL(url) } catch { /* уже освобождён */ }
    }
  }
}

function loadModelScene(file, ext) {
  return withBlobUrlCleanup(() => loadModelSceneInner(file, ext))
}

async function loadModelSceneInner(file, ext) {
  const buffer = await file.arrayBuffer()
  const label = ext.toUpperCase()
  try {
    if (ext === 'glb' || ext === 'gltf') return await parseGltfScene(buffer)
    if (ext === 'stl') {
      const { STLLoader } = await import('three/examples/jsm/loaders/STLLoader.js')
      return geometryScene(new STLLoader().parse(buffer), baseModelName(file))
    }
    if (ext === 'ply') {
      const { PLYLoader } = await import('three/examples/jsm/loaders/PLYLoader.js')
      return geometryScene(new PLYLoader().parse(buffer), baseModelName(file))
    }
    if (ext === 'obj') {
      const { OBJLoader } = await import('three/examples/jsm/loaders/OBJLoader.js')
      return new OBJLoader().parse(new TextDecoder().decode(buffer))
    }
    if (ext === 'fbx') {
      const { FBXLoader } = await import('three/examples/jsm/loaders/FBXLoader.js')
      return new FBXLoader().parse(buffer, '')
    }
    if (ext === '3mf') {
      ensureDomParser()
      const { ThreeMFLoader } = await import('three/examples/jsm/loaders/3MFLoader.js')
      const group = new ThreeMFLoader().parse(buffer)
      const scale = await read3mfUnitScale(buffer)
      if (scale !== 1) {
        group.scale.setScalar(scale)
        group.updateMatrixWorld(true)
      }
      return group
    }
    if (ext === 'amf') {
      ensureDomParser()
      const { AMFLoader } = await import('three/examples/jsm/loaders/AMFLoader.js')
      const group = new AMFLoader().parse(buffer)
      if (!group) throw new Error('Не удалось прочитать AMF')
      return group
    }
  } catch (error) {
    if (error?.message && /не найдено|нет геометрии|только точки|Не удалось прочитать AMF|не содержит 3D/.test(error.message)) throw error
    const hint = ext === 'gltf' ? ' Если GLTF ссылается на отдельный .bin, сохраните модель как GLB.' : ''
    throw new Error('Не удалось прочитать ' + label + ': файл повреждён или формат не поддерживается.' + hint)
  }
  throw new Error(UNSUPPORTED_MODEL_MESSAGE)
}

// Разбирает любой поддерживаемый формат. Возвращает:
// assemblyFile — STL сборки из компонентов «Металл», components — все компоненты с ролями,
// fullFile — STL со всеми сетками (для новой версии модели).
export async function extractModelComponents(file) {
  if (!file) throw new Error('Файл не выбран')
  const ext = modelFileExtension(file)
  if (!MODEL_FORMATS.includes(ext)) throw new Error(UNSUPPORTED_MODEL_MESSAGE)
  if (!file.size) throw new Error('Файл пустой')
  const scene = await loadModelScene(file, ext)
  if (!scene) throw new Error('Не удалось прочитать ' + ext.toUpperCase())
  try {
    return buildExtraction(file, ext, collectSceneComponents(scene, ext))
  } finally {
    disposeSceneResources(scene)
  }
}

export async function extractGltfComponents(file) {
  const result = await extractModelComponents(file)
  return { assemblyFile: result.assemblyFile, components: result.components }
}

// Конвертирует файл детали в STL (все сетки вместе). STL возвращается как есть.
export async function convertModelFileToStl(file) {
  if (isStlModelFile(file)) return file
  const result = await extractModelComponents(file)
  const target = baseModelName(file) + '.stl'
  if (result.fullFile.name === target) return result.fullFile
  return new File([result.fullFile], target, { type: 'model/stl' })
}

// Освобождаем исходные геометрии, материалы и текстуры загруженной сцены:
// компоненты уже скопированы в STL-файлы.
function disposeSceneResources(scene) {
  if (!scene?.traverse) return
  scene.traverse((obj) => {
    obj.geometry?.dispose?.()
    const materials = Array.isArray(obj.material) ? obj.material : obj.material ? [obj.material] : []
    for (const material of materials) {
      for (const value of Object.values(material)) {
        if (value?.isTexture) value.dispose?.()
      }
      material.dispose?.()
    }
  })
}
