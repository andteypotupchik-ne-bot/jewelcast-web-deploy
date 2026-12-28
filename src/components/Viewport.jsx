import { memo, useRef, useState, useMemo, useEffect, useCallback } from 'react'
import { Canvas, useThree, useLoader, useFrame } from '@react-three/fiber'
import { OrbitControls, Center, Html, GizmoHelper, GizmoViewport } from '@react-three/drei'
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'
import * as THREE from 'three'
import { applyAutoSmoothNormals } from '../smoothing'
import { useStore } from '../store'
import { analyzeGeometry, calculateWeight } from '../utils'
import { analyzeMeshData, thicknessHeatColor } from '../dfm'
import ExportDrawing from './ExportDrawing'
import ViewportBoundary from './ViewportBoundary'

const smoothedCache = new Map()
const activeSmoothedCounts = new Map()
const SMOOTHED_CACHE_LIMIT = 8
const SYNC_SMOOTH_TRI_LIMIT = 4000

let gemEnvironmentTexture = null
const gemEnvironmentListeners = new Set()

function setGemEnvironmentTexture(texture) {
  gemEnvironmentTexture = texture
  for (const listener of gemEnvironmentListeners) listener(texture)
}

function useGemEnvironmentTexture() {
  const [texture, setTexture] = useState(gemEnvironmentTexture)
  useEffect(() => {
    const listener = (next) => setTexture(next)
    gemEnvironmentListeners.add(listener)
    setTexture(gemEnvironmentTexture)
    return () => {
      gemEnvironmentListeners.delete(listener)
    }
  }, [])
  return texture
}

function createGemEnvironmentScene() {
  const scene = new THREE.Scene()
  scene.background = new THREE.Color(0x050506)
  const materials = []
  const geometries = []
  const addPanel = (position, size, color, intensity = 1) => {
    const geometry = new THREE.BoxGeometry(size[0], size[1], 0.08)
    const hex = typeof color === 'string' ? color.replace('#', '') : color
    const material = new THREE.MeshBasicMaterial({
      color: new THREE.Color(`#${hex}`).multiplyScalar(intensity),
      toneMapped: false,
    })
    const mesh = new THREE.Mesh(geometry, material)
    mesh.position.set(position[0], position[1], position[2])
    mesh.lookAt(0, 0, 0)
    scene.add(mesh)
    geometries.push(geometry)
    materials.push(material)
  }
  const addPoint = (position, color, intensity = 1) => {
    const geometry = new THREE.SphereGeometry(0.28, 10, 8)
    const material = new THREE.MeshBasicMaterial({
      color: new THREE.Color(color).multiplyScalar(intensity),
      toneMapped: false,
    })
    const mesh = new THREE.Mesh(geometry, material)
    mesh.position.set(position[0], position[1], position[2])
    scene.add(mesh)
    geometries.push(geometry)
    materials.push(material)
  }

  // Контрастная «фотостудия»: тёмный фон и почти белые панели с лёгкими
  // тёплыми/холодными оттенками, чтобы грани бриллианта давали выразительные
  // блики и игру света без сильного голубого окрашивания камня.
  addPanel([5.6, 2.4, 2.6], [3.4, 5.4], '#ffffff', 4.4)
  addPanel([-5.4, 3.2, 3.4], [2.8, 4.2], '#f3f7fa', 4.0)
  addPanel([1.4, 4.8, -6.2], [3.0, 3.6], '#fff5e8', 3.6)
  addPanel([-5.8, -0.6, -3.4], [2.4, 4.6], '#f1edff', 3.0)
  addPanel([1.8, -3.8, 6.2], [4.2, 2.2], '#eef2f5', 3.2)
  addPanel([6.4, -2.2, -3.2], [2.2, 3.4], '#fff0f6', 2.6)
  addPanel([-3.2, 5.6, -1.8], [2.0, 2.6], '#ffffff', 3.6)
  addPanel([3.6, 5.9, 1.4], [1.6, 2.2], '#ffffff', 5.2)
  for (const [x, y, z, color, intensity] of [
    [5.8, 4.6, -0.6, '#ffffff', 7],
    [-4.8, 5.2, 2.2, '#f4f8fb', 6],
    [0.6, 6.4, 4.6, '#ffffff', 8],
    [-6.0, 3.8, -2.8, '#fff7ec', 6],
    [4.2, 3.8, -5.2, '#f7fbff', 7],
    [-2.4, 4.8, -5.8, '#fbf8ff', 5],
  ]) addPoint([x, y, z], color, intensity)
  return { scene, dispose: () => { geometries.forEach((g) => g.dispose()); materials.forEach((m) => m.dispose()) } }
}

function cacheSmoothed(key, geometry) {
  if (!key) return geometry
  const existing = smoothedCache.get(key)
  if (existing && existing !== geometry && !((activeSmoothedCounts.get(existing) || 0) > 0)) {
    existing.dispose?.()
  }
  smoothedCache.set(key, geometry)
  if (smoothedCache.size > SMOOTHED_CACHE_LIMIT) {
    // Вытесняем самые старые геометрии, которые сейчас не отрисованы, и сразу
    // освобождаем их GPU-буферы.
    for (const [cachedKey, cachedGeometry] of Array.from(smoothedCache.entries())) {
      if (smoothedCache.size <= SMOOTHED_CACHE_LIMIT) break
      if (cachedKey === key) continue
      if ((activeSmoothedCounts.get(cachedGeometry) || 0) > 0) continue
      smoothedCache.delete(cachedKey)
      cachedGeometry?.dispose?.()
    }
  }
  return geometry
}

function retainSmoothedGeometry(geometry) {
  if (!geometry) return
  activeSmoothedCounts.set(geometry, (activeSmoothedCounts.get(geometry) || 0) + 1)
}

function releaseSmoothedGeometry(geometry) {
  if (!geometry) return
  const remaining = (activeSmoothedCounts.get(geometry) || 0) - 1
  if (remaining > 0) {
    activeSmoothedCounts.set(geometry, remaining)
    return
  }
  activeSmoothedCounts.delete(geometry)
  for (const [key, cached] of smoothedCache) {
    if (cached === geometry) smoothedCache.delete(key)
  }
  geometry.dispose?.()
}

function centerGeometry(source) {
  const geometry = source.clone()
  geometry.computeBoundingBox()
  const bb = geometry.boundingBox
  if (bb) {
    geometry.translate(-(bb.min.x + bb.max.x) / 2, -(bb.min.y + bb.max.y) / 2, -(bb.min.z + bb.max.z) / 2)
  }
  return geometry
}

function finishSmoothed(geometry) {
  geometry.computeBoundingBox()
  geometry.computeBoundingSphere()
  return geometry
}

function smoothSync(source) {
  const centered = centerGeometry(source)
  let smoothed = centered
  try {
    smoothed = applyAutoSmoothNormals(centered)
    // toCreasedNormals для indexed-геометрии создаёт новый non-indexed буфер —
    // промежуточную центрированную копию нужно сразу освободить.
    if (smoothed !== centered) centered.dispose()
    return finishSmoothed(smoothed)
  } catch (error) {
    if (smoothed !== centered) smoothed?.dispose?.()
    centered.dispose?.()
    throw error
  }
}

function useCoarsePointer() {
  const [coarse, setCoarse] = useState(() => (
    typeof window !== 'undefined' && Boolean(window.matchMedia?.('(pointer: coarse)').matches)
  ))
  useEffect(() => {
    const query = window.matchMedia?.('(pointer: coarse)')
    if (!query) return undefined
    const update = () => setCoarse(query.matches)
    update()
    query.addEventListener?.('change', update)
    return () => query.removeEventListener?.('change', update)
  }, [])
  return coarse
}

function usePrefersReducedMotion() {
  const [reduced, setReduced] = useState(() => (
    typeof window !== 'undefined' && Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)
  ))
  useEffect(() => {
    const query = window.matchMedia?.('(prefers-reduced-motion: reduce)')
    if (!query) return undefined
    const update = () => setReduced(query.matches)
    update()
    query.addEventListener?.('change', update)
    return () => query.removeEventListener?.('change', update)
  }, [])
  return reduced
}

