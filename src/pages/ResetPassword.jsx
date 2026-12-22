import { useId, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { useAuth } from '../AuthContext'
import { api } from '../api'
import Logo from '../components/ui/Logo'
import { Spinner } from '../components/ui/Bits'
import { EyeIcon, EyeOffIcon } from '../components/ui/icons'

function sanitizeBlockedReason(value) {
  if (typeof value !== 'string') return ''
  let clean = ''
  for (const char of value) {
    const code = char.charCodeAt(0)
    clean += code < 32 || code === 127 ? ' ' : char
  }
  return clean.replace(/\s+/g, ' ').trim().slice(0, 300)
}

function resetErrorMessage(err) {
  const code = err?.data?.error
  if (code === 'bad_token') return err?.message || 'Ссылка для сброса пароля устарела или уже использована. Запросите новую.'
  if (code === 'bad_password') return err?.message || 'Пароль не подошёл: минимум 8 символов.'
  if (code === 'account_blocked') {
    const reason = sanitizeBlockedReason(err?.data?.reason)
    return reason ? `Аккаунт заблокирован. Причина: ${reason}` : (err?.message || 'Аккаунт заблокирован. Обратитесь в поддержку.')
  }
  if (err?.status === 429 || code === 'rate_limited') return err?.message || 'Слишком много попыток. Попробуйте позже.'
  if (err?.status === 401) return 'Сессия истекла. Войдите снова.'
  if (err?.status === 403) return err?.message || 'Недостаточно прав'
  if (!err?.status && (err?.name === 'TypeError' || /fetch|network|load failed/i.test(err?.message || ''))) {
    return 'Не удалось связаться с сервером. Проверьте соединение и попробуйте ещё раз.'
  }
  return err?.message || 'Не удалось сбросить пароль. Запросите новую ссылку.'
}

function PasswordField({
  label,
  value,
  onChange,
  placeholder,
  error,
  hint,
  describedBy,
  inputRef,
  autoFocus = false,
  autoComplete = 'new-password',
  minLength,
  maxLength,
  onBlur,
}) {
  const autoId = useId()
  const fieldId = `reset-${autoId}`
  const [visible, setVisible] = useState(false)
  const [capsLock, setCapsLock] = useState(false)
  const errorId = error ? `${fieldId}-error` : ''
  const hintId = hint ? `${fieldId}-hint` : ''
  const capsId = capsLock ? `${fieldId}-caps` : ''
  const describedByIds = [describedBy, hintId, capsId, errorId].filter(Boolean).join(' ') || undefined
  const updateCapsLock = (event) => {
    if (typeof event.getModifierState !== 'function') return
    try {
      setCapsLock(Boolean(event.getModifierState('CapsLock')))
    } catch {
      // ignore
    }
  }
  return (
    <div className="block">
      <label htmlFor={fieldId} className="block text-[11px] uppercase tracking-wider text-muted mb-1.5">
        {label}
      </label>
      <div className="relative">
        <input
          id={fieldId}
          ref={inputRef}
          type={visible ? 'text' : 'password'}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={updateCapsLock}
          onKeyUp={updateCapsLock}
          onBlur={(event) => {
            setCapsLock(false)
            if (onBlur) onBlur(event)
          }}
          placeholder={placeholder}
          autoComplete={autoComplete}
          autoFocus={autoFocus}
          minLength={minLength}
          maxLength={maxLength}
          required
          aria-invalid={error ? 'true' : undefined}
          aria-describedby={describedByIds}
          className={`w-full h-11 bg-bg border rounded-lg px-3.5 pr-12 text-base desktop:text-sm text-text placeholder:text-muted/60 outline-none focus:ring-1 transition ${
            error
              ? 'border-danger/60 focus:border-danger focus:ring-danger/20'
              : 'border-border focus:border-silver/60 focus:ring-silver/20'
          }`}
        />
        <button
          type="button"
          onClick={() => setVisible((current) => !current)}
          aria-label={visible ? `Скрыть ${label.toLowerCase()}` : `Показать ${label.toLowerCase()}`}
          aria-pressed={visible}
          title={visible ? 'Скрыть пароль' : 'Показать пароль'}
          className="absolute right-0 top-1/2 -translate-y-1/2 w-11 h-11 rounded-lg text-muted hover:text-silver hover:bg-panelLight flex items-center justify-center transition-colors"
        >
          {visible ? <EyeOffIcon className="w-4 h-4" /> : <EyeIcon className="w-4 h-4" />}
        </button>
      </div>
      {capsLock && (
        <p id={capsId} role="status" className="mt-1 text-[11px] text-amber-300 leading-relaxed">
          Включён Caps Lock
        </p>
      )}
      {hint && <p id={hintId} className="mt-1 text-[11px] text-muted leading-relaxed">{hint}</p>}
      {error && <p id={errorId} role="alert" className="mt-1.5 text-xs text-danger leading-relaxed">{error}</p>}
    </div>
  )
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
  const [terminalError, setTerminalError] = useState('')
  const [done, setDone] = useState(false)
  const [requiresLogin, setRequiresLogin] = useState(false)
  const passwordRef = useRef(null)
  const confirmRef = useRef(null)
  const errorRef = useRef(null)
  const mismatch = confirm.length > 0 && password !== confirm

  const focusControl = (target) => {
    requestAnimationFrame(() => {
      try {
        target?.current?.focus({ preventScroll: false })
      } catch {
        // ignore
      }
    })
  }

  const goRequestNew = () => {
    try {
      sessionStorage.setItem('jc_auth_mode', 'forgot')
    } catch {
      // ignore
    }
    navigate('/')
  }

  const submit = async (event) => {
    event.preventDefault()
    if (busy) return
    setError('')
    if (password.length < 8) {
      setError('Пароль должен быть не короче 8 символов')
      focusControl(passwordRef)
      return
    }
    if (password.length > 200) {
      setError('Пароль слишком длинный (максимум 200 символов)')
      focusControl(passwordRef)
      return
    }
    if (password !== confirm) {
      setError('Пароли не совпадают')
      focusControl(confirmRef)
      return
    }
    setBusy(true)
    try {
      const result = await api.resetPassword({ token, password })
      await refresh()
      setRequiresLogin(Boolean(result?.requiresLogin))
      setPassword('')
      setConfirm('')
      setDone(true)
    } catch (err) {
      const code = err?.data?.error
      const message = resetErrorMessage(err)
      if (code === 'bad_token') {
        setTerminalError(message)
        requestAnimationFrame(() => {
          try {
            errorRef.current?.focus()
          } catch {
            // ignore
          }
        })
        return
      }
      setError(message)
      if (code === 'bad_password') focusControl(passwordRef)
      else focusControl(errorRef)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="brand-bg min-h-screen bg-bg text-text relative overflow-hidden flex flex-col">
      <div className="pointer-events-none absolute inset-0 opacity-60 [background:radial-gradient(ellipse_at_20%_0%,rgba(192,197,206,0.14),transparent_55%),radial-gradient(ellipse_at_90%_80%,rgba(212,175,55,0.10),transparent_50%)]" />
      <main id="main-content" className="relative flex-1 flex flex-col items-center justify-center px-5 py-10">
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

            {!token || terminalError ? (
              <div className="space-y-3">
                <div
                  ref={errorRef}
                  tabIndex={-1}
                  role="alert"
                  className="text-xs text-danger bg-danger/10 border border-danger/30 rounded-lg px-3 py-2.5 leading-relaxed focus-visible:ring-2 focus-visible:ring-danger/50"
                >
                  {terminalError || 'Ссылка неполная: в ней нет токена сброса. Запросите новое письмо на странице входа.'}
                </div>
                <button
                  type="button"
                  onClick={goRequestNew}
                  className="w-full h-11 rounded-lg bg-silver text-bg text-sm font-semibold hover:opacity-90 transition"
                >
                  Запросить новую ссылку
                </button>
                <button
                  type="button"
                  onClick={() => navigate('/')}
                  className="w-full min-h-11 rounded-lg border border-border text-xs text-muted hover:text-silver hover:border-silver/50 transition"
                >
                  На главную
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
              <form onSubmit={submit} className="space-y-4" noValidate>
                <PasswordField
                  label="Новый пароль"
                  value={password}
                  onChange={(value) => {
                    setPassword(value)
                    if (error) setError('')
                  }}
                  placeholder="Минимум 8 символов"
                  minLength={8}
                  maxLength={200}
                  autoComplete="new-password"
                  autoFocus
                  inputRef={passwordRef}
                  describedBy={error ? 'reset-error' : undefined}
                />
                <PasswordField
                  label="Повторите пароль"
                  value={confirm}
                  onChange={(value) => {
                    setConfirm(value)
                    if (error) setError('')
                  }}
                  placeholder="Ещё раз"
                  autoComplete="new-password"
                  inputRef={confirmRef}
                  error={mismatch ? 'Пароли не совпадают' : ''}
                  describedBy={error ? 'reset-error' : undefined}
                />
                {error && (
                  <div
                    id="reset-error"
                    ref={errorRef}
                    tabIndex={-1}
                    role="alert"
                    className="text-xs text-danger bg-danger/10 border border-danger/30 rounded-lg px-3 py-2 leading-relaxed focus-visible:ring-2 focus-visible:ring-danger/50"
                  >
                    {error}
                  </div>
                )}
                <button
                  type="submit"
                  disabled={busy || mismatch}
                  className="w-full h-11 rounded-lg bg-silver text-bg text-sm font-semibold hover:opacity-90 transition disabled:opacity-50 flex items-center justify-center gap-2"
                >
                  {busy && <Spinner className="w-4 h-4" label="" />}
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
      </main>
    </div>
  )
}
