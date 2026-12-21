import { useEffect, useRef } from 'react'

export default function Modal({ open, onClose, title, subtitle, children, footer, width = 'max-w-lg' }) {
  const dialogRef = useRef(null)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  useEffect(() => {
    if (!open) return undefined
    const dialog = dialogRef.current
    const previous = document.activeElement
    const getFocusable = () => (dialog ? [...dialog.querySelectorAll(
      'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    )].filter((el) => {
      const cs = getComputedStyle(el)
      const rect = el.getBoundingClientRect()
      return cs.display !== 'none' && cs.visibility !== 'hidden' && rect.width > 0 && rect.height > 0
    }) : [])
    const handler = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onCloseRef.current?.()
        return
      }
      if (event.key !== 'Tab') return
      const items = getFocusable()
      if (items.length === 0) {
        event.preventDefault()
        dialog?.focus()
        return
      }
      const first = items[0]
      const last = items[items.length - 1]
      const active = document.activeElement
      if (!dialog?.contains(active)) {
        event.preventDefault()
        ;(event.shiftKey ? last : first).focus()
      } else if (event.shiftKey && active === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && active === last) {
        event.preventDefault()
        first.focus()
      }
    }
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    window.addEventListener('keydown', handler, true)
    const frame = requestAnimationFrame(() => {
      const target = dialogRef.current
      if (target && !target.contains(document.activeElement)) {
        try {
          target.focus({ preventScroll: true })
        } catch {
          target.focus()
        }
      }
    })
    return () => {
      cancelAnimationFrame(frame)
      document.body.style.overflow = previousOverflow
      window.removeEventListener('keydown', handler, true)
      if (previous && typeof previous.focus === 'function' && document.contains(previous)) {
        try {
          previous.focus({ preventScroll: true })
        } catch {
          // ignore
        }
      }
    }
  }, [open])

  if (!open) return null

  return (
    <div className="fixed inset-0 z-[200] flex items-end desktop:items-center justify-center bg-black/70 desktop:backdrop-blur-sm p-0 desktop:p-6">
      <button type="button" aria-label="Закрыть" className="absolute inset-0 cursor-default" onClick={onClose} />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={typeof title === 'string' ? title : undefined}
        tabIndex={-1}
        className={`modal-enter modal-sheet relative w-full ${width} bg-panel border-t desktop:border border-border rounded-t-2xl desktop:rounded-2xl shadow-2xl flex flex-col focus:outline-none`}
      >
        <div className="modal-handle mx-auto mt-2.5 h-1 w-10 rounded-full bg-border shrink-0" aria-hidden="true" />
        <div className="flex items-start justify-between gap-4 pl-5 pr-3 desktop:px-5 pt-3 desktop:pt-5 pb-4 border-b border-border shrink-0">
          <div className="min-w-0">
            <div className="text-sm font-bold text-silver uppercase tracking-wider">{title}</div>
            {subtitle && <div className="text-xs text-muted mt-1">{subtitle}</div>}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Закрыть окно"
            className="w-11 h-11 -mt-2 -mr-1 rounded-xl text-muted hover:text-white hover:bg-panelLight transition-colors flex items-center justify-center shrink-0"
          >
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
              <path d="M6 6l12 12" /><path d="M18 6 6 18" />
            </svg>
          </button>
        </div>
        <div className="p-5 overflow-y-auto min-h-0">{children}</div>
        {footer && <div className="safe-bottom p-4 border-t border-border shrink-0">{footer}</div>}
      </div>
    </div>
  )
}
