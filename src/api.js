const VISITOR_KEY = 'jewelcast_visitor_id'
const VISITOR_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{7,99}$/
const RESERVED_VISITOR_IDS = new Set(['__proto__', 'prototype', 'constructor'])
let memoryVisitorId = ''
let linkPassword = ''

function isValidVisitorId(value) {
  return typeof value === 'string' && VISITOR_ID_PATTERN.test(value) && !RESERVED_VISITOR_IDS.has(value)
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
  try {
    const stored = localStorage.getItem(VISITOR_KEY)
    if (isValidVisitorId(stored)) return stored
  } catch {
    if (isValidVisitorId(memoryVisitorId)) return memoryVisitorId
  }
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

async function request(path, options = {}) {
  const { method = 'GET', body, headers = {}, raw = false } = options
  const finalHeaders = { ...headers }
  if (body !== undefined && !(body instanceof FormData)) {
    finalHeaders['Content-Type'] = 'application/json'
  }
  const response = await fetch(path, {
    method,
    credentials: 'include',
    headers: finalHeaders,
    body: body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body),
  })
  if (raw) {
    if (!response.ok) throw new ApiError('Ошибка запроса', response.status)
    return response
  }
  let data = null
  try {
    data = await response.json()
  } catch {
    data = null
  }
  if (!response.ok) {
    throw new ApiError(data?.message || 'Что-то пошло не так', response.status, data)
  }
  return data
}

export function getVisitorHeaders() {
  const headers = {
    'x-visitor-id': getVisitorId(),
    'x-referrer': typeof document !== 'undefined' ? String(document.referrer || '').slice(0, 300) : '',
  }
  if (linkPassword) headers['x-link-password'] = linkPassword
  return headers
}

function visitorHeaders() {
  return getVisitorHeaders()
}

