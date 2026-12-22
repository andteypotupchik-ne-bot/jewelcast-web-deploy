export default function PartSwitcher({ parts = [], active = 'assembly', onChange, commentCounts = {}, className = '' }) {
  if (!parts.length) return null
  const counts = commentCounts || {}

  const badge = (count) =>
    count > 0 && (
      <span className="absolute -top-1 -right-1 min-w-[15px] h-[15px] px-1 rounded-full bg-danger text-white text-[9px] font-bold flex items-center justify-center border border-panel">
        {count > 99 ? '99+' : count}
      </span>
    )

  return (
    <div className={`part-switcher absolute z-20 max-w-[calc(100%-24px)] ${className}`}>
      <div role="group" aria-label="Детали модели" className="bg-panel/95 border border-border rounded-xl shadow-2xl px-1.5 py-1.5 flex items-center gap-1.5 overflow-x-auto">
        <button
          type="button"
          onClick={() => onChange?.('assembly')}
          aria-pressed={active === 'assembly'}
          title={counts.assembly ? `Активных правок: ${counts.assembly}` : 'Вся сборка'}
          className={`relative shrink-0 h-11 px-3.5 desktop:h-8 desktop:px-3 rounded-lg text-xs desktop:text-[11px] font-semibold whitespace-nowrap transition-colors ${
            active === 'assembly' ? 'bg-silver text-bg' : 'text-muted hover:text-silver hover:bg-panelLight'
          }`}
        >
          Сборка
          {badge(counts.assembly || 0)}
        </button>
        {parts.map((part, index) => {
          const count = counts[part.id] || 0
          return (
            <button
              key={part.id || index}
              type="button"
              onClick={() => onChange?.(part.id)}
              aria-pressed={active === part.id}
              aria-label={`${part.name}${count ? `, активных правок: ${count}` : ''}`}
              title={`${part.name}${count ? ` · активных правок: ${count}` : ''}`}
              className={`relative w-11 h-11 desktop:w-8 desktop:h-8 rounded-lg text-xs desktop:text-[11px] font-semibold shrink-0 transition-colors ${
                active === part.id ? 'bg-silver text-bg' : 'text-muted hover:text-silver hover:bg-panelLight'
              }`}
            >
              {index + 1}
              {badge(count)}
            </button>
          )
        })}
      </div>
    </div>
  )
}
