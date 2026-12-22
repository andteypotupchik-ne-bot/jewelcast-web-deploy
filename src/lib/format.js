// Форматирование чисел, дат и длительностей в едином стиле ru-RU.

const LOCALE = 'ru-RU'
const numberFormatters = new Map()
const dateFormatters = new Map()

function getNumberFormatter(options) {
  const key = JSON.stringify(options || {})
  let formatter = numberFormatters.get(key)
  if (!formatter) {
    formatter = new Intl.NumberFormat(LOCALE, options)
    numberFormatters.set(key, formatter)
  }
  return formatter
}

function getDateFormatter(options) {
  const key = JSON.stringify(options || {})
  let formatter = dateFormatters.get(key)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(LOCALE, options)
    dateFormatters.set(key, formatter)
  }
  return formatter
}

function toDate(value) {
  if (value === null || value === undefined || value === '') return null
  const date = value instanceof Date ? value : new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

// Склонение существительных: plural(2, ['модель', 'модели', 'моделей']) → 'модели'.
// forms — массив из трёх форм [1, 2-4, 5+] или объект { one, few, many }.
export function plural(count, forms) {
  let one = ''
  let few = ''
  let many = ''
  if (Array.isArray(forms)) {
    const [first = '', second = first, third = second] = forms
    one = first
    few = second
    many = third
  } else if (forms && typeof forms === 'object') {
    one = forms.one ?? ''
    few = forms.few ?? one
    many = forms.many ?? few
  }
  const abs = Math.abs(Number(count) || 0)
  const mod10 = abs % 10
  const mod100 = abs % 100
  if (mod10 === 1 && mod100 !== 11) return one
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few
  return many
}

export function pluralize(count, forms) {
  return `${formatNumber(count)} ${plural(count, forms)}`
}

// 12345 → «12 345» (неразрывные пробелы Intl).
export function formatNumber(value, options = {}) {
  if (value === null || value === undefined || value === '') return '—'
  const num = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(num)) return '—'
  return getNumberFormatter(options).format(num)
}

// 22.12.2026 (или с переданными опциями Intl.DateTimeFormat).
export function formatDate(value, options = {}) {
  const date = toDate(value)
  if (!date) return ''
  try {
    return getDateFormatter({ day: '2-digit', month: '2-digit', year: 'numeric', ...options }).format(date)
  } catch {
    return date.toLocaleDateString(LOCALE)
  }
}

// 22.12.26, 14:05 — согласовано с formatDate из src/api.js.
export function formatDateTime(value, options = {}) {
  const date = toDate(value)
  if (!date) return ''
  try {
    return getDateFormatter({
      day: '2-digit',
      month: '2-digit',
      year: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      ...options,
    }).format(date)
  } catch {
    return date.toLocaleString(LOCALE)
  }
}

// 14:05
export function formatTime(value, options = {}) {
  const date = toDate(value)
  if (!date) return ''
  try {
    return getDateFormatter({ hour: '2-digit', minute: '2-digit', ...options }).format(date)
  } catch {
    return date.toLocaleTimeString(LOCALE)
  }
}

// Длительность в человекочитаемом виде:
// 850 → «850 мс», 1500 → «1,5 с», 65000 → «1 мин 5 с», 90000000 → «1 д 1 ч».
export function formatDuration(ms, { maxParts = 2 } = {}) {
  if (ms === null || ms === undefined || ms === '') return ''
  const total = Number(ms)
  if (!Number.isFinite(total) || total < 0) return ''
  if (total < 1000) return `${formatNumber(Math.round(total))} мс`

  const totalSeconds = total / 1000
  if (totalSeconds < 60) {
    const rounded = totalSeconds < 10 ? Math.round(totalSeconds * 10) / 10 : Math.round(totalSeconds)
    if (rounded < 60) return `${formatNumber(rounded, { maximumFractionDigits: 1 })} с`
  }

  const limit = Math.max(1, Math.floor(Number(maxParts) || 2))
  const seconds = Math.round(totalSeconds)
  const days = Math.floor(seconds / 86400)
  const hours = Math.floor((seconds % 86400) / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  const secs = seconds % 60

  const parts = []
  if (days) parts.push(`${formatNumber(days)} д`)
  if (hours) parts.push(`${formatNumber(hours)} ч`)
  if (minutes) parts.push(`${formatNumber(minutes)} мин`)
  if (secs && parts.length < limit) parts.push(`${formatNumber(secs)} с`)
  if (parts.length === 0) return '0 с'
  return parts.slice(0, limit).join(' ')
}
