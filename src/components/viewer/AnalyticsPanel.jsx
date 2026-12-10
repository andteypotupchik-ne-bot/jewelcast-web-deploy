import { Badge } from '../ui/Bits'
import { EyeIcon, DownloadIcon, MessageIcon, UserIcon, ChartIcon, ClockIcon } from '../ui/icons'
import { formatDate } from '../../api'

const eventMeta = {
  view: { icon: EyeIcon, label: 'Открыл модель', tone: 'silver' },
  'download-model': { icon: DownloadIcon, label: 'Скачал STL', tone: 'success' },
  'download-card': { icon: DownloadIcon, label: 'Скачал техкарту', tone: 'success' },
  comment: { icon: MessageIcon, label: 'Оставил правку', tone: 'danger' },
  delete: { icon: UserIcon, label: 'Удалил у себя', tone: 'default' },
  measure: { icon: ChartIcon, label: 'Замерял', tone: 'default' },
}

export default function AnalyticsPanel({ counts, events = [], visitors = [] }) {
  const cards = [
    { label: 'Просмотры', value: counts?.views ?? 0, icon: EyeIcon },
    { label: 'Скачивания', value: counts?.downloads ?? 0, icon: DownloadIcon },
    { label: 'Техкарты', value: counts?.cards ?? 0, icon: DownloadIcon },
    { label: 'Гости', value: counts?.visitors ?? 0, icon: UserIcon },
  ]

  return (
    <div className="flex flex-col h-full">
      <div className="px-4 pt-4 pb-2">
        <span className="text-[11px] uppercase tracking-[0.16em] text-muted">Аналитика</span>
      </div>

      <div className="grid grid-cols-2 gap-2 px-3">
        {cards.map((card) => (
          <div key={card.label} className="bg-panelLight/50 border border-border rounded-xl p-3">
            <card.icon className="w-4 h-4 text-silver/60" />
            <div className="text-xl font-bold text-white mt-1">{card.value}</div>
            <div className="text-[10px] text-muted">{card.label}</div>
          </div>
        ))}
      </div>

      <div className="px-4 pt-4 pb-2 flex items-center justify-between">
        <span className="text-[11px] uppercase tracking-[0.16em] text-muted">Активность</span>
        <span className="text-[10px] text-muted">{events.length} событий</span>
      </div>

      <div className="flex-1 overflow-y-auto px-3 pb-4 space-y-1.5">
        {events.length === 0 && (
          <div className="mt-6 text-center text-xs text-muted leading-relaxed">
            Событий пока нет.<br />Отправьте клиенту ссылку — здесь появятся просмотры и скачивания.
          </div>
        )}

        {events.map((event) => {
          const meta = eventMeta[event.type] || eventMeta.view
          const Icon = meta.icon
          return (
            <div key={event.id} className="flex items-start gap-2.5 rounded-lg border border-border/70 bg-bg/40 px-2.5 py-2">
              <div className="w-6 h-6 rounded-md bg-panelLight border border-border flex items-center justify-center text-silver shrink-0">
                <Icon className="w-3.5 h-3.5" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="text-[11px] font-medium text-text">{meta.label}</span>
                  {event.type === 'comment' && event.meta?.kind === 'designer' && <Badge>designer</Badge>}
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

      {visitors.length > 0 && (
        <div className="border-t border-border px-4 py-3">
          <div className="text-[10px] uppercase tracking-[0.16em] text-muted mb-2 flex items-center gap-1.5">
            <ClockIcon className="w-3 h-3" /> Гости
          </div>
          <div className="space-y-1 max-h-24 overflow-y-auto">
            {visitors.map((visitor) => (
              <div key={visitor.id} className="flex items-center justify-between text-[10px]">
                <span className="text-silver">{visitor.label}</span>
                <span className="text-muted">{formatDate(visitor.lastSeen)}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
