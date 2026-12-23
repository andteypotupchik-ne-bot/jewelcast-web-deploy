import { useEffect, useRef, useState } from 'react'
import { useLocation, useNavigationType } from 'react-router-dom'
import {
  DEFAULT_DESCRIPTION,
  DEFAULT_TITLE,
  resolveEffectiveMeta,
  setRouteMeta,
} from '../hooks/usePageMeta'

// Базовые мета-данные для каждого hash-маршрута. Страницы могут уточнить их
// через usePageMeta (например, добавив имя модели в заголовок).
export const ROUTE_META = [
  {
    pattern: /^\/$/,
    meta: { title: DEFAULT_TITLE, description: DEFAULT_DESCRIPTION, noindex: false },
  },
  {
    pattern: /^\/library$/i,
    meta: {
      title: 'Библиотека моделей — JewelCast',
      description: 'Личные 3D-модели украшений в JewelCast: загрузка, ссылки для клиентов, правки и экспорт с учётом усадки.',
      noindex: true,
    },
  },
  {
    pattern: /^\/model\/[^/]+$/i,
    meta: {
      title: 'Модель — JewelCast',
      description: 'Редактирование 3D-модели украшения: детали, камни, правки клиента и экспорт с учётом усадки.',
      noindex: true,
    },
  },
  {
    pattern: /^\/v\/[^/]+$/i,
    meta: {
      title: 'Просмотр модели — JewelCast',
      description: '3D-просмотр украшения в металле по ссылке: вращение, детали, скачивание STL и техкарта.',
      noindex: true,
    },
  },
  {
    pattern: /^\/p\/[^/]+$/i,
    meta: {
      title: 'Портфолио дизайнера — JewelCast',
      description: 'Публичные работы ювелирного дизайнера в JewelCast: портфолио с рендерами украшений, описанием и ссылками.',
      noindex: false,
    },
  },
  {
    pattern: /^\/reset-password$/i,
    meta: {
      title: 'Сброс пароля — JewelCast',
      description: 'Восстановление доступа к аккаунту JewelCast.',
      noindex: true,
    },
  },
  {
    pattern: /^\/verify-email$/i,
    meta: {
      title: 'Подтверждение почты — JewelCast',
      description: 'Подтверждение адреса электронной почты в JewelCast.',
      noindex: true,
    },
  },
  {
    pattern: /^\/privacy$/i,
    meta: {
      title: 'Политика конфиденциальности — JewelCast',
      description: 'Как JewelCast обрабатывает и защищает персональные данные.',
      noindex: false,
    },
  },
  {
    pattern: /^\/terms$/i,
    meta: {
      title: 'Пользовательское соглашение — JewelCast',
      description: 'Условия использования сервиса JewelCast.',
      noindex: false,
    },
  },
  {
    pattern: /^\/admin$/i,
    meta: {
      title: 'Админ-панель — JewelCast',
      description: 'Панель администратора JewelCast.',
      noindex: true,
    },
  },
]

export const NOT_FOUND_META = {
  title: 'Страница не найдена — JewelCast',
  description: 'Запрошенная страница не найдена. Вернитесь на главную JewelCast.',
  noindex: true,
}

function normalizePath(pathname) {
  let path = String(pathname || '/')
  const queryIndex = path.indexOf('?')
  if (queryIndex !== -1) path = path.slice(0, queryIndex)
  const hashIndex = path.indexOf('#')
  if (hashIndex !== -1) path = path.slice(0, hashIndex)
  if (!path.startsWith('/')) path = `/${path}`
  if (path.length > 1) path = path.replace(/\/+$/, '')
  return path || '/'
}

export function resolveRouteMeta(pathname) {
  const path = normalizePath(pathname)
  if (path === '/' && typeof window !== 'undefined' && window.location) {
    const raw = window.location.pathname
    // RootRoute показывает 404, если index.html открыт по неизвестному пути не из корня.
    if (raw && raw !== '/' && raw !== '/index.html') return NOT_FOUND_META
  }
  for (const rule of ROUTE_META) {
    if (rule.pattern.test(path)) return rule.meta
  }
  return NOT_FOUND_META
}

function findMainTarget() {
  return document.querySelector('main') || document.getElementById('main-content')
}

function focusTarget(target) {
  if (!target || typeof target.focus !== 'function') return
  const hadTabIndex = target.hasAttribute('tabindex')
  if (!hadTabIndex) target.setAttribute('tabindex', '-1')
  try {
    target.focus({ preventScroll: true })
  } catch {
    try {
      target.focus()
    } catch {
      // фокус недоступен — не ломаем навигацию
    }
  }
  if (!hadTabIndex) {
    const cleanup = () => {
      target.removeAttribute('tabindex')
      target.removeEventListener('blur', cleanup)
    }
    target.addEventListener('blur', cleanup)
  }
}

