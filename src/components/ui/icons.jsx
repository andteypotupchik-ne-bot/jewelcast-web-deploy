const base = {
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.8,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  viewBox: '0 0 24 24',
  width: '1em',
  height: '1em',
  focusable: 'false',
  'aria-hidden': true,
}

export const ShieldIcon = (props) => (
  <svg {...base} {...props}>
    <path d="M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6l-8-3Z" />
    <path d="m9 12 2 2 4-4" />
  </svg>
)
export const UploadIcon = (props) => (
  <svg {...base} {...props}>
    <path d="M12 16V4" /><path d="m7 9 5-5 5 5" /><path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" />
  </svg>
)
export const PlusIcon = (props) => (
  <svg {...base} {...props}><path d="M12 5v14" /><path d="M5 12h14" /></svg>
)
export const LinkIcon = (props) => (
  <svg {...base} {...props}>
    <path d="M10 13a5 5 0 0 0 7.07 0l2.12-2.12a5 5 0 0 0-7.07-7.07l-1.2 1.2" />
    <path d="M14 11a5 5 0 0 0-7.07 0L4.8 13.12a5 5 0 0 0 7.07 7.07l1.2-1.2" />
  </svg>
)
export const PortfolioIcon = (props) => (
  <svg {...base} {...props}>
    <rect x="3" y="3" width="18" height="18" rx="4" />
    <circle cx="12" cy="10" r="2.6" />
    <path d="M7 18c.8-2.2 2.7-3.4 5-3.4s4.2 1.2 5 3.4" />
  </svg>
)
export const TrashIcon = (props) => (
  <svg {...base} {...props}>
    <path d="M3 6h18" /><path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2" />
    <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" /><path d="M10 11v6" /><path d="M14 11v6" />
  </svg>
)
export const EyeIcon = (props) => (
  <svg {...base} {...props}>
    <path d="M2 12s3.5-6.5 10-6.5S22 12 22 12s-3.5 6.5-10 6.5S2 12 2 12Z" /><circle cx="12" cy="12" r="2.8" />
  </svg>
)
export const EyeOffIcon = (props) => (
  <svg {...base} {...props}>
    <path d="m3 3 18 18" />
    <path d="M10.6 5.6A10.8 10.8 0 0 1 12 5.5c6.5 0 10 6.5 10 6.5a18 18 0 0 1-3.2 4.2" />
    <path d="M6.1 6.1C3.5 8 2 12 2 12s3.5 6.5 10 6.5c1.7 0 3.2-.4 4.5-1.1" />
    <path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" />
  </svg>
)
export const DownloadIcon = (props) => (
  <svg {...base} {...props}>
    <path d="M12 4v12" /><path d="m7 11 5 5 5-5" /><path d="M5 20h14" />
  </svg>
)
export const MessageIcon = (props) => (
  <svg {...base} {...props}>
    <path d="M21 12a8 8 0 0 1-8 8H5l-2 2V12a9 9 0 0 1 9-9h1a8 8 0 0 1 8 8Z" />
  </svg>
)
export const RulerIcon = (props) => (
  <svg {...base} {...props}>
    <path d="m3 17 14-14 4 4L7 21H3v-4Z" /><path d="m8 12 2 2" /><path d="m11 9 2 2" /><path d="m14 6 2 2" />
  </svg>
)
export const ScissorsIcon = (props) => (
  <svg {...base} {...props}>
    <circle cx="6" cy="6" r="2.5" /><circle cx="6" cy="18" r="2.5" />
    <path d="M8 7.5 20 18" /><path d="M8 16.5 20 6" />
  </svg>
)
export const CubeIcon = (props) => (
  <svg {...base} {...props}>
    <path d="M12 2 21 7v10l-9 5-9-5V7l9-5Z" /><path d="m3.5 7.2 8.5 4.8 8.5-4.8" /><path d="M12 12v10" />
  </svg>
)
export const HomeIcon = (props) => (
  <svg {...base} {...props}>
    <path d="m3 11 9-8 9 8" /><path d="M5 10v10h5v-6h4v6h5V10" />
  </svg>
)
export const CopyIcon = (props) => (
  <svg {...base} {...props}>
    <rect x="9" y="9" width="12" height="12" rx="2" /><path d="M5 15V5a2 2 0 0 1 2-2h10" />
  </svg>
)
export const CheckIcon = (props) => (
  <svg {...base} {...props}><path d="m4 12.5 5 5L20 6.5" /></svg>
)
export const CloseIcon = (props) => (
  <svg {...base} {...props}><path d="M6 6l12 12" /><path d="M18 6 6 18" /></svg>
)
export const ArrowLeftIcon = (props) => (
  <svg {...base} {...props}><path d="M19 12H5" /><path d="m11 6-6 6 6 6" /></svg>
)
export const ChevronDownIcon = (props) => (
  <svg {...base} {...props}><path d="m6 9 6 6 6-6" /></svg>
)
export const SearchIcon = (props) => (
  <svg {...base} {...props}>
    <circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" />
  </svg>
)
export const SlidersIcon = (props) => (
  <svg {...base} {...props}>
    <path d="M4 6h10" /><path d="M18 6h2" /><path d="M4 12h4" /><path d="M12 12h8" />
    <path d="M4 18h12" /><path d="M20 18h0" /><circle cx="16" cy="6" r="2" /><circle cx="10" cy="12" r="2" /><circle cx="18" cy="18" r="2" />
  </svg>
)
export const ChartIcon = (props) => (
  <svg {...base} {...props}>
    <path d="M4 20V10" /><path d="M10 20V4" /><path d="M16 20v-7" /><path d="M22 20H2" />
  </svg>
)
export const UserIcon = (props) => (
  <svg {...base} {...props}>
    <circle cx="12" cy="8" r="4" /><path d="M4 21a8 8 0 0 1 16 0" />
  </svg>
)
export const LogoutIcon = (props) => (
  <svg {...base} {...props}>
    <path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3" /><path d="M10 17l5-5-5-5" /><path d="M15 12H3" />
  </svg>
)
export const ClockIcon = (props) => (
  <svg {...base} {...props}><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg>
)
export const LogoIcon = (props) => (
  <svg {...base} {...props}><path d="M12 2 21 7v10l-9 5-9-5V7l9-5Z" /><path d="M12 12v10" /><path d="m3.5 7.2 8.5 4.8 8.5-4.8" /></svg>
)
export const BellIcon = (props) => (
  <svg {...base} {...props}>
    <path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9Z" />
    <path d="M10 21a2 2 0 0 0 4 0" />
  </svg>
)
export const TelegramIcon = (props) => (
  <svg viewBox="0 0 24 24" fill="currentColor" width="1em" height="1em" focusable="false" aria-hidden="true" {...props}>
    <path d="M21.66 3.38a1 1 0 0 0-1.05-.16L2.9 10.66a1 1 0 0 0 .07 1.86l4.25 1.42 1.6 5.06a1 1 0 0 0 1.7.35l2.34-2.52 4.27 3.13a1 1 0 0 0 1.58-.6l3.2-15.02a1 1 0 0 0-.25-.96ZM8.64 12.8l8.73-5.4-6.9 6.4-.4 3.08-1.43-4.08Z" />
  </svg>
)
export const MoreIcon = (props) => (
  <svg {...base} {...props}>
    <circle cx="5" cy="12" r="1.4" fill="currentColor" stroke="none" />
    <circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none" />
    <circle cx="19" cy="12" r="1.4" fill="currentColor" stroke="none" />
  </svg>
)
export const FullscreenIcon = (props) => (
  <svg {...base} {...props}>
    <path d="M8 3H3v5" /><path d="M3 3l6 6" /><path d="M16 3h5v5" /><path d="M21 3l-6 6" />
    <path d="M8 21H3v-5" /><path d="M3 21l6-6" /><path d="M16 21h5v-5" /><path d="M21 21l-6-6" />
  </svg>
)
export const DiamondIcon = (props) => (
  <svg {...base} {...props}>
    <path d="M6 4h12l3 5-9 11L3 9l3-5Z" />
    <path d="M3 9h18" /><path d="m9 4-3 5 6 11 6-11-3-5" />
  </svg>
)
export const JournalIcon = (props) => (
  <svg {...base} {...props}>
    <path d="M9 6h11" /><path d="M9 12h11" /><path d="M9 18h11" />
    <circle cx="4.5" cy="6" r="1.2" fill="currentColor" stroke="none" />
    <circle cx="4.5" cy="12" r="1.2" fill="currentColor" stroke="none" />
    <circle cx="4.5" cy="18" r="1.2" fill="currentColor" stroke="none" />
  </svg>
)
