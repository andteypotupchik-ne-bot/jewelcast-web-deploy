export default function Logo({ compact = false, className = '' }) {
  return (
    <div className={`flex items-center select-none shrink-0 ${className}`}>
      <img
        src="/jewelcast-logo-dark.png"
        alt="JewelCast"
        className={`${compact ? 'h-10 w-10' : 'h-14 w-14 md:h-16 md:w-16'} object-cover object-center`}
        onError={(event) => {
          event.target.style.display = 'none'
          event.target.parentElement.innerHTML = '<span class="text-silver font-bold text-xl">J</span>'
        }}
      />
      <span className="sr-only">JewelCast</span>
    </div>
  )
}
