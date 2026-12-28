import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js'
import { toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { analyzeGeometry } from '../../utils.js'
import {
  SANDBOX_BASE_AZIMUTH_DEG,
  SANDBOX_ELEVATION_DEG,
  SANDBOX_GEM_Y,
  SANDBOX_RING_URL,
} from '../../sandboxRing.js'

// Огранка «бриллиант»: стол, корона, рундист и павильон с шале. Геометрия
// неиндексированная, поэтому flatShading даёт отдельные грани-блики.
function createBrilliantGeometry() {
  const facets = 16
  const girdleRadius = 3.25
  const girdleHalf = 0.07
  const crownHeight = 1.45
  const pavilionDepth = 2.4
  const tableRadius = girdleRadius * 0.56

  const ring = (radius, y) => {
    const points = []
    for (let i = 0; i < facets; i++) {
      const angle = (i / facets) * Math.PI * 2
      points.push([Math.cos(angle) * radius, y, Math.sin(angle) * radius])
    }
    return points
  }
  const girdleTop = ring(girdleRadius, girdleHalf)
  const girdleBottom = ring(girdleRadius, -girdleHalf)
  const table = ring(tableRadius, crownHeight)
  const tableCenter = [0, crownHeight, 0]
  const culet = [0, -pavilionDepth, 0]

  const positions = []
  const triangle = (a, b, c) => {
    positions.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2])
  }

  for (let i = 0; i < facets; i++) {
    const next = (i + 1) % facets
    // Стол (нормаль вверх)
    triangle(tableCenter, table[next], table[i])
    // Корона: от рундиста к столу (нормали наружу и вверх)
    triangle(girdleTop[i], table[i], table[next])
    triangle(girdleTop[i], table[next], girdleTop[next])
    // Рундист (нормали наружу)
    triangle(girdleBottom[i], girdleTop[i], girdleTop[next])
    triangle(girdleBottom[i], girdleTop[next], girdleBottom[next])
    // Павильон к шале (нормали наружу и вниз)
    triangle(culet, girdleBottom[i], girdleBottom[next])
  }

  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geometry.computeVertexNormals()
  geometry.computeBoundingBox()
  geometry.computeBoundingSphere()
  return geometry
}

const ringBufferCache = new Map()
const ringVolumeCache = new Map()

function loadRingBuffer(url) {
  if (!ringBufferCache.has(url)) {
    const promise = fetch(url)
      .then(async (response) => {
        if (!response.ok) throw new Error(`Не удалось загрузить демо-модель (${response.status})`)
        return response.arrayBuffer()
      })
      .catch((error) => {
        ringBufferCache.delete(url)
        throw error
      })
    ringBufferCache.set(url, promise)
  }
  return ringBufferCache.get(url)
}

function disposeMaterial(material) {
  if (Array.isArray(material)) material.forEach((item) => item?.dispose?.())
  else material?.dispose?.()
}

