import { lazy, Suspense, useCallback, useEffect, useState } from 'react'
import { HashRouter, Navigate, Route, Routes, useLocation, useNavigate, useParams } from 'react-router-dom'
import { AuthProvider, useAuth } from './AuthContext'
import Landing from './pages/Landing'
import NotFound from './pages/NotFound'
import ErrorBoundary from './components/ErrorBoundary'
import CookieConsent from './components/CookieConsent'
import RouteShell from './components/RouteShell'
import { ToastProvider } from './components/ui/Toast'
import { Spinner } from './components/ui/Bits'
import { isAnyModalOpen } from './components/ui/Modal'
import { useStore } from './store'

// Тяжёлые страницы (3D-вьюер, воркспейс, библиотека, админка) грузятся по
// требованию — стартовый чанк остаётся лёгким. Landing и NotFound в основном чанке.
const Library = lazy(() => import('./pages/Library'))
const ModelWorkspace = lazy(() => import('./pages/ModelWorkspace'))
const PublicViewer = lazy(() => import('./pages/PublicViewer'))
const Portfolio = lazy(() => import('./pages/Portfolio'))
const ResetPassword = lazy(() => import('./pages/ResetPassword'))
const VerifyEmail = lazy(() => import('./pages/VerifyEmail'))
const Legal = lazy(() => import('./pages/Legal'))
const Admin = lazy(() => import('./pages/Admin'))

function RouteFallback() {
  return (
    <div className="viewport-min flex items-center justify-center bg-bg text-silver" role="status" aria-live="polite">
      <Spinner className="h-6 w-6" label="" />
      <span className="sr-only">Загрузка страницы…</span>
    </div>
  )
}

function AuthFallback() {
  return (
    <div className="viewport-min flex items-center justify-center bg-bg text-silver" role="status" aria-live="polite">
      <Spinner className="h-6 w-6" label="" />
      <span className="sr-only">Проверка доступа…</span>
    </div>
  )
}

function RequireAuth({ children }) {
  const { user, loading } = useAuth()
  if (loading) return <AuthFallback />
  if (!user) return <Navigate to="/" replace />
  return children
}

function RootRoute() {
  if (typeof window !== 'undefined') {
    const { pathname } = window.location
    if (pathname && pathname !== '/' && pathname !== '/index.html') return <NotFound />
  }
  return <Landing />
}

function RequireAdmin({ children }) {
  const { user, loading } = useAuth()
  if (loading) return <AuthFallback />
  if (!user || !user.isAdmin) return <Navigate to="/" replace />
  return children
}

// Смена id/токена в hash-маршруте перемонтирует страницу: сбрасываются пароль ссылки,
// выбранная деталь, модалки и SSE-подписки предыдущей модели.
function KeyedModelWorkspace() {
  const { id } = useParams()
  return <ModelWorkspace key={id} />
}

function KeyedPublicViewer() {
  const { token } = useParams()
  return <PublicViewer key={token} />
}

