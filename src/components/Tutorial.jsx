import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { TelegramIcon } from './ui/icons'

export default function Tutorial({ open, steps = [], onClose, onAction }) {
  const [index, setIndex] = useState(0)
  const [rect, setRect] = useState(null)
  const [cardHeight, setCardHeight] = useState(220)
  const cardRef = useRef(null)
  const scrollTimer = useRef(null)

  useEffect(() => {
    if (open) setIndex(0)
  }, [open])

  const step = steps[index]
  const total = steps.length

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
      setRect({ top: next.top, left: next.left, width: next.width, height: next.height })
    }
    set()
    if (!scroll) return
    const r = el.getBoundingClientRect()
    if (r.top < 80 || r.bottom > window.innerHeight - 80) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' })
      scrollTimer.current = window.setTimeout(set, 380)
    }
  }, [step])

  useLayoutEffect(() => {
    if (!open || !step) return
    measure(true)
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
    if (!open) return
    const update = () => measure(false)
    window.addEventListener('resize', update)
    window.addEventListener('scroll', update, true)
    return () => {
      window.removeEventListener('resize', update)
      window.removeEventListener('scroll', update, true)
    }
  }, [open, measure])

  const finish = useCallback(() => onClose?.(), [onClose])

  useEffect(() => {
    if (!open) return
    const handler = (event) => {
      if (event.key === 'Escape') finish()
      if (event.key === 'ArrowRight') {
        if (index >= total - 1) finish()
        else setIndex((current) => Math.min(total - 1, current + 1))
      }
      if (event.key === 'ArrowLeft') setIndex((current) => Math.max(0, current - 1))
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [open, index, total, finish])

  if (!open || !step) return null

  const isLast = index >= total - 1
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
          className="fixed z-[140] pointer-events-none rounded-xl border-2 border-silver/90 transition-all duration-200"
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
        className="brand-glass fixed z-[150] bg-panel border border-border rounded-2xl shadow-2xl p-4 animate-fade-in"
        style={{ left, top, width, maxHeight: 'calc(100dvh - 24px)', overflowY: 'auto' }}
      >
        <div className="flex items-center justify-between gap-3">
          <div className="text-[10px] uppercase tracking-[0.18em] text-muted">
            Мини-туториал · {index + 1} / {total}
          </div>
          <div className="flex items-center gap-1">
            {steps.map((item, i) => (
              <span
                key={`${item.target || 'step'}-${i}`}
                className={`w-1.5 h-1.5 rounded-full ${i === index ? 'bg-silver' : 'bg-border'}`}
              />
            ))}
          </div>
        </div>
        <div className="mt-2.5 text-[15px] font-semibold text-white leading-snug">{step.title}</div>
        <p className="mt-1.5 text-[13px] text-muted leading-relaxed">{step.text}</p>
        {step.action && (
          <button
            type="button"
            onClick={() => onAction?.(step.action.id)}
            className="mt-3 w-full h-12 rounded-xl bg-gradient-to-r from-[#2AABEE] to-[#229ED9] text-white text-xs font-semibold shadow-[0_8px_24px_rgba(42,171,238,0.3)] hover:brightness-110 active:scale-[0.99] transition-all inline-flex items-center justify-center gap-2"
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
            {index > 0 && (
              <button
                type="button"
                onClick={() => setIndex((current) => Math.max(0, current - 1))}
                className="h-11 px-4 rounded-xl border border-border text-xs text-silver hover:border-silver/50 transition"
              >
                Назад
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                if (isLast) finish()
                else setIndex((current) => current + 1)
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
