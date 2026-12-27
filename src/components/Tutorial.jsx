import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import useMediaQuery from '../useMediaQuery'
import { TelegramIcon } from './ui/icons'

export default function Tutorial({ open, steps = [], onClose, onAction }) {
  const [index, setIndex] = useState(0)
  const [rect, setRect] = useState(null)
  const [cardHeight, setCardHeight] = useState(220)
  const [wasOpen, setWasOpen] = useState(open)
  const cardRef = useRef(null)
  const scrollTimer = useRef(null)
  const measureRafRef = useRef(0)
  const reducedMotion = useMediaQuery('(prefers-reduced-motion: reduce)')

  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) setIndex(0)
  }

  const total = steps.length
  const safeIndex = total > 0 ? Math.min(Math.max(index, 0), total - 1) : 0
  const step = steps[safeIndex]
  const hasStep = Boolean(step)

  const measure = useCallback((scroll = false) => {
    if (scrollTimer.current) {
      clearTimeout(scrollTimer.current)
      scrollTimer.current = null
    }
    if (!step?.target) {
      setRect(null)
      return
    }
    const el = document.querySelector(`[data-tour="${step.target}"]`)
    if (!el) {
      setRect(null)
      return
    }
    const set = () => {
      const next = el.getBoundingClientRect()
      setRect((prev) => (
        prev
        && Math.abs(prev.top - next.top) < 0.5
        && Math.abs(prev.left - next.left) < 0.5
        && Math.abs(prev.width - next.width) < 0.5
        && Math.abs(prev.height - next.height) < 0.5
          ? prev
          : { top: next.top, left: next.left, width: next.width, height: next.height }
      ))
    }
    set()
    if (!scroll) return
    const r = el.getBoundingClientRect()
    if (r.top < 80 || r.bottom > window.innerHeight - 80) {
      el.scrollIntoView?.({ behavior: reducedMotion ? 'auto' : 'smooth', block: 'center' })
      if (reducedMotion) set()
      else scrollTimer.current = window.setTimeout(set, 380)
    }
  }, [reducedMotion, step])

  useLayoutEffect(() => {
    if (!open || !step) return undefined
    measure(true)
    return () => {
      if (scrollTimer.current) {
        clearTimeout(scrollTimer.current)
        scrollTimer.current = null
      }
    }
  }, [open, step, measure])

  useEffect(() => () => {
    if (scrollTimer.current) clearTimeout(scrollTimer.current)
  }, [])

  useLayoutEffect(() => {
    if (!open) return
    const height = cardRef.current?.offsetHeight
    if (height && Math.abs(height - cardHeight) > 1) setCardHeight(height)
  })

  useEffect(() => {
    if (!open) return undefined
    const update = () => measure(false)
    const onScroll = () => {
      if (measureRafRef.current) return
      measureRafRef.current = window.requestAnimationFrame(() => {
        measureRafRef.current = 0
        measure(false)
      })
    }
    window.addEventListener('resize', update)
    window.addEventListener('scroll', onScroll, true)
    return () => {
      window.removeEventListener('resize', update)
      window.removeEventListener('scroll', onScroll, true)
      if (measureRafRef.current) {
        window.cancelAnimationFrame(measureRafRef.current)
        measureRafRef.current = 0
      }
    }
  }, [open, measure])

  useEffect(() => {
    if (!open || !hasStep) return undefined
    const previous = document.activeElement
    const card = cardRef.current
    if (card && !card.contains(document.activeElement)) {
      try {
        card.focus({ preventScroll: true })
      } catch {
        card.focus()
      }
    }
    return () => {
      if (previous && typeof previous.focus === 'function' && document.contains(previous)) {
        try {
          previous.focus({ preventScroll: true })
        } catch {
          // ignore
        }
      }
    }
  }, [open, hasStep])

  const finish = useCallback(() => onClose?.(), [onClose])

  useEffect(() => {
    if (!open) return undefined
    const handler = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        finish()
        return
      }
      if (event.key === 'ArrowRight') {
        if (total === 0) return
        event.preventDefault()
        event.stopPropagation()
        if (safeIndex >= total - 1) finish()
        else setIndex(Math.min(total - 1, safeIndex + 1))
        return
      }
      if (event.key === 'ArrowLeft') {
        if (total === 0) return
        event.preventDefault()
        event.stopPropagation()
        setIndex(Math.max(0, safeIndex - 1))
        return
      }
      if (event.key !== 'Tab') return
      const card = cardRef.current
      if (!card) return
      const items = [...card.querySelectorAll('button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')]
        .filter((el) => {
          const box = el.getBoundingClientRect()
          return box.width > 0 && box.height > 0
        })
      if (items.length === 0) {
        event.preventDefault()
        card.focus()
        return
      }
      const first = items[0]
      const last = items[items.length - 1]
      const active = document.activeElement
      if (!card.contains(active)) {
        event.preventDefault()
        ;(event.shiftKey ? last : first).focus()
      } else if (event.shiftKey && (active === first || active === card)) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && active === last) {
        event.preventDefault()
        first.focus()
      }
    }
    window.addEventListener('keydown', handler, true)
    return () => window.removeEventListener('keydown', handler, true)
  }, [open, safeIndex, total, finish])

  if (!open || !step) return null

  const isLast = safeIndex >= total - 1
  const pad = 8
  const viewportW = typeof window !== 'undefined' ? window.innerWidth : 1200
  const viewportH = typeof window !== 'undefined' ? window.innerHeight : 800
  const width = Math.min(360, viewportW - 24)
  let left = viewportW / 2 - width / 2
  let top = Math.max(12, viewportH / 2 - cardHeight / 2)
  if (rect) {
    left = Math.min(Math.max(12, rect.left + rect.width / 2 - width / 2), viewportW - width - 12)
    const below = rect.top + rect.height + 18
    const above = rect.top - 18 - cardHeight
    if (below + cardHeight < viewportH - 12) top = below
    else if (above >= 12) top = above
    else top = Math.min(Math.max(76, rect.top + 16), Math.max(12, viewportH - cardHeight - 12))
  }

  return (
    <>
      <div className="fixed inset-0 z-[139]" aria-hidden="true" onClick={(event) => event.preventDefault()} />
      {rect && (
        <div
          className="fixed z-[140] pointer-events-none rounded-xl border-2 border-silver/90"
          style={{
            top: Math.max(4, rect.top - pad),
            left: Math.max(4, rect.left - pad),
            width: Math.min(viewportW - 8, rect.width + pad * 2),
            height: Math.min(viewportH - 8, rect.height + pad * 2),
            boxShadow: '0 0 0 9999px rgba(0,0,0,0.72)',
          }}
        />
      )}
      {!rect && <div className="fixed inset-0 z-[140] bg-black/72 pointer-events-none" />}
      <div
        ref={cardRef}
        role="dialog"
        aria-modal="true"
        aria-label="Мини-туториал"
        tabIndex={-1}
        className="brand-glass fixed z-[150] bg-panel border border-border rounded-2xl shadow-2xl p-4 animate-fade-in focus:outline-none"
        style={{ left, top, width, maxHeight: 'calc(100dvh - 24px)', overflowY: 'auto' }}
      >
        <div className="flex items-center justify-between gap-3">
          <div className="text-[10px] uppercase tracking-[0.18em] text-muted">
            Мини-туториал · {safeIndex + 1} / {total}
          </div>
          <div className="flex items-center gap-1" aria-hidden="true">
            {steps.map((item, i) => (
              <span
                key={`${item.target || 'step'}-${i}`}
                className={`w-1.5 h-1.5 rounded-full ${i === safeIndex ? 'bg-silver' : 'bg-border'}`}
              />
            ))}
          </div>
        </div>
        <div className="mt-2.5 text-[15px] font-semibold text-white leading-snug" aria-live="polite">{step.title}</div>
        <p className="mt-1.5 text-[13px] text-muted leading-relaxed">{step.text}</p>
        {step.action && (
          <button
            type="button"
            onClick={() => onAction?.(step.action.id)}
            className="mt-3 w-full h-12 rounded-xl bg-gradient-to-r from-[#2AABEE] to-[#229ED9] text-white text-xs font-semibold shadow-[0_8px_24px_rgba(42,171,238,0.3)] hover:brightness-110 active:scale-[0.99] transition-[filter,transform] inline-flex items-center justify-center gap-2"
          >
            {step.action.id === 'telegram' && <TelegramIcon className="w-4 h-4" />}
            {step.action.label}
            <span className="text-white/80">→</span>
          </button>
        )}
        <div className="mt-4 flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={finish}
            className="min-h-11 px-2 -mx-2 rounded-lg text-xs text-muted hover:text-silver hover:bg-panelLight transition-colors inline-flex items-center"
          >
            Пропустить
          </button>
          <div className="flex items-center gap-2">
            {safeIndex > 0 && (
              <button
                type="button"
                onClick={() => {
                  const next = Math.max(0, safeIndex - 1)
                  setIndex(next)
                  if (next === 0) {
                    window.requestAnimationFrame(() => cardRef.current?.focus?.({ preventScroll: true }))
                  }
                }}
                className="h-11 px-4 rounded-xl border border-border text-xs text-silver hover:border-silver/50 transition"
              >
                Назад
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                if (isLast) finish()
                else setIndex(Math.min(total - 1, safeIndex + 1))
              }}
              className="h-11 px-4 rounded-xl bg-silver text-bg text-xs font-semibold hover:opacity-90 transition"
            >
              {isLast ? 'Понятно' : 'Далее'}
            </button>
          </div>
        </div>
      </div>
    </>
  )
}
