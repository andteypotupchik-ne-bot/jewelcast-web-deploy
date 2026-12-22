import { TelegramIcon } from './components/ui/icons'

const base = {
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.8,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  viewBox: '0 0 24 24',
  'aria-hidden': true,
}

const HOST_PLATFORMS = [
  { platform: 'instagram', name: 'Instagram', domains: ['instagram.com'] },
  { platform: 'telegram', name: 'Telegram', domains: ['t.me', 'telegram.me'] },
  { platform: 'whatsapp', name: 'WhatsApp', domains: ['wa.me', 'whatsapp.com'] },
  { platform: 'vk', name: 'VK', domains: ['vk.com'] },
  { platform: 'youtube', name: 'YouTube', domains: ['youtube.com', 'youtu.be'] },
  { platform: 'tiktok', name: 'TikTok', domains: ['tiktok.com'] },
  { platform: 'behance', name: 'Behance', domains: ['behance.net'] },
  { platform: 'dribbble', name: 'Dribbble', domains: ['dribbble.com'] },
  { platform: 'kwork', name: 'Kwork', domains: ['kwork.ru'] },
  { platform: 'fl', name: 'FL.ru', domains: ['fl.ru'] },
  { platform: 'freelancehunt', name: 'Freelancehunt', domains: ['freelancehunt.com'] },
  { platform: 'etsy', name: 'Etsy', domains: ['etsy.com'] },
]

function LetterIcon({ children, className = '' }) {
  return (
    <span className={`${className} inline-flex items-center justify-center font-bold leading-none tracking-tight`} aria-hidden="true">
      {children}
    </span>
  )
}

// Синхронно с серверным sanitizeHttpUrl: только http(s), без пробелов и
// управляющих символов, с ограничением длины. Возвращает безопасный href или null.
export function safePortfolioHref(value, maxLength = 500) {
  if (typeof value !== 'string') return null
  const raw = value.trim()
  if (!raw || raw.length > maxLength) return null
  for (let index = 0; index < raw.length; index += 1) {
    const code = raw.charCodeAt(index)
    if (code <= 0x20 || code === 0x7f) return null
  }
  if (!/^https?:\/\//i.test(raw)) return null
  try {
    const parsed = new URL(raw)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
  } catch {
    return null
  }
  return raw
}

export const sanitizePortfolioUrl = safePortfolioHref

function hostMatches(host, domain) {
  return host === domain || host.endsWith(`.${domain}`)
}

function isPinterestHost(host) {
  return /(^|\.)pinterest\.[a-z]{2,}(\.[a-z]{2,})?$/.test(host)
}

function detectPlatform(host) {
  if (!host) return { platform: 'web', name: 'Сайт' }
  if (isPinterestHost(host)) return { platform: 'pinterest', name: 'Pinterest' }
  for (const entry of HOST_PLATFORMS) {
    if (entry.domains.some((domain) => hostMatches(host, domain))) {
      return { platform: entry.platform, name: entry.name }
    }
  }
  return { platform: 'web', name: 'Сайт' }
}

export function portfolioLinkMeta(url = '', label = '') {
  const rawLabel = String(label || '').trim()
  const href = safePortfolioHref(url)
  let host = ''
  if (href) {
    try {
      host = new URL(href).hostname.toLowerCase().replace(/^www\./, '').replace(/\.$/, '')
    } catch {
      host = ''
    }
  }
  const { platform, name } = detectPlatform(host)
  return { platform, name, host, label: rawLabel, url: href, href }
}

export function PortfolioLinkIcon({ url, label, className = 'w-4 h-4' }) {
  const { platform } = portfolioLinkMeta(url, label)
  const props = { ...base, className, width: '1em', height: '1em' }
  switch (platform) {
    case 'telegram':
      return <TelegramIcon className={className} />
    case 'instagram':
      return (
        <svg {...props}>
          <rect x="3.5" y="3.5" width="17" height="17" rx="5" />
          <circle cx="12" cy="12" r="4" />
          <circle cx="17.2" cy="6.8" r="1" fill="currentColor" stroke="none" />
        </svg>
      )
    case 'whatsapp':
      return (
        <svg {...props}>
          <path d="M20.5 11.5a8.5 8.5 0 0 1-12.6 7.4L3.5 20l1.2-4.2A8.5 8.5 0 1 1 20.5 11.5Z" />
          <path d="M8.8 8.6c0 3.1 2.5 5.6 5.6 5.6l.9-1.4-2.1-.9-.8.8c-1-.4-1.8-1.2-2.2-2.2l.8-.8-.9-2.1-1.3.9Z" />
        </svg>
      )
    case 'youtube':
      return (
        <svg {...props}>
          <rect x="3" y="6" width="18" height="12" rx="4" />
          <path d="m10 9.5 5 2.5-5 2.5Z" fill="currentColor" stroke="none" />
        </svg>
      )
    case 'tiktok':
      return (
        <svg {...props}>
          <path d="M14.5 4v9.2a3.3 3.3 0 1 1-2.8-3.2" />
          <path d="M14.5 4c.5 2.4 2.1 3.8 4.5 4" />
        </svg>
      )
    case 'dribbble':
      return (
        <svg {...props}>
          <circle cx="12" cy="12" r="9" />
          <path d="M4.8 8.8c4.6 1.5 8.9 1.2 12.8-1.4M5.5 17c2.4-4 6.2-6.4 12.9-6.2M9 3.7c2.9 3.2 5 7.4 6 14.3" />
        </svg>
      )
    case 'pinterest':
      return (
        <svg {...props}>
          <circle cx="12" cy="12" r="9" />
          <path d="M10 20c1-3.4 2.1-6.9 3.1-9.6M9.7 13.6c.5 1.4 1.7 2.2 3.2 2.2 2.2 0 3.8-1.8 3.8-4.3 0-2.6-2-4.5-4.8-4.5-3 0-5 1.8-5 4.2 0 1 .4 2 1.2 2.5" />
        </svg>
      )
    case 'vk':
      return <LetterIcon className={className}><span className="text-[0.72em] font-extrabold">VK</span></LetterIcon>
    case 'behance':
      return <LetterIcon className={className}><span className="text-[0.72em] font-extrabold">Bē</span></LetterIcon>
    case 'kwork':
      return <LetterIcon className={className}><span className="text-[0.85em] font-extrabold">K</span></LetterIcon>
    case 'fl':
      return <LetterIcon className={className}><span className="text-[0.68em] font-extrabold">FL</span></LetterIcon>
    case 'freelancehunt':
      return <LetterIcon className={className}><span className="text-[0.6em] font-extrabold">FH</span></LetterIcon>
    case 'etsy':
      return <LetterIcon className={className}><span className="text-[0.8em] font-extrabold">E</span></LetterIcon>
    default:
      return (
        <svg {...props}>
          <circle cx="12" cy="12" r="9" />
          <path d="M3 12h18M12 3c2.6 2.5 4 5.5 4 9s-1.4 6.5-4 9c-2.6-2.5-4-5.5-4-9s1.4-6.5 4-9Z" />
        </svg>
      )
  }
}
