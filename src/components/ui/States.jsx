import { Spinner } from './Bits'
import { describeError } from '../../lib/errors'

// Единые состояния экранов: загрузка, пустое состояние и ошибка с повтором.

export function PageLoader({ label = 'Загрузка…', className = '' }) {
  return (
    <div
      role="status"
      aria-live="polite"
      className={`viewport-min flex flex-col items-center justify-center gap-3 bg-bg px-6 text-muted ${className}`.trim()}
    >
      <Spinner className="h-6 w-6 text-silver" label="" />
      <span className="text-xs">{label}</span>
    </div>
  )
}

export function InlineLoader({ label = 'Загрузка…', className = '' }) {
  return (
    <span role="status" aria-live="polite" className={`inline-flex items-center gap-2 text-xs text-muted ${className}`.trim()}>
      <Spinner className="h-4 w-4 text-silver" label="" />
      <span>{label}</span>
    </span>
  )
}

export function EmptyState({ icon, title, description, action, className = '' }) {
  return (
    <div className={`flex flex-col items-center justify-center px-6 py-10 text-center ${className}`.trim()}>
      {icon ? (
        <div
          className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl border border-border bg-panelLight text-silver"
          aria-hidden="true"
        >
          {icon}
        </div>
      ) : null}
      {title ? <h2 className="text-sm font-semibold text-text">{title}</h2> : null}
      {description ? <p className="mt-1.5 max-w-sm text-xs leading-relaxed text-muted">{description}</p> : null}
      {action ? <div className="mt-4 flex flex-wrap items-center justify-center gap-2">{action}</div> : null}
    </div>
  )
}

export function ErrorState({
  title = 'Не удалось загрузить данные',
  message,
  error,
  onRetry,
  retryLabel = 'Повторить',
  action,
  compact = false,
  className = '',
}) {
  const text = message || describeError(error, 'Попробуйте обновить страницу или повторить попытку.')
  return (
    <div
      role="alert"
      className={`flex flex-col items-center justify-center text-center ${compact ? 'px-4 py-6' : 'px-6 py-10'} ${className}`.trim()}
    >
      <div
        className="mb-3 flex h-11 w-11 items-center justify-center rounded-2xl border border-danger/30 bg-danger/10 text-danger"
        aria-hidden="true"
      >
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="12" cy="12" r="9" />
          <path d="M12 8v5" />
          <path d="M12 16.5h.01" />
        </svg>
      </div>
      <h2 className="text-sm font-semibold text-text">{title}</h2>
      <p className="mt-1.5 max-w-sm text-xs leading-relaxed text-muted">{text}</p>
      {onRetry || action ? (
        <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
          {onRetry ? (
            <button
              type="button"
              onClick={onRetry}
              className="min-h-11 rounded-xl bg-silver px-4 text-sm font-semibold text-bg transition hover:opacity-90"
            >
              {retryLabel}
            </button>
          ) : null}
          {action}
        </div>
      ) : null}
    </div>
  )
}
