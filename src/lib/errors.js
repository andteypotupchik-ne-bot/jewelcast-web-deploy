// Единая обработка ошибок для UI: понятные сообщения, безопасные детали и
// локальный журнал последних ошибок (без отправки на несуществующий эндпоинт).

const DEFAULT_ERROR_MESSAGE = 'Что-то пошло не так. Попробуйте ещё раз.'
const HAS_CYRILLIC = /[А-Яа-яЁё]/
const MAX_RECENT_ERRORS = 12

const recentErrors = []
let globalReportingInstalled = false

function read(error, key) {
  try {
    return error?.[key]
  } catch {
    return undefined
  }
}

function truncate(text, max) {
  const value = String(text ?? '')
  if (value.length <= max) return value
  return `${value.slice(0, Math.max(0, max - 1))}…`
}

// Убирает из текста токены share-ссылок, query-секреты и Bearer-заголовки.
export function scrubSensitiveText(input) {
  let text = String(input ?? '')
  text = text.replace(/\/(v|p|model)\/[A-Za-z0-9._~%-]+/gi, '/$1/[скрыто]')
  text = text.replace(
    /([?&](?:token|password|pass|key|code|secret|auth|access_token|reset_token|challenge|invite)=)[^&\s#"'`]+/gi,
    '$1[скрыто]',
  )
  text = text.replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1[скрыто]')
  return text
}

function statusMessage(status) {
  switch (status) {
    case 400:
      return 'Некорректный запрос. Проверьте введённые данные.'
    case 401:
      return 'Требуется войти в аккаунт.'
    case 403:
      return 'Недостаточно прав для этого действия.'
    case 404:
      return 'Запрошенные данные не найдены.'
    case 408:
      return 'Превышено время ожидания. Попробуйте ещё раз.'
    case 409:
      return 'Действие конфликтует с текущим состоянием. Обновите страницу и попробуйте снова.'
    case 413:
      return 'Файл слишком большой.'
    case 429:
      return 'Слишком много запросов. Попробуйте немного позже.'
    default:
      return ''
  }
}

// Возвращает понятное пользователю сообщение (на русском, без токенов).
export function describeError(error, fallback = DEFAULT_ERROR_MESSAGE) {
  const safeFallback = typeof fallback === 'string' && fallback.trim() ? fallback.trim() : DEFAULT_ERROR_MESSAGE
  if (error === null || error === undefined) return safeFallback
  if (typeof error === 'string') return scrubSensitiveText(truncate(error.trim() || safeFallback, 300))
  if (typeof error !== 'object') return safeFallback
  if (read(error, 'name') === 'AbortError') return safeFallback

  const data = read(error, 'data')
  const dataObject = data && typeof data === 'object' ? data : null
  const status = Number(read(error, 'status') || (dataObject && read(dataObject, 'status')) || 0)

  const rawMessages = [dataObject && read(dataObject, 'message'), read(error, 'message'), read(error, 'error')]
    .filter((value) => typeof value === 'string' && value.trim())
    .map((value) => value.trim())
  const localized = rawMessages.find((value) => HAS_CYRILLIC.test(value))
  if (localized) return scrubSensitiveText(truncate(localized, 300))

  if (isChunkLoadError(error)) {
    return CHUNK_LOAD_MESSAGE
  }

  if (status === 0) {
    // «Нет соединения» — только для настоящих сетевых сбоев fetch; ошибки рендера
    // и загрузки модулей без HTTP-статуса не должны маскироваться под проблему сети.
    if (rawMessages.some((value) => NETWORK_ERROR_RE.test(value))) {
      return 'Нет соединения. Проверьте подключение к интернету и попробуйте ещё раз.'
    }
    return safeFallback
  }
  if (status >= 500 && status < 600) {
    return 'Сервер временно недоступен. Попробуйте ещё раз через минуту.'
  }
  return statusMessage(status) || safeFallback
}

export const CHUNK_LOAD_MESSAGE = 'Вышла новая версия сайта, и часть файлов не загрузилась. Обновите страницу.'

const NETWORK_ERROR_RE = /failed to fetch|networkerror|network request failed|load failed|network error|err_internet|err_network|err_connection|fetch failed/i

// Короткий идентификатор для обращения в поддержку: requestId сервера или HTTP-статус.
export function errorReference(error) {
  if (!error || typeof error !== 'object') return null
  const data = read(error, 'data')
  const dataObject = data && typeof data === 'object' ? data : null
  const candidates = [
    dataObject && read(dataObject, 'requestId'),
    read(error, 'requestId'),
    dataObject && read(dataObject, 'request_id'),
  ]
  for (const value of candidates) {
    if (typeof value === 'string' && /^[A-Za-z0-9._-]{4,80}$/.test(value)) return value
  }
  const status = Number(read(error, 'status') || 0)
  if (status >= 400 && status < 600) return `HTTP ${status}`
  return null
}

export function createErrorReference() {
  const time = Date.now().toString(36).toUpperCase()
  const random = Math.random().toString(36).slice(2, 6).toUpperCase().padEnd(4, '0')
  return `JC-${time}-${random}`
}

export function isChunkLoadError(error) {
  if (!error || typeof error !== 'object') return false
  if (read(error, 'name') === 'ChunkLoadError') return true
  const message = String(read(error, 'message') || '')
  return /dynamically imported module|Importing a module script failed|error loading dynamically imported module|Loading chunk \d+ failed/i.test(message)
}

// Текст для кнопки «Скопировать детали»: уже очищен от токенов и обрезан по длине.
export function buildErrorDetails(error, context = {}) {
  try {
    const lines = []
    const reference = context.reference || errorReference(error)
    if (reference) lines.push(`Код: ${reference}`)
    const name = read(error, 'name')
    if (name) lines.push(`Тип: ${truncate(scrubSensitiveText(name), 80)}`)
    const status = Number(read(error, 'status') || 0)
    if (status) lines.push(`Статус: ${status}`)
    const serverReference = errorReference(error)
    if (serverReference && serverReference !== reference) lines.push(`Код сервера: ${serverReference}`)
    const rawMessage = read(error, 'message') ?? (typeof error === 'string' ? error : '')
    if (rawMessage) lines.push(`Сообщение: ${truncate(scrubSensitiveText(rawMessage), 800)}`)
    const stack = read(error, 'stack')
    if (stack) lines.push(`Стек:\n${truncate(scrubSensitiveText(stack), 3500)}`)
    if (context.componentStack) {
      lines.push(`Компоненты:\n${truncate(scrubSensitiveText(context.componentStack), 2500)}`)
    }
    if (typeof window !== 'undefined' && window.location) {
      lines.push(`Страница: ${truncate(scrubSensitiveText(window.location.href), 300)}`)
    }
    if (typeof navigator !== 'undefined' && navigator.userAgent) {
      lines.push(`Браузер: ${truncate(scrubSensitiveText(navigator.userAgent), 240)}`)
    }
    lines.push(`Время: ${new Date().toISOString()}`)
    return lines.filter(Boolean).join('\n')
  } catch {
    return `Код: ${context.reference || 'неизвестно'}`
  }
}

// Локальный «репорт»: консоль + кольцевой буфер в памяти. Серверный эндпоинт
// для клиентских ошибок не предусмотрен, поэтому сеть не трогаем.
export function reportClientError(error, context = {}) {
  let entry
  try {
    const reference = context.reference || errorReference(error) || null
    const source = typeof context.source === 'string' ? context.source : 'client'
    entry = {
      at: new Date().toISOString(),
      reference,
      source,
      name: truncate(scrubSensitiveText(read(error, 'name') || (typeof error === 'string' ? 'Error' : typeof error)), 80),
      message: describeError(error, 'Неизвестная ошибка'),
      status: Number(read(error, 'status') || 0) || null,
      details: buildErrorDetails(error, { ...context, reference }),
    }
  } catch {
    entry = {
      at: new Date().toISOString(),
      reference: null,
      source: 'client',
      name: 'Error',
      message: 'Неизвестная ошибка',
      status: null,
      details: '',
    }
  }
  recentErrors.push(entry)
  if (recentErrors.length > MAX_RECENT_ERRORS) recentErrors.shift()
  try {
    const suffix = entry.reference ? ` (${entry.reference})` : ''
    console.error(`[JewelCast] ${entry.source}${suffix}: ${entry.message}`, error, context.componentStack || '')
  } catch {
    // консоль может быть недоступна — журнал в памяти уже сохранён
  }
  return entry
}

export function getRecentErrors() {
  return recentErrors.slice()
}

// Глобальные перехватчики необработанных ошибок и промисов (без сетевых запросов).
export function installGlobalErrorReporting() {
  if (typeof window === 'undefined' || globalReportingInstalled) return () => {}
  globalReportingInstalled = true
  const seen = new Map()

  const report = (error, source) => {
    if (!error) return
    if (read(error, 'name') === 'AbortError') return
    const fingerprint = `${source}:${describeError(error, 'Неизвестная ошибка')}`
    const now = Date.now()
    if (now - (seen.get(fingerprint) || 0) < 5000) return
    seen.set(fingerprint, now)
    if (seen.size > 40) {
      for (const [key, at] of seen) {
        if (now - at > 30000) seen.delete(key)
      }
    }
    reportClientError(error, { source })
  }

  const onRejection = (event) => report(event?.reason, 'unhandledrejection')
  const onError = (event) => {
    // Ошибки загрузки ресурсов (img/script) приходят без event.error — их не логируем.
    if (!event?.error) return
    report(event.error, 'window.error')
  }

  window.addEventListener('unhandledrejection', onRejection)
  window.addEventListener('error', onError)
  return () => {
    window.removeEventListener('unhandledrejection', onRejection)
    window.removeEventListener('error', onError)
    globalReportingInstalled = false
  }
}

export async function copyToClipboard(text) {
  const value = String(text ?? '')
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value)
      return true
    }
  } catch {
    // нет разрешения или небезопасный контекст — пробуем legacy-способ ниже
  }
  if (typeof document === 'undefined') return false
  try {
    const textarea = document.createElement('textarea')
    textarea.value = value
    textarea.setAttribute('readonly', '')
    textarea.style.position = 'fixed'
    textarea.style.top = '-1000px'
    textarea.style.opacity = '0'
    document.body.appendChild(textarea)
    textarea.select()
    textarea.setSelectionRange(0, value.length)
    const ok = document.execCommand('copy')
    textarea.remove()
    return ok
  } catch {
    return false
  }
}
