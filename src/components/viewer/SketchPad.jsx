import { memo, useEffect, useRef } from 'react'

const WIDTH = 640
const HEIGHT = 360
const UNAPPLIED = Symbol('sketch-unapplied')

function getDpr() {
  if (typeof window === 'undefined') return 1
  const value = Number(window.devicePixelRatio) || 1
  return Math.min(2, Math.max(1, value))
}

function SketchPad({ value, onChange, disabled = false }) {
  const canvasRef = useRef(null)
  const drawing = useRef(false)
  const lastPoint = useRef(null)
  const pointerId = useRef(null)
  const appliedValue = useRef(UNAPPLIED)
  const dprRef = useRef(0)
  if (!dprRef.current) dprRef.current = getDpr()
  const dpr = dprRef.current

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return undefined
    if (value === appliedValue.current) return undefined
    appliedValue.current = value
    const ctx = canvas.getContext('2d')
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.fillStyle = '#f7f7f5'
    ctx.fillRect(0, 0, WIDTH, HEIGHT)
    if (!value) return undefined
    let cancelled = false
    const image = new Image()
    image.onload = () => {
      if (cancelled || appliedValue.current !== value) return
      ctx.drawImage(image, 0, 0, WIDTH, HEIGHT)
    }
    image.onerror = () => {}
    image.src = value
    return () => {
      cancelled = true
      image.onload = null
      image.onerror = null
    }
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
    appliedValue.current = next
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
    const ctx = canvas.getContext('2d')
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.fillStyle = '#f7f7f5'
    ctx.fillRect(0, 0, WIDTH, HEIGHT)
    appliedValue.current = null
    onChange?.(null)
  }

  return (
    <div>
      <div className="flex items-center justify-between mb-1.5">
        <span className="text-xs desktop:text-[11px] uppercase tracking-wider text-muted">Рисунок (необязательно)</span>
        <button type="button" onClick={clear} disabled={disabled} className="min-h-11 px-3 -my-2 rounded-lg text-xs desktop:text-[11px] text-muted hover:text-silver hover:bg-panelLight transition-colors disabled:opacity-40">
          Очистить
        </button>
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