// Лёгкий 3D-движок песочницы на чистом three.js: рендер по требованию, без
// постоянного цикла кадров. Используется и лендингом, и скриптом-рендерером
// 2D-кадров, поэтому сцена и материалы у них гарантированно одинаковые.
export async function createSandboxEngine({
  container,
  metal = null,
  ringUrl = SANDBOX_RING_URL,
  preserveDrawingBuffer = false,
  pixelRatio = null,
  onPick = null,
} = {}) {
  if (!container) throw new Error('Не передан контейнер для 3D-песочницы')

  const ringBuffer = await loadRingBuffer(ringUrl)

  let disposed = false
  let rafId = 0
  let editMode = false
  let pickHandler = onPick

  const renderer = new THREE.WebGLRenderer({
    antialias: true,
    alpha: false,
    preserveDrawingBuffer,
    powerPreference: 'high-performance',
  })
  const canvas = renderer.domElement
  const devicePixelRatio = Number(pixelRatio) > 0
    ? Number(pixelRatio)
    : Math.min(window.devicePixelRatio || 1, 2)
  renderer.setPixelRatio(devicePixelRatio)
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  renderer.toneMappingExposure = 1.05
  renderer.transmissionResolutionScale = 0.75
  canvas.style.display = 'block'
  canvas.style.width = '100%'
  canvas.style.height = '100%'
  canvas.tabIndex = 0
  canvas.setAttribute('role', 'img')
  canvas.setAttribute('aria-label', 'Интерактивная 3D-модель демо-кольца. Вращайте перетаскиванием или стрелками клавиатуры.')

  const scene = new THREE.Scene()
  scene.background = new THREE.Color('#0d0d11')
  scene.add(new THREE.AmbientLight('#ffffff', 0.45))
  const keyLight = new THREE.DirectionalLight('#ffffff', 2)
  keyLight.position.set(10, 10, 10)
  scene.add(keyLight)
  const fillLight = new THREE.DirectionalLight('#ffffff', 1)
  fillLight.position.set(-10, -10, -5)
  scene.add(fillLight)
  const topLight = new THREE.DirectionalLight('#ffffff', 0.55)
  topLight.position.set(0, 18, 0)
  scene.add(topLight)

  const pmrem = new THREE.PMREMGenerator(renderer)
  const envScene = new RoomEnvironment()
  const envTarget = pmrem.fromScene(envScene, 0.04)
  scene.environment = envTarget.texture
  pmrem.dispose()
  envScene.traverse((object) => {
    object.geometry?.dispose?.()
    disposeMaterial(object.material)
  })

  const rawGeometry = new STLLoader().parse(ringBuffer)
  if (!rawGeometry?.attributes?.position || rawGeometry.attributes.position.count < 3) {
    rawGeometry?.dispose?.()
    renderer.dispose()
    throw new Error('В демо-модели нет геометрии')
  }
  let volume = ringVolumeCache.get(ringUrl)
  if (!Number.isFinite(volume)) {
    volume = analyzeGeometry(rawGeometry).volume
    if (Number.isFinite(volume)) ringVolumeCache.set(ringUrl, volume)
  }
  rawGeometry.computeBoundingBox()
  const center = rawGeometry.boundingBox.getCenter(new THREE.Vector3())
  rawGeometry.translate(-center.x, -center.y, -center.z)
  const ringGeometry = toCreasedNormals(rawGeometry, THREE.MathUtils.degToRad(60))
  rawGeometry.dispose()

  const metalMaterial = new THREE.MeshStandardMaterial({
    color: metal?.color || '#D9DDE3',
    metalness: metal?.metalness ?? 1,
    roughness: metal?.roughness ?? 0.2,
    envMapIntensity: metal?.envMapIntensity ?? 1.5,
  })
  const ringMesh = new THREE.Mesh(ringGeometry, metalMaterial)
  ringMesh.name = 'demo-ring'

  const gemGeometry = createBrilliantGeometry()
  const gemMaterial = new THREE.MeshPhysicalMaterial({
    color: '#ffffff',
    metalness: 0,
    roughness: 0.02,
    ior: 2.42,
    specularIntensity: 1,
    specularColor: '#ffffff',
    clearcoat: 1,
    clearcoatRoughness: 0,
    envMapIntensity: 2.4,
    transmission: 0.9,
    thickness: 2.1,
    dispersion: 6,
    attenuationColor: '#f2f7fa',
    attenuationDistance: 3.6,
    iridescence: 0.22,
    iridescenceIOR: 1.6,
    iridescenceThicknessRange: [120, 420],
    flatShading: true,
    side: THREE.DoubleSide,
  })
  const gemMesh = new THREE.Mesh(gemGeometry, gemMaterial)
  gemMesh.position.set(-center.x, SANDBOX_GEM_Y - center.y, -center.z)
  gemMesh.name = 'demo-gem'

  const modelGroup = new THREE.Group()
  modelGroup.add(ringMesh, gemMesh)
  scene.add(modelGroup)
  modelGroup.updateMatrixWorld(true)

  const bounds = new THREE.Box3().setFromObject(modelGroup)
  const sphere = bounds.getBoundingSphere(new THREE.Sphere())
  const modelRadius = Math.max(sphere.radius || 10, 1)
  const target = sphere.center.clone()

  const camera = new THREE.PerspectiveCamera(32, 1, Math.max(0.01, modelRadius / 100), modelRadius * 100)

  const controls = new OrbitControls(camera, canvas)
  controls.enableDamping = false
  controls.enablePan = false
  controls.enableZoom = false
  controls.rotateSpeed = 0.85
  controls.minPolarAngle = 0.12
  controls.maxPolarAngle = Math.PI - 0.12
  controls.target.copy(target)
  // На лендинге вертикальный свайп по вьюеру должен прокручивать страницу,
  // а горизонтальный — вращать кольцо (OrbitControls в конструкторе ставит none).
  canvas.style.touchAction = 'pan-y'

  let aspect = 1

  function fitDistance() {
    const verticalFov = THREE.MathUtils.degToRad(camera.fov)
    const horizontalFov = 2 * Math.atan(Math.tan(verticalFov / 2) * Math.max(aspect, 0.0001))
    const limitingFov = Math.max(0.0001, Math.min(verticalFov, horizontalFov))
    return (modelRadius / Math.sin(limitingFov / 2)) * 1.07
  }

  function directionFor(azimuthDeg, elevationDeg) {
    const azimuth = THREE.MathUtils.degToRad(azimuthDeg)
    const elevation = THREE.MathUtils.degToRad(elevationDeg)
    return new THREE.Vector3(
      Math.sin(azimuth) * Math.cos(elevation),
      Math.sin(elevation),
      Math.cos(azimuth) * Math.cos(elevation),
    ).normalize()
  }

  function applyView(azimuthDeg, elevationDeg) {
    const direction = directionFor(azimuthDeg, elevationDeg)
    camera.position.copy(target).addScaledVector(direction, fitDistance())
    camera.up.set(0, 1, 0)
    camera.lookAt(target)
    controls.target.copy(target)
    controls.update()
  }

  function renderNow() {
    if (disposed) return
    renderer.render(scene, camera)
  }

  function requestRender() {
    if (disposed || rafId) return
    rafId = window.requestAnimationFrame(() => {
      rafId = 0
      renderNow()
    })
  }

  controls.addEventListener('change', requestRender)

  function applyResize(refit = true) {
    if (disposed) return
    const width = Math.max(1, Math.floor(container.clientWidth || 1))
    const height = Math.max(1, Math.floor(container.clientHeight || 1))
    aspect = width / height
    renderer.setSize(width, height, false)
    camera.aspect = aspect
    camera.updateProjectionMatrix()
    if (refit) {
      const offset = camera.position.clone().sub(controls.target)
      const direction = offset.lengthSq() > 1e-12 ? offset.normalize() : directionFor(SANDBOX_BASE_AZIMUTH_DEG, SANDBOX_ELEVATION_DEG)
      camera.position.copy(controls.target).addScaledVector(direction, fitDistance())
      camera.lookAt(controls.target)
      controls.update()
    }
    requestRender()
  }

  // Маркеры правок: красные точки с белой обводкой, видны сквозь металл.
  const markerGroup = new THREE.Group()
  scene.add(markerGroup)
  const markerSphere = new THREE.SphereGeometry(1, 16, 12)
  const markerFillMaterial = new THREE.MeshBasicMaterial({ color: '#ff453a', depthTest: false, toneMapped: false })
  const markerOutlineMaterial = new THREE.MeshBasicMaterial({
    color: '#ffffff',
    depthTest: false,
    toneMapped: false,
    side: THREE.BackSide,
  })
  const markerRadius = Math.max(0.32, modelRadius * 0.034)

  function setMarkers(points) {
    if (disposed) return
    markerGroup.clear()
    for (const point of Array.isArray(points) ? points : []) {
      const position = point?.position
      if (!Array.isArray(position) || position.length !== 3) continue
      const outline = new THREE.Mesh(markerSphere, markerOutlineMaterial)
      outline.position.set(position[0], position[1], position[2])
      outline.scale.setScalar(markerRadius * 1.42)
      outline.renderOrder = 20
      const fill = new THREE.Mesh(markerSphere, markerFillMaterial)
      fill.position.set(position[0], position[1], position[2])
      fill.scale.setScalar(markerRadius)
      fill.renderOrder = 21
      markerGroup.add(outline, fill)
    }
    requestRender()
  }

  function setMetal(nextMetal) {
    if (disposed || !nextMetal) return
    metalMaterial.color.set(nextMetal.color || '#D9DDE3')
    metalMaterial.metalness = nextMetal.metalness ?? 1
    metalMaterial.roughness = nextMetal.roughness ?? 0.2
    metalMaterial.envMapIntensity = nextMetal.envMapIntensity ?? 1.5
    requestRender()
  }

  function setEditMode(enabled) {
    editMode = Boolean(enabled)
    if (canvas) canvas.style.cursor = editMode ? 'crosshair' : 'grab'
  }

  function rotateBy(deltaAzimuth, deltaPolar = 0) {
    if (disposed) return
    const offset = camera.position.clone().sub(controls.target)
    const spherical = new THREE.Spherical().setFromVector3(offset)
    spherical.theta += deltaAzimuth
    spherical.phi = THREE.MathUtils.clamp(
      spherical.phi + deltaPolar,
      controls.minPolarAngle + 0.001,
      controls.maxPolarAngle - 0.001,
    )
    spherical.makeSafe()
    camera.position.copy(controls.target).add(new THREE.Vector3().setFromSpherical(spherical))
    camera.lookAt(target)
    controls.update()
    requestRender()
  }

  function setView(azimuthDeg, elevationDeg = SANDBOX_ELEVATION_DEG) {
    if (disposed) return
    applyView(azimuthDeg, elevationDeg)
    requestRender()
  }

  function resetView() {
    setView(SANDBOX_BASE_AZIMUTH_DEG, SANDBOX_ELEVATION_DEG)
  }

  // Клик без перетаскивания в режиме правки ставит точку на металле.
  const raycaster = new THREE.Raycaster()
  const pointerNdc = new THREE.Vector2()
  let pointerDown = null

  function handlePointerDown(event) {
    if (!event.isPrimary || (event.pointerType === 'mouse' && event.button !== 0)) {
      pointerDown = null
      return
    }
    pointerDown = { id: event.pointerId, x: event.clientX, y: event.clientY }
  }

  function handlePointerUp(event) {
    const start = pointerDown
    pointerDown = null
    if (!start || start.id !== event.pointerId) return
    if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > 6) return
    if (!editMode || !pickHandler) return
    const rect = canvas.getBoundingClientRect()
    if (!rect.width || !rect.height) return
    pointerNdc.x = ((event.clientX - rect.left) / rect.width) * 2 - 1
    pointerNdc.y = -((event.clientY - rect.top) / rect.height) * 2 + 1
    raycaster.setFromCamera(pointerNdc, camera)
    const hit = raycaster.intersectObject(ringMesh, false)[0]
    if (!hit) return
    pickHandler({ position: [hit.point.x, hit.point.y, hit.point.z] })
  }

  function handlePointerCancel() {
    pointerDown = null
  }

  function handleKeyDown(event) {
    const step = THREE.MathUtils.degToRad(15)
    if (event.key === 'ArrowLeft') {
      event.preventDefault()
      rotateBy(-step)
    } else if (event.key === 'ArrowRight') {
      event.preventDefault()
      rotateBy(step)
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      rotateBy(0, -step / 2)
    } else if (event.key === 'ArrowDown') {
      event.preventDefault()
      rotateBy(0, step / 2)
    } else if (event.key === 'Home') {
      event.preventDefault()
      resetView()
    }
  }

  function handleContextLost(event) {
    event.preventDefault()
  }
  function handleContextRestored() {
    requestRender()
  }

  canvas.addEventListener('pointerdown', handlePointerDown)
  canvas.addEventListener('pointerup', handlePointerUp)
  canvas.addEventListener('pointercancel', handlePointerCancel)
  canvas.addEventListener('keydown', handleKeyDown)
  canvas.addEventListener('webglcontextlost', handleContextLost, false)
  canvas.addEventListener('webglcontextrestored', handleContextRestored, false)

  container.appendChild(canvas)
  canvas.style.cursor = 'grab'

  const resizeObserver = typeof ResizeObserver === 'function'
    ? new ResizeObserver(() => applyResize(true))
    : null
  resizeObserver?.observe(container)

  applyResize(false)
  applyView(SANDBOX_BASE_AZIMUTH_DEG, SANDBOX_ELEVATION_DEG)
  renderNow()

  function dispose() {
    if (disposed) return
    disposed = true
    pickHandler = null
    if (rafId) window.cancelAnimationFrame(rafId)
    rafId = 0
    resizeObserver?.disconnect()
    controls.removeEventListener('change', requestRender)
    controls.dispose()
    canvas.removeEventListener('pointerdown', handlePointerDown)
    canvas.removeEventListener('pointerup', handlePointerUp)
    canvas.removeEventListener('pointercancel', handlePointerCancel)
    canvas.removeEventListener('keydown', handleKeyDown)
    canvas.removeEventListener('webglcontextlost', handleContextLost, false)
    canvas.removeEventListener('webglcontextrestored', handleContextRestored, false)
    markerGroup.clear()
    markerSphere.dispose()
    markerFillMaterial.dispose()
    markerOutlineMaterial.dispose()
    ringGeometry.dispose()
    gemGeometry.dispose()
    metalMaterial.dispose()
    gemMaterial.dispose()
    scene.environment = null
    envTarget.dispose()
    renderer.renderLists?.dispose?.()
    renderer.dispose()
    try {
      renderer.forceContextLoss?.()
    } catch {
      // контекст уже мог быть потерян
    }
    if (canvas.parentNode) canvas.parentNode.removeChild(canvas)
  }

  return {
    volume,
    canvas,
    setMetal,
    setEditMode,
    setMarkers,
    rotateBy,
    setView,
    resetView,
    renderNow,
    dispose,
  }
}
