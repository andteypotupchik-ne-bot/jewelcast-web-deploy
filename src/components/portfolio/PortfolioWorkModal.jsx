import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader'
import Modal from '../ui/Modal'
import ConfirmDialog from '../ui/ConfirmDialog'
import { Spinner } from '../ui/Bits'
import { ArrowLeftIcon, CheckIcon, ShieldIcon, UploadIcon } from '../ui/icons'
import { api } from '../../api'
import { fileToBase64, prepareModelUpload } from '../../upload'
import {
  TURNTABLE_AXES,
  TURNTABLE_FRAMES,
  TURNTABLE_HEIGHT,
  TURNTABLE_ORBIT_PITCH,
  TURNTABLE_ORBIT_YAW,
  TURNTABLE_WIDTH,
  makeTurntableAllFrames,
} from '../../thumbnail'
import {
  preparePortfolioFrame,
  preparePortfolioImage,
  PORTFOLIO_IMAGE_ACCEPT,
  workImageSrc,
} from '../../portfolioImage'

const SWIPE_THRESHOLD = 40

const WATERMARK_ROWS = [
  [0, 1, 2],
  [1, 2, 0],
  [2, 0, 1],
  [1, 2, 0],
  [0, 1, 2],
]

function formatModalDate(value) {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' })
}

// CSS-водяной знак поверх каждого изображения: защита в глубину,
// даже если в самом файле метка уже впечатана.
export function PortfolioWatermark({ prominent = false }) {
  return (
    <div
      aria-hidden="true"
      data-portfolio-watermark=""
      className="pointer-events-none absolute inset-0 select-none overflow-hidden"
    >
      <div
        style={{ transform: 'translate(-50%, -50%) rotate(-28deg)' }}
        className="absolute left-1/2 top-1/2 flex h-[175%] w-[175%] flex-col justify-around gap-4 opacity-[0.14]"
      >
        {WATERMARK_ROWS.map((row, rowIndex) => (
          <div key={rowIndex} className="flex items-center justify-around gap-4">
            {row.map((_, cellIndex) => (
              <span
                key={`${rowIndex}-${cellIndex}`}
                className={`whitespace-nowrap font-extrabold uppercase tracking-[0.18em] text-white [text-shadow:0_1px_2px_rgba(0,0,0,0.45)] ${
                  prominent ? 'text-lg md:text-2xl' : 'text-[10px] xs:text-xs sm:text-sm'
                }`}
              >
                JewelCast
              </span>
            ))}
          </div>
        ))}
      </div>
      <span
        className={`absolute bottom-2 right-2 max-w-[calc(100%_-_1rem)] truncate rounded-md border border-white/25 bg-black/70 font-semibold tracking-wide text-white shadow-sm ${
          prominent ? 'px-2.5 py-1 text-xs md:text-sm' : 'px-1.5 py-0.5 text-[9px] xs:text-[10px]'
        }`}
      >
        JewelCast<span className="hidden xs:inline"> · jewelcast.by</span>
      </span>
    </div>
  )
}

