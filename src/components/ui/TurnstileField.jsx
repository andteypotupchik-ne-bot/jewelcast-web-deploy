import { useCallback, useEffect, useRef, useState } from 'react'

const SCRIPT_ID = 'jc-turnstile-script'
const SCRIPT_SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'

let scriptPromise = null

function loadTurnstileScript() {
  if (typeof window === 'undefined') return Promise.reject(new Error('no_window'))
  if (window.turnstile?.render) return Promise.resolve(window.turnstile)
  if (scriptPromise) return scriptPromise
  scriptPromise = new Promise((resolve, reject) => {
    const existing = document.getElementById(SCRIPT_ID)
    const script = existing || document.createElement('script')
    const onLoad = () => {
      if (window.turnstile?.render) resolve(window.turnstile)
      else reject(new Error('turnstile_unavailable'))
    }
    const onError = () => reject(new Error('turnstile_script_failed'))
    if (existing) {
      if (window.turnstile?.render) {
        resolve(window.turnstile)
        return
      }
      existing.addEventListener('load', onLoad, { once: true })
      existing.addEventListener('error', onError, { once: true })
      return
    }
    script.id = SCRIPT_ID
    script.src = SCRIPT_SRC
    script.async = true
    script.defer = true
    script.addEventListener('load', onLoad, { once: true })
    script.addEventListener('error', onError, { once: true })
    document.head.appendChild(script)
  }).catch((error) => {
    scriptPromise = null
    throw error
  })
  return scriptPromise
}

export function useTurnstile(enabled, siteKey, refreshKey = '') {
  const containerRef = useRef(null)
  const widgetIdRef = useRef(null)
  const [token, setToken] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!enabled || !siteKey) {
      setToken('')
      setLoading(false)
      setError('')
      return undefined
    }
    let cancelled = false
    setToken('')
    setLoading(true)
    setError('')
    const mount = async () => {
      try {
        const turnstile = await loadTurnstileScript()
        if (cancelled) return
        const container = containerRef.current
        if (!container) {
          setLoading(false)
          return
        }
        if (widgetIdRef.current !== null) {
          try {
            turnstile.remove(widgetIdRef.current)
          } catch {
            // старый виджет уже удалён
          }
          widgetIdRef.current = null
        }
        container.innerHTML = ''
        const id = turnstile.render(container, {
          sitekey: siteKey,
          theme: 'dark',
          language: 'ru',
          action: 'jewelcast-auth',
          size: 'flexible',
          callback: (value) => {
            if (cancelled) return
            setToken(String(value || ''))
            setError('')
          },
          'expired-callback': () => {
            if (!cancelled) setToken('')
          },
          'timeout-callback': () => {
            if (!cancelled) setToken('')
          },
          'error-callback': () => {
            if (cancelled) return
            setToken('')
            setError('Не удалось пройти проверку Cloudflare. Попробуйте ещё раз.')
          },
        })
        widgetIdRef.current = id
        setLoading(false)
      } catch {
        if (cancelled) return
        setLoading(false)
        setError('Не удалось загрузить проверку Cloudflare. Проверьте блокировщики и попробуйте снова.')
      }
    }
    void mount()
    return () => {
      cancelled = true
      const id = widgetIdRef.current
      widgetIdRef.current = null
      const turnstile = window.turnstile
      if (id !== null && turnstile?.remove) {
        try {
          turnstile.remove(id)
        } catch {
          // виджет уже удалён
        }
      }
    }
  }, [enabled, siteKey, refreshKey])

  const reset = useCallback(() => {
    setToken('')
    setError('')
    const id = widgetIdRef.current
    const turnstile = window.turnstile
    if (id !== null && turnstile?.reset) {
      try {
        turnstile.reset(id)
      } catch {
        // следующий рендер формы создаст виджет заново
      }
    }
  }, [])

  return { token, loading, error, containerRef, reset }
}

export default function TurnstileField({ turnstile, error = '' }) {
  const shownError = error || turnstile.error
  return (
    <div>
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <span className="block text-[11px] uppercase tracking-wider text-muted">Проверка безопасности</span>
        <span className="text-[11px] text-muted">Cloudflare</span>
      </div>
      <div className="min-h-[65px] w-full min-w-0 overflow-hidden rounded-lg border border-border bg-bg px-1 py-1">
        <div ref={turnstile.containerRef} className="flex min-h-[56px] w-full min-w-0 items-center justify-center" />
      </div>
      {turnstile.loading && !shownError && (
        <p className="mt-1.5 text-xs text-muted">Загрузка проверки…</p>
      )}
      {shownError && (
        <p className="mt-1.5 text-xs leading-relaxed text-danger">{shownError}</p>
      )}
    </div>
  )
}
