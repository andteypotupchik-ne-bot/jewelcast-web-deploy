import { useState, useMemo, useEffect, useCallback } from 'react'
import { Canvas, useThree, useLoader } from '@react-three/fiber'
import { OrbitControls, Center, Html, GizmoHelper, GizmoViewport } from '@react-three/drei'
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'
import * as THREE from 'three'
import { applyAutoSmoothNormals } from '../smoothing'
import { useStore } from '../store'
import { analyzeGeometry, checkMesh } from '../utils'
import ExportDrawing from './ExportDrawing'

const smoothedCache = new Map()
const SMOOTHED_CACHE_LIMIT = 8

function getSmoothedGeometry(geometry, cacheKey) {
  if (!geometry?.attributes?.position?.count) return null
  if (cacheKey && smoothedCache.has(cacheKey)) return smoothedCache.get(cacheKey)
  const g = geometry.clone()
  g.computeBoundingBox()
  const bb = g.boundingBox
  if (bb) {
    g.translate(-(bb.min.x + bb.max.x) / 2, -(bb.min.y + bb.max.y) / 2, -(bb.min.z + bb.max.z) / 2)
  }
  const smoothed = applyAutoSmoothNormals(g)
  smoothed.computeBoundingBox()
  if (cacheKey) {
    smoothedCache.set(cacheKey, smoothed)
    if (smoothedCache.size > SMOOTHED_CACHE_LIMIT) {
      const oldest = smoothedCache.keys().next().value
      smoothedCache.delete(oldest)
    }
  }
  return smoothed
}

function StudioEnvironment() {
  const { gl, scene } = useThree()
  useEffect(() => {
    const pmrem = new THREE.PMREMGenerator(gl)
    const envScene = new RoomEnvironment()
    const renderTarget = pmrem.fromScene(envScene, 0.04)
    scene.environment = renderTarget.texture
    return () => {
      scene.environment = null
      renderTarget.dispose()
      pmrem.dispose()
      envScene.traverse((object) => {
        object.geometry?.dispose?.()
        if (Array.isArray(object.material)) object.material.forEach((material) => material.dispose?.())
        else object.material?.dispose?.()
      })
    }
  }, [gl, scene])
  return null
}

export default function Viewport({
  allowDrop = false,
  annotations = [],
  onAnnotationClick = null,
  onSelectAnnotation = null,
  selectedAnnotationId = null,
  tourId = null,
}) {
  const modelUrl = useStore((s) => s.modelUrl)
  const viewMode = useStore((s) => s.viewMode)
  const activeTool = useStore((s) => s.activeTool)
  const measurements = useStore((s) => s.measurements)
  const clippingEnabled = useStore((s) => s.clippingEnabled)
  const clippingHeight = useStore((s) => s.clippingHeight)
  const clippingAxis = useStore((s) => s.clippingAxis)
  const setModel = useStore((s) => s.setModel)

  const [isDragging, setIsDragging] = useState(false)

  const handleDrop = (e) => {
    e.preventDefault()
    setIsDragging(false)
    if (!allowDrop) return
    const file = e.dataTransfer.files?.[0]
    if (!file || !file.name.toLowerCase().endsWith('.stl')) {
      alert('Пожалуйста, перетащите файл формата .stl')
      return
    }
    const reader = new FileReader()
    reader.onload = (event) => {
      try {
        const loader = new STLLoader()
        const geometry = loader.parse(event.target.result)
        const stats = analyzeGeometry(geometry)
        const meshCheck = checkMesh(geometry)
        const url = URL.createObjectURL(file)
        setModel(url, file.name, stats, meshCheck)
      } catch {
        alert('Ошибка при чтении файла')
      }
    }
    reader.readAsArrayBuffer(file)
  }

  const handleDragOver = (e) => {
    if (!allowDrop) return
    e.preventDefault()
    setIsDragging(true)
  }

  const handleDragLeave = (e) => {
    if (!allowDrop) return
    e.preventDefault()
    setIsDragging(false)
  }

  return (
    <div
      data-tour={tourId || undefined}
      className="flex-1 bg-bg relative min-h-0"
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {isDragging && allowDrop && (
        <div className="absolute inset-0 z-50 bg-bg/80 border-4 border-dashed border-silver m-4 rounded-xl flex flex-col items-center justify-center pointer-events-none">
          <div className="text-silver text-2xl font-bold">Отпустите файл STL</div>
          <div className="text-muted mt-2">Модель загрузится автоматически</div>
        </div>
      )}

      <div className="absolute top-4 right-[10px] z-10 hidden md:block">
        <button
          onClick={() => useStore.getState().resetCamera()}
          title="Сбросить камеру"
          className="w-10 h-10 flex items-center justify-center hover:scale-110 transition-transform cursor-pointer"
        >
          <img
            src="/icon-home.png"
            alt="Home"
            className="w-7 h-7 opacity-70 hover:opacity-100 transition-opacity"
            onError={(e) => {
              e.target.style.display = 'none'
              e.target.parentElement.innerHTML += '<span class="text-silver text-xl">🏠</span>'
            }}
          />
        </button>
      </div>

      <Canvas
        camera={{ position: [50, 40, 50], fov: 45 }}
        gl={{
          localClippingEnabled: true,
          preserveDrawingBuffer: true,
          toneMapping: THREE.ACESFilmicToneMapping,
          toneMappingExposure: 1.05,
        }}
        className={activeTool === 'comment' ? 'cursor-crosshair' : ''}
      >
        <ambientLight intensity={0.45} />
        <directionalLight position={[10, 10, 10]} intensity={2} />
        <directionalLight position={[-10, -10, -5]} intensity={1} />
        <directionalLight position={[0, 18, 0]} intensity={0.55} />
        <StudioEnvironment />

        <Center>
          {modelUrl ? (
            <ModelViewer
              url={modelUrl}
              viewMode={viewMode}
              activeTool={activeTool}
              clippingEnabled={clippingEnabled}
              clippingHeight={clippingHeight}
              clippingAxis={clippingAxis}
              annotations={annotations}
              onAnnotationClick={onAnnotationClick}
              onSelectAnnotation={onSelectAnnotation}
              selectedAnnotationId={selectedAnnotationId}
            />
          ) : (
            <TestObject
              viewMode={viewMode}
              clippingEnabled={clippingEnabled}
              clippingHeight={clippingHeight}
              clippingAxis={clippingAxis}
            />
          )}
        </Center>
        {modelUrl && <ExportDrawingWrapper url={modelUrl} />}
        {measurements.map((m, i) => (
          <MeasurementLine key={i} start={m.start} end={m.end} />
        ))}

        <OrbitControls makeDefault />
        <gridHelper args={[200, 40, '#2A2A33', '#1C1C22']} position={[0, -20, 0]} />

        <GizmoHelper alignment="top-right" margin={[80, 80]}>
          <GizmoViewport axisColors={['#C0C5CE', '#C0C5CE', '#C0C5CE']} labelColor="#0E0E11" axisHeadScale={0.8} />
        </GizmoHelper>
      </Canvas>
    </div>
  )
}

