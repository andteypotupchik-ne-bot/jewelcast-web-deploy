import { useEffect, useId, useRef, useState } from 'react'
import { Navigate, useNavigate } from 'react-router-dom'
import { useAuth } from '../AuthContext'
import { api } from '../api'
import Logo from '../components/ui/Logo'
import { Spinner } from '../components/ui/Bits'
import { EyeIcon, EyeOffIcon } from '../components/ui/icons'

const bullets = [
  'Хранение всех проектов в одном месте',
  'Пароль и 2FA: код на email или приложение-аутентификатор',
  'Ссылка клиенту без регистрации: 3D-просмотр и правки',
  'Параметры модели, вес по металлу и техкарта',
  'Пароль и срок действия ссылки; скачивание STL и техкарты по умолчанию запрещено и включается в настройках',
  'Портфолио дизайнера: авторские рендеры и фото работ с водяным знаком JewelCast, а не 3D-модели',
]

function friendlyError(error, fallback) {
  const message = typeof error?.message === 'string' ? error.message.trim() : ''
  if (!error?.status && (error?.name === 'TypeError' || /failed to fetch|networkerror|network request failed|load failed/i.test(message))) {
    return 'Нет связи с сервером. Проверьте подключение и попробуйте ещё раз.'
  }
  return message || fallback
}