function PortfolioLightboxContent({ works, index, designerName, onClose, onNavigate }) {
  const [uncontrolledIndex, setUncontrolledIndex] = useState(index)
  const dragRef = useRef(null)
  const preloadRef = useRef([])
  const count = works.length
  const controlled = typeof onNavigate === 'function'
  const rawIndex = controlled ? index : uncontrolledIndex
  const safeIndex = Math.max(0, Math.min(count - 1, Number.isFinite(rawIndex) ? rawIndex : 0))
  const work = works[safeIndex] || works[0] || null
  const currentSrc = workImageSrc(work)
  const canNavigate = count > 1

  const goPrev = () => {
    if (!canNavigate || count < 1) return
    const nextIndex = (safeIndex - 1 + count) % count
    if (controlled) onNavigate(nextIndex)
    else setUncontrolledIndex(nextIndex)
  }
  const goNext = () => {
    if (!canNavigate || count < 1) return
    const nextIndex = (safeIndex + 1) % count
    if (controlled) onNavigate(nextIndex)
    else setUncontrolledIndex(nextIndex)
  }

  useEffect(() => {
    dragRef.current = null
  }, [work?.id])

  // Предзагружаем соседние работы, чтобы листание было мгновенным.
  useEffect(() => {
    if (!canNavigate) {
      preloadRef.current = []
      return undefined
    }
    const neighbors = [
      works[(safeIndex - 1 + count) % count],
      works[(safeIndex + 1) % count],
    ]
    const sources = [...new Set(
      neighbors
        .map((item) => workImageSrc(item))
        .filter((src) => src && src !== currentSrc),
    )]
    preloadRef.current = sources.map((src) => {
      const image = new Image()
      image.decoding = 'async'
      image.src = src
      return image
    })
    return () => {
      preloadRef.current = []
    }
  }, [canNavigate, count, safeIndex, currentSrc, works])

  useEffect(() => {
    if (!canNavigate) return undefined
    const handleKeyDown = (event) => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return
      const target = event.target
      if (target && typeof target.closest === 'function' && target.closest('input, textarea, select, [contenteditable="true"]')) {
        return
      }
      if (event.key === 'ArrowLeft') {
        event.preventDefault()
        const nextIndex = (safeIndex - 1 + count) % count
        if (controlled) onNavigate(nextIndex)
        else setUncontrolledIndex(nextIndex)
      } else if (event.key === 'ArrowRight') {
        event.preventDefault()
        const nextIndex = (safeIndex + 1) % count
        if (controlled) onNavigate(nextIndex)
        else setUncontrolledIndex(nextIndex)
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [canNavigate, controlled, count, onNavigate, safeIndex])

  if (!work) return null

  const title = String(work.title || '').trim()
  const dateLabel = formatModalDate(work.createdAt)
  const imageAlt = title
    ? `Работа «${title}»${designerName ? ` — ${designerName}` : ''}`
    : designerName
      ? `Работа дизайнера ${designerName}`
      : 'Работа дизайнера'

  const handlePointerDown = (event) => {
    if (!canNavigate) return
    if (event.pointerType === 'mouse' && event.button !== 0) return
    const target = event.target
    if (target && typeof target.closest === 'function' && target.closest('button, a')) return
    dragRef.current = { x: event.clientX, y: event.clientY, pointerId: event.pointerId }
    try {
      if (typeof event.currentTarget.setPointerCapture === 'function') {
        event.currentTarget.setPointerCapture(event.pointerId)
      }
    } catch {
      // Захват указателя не критичен для свайпа.
    }
  }

  const handlePointerUp = (event) => {
    const start = dragRef.current
    if (!start || start.pointerId !== event.pointerId) return
    dragRef.current = null
    const dx = event.clientX - start.x
    const dy = event.clientY - start.y
    if (Math.abs(dx) < SWIPE_THRESHOLD || Math.abs(dx) <= Math.abs(dy) * 1.15) return
    if (dx < 0) goNext()
    else goPrev()
  }

  const handlePointerCancel = (event) => {
    if (dragRef.current?.pointerId === event.pointerId) dragRef.current = null
  }

  return (
    <Modal open onClose={onClose} title="Работа из портфолио" width="max-w-5xl">
      <figure className="min-w-0">
        <div
          className="relative select-none overflow-hidden rounded-xl border border-border bg-black/70"
          style={{ touchAction: 'pan-y' }}
          onPointerDown={handlePointerDown}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerCancel}
        >
          <img
            key={work.id || safeIndex}
            src={currentSrc}
            alt={imageAlt}
            className="mx-auto block max-h-[60vh] w-full object-contain"
            decoding="async"
            draggable={false}
          />
          <PortfolioWatermark prominent />
          <span
            aria-live="polite"
            aria-atomic="true"
            className="pointer-events-none absolute left-2 top-2 inline-flex items-center rounded-full border border-white/20 bg-black/70 px-2.5 py-1 text-[11px] font-medium text-white/95"
          >
            {safeIndex + 1} / {count}
          </span>
          <button
            type="button"
            onClick={goPrev}
            disabled={!canNavigate}
            aria-label="Предыдущая работа"
            title="Предыдущая работа"
            className="absolute left-2 top-1/2 z-10 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full border border-white/25 bg-black/70 text-white shadow-lg transition hover:border-white/50 hover:bg-black/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-silver/70 disabled:cursor-default disabled:opacity-40 disabled:hover:border-white/25 disabled:hover:bg-black/70"
          >
            <ArrowLeftIcon className="h-5 w-5" />
          </button>
          <button
            type="button"
            onClick={goNext}
            disabled={!canNavigate}
            aria-label="Следующая работа"
            title="Следующая работа"
            className="absolute right-2 top-1/2 z-10 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full border border-white/25 bg-black/70 text-white shadow-lg transition hover:border-white/50 hover:bg-black/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-silver/70 disabled:cursor-default disabled:opacity-40 disabled:hover:border-white/25 disabled:hover:bg-black/70"
          >
            <ArrowLeftIcon className="h-5 w-5 rotate-180" />
          </button>
        </div>
        <figcaption className="mt-4 min-w-0">
          <h3 className="break-words text-base font-bold text-white md:text-lg">{title || 'Без названия'}</h3>
          {work.description ? (
            <p className="mt-2 whitespace-pre-line break-words text-sm leading-relaxed text-silver/90">
              {work.description}
            </p>
          ) : null}
          {(designerName || dateLabel) && (
            <div className="mt-3 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-muted">
              {designerName ? <span className="break-words">Дизайнер: {designerName}</span> : null}
              {dateLabel ? <span>{dateLabel}</span> : null}
            </div>
          )}
        </figcaption>
        {canNavigate && (
          <div className="mt-3 text-center text-[11px] leading-relaxed text-muted">
            Листайте свайпом, кнопками или клавишами ← →
          </div>
        )}
      </figure>
    </Modal>
  )
}

export function PortfolioLightboxModal({ open, works, work, index, designerName, onClose, onNavigate }) {
  if (!open) return null
  const gallery = Array.isArray(works) && works.length > 0
    ? works.filter((item) => item && typeof item === 'object')
    : (work ? [work] : [])
  if (gallery.length === 0) return null
  let activeIndex = Number.isInteger(index) ? index : -1
  if (activeIndex < 0 || activeIndex >= gallery.length) {
    activeIndex = work ? gallery.findIndex((item) => item.id === work.id) : 0
    if (activeIndex < 0) activeIndex = 0
  }
  return (
    <PortfolioLightboxContent
      works={gallery}
      index={activeIndex}
      designerName={designerName || ''}
      onClose={onClose}
      onNavigate={onNavigate}
    />
  )
}

const FRAME_GROUP_META = {
  orbit: { label: 'Свободный', hint: 'Поворот и наклон одновременно' },
  y: { label: 'Оборот', hint: 'Вращение вокруг вертикали' },
  x: { label: 'Наклон', hint: 'Вид сверху и снизу' },
  z: { label: 'Поворот', hint: 'В плоскости экрана' },
}

function modelFrameLabel(axis, index, yaw) {
  if (axis !== 'orbit') return `${FRAME_GROUP_META[axis]?.label || axis} ${index + 1}`
  if (!yaw) return `Свободный ${index + 1}`
  const pitchIndex = Math.floor(index / yaw)
  const yawIndex = index % yaw
  return `Свободный ${pitchIndex + 1}×${yawIndex + 1}`
}

function buildWorkTitle(baseTitle, frameLabel, multiple) {
  const base = String(baseTitle || '').trim().slice(0, 80) || 'Работа'
  if (!multiple) return base
  const suffix = ` · ${frameLabel || 'кадр'}`
  return `${base.slice(0, Math.max(1, 80 - suffix.length))}${suffix}`
}

function describePortfolioUploadError(error, fallback) {
  const message = typeof error?.message === 'string' ? error.message.trim() : ''
  const status = Number(error?.status)
  if (status === 401) return 'Сессия истекла — войдите заново'
  if (status === 403) return message || 'Недостаточно прав для этого действия'
  if (status === 413) return message || 'Недостаточно места в хранилище'
  if (status === 429) return message || 'Слишком много запросов. Попробуйте позже.'
  return message || fallback
}

function PortfolioUploadContent({ onClose, onUpload, onUploadMany, initialModelId = '', count, limit, works = [], maxPerModel = 10 }) {
  const [source, setSource] = useState(initialModelId ? 'model' : 'file')
  // ---- вкладка «Файл» ----
  const [prepared, setPrepared] = useState(null)
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [preparing, setPreparing] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const fileInputRef = useRef(null)
  const titleRef = useRef(null)
  const sessionRef = useRef(0)

  // ---- вкладка «Из модели» ----
  const [models, setModels] = useState([])
  const [modelsLoaded, setModelsLoaded] = useState(false)
  const [modelsLoading, setModelsLoading] = useState(false)
  const [modelsError, setModelsError] = useState('')
  const modelsLoadingRef = useRef(false)
  const [selectedModelId, setSelectedModelId] = useState(initialModelId || '')
  const [frames, setFrames] = useState(null)
  const [frameTab, setFrameTab] = useState('orbit')
  const [selectedKeys, setSelectedKeys] = useState([])
  const [framesBusy, setFramesBusy] = useState(false)
  const [framesPhase, setFramesPhase] = useState('')
  const [framesError, setFramesError] = useState('')
  const framesSeqRef = useRef(0)
  const initialModelAppliedRef = useRef(false)
  const [batchTitle, setBatchTitle] = useState('')
  const [batchDescription, setBatchDescription] = useState('')

  // ---- загрузка модели прямо из портфолио ----
  const [uploadOpen, setUploadOpen] = useState(false)
  const [uploadPrepared, setUploadPrepared] = useState(null)
  const [uploadName, setUploadName] = useState('')
  const [uploadPreparing, setUploadPreparing] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [allowDownloads, setAllowDownloads] = useState(false)
  const [confirmDownloads, setConfirmDownloads] = useState(false)
  const [uploadError, setUploadError] = useState('')
  const [uploadNotice, setUploadNotice] = useState('')
  const modelFileInputRef = useRef(null)
  const uploadSessionRef = useRef(0)

  const aliveRef = useRef(true)
  const formId = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const inputId = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const safeCount = Math.max(0, Number(count) || 0)
  const safeLimit = Math.max(1, Number(limit) || 100)
  const perModelLimit = Math.max(1, Number(maxPerModel) || 10)
  const remaining = Math.max(0, safeLimit - safeCount)
  const modelWorksUsed = selectedModelId
    ? works.filter((work) => work?.sourceModelId === selectedModelId).length
    : 0
  const modelRemaining = selectedModelId ? Math.max(0, perModelLimit - modelWorksUsed) : perModelLimit
  const selectionLimit = Math.min(remaining, modelRemaining)
  const atLimit = safeCount >= safeLimit
  const selectedModel = useMemo(
    () => models.find((model) => model.id === selectedModelId) || null,
    [models, selectedModelId],
  )
  const flatFrames = useMemo(() => {
    if (!frames?.groups) return []
    const list = []
    for (const axis of ['y', 'x', 'z', 'orbit']) {
      for (const frame of frames.groups[axis] || []) list.push(frame)
    }
    return list
  }, [frames])
  const frameByKey = useMemo(() => new Map(flatFrames.map((frame) => [frame.key, frame])), [flatFrames])
  const selectedFrames = useMemo(
    () => selectedKeys.map((key) => frameByKey.get(key)).filter(Boolean).sort((a, b) => a.flat - b.flat),
    [selectedKeys, frameByKey],
  )
  const busy = preparing || submitting || framesBusy || uploadPreparing || uploading
  const fileBusy = preparing || submitting
  const modalBusy = submitting || framesBusy || uploading

  useEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
      sessionRef.current += 1
      framesSeqRef.current += 1
      uploadSessionRef.current += 1
    }
  }, [])

  const loadModels = useCallback(async () => {
    if (modelsLoadingRef.current) return
    modelsLoadingRef.current = true
    setModelsLoading(true)
    setModelsError('')
    try {
      const data = await api.listModels()
      if (!aliveRef.current) return
      const list = Array.isArray(data?.models) ? data.models : []
      setModels(list)
      setModelsLoaded(true)
    } catch (err) {
      if (!aliveRef.current) return
      setModelsError(describePortfolioUploadError(err, 'Не удалось загрузить список моделей'))
    } finally {
      modelsLoadingRef.current = false
      if (aliveRef.current) setModelsLoading(false)
    }
  }, [])

  useEffect(() => {
    if (source === 'model' && !modelsLoaded && !modelsLoadingRef.current && !modelsError) {
      void loadModels()
    }
  }, [source, modelsLoaded, modelsError, loadModels])

  const pickImage = async (event) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file || fileBusy || atLimit) return
    const session = sessionRef.current + 1
    sessionRef.current = session
    setError('')
    setPrepared(null)
    setPreparing(true)
    try {
      const result = await preparePortfolioImage(file)
      if (!aliveRef.current || session !== sessionRef.current) return
      setPrepared(result)
    } catch (err) {
      if (!aliveRef.current || session !== sessionRef.current) return
      setError(err?.message || 'Не удалось подготовить изображение')
    } finally {
      if (aliveRef.current && session === sessionRef.current) setPreparing(false)
    }
  }

  const submitFile = async (event) => {
    event.preventDefault()
    if (fileBusy) return
    if (atLimit) {
      setError(`Достигнут лимит: можно загрузить не больше ${safeLimit} работ. Удалите одну работу, чтобы добавить новую.`)
      return
    }
    if (!prepared) {
      setError('Сначала выберите изображение для работы')
      return
    }
    const cleanTitle = title.trim()
    if (!cleanTitle) {
      setError('Укажите название работы')
      titleRef.current?.focus()
      return
    }
    if (cleanTitle.length > 80) {
      setError('Название должно быть не длиннее 80 символов')
      return
    }
    const cleanDescription = description.trim()
    if (cleanDescription.length > 400) {
      setError('Описание должно быть не длиннее 400 символов')
      return
    }

    setError('')
    setSubmitting(true)
    try {
      await onUpload({
        imageDataUrl: prepared.dataUrl,
        title: cleanTitle,
        description: cleanDescription,
        width: prepared.width,
        height: prepared.height,
      })
      if (!aliveRef.current) return
      onClose?.()
    } catch (err) {
      if (!aliveRef.current) return
      setError(err?.message || 'Не удалось загрузить работу')
    } finally {
      if (aliveRef.current) setSubmitting(false)
    }
  }

  const loadModelFrames = async (model) => {
    if (!model?.id) return
    const seq = ++framesSeqRef.current
    setFramesBusy(true)
    setFramesPhase('Читаем геометрию модели…')
    setFramesError('')
    setFrames(null)
    setSelectedKeys([])
    setFrameTab('orbit')
    try {
      const response = await fetch(`/api/models/${encodeURIComponent(model.id)}/model`, {
        credentials: 'include',
      })
      if (!response.ok) {
        let message = 'Не удалось прочитать модель для кадров'
        try {
          const data = await response.json()
          if (data?.message) message = data.message
        } catch {
          // оставляем общий текст
        }
        throw new Error(message)
      }
      const buffer = await response.arrayBuffer()
      if (!aliveRef.current || seq !== framesSeqRef.current) return
      setFramesPhase('Готовим 108 чистых 2D-кадров…')
      // Даём браузеру отрисовать индикатор перед синхронным WebGL-рендером.
      await new Promise((resolve) => setTimeout(resolve, 40))
      if (!aliveRef.current || seq !== framesSeqRef.current) return
      const geometry = new STLLoader().parse(buffer)
      let sets = {}
      try {
        if (!geometry?.attributes?.position?.count) throw new Error('В модели нет геометрии')
        sets = makeTurntableAllFrames(geometry, '#C0C5CE', {
          count: TURNTABLE_FRAMES,
          width: TURNTABLE_WIDTH,
          height: TURNTABLE_HEIGHT,
          protected: false,
        })
      } finally {
        geometry?.dispose?.()
      }
      if (!aliveRef.current || seq !== framesSeqRef.current) return
      const groups = {}
      let flat = 0
      for (const axis of TURNTABLE_AXES) {
        const list = Array.isArray(sets?.[axis]) ? sets[axis] : []
        if (list.length < 8) throw new Error('Браузер не смог отрисовать 2D-кадры (проверьте WebGL)')
        groups[axis] = list.map((url, index) => ({
          key: `${axis}:${index}`,
          url,
          group: axis,
          index,
          flat: flat + index,
          label: modelFrameLabel(axis, index, 0),
        }))
        flat += list.length
      }
      const yaw = Number(sets?.orbitMeta?.yaw) || TURNTABLE_ORBIT_YAW
      const pitch = Number(sets?.orbitMeta?.pitch) || TURNTABLE_ORBIT_PITCH
      const orbitList = Array.isArray(sets?.orbit) ? sets.orbit : []
      if (orbitList.length !== yaw * pitch) throw new Error('Браузер не смог отрисовать свободный обзор')
      groups.orbit = orbitList.map((url, index) => ({
        key: `orbit:${index}`,
        url,
        group: 'orbit',
        index,
        flat: flat + index,
        label: modelFrameLabel('orbit', index, yaw),
      }))
      setFrames({
        groups,
        width: TURNTABLE_WIDTH,
        height: TURNTABLE_HEIGHT,
        yaw,
        pitch,
        count: flat + orbitList.length,
      })
    } catch (err) {
      if (!aliveRef.current || seq !== framesSeqRef.current) return
      setFramesError(err?.message || 'Не удалось подготовить кадры модели')
    } finally {
      if (aliveRef.current && seq === framesSeqRef.current) {
        setFramesBusy(false)
        setFramesPhase('')
      }
    }
  }

  useEffect(() => {
    if (!initialModelId || initialModelAppliedRef.current || !modelsLoaded) return
    initialModelAppliedRef.current = true
    const model = models.find((item) => item.id === initialModelId)
    if (model) {
      setSource('model')
      setSelectedModelId(model.id)
      void loadModelFrames(model)
    } else {
      setFramesError('Модель не найдена — выберите другую из списка')
    }
  }, [initialModelId, modelsLoaded, models, loadModelFrames])

  const selectModel = (model) => {
    if (busy || !model?.id) return
    setError('')
    setUploadNotice('')
    setSelectedModelId(model.id)
    void loadModelFrames(model)
  }

  const clearSelectedModel = () => {
    if (framesBusy) return
    setSelectedModelId('')
    setFrames(null)
    setSelectedKeys([])
    setFramesError('')
    setUploadNotice('')
  }

  const toggleFrame = (frame) => {
    if (!frame || busy || atLimit) return
    setError('')
    setSelectedKeys((current) => {
      if (current.includes(frame.key)) return current.filter((key) => key !== frame.key)
      if (current.length >= selectionLimit) return current
      return [...current, frame.key]
    })
  }

  const pickModelFile = async (event) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file || busy) return
    const session = uploadSessionRef.current + 1
    uploadSessionRef.current = session
    setUploadError('')
    setUploadNotice('')
    setUploadPrepared(null)
    if (!file.name?.toLowerCase().endsWith('.stl')) {
      setUploadError('Поддерживаются только STL-файлы')
      return
    }
    setUploadPreparing(true)
    try {
      const result = await prepareModelUpload(file, { withThumbnail: true })
      if (!aliveRef.current || session !== uploadSessionRef.current) return
      setUploadPrepared(result)
      setUploadName(result.name || '')
      setAllowDownloads(false)
      setConfirmDownloads(false)
    } catch (err) {
      if (!aliveRef.current || session !== uploadSessionRef.current) return
      setUploadError(describePortfolioUploadError(err, 'Не удалось прочитать STL'))
    } finally {
      if (aliveRef.current && session === uploadSessionRef.current) setUploadPreparing(false)
    }
  }

  const resetUploadForm = () => {
    uploadSessionRef.current += 1
    setUploadPrepared(null)
    setUploadName('')
    setUploadPreparing(false)
    setAllowDownloads(false)
    setConfirmDownloads(false)
    setUploadError('')
  }

  const createModelFromPortfolio = async () => {
    if (!uploadPrepared || uploading || busy) return
    if (allowDownloads && !confirmDownloads) {
      setUploadError('Подтвердите предупреждение о скачивании исходной геометрии или запретите скачивание.')
      return
    }
    const cleanName = uploadName.trim().slice(0, 160) || uploadPrepared.name || 'Без названия'
    setUploading(true)
    setUploadError('')
    setUploadNotice('')
    try {
      let payload
      let config = null
      try {
        config = await api.getConfig()
      } catch {
        config = null
      }
      if (config?.uploads?.direct) {
        const presigned = await api.request('/api/uploads/presign', {
          method: 'POST',
          body: { fileName: uploadPrepared.fileName, size: uploadPrepared.file.size },
        })
        if (!presigned?.uploadUrl || !presigned?.key) throw new Error('Сервер не вернул адрес для загрузки файла')
        const putResponse = await fetch(presigned.uploadUrl, {
          method: 'PUT',
          headers: presigned.headers || { 'Content-Type': 'model/stl' },
          body: uploadPrepared.file,
        })
        if (!putResponse.ok) throw new Error('Не удалось загрузить файл в хранилище')
        payload = {
          name: cleanName,
          fileName: uploadPrepared.fileName,
          directKey: presigned.key,
          thumbnail: uploadPrepared.thumbnail,
          stats: uploadPrepared.stats,
          meshCheck: uploadPrepared.meshCheck,
          parts: [],
        }
      } else {
        const dataBase64 = await fileToBase64(uploadPrepared.file)
        payload = {
          name: cleanName,
          fileName: uploadPrepared.fileName,
          dataBase64,
          thumbnail: uploadPrepared.thumbnail,
          stats: uploadPrepared.stats,
          meshCheck: uploadPrepared.meshCheck,
          parts: [],
        }
      }
      const createdResponse = await api.request('/api/models', { method: 'POST', body: payload })
      const created = createdResponse?.model
      if (!created?.id) throw new Error('Сервер не вернул данные модели')
      let linkWarning = ''
      try {
        await api.request(`/api/models/${encodeURIComponent(created.id)}/share`, {
          method: 'POST',
          body: { downloadsDisabled: !allowDownloads, strictMode: false },
        })
      } catch (err) {
        linkWarning = describePortfolioUploadError(err, 'не удалось создать ссылку')
      }
      if (!aliveRef.current) return
      setModels((current) => [created, ...current.filter((item) => item.id !== created.id)])
      setModelsLoaded(true)
      setModelsError('')
      setUploadOpen(false)
      resetUploadForm()
      setSelectedModelId(created.id)
      setUploadNotice(linkWarning
        ? `Модель «${created.name}» загружена в библиотеку без публичной ссылки (${linkWarning}). Кадры для портфолио можно выбрать ниже.`
        : allowDownloads
          ? `Модель «${created.name}» загружена, публичная ссылка разрешает скачивание STL и техкарты. Кадры для портфолио — ниже.`
          : `Модель «${created.name}» загружена, публичная ссылка создана без скачивания. Кадры для портфолио — ниже.`)
      void loadModelFrames(created)
    } catch (err) {
      if (!aliveRef.current) return
      setUploadError(describePortfolioUploadError(err, 'Не удалось загрузить модель'))
    } finally {
      if (aliveRef.current) setUploading(false)
    }
  }

  const submitModelFrames = async () => {
    if (busy || submitting) return
    if (typeof onUploadMany !== 'function') {
      setError('Пакетное добавление работ пока недоступно')
      return
    }
    if (selectedFrames.length === 0) {
      setError('Выберите хотя бы один кадр')
      return
    }
    if (selectedFrames.length > selectionLimit) {
      setError(selectionLimit > 0
        ? `Можно добавить ещё ${selectionLimit} фото (до ${perModelLimit} фото с одной модели)`
        : `С этой модели уже добавлено ${modelWorksUsed} фото — лимит ${perModelLimit} на одну модель`)
      return
    }
    const cleanDescription = batchDescription.trim().slice(0, 400)
    setError('')
    setSubmitting(true)
    try {
      const processed = []
      for (const frame of selectedFrames) {
        if (!aliveRef.current) return
        const result = await preparePortfolioFrame(frame.url)
        processed.push(result)
      }
      const multiple = selectedFrames.length > 1
      const baseTitle = batchTitle.trim() || selectedModel?.name || 'Работа'
      const items = processed.map((image, index) => ({
        imageDataUrl: image.dataUrl,
        width: image.width,
        height: image.height,
        title: buildWorkTitle(baseTitle, selectedFrames[index]?.label, multiple),
        description: cleanDescription,
        ...(selectedModelId ? { sourceModelId: selectedModelId } : {}),
      }))
      await onUploadMany(items)
      if (!aliveRef.current) return
      onClose?.()
    } catch (err) {
      if (!aliveRef.current) return
      setError(describePortfolioUploadError(err, 'Не удалось добавить выбранные кадры'))
    } finally {
      if (aliveRef.current) setSubmitting(false)
    }
  }

  const activeGroup = frames?.groups?.[frameTab] || frames?.groups?.orbit || []
  const atBatchSelectionLimit = selectedFrames.length >= selectionLimit

  return (
    <Modal
      open
      onClose={modalBusy ? undefined : onClose}
      title="Новая работа"
      subtitle={source === 'file'
        ? `Водяной знак JewelCast добавляется автоматически · ${Math.min(safeCount, safeLimit)} из ${safeLimit}`
        : `До ${selectionLimit} фото с этой модели (лимит ${perModelLimit} на модель) · всего ${Math.min(safeCount, safeLimit)} из ${safeLimit}`}
      width="max-w-4xl"
      busy={busy}
      footer={
        <div className="flex flex-col-reverse gap-2 xs:flex-row">
          <button
            type="button"
            onClick={onClose}
            disabled={modalBusy}
            className="h-11 w-full shrink-0 rounded-lg border border-border px-4 text-sm text-silver transition hover:border-silver/50 xs:w-auto"
          >
            Отмена
          </button>
          {source === 'file' ? (
            <button
              type="submit"
              form={formId}
              disabled={fileBusy || atLimit}
              className="inline-flex h-11 w-full shrink-0 items-center justify-center gap-2 rounded-lg bg-silver text-sm font-semibold text-bg transition hover:opacity-90 disabled:opacity-50 xs:flex-1"
            >
              {fileBusy ? <Spinner className="h-4 w-4" /> : null}
              {submitting ? 'Загружаем…' : preparing ? 'Готовим изображение…' : 'Опубликовать работу'}
            </button>
          ) : (
            <button
              type="button"
              onClick={() => { void submitModelFrames() }}
              disabled={busy || !frames || selectedFrames.length === 0 || atLimit || selectionLimit <= 0}
              className="inline-flex h-11 w-full shrink-0 items-center justify-center gap-2 rounded-lg bg-silver text-sm font-semibold text-bg transition hover:opacity-90 disabled:opacity-50 xs:flex-1"
            >
              {submitting || framesBusy ? <Spinner className="h-4 w-4" /> : null}
              {framesBusy
                ? 'Готовим кадры…'
                : submitting
                  ? 'Добавляем…'
                  : `Добавить выбранные${selectedFrames.length ? ` (${selectedFrames.length})` : ''}`}
            </button>
          )}
        </div>
      }
    >
      <div className="space-y-4">
        <div role="tablist" aria-label="Источник работы" className="grid grid-cols-2 gap-2">
          {[
            { id: 'file', label: 'Файл изображения' },
            { id: 'model', label: 'Из модели' },
          ].map((tab) => {
            const active = source === tab.id
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => {
                  if (busy || modalBusy) return
                  setSource(tab.id)
                  setError('')
                }}
                disabled={modalBusy}
                className={`min-h-11 rounded-xl border px-3 text-xs font-semibold transition disabled:opacity-50 ${
                  active
                    ? 'border-silver bg-silver/10 text-silver'
                    : 'border-border bg-panel/40 text-muted hover:border-silver/50 hover:text-silver'
                }`}
              >
                {tab.label}
              </button>
            )
          })}
        </div>

        {atLimit && (
          <div role="alert" className="rounded-lg border border-amber-400/30 bg-amber-400/10 px-3.5 py-2.5 text-xs leading-relaxed text-amber-100">
            Достигнут лимит: в портфолио можно добавить не больше {safeLimit} работ. Удалите одну работу, чтобы добавить новую.
          </div>
        )}

        {source === 'file' ? (
          <form id={formId} onSubmit={submitFile} noValidate className="space-y-4">
            <div>
              <label htmlFor={inputId} className="sr-only">Изображение работы</label>
              <input
                ref={fileInputRef}
                id={inputId}
                type="file"
                accept={PORTFOLIO_IMAGE_ACCEPT}
                onChange={pickImage}
                disabled={fileBusy || atLimit}
                tabIndex={-1}
                className="sr-only"
              />

              {prepared ? (
                <div className="space-y-2">
                  <div className="relative overflow-hidden rounded-xl border border-border bg-black/70">
                    <img
                      src={prepared.dataUrl}
                      alt="Предпросмотр работы с водяным знаком JewelCast"
                      className="mx-auto block max-h-72 w-full object-contain"
                    />
                    <PortfolioWatermark prominent />
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] leading-relaxed text-muted">
                      {prepared.width} × {prepared.height} px · JPEG · водяной знак JewelCast
                    </span>
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      disabled={fileBusy || atLimit}
                      className="h-11 rounded-lg border border-border px-3 text-xs font-medium text-silver transition hover:border-silver/50 disabled:opacity-40"
                    >
                      Заменить изображение
                    </button>
                  </div>
                </div>
              ) : (
                <div className="rounded-2xl border border-dashed border-border bg-bg/40 px-4 py-6 text-center">
                  <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full border border-border bg-panel text-silver">
                    {preparing ? <Spinner className="h-5 w-5" /> : <UploadIcon className="h-5 w-5" />}
                  </div>
                  <div className="mt-3 text-sm font-semibold text-white">
                    {preparing ? 'Готовим изображение…' : 'Выберите рендер или фотографию'}
                  </div>
                  <p className="mx-auto mt-1.5 max-w-md text-xs leading-relaxed text-muted">
                    JPEG, PNG или WebP до 12 МБ. Уменьшим до 1600 px по большей стороне, впечатаем водяной знак JewelCast и сохраним в JPEG.
                  </p>
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={fileBusy || atLimit}
                    className="mt-4 inline-flex h-11 items-center justify-center gap-2 rounded-xl border border-silver/30 bg-silver/10 px-4 text-xs font-semibold text-silver transition hover:bg-silver/15 disabled:opacity-50"
                  >
                    {preparing ? <Spinner className="h-4 w-4" /> : <UploadIcon className="h-4 w-4" />}
                    {preparing ? 'Подождите…' : 'Выбрать изображение'}
                  </button>
                </div>
              )}
            </div>

            <label className="block">
              <span className="mb-1.5 flex items-center justify-between gap-2 text-[11px] uppercase tracking-wider text-muted">
                <span>Название</span>
                <span>{title.length}/80</span>
              </span>
              <input
                ref={titleRef}
                value={title}
                onChange={(event) => {
                  setTitle(event.target.value)
                  if (error) setError('')
                }}
                maxLength={80}
                disabled={fileBusy}
                placeholder="Например, Кольцо «Аврора»"
                className="h-11 w-full rounded-lg border border-border bg-bg px-3.5 text-base text-text placeholder:text-muted/60 outline-none transition focus:border-silver/60 focus:ring-1 focus:ring-silver/20 disabled:opacity-50 desktop:text-sm"
              />
            </label>

            <label className="block">
              <span className="mb-1.5 flex items-center justify-between gap-2 text-[11px] uppercase tracking-wider text-muted">
                <span>
                  Описание <span className="normal-case tracking-normal">(необязательно)</span>
                </span>
                <span>{description.length}/400</span>
              </span>
              <textarea
                value={description}
                onChange={(event) => {
                  setDescription(event.target.value)
                  if (error) setError('')
                }}
                rows={3}
                maxLength={400}
                disabled={fileBusy}
                placeholder="Материалы, идея, размеры или особенности работы…"
                className="w-full resize-y rounded-lg border border-border bg-bg px-3.5 py-2.5 text-base text-text placeholder:text-muted/60 outline-none transition focus:border-silver/60 focus:ring-1 focus:ring-silver/20 disabled:opacity-50 desktop:text-sm"
              />
            </label>
          </form>
        ) : (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-[11px] leading-relaxed text-muted">
                Кадры из модели в выборе показываются <span className="text-silver">чистыми, без шума и водяных знаков</span>.
                При добавлении в портфолио на каждое фото впечатывается водяной знак JewelCast.
              </div>
              <button
                type="button"
                onClick={() => {
                  if (busy) return
                  setUploadOpen((value) => !value)
                  setUploadError('')
                  setUploadNotice('')
                }}
                disabled={busy || atLimit}
                className="min-h-11 h-11 shrink-0 rounded-xl border border-silver/30 bg-silver/10 px-3.5 text-xs font-semibold text-silver transition hover:bg-silver/15 disabled:opacity-40"
              >
                {uploadOpen ? 'Скрыть загрузку' : 'Загрузить модель'}
              </button>
            </div>

            {uploadNotice && (
              <div role="status" className="rounded-xl border border-sky-400/30 bg-sky-400/10 px-3.5 py-2.5 text-[11px] leading-relaxed text-sky-100">
                {uploadNotice}
              </div>
            )}

            {uploadOpen && (
              <div className="rounded-2xl border border-border bg-bg/40 p-3.5 space-y-3">
                <div className="flex items-center gap-2">
                  <ShieldIcon className="h-4 w-4 shrink-0 text-silver" />
                  <div className="text-xs font-semibold text-text">Загрузить модель прямо здесь</div>
                </div>
                <p className="text-[11px] leading-relaxed text-muted">
                  Модель сохранится в библиотеке и получит публичную ссылку. Для портфолио из неё можно выбрать кадры ниже.
                </p>
                <input
                  ref={modelFileInputRef}
                  type="file"
                  accept=".stl"
                  className="sr-only"
                  onChange={pickModelFile}
                  disabled={busy}
                />
                {!uploadPrepared ? (
                  <button
                    type="button"
                    onClick={() => modelFileInputRef.current?.click()}
                    disabled={busy || atLimit}
                    className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl border border-dashed border-border bg-panel/40 px-4 text-xs font-semibold text-silver transition hover:border-silver/50 disabled:opacity-40"
                  >
                    {uploadPreparing ? <Spinner className="h-4 w-4" /> : <UploadIcon className="h-4 w-4" />}
                    {uploadPreparing ? 'Читаем STL…' : 'Выбрать STL-файл'}
                  </button>
                ) : (
                  <div className="space-y-3">
                    <div className="flex items-start gap-3">
                      <div className="flex h-20 w-20 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-border bg-bg">
                        {uploadPrepared.thumbnail
                          ? <img src={uploadPrepared.thumbnail} alt="Превью модели" className="h-full w-full object-contain" />
                          : <span className="text-[10px] text-muted">Без превью</span>}
                      </div>
                      <div className="min-w-0 flex-1 space-y-2">
                        <label className="block">
                          <span className="mb-1 block text-[11px] text-muted">Название модели</span>
                          <input
                            value={uploadName}
                            onChange={(event) => setUploadName(event.target.value)}
                            maxLength={160}
                            disabled={busy}
                            className="h-11 w-full rounded-lg border border-border bg-bg px-3 text-base text-text outline-none focus:border-silver/60 disabled:opacity-50 desktop:text-sm"
                          />
                        </label>
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() => modelFileInputRef.current?.click()}
                            disabled={busy}
                            className="min-h-11 rounded-lg border border-border px-3 text-[11px] text-silver transition hover:border-silver/50 disabled:opacity-40"
                          >
                            Другой файл
                          </button>
                          <button
                            type="button"
                            onClick={resetUploadForm}
                            disabled={busy}
                            className="min-h-11 rounded-lg border border-border px-3 text-[11px] text-muted transition hover:border-silver/50 hover:text-silver disabled:opacity-40"
                          >
                            Очистить
                          </button>
                        </div>
                      </div>
                    </div>

                    <div className="rounded-xl border border-border bg-panel/30 p-3 space-y-2">
                      <div className="text-xs font-semibold text-text">Скачивание модели по ссылке</div>
                      <div className="grid gap-2 sm:grid-cols-2">
                        <button
                          type="button"
                          onClick={() => {
                            setAllowDownloads(false)
                            setConfirmDownloads(false)
                            setUploadError('')
                          }}
                          disabled={busy}
                          aria-pressed={!allowDownloads}
                          className={`min-h-11 rounded-xl border px-3 py-2 text-left text-xs transition disabled:opacity-40 ${
                            !allowDownloads
                              ? 'border-emerald-400/50 bg-emerald-400/10 text-emerald-100'
                              : 'border-border text-silver hover:border-silver/50'
                          }`}
                        >
                          <span className="block font-semibold">Без скачивания</span>
                          <span className="mt-0.5 block text-[10px] text-muted leading-relaxed">
                            Клиент видит модель только в просмотрщике. Рекомендуется.
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setAllowDownloads(true)
                            setUploadError('')
                          }}
                          disabled={busy}
                          aria-pressed={allowDownloads}
                          className={`min-h-11 rounded-xl border px-3 py-2 text-left text-xs transition disabled:opacity-40 ${
                            allowDownloads
                              ? 'border-amber-400/50 bg-amber-400/10 text-amber-100'
                              : 'border-border text-silver hover:border-silver/50'
                          }`}
                        >
                          <span className="block font-semibold">Можно со скачиванием</span>
                          <span className="mt-0.5 block text-[10px] text-muted leading-relaxed">
                            Клиент сможет скачать STL и техкарту — только с предупреждением ниже.
                          </span>
                        </button>
                      </div>
                      {allowDownloads && (
                        <div role="alert" className="rounded-xl border border-amber-400/40 bg-amber-400/10 p-3 space-y-2 text-[11px] leading-relaxed text-amber-100">
                          <div>
                            <b>Внимание:</b> клиент сможет скачать исходный STL и техкарту. Исходная 3D-геометрия станет доступна для копирования и пересылки.
                          </div>
                          <label className="flex items-start gap-2.5 cursor-pointer select-none">
                            <input
                              type="checkbox"
                              checked={confirmDownloads}
                              onChange={(event) => {
                                setConfirmDownloads(event.target.checked)
                                if (uploadError) setUploadError('')
                              }}
                              disabled={busy}
                              className="mt-0.5 h-6 w-6 shrink-0 accent-amber-400"
                            />
                            <span>Понимаю риск и разрешаю скачивание STL и техкарты по ссылке.</span>
                          </label>
                        </div>
                      )}
                    </div>

                    <button
                      type="button"
                      onClick={() => { void createModelFromPortfolio() }}
                      disabled={busy || atLimit || (allowDownloads && !confirmDownloads)}
                      className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-silver px-4 text-xs font-semibold text-bg transition hover:opacity-90 disabled:opacity-40"
                    >
                      {uploading ? <Spinner className="h-4 w-4" /> : null}
                      {uploading ? 'Загружаем модель…' : 'Загрузить модель и выбрать кадры'}
                    </button>
                  </div>
                )}
                {uploadError && (
                  <div role="alert" className="break-words rounded-lg border border-danger/30 bg-danger/10 px-3.5 py-2.5 text-xs leading-relaxed text-danger">
                    {uploadError}
                  </div>
                )}
              </div>
            )}

            {modelsError && (
              <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-danger/30 bg-danger/10 px-3.5 py-2.5 text-xs leading-relaxed text-danger">
                <span>{modelsError}</span>
                <button
                  type="button"
                  onClick={() => { setModelsError(''); void loadModels() }}
                  disabled={modelsLoading}
                  className="min-h-11 rounded-lg border border-border px-3 text-xs text-silver hover:border-silver/50 disabled:opacity-40"
                >
                  Повторить
                </button>
              </div>
            )}

            {modelsLoading && !modelsLoaded && (
              <div className="flex items-center justify-center gap-2 rounded-2xl border border-border bg-bg/40 px-4 py-8 text-xs text-muted" role="status">
                <Spinner className="h-5 w-5" /> Загружаем модели…
              </div>
            )}

            {modelsLoaded && models.length === 0 && !uploadOpen && (
              <div className="rounded-2xl border border-dashed border-border bg-bg/40 px-4 py-6 text-center text-xs leading-relaxed text-muted">
                В библиотеке пока нет моделей. Нажмите «Загрузить модель», чтобы добавить STL и выбрать кадры для портфолио.
              </div>
            )}

            {models.length > 0 && !selectedModel && (
              <div>
                <div className="mb-2 flex items-center justify-between gap-2">
                  <div className="text-[11px] font-medium text-silver">Выберите модель</div>
                </div>
                <div className="grid max-h-52 grid-cols-1 gap-2 overflow-y-auto pr-1 sm:grid-cols-2 md:grid-cols-3">
                  {models.map((model) => {
                    const active = model.id === selectedModelId
                    return (
                      <button
                        key={model.id}
                        type="button"
                        onClick={() => selectModel(model)}
                        disabled={busy || framesBusy}
                        aria-pressed={active}
                        className={`flex min-h-11 items-center gap-2.5 rounded-xl border p-2 text-left transition disabled:opacity-50 ${
                          active
                            ? 'border-silver bg-silver/10'
                            : 'border-border bg-panel/40 hover:border-silver/50'
                        }`}
                      >
                        <span className="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-border bg-bg">
                          {model.thumbnail
                            ? <img src={model.thumbnail} alt="" className="h-full w-full object-contain" />
                            : <span className="text-[9px] text-muted">STL</span>}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-xs font-medium text-silver">{model.name || 'Без названия'}</span>
                          <span className="mt-0.5 block truncate text-[10px] text-muted">
                            {model.shareStrictMode ? 'защищённый 2D' : model.shareToken ? '3D-ссылка' : 'без ссылки'}
                            {' · '}
                            {model.shareDownloadsDisabled || model.shareStrictMode ? 'без скачивания' : 'скачивание разрешено'}
                          </span>
                        </span>
                      </button>
                    )
                  })}
                </div>
              </div>
            )}

            {framesBusy && (
              <div role="status" className="flex items-center justify-center gap-2 rounded-2xl border border-border bg-bg/40 px-4 py-8 text-xs text-muted">
                <Spinner className="h-5 w-5" /> {framesPhase || 'Готовим кадры модели…'}
              </div>
            )}

            {framesError && (
              <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-danger/30 bg-danger/10 px-3.5 py-2.5 text-xs leading-relaxed text-danger">
                <span>{framesError}</span>
                {selectedModel && (
                  <span className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => { void loadModelFrames(selectedModel) }}
                      disabled={framesBusy}
                      className="min-h-11 rounded-lg border border-border px-3 text-xs text-silver hover:border-silver/50 disabled:opacity-40"
                    >
                      Повторить
                    </button>
                    <button
                      type="button"
                      onClick={clearSelectedModel}
                      disabled={framesBusy}
                      className="min-h-11 rounded-lg border border-border px-3 text-xs text-silver hover:border-silver/50 disabled:opacity-40"
                    >
                      Сменить модель
                    </button>
                  </span>
                )}
              </div>
            )}

            {frames && selectedModel && !framesBusy && (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-[11px] leading-relaxed text-muted">
                    Модель «<span className="text-silver">{selectedModel.name}</span>» · {frames.count} кадров 800×600, в выборе без шума · до {perModelLimit} фото с одной модели
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="rounded-full border border-border bg-panel/60 px-3 py-1 text-[11px] text-silver">
                      Выбрано: {selectedFrames.length} из {selectionLimit}
                    </div>
                    <button
                      type="button"
                      onClick={clearSelectedModel}
                      disabled={busy}
                      className="min-h-11 rounded-lg border border-border px-3 text-[11px] text-silver transition hover:border-silver/50 disabled:opacity-40"
                    >
                      Сменить модель
                    </button>
                  </div>
                </div>
                <div role="tablist" aria-label="Ракурсы кадров" className="flex flex-wrap gap-1.5">
                  {['orbit', 'y', 'x', 'z'].map((axis) => {
                    const selectedCount = selectedFrames.filter((frame) => frame.group === axis).length
                    const meta = FRAME_GROUP_META[axis]
                    return (
                      <button
                        key={axis}
                        type="button"
                        role="tab"
                        aria-selected={frameTab === axis}
                        title={meta.hint}
                        onClick={() => setFrameTab(axis)}
                        disabled={busy}
                        className={`min-h-11 rounded-xl border px-3 text-xs font-medium transition disabled:opacity-50 ${
                          frameTab === axis
                            ? 'border-silver bg-silver text-bg'
                            : 'border-border text-silver hover:border-silver/50'
                        }`}
                      >
                        {meta.label} {frames.groups[axis]?.length || 0}
                        {selectedCount > 0 ? ` · выбрано ${selectedCount}` : ''}
                      </button>
                    )
                  })}
                </div>
                <div className="grid max-h-[46vh] grid-cols-2 gap-2 overflow-y-auto overscroll-contain pr-1 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
                  {activeGroup.map((frame) => {
                    const selected = selectedKeys.includes(frame.key)
                    const full = !selected && atBatchSelectionLimit
                    return (
                      <button
                        key={frame.key}
                        type="button"
                        onClick={() => toggleFrame(frame)}
                        disabled={busy || full || atLimit}
                        aria-pressed={selected}
                        aria-label={`${selected ? 'Убрать' : 'Выбрать'} кадр: ${frame.label}`}
                        title={frame.label}
                        className={`group relative aspect-[4/3] min-h-11 overflow-hidden rounded-xl border bg-[#111116] text-left transition disabled:cursor-not-allowed disabled:opacity-45 ${
                          selected
                            ? 'border-silver ring-2 ring-silver/70'
                            : 'border-border hover:border-silver/60'
                        }`}
                      >
                        <img
                          src={frame.url}
                          alt=""
                          loading="lazy"
                          decoding="async"
                          draggable={false}
                          className="pointer-events-none h-full w-full select-none object-contain"
                        />
                        <span className="pointer-events-none absolute inset-x-0 bottom-0 truncate bg-gradient-to-t from-black/85 to-transparent px-1.5 pb-1 pt-4 text-[9px] font-medium text-white/90">
                          {frame.label}
                        </span>
                        <span className={`pointer-events-none absolute right-1.5 top-1.5 flex h-6 w-6 items-center justify-center rounded-full border text-[11px] font-bold ${
                          selected
                            ? 'border-silver bg-silver text-bg'
                            : 'border-white/30 bg-black/55 text-transparent group-hover:border-white/60'
                        }`} aria-hidden="true">
                          <CheckIcon className="h-3.5 w-3.5" />
                        </span>
                      </button>
                    )
                  })}
                </div>
                {modelWorksUsed > 0 && (
                  <div role="status" className="rounded-lg border border-border bg-bg/40 px-3 py-2 text-[11px] leading-relaxed text-muted">
                    Из этой модели уже в портфолио: <span className="text-silver">{modelWorksUsed} из {perModelLimit}</span> фото.
                    {selectionLimit <= 0
                      ? ' Лимит на одну модель исчерпан — выберите другую модель или удалите фото в портфолио.'
                      : ` Можно добавить ещё ${selectionLimit}.`}
                  </div>
                )}
                {atBatchSelectionLimit && selectionLimit > 0 && (
                  <div role="status" className="text-[11px] leading-relaxed text-muted">
                    Достигнут лимит выбора: {selectionLimit} фото (до {perModelLimit} с одной модели). Снимите выбор с другого кадра или добавьте выбранные, затем откройте окно снова.
                  </div>
                )}
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="block">
                    <span className="mb-1.5 flex items-center justify-between gap-2 text-[11px] uppercase tracking-wider text-muted">
                      <span>Название <span className="normal-case tracking-normal">(необязательно)</span></span>
                      <span>{batchTitle.length}/80</span>
                    </span>
                    <input
                      value={batchTitle}
                      onChange={(event) => {
                        setBatchTitle(event.target.value)
                        if (error) setError('')
                      }}
                      maxLength={80}
                      disabled={busy}
                      placeholder={selectedModel.name || 'Название работы'}
                      className="h-11 w-full rounded-lg border border-border bg-bg px-3.5 text-base text-text placeholder:text-muted/60 outline-none transition focus:border-silver/60 focus:ring-1 focus:ring-silver/20 disabled:opacity-50 desktop:text-sm"
                    />
                  </label>
                  <label className="block">
                    <span className="mb-1.5 flex items-center justify-between gap-2 text-[11px] uppercase tracking-wider text-muted">
                      <span>Описание <span className="normal-case tracking-normal">(необязательно)</span></span>
                      <span>{batchDescription.length}/400</span>
                    </span>
                    <input
                      value={batchDescription}
                      onChange={(event) => {
                        setBatchDescription(event.target.value)
                        if (error) setError('')
                      }}
                      maxLength={400}
                      disabled={busy}
                      placeholder="Материал, идея, особенности…"
                      className="h-11 w-full rounded-lg border border-border bg-bg px-3.5 text-base text-text placeholder:text-muted/60 outline-none transition focus:border-silver/60 focus:ring-1 focus:ring-silver/20 disabled:opacity-50 desktop:text-sm"
                    />
                  </label>
                </div>
                <div className="text-[10px] leading-relaxed text-muted">
                  Если выбрать несколько кадров, к названию автоматически добавится ракурс. Потом название и описание каждой работы можно изменить.
                </div>
              </div>
            )}
          </div>
        )}

        {error && (
          <div role="alert" className="break-words rounded-lg border border-danger/30 bg-danger/10 px-3.5 py-2.5 text-xs leading-relaxed text-danger">
            {error}
          </div>
        )}
      </div>
    </Modal>
  )
}