function useFitCamera(radius) {
  const { camera, controls, size } = useThree()
  const resetTrigger = useStore((s) => s.cameraResetTrigger)

  const fit = useCallback(() => {
    if (!controls) return
    const safeRadius = Math.max(radius || 10, 0.5)
    const verticalFov = (camera.fov * Math.PI) / 180
    const aspect = size.height > 0 ? size.width / size.height : camera.aspect || 1
    const horizontalFov = 2 * Math.atan(Math.tan(verticalFov / 2) * aspect)
    const limitingFov = Math.min(verticalFov, horizontalFov)
    const distance = (safeRadius / Math.sin(limitingFov / 2)) * 1.08
    const direction = new THREE.Vector3(1, 0.72, 1).normalize()
    camera.position.copy(direction.multiplyScalar(distance))
    camera.up.set(0, 1, 0)
    camera.near = Math.max(0.01, safeRadius / 200)
    camera.far = Math.max(2000, safeRadius * 200)
    camera.updateProjectionMatrix()
    controls.target.set(0, 0, 0)
    controls.update()
  }, [camera, controls, radius, size.width, size.height])

  useEffect(() => {
    fit()
  }, [fit])

  useEffect(() => {
    if (resetTrigger > 0) fit()
  }, [resetTrigger, fit])
}

