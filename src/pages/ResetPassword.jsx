import { useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { useAuth } from '../AuthContext'
import { api } from '../api'
import Logo from '../components/ui/Logo'
import { Spinner } from '../components/ui/Bits'

function resetErrorMessage(err) {
  if (err?.status === 401) return 'Сессия истекла. Войдите снова.'
  if (err?.status === 403) return err?.message || 'Недостаточно прав'
  if (!err?.status && (err?.name === 'TypeError' || /fetch|network|load failed/i.test(err?.message || ''))) {
    return 'Не удалось связаться с сервером. Проверьте соединение и попробуйте ещё раз.'
  }
  return err?.message || 'Не удалось сбросить пароль. Запросите новую ссылку.'
}

export default function ResetPassword() {
  const [params] = useSearchParams()
  const token = (params.get('token') || '').trim()
  const { refresh } = useAuth()
  const navigate = useNavigate()
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState(false)
  const [requiresLogin, setRequiresLogin] = useState(false)

  const submit = async (event) => {
    event.preventDefault()
    if (busy) return
    setError('')
    if (password.length < 8) {
      setError('Пароль должен быть не короче 8 символов')
      return
    }
    if (password !== confirm) {
      setError('Пароли не совпадают')
      return
    }
    setBusy(true)
    try {
      const result = await api.resetPassword({ token, password })
      await refresh()
      setRequiresLogin(Boolean(result?.requiresLogin))
      setDone(true)
    } catch (err) {
      setError(resetErrorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="brand-bg min-h-screen bg-bg text-text relative overflow-hidden flex flex-col">
      <div className="pointer-events-none absolute inset-0 opacity-60 [background:radial-gradient(ellipse_at_20%_0%,rgba(192,197,206,0.14),transparent_55%),radial-gradient(ellipse_at_90%_80%,rgba(212,175,55,0.10),transparent_50%)]" />
      <div className="relative flex-1 flex flex-col items-center justify-center px-5 py-10">
        <div className="w-full max-w-md">
          <div className="flex justify-center mb-6">
            <Logo />
          </div>
          <div className="brand-glass bg-panel/90 border border-border rounded-2xl shadow-2xl p-6 space-y-4">
            <div>
              <h1 className="brand-metal-text text-2xl font-bold tracking-tight">Новый пароль</h1>
              <p className="text-xs text-muted mt-2 leading-relaxed">
                Придумайте новый пароль для входа в JewelCast. Старые сессии на других устройствах завершатся.
              </p>
            </div>

            {!token ? (
              <div className="space-y-3">
                <div className="text-xs text-danger bg-danger/10 border border-danger/30 rounded-lg px-3 py-2.5 leading-relaxed">
                  Ссылка неполная: в ней нет токена сброса. Запросите новое письмо на странице входа.
                </div>
                <button
                  type="button"
                  onClick={() => navigate('/')}
                  className="w-full h-11 rounded-lg bg-silver text-bg text-sm font-semibold hover:opacity-90 transition"
                >
                  На страницу входа
                </button>
              </div>
            ) : done ? (
              <div className="space-y-3">
                {requiresLogin ? (
                  <>
                    <div role="status" className="text-xs text-emerald-300 bg-emerald-400/10 border border-emerald-400/25 rounded-lg px-3 py-2.5 leading-relaxed">
                      Пароль изменён. Войдите с новым паролем — потребуется подтверждение 2FA
                    </div>
                    <button
                      type="button"
                      onClick={() => navigate('/')}
                      className="w-full h-11 rounded-lg bg-silver text-bg text-sm font-semibold hover:opacity-90 transition"
                    >
                      Ко входу
                    </button>
                  </>
                ) : (
                  <>
                    <div role="status" className="text-xs text-emerald-300 bg-emerald-400/10 border border-emerald-400/25 rounded-lg px-3 py-2.5 leading-relaxed">
                      Пароль изменён. Вы уже вошли в аккаунт — можно продолжить работу.
                    </div>
                    <button
                      type="button"
                      onClick={() => navigate('/library', { replace: true })}
                      className="w-full h-11 rounded-lg bg-silver text-bg text-sm font-semibold hover:opacity-90 transition"
                    >
                      Перейти в кабинет
                    </button>
                  </>
                )}
              </div>
            ) : (
              <form onSubmit={submit} className="space-y-4">
                <label className="block">
                  <span className="block text-[11px] uppercase tracking-wider text-muted mb-1.5">Новый пароль</span>
                  <input
                    type="password"
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    placeholder="Минимум 8 символов"
                    minLength={8}
                    autoComplete="new-password"
                    required
                    className="w-full h-11 bg-bg border border-border rounded-lg px-3.5 text-base desktop:text-sm text-text placeholder:text-muted/60 outline-none focus:border-silver/60 focus:ring-1 focus:ring-silver/20 transition"
                  />
                </label>
                <label className="block">
                  <span className="block text-[11px] uppercase tracking-wider text-muted mb-1.5">Повторите пароль</span>
                  <input
                    type="password"
                    value={confirm}
                    onChange={(event) => setConfirm(event.target.value)}
                    placeholder="Ещё раз"
                    autoComplete="new-password"
                    required
                    className="w-full h-11 bg-bg border border-border rounded-lg px-3.5 text-base desktop:text-sm text-text placeholder:text-muted/60 outline-none focus:border-silver/60 focus:ring-1 focus:ring-silver/20 transition"
                  />
                </label>
                {error && (
                  <div role="alert" className="text-xs text-danger bg-danger/10 border border-danger/30 rounded-lg px-3 py-2 leading-relaxed">
                    {error}
                  </div>
                )}
                <button
                  type="submit"
                  disabled={busy}
                  className="w-full h-11 rounded-lg bg-silver text-bg text-sm font-semibold hover:opacity-90 transition disabled:opacity-50 flex items-center justify-center gap-2"
                >
                  {busy && <Spinner className="w-4 h-4" />}
                  Сохранить новый пароль
                </button>
                <button
                  type="button"
                  onClick={() => navigate('/')}
                  className="w-full min-h-11 rounded-lg text-xs text-muted hover:text-silver transition-colors"
                >
                  ← Вернуться ко входу
                </button>
              </form>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
