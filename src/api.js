const VISITOR_KEY = 'jewelcast_visitor_id'
const VISITOR_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{7,99}$/
const RESERVED_VISITOR_IDS = new Set(['__proto__', 'prototype', 'constructor'])
const REQUEST_TIMEOUT_MS = 30_000
const NETWORK_ERROR_MESSAGE = 'Нет связи с сервером. Проверьте подключение и повторите.'
const TIMEOUT_ERROR_MESSAGE = 'Сервер не отвечает. Попробуйте ещё раз.'
let memoryVisitorId = ''
let linkPassword = ''

function isValidVisitorId(value) {
  return typeof value === 'string' && VISITOR_ID_PATTERN.test(value) && !RESERVED_VISITOR_IDS.has(value)
}

function encodePathSegment(value) {
  return encodeURIComponent(String(value ?? ''))
}

export function setLinkPassword(value) {
  linkPassword = value ? String(value) : ''
}

function randomId() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID()
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    const bytes = new Uint8Array(16)
    crypto.getRandomValues(bytes)
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
  }
  return `guest-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`
}

export function getVisitorId() {
  let stored = null
  try {
    stored = localStorage.getItem(VISITOR_KEY)
  } catch {
    // localStorage недоступен (приватный режим/запрет) — работаем с id в памяти вкладки
  }
  if (isValidVisitorId(stored)) {
    memoryVisitorId = stored
    return stored
  }
  if (isValidVisitorId(memoryVisitorId)) return memoryVisitorId
  let id = randomId()
  if (!isValidVisitorId(id)) {
    id = `visitor-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`
  }
  memoryVisitorId = id
  try {
    localStorage.setItem(VISITOR_KEY, id)
  } catch {
    // localStorage недоступен (приватный режим/запрет) — работаем с id в памяти вкладки
  }
  return id
}

export class ApiError extends Error {
  constructor(message, status, data) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.data = data
  }
}

function isPublicOrAuthEndpoint(path) {
  const pathname = String(path).split('?')[0]
  return (
    pathname === '/api/auth' ||
    pathname.startsWith('/api/auth/') ||
    pathname === '/api/public' ||
    pathname.startsWith('/api/public/') ||
    pathname === '/api/config' ||
    pathname === '/api/health'
  )
}

function notifyUnauthorized() {
  try {
    if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return
    const EventCtor = typeof CustomEvent === 'function' ? CustomEvent : window.CustomEvent
    if (typeof EventCtor !== 'function') return
    window.dispatchEvent(new EventCtor('jc:unauthorized'))
  } catch {
    // событие не должно ломать обработку ошибки API
  }
}

async function request(path, options = {}) {
  const { method = 'GET', body, headers = {}, raw = false, signal } = options
  const finalHeaders = { ...headers }
  if (body !== undefined && !(body instanceof FormData)) {
    finalHeaders['Content-Type'] = 'application/json'
  }
  const requestBody = body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body)
  const controller = new AbortController()
  let timedOut = false
  const timeoutId = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, REQUEST_TIMEOUT_MS)
  const handleExternalAbort = () => controller.abort()
  if (signal) {
    if (signal.aborted) controller.abort()
    else signal.addEventListener('abort', handleExternalAbort, { once: true })
  }
  try {
    let response
    try {
      response = await fetch(path, {
        method,
        credentials: 'include',
        headers: finalHeaders,
        body: requestBody,
        signal: controller.signal,
      })
    } catch (error) {
      if (timedOut) throw new ApiError(TIMEOUT_ERROR_MESSAGE, 0)
      if (signal?.aborted) throw error
      throw new ApiError(NETWORK_ERROR_MESSAGE, 0)
    }
    if (raw) {
      if (!response.ok) {
        let data = null
        try {
          data = await response.json()
        } catch (parseError) {
          if (timedOut) throw new ApiError(TIMEOUT_ERROR_MESSAGE, 0)
          if (signal?.aborted) throw parseError
          data = null
        }
        const apiError = new ApiError(data?.message || 'Ошибка запроса', response.status, data)
        if (response.status === 401 && !isPublicOrAuthEndpoint(path)) notifyUnauthorized()
        throw apiError
      }
      return response
    }
    let data = null
    try {
      data = await response.json()
    } catch (parseError) {
      if (timedOut) throw new ApiError(TIMEOUT_ERROR_MESSAGE, 0)
      if (signal?.aborted) throw parseError
      if (response.ok) throw new ApiError(NETWORK_ERROR_MESSAGE, 0)
      data = null
    }
    if (!response.ok) {
      const apiError = new ApiError(data?.message || 'Что-то пошло не так', response.status, data)
      if (response.status === 401 && !isPublicOrAuthEndpoint(path)) notifyUnauthorized()
      throw apiError
    }
    return data
  } catch (error) {
    if (error instanceof ApiError) throw error
    if (timedOut) throw new ApiError(TIMEOUT_ERROR_MESSAGE, 0)
    if (signal?.aborted) throw error
    throw new ApiError(NETWORK_ERROR_MESSAGE, 0)
  } finally {
    clearTimeout(timeoutId)
    if (signal) signal.removeEventListener('abort', handleExternalAbort)
  }
}