// Направления камеры для пресетов ракурсов. Для вида сверху направление
// слегка отклонено от оси Y, чтобы camera.up и lookAt не были параллельны.
const CAMERA_DIRECTIONS = {
  iso: [1, 0.72, 1],
  front: [0, 0, 1],
  side: [1, 0, 0],
  top: [0, 1, 0.0001],
}

// Единая математика секущей плоскости для модели и тестового объекта.
// THREE.Plane оставляет точки, где normal·p + constant >= 0.
// Обычный режим (ось Y): normal=(0,-1,0), constant=h → остаётся y <= h.
// Инверсия меняет знак нормали и свободного члена → остаётся y >= h.
function createClipPlane(axis, height, inverted) {
  const normal = new THREE.Vector3(0, -1, 0)
  if (axis === 'x') normal.set(-1, 0, 0)
  if (axis === 'z') normal.set(0, 0, -1)
  const sign = inverted ? -1 : 1
  normal.multiplyScalar(sign)
  return new THREE.Plane(normal, sign * (Number(height) || 0))
}

function hasGeometryData(geometry) {
  return Boolean(geometry?.attributes?.position && geometry.attributes.position.count >= 3)
}

// Загружаем динамические blob URL вручную: useLoader кэширует результат по URL
// навсегда, из-за чего каждая новая модель оставляла бы геометрию и буферы в памяти.
function useSTLGeometry(url) {
  const [entry, setEntry] = useState({ url: null, geometry: null, loading: false, error: '' })
  const [retryKey, setRetryKey] = useState(0)
  useEffect(() => {
    if (!url) {
      setEntry({ url: null, geometry: null, loading: false, error: '' })
      return undefined
    }
    let cancelled = false
    let geometry = null
    const controller = new AbortController()
    setEntry({ url, geometry: null, loading: true, error: '' })
    const load = async () => {
      try {
        const response = await fetch(url, { signal: controller.signal })
        if (!response.ok) {
          let message = `Не удалось загрузить STL (${response.status})`
          try {
            const data = await response.json()
            if (data?.message) message = data.message
          } catch {
            // ответ не JSON — оставляем общий текст
          }
          throw new Error(message)
        }
        const buffer = await response.arrayBuffer()
        if (cancelled) return
        const parsed = new STLLoader().parse(buffer)
        if (!hasGeometryData(parsed)) {
          parsed?.dispose?.()
          throw new Error('В STL нет геометрии')
        }
        geometry = parsed
        setEntry({ url, geometry, loading: false, error: '' })
      } catch (err) {
        if (cancelled || err?.name === 'AbortError') return
        setEntry({ url, geometry: null, loading: false, error: err?.message || 'Не удалось загрузить STL' })
      }
    }
    load()
    return () => {
      cancelled = true
      controller.abort()
      if (geometry) {
        geometry.dispose?.()
        geometry = null
      }
    }
  }, [url, retryKey])
  const retry = useCallback(() => setRetryKey((value) => value + 1), [])
  const current = entry.url === url
    ? entry
    : { url, geometry: null, loading: Boolean(url), error: '' }
  return { geometry: current.geometry, loading: current.loading, error: current.error, retry }
}

function useSmoothedGeometry(source, cacheKey) {
  const [state, setState] = useState(() => {
    if (!source || !cacheKey || !smoothedCache.has(cacheKey)) return { key: null, geometry: null }
    return { key: cacheKey, geometry: smoothedCache.get(cacheKey) }
  })

  useEffect(() => {
    if (!hasGeometryData(source)) {
      setState({ key: cacheKey, geometry: null })
      return undefined
    }
    if (cacheKey && smoothedCache.has(cacheKey)) {
      setState({ key: cacheKey, geometry: smoothedCache.get(cacheKey) })
      return undefined
    }

    const triCount = Math.floor(source.attributes.position.count / 3)
    if (triCount <= SYNC_SMOOTH_TRI_LIMIT || typeof Worker === 'undefined') {
      const smoothed = smoothSync(source)
      cacheSmoothed(cacheKey, smoothed)
      setState({ key: cacheKey, geometry: smoothed })
      return undefined
    }

    // Большие модели: сразу показываем центрированную геометрию, а сглаживание
    // считаем в Web Worker, чтобы не блокировать главный поток на телефоне.
    const raw = centerGeometry(source)
    if (!raw.attributes.normal) raw.computeVertexNormals()
    raw.computeBoundingBox()
    raw.computeBoundingSphere()
    setState({ key: cacheKey, geometry: raw })

    let cancelled = false
    let worker
    try {
      worker = new Worker(new URL('../workers/smoothWorker.js', import.meta.url), { type: 'module' })
    } catch {
      raw.dispose?.()
      const smoothed = smoothSync(source)
      cacheSmoothed(cacheKey, smoothed)
      setState({ key: cacheKey, geometry: smoothed })
      return undefined
    }

    const fallback = () => {
      if (cancelled) return
      const smoothed = smoothSync(source)
      cacheSmoothed(cacheKey, smoothed)
      setState({ key: cacheKey, geometry: smoothed })
    }

    worker.onmessage = (event) => {
      const data = event.data || {}
      worker.terminate()
      if (cancelled) return
      if (!data.ok) {
        fallback()
        return
      }
      const smoothed = raw.clone()
      smoothed.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(data.normals), 3))
      finishSmoothed(smoothed)
      cacheSmoothed(cacheKey, smoothed)
      setState({ key: cacheKey, geometry: smoothed })
    }
    worker.onerror = () => {
      worker.terminate()
      if (!cancelled) fallback()
    }

    const positions = raw.attributes.position.array.slice()
    const normals = raw.attributes.normal.array.slice()
    try {
      worker.postMessage({ positions, normals }, [positions.buffer, normals.buffer])
    } catch {
      worker.terminate()
      raw.dispose?.()
      const smoothed = smoothSync(source)
      cacheSmoothed(cacheKey, smoothed)
      setState({ key: cacheKey, geometry: smoothed })
      return undefined
    }

    return () => {
      cancelled = true
      worker.terminate()
    }
  }, [source, cacheKey])

  useEffect(() => {
    const geometry = state.geometry
    if (!geometry) return undefined
    retainSmoothedGeometry(geometry)
    return () => releaseSmoothedGeometry(geometry)
  }, [state.geometry])

  return state.key === cacheKey ? state.geometry : null
}

function StudioEnvironment() {
  const { gl, scene, invalidate } = useThree()
  useEffect(() => {
    const pmrem = new THREE.PMREMGenerator(gl)
    const envScene = new RoomEnvironment()
    const renderTarget = pmrem.fromScene(envScene, 0.04)
    scene.environment = renderTarget.texture
    const gemEnvironment = createGemEnvironmentScene()
    const gemRenderTarget = pmrem.fromScene(gemEnvironment.scene, 0.015)
    setGemEnvironmentTexture(gemRenderTarget.texture)
    invalidate()
    return () => {
      scene.environment = null
      setGemEnvironmentTexture(null)
      renderTarget.dispose()
      gemRenderTarget.dispose()
      gemEnvironment.dispose()
      pmrem.dispose()
      envScene.traverse((object) => {
        object.geometry?.dispose?.()
        if (Array.isArray(object.material)) object.material.forEach((material) => material.dispose?.())
        else object.material?.dispose?.()
      })
      invalidate()
    }
  }, [gl, scene, invalidate])
  return null
}

const DIAMOND_DENSITY = 3.52
const CARATS_PER_GRAM = 5

