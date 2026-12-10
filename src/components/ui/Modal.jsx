import { useEffect } from 'react'

export default function Modal({ open, onClose, title, subtitle, children, footer, width = 'max-w-lg' }) {
  useEffect(() => {
    if (!open) return
    const handler = (event) => {
      if (event.key === 'Escape') onClose?.()
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [open, onClose])

  if (!open) return null

  return (
    <div className="fixed inset-0 z-[200] flex items-end md:items-center justify-center bg-black/70 backdrop-blur-sm p-0 md:p-6">
      <button type="button" aria-label="Закрыть" className="absolute inset-0 cursor-default" onClick={onClose} />
      <div
        className={`relative w-full ${width} bg-panel border-t md:border border-border rounded-t-2xl md:rounded-2xl shadow-2xl flex flex-col max-h-[92vh] animate-slide-up md:animate-fade-in`}
      >
        <div className="flex items-start justify-between gap-4 p-5 border-b border-border">
          <div>
            <div className="text-sm font-bold text-silver uppercase tracking-wider">{title}</div>
            {subtitle && <div className="text-xs text-muted mt-1">{subtitle}</div>}
          </div>
          <button type="button" onClick={onClose} className="text-muted hover:text-white transition-colors text-lg leading-none">
            ✕
          </button>
        </div>
        <div className="p-5 overflow-y-auto">{children}</div>
        {footer && <div className="p-4 border-t border-border">{footer}</div>}
      </div>
    </div>
  )
}
