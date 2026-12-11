export default function PartSwitcher({ parts = [], active = 'assembly', onChange, className = '' }) {
  if (!parts.length) return null
  return (
    <div className={`absolute z-20 left-1/2 -translate-x-1/2 top-16 md:top-4 max-w-[calc(100%-24px)] ${className}`}>
      <div className="bg-panel/95 backdrop-blur border border-border rounded-xl shadow-2xl px-1.5 py-1.5 flex items-center gap-1 overflow-x-auto">
        <button
          type="button"
          onClick={() => onChange?.('assembly')}
          className={`h-8 px-3 rounded-lg text-[11px] font-semibold whitespace-nowrap transition-colors ${
            active === 'assembly' ? 'bg-silver text-bg' : 'text-muted hover:text-silver hover:bg-panelLight'
          }`}
        >
          Сборка
        </button>
        {parts.map((part, index) => (
          <button
            key={part.id || index}
            type="button"
            onClick={() => onChange?.(part.id)}
            title={part.name}
            className={`w-8 h-8 rounded-lg text-[11px] font-semibold shrink-0 transition-colors ${
              active === part.id ? 'bg-silver text-bg' : 'text-muted hover:text-silver hover:bg-panelLight'
            }`}
          >
            {index + 1}
          </button>
        ))}
      </div>
    </div>
  )
}
