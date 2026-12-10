export function Spinner({ className = 'w-5 h-5' }) {
  return (
    <svg className={`animate-spin ${className}`} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
      <path className="opacity-90" fill="currentColor" d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z" />
    </svg>
  )
}

export function Badge({ children, tone = 'default', className = '' }) {
  const tones = {
    default: 'bg-panelLight text-muted border-border',
    silver: 'bg-silver/10 text-silver border-silver/30',
    danger: 'bg-danger/15 text-danger border-danger/30',
    success: 'bg-emerald-500/10 text-emerald-300 border-emerald-400/30',
  }
  return (
    <span className={`inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide px-2 py-0.5 rounded border ${tones[tone] || tones.default} ${className}`}>
      {children}
    </span>
  )
}
