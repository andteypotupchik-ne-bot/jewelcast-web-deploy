import { memo, useEffect, useRef, useState } from 'react'

const WIDTH = 640
const HEIGHT = 360
const UNAPPLIED = Symbol('sketch-unapplied')
const HISTORY_LIMIT = 10

function getDpr() {
  if (typeof window === 'undefined') return 1
  const value = Number(window.devicePixelRatio) || 1
  return Math.min(2, Math.max(1, value))
}

function paintSnapshot(canvas, dpr, value, isCurrent) {
  if (!canvas) return () => {}
  const ctx = canvas.getContext('2d')
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.fillStyle = '#f7f7f5'
  ctx.fillRect(0, 0, WIDTH, HEIGHT)
  if (!value) return () => {}
  let cancelled = false
  const image = new Image()
  image.onload = () => {
    if (cancelled || (isCurrent && !isCurrent())) return
    ctx.drawImage(image, 0, 0, WIDTH, HEIGHT)
  }
  image.onerror = () => {}
  image.src = value
  return () => {
    cancelled = true
    image.onload = null
    image.onerror = null
  }
}

function SketchPad({ value, onChange, disabled = false }) {
  const canvasRef = useRef(null)
  const drawing = useRef(false)
  const lastPoint = useRef(null)
  const pointerId = useRef(null)
  const appliedValue = useRef(UNAPPLIED)
  const pastRef = useRef([])
  const futureRef = useRef([])
  const strokeStartRef = useRef(null)
  const [canUndo, setCanUndo] = useState(false)
  const [canRedo, setCanRedo] = useState(false)
  const dprRef = useRef(0)
  if (!dprRef.current) dprRef.current = getDpr()
  const dpr = dprRef.current

  const syncHistoryFlags = () => {
    setCanUndo(pastRef.current.length > 0)
    setCanRedo(futureRef.current.length > 0)
  }

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return undefined
    if (value === appliedValue.current) return undefined
    appliedValue.current = value
    pastRef.current = []
    futureRef.current = []
    strokeStartRef.current = null
    setCanUndo(false)
    setCanRedo(false)
    return paintSnapshot(canvas, dpr, value, () => appliedValue.current === value)
  }, [value, dpr])

  const point = (event) => {
    const canvas = canvasRef.current
    const rect = canvas.getBoundingClientRect()
    const left = rect.left + (canvas.clientLeft || 0)
    const top = rect.top + (canvas.clientTop || 0)
    const width = canvas.clientWidth || rect.width || 1
    const height = canvas.clientHeight || rect.height || 1
    return {
      x: Math.min(WIDTH, Math.max(0, ((event.clientX - left) / width) * WIDTH)),
      y: Math.min(HEIGHT, Math.max(0, ((event.clientY - top) / height) * HEIGHT)),
    }
  }

  const prepare = (ctx) => {
    ctx.strokeStyle = '#111'
    ctx.lineWidth = 3.2
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
  }

  const start = (event) => {
    if (disabled || drawing.current) return
    if (event.pointerType === 'mouse' && event.button !== 0) return
    if (event.isPrimary === false) return
    event.preventDefault()
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    const { x, y } = point(event)
    prepare(ctx)
    ctx.beginPath()
    ctx.moveTo(x, y)
    ctx.lineTo(x + 0.01, y)
    ctx.stroke()
    lastPoint.current = { x, y }
    strokeStartRef.current = appliedValue.current === UNAPPLIED ? null : appliedValue.current
    drawing.current = true
    pointerId.current = event.pointerId
    try {
      canvas.setPointerCapture?.(event.pointerId)
    } catch {
      /* noop */
    }
  }

  const move = (event) => {
    if (!drawing.current || disabled || !lastPoint.current) return
    if (pointerId.current !== null && event.pointerId !== pointerId.current) return
    event.preventDefault()
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    // Рисуем только новый отрезок, а не весь путь заново: иначе длинный штрих
    // на каждом pointermove перерисовывается целиком и рисование начинает лагать.
    const native = event.nativeEvent || event
    const coalesced = typeof native.getCoalescedEvents === 'function' ? native.getCoalescedEvents() : null
    const events = coalesced && coalesced.length ? coalesced : [native]
    prepare(ctx)
    ctx.beginPath()
    ctx.moveTo(lastPoint.current.x, lastPoint.current.y)
    for (const item of events) {
      const p = point(item)
      ctx.lineTo(p.x, p.y)
      lastPoint.current = p
    }
    ctx.stroke()
  }

  const end = (event) => {
    if (!drawing.current) return
    if (pointerId.current !== null && event.pointerId !== pointerId.current) return
    drawing.current = false
    lastPoint.current = null
    pointerId.current = null
    try {
      canvasRef.current?.releasePointerCapture?.(event.pointerId)
    } catch {
      /* noop */
    }
    const canvas = canvasRef.current
    if (!canvas) return
    const next = canvas.toDataURL('image/jpeg', 0.86)
    const previous = strokeStartRef.current
    strokeStartRef.current = null
    if (previous !== next) {
      pastRef.current = [...pastRef.current, previous].slice(-HISTORY_LIMIT)
      futureRef.current = []
      syncHistoryFlags()
    }
    appliedValue.current = next
    onChange?.(next)
  }

  const undo = () => {
    if (disabled || drawing.current) return
    if (pastRef.current.length === 0) return
    const current = appliedValue.current === UNAPPLIED ? null : appliedValue.current
    const previous = pastRef.current[pastRef.current.length - 1]
    pastRef.current = pastRef.current.slice(0, -1)
    futureRef.current = [...futureRef.current, current].slice(-HISTORY_LIMIT)
    appliedValue.current = previous
    syncHistoryFlags()
    const canvas = canvasRef.current
    if (canvas) paintSnapshot(canvas, dpr, previous, () => appliedValue.current === previous)
    onChange?.(previous)
  }

  const redo = () => {
    if (disabled || drawing.current) return
    if (futureRef.current.length === 0) return
    const current = appliedValue.current === UNAPPLIED ? null : appliedValue.current
    const next = futureRef.current[futureRef.current.length - 1]
    futureRef.current = futureRef.current.slice(0, -1)
    pastRef.current = [...pastRef.current, current].slice(-HISTORY_LIMIT)
    appliedValue.current = next
    syncHistoryFlags()
    const canvas = canvasRef.current
    if (canvas) paintSnapshot(canvas, dpr, next, () => appliedValue.current === next)
    onChange?.(next)
  }

  const clear = () => {
    if (disabled) return
    const canvas = canvasRef.current
    if (!canvas) return
    if (drawing.current && pointerId.current !== null) {
      try {
        canvas.releasePointerCapture?.(pointerId.current)
      } catch {
        /* noop */
      }
    }
    drawing.current = false
    lastPoint.current = null
    pointerId.current = null
    paintSnapshot(canvas, dpr, null)
    appliedValue.current = null
    strokeStartRef.current = null
    pastRef.current = []
    futureRef.current = []
    syncHistoryFlags()
    onChange?.(null)
  }

  const historyButton = 'min-h-11 px-2.5 -my-2 rounded-lg text-xs desktop:text-[11px] text-muted hover:text-silver hover:bg-panelLight transition-colors disabled:opacity-40'

  return (
    <div>
      <div className="flex items-center justify-between gap-2 mb-1.5 flex-wrap">
        <span className="text-xs desktop:text-[11px] uppercase tracking-wider text-muted">Рисунок (необязательно)</span>
        <div className="flex items-center gap-0.5 flex-wrap">
          <button
            type="button"
            onClick={undo}
            disabled={disabled || !canUndo}
            aria-label="Отменить последний штрих"
            title="Отменить"
            className={historyButton}
          >
            Отменить
          </button>
          <button
            type="button"
            onClick={redo}
            disabled={disabled || !canRedo}
            aria-label="Вернуть отменённый штрих"
            title="Вернуть"
            className={historyButton}
          >
            Вернуть
          </button>
          <button
            type="button"
            onClick={clear}
            disabled={disabled}
            className={`${historyButton} px-3`}
          >
            Очистить
          </button>
        </div>
      </div>
      <canvas
        ref={canvasRef}
        width={Math.round(WIDTH * dpr)}
        height={Math.round(HEIGHT * dpr)}
        aria-label="Область для рисунка"
        onPointerDown={start}
        onPointerMove={move}
        onPointerUp={end}
        onPointerCancel={end}
        onPointerLeave={end}
        className={`w-full h-auto rounded-lg border border-border touch-none ${disabled ? 'opacity-50' : 'cursor-crosshair'}`}
      />
    </div>
  )
}

export default memo(SketchPad)
