import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api, formatDate, getVisitorHeaders, getVisitorId } from '../../api'
import useMediaQuery from '../../useMediaQuery'
import Logo from '../ui/Logo'
import Modal from '../ui/Modal'
import { Spinner } from '../ui/Bits'
import { CheckIcon, MessageIcon, TrashIcon } from '../ui/icons'

const DRAG_STEP_PX = 18
const AXIS_ORDER = ['y', 'x', 'z']
const ORBIT_META = {
  label: 'Свободный',
  hint: 'Поворот и наклон одновременно: тяните в сторону и вверх/вниз',
  dragHint: 'Тяните в сторону и вверх/вниз одновременно или используйте ← → ↑ ↓',
}
const AXIS_META = {
  y: {
    label: 'Оборот',
    hint: 'Вращение вокруг вертикали',
    dragHint: 'Тяните влево/вправо или используйте ← →',
  },
  x: {
    label: 'Наклон',
    hint: 'Вращение вверх-вниз (вид сверху/снизу)',
    dragHint: 'Тяните вверх/вниз или используйте ← →',
  },
  z: {
    label: 'Поворот',
    hint: 'Вращение в плоскости экрана',
    dragHint: 'Тяните влево/вправо или используйте ← →',
  },
}

function seededRandom(seed) {
  let state = (Number(seed) >>> 0) || 0x9e3779b9
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 4294967296
  }
}

function ChevronIcon({ direction = 'left', className = 'w-5 h-5' }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      {direction === 'left' ? <path d="m15 18-6-6 6-6" /> : <path d="m9 18 6-6-6-6" />}
    </svg>
  )
}

function formatDimension(value) {
  const number = Number(value)
  if (!Number.isFinite(number)) return '—'
  const rounded = Math.round(number * 10) / 10
  return rounded.toLocaleString('ru-RU', { maximumFractionDigits: 1 })
}

