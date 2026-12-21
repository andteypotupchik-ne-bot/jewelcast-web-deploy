import { useEffect, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { api } from '../api'
import { useAuth } from '../AuthContext'
import Logo from '../components/ui/Logo'
import { Spinner } from '../components/ui/Bits'

export default function VerifyEmail() {
  const { refresh } = useAuth()
  const [params] = useSearchParams()
  const token = (params.get('token') || '').trim()
  const navigate = useNavigate()
  const started = useRef(false)
  const [state, setState] = useState(token ? 'loading' : 'error')
  const [error, setError] = useState('')

  useEffect(() => {
    if (!token || started.current) return
    started.current = true
    let alive = true
    api.verifyEmail(token)
      .then(async () => {
        await refresh()
        if (alive) setState('done')
      })
      .catch((err) => {
        if (!alive) return
        setError(err.message || 'Ссылка подтверждения устарела или недействительна')
        setState('error')
      })
    return () => {
      alive = false
    }
  }, [token, refresh])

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
                <p className="text-sm text-silver">Подтверждаем email…</p>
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
                <p className="text-xs text-muted leading-relaxed">
                  {error || 'В ссылке нет токена подтверждения. Запросите новое письмо в профиле.'}
                </p>
                <button
                  type="button"
                  onClick={() => navigate('/', { replace: true })}
                  className="w-full h-11 rounded-lg bg-silver text-bg text-sm font-semibold hover:opacity-90 transition"
                >
                  На главную
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
