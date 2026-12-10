export default function Logo({ compact = false, className = '' }) {
  return (
    <div className={`flex items-center gap-2 select-none ${className}`}>
      <img
        src="/jewelcast-logo.png"
        alt="JewelCast"
        className={compact ? 'h-7 md:h-8 w-auto object-contain' : 'h-9 md:h-11 w-auto object-contain'}
        onError={(event) => {
          event.target.style.display = 'none'
          event.target.parentElement.innerHTML = '<span class="text-silver font-bold text-xl">JewelCast</span>'
        }}
      />
      <span className="sr-only">JewelCast</span>
    </div>
  )
}
