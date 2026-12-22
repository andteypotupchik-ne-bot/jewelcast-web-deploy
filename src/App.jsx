import { useEffect } from 'react'
import { HashRouter, Navigate, Route, Routes, useParams } from 'react-router-dom'
import { AuthProvider, useAuth } from './AuthContext'
import Landing from './pages/Landing'
import Library from './pages/Library'
import ModelWorkspace from './pages/ModelWorkspace'
import PublicViewer from './pages/PublicViewer'
import Portfolio from './pages/Portfolio'
import ResetPassword from './pages/ResetPassword'
import VerifyEmail from './pages/VerifyEmail'
import Legal from './pages/Legal'
import Admin from './pages/Admin'
import NotFound from './pages/NotFound'
import { useStore } from './store'
import { Spinner } from './components/ui/Bits'
import ErrorBoundary from './components/ErrorBoundary'

function RequireAuth({ children }) {
  const { user, loading } = useAuth()
  if (loading) {
    return (
      <div className="h-screen flex items-center justify-center bg-bg text-silver">
        <Spinner className="w-6 h-6" />
      </div>
    )
  }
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
  if (loading) {
    return (
      <div className="h-screen flex items-center justify-center bg-bg text-silver">
        <Spinner className="w-6 h-6" />
      </div>
    )
  }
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
      // Не сбрасываем инструменты и сечения, если Esc закрывает модалку или поле ввода.
      const target = event.target
      if (target && typeof target.closest === 'function' && (
        target.closest('[role="dialog"]')
        || target.closest('input, textarea, select, [contenteditable="true"]')
      )) return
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

export default function App() {
  return (
    <HashRouter>
      <AuthProvider>
        <GlobalShortcuts />
        <ErrorBoundary>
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
        </ErrorBoundary>
      </AuthProvider>
    </HashRouter>
  )
}