function canonicalForPath(pathname) {
  if (typeof window === 'undefined' || !window.location?.origin) return undefined
  const origin = window.location.origin
  const clean = String(pathname || '/').split('?')[0].split('#')[0] || '/'
  if (clean === '/' || clean === '') return `${origin}/`
  const portfolioMatch = /^\/p\/([^/]+)\/?$/i.exec(clean)
  if (portfolioMatch) return `${origin}/p/${portfolioMatch[1]}`
  if (/^\/privacy\/?$/i.test(clean)) return `${origin}/#/privacy`
  if (/^\/terms\/?$/i.test(clean)) return `${origin}/#/terms`
  return null
}

function isUnfocusedElement(element) {
  return !element || element === document.body || element === document.documentElement
}

export default function RouteShell() {
  const location = useLocation()
  const navigationType = useNavigationType()
  const lastKeyRef = useRef(null)
  const [announcement, setAnnouncement] = useState({ text: '', seq: 0 })

  useEffect(() => {
    setRouteMeta({
      ...resolveRouteMeta(location.pathname),
      canonical: canonicalForPath(location.pathname),
    })

    const navigationKey = location.key || `${location.pathname}${location.search}`
    const previousKey = lastKeyRef.current
    lastKeyRef.current = navigationKey

    // Первый рендер (включая повторный вызов эффекта в StrictMode) не двигает скролл и фокус.
    if (previousKey === null || previousKey === navigationKey) return undefined

    const effective = resolveEffectiveMeta()
    const announceTimer = window.setTimeout(() => {
      setAnnouncement((previous) => ({ text: effective.title, seq: previous.seq + 1 }))
    }, 80)

    const historyState = window.history.state
    const jcFocus = location.state?.jcFocus ?? historyState?.jcFocus ?? historyState?.usr?.jcFocus
    // Назад/вперёд и переходы с явным jcFocus не должны сбрасывать позицию и отбирать фокус.
    if (navigationType === 'POP' || jcFocus) {
      return () => window.clearTimeout(announceTimer)
    }

    window.scrollTo(0, 0)

    let cancelled = false
    let observer = null
    let observeTimer = 0
    let frame = 0
    const canRaf = typeof window.requestAnimationFrame === 'function'
    const cancelFrame = () => {
      if (!frame) return
      if (canRaf && typeof window.cancelAnimationFrame === 'function') window.cancelAnimationFrame(frame)
      else window.clearTimeout(frame)
      frame = 0
    }

    const runFocus = () => {
      if (cancelled) return
      const main = findMainTarget()
      if (main) {
        // Не перехватываем фокус, если страница сама успела сфокусировать элемент внутри main.
        if (!main.contains(document.activeElement)) focusTarget(main)
        return
      }

      // Lazy-страница ещё не отрисована: временно фокусируем корень и ждём <main>.
      const root = document.getElementById('root')
      focusTarget(root)
      const scope = root || document.body
      if (!scope || typeof MutationObserver !== 'function') return

      observer = new MutationObserver(() => {
        const appeared = findMainTarget()
        if (!appeared) return
        if (observer) {
          observer.disconnect()
          observer = null
        }
        window.clearTimeout(observeTimer)
        if (cancelled || !appeared.isConnected) return
        const active = document.activeElement
        // Если пользователь уже успел сфокусироваться на интерактиве — не мешаем.
        if (isUnfocusedElement(active) || active === root) focusTarget(appeared)
      })
      observer.observe(scope, { childList: true, subtree: true })
      observeTimer = window.setTimeout(() => {
        if (observer) {
          observer.disconnect()
          observer = null
        }
      }, 2500)
    }

    if (canRaf) frame = window.requestAnimationFrame(runFocus)
    else frame = window.setTimeout(runFocus, 0)

    return () => {
      cancelled = true
      window.clearTimeout(announceTimer)
      window.clearTimeout(observeTimer)
      cancelFrame()
      if (observer) {
        observer.disconnect()
        observer = null
      }
    }
  }, [location.key, location.pathname, location.search, location.state, navigationType])

  return (
    <div className="sr-only" role="status" aria-live="polite" aria-atomic="true" data-route-announcer="">
      {announcement.text ? <span key={announcement.seq}>{announcement.text}</span> : null}
    </div>
  )
}