function getReferrerOrigin() {
  if (typeof document === 'undefined' || !document.referrer) return ''
  try {
    return new URL(document.referrer).origin
  } catch {
    return ''
  }
}

export function getVisitorHeaders() {
  const headers = {
    'x-visitor-id': getVisitorId(),
    'x-referrer': getReferrerOrigin(),
  }
  if (linkPassword) headers['x-link-password'] = linkPassword
  return headers
}

function visitorHeaders() {
  return getVisitorHeaders()
}

function buildQueryString(params = {}) {
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(params || {})) {
    if (value !== '' && value !== undefined && value !== null && value !== false) query.set(key, String(value))
  }
  return query.toString()
}

export const api = {
  request: (path, options = {}) => request(path, options),
  getConfig: () => request('/api/config'),
  me: () => request('/api/me'),
  updateProfile: (payload) => request('/api/me', { method: 'PATCH', body: payload }),
  markTourSeen: () => request('/api/me/tour-seen', { method: 'POST' }),
  changePassword: (payload) => request('/api/me/password', { method: 'POST', body: payload }),
  getSessions: () => request('/api/me/sessions'),
  revokeSession: (sessionId) => request(`/api/me/sessions/${encodePathSegment(sessionId)}`, { method: 'DELETE' }),
  revokeOtherSessions: () => request('/api/me/sessions/revoke-others', { method: 'POST' }),
  getSecurity: (params = {}) => {
    const query = buildQueryString(params)
    return request(`/api/me/security${query ? `?${query}` : ''}`)
  },
  getTelegram: () => request('/api/me/telegram'),
  linkTelegram: () => request('/api/me/telegram/link', { method: 'POST' }),
  unlinkTelegram: () => request('/api/me/telegram/unlink', { method: 'POST' }),
  testTelegram: () => request('/api/me/telegram/test', { method: 'POST' }),
  getNotifyLog: (params = {}) => {
    const query = buildQueryString(typeof params === 'number' ? { limit: params } : params)
    return request(`/api/me/notify-log${query ? `?${query}` : ''}`)
  },
  testNotifications: () => request('/api/me/notifications/test', { method: 'POST' }),
  emailChangeSetup: (payload) => request('/api/me/email/change/setup', { method: 'POST', body: payload }),
  emailChangeConfirm: (payload) =>
    request('/api/me/email/change/confirm', {
      method: 'POST',
      body: typeof payload === 'string' ? { code: payload } : payload,
    }),
  register: (payload) => request('/api/auth/register', { method: 'POST', body: payload }),
  getCaptcha: () => request('/api/captcha'),
  resendRegistration: (payload) =>
    request('/api/auth/register/resend', {
      method: 'POST',
      body: typeof payload === 'string' ? { pendingToken: payload } : payload,
    }),
  verifyRegistration: (payload) => request('/api/auth/register/verify', { method: 'POST', body: payload }),
  login: (payload) => request('/api/auth/login', { method: 'POST', body: payload }),
  resendTwoFactor: (payload) =>
    request('/api/auth/2fa/resend', {
      method: 'POST',
      body: typeof payload === 'string' ? { challengeToken: payload } : payload,
    }),
  resend2fa: (payload) =>
    request('/api/auth/2fa/resend', {
      method: 'POST',
      body: typeof payload === 'string' ? { challengeToken: payload } : payload,
    }),
  verifyTwoFactor: (payload) => request('/api/auth/2fa', { method: 'POST', body: payload }),
  logout: () => request('/api/auth/logout', { method: 'POST' }),
  getTwoFactorStatus: () => request('/api/me/2fa'),
  setupTwoFactor: (password) => request('/api/me/2fa/setup', { method: 'POST', body: { password } }),
  enableTwoFactor: (code) => request('/api/me/2fa/enable', { method: 'POST', body: { code } }),
  setupEmailTwoFactor: (password) => request('/api/me/2fa/email/setup', { method: 'POST', body: { password } }),
  enableEmailTwoFactor: (code) => request('/api/me/2fa/email/enable', { method: 'POST', body: { code } }),
  setupEmailTwoFactorDisable: (password) =>
    request('/api/me/2fa/email/disable/setup', { method: 'POST', body: { password } }),
  disableTwoFactor: (payload) => request('/api/me/2fa/disable', { method: 'POST', body: payload }),
  regenerateTwoFactorCodes: (payload) =>
    request('/api/me/2fa/recovery-codes/regenerate', { method: 'POST', body: payload }),
  regenerate2faCodes: (payload) =>
    request('/api/me/2fa/recovery-codes/regenerate', { method: 'POST', body: payload }),
  forgotPassword: (email, captcha = {}) => request('/api/auth/forgot-password', { method: 'POST', body: { email, ...captcha } }),
  resetPassword: (payload) => request('/api/auth/reset-password', { method: 'POST', body: payload }),
  verifyEmail: (token) => request('/api/auth/verify-email', { method: 'POST', body: { token } }),
  resendVerification: () => request('/api/me/verify-email/resend', { method: 'POST' }),
  exportData: () => request('/api/me/export', { raw: true }),
  deleteAccount: (password) => request('/api/me', { method: 'DELETE', body: { password } }),

  listModels: () => request('/api/models'),
  getModel: (id) => request(`/api/models/${encodePathSegment(id)}`),
  modelAnalytics: (id, params = {}) => {
    const query = buildQueryString(params)
    return request(`/api/models/${encodePathSegment(id)}/analytics${query ? `?${query}` : ''}`)
  },
  myAnalytics: (params = {}) => {
    const query = buildQueryString(params)
    return request(`/api/me/analytics${query ? `?${query}` : ''}`)
  },
  uploadModel: (payload) => request('/api/models', { method: 'POST', body: payload }),
  presignUpload: (payload) => request('/api/uploads/presign', { method: 'POST', body: payload }),
  presignModelVersion: (id, payload) =>
    request(`/api/models/${encodePathSegment(id)}/versions/presign`, { method: 'POST', body: payload }),
  uploadModelVersion: (id, payload) =>
    request(`/api/models/${encodePathSegment(id)}/versions`, { method: 'POST', body: payload }),
  deleteModelVersion: (id, versionId) =>
    request(`/api/models/${encodePathSegment(id)}/versions/${encodePathSegment(versionId)}`, { method: 'DELETE' }),
  presignStones: (id, payload) => request(`/api/models/${encodePathSegment(id)}/stones/presign`, { method: 'POST', body: payload }),
  uploadStones: (id, payload) => request(`/api/models/${encodePathSegment(id)}/stones`, { method: 'POST', body: payload }),
  deleteStones: (id) => request(`/api/models/${encodePathSegment(id)}/stones`, { method: 'DELETE' }),
  renameModel: (id, name) => request(`/api/models/${encodePathSegment(id)}`, { method: 'PATCH', body: { name } }),
  updateModel: (id, patch) => request(`/api/models/${encodePathSegment(id)}`, { method: 'PATCH', body: patch }),
  deleteModel: (id) => request(`/api/models/${encodePathSegment(id)}`, { method: 'DELETE' }),
  shareModel: (id) => request(`/api/models/${encodePathSegment(id)}/share`, { method: 'POST' }),
  updateShare: (id, payload) => request(`/api/models/${encodePathSegment(id)}/share`, { method: 'PATCH', body: payload }),
  revokeShare: (id) => request(`/api/models/${encodePathSegment(id)}/share/revoke`, { method: 'POST' }),
  addDesignerComment: (id, payload) => request(`/api/models/${encodePathSegment(id)}/comments`, { method: 'POST', body: payload }),
  resolveComment: (id, commentId, resolved) =>
    request(`/api/models/${encodePathSegment(id)}/comments/${encodePathSegment(commentId)}`, { method: 'PATCH', body: { resolved } }),
  updateComment: (id, commentId, patch) =>
    request(`/api/models/${encodePathSegment(id)}/comments/${encodePathSegment(commentId)}`, { method: 'PATCH', body: patch }),
  deleteComment: (id, commentId) =>
    request(`/api/models/${encodePathSegment(id)}/comments/${encodePathSegment(commentId)}`, { method: 'DELETE' }),

  getPortfolio: (userId) => request(`/api/portfolio/${encodePathSegment(userId)}`),
  uploadPortfolioWork: (payload) => request('/api/me/portfolio/works', { method: 'POST', body: payload }),
  uploadPortfolioWorks: (payload) => request('/api/me/portfolio/works/batch', { method: 'POST', body: payload }),
  updatePortfolioWork: (workId, payload) =>
    request(`/api/me/portfolio/works/${encodePathSegment(workId)}`, { method: 'PATCH', body: payload }),
  deletePortfolioWork: (workId) =>
    request(`/api/me/portfolio/works/${encodePathSegment(workId)}`, { method: 'DELETE' }),

  adminOverview: () => request('/api/admin/overview'),
  adminAnalytics: (days) => request(`/api/admin/analytics?days=${encodeURIComponent(days)}`),
  adminDiagnostics: () => request('/api/admin/diagnostics'),
  adminTestEmail: () => request('/api/admin/diagnostics/test-email', { method: 'POST' }),
  adminMaintenancePurge: () => request('/api/admin/maintenance/purge', { method: 'POST' }),
  adminUsers: (params = {}) => {
    const query = buildQueryString(params)
    return request(`/api/admin/users${query ? `?${query}` : ''}`)
  },
  adminBulkUsers: (payload) => request('/api/admin/users/bulk', { method: 'POST', body: payload }),
  adminModels: (params = {}) => {
    const query = buildQueryString(params)
    return request(`/api/admin/models${query ? `?${query}` : ''}`)
  },
  adminAudit: (params = {}) => {
    const query = buildQueryString(params)
    return request(`/api/admin/audit${query ? `?${query}` : ''}`)
  },
  adminAuditExport: (params = {}) => {
    const query = buildQueryString(params)
    return request(`/api/admin/audit/export${query ? `?${query}` : ''}`, { raw: true })
  },
  adminBlockUser: (userId, payload) => request(`/api/admin/users/${encodePathSegment(userId)}/block`, { method: 'POST', body: payload }),
  adminRevokeSessions: (userId) => request(`/api/admin/users/${encodePathSegment(userId)}/revoke-sessions`, { method: 'POST' }),
  adminRevokeModelLink: (modelId) => request(`/api/admin/models/${encodePathSegment(modelId)}/revoke-link`, { method: 'POST' }),
  adminDeleteModel: (modelId) => request(`/api/admin/models/${encodePathSegment(modelId)}`, { method: 'DELETE' }),
  adminAdmins: () => request('/api/admin/admins'),
  adminPreviewModel: (modelId) => request(`/api/admin/models/${encodePathSegment(modelId)}/preview`, { method: 'POST' }),
  adminAddAdmin: (email) => request('/api/admin/admins', { method: 'POST', body: { email } }),
  adminRemoveAdmin: (userId) => request(`/api/admin/admins/${encodePathSegment(userId)}`, { method: 'DELETE' }),

  publicMeta: (token, options = {}) => {
    const query = buildQueryString({ version: options?.version })
    return request(`/api/public/${encodePathSegment(token)}${query ? `?${query}` : ''}`, { headers: visitorHeaders() })
  },
  publicComment: (token, payload) =>
    request(`/api/public/${encodePathSegment(token)}/comments`, {
      method: 'POST',
      headers: visitorHeaders(),
      body: { ...payload, visitorId: getVisitorId() },
    }),
  publicDeleteComment: (token, commentId) =>
    request(`/api/public/${encodePathSegment(token)}/comments/${encodePathSegment(commentId)}`, {
      method: 'DELETE',
      headers: visitorHeaders(),
      body: { visitorId: getVisitorId() },
    }),
  publicDelete: (token) =>
    request(`/api/public/${encodePathSegment(token)}/delete`, {
      method: 'POST',
      headers: visitorHeaders(),
      body: { visitorId: getVisitorId() },
    }),
  publicEvent: (token, payload) =>
    request(`/api/public/${encodePathSegment(token)}/events`, {
      method: 'POST',
      headers: visitorHeaders(),
      body: { ...payload, visitorId: getVisitorId() },
    }),
}

export function formatBytes(bytes) {
  if (!bytes) return '0 Б'
  const units = ['Б', 'КБ', 'МБ', 'ГБ']
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1)
  const value = bytes / 1024 ** i
  const maximumFractionDigits = value >= 10 || i === 0 ? 0 : 1
  return `${value.toLocaleString('ru-RU', { maximumFractionDigits })} ${units[i]}`
}

export function formatDate(value) {
  if (!value) return ''
  return new Date(value).toLocaleString('ru-RU', {
    day: '2-digit',
    month: '2-digit',
    year: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}
