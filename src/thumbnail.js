import * as THREE from 'three'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'
import { toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js'

export const TURNTABLE_FRAMES = 16
export const TURNTABLE_WIDTH = 800
export const TURNTABLE_HEIGHT = 600
export const TURNTABLE_AXES = ['y', 'x', 'z']
export const TURNTABLE_ORBIT_YAW = 12
export const TURNTABLE_ORBIT_PITCH = 5

function seededRandom(seed) {
  let state = (Number(seed) >>> 0) || 0x9e3779b9
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 4294967296
  }
}

function hashSeed(...parts) {
  let hash = 2166136261
  for (const part of parts) {
    const text = String(part)
    for (let index = 0; index < text.length; index += 1) {
      hash ^= text.charCodeAt(index)
      hash = Math.imul(hash, 16777619)
    }
    hash ^= 0x2f
    hash = Math.imul(hash, 16777619)
  }
  return hash >>> 0
}

// Запекает в кадр защиту от копирования и ИИ-распознавания: микросдвиг полос,
// водяные знаки по всей площади, диагональную сетку и высокочастотный шум.
// Это не математически стойкая adversarial-атака, а многослойный барьер:
// кадры остаются читаемыми для человека, но хуже для скрейпинга и обучения ИИ.
function drawCleanFrame(ctx, sourceCanvas, width, height) {
  ctx.clearRect(0, 0, width, height)
  ctx.drawImage(sourceCanvas, 0, 0, width, height)
}

function drawProtectedFrame(ctx, sourceCanvas, width, height, seed, index) {
  const jitterRandom = seededRandom(seed)
  ctx.clearRect(0, 0, width, height)
  const strip = 12
  for (let y = 0; y < height; y += strip) {
    const h = Math.min(strip, height - y)
    const offset = (jitterRandom() - 0.5) * 0.9
    ctx.drawImage(sourceCanvas, 0, y, width, h, offset, y, width, h)
  }

  ctx.save()
  ctx.globalAlpha = 0.06
  ctx.fillStyle = '#ffffff'
  ctx.font = '700 13px Arial, sans-serif'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.translate(width / 2, height / 2)
  ctx.rotate(-Math.PI / 6)
  for (let row = -5; row <= 5; row += 1) {
    for (let col = -4; col <= 4; col += 1) {
      ctx.fillText('JewelCast - VIEW ONLY', col * 270 + (Math.abs(row) % 2 ? 135 : 0), row * 86)
    }
  }
  ctx.restore()

  ctx.save()
  ctx.globalCompositeOperation = 'source-atop'
  ctx.strokeStyle = 'rgba(255,255,255,0.03)'
  ctx.lineWidth = 0.7
  const gap = 24
  for (let x = -height; x < width + height; x += gap) {
    ctx.beginPath()
    ctx.moveTo(x, 0)
    ctx.lineTo(x + height, height)
    ctx.stroke()
  }
  ctx.restore()

  ctx.save()
  ctx.globalAlpha = 0.3
  ctx.fillStyle = '#ffffff'
  ctx.font = '600 16px Arial, sans-serif'
  ctx.textAlign = 'right'
  ctx.textBaseline = 'bottom'
  ctx.fillText(`JewelCast - VIEW ONLY - ${index + 1}`, width - 16, height - 14)
  ctx.restore()

  try {
    const imageData = ctx.getImageData(0, 0, width, height)
    const data = imageData.data
    const noise = seededRandom(seed ^ 0x5bf03635)
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] === 0) continue
      const base = (noise() - 0.5) * 10
      data[i] = Math.max(0, Math.min(255, data[i] + base + (noise() - 0.5) * 4))
      data[i + 1] = Math.max(0, Math.min(255, data[i + 1] + base + (noise() - 0.5) * 4))
      data[i + 2] = Math.max(0, Math.min(255, data[i + 2] + base + (noise() - 0.5) * 4))
    }
    ctx.putImageData(imageData, 0, 0)
  } catch {
    // Если браузер запретил чтение пикселей, оставляем остальные слои защиты
  }
}

