import { useEffect, useRef } from 'react'
import { useThree } from '@react-three/fiber'
import { useStore } from '../store'
import * as THREE from 'three'
import { calculateWeight, shrinkFactor, scaledStats } from '../utils'
import {
  SHEET_W,
  SHEET_H,
  EDGE_TRI_LIMIT,
  EDGE_SYNC_TRI_LIMIT,
  drawSheet,
  extractEdgesInWorker,
  extractEdgesSync,
  loadImage,
  downloadTechCardCanvas,
} from '../techCard'

export default function ExportDrawing({ geometry, onError = null }) {
  const { gl, invalidate } = useThree()
  const isExporting = useStore((s) => s.isExporting)
  const setIsExporting = useStore((s) => s.setIsExporting)

  const onErrorRef = useRef(onError)
  onErrorRef.current = onError
  const exportingRef = useRef(isExporting)
  exportingRef.current = isExporting

  // Не оставляем вечный спиннер, если экспорт запущен без геометрии/статистики.
  useEffect(() => {
    if (!isExporting) return
    if (geometry && useStore.getState().modelStats) return
    setIsExporting(false)
    onErrorRef.current?.('Не удалось подготовить модель к экспорту')
  }, [isExporting, geometry, setIsExporting])

  // При размонтировании во время экспорта сбрасываем флаг, чтобы спиннер не завис.
  useEffect(() => () => {
    if (exportingRef.current) setIsExporting(false)
  }, [setIsExporting])

  useEffect(() => {
    if (!isExporting || !geometry) return undefined
    // Снимок данных читаем на старте экспорта через getState, а не через
    // подписки-селекторы: SSE-обновления создают новый массив stonesTable и
    // новые объекты метаданных, но не должны отменять уже идущую техкарту.
    const store = useStore.getState()
    const rawStats = store.modelStats
    if (!rawStats) return undefined
    const exportShrink = store.exportShrink
    const exportFormat = store.exportFormat
    const exportInkSaver = store.exportInkSaver
    const modelName = store.modelName
    const modelFileName = store.modelFileName
    const modelOwnerName = store.modelOwnerName
    const partsCount = store.modelPartsCount
    const stonesTable = store.stonesTable
    const meshCheck = store.meshCheck
    const material = store.materials.find((m) => m.id === store.activeMaterialId)
    let cancelled = false
    let drawGeometry = null
    let fillMaterial = null
    let outlineMaterial = null
    let edgeGeometry = null
    let edgeMaterial = null

    const fail = (error) => {
      if (cancelled) return
      console.error('Не удалось сформировать техкарту:', error)
      setIsExporting(false)
      onErrorRef.current?.(error?.message || 'Не удалось сформировать техкарту')
    }

    try {
      const factor = shrinkFactor(exportShrink)
      const stats = scaledStats(rawStats, factor)
      const activeMaterial = material || { name: 'Серебро 925', density: 10.4, shrinkage: 4, color: '#C0C5CE' }
      const weight = calculateWeight(stats.volume, activeMaterial.density || 10.4)

      // 1. Рендерим три ортографических вида и изометрию в offscreen-канвас
      const drawScene = new THREE.Scene()
      drawScene.background = new THREE.Color('#ffffff')

      drawGeometry = geometry.clone()
      if (factor !== 1) drawGeometry.scale(factor, factor, factor)

      drawGeometry.computeBoundingBox()
      const bb = drawGeometry.boundingBox
      const modelSize = Math.max(bb.max.x - bb.min.x, bb.max.y - bb.min.y, bb.max.z - bb.min.z) || 20
      // Центрируем саму геометрию, а не только group: тогда outline.scale
      // масштабируется вокруг центра bbox даже для моделей, далёких от нуля.
      drawGeometry.translate(
        -(bb.min.x + bb.max.x) / 2,
        -(bb.min.y + bb.max.y) / 2,
        -(bb.min.z + bb.max.z) / 2,
      )
      drawGeometry.computeBoundingBox()

      fillMaterial = new THREE.MeshBasicMaterial({
        color: exportInkSaver ? '#ffffff' : '#e8e8e8',
        side: THREE.DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: 2,
        polygonOffsetUnits: 2,
      })
      outlineMaterial = new THREE.MeshBasicMaterial({ color: '#111111', side: THREE.BackSide })

      const mesh = new THREE.Mesh(drawGeometry, fillMaterial)
      mesh.renderOrder = 1
      const outline = new THREE.Mesh(drawGeometry, outlineMaterial)
      outline.scale.setScalar(1.004)

      const group = new THREE.Group()
      group.add(outline)
      group.add(mesh)
      drawScene.add(group)

      const triCount = Math.floor((drawGeometry.attributes?.position?.count || 0) / 3)

      const renderSize = 1000
      const drawCamera = new THREE.OrthographicCamera(-40, 40, 40, -40, 0.1, 2000)
      const frameSize = modelSize * 0.7
      drawCamera.left = -frameSize
      drawCamera.right = frameSize
      drawCamera.top = frameSize
      drawCamera.bottom = -frameSize
      drawCamera.updateProjectionMatrix()

      const cameraDist = frameSize * 5

      const run = async () => {
        // Рёберные линии для средних моделей считаем в фоне, а очень большие
        // рисуем только силуэтом, чтобы экспорт не зависал на десятки секунд.
        let edgePositions = new Float32Array(0)
        if (triCount > 0 && triCount <= EDGE_TRI_LIMIT) {
          edgePositions = triCount <= EDGE_SYNC_TRI_LIMIT
            ? extractEdgesSync(drawGeometry)
            : await extractEdgesInWorker(drawGeometry)
        }
        if (cancelled) return
        if (edgePositions.length > 0) {
          edgeGeometry = new THREE.BufferGeometry()
          edgeGeometry.setAttribute('position', new THREE.BufferAttribute(edgePositions, 3))
          edgeMaterial = new THREE.LineBasicMaterial({ color: '#000000', transparent: false })
          const line = new THREE.LineSegments(edgeGeometry, edgeMaterial)
          line.renderOrder = 2
          group.add(line)
        }

        let urlTop
        let urlFront
        let urlSide
        let urlIso
        const oldSize = new THREE.Vector2()
        gl.getSize(oldSize)
        const oldPixelRatio = typeof gl.getPixelRatio === 'function' ? gl.getPixelRatio() : 1
        const oldScissorTest = typeof gl.getScissorTest === 'function' ? gl.getScissorTest() : null
        let resized = false
        let ratioChanged = false
        try {
          if (typeof gl.setPixelRatio === 'function' && oldPixelRatio !== 1) {
            gl.setPixelRatio(1)
            ratioChanged = true
          }
          gl.setSize(renderSize, renderSize, false)
          resized = true
          gl.setScissorTest(false)

          drawCamera.position.set(0, cameraDist, 0.1)
          drawCamera.up.set(0, 0, -1)
          drawCamera.lookAt(0, 0, 0)
          gl.render(drawScene, drawCamera)
          urlTop = gl.domElement.toDataURL('image/png')

          drawCamera.position.set(0, 0.1, cameraDist)
          drawCamera.up.set(0, 1, 0)
          drawCamera.lookAt(0, 0, 0)
          gl.render(drawScene, drawCamera)
          urlFront = gl.domElement.toDataURL('image/png')

          // Вид сбоку (справа): камера на +X, вертикаль — Y
          drawCamera.position.set(cameraDist, 0, 0)
          drawCamera.up.set(0, 1, 0)
          drawCamera.lookAt(0, 0, 0)
          gl.render(drawScene, drawCamera)
          urlSide = gl.domElement.toDataURL('image/png')

          drawCamera.position.set(cameraDist, cameraDist, cameraDist)
          drawCamera.up.set(0, 1, 0)
          drawCamera.lookAt(0, 0, 0)
          gl.render(drawScene, drawCamera)
          urlIso = gl.domElement.toDataURL('image/png')
        } finally {
          if (resized) gl.setSize(oldSize.x, oldSize.y, false)
          if (ratioChanged) gl.setPixelRatio(oldPixelRatio)
          if (oldScissorTest !== null && typeof gl.setScissorTest === 'function') {
            gl.setScissorTest(oldScissorTest)
          }
          invalidate()
        }

        const [topImg, frontImg, sideImg, isoImg, logoImg] = await Promise.all([
          loadImage(urlTop),
          loadImage(urlFront),
          loadImage(urlSide),
          loadImage(urlIso),
          loadImage('/jewelcast-logo-dark.png'),
        ])
        if (cancelled) return
        const canvas = document.createElement('canvas')
        canvas.width = SHEET_W
        canvas.height = SHEET_H
        const ctx = canvas.getContext('2d')
        drawSheet(ctx, {
          topImg,
          frontImg,
          sideImg,
          isoImg,
          logoImg,
          stats,
          weight,
          material: activeMaterial,
          modelTitle: modelName || 'Без названия',
          fileName: modelFileName || modelName || 'model.stl',
          ownerName: modelOwnerName || '—',
          dateStr: new Date().toLocaleDateString('ru-RU'),
          meshCheck,
          partsCount,
          stonesTable,
          inkSaver: exportInkSaver,
        })
        try {
          await downloadTechCardCanvas(canvas, modelName, exportFormat)
        } finally {
          setIsExporting(false)
        }
      }
      run().catch(fail)
    } catch (error) {
      fail(error)
    }

    return () => {
      cancelled = true
      drawGeometry?.dispose()
      edgeGeometry?.dispose()
      fillMaterial?.dispose()
      outlineMaterial?.dispose()
      edgeMaterial?.dispose()
    }
  }, [
    isExporting, geometry, gl, setIsExporting, invalidate,
  ])

  return null
}
