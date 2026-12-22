import { useEffect, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { api } from '../api'
import { useAuth } from '../AuthContext'
import Logo from '../components/ui/Logo'
import { Spinner } from '../components/ui/Bits'

function sanitizeBlockedReason(value) {
  if (typeof value !== 'string') return ''
  let clean = ''
  for (const char of value) {
    const code = char.charCodeAt(0)
    clean += code < 32 || code === 127 ? ' ' : char
  }
  return clean.replace(/\s+/g, ' ').trim().slice(0, 300)
}

function verifyErrorMessage(err) {
  const code = err?.data?.error
  if (code === 'bad_token') return err?.message || 'Ссылка подтверждения устарела или уже использована. Запросите новую ссылку.'
  if (code === 'account_blocked') {
    const reason = sanitizeBlockedReason(err?.data?.reason)
    return reason ? `Аккаунт заблокирован. Причина: ${reason}` : (err?.message || 'Аккаунт заблокирован. Обратитесь в поддержку.')
  }
  if (err?.status === 429 || code === 'rate_limited') return err?.message || 'Слишком много попыток. Попробуйте позже.'
  if (err?.status === 401) return 'Сессия истекла. Войдите снова.'
  if (err?.status === 403) return err?.message || 'Недостаточно прав'
  if (!err?.status && (err?.name === 'TypeError' || /fetch|network|load failed/i.test(err?.message || ''))) {
    return 'Не удалось связаться с сервером. Проверьте соединение и попробуйте открыть ссылку ещё раз.'
  }
  if (err?.status >= 500) return err?.message || 'Сервер временно недоступен. Попробуйте ещё раз.'
  return err?.message || 'Ссылка подтверждения устарела или недействительна'
}

export default function VerifyEmail() {
  const { user, refresh } = useAuth()
  const [params] = useSearchParams()
  const token = (params.get('token') || '').trim()
  const navigate = useNavigate()
  const requestRef = useRef({ token: '', promise: null })
  const [state, setState] = useState(token ? 'loading' : 'error')
  const [error, setError] = useState('')
  const [errorKind, setErrorKind] = useState(token ? '' : 'missing')
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    if (!token) {
      requestRef.current = { token: '', promise: null }
      setError('')
      setErrorKind('missing')
      setState('error')
      return undefined
    }
    let alive = true
    if (requestRef.current.token !== token || !requestRef.current.promise) {
      requestRef.current = { token, promise: api.verifyEmail(token) }
    }
    setError('')
    setErrorKind('')
    setState('loading')
    requestRef.current.promise
      .then(async () => {
        if (!alive) return
        try {
          await refresh()
        } catch {
          // Подтверждение уже прошло; ошибка обновления профиля не должна скрывать успех.
        }
        if (alive) setState('done')
      })
      .catch((err) => {
        if (!alive) return
        const code = err?.data?.error
        setError(verifyErrorMessage(err))
        setErrorKind(code === 'bad_token' ? 'terminal' : 'transient')
        setState('error')
      })
    return () => {
      alive = false
    }
  }, [token, refresh, attempt])

  const requestNewLink = () => {
    try {
      sessionStorage.setItem('jc_auth_mode', 'forgot')
    } catch {
      // ignore
    }
    navigate('/', { replace: true })
  }

  const retry = () => {
    requestRef.current = { token: '', promise: null }
    setError('')
    setErrorKind('')
    setState('loading')
    setAttempt((value) => value + 1)
  }

  const isTerminal = errorKind === 'terminal'
  const isMissing = errorKind === 'missing'

  return (
    <div className="brand-bg min-h-screen bg-bg text-text relative overflow-hidden flex flex-col">
      <div className="pointer-events-none absolute inset-0 opacity-60 [background:radial-gradient(ellipse_at_20%_0%,rgba(192,197,206,0.14),transparent_55%),radial-gradient(ellipse_at_90%_80%,rgba(212,175,55,0.10),transparent_50%)]" />
      <main id="main-content" className="relative flex-1 flex flex-col items-center justify-center px-5 py-10">
        <div className="w-full max-w-md">
          <div className="flex justify-center mb-6">
            <Logo />
          </div>
          <div className="brand-glass bg-panel/90 border border-border rounded-2xl shadow-2xl p-6 space-y-4 text-center">
            {state === 'loading' && (
              <>
                <Spinner className="w-6 h-6 mx-auto text-silver" label="" />
                <p role="status" className="text-sm text-silver">Подтверждаем email…</p>
              </>
            )}
            {state === 'done' && (
              <>
                <h1 className="brand-metal-text text-2xl font-bold tracking-tight">Email подтверждён</h1>
                <p className="text-xs text-muted leading-relaxed">
                  Спасибо! Теперь на этот адрес будут приходить уведомления и ссылки восстановления пароля.
                </p>
                {user ? (
                  <button
                    type="button"
                    onClick={() => navigate('/library', { replace: true })}
                    className="w-full h-11 rounded-lg bg-silver text-bg text-sm font-semibold hover:opacity-90 transition"
                  >
                    Открыть кабинет
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => navigate('/', { replace: true })}
                    className="w-full h-11 rounded-lg bg-silver text-bg text-sm font-semibold hover:opacity-90 transition"
                  >
                    Открыть JewelCast
                  </button>
                )}
              </>
            )}
            {state === 'error' && (
              <>
                <h1 className="brand-metal-text text-2xl font-bold tracking-tight">
                  {isMissing ? 'Ссылка неполная' : 'Не удалось подтвердить'}
                </h1>
                <p role="alert" className="text-xs text-muted leading-relaxed">
                  {isMissing
                    ? 'В ссылке нет токена подтверждения. Запросите новое письмо в профиле.'
                    : (error || 'Ссылка подтверждения устарела или недействительна')}
                </p>
                <div className="flex flex-col gap-2">
                  {isTerminal && (
                    <button
                      type="button"
                      onClick={requestNewLink}
                      className="w-full h-11 rounded-lg bg-silver text-bg text-sm font-semibold hover:opacity-90 transition"
                    >
                      Запросить новую ссылку
                    </button>
                  )}
                  {token && !isTerminal && (
                    <button
                      type="button"
                      onClick={retry}
                      className="w-full h-11 rounded-lg bg-silver text-bg text-sm font-semibold hover:opacity-90 transition"
                    >
                      Повторить
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => navigate('/', { replace: true })}
                    className="w-full h-11 rounded-lg border border-border bg-panel text-silver hover:border-silver/50 text-sm font-semibold hover:opacity-90 transition"
                  >
                    На главную
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      </main>
    </div>
  )
}
