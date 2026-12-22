import { useEffect, useId, useRef, useState } from 'react'
import Modal from '../ui/Modal'
import ConfirmDialog from '../ui/ConfirmDialog'
import { Spinner } from '../ui/Bits'
import { ArrowLeftIcon, UploadIcon } from '../ui/icons'
import { preparePortfolioImage, PORTFOLIO_IMAGE_ACCEPT, workImageSrc } from '../../portfolioImage'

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

function PortfolioUploadContent({ onClose, onUpload, count, limit }) {
  const [prepared, setPrepared] = useState(null)
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [preparing, setPreparing] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const fileInputRef = useRef(null)
  const titleRef = useRef(null)
  const sessionRef = useRef(0)
  const aliveRef = useRef(true)
  const formId = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const inputId = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const safeCount = Math.max(0, Number(count) || 0)
  const safeLimit = Math.max(1, Number(limit) || 12)
  const busy = preparing || submitting
  const atLimit = safeCount >= safeLimit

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
    if (!file || busy || atLimit) return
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

  const submit = async (event) => {
    event.preventDefault()
    if (busy) return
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

  return (
    <Modal
      open
      onClose={busy ? undefined : onClose}
      title="Новая работа"
      subtitle={`Водяной знак JewelCast добавляется автоматически · ${Math.min(safeCount, safeLimit)} из ${safeLimit}`}
      width="max-w-2xl"
      busy={busy}
      footer={
        <div className="flex flex-col-reverse gap-2 xs:flex-row">
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="h-11 rounded-lg border border-border px-4 text-sm text-silver transition hover:border-silver/50 disabled:opacity-40"
          >
            Отмена
          </button>
          <button
            type="submit"
            form={formId}
            disabled={busy || atLimit}
            className="inline-flex h-11 flex-1 items-center justify-center gap-2 rounded-lg bg-silver text-sm font-semibold text-bg transition hover:opacity-90 disabled:opacity-50"
          >
            {busy ? <Spinner className="h-4 w-4" /> : null}
            {submitting ? 'Загружаем…' : preparing ? 'Готовим изображение…' : 'Опубликовать работу'}
          </button>
        </div>
      }
    >
      <form id={formId} onSubmit={submit} noValidate className="space-y-4">
        {atLimit ? (
          <div role="alert" className="rounded-lg border border-amber-400/30 bg-amber-400/10 px-3.5 py-2.5 text-xs leading-relaxed text-amber-100">
            Достигнут лимит: можно загрузить не больше {safeLimit} работ. Удалите одну работу, чтобы добавить новую.
          </div>
        ) : null}

        <div>
          <label htmlFor={inputId} className="sr-only">Изображение работы</label>
          <input
            ref={fileInputRef}
            id={inputId}
            type="file"
            accept={PORTFOLIO_IMAGE_ACCEPT}
            onChange={pickImage}
            disabled={busy || atLimit}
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
                  disabled={busy || atLimit}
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
                disabled={busy || atLimit}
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
            disabled={busy}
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
            disabled={busy}
            placeholder="Материалы, идея, размеры или особенности работы…"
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
  )
}

export function PortfolioAddWorkModal({ open, onClose, onUpload, count = 0, limit = 12 }) {
  if (!open) return null
  return <PortfolioUploadContent onClose={onClose} onUpload={onUpload} count={count} limit={limit} />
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
