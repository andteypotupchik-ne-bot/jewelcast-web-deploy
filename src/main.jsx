import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import './index.css'
import { installGlobalErrorReporting } from './lib/errors'
import { reloadOnceOnChunkError } from './components/ErrorBoundary'

installGlobalErrorReporting()

// Vite сообщает о неудачной загрузке ленивого чанка этим событием.
window.addEventListener('vite:preloadError', (event) => {
  const error = event?.payload || new Error('Failed to fetch dynamically imported module')
  if (reloadOnceOnChunkError(error)) event.preventDefault()
})

// Service worker только в production-сборке и только при поддержке браузером.
// Событие jc:sw-update показывает баннер «Доступна новая версия» в App,
// jc:sw-activate — пользователь нажал «Обновить» (активируем waiting-SW и перезагружаемся).
function registerServiceWorker() {
  if (!import.meta.env.PROD) return
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return

  const container = navigator.serviceWorker
  const hadController = Boolean(container.controller)
  let updateRequested = false
  let reloading = false

  const notifyUpdate = () => {
    try {
      window.dispatchEvent(new CustomEvent('jc:sw-update'))
    } catch {
      // CustomEvent недоступен — баннер просто не покажется
    }
  }

  container.addEventListener('controllerchange', () => {
    if (reloading) return
    // Первичная установка (clients.claim) не должна перезагружать страницу.
    if (!hadController && !updateRequested) return
    reloading = true
    window.location.reload()
  })

  window.addEventListener('jc:sw-activate', () => {
    updateRequested = true
    container
      .getRegistration()
      .then((registration) => {
        const waiting = registration?.waiting
        if (waiting) waiting.postMessage({ type: 'SKIP_WAITING' })
        else window.location.reload()
      })
      .catch(() => window.location.reload())
  })

  const start = () => {
    container
      .register('/sw.js', { scope: '/', updateViaCache: 'none' })
      .then((registration) => {
        if (registration.waiting && container.controller) notifyUpdate()
        registration.addEventListener('updatefound', () => {
          const installing = registration.installing
          if (!installing) return
          installing.addEventListener('statechange', () => {
            if (installing.state === 'installed' && container.controller) notifyUpdate()
          })
        })
      })
      .catch((error) => {
        console.warn('Не удалось зарегистрировать service worker:', error?.message || error)
      })
  }

  if (document.readyState === 'complete') start()
  else window.addEventListener('load', start, { once: true })
}

registerServiceWorker()

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
)