function GlobalShortcuts() {
  useEffect(() => {
    const handleKeyDown = (event) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      // Открытая модалка (или confirm-диалог) сама обрабатывает Escape.
      if (isAnyModalOpen()) return
      // Не сбрасываем инструменты и сечения, если Esc закрывает поле ввода/диалог.
      const target = event.target
      if (
        target &&
        typeof target.closest === 'function' &&
        (target.closest('[role="dialog"]') ||
          target.closest('[role="alertdialog"]') ||
          target.closest('input, textarea, select, [contenteditable="true"]'))
      ) {
        return
      }
      const store = useStore.getState()
      store.setActiveTool('select')
      store.clearMeasurements()
      store.setClippingEnabled(false)
      store.setMeasureStart(null)
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [])
  return null
}

function OfflineBanner() {
  const [online, setOnline] = useState(() =>
    typeof navigator === 'undefined' ? true : navigator.onLine !== false,
  )

  useEffect(() => {
    const goOnline = () => setOnline(true)
    const goOffline = () => setOnline(false)
    window.addEventListener('online', goOnline)
    window.addEventListener('offline', goOffline)
    // Событие могло произойти между первым рендером и подпиской.
    setOnline(navigator.onLine !== false)
    return () => {
      window.removeEventListener('online', goOnline)
      window.removeEventListener('offline', goOffline)
    }
  }, [])

  if (online) return null

  return (
    <div role="status" aria-live="polite" className="offline-banner">
      <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M3 3l18 18" />
        <path d="M8.5 15.5a5 5 0 0 1 7 0" />
        <path d="M5 12a10 10 0 0 1 3.2-2.3" />
        <path d="M10.6 6.2A11 11 0 0 1 19 12" />
        <path d="M12 19h.01" />
      </svg>
      <span>Нет соединения. Проверьте интернет — некоторые действия могут не работать.</span>
    </div>
  )
}

function SwUpdateBanner() {
  const [available, setAvailable] = useState(false)
  const [applying, setApplying] = useState(false)

  useEffect(() => {
    const show = () => setAvailable(true)
    window.addEventListener('jc:sw-update', show)
    return () => window.removeEventListener('jc:sw-update', show)
  }, [])

  if (!available) return null

  const handleUpdate = () => {
    setApplying(true)
    try {
      window.dispatchEvent(new CustomEvent('jc:sw-activate'))
    } catch {
      window.location.reload()
    }
  }

  return (
    <div role="status" aria-live="polite" className="sw-update-banner">
      <span className="min-w-0">Доступна новая версия JewelCast</span>
      <button
        type="button"
        onClick={handleUpdate}
        disabled={applying}
        className="sw-update-banner__button"
      >
        {applying ? 'Обновляем…' : 'Обновить'}
      </button>
      <button
        type="button"
        onClick={() => setAvailable(false)}
        aria-label="Скрыть уведомление об обновлении"
        className="sw-update-banner__close"
      >
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
          <path d="M6 6l12 12" />
          <path d="M18 6 6 18" />
        </svg>
      </button>
    </div>
  )
}

// Skip-link для HashRouter: href ведёт на #main-content, но клик перехватываем,
// иначе hash сменился бы на маршрут /main-content и роутер показал бы 404.
function SkipToContent() {
  const handleClick = (event) => {
    event.preventDefault()
    const target = document.querySelector('main') || document.getElementById('main-content')
    if (!target) return
    const hadTabIndex = target.hasAttribute('tabindex')
    if (!hadTabIndex) target.setAttribute('tabindex', '-1')
    try {
      target.focus({ preventScroll: true })
    } catch {
      try {
        target.focus()
      } catch {
        // фокус недоступен
      }
    }
    if (typeof target.scrollIntoView === 'function') {
      target.scrollIntoView({ block: 'start' })
    }
    if (!hadTabIndex) {
      const cleanup = () => {
        target.removeAttribute('tabindex')
        target.removeEventListener('blur', cleanup)
      }
      target.addEventListener('blur', cleanup)
    }
  }

  return (
    <a
      href="#main-content"
      className="skip-link"
      onClick={handleClick}
      onAuxClick={(event) => event.preventDefault()}
    >
      Перейти к содержимому
    </a>
  )
}

function AppRoutes() {
  const location = useLocation()
  const navigate = useNavigate()
  const handleHome = useCallback(() => {
    navigate('/')
  }, [navigate])

  return (
    <ErrorBoundary scope="routes" resetKey={location.key} onHome={handleHome}>
      <Suspense fallback={<RouteFallback />}>
        <Routes>
          <Route path="/" element={<RootRoute />} />
          <Route path="/library" element={<RequireAuth><Library /></RequireAuth>} />
          <Route path="/model/:id" element={<RequireAuth><KeyedModelWorkspace /></RequireAuth>} />
          <Route path="/v/:token" element={<KeyedPublicViewer />} />
          <Route path="/p/:userId" element={<Portfolio />} />
          <Route path="/reset-password" element={<ResetPassword />} />
          <Route path="/verify-email" element={<VerifyEmail />} />
          <Route path="/privacy" element={<Legal kind="privacy" />} />
          <Route path="/terms" element={<Legal kind="terms" />} />
          <Route path="/admin" element={<RequireAdmin><Admin /></RequireAdmin>} />
          <Route path="*" element={<NotFound />} />
        </Routes>
      </Suspense>
    </ErrorBoundary>
  )
}

export default function App() {
  return (
    <HashRouter>
      <ToastProvider>
        <ErrorBoundary scope="app">
          <AuthProvider>
            <SkipToContent />
            <GlobalShortcuts />
            <RouteShell />
            <OfflineBanner />
            <SwUpdateBanner />
            <CookieConsent />
            <AppRoutes />
          </AuthProvider>
        </ErrorBoundary>
      </ToastProvider>
    </HashRouter>
  )
}
