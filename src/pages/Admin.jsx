import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useAuth } from '../AuthContext'
import { api, formatBytes } from '../api'
import Logo from '../components/ui/Logo'
import ConfirmDialog from '../components/ui/ConfirmDialog'
import { Spinner } from '../components/ui/Bits'
import { ShieldIcon, EyeIcon, LinkIcon, TrashIcon, SearchIcon, ChevronDownIcon } from '../components/ui/icons'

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
  'model.revoke_link': 'Отзыв публичной ссылки',
  'model.delete': 'Удаление модели',
  'admin.add': 'Назначение администратора',
  'admin.remove': 'Снятие администратора',
  'model.preview': 'Предпросмотр модели администратором',
}

const TARGET_TYPE_LABELS = {
  user: 'Пользователь',
  model: 'Модель',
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
}

function num(value) {
  return Number(value || 0).toLocaleString('ru-RU')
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
      </div>
      <div className="rounded-xl border border-border bg-bg/40 px-3.5 py-3">
        <div className="text-[10px] uppercase tracking-wider text-muted">Запросы / ошибки</div>
        <div className="mt-1.5 text-xs text-silver font-semibold">
          {num(system.metrics?.requests)} / <span className={system.metrics?.errors ? 'text-danger' : ''}>{num(system.metrics?.errors)}</span>
        </div>
      </div>
    </div>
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
      <header className="safe-top relative z-30 border-b border-border bg-bg/90 backdrop-blur">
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
  const [usersPage, setUsersPage] = useState(1)
  const [modelsQueryInput, setModelsQueryInput] = useState('')
  const [modelsQuery, setModelsQuery] = useState('')
  const [modelsPage, setModelsPage] = useState(1)
  const [includeDeleted, setIncludeDeleted] = useState(false)
  const [auditPage, setAuditPage] = useState(1)
  const [busy, setBusy] = useState('')
  const [confirmDialog, setConfirmDialog] = useState(null)
  const requestSeqRef = useRef(0)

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
      else if (activeTab === 'users') data = await api.adminUsers({ page: usersPage, limit: 25, q: usersQuery })
      else if (activeTab === 'admins') data = await api.adminAdmins()
      else if (activeTab === 'models') data = await api.adminModels({ page: modelsPage, limit: 25, q: modelsQuery, includeDeleted })
      else if (activeTab === 'audit') data = await api.adminAudit({ page: auditPage, limit: 30 })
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
  }, [tab, days, usersPage, usersQuery, modelsPage, modelsQuery, includeDeleted, auditPage])

  const loadCurrentRef = useRef(loadCurrent)
  loadCurrentRef.current = loadCurrent

  useEffect(() => () => {
    requestSeqRef.current += 1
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

  const refreshAll = async () => {
    setToast(null)
    setError('')
    await loadCurrentRef.current()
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
    setUsersPage(1)
    setUsersQuery(usersQueryInput.trim().slice(0, 100))
  }

  const applyModelsSearch = (event) => {
    event.preventDefault()
    setModelsPage(1)
    setModelsQuery(modelsQueryInput.trim().slice(0, 100))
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
      <header className="safe-top relative sticky top-0 z-30 border-b border-border bg-bg/90 backdrop-blur">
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
            <div className="grid grid-cols-2 md:grid-cols-4 gap-2.5">
              <Stat label="Пользователи" value={num(overview.users.total)} hint={`+${num(overview.users.new7d)} за 7 дней · ${num(overview.users.admins)} админ.`} />
              <Stat label="Модели" value={num(overview.models.active)} hint={`${num(overview.models.deleted)} удалено · ${num(overview.models.portfolioWorks)} работ в портфолио`} />
              <Stat label="Хранилище" value={formatBytes(overview.models.storageBytes || 0)} hint="STL и детали активных моделей" />
              <Stat label="Активные ссылки" value={num(overview.models.publicLinks)} hint={`${num(overview.models.passwordLinks)} с паролем`} accent />
              <Stat label="Просмотры" value={num(overview.engagement.views)} hint={`${num(overview.engagement.visitors)} гостей`} />
              <Stat label="Скачивания" value={num(overview.engagement.downloads)} hint="STL и техкарты" />
              <Stat label="Правки" value={num(overview.engagement.comments)} hint="Видимые клиентам" />
              <Stat label="Сессии" value={num(overview.users.sessions)} hint={`${num(overview.users.blocked)} заблокировано · ${num(overview.users.verified)} email подтв.`} />
            </div>

            <div className="grid lg:grid-cols-2 gap-4">
              <Card title="Последние пользователи" subtitle="Новые аккаунты дизайнеров">
                {overview.recentUsers.length === 0 ? (
                  <div className="text-xs text-muted">Пользователей пока нет.</div>
                ) : (
                  <div className="space-y-2">
                    {overview.recentUsers.map((item) => (
                      <div key={item.id} className="flex items-center justify-between gap-3 rounded-lg border border-border/70 bg-bg/40 px-3 py-2.5">
                        <div className="min-w-0">
                          <div className="text-xs text-silver font-medium truncate">{item.name || 'Без имени'}</div>
                          <div className="text-[10px] text-muted truncate">{item.email}</div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {item.isAdmin && <Badge tone="silver">админ</Badge>}
                          {item.blocked && <Badge tone="danger">блок</Badge>}
                          <span className="text-[10px] text-muted whitespace-nowrap">{formatWhen(item.createdAt)}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </Card>
              <Card title="Последние модели" subtitle="Загруженные в сервис">
                {overview.recentModels.length === 0 ? (
                  <div className="text-xs text-muted">Моделей пока нет.</div>
                ) : (
                  <div className="space-y-2">
                    {overview.recentModels.map((model) => (
                      <div key={model.id} className="flex items-center justify-between gap-3 rounded-lg border border-border/70 bg-bg/40 px-3 py-2.5">
                        <div className="min-w-0">
                          <div className="text-xs text-silver font-medium truncate">{model.name}</div>
                          <div className="text-[10px] text-muted truncate">{model.ownerName || '—'} · {formatBytes(model.size || 0)}</div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {model.deletedAt && <Badge tone="danger">удалена</Badge>}
                          <span className="text-[10px] text-muted whitespace-nowrap">{formatWhen(model.createdAt)}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </Card>
            </div>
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
                      className="w-full h-11 desktop:h-9 bg-bg border border-border rounded-lg pl-9 pr-3 text-base desktop:text-xs text-text placeholder:text-muted/60 outline-none focus:border-silver/60 transition"
                    />
                  </div>
                  <button type="submit" className="h-11 desktop:h-9 px-3.5 rounded-lg bg-silver text-bg text-xs font-semibold hover:opacity-90 transition shrink-0">
                    Найти
                  </button>
                </form>
              }
            >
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
                      <div key={item.id} className="rounded-xl border border-border bg-bg/40 p-3 space-y-2.5">
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="flex items-start gap-2.5 min-w-0">
                            <span className="w-9 h-9 rounded-full bg-panelLight border border-border flex items-center justify-center text-xs font-bold text-silver uppercase shrink-0">
                              {(item.name || item.email || '?').trim().charAt(0)}
                            </span>
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="text-sm text-silver font-semibold truncate max-w-[220px]">{item.name || 'Без имени'}</span>
                                {item.isAdmin && <Badge tone="silver">{item.isOwner ? 'владелец' : 'админ'}</Badge>}
                                {item.isDemo && <Badge tone="gold">демо</Badge>}
                                {item.blocked && <Badge tone="danger">заблокирован</Badge>}
                                {item.emailVerified && <Badge tone="green">email ✓</Badge>}
                                {item.telegramLinked && <Badge tone="gold">Telegram</Badge>}
                                {isSelf && <Badge tone="muted">это вы</Badge>}
                              </div>
                              <div className="text-[11px] text-muted break-all mt-0.5">{item.email}</div>
                              <div className="text-[10px] text-muted mt-1 leading-relaxed">
                                Моделей: {num(item.modelsCount)} · {formatBytes(item.storageBytes || 0)} · просмотров: {num(item.views)} · правок: {num(item.comments)} · сессий: {num(item.sessionsCount)} · создан: {formatWhen(item.createdAt)}
                              </div>
                              {item.blocked && item.blockedReason && (
                                <div className="text-[10px] text-danger/90 mt-1">Причина: {item.blockedReason}</div>
                              )}
                            </div>
                          </div>
                          <div className="flex flex-wrap items-center gap-2">
                            <a
                              href={`#/p/${item.id}`}
                              target="_blank"
                              rel="noreferrer"
                              title={`Открыть профиль ${item.email}`}
                              aria-label={`Открыть профиль ${item.email || item.name || 'пользователя'} в новой вкладке`}
                              className="h-11 desktop:h-9 px-3 rounded-lg border border-border text-xs desktop:text-[11px] text-silver hover:border-silver/50 transition inline-flex items-center"
                            >
                              Профиль
                            </a>
                            {!item.isAdmin && !item.isDemo && (
                              <button
                                type="button"
                                disabled={Boolean(busy) || item.blocked}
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
                                const next = !item.blocked
                                askConfirm({
                                  title: next ? 'Заблокировать пользователя?' : 'Разблокировать пользователя?',
                                  message: next
                                    ? `Заблокировать ${item.email}? Пользователь потеряет доступ к аккаунту, все его сессии будут завершены, а публичные ссылки этого пользователя перестанут открываться.`
                                    : `Разблокировать ${item.email}? Пользователь снова сможет входить в аккаунт и открывать свои публичные ссылки.`,
                                  confirmLabel: next ? 'Заблокировать' : 'Разблокировать',
                                  tone: next ? 'danger' : 'silver',
                                  onConfirm: () => runAction(
                                    `block:${item.id}`,
                                    () => api.adminBlockUser(item.id, { blocked: next, reason: next ? 'Заблокирован администратором' : '' }),
                                    next ? `Пользователь ${item.email} заблокирован` : `Пользователь ${item.email} разблокирован`,
                                  ),
                                })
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
                  Добавить можно только зарегистрированного пользователя; владельца и себя снять нельзя.{' '}
                  {ownerAdminEmails.length > 0
                    ? `Владелец: ${ownerAdminEmails.join(', ')}.`
                    : 'Владелец задаётся в настройках сервера.'}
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
            <Card title="Журнал действий администраторов">
              {!auditData ? (
                loading ? (
                  <div className="flex justify-center py-10" role="status" aria-label="Загрузка журнала"><Spinner className="w-5 h-5 text-silver" label="" /></div>
                ) : (
                  <div className="text-xs text-muted py-6 text-center" role="alert">Не удалось загрузить журнал. Нажмите «Повторить» выше.</div>
                )
              ) : auditData.entries.length === 0 ? (
                <div className="text-xs text-muted py-6 text-center">Пока нет записей — здесь появятся действия модерации.</div>
              ) : (
                <div className="space-y-2">
                  {auditData.entries.map((entry) => {
                    const metaRows = formatAuditMeta(entry.meta)
                    const targetLabel = entry.targetType
                      ? `${TARGET_TYPE_LABELS[entry.targetType] || 'Объект'}${entry.targetLabel ? `: ${entry.targetLabel}` : entry.targetId ? `: ${entry.targetId}` : ''}`
                      : (entry.targetLabel || entry.targetId || '')
                    return (
                      <div key={entry.id} className="rounded-lg border border-border/70 bg-bg/40 px-3 py-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="text-xs text-silver font-medium">{ACTION_LABELS[entry.action] || 'Действие администратора'}</div>
                          <div className="text-[10px] text-muted whitespace-nowrap">{formatWhen(entry.at)}</div>
                        </div>
                        <div className="text-[10px] text-muted mt-1 break-all">
                          {entry.adminEmail}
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
      <Toast toast={toast} onClose={() => setToast(null)} />
      <div className="safe-bottom-spacer" aria-hidden="true" />
    </div>
  )
}