function WeightBadge() {
  const modelStats = useStore((s) => s.modelStats)
  const activeMaterialId = useStore((s) => s.activeMaterialId)
  const materials = useStore((s) => s.materials)
  const stonesVolume = useStore((s) => s.stonesVolume)
  const material = materials.find((item) => item.id === activeMaterialId) || materials[0]
  const metalWeight = modelStats ? calculateWeight(Number(modelStats.volume) || 0, Number(material?.density) || 10.4) : null
  const stonesCarats = Number.isFinite(stonesVolume) && stonesVolume > 0
    ? calculateWeight(stonesVolume, DIAMOND_DENSITY) * CARATS_PER_GRAM
    : null
  const badgeLabel = `Вес металла: ${metalWeight != null ? `${metalWeight.toFixed(2)} г` : 'нет данных'}. Вставки: ${stonesCarats != null ? `≈ ${stonesCarats.toFixed(2)} ct` : 'нет данных'}. Вес металла — по выбранному сплаву, вставки — оценка по объёму STL камней (плотность алмаза 3,52 г/см³, 1 г = 5 ct), не входят в вес металла и техкарту.`

  return (
    <div
      role="group"
      aria-label={badgeLabel}
      className="brand-glass pointer-events-none absolute z-10 rounded-xl border border-border bg-panel/95 px-2.5 py-1.5 shadow-xl"
      style={{
        top: 'max(4px, env(safe-area-inset-top, 0px))',
        right: 'max(8px, env(safe-area-inset-right, 0px))',
      }}
      title="Вес металла по выбранному сплаву. Вставки — оценка по объёму STL камней при плотности алмаза 3,52 г/см³, пересчёт в караты (1 г = 5 ct)."
    >
      <div className="flex items-center justify-between gap-3 leading-tight">
        <span className="text-[10px] uppercase tracking-wider text-muted">Металл</span>
        <span className="text-xs font-semibold text-white tabular-nums whitespace-nowrap">
          {metalWeight != null ? `${metalWeight.toFixed(2)} г` : '—'}
        </span>
      </div>
      <div className="mt-0.5 flex items-center justify-between gap-3 leading-tight">
        <span className="text-[10px] uppercase tracking-wider text-muted">Вставки</span>
        <span className="text-xs font-medium text-silver tabular-nums whitespace-nowrap">
          {stonesCarats != null ? `≈ ${stonesCarats.toFixed(2)} ct` : '—'}
        </span>
      </div>
    </div>
  )
}

function RenderSettings({ coarse }) {
  const gl = useThree((s) => s.gl)
  useEffect(() => {
    // Преломление камней (transmission) рендерит сцену в отдельную текстуру каждый кадр;
    // на телефоне снижаем её разрешение, чтобы вращение и правки не лагали.
    const previous = gl.transmissionResolutionScale
    gl.transmissionResolutionScale = coarse ? 0.5 : 0.75
    return () => {
      gl.transmissionResolutionScale = previous
    }
  }, [gl, coarse])
  return null
}

function AutoRotateController() {
  const controls = useThree((s) => s.controls)
  const invalidate = useThree((s) => s.invalidate)
  const autoRotate = useStore((s) => s.autoRotate)
  const setAutoRotate = useStore((s) => s.setAutoRotate)
  const reducedMotion = usePrefersReducedMotion()

  useEffect(() => {
    if (!autoRotate || !controls) return undefined
    if (reducedMotion) {
      setAutoRotate(false)
      return undefined
    }
    controls.autoRotate = true
    controls.autoRotateSpeed = 1.2
    invalidate()
    const stopTimer = window.setTimeout(() => setAutoRotate(false), 30_000)
    const stop = () => setAutoRotate(false)
    controls.addEventListener?.('start', stop)
    return () => {
      window.clearTimeout(stopTimer)
      controls.removeEventListener?.('start', stop)
      controls.autoRotate = false
      invalidate()
    }
  }, [autoRotate, controls, reducedMotion, setAutoRotate, invalidate])

  // При frameloop="demand" кадры не идут сами по себе: пока автоповорот включён,
  // запрашиваем следующий кадр на каждом кадре, чтобы OrbitControls вращал модель.
  useFrame(() => {
    if (!autoRotate || !controls?.autoRotate) return
    invalidate()
  })
  return null
}

function WebGLContextHandler({ onLost, onRestored }) {
  const gl = useThree((s) => s.gl)
  const invalidate = useThree((s) => s.invalidate)

  useEffect(() => {
    const canvas = gl.domElement
    if (!canvas?.addEventListener) return undefined
    const handleLost = (event) => {
      // preventDefault разрешает браузеру восстановить контекст.
      event.preventDefault()
      onLost?.()
    }
    const handleRestored = () => {
      onRestored?.()
      invalidate()
    }
    canvas.addEventListener('webglcontextlost', handleLost, false)
    canvas.addEventListener('webglcontextrestored', handleRestored, false)
    return () => {
      canvas.removeEventListener('webglcontextlost', handleLost, false)
      canvas.removeEventListener('webglcontextrestored', handleRestored, false)
    }
  }, [gl, onLost, onRestored, invalidate])

  return null
}

// Результат расчёта толщины стенок кэшируется по uuid геометрии: переключение
// тепловой карты туда-обратно не запускает пересчёт заново.
const dfmHeatmapCache = new Map()
const DFM_HEATMAP_CACHE_LIMIT = 4

function cacheDfmHeatmap(key, thickness) {
  if (!key) return thickness
  dfmHeatmapCache.delete(key)
  dfmHeatmapCache.set(key, thickness)
  while (dfmHeatmapCache.size > DFM_HEATMAP_CACHE_LIMIT) {
    const oldest = dfmHeatmapCache.keys().next().value
    dfmHeatmapCache.delete(oldest)
  }
  return thickness
}

function useDfmHeatmap(enabled, geometry) {
  const key = enabled && geometry ? geometry.uuid : null
  const [state, setState] = useState(() => {
    if (!key) return { key: null, status: 'idle', thickness: null, minWallThickness: null, thinAreaPercent: 0, error: '' }
    const cached = dfmHeatmapCache.get(key)
    if (cached) return { key, status: 'ready', thickness: cached, minWallThickness: cached.minWallThickness, thinAreaPercent: cached.thinAreaPercent, error: '' }
    return { key, status: 'loading', thickness: null, minWallThickness: null, thinAreaPercent: 0, error: '' }
  })

  useEffect(() => {
    if (!key || !geometry?.attributes?.position) {
      setState({ key: null, status: 'idle', thickness: null, minWallThickness: null, thinAreaPercent: 0, error: '' })
      return undefined
    }
    const cached = dfmHeatmapCache.get(key)
    if (cached) {
      setState({
        key,
        status: 'ready',
        thickness: cached,
        minWallThickness: cached.minWallThickness,
        thinAreaPercent: cached.thinAreaPercent,
        error: '',
      })
      return undefined
    }
    setState({ key, status: 'loading', thickness: null, minWallThickness: null, thinAreaPercent: 0, error: '' })
    const source = geometry.attributes.position.array
    let cancelled = false
    let worker = null
    const finish = (next) => {
      if (cancelled) return
      if (next.thickness) {
        next.thickness.minWallThickness = next.minWallThickness
        next.thickness.thinAreaPercent = next.thinAreaPercent
        cacheDfmHeatmap(key, next.thickness)
      }
      setState({ key, ...next })
    }
    const fallback = () => {
      try {
        const result = analyzeMeshData(source, {
          selfIntersections: false,
          wallThickness: true,
          includeThicknessField: true,
        })
        finish({
          status: 'ready',
          thickness: result.thicknessField,
          minWallThickness: result.minWallThickness,
          thinAreaPercent: result.thinAreaPercent,
          error: '',
        })
      } catch (error) {
        finish({
          status: 'error',
          thickness: null,
          minWallThickness: null,
          thinAreaPercent: 0,
          error: error?.message || 'Не удалось рассчитать толщину стенок',
        })
      }
    }
    try {
      worker = new Worker(new URL('../workers/dfmWorker.js', import.meta.url), { type: 'module' })
    } catch {
      fallback()
      return undefined
    }
    worker.onmessage = (event) => {
      const data = event.data || {}
      worker?.terminate()
      worker = null
      if (cancelled) return
      if (!data.ok || !data.thickness) {
        fallback()
        return
      }
      finish({
        status: 'ready',
        thickness: new Float32Array(data.thickness),
        minWallThickness: Number.isFinite(Number(data.minWallThickness)) ? Number(data.minWallThickness) : null,
        thinAreaPercent: Number(data.thinAreaPercent) || 0,
        error: '',
      })
    }
    worker.onerror = () => {
      worker?.terminate()
      worker = null
      if (!cancelled) fallback()
    }
    try {
      const copy = new Float32Array(source)
      worker.postMessage({ buffer: copy.buffer }, [copy.buffer])
    } catch {
      worker?.terminate()
      worker = null
      fallback()
    }
    return () => {
      cancelled = true
      worker?.terminate()
    }
  }, [key, geometry])

  if (state.key === key) return state
  return { key, status: key ? 'loading' : 'idle', thickness: null, minWallThickness: null, thinAreaPercent: 0, error: '' }
}

