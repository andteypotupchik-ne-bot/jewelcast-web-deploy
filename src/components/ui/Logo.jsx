import { useState } from 'react'

// Логотип-монограмма JewelCast. Использует оптимизированные квадратные
// ассеты (WebP + PNG fallback) вместо исходного PNG 1983×793.
export default function Logo({ compact = false, className = '' }) {
  const [failed, setFailed] = useState(false)
  const sizeClass = compact ? 'h-10 w-10' : 'h-14 w-14 md:h-16 md:w-16'
  const dimension = compact ? 40 : 64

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
        <picture className={`${sizeClass} block shrink-0`}>
          <source srcSet="/logo-mark.webp" type="image/webp" />
          <img
            src="/logo-mark.png"
            alt="JewelCast"
            width={dimension}
            height={dimension}
            decoding="async"
            draggable="false"
            className={`${sizeClass} block object-contain`}
            onError={() => setFailed(true)}
          />
        </picture>
      )}
    </div>
  )
}
