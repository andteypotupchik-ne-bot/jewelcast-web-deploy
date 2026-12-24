import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'

const SCRIPT_ID = 'jc-turnstile-script'
const SCRIPT_SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'
const WIDGET_WIDTH = 300
const WIDGET_HEIGHT = 71

let scriptPromise = null

function useWidgetScale() {
  const fitRef = useRef(null)
  const [scale, setScale] = useState(1)

  useLayoutEffect(() => {
    const el = fitRef.current
    if (!el) return undefined
    const update = () => {
      const width = el.clientWidth
      if (!width) return
      const next = Math.min(1, Math.max(0.5, width / WIDGET_WIDTH))
      setScale((prev) => (Math.abs(prev - next) > 0.004 ? next : prev))
    }
    update()
    let observer
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(update)
      observer.observe(el)
    }
    window.addEventListener('resize', update)
    return () => {
      if (observer) observer.disconnect()
      window.removeEventListener('resize', update)
    }
  }, [])

  return { fitRef, scale }
}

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
  const { fitRef, scale } = useWidgetScale()
  const scaledWidth = Math.round(WIDGET_WIDTH * scale * 100) / 100
  const scaledHeight = Math.round(WIDGET_HEIGHT * scale * 100) / 100
  return (
    <div className="min-w-0">
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <span className="block text-[11px] uppercase tracking-wider text-muted">Проверка безопасности</span>
        <span className="text-[11px] text-muted">Cloudflare</span>
      </div>
      <div className="min-w-0 w-full overflow-hidden rounded-lg border border-border bg-bg px-1 py-1">
        <div ref={fitRef} className="flex w-full min-w-0 justify-center overflow-hidden">
          <div className="relative shrink-0" style={{ width: scaledWidth, height: scaledHeight }}>
            <div
              ref={turnstile.containerRef}
              className="absolute left-0 top-0 flex items-center justify-center"
              style={{
                width: WIDGET_WIDTH,
                height: WIDGET_HEIGHT,
                transform: `scale(${scale})`,
                transformOrigin: 'top left',
              }}
            />
          </div>
        </div>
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