function ModelViewer({
  url,
  viewMode,
  activeTool,
  clippingEnabled,
  clippingHeight,
  clippingAxis,
  annotations,
  onAnnotationClick,
  onSelectAnnotation,
  selectedAnnotationId,
}) {
  const geometry = useLoader(STLLoader, url)
  const activeMaterialId = useStore((s) => s.activeMaterialId)
  const materials = useStore((s) => s.materials)
  const activeMaterial = materials.find((m) => m.id === activeMaterialId)
  const color = activeMaterial?.color || '#C0C5CE'

  const measureStart = useStore((s) => s.measureStart)
  const setMeasureStart = useStore((s) => s.setMeasureStart)
  const addMeasurement = useStore((s) => s.addMeasurement)

  const isValid = geometry && geometry.attributes?.position?.count > 0

  const centered = useMemo(() => {
    if (!isValid) return null
    return getSmoothedGeometry(geometry, `${url}:${geometry.uuid}`)
  }, [geometry, isValid, url])

  const markerRadius = useMemo(() => {
    if (!centered?.boundingBox) return 0.25
    const size = new THREE.Vector3()
    centered.boundingBox.getSize(size)
    return Math.max(0.15, Math.max(size.x, size.y, size.z) * 0.012)
  }, [centered])

  const modelRadius = useMemo(() => {
    if (!centered) return 20
    centered.computeBoundingSphere()
    return centered.boundingSphere?.radius || 20
  }, [centered])

  useFitCamera(modelRadius)

  const handleClick = (e) => {
    if (!isValid) return
    if (activeTool !== 'measure' && activeTool !== 'comment') return
    e.stopPropagation()

    const point = e.point.clone()
    if (Number.isNaN(point.x) || Number.isNaN(point.y) || Number.isNaN(point.z)) return

    if (activeTool === 'comment') {
      onAnnotationClick?.(point)
      return
    }

    if (!measureStart) {
      setMeasureStart(point)
    } else {
      addMeasurement({ start: measureStart, end: point })
      setMeasureStart(null)
    }
  }

  const clipPlane = useMemo(() => {
    const normal = new THREE.Vector3(0, -1, 0)
    if (clippingAxis === 'x') normal.set(-1, 0, 0)
    if (clippingAxis === 'z') normal.set(0, 0, -1)
    return new THREE.Plane(normal, clippingHeight)
  }, [clippingHeight, clippingAxis])

  if (!isValid || !centered) return null

  const clipProps = clippingEnabled ? { clippingPlanes: [clipPlane], clipShadows: true } : {}

  let mainMat
  switch (viewMode) {
    case 'wireframe':
      mainMat = <meshBasicMaterial color={color} wireframe={true} {...clipProps} />
      break
    case 'xray':
      mainMat = <meshStandardMaterial color={color} transparent={true} opacity={0.2} metalness={1} roughness={0.1} {...clipProps} />
      break
    default:
      mainMat = (
        <meshStandardMaterial
          color={color}
          metalness={activeMaterial?.metalness ?? 1}
          roughness={activeMaterial?.roughness ?? 0.2}
          envMapIntensity={activeMaterial?.envMapIntensity ?? 1.5}
          {...clipProps}
        />
      )
  }

  return (
    <group>
      <group key={`model-${clippingEnabled}-${viewMode}-${clippingAxis}`}>
        <mesh geometry={centered} onClick={handleClick}>
          {mainMat}
        </mesh>

        {clippingEnabled && viewMode !== 'wireframe' && (
          <mesh geometry={centered}>
            <meshStandardMaterial color="#888888" metalness={0.8} roughness={0.5} side={THREE.BackSide} clippingPlanes={[clipPlane]} />
          </mesh>
        )}

        {clippingEnabled && (
          <mesh geometry={centered}>
            <meshBasicMaterial color="#1A1A1E" wireframe={true} clippingPlanes={[clipPlane]} />
          </mesh>
        )}
      </group>

      {measureStart && (
        <mesh position={measureStart}>
          <sphereGeometry args={[0.08, 16, 16]} />
          <meshBasicMaterial color="#000000" />
        </mesh>
      )}

      {annotations.map((annotation, index) => {
        const resolved = Boolean(annotation.resolved)
        const hidden = Boolean(annotation.hidden)
        const selected = Boolean(selectedAnnotationId && annotation.id === selectedAnnotationId)
        const markerColor = hidden ? '#6b7280' : resolved ? '#6b7280' : '#ff453a'
        const point = annotation.point || annotation
        return (
          <group key={annotation.id || index} position={[point.x, point.y, point.z]} scale={selected ? 1.3 : 1}>
            <mesh
              onClick={(event) => {
                event.stopPropagation()
                onSelectAnnotation?.(annotation)
              }}
            >
              <sphereGeometry args={[markerRadius, 20, 20]} />
              <meshStandardMaterial
                color={markerColor}
                emissive={markerColor}
                emissiveIntensity={selected ? 0.95 : hidden || resolved ? 0.12 : 0.55}
                metalness={0.2}
                roughness={0.35}
              />
            </mesh>
            <Html position={[0, markerRadius * 2.4, 0]} center zIndexRange={[20, 0]}>
              <button
                type="button"
                onClick={(event) => {
                  event.stopPropagation()
                  onSelectAnnotation?.(annotation)
                }}
                className={`flex items-center justify-center w-6 h-6 rounded-full text-[11px] font-bold shadow-lg border transition-transform hover:scale-110 ${
                  hidden
                    ? 'bg-panelLight/80 text-muted border-dashed border-border'
                    : resolved
                      ? 'bg-panelLight text-muted border-border'
                      : 'bg-[#ff453a] text-white border-white/40'
                } ${selected ? 'ring-2 ring-white/80 scale-110' : ''}`}
                title={hidden
                  ? 'Скрытая правка'
                  : annotation.authorName ? `${annotation.authorName}: ${annotation.text || 'комментарий'}` : 'Комментарий'}
              >
                {index + 1}
              </button>
            </Html>
          </group>
        )
      })}
    </group>
  )
}

