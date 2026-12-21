import * as THREE from 'three'
import { toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js'

export function makeThumbnail(geometry, color = '#C0C5CE', width = 560, height = 420) {
  let renderer = null
  try {
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(30, width / height, 0.1, 100)

    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true })
    renderer.setPixelRatio(1)
    renderer.setSize(width, height)
    renderer.setClearColor(0x000000, 0)
    renderer.toneMapping = THREE.ACESFilmicToneMapping
    renderer.toneMappingExposure = 1.2

    const pmrem = new THREE.PMREMGenerator(renderer)
    const envTexture = pmrem.fromScene(new RoomEnvironment(), 0.04).texture
    scene.environment = envTexture

    const base = geometry.clone()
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
    const geo = toCreasedNormals(base, THREE.MathUtils.degToRad(60))
    geo.computeBoundingBox()

    const mesh = new THREE.Mesh(
      geo,
      new THREE.MeshStandardMaterial({
        color,
        metalness: 1,
        roughness: 0.22,
        envMapIntensity: 1.25,
      }),
    )
    scene.add(mesh)

    const key = new THREE.DirectionalLight(0xffffff, 2.2)
    key.position.set(3, 4, 2)
    scene.add(key)

    camera.position.set(2.4, 1.8, 3.2)
    camera.lookAt(0, 0, 0)

    renderer.render(scene, camera)
    // WebP заметно легче PNG для состояния в БД; если браузер не умеет WebP, toDataURL вернёт PNG
    const dataUrl = renderer.domElement.toDataURL('image/webp', 0.82)

    geo.dispose()
    if (base !== geo) base.dispose()
    mesh.material.dispose()
    envTexture.dispose()
    pmrem.dispose()

    return dataUrl
  } catch (error) {
    console.warn('Не удалось построить миниатюру:', error)
    return null
  } finally {
    if (renderer) renderer.dispose()
  }
}
