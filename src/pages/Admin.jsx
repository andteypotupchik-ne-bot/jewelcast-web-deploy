import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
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
  const width = 640
  const height = 210
  const pad = { left: 42, right: 14, top: 16, bottom: 28 }
  const maxValue = useMemo(() => {
    let max = 0
    for (const row of series || []) {
      for (const line of lines) max = Math.max(max, Number(row[line.key]) || 0)
    }
    return max
  }, [series, lines])

  if (!series?.length) return null
  const innerW = width - pad.left - pad.right
  const innerH = height - pad.top - pad.bottom
  const xAt = (index) => pad.left + (series.length <= 1 ? innerW / 2 : (index / (series.length - 1)) * innerW)
  const yAt = (value) => pad.top + innerH - (maxValue > 0 ? (value / maxValue) * innerH : 0)
  const ticks = [0, 0.5, 1]

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
        <div className="text-xs font-semibold text-white">{title}</div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-muted">
          {lines.map((line) => (
            <span key={line.key} className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-sm inline-block" style={{ background: line.color }} />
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
        <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-auto" role="img" aria-label={title}>
          {ticks.map((ratio) => {
            const y = pad.top + innerH * (1 - ratio)
            return (
              <g key={ratio}>
                <line x1={pad.left} x2={width - pad.right} y1={y} y2={y} stroke="rgba(192,197,206,0.14)" strokeDasharray={ratio === 0 ? '0' : '4 5'} />
                <text x={pad.left - 8} y={y + 4} textAnchor="end" fill="#878b95" fontSize="10">
                  {num(Math.round(maxValue * ratio))}
                </text>
              </g>
            )
          })}
          {[0, Math.floor((series.length - 1) / 2), series.length - 1].map((index) => (
            <text key={index} x={xAt(index)} y={height - 8} textAnchor={index === 0 ? 'start' : index === series.length - 1 ? 'end' : 'middle'} fill="#878b95" fontSize="10">
              {shortDate(series[index].date)}
            </text>
          ))}
          {lines.map((line) => {
            const points = series.map((row, index) => `${xAt(index)},${yAt(Number(row[line.key]) || 0)}`).join(' ')
            return (
              <g key={line.key}>
                <polyline fill="none" stroke={line.color} strokeWidth="2.2" strokeLinejoin="round" strokeLinecap="round" points={points} />
                {series.length <= 31 && series.map((row, index) => (
                  <circle key={row.date} cx={xAt(index)} cy={yAt(Number(row[line.key]) || 0)} r={series.length <= 10 ? 3 : 1.8} fill="#151518" stroke={line.color} strokeWidth="1.8">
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
      {items.map((item) => (
        <div key={String(item[labelKey])}>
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
    <div className="flex items-center justify-between gap-3 text-[11px] text-muted">
      <span>Всего: {num(total)} · стр. {page} из {pages}</span>
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => onChange(Math.max(1, page - 1))}
          disabled={disabled || page <= 1}
          className="h-11 desktop:h-9 px-3 rounded-lg border border-border text-xs text-silver hover:border-silver/50 transition disabled:opacity-40"
        >
          Назад
        </button>
        <button
          type="button"
          onClick={() => onChange(Math.min(pages, page + 1))}
          disabled={disabled || page >= pages}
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
  const storageLabel = system.storage === 'postgres' ? 'PostgreSQL' : system.storage === 'local' ? 'Локальный JSON' : 'Недоступна'
  const filesLabel = system.files === 's3' ? 'S3 / R2' : system.files === 'postgres' ? 'Postgres' : 'Локально'
  return (
    <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
      <div className="rounded-xl border border-border bg-bg/40 px-3.5 py-3">
        <div className="text-[10px] uppercase tracking-wider text-muted">База данных</div>
        <div className="mt-1.5 flex items-center gap-2 text-xs text-silver font-semibold">
          <StatusDot ok={system.db === 'ok' || system.storage === 'local'} />
          {storageLabel}
          <span className="text-[10px] text-muted font-normal">{system.db}</span>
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
  return <span className={`w-2 h-2 rounded-full shrink-0 ${ok ? 'bg-emerald-400' : 'bg-danger'}`} />
}

export default function Admin() {
  const { user } = useAuth()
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
  const [notice, setNotice] = useState('')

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

  const askConfirm = (options) => setConfirmDialog({ tone: 'danger', ...options })

  const loadCurrent = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      if (tab === 'overview') {
        setOverview(await api.adminOverview())
      } else if (tab === 'analytics') {
        setAnalytics(await api.adminAnalytics(days))
      } else if (tab === 'users') {
        setUsersData(await api.adminUsers({ page: usersPage, limit: 25, q: usersQuery }))
      } else if (tab === 'admins') {
        setAdminsData(await api.adminAdmins())
      } else if (tab === 'models') {
        setModelsData(await api.adminModels({ page: modelsPage, limit: 25, q: modelsQuery, includeDeleted }))
      } else if (tab === 'audit') {
        setAuditData(await api.adminAudit({ page: auditPage, limit: 30 }))
      }
    } catch (err) {
      setError(err?.message || 'Не удалось загрузить данные админки')
    } finally {
      setLoading(false)
    }
  }, [tab, days, usersPage, usersQuery, modelsPage, modelsQuery, includeDeleted, auditPage])

  useEffect(() => {
    loadCurrent()
  }, [loadCurrent])

  useEffect(() => {
    if (tab !== 'overview' && tab !== 'analytics') return undefined
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') loadCurrent()
    }, 30000)
    return () => clearInterval(timer)
  }, [tab, loadCurrent])

  const refreshAll = async () => {
    setNotice('')
    await loadCurrent()
  }

  const runAction = async (key, action, successMessage) => {
    setBusy(key)
    setError('')
    setNotice('')
    try {
      await action()
      setNotice(successMessage)
      await loadCurrent()
    } catch (err) {
      setError(err?.message || 'Действие не выполнено')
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
    setNotice('')
    let tab = null
    try {
      tab = window.open('about:blank', '_blank')
    } catch {
      tab = null
    }
    try {
      const data = await api.adminPreviewModel(model.id)
      const target = new URL(data.url, window.location.origin).href
      if (tab) tab.location.href = target
      else window.location.hash = data.url.replace(/^\/?#/, '#')
    } catch (err) {
      if (tab) tab.close()
      setError(err?.message || 'Не удалось открыть модель')
    } finally {
      setBusy('')
    }
  }

  const addAdminByEmail = (email, source = 'tab') => {
    const clean = String(email || '').trim().toLowerCase()
    if (!clean) {
      setError('Укажите email пользователя')
      return
    }
    askConfirm({
      title: 'Назначить администратором?',
      message: `Пользователь ${clean} получит доступ к админ-панели, пользователям, моделям и журналу действий.`,
      confirmLabel: 'Назначить',
      tone: 'silver',
      onConfirm: () => {
        runAction(
          `${source}:add:${clean}`,
          () => api.adminAddAdmin(clean),
          `Пользователь ${clean} назначен администратором`,
        ).then(() => {
          if (source === 'tab') setAdminEmailInput('')
        })
      },
    })
  }

  const activityLines = useMemo(() => ([
    { key: 'views', label: 'Просмотры', color: '#C0C5CE' },
    { key: 'downloads', label: 'Скачивания', color: '#E2C275' },
    { key: 'comments', label: 'Правки', color: '#ff6b5f' },
  ]), [])

  const growthLines = useMemo(() => ([
    { key: 'users', label: 'Новые пользователи', color: '#8DD7A3' },
    { key: 'models', label: 'Новые модели', color: '#7CC4E8' },
  ]), [])

  if (user && !user.twoFactorEnabled) {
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
          <div className="max-w-md w-full bg-panel border border-border rounded-2xl p-5 desktop:p-6 text-center space-y-3">
            <div className="w-12 h-12 mx-auto rounded-full bg-panelLight border border-border text-silver flex items-center justify-center">
              <ShieldIcon className="w-5 h-5" />
            </div>
            <h1 className="text-lg font-bold text-white">Нужна двухфакторная аутентификация</h1>
            <p className="text-sm text-muted leading-relaxed">
              Для доступа к админ-панели включите 2FA в профиле: откройте кабинет, нажмите на профиль
              и перейдите в раздел «Безопасность». Понадобится приложение-аутентификатор (TOTP).
            </p>
            <Link
              to="/library"
              className="inline-flex h-11 px-4 items-center justify-center rounded-lg bg-silver text-bg text-sm font-semibold hover:opacity-90 transition"
            >
              Открыть кабинет и профиль
            </Link>
          </div>
        </main>
      </div>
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
              className="h-11 desktop:h-9 px-3.5 rounded-lg border border-border text-xs text-silver hover:border-silver/50 transition disabled:opacity-50 inline-flex items-center gap-2"
            >
              {loading && <Spinner className="w-3.5 h-3.5" />}
              Обновить
            </button>
          </div>
        </div>
        <div className="max-w-6xl mx-auto px-4 md:px-6 pb-2">
          <div className="desktop:hidden relative">
            <select
              value={tab}
              onChange={(event) => { setTab(event.target.value); setNotice(''); setError('') }}
              aria-label="Раздел админ-панели"
              className="w-full h-11 pl-3.5 pr-10 bg-panel border border-border rounded-lg text-base text-silver outline-none focus:border-silver/60 appearance-none"
            >
              {TABS.map((item) => (
                <option key={item.id} value={item.id}>{item.label}</option>
              ))}
            </select>
            <ChevronDownIcon className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted" />
          </div>
          <div className="hidden desktop:flex flex-wrap gap-1.5">
            {TABS.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => { setTab(item.id); setNotice(''); setError('') }}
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

      <main className="relative max-w-6xl mx-auto px-4 md:px-6 py-5 md:py-8 space-y-4">
        {error && (
          <div className="text-xs text-danger bg-danger/10 border border-danger/30 rounded-xl px-3.5 py-2.5 leading-relaxed">{error}</div>
        )}
        {notice && (
          <div className="text-xs text-emerald-300 bg-emerald-400/10 border border-emerald-400/25 rounded-xl px-3.5 py-2.5 leading-relaxed">{notice}</div>
        )}

        {loading && !overview && !analytics && !usersData && !adminsData && !modelsData && !auditData && (
          <div className="flex items-center justify-center py-20 text-silver">
            <Spinner className="w-6 h-6" />
          </div>
        )}

        {tab === 'overview' && overview && (
          <div className="space-y-4">
            <SystemStatus system={overview.system} />
            <div className="grid grid-cols-2 md:grid-cols-4 gap-2.5">
              <Stat label="Пользователи" value={num(overview.users.total)} hint={`+${num(overview.users.new7d)} за 7 дней · ${num(overview.users.admins)} админ.`} />
              <Stat label="Модели" value={num(overview.models.active)} hint={`${num(overview.models.deleted)} удалено · ${num(overview.models.portfolioVisible)} в портфолио`} />
              <Stat label="Хранилище" value={formatBytes(overview.models.storageBytes || 0)} hint={`STL и детали активных моделей`} />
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
                <p className="text-[11px] text-muted mt-1">Активность по дням (UTC), топ моделей и дизайнеров, устройства и источники гостей.</p>
              </div>
              <div className="flex gap-1.5">
                {PERIODS.map((period) => (
                  <button
                    key={period.value}
                    type="button"
                    onClick={() => { setDays(period.value); setAnalytics(null) }}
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

            {!analytics ? (
              <div className="flex justify-center py-16 text-silver"><Spinner className="w-6 h-6" /></div>
            ) : (
              <>
                <div className="grid grid-cols-2 md:grid-cols-5 gap-2.5">
                  <Stat label="Просмотры" value={num(analytics.totals.views)} hint={`за ${analytics.days} дн.`} />
                  <Stat label="Скачивания" value={num(analytics.totals.downloads)} hint={`за ${analytics.days} дн.`} />
                  <Stat label="Правки" value={num(analytics.totals.comments)} hint={`за ${analytics.days} дн.`} />
                  <Stat label="Новые пользователи" value={num(analytics.totals.users)} hint={`${analytics.range.from} — ${analytics.range.to}`} />
                  <Stat label="Новые модели" value={num(analytics.totals.models)} hint={`${num(analytics.totals.events)} событий`} />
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
                      aria-label="Поиск пользователей"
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
                <div className="flex justify-center py-10"><Spinner className="w-5 h-5 text-silver" /></div>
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
                              className="h-11 desktop:h-9 px-3 rounded-lg border border-border text-xs desktop:text-[11px] text-silver hover:border-silver/50 transition inline-flex items-center"
                            >
                              Профиль
                            </a>
                            {!item.isAdmin && (
                              <button
                                type="button"
                                disabled={Boolean(busy) || item.blocked}
                                onClick={() => addAdminByEmail(item.email, 'user')}
                                className="h-11 desktop:h-9 px-3 rounded-lg border border-silver/40 bg-silver/10 text-xs desktop:text-[11px] text-silver hover:bg-silver/20 hover:border-silver/70 transition disabled:opacity-40"
                              >
                                {busy === `user:add:${item.email}` ? <Spinner className="w-3.5 h-3.5" /> : 'Сделать админом'}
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
                              className="h-11 desktop:h-9 px-3 rounded-lg border border-border text-xs desktop:text-[11px] text-silver hover:border-silver/50 transition disabled:opacity-40"
                            >
                              {busy === `revoke:${item.id}` ? <Spinner className="w-3.5 h-3.5" /> : 'Завершить сессии'}
                            </button>
                            <button
                              type="button"
                              disabled={Boolean(busy) || locked}
                              onClick={() => {
                                const next = !item.blocked
                                askConfirm({
                                  title: next ? 'Заблокировать пользователя?' : 'Разблокировать пользователя?',
                                  message: next
                                    ? `Заблокировать ${item.email}? Пользователь потеряет доступ к аккаунту, все его сессии будут завершены. Публичные ссылки продолжат работать.`
                                    : `Разблокировать ${item.email}? Пользователь снова сможет входить в аккаунт.`,
                                  confirmLabel: next ? 'Заблокировать' : 'Разблокировать',
                                  tone: next ? 'danger' : 'silver',
                                  onConfirm: () => runAction(
                                    `block:${item.id}`,
                                    () => api.adminBlockUser(item.id, { blocked: next, reason: next ? 'Заблокирован администратором' : '' }),
                                    next ? `Пользователь ${item.email} заблокирован` : `Пользователь ${item.email} разблокирован`,
                                  ),
                                })
                              }}
                              className={`h-11 desktop:h-9 px-3 rounded-lg border text-xs desktop:text-[11px] transition disabled:opacity-40 ${
                                item.blocked
                                  ? 'border-emerald-400/40 text-emerald-300 hover:bg-emerald-400/10'
                                  : 'border-danger/40 text-danger hover:bg-danger/10'
                              }`}
                            >
                              {busy === `block:${item.id}` ? <Spinner className="w-3.5 h-3.5" /> : item.blocked ? 'Разблокировать' : 'Заблокировать'}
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
                      aria-label="Поиск моделей"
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
                <div className="flex justify-center py-10"><Spinner className="w-5 h-5 text-silver" /></div>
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
                            {model.portfolioVisible && <Badge tone="silver">портфолио</Badge>}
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
                              className="h-11 desktop:h-9 px-3 rounded-lg bg-silver text-bg text-xs desktop:text-[11px] font-semibold hover:opacity-90 transition disabled:opacity-40 inline-flex items-center gap-1.5"
                            >
                              {busy === `preview:${model.id}` ? <Spinner className="w-3.5 h-3.5" /> : <EyeIcon className="w-3.5 h-3.5" />}
                              Открыть
                            </button>
                            <button
                              type="button"
                              disabled={Boolean(busy) || !model.shareAlive}
                              onClick={() => askConfirm({
                                title: 'Отозвать публичную ссылку?',
                                message: `Отозвать публичную ссылку модели «${model.name}»? Она сразу перестанет открываться у всех клиентов, открытые SSE-подключения закроются.`,
                                confirmLabel: 'Отозвать ссылку',
                                onConfirm: () => runAction(`revoke-link:${model.id}`, () => api.adminRevokeModelLink(model.id), 'Публичная ссылка отозвана'),
                              })}
                              className="h-11 desktop:h-9 px-3 rounded-lg border border-border text-xs desktop:text-[11px] text-silver hover:border-silver/50 transition disabled:opacity-40 inline-flex items-center gap-1.5"
                            >
                              {busy === `revoke-link:${model.id}` ? <Spinner className="w-3.5 h-3.5" /> : <LinkIcon className="w-3.5 h-3.5" />}
                              Отозвать ссылку
                            </button>
                            <button
                              type="button"
                              disabled={Boolean(busy)}
                              onClick={() => askConfirm({
                                title: 'Удалить модель?',
                                message: `Удалить модель «${model.name}» вместе с STL и файлами деталей? Действие необратимо.`,
                                confirmLabel: 'Удалить модель',
                                onConfirm: () => runAction(`delete-model:${model.id}`, () => api.adminDeleteModel(model.id), `Модель «${model.name}» удалена`),
                              })}
                              className="h-11 desktop:h-9 px-3 rounded-lg border border-danger/40 text-xs desktop:text-[11px] text-danger hover:bg-danger/10 transition disabled:opacity-40 inline-flex items-center gap-1.5"
                            >
                              {busy === `delete-model:${model.id}` ? <Spinner className="w-3.5 h-3.5" /> : <TrashIcon className="w-3.5 h-3.5" />}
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
              subtitle="Владелец из ADMIN_EMAILS защищён. Остальных админов можно добавлять и снимать — права действуют сразу."
            >
              <div className="flex items-start gap-3 rounded-lg border border-silver/20 bg-silver/[0.04] px-3 py-2.5 text-[11px] text-muted leading-relaxed mb-4">
                <ShieldIcon className="w-4 h-4 text-silver shrink-0 mt-0.5" />
                <span>
                  Добавить можно только зарегистрированного пользователя; владельца и себя снять нельзя.{' '}
                  {adminsData?.ownerEmails?.length ? `Владелец: ${adminsData.ownerEmails.join(', ')}.` : ''}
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
                  {String(busy).startsWith('tab:add:') ? <Spinner className="w-3.5 h-3.5" /> : null}
                  Назначить админом
                </button>
              </form>

              {!adminsData ? (
                <div className="flex justify-center py-10"><Spinner className="w-5 h-5 text-silver" /></div>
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
                            className="h-11 desktop:h-9 px-3 rounded-lg border border-danger/40 text-xs desktop:text-[11px] text-danger hover:bg-danger/10 transition disabled:opacity-40 inline-flex items-center gap-1.5"
                          >
                            {busy === `admin-remove:${item.id}` ? <Spinner className="w-3.5 h-3.5" /> : <TrashIcon className="w-3.5 h-3.5" />}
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
              subtitle="Владелец сервиса задаётся через ADMIN_EMAILS и не может быть снят или заблокирован. Остальных администраторов можно добавлять и снимать; API закрыт проверкой сессии, CSRF Origin и rate limit. Пароли, токены и ключи хранилищ в админку не передаются."
            >
              <div className="flex items-start gap-3 rounded-lg border border-silver/20 bg-silver/[0.04] px-3 py-2.5 text-[11px] text-muted leading-relaxed">
                <ShieldIcon className="w-4 h-4 text-silver shrink-0 mt-0.5" />
                <span>Каждое изменяющее действие записывается в журнал: кто, что, когда, IP. Блокировка пользователя сразу завершает его сессии и закрывает живые подключения.</span>
              </div>
            </Card>
            <Card title="Журнал действий администраторов">
              {!auditData ? (
                <div className="flex justify-center py-10"><Spinner className="w-5 h-5 text-silver" /></div>
              ) : auditData.entries.length === 0 ? (
                <div className="text-xs text-muted py-6 text-center">Пока нет записей — здесь появятся действия модерации.</div>
              ) : (
                <div className="space-y-2">
                  {auditData.entries.map((entry) => (
                    <div key={entry.id} className="rounded-lg border border-border/70 bg-bg/40 px-3 py-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="text-xs text-silver font-medium">{ACTION_LABELS[entry.action] || entry.action}</div>
                        <div className="text-[10px] text-muted whitespace-nowrap">{formatWhen(entry.at)}</div>
                      </div>
                      <div className="text-[10px] text-muted mt-1 break-all">
                        {entry.adminEmail} · {entry.targetType || '—'}{entry.targetLabel ? `: ${entry.targetLabel}` : entry.targetId ? `: ${entry.targetId}` : ''}
                        {entry.ip ? ` · IP ${entry.ip}` : ''}
                      </div>
                      {entry.meta && Object.keys(entry.meta).length > 0 && (
                        <div className="text-[10px] text-muted/80 mt-1 break-all">
                          {Object.entries(entry.meta).filter(([, value]) => value !== null && value !== undefined && value !== '').map(([key, value]) => `${key}: ${typeof value === 'object' ? JSON.stringify(value) : value}`).join(' · ')}
                        </div>
                      )}
                    </div>
                  ))}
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
      <div className="safe-bottom-spacer" aria-hidden="true" />
    </div>
  )
}
