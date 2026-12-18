import { useEffect } from 'react'

export default function Modal({ open, onClose, title, subtitle, children, footer, width = 'max-w-lg' }) {
  useEffect(() => {
    if (!open) return
    const handler = (event) => {
      if (event.key === 'Escape') onClose?.()
    }
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    window.addEventListener('keydown', handler)
    return () => {
      document.body.style.overflow = previousOverflow
      window.removeEventListener('keydown', handler)
    }
  }, [open, onClose])

  if (!open) return null

  return (
    <div className="fixed inset-0 z-[200] flex items-end desktop:items-center justify-center bg-black/70 backdrop-blur-sm p-0 desktop:p-6">
      <button type="button" aria-label="Закрыть" className="absolute inset-0 cursor-default" onClick={onClose} />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={typeof title === 'string' ? title : undefined}
        className={`modal-enter modal-sheet relative w-full ${width} bg-panel border-t desktop:border border-border rounded-t-2xl desktop:rounded-2xl shadow-2xl flex flex-col`}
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
