import { useState } from 'react'
import { Navigate, useNavigate } from 'react-router-dom'
import { useAuth } from '../AuthContext'
import Logo from '../components/ui/Logo'
import { Spinner } from '../components/ui/Bits'
import { EyeIcon, EyeOffIcon } from '../components/ui/icons'

const bullets = [
  {
    title: 'Клиент открывает ссылку и сразу видит модель в металле',
    text: 'Без регистрации, установок и «пришлите ещё раз». Крутится, меряется, скачивается.',
  },
  {
    title: 'Модель и техкарта — по одной кнопке',
    text: 'STL на печать и PNG-чертёж с весом, габаритами и материалом.',
  },
  {
    title: 'Правки точками прямо на изделии',
    text: 'Клиент тыкает в место на модели и оставляет текст или рисунок. Дизайнер видит красные метки.',
  },
  {
    title: 'Экспорт с учётом усадки',
    text: 'Одна галочка — и модель масштабируется так, чтобы после литья совпасть с 3D.',
  },
]

export default function Landing() {
  const { user, loading, login, register } = useAuth()
  const navigate = useNavigate()
  const [mode, setMode] = useState('login')
  const [form, setForm] = useState({ name: '', email: '', password: '' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  if (loading) {
    return (
      <div className="h-screen flex items-center justify-center bg-bg text-silver">
        <Spinner className="w-6 h-6" />
      </div>
    )
  }
  if (user) return <Navigate to="/library" replace />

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
    <div className="min-h-screen bg-bg text-text relative overflow-hidden">
      <div className="pointer-events-none absolute inset-0 opacity-60 [background:radial-gradient(ellipse_at_20%_0%,rgba(192,197,206,0.14),transparent_55%),radial-gradient(ellipse_at_90%_80%,rgba(212,175,55,0.10),transparent_50%)]" />
      <div className="pointer-events-none absolute inset-0 opacity-[0.06] [background-image:linear-gradient(rgba(255,255,255,0.6)_1px,transparent_1px),linear-gradient(90deg,rgba(255,255,255,0.6)_1px,transparent_1px)] [background-size:56px_56px]" />

      <div className="relative max-w-6xl mx-auto px-5 md:px-8 py-6 md:py-10 flex flex-col min-h-screen">
        <header className="flex items-center justify-between">
          <Logo />
          <div className="text-[11px] uppercase tracking-[0.2em] text-muted">Сервис для ювелирных дизайнеров</div>
        </header>

        <main className="flex-1 grid lg:grid-cols-[1.15fr_0.85fr] gap-10 lg:gap-16 items-center py-10">
          <section>
            <div className="inline-flex items-center gap-2 text-[11px] uppercase tracking-[0.2em] text-silver/80 border border-border rounded-full px-3 py-1 mb-6">
              <span className="w-1.5 h-1.5 rounded-full bg-[#D4AF37]" />
              JewelCast
            </div>
            <h1 className="text-4xl md:text-5xl lg:text-[56px] leading-[1.02] font-bold text-white tracking-tight">
              Украшение
              <br />
              <span className="text-silver/90">по одной ссылке.</span>
            </h1>
            <p className="text-muted text-base md:text-lg mt-5 max-w-xl">
              Дизайнер загружает 3D-модель и отправляет ссылку. Клиент крутит изделие в металле,
              скачивает модель и техкарту — без аккаунта и лишних вопросов.
            </p>

            <div className="grid sm:grid-cols-2 gap-3 mt-8 max-w-2xl">
              {bullets.map((item, index) => (
                <div key={item.title} className="group bg-panel/70 border border-border rounded-xl p-4 hover:border-silver/40 transition-colors">
                  <div className="text-[10px] font-bold text-silver/50 mb-2">{String(index + 1).padStart(2, '0')}</div>
                  <div className="text-sm font-semibold text-text leading-snug">{item.title}</div>
                  <div className="text-xs text-muted mt-1.5 leading-relaxed">{item.text}</div>
                </div>
              ))}
            </div>
          </section>

          <section className="w-full max-w-md mx-auto lg:mx-0">
            <div className="bg-panel/90 border border-border rounded-2xl shadow-2xl overflow-hidden backdrop-blur">
              <div className="grid grid-cols-2 text-sm font-semibold">
                <button
                  type="button"
                  onClick={() => { setMode('login'); setError('') }}
                  className={`py-3.5 transition-colors ${mode === 'login' ? 'bg-panelLight text-white' : 'text-muted hover:text-silver'}`}
                >
                  Вход
                </button>
                <button
                  type="button"
                  onClick={() => { setMode('register'); setError('') }}
                  className={`py-3.5 transition-colors ${mode === 'register' ? 'bg-panelLight text-white' : 'text-muted hover:text-silver'}`}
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
                  placeholder={mode === 'register' ? 'Минимум 6 символов' : '••••••'}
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
                    className="text-[11px] text-silver/70 hover:text-silver underline underline-offset-2 shrink-0"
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
          </section>
        </main>

        <footer className="flex items-center justify-between text-[11px] text-muted border-t border-border/60 pt-4">
          <span>JewelCast, 2026</span>
          <a href="https://github.com/fhrest/jewelcast-web" className="hover:text-silver transition-colors" target="_blank" rel="noreferrer">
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
          className={`w-full h-11 bg-bg border border-border rounded-lg px-3.5 ${isPassword ? 'pr-10' : ''} text-sm text-text placeholder:text-muted/60 outline-none focus:border-silver/60 focus:ring-1 focus:ring-silver/20 transition`}
        />
        {isPassword && (
          <button
            type="button"
            onClick={() => setVisible((current) => !current)}
            aria-label={visible ? 'Скрыть пароль' : 'Показать пароль'}
            title={visible ? 'Скрыть пароль' : 'Показать пароль'}
            className="absolute right-1.5 top-1/2 -translate-y-1/2 w-8 h-8 rounded-md text-muted hover:text-silver hover:bg-panelLight flex items-center justify-center transition-colors"
          >
            {visible ? <EyeOffIcon className="w-4 h-4" /> : <EyeIcon className="w-4 h-4" />}
          </button>
        )}
      </div>
    </label>
  )
}