function DfmLegend({ state }) {
  if (state.status === 'loading') {
    return (
      <div className="brand-glass flex items-center gap-2 rounded-xl border border-border bg-panel/95 px-3 py-2 text-[11px] text-silver shadow-xl" role="status">
        <span className="inline-block w-3.5 h-3.5 rounded-full border-2 border-silver/30 border-t-silver animate-spin" aria-hidden="true" />
        Считаем толщину стенок…
      </div>
    )
  }
  if (state.status === 'error') {
    return (
      <div className="brand-glass max-w-[220px] rounded-xl border border-danger/40 bg-panel/95 px-3 py-2 text-[11px] text-danger shadow-xl" role="alert">
        {state.error || 'Не удалось рассчитать толщину стенок'}
      </div>
    )
  }
  if (state.status !== 'ready') return null
  const min = Number.isFinite(Number(state.minWallThickness)) ? Number(state.minWallThickness) : null
  const thin = Number(state.thinAreaPercent) || 0
  return (
    <div
      className="brand-glass rounded-xl border border-border bg-panel/95 px-2.5 py-2 shadow-xl"
      role="group"
      aria-label={`Тепловая карта толщины стенок. Минимальная толщина: ${min != null ? `${min.toFixed(2)} мм` : 'нет данных'}. Тонкие стенки менее 0,5 мм: ${thin.toFixed(1)}% площади.`}
    >
      <div className="text-[10px] uppercase tracking-wider text-muted">Толщина стенок</div>
      <div
        className="mt-1 h-2 w-36 rounded-full"
        style={{ background: 'linear-gradient(90deg, #ef4444 0%, #ff7800 27%, #facc15 40%, #22c55e 67%, #3b82f6 100%)' }}
        aria-hidden="true"
      />
      <div className="mt-0.5 flex w-36 justify-between text-[9px] text-muted tabular-nums" aria-hidden="true">
        <span>0</span>
        <span>0,4</span>
        <span>0,6</span>
        <span>1,5 мм</span>
      </div>
      <div className="mt-1 text-[10px] text-silver leading-snug">
        Мин: <span className="font-semibold tabular-nums">{min != null ? `${min.toFixed(2)} мм` : '—'}</span>
        <span className="text-muted"> · </span>
        <span className={thin > 0 ? 'text-amber-200' : 'text-muted'}>
          {'<'}0,5 мм: {thin.toFixed(1)}%
        </span>
      </div>
    </div>
  )
}

