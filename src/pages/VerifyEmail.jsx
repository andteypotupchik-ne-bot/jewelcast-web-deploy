import { useEffect, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { api } from '../api'
import { useAuth } from '../AuthContext'
import Logo from '../components/ui/Logo'
import { Spinner } from '../components/ui/Bits'

function verifyErrorMessage(err) {
  if (err?.status === 401) return 'Сессия истекла. Войдите снова.'
  if (err?.status === 403) return err?.message || 'Недостаточно прав'
  if (!err?.status && (err?.name === 'TypeError' || /fetch|network|load failed/i.test(err?.message || ''))) {
    return 'Не удалось связаться с сервером. Проверьте соединение и попробуйте открыть ссылку ещё раз.'
  }
  return err?.message || 'Ссылка подтверждения устарела или недействительна'
}

export default function VerifyEmail() {
  const { refresh } = useAuth()
  const [params] = useSearchParams()
  const token = (params.get('token') || '').trim()
  const navigate = useNavigate()
  const requestRef = useRef({ token: '', promise: null })
  const [state, setState] = useState(token ? 'loading' : 'error')
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    if (!token) {
      requestRef.current = { token: '', promise: null }
      setError('')
      setState('error')
      return undefined
    }
    let alive = true
    if (requestRef.current.token !== token || !requestRef.current.promise) {
      requestRef.current = { token, promise: api.verifyEmail(token) }
    }
    setError('')
    setState('loading')
    requestRef.current.promise
      .then(async () => {
        if (!alive) return
        await refresh()
        if (alive) setState('done')
      })
      .catch((err) => {
        if (!alive) return
        setError(verifyErrorMessage(err))
        setState('error')
      })
    return () => {
      alive = false
    }
  }, [token, refresh, attempt])

  return (
    <div className="brand-bg min-h-screen bg-bg text-text relative overflow-hidden flex flex-col">
      <div className="pointer-events-none absolute inset-0 opacity-60 [background:radial-gradient(ellipse_at_20%_0%,rgba(192,197,206,0.14),transparent_55%),radial-gradient(ellipse_at_90%_80%,rgba(212,175,55,0.10),transparent_50%)]" />
      <div className="relative flex-1 flex flex-col items-center justify-center px-5 py-10">
        <div className="w-full max-w-md">
          <div className="flex justify-center mb-6">
            <Logo />
          </div>
          <div className="brand-glass bg-panel/90 border border-border rounded-2xl shadow-2xl p-6 space-y-4 text-center">
            {state === 'loading' && (
              <>
                <Spinner className="w-6 h-6 mx-auto text-silver" />
                <p role="status" className="text-sm text-silver">Подтверждаем email…</p>
              </>
            )}
            {state === 'done' && (
              <>
                <h1 className="brand-metal-text text-2xl font-bold tracking-tight">Email подтверждён</h1>
                <p className="text-xs text-muted leading-relaxed">
                  Спасибо! Теперь на этот адрес будут приходить уведомления и ссылки восстановления пароля.
                </p>
                <button
                  type="button"
                  onClick={() => navigate('/', { replace: true })}
                  className="w-full h-11 rounded-lg bg-silver text-bg text-sm font-semibold hover:opacity-90 transition"
                >
                  Открыть JewelCast
                </button>
              </>
            )}
            {state === 'error' && (
              <>
                <h1 className="brand-metal-text text-2xl font-bold tracking-tight">Не удалось подтвердить</h1>
                <p role="alert" className="text-xs text-muted leading-relaxed">
                  {error || 'В ссылке нет токена подтверждения. Запросите новое письмо в профиле.'}
                </p>
                <div className="flex flex-col gap-2">
                  {token && (
                    <button
                      type="button"
                      onClick={() => {
                        requestRef.current = { token: '', promise: null }
                        setError('')
                        setState('loading')
                        setAttempt((value) => value + 1)
                      }}
                      className="w-full h-11 rounded-lg bg-silver text-bg text-sm font-semibold hover:opacity-90 transition"
                    >
                      Повторить
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => navigate('/', { replace: true })}
                    className={`w-full h-11 rounded-lg text-sm font-semibold hover:opacity-90 transition ${
                      token
                        ? 'border border-border bg-panel text-silver hover:border-silver/50'
                        : 'bg-silver text-bg'
                    }`}
                  >
                    На главную
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
