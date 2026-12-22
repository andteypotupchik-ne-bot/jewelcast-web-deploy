import { useMemo, useState } from 'react'
import { Badge } from '../ui/Bits'
import { EyeIcon, DownloadIcon, MessageIcon, UserIcon, ChartIcon, ClockIcon, CheckIcon } from '../ui/icons'
import { formatDate } from '../../api'
import { downloadBlob } from '../../utils'

const eventMeta = {
  view: { icon: EyeIcon, label: 'Открыл модель', tone: 'silver' },
  'download-model': { icon: DownloadIcon, label: 'Скачал STL', tone: 'success' },
  'download-card': { icon: DownloadIcon, label: 'Скачал техкарту', tone: 'success' },
  comment: { icon: MessageIcon, label: 'Оставил правку', tone: 'danger' },
  'no-edits': { icon: CheckIcon, label: 'Всё готово — ссылка закрыта', tone: 'success' },
  'request-3d': { icon: MessageIcon, label: 'Просит 3D-правки', tone: 'gold' },
  delete: { icon: UserIcon, label: 'Удалил у себя', tone: 'default' },
  measure: { icon: ChartIcon, label: 'Замерял', tone: 'default' },
}

const FILTERS = [
  { id: 'all', label: 'Все' },
  { id: 'view', label: 'Просмотры' },
  { id: 'download', label: 'Скачивания' },
  { id: 'comment', label: 'Правки' },
]

const PERIODS = [
  { value: 7, label: '7 дней' },
  { value: 30, label: '30 дней' },
  { value: 90, label: '90 дней' },
]

