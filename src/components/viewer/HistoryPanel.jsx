import { useMemo, useState } from 'react'
import { formatDate } from '../../api'
import { calculateWeight } from '../../utils'
import {
  CheckIcon,
  ClockIcon,
  CubeIcon,
  DiamondIcon,
  EyeIcon,
  EyeOffIcon,
  LinkIcon,
  MessageIcon,
  RulerIcon,
  TrashIcon,
  UploadIcon,
} from '../ui/icons'

const SILVER_DENSITY = 10.4
const PAGE_SIZE = 20

const FILTERS = [
  { id: 'all', label: 'Все' },
  { id: 'versions', label: 'Версии' },
  { id: 'comments', label: 'Правки' },
  { id: 'link', label: 'Ссылка' },
  { id: 'other', label: 'Прочее' },
]

const CATEGORY_BY_TYPE = {
  'model-create': 'versions',
  'version-upload': 'versions',
  'version-delete': 'versions',
  'comment-add': 'comments',
  'comment-reply': 'comments',
  'comment-reply-remove': 'comments',
  'comment-resolve': 'comments',
  'comment-reopen': 'comments',
  'comment-hide': 'comments',
  'comment-unhide': 'comments',
  'comment-delete': 'comments',
  'share-create': 'link',
  'share-update': 'link',
  'share-revoke': 'link',
  'request-3d': 'link',
  'no-edits': 'link',
  'client-delete': 'link',
  'frames-update': 'link',
  rename: 'other',
  tags: 'other',
  smoothing: 'other',
  'stones-upload': 'other',
  'stones-delete': 'other',
  'stones-table': 'other',
  parts: 'other',
  'model-delete': 'other',
  'model-restore': 'other',
}

function categoryOf(type) {
  return CATEGORY_BY_TYPE[type] || 'other'
}

const TYPE_META = {
  'model-create': { label: 'Модель', icon: CubeIcon, cls: 'border-sky-400/35 bg-sky-400/10 text-sky-200' },
  'version-upload': { label: 'Версия', icon: UploadIcon, cls: 'border-emerald-400/35 bg-emerald-400/10 text-emerald-200' },
  'version-delete': { label: 'Версия удалена', icon: TrashIcon, cls: 'border-rose-400/35 bg-rose-400/10 text-rose-200' },
  'comment-add': { label: 'Правка', icon: MessageIcon, cls: 'border-amber-400/35 bg-amber-400/10 text-amber-200' },
  'comment-reply': { label: 'Ответ', icon: MessageIcon, cls: 'border-emerald-400/35 bg-emerald-400/10 text-emerald-200' },
  'comment-reply-remove': { label: 'Ответ удалён', icon: MessageIcon, cls: 'border-border bg-bg text-muted' },
  'comment-resolve': { label: 'Решено', icon: CheckIcon, cls: 'border-emerald-400/35 bg-emerald-400/10 text-emerald-200' },
  'comment-reopen': { label: 'В работу', icon: MessageIcon, cls: 'border-amber-400/35 bg-amber-400/10 text-amber-200' },
  'comment-hide': { label: 'Скрыто', icon: EyeOffIcon, cls: 'border-border bg-bg text-muted' },
  'comment-unhide': { label: 'Показано', icon: EyeIcon, cls: 'border-sky-400/35 bg-sky-400/10 text-sky-200' },
  'comment-delete': { label: 'Удалено', icon: TrashIcon, cls: 'border-rose-400/35 bg-rose-400/10 text-rose-200' },
  'share-create': { label: 'Ссылка', icon: LinkIcon, cls: 'border-sky-400/35 bg-sky-400/10 text-sky-200' },
  'share-update': { label: 'Настройки ссылки', icon: LinkIcon, cls: 'border-sky-400/35 bg-sky-400/10 text-sky-200' },
  'share-revoke': { label: 'Ссылка отозвана', icon: LinkIcon, cls: 'border-rose-400/35 bg-rose-400/10 text-rose-200' },
  'request-3d': { label: 'Запрос 3D', icon: EyeIcon, cls: 'border-amber-400/35 bg-amber-400/10 text-amber-200' },
  'no-edits': { label: 'Завершено', icon: CheckIcon, cls: 'border-emerald-400/35 bg-emerald-400/10 text-emerald-200' },
  'client-delete': { label: 'Удалено у клиента', icon: TrashIcon, cls: 'border-border bg-bg text-muted' },
  'frames-update': { label: '2D-кадры', icon: EyeIcon, cls: 'border-sky-400/35 bg-sky-400/10 text-sky-200' },
  rename: { label: 'Название', icon: RulerIcon, cls: 'border-border bg-bg text-silver' },
  tags: { label: 'Теги', icon: RulerIcon, cls: 'border-border bg-bg text-silver' },
  smoothing: { label: 'Экспорт', icon: CubeIcon, cls: 'border-border bg-bg text-silver' },
  'stones-upload': { label: 'Камни', icon: DiamondIcon, cls: 'border-sky-400/35 bg-sky-400/10 text-sky-200' },
  'stones-delete': { label: 'Камни удалены', icon: DiamondIcon, cls: 'border-rose-400/35 bg-rose-400/10 text-rose-200' },
  'stones-table': { label: 'Таблица камней', icon: DiamondIcon, cls: 'border-border bg-bg text-silver' },
  parts: { label: 'Детали', icon: CubeIcon, cls: 'border-border bg-bg text-silver' },
  'model-delete': { label: 'Корзина', icon: TrashIcon, cls: 'border-rose-400/35 bg-rose-400/10 text-rose-200' },
  'model-restore': { label: 'Восстановлено', icon: ClockIcon, cls: 'border-emerald-400/35 bg-emerald-400/10 text-emerald-200' },
}

