import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useAuth } from '../AuthContext'
import { api, formatBytes } from '../api'
import Logo from '../components/ui/Logo'
import ConfirmDialog from '../components/ui/ConfirmDialog'
import Modal from '../components/ui/Modal'
import { Spinner } from '../components/ui/Bits'
import { ShieldIcon, EyeIcon, LinkIcon, TrashIcon, SearchIcon, ChevronDownIcon, ClockIcon, DownloadIcon } from '../components/ui/icons'

const TABS = [
  { id: 'overview', label: 'Обзор' },
  { id: 'analytics', label: 'Аналитика' },
  { id: 'users', label: 'Пользователи' },
  { id: 'admins', label: 'Админы' },
  { id: 'models', label: 'Модели' },
  { id: 'audit', label: 'Журнал' },
]

const PERIODS = [
  { value: 7, label: '7 дней' },
  { value: 30, label: '30 дней' },
  { value: 90, label: '90 дней' },
]

const ACTION_LABELS = {
  'user.block': 'Блокировка пользователя',
  'user.unblock': 'Разблокировка пользователя',
  'user.revoke_sessions': 'Завершение сессий',
  'user.bulk_action': 'Массовое действие с пользователями',
  'model.revoke_link': 'Отзыв публичной ссылки',
  'model.delete': 'Удаление модели',
  'admin.add': 'Назначение администратора',
  'admin.remove': 'Снятие администратора',
  'admin.test_email': 'Тестовое письмо администратора',
  'admin.test_email_failed': 'Ошибка отправки тестового письма',
  'admin.audit_export': 'Экспорт журнала действий',
  'admin.maintenance_purge': 'Очистка просроченных данных',
  'model.preview': 'Предпросмотр модели администратором',
  'maintenance.purge': 'Очистка просроченных данных',
  'auth.login': 'Вход в аккаунт',
  'auth.login_2fa': 'Вход с подтверждением 2FA',
  'auth.login_failed': 'Неудачная попытка входа',
  'auth.register': 'Регистрация аккаунта',
  'auth.email_verified': 'Email подтверждён',
  'auth.password_reset': 'Сброс пароля по ссылке',
  'auth.password_change': 'Смена пароля',
  'auth.2fa_enabled': '2FA включена',
  'auth.2fa_disabled': '2FA отключена',
  'auth.recovery_code_used': 'Использован резервный код',
  'auth.recovery_regenerated': 'Резервные коды пересозданы',
  'auth.email_changed': 'Email изменён',
  'auth.sessions_revoked': 'Сессии завершены',
  'auth.logout': 'Выход из аккаунта',
  'auth.two_factor_failed': 'Неудачная попытка 2FA',
}

const TARGET_TYPE_LABELS = {
  user: 'Пользователь',
  model: 'Модель',
  session: 'Сессия',
  admin: 'Администратор',
  system: 'Система',
  account: 'Аккаунт',
}

const AUDIT_META_LABELS = {
  email: 'Email',
  blocked: 'Заблокирован',
  reason: 'Причина',
  revokedSessions: 'Завершено сессий',
  ownerId: 'ID владельца',
  deleted: 'Модель удалена',
  tokenExpiresAt: 'Срок действия токена',
  size: 'Размер файлов',
  emailChanged: 'Email изменён',
  twoFactorEnabled: '2FA включена',
  action: 'Действие',
  method: 'Способ',
  userId: 'ID пользователя',
  modelId: 'ID модели',
  sessions: 'Сессий',
  count: 'Количество',
  processed: 'Обработано',
  failed: 'Ошибок',
  tags: 'Теги',
}

const USER_FILTERS = [
  { key: 'all', label: 'Все' },
  { key: 'blocked', label: 'Заблокированные' },
  { key: 'unverified', label: 'Email не подтверждён' },
  { key: 'no_2fa', label: 'Без 2FA' },
  { key: 'admins', label: 'Админы' },
  { key: 'telegram', label: 'Telegram' },
  { key: 'demo', label: 'Демо' },
  { key: 'with_models', label: 'С моделями' },
  { key: 'eligible', label: 'Можно в админы' },
]

function formatClockTime(value) {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })
}

function formatShortRemaining(totalSeconds) {
  const safe = Math.max(0, Math.ceil(Number(totalSeconds) || 0))
  const minutes = Math.floor(safe / 60)
  const seconds = safe % 60
  return `${minutes}:${String(seconds).padStart(2, '0')}`
}

function statusRates(system) {
  const byStatus = system?.metrics?.byStatus
  if (!byStatus || typeof byStatus !== 'object') return null
  let total = 0
  let serverErrors = 0
  let clientErrors = 0
  for (const [rawKey, rawCount] of Object.entries(byStatus)) {
    const count = Number(rawCount) || 0
    if (!count) continue
    total += count
    const code = Number(rawKey)
    if (Number.isFinite(code)) {
      if (code >= 500) serverErrors += count
      else if (code >= 400) clientErrors += count
    } else if (String(rawKey).startsWith('5')) {
      serverErrors += count
    } else if (String(rawKey).startsWith('4')) {
      clientErrors += count
    }
  }
  if (!total) return { total: 0, serverErrors: 0, clientErrors: 0, errorRate: 0 }
  return { total, serverErrors, clientErrors, errorRate: (serverErrors / total) * 100 }
}

function streamTotal(streams) {
  if (typeof streams === 'number') return streams
  if (streams && typeof streams === 'object') {
    return Object.values(streams).reduce((sum, value) => sum + (Number(value) || 0), 0)
  }
  return null
}

function sanitizeDiagnostics(value, depth = 0) {
  if (depth > 4) return undefined
  if (value === null || value === undefined) return undefined
  if (typeof value === 'string') return value.length > 300 ? `${value.slice(0, 300)}…` : value
  if (typeof value === 'number' || typeof value === 'boolean') return value
  if (Array.isArray(value)) {
    return value.slice(0, 20).map((item) => sanitizeDiagnostics(item, depth + 1)).filter((item) => item !== undefined)
  }
  if (typeof value === 'object') {
    const result = {}
    for (const [key, item] of Object.entries(value)) {
      if (/(secret|token|password|passphrase|credential|private|apikey|api_key|accesskey|connection|dsn)/i.test(key)) continue
      if (/(url|uri)$/i.test(key)) continue
      const clean = sanitizeDiagnostics(item, depth + 1)
      if (clean !== undefined) result[key] = clean
    }
    return result
  }
  return undefined
}

function diagnosticValue(source, keys) {
  for (const key of keys) {
    const parts = key.split('.')
    let current = source
    for (const part of parts) {
      if (current === null || current === undefined || typeof current !== 'object') {
        current = undefined
        break
      }
      current = current[part]
    }
    if (current !== undefined && current !== null && current !== '') return current
  }
  return null
}

function formatDiagnosticValue(value) {
  if (value === undefined || value === null || value === '') return '—'
  if (typeof value === 'boolean') return value ? 'да' : 'нет'
  if (typeof value === 'number') return num(value)
  if (typeof value === 'string') return value
  if (Array.isArray(value)) {
    return value.length
      ? value.slice(0, 6).map((item) => (item && typeof item === 'object' ? JSON.stringify(item) : String(item))).join(', ')
      : '0'
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value).filter(([, item]) => item !== null && item !== undefined && typeof item !== 'object')
    if (entries.length) return entries.slice(0, 6).map(([key, item]) => `${key}: ${String(item)}`).join(' · ')
    return JSON.stringify(value).slice(0, 200)
  }
  return String(value)
}

function num(value) {
  return Number(value || 0).toLocaleString('ru-RU')
}

function userCountLabel(count) {
  const value = Number(count) || 0
  const mod100 = Math.abs(value) % 100
  const mod10 = mod100 % 10
  if (mod100 > 10 && mod100 < 20) return `${value} пользователей`
  if (mod10 === 1) return `${value} пользователь`
  if (mod10 >= 2 && mod10 <= 4) return `${value} пользователя`
  return `${value} пользователей`
}

function formatWhen(value) {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '—'
  return date.toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' })
}

function formatDuration(totalSeconds) {
  const seconds = Math.max(0, Number(totalSeconds || 0))
  const days = Math.floor(seconds / 86400)
  const hours = Math.floor((seconds % 86400) / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  if (days) return `${days} д ${hours} ч`
  if (hours) return `${hours} ч ${minutes} мин`
  return `${minutes} мин`
}

function shortDate(value) {
  if (!value) return ''
  const [, month, day] = String(value).split('-')
  return `${day}.${month}`
}

function describeError(error, fallback) {
  const message = typeof error?.message === 'string' ? error.message.trim() : ''
  if (!error?.status && (error?.name === 'TypeError' || /failed to fetch|networkerror|network request failed|load failed/i.test(message))) {
    return 'Нет связи с сервером. Проверьте подключение и попробуйте ещё раз.'
  }
  return message || fallback
}

function resolveAccessIssue(error) {
  const code = error?.data?.error || ''
  if (code === 'two_factor_setup_required' || code === 'two_factor_required' || code === 'admin_required' || code === 'unauthorized') {
    return code
  }
  if (!code && Number(error?.status) === 401) return 'unauthorized'
  return ''
}

function actionLabel(action) {
  if (!action) return 'Действие'
  if (ACTION_LABELS[action]) return ACTION_LABELS[action]
  if (String(action).startsWith('auth.')) return `Событие безопасности: ${action}`
  return 'Действие администратора'
}

function formatAuditMeta(meta) {
  if (!meta || typeof meta !== 'object') return []
  return Object.entries(meta)
    .filter(([, value]) => value !== null && value !== undefined && value !== '')
    .map(([key, value]) => {
      let display
      if (key === 'size') display = formatBytes(Number(value) || 0)
      else if (key === 'tokenExpiresAt') display = formatWhen(value)
      else if (typeof value === 'boolean') display = value ? 'да' : 'нет'
      else if (typeof value === 'object') display = JSON.stringify(value)
      else display = String(value)
      return { key, label: AUDIT_META_LABELS[key] || key, display }
    })
}

function dbStatusLabel(value) {
  if (value === 'ok') return 'работает'
  if (value === 'degraded') return 'недоступна'
  if (value === 'local') return 'локально'
  return ''
}

function useElementWidth(fallback = 600) {
  const ref = useRef(null)
  const [width, setWidth] = useState(0)

  useEffect(() => {
    const element = ref.current
    if (!element) return undefined
    const measure = () => {
      const next = Math.round(element.getBoundingClientRect().width)
      if (next > 0) setWidth((current) => (current === next ? current : next))
    }
    measure()
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure)
      return () => window.removeEventListener('resize', measure)
    }
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  return [ref, width > 0 ? width : fallback]
}

function CloseIcon(props) {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true" focusable="false" {...props}>
      <path d="M6 6l12 12" />
      <path d="M18 6 6 18" />
    </svg>
  )
}

function Card({ title, subtitle, action, children, className = '' }) {
  return (
    <section className={`brand-card bg-panel/90 border border-border rounded-2xl p-4 desktop:p-5 ${className}`}>
      {(title || action) && (
        <div className="flex flex-wrap items-start justify-between gap-3 mb-3">
          <div className="min-w-0">
            {title && <h2 className="text-sm font-semibold text-white">{title}</h2>}
            {subtitle && <p className="text-[11px] text-muted mt-1 leading-relaxed">{subtitle}</p>}
          </div>
          {action}
        </div>
      )}
      {children}
    </section>
  )
}

function Stat({ label, value, hint, accent = false }) {
  return (
    <div className="brand-card bg-panel/90 border border-border rounded-xl px-3.5 py-3 min-w-0">
      <div className="text-[10px] uppercase tracking-[0.14em] text-muted truncate">{label}</div>
      <div className={`mt-1 text-xl desktop:text-2xl font-bold leading-none truncate ${accent ? 'text-[#E2C275]' : 'text-silver'}`}>
        {value}
      </div>
      {hint && <div className="text-[11px] text-muted mt-1.5 leading-snug">{hint}</div>}
    </div>
  )
}

function Badge({ tone = 'muted', children }) {
  const tones = {
    muted: 'border-border bg-bg/50 text-muted',
    silver: 'border-silver/40 bg-silver/10 text-silver',
    green: 'border-emerald-400/30 bg-emerald-400/10 text-emerald-300',
    danger: 'border-danger/40 bg-danger/10 text-danger',
    gold: 'border-[#D4AF37]/40 bg-[#D4AF37]/10 text-[#E2C275]',
  }
  return (
    <span className={`inline-flex items-center px-2 py-0.5 rounded-full border text-[10px] whitespace-nowrap ${tones[tone] || tones.muted}`}>
      {children}
    </span>
  )
}

