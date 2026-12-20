import { useEffect, useRef } from 'react'

const WIDTH = 640
const HEIGHT = 360

export default function SketchPad({ value, onChange, disabled = false }) {
  const canvasRef = useRef(null)
  const drawing = useRef(false)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#f7f7f5'
    ctx.fillRect(0, 0, WIDTH, HEIGHT)
    if (value) {
      const image = new Image()
      image.onload = () => ctx.drawImage(image, 0, 0, WIDTH, HEIGHT)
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

  const start = (event) => {
    if (disabled) return
    event.preventDefault()
    const ctx = canvasRef.current.getContext('2d')
    const { x, y } = point(event)
    ctx.strokeStyle = '#111'
    ctx.lineWidth = 3.2
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    ctx.beginPath()
    ctx.moveTo(x, y)
    drawing.current = true
    canvasRef.current.setPointerCapture?.(event.pointerId)
  }

  const move = (event) => {
    if (!drawing.current || disabled) return
    event.preventDefault()
    const ctx = canvasRef.current.getContext('2d')
    const { x, y } = point(event)
    ctx.lineTo(x, y)
    ctx.stroke()
  }

  const end = (event) => {
    if (!drawing.current) return
    drawing.current = false
    try {
      canvasRef.current.releasePointerCapture?.(event.pointerId)
    } catch {
      /* noop */
    }
    onChange?.(canvasRef.current.toDataURL('image/jpeg', 0.86))
  }

  const clear = () => {
    const canvas = canvasRef.current
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#f7f7f5'
    ctx.fillRect(0, 0, WIDTH, HEIGHT)
    onChange?.(null)
  }

  return (
    <div>
      <div className="flex items-center justify-between mb-1.5">
        <span className="text-xs desktop:text-[11px] uppercase tracking-wider text-muted">Рисунок (необязательно)</span>
        <button type="button" onClick={clear} className="min-h-11 px-3 -my-2 rounded-lg text-xs desktop:text-[11px] text-muted hover:text-silver hover:bg-panelLight transition-colors">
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
        onPointerLeave={end}
        className={`w-full h-auto rounded-lg border border-border touch-none ${disabled ? 'opacity-50' : 'cursor-crosshair'}`}
      />
    </div>
  )
}
