import * as THREE from 'three'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'
import { toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js'

export const TURNTABLE_FRAMES = 16
export const TURNTABLE_WIDTH = 480
export const TURNTABLE_HEIGHT = 360

// Строгий режим ссылки: набор 2D-кадров оборота с водяным знаком. Клиент
// видит только эти изображения, без STL и 3D-геометрии.
export function makeTurntableFrames(geometry, color = '#C0C5CE', options = {}) {
  const count = Math.max(8, Math.min(24, Math.floor(Number(options.count) || TURNTABLE_FRAMES)))
  const width = Math.max(160, Math.min(1024, Math.floor(Number(options.width) || TURNTABLE_WIDTH)))
  const height = Math.max(120, Math.min(1024, Math.floor(Number(options.height) || TURNTABLE_HEIGHT)))
  let renderer = null
  let roomEnvironment = null
  let pmrem = null
  let envTexture = null
  let base = null
  let geo = null
  let material = null
  let outCanvas = null
  try {
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(30, width / height, 0.1, 100)

    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true })
    renderer.setPixelRatio(1)
    renderer.setSize(width, height)
    renderer.setClearColor(0x000000, 0)
    renderer.toneMapping = THREE.ACESFilmicToneMapping
    renderer.toneMappingExposure = 1.2

    pmrem = new THREE.PMREMGenerator(renderer)
    roomEnvironment = new RoomEnvironment()
    envTexture = pmrem.fromScene(roomEnvironment, 0.04).texture
    scene.environment = envTexture

    base = geometry.clone()
    base.computeBoundingBox()
    const bb = base.boundingBox
    const center = new THREE.Vector3()
    bb.getCenter(center)
    base.translate(-center.x, -center.y, -center.z)
    const size = new THREE.Vector3()
    bb.getSize(size)
    const maxSide = Math.max(size.x, size.y, size.z) || 1
    base.scale(1.8 / maxSide, 1.8 / maxSide, 1.8 / maxSide)
    geo = toCreasedNormals(base, THREE.MathUtils.degToRad(60))
    geo.computeBoundingBox()

    material = new THREE.MeshStandardMaterial({
      color,
      metalness: 1,
      roughness: 0.22,
      envMapIntensity: 1.25,
    })
    const mesh = new THREE.Mesh(geo, material)
    scene.add(mesh)

    const key = new THREE.DirectionalLight(0xffffff, 2.2)
    key.position.set(3, 4, 2)
    scene.add(key)

    camera.position.set(2.4, 1.8, 3.2)
    camera.lookAt(0, 0, 0)

    outCanvas = document.createElement('canvas')
    outCanvas.width = width
    outCanvas.height = height
    const ctx = outCanvas.getContext('2d')
    if (!ctx) return []

    const frames = []
    for (let index = 0; index < count; index += 1) {
      mesh.rotation.y = (Math.PI * 2 * index) / count
      renderer.render(scene, camera)
      ctx.clearRect(0, 0, width, height)
      ctx.drawImage(renderer.domElement, 0, 0, width, height)
      // Впечатываем водяной знак в сам кадр (в дополнение к CSS-оверлею просмотрщика).
      ctx.save()
      ctx.globalAlpha = 0.32
      ctx.fillStyle = '#ffffff'
      ctx.font = '600 13px Arial, sans-serif'
      ctx.textAlign = 'right'
      ctx.textBaseline = 'bottom'
      ctx.fillText('JewelCast · только просмотр', width - 12, height - 10)
      ctx.restore()
      frames.push(outCanvas.toDataURL('image/webp', 0.76))
    }
    return frames
  } catch (error) {
    console.warn('Не удалось построить 2D-оборот:', error)
    return []
  } finally {
    if (geo && geo !== base) geo.dispose()
    if (base) base.dispose()
    if (material) material.dispose()
    if (envTexture) envTexture.dispose()
    if (roomEnvironment) roomEnvironment.dispose()
    if (pmrem) pmrem.dispose()
    if (renderer) {
      try {
        renderer.forceContextLoss?.()
      } catch {
        // Контекст мог быть уже потерян браузером
      }
      renderer.dispose()
    }
  }
}

export function makeThumbnail(geometry, color = '#C0C5CE', width = 560, height = 420) {
  let renderer = null
  let roomEnvironment = null
  let pmrem = null
  let envTexture = null
  let base = null
  let geo = null
  let material = null
  try {
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(30, width / height, 0.1, 100)

    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true })
    renderer.setPixelRatio(1)
    renderer.setSize(width, height)
    renderer.setClearColor(0x000000, 0)
    renderer.toneMapping = THREE.ACESFilmicToneMapping
    renderer.toneMappingExposure = 1.2

    pmrem = new THREE.PMREMGenerator(renderer)
    roomEnvironment = new RoomEnvironment()
    envTexture = pmrem.fromScene(roomEnvironment, 0.04).texture
    scene.environment = envTexture

    base = geometry.clone()
    base.computeBoundingBox()
    const bb = base.boundingBox
    const center = new THREE.Vector3()
    bb.getCenter(center)
    base.translate(-center.x, -center.y, -center.z)
    const size = new THREE.Vector3()
    bb.getSize(size)
    const maxSide = Math.max(size.x, size.y, size.z) || 1
    base.scale(1.8 / maxSide, 1.8 / maxSide, 1.8 / maxSide)
    // Для маленькой миниатюры достаточно быстрого сглаживания по углу (toCreasedNormals):
    // полный расчёт фасеток камней на главном потоке заметно подвешивал загрузку больших STL.
    geo = toCreasedNormals(base, THREE.MathUtils.degToRad(60))
    geo.computeBoundingBox()

    material = new THREE.MeshStandardMaterial({
      color,
      metalness: 1,
      roughness: 0.22,
      envMapIntensity: 1.25,
    })
    const mesh = new THREE.Mesh(geo, material)
    scene.add(mesh)

    const key = new THREE.DirectionalLight(0xffffff, 2.2)
    key.position.set(3, 4, 2)
    scene.add(key)

    camera.position.set(2.4, 1.8, 3.2)
    camera.lookAt(0, 0, 0)

    renderer.render(scene, camera)
    // WebP заметно легче PNG для состояния в БД; если браузер не умеет WebP, toDataURL вернёт PNG
    return renderer.domElement.toDataURL('image/webp', 0.82)
  } catch (error) {
    console.warn('Не удалось построить миниатюру:', error)
    return null
  } finally {
    if (geo && geo !== base) geo.dispose()
    if (base) base.dispose()
    if (material) material.dispose()
    if (envTexture) envTexture.dispose()
    if (roomEnvironment) roomEnvironment.dispose()
    if (pmrem) pmrem.dispose()
    if (renderer) {
      try {
        renderer.forceContextLoss?.()
      } catch {
        // Контекст мог быть уже потерян браузером
      }
      renderer.dispose()
    }
  }
}