function dateKey(value) {
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return ''
  const pad = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

function shortDateLabel(key) {
  const text = String(key || '')
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return text
  return `${text.slice(8, 10)}.${text.slice(5, 7)}`
}

function buildDays(events) {
  const today = new Date()
  const days = []
  for (let i = 6; i >= 0; i -= 1) {
    const date = new Date(today.getFullYear(), today.getMonth(), today.getDate() - i)
    const key = dateKey(date)
    days.push({
      key,
      label: `${String(date.getDate()).padStart(2, '0')}.${String(date.getMonth() + 1).padStart(2, '0')}`,
      views: 0,
      downloads: 0,
      comments: 0,
    })
  }
  const map = new Map(days.map((day) => [day.key, day]))
  for (const event of events) {
    const day = map.get(dateKey(event.at))
    if (!day) continue
    if (event.type === 'view') day.views += 1
    else if (event.type === 'download-model' || event.type === 'download-card') day.downloads += 1
    else if (event.type === 'comment') day.comments += 1
  }
  return days
}

function seriesToDays(series) {
  return (Array.isArray(series) ? series : []).map((row) => ({
    key: String(row?.date || ''),
    label: shortDateLabel(row?.date),
    views: Number(row?.views) || 0,
    downloads: Number(row?.downloads) || 0,
    comments: Number(row?.comments) || 0,
  }))
}

function periodMetricsOf(totals) {
  const source = totals && typeof totals === 'object' ? totals : {}
  return {
    views: Number(source.views) || 0,
    downloads: (Number(source.downloadsModel) || 0) + (Number(source.downloadsCard) || 0),
    comments: Number(source.comments) || 0,
  }
}

function deltaLabel(current, previous) {
  const cur = Number(current) || 0
  const prev = Number(previous) || 0
  if (prev <= 0) return cur > 0 ? 'новое' : ''
  const pct = Math.round(((cur - prev) / prev) * 100)
  if (pct === 0) return '0%'
  return `${pct > 0 ? '+' : ''}${pct}%`
}

function describeAgent(ua) {
  const value = String(ua || '')
  if (!value) return ''
  const browser = /YaBrowser/i.test(value)
    ? 'Яндекс Браузер'
    : /Edg\//i.test(value)
      ? 'Edge'
      : /OPR\//i.test(value)
        ? 'Opera'
        : /Chrome\//i.test(value)
          ? 'Chrome'
          : /Firefox\//i.test(value)
            ? 'Firefox'
            : /Safari\//i.test(value)
              ? 'Safari'
              : 'Браузер'
  const os = /Android/i.test(value)
    ? 'Android'
    : /iPhone|iPad|iPod/i.test(value)
      ? 'iOS'
      : /Windows/i.test(value)
        ? 'Windows'
        : /Mac OS X|Macintosh/i.test(value)
          ? 'macOS'
          : /Linux/i.test(value)
            ? 'Linux'
            : ''
  return [browser, os].filter(Boolean).join(' · ')
}

function describeReferrer(value) {
  if (!value) return ''
  try {
    const url = new URL(value)
    return url.hostname.replace(/^www\./, '')
  } catch {
    return String(value).slice(0, 40)
  }
}

function csvCell(value) {
  let text = String(value ?? '')
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`
  return /[",\n\r;]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

function csvDate(value) {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString('ru-RU')
}

function safeFileName(value) {
  const cleaned = String(value || 'model')
    .replace(/[\\/:*?"<>|«»]/g, '')
    .split('')
    .filter((char) => {
      const code = char.charCodeAt(0)
      return code >= 32 && code !== 127
    })
    .join('')
    .trim()
  return cleaned || 'model'
}

export default function AnalyticsPanel({
  counts,
  events = [],
  visitors = [],
  modelName = 'model',
  analytics = null,
  loading = false,
  error = '',
  days = 7,
  onDaysChange,
  onRetry,
}) {
  const [filter, setFilter] = useState('all')
  const eventList = Array.isArray(events) ? events : []
  const visitorList = Array.isArray(visitors) ? visitors : []
  // Сводка за период приходит с сервера (полная история по метрикам, не только кольцо событий).
  // Пока данных за выбранный период нет или они устарели, показываем кольцо событий за 7 дней.
  const activeAnalytics = analytics && Number(analytics.days) === Number(days) ? analytics : null
  const cards = [
    { label: 'Просмотры', value: counts?.views ?? 0, icon: EyeIcon },
    { label: 'Скачивания', value: counts?.downloads ?? 0, icon: DownloadIcon },
    { label: 'Техкарты', value: counts?.cards ?? 0, icon: DownloadIcon },
    { label: 'Правки', value: counts?.comments ?? 0, icon: MessageIcon },
    { label: 'Гости', value: counts?.visitors ?? 0, icon: UserIcon },
  ]

  const daysList = useMemo(() => {
    if (activeAnalytics?.series?.length) return seriesToDays(activeAnalytics.series)
    return buildDays(eventList)
  }, [activeAnalytics, eventList])
  const maxDay = Math.max(1, ...daysList.map((day) => Math.max(day.views, day.downloads, day.comments)))
  const periodDays = activeAnalytics?.days || daysList.length || 7
  const currentMetrics = activeAnalytics ? periodMetricsOf(activeAnalytics.totals) : null
  const previousMetrics = activeAnalytics?.previous ? periodMetricsOf(activeAnalytics.previous) : null
  const denseChart = daysList.length > 14
  const chartMinWidth = daysList.length > 14 ? `${daysList.length * (daysList.length > 31 ? 11 : 12)}px` : undefined
  const showDayLabel = (index) => {
    if (daysList.length <= 14) return true
    if (index === 0 || index === daysList.length - 1) return true
    if (daysList.length <= 31) return index % 5 === 0
    return index % 15 === 0
  }
  const rangeLabel = activeAnalytics?.range
    ? `${shortDateLabel(activeAnalytics.range.from)}–${shortDateLabel(activeAnalytics.range.to)}`
    : ''

  const filteredEvents = useMemo(() => {
    if (filter === 'all') return eventList
    if (filter === 'download') return eventList.filter((e) => e.type === 'download-model' || e.type === 'download-card')
    return eventList.filter((e) => e.type === filter)
  }, [eventList, filter])

  const exportCsv = () => {
    const header = ['Дата', 'Тип', 'Событие', 'Гость', 'Усадка, %']
    const rows = eventList.map((event) => {
      const meta = eventMeta[event.type] || eventMeta.view
      return [
        csvDate(event.at),
        event.type,
        meta.label,
        event.visitorLabel || 'Дизайнер',
        event.meta?.shrinkPct ?? '',
      ].map(csvCell).join(';')
    })
    const csv = `\uFEFF${header.join(';')}\n${rows.join('\n')}`
    const safe = safeFileName(modelName)
    downloadBlob(new Blob([csv], { type: 'text/csv;charset=utf-8' }), `JewelCast_analytics_${safe}.csv`)
  }

  return (
    <div className="flex flex-col pb-4" aria-busy={loading || undefined}>
      <div className="px-4 pt-4 pb-2 flex items-center justify-between gap-2">
        <span className="text-[11px] uppercase tracking-[0.16em] text-muted">Аналитика</span>
        <button
          type="button"
          onClick={exportCsv}
          disabled={eventList.length === 0}
          className="min-h-11 desktop:min-h-0 px-2 -mx-2 rounded-lg text-xs desktop:text-[10px] text-muted hover:text-silver hover:bg-panelLight desktop:hover:bg-transparent transition-colors disabled:opacity-40 underline underline-offset-2 inline-flex items-center"
        >
          Экспорт CSV
        </button>
      </div>

      {onDaysChange && (
        <div className="px-3 pb-1 flex items-center gap-1.5" role="group" aria-label="Период аналитики">
          {PERIODS.map((period) => {
            const active = Number(days) === period.value
            return (
              <button
                key={period.value}
                type="button"
                onClick={() => onDaysChange(period.value)}
                aria-pressed={active}
                className={`min-h-11 desktop:min-h-0 desktop:h-7 px-3 rounded-lg border text-xs desktop:text-[10px] font-medium transition-colors ${
                  active
                    ? 'bg-silver text-bg border-silver'
                    : 'border-border text-muted hover:text-silver hover:border-silver/40'
                }`}
              >
                {period.label}
              </button>
            )
          })}
        </div>
      )}

      <div className="grid grid-cols-2 gap-2 px-3 pt-2">
        {cards.map((card) => (
          <div key={card.label} className={`bg-panelLight/50 border border-border rounded-xl p-3 ${cards.length % 2 === 1 && card === cards[cards.length - 1] ? 'col-span-2' : ''}`}>
            <card.icon className="w-4 h-4 text-silver/60" />
            <div className="text-xl font-bold text-white mt-1">{card.value}</div>
            <div className="text-[10px] text-muted">{card.label}</div>
          </div>
        ))}
      </div>

      <div className="px-3 pt-3">
        <div className="rounded-xl border border-border bg-bg/40 p-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium text-text">За {periodDays} дн.</span>
            <span className="text-[10px] text-muted">
              {loading && activeAnalytics ? 'Обновляем…' : rangeLabel}
            </span>
          </div>
          {error ? (
            <div role="alert" className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-danger">
              <span className="min-w-0 flex-1">Не удалось загрузить сводку: {error}</span>
              {onRetry && (
                <button
                  type="button"
                  onClick={onRetry}
                  className="min-h-11 desktop:min-h-7 px-3 rounded-lg border border-border text-silver text-xs desktop:text-[10px] hover:border-silver/50 transition-colors"
                >
                  Повторить
                </button>
              )}
            </div>
          ) : currentMetrics ? (
            <div className="mt-2 grid grid-cols-3 gap-2 text-center">
              {[
                { key: 'views', label: 'Просмотры' },
                { key: 'downloads', label: 'Скачивания' },
                { key: 'comments', label: 'Правки' },
              ].map((metric) => {
                const value = currentMetrics[metric.key]
                const delta = previousMetrics ? deltaLabel(value, previousMetrics[metric.key]) : ''
                return (
                  <div key={metric.key} className="min-w-0">
                    <div className="text-lg font-bold text-white tabular-nums leading-tight">{value}</div>
                    <div className="text-[9px] uppercase tracking-wider text-muted">{metric.label}</div>
                    {delta && (
                      <div className={`text-[9px] mt-0.5 ${String(delta).startsWith('-') ? 'text-danger/90' : 'text-emerald-300/90'}`}>
                        {delta} к пред. периоду
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          ) : loading ? (
            <div className="mt-2 text-[11px] text-muted" role="status">Загружаем сводку…</div>
          ) : (
            <div className="mt-2 text-[10px] text-muted leading-relaxed">
              Сводка по периодам временно недоступна — ниже показаны последние события.
            </div>
          )}
        </div>
      </div>

      <div className="px-4 pt-4 pb-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] uppercase tracking-[0.16em] text-muted">За {periodDays} дн.</span>
          <span className="text-[9px] text-muted flex flex-wrap items-center gap-x-2 gap-y-0.5 justify-end">
            <span className="inline-flex items-center gap-1"><span className="w-1.5 h-1.5 rounded-sm bg-silver inline-block" />просмотры</span>
            <span className="inline-flex items-center gap-1"><span className="w-1.5 h-1.5 rounded-sm bg-emerald-400 inline-block" />скачивания</span>
            <span className="inline-flex items-center gap-1"><span className="w-1.5 h-1.5 rounded-sm bg-[#ff453a] inline-block" />правки</span>
          </span>
        </div>
        <div className="mt-3 overflow-x-auto pb-1">
          <div className="flex items-end justify-between gap-1 h-24 px-1" style={chartMinWidth ? { minWidth: chartMinWidth } : undefined}>
            {daysList.map((day, index) => (
              <div
                key={day.key || index}
                className={`${denseChart ? 'shrink-0 min-w-[9px]' : 'flex-1 min-w-0'} flex flex-col items-center gap-1.5`}
                title={`${day.label}: просмотры ${day.views}, скачивания ${day.downloads}, правки ${day.comments}`}
                role="img"
                aria-label={`${day.label}: просмотры ${day.views}, скачивания ${day.downloads}, правки ${day.comments}`}
              >
                <div className="flex items-end justify-center gap-[2px] h-[68px] w-full">
                  <div className={`${denseChart ? 'w-[3px]' : 'w-1.5'} rounded-t bg-silver/80`} style={{ height: `${Math.max(2, (day.views / maxDay) * 68)}px` }} />
                  <div className={`${denseChart ? 'w-[3px]' : 'w-1.5'} rounded-t bg-emerald-400/80`} style={{ height: `${Math.max(2, (day.downloads / maxDay) * 68)}px` }} />
                  <div className={`${denseChart ? 'w-[3px]' : 'w-1.5'} rounded-t bg-[#ff453a]/80`} style={{ height: `${Math.max(2, (day.comments / maxDay) * 68)}px` }} />
                </div>
                {showDayLabel(index) ? (
                  <span className="text-[9px] text-muted truncate">{day.label}</span>
                ) : (
                  <span className="text-[9px] text-transparent select-none" aria-hidden="true">·</span>
                )}
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="px-4 pt-2 pb-2 flex items-center justify-between gap-2">
        <span className="text-[11px] uppercase tracking-[0.16em] text-muted">Активность</span>
        <span className="text-[10px] text-muted">{filteredEvents.length} из {eventList.length}</span>
      </div>
      <div className="px-3 pb-2 flex flex-wrap gap-1.5">
        {FILTERS.map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => setFilter(item.id)}
            aria-pressed={filter === item.id}
            className={`h-11 desktop:h-6 px-3.5 desktop:px-2 rounded-full border text-xs desktop:text-[10px] font-medium transition-colors ${
              filter === item.id
                ? 'bg-silver text-bg border-silver'
                : 'border-border text-muted hover:text-silver hover:border-silver/40'
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      <div className="px-3 pb-2 space-y-1.5">
        {eventList.length === 0 && (
          <div className="mt-6 text-center text-xs text-muted leading-relaxed">
            Событий пока нет.<br />Отправьте клиенту ссылку — здесь появятся просмотры и скачивания.
          </div>
        )}
        {eventList.length > 0 && filteredEvents.length === 0 && (
          <div className="mt-6 text-center text-xs text-muted">
            <div>Событий этого типа пока нет.</div>
            {filter !== 'all' && (
              <button
                type="button"
                onClick={() => setFilter('all')}
                className="mt-3 h-11 px-4 desktop:h-8 desktop:px-3 rounded-lg border border-border text-xs desktop:text-[11px] text-silver hover:border-silver/50 transition"
              >
                Показать все
              </button>
            )}
          </div>
        )}

        {filteredEvents.map((event) => {
          const meta = eventMeta[event.type] || eventMeta.view
          const Icon = meta.icon
          return (
            <div key={event.id} className="flex items-start gap-2.5 rounded-lg border border-border/70 bg-bg/40 px-2.5 py-2">
              <div className="w-6 h-6 rounded-md bg-panelLight border border-border flex items-center justify-center text-silver shrink-0">
                <Icon className="w-3.5 h-3.5" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-[11px] font-medium text-text">{meta.label}</span>
                  {event.type === 'comment' && event.meta?.kind === 'designer' && <Badge>дизайнер</Badge>}
                  {(event.type === 'download-model' || event.type === 'download-card') && event.meta?.shrinkPct > 0 && (
                    <Badge tone="success">усадка {event.meta.shrinkPct}%</Badge>
                  )}
                </div>
                <div className="text-[10px] text-muted mt-0.5 flex items-center gap-1.5">
                  <span>{event.visitorLabel || 'Дизайнер'}</span>
                  <span className="text-border">·</span>
                  <span>{formatDate(event.at)}</span>
                </div>
              </div>
            </div>
          )
        })}
      </div>

      {visitorList.length > 0 && (
        <div className="border-t border-border px-4 py-3">
          <div className="text-[10px] uppercase tracking-[0.16em] text-muted mb-2 flex items-center gap-1.5">
            <ClockIcon className="w-3 h-3" /> Гости
          </div>
          <div className="space-y-1.5 max-h-32 overflow-y-auto">
            {visitorList.map((visitor) => {
              const device = describeAgent(visitor.userAgent)
              const source = describeReferrer(visitor.referrer)
              return (
                <div key={visitor.id} className="text-[10px]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-silver truncate min-w-0">{visitor.label}</span>
                    <span className="text-muted shrink-0">{formatDate(visitor.lastSeen)}</span>
                  </div>
                  {(device || source) && (
                    <div className="text-muted/80 mt-0.5 truncate">
                      {[device, source ? `из ${source}` : ''].filter(Boolean).join(' · ')}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        </div>
      )}
      <div className="px-3 py-2.5 mt-2 border-t border-border/60 text-[10px] text-muted/80 leading-relaxed">
        Просмотры, скачивания и гости — оценочная статистика: события приходят из браузера клиента и могут быть неточными.
        Итоговые счётчики хранятся монотонно, а график за период и лента активности строятся по последним 2000 событиям.
      </div>
    </div>
  )
}