function LineChart({ series, lines, title }) {
  const [containerRef, measuredWidth] = useElementWidth(600)
  const width = Math.max(280, Math.round(measuredWidth))
  const height = 210
  const maxValue = useMemo(() => {
    let max = 0
    for (const row of series || []) {
      for (const line of lines) max = Math.max(max, Number(row[line.key]) || 0)
    }
    return max
  }, [series, lines])

  const ticks = [0, 0.5, 1]
  const tickLabels = useMemo(() => ticks.map((ratio) => num(Math.round(maxValue * ratio))), [maxValue])
  const padLeft = useMemo(() => {
    const longest = Math.max(...tickLabels.map((label) => label.length), 1)
    return Math.min(84, Math.max(38, Math.round(longest * 6.4 + 14)))
  }, [tickLabels])

  const xLabelIndexes = useMemo(() => {
    const length = series?.length || 0
    if (!length) return []
    return [...new Set([0, Math.floor((length - 1) / 2), length - 1])]
  }, [series])

  if (!series?.length) return <div ref={containerRef} />

  const pad = { left: padLeft, right: 14, top: 16, bottom: 28 }
  const innerW = Math.max(10, width - pad.left - pad.right)
  const innerH = height - pad.top - pad.bottom
  const xAt = (index) => pad.left + (series.length <= 1 ? innerW / 2 : (index / (series.length - 1)) * innerW)
  const yAt = (value) => pad.top + innerH - (maxValue > 0 ? (value / maxValue) * innerH : 0)

  return (
    <div ref={containerRef}>
      <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
        <div className="text-xs font-semibold text-white">{title}</div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-muted">
          {lines.map((line) => (
            <span key={line.key} className="inline-flex items-center gap-1.5">
              <span className={`w-2.5 h-2.5 rounded-sm inline-block ${line.swatchClass}`} />
              {line.label}
            </span>
          ))}
        </div>
      </div>
      {maxValue === 0 ? (
        <div className="h-[160px] flex items-center justify-center text-xs text-muted border border-dashed border-border rounded-xl">
          За выбранный период активности пока нет
        </div>
      ) : (
        <svg viewBox={`0 0 ${width} ${height}`} className="block w-full h-auto" role="img" aria-label={title}>
          {ticks.map((ratio, index) => {
            const y = pad.top + innerH * (1 - ratio)
            return (
              <g key={ratio}>
                <line x1={pad.left} x2={width - pad.right} y1={y} y2={y} className="stroke-border" strokeDasharray={ratio === 0 ? undefined : '4 5'} />
                <text x={pad.left - 8} y={y + 4} textAnchor="end" className="fill-muted" fontSize="11">
                  {tickLabels[index]}
                </text>
              </g>
            )
          })}
          {xLabelIndexes.map((index) => (
            <text
              key={`x-${index}`}
              x={xAt(index)}
              y={height - 8}
              textAnchor={index === 0 ? 'start' : index === series.length - 1 ? 'end' : 'middle'}
              className="fill-muted"
              fontSize="11"
            >
              {shortDate(series[index].date)}
            </text>
          ))}
          {lines.map((line) => {
            const points = series.map((row, index) => `${xAt(index)},${yAt(Number(row[line.key]) || 0)}`).join(' ')
            return (
              <g key={line.key} className={line.strokeClass}>
                <polyline fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinejoin="round" strokeLinecap="round" points={points} />
                {series.length <= 31 && series.map((row, index) => (
                  <circle
                    key={`${line.key}-${row.date}-${index}`}
                    cx={xAt(index)}
                    cy={yAt(Number(row[line.key]) || 0)}
                    r={series.length <= 10 ? 3 : 1.8}
                    className="fill-panel"
                    stroke="currentColor"
                    strokeWidth="1.8"
                  >
                    <title>{`${row.date}: ${line.label} — ${num(row[line.key])}`}</title>
                  </circle>
                ))}
              </g>
            )
          })}
        </svg>
      )}
    </div>
  )
}

function BarList({ items, labelKey, valueKey, emptyText, formatter = num }) {
  if (!items?.length) return <div className="text-xs text-muted py-4 text-center">{emptyText}</div>
  const max = Math.max(...items.map((item) => Number(item[valueKey]) || 0), 1)
  return (
    <div className="space-y-2.5">
      {items.map((item, index) => (
        <div key={`${String(item[labelKey])}-${index}`}>
          <div className="flex items-center justify-between gap-2 text-[11px]">
            <span className="text-text/90 truncate">{item[labelKey]}</span>
            <span className="text-muted tabular-nums shrink-0">{formatter(item[valueKey])}</span>
          </div>
          <div className="mt-1 h-1.5 rounded-full bg-bg border border-border/60 overflow-hidden">
            <div className="h-full rounded-full bg-silver/70" style={{ width: `${Math.max(3, ((Number(item[valueKey]) || 0) / max) * 100)}%` }} />
          </div>
        </div>
      ))}
    </div>
  )
}

function Pagination({ page, pages, total, onChange, disabled = false }) {
  if (!pages || pages <= 1) return <div className="text-[11px] text-muted">Всего: {num(total)}</div>
  return (
    <div className="flex items-center justify-between gap-3 text-[11px] text-muted" role="group" aria-label="Постраничная навигация">
      <span>Всего: {num(total)} · стр. {page} из {pages}</span>
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => onChange(Math.max(1, page - 1))}
          disabled={disabled || page <= 1}
          aria-label="Предыдущая страница"
          className="h-11 desktop:h-9 px-3 rounded-lg border border-border text-xs text-silver hover:border-silver/50 transition disabled:opacity-40"
        >
          Назад
        </button>
        <button
          type="button"
          onClick={() => onChange(Math.min(pages, page + 1))}
          disabled={disabled || page >= pages}
          aria-label="Следующая страница"
          className="h-11 desktop:h-9 px-3 rounded-lg border border-border text-xs text-silver hover:border-silver/50 transition disabled:opacity-40"
        >
          Далее
        </button>
      </div>
    </div>
  )
}

function SystemStatus({ system }) {
  if (!system) return null
  const storageLabel = system.storage === 'postgres' ? 'PostgreSQL' : system.storage === 'local' ? 'Локальное хранилище' : 'Недоступна'
  const filesLabel = system.files === 's3' ? 'Облачное хранилище' : system.files === 'postgres' ? 'База данных' : 'Локальное хранилище'
  const rates = statusRates(system)
  return (
    <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
      <div className="rounded-xl border border-border bg-bg/40 px-3.5 py-3">
        <div className="text-[10px] uppercase tracking-wider text-muted">База данных</div>
        <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-silver font-semibold">
          <StatusDot ok={system.db === 'ok' || system.storage === 'local'} />
          {storageLabel}
          <span className="text-[10px] text-muted font-normal">{dbStatusLabel(system.db)}</span>
        </div>
      </div>
      <div className="rounded-xl border border-border bg-bg/40 px-3.5 py-3">
        <div className="text-[10px] uppercase tracking-wider text-muted">Хранилище STL</div>
        <div className="mt-1.5 flex items-center gap-2 text-xs text-silver font-semibold">
          <StatusDot ok={system.files === 's3' || system.files === 'postgres'} />
          {filesLabel}
        </div>
      </div>
      <div className="rounded-xl border border-border bg-bg/40 px-3.5 py-3">
        <div className="text-[10px] uppercase tracking-wider text-muted">Аптайм / память</div>
        <div className="mt-1.5 text-xs text-silver font-semibold">{formatDuration(system.uptimeSec)} · {formatBytes(system.memoryRssBytes || 0)}</div>
        {system.version && (
          <div className="mt-1 text-[10px] text-muted break-all">Версия: {String(system.version)}</div>
        )}
      </div>
      <div className="rounded-xl border border-border bg-bg/40 px-3.5 py-3">
        <div className="text-[10px] uppercase tracking-wider text-muted">Запросы / ошибки</div>
        <div className="mt-1.5 text-xs text-silver font-semibold">
          {num(system.metrics?.requests)} / <span className={system.metrics?.errors ? 'text-danger' : ''}>{num(system.metrics?.errors)}</span>
        </div>
        {rates && (
          <div className="mt-1 text-[10px] text-muted">
            5xx: <span className={rates.errorRate > 0 ? 'text-danger' : ''}>{rates.errorRate.toFixed(1)}%</span>
            {rates.clientErrors > 0 ? ` · 4xx: ${num(rates.clientErrors)}` : ''}
          </div>
        )}
      </div>
    </div>
  )
}

function IntegrationsStatus({ system }) {
  if (!system) return null
  const integrations = system.integrations || {}
  const streams = streamTotal(system.streams)
  const emailLabel = integrations.emailConfigured
    ? `настроена${integrations.emailProvider ? ` · ${integrations.emailProvider}` : ''}`
    : 'не настроена'
  const s3Configured = Boolean(integrations.s3Configured ?? system.s3Configured)
  const rawBackend = integrations.storageBackend || system.storageBackend || system.files || 'local'
  const storageName = rawBackend === 's3' ? 'S3/R2' : rawBackend === 'postgres' ? 'PostgreSQL' : rawBackend === 'degraded' ? 'недоступно' : 'локальное'
  const storageLabel = `${storageName}${s3Configured && rawBackend !== 's3' ? ' · S3 настроен' : ''}`
  const streamLabels = { public: 'модели', ownerModels: 'владельцы', users: 'пользователи' }
  const streamsDetail = streams === null
    ? 'потоки: —'
    : (system.streams && typeof system.streams === 'object'
      ? `потоки: ${num(streams)} (${Object.entries(system.streams).map(([key, value]) => `${streamLabels[key] || key}: ${num(value)}`).join(', ')})`
      : `потоки: ${num(streams)}`)
  const cards = [
    {
      label: 'Email',
      value: emailLabel,
      ok: Boolean(integrations.emailConfigured),
    },
    {
      label: 'Telegram',
      value: integrations.telegramConfigured ? 'бот настроен' : 'не настроен',
      ok: Boolean(integrations.telegramConfigured),
    },
    {
      label: '2FA требования',
      value: [
        integrations.admin2faRequired ? 'админы: обязательна' : 'админы: по желанию',
        integrations.registration2faRequired ? 'регистрация: код на email' : 'регистрация: без 2FA',
      ].join(' · '),
      ok: true,
    },
    {
      label: 'Демо-режим',
      value: integrations.demoReadonly ? 'только чтение' : 'выключен',
      ok: !integrations.demoReadonly,
    },
    {
      label: 'Хранилище',
      value: storageLabel,
      ok: integrations.storageBackend !== 'degraded' && system.db !== 'degraded',
    },
    {
      label: 'SSE / журнал',
      value: `${streamsDetail} · записей: ${num(system.auditEntries ?? 0)}`,
      ok: true,
    },
  ]
  return (
    <Card title="Интеграции и окружение" subtitle="Состояние сервисов без раскрытия ключей и секретов">
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
        {cards.map((item) => (
          <div key={item.label} className="rounded-xl border border-border bg-bg/40 px-3.5 py-3">
            <div className="text-[10px] uppercase tracking-wider text-muted">{item.label}</div>
            <div className="mt-1.5 flex items-start gap-2 text-xs text-silver font-semibold">
              <span className="mt-1"><StatusDot ok={item.ok} /></span>
              <span className="min-w-0 break-words">{item.value}</span>
            </div>
          </div>
        ))}
      </div>
    </Card>
  )
}

function StatusDot({ ok }) {
  return <span aria-hidden="true" className={`w-2 h-2 rounded-full shrink-0 ${ok ? 'bg-emerald-400' : 'bg-danger'}`} />
}

function Toast({ toast, onClose }) {
  if (!toast) return null
  const isError = toast.tone === 'error'
  const isSuccess = toast.tone === 'success'
  return (
    <div
      className="pointer-events-none fixed inset-x-0 bottom-0 z-[80] flex justify-center px-4"
      style={{ paddingBottom: 'max(1rem, env(safe-area-inset-bottom, 0px))' }}
    >
      <div
        role={isError ? 'alert' : 'status'}
        aria-live={isError ? 'assertive' : 'polite'}
        className={`pointer-events-auto flex w-full max-w-xl items-start gap-3 rounded-xl border bg-panel px-3.5 py-3 shadow-2xl ${
          isError
            ? 'border-danger/50 text-danger'
            : isSuccess
              ? 'border-emerald-400/40 text-emerald-300'
              : 'border-silver/40 text-silver'
        }`}
      >
        <div className="min-w-0 flex-1 space-y-1.5 text-xs leading-relaxed">
          <div>{toast.message}</div>
          {toast.link && (
            <a
              href={toast.link.href}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-11 desktop:min-h-8 items-center break-all text-silver underline underline-offset-2 hover:text-white"
            >
              {toast.link.label}
            </a>
          )}
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Закрыть уведомление"
          className="-m-1 inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-lg text-muted transition-colors hover:bg-panelLight hover:text-white desktop:min-h-8 desktop:min-w-8"
        >
          <CloseIcon />
        </button>
      </div>
    </div>
  )
}

function AccessScreen({ title, description, children }) {
  return (
    <div className="brand-bg min-h-screen bg-bg text-text relative flex flex-col">
      <header className="safe-top relative z-30 border-b border-border bg-bg/95 desktop:bg-bg/90 desktop:backdrop-blur">
        <div className="max-w-6xl mx-auto px-4 md:px-6 py-3 flex items-center justify-between gap-3">
          <Link to="/library" className="min-h-11 desktop:min-h-6 inline-flex items-center rounded-lg text-xs text-muted hover:text-silver transition-colors">
            ← Кабинет
          </Link>
          <Logo compact />
        </div>
      </header>
      <main className="flex-1 flex items-center justify-center px-4 py-10">
        <div role="alert" className="max-w-md w-full bg-panel border border-border rounded-2xl p-5 desktop:p-6 text-center space-y-4">
          <div className="w-12 h-12 mx-auto rounded-full bg-panelLight border border-border text-silver flex items-center justify-center">
            <ShieldIcon className="w-5 h-5" />
          </div>
          <h1 className="text-lg font-bold text-white">{title}</h1>
          <div className="text-sm text-muted leading-relaxed space-y-2 text-left">{description}</div>
          <div className="flex flex-col gap-2 pt-1">{children}</div>
        </div>
      </main>
    </div>
  )
}