export function PortfolioAddWorkModal({ open, onClose, onUpload, onUploadMany, initialModelId = '', count = 0, limit = 100, works = [], maxPerModel = 10 }) {
  if (!open) return null
  return (
    <PortfolioUploadContent
      onClose={onClose}
      onUpload={onUpload}
      onUploadMany={onUploadMany}
      initialModelId={initialModelId}
      count={count}
      limit={limit}
      works={works}
      maxPerModel={maxPerModel}
    />
  )
}

function PortfolioEditContent({ work, onClose, onSave }) {
  const [title, setTitle] = useState(work.title || '')
  const [description, setDescription] = useState(work.description || '')
  const [initial, setInitial] = useState({ title: work.title || '', description: work.description || '' })
  const [newImage, setNewImage] = useState(null)
  const [preparing, setPreparing] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [imageError, setImageError] = useState('')
  const [error, setError] = useState('')
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const titleRef = useRef(null)
  const fileInputRef = useRef(null)
  const aliveRef = useRef(true)
  const sessionRef = useRef(0)
  const formId = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const inputId = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const busy = preparing || submitting
  const dirty = title !== initial.title || description !== initial.description || Boolean(newImage)

  useEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
      sessionRef.current += 1
    }
  }, [])

  const pickImage = async (event) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file || busy) return
    const session = sessionRef.current + 1
    sessionRef.current = session
    setError('')
    setImageError('')
    setNewImage(null)
    setPreparing(true)
    try {
      const result = await preparePortfolioImage(file)
      if (!aliveRef.current || session !== sessionRef.current) return
      setNewImage(result)
    } catch (err) {
      if (!aliveRef.current || session !== sessionRef.current) return
      setImageError(err?.message || 'Не удалось подготовить изображение')
    } finally {
      if (aliveRef.current && session === sessionRef.current) setPreparing(false)
    }
  }

  const requestClose = () => {
    if (busy) return
    if (dirty) {
      setConfirmDiscard(true)
      return
    }
    onClose?.()
  }

  const discardAndClose = () => {
    setConfirmDiscard(false)
    onClose?.()
  }

  const submit = async (event) => {
    event.preventDefault()
    if (busy) return
    const cleanTitle = title.trim()
    if (!cleanTitle) {
      setError('Укажите название работы')
      titleRef.current?.focus()
      return
    }
    if (cleanTitle.length > 80) {
      setError('Название должно быть не длиннее 80 символов')
      return
    }
    const cleanDescription = description.trim()
    if (cleanDescription.length > 400) {
      setError('Описание должно быть не длиннее 400 символов')
      return
    }
    if (!dirty) {
      onClose?.()
      return
    }

    const patch = { title: cleanTitle, description: cleanDescription }
    if (newImage?.dataUrl) patch.imageDataUrl = newImage.dataUrl

    setError('')
    setImageError('')
    setSubmitting(true)
    try {
      await onSave(work.id, patch)
      if (!aliveRef.current) return
      setInitial({ title: cleanTitle, description: cleanDescription })
      setTitle(cleanTitle)
      setDescription(cleanDescription)
      setNewImage(null)
      setConfirmDiscard(false)
      onClose?.()
    } catch (err) {
      if (!aliveRef.current) return
      setError(err?.message || 'Не удалось сохранить изменения')
    } finally {
      if (aliveRef.current) setSubmitting(false)
    }
  }

  return (
    <>
      <Modal
        open
        onClose={busy ? undefined : requestClose}
        title="Редактировать работу"
        subtitle="Название, описание и изображение видны гостям в галерее"
        width="max-w-2xl"
        busy={busy}
        footer={
          <div className="flex flex-col-reverse gap-2 xs:flex-row">
            <button
              type="button"
              onClick={requestClose}
              disabled={busy}
              className="h-11 rounded-lg border border-border px-4 text-sm text-silver transition hover:border-silver/50 disabled:opacity-40"
            >
              Отмена
            </button>
            <button
              type="submit"
              form={formId}
              disabled={busy}
              className="inline-flex h-11 flex-1 items-center justify-center gap-2 rounded-lg bg-silver text-sm font-semibold text-bg transition hover:opacity-90 disabled:opacity-50"
            >
              {busy ? <Spinner className="h-4 w-4" /> : null}
              {preparing ? 'Готовим изображение…' : submitting ? 'Сохраняем…' : 'Сохранить'}
            </button>
          </div>
        }
      >
        <form id={formId} onSubmit={submit} noValidate className="space-y-4">
          <div>
            <label htmlFor={inputId} className="sr-only">Новое изображение работы</label>
            <input
              ref={fileInputRef}
              id={inputId}
              type="file"
              accept={PORTFOLIO_IMAGE_ACCEPT}
              onChange={pickImage}
              disabled={busy}
              tabIndex={-1}
              className="sr-only"
            />
            <div className="relative overflow-hidden rounded-xl border border-border bg-black/70">
              <img
                src={newImage ? newImage.dataUrl : workImageSrc(work)}
                alt={newImage ? 'Предпросмотр нового изображения с водяным знаком JewelCast' : 'Текущее изображение работы'}
                className="mx-auto block max-h-72 w-full object-contain"
                decoding="async"
              />
              <PortfolioWatermark prominent />
              {newImage ? (
                <span className="pointer-events-none absolute left-2 top-2 rounded-full border border-emerald-300/40 bg-black/70 px-2 py-1 text-[10px] font-medium text-emerald-200">
                  Новое изображение
                </span>
              ) : null}
              {preparing ? (
                <div className="absolute inset-0 flex items-center justify-center bg-black/50" role="status" aria-live="polite">
                  <span className="inline-flex items-center gap-2 rounded-full border border-white/20 bg-black/75 px-3 py-2 text-xs text-white">
                    <Spinner className="h-4 w-4" />
                    Готовим изображение…
                  </span>
                </div>
              ) : null}
            </div>
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] leading-relaxed text-muted">
                {newImage
                  ? `${newImage.width} × ${newImage.height} px · JPEG · водяной знак JewelCast`
                  : (work.width && work.height
                    ? `Текущее изображение · ${work.width} × ${work.height} px`
                    : 'Текущее изображение работы')}
              </span>
              <div className="flex flex-wrap items-center gap-2">
                {newImage ? (
                  <button
                    type="button"
                    onClick={() => {
                      setNewImage(null)
                      setImageError('')
                      if (error) setError('')
                    }}
                    disabled={busy}
                    className="h-11 rounded-lg border border-border px-3 text-xs text-muted transition hover:border-silver/50 hover:text-silver disabled:opacity-40"
                  >
                    Отменить замену
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={busy}
                  className="inline-flex h-11 items-center justify-center gap-2 rounded-lg border border-border px-3 text-xs font-medium text-silver transition hover:border-silver/50 disabled:opacity-40"
                >
                  {preparing ? <Spinner className="h-4 w-4" /> : <UploadIcon className="h-4 w-4" />}
                  {preparing ? 'Готовим…' : 'Заменить изображение'}
                </button>
              </div>
            </div>
            <p className="mt-1.5 text-[11px] leading-relaxed text-muted">
              JPEG, PNG или WebP до 12 МБ. Уменьшим до 1600 px по большей стороне, впечатаем водяной знак JewelCast и сохраним в JPEG.
            </p>
            {imageError ? (
              <div role="alert" className="mt-2 break-words rounded-lg border border-danger/30 bg-danger/10 px-3.5 py-2.5 text-xs leading-relaxed text-danger">
                {imageError}
              </div>
            ) : null}
          </div>

          <label className="block">
            <span className="mb-1.5 flex items-center justify-between gap-2 text-[11px] uppercase tracking-wider text-muted">
              <span>Название</span>
              <span>{title.length}/80</span>
            </span>
            <input
              ref={titleRef}
              value={title}
              onChange={(event) => {
                setTitle(event.target.value)
                if (error) setError('')
              }}
              maxLength={80}
              disabled={busy}
              placeholder="Название работы"
              className="h-11 w-full rounded-lg border border-border bg-bg px-3.5 text-base text-text placeholder:text-muted/60 outline-none transition focus:border-silver/60 focus:ring-1 focus:ring-silver/20 disabled:opacity-50 desktop:text-sm"
            />
          </label>

          <label className="block">
            <span className="mb-1.5 flex items-center justify-between gap-2 text-[11px] uppercase tracking-wider text-muted">
              <span>
                Описание <span className="normal-case tracking-normal">(необязательно)</span>
              </span>
              <span>{description.length}/400</span>
            </span>
            <textarea
              value={description}
              onChange={(event) => {
                setDescription(event.target.value)
                if (error) setError('')
              }}
              rows={4}
              maxLength={400}
              disabled={busy}
              placeholder="Короткое описание работы…"
              className="w-full resize-y rounded-lg border border-border bg-bg px-3.5 py-2.5 text-base text-text placeholder:text-muted/60 outline-none transition focus:border-silver/60 focus:ring-1 focus:ring-silver/20 disabled:opacity-50 desktop:text-sm"
            />
          </label>

          {error ? (
            <div role="alert" className="break-words rounded-lg border border-danger/30 bg-danger/10 px-3.5 py-2.5 text-xs leading-relaxed text-danger">
              {error}
            </div>
          ) : null}
        </form>
      </Modal>
      <ConfirmDialog
        open={confirmDiscard}
        title="Закрыть без сохранения?"
        message="Изменения в работе не сохранены. Если закрыть окно сейчас, они пропадут."
        confirmLabel="Закрыть без сохранения"
        cancelLabel="Продолжить редактирование"
        tone="danger"
        onConfirm={discardAndClose}
        onClose={() => setConfirmDiscard(false)}
      />
    </>
  )
}

export function PortfolioWorkEditModal({ open, work, onClose, onSave }) {
  if (!open || !work) return null
  return <PortfolioEditContent key={work.id} work={work} onClose={onClose} onSave={onSave} />
}