export const api = {
  getConfig: () => request('/api/config'),
  me: () => request('/api/me'),
  updateProfile: (payload) => request('/api/me', { method: 'PATCH', body: payload }),
  changePassword: (payload) => request('/api/me/password', { method: 'POST', body: payload }),
  getTelegram: () => request('/api/me/telegram'),
  linkTelegram: () => request('/api/me/telegram/link', { method: 'POST' }),
  unlinkTelegram: () => request('/api/me/telegram/unlink', { method: 'POST' }),
  testTelegram: () => request('/api/me/telegram/test', { method: 'POST' }),
  register: (payload) => request('/api/auth/register', { method: 'POST', body: payload }),
  verifyRegistration: (payload) => request('/api/auth/register/verify', { method: 'POST', body: payload }),
  login: (payload) => request('/api/auth/login', { method: 'POST', body: payload }),
  verifyTwoFactor: (payload) => request('/api/auth/2fa', { method: 'POST', body: payload }),
  logout: () => request('/api/auth/logout', { method: 'POST' }),
  getTwoFactorStatus: () => request('/api/me/2fa'),
  setupTwoFactor: (password) => request('/api/me/2fa/setup', { method: 'POST', body: { password } }),
  enableTwoFactor: (code) => request('/api/me/2fa/enable', { method: 'POST', body: { code } }),
  setupEmailTwoFactor: (password) => request('/api/me/2fa/email/setup', { method: 'POST', body: { password } }),
  enableEmailTwoFactor: (code) => request('/api/me/2fa/email/enable', { method: 'POST', body: { code } }),
  disableTwoFactor: (payload) => request('/api/me/2fa/disable', { method: 'POST', body: payload }),
  forgotPassword: (email) => request('/api/auth/forgot-password', { method: 'POST', body: { email } }),
  resetPassword: (payload) => request('/api/auth/reset-password', { method: 'POST', body: payload }),
  verifyEmail: (token) => request('/api/auth/verify-email', { method: 'POST', body: { token } }),
  resendVerification: () => request('/api/me/verify-email/resend', { method: 'POST' }),
  exportData: () => request('/api/me/export', { raw: true }),
  deleteAccount: (password) => request('/api/me', { method: 'DELETE', body: { password } }),

  listModels: () => request('/api/models'),
  getModel: (id) => request(`/api/models/${id}`),
  uploadModel: (payload) => request('/api/models', { method: 'POST', body: payload }),
  presignUpload: (payload) => request('/api/uploads/presign', { method: 'POST', body: payload }),
  presignStones: (id, payload) => request(`/api/models/${id}/stones/presign`, { method: 'POST', body: payload }),
  uploadStones: (id, payload) => request(`/api/models/${id}/stones`, { method: 'POST', body: payload }),
  deleteStones: (id) => request(`/api/models/${id}/stones`, { method: 'DELETE' }),
  renameModel: (id, name) => request(`/api/models/${id}`, { method: 'PATCH', body: { name } }),
  updateModel: (id, patch) => request(`/api/models/${id}`, { method: 'PATCH', body: patch }),
  deleteModel: (id) => request(`/api/models/${id}`, { method: 'DELETE' }),
  shareModel: (id) => request(`/api/models/${id}/share`, { method: 'POST' }),
  updateShare: (id, payload) => request(`/api/models/${id}/share`, { method: 'PATCH', body: payload }),
  revokeShare: (id) => request(`/api/models/${id}/share/revoke`, { method: 'POST' }),
  addDesignerComment: (id, payload) => request(`/api/models/${id}/comments`, { method: 'POST', body: payload }),
  resolveComment: (id, commentId, resolved) =>
    request(`/api/models/${id}/comments/${commentId}`, { method: 'PATCH', body: { resolved } }),
  updateComment: (id, commentId, patch) =>
    request(`/api/models/${id}/comments/${commentId}`, { method: 'PATCH', body: patch }),
  deleteComment: (id, commentId) =>
    request(`/api/models/${id}/comments/${commentId}`, { method: 'DELETE' }),

  getPortfolio: (userId) => request(`/api/portfolio/${userId}`),

  adminOverview: () => request('/api/admin/overview'),
  adminAnalytics: (days) => request(`/api/admin/analytics?days=${encodeURIComponent(days)}`),
  adminUsers: (params = {}) => {
    const query = new URLSearchParams()
    for (const [key, value] of Object.entries(params)) {
      if (value !== '' && value !== undefined && value !== null) query.set(key, String(value))
    }
    return request(`/api/admin/users?${query.toString()}`)
  },
  adminModels: (params = {}) => {
    const query = new URLSearchParams()
    for (const [key, value] of Object.entries(params)) {
      if (value !== '' && value !== undefined && value !== null && value !== false) query.set(key, String(value))
    }
    return request(`/api/admin/models?${query.toString()}`)
  },
  adminAudit: (params = {}) => {
    const query = new URLSearchParams()
    for (const [key, value] of Object.entries(params)) {
      if (value !== '' && value !== undefined && value !== null) query.set(key, String(value))
    }
    return request(`/api/admin/audit?${query.toString()}`)
  },
  adminBlockUser: (userId, payload) => request(`/api/admin/users/${encodeURIComponent(userId)}/block`, { method: 'POST', body: payload }),
  adminRevokeSessions: (userId) => request(`/api/admin/users/${encodeURIComponent(userId)}/revoke-sessions`, { method: 'POST' }),
  adminRevokeModelLink: (modelId) => request(`/api/admin/models/${encodeURIComponent(modelId)}/revoke-link`, { method: 'POST' }),
  adminDeleteModel: (modelId) => request(`/api/admin/models/${encodeURIComponent(modelId)}`, { method: 'DELETE' }),
  adminAdmins: () => request('/api/admin/admins'),
  adminPreviewModel: (modelId) => request(`/api/admin/models/${encodeURIComponent(modelId)}/preview`, { method: 'POST' }),
  adminAddAdmin: (email) => request('/api/admin/admins', { method: 'POST', body: { email } }),
  adminRemoveAdmin: (userId) => request(`/api/admin/admins/${encodeURIComponent(userId)}`, { method: 'DELETE' }),

  publicMeta: (token) => request(`/api/public/${token}`, { headers: visitorHeaders() }),
  publicComment: (token, payload) =>
    request(`/api/public/${token}/comments`, {
      method: 'POST',
      headers: visitorHeaders(),
      body: { ...payload, visitorId: getVisitorId() },
    }),
  publicDeleteComment: (token, commentId) =>
    request(`/api/public/${token}/comments/${commentId}`, {
      method: 'DELETE',
      headers: visitorHeaders(),
      body: { visitorId: getVisitorId() },
    }),
  publicDelete: (token) =>
    request(`/api/public/${token}/delete`, {
      method: 'POST',
      headers: visitorHeaders(),
      body: { visitorId: getVisitorId() },
    }),
  publicEvent: (token, payload) =>
    request(`/api/public/${token}/events`, {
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
  return `${value.toFixed(value >= 10 || i === 0 ? 0 : 1)} ${units[i]}`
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
