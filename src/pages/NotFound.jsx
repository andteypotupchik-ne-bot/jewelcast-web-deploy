import { Link, useLocation, useNavigate } from 'react-router-dom'
import { useAuth } from '../AuthContext'
import Logo from '../components/ui/Logo'
import {
  ArrowLeftIcon, CubeIcon, HomeIcon, LinkIcon, ShieldIcon,
} from '../components/ui/icons'

const SENSITIVE_QUERY_KEY = /token|code|password|passwd|key|secret/i

function maskSensitivePath(value) {
  return String(value || '').replace(/([?&])([^=&#?\s]+)=([^&#]*)/g, (match, separator, rawKey, rawValue) => {
    let key = rawKey
    try {
      key = decodeURIComponent(rawKey)
    } catch {
      // оставляем исходный ключ
    }
    if (!SENSITIVE_QUERY_KEY.test(key)) return match
    if (!rawValue) return `${separator}${rawKey}=`
    return `${separator}${rawKey}=***`
  })
}

function MissingGemArt() {
  return (
    <div className="brand-glass relative overflow-hidden rounded-[28px] border border-border p-5 sm:p-7">
      <div className="pointer-events-none absolute inset-0 opacity-[0.07] [background-image:linear-gradient(rgba(255,255,255,0.7)_1px,transparent_1px),linear-gradient(90deg,rgba(255,255,255,0.7)_1px,transparent_1px)] [background-size:44px_44px]" />
      <div className="pointer-events-none absolute -right-16 -top-16 h-56 w-56 rounded-full bg-silver/10 blur-3xl" />
      <div className="pointer-events-none absolute -bottom-20 -left-12 h-52 w-52 rounded-full bg-[#D4AF37]/10 blur-3xl" />

      <div className="relative flex items-center justify-between gap-3">
        <span className="brand-kicker">Ювелирная точность</span>
        <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-bg/50 px-2.5 py-1 text-[10px] font-semibold tracking-[0.16em] text-muted">
          <span className="h-1.5 w-1.5 rounded-full bg-[#E2C275]" />
          ERROR 404
        </span>
      </div>

      <div className="relative mx-auto mt-2 aspect-square w-full max-w-[360px]">
        <svg viewBox="0 0 360 360" className="h-full w-full" aria-hidden="true">
          <defs>
            <linearGradient id="nf-metal" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0" stopColor="#F8FAFC" />
              <stop offset="0.32" stopColor="#D5DAE2" />
              <stop offset="0.62" stopColor="#8E95A1" />
              <stop offset="0.82" stopColor="#C8CDD6" />
              <stop offset="1" stopColor="#6E7581" />
            </linearGradient>
            <linearGradient id="nf-gold" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0" stopColor="#F8E7B9" />
              <stop offset="0.5" stopColor="#D4AF37" />
              <stop offset="1" stopColor="#8C7224" />
            </linearGradient>
            <radialGradient id="nf-halo" cx="50%" cy="50%" r="50%">
              <stop offset="0" stopColor="rgba(192,197,206,0.24)" />
              <stop offset="0.55" stopColor="rgba(192,197,206,0.06)" />
              <stop offset="1" stopColor="rgba(192,197,206,0)" />
            </radialGradient>
            <filter id="nf-shadow" x="-30%" y="-30%" width="160%" height="160%">
              <feGaussianBlur stdDeviation="10" />
            </filter>
          </defs>

          <circle cx="180" cy="180" r="142" fill="url(#nf-halo)" />
          <circle cx="180" cy="180" r="116" fill="none" stroke="rgba(192,197,206,0.12)" strokeWidth="1" strokeDasharray="2 7" />

          {/* Тень кольца */}
          <ellipse cx="176" cy="264" rx="96" ry="18" fill="rgba(0,0,0,0.55)" filter="url(#nf-shadow)" />

          {/* Пустая оправа кольца */}
          <g transform="rotate(-18 180 180)">
            <ellipse cx="180" cy="206" rx="92" ry="66" fill="none" stroke="rgba(0,0,0,0.55)" strokeWidth="24" />
            <ellipse cx="180" cy="200" rx="92" ry="66" fill="none" stroke="url(#nf-metal)" strokeWidth="18" />
            <ellipse cx="180" cy="200" rx="92" ry="66" fill="none" stroke="rgba(255,255,255,0.34)" strokeWidth="2" />
            <path d="M100 196c10-34 42-58 80-58s70 24 80 58" fill="none" stroke="rgba(255,255,255,0.28)" strokeWidth="2.5" strokeLinecap="round" />

            {/* Лапки крепления без камня */}
            <g stroke="url(#nf-metal)" strokeWidth="7" strokeLinecap="round" fill="none">
              <path d="M138 146l-10-19" />
              <path d="M180 132l0-23" />
              <path d="M222 146l10-19" />
            </g>
            <g fill="#E9ECF1">
              <circle cx="127" cy="126" r="4" />
              <circle cx="180" cy="108" r="4.5" />
              <circle cx="233" cy="126" r="4" />
            </g>
          </g>

          {/* Камень, который не нашёлся */}
          <g transform="translate(250 80) rotate(14)">
            <path
              d="M0 -30 28 -10 19 22 -19 22 -28 -10Z"
              fill="rgba(226,194,117,0.07)"
              stroke="url(#nf-gold)"
              strokeWidth="2.2"
              strokeDasharray="6 5"
              strokeLinejoin="round"
            />
            <path d="M-28 -10H28M0 -30V22M-13 22 0 -30l13 52" fill="none" stroke="rgba(226,194,117,0.45)" strokeWidth="1.2" />
            <circle cx="-28" cy="-10" r="2.6" fill="#F8E7B9" />
            <circle cx="28" cy="-10" r="2.6" fill="#F8E7B9" />
            <circle cx="19" cy="22" r="2.6" fill="#D4AF37" />
            <circle cx="-19" cy="22" r="2.6" fill="#D4AF37" />
          </g>

          {/* Искры */}
          <g fill="none" stroke="#E2C275" strokeWidth="1.8" strokeLinecap="round">
            <path d="M292 190v14M285 197h14" />
            <path d="M74 96v10M69 101h10" opacity="0.7" />
          </g>
          <circle cx="304" cy="238" r="2.2" fill="#C0C5CE" opacity="0.7" />
          <circle cx="62" cy="252" r="1.8" fill="#C0C5CE" opacity="0.5" />
        </svg>
      </div>

      <div className="relative flex items-center justify-between gap-3 border-t border-border/70 pt-4">
        <span className="text-[11px] leading-snug text-muted">
          Камень с этой страницей потерялся где-то между эскизом и моделью.
        </span>
        <span className="hidden shrink-0 items-center gap-1.5 rounded-full border border-border bg-bg/50 px-2.5 py-1 text-[10px] text-muted sm:inline-flex">
          <span className="h-1.5 w-1.5 rounded-full bg-[#E2C275]" />
          не найдено
        </span>
      </div>
    </div>
  )
}

export default function NotFound() {
  const { user } = useAuth()
  const navigate = useNavigate()
  const routerLocation = useLocation()

  let requestedPath = ''
  if (typeof window !== 'undefined') {
    const pathname = window.location.pathname
    if (pathname && pathname !== '/' && pathname !== '/index.html') {
      requestedPath = `${pathname}${window.location.hash || ''}`
    } else {
      requestedPath = `${routerLocation.pathname}${routerLocation.search}${routerLocation.hash}`
    }
  }
  if (!requestedPath || requestedPath === '/') requestedPath = '/404'
  const displayPath = maskSensitivePath(requestedPath)

  const goBack = () => {
    if (typeof window !== 'undefined' && window.history.length > 1) {
      navigate(-1)
    } else {
      navigate('/')
    }
  }

  return (
    <div className="brand-bg relative flex min-h-screen flex-col overflow-hidden bg-bg text-text">
      <div className="pointer-events-none absolute inset-0 opacity-[0.05] [background-image:linear-gradient(rgba(255,255,255,0.6)_1px,transparent_1px),linear-gradient(90deg,rgba(255,255,255,0.6)_1px,transparent_1px)] [background-size:56px_56px]" />
      <div className="pointer-events-none absolute -left-32 top-24 h-80 w-80 rounded-full bg-silver/10 blur-3xl" />
      <div className="pointer-events-none absolute -right-24 bottom-0 h-96 w-96 rounded-full bg-[#D4AF37]/[0.07] blur-3xl" />

      <header className="safe-header relative z-10 border-b border-border">
        <div className="mx-auto flex w-full max-w-6xl items-center justify-between gap-4 px-5 py-3 md:px-8">
          <Link to="/" aria-label="JewelCast — на главную" className="inline-flex min-h-11 min-w-11 justify-center items-center gap-2 rounded-lg text-silver hover:text-white transition-colors">
            <Logo compact />
            <span className="brand-metal-text hidden text-sm font-bold tracking-[0.15em] xs:inline">JEWELCAST</span>
          </Link>
          <Link
            to="/"
            className="inline-flex min-h-11 items-center rounded-lg px-2 text-[11px] uppercase tracking-[0.18em] text-muted hover:text-silver transition-colors"
          >
            На главную
          </Link>
        </div>
      </header>

      <main id="main-content" className="relative z-10 mx-auto w-full max-w-6xl flex-1 px-5 py-8 md:px-8 md:py-14">
        <div className="grid items-center gap-8 lg:grid-cols-[minmax(0,1.05fr)_minmax(0,0.9fr)] lg:gap-14">
          <section className="animate-fade-in">
            <div className="brand-kicker">Ошибка 404 · JewelCast</div>

            <div className="mt-3 flex items-end gap-4 sm:gap-5">
              <div
                className="brand-metal-text select-none text-[104px] font-black leading-[0.78] tracking-[-0.07em] sm:text-[136px] lg:text-[156px]"
                aria-hidden="true"
              >
                404
              </div>
              <div className="hidden pb-2 sm:block">
                <div className="h-px w-10 bg-gradient-to-r from-[#E2C275] to-transparent" />
                <div className="mt-2 text-[10px] font-semibold uppercase tracking-[0.22em] text-[#E2C275]">
                  страница
                  <br />
                  не найдена
                </div>
              </div>
            </div>

            <h1 className="mt-4 text-2xl font-bold tracking-tight text-white sm:text-3xl md:text-[34px] md:leading-tight">
              Такой страницы нет в коллекции
            </h1>
            <p className="mt-3 max-w-xl text-sm leading-relaxed text-muted md:text-[15px]">
              Возможно, адрес изменился, ссылка устарела или в адресе закралась опечатка.
              Проверьте, что ссылка скопирована целиком, — или вернитесь к началу.
            </p>

            <div className="mt-5 inline-flex max-w-full items-center gap-2 rounded-xl border border-border bg-panel/70 px-3 py-2 text-[11px] text-muted">
              <span className="shrink-0 uppercase tracking-[0.14em] text-muted/70">Адрес</span>
              <code className="min-w-0 break-all font-mono text-[11px] text-silver/90">{displayPath}</code>
            </div>

            <div className="mt-6 flex flex-col gap-2.5 xs:flex-row xs:flex-wrap">
              <Link
                to="/"
                className="inline-flex h-12 items-center justify-center gap-2 rounded-xl bg-silver px-5 text-sm font-semibold text-bg transition hover:opacity-90 active:scale-[0.99]"
              >
                <HomeIcon className="h-4 w-4" />
                На главную
              </Link>
              {user && (
                <Link
                  to="/library"
                  className="inline-flex h-12 items-center justify-center gap-2 rounded-xl border border-silver/35 bg-silver/10 px-5 text-sm font-semibold text-silver transition hover:border-silver/60 hover:bg-silver/15 active:scale-[0.99]"
                >
                  <CubeIcon className="h-4 w-4" />
                  В кабинет
                </Link>
              )}
              {user?.isAdmin && (
                <Link
                  to="/admin"
                  className="inline-flex h-12 items-center justify-center gap-2 rounded-xl border border-silver/35 bg-silver/10 px-5 text-sm font-semibold text-silver transition hover:border-silver/60 hover:bg-silver/15 active:scale-[0.99]"
                >
                  <ShieldIcon className="h-4 w-4" />
                  Админ-панель
                </Link>
              )}
              <button
                type="button"
                onClick={goBack}
                className="inline-flex h-12 items-center justify-center gap-2 rounded-xl border border-border bg-panel/50 px-5 text-sm font-medium text-muted transition hover:border-silver/40 hover:text-silver active:scale-[0.99]"
              >
                <ArrowLeftIcon className="h-4 w-4" />
                Назад
              </button>
            </div>

            <div className="mt-7 grid gap-2.5 sm:grid-cols-2">
              <div className="rounded-2xl border border-border bg-panel/60 p-3.5">
                <div className="flex items-center gap-2 text-xs font-semibold text-silver">
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-border bg-panelLight text-silver">
                    <LinkIcon className="h-4 w-4" />
                  </span>
                  Потеряли ссылку на модель?
                </div>
                <p className="mt-2 text-[11px] leading-relaxed text-muted">
                  Ссылки можно отзывать или ограничивать по сроку. Попросите у дизайнера новую — он откроет доступ за секунду.
                </p>
              </div>
              <div className="rounded-2xl border border-border bg-panel/60 p-3.5">
                <div className="flex items-center gap-2 text-xs font-semibold text-silver">
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-border bg-panelLight text-silver">
                    <CubeIcon className="h-4 w-4" />
                  </span>
                  {user ? 'Ваши модели на месте' : 'Модели — в кабинете'}
                </div>
                <p className="mt-2 text-[11px] leading-relaxed text-muted">
                  {user
                    ? 'Проекты, папки и правки клиентов ждут в библиотеке — откройте их в один клик.'
                    : 'Войдите в аккаунт, чтобы увидеть свои 3D-модели, публичные ссылки и правки клиентов.'}
                </p>
                {user && (
                  <Link
                    to="/library"
                    className="mt-2.5 inline-flex min-h-11 desktop:min-h-6 items-center text-[11px] font-semibold text-silver underline decoration-silver/30 underline-offset-4 hover:text-white transition-colors"
                  >
                    Открыть библиотеку
                  </Link>
                )}
              </div>
            </div>
          </section>

          <section className="hidden w-full animate-fade-in lg:block">
            <MissingGemArt />
          </section>
        </div>
      </main>

      <footer className="relative z-10 border-t border-border/70">
        <div className="mx-auto flex w-full max-w-6xl flex-col items-start justify-between gap-2 px-5 py-4 text-[11px] text-muted sm:flex-row sm:items-center md:px-8">
          <span>JewelCast, 2026 — 3D-сервис для ювелирных дизайнеров</span>
          <div className="flex items-center gap-4">
            <Link to="/privacy" className="inline-flex min-h-11 items-center hover:text-silver transition-colors desktop:min-h-6">
              Конфиденциальность
            </Link>
            <Link to="/terms" className="inline-flex min-h-11 items-center hover:text-silver transition-colors desktop:min-h-6">
              Условия
            </Link>
          </div>
        </div>
      </footer>
      <div className="safe-bottom-spacer" aria-hidden="true" />
    </div>
  )
}