export default function Admin() {
  const { user, logout } = useAuth()
  const navigate = useNavigate()
  const [tab, setTab] = useState('overview')
  const [days, setDays] = useState(7)
  const [overview, setOverview] = useState(null)
  const [analytics, setAnalytics] = useState(null)
  const [usersData, setUsersData] = useState(null)
  const [adminsData, setAdminsData] = useState(null)
  const [adminEmailInput, setAdminEmailInput] = useState('')
  const [modelsData, setModelsData] = useState(null)
  const [auditData, setAuditData] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [analyticsError, setAnalyticsError] = useState('')
  const [toast, setToast] = useState(null)
  const [accessIssue, setAccessIssue] = useState('')

  const [usersQueryInput, setUsersQueryInput] = useState('')
  const [usersQuery, setUsersQuery] = useState('')
  const [usersFilter, setUsersFilter] = useState('all')
  const [usersPage, setUsersPage] = useState(1)
  const [selectedUserIds, setSelectedUserIds] = useState([])
  const [modelsQueryInput, setModelsQueryInput] = useState('')
  const [modelsQuery, setModelsQuery] = useState('')
  const [modelsOwnerFilter, setModelsOwnerFilter] = useState(null)
  const [modelsPage, setModelsPage] = useState(1)
  const [includeDeleted, setIncludeDeleted] = useState(false)
  const [auditPage, setAuditPage] = useState(1)
  const [auditActionInput, setAuditActionInput] = useState('')
  const [auditQueryInput, setAuditQueryInput] = useState('')
  const [auditFromInput, setAuditFromInput] = useState('')
  const [auditToInput, setAuditToInput] = useState('')
  const [auditFilters, setAuditFilters] = useState({ action: '', q: '', from: '', to: '' })
  const [auditExportBusy, setAuditExportBusy] = useState(false)
  const [reloadNonce, setReloadNonce] = useState(0)
  const [busy, setBusy] = useState('')
  const [bulkBusy, setBulkBusy] = useState('')
  const [confirmDialog, setConfirmDialog] = useState(null)
  const [blockDialog, setBlockDialog] = useState(null)
  const [blockReason, setBlockReason] = useState('')
  const [blockError, setBlockError] = useState('')
  const [blockSubmitting, setBlockSubmitting] = useState(false)
  const [diagnostics, setDiagnostics] = useState(null)
  const [diagnosticsLoading, setDiagnosticsLoading] = useState(false)
  const [diagnosticsError, setDiagnosticsError] = useState('')
  const [diagnosticsBusy, setDiagnosticsBusy] = useState('')
  const [diagnosticsAttempt, setDiagnosticsAttempt] = useState(0)
  const [clockNow, setClockNow] = useState(() => Date.now())
  const requestSeqRef = useRef(0)
  const diagnosticsSeqRef = useRef(0)

  const askConfirm = (options) => setConfirmDialog({ tone: 'danger', ...options })

  const switchTab = (nextTab) => {
    requestSeqRef.current += 1
    setTab(nextTab)
    setError('')
    setAnalyticsError('')
  }

  const handleTabKeyDown = (event, index) => {
    let nextIndex = -1
    if (event.key === 'ArrowRight') nextIndex = (index + 1) % TABS.length
    else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + TABS.length) % TABS.length
    else if (event.key === 'Home') nextIndex = 0
    else if (event.key === 'End') nextIndex = TABS.length - 1
    else return
    event.preventDefault()
    const nextTab = TABS[nextIndex].id
    switchTab(nextTab)
    const container = event.currentTarget.parentElement
    requestAnimationFrame(() => {
      container?.querySelector(`#admin-tab-${nextTab}`)?.focus()
    })
  }

  const loadCurrent = useCallback(async (options = {}) => {
    const seq = ++requestSeqRef.current
    const activeTab = tab
    const activeDays = options.days ?? days
    setLoading(true)
    setError('')
    if (activeTab === 'analytics') setAnalyticsError('')
    try {
      let data = null
      if (activeTab === 'overview') data = await api.adminOverview()
      else if (activeTab === 'analytics') data = await api.adminAnalytics(activeDays)
      else if (activeTab === 'users') {
        data = await api.adminUsers({
          page: usersPage,
          limit: 25,
          q: usersQuery,
          filter: usersFilter === 'all' ? '' : usersFilter,
        })
      } else if (activeTab === 'admins') data = await api.adminAdmins()
      else if (activeTab === 'models') {
        data = await api.adminModels({
          page: modelsPage,
          limit: 25,
          q: modelsQuery,
          includeDeleted,
          ownerId: modelsOwnerFilter?.id || '',
        })
      } else if (activeTab === 'audit') data = await api.adminAudit({ ...auditFilters, page: auditPage, limit: 30 })
      if (seq !== requestSeqRef.current) return false
      if (activeTab === 'overview') setOverview(data)
      else if (activeTab === 'analytics') setAnalytics(data)
      else if (activeTab === 'users') setUsersData(data)
      else if (activeTab === 'admins') setAdminsData(data)
      else if (activeTab === 'models') setModelsData(data)
      else if (activeTab === 'audit') setAuditData(data)
      return true
    } catch (err) {
      if (seq !== requestSeqRef.current) return false
      const issue = resolveAccessIssue(err)
      if (issue) {
        setAccessIssue(issue)
        return false
      }
      const message = describeError(err, 'Не удалось загрузить данные админки')
      if (activeTab === 'analytics') setAnalyticsError(message)
      else setError(message)
      return false
    } finally {
      if (seq === requestSeqRef.current) setLoading(false)
    }
  }, [tab, days, usersPage, usersQuery, usersFilter, modelsPage, modelsQuery, includeDeleted, modelsOwnerFilter, auditFilters, auditPage, reloadNonce])

  const loadDiagnostics = useCallback(async () => {
    const seq = ++diagnosticsSeqRef.current
    setDiagnosticsLoading(true)
    setDiagnosticsError('')
    try {
      const data = await api.adminDiagnostics()
      if (seq !== diagnosticsSeqRef.current) return
      setDiagnostics(data || null)
    } catch (err) {
      if (seq !== diagnosticsSeqRef.current) return
      const issue = resolveAccessIssue(err)
      if (issue) {
        setAccessIssue(issue)
        return
      }
      setDiagnosticsError(describeError(err, 'Не удалось загрузить диагностику'))
    } finally {
      if (seq === diagnosticsSeqRef.current) setDiagnosticsLoading(false)
    }
  }, [])

  const loadCurrentRef = useRef(loadCurrent)
  loadCurrentRef.current = loadCurrent

  useEffect(() => () => {
    requestSeqRef.current += 1
    diagnosticsSeqRef.current += 1
  }, [])

  useEffect(() => {
    loadCurrent()
  }, [loadCurrent])

  useEffect(() => {
    if (accessIssue || (tab !== 'overview' && tab !== 'analytics')) return undefined
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') loadCurrent()
    }, 30000)
    return () => clearInterval(timer)
  }, [tab, loadCurrent, accessIssue])

  useEffect(() => {
    if (tab !== 'overview' || accessIssue) return undefined
    void loadDiagnostics()
    return undefined
  }, [tab, accessIssue, loadDiagnostics, diagnosticsAttempt])

  useEffect(() => {
    const expiresAt = overview?.system?.adminSessionExpiresAt
    if (!expiresAt) return undefined
    setClockNow(Date.now())
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') setClockNow(Date.now())
    }, 1000)
    return () => clearInterval(timer)
  }, [overview?.system?.adminSessionExpiresAt])

  useEffect(() => {
    setSelectedUserIds([])
  }, [usersPage, usersFilter, usersQuery])

  useEffect(() => {
    if (tab !== 'users' || !Array.isArray(usersData?.users)) return
    setSelectedUserIds((current) => {
      if (!current.length) return current
      const visibleIds = new Set(usersData.users.map((item) => item.id))
      const next = current.filter((id) => visibleIds.has(id))
      return next.length === current.length ? current : next
    })
  }, [tab, usersData])

  const refreshAll = async () => {
    setToast(null)
    setError('')
    await loadCurrentRef.current()
    if (tab === 'overview') void loadDiagnostics()
  }

  const selectAnalyticsPeriod = (value) => {
    setAnalyticsError('')
    if (value === days) {
      loadCurrent()
      return
    }
    requestSeqRef.current += 1
    setAnalytics(null)
    setDays(value)
  }

  const handleReauth = async () => {
    try {
      await logout()
    } catch {
      // ignore
    }
    navigate('/')
  }

  const runAction = async (key, action, successMessage) => {
    setBusy(key)
    setError('')
    setToast(null)
    try {
      await action()
      setToast({ tone: 'success', message: successMessage })
      await loadCurrentRef.current()
      return true
    } catch (err) {
      const issue = resolveAccessIssue(err)
      if (issue) {
        setAccessIssue(issue)
        return false
      }
      setToast({ tone: 'error', message: describeError(err, 'Действие не выполнено') })
      return false
    } finally {
      setBusy('')
    }
  }

  const applyUsersSearch = (event) => {
    event.preventDefault()
    const nextQuery = usersQueryInput.trim().slice(0, 100)
    setSelectedUserIds([])
    setUsersPage(1)
    setUsersQuery(nextQuery)
    if (usersPage === 1 && usersQuery === nextQuery) setReloadNonce((value) => value + 1)
  }

  const clearUsersSearch = () => {
    setUsersQueryInput('')
    setSelectedUserIds([])
    setUsersPage(1)
    if (usersQuery === '') setReloadNonce((value) => value + 1)
    else setUsersQuery('')
  }

  const selectUsersFilter = (key) => {
    setSelectedUserIds([])
    if (key === usersFilter) {
      if (usersPage === 1) setReloadNonce((value) => value + 1)
      else setUsersPage(1)
      return
    }
    setUsersPage(1)
    setUsersFilter(key)
  }

  const applyModelsSearch = (event) => {
    event.preventDefault()
    const nextQuery = modelsQueryInput.trim().slice(0, 100)
    setModelsPage(1)
    setModelsQuery(nextQuery)
    if (modelsPage === 1 && modelsQuery === nextQuery) setReloadNonce((value) => value + 1)
  }

  const openModelsForOwner = (ownerId, label) => {
    if (!ownerId) return
    setModelsOwnerFilter({ id: ownerId, label: label || ownerId })
    setModelsQueryInput('')
    setModelsQuery('')
    setModelsPage(1)
    switchTab('models')
  }

  const openUserFromOverview = (item) => {
    setUsersFilter('all')
    setUsersQueryInput(item.email || '')
    setUsersQuery(item.email || '')
    setUsersPage(1)
    setSelectedUserIds([])
    switchTab('users')
  }

  const selectedUsers = (usersData?.users || []).filter((item) => selectedUserIds.includes(item.id))

  const lockedUser = (item) => Boolean(item?.isAdmin) || item?.id === user?.id

  const bulkEligibleUsers = (action) => selectedUsers.filter((item) => {
    if (lockedUser(item)) return false
    if (action === 'block') return !item.isDemo && !item.blocked
    if (action === 'unblock') return Boolean(item.blocked)
    return true
  })

  const toggleUserSelected = (id) => {
    setSelectedUserIds((current) => (current.includes(id) ? current.filter((item) => item !== id) : [...current, id]))
  }

  const toggleSelectAllVisible = () => {
    if (!usersData?.users) return
    const visibleSelectable = usersData.users.filter((item) => !lockedUser(item)).map((item) => item.id)
    if (!visibleSelectable.length) return
    const allSelected = visibleSelectable.every((id) => selectedUserIds.includes(id))
    setSelectedUserIds((current) => {
      const next = new Set(current)
      if (allSelected) visibleSelectable.forEach((id) => next.delete(id))
      else visibleSelectable.forEach((id) => next.add(id))
      return [...next]
    })
  }

  const runBulk = async (action, ids, reason = '') => {
    if (bulkBusy || !ids.length) return { ok: false, error: '' }
    setBulkBusy(action)
    setToast(null)
    try {
      const payload = { action, ids }
      if (reason && reason.trim()) payload.reason = reason.trim().slice(0, 200)
      const result = await api.adminBulkUsers(payload)
      const results = Array.isArray(result?.results) ? result.results : []
      const failedRaw = result?.failed
      const failedCount = typeof failedRaw === 'number'
        ? failedRaw
        : Array.isArray(failedRaw)
          ? failedRaw.length
          : Array.isArray(result?.errors)
            ? result.errors.length
            : results.filter((item) => item && (item.ok === false || item.error)).length
      const processedCount = Number.isFinite(Number(result?.processed))
        ? Number(result.processed)
        : Math.max(0, ids.length - failedCount)
      const successLabel = action === 'revoke_sessions'
        ? 'Сессии завершены'
        : action === 'block'
          ? 'Пользователи заблокированы'
          : 'Пользователи разблокированы'
      if (failedCount > 0) {
        const firstFailure = results.find((item) => item && (item.ok === false || item.error) && (item.message || item.error))
        const failureReason = firstFailure?.message || (firstFailure?.error ? `код: ${firstFailure.error}` : '')
        setToast({
          tone: 'error',
          message: `Обработано: ${num(processedCount)}, не удалось: ${num(failedCount)}.${result?.message ? ` ${result.message}` : (failureReason ? ` Причина: ${failureReason}` : '')}`,
        })
      } else {
        setToast({ tone: 'success', message: `${successLabel}: ${num(processedCount)}` })
      }
      setSelectedUserIds([])
      await loadCurrentRef.current()
      return { ok: true }
    } catch (err) {
      const issue = resolveAccessIssue(err)
      if (issue) {
        setAccessIssue(issue)
        return { ok: false, error: 'Нет доступа к панели. Войдите заново.' }
      }
      const message = describeError(err, 'Массовое действие не выполнено')
      setToast({ tone: 'error', message })
      return { ok: false, error: message }
    } finally {
      setBulkBusy('')
    }
  }

  const confirmBulkAction = (action) => {
    const eligible = bulkEligibleUsers(action)
    if (!eligible.length) {
      setToast({ tone: 'error', message: 'Среди выбранных нет пользователей, доступных для этого действия' })
      return
    }
    const ids = eligible.map((item) => item.id)
    if (action === 'block') {
      setBlockError('')
      setBlockReason('')
      setBlockDialog({ mode: 'bulk', ids, count: ids.length })
      return
    }
    if (action === 'revoke_sessions') {
      askConfirm({
        title: 'Завершить сессии выбранных пользователей?',
        message: `Завершить все сессии: ${userCountLabel(ids.length)}. Все их устройства потребуют повторный вход.`,
        confirmLabel: `Завершить (${ids.length})`,
        tone: 'danger',
        onConfirm: () => { void runBulk('revoke_sessions', ids) },
      })
      return
    }
    askConfirm({
      title: 'Разблокировать выбранных пользователей?',
      message: `Разблокировать: ${userCountLabel(ids.length)}. Пользователи снова смогут входить в аккаунт и открывать свои публичные ссылки.`,
      confirmLabel: `Разблокировать (${ids.length})`,
      tone: 'silver',
      onConfirm: () => { void runBulk('unblock', ids) },
    })
  }

  const openBlockDialogForUser = (item) => {
    setBlockError('')
    setBlockReason(item.blockedReason || '')
    setBlockDialog({ mode: 'single', ids: [item.id], email: item.email, label: item.email })
  }

  const closeBlockDialog = () => {
    if (blockSubmitting || bulkBusy) return
    setBlockDialog(null)
    setBlockReason('')
    setBlockError('')
  }

  const submitBlockDialog = async () => {
    if (!blockDialog || blockSubmitting || bulkBusy) return
    const reason = blockReason.trim().slice(0, 200)
    if (blockDialog.mode === 'single') {
      setBlockSubmitting(true)
      setBlockError('')
      try {
        await api.adminBlockUser(blockDialog.ids[0], { blocked: true, reason })
        setToast({ tone: 'success', message: `Пользователь ${blockDialog.email} заблокирован` })
        setBlockDialog(null)
        setBlockReason('')
        setSelectedUserIds([])
        await loadCurrentRef.current()
      } catch (err) {
        const issue = resolveAccessIssue(err)
        if (issue) {
          setAccessIssue(issue)
          setBlockDialog(null)
        } else {
          setBlockError(describeError(err, 'Не удалось заблокировать пользователя'))
        }
      } finally {
        setBlockSubmitting(false)
      }
      return
    }
    const outcome = await runBulk('block', blockDialog.ids, reason)
    if (outcome.ok) {
      setBlockDialog(null)
      setBlockReason('')
      setBlockError('')
    } else if (outcome.error) {
      setBlockError(outcome.error)
    }
  }

  const auditFilterParams = () => {
    const params = {}
    if (auditFilters.action) params.action = auditFilters.action
    if (auditFilters.q) params.q = auditFilters.q
    if (auditFilters.from) params.from = auditFilters.from
    if (auditFilters.to) params.to = auditFilters.to
    return params
  }

  const applyAuditFilters = (event) => {
    event.preventDefault()
    const next = {
      action: auditActionInput,
      q: auditQueryInput.trim().slice(0, 100),
      from: auditFromInput,
      to: auditToInput,
    }
    if (next.from && next.to && next.from > next.to) {
      setToast({ tone: 'error', message: 'Дата «с» не может быть позже даты «по»' })
      return
    }
    setAuditPage(1)
    setAuditFilters(next)
    if (
      auditPage === 1
      && next.action === auditFilters.action
      && next.q === auditFilters.q
      && next.from === auditFilters.from
      && next.to === auditFilters.to
    ) {
      setReloadNonce((value) => value + 1)
    }
  }

  const resetAuditFilters = () => {
    setAuditActionInput('')
    setAuditQueryInput('')
    setAuditFromInput('')
    setAuditToInput('')
    setAuditPage(1)
    const empty = { action: '', q: '', from: '', to: '' }
    setAuditFilters(empty)
    if (
      auditPage === 1
      && !auditFilters.action
      && !auditFilters.q
      && !auditFilters.from
      && !auditFilters.to
    ) {
      setReloadNonce((value) => value + 1)
    }
  }

  const exportAuditCsv = async () => {
    if (auditExportBusy) return
    setAuditExportBusy(true)
    setToast(null)
    let url = ''
    try {
      const response = await api.adminAuditExport(auditFilterParams())
      const blob = await response.blob()
      url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = `jewelcast-audit-${new Date().toISOString().slice(0, 10)}.csv`
      document.body.appendChild(link)
      try {
        link.click()
      } finally {
        link.remove()
      }
      setTimeout(() => URL.revokeObjectURL(url), 10_000)
      url = ''
      setToast({ tone: 'success', message: 'Журнал экспортирован в CSV' })
    } catch (err) {
      if (url) URL.revokeObjectURL(url)
      const issue = resolveAccessIssue(err)
      if (issue) setAccessIssue(issue)
      else setToast({ tone: 'error', message: describeError(err, 'Не удалось экспортировать журнал') })
    } finally {
      setAuditExportBusy(false)
    }
  }

  const testAdminEmail = async () => {
    if (diagnosticsBusy) return
    setDiagnosticsBusy('test-email')
    setToast(null)
    try {
      await api.adminTestEmail()
      setToast({ tone: 'success', message: 'Тестовое письмо отправлено администратору' })
    } catch (err) {
      const issue = resolveAccessIssue(err)
      if (issue) setAccessIssue(issue)
      else setToast({ tone: 'error', message: describeError(err, 'Не удалось отправить тестовое письмо') })
    } finally {
      setDiagnosticsBusy('')
    }
  }

  const purgeExpired = async () => {
    if (diagnosticsBusy) return
    setDiagnosticsBusy('purge')
    setToast(null)
    try {
      const result = await api.adminMaintenancePurge()
      const counts = result?.counts && typeof result.counts === 'object' ? result.counts : result
      const parts = Object.entries(counts || {})
        .filter(([key, value]) => key !== 'ok' && (typeof value === 'number' || typeof value === 'boolean'))
        .slice(0, 5)
        .map(([key, value]) => `${key}: ${typeof value === 'number' ? num(value) : (value ? 'да' : 'нет')}`)
      setToast({ tone: 'success', message: `Очистка выполнена${parts.length ? ` (${parts.join(', ')})` : ''}` })
      await loadCurrentRef.current()
      void loadDiagnostics()
    } catch (err) {
      const issue = resolveAccessIssue(err)
      if (issue) setAccessIssue(issue)
      else setToast({ tone: 'error', message: describeError(err, 'Не удалось выполнить очистку') })
    } finally {
      setDiagnosticsBusy('')
    }
  }

  const openModelPreview = async (model) => {
    const key = `preview:${model.id}`
    setBusy(key)
    setError('')
    setToast(null)
    let popup = null
    try {
      popup = window.open('', '_blank')
    } catch {
      popup = null
    }
    if (popup) {
      try {
        popup.opener = null
      } catch {
        // ignore
      }
    }
    try {
      const data = await api.adminPreviewModel(model.id)
      const rawUrl = typeof data?.url === 'string' ? data.url : ''
      if (!/^\/#\/v\/pv_[A-Za-z0-9_-]+$/.test(rawUrl)) {
        throw new Error('Сервер вернул некорректную ссылку предпросмотра')
      }
      const target = new URL(rawUrl, window.location.origin)
      if (target.origin !== window.location.origin || target.pathname !== '/' || !target.hash.startsWith('#/v/pv_')) {
        throw new Error('Ссылка предпросмотра должна вести на этот же сайт')
      }
      if (popup && !popup.closed) {
        popup.location.href = target.href
      } else {
        setToast({
          tone: 'info',
          message: 'Браузер заблокировал новую вкладку. Предпросмотр готов — откройте его по ссылке:',
          link: { href: target.href, label: `Открыть «${model.name || 'модель'}» в новой вкладке` },
        })
      }
    } catch (err) {
      try {
        popup?.close()
      } catch {
        // ignore
      }
      const issue = resolveAccessIssue(err)
      if (issue) {
        setAccessIssue(issue)
      } else {
        setToast({ tone: 'error', message: describeError(err, 'Не удалось открыть модель') })
      }
    } finally {
      setBusy('')
    }
  }

  const addAdminByEmail = (email, source = 'tab') => {
    const clean = String(email || '').trim().toLowerCase()
    if (!clean) {
      setToast({ tone: 'error', message: 'Укажите email пользователя' })
      return
    }
    askConfirm({
      title: 'Назначить администратором?',
      message: `Пользователь ${clean} получит доступ к админ-панели, пользователям, моделям и журналу действий.`,
      confirmLabel: 'Назначить',
      tone: 'silver',
      onConfirm: async () => {
        const ok = await runAction(
          `${source}:add:${clean}`,
          () => api.adminAddAdmin(clean),
          `Пользователь ${clean} назначен администратором`,
        )
        if (ok && source === 'tab') setAdminEmailInput('')
      },
    })
  }

  const activityLines = useMemo(() => ([
    { key: 'views', label: 'Просмотры', strokeClass: 'text-silver', swatchClass: 'bg-silver' },
    { key: 'downloads', label: 'Скачивания', strokeClass: 'text-amber-300', swatchClass: 'bg-amber-300' },
    { key: 'comments', label: 'Правки', strokeClass: 'text-danger', swatchClass: 'bg-danger' },
  ]), [])

  const growthLines = useMemo(() => ([
    { key: 'users', label: 'Новые пользователи', strokeClass: 'text-emerald-400', swatchClass: 'bg-emerald-400' },
    { key: 'models', label: 'Новые модели', strokeClass: 'text-sky-400', swatchClass: 'bg-sky-400' },
  ]), [])

  const ownerAdminEmails = useMemo(
    () => (adminsData?.admins || []).filter((item) => item.isOwner).map((item) => item.email).filter(Boolean),
    [adminsData],
  )
  const ownerAdminRow = useMemo(
    () => (adminsData?.admins || []).find((item) => item.isOwner) || null,
    [adminsData],
  )
  const ownerActiveValue = ownerAdminRow && typeof ownerAdminRow.ownerActive === 'boolean'
    ? ownerAdminRow.ownerActive
    : (adminsData && typeof adminsData.ownerActive === 'boolean' ? adminsData.ownerActive : null)

  const adminSessionExpiresAt = overview?.system?.adminSessionExpiresAt || ''
  const visibleSelectableIds = (usersData?.users || []).filter((item) => !lockedUser(item)).map((item) => item.id)
  const allVisibleSelected = visibleSelectableIds.length > 0 && visibleSelectableIds.every((id) => selectedUserIds.includes(id))
  const adminSessionExpiresMs = adminSessionExpiresAt ? Date.parse(adminSessionExpiresAt) : 0
  const adminSessionRemaining = Number.isFinite(adminSessionExpiresMs)
    ? Math.max(0, Math.ceil((adminSessionExpiresMs - clockNow) / 1000))
    : 0
  const adminSessionExpired = Number.isFinite(adminSessionExpiresMs) && adminSessionExpiresMs > 0 && adminSessionExpiresMs <= clockNow
  const adminSessionTime = adminSessionExpiresAt ? formatClockTime(adminSessionExpiresAt) : ''

  const diagClean = diagnostics ? sanitizeDiagnostics(diagnostics) : null
  const diagVersion = diagnostics ? diagnosticValue(diagnostics, ['version', 'appVersion', 'app.version', 'build.version', 'system.version']) : null
  const diagCommit = diagnostics ? diagnosticValue(diagnostics, ['commit', 'gitCommit', 'build.commit', 'system.commit']) : null
  const diagUptime = diagnostics ? diagnosticValue(diagnostics, ['uptimeSec', 'uptime', 'system.uptimeSec', 'process.uptimeSec']) : null
  const diagDb = diagnostics ? diagnosticValue(diagnostics, ['db', 'db.status', 'system.db', 'database.status', 'database']) : null
  const diagFiles = diagnostics ? diagnosticValue(diagnostics, ['files', 'files.backend', 'storage.files', 'system.files']) : null
  const diagStorage = diagnostics ? diagnosticValue(diagnostics, ['storageBackend', 'storage.backend', 'system.integrations.storageBackend', 'storage.totalBytes']) : null
  const diagPendingUploads = diagnostics ? diagnosticValue(diagnostics, ['pendingUploads', 'uploads.pending', 'uploads.pendingCount', 'pendingUploadsCount', 'uploads.pending.count']) : null
  const diagDeletedDue = diagnostics ? diagnosticValue(diagnostics, ['deletedDue', 'deletedDueCount', 'models.deletedDue', 'storage.deletedDue', 'pendingDeletions', 'cleanup.deletedDue']) : null
  const diagIntegrations = diagnostics ? diagnosticValue(diagnostics, ['integrations', 'system.integrations']) : null
  const diagDbText = diagnostics?.db && typeof diagnostics.db === 'object'
    ? (diagnostics.db.configured
      ? (diagnostics.db.ok ? 'PostgreSQL: работает' : 'PostgreSQL: недоступна')
      : 'Локальный режим')
    : formatDiagnosticValue(diagDb)
  const diagFilesText = diagnostics?.files && typeof diagnostics.files === 'object'
    ? `${diagnostics.files.backend === 's3' ? 'S3/R2' : diagnostics.files.backend === 'postgres' ? 'PostgreSQL' : 'локальное хранилище'}${diagnostics.files.s3Configured ? ' · S3 настроен' : ''}`
    : formatDiagnosticValue(diagFiles)
  const diagStorageText = diagnostics?.storage && typeof diagnostics.storage === 'object'
    ? formatBytes(Number(diagnostics.storage.totalBytes) || 0)
    : formatDiagnosticValue(diagStorage)
  const diagPendingText = diagnostics?.pendingUploads && typeof diagnostics.pendingUploads === 'object'
    ? `${num(diagnostics.pendingUploads.count)} · ${formatBytes(Number(diagnostics.pendingUploads.bytes) || 0)}`
    : formatDiagnosticValue(diagPendingUploads)
  const adminEmailConfigured = Boolean(
    overview?.system?.integrations?.emailConfigured
    ?? (diagIntegrations && typeof diagIntegrations === 'object' ? diagIntegrations.emailConfigured : false),
  )
  const diagIntegrationsText = (() => {
    const source = diagIntegrations && typeof diagIntegrations === 'object' ? diagIntegrations : overview?.system?.integrations
    if (!source || typeof source !== 'object') return ''
    const bits = []
    bits.push(source.emailConfigured ? `email: да${source.emailProvider ? ` (${source.emailProvider})` : ''}` : 'email: нет')
    bits.push(source.telegramConfigured ? 'Telegram: да' : 'Telegram: нет')
    if (source.admin2faRequired) bits.push('2FA админов: обязательна')
    if (source.registration2faRequired) bits.push('2FA регистрации: да')
    if (source.demoReadonly) bits.push('демо: только чтение')
    if (source.storageBackend) bits.push(`хранилище: ${source.storageBackend}`)
    return bits.join(' · ')
  })()

  if (accessIssue) {
    if (accessIssue === 'two_factor_setup_required') {
      return (
        <AccessScreen
          title="Включите двухфакторную аутентификацию"
          description={
            <>
              <p>Для доступа к админ-панели включите двухфакторную аутентификацию (2FA) в профиле.</p>
              <p>Откройте кабинет, нажмите на аватар и выберите «Профиль» → «Безопасность». Подойдёт код на email или приложение-аутентификатор (TOTP).</p>
              <p>После включения войдите заново с кодом 2FA.</p>
            </>
          }
        >
          <Link
            to="/library"
            className="inline-flex h-11 px-4 items-center justify-center rounded-lg bg-silver text-bg text-sm font-semibold hover:opacity-90 transition"
          >
            Открыть кабинет и профиль
          </Link>
          <button
            type="button"
            onClick={handleReauth}
            className="inline-flex h-11 px-4 items-center justify-center rounded-lg border border-border text-sm text-silver hover:border-silver/50 transition"
          >
            Войти заново
          </button>
        </AccessScreen>
      )
    }
    if (accessIssue === 'two_factor_required') {
      return (
        <AccessScreen
          title="Подтвердите вход кодом 2FA"
          description={
            <>
              <p>Для доступа к админ-панели нужна сессия, подтверждённая двухфакторной аутентификацией.</p>
              <p>Войдите заново: после пароля введите 6-значный код из письма или приложения-аутентификатора (TOTP) либо один из резервных кодов.</p>
            </>
          }
        >
          <button
            type="button"
            onClick={handleReauth}
            className="inline-flex h-11 px-4 items-center justify-center rounded-lg bg-silver text-bg text-sm font-semibold hover:opacity-90 transition"
          >
            Войти заново
          </button>
          <Link
            to="/library"
            className="inline-flex h-11 px-4 items-center justify-center rounded-lg border border-border text-sm text-silver hover:border-silver/50 transition"
          >
            Открыть кабинет
          </Link>
        </AccessScreen>
      )
    }
    if (accessIssue === 'admin_required') {
      return (
        <AccessScreen
          title="Нет доступа к админ-панели"
          description={
            <>
              <p>У аккаунта{user?.email ? ` ${user.email}` : ''} нет прав администратора.</p>
              <p>Права выдаёт владелец сервиса или другой администратор. Если роль только что назначили, войдите заново.</p>
            </>
          }
        >
          <button
            type="button"
            onClick={handleReauth}
            className="inline-flex h-11 px-4 items-center justify-center rounded-lg bg-silver text-bg text-sm font-semibold hover:opacity-90 transition"
          >
            Войти заново
          </button>
          <Link
            to="/library"
            className="inline-flex h-11 px-4 items-center justify-center rounded-lg border border-border text-sm text-silver hover:border-silver/50 transition"
          >
            Открыть кабинет
          </Link>
        </AccessScreen>
      )
    }
    return (
      <AccessScreen
        title="Нужно войти заново"
        description={
          <>
            <p>Сессия истекла или вход не выполнен.</p>
            <p>Войдите в аккаунт администратора. Если включена 2FA, после пароля понадобится 6-значный код из письма или приложения-аутентификатора (TOTP) либо резервный код.</p>
          </>
        }
      >
        <button
          type="button"
          onClick={handleReauth}
          className="inline-flex h-11 px-4 items-center justify-center rounded-lg bg-silver text-bg text-sm font-semibold hover:opacity-90 transition"
        >
          Войти заново
        </button>
        <Link
          to="/library"
          className="inline-flex h-11 px-4 items-center justify-center rounded-lg border border-border text-sm text-silver hover:border-silver/50 transition"
        >
          Открыть кабинет
        </Link>
      </AccessScreen>
    )
  }

  return (
    <div className="brand-bg min-h-screen bg-bg text-text relative">
      <div className="pointer-events-none absolute inset-0 opacity-50 [background:radial-gradient(ellipse_at_15%_0%,rgba(192,197,206,0.12),transparent_50%)]" />
      <header className="safe-top relative sticky top-0 z-30 border-b border-border bg-bg/95 desktop:bg-bg/90 desktop:backdrop-blur">
        <div className="max-w-6xl mx-auto px-4 md:px-6 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <Link to="/library" className="min-h-11 desktop:min-h-6 inline-flex items-center rounded-lg text-xs text-muted hover:text-silver transition-colors">
              ← Кабинет
            </Link>
            <span className="w-px h-5 bg-border" />
            <Logo compact />
            <span className="hidden sm:inline-flex items-center gap-1.5 text-xs font-semibold text-silver">
              <ShieldIcon className="w-4 h-4" />
              Админ-панель
            </span>
          </div>
          <div className="flex items-center gap-2">
            <span className="hidden md:inline text-[11px] text-muted truncate max-w-[220px]">{user?.email}</span>
            {adminSessionExpiresAt && (
              <span
                className={`hidden sm:inline-flex items-center gap-1.5 h-9 px-2.5 rounded-lg border text-[11px] whitespace-nowrap ${
                  adminSessionExpired ? 'border-danger/40 text-danger' : 'border-border text-muted'
                }`}
                title={adminSessionExpired ? 'Сессия администратора истекла — войдите заново' : `Осталось ${formatShortRemaining(adminSessionRemaining)}`}
              >
                <ClockIcon className="w-3.5 h-3.5" />
                {adminSessionExpired
                  ? 'Сессия истекла'
                  : `Сессия до ${adminSessionTime}${adminSessionRemaining > 0 ? ` (${formatShortRemaining(adminSessionRemaining)})` : ''}`}
              </span>
            )}
            <button
              type="button"
              onClick={refreshAll}
              disabled={loading}
              aria-busy={loading || undefined}
              className="h-11 desktop:h-9 px-3.5 rounded-lg border border-border text-xs text-silver hover:border-silver/50 transition disabled:opacity-50 inline-flex items-center gap-2"
            >
              {loading && <Spinner className="w-3.5 h-3.5" label="" />}
              Обновить
            </button>
          </div>
        </div>
        <div className="max-w-6xl mx-auto px-4 md:px-6 pb-2">
          <div className="desktop:hidden relative">
            <select
              value={tab}
              onChange={(event) => switchTab(event.target.value)}
              aria-label="Раздел админ-панели"
              className="w-full h-11 pl-3.5 pr-10 bg-panel border border-border rounded-lg text-base text-silver outline-none focus:border-silver/60 appearance-none"
            >
              {TABS.map((item) => (
                <option key={item.id} value={item.id}>{item.label}</option>
              ))}
            </select>
            <ChevronDownIcon className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted" />
          </div>
          <div className="hidden desktop:flex flex-wrap gap-1.5" role="tablist" aria-label="Разделы админ-панели">
            {TABS.map((item, index) => (
              <button
                key={item.id}
                id={`admin-tab-${item.id}`}
                type="button"
                role="tab"
                aria-selected={tab === item.id}
                aria-controls={`admin-panel-${item.id}`}
                tabIndex={tab === item.id ? 0 : -1}
                onClick={() => switchTab(item.id)}
                onKeyDown={(event) => handleTabKeyDown(event, index)}
                className={`min-h-11 desktop:min-h-0 desktop:h-8 px-3.5 desktop:px-3 rounded-lg text-xs font-semibold whitespace-nowrap transition-colors ${
                  tab === item.id ? 'bg-silver text-bg' : 'text-muted hover:text-silver hover:bg-panelLight/70'
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>
      </header>

      <main
        id={`admin-panel-${tab}`}
        role="tabpanel"
        aria-labelledby={`admin-tab-${tab}`}
        className="relative max-w-6xl mx-auto px-4 md:px-6 py-5 md:py-8 space-y-4"
      >
        {error && (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-3 text-xs text-danger bg-danger/10 border border-danger/30 rounded-xl px-3.5 py-2.5 leading-relaxed">
            <span className="min-w-0 flex-1">{error}</span>
            <button
              type="button"
              onClick={() => loadCurrent()}
              disabled={loading}
              className="h-11 desktop:h-8 px-3 rounded-lg border border-danger/40 text-danger hover:bg-danger/10 transition disabled:opacity-40 shrink-0"
            >
              Повторить
            </button>
          </div>
        )}

        {loading && tab === 'overview' && !overview && !error && (
          <div className="flex items-center justify-center py-20 text-silver" role="status" aria-label="Загрузка данных">
            <Spinner className="w-6 h-6" label="" />
          </div>
        )}

        {tab === 'overview' && overview && (
          <div className="space-y-4">
            <SystemStatus system={overview.system} />
            <IntegrationsStatus system={overview.system} />
            <div className="grid grid-cols-2 md:grid-cols-4 gap-2.5">
              <Stat
                label="Пользователи"
                value={num(overview.users.total)}
                hint={`+${num(overview.users.new7d)} за 7 дн. · +${num(overview.users.new30d)} за 30 дн. · ${num(overview.users.telegram)} Telegram · ${num(overview.users.admins)} админ.`}
              />
              <Stat label="Модели" value={num(overview.models.active)} hint={`${num(overview.models.deleted)} удалено · ${num(overview.models.portfolioWorks)} работ в портфолио`} />
              <Stat label="Хранилище" value={formatBytes(overview.models.storageBytes || 0)} hint="STL и детали активных моделей" />
              <Stat label="Активные ссылки" value={num(overview.models.publicLinks)} hint={`${num(overview.models.passwordLinks)} с паролем`} accent />
              <Stat label="Просмотры" value={num(overview.engagement.views)} hint={`${num(overview.engagement.visitors)} гостей`} />
              <Stat label="Скачивания" value={num(overview.engagement.downloads)} hint="STL и техкарты" />
              <Stat label="Правки" value={num(overview.engagement.comments)} hint="Видимые клиентам" />
              <Stat label="Сессии" value={num(overview.users.sessions)} hint={`${num(overview.users.blocked)} заблокировано · ${num(overview.users.verified)} email подтв.`} />
            </div>

            <div className="grid lg:grid-cols-2 gap-4">
              <Card title="Последние пользователи" subtitle="Новые аккаунты дизайнеров — нажмите, чтобы открыть в разделе пользователей">
                {overview.recentUsers.length === 0 ? (
                  <div className="text-xs text-muted">Пользователей пока нет.</div>
                ) : (
                  <div className="space-y-2">
                    {overview.recentUsers.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => openUserFromOverview(item)}
                        aria-label={`Открыть пользователя ${item.email || item.name || ''} в разделе пользователей`}
                        className="w-full min-h-11 text-left flex items-center justify-between gap-3 rounded-lg border border-border/70 bg-bg/40 px-3 py-2.5 hover:border-silver/50 hover:bg-panelLight/40 transition"
                      >
                        <div className="min-w-0">
                          <div className="text-xs text-silver font-medium truncate">{item.name || 'Без имени'}</div>
                          <div className="text-[10px] text-muted truncate">{item.email}</div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {item.isAdmin && <Badge tone="silver">админ</Badge>}
                          {item.blocked && <Badge tone="danger">блок</Badge>}
                          <span className="text-[10px] text-muted whitespace-nowrap">{formatWhen(item.createdAt)}</span>
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </Card>
              <Card title="Последние модели" subtitle="Загруженные в сервис — нажмите, чтобы открыть модели владельца">
                {overview.recentModels.length === 0 ? (
                  <div className="text-xs text-muted">Моделей пока нет.</div>
                ) : (
                  <div className="space-y-2">
                    {overview.recentModels.map((model) => (
                      <button
                        key={model.id}
                        type="button"
                        onClick={() => openModelsForOwner(model.ownerId, model.ownerName || model.ownerId)}
                        aria-label={`Открыть модели владельца ${model.ownerName || model.ownerId || ''}`}
                        className="w-full min-h-11 text-left flex items-center justify-between gap-3 rounded-lg border border-border/70 bg-bg/40 px-3 py-2.5 hover:border-silver/50 hover:bg-panelLight/40 transition"
                      >
                        <div className="min-w-0">
                          <div className="text-xs text-silver font-medium truncate">{model.name}</div>
                          <div className="text-[10px] text-muted truncate">{model.ownerName || '—'} · {formatBytes(model.size || 0)}</div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {model.deletedAt && <Badge tone="danger">удалена</Badge>}
                          <span className="text-[10px] text-muted whitespace-nowrap">{formatWhen(model.createdAt)}</span>
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </Card>
            </div>

            <Card
              title="Диагностика"
              subtitle="Служебные сведения о сервере, хранилище и очередях без ключей и секретов"
              action={
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setDiagnosticsAttempt((value) => value + 1)}
                    disabled={diagnosticsLoading}
                    className="h-11 desktop:h-9 px-3 rounded-lg border border-border text-xs text-silver hover:border-silver/50 transition disabled:opacity-40 inline-flex items-center gap-2"
                  >
                    {diagnosticsLoading && <Spinner className="w-3.5 h-3.5" label="" />}
                    Обновить
                  </button>
                  {adminEmailConfigured && (
                    <button
                      type="button"
                      onClick={testAdminEmail}
                      disabled={Boolean(diagnosticsBusy) || diagnosticsLoading}
                      className="h-11 desktop:h-9 px-3 rounded-lg border border-border text-xs text-silver hover:border-silver/50 transition disabled:opacity-40 inline-flex items-center gap-2"
                    >
                      {diagnosticsBusy === 'test-email' && <Spinner className="w-3.5 h-3.5" label="" />}
                      Тест письма
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => askConfirm({
                      title: 'Очистить просроченные данные?',
                      message: 'Удалить просроченные загрузки, временные файлы и записи с истёкшим сроком хранения? Действие необратимо.',
                      confirmLabel: 'Очистить',
                      tone: 'danger',
                      onConfirm: () => { void purgeExpired() },
                    })}
                    disabled={Boolean(diagnosticsBusy)}
                    className="h-11 desktop:h-9 px-3 rounded-lg border border-danger/40 text-xs text-danger hover:bg-danger/10 transition disabled:opacity-40 inline-flex items-center gap-2"
                  >
                    {diagnosticsBusy === 'purge' && <Spinner className="w-3.5 h-3.5" label="" />}
                    Очистить просроченные
                  </button>
                </div>
              }
            >
              {diagnosticsError && (
                <div role="alert" className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-danger/30 bg-danger/10 px-3 py-2 text-xs text-danger">
                  <span className="min-w-0 flex-1">{diagnosticsError}</span>
                  <button
                    type="button"
                    onClick={() => setDiagnosticsAttempt((value) => value + 1)}
                    disabled={diagnosticsLoading}
                    className="h-11 desktop:h-8 px-3 rounded-lg border border-danger/40 text-danger hover:bg-danger/10 transition disabled:opacity-40"
                  >
                    Повторить
                  </button>
                </div>
              )}
              {diagnosticsLoading && !diagnostics ? (
                <div className="flex items-center justify-center gap-2 py-6 text-xs text-muted" role="status">
                  <Spinner className="w-4 h-4" label="" />
                  Загружаем диагностику…
                </div>
              ) : diagnostics ? (
                <div className="space-y-3">
                  <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
                    <div className="rounded-xl border border-border bg-bg/40 px-3.5 py-3">
                      <div className="text-[10px] uppercase tracking-wider text-muted">Версия / коммит</div>
                      <div className="mt-1.5 text-xs text-silver font-semibold break-all">
                        {formatDiagnosticValue(diagVersion)}
                        {diagCommit ? <span className="text-muted font-normal"> · {formatDiagnosticValue(diagCommit)}</span> : null}
                      </div>
                    </div>
                    <div className="rounded-xl border border-border bg-bg/40 px-3.5 py-3">
                      <div className="text-[10px] uppercase tracking-wider text-muted">Аптайм</div>
                      <div className="mt-1.5 text-xs text-silver font-semibold">
                        {typeof diagUptime === 'number' ? formatDuration(diagUptime) : formatDiagnosticValue(diagUptime)}
                      </div>
                    </div>
                    <div className="rounded-xl border border-border bg-bg/40 px-3.5 py-3">
                      <div className="text-[10px] uppercase tracking-wider text-muted">БД / файлы</div>
                      <div className="mt-1.5 text-xs text-silver font-semibold break-words">
                        {diagDbText} · {diagFilesText}
                      </div>
                      <div className="mt-1 text-[10px] text-muted break-words">данные: {diagStorageText}</div>
                    </div>
                    <div className="rounded-xl border border-border bg-bg/40 px-3.5 py-3">
                      <div className="text-[10px] uppercase tracking-wider text-muted">Очереди и очистка</div>
                      <div className="mt-1.5 text-xs text-silver font-semibold break-words">
                        загрузки: {diagPendingText} · к удалению: {formatDiagnosticValue(diagDeletedDue)}
                      </div>
                    </div>
                  </div>
                  {diagIntegrationsText && (
                    <div className="rounded-xl border border-border bg-bg/40 px-3.5 py-2.5 text-[11px] text-muted leading-relaxed">
                      Интеграции: {diagIntegrationsText}
                    </div>
                  )}
                  {diagClean && (
                    <details className="rounded-xl border border-border bg-bg/40 px-3 py-2">
                      <summary className="cursor-pointer text-xs text-silver min-h-11 desktop:min-h-0 inline-flex items-center">
                        Технические детали
                      </summary>
                      <pre className="mt-2 max-h-64 overflow-auto rounded-lg bg-bg/60 p-3 text-[10px] text-muted whitespace-pre-wrap break-all">
                        {JSON.stringify(diagClean, null, 2)}
                      </pre>
                    </details>
                  )}
                </div>
              ) : (
                <div className="text-xs text-muted">Диагностические данные пока недоступны.</div>
              )}
            </Card>
          </div>
        )}

        {tab === 'analytics' && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h1 className="brand-metal-text text-xl font-bold tracking-tight">Аналитика сервиса</h1>
                <p className="text-[11px] text-muted mt-1">Активность по дням, топ моделей и дизайнеров, устройства и источники переходов гостей.</p>
              </div>
              <div className="flex gap-1.5">
                {PERIODS.map((period) => (
                  <button
                    key={period.value}
                    type="button"
                    onClick={() => selectAnalyticsPeriod(period.value)}
                    aria-pressed={days === period.value}
                    className={`min-h-11 desktop:min-h-0 desktop:h-9 px-3.5 rounded-lg text-xs font-semibold border transition-colors ${
                      days === period.value
                        ? 'bg-silver text-bg border-silver'
                        : 'border-border text-muted hover:text-silver hover:border-silver/40'
                    }`}
                  >
                    {period.label}
                  </button>
                ))}
              </div>
            </div>

            {analyticsError && (
              <div role="alert" className="flex flex-wrap items-center justify-between gap-3 text-xs text-danger bg-danger/10 border border-danger/30 rounded-xl px-3.5 py-2.5 leading-relaxed">
                <span className="min-w-0 flex-1">Не удалось загрузить аналитику: {analyticsError}</span>
                <button
                  type="button"
                  onClick={() => loadCurrent()}
                  disabled={loading}
                  className="h-11 desktop:h-8 px-3 rounded-lg border border-danger/40 text-danger hover:bg-danger/10 transition disabled:opacity-40 shrink-0"
                >
                  {loading ? 'Загружаем…' : 'Повторить'}
                </button>
              </div>
            )}

            {!analytics ? (
              analyticsError ? null : (
                <div className="flex flex-col items-center justify-center gap-2 py-16 text-silver" role="status">
                  <Spinner className="w-6 h-6" label="" />
                  <span className="text-xs text-muted">Загружаем аналитику…</span>
                </div>
              )
            ) : (
              <>
                <div className="grid grid-cols-2 md:grid-cols-5 gap-2.5">
                  <Stat label="Просмотры" value={num(analytics.totals.views)} hint={`за ${analytics.days} дн.`} />
                  <Stat label="Скачивания" value={num(analytics.totals.downloads)} hint={`за ${analytics.days} дн.`} />
                  <Stat label="Правки" value={num(analytics.totals.comments)} hint={`за ${analytics.days} дн.`} />
                  <Stat label="Новые пользователи" value={num(analytics.totals.users)} hint={`${analytics.range.from} — ${analytics.range.to}`} />
                  <Stat label="Новые модели" value={num(analytics.totals.models)} hint={`${num(analytics.totals.events)} событий за период`} />
                </div>

                <div className="grid lg:grid-cols-2 gap-4">
                  <Card title="Активность" subtitle="Просмотры, скачивания и правки по дням">
                    <LineChart series={analytics.series} lines={activityLines} title="События" />
                  </Card>
                  <Card title="Рост" subtitle="Регистрации и новые модели по дням">
                    <LineChart series={analytics.series} lines={growthLines} title="Пользователи и модели" />
                  </Card>
                </div>

                <div className="grid lg:grid-cols-2 gap-4">
                  <Card title="Топ моделей" subtitle="По просмотрам, скачиваниям и правкам">
                    {analytics.topModels.length === 0 ? (
                      <div className="text-xs text-muted">Моделей пока нет.</div>
                    ) : (
                      <div className="space-y-2">
                        {analytics.topModels.map((model, index) => (
                          <div key={model.id} className="flex items-start gap-3 rounded-lg border border-border/70 bg-bg/40 px-3 py-2.5">
                            <span className="w-6 h-6 rounded-md bg-panelLight border border-border text-[10px] font-bold text-silver flex items-center justify-center shrink-0">{index + 1}</span>
                            <div className="min-w-0 flex-1">
                              <div className="text-xs text-silver font-medium truncate">{model.name}</div>
                              <div className="text-[10px] text-muted truncate mt-0.5">{model.ownerName || '—'} · {model.ownerEmail || ''} · {formatBytes(model.storageBytes || 0)}</div>
                            </div>
                            <div className="text-right text-[10px] text-muted leading-relaxed shrink-0 tabular-nums">
                              <div><EyeIcon className="inline w-3 h-3 mr-1" />{num(model.views)}</div>
                              <div>{num(model.downloads)} скач. · {num(model.comments)} прав.</div>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </Card>
                  <div className="space-y-4">
                    <Card title="Топ дизайнеров" subtitle="По активности моделей">
                      {analytics.topDesigners.length === 0 ? (
                        <div className="text-xs text-muted">Пока нет данных.</div>
                      ) : (
                        <div className="space-y-2">
                          {analytics.topDesigners.map((designer) => (
                            <div key={designer.id} className="flex items-center justify-between gap-3 rounded-lg border border-border/70 bg-bg/40 px-3 py-2">
                              <div className="min-w-0">
                                <div className="text-xs text-silver font-medium truncate">{designer.name || 'Без имени'}</div>
                                <div className="text-[10px] text-muted truncate">{designer.email}</div>
                              </div>
                              <div className="text-[10px] text-muted text-right shrink-0 tabular-nums">
                                {num(designer.models)} мод. · {num(designer.views)} просм.
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </Card>
                    <div className="grid sm:grid-cols-2 gap-4">
                      <Card title="Устройства гостей">
                        <BarList
                          items={analytics.devices.map((item) => ({
                            label: { mobile: 'Телефоны', tablet: 'Планшеты', desktop: 'Компьютеры', bot: 'Боты', other: 'Другое' }[item.device] || item.device,
                            count: item.count,
                          }))}
                          labelKey="label"
                          valueKey="count"
                          emptyText="Гостей пока нет"
                        />
                      </Card>
                      <Card title="Источники переходов">
                        <BarList items={analytics.referrers} labelKey="source" valueKey="count" emptyText="Гостей пока нет" />
                      </Card>
                    </div>
                  </div>
                </div>
              </>
            )}
          </div>
        )}

        {tab === 'users' && (
          <div className="space-y-4">
            <Card
              title="Пользователи"
              subtitle="Блокировка завершает сессии и запрещает вход. Себя и админов — нельзя."
              action={
                <form onSubmit={applyUsersSearch} className="flex items-center gap-2 w-full sm:w-auto">
                  <div className="relative flex-1 sm:w-56">
                    <SearchIcon className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted" />
                    <input
                      value={usersQueryInput}
                      onChange={(event) => setUsersQueryInput(event.target.value)}
                      placeholder="Email, имя или ID"
                      aria-label="Поиск пользователей по email, имени или ID"
                      className={`w-full h-11 desktop:h-9 bg-bg border border-border rounded-lg pl-9 ${usersQueryInput ? 'pr-11' : 'pr-3'} text-base desktop:text-xs text-text placeholder:text-muted/60 outline-none focus:border-silver/60 transition`}
                    />
                    {usersQueryInput && (
                      <button
                        type="button"
                        onClick={() => setUsersQueryInput('')}
                        aria-label="Очистить поле поиска пользователей"
                        className="absolute right-0 top-1/2 -translate-y-1/2 w-11 h-11 desktop:w-9 desktop:h-9 rounded-lg text-muted hover:text-silver flex items-center justify-center"
                      >
                        <CloseIcon />
                      </button>
                    )}
                  </div>
                  <button type="submit" className="h-11 desktop:h-9 px-3.5 rounded-lg bg-silver text-bg text-xs font-semibold hover:opacity-90 transition shrink-0">
                    Найти
                  </button>
                  {(usersQuery || usersQueryInput) && (
                    <button
                      type="button"
                      onClick={clearUsersSearch}
                      className="h-11 desktop:h-9 px-2.5 rounded-lg border border-border text-xs text-muted hover:text-silver hover:border-silver/50 transition shrink-0"
                    >
                      Сброс
                    </button>
                  )}
                </form>
              }
            >
              <div className="mb-3 flex flex-wrap gap-1.5" role="group" aria-label="Фильтр пользователей">
                {USER_FILTERS.map((filter) => {
                  const count = usersData?.segments?.[filter.key]
                  const active = usersFilter === filter.key
                  return (
                    <button
                      key={filter.key}
                      type="button"
                      onClick={() => selectUsersFilter(filter.key)}
                      aria-pressed={active}
                      className={`min-h-11 desktop:min-h-0 desktop:h-8 px-3 rounded-lg border text-xs font-medium transition-colors inline-flex items-center gap-1.5 ${
                        active
                          ? 'bg-silver text-bg border-silver'
                          : 'border-border text-muted hover:text-silver hover:border-silver/40'
                      }`}
                    >
                      {filter.label}
                      {count !== undefined && count !== null && (
                        <span className={`text-[10px] tabular-nums ${active ? 'text-bg/70' : 'text-muted/80'}`}>{num(count)}</span>
                      )}
                    </button>
                  )
                })}
              </div>

              {usersData && usersData.users.length > 0 && (
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <label className="flex items-center gap-2.5 min-h-11 cursor-pointer select-none text-xs text-muted">
                    <input
                      type="checkbox"
                      checked={allVisibleSelected}
                      onChange={toggleSelectAllVisible}
                      disabled={loading || visibleSelectableIds.length === 0}
                      className="w-6 h-6 accent-silver shrink-0"
                    />
                    Выбрать всех на странице
                  </label>
                  {selectedUserIds.length > 0 && (
                    <div className="flex flex-wrap items-center gap-2 rounded-xl border border-silver/30 bg-silver/[0.06] px-3 py-2">
                      <span className="text-[11px] text-silver whitespace-nowrap">
                        Выбрано: <span className="font-semibold">{num(selectedUserIds.length)}</span>
                      </span>
                      <button
                        type="button"
                        onClick={() => confirmBulkAction('revoke_sessions')}
                        disabled={Boolean(bulkBusy) || bulkEligibleUsers('revoke_sessions').length === 0}
                        className="h-11 desktop:h-8 px-3 rounded-lg border border-border text-xs text-silver hover:border-silver/50 transition disabled:opacity-40 inline-flex items-center gap-1.5"
                      >
                        {bulkBusy === 'revoke_sessions' && <Spinner className="w-3.5 h-3.5" label="" />}
                        Завершить сессии
                      </button>
                      <button
                        type="button"
                        onClick={() => confirmBulkAction('block')}
                        disabled={Boolean(bulkBusy) || bulkEligibleUsers('block').length === 0}
                        className="h-11 desktop:h-8 px-3 rounded-lg border border-danger/40 text-xs text-danger hover:bg-danger/10 transition disabled:opacity-40 inline-flex items-center gap-1.5"
                      >
                        {bulkBusy === 'block' && <Spinner className="w-3.5 h-3.5" label="" />}
                        Заблокировать
                      </button>
                      <button
                        type="button"
                        onClick={() => confirmBulkAction('unblock')}
                        disabled={Boolean(bulkBusy) || bulkEligibleUsers('unblock').length === 0}
                        className="h-11 desktop:h-8 px-3 rounded-lg border border-emerald-400/40 text-xs text-emerald-300 hover:bg-emerald-400/10 transition disabled:opacity-40 inline-flex items-center gap-1.5"
                      >
                        {bulkBusy === 'unblock' && <Spinner className="w-3.5 h-3.5" label="" />}
                        Разблокировать
                      </button>
                      <button
                        type="button"
                        onClick={() => setSelectedUserIds([])}
                        disabled={Boolean(bulkBusy)}
                        className="h-11 desktop:h-8 px-2 rounded-lg text-[11px] text-muted hover:text-silver transition disabled:opacity-40"
                      >
                        Снять выбор
                      </button>
                    </div>
                  )}
                </div>
              )}

              {!usersData ? (
                loading ? (
                  <div className="flex justify-center py-10" role="status" aria-label="Загрузка пользователей"><Spinner className="w-5 h-5 text-silver" label="" /></div>
                ) : (
                  <div className="text-xs text-muted py-6 text-center" role="alert">Не удалось загрузить пользователей. Нажмите «Повторить» выше.</div>
                )
              ) : usersData.users.length === 0 ? (
                <div className="text-xs text-muted py-6 text-center">Пользователи не найдены.</div>
              ) : (
                <div className="space-y-2">
                  {usersData.users.map((item) => {
                    const isSelf = item.id === user?.id
                    const locked = item.isAdmin || isSelf
                    return (
                      <div key={item.id} className={`rounded-xl border bg-bg/40 p-3 space-y-2.5 ${selectedUserIds.includes(item.id) ? 'border-silver/50 bg-silver/[0.04]' : 'border-border'}`}>
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="flex items-start gap-2.5 min-w-0">
                            <label className="flex items-center justify-center w-11 h-11 -m-2 shrink-0 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={selectedUserIds.includes(item.id)}
                                onChange={() => toggleUserSelected(item.id)}
                                disabled={Boolean(bulkBusy) || locked}
                                aria-label={`Выбрать пользователя ${item.email || item.name || item.id}`}
                                className="w-6 h-6 accent-silver disabled:opacity-40"
                              />
                            </label>
                            <span className="w-9 h-9 rounded-full bg-panelLight border border-border flex items-center justify-center text-xs font-bold text-silver uppercase shrink-0">
                              {(item.name || item.email || '?').trim().charAt(0)}
                            </span>
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="text-sm text-silver font-semibold truncate max-w-[220px]">{item.name || 'Без имени'}</span>
                                {item.isAdmin && <Badge tone="silver">{item.isOwner ? 'владелец' : 'админ'}</Badge>}
                                {item.isDemo && <Badge tone="gold">демо</Badge>}
                                {item.blocked && <Badge tone="danger">заблокирован</Badge>}
                                {item.emailVerified ? <Badge tone="green">email ✓</Badge> : <Badge tone="muted">email не подтв.</Badge>}
                                {item.twoFactorEnabled ? <Badge tone="green">2FA</Badge> : <Badge tone="muted">без 2FA</Badge>}
                                {item.telegramLinked && <Badge tone="gold">Telegram</Badge>}
                                {isSelf && <Badge tone="muted">это вы</Badge>}
                              </div>
                              <div className="text-[11px] text-muted break-all mt-0.5">{item.email}</div>
                              <div className="text-[10px] text-muted mt-1 leading-relaxed">
                                Моделей: {num(item.modelsCount)} · {formatBytes(item.storageBytes || 0)} · просмотров: {num(item.views)} · правок: {num(item.comments)} · сессий: {num(item.sessionsCount)} · создан: {formatWhen(item.createdAt)}
                              </div>
                              {item.blocked && (
                                <div className="text-[10px] text-danger/90 mt-1 leading-relaxed">
                                  Заблокирован: {formatWhen(item.blockedAt)}
                                  {item.blockedReason ? ` · Причина: ${item.blockedReason}` : ''}
                                </div>
                              )}
                            </div>
                          </div>
                          <div className="flex flex-wrap items-center gap-2">
                            <a
                              href={`/p/${encodeURIComponent(item.id)}`}
                              target="_blank"
                              rel="noreferrer"
                              title={`Открыть профиль ${item.email}`}
                              aria-label={`Открыть профиль ${item.email || item.name || 'пользователя'} в новой вкладке`}
                              className="h-11 desktop:h-9 px-3 rounded-lg border border-border text-xs desktop:text-[11px] text-silver hover:border-silver/50 transition inline-flex items-center"
                            >
                              Профиль
                            </a>
                            <button
                              type="button"
                              onClick={() => openModelsForOwner(item.id, item.name ? `${item.name} · ${item.email}` : item.email)}
                              aria-label={`Открыть модели пользователя ${item.email}`}
                              className="h-11 desktop:h-9 px-3 rounded-lg border border-border text-xs desktop:text-[11px] text-silver hover:border-silver/50 transition inline-flex items-center"
                            >
                              Модели ({num(item.modelsCount)})
                            </button>
                            {!item.isAdmin && (
                              <button
                                type="button"
                                disabled={Boolean(busy) || item.blocked || item.isDemo || !item.emailVerified}
                                title={item.isDemo
                                  ? 'Демо-аккаунт защищён'
                                  : (!item.emailVerified ? 'Сначала подтвердите email пользователя' : undefined)}
                                onClick={() => addAdminByEmail(item.email, 'user')}
                                aria-label={`Назначить администратором ${item.email}`}
                                className="h-11 desktop:h-9 px-3 rounded-lg border border-silver/40 bg-silver/10 text-xs desktop:text-[11px] text-silver hover:bg-silver/20 hover:border-silver/70 transition disabled:opacity-40"
                              >
                                {busy === `user:add:${item.email}` ? <Spinner className="w-3.5 h-3.5" label="" /> : 'Сделать админом'}
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={Boolean(busy) || locked}
                              onClick={() => askConfirm({
                                title: 'Завершить сессии?',
                                message: `Завершить все сессии пользователя ${item.email}? Все его устройства потребуют повторный вход.`,
                                confirmLabel: 'Завершить сессии',
                                onConfirm: () => runAction(`revoke:${item.id}`, () => api.adminRevokeSessions(item.id), `Сессии пользователя ${item.email} завершены`),
                              })}
                              aria-label={`Завершить сессии пользователя ${item.email}`}
                              className="h-11 desktop:h-9 px-3 rounded-lg border border-border text-xs desktop:text-[11px] text-silver hover:border-silver/50 transition disabled:opacity-40"
                            >
                              {busy === `revoke:${item.id}` ? <Spinner className="w-3.5 h-3.5" label="" /> : 'Завершить сессии'}
                            </button>
                            <button
                              type="button"
                              disabled={Boolean(busy) || locked || item.isDemo}
                              title={item.isDemo ? 'Демо-аккаунт защищён от блокировки' : undefined}
                              onClick={() => {
                                if (item.blocked) {
                                  askConfirm({
                                    title: 'Разблокировать пользователя?',
                                    message: `Разблокировать ${item.email}? Пользователь снова сможет входить в аккаунт и открывать свои публичные ссылки.`,
                                    confirmLabel: 'Разблокировать',
                                    tone: 'silver',
                                    onConfirm: () => runAction(
                                      `block:${item.id}`,
                                      () => api.adminBlockUser(item.id, { blocked: false, reason: '' }),
                                      `Пользователь ${item.email} разблокирован`,
                                    ),
                                  })
                                } else {
                                  openBlockDialogForUser(item)
                                }
                              }}
                              aria-label={item.blocked ? `Разблокировать ${item.email}` : `Заблокировать ${item.email}`}
                              className={`h-11 desktop:h-9 px-3 rounded-lg border text-xs desktop:text-[11px] transition disabled:opacity-40 ${
                                item.blocked
                                  ? 'border-emerald-400/40 text-emerald-300 hover:bg-emerald-400/10'
                                  : 'border-danger/40 text-danger hover:bg-danger/10'
                              }`}
                            >
                              {busy === `block:${item.id}` ? <Spinner className="w-3.5 h-3.5" label="" /> : item.blocked ? 'Разблокировать' : 'Заблокировать'}
                            </button>
                          </div>
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}
              {usersData && (
                <div className="mt-4">
                  <Pagination page={usersData.page} pages={usersData.pages} total={usersData.total} onChange={setUsersPage} disabled={loading} />
                </div>
              )}
            </Card>
          </div>
        )}

        {tab === 'models' && (
          <div className="space-y-4">
            <Card
              title="Модели"
              subtitle="Отзыв ссылки закрывает доступ; удаление убирает файлы из хранилища."
              action={
                <form onSubmit={applyModelsSearch} className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
                  <div className="relative flex-1 sm:w-52">
                    <SearchIcon className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted" />
                    <input
                      value={modelsQueryInput}
                      onChange={(event) => setModelsQueryInput(event.target.value)}
                      placeholder="Название, файл, владелец"
                      aria-label="Поиск моделей по названию, файлу или владельцу"
                      className="w-full h-11 desktop:h-9 bg-bg border border-border rounded-lg pl-9 pr-3 text-base desktop:text-xs text-text placeholder:text-muted/60 outline-none focus:border-silver/60 transition"
                    />
                  </div>
                  <button type="submit" className="h-11 desktop:h-9 px-3.5 rounded-lg bg-silver text-bg text-xs font-semibold hover:opacity-90 transition shrink-0">
                    Найти
                  </button>
                </form>
              }
            >
              {modelsOwnerFilter && (
                <div className="mb-3 flex min-w-0">
                  <div className="flex w-full min-w-0 items-center justify-between gap-2 rounded-xl border border-silver/40 bg-silver/10 px-3 py-2 text-[11px] text-silver sm:w-auto sm:max-w-full sm:rounded-full sm:py-1">
                    <span className="min-w-0 break-words leading-snug">
                      Владелец: {modelsOwnerFilter.label}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setModelsOwnerFilter(null)
                        setModelsPage(1)
                      }}
                      aria-label="Сбросить фильтр по владельцу"
                      className="inline-flex shrink-0 self-center min-h-11 desktop:min-h-6 items-center justify-center whitespace-nowrap rounded-lg border border-border px-3 sm:px-2 sm:rounded-full text-[10px] text-muted transition-colors hover:border-silver/40 hover:text-silver"
                    >
                      × Сбросить
                    </button>
                  </div>
                </div>
              )}
              <label className="mb-3 inline-flex items-center gap-2.5 min-h-11 desktop:min-h-0 cursor-pointer select-none text-xs text-muted">
                <input
                  type="checkbox"
                  checked={includeDeleted}
                  onChange={(event) => { setIncludeDeleted(event.target.checked); setModelsPage(1) }}
                  className="w-6 h-6 desktop:w-4 desktop:h-4 accent-silver"
                />
                Показывать удалённые
              </label>

              {!modelsData ? (
                loading ? (
                  <div className="flex justify-center py-10" role="status" aria-label="Загрузка моделей"><Spinner className="w-5 h-5 text-silver" label="" /></div>
                ) : (
                  <div className="text-xs text-muted py-6 text-center" role="alert">Не удалось загрузить модели. Нажмите «Повторить» выше.</div>
                )
              ) : modelsData.models.length === 0 ? (
                <div className="text-xs text-muted py-6 text-center">Модели не найдены.</div>
              ) : (
                <div className="space-y-2">
                  {modelsData.models.map((model) => (
                    <div key={model.id} className="rounded-xl border border-border bg-bg/40 p-3 space-y-2.5">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-sm text-silver font-semibold truncate max-w-[260px]">{model.name}</span>
                            {model.shareAlive && <Badge tone="green">ссылка активна</Badge>}
                            {model.shareAlive && model.shareHasPassword && <Badge tone="gold">пароль</Badge>}
                            {model.shareAlive && model.shareDownloadsDisabled && <Badge tone="muted">без скачивания</Badge>}
                            {model.demoProtected && <Badge tone="gold">демо</Badge>}
                            {model.deletedAt && <Badge tone="danger">удалена</Badge>}
                            {Array.isArray(model.tags) && model.tags.slice(0, 6).map((tag, index) => {
                              const label = typeof tag === 'string' ? tag : (tag?.name || tag?.label || '')
                              return label ? <Badge key={`${label}-${index}`} tone="muted">{label}</Badge> : null
                            })}
                          </div>
                          <div className="text-[11px] text-muted mt-1 break-all">
                            {model.ownerName || '—'} · {model.ownerEmail || '—'}
                          </div>
                          <div className="text-[10px] text-muted mt-1 leading-relaxed">
                            {model.fileName} · {formatBytes(model.size || 0)} · деталей: {num(model.partsCount)} · просмотров: {num(model.counts?.views)} · скачиваний: {num(model.counts?.downloads)} · правок: {num(model.counts?.comments)} · гостей: {num(model.counts?.visitors)} · создана: {formatWhen(model.createdAt)}
                          </div>
                          {model.deletedAt && <div className="text-[10px] text-danger/80 mt-1">Удалена: {formatWhen(model.deletedAt)}</div>}
                        </div>
                        {!model.deletedAt && (
                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              disabled={Boolean(busy)}
                              onClick={() => openModelPreview(model)}
                              title="Открыть модель как по публичной ссылке (в новой вкладке)"
                              aria-label={`Открыть предпросмотр модели «${model.name}» в новой вкладке`}
                              className="h-11 desktop:h-9 px-3 rounded-lg bg-silver text-bg text-xs desktop:text-[11px] font-semibold hover:opacity-90 transition disabled:opacity-40 inline-flex items-center gap-1.5"
                            >
                              {busy === `preview:${model.id}` ? <Spinner className="w-3.5 h-3.5" label="" /> : <EyeIcon className="w-3.5 h-3.5" />}
                              Открыть
                            </button>
                            <button
                              type="button"
                              disabled={Boolean(busy) || !model.shareAlive || model.demoProtected}
                              title={model.demoProtected ? 'Демо-модель защищена' : undefined}
                              onClick={() => askConfirm({
                                title: 'Отозвать публичную ссылку?',
                                message: `Отозвать публичную ссылку модели «${model.name}»? Она сразу перестанет открываться у всех клиентов.`,
                                confirmLabel: 'Отозвать ссылку',
                                onConfirm: () => runAction(`revoke-link:${model.id}`, () => api.adminRevokeModelLink(model.id), 'Публичная ссылка отозвана'),
                              })}
                              aria-label={`Отозвать публичную ссылку модели «${model.name}»`}
                              className="h-11 desktop:h-9 px-3 rounded-lg border border-border text-xs desktop:text-[11px] text-silver hover:border-silver/50 transition disabled:opacity-40 inline-flex items-center gap-1.5"
                            >
                              {busy === `revoke-link:${model.id}` ? <Spinner className="w-3.5 h-3.5" label="" /> : <LinkIcon className="w-3.5 h-3.5" />}
                              Отозвать ссылку
                            </button>
                            <button
                              type="button"
                              disabled={Boolean(busy) || model.demoProtected}
                              title={model.demoProtected ? 'Демо-модель защищена и восстанавливается при запуске' : undefined}
                              onClick={() => askConfirm({
                                title: 'Удалить модель?',
                                message: `Удалить модель «${model.name}» вместе с STL и файлами деталей? Действие необратимо.`,
                                confirmLabel: 'Удалить модель',
                                onConfirm: () => runAction(`delete-model:${model.id}`, () => api.adminDeleteModel(model.id), `Модель «${model.name}» удалена`),
                              })}
                              aria-label={`Удалить модель «${model.name}»`}
                              className="h-11 desktop:h-9 px-3 rounded-lg border border-danger/40 text-xs desktop:text-[11px] text-danger hover:bg-danger/10 transition disabled:opacity-40 inline-flex items-center gap-1.5"
                            >
                              {busy === `delete-model:${model.id}` ? <Spinner className="w-3.5 h-3.5" label="" /> : <TrashIcon className="w-3.5 h-3.5" />}
                              Удалить
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
              {modelsData && (
                <div className="mt-4">
                  <Pagination page={modelsData.page} pages={modelsData.pages} total={modelsData.total} onChange={setModelsPage} disabled={loading} />
                </div>
              )}
            </Card>
          </div>
        )}

        {tab === 'admins' && (
          <div className="space-y-4">
            <Card
              title="Администраторы"
              subtitle="Владелец сервиса назначается в настройках сервера и защищён от снятия. Остальных администраторов можно добавлять и снимать — права действуют сразу."
            >
              <div className="flex items-start gap-3 rounded-lg border border-silver/20 bg-silver/[0.04] px-3 py-2.5 text-[11px] text-muted leading-relaxed mb-4">
                <ShieldIcon className="w-4 h-4 text-silver shrink-0 mt-0.5" />
                <span>
                  Добавить можно только зарегистрированного пользователя с подтверждённым email; владельца и себя снять нельзя.{' '}
                  {ownerAdminEmails.length > 0
                    ? `Владелец: ${ownerAdminEmails.join(', ')}.`
                    : 'Владелец задаётся в настройках сервера.'}
                  {ownerActiveValue !== null && (
                    <> Статус владельца: {ownerActiveValue ? 'активен' : 'неактивен'}.</>
                  )}
                </span>
              </div>

              <form
                onSubmit={(event) => {
                  event.preventDefault()
                  addAdminByEmail(adminEmailInput, 'tab')
                }}
                className="flex flex-col sm:flex-row gap-2 mb-4"
              >
                <input
                  type="email"
                  value={adminEmailInput}
                  onChange={(event) => setAdminEmailInput(event.target.value)}
                  placeholder="email пользователя"
                  aria-label="Email нового администратора"
                  autoComplete="off"
                  className="w-full sm:flex-1 sm:w-auto h-11 desktop:h-10 bg-bg border border-border rounded-lg px-3.5 text-base desktop:text-sm text-text placeholder:text-muted/60 outline-none focus:border-silver/60 transition"
                />
                <button
                  type="submit"
                  disabled={Boolean(busy) || !adminEmailInput.trim()}
                  className="h-11 desktop:h-10 px-4 rounded-lg bg-silver text-bg text-xs font-semibold hover:opacity-90 transition disabled:opacity-40 inline-flex items-center justify-center gap-1.5 shrink-0"
                >
                  {String(busy).startsWith('tab:add:') ? <Spinner className="w-3.5 h-3.5" label="" /> : null}
                  Назначить админом
                </button>
              </form>

              {!adminsData ? (
                loading ? (
                  <div className="flex justify-center py-10" role="status" aria-label="Загрузка администраторов"><Spinner className="w-5 h-5 text-silver" label="" /></div>
                ) : (
                  <div className="text-xs text-muted py-6 text-center" role="alert">Не удалось загрузить администраторов. Нажмите «Повторить» выше.</div>
                )
              ) : adminsData.admins.length === 0 ? (
                <div className="text-xs text-muted py-6 text-center">Администраторов пока нет.</div>
              ) : (
                <div className="space-y-2">
                  {adminsData.admins.map((item) => (
                    <div key={item.id} className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-border bg-bg/40 p-3">
                      <div className="flex items-start gap-2.5 min-w-0">
                        <span className={`w-9 h-9 rounded-full border flex items-center justify-center text-xs font-bold uppercase shrink-0 ${
                          item.isOwner ? 'bg-[#D4AF37]/15 border-[#D4AF37]/40 text-[#E2C275]' : 'bg-panelLight border-border text-silver'
                        }`}>
                          {(item.name || item.email || '?').trim().charAt(0)}
                        </span>
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-sm text-silver font-semibold truncate max-w-[220px]">{item.name || 'Без имени'}</span>
                            {item.isOwner && <Badge tone="gold">владелец</Badge>}
                            {!item.isOwner && <Badge tone="silver">админ</Badge>}
                            {item.isSelf && <Badge tone="muted">это вы</Badge>}
                            {item.twoFactorEnabled ? <Badge tone="green">2FA</Badge> : <Badge tone="danger">без 2FA</Badge>}
                            <Badge tone="muted">сессий: {num(item.sessionsCount)}</Badge>
                            {item.isOwner && typeof item.ownerActive === 'boolean' && (
                              <Badge tone={item.ownerActive ? 'green' : 'muted'}>
                                {item.ownerActive ? 'активен' : 'неактивен'}
                              </Badge>
                            )}
                          </div>
                          <div className="text-[11px] text-muted break-all mt-0.5">{item.email}</div>
                          <div className="text-[10px] text-muted mt-1">В аккаунте с {formatWhen(item.createdAt)}</div>
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        {item.removable ? (
                          <button
                            type="button"
                            disabled={Boolean(busy)}
                            onClick={() => askConfirm({
                              title: 'Снять с роли администратора?',
                              message: `Снять ${item.email} с роли администратора? Доступ к панели закроется сразу.`,
                              confirmLabel: 'Снять роль',
                              onConfirm: () => runAction(
                                `admin-remove:${item.id}`,
                                () => api.adminRemoveAdmin(item.id),
                                `Пользователь ${item.email} больше не администратор`,
                              ),
                            })}
                            aria-label={`Снять роль администратора с ${item.email}`}
                            className="h-11 desktop:h-9 px-3 rounded-lg border border-danger/40 text-xs desktop:text-[11px] text-danger hover:bg-danger/10 transition disabled:opacity-40 inline-flex items-center gap-1.5"
                          >
                            {busy === `admin-remove:${item.id}` ? <Spinner className="w-3.5 h-3.5" label="" /> : <TrashIcon className="w-3.5 h-3.5" />}
                            Снять
                          </button>
                        ) : (
                          <span className="text-[10px] text-muted px-1">
                            {item.isOwner ? 'защищён' : 'нельзя снять себя'}
                          </span>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </Card>
          </div>
        )}

        {tab === 'audit' && (
          <div className="space-y-4">
            <Card
              title="Безопасность админки"
              subtitle="Владелец сервиса назначается в настройках сервера и не может быть снят или заблокирован. Остальных администраторов можно добавлять и снимать; доступ защищён проверкой входа и ограничением частоты запросов. Пароли, токены и ключи хранилищ в админку не передаются."
            >
              <div className="flex items-start gap-3 rounded-lg border border-silver/20 bg-silver/[0.04] px-3 py-2.5 text-[11px] text-muted leading-relaxed">
                <ShieldIcon className="w-4 h-4 text-silver shrink-0 mt-0.5" />
                <span>Каждое изменяющее действие записывается в журнал: кто, что, когда и IP-адрес. Блокировка пользователя сразу завершает его сессии и закрывает живые подключения.</span>
              </div>
            </Card>
            <Card
              title="Журнал действий администраторов и события безопасности"
              subtitle="Фильтры применяются к списку и экспорту CSV. В журнале хранятся последние 5000 записей."
              action={
                <button
                  type="button"
                  onClick={exportAuditCsv}
                  disabled={auditExportBusy || loading}
                  className="h-11 desktop:h-9 px-3.5 rounded-lg border border-border text-xs text-silver hover:border-silver/50 transition disabled:opacity-40 inline-flex items-center gap-2"
                >
                  {auditExportBusy ? <Spinner className="w-3.5 h-3.5" label="" /> : <DownloadIcon className="w-3.5 h-3.5" />}
                  Экспорт CSV
                </button>
              }
            >
              <form onSubmit={applyAuditFilters} className="mb-4 space-y-2.5">
                <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                  <label className="block">
                    <span className="block text-[10px] text-muted mb-1">Действие</span>
                    <select
                      value={auditActionInput}
                      onChange={(event) => setAuditActionInput(event.target.value)}
                      className="w-full h-11 desktop:h-9 bg-bg border border-border rounded-lg px-3 text-base desktop:text-xs text-text outline-none focus:border-silver/60"
                    >
                      <option value="">Все действия</option>
                      {Object.entries(ACTION_LABELS).map(([value, label]) => (
                        <option key={value} value={value}>{label}</option>
                      ))}
                    </select>
                  </label>
                  <label className="block">
                    <span className="block text-[10px] text-muted mb-1">Поиск</span>
                    <input
                      value={auditQueryInput}
                      onChange={(event) => setAuditQueryInput(event.target.value)}
                      placeholder="Email, объект или действие"
                      aria-label="Поиск по журналу"
                      className="w-full h-11 desktop:h-9 bg-bg border border-border rounded-lg px-3 text-base desktop:text-xs text-text placeholder:text-muted/60 outline-none focus:border-silver/60"
                    />
                  </label>
                  <label className="block">
                    <span className="block text-[10px] text-muted mb-1">С даты</span>
                    <input
                      type="date"
                      value={auditFromInput}
                      onChange={(event) => setAuditFromInput(event.target.value)}
                      className="w-full h-11 desktop:h-9 bg-bg border border-border rounded-lg px-3 text-base desktop:text-xs text-text outline-none focus:border-silver/60"
                    />
                  </label>
                  <label className="block">
                    <span className="block text-[10px] text-muted mb-1">По дату</span>
                    <input
                      type="date"
                      value={auditToInput}
                      onChange={(event) => setAuditToInput(event.target.value)}
                      className="w-full h-11 desktop:h-9 bg-bg border border-border rounded-lg px-3 text-base desktop:text-xs text-text outline-none focus:border-silver/60"
                    />
                  </label>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="submit"
                    className="h-11 desktop:h-9 px-3.5 rounded-lg bg-silver text-bg text-xs font-semibold hover:opacity-90 transition"
                  >
                    Применить
                  </button>
                  <button
                    type="button"
                    onClick={resetAuditFilters}
                    disabled={!auditActionInput && !auditQueryInput && !auditFromInput && !auditToInput && !auditFilters.action && !auditFilters.q && !auditFilters.from && !auditFilters.to}
                    className="h-11 desktop:h-9 px-3 rounded-lg border border-border text-xs text-muted hover:text-silver hover:border-silver/50 transition disabled:opacity-40"
                  >
                    Сбросить
                  </button>
                  <span className="text-[10px] text-muted leading-relaxed">
                    Экспорт учитывает выбранные фильтры. Записи старше лимита журнала не сохраняются.
                  </span>
                </div>
              </form>
              {!auditData ? (
                loading ? (
                  <div className="flex justify-center py-10" role="status" aria-label="Загрузка журнала"><Spinner className="w-5 h-5 text-silver" label="" /></div>
                ) : (
                  <div className="text-xs text-muted py-6 text-center" role="alert">Не удалось загрузить журнал. Нажмите «Повторить» выше.</div>
                )
              ) : auditData.entries.length === 0 ? (
                <div className="text-xs text-muted py-6 text-center">Записей нет — измените фильтры или дождитесь действий пользователей и администраторов.</div>
              ) : (
                <div className="space-y-2">
                  {auditData.entries.map((entry) => {
                    const metaRows = formatAuditMeta(entry.meta)
                    const targetLabel = entry.targetType
                      ? `${TARGET_TYPE_LABELS[entry.targetType] || 'Объект'}${entry.targetLabel ? `: ${entry.targetLabel}` : entry.targetId ? `: ${entry.targetId}` : ''}`
                      : (entry.targetLabel || entry.targetId || '')
                    const actor = entry.adminEmail || (String(entry.action || '').startsWith('auth.') || entry.targetType === 'user' ? 'Пользователь' : 'Система')
                    return (
                      <div key={entry.id} className="rounded-lg border border-border/70 bg-bg/40 px-3 py-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="text-xs text-silver font-medium">{actionLabel(entry.action)}</div>
                          <div className="text-[10px] text-muted whitespace-nowrap">{formatWhen(entry.at)}</div>
                        </div>
                        <div className="text-[10px] text-muted mt-1 break-all">
                          {actor}
                          {targetLabel ? ` · ${targetLabel}` : ''}
                          {entry.ip ? ` · IP-адрес ${entry.ip}` : ''}
                        </div>
                        {metaRows.length > 0 && (
                          <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-[10px] text-muted/90">
                            {metaRows.map((item) => (
                              <span key={item.key} className="break-all">
                                <span className="text-muted">{item.label}:</span> <span className="text-silver/80">{item.display}</span>
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    )
                  })}
                </div>
              )}
              {auditData && (
                <div className="mt-4">
                  <Pagination page={auditData.page} pages={auditData.pages} total={auditData.total} onChange={setAuditPage} disabled={loading} />
                </div>
              )}
            </Card>
          </div>
        )}
      </main>
      <ConfirmDialog
        open={Boolean(confirmDialog)}
        title={confirmDialog?.title}
        message={confirmDialog?.message}
        confirmLabel={confirmDialog?.confirmLabel}
        tone={confirmDialog?.tone}
        onConfirm={() => {
          const action = confirmDialog?.onConfirm
          setConfirmDialog(null)
          action?.()
        }}
        onClose={() => setConfirmDialog(null)}
      />
      <Modal
        open={Boolean(blockDialog)}
        onClose={blockSubmitting || bulkBusy === 'block' ? undefined : closeBlockDialog}
        title={blockDialog?.mode === 'bulk' ? 'Заблокировать выбранных пользователей?' : 'Заблокировать пользователя?'}
        width="max-w-md"
        busy={blockSubmitting || bulkBusy === 'block'}
        footer={
          <div className="flex gap-2">
            <button
              type="button"
              onClick={submitBlockDialog}
              disabled={blockSubmitting || bulkBusy === 'block'}
              className="flex-1 h-11 rounded-lg bg-danger text-white text-sm font-semibold hover:opacity-90 transition disabled:opacity-50 inline-flex items-center justify-center gap-2"
            >
              {(blockSubmitting || bulkBusy === 'block') && <Spinner className="w-4 h-4" label="" />}
              {blockDialog?.mode === 'bulk'
                ? `Заблокировать (${blockDialog?.ids?.length || 0})`
                : 'Заблокировать'}
            </button>
            <button
              type="button"
              onClick={closeBlockDialog}
              disabled={blockSubmitting || bulkBusy === 'block'}
              className="h-11 px-4 rounded-lg border border-border text-silver text-sm hover:border-silver/50 transition disabled:opacity-40"
            >
              Отмена
            </button>
          </div>
        }
      >
        <div className="space-y-3">
          <p className="text-sm text-muted leading-relaxed">
            {blockDialog?.mode === 'bulk'
              ? `${userCountLabel(blockDialog?.ids?.length || 0)} будут заблокированы. Все их сессии завершатся, а публичные ссылки перестанут открываться.`
              : `Заблокировать ${blockDialog?.email || 'пользователя'}? Пользователь потеряет доступ к аккаунту, все его сессии будут завершены, а публичные ссылки этого пользователя перестанут открываться.`}
          </p>
          <label className="block">
            <span className="block text-[11px] uppercase tracking-wider text-muted mb-1.5">
              Причина блокировки (необязательно)
            </span>
            <textarea
              value={blockReason}
              onChange={(event) => {
                setBlockReason(event.target.value.slice(0, 200))
                if (blockError) setBlockError('')
              }}
              rows={3}
              maxLength={200}
              placeholder="Например: нарушение правил сервиса"
              className="w-full bg-bg border border-border rounded-lg px-3.5 py-2.5 text-base desktop:text-sm text-text placeholder:text-muted/60 outline-none focus:border-danger/60 focus:ring-1 focus:ring-danger/20 transition resize-y"
            />
            <span className="block text-[10px] text-muted mt-1 text-right">{blockReason.length}/200</span>
          </label>
          {blockError && (
            <div role="alert" className="text-xs text-danger bg-danger/10 border border-danger/30 rounded-lg px-3 py-2 leading-relaxed">
              {blockError}
            </div>
          )}
        </div>
      </Modal>
      <Toast toast={toast} onClose={() => setToast(null)} />
      <div className="safe-bottom-spacer" aria-hidden="true" />
    </div>
  )
}
