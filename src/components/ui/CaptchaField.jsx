import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { api } from '../../api'
import { Spinner } from './Bits'

const INITIAL_CAPTCHA = { id: '', image: '', answer: '', loading: false, error: '' }

// Загружает одноразовую серверную капчу при включении и при смене режима формы.
export function useCaptcha(enabled, refreshKey = '') {
  const [state, setState] = useState(INITIAL_CAPTCHA)
  const requestSeqRef = useRef(0)

  const refresh = useCallback(async () => {
    const seq = (requestSeqRef.current += 1)
    setState({ id: '', image: '', answer: '', loading: true, error: '' })
    try {
      const data = await api.getCaptcha()
      if (seq !== requestSeqRef.current) return
      if (!data?.id || typeof data?.image !== 'string' || !data.image.startsWith('data:image/svg+xml')) {
        throw new Error('bad_captcha_response')
      }
      setState({ id: data.id, image: data.image, answer: '', loading: false, error: '' })
    } catch {
      if (seq !== requestSeqRef.current) return
      setState({
        id: '',
        image: '',
        answer: '',
        loading: false,
        error: 'Не удалось загрузить проверочный код. Нажмите «Обновить».',
      })
    }
  }, [])

  const setAnswer = useCallback((answer) => {
    setState((current) => ({ ...current, answer: String(answer ?? '').slice(0, 16) }))
  }, [])

  useEffect(() => {
    if (!enabled) {
      requestSeqRef.current += 1
      setState(INITIAL_CAPTCHA)
      return
    }
    void refresh()
  }, [enabled, refresh, refreshKey])

  return { ...state, refresh, setAnswer }
}

function RefreshIcon() {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M20 11a8 8 0 1 0-2.3 5.7" />
      <path d="M20 4v7h-7" />
    </svg>
  )
}

export default function CaptchaField({ captcha, inputRef, error = '', disabled = false, onInput = null }) {
  const inputId = useId()
  const errorId = `${inputId}-error`
  const shownError = error || (!captcha.loading ? captcha.error : '')

  return (
    <div>
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <label htmlFor={inputId} className="block text-[11px] uppercase tracking-wider text-muted">
          Проверочный код
        </label>
        <span className="text-[11px] text-muted">Защита от ботов</span>
      </div>
      <div className="flex items-stretch gap-2">
        <div className="h-14 w-[175px] max-w-full shrink-0 overflow-hidden rounded-lg border border-border bg-bg">
          {captcha.image ? (
            <img
              src={captcha.image}
              alt="Проверочный код: введите символы с картинки"
              className="h-full w-full select-none object-contain"
              draggable={false}
            />
          ) : captcha.loading ? (
            <div className="flex h-full items-center justify-center gap-2 text-xs text-muted" role="status">
              <Spinner className="h-4 w-4" label="" />
              Загрузка…
            </div>
          ) : (
            <div className="flex h-full items-center justify-center px-2 text-center text-[11px] leading-tight text-muted">
              Код не загружен
            </div>
          )}
        </div>
        <button
          type="button"
          onClick={() => void captcha.refresh()}
          disabled={disabled || captcha.loading}
          aria-label="Обновить проверочный код"
          className="inline-flex min-h-14 min-w-12 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-border bg-panelLight px-3 text-xs font-medium text-silver transition-colors hover:border-silver/50 hover:text-white disabled:opacity-40"
        >
          <RefreshIcon />
          <span className="hidden min-[380px]:inline">Обновить</span>
        </button>
      </div>
      <input
        id={inputId}
        ref={inputRef}
        value={captcha.answer}
        onChange={(event) => {
          captcha.setAnswer(event.target.value)
          if (onInput) onInput()
        }}
        placeholder="Введите код с картинки"
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="characters"
        spellCheck={false}
        maxLength={8}
        inputMode="text"
        disabled={disabled}
        aria-invalid={shownError ? 'true' : undefined}
        aria-describedby={shownError ? errorId : undefined}
        className={`mt-2 h-11 w-full rounded-lg border bg-bg px-3.5 text-base uppercase tracking-[0.08em] text-text outline-none transition placeholder:normal-case placeholder:tracking-normal placeholder:text-muted/60 focus:ring-1 desktop:text-sm disabled:opacity-50 ${
          shownError
            ? 'border-danger/60 focus:border-danger focus:ring-danger/20'
            : 'border-border focus:border-silver/60 focus:ring-silver/20'
        }`}
      />
      {shownError && (
        <p id={errorId} className="mt-1.5 text-xs leading-relaxed text-danger">{shownError}</p>
      )}
    </div>
  )
}