const ACTOR_META = {
  designer: { label: 'Дизайнер', cls: 'border-silver/25 bg-silver/10 text-silver' },
  client: { label: 'Клиент', cls: 'border-sky-400/30 bg-sky-400/10 text-sky-200' },
  system: { label: 'Система', cls: 'border-border bg-bg text-muted' },
}

function fmtNumber(value, digits = 2) {
  const num = Number(value)
  if (!Number.isFinite(num)) return ''
  return num.toLocaleString('ru-RU', { maximumFractionDigits: digits })
}

function cm3(volume) {
  const num = Number(volume)
  if (!Number.isFinite(num) || num <= 0) return ''
  return `${fmtNumber(num / 1000, 2)} см³`
}

function grams(volume) {
  const num = Number(volume)
  if (!Number.isFinite(num) || num <= 0) return ''
  return `${fmtNumber(calculateWeight(num, SILVER_DENSITY), 2)} г`
}

function wallMm(value) {
  const num = Number(value)
  if (!Number.isFinite(num) || num <= 0) return ''
  return `${fmtNumber(num, 2)} мм`
}

function bboxText(bbox) {
  if (!bbox || typeof bbox !== 'object') return ''
  const x = Number(bbox.x)
  const y = Number(bbox.y)
  const z = Number(bbox.z)
  if (![x, y, z].every((value) => Number.isFinite(value) && value >= 0)) return ''
  if (x === 0 && y === 0 && z === 0) return ''
  return `${fmtNumber(x, 1)} × ${fmtNumber(y, 1)} × ${fmtNumber(z, 1)} мм`
}

function metricRows(meta) {
  const before = meta?.before && typeof meta.before === 'object' ? meta.before : null
  const after = meta?.after && typeof meta.after === 'object' ? meta.after : null
  if (!before && !after) return []
  const rows = []

  const volumeBefore = cm3(before?.volume)
  const volumeAfter = cm3(after?.volume)
  if (volumeBefore || volumeAfter) {
    let delta = ''
    if (before?.volume > 0 && after?.volume > 0) {
      const percent = ((after.volume - before.volume) / before.volume) * 100
      if (Math.abs(percent) >= 0.05) delta = `${percent > 0 ? '+' : ''}${fmtNumber(percent, 1)}%`
    }
    rows.push({
      key: 'volume',
      label: 'Объём',
      before: volumeBefore,
      after: volumeAfter,
      delta,
    })
  }

  const weightBefore = grams(before?.volume)
  const weightAfter = grams(after?.volume)
  if (weightBefore || weightAfter) {
    rows.push({
      key: 'weight',
      label: 'Вес 925',
      before: weightBefore,
      after: weightAfter,
      delta: '',
    })
  }

  const wallBefore = wallMm(before?.minWallThickness)
  const wallAfter = wallMm(after?.minWallThickness)
  if (wallBefore || wallAfter) {
    let delta = ''
    if (Number(before?.minWallThickness) > 0 && Number(after?.minWallThickness) > 0) {
      const diff = Number(after.minWallThickness) - Number(before.minWallThickness)
      if (Math.abs(diff) >= 0.005) delta = `${diff > 0 ? '+' : ''}${fmtNumber(diff, 2)} мм`
    }
    rows.push({
      key: 'wall',
      label: 'Мин. стенка',
      before: wallBefore,
      after: wallAfter,
      delta,
    })
  }

  const bboxBefore = bboxText(before?.bbox)
  const bboxAfter = bboxText(after?.bbox)
  if (bboxBefore || bboxAfter) {
    rows.push({
      key: 'bbox',
      label: 'Габариты',
      before: bboxBefore,
      after: bboxAfter,
      delta: '',
    })
  }

  return rows
}

