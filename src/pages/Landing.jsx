import { useEffect, useState } from 'react'
import { Navigate, useNavigate } from 'react-router-dom'
import { useAuth } from '../AuthContext'
import { api } from '../api'
import Logo from '../components/ui/Logo'
import { Spinner } from '../components/ui/Bits'
import { EyeIcon, EyeOffIcon } from '../components/ui/icons'

const bullets = [
  'Хранение всех ваших проектов в одном месте',
  'Простая передача 3D моделей клиенту',
  'Просмотр всех параметров и подготовка тех. карты в один клик',
  'Интерактивные правки',
]

export default function Landing() {
  const { user, loading, login, verifyTwoFactor, register, refresh } = useAuth()
  const navigate = useNavigate()
  const [mode, setMode] = useState(() => {
    try {
      const saved = sessionStorage.getItem('jc_auth_mode')
      if (saved === 'register' || saved === 'forgot') return saved
    } catch {
      // ignore
    }
    return 'login'
  })
  const [form, setForm] = useState({ name: '', email: '', password: '' })
  const [twoFactorChallenge, setTwoFactorChallenge] = useState(null)
  const [registrationChallenge, setRegistrationChallenge] = useState(null)
  const [twoFactorCode, setTwoFactorCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [emailConfigured, setEmailConfigured] = useState(false)

  useEffect(() => {
    let alive = true
    try {
      sessionStorage.removeItem('jc_auth_mode')
    } catch {
      // ignore
    }
    api.getConfig()
      .then((data) => {
        if (!alive || !data) return
        setEmailConfigured(Boolean(data.email?.configured))
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [])

  if (loading) {
    return (
      <div className="h-screen flex items-center justify-center bg-bg text-silver">
        <Spinner className="w-6 h-6" />
      </div>
    )
  }
  if (user) return <Navigate to="/library" replace />

  const verificationChallenge = registrationChallenge || twoFactorChallenge
  const isEmailVerification = Boolean(registrationChallenge) || twoFactorChallenge?.method === 'email'
  const isRegistrationVerification = Boolean(registrationChallenge)

  const submit = async (event) => {
    event.preventDefault()
    setError('')
    setNotice('')
    setBusy(true)
    try {
      if (registrationChallenge) {
        const code = twoFactorCode.trim()
        if (!/^\d{6}$/.test(code)) {
          setError('Введите 6-значный код из письма')
          return
        }
        await api.verifyRegistration({ pendingToken: registrationChallenge.pendingToken, code })
        setRegistrationChallenge(null)
        setTwoFactorCode('')
        await refresh()
        navigate('/library', { replace: true })
        return
      }
      if (twoFactorChallenge) {
        const code = twoFactorCode.trim()
        if (!code) {
          setError(twoFactorChallenge.method === 'email' ? 'Введите 6-значный код из письма' : 'Введите код из приложения-аутентификатора или резервный код')
          return
        }
        const result = await verifyTwoFactor({ challengeToken: twoFactorChallenge.challengeToken, code })
        setTwoFactorChallenge(null)
        setTwoFactorCode('')
        if (result?.recoveryCodeUsed) {
          try {
            sessionStorage.setItem('jc_notice', `Использован резервный код. Осталось кодов: ${result.recoveryCodesLeft ?? 0}`)
          } catch {
            // ignore
          }
        }
        navigate('/library', { replace: true })
        return
      }
      if (mode === 'forgot') {
        const data = await api.forgotPassword(form.email)
        setNotice(data?.message || 'Если аккаунт с таким email существует, мы отправили ссылку для сброса пароля.')
        setForm({ ...form, password: '' })
        return
      }
      if (mode === 'login') {
        const result = await login(form.email, form.password)
        if (result?.twoFactorRequired) {
          setTwoFactorChallenge(result)
          setTwoFactorCode('')
          setForm((current) => ({ ...current, password: '' }))
          return
        }
      } else {
        const result = await register(form)
        if (result?.registrationVerificationRequired) {
          setRegistrationChallenge(result)
          setTwoFactorCode('')
          setNotice('')
          return
        }
      }
      navigate('/library', { replace: true })
    } catch (err) {
      if (err?.data?.error === 'challenge_expired' || err?.data?.error === 'too_many_attempts') {
        setTwoFactorChallenge(null)
        setRegistrationChallenge(null)
        setTwoFactorCode('')
      }
      setError(err.message || 'Не получилось. Попробуйте ещё раз.')
    } finally {
      setBusy(false)
    }
  }

  const resetTwoFactor = () => {
    setTwoFactorChallenge(null)
    setRegistrationChallenge(null)
    setTwoFactorCode('')
    setError('')
    setNotice('')
  }

  const openForgot = () => {
    setError('')
    setNotice('')
    if (!emailConfigured) {
      setNotice('Восстановление пароля по почте пока не подключено — сервис писем настраивается. Если вы вошли в аккаунт, смените пароль в профиле.')
      return
    }
    setMode('forgot')
  }

  return (
    <div className="brand-bg min-h-screen bg-bg text-text relative overflow-hidden">
      <div className="pointer-events-none absolute inset-0 opacity-60 [background:radial-gradient(ellipse_at_20%_0%,rgba(192,197,206,0.14),transparent_55%),radial-gradient(ellipse_at_90%_80%,rgba(212,175,55,0.10),transparent_50%)]" />
      <div className="pointer-events-none absolute inset-0 opacity-[0.06] [background-image:linear-gradient(rgba(255,255,255,0.6)_1px,transparent_1px),linear-gradient(90deg,rgba(255,255,255,0.6)_1px,transparent_1px)] [background-size:56px_56px]" />
      <img
        src="/jewelcast-logo.png"
        alt=""
        aria-hidden="true"
        className="pointer-events-none select-none absolute -right-40 bottom-[-10vh] w-[900px] max-w-none opacity-[0.055]"
      />

      <div className="relative max-w-6xl mx-auto px-5 md:px-8 py-5 md:py-10 flex flex-col min-h-screen">
        <header className="safe-top flex items-center justify-between gap-4">
          <div className="brand-kicker">Сервис для 3D дизайнеров</div>
          <Logo />
        </header>

        <main className="flex-1 grid lg:grid-cols-[1.15fr_0.85fr] gap-5 lg:gap-16 items-center py-6 lg:py-10">
          <section className="flex flex-col">
            <h1 className="brand-metal-text text-4xl md:text-5xl lg:text-[56px] leading-[1.02] font-extrabold tracking-tight drop-shadow-[0_2px_22px_rgba(192,197,206,0.12)]">
              JEWELCAST
            </h1>
            <p className="text-silver/90 text-lg md:text-xl mt-3 md:mt-4 max-w-xl leading-snug">
              Веб-сервис для передачи, хранения и анализа 3D моделей
            </p>

            <ol className="hidden lg:block mt-8 space-y-3 max-w-2xl">
              {bullets.map((item, index) => (
                <li key={item} className="brand-card flex items-center gap-4 bg-panel/70 border border-border rounded-xl px-4 py-3.5 hover:border-silver/40 transition-colors">
                  <span className="brand-chip w-8 h-8 rounded-lg bg-panelLight border border-border text-silver text-xs font-bold flex items-center justify-center shrink-0">
                    {index + 1}
                  </span>
                  <span className="text-sm md:text-base text-text font-medium leading-snug">{item}</span>
                </li>
              ))}
            </ol>
          </section>

          <section className="w-full max-w-md mx-auto lg:mx-0">
            <div className="brand-glass bg-panel/90 border border-border rounded-2xl shadow-2xl overflow-hidden backdrop-blur">
              <div className="grid grid-cols-2 text-sm font-semibold">
                <button
                  type="button"
                  disabled={Boolean(verificationChallenge)}
                  onClick={() => { setMode('login'); setError(''); setNotice('') }}
                  className={`py-3.5 transition-colors disabled:opacity-50 ${mode === 'login' ? 'brand-tab-active bg-panelLight text-white' : 'text-muted hover:text-silver'}`}
                >
                  Вход
                </button>
                <button
                  type="button"
                  disabled={Boolean(verificationChallenge)}
                  onClick={() => { setMode('register'); setError(''); setNotice('') }}
                  className={`py-3.5 transition-colors disabled:opacity-50 ${mode === 'register' ? 'brand-tab-active bg-panelLight text-white' : 'text-muted hover:text-silver'}`}
                >
                  Регистрация
                </button>
              </div>

              <form onSubmit={submit} className="p-6 space-y-4">
                {verificationChallenge ? (
                  <>
                    <div className="text-center">
                      <div className="text-sm font-semibold text-white">
                        {isRegistrationVerification ? 'Подтверждение регистрации' : 'Подтверждение входа'}
                      </div>
                      <p className="text-xs text-muted mt-1.5 leading-relaxed">
                        {isRegistrationVerification ? (
                          <>Мы отправили 6-значный код на <span className="text-silver break-all">{registrationChallenge.email || form.email}</span>. Введите его, чтобы завершить регистрацию и включить обязательную 2FA по коду на email.</>
                        ) : isEmailVerification ? (
                          <>Код подтверждения отправлен на <span className="text-silver break-all">{form.email}</span>. Введите 6 цифр из письма.</>
                        ) : (
                          <>Введите 6-значный код из приложения-аутентификатора или один из резервных кодов для{' '}
                          <span className="text-silver break-all">{form.email}</span>.</>
                        )}
                      </p>
                    </div>
                    <label className="block">
                      <span className="block text-[11px] uppercase tracking-wider text-muted mb-1.5">
                        {isEmailVerification ? 'Код из письма' : 'Код подтверждения'}
                      </span>
                      <input
                        value={twoFactorCode}
                        onChange={(event) => setTwoFactorCode(event.target.value)}
                        placeholder={isEmailVerification ? '6 цифр' : '123456 или резервный код'}
                        inputMode={isEmailVerification ? 'numeric' : 'text'}
                        autoComplete="one-time-code"
                        autoCapitalize={isEmailVerification ? 'off' : 'characters'}
                        spellCheck={false}
                        maxLength={isEmailVerification ? 6 : 32}
                        autoFocus
                        className="w-full h-11 bg-bg border border-border rounded-lg px-3.5 text-base desktop:text-sm text-text placeholder:text-muted/60 outline-none focus:border-silver/60 focus:ring-1 focus:ring-silver/20 transition tracking-[0.08em]"
                      />
                    </label>
                  </>
                ) : (
                  <>
                {mode === 'register' && (
                  <Field
                    label="Как вас зовут"
                    value={form.name}
                    onChange={(v) => setForm({ ...form, name: v })}
                    placeholder="Анна Ювелир"
                    autoComplete="name"
                    required
                  />
                )}
                <Field
                  label="Email"
                  type="email"
                  value={form.email}
                  onChange={(v) => setForm({ ...form, email: v })}
                  placeholder="designer@jewelcast.ru"
                  autoComplete="email"
                  required
                />
                {mode !== 'forgot' && (
                  <Field
                    label="Пароль"
                    type="password"
                    value={form.password}
                    onChange={(v) => setForm({ ...form, password: v })}
                    placeholder={mode === 'register' ? 'Минимум 8 символов' : '••••••'}
                    minLength={mode === 'register' ? 8 : undefined}
                    autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
                    required
                  />
                )}

                {mode === 'forgot' && (
                  <p className="text-xs text-muted leading-relaxed">
                    Укажите email аккаунта — пришлём ссылку для смены пароля. Она действует 30 минут.
                  </p>
                )}

                {mode === 'login' && (
                  <div className="flex justify-end -mt-1">
                    <button
                      type="button"
                      onClick={openForgot}
                      className="min-h-11 desktop:min-h-6 px-2 -mx-2 rounded-lg inline-flex items-center text-xs text-silver/75 hover:text-silver underline underline-offset-2"
                    >
                      Забыли пароль?
                    </button>
                  </div>
                )}
                  </>
                )}

                {notice && (
                  <div role="status" aria-live="polite" className="text-xs text-silver bg-silver/10 border border-silver/25 rounded-lg px-3 py-2.5 leading-relaxed">
                    {notice}
                  </div>
                )}
                {error && (
                  <div role="alert" className="text-xs text-danger bg-danger/10 border border-danger/30 rounded-lg px-3 py-2">
                    {error}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={busy}
                  className="w-full h-11 rounded-lg bg-silver text-bg font-semibold text-sm hover:opacity-90 transition disabled:opacity-50 flex items-center justify-center gap-2"
                >
                  {busy && <Spinner className="w-4 h-4" />}
                  {verificationChallenge ? 'Подтвердить код' : mode === 'forgot' ? 'Отправить ссылку' : mode === 'login' ? 'Войти в кабинет' : 'Создать кабинет дизайнера'}
                </button>

                {verificationChallenge ? (
                  <button
                    type="button"
                    onClick={resetTwoFactor}
                    disabled={busy}
                    className="w-full min-h-11 desktop:min-h-6 rounded-lg text-xs text-muted hover:text-silver transition-colors inline-flex items-center justify-center disabled:opacity-40"
                  >
                    ← {isRegistrationVerification ? 'Назад к регистрации' : 'Назад ко входу'}
                  </button>
                ) : mode === 'forgot' && (
                  <button
                    type="button"
                    onClick={() => { setMode('login'); setError(''); setNotice('') }}
                    className="w-full min-h-11 desktop:min-h-6 rounded-lg text-xs text-muted hover:text-silver transition-colors inline-flex items-center justify-center"
                  >
                    ← Вернуться ко входу
                  </button>
                )}

                {mode === 'register' && !verificationChallenge && (
                  <p className="text-[11px] text-muted leading-relaxed">
                    Создавая аккаунт, вы принимаете{' '}
                    <a href="#/terms" className="text-silver/80 hover:text-silver underline underline-offset-2">условия использования</a>
                    {' '}и{' '}
                    <a href="#/privacy" className="text-silver/80 hover:text-silver underline underline-offset-2">политику конфиденциальности</a>.
                  </p>
                )}

                {!verificationChallenge && (
                <div className="flex items-center justify-between gap-3">
                  <p className="text-[11px] text-muted leading-relaxed">
                    Клиенту регистрация не нужна — он получает ссылку на просмотр и скачивание.
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      setMode('login')
                      setError('')
                      setNotice('')
                      setForm({ name: '', email: 'demo@jewelcast.local', password: 'jewelcast' })
                    }}
                    className="min-h-11 desktop:min-h-6 px-2 -mx-2 rounded-lg inline-flex items-center text-[11px] desktop:text-xs text-silver/70 hover:text-silver hover:bg-panelLight desktop:hover:bg-transparent underline underline-offset-2 shrink-0"
                  >
                    Демо-доступ
                  </button>
                </div>
                )}
              </form>
            </div>

            <div className="flex items-center justify-center gap-2 mt-5 text-xs text-muted">
              <span className="w-1 h-1 rounded-full bg-muted" />
              STL · вес по металлу · техкарта · усадка
            </div>
          </section>

          <section className="lg:hidden -mt-1">
            <div className="text-[11px] uppercase tracking-[0.16em] text-muted mb-2">Что умеет JewelCast</div>
            <ul className="grid grid-cols-1 min-[380px]:grid-cols-2 gap-2">
              {bullets.map((item, index) => (
                <li key={item} className="flex items-start gap-2.5 rounded-xl border border-border bg-panel/70 px-3 py-2.5">
                  <span className="w-5 h-5 mt-px rounded-md bg-panelLight border border-border text-silver text-[10px] font-bold flex items-center justify-center shrink-0">
                    {index + 1}
                  </span>
                  <span className="text-xs text-text/90 leading-snug">{item}</span>
                </li>
              ))}
            </ul>
          </section>
        </main>

        <footer className="safe-bottom-pad flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-[11px] text-muted border-t border-border/60 pt-4">
          <span>JewelCast, 2026</span>
          <div className="flex flex-wrap items-center gap-x-2">
            <a href="#/privacy" className="min-h-11 desktop:min-h-6 px-2 -mx-2 rounded-lg inline-flex items-center hover:text-silver transition-colors">
              Конфиденциальность
            </a>
            <a href="#/terms" className="min-h-11 desktop:min-h-6 px-2 -mx-2 rounded-lg inline-flex items-center hover:text-silver transition-colors">
              Условия
            </a>
            <a href="https://github.com/fhrest/jewelcast-web" className="min-h-11 desktop:min-h-6 px-2 -mx-2 rounded-lg inline-flex items-center hover:text-silver transition-colors" target="_blank" rel="noreferrer">
              GitHub
            </a>
          </div>
        </footer>
      </div>
    </div>
  )
}

function Field({ label, value, onChange, type = 'text', placeholder, autoComplete, required }) {
  const [visible, setVisible] = useState(false)
  const isPassword = type === 'password'
  return (
    <label className="block">
      <span className="block text-[11px] uppercase tracking-wider text-muted mb-1.5">{label}</span>
      <div className="relative">
        <input
          type={isPassword && visible ? 'text' : type}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder={placeholder}
          autoComplete={autoComplete}
          required={required}
          className={`w-full h-11 bg-bg border border-border rounded-lg px-3.5 ${isPassword ? 'pr-12' : ''} text-base desktop:text-sm text-text placeholder:text-muted/60 outline-none focus:border-silver/60 focus:ring-1 focus:ring-silver/20 transition`}
        />
        {isPassword && (
          <button
            type="button"
            onClick={() => setVisible((current) => !current)}
            aria-label={visible ? 'Скрыть пароль' : 'Показать пароль'}
            title={visible ? 'Скрыть пароль' : 'Показать пароль'}
            className="absolute right-0 top-1/2 -translate-y-1/2 w-11 h-11 rounded-lg text-muted hover:text-silver hover:bg-panelLight flex items-center justify-center transition-colors"
          >
            {visible ? <EyeOffIcon className="w-4 h-4" /> : <EyeIcon className="w-4 h-4" />}
          </button>
        )}
      </div>
    </label>
  )
}