function MeasurementLine({ start, end }) {
  const distance = start.distanceTo(end)
  const mid = new THREE.Vector3().addVectors(start, end).multiplyScalar(0.5)
  const markerRadius = Math.min(Math.max(distance * 0.014, 0.12), 3)

  const lineGeometry = useMemo(() => {
    const points = []
    const totalSegments = 32
    for (let i = 0; i <= totalSegments; i++) {
      if (i % 2 === 0) {
        const t1 = i / totalSegments
        const t2 = (i + 1) / totalSegments
        points.push(new THREE.Vector3().lerpVectors(start, end, t1))
        points.push(new THREE.Vector3().lerpVectors(start, end, t2))
      }
    }
    return new THREE.BufferGeometry().setFromPoints(points)
  }, [start, end])

  const endpoint = (position) => (
    <group position={position}>
      <mesh renderOrder={30}>
        <sphereGeometry args={[markerRadius, 20, 20]} />
        <meshBasicMaterial color="#ffd166" depthTest={false} depthWrite={false} />
      </mesh>
      <mesh renderOrder={31}>
        <sphereGeometry args={[markerRadius * 1.7, 16, 16]} />
        <meshBasicMaterial color="#ffd166" wireframe depthTest={false} depthWrite={false} transparent opacity={0.65} />
      </mesh>
      <mesh renderOrder={32}>
        <sphereGeometry args={[markerRadius * 0.45, 12, 12]} />
        <meshBasicMaterial color="#0E0E11" depthTest={false} depthWrite={false} />
      </mesh>
    </group>
  )

  return (
    <group>
      <lineSegments geometry={lineGeometry} renderOrder={29}>
        <lineBasicMaterial color="#ffd166" depthTest={false} depthWrite={false} transparent opacity={1} />
      </lineSegments>
      {endpoint(start)}
      {endpoint(end)}
      <Html position={mid} center zIndexRange={[20, 0]}>
        <div className="bg-bg/95 border border-[#ffd166]/60 text-text px-2.5 py-1 rounded-md text-xs font-bold whitespace-nowrap shadow-xl">
          {distance.toFixed(2)} мм
        </div>
      </Html>
    </group>
  )
}

function TestObject({ viewMode, clippingEnabled, clippingHeight, clippingAxis }) {
  const geometry = useLoader(STLLoader, '/test-model.stl')

  const clipPlane = useMemo(() => {
    const normal = new THREE.Vector3(0, -1, 0)
    if (clippingAxis === 'x') normal.set(-1, 0, 0)
    if (clippingAxis === 'z') normal.set(0, 0, -1)
    return new THREE.Plane(normal, clippingHeight)
  }, [clippingHeight, clippingAxis])

  const centered = useMemo(() => {
    const g = geometry.clone()
    g.computeBoundingBox()
    const bb = g.boundingBox
    g.translate(-(bb.min.x + bb.max.x) / 2, -(bb.min.y + bb.max.y) / 2, -(bb.min.z + bb.max.z) / 2)
    g.scale(0.5, 0.5, 0.5)
    g.computeVertexNormals()
    return g
  }, [geometry])

  const testRadius = useMemo(() => {
    centered.computeBoundingSphere()
    return centered.boundingSphere?.radius || 20
  }, [centered])

  useFitCamera(testRadius)

  const material = (() => {
    const clipProps = clippingEnabled ? { clippingPlanes: [clipPlane], clipShadows: true } : {}
    switch (viewMode) {
      case 'wireframe': return <meshBasicMaterial color="#C0C5CE" wireframe={true} {...clipProps} />
      case 'xray': return <meshStandardMaterial color="#C0C5CE" transparent={true} opacity={0.2} metalness={1} roughness={0.1} {...clipProps} />
      default: return <meshStandardMaterial color="#C0C5CE" metalness={1} roughness={0.2} envMapIntensity={1.5} {...clipProps} />
    }
  })()

  return (
    <group key={`test-${clippingEnabled}-${viewMode}-${clippingAxis}`}>
      <mesh geometry={centered}>{material}</mesh>
      {clippingEnabled && viewMode !== 'wireframe' && (
        <mesh geometry={centered}>
          <meshStandardMaterial color="#888888" side={THREE.BackSide} clippingPlanes={[clipPlane]} />
        </mesh>
      )}
      {clippingEnabled && (
        <mesh geometry={centered}>
          <meshBasicMaterial color="#1A1A1E" wireframe={true} clippingPlanes={[clipPlane]} />
        </mesh>
      )}
    </group>
  )
}

function ExportDrawingWrapper({ url }) {
  const geometry = useLoader(STLLoader, url)
  return <ExportDrawing geometry={geometry} />
}
