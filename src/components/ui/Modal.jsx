import { useEffect, useId, useRef } from 'react'

// Общий стек открытых модалок: только верхняя перехватывает Escape/Tab,
// а блокировка прокрутки страницы живёт, пока открыта хотя бы одна модалка.
const modalStack = []
let scrollLocks = 0
let savedScrollState = null

// Открыта ли сейчас хотя бы одна модалка (используется глобальными горячими клавишами).
export function isAnyModalOpen() {
  return modalStack.length > 0
}

export function getModalStackSize() {
  return modalStack.length
}

const focusableSelector = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[contenteditable="true"]',
  '[tabindex]:not([tabindex="-1"])',
].join(', ')

function focusElement(element) {
  if (!element || typeof element.focus !== 'function') return
  try {
    element.focus({ preventScroll: true })
  } catch {
    element.focus()
  }
}

function lockScroll() {
  scrollLocks += 1
  if (scrollLocks > 1) return
  const body = document.body
  const html = document.documentElement
  // Компенсируем ширину классического скроллбара, чтобы фон не дёргался при открытии.
  const scrollbarWidth = Math.max(0, window.innerWidth - html.clientWidth)
  savedScrollState = {
    bodyOverflow: body.style.overflow,
    htmlOverflow: html.style.overflow,
    bodyPaddingRight: body.style.paddingRight,
  }
  if (scrollbarWidth > 0) {
    const paddingRight = parseFloat(window.getComputedStyle(body).paddingRight) || 0
    body.style.paddingRight = `${paddingRight + scrollbarWidth}px`
  }
  body.style.overflow = 'hidden'
  html.style.overflow = 'hidden'
}

function unlockScroll() {
  scrollLocks = Math.max(0, scrollLocks - 1)
  if (scrollLocks > 0 || !savedScrollState) return
  const body = document.body
  const html = document.documentElement
  body.style.overflow = savedScrollState.bodyOverflow
  html.style.overflow = savedScrollState.htmlOverflow
  body.style.paddingRight = savedScrollState.bodyPaddingRight
  savedScrollState = null
}

export default function Modal({
  open,
  onClose,
  title,
  subtitle,
  children,
  footer,
  width = 'max-w-lg',
  role = 'dialog',
  busy = false,
  initialFocusRef,
  describedBy,
}) {
  const dialogRef = useRef(null)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  const initialFocusRefHolder = useRef(initialFocusRef)
  initialFocusRefHolder.current = initialFocusRef
  const instanceId = useId()
  const titleId = `${instanceId}-title`
  const subtitleId = `${instanceId}-subtitle`
  const canClose = typeof onClose === 'function'

  useEffect(() => {
    if (!open) return undefined
    const previous = document.activeElement
    const entry = { id: instanceId }
    modalStack.push(entry)
    lockScroll()

    const getFocusable = () => {
      const dialog = dialogRef.current
      if (!dialog) return []
      return [...dialog.querySelectorAll(focusableSelector)].filter((el) => {
        if (el.closest('[inert]')) return false
        const cs = window.getComputedStyle(el)
        const rect = el.getBoundingClientRect()
        return cs.display !== 'none' && cs.visibility !== 'hidden' && rect.width > 0 && rect.height > 0
      })
    }

    const isTop = () => modalStack[modalStack.length - 1]?.id === instanceId

    const handler = (event) => {
      if (!isTop()) return
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        if (typeof onCloseRef.current === 'function') onCloseRef.current()
        return
      }
      if (event.key !== 'Tab') return
      const dialog = dialogRef.current
      const items = getFocusable()
      if (items.length === 0) {
        event.preventDefault()
        focusElement(dialog)
        return
      }
      const first = items[0]
      const last = items[items.length - 1]
      const active = document.activeElement
      if (!items.includes(active)) {
        event.preventDefault()
        focusElement(event.shiftKey ? last : first)
      } else if (event.shiftKey && active === first) {
        event.preventDefault()
        focusElement(last)
      } else if (!event.shiftKey && active === last) {
        event.preventDefault()
        focusElement(first)
      }
    }

    const handleFocusIn = (event) => {
      if (!isTop()) return
      const dialog = dialogRef.current
      if (!dialog || dialog.contains(event.target)) return
      const items = getFocusable()
      focusElement(items[0] || dialog)
    }

    window.addEventListener('keydown', handler, true)
    document.addEventListener('focusin', handleFocusIn)
    const frame = requestAnimationFrame(() => {
      const dialog = dialogRef.current
      if (!dialog || dialog.contains(document.activeElement)) return
      const preferred = initialFocusRefHolder.current?.current
      const target = preferred && dialog.contains(preferred) && !preferred.disabled ? preferred : dialog
      focusElement(target)
    })

    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('keydown', handler, true)
      document.removeEventListener('focusin', handleFocusIn)
      const index = modalStack.indexOf(entry)
      if (index !== -1) modalStack.splice(index, 1)
      unlockScroll()
      if (previous && typeof previous.focus === 'function' && document.contains(previous)) {
        focusElement(previous)
      }
    }
  }, [open, instanceId])

  if (!open) return null

  const handleBackdropClick = () => {
    if (typeof onCloseRef.current === 'function') onCloseRef.current()
  }

  return (
    <div className="modal-viewport fixed inset-0 z-[200] flex items-end desktop:items-center justify-center bg-black/70 desktop:backdrop-blur-sm">
      <div
        className="absolute inset-0 cursor-default"
        aria-hidden="true"
        onClick={handleBackdropClick}
      />
      <div
        ref={dialogRef}
        role={role}
        aria-modal="true"
        aria-labelledby={title ? titleId : undefined}
        aria-label={title ? undefined : 'Диалог'}
        aria-describedby={describedBy || (subtitle ? subtitleId : undefined)}
        aria-busy={busy || undefined}
        tabIndex={-1}
        className={`modal-enter modal-sheet relative w-full ${width} bg-panel border-t desktop:border border-border rounded-t-2xl desktop:rounded-2xl shadow-2xl flex flex-col focus:outline-none`}
      >
        <div className="modal-handle mx-auto mt-2.5 h-1 w-10 rounded-full bg-border shrink-0" aria-hidden="true" />
        <div className="flex items-start justify-between gap-4 pl-5 pr-3 desktop:px-5 pt-3 desktop:pt-5 pb-4 border-b border-border shrink-0">
          <div className="min-w-0">
            {title ? (
              <h2 id={titleId} className="text-sm font-bold text-silver uppercase tracking-wider">{title}</h2>
            ) : null}
            {subtitle && <div id={subtitleId} className="text-xs text-muted mt-1">{subtitle}</div>}
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={!canClose}
            aria-label="Закрыть окно"
            className="w-11 h-11 -mt-2 -mr-1 rounded-xl text-muted hover:text-white hover:bg-panelLight transition-colors flex items-center justify-center shrink-0 disabled:opacity-40"
          >
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
              <path d="M6 6l12 12" /><path d="M18 6 6 18" />
            </svg>
          </button>
        </div>
        <div className={`p-5 overflow-y-auto overscroll-contain min-h-0 ${footer ? '' : 'modal-body-safe'}`}>{children}</div>
        {footer && <div className="safe-bottom p-4 border-t border-border shrink-0">{footer}</div>}
      </div>
    </div>
  )
}
