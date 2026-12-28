// Генерирует публичный демо-ассет песочницы: кольцо с посадкой под бриллиант
// (металлическая часть без камня — камень строится в браузере процедурно).
// Запуск: node scripts/generate-demo-ring.mjs
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as THREE from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const DEMO_RING_OUTPUT = path.join(ROOT, 'public', 'demo-ring.stl')

// Размеры в миллиметрах: кольцо ~17,8 мм по внутреннему диаметру (примерно 17,5–18 размер).
const BAND_RADIUS = 9.8
const BAND_TUBE = 0.92
const BAND_WIDTH_SCALE = 1.36

function place(geometry, position, quaternion = null) {
  const matrix = new THREE.Matrix4()
  if (quaternion) matrix.compose(position, quaternion, new THREE.Vector3(1, 1, 1))
  else matrix.makeTranslation(position.x, position.y, position.z)
  geometry.applyMatrix4(matrix)
  return geometry
}

function part(geometry) {
  return geometry.index ? geometry.toNonIndexed() : geometry
}

export function buildDemoRingGeometry() {
  const parts = []

  // Шинка: тор в плоскости XY (ось пальца — Z), слегка вытянутый по ширине.
  const band = new THREE.TorusGeometry(BAND_RADIUS, BAND_TUBE, 16, 96)
  band.scale(1, 1, BAND_WIDTH_SCALE)
  parts.push(part(band))

  // Каст под камень: усечённый конус от шинки к галерее.
  const cup = new THREE.CylinderGeometry(2.55, 1.45, 1.85, 24, 1, false)
  cup.translate(0, 11.55, 0)
  parts.push(part(cup))

  // Галерея (ободок вокруг павильона камня).
  const gallery = new THREE.TorusGeometry(2.65, 0.28, 8, 40)
  gallery.rotateX(Math.PI / 2)
  gallery.translate(0, 12.3, 0)
  parts.push(part(gallery))

  // Четыре крапана с шариками-захватами над рундистом камня.
  const up = new THREE.Vector3(0, 1, 0)
  const tiltRadians = [45, 135, 225, 315].map((deg) => (deg * Math.PI) / 180)
  for (const angle of tiltRadians) {
    const radial = new THREE.Vector3(Math.cos(angle), 0, Math.sin(angle))
    const base = radial.clone().multiplyScalar(2.45).setY(12.15)
    const tip = radial.clone().multiplyScalar(3.34).setY(13.58)
    const direction = tip.clone().sub(base)
    const midpoint = base.clone().add(tip).multiplyScalar(0.5)
    const quaternion = new THREE.Quaternion().setFromUnitVectors(up, direction.clone().normalize())
    const prong = new THREE.CapsuleGeometry(0.34, 0.95, 4, 10)
    place(prong, midpoint, quaternion)
    parts.push(part(prong))

    const claw = new THREE.SphereGeometry(0.46, 12, 8)
    claw.translate(radial.x * 3.3, 13.64, radial.z * 3.3)
    parts.push(part(claw))
  }

  const merged = mergeGeometries(parts, false)
  for (const geometry of parts) geometry.dispose()
  if (!merged) throw new Error('Не удалось объединить части демо-кольца')
  merged.computeBoundingBox()
  merged.computeBoundingSphere()
  return merged
}

export function geometryToBinarySTL(geometry, headerText = 'JewelCast demo ring (landing sandbox)') {
  const source = geometry.index ? geometry.toNonIndexed() : geometry
  const position = source.attributes.position
  const triCount = Math.floor(position.count / 3)
  const buffer = new ArrayBuffer(84 + triCount * 50)
  const view = new DataView(buffer)
  const header = String(headerText).replace(/[^\x20-\x7E]/g, ' ').slice(0, 80)
  new Uint8Array(buffer, 0, 80).fill(0x20)
  for (let i = 0; i < header.length; i++) view.setUint8(i, header.charCodeAt(i))
  view.setUint32(80, triCount, true)

  const a = new THREE.Vector3()
  const b = new THREE.Vector3()
  const c = new THREE.Vector3()
  const ab = new THREE.Vector3()
  const ac = new THREE.Vector3()
  const normal = new THREE.Vector3()
  let offset = 84
  for (let i = 0; i < triCount; i++) {
    a.fromBufferAttribute(position, i * 3)
    b.fromBufferAttribute(position, i * 3 + 1)
    c.fromBufferAttribute(position, i * 3 + 2)
    ab.subVectors(b, a)
    ac.subVectors(c, a)
    normal.crossVectors(ab, ac).normalize()
    view.setFloat32(offset, normal.x, true)
    view.setFloat32(offset + 4, normal.y, true)
    view.setFloat32(offset + 8, normal.z, true)
    offset += 12
    for (const v of [a, b, c]) {
      view.setFloat32(offset, v.x, true)
      view.setFloat32(offset + 4, v.y, true)
      view.setFloat32(offset + 8, v.z, true)
      offset += 12
    }
    view.setUint16(offset, 0, true)
    offset += 2
  }
  if (source !== geometry) source.dispose()
  return buffer
}

function main() {
  const geometry = buildDemoRingGeometry()
  const buffer = geometryToBinarySTL(geometry)
  fs.mkdirSync(path.dirname(DEMO_RING_OUTPUT), { recursive: true })
  fs.writeFileSync(DEMO_RING_OUTPUT, Buffer.from(buffer))
  const size = geometry.boundingBox.getSize(new THREE.Vector3())
  const triangleCount = geometry.attributes.position.count / 3
  console.log(
    `demo-ring.stl: ${triangleCount} треугольников, ${(buffer.byteLength / 1024).toFixed(1)} КБ, `
    + `габариты ${size.x.toFixed(1)}×${size.y.toFixed(1)}×${size.z.toFixed(1)} мм`,
  )
  geometry.dispose()
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main()
}
