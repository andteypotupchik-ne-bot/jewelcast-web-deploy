/* JewelCast service worker: офлайн-оболочка приложения и кеш статики.
 * Никогда не кеширует /api/*, не-GET запросы, запросы с Authorization и Range,
 * а также кросс-доменные запросы. Хешированные ассеты Vite (/assets/*) —
 * cache-first; навигации — network-first с откатом на кешированный index.html.
 */

const SW_VERSION = 'v1'
const CACHE_PREFIX = 'jewelcast-'
const STATIC_CACHE = `${CACHE_PREFIX}static-${SW_VERSION}`
const RUNTIME_CACHE = `${CACHE_PREFIX}runtime-${SW_VERSION}`
const RUNTIME_CACHE_LIMIT = 80

const CORE_ASSETS = [
  '/',
  '/index.html',
  '/manifest.webmanifest',
  '/favicon.png',
  '/apple-touch-icon.png',
  '/icon-192.png',
  '/icon-512.png',
  '/logo-mark.png',
  '/logo-mark.webp',
  '/fonts/inter-cyrillic.woff2',
  '/fonts/inter-latin.woff2',
]

const IMAGE_DESTINATIONS = new Set(['image', 'font', 'style', 'script', 'manifest'])

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(STATIC_CACHE)
      // Каждый ассет кладём отдельно: сбой одного не должен ломать установку SW.
      await Promise.allSettled(
        CORE_ASSETS.map(async (url) => {
          try {
            const response = await fetch(new Request(url, { cache: 'reload' }))
            if (response && response.ok) await cache.put(url, response)
          } catch {
            // офлайн-установка — не критично, догрузим при следующем визите
          }
        }),
      )
      // Не вызываем skipWaiting() сами: ждём кнопку «Обновить» от пользователя.
    })(),
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      try {
        const keys = await caches.keys()
        await Promise.all(
          keys
            .filter((key) => key.startsWith(CACHE_PREFIX) && key !== STATIC_CACHE && key !== RUNTIME_CACHE)
            .map((key) => caches.delete(key)),
        )
      } catch {
        // не удалось почистить старые кеши — работаем дальше
      }
      try {
        await self.clients.claim()
      } catch {
        // ignore
      }
    })(),
  )
})

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting()
  }
})

function isCacheableStatic(pathname, request) {
  if (pathname.startsWith('/assets/')) return true
  if (pathname.startsWith('/fonts/')) return true
  if (!IMAGE_DESTINATIONS.has(request.destination)) return false
  return (
    pathname === '/manifest.webmanifest' ||
    /\.(?:png|webp|svg|ico|woff2?)$/i.test(pathname)
  )
}

async function handleNavigate(request, url) {
  const cache = await caches.open(STATIC_CACHE)
  try {
    // no-store: не берём index.html из HTTP-кеша браузера, иначе после выкладки
    // можно получить старую оболочку со ссылками на удалённые чанки.
    const response = await fetch(request, { cache: 'no-store' })
    const isShellPath = url.pathname === '/' || url.pathname === '/index.html'
    // Обновляем офлайн-копию оболочки только для корневого документа приложения.
    if (isShellPath && response && response.ok && response.type === 'basic') {
      try {
        await cache.put('/index.html', response.clone())
      } catch {
        // квота или запрет записи — отдаём сетевой ответ
      }
    }
    return response
  } catch {
    const cached = (await cache.match('/index.html')) || (await cache.match('/'))
    if (cached) return cached
    return new Response('Нет соединения. Проверьте интернет и обновите страницу.', {
      status: 503,
      statusText: 'Offline',
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    })
  }
}

async function putWithLimit(cache, request, response) {
  try {
    await cache.put(request, response)
    const keys = await cache.keys()
    if (keys.length > RUNTIME_CACHE_LIMIT) {
      const excess = keys.slice(0, keys.length - RUNTIME_CACHE_LIMIT)
      await Promise.all(excess.map((key) => cache.delete(key)))
    }
  } catch {
    // превышена квота или запрос нельзя закешировать
  }
}

async function handleStatic(request) {
  const runtime = await caches.open(RUNTIME_CACHE)
  const staticCache = await caches.open(STATIC_CACHE)
  try {
    const cached = (await runtime.match(request)) || (await staticCache.match(request))
    if (cached) return cached
    const response = await fetch(request)
    if (response && response.ok && response.type === 'basic') {
      await putWithLimit(runtime, request, response.clone())
    }
    return response
  } catch (error) {
    const fallback = (await staticCache.match(request)) || (await runtime.match(request))
    if (fallback) return fallback
    throw error
  }
}

self.addEventListener('fetch', (event) => {
  const { request } = event
  if (request.method !== 'GET') return

  let url
  try {
    url = new URL(request.url)
  } catch {
    return
  }
  if (url.origin !== self.location.origin) return
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return
  if (url.pathname === '/sw.js' || url.pathname === '/api' || url.pathname.startsWith('/api/')) return
  if (request.headers.has('authorization')) return
  if (request.headers.has('range')) return
  // Запросы только из кеша (например, DevTools) не должны попадать в сеть.
  if (request.cache === 'only-if-cached' && request.mode !== 'same-origin') return

  if (request.mode === 'navigate') {
    event.respondWith(handleNavigate(request, url))
    return
  }

  if (isCacheableStatic(url.pathname, request)) {
    event.respondWith(handleStatic(request))
  }
})