function Viewport({
  annotations = [],
  onAnnotationClick = null,
  onSelectAnnotation = null,
  selectedAnnotationId = null,
  tourId = null,
  fallbackTestObject = true,
  onUserInteract = null,
  onError = null,
  onExportError = null,
}) {
  const modelUrl = useStore((s) => s.modelUrl)
  const compareModelUrl = useStore((s) => s.compareModelUrl)
  const compareInfo = useStore((s) => s.compareInfo)
  const compareMix = useStore((s) => s.compareMix)
  const setCompareMix = useStore((s) => s.setCompareMix)
  const clearCompare = useStore((s) => s.clearCompare)
  const modelMeshCheck = useStore((s) => s.modelMeshCheck)
  const stonesUrl = useStore((s) => s.stonesUrl)
  const viewMode = useStore((s) => s.viewMode)
  const activeTool = useStore((s) => s.activeTool)
  const measurements = useStore((s) => s.measurements)
  const clippingEnabled = useStore((s) => s.clippingEnabled)
  const clippingHeight = useStore((s) => s.clippingHeight)
  const clippingAxis = useStore((s) => s.clippingAxis)
  const clippingInverted = useStore((s) => s.clippingInverted)
  const resetCamera = useStore((s) => s.resetCamera)
  const modelStats = useStore((s) => s.modelStats)
  const activeMaterialId = useStore((s) => s.activeMaterialId)
  const materials = useStore((s) => s.materials)
  const dfmHeatmap = useStore((s) => s.dfmHeatmap)
  const modelGeometryState = useSTLGeometry(modelUrl)
  const compareGeometryState = useSTLGeometry(compareModelUrl)
  const compareDiff = useMemo(() => {
    if (!compareInfo || !compareModelUrl) return null
    const curVol = Number(modelStats?.volume) || 0
    const oldVol = Number(compareInfo?.stats?.volume) || 0
    const mat = materials.find((m) => m.id === activeMaterialId) || materials[0]
    const density = Number(mat?.density) || 10.4
    const curW = (curVol / 1000) * density
    const oldW = (oldVol / 1000) * density
    const curWall = Number(modelMeshCheck?.minWallThickness)
    const oldWall = Number(compareInfo?.meshCheck?.minWallThickness)
    return {
      label: compareInfo.label || 'Прошлая версия',
      volDelta: curVol > 0 && oldVol > 0 ? curVol - oldVol : null,
      weightDelta: curVol > 0 && oldVol > 0 ? curW - oldW : null,
      oldWall: Number.isFinite(oldWall) && oldWall > 0 ? oldWall : null,
      curWall: Number.isFinite(curWall) && curWall > 0 ? curWall : null,
    }
  }, [compareInfo, compareModelUrl, modelStats, modelMeshCheck, materials, activeMaterialId])
  const stonesGeometryState = useSTLGeometry(stonesUrl)
  const modelGeometry = modelGeometryState.geometry
  const stonesGeometry = stonesGeometryState.geometry
  const dfmState = useDfmHeatmap(dfmHeatmap && Boolean(modelUrl), modelGeometry)
  const coarse = useCoarsePointer()
  const polygonCount = Number(modelStats?.polygons) || 0
  const heavyModel = polygonCount > 60_000 || (Boolean(stonesUrl) && polygonCount > 30_000)
  const maxDpr = heavyModel ? (coarse ? 1.25 : 1.5) : 2

  const [contextLost, setContextLost] = useState(false)
  const [canvasEpoch, setCanvasEpoch] = useState(0)
  const handleContextLost = useCallback(() => setContextLost(true), [])
  const handleContextRestored = useCallback(() => setContextLost(false), [])
  const restartCanvas = useCallback(() => {
    setContextLost(false)
    setCanvasEpoch((value) => value + 1)
  }, [])
  const exportErrorHandler = onExportError || onError

  const handleDoubleClick = (event) => {
    if (activeTool !== 'select') return
    const target = event.target
    if (target && typeof target.closest === 'function' && target.closest('button, a, input, textarea, select, [role="dialog"], [role="menu"]')) return
    resetCamera()
  }

  return (
    <div
      data-tour={tourId || undefined}
      role="region"
      aria-label="3D-просмотр модели"
      className="flex-1 bg-bg relative min-h-0"
      onPointerDown={onUserInteract || undefined}
      onDoubleClick={handleDoubleClick}
    >
      <p className="sr-only">
        Интерактивная 3D-модель изделия. Вращайте её мышью или одним пальцем, приближайте колесом или
        щипком. Двойной клик по области просмотра сбрасывает камеру. Горячие клавиши: R — сбросить
        камеру, M — линейка, C — правка, S — сечение, V — сменить режим, 1–3 — solid, сетка, x-ray,
        F — полноэкранный режим.
      </p>
      {modelStats && <WeightBadge />}
      {modelUrl && dfmHeatmap && viewMode === 'solid' && (
        <div
          className="pointer-events-none absolute left-2 z-10 max-w-[calc(100%-16px)]"
          style={{ bottom: 'calc(92px + env(safe-area-inset-bottom, 0px))' }}
        >
          <DfmLegend state={dfmState} />
        </div>
      )}

      {compareModelUrl && (
        <div className="absolute left-1/2 -translate-x-1/2 z-20 w-[min(92vw,420px)] rounded-xl border border-border bg-panel/95 backdrop-blur-md px-3.5 py-2.5 shadow-xl" style={{ bottom: 'calc(96px + env(safe-area-inset-bottom, 0px))' }}>
          <div className="flex items-center justify-between gap-2 text-[11px] text-muted mb-1">
            <span className="text-amber-300 font-medium truncate">Было{compareDiff?.label ? ` (${compareDiff.label})` : ''}</span>
            <span className="text-sky-300 font-medium shrink-0">Стало</span>
            <button
              type="button"
              onClick={() => clearCompare?.()}
              className="px-2 py-0.5 rounded border border-border text-[10px] text-muted hover:text-white hover:border-silver/40 transition shrink-0"
            >
              Скрыть
            </button>
          </div>
          <input
            type="range"
            min="0"
            max="100"
            value={Number(compareMix) || 50}
            onChange={(event) => setCompareMix?.(Number(event.target.value))}
            aria-label="Смешение Было / Стало"
            className="w-full h-9 accent-sky-400 cursor-pointer"
          />
          {compareDiff && (compareDiff.weightDelta != null || (compareDiff.oldWall != null && compareDiff.curWall != null)) && (
            <div className="mt-1 flex items-center justify-center gap-3 flex-wrap text-[11px] text-muted">
              {compareDiff.weightDelta != null && (
                <span>Вес: <strong className="text-silver">{compareDiff.weightDelta >= 0 ? '+' : ''}{compareDiff.weightDelta.toFixed(2)} г</strong></span>
              )}
              {compareDiff.volDelta != null && (
                <span>Объём: <strong className="text-silver">{compareDiff.volDelta >= 0 ? '+' : ''}{compareDiff.volDelta.toFixed(1)} мм³</strong></span>
              )}
              {compareDiff.oldWall != null && compareDiff.curWall != null && (
                <span>Мин. стенка: <strong className="text-silver">{compareDiff.oldWall.toFixed(2)} → {compareDiff.curWall.toFixed(2)} мм</strong></span>
              )}
            </div>
          )}
        </div>
      )}
      <ViewportBoundary onRetry={restartCanvas}>
        <Canvas
          key={canvasEpoch}
          camera={{ position: [50, 40, 50], fov: 45 }}
          // Сглаживание краёв (MSAA) включено и на телефоне: без него на металле и тонких
          // элементах видны «лесенки». Рендер demand, поэтому цена MSAA платится только при движении.
          // На тяжёлых моделях (и с камнями) ограничиваем DPR, чтобы не просаживать кадры.
          dpr={[1, maxDpr]}
          frameloop="demand"
          gl={{
            localClippingEnabled: true,
            preserveDrawingBuffer: false,
            antialias: true,
            powerPreference: 'high-performance',
            toneMapping: THREE.ACESFilmicToneMapping,
            toneMappingExposure: 1.05,
          }}
          className={activeTool === 'comment' || activeTool === 'measure' ? 'cursor-crosshair' : ''}
        >
          <WebGLContextHandler onLost={handleContextLost} onRestored={handleContextRestored} />
          <ambientLight intensity={0.45} />
          <directionalLight position={[10, 10, 10]} intensity={2} />
          <directionalLight position={[-10, -10, -5]} intensity={1} />
          <directionalLight position={[0, 18, 0]} intensity={0.55} />
          <StudioEnvironment />
          <RenderSettings coarse={coarse} />

          <Center>
            {modelUrl ? (
              modelGeometry && !compareModelUrl ? (
                <ModelViewer
                  geometry={modelGeometry}
                  stonesGeometry={stonesGeometry}
                  viewMode={viewMode}
                  activeTool={activeTool}
                  clippingEnabled={clippingEnabled}
                  clippingHeight={clippingHeight}
                  clippingAxis={clippingAxis}
                  clippingInverted={clippingInverted}
                  annotations={annotations}
                  onAnnotationClick={onAnnotationClick}
                  onSelectAnnotation={onSelectAnnotation}
                  selectedAnnotationId={selectedAnnotationId}
                  coarse={coarse}
                  dfmHeatmap={dfmHeatmap}
                  dfmThickness={dfmState.status === 'ready' ? dfmState.thickness : null}
                />
              ) : null
            ) : null}
            {compareModelUrl && compareGeometryState.geometry ? (
              <mesh geometry={compareGeometryState.geometry}>
                <meshStandardMaterial color="#f59e0b" transparent opacity={Math.max(0.12, (100 - (Number(compareMix) || 50)) / 100)} depthWrite={false} />
              </mesh>
            ) : null}
            {compareModelUrl && modelGeometry ? (
              <mesh geometry={modelGeometry}>
                <meshStandardMaterial color="#38bdf8" transparent opacity={Math.max(0.12, (Number(compareMix) || 50) / 100)} depthWrite={false} />
              </mesh>
            ) : null}
            {!modelUrl && fallbackTestObject ? (
              <TestObject
                viewMode={viewMode}
                clippingEnabled={clippingEnabled}
                clippingHeight={clippingHeight}
                clippingAxis={clippingAxis}
                clippingInverted={clippingInverted}
                coarse={coarse}
              />
            ) : null}
          </Center>
          {modelUrl && modelGeometry && <ExportDrawingWrapper geometry={modelGeometry} onError={exportErrorHandler} />}
          {measurements.map((m, i) => (
            <MeasurementLine key={i} start={m.start} end={m.end} />
          ))}

          <OrbitControls makeDefault />
          <AutoRotateController />
          <gridHelper args={[200, 40, '#2A2A33', '#1C1C22']} position={[0, -20, 0]} />

          <GizmoHelper alignment="top-right" margin={[80, 118]}>
            <GizmoViewport axisColors={['#C0C5CE', '#C0C5CE', '#C0C5CE']} labelColor="#0E0E11" axisHeadScale={0.8} />
          </GizmoHelper>
        </Canvas>
      </ViewportBoundary>

      {modelUrl && modelGeometryState.loading && (
        <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center px-4" role="status">
          <div className="brand-glass flex items-center gap-2.5 rounded-2xl border border-border bg-panel/95 px-4 py-3 text-xs text-silver shadow-xl">
            <span className="inline-block w-4 h-4 rounded-full border-2 border-silver/30 border-t-silver animate-spin" aria-hidden="true" />
            Загружаем 3D-геометрию…
          </div>
        </div>
      )}

      {modelUrl && modelGeometryState.error && (
        <div className="absolute inset-0 z-10 flex items-center justify-center px-4">
          <div role="alert" className="brand-glass max-w-sm rounded-2xl border border-danger/40 bg-panel/95 px-4 py-3.5 text-center text-xs text-silver shadow-xl">
            <div className="font-semibold text-danger">Не удалось загрузить модель</div>
            <div className="mt-1 text-muted leading-relaxed break-words">{modelGeometryState.error}</div>
            <button
              type="button"
              onClick={modelGeometryState.retry}
              className="mt-3 min-h-11 h-11 px-4 rounded-xl bg-silver text-bg text-sm font-semibold hover:opacity-90 transition"
            >
              Повторить
            </button>
          </div>
        </div>
      )}

      {!modelGeometryState.error && stonesUrl && stonesGeometryState.error && (
        <div className="absolute inset-x-0 bottom-20 z-10 flex justify-center px-4 pointer-events-none">
          <div role="alert" className="brand-glass pointer-events-auto flex max-w-[min(92vw,420px)] items-center gap-2 rounded-xl border border-amber-400/35 bg-panel/95 px-3 py-1.5 text-[11px] text-amber-100 shadow-xl">
            <span className="flex-1 leading-relaxed">Камни не загружены: {stonesGeometryState.error}</span>
            <button
              type="button"
              onClick={stonesGeometryState.retry}
              className="min-h-11 h-11 px-3 desktop:min-h-9 desktop:h-9 desktop:px-2.5 rounded-lg border border-border text-silver hover:border-silver/50 transition shrink-0"
            >
              Повторить
            </button>
          </div>
        </div>
      )}

      {contextLost && (
        <div role="alert" className="absolute inset-0 z-20 flex items-center justify-center bg-bg/95 px-4">
          <div className="max-w-sm text-center">
            <div className="text-sm font-semibold text-white">3D-просмотр приостановлен</div>
            <p className="mt-2 text-xs text-muted leading-relaxed">
              Браузер сбросил WebGL-контекст. Пробуем восстановить отображение.
            </p>
            <button
              type="button"
              onClick={restartCanvas}
              className="mt-4 min-h-11 h-11 px-4 rounded-xl bg-silver text-bg text-sm font-semibold hover:opacity-90 transition"
            >
              Перезапустить 3D
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

export default memo(Viewport)

function useFitCamera(radius) {
  const { camera, controls, size } = useThree()
  const invalidate = useThree((s) => s.invalidate)
  const resetTrigger = useStore((s) => s.cameraResetTrigger)
  const viewTrigger = useStore((s) => s.cameraViewTrigger)
  const cameraView = useStore((s) => s.cameraView)
  const lastViewTriggerRef = useRef(0)
  // Размер храним в ref: при ресайзе окна или открытии экранной клавиатуры
  // камера не должна сбрасывать выбранный пользователем ракурс.
  const sizeRef = useRef(size)
  sizeRef.current = size
  const aspectRef = useRef(null)

  const computeAspect = useCallback(() => {
    const currentSize = sizeRef.current
    const width = Number(currentSize?.width) || 0
    const height = Number(currentSize?.height) || 0
    if (width > 0 && height > 0) return width / height
    return camera.aspect || 1
  }, [camera])

  const computeFitDistance = useCallback((aspect) => {
    const safeRadius = Math.max(radius || 10, 0.5)
    const verticalFov = (camera.fov * Math.PI) / 180
    const horizontalFov = 2 * Math.atan(Math.tan(verticalFov / 2) * aspect)
    const limitingFov = Math.max(0.0001, Math.min(verticalFov, horizontalFov))
    return { safeRadius, distance: (safeRadius / Math.sin(limitingFov / 2)) * 1.08 }
  }, [camera, radius])

  const resetDamping = useCallback(() => {
    if (!controls?.enableDamping) return
    controls.enableDamping = false
    controls.update()
    controls.enableDamping = true
  }, [controls])

  const fit = useCallback(({ preserveView = false, minDistanceOnly = false } = {}) => {
    if (!controls) return
    const aspect = computeAspect()
    aspectRef.current = aspect
    // Сбрасываем остаточную инерцию damping и накопленный zoom, иначе после
    // жеста кнопка «Сброс» возвращает камеру не точно к исходному виду.
    resetDamping()
    const { safeRadius, distance } = computeFitDistance(aspect)
    const defaultDirection = new THREE.Vector3(1, 0.72, 1).normalize()
    if (preserveView) {
      // При смене пропорций/ориентации пересчитываем дистанцию под limitingFov,
      // сохраняя выбранное пользователем направление и цель камеры.
      const current = camera.position.clone().sub(controls.target)
      const currentDistance = current.length()
      const validCurrent = currentDistance > 1e-10
        && Number.isFinite(current.x) && Number.isFinite(current.y) && Number.isFinite(current.z)
      const direction = validCurrent ? current.multiplyScalar(1 / currentDistance) : defaultDirection
      // Обычный resize не должен сбрасывать приближение пользователя: отодвигаем
      // камеру только если новая пропорция требует большей дистанции, чтобы модель
      // не обрезалась (например, при повороте landscape → portrait).
      const nextDistance = minDistanceOnly && validCurrent
        ? Math.max(currentDistance, distance)
        : distance
      camera.position.copy(controls.target).addScaledVector(direction, nextDistance)
      if (Number.isFinite(controls.maxDistance) && controls.maxDistance < nextDistance * 1.05) {
        controls.maxDistance = nextDistance * 1.05
      }
    } else {
      controls.target.set(0, 0, 0)
      camera.position.copy(defaultDirection).multiplyScalar(distance)
    }
    camera.up.set(0, 1, 0)
    if (camera.isPerspectiveCamera) camera.aspect = aspect
    camera.near = Math.max(0.01, safeRadius / 200)
    camera.far = Math.max(2000, safeRadius * 200)
    camera.updateProjectionMatrix()
    controls.update()
    invalidate()
  }, [camera, controls, invalidate, computeAspect, computeFitDistance, resetDamping])

  const applyPreset = useCallback((view) => {
    if (!controls) return
    const aspect = computeAspect()
    aspectRef.current = aspect
    resetDamping()
    const { safeRadius, distance } = computeFitDistance(aspect)
    const [x, y, z] = CAMERA_DIRECTIONS[view] || CAMERA_DIRECTIONS.iso
    const direction = new THREE.Vector3(x, y, z).normalize()
    controls.target.set(0, 0, 0)
    camera.position.copy(direction).multiplyScalar(distance)
    camera.up.set(0, 1, 0)
    if (camera.isPerspectiveCamera) camera.aspect = aspect
    camera.near = Math.max(0.01, safeRadius / 200)
    camera.far = Math.max(2000, safeRadius * 200)
    camera.updateProjectionMatrix()
    if (Number.isFinite(controls.maxDistance) && controls.maxDistance < distance * 1.05) {
      controls.maxDistance = distance * 1.05
    }
    controls.update()
    invalidate()
  }, [camera, controls, invalidate, computeAspect, computeFitDistance, resetDamping])

  useEffect(() => {
    fit({ preserveView: false })
  }, [fit])

  useEffect(() => {
    if (resetTrigger > 0) {
      useStore.getState().setAutoRotate(false)
      fit({ preserveView: false })
    }
  }, [resetTrigger, fit])

  useEffect(() => {
    if (!controls) return
    if (viewTrigger <= 0 || viewTrigger === lastViewTriggerRef.current) return
    lastViewTriggerRef.current = viewTrigger
    useStore.getState().setAutoRotate(false)
    applyPreset(cameraView)
  }, [controls, viewTrigger, cameraView, applyPreset])

  useEffect(() => {
    if (!controls) return
    const aspect = computeAspect()
    if (aspectRef.current == null) {
      aspectRef.current = aspect
      return
    }
    // Экранная клавиатура может изменить высоту без смены соотношения сторон —
    // тогда не сбрасываем ракурс пользователя.
    if (Math.abs(aspectRef.current - aspect) < 0.001) return
    fit({ preserveView: true, minDistanceOnly: true })
  }, [size.width, size.height, controls, computeAspect, fit])
}

function useOrbitLimits(radius, coarse) {
  const controls = useThree((s) => s.controls)
  const camera = useThree((s) => s.camera)
  const invalidate = useThree((s) => s.invalidate)

  useEffect(() => {
    if (!controls || !radius || !Number.isFinite(radius)) return undefined
    const previous = {
      minDistance: controls.minDistance,
      maxDistance: controls.maxDistance,
      enablePan: controls.enablePan,
      rotateSpeed: controls.rotateSpeed,
      zoomSpeed: controls.zoomSpeed,
    }
    const safeRadius = Math.max(radius || 10, 0.5)
    const aspect = Math.max(camera?.aspect || 1, 0.0001)
    const verticalFov = ((camera?.fov || 45) * Math.PI) / 180
    const horizontalFov = 2 * Math.atan(Math.tan(verticalFov / 2) * aspect)
    const limitingFov = Math.max(0.0001, Math.min(verticalFov, horizontalFov))
    const fitDistance = (safeRadius / Math.sin(limitingFov / 2)) * 1.08
    controls.minDistance = radius * 1.05
    controls.maxDistance = Math.max(radius * 9, fitDistance * 1.15)
    controls.enablePan = !coarse
    controls.rotateSpeed = coarse ? 0.8 : 1
    controls.zoomSpeed = coarse ? 0.9 : 1
    controls.update()
    invalidate()
    return () => {
      Object.assign(controls, previous)
      controls.update()
      invalidate()
    }
  }, [controls, camera, radius, coarse, invalidate])
}

function ModelViewer({
  geometry,
  stonesGeometry = null,
  viewMode,
  activeTool,
  clippingEnabled,
  clippingHeight,
  clippingAxis,
  clippingInverted = false,
  annotations,
  onAnnotationClick,
  onSelectAnnotation,
  selectedAnnotationId,
  coarse = false,
  dfmHeatmap = false,
  dfmThickness = null,
}) {
  const invalidate = useThree((s) => s.invalidate)
  const activeMaterialId = useStore((s) => s.activeMaterialId)
  const materials = useStore((s) => s.materials)
  const activeMaterial = materials.find((m) => m.id === activeMaterialId)
  const color = activeMaterial?.color || '#C0C5CE'

  const measureStart = useStore((s) => s.measureStart)
  const setMeasureStart = useStore((s) => s.setMeasureStart)
  const addMeasurement = useStore((s) => s.addMeasurement)
  const stonesVisible = useStore((s) => s.stonesVisible)
  const setClipRange = useStore((s) => s.setClipRange)

  const isValid = hasGeometryData(geometry)

  const centered = useSmoothedGeometry(
    isValid ? geometry : null,
    isValid ? geometry.uuid : null,
  )

  const mainCenter = useMemo(() => {
    const center = new THREE.Vector3()
    if (!hasGeometryData(geometry)) return center
    geometry.computeBoundingBox()
    const bb = geometry.boundingBox
    if (bb) center.set((bb.min.x + bb.max.x) / 2, (bb.min.y + bb.max.y) / 2, (bb.min.z + bb.max.z) / 2)
    return center
  }, [geometry])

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
  useOrbitLimits(modelRadius, coarse)

  const clipPlane = useMemo(
    () => createClipPlane(clippingAxis, clippingHeight, clippingInverted),
    [clippingHeight, clippingAxis, clippingInverted],
  )

  // Диапазон ползунка сечения берём из габаритов центрированной геометрии
  // по текущей оси, чтобы сечение было полезным на моделях любого размера.
  useEffect(() => {
    if (!centered) return
    if (!centered.boundingBox) centered.computeBoundingBox?.()
    const bb = centered.boundingBox
    if (!bb) return
    const a = Number(bb.min?.[clippingAxis])
    const b = Number(bb.max?.[clippingAxis])
    if (!Number.isFinite(a) || !Number.isFinite(b)) return
    const min = Math.min(a, b)
    const max = Math.max(a, b)
    if (max - min < 0.02) setClipRange({ min: min - 1, max: max + 1 })
    else setClipRange({ min, max })
  }, [centered, clippingAxis, setClipRange])

  const heatmapActive = Boolean(dfmHeatmap && viewMode === 'solid' && dfmThickness && centered)
  const [heatmapVersion, setHeatmapVersion] = useState(0)
  useEffect(() => {
    if (!centered) return undefined
    if (!heatmapActive || !dfmThickness) {
      if (centered.getAttribute('color')) {
        centered.deleteAttribute('color')
        invalidate()
      }
      return undefined
    }
    const position = centered.attributes.position
    const posCount = position?.count || 0
    const triCount = Math.floor(posCount / 3)
    const colors = new Float32Array(posCount * 3)
    for (let t = 0; t < triCount; t++) {
      const color = thicknessHeatColor(dfmThickness[t])
      const base = t * 9
      colors[base] = color.r
      colors[base + 1] = color.g
      colors[base + 2] = color.b
      colors[base + 3] = color.r
      colors[base + 4] = color.g
      colors[base + 5] = color.b
      colors[base + 6] = color.r
      colors[base + 7] = color.g
      colors[base + 8] = color.b
    }
    centered.setAttribute('color', new THREE.BufferAttribute(colors, 3))
    setHeatmapVersion((value) => value + 1)
    invalidate()
    return () => {
      if (centered.getAttribute('color')) centered.deleteAttribute('color')
    }
  }, [centered, heatmapActive, dfmThickness, invalidate])
  const heatmapMaterial = heatmapActive && Boolean(centered?.getAttribute('color'))

  const handleClick = (e) => {
    if (!isValid) return
    if (activeTool !== 'measure' && activeTool !== 'comment') return
    if (Number.isFinite(e.delta) && e.delta > 4) return
    e.stopPropagation()

    const point = e.point.clone()
    if (Number.isNaN(point.x) || Number.isNaN(point.y) || Number.isNaN(point.z)) return
    if (clippingEnabled && clipPlane.distanceToPoint(point) < 0) return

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

  if (!isValid || !centered) return null

  const clipProps = clippingEnabled ? { clippingPlanes: [clipPlane], clipShadows: true } : {}

  let mainMat
  if (heatmapMaterial) {
    mainMat = (
      <meshStandardMaterial
        key={`dfm-${heatmapVersion}`}
        vertexColors={true}
        metalness={0.1}
        roughness={0.62}
        envMapIntensity={0.45}
        {...clipProps}
      />
    )
  } else {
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
  }

  return (
    <group>
      <group key={`model-${clippingEnabled}-${viewMode}-${clippingAxis}-${clippingInverted ? 'inv' : 'norm'}`}>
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

      {isValid && stonesGeometry && (
        <StonesModel
          source={stonesGeometry}
          center={mainCenter}
          viewMode={viewMode}
          clippingEnabled={clippingEnabled}
          clipPlane={clipPlane}
          visible={stonesVisible}
          onClick={handleClick}
        />
      )}

      {activeTool === 'measure' && measureStart && (
        <mesh position={measureStart}>
          <sphereGeometry args={[markerRadius, 16, 16]} />
          <meshBasicMaterial color="#000000" />
        </mesh>
      )}

      {annotations.filter((annotation) => {
        const point = annotation?.point || annotation
        return Boolean(point) && ['x', 'y', 'z'].every((axis) => Number.isFinite(Number(point[axis])))
      }).map((annotation, index) => {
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
                className={`flex items-center justify-center w-11 h-11 desktop:w-6 desktop:h-6 rounded-full text-xs desktop:text-[11px] font-bold shadow-lg border transition-transform hover:scale-110 ${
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

function StonesModel({ source, center, viewMode, clippingEnabled, clipPlane, visible = true, onClick = null }) {
  const gemEnvMap = useGemEnvironmentTexture()
  const geometry = useMemo(() => {
    if (!hasGeometryData(source)) return null
    const g = source.index ? source.toNonIndexed() : source.clone()
    if (center) g.translate(-center.x, -center.y, -center.z)
    // Камни не сглаживаем: удаляем любые прежние нормали и считаем плоские по граням
    g.deleteAttribute('normal')
    g.computeVertexNormals()
    g.computeBoundingBox()
    g.computeBoundingSphere()
    return g
  }, [source, center])

  const edges = useMemo(() => {
    if (!geometry) return null
    // На очень плотных STL (сотни тысяч треугольников) контуры не строим — это дорого для CPU
    if ((geometry.attributes.position?.count || 0) / 3 > 12_000) return null
    const e = new THREE.EdgesGeometry(geometry, 18)
    e.computeBoundingBox()
    e.computeBoundingSphere()
    return e
  }, [geometry])

  useEffect(() => () => geometry?.dispose?.(), [geometry])
  useEffect(() => () => edges?.dispose?.(), [edges])

  const setStonesVolume = useStore((s) => s.setStonesVolume)
  useEffect(() => {
    if (!geometry) {
      setStonesVolume(null)
      return undefined
    }
    try {
      setStonesVolume(analyzeGeometry(geometry).volume)
    } catch {
      setStonesVolume(null)
    }
    return () => setStonesVolume(null)
  }, [geometry, setStonesVolume])

  // Камни могут быть скрыты пользователем: объём всё равно считаем, чтобы
  // бейдж веса и панель информации показывали оценку карат.
  if (!geometry || !visible) return null
  const clipProps = clippingEnabled ? { clippingPlanes: [clipPlane], clipShadows: true } : {}
  const edgeClipProps = clippingEnabled ? { clippingPlanes: [clipPlane] } : {}

  if (viewMode === 'wireframe') {
    return (
      <mesh geometry={geometry} renderOrder={3} onClick={onClick}>
        <meshBasicMaterial color="#f2f7fa" wireframe {...clipProps} />
      </mesh>
    )
  }
  if (viewMode === 'xray') {
    return (
      <mesh geometry={geometry} renderOrder={3} onClick={onClick}>
        <meshPhysicalMaterial
          color="#f0f5f8"
          transparent
          opacity={0.36}
          metalness={0}
          roughness={0.04}
          ior={2.2}
          flatShading
          side={THREE.DoubleSide}
          depthWrite={false}
          {...clipProps}
        />
      </mesh>
    )
  }
  return (
    <>
      <mesh geometry={geometry} renderOrder={3} onClick={onClick}>
        <meshPhysicalMaterial
          color="#ffffff"
          metalness={0}
          roughness={0.02}
          ior={2.42}
          specularIntensity={1}
          specularColor="#ffffff"
          clearcoat={1}
          clearcoatRoughness={0}
          envMap={gemEnvMap || undefined}
          envMapIntensity={2.4}
          transmission={0.9}
          thickness={2.1}
          dispersion={6}
          attenuationColor="#f2f7fa"
          attenuationDistance={3.6}
          iridescence={0.22}
          iridescenceIOR={1.6}
          iridescenceThicknessRange={[120, 420]}
          flatShading
          side={THREE.DoubleSide}
          {...clipProps}
        />
      </mesh>
      {edges && (
        <lineSegments geometry={edges} renderOrder={4}>
          <lineBasicMaterial
            color="#f5fbff"
            transparent
            opacity={0.24}
            depthWrite={false}
            toneMapped={false}
            {...edgeClipProps}
          />
        </lineSegments>
      )}
    </>
  )
}

function MeasurementLine({ start, end }) {
  const distance = start.distanceTo(end)
  const mid = new THREE.Vector3().addVectors(start, end).multiplyScalar(0.5)
  const markerRadius = Math.min(Math.max(distance * 0.014, 0.12), 3)

  const lineGeometry = useMemo(() => {
    const points = []
    const totalSegments = 31
    for (let i = 0; i < totalSegments; i += 2) {
      const t1 = i / totalSegments
      const t2 = Math.min(1, (i + 1) / totalSegments)
      points.push(new THREE.Vector3().lerpVectors(start, end, t1))
      points.push(new THREE.Vector3().lerpVectors(start, end, t2))
    }
    return new THREE.BufferGeometry().setFromPoints(points)
  }, [start, end])

  useEffect(() => () => lineGeometry.dispose(), [lineGeometry])

  const endpoint = (position) => (
    <group position={position}>
      <mesh renderOrder={30} raycast={() => null}>
        <sphereGeometry args={[markerRadius, 20, 20]} />
        <meshBasicMaterial color="#ffd166" depthTest={false} depthWrite={false} />
      </mesh>
      <mesh renderOrder={31} raycast={() => null}>
        <sphereGeometry args={[markerRadius * 1.7, 16, 16]} />
        <meshBasicMaterial color="#ffd166" wireframe depthTest={false} depthWrite={false} transparent opacity={0.65} />
      </mesh>
      <mesh renderOrder={32} raycast={() => null}>
        <sphereGeometry args={[markerRadius * 0.45, 12, 12]} />
        <meshBasicMaterial color="#0E0E11" depthTest={false} depthWrite={false} />
      </mesh>
    </group>
  )

  return (
    <group>
      <lineSegments geometry={lineGeometry} renderOrder={29} raycast={() => null}>
        <lineBasicMaterial color="#ffd166" depthTest={false} depthWrite={false} transparent opacity={1} />
      </lineSegments>
      {endpoint(start)}
      {endpoint(end)}
      <Html position={mid} center zIndexRange={[20, 0]} style={{ pointerEvents: 'none' }}>
        <div className="pointer-events-none bg-bg/95 border border-[#ffd166]/60 text-text px-2.5 py-1 rounded-md text-xs font-bold whitespace-nowrap shadow-xl">
          {distance.toFixed(2)} мм
        </div>
      </Html>
    </group>
  )
}

function TestObject({ viewMode, clippingEnabled, clippingHeight, clippingAxis, clippingInverted = false, coarse = false }) {
  const geometry = useLoader(STLLoader, '/test-model.stl')
  const setClipRange = useStore((s) => s.setClipRange)

  const clipPlane = useMemo(
    () => createClipPlane(clippingAxis, clippingHeight, clippingInverted),
    [clippingHeight, clippingAxis, clippingInverted],
  )

  const centered = useMemo(() => {
    const g = geometry.clone()
    g.computeBoundingBox()
    const bb = g.boundingBox
    g.translate(-(bb.min.x + bb.max.x) / 2, -(bb.min.y + bb.max.y) / 2, -(bb.min.z + bb.max.z) / 2)
    g.scale(0.5, 0.5, 0.5)
    g.computeVertexNormals()
    g.computeBoundingBox()
    g.computeBoundingSphere()
    return g
  }, [geometry])

  useEffect(() => () => centered.dispose(), [centered])

  useEffect(() => {
    if (!centered.boundingBox) centered.computeBoundingBox?.()
    const bb = centered.boundingBox
    if (!bb) return
    const a = Number(bb.min?.[clippingAxis])
    const b = Number(bb.max?.[clippingAxis])
    if (!Number.isFinite(a) || !Number.isFinite(b)) return
    const min = Math.min(a, b)
    const max = Math.max(a, b)
    if (max - min < 0.02) setClipRange({ min: min - 1, max: max + 1 })
    else setClipRange({ min, max })
  }, [centered, clippingAxis, setClipRange])

  const testRadius = useMemo(() => {
    centered.computeBoundingSphere()
    return centered.boundingSphere?.radius || 20
  }, [centered])

  useFitCamera(testRadius)
  useOrbitLimits(testRadius, coarse)

  const material = (() => {
    const clipProps = clippingEnabled ? { clippingPlanes: [clipPlane], clipShadows: true } : {}
    switch (viewMode) {
      case 'wireframe': return <meshBasicMaterial color="#C0C5CE" wireframe={true} {...clipProps} />
      case 'xray': return <meshStandardMaterial color="#C0C5CE" transparent={true} opacity={0.2} metalness={1} roughness={0.1} {...clipProps} />
      default: return <meshStandardMaterial color="#C0C5CE" metalness={1} roughness={0.2} envMapIntensity={1.5} {...clipProps} />
    }
  })()

  return (
    <group key={`test-${clippingEnabled}-${viewMode}-${clippingAxis}-${clippingInverted ? 'inv' : 'norm'}`}>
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

function ExportDrawingWrapper({ geometry, onError = null }) {
  return <ExportDrawing geometry={geometry} onError={onError} />
}
