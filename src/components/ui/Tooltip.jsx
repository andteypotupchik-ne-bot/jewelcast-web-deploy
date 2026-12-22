import { cloneElement, isValidElement, useEffect, useId, useRef, useState } from 'react'

// Доступная подсказка: показывается при наведении (с задержкой) и при фокусе
// с клавиатуры (сразу), на тач-устройствах — по тапу. Связана с триггером
// через aria-describedby; Escape и тап вне закрывают её.
export default function Tooltip({
  content,
  children,
  side = 'top',
  delay = 300,
  disabled = false,
  className = '',
  tooltipClassName = '',
}) {
  const id = useId()
  const [open, setOpen] = useState(false)
  const openTimerRef = useRef(0)
  const closeTimerRef = useRef(0)
  const lastPointerTypeRef = useRef('mouse')
  const lastTouchAtRef = useRef(0)
  const wrapperRef = useRef(null)

  const clearTimers = () => {
    window.clearTimeout(openTimerRef.current)
    window.clearTimeout(closeTimerRef.current)
  }

  useEffect(() => clearTimers, [])

  useEffect(() => {
    if (disabled && open) setOpen(false)
  }, [disabled, open])

  // Тап/клик вне подсказки закрывает её на тач-устройствах.
  useEffect(() => {
    if (!open) return undefined
    const handlePointerDown = (event) => {
      if (wrapperRef.current && event.target instanceof Node && !wrapperRef.current.contains(event.target)) {
        setOpen(false)
      }
    }
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('pointerdown', handlePointerDown)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [open])

  if (!content) return children

  const show = (immediate) => {
    if (disabled) return
    window.clearTimeout(closeTimerRef.current)
    if (immediate) {
      window.clearTimeout(openTimerRef.current)
      setOpen(true)
      return
    }
    window.clearTimeout(openTimerRef.current)
    openTimerRef.current = window.setTimeout(() => setOpen(true), Math.max(0, delay))
  }

  const hide = (immediate) => {
    window.clearTimeout(openTimerRef.current)
    if (immediate) {
      window.clearTimeout(closeTimerRef.current)
      setOpen(false)
      return
    }
    window.clearTimeout(closeTimerRef.current)
    closeTimerRef.current = window.setTimeout(() => setOpen(false), 80)
  }

  const handlePointerEnter = (event) => {
    if (event.pointerType !== 'touch') show(false)
  }
  const handlePointerLeave = (event) => {
    if (event.pointerType !== 'touch') hide(false)
  }
  const handlePointerDown = (event) => {
    const pointerType = event.pointerType || 'mouse'
    lastPointerTypeRef.current = pointerType
    if (pointerType === 'touch') lastTouchAtRef.current = Date.now()
  }
  const handleClick = () => {
    if (lastPointerTypeRef.current === 'touch') {
      if (open) hide(true)
      else show(true)
    }
  }
  const handleFocus = () => {
    // Фокус сразу после тапа не должен дублировать тап-переключение.
    if (Date.now() - lastTouchAtRef.current < 600) return
    show(true)
  }
  const handleBlur = (event) => {
    if (wrapperRef.current && event.relatedTarget instanceof Node && wrapperRef.current.contains(event.relatedTarget)) {
      return
    }
    hide(true)
  }
  const handleKeyDown = (event) => {
    if (event.key === 'Escape' && open) {
      hide(true)
    }
  }

  const positionClass = {
    top: 'bottom-full left-1/2 mb-2 -translate-x-1/2',
    bottom: 'top-full left-1/2 mt-2 -translate-x-1/2',
    left: 'right-full top-1/2 mr-2 -translate-y-1/2',
    right: 'left-full top-1/2 ml-2 -translate-y-1/2',
  }[side] || 'bottom-full left-1/2 mb-2 -translate-x-1/2'

  const trigger = isValidElement(children)
    ? cloneElement(children, {
        'aria-describedby': [children.props['aria-describedby'], open ? id : undefined]
          .filter(Boolean)
          .join(' ') || undefined,
      })
    : children

  return (
    <span
      ref={wrapperRef}
      className={`relative inline-flex ${className}`.trim()}
      onPointerEnter={handlePointerEnter}
      onPointerLeave={handlePointerLeave}
      onPointerDown={handlePointerDown}
      onClick={handleClick}
      onFocus={handleFocus}
      onBlur={handleBlur}
      onKeyDown={handleKeyDown}
    >
      {trigger}
      {open && !disabled ? (
        <span
          role="tooltip"
          id={id}
          className={`pointer-events-none absolute z-50 w-max max-w-[min(16rem,calc(100vw-2rem))] rounded-lg border border-border bg-panelLight px-2.5 py-1.5 text-xs leading-snug text-silver shadow-xl ${positionClass} ${tooltipClassName}`.trim()}
        >
          {content}
        </span>
      ) : null}
    </span>
  )
}
