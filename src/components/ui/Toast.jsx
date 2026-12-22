import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'

// Всплывающие уведомления: до 3 одновременно, ошибки не исчезают сами,
// таймер встаёт на паузу при наведении/фокусе и в скрытой вкладке.
// API: const { push, dismiss, clear } = useToast()
// push({ tone: 'success' | 'error' | 'warning' | 'info', message, duration, action, key })

const ToastContext = createContext(null)
const MAX_VISIBLE = 3
const DEFAULT_DURATION = 5000
const TONES = new Set(['success', 'error', 'warning', 'info'])
const noopToast = { push: () => null, dismiss: () => {}, clear: () => {} }
let toastSeq = 0

function ToastIcon({ tone }) {
  if (tone === 'success') {
    return (
      <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <circle cx="12" cy="12" r="9" />
        <path d="m8.2 12.4 2.5 2.5 5.1-5.4" />
      </svg>
    )
  }
  if (tone === 'error') {
    return (
      <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <circle cx="12" cy="12" r="9" />
        <path d="M12 7.5v5.5" />
        <path d="M12 16.4h.01" />
      </svg>
    )
  }
  if (tone === 'warning') {
    return (
      <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M12 4.2 21 19.5H3L12 4.2Z" />
        <path d="M12 10v4.2" />
        <path d="M12 16.9h.01" />
      </svg>
    )
  }
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v5.5" />
      <path d="M12 7.7h.01" />
    </svg>
  )
}

function normalizeToast(raw) {
  if (!raw || typeof raw.message !== 'string' || !raw.message.trim()) return null
  const tone = TONES.has(raw.tone) ? raw.tone : 'info'
  let duration
  if (tone === 'error') {
    // Ошибки по умолчанию висят, пока пользователь их не закроет.
    duration = typeof raw.duration === 'number' ? raw.duration : 0
  } else {
    duration = typeof raw.duration === 'number' ? raw.duration : DEFAULT_DURATION
  }
  duration = Number.isFinite(duration) && duration > 0 ? duration : 0

  const rawAction = raw.action
  const action =
    rawAction &&
    typeof rawAction === 'object' &&
    typeof rawAction.label === 'string' &&
    rawAction.label.trim()
      ? {
          label: rawAction.label.trim(),
          onClick: typeof rawAction.onClick === 'function' ? rawAction.onClick : null,
          dismissOnClick: rawAction.dismissOnClick !== false,
        }
      : null

  toastSeq += 1
  return {
    id: `toast-${toastSeq}`,
    key: raw.key !== undefined && raw.key !== null ? String(raw.key) : null,
    tone,
    message: raw.message.trim(),
    duration,
    action,
  }
}

function ToastItem({ toast, onDismiss }) {
  const [paused, setPaused] = useState(false)
  const [pageHidden, setPageHidden] = useState(
    () => typeof document !== 'undefined' && document.visibilityState === 'hidden',
  )
  const remainingRef = useRef(toast.duration)
  const deadlineRef = useRef(0)
  const { id, duration, tone, message, action } = toast

  useEffect(() => {
    if (typeof document === 'undefined') return undefined
    const handleVisibility = () => setPageHidden(document.visibilityState === 'hidden')
    document.addEventListener('visibilitychange', handleVisibility)
    return () => document.removeEventListener('visibilitychange', handleVisibility)
  }, [])

  useEffect(() => {
    if (!duration || duration <= 0 || paused || pageHidden) return undefined
    const remaining = Math.max(0, remainingRef.current)
    if (remaining <= 0) {
      onDismiss(id)
      return undefined
    }
    deadlineRef.current = Date.now() + remaining
    const timer = window.setTimeout(() => {
      remainingRef.current = 0
      onDismiss(id)
    }, remaining)
    return () => {
      window.clearTimeout(timer)
      // Возвращаем неистёкший остаток, чтобы пауза не сбрасывала таймер.
      if (deadlineRef.current) {
        remainingRef.current = Math.max(0, deadlineRef.current - Date.now())
        deadlineRef.current = 0
      }
    }
  }, [duration, paused, pageHidden, id, onDismiss])

  const handlePointerEnter = (event) => {
    if (event.pointerType !== 'touch') setPaused(true)
  }
  const handlePointerLeave = (event) => {
    if (event.pointerType !== 'touch') setPaused(false)
  }
  const handleFocus = () => setPaused(true)
  const handleBlur = (event) => {
    if (!event.currentTarget.contains(event.relatedTarget)) setPaused(false)
  }
  const handleAction = () => {
    try {
      const result = action?.onClick?.()
      if (result && typeof result.catch === 'function') result.catch(() => {})
    } finally {
      if (!action || action.dismissOnClick) onDismiss(id)
    }
  }

  return (
    <div
      className={`jc-toast jc-toast--${tone}`}
      onPointerEnter={handlePointerEnter}
      onPointerLeave={handlePointerLeave}
      onFocus={handleFocus}
      onBlur={handleBlur}
    >
      <span className="jc-toast__icon" aria-hidden="true">
        <ToastIcon tone={tone} />
      </span>
      <div className="jc-toast__body">
        <p className="jc-toast__message">{message}</p>
        {action ? (
          <button type="button" className="jc-toast__action" onClick={handleAction}>
            {action.label}
          </button>
        ) : null}
      </div>
      <button
        type="button"
        className="jc-toast__close"
        onClick={() => onDismiss(id)}
        aria-label="Закрыть уведомление"
      >
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
          <path d="M6 6l12 12" />
          <path d="M18 6 6 18" />
        </svg>
      </button>
    </div>
  )
}

export function ToastProvider({ children }) {
  const [toasts, setToasts] = useState([])

  const dismiss = useCallback((id) => {
    setToasts((previous) => previous.filter((toast) => toast.id !== id))
  }, [])

  const clear = useCallback(() => setToasts([]), [])

  const push = useCallback((input, extraOptions) => {
    const raw = typeof input === 'string' ? { message: input, ...extraOptions } : input
    const toast = normalizeToast(raw)
    if (!toast) return null
    setToasts((previous) => {
      // Дедупликация по key: старая версия уведомления заменяется новой.
      const next = toast.key ? previous.filter((item) => item.key !== toast.key) : previous.slice()
      next.push(toast)
      while (next.length > MAX_VISIBLE) {
        // При переполнении вытесняем самое старое не-error уведомление.
        const index = next.findIndex((item) => item.tone !== 'error')
        next.splice(index === -1 ? 0 : index, 1)
      }
      return next
    })
    return toast.id
  }, [])

  const value = useMemo(() => ({ push, dismiss, clear }), [push, dismiss, clear])

  const politeToasts = toasts.filter((toast) => toast.tone !== 'error')
  const assertiveToasts = toasts.filter((toast) => toast.tone === 'error')

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div className="jc-toast-viewport">
        <div role="alert" aria-live="assertive" aria-atomic="false" className="jc-toast-region">
          {assertiveToasts.map((toast) => (
            <ToastItem key={toast.id} toast={toast} onDismiss={dismiss} />
          ))}
        </div>
        <div role="status" aria-live="polite" aria-atomic="false" className="jc-toast-region">
          {politeToasts.map((toast) => (
            <ToastItem key={toast.id} toast={toast} onDismiss={dismiss} />
          ))}
        </div>
      </div>
    </ToastContext.Provider>
  )
}

// Вне ToastProvider возвращает безопасную «пустышку», чтобы компоненты не падали.
export function useToast() {
  return useContext(ToastContext) || noopToast
}

export default ToastProvider
