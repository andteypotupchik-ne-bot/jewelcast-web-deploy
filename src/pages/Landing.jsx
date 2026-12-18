import { useEffect, useState } from 'react'
import { Navigate, useNavigate } from 'react-router-dom'
import { useAuth } from '../AuthContext'
import { api } from '../api'
import Logo from '../components/ui/Logo'
import { Spinner } from '../components/ui/Bits'
import { EyeIcon, EyeOffIcon, TelegramIcon } from '../components/ui/icons'

const bullets = [
  'Хранение всех ваших проектов в одном месте',
  'Простая передача 3D моделей клиенту',
  'Просмотр всех параметров и подготовка тех. карты в один клик',
  'Интерактивные правки',
]

export default function Landing() {
  const { user, loading, login, register } = useAuth()
  const navigate = useNavigate()
  const [mode, setMode] = useState('login')
  const [form, setForm] = useState({ name: '', email: '', password: '' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [telegram, setTelegram] = useState({ configured: false, botUsername: '' })
  const [telegramPrompt, setTelegramPrompt] = useState(false)

  useEffect(() => {
    let alive = true
    api.getConfig()
      .then((data) => {
        if (alive && data?.telegram) setTelegram(data.telegram)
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

  const startTelegramConnect = () => {
    try {
      sessionStorage.setItem('jc_pending_telegram_connect', String(Date.now()))
    } catch {
      // ignore
    }
    setTelegramPrompt(true)
    setError('')
    setMode('login')
    requestAnimationFrame(() => document.querySelector('input[autocomplete="email"]')?.focus())
  }

  const submit = async (event) => {
    event.preventDefault()
    setError('')
    setBusy(true)
    try {
      if (mode === 'login') {
        await login(form.email, form.password)
      } else {
        await register(form)
      }
      navigate('/library', { replace: true })
    } catch (err) {
      setError(err.message || 'Не получилось. Попробуйте ещё раз.')
    } finally {
      setBusy(false)
    }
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

      <div className="relative max-w-6xl mx-auto px-5 md:px-8 py-6 md:py-10 flex flex-col min-h-screen">
        <header className="flex items-center justify-between gap-4">
          <div className="brand-kicker">Сервис для 3D дизайнеров</div>
          <Logo />
        </header>

        <main className="flex-1 grid lg:grid-cols-[1.15fr_0.85fr] gap-10 lg:gap-16 items-center py-10">
          <section>
            <h1 className="brand-metal-text text-4xl md:text-5xl lg:text-[56px] leading-[1.02] font-extrabold tracking-tight drop-shadow-[0_2px_22px_rgba(192,197,206,0.12)]">
              JEWELCAST
            </h1>
            <p className="text-silver/90 text-lg md:text-xl mt-4 max-w-xl leading-snug">
              Веб-сервис для передачи, хранения и анализа 3D моделей
            </p>

            <ol className="mt-8 space-y-3 max-w-2xl">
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
                  onClick={() => { setMode('login'); setError('') }}
                  className={`py-3.5 transition-colors ${mode === 'login' ? 'brand-tab-active bg-panelLight text-white' : 'text-muted hover:text-silver'}`}
                >
                  Вход
                </button>
                <button
                  type="button"
                  onClick={() => { setMode('register'); setError('') }}
                  className={`py-3.5 transition-colors ${mode === 'register' ? 'brand-tab-active bg-panelLight text-white' : 'text-muted hover:text-silver'}`}
                >
                  Регистрация
                </button>
              </div>

              <form onSubmit={submit} className="p-6 space-y-4">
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

                {error && (
                  <div className="text-xs text-danger bg-danger/10 border border-danger/30 rounded-lg px-3 py-2">
                    {error}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={busy}
                  className="w-full h-11 rounded-lg bg-silver text-bg font-semibold text-sm hover:opacity-90 transition disabled:opacity-50 flex items-center justify-center gap-2"
                >
                  {busy && <Spinner className="w-4 h-4" />}
                  {mode === 'login' ? 'Войти в кабинет' : 'Создать кабинет дизайнера'}
                </button>

                <div className="flex items-center justify-between gap-3">
                  <p className="text-[11px] text-muted leading-relaxed">
                    Клиенту регистрация не нужна — он получает ссылку на просмотр и скачивание.
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      setMode('login')
                      setError('')
                      setForm({ name: '', email: 'demo@jewelcast.local', password: 'jewelcast' })
                    }}
                    className="min-h-11 desktop:min-h-0 px-2 -mx-2 rounded-lg inline-flex items-center text-[11px] text-silver/70 hover:text-silver hover:bg-panelLight desktop:hover:bg-transparent underline underline-offset-2 shrink-0"
                  >
                    Демо-доступ
                  </button>
                </div>
              </form>
            </div>

            <div className="flex items-center justify-center gap-2 mt-5 text-[11px] text-muted">
              <span className="w-1 h-1 rounded-full bg-muted" />
              STL · вес по металлу · техкарта · усадка
            </div>

            {telegram.configured && telegram.botUsername && (
              <div className="relative mt-4 overflow-hidden rounded-2xl border border-[#2AABEE]/25 bg-gradient-to-br from-[#2AABEE]/15 via-panel/80 to-transparent p-4 shadow-xl backdrop-blur">
                <div className="pointer-events-none absolute -right-10 -top-12 w-32 h-32 rounded-full bg-[#2AABEE]/20 blur-2xl" />
                <div className="relative flex items-center gap-3">
                  <span className="w-9 h-9 rounded-xl bg-[#2AABEE] text-white flex items-center justify-center shadow-[0_4px_14px_rgba(42,171,238,0.35)] shrink-0">
                    <TelegramIcon className="w-5 h-5" />
                  </span>
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-white">Уведомления в Telegram</div>
                    <div className="text-[10px] text-muted mt-0.5">Новые правки клиентов — сразу в @{telegram.botUsername}</div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={startTelegramConnect}
                  className="brand-telegram group relative mt-3 w-full h-11 rounded-xl bg-gradient-to-r from-[#2AABEE] to-[#229ED9] text-white text-sm font-semibold shadow-[0_8px_24px_rgba(42,171,238,0.30)] hover:brightness-110 active:scale-[0.99] transition-all inline-flex items-center justify-center gap-2"
                >
                  <TelegramIcon className="w-5 h-5" />
                  Подключить Telegram
                  <span className="ml-0.5 text-white/80 group-hover:translate-x-0.5 transition-transform">→</span>
                </button>
                <div className={`relative mt-2 text-[10px] text-center leading-relaxed ${telegramPrompt ? 'text-[#7ED0F7]' : 'text-muted'}`}>
                  {telegramPrompt
                    ? 'Войдите или создайте кабинет — сразу откроем подключение Telegram'
                    : `Бот @${telegram.botUsername}: уведомления о новых правках клиентов`}
                </div>
              </div>
            )}
          </section>
        </main>

        <footer className="flex items-center justify-between text-[11px] text-muted border-t border-border/60 pt-4">
          <span>JewelCast, 2026</span>
          <a href="https://github.com/fhrest/jewelcast-web" className="min-h-11 desktop:min-h-0 px-2 -mx-2 rounded-lg inline-flex items-center hover:text-silver transition-colors" target="_blank" rel="noreferrer">
            GitHub
          </a>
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
