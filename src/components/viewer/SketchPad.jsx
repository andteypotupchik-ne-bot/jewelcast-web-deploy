import { memo, useEffect, useRef } from 'react'

const WIDTH = 640
const HEIGHT = 360

function SketchPad({ value, onChange, disabled = false }) {
  const canvasRef = useRef(null)
  const drawing = useRef(false)
  const lastPoint = useRef(null)
  const appliedValue = useRef(undefined)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    if (value === appliedValue.current) return
    appliedValue.current = value
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#f7f7f5'
    ctx.fillRect(0, 0, WIDTH, HEIGHT)
    if (value) {
      const image = new Image()
      image.onload = () => {
        if (appliedValue.current !== value) return
        ctx.drawImage(image, 0, 0, WIDTH, HEIGHT)
      }
      image.src = value
    }
  }, [value])

  const point = (event) => {
    const canvas = canvasRef.current
    const rect = canvas.getBoundingClientRect()
    return {
      x: ((event.clientX - rect.left) / rect.width) * WIDTH,
      y: ((event.clientY - rect.top) / rect.height) * HEIGHT,
    }
  }

  const prepare = (ctx) => {
    ctx.strokeStyle = '#111'
    ctx.lineWidth = 3.2
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
  }

  const start = (event) => {
    if (disabled) return
    event.preventDefault()
    const canvas = canvasRef.current
    const ctx = canvas.getContext('2d')
    const { x, y } = point(event)
    prepare(ctx)
    ctx.beginPath()
    ctx.moveTo(x, y)
    ctx.lineTo(x + 0.01, y)
    ctx.stroke()
    lastPoint.current = { x, y }
    drawing.current = true
    canvas.setPointerCapture?.(event.pointerId)
  }

  const move = (event) => {
    if (!drawing.current || disabled || !lastPoint.current) return
    event.preventDefault()
    const ctx = canvasRef.current.getContext('2d')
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
    drawing.current = false
    lastPoint.current = null
    try {
      canvasRef.current.releasePointerCapture?.(event.pointerId)
    } catch {
      /* noop */
    }
    const next = canvasRef.current.toDataURL('image/jpeg', 0.86)
    appliedValue.current = next
    onChange?.(next)
  }

  const clear = () => {
    const canvas = canvasRef.current
    const ctx = canvas.getContext('2d')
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
        width={WIDTH}
        height={HEIGHT}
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
