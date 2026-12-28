import { Component, Fragment } from 'react'
import {
  buildErrorDetails,
  copyToClipboard,
  createErrorReference,
  describeError,
  isChunkLoadError,
  reportClientError,
} from '../lib/errors'

const CHUNK_RELOAD_KEY = 'jc-chunk-reload-at'

// Устаревший чанк после выкладки новой версии: один раз перезагружаем страницу,
// повторная ошибка в течение минуты уже показывает экран ошибки (без бесконечного цикла).
export function reloadOnceOnChunkError(error) {
  if (!isChunkLoadError(error) || typeof window === 'undefined') return false
  try {
    const last = Number(window.sessionStorage.getItem(CHUNK_RELOAD_KEY) || 0)
    if (Date.now() - last < 60000) return false
    window.sessionStorage.setItem(CHUNK_RELOAD_KEY, String(Date.now()))
  } catch {
    return false
  }
  window.location.reload()
  return true
}

// Глобальный/маршрутный error boundary. Фолбэк автономен (не зависит от роутера,
// авторизации и UI-кита), показывает понятное сообщение, код ошибки, кнопки
// «Попробовать снова» / «На главную» и копирование очищенных деталей.
export default class ErrorBoundary extends Component {
  constructor(props) {
    super(props)
    this.state = {
      error: null,
      reference: null,
      attempt: 0,
      copied: false,
      copyFailed: false,
    }
    this.componentStack = ''
    this.copyTimer = null
  }

  static getDerivedStateFromError(error) {
    return {
      error,
      reference: createErrorReference(),
      copied: false,
      copyFailed: false,
    }
  }

  componentDidCatch(error, info) {
    this.componentStack = info?.componentStack || ''
    reloadOnceOnChunkError(error)
    reportClientError(error, {
      source: this.props.scope ? `error-boundary:${this.props.scope}` : 'error-boundary',
      reference: this.state.reference || undefined,
      componentStack: this.componentStack,
    })
  }

  componentDidUpdate(prevProps) {
    // При смене маршрута (resetKey) снимаем ошибку, чтобы переход по ссылке работал.
    if (this.state.error && prevProps.resetKey !== this.props.resetKey) {
      this.clearCopyTimer()
      this.componentStack = ''
      this.setState({ error: null, reference: null, copied: false, copyFailed: false })
    }
  }

  componentWillUnmount() {
    this.clearCopyTimer()
  }

  clearCopyTimer = () => {
    if (this.copyTimer) {
      clearTimeout(this.copyTimer)
      this.copyTimer = null
    }
  }

  resetState = (extra = {}) => {
    this.clearCopyTimer()
    this.componentStack = ''
    this.setState({ error: null, reference: null, copied: false, copyFailed: false, ...extra })
  }

  handleRetry = () => {
    try {
      this.props.onReset?.()
    } catch {
      // колбэк не должен мешать повторной попытке
    }
    this.resetState({ attempt: this.state.attempt + 1 })
  }

  handleReload = () => {
    window.location.reload()
  }

  handleHome = () => {
    const { onHome } = this.props
    if (typeof onHome === 'function') {
      this.resetState({ attempt: this.state.attempt + 1 })
      try {
        onHome()
        return
      } catch {
        // если навигация недоступна — уходим на главную полной перезагрузкой
      }
    }
    try {
      window.location.hash = '#/'
    } catch {
      // ignore
    }
    window.location.reload()
  }

  handleCopy = async () => {
    const details = buildErrorDetails(this.state.error, {
      reference: this.state.reference,
      componentStack: this.componentStack,
    })
    const ok = await copyToClipboard(details)
    this.setState({ copied: ok, copyFailed: !ok })
    this.clearCopyTimer()
    this.copyTimer = setTimeout(() => {
      this.copyTimer = null
      this.setState({ copied: false, copyFailed: false })
    }, 2500)
  }

  render() {
    if (!this.state.error) {
      return <Fragment key={this.state.attempt}>{this.props.children}</Fragment>
    }

    const { error, reference, copied, copyFailed } = this.state
    const chunkError = isChunkLoadError(error)
    const message = describeError(
      error,
      'Произошла непредвиденная ошибка. Попробуйте повторить действие или обновить страницу.',
    )
    const details = buildErrorDetails(error, {
      reference,
      componentStack: this.componentStack,
    })
    const primaryClass =
      'inline-flex min-h-11 items-center justify-center rounded-xl bg-silver px-4 text-sm font-semibold text-bg transition hover:opacity-90'
    const secondaryClass =
      'inline-flex min-h-11 items-center justify-center rounded-xl border border-border px-4 text-sm font-semibold text-silver transition hover:border-silver/50'
    const linkButtonClass =
      'inline-flex min-h-11 items-center justify-center rounded-lg px-3 text-xs font-medium text-silver underline-offset-4 transition hover:underline'

    return (
      <main id="main-content" className="viewport-min flex items-center justify-center bg-bg px-5 py-10 text-text">
        <div className="w-full max-w-md text-center" role="alert">
          <div className="text-[11px] uppercase tracking-[0.2em] text-muted">JewelCast</div>
          <h1 className="mt-3 text-xl font-bold text-white">Что-то пошло не так</h1>
          <p className="mt-3 text-sm leading-relaxed text-muted">{message}</p>
          {reference ? (
            <p className="mt-2 font-mono text-[11px] text-muted/80">Код ошибки: {reference}</p>
          ) : null}

          <div className="mt-6 flex flex-col justify-center gap-2.5 xs:flex-row xs:flex-wrap">
            {chunkError ? (
              <button type="button" onClick={this.handleReload} className={primaryClass}>
                Обновить страницу
              </button>
            ) : (
              <button type="button" onClick={this.handleRetry} className={primaryClass}>
                Попробовать снова
              </button>
            )}
            <button type="button" onClick={this.handleHome} className={secondaryClass}>
              На главную
            </button>
          </div>

          <div className="mt-2.5 flex flex-wrap justify-center gap-1">
            {chunkError ? (
              <button type="button" onClick={this.handleRetry} className={linkButtonClass}>
                Попробовать снова
              </button>
            ) : null}
            <button type="button" onClick={this.handleCopy} className={linkButtonClass}>
              {copied ? 'Детали скопированы' : copyFailed ? 'Не удалось скопировать' : 'Скопировать детали'}
            </button>
          </div>
          <p className="sr-only" role="status" aria-live="polite">
            {copied ? 'Детали ошибки скопированы в буфер обмена' : ''}
          </p>
          {copyFailed ? (
            <p className="mt-1 text-[11px] text-muted">Буфер обмена недоступен — выделите текст ниже и скопируйте вручную.</p>
          ) : null}

          <details
            className="mt-4 rounded-xl border border-border bg-panel/70 p-3 text-left"
            open={copyFailed || undefined}
          >
            <summary className="min-h-8 cursor-pointer select-none text-xs font-medium text-silver">
              Технические детали
            </summary>
            <pre className="mt-2 max-h-56 overflow-auto whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed text-muted">
              {details}
            </pre>
          </details>
        </div>
      </main>
    )
  }
}
