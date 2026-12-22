import { useState } from 'react'

export default function Logo({ compact = false, className = '' }) {
  const [failed, setFailed] = useState(false)
  const sizeClass = compact ? 'h-10 w-10' : 'h-14 w-14 md:h-16 md:w-16'

  return (
    <div className={`flex items-center select-none shrink-0 ${className}`}>
      {failed ? (
        <span
          role="img"
          aria-label="JewelCast"
          className={`${sizeClass} inline-flex items-center justify-center text-silver font-bold text-xl`}
        >
          J
        </span>
      ) : (
        <img
          src="/jewelcast-logo-dark.png"
          alt="JewelCast"
          width={compact ? 40 : 64}
          height={compact ? 40 : 64}
          decoding="async"
          className={`${sizeClass} object-cover object-center`}
          onError={() => setFailed(true)}
        />
      )}
    </div>
  )
}