function renderTurntableSets(geometry, color, options, axes) {
  const count = Math.max(8, Math.min(24, Math.floor(Number(options.count) || TURNTABLE_FRAMES)))
  const width = Math.max(160, Math.min(1024, Math.floor(Number(options.width) || TURNTABLE_WIDTH)))
  const height = Math.max(120, Math.min(1024, Math.floor(Number(options.height) || TURNTABLE_HEIGHT)))
  const protectedFrames = options.protected !== false
  const imageFormat = protectedFrames ? 'image/webp' : 'image/webp'
  const imageQuality = protectedFrames ? 0.72 : 0.86
  const baseSeed = Number.isFinite(Number(options.seed))
    ? Number(options.seed) >>> 0
    : Math.floor(Math.random() * 0xffffffff)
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
    renderer.toneMappingExposure = 1.35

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
    // 1.65 — крупнее и читаемее, но при наклоне/повороте по X, Z и в свободном обзоре не обрезается.
    base.scale(1.65 / maxSide, 1.65 / maxSide, 1.65 / maxSide)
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

    const key = new THREE.DirectionalLight(0xffffff, 2.4)
    key.position.set(3, 4, 2)
    scene.add(key)
    const fill = new THREE.DirectionalLight(0xbfd0e6, 0.9)
    fill.position.set(-3, 1, -2)
    scene.add(fill)

    camera.position.set(2.7, 1.95, 3.45)
    camera.lookAt(0, 0, 0)
    camera.updateMatrixWorld()

    const axisVectors = {
      y: new THREE.Vector3(0, 1, 0),
      x: new THREE.Vector3().crossVectors(camera.up, camera.position).normalize(),
      z: camera.position.clone().normalize(),
    }

    const outCanvas = document.createElement('canvas')
    outCanvas.width = width
    outCanvas.height = height
    const ctx = outCanvas.getContext('2d')
    if (!ctx) return {}

    const result = {}
    for (const axis of axes) {
      if (axis === 'orbit') {
        const yawCount = Math.max(8, Math.min(16, Math.floor(Number(options.yawCount) || TURNTABLE_ORBIT_YAW)))
        const pitchCount = Math.max(3, Math.min(7, Math.floor(Number(options.pitchCount) || TURNTABLE_ORBIT_PITCH)))
        const frames = []
        const yawQuat = new THREE.Quaternion()
        const pitchQuat = new THREE.Quaternion()
        for (let pitchIndex = 0; pitchIndex < pitchCount; pitchIndex += 1) {
          const pitchAngle = ((pitchIndex / (pitchCount - 1)) - 0.5) * ((Math.PI * 2) / 3)
          pitchQuat.setFromAxisAngle(axisVectors.x, pitchAngle)
          for (let yawIndex = 0; yawIndex < yawCount; yawIndex += 1) {
            const yawAngle = (Math.PI * 2 * yawIndex) / yawCount
            yawQuat.setFromAxisAngle(axisVectors.y, yawAngle)
            mesh.quaternion.copy(pitchQuat).multiply(yawQuat)
            renderer.render(scene, camera)
            const seed = hashSeed(baseSeed, 'orbit', pitchIndex, yawIndex)
            if (protectedFrames) drawProtectedFrame(ctx, renderer.domElement, width, height, seed, frames.length)
            else drawCleanFrame(ctx, renderer.domElement, width, height)
            frames.push(outCanvas.toDataURL(imageFormat, imageQuality))
          }
        }
        result.orbit = frames
        result.orbitMeta = { yaw: yawCount, pitch: pitchCount }
        continue
      }
      const axisVector = axisVectors[axis] || axisVectors.y
      const frames = []
      for (let index = 0; index < count; index += 1) {
        mesh.quaternion.setFromAxisAngle(axisVector, (Math.PI * 2 * index) / count)
        renderer.render(scene, camera)
        const seed = hashSeed(baseSeed, axis, index, count)
        if (protectedFrames) drawProtectedFrame(ctx, renderer.domElement, width, height, seed, index)
        else drawCleanFrame(ctx, renderer.domElement, width, height)
        frames.push(outCanvas.toDataURL(imageFormat, imageQuality))
      }
      result[axis] = frames
    }
    return result
  } catch (error) {
    console.warn('Не удалось построить 2D-проекции:', error)
    return {}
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

// Совместимый экспорт: один набор кадров (по умолчанию оборот вокруг вертикали).
export function makeTurntableFrames(geometry, color = '#C0C5CE', options = {}) {
  const axis = TURNTABLE_AXES.includes(options.axis) ? options.axis : 'y'
  return renderTurntableSets(geometry, color, options, [axis])[axis] || []
}

// Три проекции строгого просмотра: y — оборот, x — наклон (вверх/вниз), z — поворот в плоскости экрана.
export function makeTurntableProjections(geometry, color = '#C0C5CE', options = {}) {
  return renderTurntableSets(geometry, color, options, TURNTABLE_AXES)
}

// Полный набор строгого просмотра: три проекции + сетка свободного обзора (yaw × pitch),
// позволяющая крутить модель по двум осям одновременно.
export function makeTurntableAllFrames(geometry, color = '#C0C5CE', options = {}) {
  return renderTurntableSets(geometry, color, options, [...TURNTABLE_AXES, 'orbit'])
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
    renderer.toneMappingExposure = 1.35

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