function MetricChange({ row }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5 rounded-lg border border-border/70 bg-panel/60 px-2.5 py-1.5">
      <span className="text-[10px] uppercase tracking-wide text-muted">{row.label}</span>
      <span className="text-[11px] text-silver tabular-nums text-right break-words">
        {row.before && row.after ? (
          <>
            <span className="text-muted">{row.before}</span>
            <span className="mx-1 text-muted" aria-hidden="true">→</span>
            <span className="font-semibold text-white">{row.after}</span>
          </>
        ) : row.after ? (
          <span className="font-semibold text-white">{row.after}</span>
        ) : (
          <span className="text-muted">было {row.before}</span>
        )}
        {row.delta ? <span className="ml-1.5 text-[10px] text-amber-200">{row.delta}</span> : null}
      </span>
    </div>
  )
}

function HistoryEntry({ entry, isLast }) {
  const meta = TYPE_META[entry.type] || { label: 'Изменение', icon: ClockIcon, cls: 'border-border bg-bg text-muted' }
  const actor = ACTOR_META[entry.actorType] || ACTOR_META.designer
  const Icon = meta.icon
  const date = formatDate(entry.at)
  const metrics = metricRows(entry.meta)
  const actorName = String(entry.actorName || '').trim()
  const showActorName = actorName && actorName !== actor.label

  return (
    <li className="relative pl-8">
      {!isLast && <span className="absolute left-[13px] top-7 bottom-[-14px] w-px bg-border" aria-hidden="true" />}
      <span
        className={`absolute left-0 top-0.5 w-[27px] h-[27px] rounded-full border flex items-center justify-center ${meta.cls}`}
        aria-hidden="true"
      >
        <Icon className="w-3.5 h-3.5" />
      </span>
      <div className="rounded-xl border border-border bg-bg/60 px-3 py-2.5">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${meta.cls}`}>
            {meta.label}
          </span>
          <span className={`inline-flex items-center max-w-full min-w-0 rounded-full border px-2 py-0.5 text-[10px] font-medium ${actor.cls}`}>
            <span className="shrink-0">{actor.label}</span>
            {showActorName ? <span className="ml-1 font-normal opacity-80 truncate">· {actorName}</span> : null}
          </span>
          {entry.versionLabel ? (
            <span className="inline-flex items-center gap-1 rounded-full border border-border bg-panel px-2 py-0.5 text-[10px] text-muted max-w-full">
              <ClockIcon className="w-3 h-3 shrink-0" />
              <span className="truncate">{entry.versionLabel}</span>
            </span>
          ) : null}
          <span className="ml-auto text-[10px] text-muted tabular-nums whitespace-nowrap">{date}</span>
        </div>

        <div className="mt-1.5 text-[13px] font-semibold text-white leading-snug break-words">{entry.summary}</div>
        {entry.detail ? (
          <div className="mt-1 text-[11px] leading-relaxed text-silver/85 whitespace-pre-line break-words">
            {entry.detail}
          </div>
        ) : null}

        {metrics.length > 0 && (
          <div className="mt-2 space-y-1" aria-label="Изменения параметров версии">
            {metrics.map((row) => (
              <MetricChange key={row.key} row={row} />
            ))}
          </div>
        )}
      </div>
    </li>
  )
}

export default function HistoryPanel({ model, onRefresh }) {
  const [filter, setFilter] = useState('all')
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE)
  const [refreshing, setRefreshing] = useState(false)

  const entries = useMemo(
    () => (Array.isArray(model?.history) ? model.history.filter((entry) => entry && typeof entry === 'object') : []),
    [model?.history],
  )

  const counts = useMemo(() => {
    const result = { all: entries.length, versions: 0, comments: 0, link: 0, other: 0 }
    for (const entry of entries) {
      const category = categoryOf(entry.type)
      result[category] = (result[category] || 0) + 1
    }
    return result
  }, [entries])

  const filtered = useMemo(() => {
    if (filter === 'all') return entries
    return entries.filter((entry) => categoryOf(entry.type) === filter)
  }, [entries, filter])

  const visible = filtered.slice(0, visibleCount)
  const hiddenCount = Math.max(0, filtered.length - visible.length)

  const selectFilter = (next) => {
    setFilter(next)
    setVisibleCount(PAGE_SIZE)
  }

  const refresh = async () => {
    if (!onRefresh || refreshing) return
    setRefreshing(true)
    try {
      await onRefresh()
    } finally {
      setRefreshing(false)
    }
  }

  return (
    <div className="p-3.5 space-y-3">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="text-sm font-semibold text-white">Журнал изменений</div>
          <div className="mt-0.5 text-[11px] text-muted leading-relaxed">
            Хронология модели: версии, правки, ответы и настройки ссылки
          </div>
        </div>
        {onRefresh && (
          <button
            type="button"
            onClick={() => { void refresh() }}
            disabled={refreshing}
            title="Обновить журнал"
            aria-label="Обновить журнал"
            className="shrink-0 min-h-11 h-11 desktop:min-h-9 desktop:h-9 px-3 rounded-lg border border-border text-xs text-silver hover:border-silver/50 hover:text-white transition disabled:opacity-50 inline-flex items-center gap-1.5"
          >
            <ClockIcon className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            {refreshing ? '…' : 'Обновить'}
          </button>
        )}
      </div>

      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Фильтр журнала по типу событий">
        {FILTERS.map((item) => {
          const active = filter === item.id
          const count = counts[item.id] || 0
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => selectFilter(item.id)}
              aria-pressed={active}
              className={`min-h-11 desktop:min-h-9 px-2.5 rounded-lg border text-[11px] font-medium inline-flex items-center gap-1 transition ${
                active
                  ? 'border-silver/50 bg-silver/10 text-white'
                  : 'border-border bg-bg/60 text-muted hover:text-silver hover:border-silver/30'
              }`}
            >
              {item.label}
              <span className={`text-[10px] tabular-nums ${active ? 'text-silver' : 'text-muted/70'}`}>{count}</span>
            </button>
          )
        })}
      </div>

      {filtered.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border px-4 py-6 text-center text-xs text-muted leading-relaxed">
          {entries.length === 0
            ? 'Журнал пока пуст. Он заполнится автоматически, когда вы загрузите версию или измените модель.'
            : 'В этой категории пока нет событий.'}
        </div>
      ) : (
        <ol className="space-y-3.5" aria-label="События журнала изменений">
          {visible.map((entry, index) => (
            <HistoryEntry key={entry.id || `${entry.at}-${entry.type}-${index}`} entry={entry} isLast={index === visible.length - 1 && hiddenCount === 0} />
          ))}
        </ol>
      )}

      {hiddenCount > 0 && (
        <button
          type="button"
          onClick={() => setVisibleCount((value) => value + PAGE_SIZE)}
          className="w-full min-h-11 h-11 rounded-xl border border-border text-xs font-medium text-silver hover:border-silver/50 hover:text-white transition"
        >
          Показать ещё {Math.min(hiddenCount, PAGE_SIZE)}
        </button>
      )}

      <div className="rounded-xl border border-border bg-bg/50 px-3 py-2.5 text-[11px] text-muted leading-relaxed">
        Журнал ведётся автоматически в хронологическом порядке и виден только владельцу модели.
        Записи о версиях показывают, кто и когда загрузил версию, её заметку и изменения объёма, веса и минимальной стенки.
      </div>
    </div>
  )
}