export default function StrictPublicView({
  token,
  framesToken = '',
  model,
  ownerPreview = false,
  adminPreview = false,
  demoLink = false,
  requested = false,
  onRequest3d,
  onFinish,
  finishing = false,
  onDeleteForMe,
  deleting = false,
  error = '',
  onRetry,
  versions = [],
  selectedVersionId = '',
  currentVersionId = '',
  selectedVersionNote = '',
  onSelectVersion = null,
}) {
  const width = Number(model?.viewFrames?.width) || 480
  const height = Number(model?.viewFrames?.height) || 360
  const aiProtection = model?.aiProtection !== false
  const dimensions = useMemo(() => {
    const raw = model?.dimensions
    if (!raw || typeof raw !== 'object') return null
    const x = Number(raw.x)
    const y = Number(raw.y)
    const z = Number(raw.z)
    if (![x, y, z].every((value) => Number.isFinite(value) && value >= 0)) return null
    return { x, y, z }
  }, [model])
  const updatedAt = model?.viewFrames?.updatedAt || ''
  const projections = useMemo(() => {
    const raw = model?.viewFrames?.projections
    if (raw && typeof raw === 'object') {
      const out = {}
      for (const axis of AXIS_ORDER) {
        const item = raw[axis]
        const itemCount = Number(item?.count)
        if (!Number.isFinite(itemCount) || itemCount <= 0) continue
        out[axis] = {
          offset: Math.max(0, Math.floor(Number(item?.offset) || 0)),
          count: Math.floor(itemCount),
        }
      }
      if (Object.keys(out).length) return out
    }
    const legacyCount = Math.max(0, Number(model?.viewFrames?.count) || 0)
    return legacyCount ? { y: { offset: 0, count: legacyCount } } : {}
  }, [model])
  const orbit = useMemo(() => {
    const raw = model?.viewFrames?.orbit
    if (!raw || typeof raw !== 'object') return null
    const yaw = Math.floor(Number(raw.yaw) || 0)
    const pitch = Math.floor(Number(raw.pitch) || 0)
    const count = Math.floor(Number(raw.count) || 0)
    const offset = Math.max(0, Math.floor(Number(raw.offset) || 0))
    if (yaw < 2 || pitch < 2 || count !== yaw * pitch) return null
    return { offset, count, yaw, pitch }
  }, [model])
  const axes = useMemo(() => AXIS_ORDER.filter((axis) => projections[axis]?.count > 0), [projections])
  const modes = useMemo(() => {
    const list = []
    if (orbit) list.push('orbit')
    for (const axis of axes) list.push(axis)
    return list
  }, [orbit, axes])
  const totalCount = Math.max(
    0,
    Number(model?.viewFrames?.count) || (
      axes.reduce((sum, axis) => sum + (projections[axis]?.count || 0), 0) + (orbit?.count || 0)
    ),
  )
  const [activeMode, setActiveMode] = useState('orbit')
  useEffect(() => {
    if (!modes.length) return
    if (!modes.includes(activeMode)) setActiveMode(modes[0])
  }, [modes, activeMode])
  const effectiveMode = modes.includes(activeMode) ? activeMode : (modes[0] || 'y')
  const isOrbit = effectiveMode === 'orbit' && Boolean(orbit)
  const activeProjection = isOrbit ? orbit : (projections[effectiveMode] || null)
  const count = Math.max(0, Number(activeProjection?.count) || 0)
  const offset = Math.max(0, Number(activeProjection?.offset) || 0)
  const orbitYaw = orbit?.yaw || 1
  const orbitPitch = orbit?.pitch || 1
  const [frameIndex, setFrameIndex] = useState(0)
  const [orbitYawIndex, setOrbitYawIndex] = useState(0)
  const [orbitPitchIndex, setOrbitPitchIndex] = useState(() => Math.floor((orbit?.pitch || 1) / 2))
  const activeIndex = isOrbit
    ? offset
      + Math.min(orbitPitch - 1, Math.max(0, orbitPitchIndex)) * orbitYaw
      + Math.min(orbitYaw - 1, Math.max(0, orbitYawIndex))
    : offset + frameIndex
  const preloadKey = `${token}:${effectiveMode}:${offset}:${count}:${updatedAt}`
  const [preloadedKey, setPreloadedKey] = useState('')
  const preloaded = Boolean(count) && preloadedKey === preloadKey
  const [frameError, setFrameError] = useState('')
  const [autoRotate, setAutoRotate] = useState(false)
  const reducedMotion = useMediaQuery('(prefers-reduced-motion: reduce)')
  const [requesting, setRequesting] = useState(false)
  const [requestedLocal, setRequestedLocal] = useState(Boolean(requested))
  const [requestError, setRequestError] = useState('')
  const [demoRequestNotice, setDemoRequestNotice] = useState(false)
  const [comments, setComments] = useState(() => (Array.isArray(model?.comments) ? model.comments : []))
  const [commentText, setCommentText] = useState('')
  const [commentBusy, setCommentBusy] = useState(false)
  const [commentError, setCommentError] = useState('')
  const [commentNotice, setCommentNotice] = useState('')
  const [confirmFinishOpen, setConfirmFinishOpen] = useState(false)
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false)
  const dragRef = useRef(null)
  const frameRef = useRef(0)
  const orbitYawRef = useRef(0)
  const orbitPitchRef = useRef(Math.floor((orbit?.pitch || 1) / 2))
  const imageCacheRef = useRef(new Map())
  const canvasRef = useRef(null)
  const noiseCanvasRef = useRef(null)
  const sessionSeedRef = useRef(Math.floor(Math.random() * 0xffffffff))
  frameRef.current = frameIndex
  orbitYawRef.current = orbitYawIndex
  orbitPitchRef.current = orbitPitchIndex

  useEffect(() => {
    setRequestedLocal(Boolean(requested))
  }, [requested])

  useEffect(() => {
    setComments(Array.isArray(model?.comments) ? model.comments : [])
  }, [model?.comments])

  const submitTextEdit = async (event) => {
    event.preventDefault()
    const text = commentText.trim()
    if (!text || commentBusy || ownerPreview || adminPreview || demoLink) return
    setCommentBusy(true)
    setCommentError('')
    setCommentNotice('')
    try {
      const result = await api.request(`/api/public/${encodeURIComponent(token)}/comments`, {
        method: 'POST',
        headers: getVisitorHeaders(),
        body: { text, visitorId: getVisitorId() },
      })
      const created = result?.comment
      if (created) {
        setComments((current) => (
          current.some((comment) => comment.id === created.id)
            ? current.map((comment) => (comment.id === created.id ? created : comment))
            : [...current, created]
        ))
      }
      setCommentText('')
      setCommentNotice('Текстовая правка отправлена дизайнеру')
    } catch (err) {
      setCommentError(err?.data?.message || err?.message || 'Не удалось отправить правку')
    } finally {
      setCommentBusy(false)
    }
  }

  const effectiveVersionId = selectedVersionId || model?.selectedVersionId || currentVersionId || model?.currentVersionId || ''
  const versionList = Array.isArray(versions) && versions.length > 0
    ? versions
    : (Array.isArray(model?.versions) ? model.versions : [])

  useEffect(() => {
    setFrameIndex(0)
    setOrbitYawIndex(0)
    setOrbitPitchIndex(Math.floor((orbit?.pitch || 1) / 2))
  }, [token, effectiveMode, offset, updatedAt, effectiveVersionId, orbit?.pitch])

  useEffect(() => {
    imageCacheRef.current = new Map()
    noiseCanvasRef.current = null
    sessionSeedRef.current = Math.floor(Math.random() * 0xffffffff)
  }, [token, updatedAt, effectiveVersionId])

  const frameUrl = useCallback((index) => {
    const params = new URLSearchParams()
    if (effectiveVersionId) params.set('version', effectiveVersionId)
    if (updatedAt) params.set('v', updatedAt)
    const qs = params.toString()
    return `/api/public/${encodeURIComponent(token)}/view/${index}${qs ? `?${qs}` : ''}`
  }, [token, updatedAt, effectiveVersionId])

  useEffect(() => {
    if (!count) {
      setPreloadedKey('')
      return undefined
    }
    let cancelled = false
    setPreloadedKey('')
    setFrameError('')
    const total = count
    let done = 0
    const cache = imageCacheRef.current
    const markDone = () => {
      done += 1
      if (!cancelled && done >= total) setPreloadedKey(preloadKey)
    }
    const headers = { ...getVisitorHeaders() }
    if (framesToken) headers['x-jc-frames-token'] = framesToken
    const loadFrame = async (flatIndex, image) => {
      try {
        const response = await fetch(frameUrl(flatIndex), { credentials: 'include', headers })
        if (!response.ok) {
          if (response.status === 403) {
            throw new Error('Обновите страницу, чтобы загрузить 2D-кадры')
          }
          throw new Error('Не удалось загрузить кадры 2D-проекций')
        }
        const blob = await response.blob()
        if (cancelled) return
        const objectUrl = URL.createObjectURL(blob)
        await new Promise((resolve, reject) => {
          image.onload = () => {
            image.onload = null
            image.onerror = null
            URL.revokeObjectURL(objectUrl)
            resolve()
          }
          image.onerror = () => {
            image.onload = null
            image.onerror = null
            URL.revokeObjectURL(objectUrl)
            reject(new Error('Не удалось загрузить кадры 2D-проекций'))
          }
          image.src = objectUrl
        })
        if (!cancelled) markDone()
      } catch (err) {
        cache.delete(flatIndex)
        if (!cancelled) setFrameError(err?.message || 'Не удалось загрузить кадры 2D-проекций')
        if (!cancelled) markDone()
      }
    }
    for (let index = 0; index < total; index += 1) {
      const flatIndex = offset + index
      const existing = cache.get(flatIndex)
      if (existing?.complete && existing.naturalWidth > 0) {
        markDone()
        continue
      }
      if (existing) cache.delete(flatIndex)
      const image = new Image()
      image.decoding = 'async'
      cache.set(flatIndex, image)
      void loadFrame(flatIndex, image)
    }
    return () => {
      cancelled = true
    }
  }, [count, offset, effectiveMode, frameUrl, preloadKey, framesToken])

  const getNoiseCanvas = useCallback(() => {
    if (noiseCanvasRef.current) return noiseCanvasRef.current
    const canvas = document.createElement('canvas')
    canvas.width = 240
    canvas.height = 180
    const ctx = canvas.getContext('2d')
    if (!ctx) return null
    const data = ctx.createImageData(canvas.width, canvas.height)
    const rnd = seededRandom(sessionSeedRef.current ^ 0x51ed270b)
    for (let index = 0; index < data.data.length; index += 4) {
      const value = Math.floor(rnd() * 256)
      data.data[index] = value
      data.data[index + 1] = value
      data.data[index + 2] = value
      data.data[index + 3] = 255
    }
    ctx.putImageData(data, 0, 0)
    noiseCanvasRef.current = canvas
    return canvas
  }, [])

  const drawFrame = useCallback(() => {
    if (!preloaded) return
    const canvas = canvasRef.current
    const image = imageCacheRef.current.get(activeIndex)
    if (!canvas || !image || !image.complete || !image.naturalWidth) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.clearRect(0, 0, width, height)
    if (!aiProtection) {
      // Защита от ИИ выключена: рисуем чистый кадр без зерна, шума и искажений.
      ctx.drawImage(image, 0, 0, width, height)
      return
    }
    const rnd = seededRandom((sessionSeedRef.current ^ Math.imul(activeIndex + 1, 2654435761)) >>> 0)
    const angle = (rnd() - 0.5) * 0.008
    const dx = (rnd() - 0.5) * 1.6
    const dy = (rnd() - 0.5) * 1.6
    // Лёгкий случайный сдвиг/наклон и шум на сессию: скриншоты и кадры у разных
    // зрителей отличаются, но модель остаётся чёткой и хорошо читаемой.
    ctx.save()
    ctx.translate(width / 2 + dx, height / 2 + dy)
    ctx.rotate(angle)
    ctx.scale(1.02, 1.02)
    ctx.drawImage(image, -width / 2, -height / 2, width, height)
    ctx.restore()
    const noise = getNoiseCanvas()
    if (noise) {
      ctx.save()
      ctx.globalCompositeOperation = 'source-atop'
      ctx.globalAlpha = 0.045 + rnd() * 0.025
      ctx.imageSmoothingEnabled = false
      ctx.drawImage(noise, 0, 0, width, height)
      ctx.restore()
    }
    ctx.save()
    ctx.globalAlpha = 0.04
    ctx.fillStyle = '#ffffff'
    ctx.font = '700 11px Arial, sans-serif'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.translate(width / 2, height / 2)
    ctx.rotate(-Math.PI / 7)
    ctx.fillText('JewelCast - ANTI-AI VIEW - DO NOT COPY', (rnd() - 0.5) * 36, (rnd() - 0.5) * 44)
    ctx.restore()
  }, [preloaded, activeIndex, width, height, getNoiseCanvas, aiProtection])

  useEffect(() => {
    drawFrame()
  }, [drawFrame])

  useEffect(() => {
    if (reducedMotion) setAutoRotate(false)
  }, [reducedMotion])

  useEffect(() => {
    if (!autoRotate || count <= 1 || reducedMotion) return undefined
    const timer = window.setInterval(() => {
      if (document.hidden || dragRef.current) return
      if (isOrbit) setOrbitYawIndex((value) => (value + 1) % orbitYaw)
      else setFrameIndex((value) => (value + 1) % count)
    }, 280)
    return () => window.clearInterval(timer)
  }, [autoRotate, count, isOrbit, orbitYaw, reducedMotion])

  const shiftFrame = useCallback((delta) => {
    if (isOrbit) {
      if (orbitYaw <= 1) return
      setOrbitYawIndex((value) => ((value + delta) % orbitYaw + orbitYaw) % orbitYaw)
      return
    }
    if (count <= 1) return
    setFrameIndex((value) => ((value + delta) % count + count) % count)
  }, [isOrbit, orbitYaw, count])

  const shiftPitch = useCallback((delta) => {
    if (!isOrbit) return
    setOrbitPitchIndex((value) => Math.min(orbitPitch - 1, Math.max(0, value + delta)))
  }, [isOrbit, orbitPitch])

  const handlePointerDown = (event) => {
    if (count <= 1 || event.button > 0) return
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      startIndex: frameRef.current,
      startYaw: orbitYawRef.current,
      startPitch: orbitPitchRef.current,
      moved: false,
    }
    try {
      event.currentTarget.setPointerCapture?.(event.pointerId)
    } catch {
      // ignore
    }
  }

  const handlePointerMove = (event) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    const dx = Math.round((drag.startX - event.clientX) / DRAG_STEP_PX)
    const dy = Math.round((drag.startY - event.clientY) / DRAG_STEP_PX)
    if (isOrbit) {
      if (!dx && !dy) return
      drag.moved = true
      if (dx) setOrbitYawIndex(((drag.startYaw + dx) % orbitYaw + orbitYaw) % orbitYaw)
      if (dy) setOrbitPitchIndex(Math.min(orbitPitch - 1, Math.max(0, drag.startPitch + dy)))
      return
    }
    const delta = effectiveMode === 'x' ? dy : dx
    if (delta === 0) return
    drag.moved = true
    setFrameIndex(((drag.startIndex + delta) % count + count) % count)
  }

  const endDrag = (event) => {
    const drag = dragRef.current
    if (!drag || (event && drag.pointerId !== event.pointerId)) return
    dragRef.current = null
    try {
      event?.currentTarget?.releasePointerCapture?.(drag.pointerId)
    } catch {
      // ignore
    }
  }

  const handleKeyDown = (event) => {
    const key = String(event.key || '').toLowerCase()
    if ((event.ctrlKey || event.metaKey) && (key === 's' || key === 'p')) {
      event.preventDefault()
      return
    }
    if (count <= 1) return
    if (isOrbit) {
      if (event.key === 'ArrowLeft') {
        event.preventDefault()
        shiftFrame(-1)
      } else if (event.key === 'ArrowRight') {
        event.preventDefault()
        shiftFrame(1)
      } else if (event.key === 'ArrowUp') {
        event.preventDefault()
        shiftPitch(1)
      } else if (event.key === 'ArrowDown') {
        event.preventDefault()
        shiftPitch(-1)
      }
      return
    }
    if (event.key === 'ArrowLeft' || (effectiveMode === 'x' && event.key === 'ArrowUp')) {
      event.preventDefault()
      shiftFrame(-1)
    } else if (event.key === 'ArrowRight' || (effectiveMode === 'x' && event.key === 'ArrowDown')) {
      event.preventDefault()
      shiftFrame(1)
    }
  }

  const request3d = async () => {
    if (demoLink) {
      setDemoRequestNotice(true)
      return
    }
    if (!onRequest3d || requesting || requestedLocal) return
    setRequesting(true)
    setRequestError('')
    try {
      await onRequest3d()
      setRequestedLocal(true)
    } catch (err) {
      setRequestError(err?.data?.message || err?.message || 'Не удалось отправить запрос')
    } finally {
      setRequesting(false)
    }
  }

  const readOnlyPreview = ownerPreview || adminPreview
  const shareActions = !readOnlyPreview && ((onFinish && !demoLink) || onDeleteForMe)

  return (
    <main id="main-content" className="brand-bg viewport-shell flex flex-col bg-bg text-text overflow-hidden">
      <header className="safe-header relative z-40 bg-panel border-b border-border flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <div className="min-w-0 flex-1">
            <div className="text-sm font-semibold text-white truncate leading-tight">{model?.name || 'Модель'}</div>
            <div className="text-[11px] text-muted truncate leading-tight mt-0.5">
              {model?.ownerName ? `Дизайнер: ${model.ownerName}` : 'Защищённый просмотр'}
            </div>
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <span className="hidden sm:inline-flex items-center gap-1.5 rounded-full border border-amber-400/35 bg-amber-400/10 px-2.5 py-1 text-[10px] font-medium text-amber-100">
            Защищённый режим · {orbit ? '2D · свободный обзор' : axes.length > 1 ? '2D · 3 проекции' : '2D-оборот'} · {aiProtection ? 'ИИ-защита' : 'без зерна'}
          </span>
          <Logo compact />
        </div>
      </header>
      {versionList.length > 1 && onSelectVersion && (
        <div className="px-4 py-2 border-b border-border bg-panel/70 flex items-center gap-3 flex-wrap shrink-0">
          <label className="inline-flex items-center gap-2 text-xs text-muted">
            <span>Версия:</span>
            <select
              value={effectiveVersionId || versionList[0]?.id || ''}
              onChange={(e) => onSelectVersion(e.target.value)}
              aria-label="Выбор версии модели"
              className="h-11 sm:h-9 rounded-lg bg-panelLight border border-border px-2.5 text-base sm:text-xs text-white focus:outline-none focus:border-silver/60"
            >
              {versionList.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.label || v.id}{v.isCurrent ? ' (текущая)' : ''}
                </option>
              ))}
            </select>
          </label>
          {selectedVersionNote && (
            <span className="text-xs text-silver/80 truncate max-w-md" title={selectedVersionNote}>
              {selectedVersionNote}
            </span>
          )}
        </div>
      )}

      {ownerPreview && (
        <div role="status" className="shrink-0 border-b border-sky-400/30 bg-sky-400/10 px-3 py-1.5 text-center text-[11px] leading-snug text-sky-100">
          Предпросмотр: так ссылку видит клиент · статистика не записывается
        </div>
      )}
      {adminPreview && (
        <div role="status" className="shrink-0 border-b border-sky-400/30 bg-sky-400/10 px-3 py-1.5 text-center text-[11px] leading-snug text-sky-100">
          Предпросмотр администратора · только чтение
        </div>
      )}

      <div className="flex-1 min-h-0 overflow-y-auto">
        <div className="mx-auto w-full max-w-5xl px-3 sm:px-5 py-4 space-y-4">
          <div className="rounded-2xl border border-amber-400/25 bg-amber-400/5 px-3.5 py-3 text-[11px] leading-relaxed text-amber-100/90">
            <b className="text-amber-100">Защищённый просмотр.</b> Клиенту передаются только 2D-кадры ({totalCount || count || 16} шт.)
            {aiProtection
              ? ' с водяными знаками, зерном, шумом и защитой от ИИ-распознавания — без STL, камней и 3D-геометрии.'
              : ' — чистые, без зерна и шума (защита от ИИ выключена), без STL, камней и 3D-геометрии.'}
            {aiProtection
              ? ' Защита затрудняет массовое ИИ-распознавание и копирование, но не гарантирует защиту от скриншотов.'
              : ' Водяной знак JewelCast поверх кадров сохраняется.'}
            {orbit
              ? ' В режиме «Свободный» крутите модель по двум осям одновременно: тяните в сторону и вверх/вниз. Также доступны отдельные проекции «Оборот», «Наклон» и «Поворот».'
              : axes.length > 1
                ? ' Доступны три проекции: «Оборот», «Наклон» и «Поворот» — переключайте вкладки и вращайте кадры мышью или пальцем.'
                : ' Кадры можно листать мышью или пальцем.'}
            {' '}Линейка, сечение и правки точками в этом режиме недоступны — но можно оставить правку текстом ниже.
          </div>

          {error && (
            <div role="alert" className="rounded-xl border border-danger/40 bg-danger/10 px-3.5 py-2.5 text-xs text-danger leading-relaxed">
              {error}
            </div>
          )}

          {count === 0 ? (
            <div className="rounded-2xl border border-border bg-panel p-6 text-center">
              <div className="text-sm font-semibold text-white">2D-оборот ещё не готов</div>
              <p className="mt-2 text-xs text-muted leading-relaxed">
                Дизайнер ещё не сгенерировал кадры защищённого просмотра. Попросите его обновить ссылку.
              </p>
              {onRetry && (
                <button
                  type="button"
                  onClick={onRetry}
                  className="mt-4 min-h-11 h-11 px-4 rounded-lg border border-border text-silver text-sm hover:border-silver/50 transition"
                >
                  Проверить снова
                </button>
              )}
            </div>
          ) : (
            <div className="rounded-2xl border border-border bg-panel overflow-hidden shadow-2xl">
              {modes.length > 1 && (
                <div role="group" aria-label="Режим просмотра 2D-модели" className="flex flex-wrap items-center gap-1.5 border-b border-border bg-bg/40 px-3 py-2">
                  {modes.map((mode) => {
                    const meta = mode === 'orbit' ? ORBIT_META : (AXIS_META[mode] || { label: mode })
                    const active = mode === effectiveMode
                    return (
                      <button
                        key={mode}
                        type="button"
                        aria-pressed={active}
                        title={meta.hint}
                        onClick={() => setActiveMode(mode)}
                        className={`min-h-11 px-3 rounded-xl border text-xs font-medium transition ${
                          active
                            ? 'border-silver bg-silver text-bg'
                            : 'border-border text-silver hover:border-silver/50'
                        }`}
                      >
                        {meta.label}
                      </button>
                    )
                  })}
                  <span className="ml-auto hidden sm:inline text-[10px] text-muted">
                    {(effectiveMode === 'orbit' ? ORBIT_META.hint : AXIS_META[effectiveMode]?.hint)}
                  </span>
                </div>
              )}
              <div
                role="group"
                aria-label={`2D-просмотр «${effectiveMode === 'orbit' ? ORBIT_META.label : (AXIS_META[effectiveMode]?.label || 'Оборот')}» модели «${model?.name || 'Модель'}». ${effectiveMode === 'orbit' ? ORBIT_META.dragHint : (AXIS_META[effectiveMode]?.dragHint || 'Тяните мышью или пальцем.')}`}
                tabIndex={0}
                onKeyDown={handleKeyDown}
                onPointerDown={handlePointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={endDrag}
                onPointerCancel={endDrag}
                onContextMenu={(event) => event.preventDefault()}
                className="relative w-full bg-[radial-gradient(circle_at_50%_35%,#404756_0%,#222731_62%,#12151b_100%)] select-none touch-none outline-none focus-visible:ring-2 focus-visible:ring-silver/60 cursor-grab active:cursor-grabbing"
                style={{ aspectRatio: `${width} / ${height}` }}
              >
                {!preloaded && !frameError && (
                  <div className="absolute inset-0 flex items-center justify-center text-xs text-muted gap-2" role="status">
                    <Spinner className="w-5 h-5" label="" /> Загружаем 2D-кадры…
                  </div>
                )}
                {frameError && (
                  <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 px-4 text-center" role="alert">
                    <div className="text-xs text-danger">{frameError}</div>
                    {onRetry && (
                      <button
                        type="button"
                        onClick={onRetry}
                        className="min-h-11 h-11 px-4 rounded-lg border border-border text-silver text-sm hover:border-silver/50 transition"
                      >
                        Обновить
                      </button>
                    )}
                  </div>
                )}
                {!frameError && (
                  <canvas
                    ref={canvasRef}
                    width={width}
                    height={height}
                    role="img"
                    aria-label={`${model?.name || 'Модель'} — ${effectiveMode === 'orbit' ? ORBIT_META.label : (AXIS_META[effectiveMode]?.label || 'Оборот')}, кадр ${isOrbit ? `${orbitYawIndex + 1}/${orbitYaw}, наклон ${orbitPitchIndex + 1}/${orbitPitch}` : `${frameIndex + 1} из ${count}`}`}
                    className={`block w-full h-full object-contain pointer-events-none transition-opacity duration-200 ${preloaded ? 'opacity-100' : 'opacity-0'}`}
                  />
                )}
                <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
                  <div className="absolute left-1/2 top-1/2 w-[150%] -translate-x-1/2 -translate-y-1/2 -rotate-[24deg] text-center font-semibold uppercase tracking-[0.35em] text-white/[0.06] text-xl sm:text-2xl whitespace-nowrap select-none">
                    JewelCast · только просмотр · JewelCast
                  </div>
                </div>
                <div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-center justify-between gap-2 bg-gradient-to-t from-black/70 to-transparent px-3 pb-3 pt-8 text-[11px] text-silver/90">
                  <span>{model?.ownerName ? `Дизайнер: ${model.ownerName}` : 'JewelCast'}</span>
                  <span className="tabular-nums text-right">
                    {isOrbit
                      ? `Оборот ${orbitYawIndex + 1}/${orbitYaw} · Наклон ${orbitPitchIndex + 1}/${orbitPitch}`
                      : `${frameIndex + 1} / ${count}`}
                  </span>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-3 py-2.5">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => shiftFrame(-1)}
                    disabled={count <= 1}
                    aria-label="Предыдущий кадр"
                    title="Предыдущий кадр"
                    className="w-11 h-11 rounded-xl border border-border text-silver hover:border-silver/50 transition disabled:opacity-40 flex items-center justify-center"
                  >
                    <ChevronIcon direction="left" />
                  </button>
                  <button
                    type="button"
                    onClick={() => shiftFrame(1)}
                    disabled={count <= 1}
                    aria-label="Следующий кадр"
                    title="Следующий кадр"
                    className="w-11 h-11 rounded-xl border border-border text-silver hover:border-silver/50 transition disabled:opacity-40 flex items-center justify-center"
                  >
                    <ChevronIcon direction="right" />
                  </button>
                  {isOrbit && (
                    <>
                      <button
                        type="button"
                        onClick={() => shiftPitch(1)}
                        disabled={orbitPitchIndex >= orbitPitch - 1}
                        aria-label="Наклонить выше"
                        title="Наклонить выше (вид сверху)"
                        className="w-11 h-11 rounded-xl border border-border text-silver hover:border-silver/50 transition disabled:opacity-40 flex items-center justify-center"
                      >
                        <ChevronIcon direction="left" className="w-5 h-5 rotate-90" />
                      </button>
                      <button
                        type="button"
                        onClick={() => shiftPitch(-1)}
                        disabled={orbitPitchIndex <= 0}
                        aria-label="Наклонить ниже"
                        title="Наклонить ниже"
                        className="w-11 h-11 rounded-xl border border-border text-silver hover:border-silver/50 transition disabled:opacity-40 flex items-center justify-center"
                      >
                        <ChevronIcon direction="left" className="w-5 h-5 -rotate-90" />
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    onClick={() => { if (!reducedMotion) setAutoRotate((value) => !value) }}
                    disabled={count <= 1 || reducedMotion}
                    aria-pressed={autoRotate}
                    title={reducedMotion ? 'Автоповорот недоступен: в системе включено уменьшение движения' : undefined}
                    className={`min-h-11 h-11 px-3 rounded-xl border text-xs font-medium transition disabled:opacity-40 ${
                      autoRotate ? 'bg-silver text-bg border-silver' : 'border-border text-silver hover:border-silver/50'
                    }`}
                  >
                    {autoRotate ? 'Остановить' : 'Автоповорот'}
                  </button>
                </div>
                <div className="text-[10px] text-muted leading-relaxed text-right">
                  {effectiveMode === 'orbit'
                    ? ORBIT_META.dragHint
                    : (AXIS_META[effectiveMode]?.dragHint || 'Тяните мышью/пальцем или используйте ← →')}
                </div>
              </div>
            </div>
          )}

          {dimensions ? (
            <div className="rounded-2xl border border-border bg-panel p-4 space-y-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-sm font-semibold text-white">Размеры модели</div>
                  <div className="mt-0.5 text-[11px] text-muted leading-relaxed">
                    Габариты по осям исходной модели. Точные замеры на 3D-геометрии и линейка в защищённом режиме недоступны.
                  </div>
                </div>
                <div className="shrink-0 rounded-full border border-border bg-bg/40 px-2.5 py-1 text-[11px] font-semibold tabular-nums text-silver">
                  {formatDimension(dimensions.x)} × {formatDimension(dimensions.y)} × {formatDimension(dimensions.z)} мм
                </div>
              </div>
              <div className="grid grid-cols-3 gap-2">
                {[
                  { axis: 'x', label: 'X' },
                  { axis: 'y', label: 'Y' },
                  { axis: 'z', label: 'Z' },
                ].map(({ axis, label }) => (
                  <div key={axis} className="rounded-xl border border-border bg-bg/40 px-3 py-2">
                    <div className="text-[10px] uppercase tracking-wider text-muted">{label}</div>
                    <div className="mt-0.5 text-sm font-semibold tabular-nums text-silver">
                      {formatDimension(dimensions[axis])} мм
                    </div>
                  </div>
                ))}
              </div>
              {model?.stonesTable?.length > 0 && (
                <div className="text-[11px] leading-relaxed text-muted">
                  Размеры и количество камней — в таблице камней ниже.
                </div>
              )}
            </div>
          ) : null}

          {model?.stonesTable?.length > 0 && (
            <div className="rounded-xl border border-border bg-panel/70 p-3">
              <div className="text-[10px] uppercase tracking-wider text-muted mb-2">Камни (таблица размеров)</div>
              <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
                {model.stonesTable.map((row, index) => (
                  <div key={`${index}-${row.size}-${row.count}`} className="flex items-center justify-between gap-2 border-b border-border/40 py-1 last:border-0">
                    <span className="text-silver truncate">{row.size || '—'}</span>
                    <span className="text-text font-semibold tabular-nums">{row.count || '—'}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {!readOnlyPreview && (demoLink || onRequest3d) && (
            <div className="rounded-2xl border border-border bg-panel p-4">
              <div className="text-sm font-semibold text-white">Нужны правки на модели?</div>
              <p className="mt-1.5 text-xs text-muted leading-relaxed">
                В защищённом режиме 3D-геометрия не передаётся, поэтому оставить правку точкой нельзя.
                Нажмите кнопку — дизайнер получит запрос в кабинете и в Telegram (с кнопкой «Включить 3D-правки») и включит
                интерактивный 3D-режим с правками по этой же ссылке.
              </p>
              {demoLink ? (
                demoRequestNotice ? (
                  <div role="status" className="mt-3 rounded-xl border border-amber-400/30 bg-amber-400/10 px-3 py-2.5 text-xs text-amber-100 leading-relaxed">
                    Это демо-ссылка: запрос 3D-правок в ней отключён, чтобы пример оставался доступен всем.
                    На рабочей защищённой ссылке эта кнопка отправляет запрос дизайнеру — он приходит в кабинет и Telegram
                    с кнопкой возврата 3D по той же ссылке.
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={request3d}
                    className="mt-3 min-h-11 h-11 px-4 rounded-xl border border-sky-400/40 bg-sky-400/10 text-sky-100 text-xs font-semibold hover:bg-sky-400/15 transition inline-flex items-center justify-center gap-2"
                  >
                    <MessageIcon className="w-4 h-4" /> Запросить 3D-правки
                  </button>
                )
              ) : requestedLocal ? (
                <div role="status" className="mt-3 rounded-xl border border-emerald-400/30 bg-emerald-400/10 px-3 py-2.5 text-xs text-emerald-200 leading-relaxed">
                  Запрос отправлен дизайнеру. Когда он включит 3D-правки, страница обновится автоматически.
                </div>
              ) : (
                <button
                  type="button"
                  onClick={request3d}
                  disabled={requesting}
                  className="mt-3 min-h-11 h-11 px-4 rounded-xl border border-sky-400/40 bg-sky-400/10 text-sky-100 text-xs font-semibold hover:bg-sky-400/15 transition disabled:opacity-50 inline-flex items-center justify-center gap-2"
                >
                  {requesting ? <Spinner className="w-4 h-4" label="" /> : <MessageIcon className="w-4 h-4" />}
                  {requesting ? 'Отправляем…' : 'Запросить 3D-правки'}
                </button>
              )}
              {requestError && (
                <div role="alert" className="mt-2 text-[11px] text-danger leading-relaxed">{requestError}</div>
              )}
            </div>
          )}

          <div className="rounded-2xl border border-border bg-panel p-4 space-y-3">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="text-sm font-semibold text-white">Правки текстом</div>
                <p className="mt-1 text-xs text-muted leading-relaxed">
                  Опишите правку словами — дизайнер получит её в кабинете и в Telegram и сможет ответить здесь.
                  В защищённом режиме 3D-точки на модели и рисунки недоступны.
                </p>
              </div>
              {comments.length > 0 && (
                <span className="shrink-0 rounded-full border border-border bg-bg/40 px-2.5 py-1 text-[10px] text-silver">
                  {comments.length}
                </span>
              )}
            </div>
            {comments.length > 0 && (
              <div className="space-y-2">
                {comments.map((comment) => {
                  const author = comment.authorType === 'designer'
                    ? 'Дизайнер'
                    : (comment.authorName || 'Клиент')
                  return (
                    <div key={comment.id} className="rounded-xl border border-border bg-bg/40 px-3 py-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] text-muted">
                        <span className="font-semibold text-silver">{author}</span>
                        <span>
                          {comment.createdAt ? formatDate(comment.createdAt) : ''}
                          {comment.resolved ? ' · решено' : ''}
                        </span>
                      </div>
                      {comment.text && (
                        <p className="mt-1.5 whitespace-pre-wrap break-words text-xs leading-relaxed text-silver/90">
                          {comment.text}
                        </p>
                      )}
                      {comment.reply && (
                        <div className="mt-2 rounded-lg border border-silver/20 bg-silver/5 px-2.5 py-2">
                          <div className="text-[10px] uppercase tracking-wider text-muted">Ответ дизайнера</div>
                          <p className="mt-1 whitespace-pre-wrap break-words text-xs leading-relaxed text-silver">
                            {comment.reply}
                          </p>
                          {comment.repliedAt ? (
                            <div className="mt-1 text-[10px] text-muted">{formatDate(comment.repliedAt)}</div>
                          ) : null}
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            )}
            {readOnlyPreview ? (
              <div className="rounded-xl border border-border bg-bg/40 px-3.5 py-2.5 text-[11px] leading-relaxed text-muted">
                В предпросмотре отправка правок отключена — так ссылку видит клиент.
              </div>
            ) : demoLink ? (
              <div className="rounded-xl border border-amber-400/30 bg-amber-400/10 px-3.5 py-2.5 text-[11px] leading-relaxed text-amber-100">
                Это демо-ссылка: отправка правок в ней отключена. На рабочей защищённой ссылке текстовая правка уйдёт дизайнеру.
              </div>
            ) : (
              <form onSubmit={submitTextEdit} className="space-y-2">
                <label className="block">
                  <span className="mb-1.5 block text-[11px] uppercase tracking-wider text-muted">Текст правки</span>
                  <textarea
                    value={commentText}
                    onChange={(event) => {
                      setCommentText(event.target.value)
                      if (commentError) setCommentError('')
                      if (commentNotice) setCommentNotice('')
                    }}
                    rows={3}
                    maxLength={4000}
                    disabled={commentBusy}
                    placeholder="Например: уменьшите толщину шинки на 0,4 мм и добавьте каст под камень…"
                    className="w-full resize-y rounded-xl border border-border bg-bg px-3 py-2.5 text-base text-text placeholder:text-muted/60 outline-none transition focus:border-silver/60 focus:ring-1 focus:ring-silver/20 disabled:opacity-50 desktop:text-sm"
                  />
                </label>
                {commentError && (
                  <div role="alert" className="break-words text-[11px] leading-relaxed text-danger">{commentError}</div>
                )}
                {commentNotice && (
                  <div role="status" className="text-[11px] leading-relaxed text-emerald-300">{commentNotice}</div>
                )}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[10px] leading-relaxed text-muted">
                    {commentText.length}/4000 · правка появится у дизайнера в кабинете и Telegram
                  </span>
                  <button
                    type="submit"
                    disabled={commentBusy || !commentText.trim()}
                    className="min-h-11 h-11 px-4 rounded-xl bg-silver text-bg text-xs font-semibold transition hover:opacity-90 disabled:opacity-45 inline-flex items-center justify-center gap-2"
                  >
                    {commentBusy ? <Spinner className="h-4 w-4" label="" /> : <MessageIcon className="h-4 w-4" />}
                    {commentBusy ? 'Отправляем…' : 'Отправить правку'}
                  </button>
                </div>
              </form>
            )}
          </div>

          {shareActions && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-border bg-panel p-3">
              {onFinish && !demoLink && (
                <button
                  type="button"
                  onClick={() => setConfirmFinishOpen(true)}
                  disabled={finishing}
                  className="min-h-11 h-11 px-4 rounded-xl border border-emerald-400/40 text-emerald-200 text-xs font-semibold hover:bg-emerald-400/10 transition disabled:opacity-50 inline-flex items-center gap-2"
                >
                  <CheckIcon className="w-4 h-4" /> Всё готово
                </button>
              )}
              {onDeleteForMe && (
                <button
                  type="button"
                  onClick={() => setConfirmDeleteOpen(true)}
                  disabled={deleting}
                  className="min-h-11 h-11 px-4 rounded-xl border border-border text-muted hover:text-danger hover:border-danger/40 text-xs font-semibold transition disabled:opacity-50 inline-flex items-center gap-2"
                >
                  <TrashIcon className="w-4 h-4" /> Удалить модель у себя
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      <Modal
        open={confirmFinishOpen}
        onClose={finishing ? undefined : () => setConfirmFinishOpen(false)}
        title="Всё готово?"
        subtitle="Закрыть ссылку и отметить, что правки не нужны"
        footer={
          <div className="flex flex-col-reverse sm:flex-row gap-2">
            <button
              type="button"
              onClick={async () => {
                if (!onFinish) return
                await onFinish()
                setConfirmFinishOpen(false)
              }}
              disabled={finishing}
              className="w-full sm:flex-1 h-11 rounded-lg bg-danger text-white text-sm font-semibold hover:opacity-90 transition disabled:opacity-50 inline-flex items-center justify-center gap-2"
            >
              {finishing && <Spinner className="w-4 h-4" label="" />}
              Да, всё готово
            </button>
            <button
              type="button"
              onClick={() => setConfirmFinishOpen(false)}
              disabled={finishing}
              className="w-full sm:w-auto h-11 px-4 rounded-lg border border-border text-silver text-sm hover:border-silver/50 transition disabled:opacity-40"
            >
              Отмена
            </button>
          </div>
        }
      >
        <div className="space-y-3 text-sm text-muted leading-relaxed">
          <div className="rounded-xl border border-amber-400/35 bg-amber-400/10 px-3.5 py-3 text-xs text-amber-100">
            <b>Внимание:</b> после нажатия «Да, всё готово» эта ссылка будет удалена и перестанет открываться у вас и у других получателей.
          </div>
          <p>Дизайнер увидит отметку «Всё готово» в кабинете и аналитике.</p>
        </div>
      </Modal>

      <Modal
        open={confirmDeleteOpen}
        onClose={deleting ? undefined : () => setConfirmDeleteOpen(false)}
        title="Удалить модель у себя?"
        subtitle="У дизайнера копия останется"
        footer={
          <div className="flex gap-2">
            <button
              type="button"
              onClick={async () => {
                if (!onDeleteForMe) return
                await onDeleteForMe()
                setConfirmDeleteOpen(false)
              }}
              disabled={deleting}
              className="flex-1 h-11 rounded-lg bg-danger text-white text-sm font-semibold hover:opacity-90 inline-flex items-center justify-center gap-2 disabled:opacity-50"
            >
              {deleting && <Spinner className="w-4 h-4" label="" />} Удалить у себя
            </button>
            <button type="button" onClick={() => setConfirmDeleteOpen(false)} className="h-11 px-4 rounded-lg border border-border text-silver text-sm">
              Отмена
            </button>
          </div>
        }
      >
        <p className="text-sm text-muted leading-relaxed">
          В этом браузере модель больше не откроется, даже по новой ссылке. Чтобы посмотреть снова,
          откройте ссылку в другом браузере или очистите данные сайта.
        </p>
      </Modal>
    </main>
  )
}