function fieldForError(code) {
  if (code === 'bad_name') return 'name'
  if (code === 'bad_email' || code === 'email_taken') return 'email'
  if (code === 'bad_password' || code === 'bad_credentials') return 'password'
  return 'form'
}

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
  const [errorField, setErrorField] = useState('')
  const [notice, setNotice] = useState('')
  const [emailConfigured, setEmailConfigured] = useState(false)
  const [supportEmail, setSupportEmail] = useState('')
  const [configLoaded, setConfigLoaded] = useState(false)
  const [configError, setConfigError] = useState('')
  const [configAttempt, setConfigAttempt] = useState(0)
  const errorRef = useRef(null)
  const nameRef = useRef(null)
  const emailRef = useRef(null)
  const passwordRef = useRef(null)
  const codeRef = useRef(null)

  useEffect(() => {
    let alive = true
    try {
      sessionStorage.removeItem('jc_auth_mode')
    } catch {
      // ignore
    }
    api.getConfig()
      .then((data) => {
        if (!alive) return
        if (!data) throw new Error('Пустой ответ сервера')
        setConfigError('')
        setEmailConfigured(Boolean(data.email?.configured))
        const support = typeof data.supportEmail === 'string' ? data.supportEmail.trim() : ''
        setSupportEmail(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(support) ? support : '')
      })
      .catch((err) => {
        if (!alive) return
        setConfigError(friendlyError(err, 'Не удалось проверить доступность восстановления пароля'))
      })
      .finally(() => {
        if (alive) setConfigLoaded(true)
      })
    return () => {
      alive = false
    }
  }, [configAttempt])

  useEffect(() => {
    if (!error) return
    const target =
      (errorField === 'name' && nameRef.current)
      || (errorField === 'email' && emailRef.current)
      || (errorField === 'password' && passwordRef.current)
      || (errorField === 'code' && codeRef.current)
      || errorRef.current
    if (!target) return
    try {
      target.focus()
    } catch {
      // ignore
    }
  }, [error, errorField])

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

  const clearError = () => {
    setError('')
    setErrorField('')
  }

  const showError = (message, field = 'form') => {
    setError(message)
    setErrorField(field)
  }

  const updateField = (key, value) => {
    setForm((current) => ({ ...current, [key]: value }))
    if (error && errorField === key) clearError()
  }

  const updateCode = (value) => {
    setTwoFactorCode(value)
    if (error && errorField === 'code') clearError()
  }

  const switchMode = (nextMode) => {
    clearError()
    setNotice('')
    setMode(nextMode)
  }

  const fillDemo = () => {
    clearError()
    setNotice('')
    setTwoFactorChallenge(null)
    setRegistrationChallenge(null)
    setTwoFactorCode('')
    setMode('login')
    setForm((current) => ({ ...current, name: '', email: 'demo@jewelcast.local', password: 'jewelcast' }))
  }

  const submit = async (event) => {
    event.preventDefault()
    if (busy) return
    clearError()
    setNotice('')
    setBusy(true)
    try {
      if (registrationChallenge) {
        const code = twoFactorCode.trim()
        if (!/^\d{6}$/.test(code)) {
          showError('Введите 6-значный код из письма', 'code')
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
          showError(twoFactorChallenge.method === 'email' ? 'Введите 6-значный код из письма' : 'Введите код из приложения-аутентификатора или резервный код', 'code')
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
        if (!emailConfigured) return
        if (!form.email.trim()) {
          showError('Укажите email', 'email')
          return
        }
        const data = await api.forgotPassword(form.email)
        setNotice(data?.message || 'Если аккаунт с таким email существует, мы отправили ссылку для сброса пароля.')
        setForm({ ...form, password: '' })
        return
      }
      if (mode === 'login') {
        if (!form.email.trim()) {
          showError('Укажите email', 'email')
          return
        }
        if (!form.password) {
          showError('Введите пароль', 'password')
          return
        }
        const result = await login(form.email, form.password)
        if (result?.twoFactorRequired) {
          setTwoFactorChallenge(result)
          setTwoFactorCode('')
          setForm((current) => ({ ...current, password: '' }))
          return
        }
      } else {
        if (form.name.trim().length < 2) {
          showError('Укажите имя (минимум 2 символа)', 'name')
          return
        }
        if (!form.email.trim()) {
          showError('Укажите email', 'email')
          return
        }
        if (form.password.length < 8) {
          showError('Пароль минимум 8 символов', 'password')
          return
        }
        const result = await register({ ...form, name: form.name.trim() })
        if (result?.registrationVerificationRequired) {
          setRegistrationChallenge(result)
          setTwoFactorCode('')
          setNotice('')
          return
        }
      }
      navigate('/library', { replace: true })
    } catch (err) {
      const code = err?.data?.error
      const wasChallenge = Boolean(registrationChallenge || twoFactorChallenge)
      if (code === 'challenge_expired' || code === 'too_many_attempts') {
        setTwoFactorChallenge(null)
        setRegistrationChallenge(null)
        setTwoFactorCode('')
      }
      if (code === 'email_not_configured') {
        setEmailConfigured(false)
        if (mode === 'forgot') return
      }
      let message = friendlyError(err, 'Не получилось. Попробуйте ещё раз.')
      if (code === 'email_not_configured' && mode === 'register') {
        message = supportEmail
          ? `Регистрация временно недоступна: отправка писем не настроена. Напишите на ${supportEmail}.`
          : 'Регистрация временно недоступна: отправка писем не настроена. Попробуйте позже.'
      }
      let field = 'form'
      if (wasChallenge) {
        field = code === 'bad_two_factor_code' || code === 'rate_limited' ? 'code' : 'form'
      } else {
        field = fieldForError(code)
      }
      showError(message, field)
    } finally {
      setBusy(false)
    }
  }

  const resetTwoFactor = () => {
    setTwoFactorChallenge(null)
    setRegistrationChallenge(null)
    setTwoFactorCode('')
    clearError()
    setNotice('')
  }

  const openForgot = () => {
    clearError()
    setNotice('')
    setMode('forgot')
  }

  const forgotUnavailable = !verificationChallenge && mode === 'forgot' && configLoaded && !configError && !emailConfigured
  const forgotChecking = !verificationChallenge && mode === 'forgot' && !configLoaded
  const forgotConfigError = !verificationChallenge && mode === 'forgot' && configLoaded && Boolean(configError)
  const visibleFieldKeys = verificationChallenge
    ? ['code']
    : mode === 'forgot'
      ? (emailConfigured ? ['email'] : [])
      : mode === 'register'
        ? ['name', 'email', 'password']
        : ['email', 'password']
  const showFormAlert = Boolean(error) && !visibleFieldKeys.includes(errorField)
  const fieldError = (key) => (error && errorField === key ? error : '')
  const formErrorDescribedBy = showFormAlert ? 'landing-form-error' : undefined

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
                  disabled={busy || Boolean(verificationChallenge)}
                  aria-pressed={mode === 'login'}
                  onClick={() => switchMode('login')}
                  className={`py-3.5 transition-colors disabled:opacity-50 ${mode === 'login' ? 'brand-tab-active bg-panelLight text-white' : 'text-muted hover:text-silver'}`}
                >
                  Вход
                </button>
                <button
                  type="button"
                  disabled={busy || Boolean(verificationChallenge)}
                  aria-pressed={mode === 'register'}
                  onClick={() => switchMode('register')}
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
                      <p id="landing-code-hint" className="text-xs text-muted mt-1.5 leading-relaxed">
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
                    <div>
                      <label htmlFor="landing-code" className="block text-[11px] uppercase tracking-wider text-muted mb-1.5">
                        {isEmailVerification ? 'Код из письма' : 'Код подтверждения'}
                      </label>
                      <input
                        id="landing-code"
                        ref={codeRef}
                        value={twoFactorCode}
                        onChange={(event) => updateCode(event.target.value)}
                        placeholder={isEmailVerification ? '6 цифр' : '123456 или резервный код'}
                        inputMode={isEmailVerification ? 'numeric' : 'text'}
                        autoComplete="one-time-code"
                        autoCapitalize={isEmailVerification ? 'off' : 'characters'}
                        spellCheck={false}
                        maxLength={isEmailVerification ? 6 : 32}
                        autoFocus
                        aria-invalid={error && errorField === 'code' ? 'true' : undefined}
                        aria-describedby={
                          error && errorField === 'code'
                            ? 'landing-code-error'
                            : showFormAlert
                              ? 'landing-form-error'
                              : 'landing-code-hint'
                        }
                        className={`w-full h-11 bg-bg border rounded-lg px-3.5 text-base desktop:text-sm text-text placeholder:text-muted/60 outline-none focus:ring-1 transition tracking-[0.08em] ${
                          error && errorField === 'code'
                            ? 'border-danger/60 focus:border-danger focus:ring-danger/20'
                            : 'border-border focus:border-silver/60 focus:ring-silver/20'
                        }`}
                      />
                      {error && errorField === 'code' && (
                        <p id="landing-code-error" className="mt-1.5 text-xs text-danger leading-relaxed">{error}</p>
                      )}
                    </div>
                  </>
                ) : forgotChecking ? (
                  <div className="flex items-center justify-center gap-2 py-4 text-xs text-muted" role="status">
                    <Spinner className="w-4 h-4" label="" />
                    Проверяем доступность восстановления пароля…
                  </div>
                ) : forgotConfigError ? (
                  <div role="alert" className="rounded-xl border border-danger/30 bg-danger/10 px-3.5 py-3 space-y-2.5">
                    <div className="text-sm font-semibold text-white">Не удалось проверить восстановление пароля</div>
                    <p className="text-xs text-silver/90 leading-relaxed">{configError}</p>
                    <button
                      type="button"
                      onClick={() => {
                        setConfigLoaded(false)
                        setConfigError('')
                        setConfigAttempt((value) => value + 1)
                      }}
                      className="h-11 px-3.5 rounded-lg border border-border text-xs text-silver hover:border-silver/50 transition"
                    >
                      Повторить
                    </button>
                  </div>
                ) : forgotUnavailable ? (
                  <div role="status" className="rounded-xl border border-border bg-bg/60 px-3.5 py-3 space-y-2">
                    <div className="text-sm font-semibold text-white">Восстановление пароля по почте пока недоступно</div>
                    <p className="text-xs text-muted leading-relaxed">
                      Отправка писем на сервере ещё не настроена, поэтому ссылка для сброса пароля не придёт. Если вы помните пароль — вернитесь ко входу.
                    </p>
                    <p className="text-xs text-muted leading-relaxed">
                      {supportEmail ? (
                        <>Если войти не получается, напишите в поддержку:{' '}
                          <a href={`mailto:${supportEmail}`} className="min-h-11 desktop:min-h-6 inline-flex items-center text-silver underline underline-offset-2 break-all">
                            {supportEmail}
                          </a>
                          .
                        </>
                      ) : (
                        'Если войти не получается, обратитесь к администратору сервиса — он поможет восстановить доступ.'
                      )}
                    </p>
                  </div>
                ) : (
                  <>
                    {mode === 'register' && (
                      <Field
                        label="Как вас зовут"
                        value={form.name}
                        onChange={(value) => updateField('name', value)}
                        placeholder="Анна Ювелир"
                        autoComplete="name"
                        required
                        minLength={2}
                        inputRef={nameRef}
                        error={fieldError('name')}
                        describedBy={formErrorDescribedBy}
                      />
                    )}
                    <Field
                      label="Email"
                      type="email"
                      value={form.email}
                      onChange={(value) => updateField('email', value)}
                      placeholder="designer@jewelcast.ru"
                      autoComplete="email"
                      required
                      inputRef={emailRef}
                      error={fieldError('email')}
                      describedBy={formErrorDescribedBy}
                    />
                    {mode !== 'forgot' && (
                      <Field
                        label="Пароль"
                        type="password"
                        value={form.password}
                        onChange={(value) => updateField('password', value)}
                        placeholder={mode === 'register' ? 'Минимум 8 символов' : '••••••'}
                        minLength={mode === 'register' ? 8 : undefined}
                        autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
                        required
                        inputRef={passwordRef}
                        error={fieldError('password')}
                        describedBy={formErrorDescribedBy}
                        hint={mode === 'register' ? 'Минимум 8 символов.' : undefined}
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
                {showFormAlert && (
                  <div
                    id="landing-form-error"
                    ref={errorRef}
                    tabIndex={-1}
                    role="alert"
                    className="text-xs text-danger bg-danger/10 border border-danger/30 rounded-lg px-3 py-2.5 leading-relaxed focus-visible:ring-2 focus-visible:ring-danger/50"
                  >
                    {error}
                  </div>
                )}

                {!forgotUnavailable && !forgotChecking && !forgotConfigError && (
                  <button
                    type="submit"
                    disabled={busy}
                    className="w-full h-11 rounded-lg bg-silver text-bg font-semibold text-sm hover:opacity-90 transition disabled:opacity-50 flex items-center justify-center gap-2"
                  >
                    {busy && <Spinner className="w-4 h-4" label="" />}
                    {verificationChallenge ? 'Подтвердить код' : mode === 'forgot' ? 'Отправить ссылку' : mode === 'login' ? 'Войти в кабинет' : 'Создать кабинет дизайнера'}
                  </button>
                )}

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
                    onClick={() => switchMode('login')}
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

                {!verificationChallenge && mode !== 'forgot' && (
                  <div className="rounded-xl border border-border/70 bg-bg/30 px-3 py-2.5 space-y-2">
                    <p className="text-[11px] text-muted leading-relaxed">
                      Клиенту регистрация не нужна: он получает ссылку на 3D-просмотр и правки. Скачивание STL и техкарты дизайнер включает в настройках ссылки — по умолчанию оно запрещено.
                    </p>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[11px] text-muted leading-snug">
                        Демо-доступ: кнопка заполнит поля входа демо-email и паролем.
                      </span>
                      <button
                        type="button"
                        onClick={fillDemo}
                        disabled={busy}
                        aria-label="Заполнить поля входа демо-данными"
                        className="min-h-11 desktop:min-h-6 px-2 -mx-2 rounded-lg inline-flex items-center text-[11px] desktop:text-xs text-silver/80 hover:text-silver hover:bg-panelLight desktop:hover:bg-transparent underline underline-offset-2 shrink-0 disabled:opacity-40"
                      >
                        Заполнить демо-данные
                      </button>
                    </div>
                  </div>
                )}
              </form>
            </div>

            <div className="flex flex-wrap items-center justify-center gap-x-2 gap-y-1 mt-5 text-[11px] text-muted">
              <span>STL · вес по металлу · техкарта · усадка</span>
              <span aria-hidden="true">·</span>
              <span>пароль и срок ссылки</span>
              <span aria-hidden="true">·</span>
              <span>скачивание по умолчанию запрещено</span>
              <span aria-hidden="true">·</span>
              <span>вход с 2FA</span>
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

function Field({
  label,
  value,
  onChange,
  type = 'text',
  error,
  hint,
  describedBy,
  inputRef,
  id,
  ...inputProps
}) {
  const autoId = useId()
  const fieldId = id || autoId
  const [visible, setVisible] = useState(false)
  const isPassword = type === 'password'
  const errorId = error ? `${fieldId}-error` : ''
  const hintId = hint ? `${fieldId}-hint` : ''
  const describedByIds = [describedBy, hintId, errorId].filter(Boolean).join(' ') || undefined
  return (
    <div className="block">
      <label htmlFor={fieldId} className="block text-[11px] uppercase tracking-wider text-muted mb-1.5">
        {label}
      </label>
      <div className="relative">
        <input
          {...inputProps}
          id={fieldId}
          ref={inputRef}
          type={isPassword && visible ? 'text' : type}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          aria-invalid={error ? 'true' : undefined}
          aria-describedby={describedByIds}
          className={`w-full h-11 bg-bg border rounded-lg px-3.5 ${isPassword ? 'pr-12' : ''} text-base desktop:text-sm text-text placeholder:text-muted/60 outline-none focus:ring-1 transition ${
            error
              ? 'border-danger/60 focus:border-danger focus:ring-danger/20'
              : 'border-border focus:border-silver/60 focus:ring-silver/20'
          }`}
        />
        {isPassword && (
          <button
            type="button"
            onClick={() => setVisible((current) => !current)}
            aria-label={visible ? 'Скрыть пароль' : 'Показать пароль'}
            aria-pressed={visible}
            title={visible ? 'Скрыть пароль' : 'Показать пароль'}
            className="absolute right-0 top-1/2 -translate-y-1/2 w-11 h-11 rounded-lg text-muted hover:text-silver hover:bg-panelLight flex items-center justify-center transition-colors"
          >
            {visible ? <EyeOffIcon className="w-4 h-4" /> : <EyeIcon className="w-4 h-4" />}
          </button>
        )}
      </div>
      {hint && <p id={hintId} className="mt-1 text-[11px] text-muted leading-relaxed">{hint}</p>}
      {error && <p id={errorId} className="mt-1.5 text-xs text-danger leading-relaxed">{error}</p>}
    </div>
  )
}
