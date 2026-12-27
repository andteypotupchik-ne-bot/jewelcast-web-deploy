import { useEffect, useId, useRef, useState } from 'react'
import QRCode from 'qrcode'
import { useAuth } from '../AuthContext'
import { api, formatBytes } from '../api'
import { resizeAvatar } from '../avatar'
import Modal from './ui/Modal'
import { Spinner } from './ui/Bits'
import {
  UserIcon, TrashIcon, LinkIcon, TelegramIcon, PlusIcon,
  CopyIcon, CheckIcon, EyeIcon, EyeOffIcon, DownloadIcon,
} from './ui/icons'

const PORTFOLIO_LINK_PRESETS = ['Kwork', 'FL.ru', 'Freelancehunt', 'Behance', 'Dribbble', 'Instagram', 'Telegram', 'Личный сайт']
const PROFILE_TAB_IDS = ['profile', 'portfolio', 'security', 'data']
const RESEND_COOLDOWN_SEC = 60
const CODE_TTL_FALLBACK_SEC = 600

const SECURITY_EVENT_LABELS = {
  login: 'Вход по паролю',
  login_2fa: 'Вход с подтверждением 2FA',
  recovery_code: 'Использован резервный код',
  password_change: 'Пароль изменён',
  password_reset: 'Пароль сброшен по ссылке',
  '2fa_enabled': 'Двухфакторная аутентификация включена',
  '2fa_disabled': 'Двухфакторная аутентификация отключена',
  email_verified: 'Email подтверждён',
  email_changed: 'Email изменён',
  sessions_revoked: 'Сессии завершены',
  recovery_regenerated: 'Резервные коды пересозданы',
}

const NOTIFY_LOG_CHANNEL_LABELS = { email: 'Email', telegram: 'Telegram', webhook: 'Webhook' }
const NOTIFY_LOG_STATUS_LABELS = { sent: 'отправлено', ok: 'отправлено', failed: 'ошибка', error: 'ошибка', skipped: 'пропущено' }

function formatWhen(value) {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return String(value)
  return date.toLocaleString('ru-RU', {
    day: '2-digit',
    month: '2-digit',
    year: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function parseTimestamp(value) {
  if (!value) return 0
  const ms = typeof value === 'number' ? value : Date.parse(value)
  return Number.isFinite(ms) && ms > 0 ? ms : 0
}

function countdownFrom(expiresAt, now) {
  if (!expiresAt) return 0
  return Math.max(0, Math.ceil((expiresAt - now) / 1000))
}

function normalizeNotifyPrefs(raw, notifyEmailFallback = true) {
  const source = raw && typeof raw === 'object' ? raw : {}
  const pick = (group, key, fallback) => {
    const value = source?.[group]?.[key]
    return typeof value === 'boolean' ? value : fallback
  }
  const emailDefault = notifyEmailFallback !== false
  return {
    email: {
      comments: pick('email', 'comments', emailDefault),
      noEdits: pick('email', 'noEdits', true),
      linkExpiry: pick('email', 'linkExpiry', true),
    },
    telegram: {
      comments: pick('telegram', 'comments', true),
      noEdits: pick('telegram', 'noEdits', true),
      linkExpiry: pick('telegram', 'linkExpiry', true),
    },
    webhook: {
      comments: pick('webhook', 'comments', true),
      noEdits: pick('webhook', 'noEdits', true),
      linkExpiry: pick('webhook', 'linkExpiry', true),
    },
  }
}

async function copyToClipboard(text) {
  const value = String(text ?? '')
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value)
      return true
    }
  } catch {
    // переходим к fallback
  }
  try {
    if (typeof document === 'undefined') return false
    const area = document.createElement('textarea')
    area.value = value
    area.setAttribute('readonly', '')
    area.style.position = 'fixed'
    area.style.top = '-1000px'
    area.style.opacity = '0'
    document.body.appendChild(area)
    area.select()
    area.setSelectionRange(0, value.length)
    const ok = typeof document.execCommand === 'function' ? document.execCommand('copy') : false
    area.remove()
    return ok
  } catch {
    return false
  }
}

function isEmailCheckError(err) {
  return err?.data?.error === 'email_taken' || err?.status === 409
}

function emailChangeErrorMessage(err) {
  const code = err?.data?.error
  if (isEmailCheckError(err)) return 'Этот email уже используется другим аккаунтом'
  if (code === 'bad_password' || code === 'bad_current_password') return 'Неверный пароль'
  if (code === 'bad_email') return err?.message || 'Укажите корректный email'
  if (code === 'email_not_configured' || code === 'email_send_failed' || err?.status === 503) {
    return err?.message || 'Отправка писем временно недоступна. Попробуйте позже.'
  }
  if (err?.status === 429 || code === 'rate_limited') return err?.message || 'Слишком много попыток. Попробуйте позже.'
  if (code === 'account_blocked') return err?.message || 'Аккаунт заблокирован'
  if (code === 'forbidden' || err?.status === 403) return err?.message || 'Смена email недоступна для этого аккаунта'
  return profileErrorMessage(err, 'Не удалось изменить email')
}


function isNetworkError(err) {
  if (err?.status === 0) return true
  return !err?.status && (
    err?.name === 'TypeError'
    || /fetch|network|load failed|нет связи|не отвечает/i.test(err?.message || '')
  )
}

function profileErrorMessage(err, fallback) {
  if (err?.status === 401) return 'Сессия истекла. Войдите снова.'
  if (err?.status === 403) return err?.message || 'Недостаточно прав'
  if (isNetworkError(err)) return 'Не удалось связаться с сервером. Проверьте соединение и попробуйте ещё раз.'
  return err?.message || fallback
}

function isTwoFactorReloginError(err) {
  return err?.status === 403 && (
    err?.data?.error === 'two_factor_required'
    || /войдите заново/i.test(err?.message || '')
  )
}

function twoFactorErrorMessage(err, fallback) {
  const code = err?.data?.error
  if (err?.status === 401) return 'Сессия истекла. Войдите снова.'
  if (isTwoFactorReloginError(err)) {
    return err?.message || 'Войдите заново с подтверждением 2FA, чтобы изменить защиту аккаунта'
  }
  if (err?.status === 429) return 'Слишком много попыток. Попробуйте позже.'
  if (isNetworkError(err)) return 'Не удалось связаться с сервером. Проверьте соединение и попробуйте ещё раз.'
  if (code === 'disable_code_required') {
    return err?.message || 'Сначала запросите код подтверждения на email'
  }
  if (code === 'bad_two_factor_code') {
    if (/уже использ|replay|повтор/i.test(err?.message || '')) {
      return 'Этот код уже использован. Введите следующий код из приложения или резервный код.'
    }
    return err?.message || 'Неверный код подтверждения'
  }
  if (err?.status >= 500) return err?.message || 'Сервер временно недоступен. Попробуйте позже.'
  return err?.message || fallback
}

function NotifyToggle({ label, checked, onChange }) {
  return (
    <label className="flex items-center gap-3 min-h-11 cursor-pointer select-none">
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
        className="w-6 h-6 accent-silver shrink-0"
      />
      <span className="text-xs text-text/85 leading-snug">{label}</span>
    </label>
  )
}

function formatCountdown(totalSeconds) {
  const safe = Math.max(0, Math.floor(totalSeconds))
  const minutes = Math.floor(safe / 60)
  const seconds = safe % 60
  return `${minutes}:${String(seconds).padStart(2, '0')}`
}

function PasswordField({
  label,
  value,
  onChange,
  placeholder,
  error,
  hint,
  describedBy,
  autoComplete = 'current-password',
  inputRef,
}) {
  const autoId = useId()
  const fieldId = `profile-pw-${autoId}`
  const [visible, setVisible] = useState(false)
  const [capsLock, setCapsLock] = useState(false)
  const hintId = hint ? `${fieldId}-hint` : ''
  const capsId = capsLock ? `${fieldId}-caps` : ''
  const errorId = error ? `${fieldId}-error` : ''
  const describedByIds = [describedBy, hintId, capsId, errorId].filter(Boolean).join(' ') || undefined
  const updateCaps = (event) => {
    if (typeof event.getModifierState !== 'function') return
    try {
      setCapsLock(Boolean(event.getModifierState('CapsLock')))
    } catch {
      // ignore
    }
  }
  return (
    <label className="block">
      <span className="block text-[10px] text-muted mb-1">{label}</span>
      <div className="relative">
        <input
          ref={inputRef}
          type={visible ? 'text' : 'password'}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={updateCaps}
          onKeyUp={updateCaps}
          onBlur={() => setCapsLock(false)}
          placeholder={placeholder}
          aria-label={label}
          autoComplete={autoComplete}
          aria-invalid={error ? 'true' : undefined}
          aria-describedby={describedByIds}
          className={`w-full h-11 bg-bg border rounded-lg pl-3.5 pr-12 text-base desktop:text-sm text-text placeholder:text-muted/60 outline-none focus:ring-1 transition ${
            error
              ? 'border-danger/60 focus:border-danger focus:ring-danger/20'
              : 'border-border focus:border-silver/60 focus:ring-silver/20'
          }`}
        />
        <button
          type="button"
          onClick={() => setVisible((current) => !current)}
          aria-label={visible ? `Скрыть ${label.toLowerCase()}` : `Показать ${label.toLowerCase()}`}
          aria-pressed={visible}
          title={visible ? 'Скрыть пароль' : 'Показать пароль'}
          className="absolute right-0 top-1/2 -translate-y-1/2 w-11 h-11 rounded-lg text-muted hover:text-silver hover:bg-panelLight flex items-center justify-center transition-colors"
        >
          {visible ? <EyeOffIcon className="w-4 h-4" /> : <EyeIcon className="w-4 h-4" />}
        </button>
      </div>
      {capsLock && (
        <span id={capsId} role="status" className="block mt-1 text-[10px] text-amber-300">
          Включён Caps Lock
        </span>
      )}
      {hint && <span id={hintId} className="block mt-1 text-[10px] text-muted leading-relaxed">{hint}</span>}
      {error && <span id={errorId} role="alert" className="block mt-1 text-[11px] text-danger leading-relaxed">{error}</span>}
    </label>
  )
}

function exportErrorMessage(err) {
  if (err?.status === 401) return 'Сессия истекла. Войдите снова.'
  if (err?.status === 403) return 'Экспорт данных недоступен для этого аккаунта'
  if (err?.status === 429) return 'Слишком много запросов. Попробуйте позже.'
  if (isNetworkError(err)) return 'Не удалось скачать данные. Проверьте соединение и попробуйте ещё раз.'
  if (err?.status >= 500) return 'Сервер не смог подготовить экспорт. Попробуйте позже.'
  return err?.message || 'Не удалось подготовить экспорт данных'
}

function newPortfolioLinkRow(label = '', url = '') {
  return { key: `pl_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`, label, url }
}

function initialPortfolioLinks(user) {
  const list = Array.isArray(user?.portfolioLinks) ? user.portfolioLinks : []
  if (list.length > 0) return list.map((item) => newPortfolioLinkRow(item?.label || '', item?.url || ''))
  if (user?.portfolioLink) return [newPortfolioLinkRow('Портфолио', user.portfolioLink)]
  return []
}

export default function ProfileModal({ open, onClose, autoConnectTelegram = false }) {
  const { user, updateProfile, logout, refresh } = useAuth()
  const [name, setName] = useState('')
  const [avatar, setAvatar] = useState(null)
  const [portfolio, setPortfolio] = useState('')
  const [portfolioLinks, setPortfolioLinks] = useState([])
  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [pwBusy, setPwBusy] = useState(false)
  const [pwMessage, setPwMessage] = useState('')
  const [pwError, setPwError] = useState('')
  const [tgStatus, setTgStatus] = useState({ configured: false, botUsername: '', linked: false })
  const [tgData, setTgData] = useState(null)
  const [tgBusy, setTgBusy] = useState(false)
  const [tgLoading, setTgLoading] = useState(true)
  const [tgMessage, setTgMessage] = useState('')
  const [tgError, setTgError] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [emailConfigured, setEmailConfigured] = useState(false)
  const [notifyPrefs, setNotifyPrefs] = useState(() => normalizeNotifyPrefs(null, true))
  const [notifyTestBusy, setNotifyTestBusy] = useState(false)
  const [notifyTestMessage, setNotifyTestMessage] = useState('')
  const [notifyTestError, setNotifyTestError] = useState('')
  const [notifyLog, setNotifyLog] = useState([])
  const [notifyLogLoading, setNotifyLogLoading] = useState(false)
  const [notifyLogError, setNotifyLogError] = useState('')
  const [verifyBusy, setVerifyBusy] = useState(false)
  const [verifyMessage, setVerifyMessage] = useState('')
  const [verifyError, setVerifyError] = useState('')
  const [exportBusy, setExportBusy] = useState(false)
  const [exportMessage, setExportMessage] = useState('')
  const [exportError, setExportError] = useState('')
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [deletePassword, setDeletePassword] = useState('')
  const [deleteBusy, setDeleteBusy] = useState(false)
  const [deleteError, setDeleteError] = useState('')
  const [twoFactorStatus, setTwoFactorStatus] = useState({ enabled: false, method: null, recoveryCodesLeft: 0 })
  const [twoFactorStatusLoading, setTwoFactorStatusLoading] = useState(true)
  const [twoFactorStatusError, setTwoFactorStatusError] = useState('')
  const [twoFactorSetup, setTwoFactorSetup] = useState(null)
  const [twoFactorEmailSetup, setTwoFactorEmailSetup] = useState(null)
  const [twoFactorSetupPassword, setTwoFactorSetupPassword] = useState('')
  const [twoFactorCode, setTwoFactorCode] = useState('')
  const [twoFactorRecoveryCodes, setTwoFactorRecoveryCodes] = useState([])
  const [twoFactorDisableOpen, setTwoFactorDisableOpen] = useState(false)
  const [twoFactorDisablePassword, setTwoFactorDisablePassword] = useState('')
  const [twoFactorDisableCode, setTwoFactorDisableCode] = useState('')
  const [twoFactorDisableEmail, setTwoFactorDisableEmail] = useState(null)
  const [twoFactorDisableResendAt, setTwoFactorDisableResendAt] = useState(0)
  const [twoFactorDisableNow, setTwoFactorDisableNow] = useState(() => Date.now())
  const [twoFactorDisableUseRecovery, setTwoFactorDisableUseRecovery] = useState(false)
  const [twoFactorDisableNeedsRelogin, setTwoFactorDisableNeedsRelogin] = useState(false)
  const [twoFactorBusy, setTwoFactorBusy] = useState(false)
  const [twoFactorBusyAction, setTwoFactorBusyAction] = useState('')
  const [twoFactorMessage, setTwoFactorMessage] = useState('')
  const [twoFactorError, setTwoFactorError] = useState('')
  const [nowTick, setNowTick] = useState(() => Date.now())
  const [secretCopied, setSecretCopied] = useState('')
  const [codesCopied, setCodesCopied] = useState('')
  const [emailSetupResendAt, setEmailSetupResendAt] = useState(0)
  const [regenOpen, setRegenOpen] = useState(false)
  const [regenPassword, setRegenPassword] = useState('')
  const [regenCode, setRegenCode] = useState('')
  const [regenEmail, setRegenEmail] = useState(null)
  const [regenResendAt, setRegenResendAt] = useState(0)
  const [regenBusy, setRegenBusy] = useState(false)
  const [regenBusyAction, setRegenBusyAction] = useState('')
  const [regenError, setRegenError] = useState('')
  const [tgCopied, setTgCopied] = useState('')
  const [emailChangeOpen, setEmailChangeOpen] = useState(false)
  const [emailChangeStep, setEmailChangeStep] = useState('form')
  const [emailChangePassword, setEmailChangePassword] = useState('')
  const [emailChangeNewEmail, setEmailChangeNewEmail] = useState('')
  const [emailChangeCode, setEmailChangeCode] = useState('')
  const [emailChangeSentTo, setEmailChangeSentTo] = useState('')
  const [emailChangeExpiresAt, setEmailChangeExpiresAt] = useState(0)
  const [emailChangeResendAt, setEmailChangeResendAt] = useState(0)
  const [emailChangeBusy, setEmailChangeBusy] = useState('')
  const [emailChangeError, setEmailChangeError] = useState('')
  const [emailChangeMessage, setEmailChangeMessage] = useState('')
  const [sessions, setSessions] = useState([])
  const [sessionsLoading, setSessionsLoading] = useState(false)
  const [sessionsError, setSessionsError] = useState('')
  const [sessionsMessage, setSessionsMessage] = useState('')
  const [sessionBusy, setSessionBusy] = useState('')
  const [confirmRevokeOthers, setConfirmRevokeOthers] = useState(false)
  const [securityLog, setSecurityLog] = useState([])
  const [securityLogLoading, setSecurityLogLoading] = useState(false)
  const [securityLogError, setSecurityLogError] = useState('')
  const [securityReload, setSecurityReload] = useState(0)
  const [dataSummary, setDataSummary] = useState({ loading: false, error: '', models: 0, works: 0, bytes: 0 })
  const [dataSummaryAttempt, setDataSummaryAttempt] = useState(0)
  const [section, setSection] = useState('profile')
  const [closeConfirm, setCloseConfirm] = useState(false)
  const fileRef = useRef(null)
  const formRef = useRef(null)
  const autoLinkedRef = useRef(false)
  const sessionRef = useRef(0)
  const autoConnectRef = useRef(autoConnectTelegram)
  const blobTimersRef = useRef(new Set())
  autoConnectRef.current = autoConnectTelegram

  const compareLinks = (rows) => JSON.stringify(
    (Array.isArray(rows) ? rows : [])
      .map((item) => ({ label: String(item?.label || '').trim(), url: String(item?.url || '').trim() }))
      .filter((item) => item.label || item.url),
  )
  const demoReadOnly = Boolean(user?.isDemo)
  const initialNotifyPrefs = normalizeNotifyPrefs(user?.notifyPrefs, user?.notifyEmail !== false)
  const dirty = Boolean(
    !demoReadOnly && (
      name !== (user?.name || '')
      || (avatar || null) !== (user?.avatar || null)
      || portfolio !== (user?.portfolio || '')
      || JSON.stringify(normalizeNotifyPrefs(notifyPrefs)) !== JSON.stringify(initialNotifyPrefs)
      || compareLinks(portfolioLinks) !== compareLinks(initialPortfolioLinks(user))
    ),
  )
  const hasEmailChangeDraft = Boolean(
    emailChangeOpen && (emailChangePassword || emailChangeNewEmail || emailChangeCode),
  )
  const closeDirty = dirty || hasEmailChangeDraft
  const showSave = !demoReadOnly && (section === 'profile' || section === 'portfolio')
  const isEmailTwoFactor = twoFactorStatus.method === 'email'
  const canChangeEmail = !demoReadOnly && !user?.isOwner && !user?.isDemo
  const passwordMismatch = confirmPassword.length > 0 && newPassword !== confirmPassword
  const recoveryLow = twoFactorStatus.enabled && !isEmailTwoFactor && twoFactorStatus.recoveryCodesLeft <= 3
  const interactionBusy = Boolean(
    busy
    || pwBusy
    || tgBusy
    || verifyBusy
    || exportBusy
    || deleteBusy
    || twoFactorBusy
    || regenBusy
    || notifyTestBusy
    || emailChangeBusy
    || sessionBusy,
  )
  const twoFactorDisableEmailRemaining = twoFactorDisableEmail
    ? Math.max(0, Math.ceil((twoFactorDisableEmail.expiresAt - twoFactorDisableNow) / 1000))
    : 0
  const twoFactorDisableResendWait = twoFactorDisableEmail
    ? Math.max(0, Math.ceil((twoFactorDisableResendAt - twoFactorDisableNow) / 1000))
    : 0
  const twoFactorSetupExpiresAt = twoFactorSetup
    ? (parseTimestamp(twoFactorSetup.expiresAt) || ((twoFactorSetup.receivedAt || nowTick) + CODE_TTL_FALLBACK_SEC * 1000))
    : 0
  const twoFactorSetupRemaining = countdownFrom(twoFactorSetupExpiresAt, nowTick)
  const emailSetupExpiresAt = twoFactorEmailSetup
    ? (parseTimestamp(twoFactorEmailSetup.expiresAt) || ((twoFactorEmailSetup.receivedAt || nowTick) + CODE_TTL_FALLBACK_SEC * 1000))
    : 0
  const emailSetupRemaining = countdownFrom(emailSetupExpiresAt, nowTick)
  const emailSetupResendWait = twoFactorEmailSetup
    ? Math.max(0, Math.ceil((emailSetupResendAt - nowTick) / 1000))
    : 0
  const regenEmailExpiresAt = regenEmail
    ? (parseTimestamp(regenEmail.expiresAt) || ((regenEmail.receivedAt || nowTick) + CODE_TTL_FALLBACK_SEC * 1000))
    : 0
  const regenEmailRemaining = countdownFrom(regenEmailExpiresAt, nowTick)
  const regenResendWait = regenEmail ? Math.max(0, Math.ceil((regenResendAt - nowTick) / 1000)) : 0
  const tgExpiresAt = tgData
    ? (
      parseTimestamp(tgData.expiresAt)
      || parseTimestamp(tgStatus?.linkExpiresAt)
      || parseTimestamp(tgStatus?.expiresAt)
      || ((tgData.receivedAt || 0) + CODE_TTL_FALLBACK_SEC * 1000)
    )
    : 0
  const tgRemaining = countdownFrom(tgExpiresAt, nowTick)
  const emailChangeRemaining = countdownFrom(emailChangeExpiresAt, nowTick)
  const emailChangeResendWait = Math.max(0, Math.ceil((emailChangeResendAt - nowTick) / 1000))

  const resetTwoFactorDisableFields = () => {
    setTwoFactorDisablePassword('')
    setTwoFactorDisableCode('')
    setTwoFactorDisableEmail(null)
    setTwoFactorDisableResendAt(0)
    setTwoFactorDisableNow(Date.now())
    setTwoFactorDisableUseRecovery(false)
    setTwoFactorDisableNeedsRelogin(false)
  }

  const resetRegenFields = () => {
    setRegenPassword('')
    setRegenCode('')
    setRegenEmail(null)
    setRegenResendAt(0)
    setRegenError('')
    setRegenBusy(false)
    setRegenBusyAction('')
  }

  const resetEmailChangeFields = () => {
    setEmailChangeStep('form')
    setEmailChangePassword('')
    setEmailChangeNewEmail('')
    setEmailChangeCode('')
    setEmailChangeSentTo('')
    setEmailChangeExpiresAt(0)
    setEmailChangeResendAt(0)
    setEmailChangeError('')
  }

  const clearTransientState = () => {
    setName('')
    setAvatar(null)
    setPortfolio('')
    setPortfolioLinks([])
    setCurrentPassword('')
    setNewPassword('')
    setConfirmPassword('')
    setPwBusy(false)
    setPwMessage('')
    setPwError('')
    setTgStatus({ configured: false, botUsername: '', linked: false })
    setTgData(null)
    setTgBusy(false)
    setTgLoading(true)
    setTgMessage('')
    setTgError('')
    setTgCopied('')
    setBusy(false)
    setError('')
    setNotifyPrefs(normalizeNotifyPrefs(null, true))
    setNotifyTestBusy(false)
    setNotifyTestMessage('')
    setNotifyTestError('')
    setNotifyLog([])
    setNotifyLogLoading(false)
    setNotifyLogError('')
    setVerifyBusy(false)
    setVerifyMessage('')
    setVerifyError('')
    setExportBusy(false)
    setExportMessage('')
    setExportError('')
    setDeleteOpen(false)
    setDeletePassword('')
    setDeleteBusy(false)
    setDeleteError('')
    setTwoFactorStatus({ enabled: false, method: null, recoveryCodesLeft: 0 })
    setTwoFactorStatusLoading(true)
    setTwoFactorStatusError('')
    setTwoFactorSetup(null)
    setTwoFactorEmailSetup(null)
    setTwoFactorSetupPassword('')
    setTwoFactorCode('')
    setTwoFactorRecoveryCodes([])
    setTwoFactorDisableOpen(false)
    resetTwoFactorDisableFields()
    setTwoFactorBusy(false)
    setTwoFactorBusyAction('')
    setTwoFactorMessage('')
    setTwoFactorError('')
    setNowTick(Date.now())
    setSecretCopied('')
    setCodesCopied('')
    setEmailSetupResendAt(0)
    setRegenOpen(false)
    resetRegenFields()
    setEmailChangeOpen(false)
    resetEmailChangeFields()
    setEmailChangeBusy('')
    setEmailChangeMessage('')
    setSessions([])
    setSessionsLoading(false)
    setSessionsError('')
    setSessionsMessage('')
    setSessionBusy('')
    setConfirmRevokeOthers(false)
    setSecurityLog([])
    setSecurityLogLoading(false)
    setSecurityLogError('')
    setSecurityReload(0)
    setDataSummary({ loading: false, error: '', models: 0, works: 0, bytes: 0 })
    setDataSummaryAttempt(0)
    setSection('profile')
    setCloseConfirm(false)
  }

  const requestClose = () => {
    if (interactionBusy) return
    if (closeDirty) {
      setCloseConfirm(true)
      return
    }
    setCloseConfirm(false)
    onClose?.()
  }

  const handleTabKeyDown = (event, currentId) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    const index = PROFILE_TAB_IDS.indexOf(currentId)
    let nextIndex = index
    if (event.key === 'ArrowRight') nextIndex = (index + 1) % PROFILE_TAB_IDS.length
    else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + PROFILE_TAB_IDS.length) % PROFILE_TAB_IDS.length
    else if (event.key === 'Home') nextIndex = 0
    else if (event.key === 'End') nextIndex = PROFILE_TAB_IDS.length - 1
    const nextId = PROFILE_TAB_IDS[nextIndex]
    formRef.current?.querySelector(`#profile-tab-${nextId}`)?.focus()
    setSection(nextId)
    setError('')
  }

  const reportError = (message, selector) => {
    setError(message)
    requestAnimationFrame(() => {
      const field = selector ? formRef.current?.querySelector(selector) : null
      if (field) {
        field.focus({ preventScroll: true })
        const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
        field.scrollIntoView({ block: 'center', behavior: reduced ? 'auto' : 'smooth' })
      }
    })
  }

  const retryTwoFactorStatus = async () => {
    const session = sessionRef.current
    setTwoFactorStatusLoading(true)
    setTwoFactorStatusError('')
    try {
      const status = await api.getTwoFactorStatus()
      if (session !== sessionRef.current) return
      setTwoFactorStatus({
        enabled: Boolean(status?.enabled),
        method: status?.method || null,
        recoveryCodesLeft: Number(status?.recoveryCodesLeft) || 0,
      })
    } catch (err) {
      if (session !== sessionRef.current) return
      setTwoFactorStatusError(twoFactorErrorMessage(err, 'Не удалось загрузить статус двухфакторной аутентификации'))
    } finally {
      if (session === sessionRef.current) setTwoFactorStatusLoading(false)
    }
  }

  const refreshNotifyLog = async () => {
    const session = sessionRef.current
    setNotifyLogLoading(true)
    setNotifyLogError('')
    try {
      const data = await api.getNotifyLog({ limit: 5 })
      if (session !== sessionRef.current) return
      const list = Array.isArray(data?.entries)
        ? data.entries
        : Array.isArray(data?.items)
          ? data.items
          : Array.isArray(data?.log)
            ? data.log
            : Array.isArray(data)
              ? data
              : []
      setNotifyLog(list.slice(0, 5))
    } catch (err) {
      if (session !== sessionRef.current) return
      setNotifyLogError(profileErrorMessage(err, 'Не удалось загрузить журнал уведомлений'))
    } finally {
      if (session === sessionRef.current) setNotifyLogLoading(false)
    }
  }

  useEffect(() => {
    if (!open) {
      autoLinkedRef.current = false
      sessionRef.current += 1
      clearTransientState()
      return undefined
    }
    const session = ++sessionRef.current
    let alive = true
    clearTransientState()
    setName(user?.name || '')
    setAvatar(user?.avatar || null)
    setPortfolio(user?.portfolio || '')
    setPortfolioLinks(initialPortfolioLinks(user))
    setNotifyPrefs(normalizeNotifyPrefs(user?.notifyPrefs, user?.notifyEmail !== false))
    setTwoFactorStatus({ enabled: Boolean(user?.twoFactorEnabled), method: null, recoveryCodesLeft: 0 })
    void refreshNotifyLog()
    api.getTwoFactorStatus()
      .then((status) => {
        if (!alive) return
        setTwoFactorStatusLoading(false)
        setTwoFactorStatusError('')
        if (!status) return
        setTwoFactorStatus({
          enabled: Boolean(status.enabled),
          method: status.method || null,
          recoveryCodesLeft: Number(status.recoveryCodesLeft) || 0,
        })
      })
      .catch((err) => {
        if (!alive) return
        setTwoFactorStatusLoading(false)
        setTwoFactorStatusError(twoFactorErrorMessage(err, 'Не удалось загрузить статус двухфакторной аутентификации'))
      })
    api.getConfig()
      .then((data) => {
        if (alive) setEmailConfigured(Boolean(data?.email?.configured))
      })
      .catch(() => {})
    api.getTelegram()
      .then((status) => {
        if (!alive) return
        setTgLoading(false)
        const nextStatus = status || { configured: false, linked: false }
        setTgStatus(nextStatus)
        if (!demoReadOnly && autoConnectRef.current && nextStatus.configured && !nextStatus.linked && !autoLinkedRef.current) {
          autoLinkedRef.current = true
          setTgBusy(true)
          api.linkTelegram()
            .then((data) => {
              if (!alive) return
              setTgData({ ...data, receivedAt: Date.now() })
              setTgStatus((prev) => ({ ...prev, ...data, configured: true }))
            })
            .catch((err) => {
              if (alive) setTgError(profileErrorMessage(err, 'Не удалось создать код подключения'))
            })
            .finally(() => {
              if (alive) setTgBusy(false)
            })
        }
      })
      .catch((err) => {
        if (!alive) return
        setTgLoading(false)
        setTgError(profileErrorMessage(err, 'Не удалось загрузить статус Telegram'))
      })
    return () => {
      alive = false
      if (sessionRef.current === session) sessionRef.current += 1
    }
    // Сбрасываем форму при открытии/закрытии или смене пользователя: refresh() после включения 2FA
    // обновляет объект user и не должен стирать показанные резервные коды и выбранную вкладку.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, user?.id])

  useEffect(() => {
    if (!open || !twoFactorDisableOpen || !twoFactorDisableEmail) return undefined
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') setTwoFactorDisableNow(Date.now())
    }, 1000)
    return () => clearInterval(timer)
  }, [open, twoFactorDisableOpen, twoFactorDisableEmail])

  useEffect(() => {
    if (!open) return undefined
    setNowTick(Date.now())
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') setNowTick(Date.now())
    }, 1000)
    return () => clearInterval(timer)
  }, [open])

  useEffect(() => {
    if (!open || section !== 'security') return undefined
    let alive = true
    setSessionsLoading(true)
    setSecurityLogLoading(true)
    setSessionsError('')
    setSecurityLogError('')
    api.getSessions()
      .then((data) => {
        if (!alive) return
        setSessions(Array.isArray(data?.sessions) ? data.sessions : [])
      })
      .catch((err) => {
        if (alive) setSessionsError(profileErrorMessage(err, 'Не удалось загрузить активные сессии'))
      })
      .finally(() => {
        if (alive) setSessionsLoading(false)
      })
    api.getSecurity()
      .then((data) => {
        if (!alive) return
        const entries = Array.isArray(data?.entries) ? data.entries : Array.isArray(data) ? data : []
        setSecurityLog(entries)
      })
      .catch((err) => {
        if (alive) setSecurityLogError(profileErrorMessage(err, 'Не удалось загрузить журнал безопасности'))
      })
      .finally(() => {
        if (alive) setSecurityLogLoading(false)
      })
    return () => {
      alive = false
    }
  }, [open, section, securityReload, user?.id])

  useEffect(() => {
    if (!open || section !== 'data' || !user?.id) return undefined
    let alive = true
    setDataSummary((current) => ({ ...current, loading: true, error: '' }))
    Promise.all([api.listModels(), api.getPortfolio(user.id)])
      .then(([modelsData, portfolioData]) => {
        if (!alive) return
        const models = Array.isArray(modelsData?.models) ? modelsData.models : []
        const works = Array.isArray(portfolioData?.works) ? portfolioData.works : []
        const bytes = models.reduce((sum, model) => {
          const partsBytes = Array.isArray(model?.parts)
            ? model.parts.reduce((partSum, part) => partSum + (Number(part?.size) || 0), 0)
            : 0
          return sum + (Number(model?.size) || 0) + partsBytes + (Number(model?.stones?.size) || 0)
        }, 0)
        setDataSummary({ loading: false, error: '', models: models.length, works: works.length, bytes })
      })
      .catch((err) => {
        if (!alive) return
        setDataSummary({
          loading: false,
          error: profileErrorMessage(err, 'Не удалось получить сводку по данным'),
          models: 0,
          works: 0,
          bytes: 0,
        })
      })
    return () => {
      alive = false
    }
  }, [open, section, user?.id, dataSummaryAttempt])

  useEffect(() => () => {
    for (const entry of blobTimersRef.current) {
      clearTimeout(entry.timer)
      URL.revokeObjectURL(entry.url)
    }
    blobTimersRef.current.clear()
  }, [])

  const pickAvatar = async (event) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    const session = sessionRef.current
    try {
      const dataUrl = await resizeAvatar(file)
      if (session !== sessionRef.current) return
      setAvatar(dataUrl)
      setError('')
    } catch (err) {
      if (session !== sessionRef.current) return
      setError(profileErrorMessage(err, 'Не удалось загрузить аватар'))
    }
  }

  const submit = async (event) => {
    event.preventDefault()
    if (busy) return
    const cleanName = name.trim()
    if (cleanName.length < 2) {
      reportError('Ник должен быть не короче 2 символов', '[data-field="name"]')
      return
    }
    setError('')
    const cleanLinks = []
    let hasLinkError = false
    portfolioLinks.forEach((item, index) => {
      if (hasLinkError) return
      let url = String(item.url || '').trim()
      const label = String(item.label || '').trim().slice(0, 40)
      if (!url) {
        if (label) {
          hasLinkError = true
          reportError(`Укажите ссылку для «${label}» или удалите строку`, `[data-link-url="${index}"]`)
        }
        return
      }
      if (!/^https?:\/\//i.test(url)) url = `https://${url}`
      if (url.length > 500) {
        hasLinkError = true
        reportError('Ссылка слишком длинная (максимум 500 символов)', `[data-link-url="${index}"]`)
        return
      }
      try {
        const parsed = new URL(url)
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('protocol')
      } catch {
        hasLinkError = true
        reportError('Ссылки должны начинаться с http:// или https://', `[data-link-url="${index}"]`)
        return
      }
      cleanLinks.push({ label, url })
    })
    if (hasLinkError) return
    if (cleanLinks.length > 8) {
      reportError('Можно добавить не больше 8 ссылок', '[data-link-url="0"]')
      return
    }
    setBusy(true)
    try {
      const normalizedPrefs = normalizeNotifyPrefs(notifyPrefs)
      await updateProfile({
        name: cleanName,
        avatar,
        portfolio,
        portfolioLinks: cleanLinks,
        portfolioLink: cleanLinks[0]?.url || '',
        notifyEmail: normalizedPrefs.email.comments,
        notifyPrefs: normalizedPrefs,
      })
      onClose?.()
    } catch (err) {
      setError(profileErrorMessage(err, 'Не удалось сохранить профиль'))
    } finally {
      setBusy(false)
    }
  }

  const changePassword = async () => {
    if (pwBusy) return
    setPwMessage('')
    setPwError('')
    if (!currentPassword) {
      setPwError('Введите текущий пароль')
      return
    }
    if (newPassword.length < 8) {
      setPwError('Новый пароль минимум 8 символов')
      return
    }
    if (newPassword.length > 200) {
      setPwError('Новый пароль слишком длинный (максимум 200 символов)')
      return
    }
    if (newPassword !== confirmPassword) {
      setPwError('Пароли не совпадают')
      return
    }
    setPwBusy(true)
    try {
      await api.changePassword({ currentPassword, newPassword })
      setCurrentPassword('')
      setNewPassword('')
      setConfirmPassword('')
      setPwMessage('Пароль изменён. Сессии на других устройствах завершены.')
      setSecurityReload((value) => value + 1)
    } catch (err) {
      setPwError(profileErrorMessage(err, 'Не удалось изменить пароль'))
    } finally {
      setPwBusy(false)
    }
  }

  const startTwoFactorSetup = async () => {
    if (twoFactorBusy) return
    if (!twoFactorSetupPassword) {
      setTwoFactorError('Введите текущий пароль, чтобы начать настройку 2FA')
      return
    }
    setTwoFactorBusy(true)
    setTwoFactorBusyAction('totp')
    setTwoFactorError('')
    setTwoFactorMessage('')
    try {
      const data = await api.setupTwoFactor(twoFactorSetupPassword)
      let qr = ''
      try {
        qr = await QRCode.toDataURL(data.otpauthUrl, {
          width: 220,
          margin: 1,
          errorCorrectionLevel: 'M',
          color: { dark: '#0E0E11', light: '#FFFFFF' },
        })
      } catch {
        qr = ''
      }
      setTwoFactorSetup({ ...data, qr, receivedAt: Date.now() })
      setTwoFactorEmailSetup(null)
      setTwoFactorCode('')
      setSecretCopied('')
      setEmailSetupResendAt(0)
    } catch (err) {
      setTwoFactorError(twoFactorErrorMessage(err, 'Не удалось начать настройку 2FA'))
    } finally {
      setTwoFactorBusy(false)
      setTwoFactorBusyAction('')
    }
  }

  const startEmailTwoFactorSetup = async () => {
    if (twoFactorBusy) return
    if (!twoFactorSetupPassword) {
      setTwoFactorError('Введите текущий пароль, чтобы настроить 2FA')
      return
    }
    setTwoFactorBusy(true)
    setTwoFactorBusyAction('email')
    setTwoFactorError('')
    setTwoFactorMessage('')
    try {
      const data = await api.setupEmailTwoFactor(twoFactorSetupPassword)
      const receivedAt = Date.now()
      setTwoFactorEmailSetup({
        ...data,
        email: data?.email || user?.email || '',
        receivedAt,
      })
      setTwoFactorSetup(null)
      setTwoFactorCode('')
      setEmailSetupResendAt(receivedAt + RESEND_COOLDOWN_SEC * 1000)
      setNowTick(receivedAt)
    } catch (err) {
      setTwoFactorError(twoFactorErrorMessage(err, 'Не удалось отправить код на email'))
    } finally {
      setTwoFactorBusy(false)
      setTwoFactorBusyAction('')
    }
  }

  const resendEmailTwoFactorSetup = async () => {
    if (twoFactorBusy || !twoFactorEmailSetup) return
    if (!twoFactorSetupPassword) {
      setTwoFactorError('Введите текущий пароль, чтобы отправить код ещё раз')
      return
    }
    if (emailSetupResendWait > 0) return
    setTwoFactorBusy(true)
    setTwoFactorBusyAction('email-resend')
    setTwoFactorError('')
    try {
      const data = await api.setupEmailTwoFactor(twoFactorSetupPassword)
      const receivedAt = Date.now()
      setTwoFactorEmailSetup({
        ...data,
        email: data?.email || user?.email || twoFactorEmailSetup.email || '',
        receivedAt,
      })
      setTwoFactorCode('')
      setEmailSetupResendAt(receivedAt + RESEND_COOLDOWN_SEC * 1000)
      setNowTick(receivedAt)
      setTwoFactorMessage('Код отправлен повторно.')
    } catch (err) {
      setTwoFactorError(twoFactorErrorMessage(err, 'Не удалось отправить код ещё раз'))
    } finally {
      setTwoFactorBusy(false)
      setTwoFactorBusyAction('')
    }
  }

  const confirmEmailTwoFactor = async () => {
    if (twoFactorBusy) return
    const code = twoFactorCode.replace(/[\s-]+/g, '')
    if (!/^\d{6}$/.test(code)) {
      setTwoFactorError('Введите 6-значный код из письма')
      return
    }
    setTwoFactorBusy(true)
    setTwoFactorError('')
    setTwoFactorMessage('')
    try {
      await api.enableEmailTwoFactor(code)
      setTwoFactorStatus({ enabled: true, method: 'email', recoveryCodesLeft: 0 })
      setTwoFactorEmailSetup(null)
      setTwoFactorCode('')
      setTwoFactorSetupPassword('')
      setEmailSetupResendAt(0)
      setTwoFactorMessage('Двухфакторная аутентификация по коду на email включена.')
      setSecurityReload((value) => value + 1)
      await refresh()
    } catch (err) {
      setTwoFactorError(twoFactorErrorMessage(err, 'Не удалось включить 2FA'))
    } finally {
      setTwoFactorBusy(false)
    }
  }

  const enableTwoFactor = async () => {
    if (twoFactorBusy || !twoFactorSetup) return
    const code = twoFactorCode.replace(/[\s-]+/g, '')
    if (!/^\d{6}$/.test(code)) {
      setTwoFactorError('Введите 6-значный код из приложения-аутентификатора')
      return
    }
    setTwoFactorBusy(true)
    setTwoFactorError('')
    setTwoFactorMessage('')
    try {
      const data = await api.enableTwoFactor(code)
      const codes = Array.isArray(data?.recoveryCodes) ? data.recoveryCodes : []
      setTwoFactorRecoveryCodes(codes)
      setCodesCopied('')
      setTwoFactorStatus({ enabled: true, method: 'totp', recoveryCodesLeft: codes.length })
      setTwoFactorSetup(null)
      setTwoFactorEmailSetup(null)
      setTwoFactorCode('')
      setTwoFactorSetupPassword('')
      setSecretCopied('')
      setTwoFactorMessage('Двухфакторная аутентификация включена. Сохраните резервные коды — они показываются один раз.')
      setSecurityReload((value) => value + 1)
      await refresh()
    } catch (err) {
      setTwoFactorError(twoFactorErrorMessage(err, 'Не удалось включить 2FA'))
    } finally {
      setTwoFactorBusy(false)
    }
  }

  const sendTwoFactorDisableEmail = async () => {
    if (twoFactorBusy) return
    if (!twoFactorDisablePassword) {
      setTwoFactorError('Введите текущий пароль')
      return
    }
    setTwoFactorBusy(true)
    setTwoFactorBusyAction('disable-email-send')
    setTwoFactorError('')
    setTwoFactorMessage('')
    setTwoFactorDisableNeedsRelogin(false)
    try {
      const data = await api.setupEmailTwoFactorDisable(twoFactorDisablePassword)
      const now = Date.now()
      const parsedExpires = data?.expiresAt ? new Date(data.expiresAt).getTime() : NaN
      const expiresAt = Number.isFinite(parsedExpires) && parsedExpires > now
        ? parsedExpires
        : now + 10 * 60 * 1000
      setTwoFactorDisableEmail({
        email: data?.email || user?.email || '',
        expiresAt,
      })
      setTwoFactorDisableResendAt(now + 60 * 1000)
      setTwoFactorDisableNow(now)
      setTwoFactorDisableCode('')
    } catch (err) {
      if (isTwoFactorReloginError(err)) setTwoFactorDisableNeedsRelogin(true)
      setTwoFactorError(twoFactorErrorMessage(err, 'Не удалось отправить код на email'))
    } finally {
      setTwoFactorBusy(false)
      setTwoFactorBusyAction('')
    }
  }

  const handleTwoFactorRelogin = async () => {
    if (twoFactorBusy) return
    setTwoFactorBusy(true)
    setTwoFactorBusyAction('relogin')
    onClose?.()
    try {
      await logout()
    } finally {
      setTwoFactorBusy(false)
      setTwoFactorBusyAction('')
    }
  }

  const disableTwoFactor = async () => {
    if (twoFactorBusy) return
    const isEmail = twoFactorStatus.method === 'email'
    const password = twoFactorDisablePassword
    const rawCode = twoFactorDisableCode.trim()
    const code = twoFactorDisableUseRecovery ? rawCode : rawCode.replace(/[\s-]+/g, '')
    if (!password) {
      setTwoFactorError('Введите текущий пароль')
      return
    }
    if (isEmail) {
      if (!twoFactorDisableEmail) {
        setTwoFactorError('Сначала отправьте код на email')
        return
      }
      if (!/^\d{6}$/.test(code)) {
        setTwoFactorError('Введите 6-значный код из письма')
        return
      }
    } else if (!code) {
      setTwoFactorError(twoFactorDisableUseRecovery
        ? 'Введите резервный код'
        : 'Укажите пароль и текущий код подтверждения')
      return
    }
    setTwoFactorBusy(true)
    setTwoFactorBusyAction('disable')
    setTwoFactorError('')
    setTwoFactorMessage('')
    setTwoFactorDisableNeedsRelogin(false)
    try {
      await api.disableTwoFactor({ password, code })
      setTwoFactorStatus({ enabled: false, method: null, recoveryCodesLeft: 0 })
      setTwoFactorDisableOpen(false)
      resetTwoFactorDisableFields()
      setTwoFactorRecoveryCodes([])
      setCodesCopied('')
      setTwoFactorMessage('Двухфакторная аутентификация отключена')
      setSecurityReload((value) => value + 1)
      await refresh()
    } catch (err) {
      if (isTwoFactorReloginError(err)) setTwoFactorDisableNeedsRelogin(true)
      setTwoFactorError(twoFactorErrorMessage(err, 'Не удалось отключить 2FA'))
    } finally {
      setTwoFactorBusy(false)
      setTwoFactorBusyAction('')
    }
  }

  const connectTelegram = async () => {
    if (tgBusy) return
    setTgBusy(true)
    setTgError('')
    setTgMessage('')
    try {
      const data = await api.linkTelegram()
      setTgData({ ...data, receivedAt: Date.now() })
      setTgStatus((prev) => ({ ...prev, ...data, configured: true }))
      setTgCopied('')
    } catch (err) {
      setTgError(profileErrorMessage(err, 'Не удалось создать код подключения'))
    } finally {
      setTgBusy(false)
    }
  }

  const unlinkTelegram = async () => {
    if (tgBusy) return
    setTgBusy(true)
    setTgError('')
    setTgMessage('')
    try {
      const status = await api.unlinkTelegram()
      setTgStatus((prev) => ({ ...prev, ...status }))
      setTgData(null)
      setTgCopied('')
      setTgMessage('Telegram отключён')
    } catch (err) {
      setTgError(profileErrorMessage(err, 'Не удалось отключить Telegram'))
    } finally {
      setTgBusy(false)
    }
  }

  const testTelegram = async () => {
    if (tgBusy) return
    setTgBusy(true)
    setTgError('')
    setTgMessage('')
    try {
      await api.testTelegram()
      setTgMessage('Тестовое сообщение отправлено в Telegram')
    } catch (err) {
      setTgError(profileErrorMessage(err, 'Не удалось отправить сообщение'))
    } finally {
      setTgBusy(false)
    }
  }

  const resendVerification = async () => {
    if (verifyBusy) return
    setVerifyBusy(true)
    setVerifyMessage('')
    setVerifyError('')
    try {
      const data = await api.resendVerification()
      if (data?.alreadyVerified) {
        setVerifyMessage('Email уже подтверждён')
        await refresh()
      } else {
        setVerifyMessage(`Письмо с подтверждением отправлено на ${user?.email || 'вашу почту'}`)
      }
    } catch (err) {
      setVerifyError(profileErrorMessage(err, 'Не удалось отправить письмо'))
    } finally {
      setVerifyBusy(false)
    }
  }

  const exportData = async () => {
    if (exportBusy) return
    setExportBusy(true)
    setExportMessage('')
    setExportError('')
    let url = ''
    try {
      const response = await api.exportData()
      const blob = await response.blob()
      url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = `jewelcast-data-${new Date().toISOString().slice(0, 10)}.json`
      document.body.appendChild(link)
      try {
        link.click()
      } finally {
        link.remove()
      }
      // Отзываем URL не сразу: Safari/Firefox могут отменить скачивание при синхронном revoke.
      const entry = { url, timer: null }
      entry.timer = setTimeout(() => {
        URL.revokeObjectURL(entry.url)
        blobTimersRef.current.delete(entry)
      }, 10_000)
      blobTimersRef.current.add(entry)
      url = ''
      setExportMessage('Файл с вашими данными скачан')
    } catch (err) {
      if (url) URL.revokeObjectURL(url)
      setExportError(exportErrorMessage(err))
    } finally {
      setExportBusy(false)
    }
  }

  const deleteAccount = async () => {
    if (deleteBusy) return
    if (!deletePassword) {
      setDeleteError('Введите пароль для подтверждения')
      return
    }
    setDeleteBusy(true)
    setDeleteError('')
    try {
      await api.deleteAccount(deletePassword)
      setDeletePassword('')
      onClose?.()
      await logout()
    } catch (err) {
      setDeleteError(profileErrorMessage(err, 'Не удалось удалить аккаунт'))
    } finally {
      setDeleteBusy(false)
    }
  }

  const scheduleBlobCleanup = (url) => {
    const entry = { url, timer: null }
    entry.timer = setTimeout(() => {
      URL.revokeObjectURL(entry.url)
      blobTimersRef.current.delete(entry)
    }, 10_000)
    blobTimersRef.current.add(entry)
  }

  const downloadTextFile = (filename, text) => {
    try {
      const blob = new Blob([`\ufeff${text}`], { type: 'text/plain;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = filename
      document.body.appendChild(link)
      try {
        link.click()
      } finally {
        link.remove()
      }
      scheduleBlobCleanup(url)
      return true
    } catch {
      return false
    }
  }

  const copyTwoFactorSecret = async () => {
    if (!twoFactorSetup?.secret) return
    const ok = await copyToClipboard(twoFactorSetup.secret)
    setSecretCopied(ok ? 'copied' : 'failed')
  }

  const copyRecoveryCodes = async () => {
    if (!twoFactorRecoveryCodes.length) return
    const ok = await copyToClipboard(twoFactorRecoveryCodes.join('\n'))
    setCodesCopied(ok ? 'copied' : 'failed')
  }

  const downloadRecoveryCodes = () => {
    if (!twoFactorRecoveryCodes.length) return
    const text = [
      'JewelCast — резервные коды двухфакторной аутентификации',
      `Аккаунт: ${user?.email || ''}`,
      `Дата: ${new Date().toLocaleString('ru-RU')}`,
      '',
      ...twoFactorRecoveryCodes,
      '',
      'Каждый код одноразовый. Храните файл в надёжном месте.',
    ].join('\r\n')
    const ok = downloadTextFile('jewelcast-recovery-codes.txt', text)
    setCodesCopied(ok ? 'downloaded' : 'failed')
  }

  const copyTelegramCommand = async () => {
    if (!tgData?.code) return
    const ok = await copyToClipboard(`/start ${tgData.code}`)
    setTgCopied(ok ? 'copied' : 'failed')
  }

  const openRegen = () => {
    if (demoReadOnly) return
    resetRegenFields()
    setRegenOpen(true)
    setTwoFactorError('')
    setTwoFactorMessage('')
    setNowTick(Date.now())
  }

  const closeRegen = () => {
    if (regenBusy) return
    setRegenOpen(false)
    resetRegenFields()
  }

  const sendRegenEmailCode = async () => {
    if (regenBusy || demoReadOnly) return
    if (!regenPassword) {
      setRegenError('Введите текущий пароль')
      return
    }
    setRegenBusy(true)
    setRegenBusyAction('email')
    setRegenError('')
    try {
      const data = await api.setupEmailTwoFactorDisable(regenPassword)
      const receivedAt = Date.now()
      setRegenEmail({
        email: data?.email || user?.email || '',
        expiresAt: parseTimestamp(data?.expiresAt),
        receivedAt,
      })
      setRegenResendAt(receivedAt + RESEND_COOLDOWN_SEC * 1000)
      setRegenCode('')
      setNowTick(receivedAt)
    } catch (err) {
      setRegenError(twoFactorErrorMessage(err, 'Не удалось отправить код на email'))
    } finally {
      setRegenBusy(false)
      setRegenBusyAction('')
    }
  }

  const regenerateRecoveryCodes = async () => {
    if (regenBusy || demoReadOnly) return
    if (!regenPassword) {
      setRegenError('Введите текущий пароль')
      return
    }
    const isEmailMethod = twoFactorStatus.method === 'email'
    const cleanCode = isEmailMethod ? regenCode.replace(/[\s-]+/g, '') : regenCode.trim()
    if (isEmailMethod) {
      if (!regenEmail) {
        setRegenError('Сначала запросите код на email')
        return
      }
      if (!/^\d{6}$/.test(cleanCode)) {
        setRegenError('Введите 6-значный код из письма')
        return
      }
    } else if (!cleanCode) {
      setRegenError('Введите код из приложения-аутентификатора или резервный код')
      return
    }
    setRegenBusy(true)
    setRegenBusyAction('submit')
    setRegenError('')
    setTwoFactorError('')
    try {
      const data = await api.regenerate2faCodes({ password: regenPassword, code: cleanCode })
      const codes = Array.isArray(data?.recoveryCodes) ? data.recoveryCodes : []
      if (codes.length > 0) {
        setTwoFactorRecoveryCodes(codes)
        setCodesCopied('')
        setTwoFactorStatus((current) => ({ ...current, recoveryCodesLeft: codes.length }))
        setTwoFactorMessage('Новые резервные коды созданы. Сохраните их — они показываются один раз.')
      } else {
        setTwoFactorMessage('Резервные коды обновлены.')
      }
      setRegenOpen(false)
      resetRegenFields()
      setSecurityReload((value) => value + 1)
    } catch (err) {
      const code = err?.data?.error
      if (code === 'bad_password') setRegenError('Неверный пароль')
      else if (code === 'email_disable_code_required' || code === 'disable_code_required') {
        setRegenError('Сначала запросите и введите код подтверждения из письма')
      } else {
        setRegenError(twoFactorErrorMessage(err, 'Не удалось создать новые резервные коды'))
      }
    } finally {
      setRegenBusy(false)
      setRegenBusyAction('')
    }
  }

  const updateNotifyPref = (group, key, value) => {
    setNotifyPrefs((current) => ({
      ...current,
      [group]: { ...current[group], [key]: Boolean(value) },
    }))
  }

  const testNotifications = async () => {
    if (notifyTestBusy) return
    setNotifyTestBusy(true)
    setNotifyTestMessage('')
    setNotifyTestError('')
    try {
      const data = await api.testNotifications()
      setNotifyTestMessage(data?.message || 'Тестовое уведомление отправлено')
    } catch (err) {
      setNotifyTestError(profileErrorMessage(err, 'Не удалось отправить тестовое уведомление'))
    } finally {
      setNotifyTestBusy(false)
    }
  }

  const openEmailChange = () => {
    if (!canChangeEmail) return
    resetEmailChangeFields()
    setEmailChangeMessage('')
    setEmailChangeOpen(true)
    setNowTick(Date.now())
  }

  const closeEmailChange = () => {
    if (emailChangeBusy) return
    setEmailChangeOpen(false)
    resetEmailChangeFields()
    setEmailChangeMessage('')
  }

  const startEmailChange = async (mode = 'setup') => {
    if (emailChangeBusy || !canChangeEmail) return
    if (mode === 'resend' && emailChangeResendWait > 0) return
    const password = emailChangePassword
    const email = emailChangeNewEmail.trim().toLowerCase()
    if (!password) {
      setEmailChangeError('Введите текущий пароль')
      return
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setEmailChangeError('Укажите корректный email')
      return
    }
    if (user?.email && email === String(user.email).toLowerCase()) {
      setEmailChangeError('Это уже текущий email аккаунта')
      return
    }
    setEmailChangeBusy(mode === 'resend' ? 'resend' : 'setup')
    setEmailChangeError('')
    if (mode !== 'resend') setEmailChangeMessage('')
    try {
      const data = await api.emailChangeSetup({ password, email })
      const receivedAt = Date.now()
      const seconds = Number(data?.expiresIn)
      const ttl = Number.isFinite(seconds) && seconds > 0 ? seconds : CODE_TTL_FALLBACK_SEC
      setEmailChangeSentTo(data?.email || email)
      setEmailChangeExpiresAt(receivedAt + ttl * 1000)
      setEmailChangeResendAt(receivedAt + RESEND_COOLDOWN_SEC * 1000)
      setEmailChangeStep('code')
      setEmailChangeCode('')
      setEmailChangeMessage(`Код подтверждения отправлен на ${data?.email || email}.`)
      setNowTick(receivedAt)
    } catch (err) {
      setEmailChangeError(emailChangeErrorMessage(err))
    } finally {
      setEmailChangeBusy('')
    }
  }

  const confirmEmailChange = async () => {
    if (emailChangeBusy || !canChangeEmail) return
    const code = emailChangeCode.replace(/[\s-]+/g, '')
    if (!/^\d{6}$/.test(code)) {
      setEmailChangeError('Введите 6-значный код из письма')
      return
    }
    setEmailChangeBusy('confirm')
    setEmailChangeError('')
    try {
      const data = await api.emailChangeConfirm({ code })
      const nextEmail = data?.user?.email || emailChangeSentTo || emailChangeNewEmail.trim()
      await refresh()
      setEmailChangeOpen(false)
      resetEmailChangeFields()
      setEmailChangeMessage(`Email изменён на ${nextEmail}.`)
      setSecurityReload((value) => value + 1)
    } catch (err) {
      setEmailChangeError(emailChangeErrorMessage(err))
    } finally {
      setEmailChangeBusy('')
    }
  }

  const revokeOtherSessions = async () => {
    if (sessionBusy || demoReadOnly) return
    setSessionBusy('others')
    setSessionsError('')
    setSessionsMessage('')
    try {
      await api.revokeOtherSessions()
      setConfirmRevokeOthers(false)
      setSessionsMessage('Другие сессии завершены')
      setSecurityReload((value) => value + 1)
    } catch (err) {
      setSessionsError(profileErrorMessage(err, 'Не удалось завершить другие сессии'))
    } finally {
      setSessionBusy('')
    }
  }

  const revokeSession = async (sessionId) => {
    if (sessionBusy || demoReadOnly) return
    setSessionBusy(sessionId)
    setSessionsError('')
    setSessionsMessage('')
    try {
      await api.revokeSession(sessionId)
      setSessions((current) => current.filter((item) => item.id !== sessionId))
      setSessionsMessage('Сессия завершена')
      setSecurityReload((value) => value + 1)
    } catch (err) {
      setSessionsError(profileErrorMessage(err, 'Не удалось завершить сессию'))
    } finally {
      setSessionBusy('')
    }
  }

  const initial = user?.name?.trim()?.[0] || ''
  const tgUsername = tgStatus?.telegramUsername || tgData?.telegramUsername || ''

  return (
    <Modal
      open={open}
      onClose={interactionBusy ? undefined : requestClose}
      title="Профиль"
      subtitle="Аватар и ник видны в кабинете"
      footer={
        closeConfirm ? (
          <div className="space-y-2.5" role="alert">
            <div className="text-xs text-amber-200 bg-amber-400/10 border border-amber-400/30 rounded-lg px-3 py-2 leading-relaxed">
              В профиле есть несохранённые изменения. Закрыть без сохранения?
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => { if (!interactionBusy) { setCloseConfirm(false); onClose?.() } }}
                disabled={interactionBusy}
                className="flex-1 h-11 rounded-lg bg-danger text-white text-sm font-semibold hover:opacity-90 transition disabled:opacity-50"
              >
                Закрыть без сохранения
              </button>
              <button
                type="button"
                onClick={() => setCloseConfirm(false)}
                className="h-11 px-4 rounded-lg border border-border text-silver text-sm hover:border-silver/50 transition"
              >
                Остаться
              </button>
            </div>
          </div>
        ) : (
        <div className="space-y-2.5">
          {error && (
            <div role="alert" className="text-xs text-danger bg-danger/10 border border-danger/30 rounded-lg px-3 py-2 leading-relaxed">
              {error}
            </div>
          )}
          {showSave ? (
            <div className="flex gap-2">
              <button
                type="submit"
                form="profile-form"
                disabled={busy}
                className="flex-1 h-11 rounded-lg bg-silver text-bg text-sm font-semibold hover:opacity-90 transition disabled:opacity-50 inline-flex items-center justify-center gap-2"
              >
                {busy && <Spinner className="w-4 h-4" />}
                Сохранить
              </button>
              <button
                type="button"
                onClick={requestClose}
                disabled={interactionBusy}
                className="h-11 px-4 rounded-lg border border-border text-silver text-sm hover:border-silver/50 transition disabled:opacity-40"
              >
                Отмена
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={requestClose}
              disabled={interactionBusy}
              className="w-full h-11 rounded-lg bg-silver text-bg text-sm font-semibold hover:opacity-90 transition disabled:opacity-50"
            >
              Закрыть
            </button>
          )}
        </div>
        )
      }
    >
      <form
        ref={formRef}
        id="profile-form"
        onSubmit={(event) => {
          if (!showSave) {
            event.preventDefault()
            return
          }
          submit(event)
        }}
        className="space-y-5"
      >
        <div role="tablist" aria-label="Разделы профиля" className="grid grid-cols-2 gap-1.5 sm:flex sm:flex-wrap">
          {[
            { id: 'profile', label: 'Профиль' },
            { id: 'portfolio', label: 'Портфолио' },
            { id: 'security', label: 'Безопасность' },
            { id: 'data', label: 'Данные' },
          ].map((item) => (
            <button
              key={item.id}
              id={`profile-tab-${item.id}`}
              type="button"
              role="tab"
              aria-selected={section === item.id}
              aria-controls={`profile-panel-${item.id}`}
              tabIndex={section === item.id ? 0 : -1}
              onKeyDown={(event) => handleTabKeyDown(event, item.id)}
              onClick={() => { setSection(item.id); setError('') }}
              className={`min-h-11 px-3.5 rounded-xl border text-xs font-semibold transition-colors ${
                section === item.id
                  ? 'bg-silver text-bg border-silver'
                  : 'border-border text-muted hover:text-silver hover:border-silver/40'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        {demoReadOnly && (
          <div className="rounded-xl border border-amber-400/30 bg-amber-400/10 px-3.5 py-2.5 text-xs text-amber-100 leading-relaxed">
            Демо-режим: профиль доступен только для просмотра. Создайте свой кабинет, чтобы менять ник, аватар, пароль и портфолио.
          </div>
        )}

        <fieldset disabled={demoReadOnly} className="min-w-0 border-0 p-0 m-0 space-y-5">
        {section === 'profile' && (
          <div id="profile-panel-profile" role="tabpanel" aria-labelledby="profile-tab-profile" className="space-y-5">
        <div className="flex items-center gap-4">
          <div className="w-20 h-20 rounded-full overflow-hidden bg-panelLight border border-border flex items-center justify-center text-silver text-2xl font-bold shrink-0">
            {avatar ? (
              <img src={avatar} alt="Аватар" className="w-full h-full object-cover" />
            ) : initial ? (
              <span className="uppercase">{initial}</span>
            ) : (
              <UserIcon className="w-8 h-8 text-muted" />
            )}
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                className="h-11 desktop:h-9 px-3 rounded-lg border border-border text-xs font-medium text-silver hover:border-silver/50 transition"
              >
                Загрузить фото
              </button>
              {avatar && (
                <button
                  type="button"
                  onClick={() => setAvatar(null)}
                  className="h-11 desktop:h-9 px-3 rounded-lg border border-border text-xs text-muted hover:text-danger hover:border-danger/40 transition inline-flex items-center gap-1.5"
                >
                  <TrashIcon className="w-3.5 h-3.5" />
                  Удалить
                </button>
              )}
            </div>
            <div className="text-[11px] text-muted mt-2">JPG, PNG или WebP, квадрат 256×256</div>
            <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp" className="hidden" onChange={pickAvatar} />
          </div>
        </div>

        <div
          className={`relative overflow-hidden rounded-2xl border ${
            tgStatus?.linked
              ? 'border-border bg-panelLight/35 p-3 space-y-2.5'
              : 'border-[#2AABEE]/25 bg-gradient-to-br from-[#2AABEE]/15 via-panelLight/50 to-transparent p-4 space-y-3'
          }`}
        >
          {!tgStatus?.linked && (
            <div className="pointer-events-none absolute -right-10 -top-12 w-32 h-32 rounded-full bg-[#2AABEE]/15 blur-2xl" />
          )}
          <div className="relative flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <span
                className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 ${
                  tgStatus?.linked
                    ? 'bg-panelLight border border-border text-muted'
                    : 'bg-[#2AABEE] text-white shadow-[0_4px_14px_rgba(42,171,238,0.35)]'
                }`}
              >
                <TelegramIcon className="w-4 h-4" />
              </span>
              <div>
                <div className="text-xs font-semibold text-white">Telegram-уведомления</div>
                {!tgLoading && tgStatus?.linked && tgUsername && (
                  <div className="text-[10px] mt-0.5 text-muted break-all">@{String(tgUsername).replace(/^@/, '')}</div>
                )}
                {!tgLoading && tgStatus?.configured && !tgStatus.linked && (
                  <div className="text-[10px] mt-0.5 text-muted">
                    пришлём сообщение о новой правке
                  </div>
                )}
              </div>
            </div>
            {!tgLoading && tgStatus?.configured && (
              <span className="inline-flex items-center gap-1.5 text-[10px] px-2 py-1 rounded-full border border-border bg-bg/50 text-muted">
                <span className={`w-1.5 h-1.5 rounded-full ${tgStatus.linked ? 'bg-emerald-400' : 'bg-border'}`} />
                {tgStatus.linked ? 'подключён' : 'не подключён'}
              </span>
            )}
          </div>

          {tgLoading ? (
            <div className="relative flex items-center gap-2 text-[11px] text-muted" role="status">
              <Spinner className="w-3.5 h-3.5" />
              Проверяем статус Telegram…
            </div>
          ) : !tgStatus?.configured ? (
            <div className="relative text-[11px] text-muted leading-relaxed">
              Бот не настроен на сервере. Обратитесь к администратору сервиса.
            </div>
          ) : (
            <div className="relative space-y-2.5">
              {!tgStatus.linked && (
                <div className="text-[11px] text-muted leading-relaxed">
                  Бот пришлёт уведомление о новой правке клиента. Один аккаунт — один чат с ботом:
                  при подключении нового чата старый отключается.
                </div>
              )}

              {!tgStatus.linked && !tgData && (
                <button
                  type="button"
                  onClick={connectTelegram}
                  disabled={tgBusy}
                  className="brand-telegram group w-full h-11 rounded-xl bg-gradient-to-r from-[#2AABEE] to-[#229ED9] text-white text-sm font-semibold shadow-[0_8px_24px_rgba(42,171,238,0.32)] hover:brightness-110 active:scale-[0.99] transition-[filter,transform] disabled:opacity-50 disabled:active:scale-100 inline-flex items-center justify-center gap-2"
                >
                  {tgBusy ? <Spinner className="w-4 h-4" /> : <TelegramIcon className="w-5 h-5" />}
                  Подключить Telegram
                  <span className="ml-0.5 text-white/80 group-hover:translate-x-0.5 transition-transform">→</span>
                </button>
              )}

              {tgData && (
                <div className="rounded-xl border border-[#2AABEE]/30 bg-bg/70 p-3 space-y-2.5">
                  {tgData.deepLink && (
                    <a
                      href={tgData.deepLink}
                      target="_blank"
                      rel="noreferrer"
                      className="w-full min-h-11 desktop:min-h-0 desktop:h-10 rounded-xl bg-[#2AABEE] text-white text-xs font-semibold inline-flex items-center justify-center gap-2 hover:brightness-110 transition shadow-[0_6px_18px_rgba(42,171,238,0.25)]"
                    >
                      <TelegramIcon className="w-4 h-4" />
                      Открыть @{tgData.botUsername || 'бота'} и подключить чат
                    </a>
                  )}
                  <div className="text-[11px] text-silver text-center space-y-1.5">
                    <div>
                      или отправьте боту команду:
                      <code className="ml-1.5 px-2 py-1 rounded-lg bg-panelLight border border-border text-text">/start {tgData.code}</code>
                    </div>
                    <button
                      type="button"
                      onClick={copyTelegramCommand}
                      className="min-h-11 desktop:min-h-8 px-3 rounded-lg border border-border text-xs desktop:text-[11px] text-silver hover:border-silver/50 transition inline-flex items-center justify-center gap-1.5 max-w-full"
                    >
                      {tgCopied === 'copied' ? <CheckIcon className="w-3.5 h-3.5" /> : <CopyIcon className="w-3.5 h-3.5" />}
                      <span className="break-all">{tgCopied === 'copied' ? 'Скопировано' : `Скопировать /start ${tgData.code}`}</span>
                    </button>
                    {tgCopied === 'failed' && (
                      <div role="alert" className="text-[10px] text-danger">
                        Не удалось скопировать — выделите команду вручную.
                      </div>
                    )}
                  </div>
                  <div className="text-[10px] text-muted text-center" role="status">
                    {tgExpiresAt > 0 ? (
                      tgRemaining > 0
                        ? <>Код одноразовый · действует ещё <span className="text-silver font-medium">{formatCountdown(tgRemaining)}</span></>
                        : <span className="text-amber-300">Срок действия кода истёк — сгенерируйте новый.</span>
                    ) : 'Код одноразовый и действует 10 минут'}
                  </div>
                  <div className="text-center">
                    <button
                      type="button"
                      onClick={connectTelegram}
                      disabled={tgBusy}
                      className="min-h-11 desktop:min-h-0 desktop:h-8 px-3 rounded-lg border border-border text-xs desktop:text-[10px] text-muted hover:text-silver hover:border-silver/50 transition disabled:opacity-40"
                    >
                      Сгенерировать новый код
                    </button>
                  </div>
                </div>
              )}

              {tgStatus.linked && (
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={testTelegram}
                    disabled={tgBusy}
                    className="flex-1 min-w-[150px] h-11 desktop:h-9 px-3 rounded-xl bg-panelLight/60 border border-border text-xs desktop:text-[11px] font-semibold text-silver hover:border-silver/50 hover:text-white transition disabled:opacity-50 inline-flex items-center justify-center gap-1.5"
                  >
                    {tgBusy ? <Spinner className="w-3.5 h-3.5" /> : <TelegramIcon className="w-4 h-4" />}
                    Проверить уведомление
                  </button>
                  <button
                    type="button"
                    onClick={connectTelegram}
                    disabled={tgBusy}
                    className="h-11 desktop:h-9 px-3 rounded-xl border border-border text-xs desktop:text-[11px] text-muted hover:text-silver hover:border-silver/50 transition disabled:opacity-50"
                  >
                    Другой чат
                  </button>
                  <button
                    type="button"
                    onClick={unlinkTelegram}
                    disabled={tgBusy}
                    className="h-11 desktop:h-9 px-3 rounded-xl border border-border text-xs desktop:text-[11px] text-muted hover:text-danger hover:border-danger/40 transition disabled:opacity-50"
                  >
                    Отключить
                  </button>
                </div>
              )}
            </div>
          )}
          {!tgLoading && (tgError || tgMessage) && (
            <div className="relative space-y-1.5">
              {tgError && <div role="alert" className="text-xs text-danger">{tgError}</div>}
              {tgMessage && <div role="status" className="text-xs text-emerald-300">{tgMessage}</div>}
            </div>
          )}
        </div>

        <label className="block">
          <span className="block text-[11px] uppercase tracking-wider text-muted mb-1.5">Ник</span>
          <input
            data-field="name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={60}
            placeholder="Как вас показывать"
            className="w-full h-11 bg-bg border border-border rounded-lg px-3.5 text-base desktop:text-sm text-text placeholder:text-muted/60 outline-none focus:border-silver/60 focus:ring-1 focus:ring-silver/20 transition"
          />
          <span className="block text-[10px] text-muted mt-1 text-right">{name.length}/60</span>
        </label>

        <div>
          <span className="block text-[11px] uppercase tracking-wider text-muted mb-1.5">Email</span>
          <div className="min-h-11 bg-bg/50 border border-border rounded-lg px-3.5 py-2 flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm text-muted break-all">{user?.email || '—'}</span>
            {user?.emailVerified ? (
              <span className="inline-flex items-center gap-1.5 text-[10px] px-2 py-1 rounded-full border border-emerald-400/30 bg-emerald-400/10 text-emerald-300">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
                подтверждён
              </span>
            ) : emailConfigured ? (
              <button
                type="button"
                onClick={resendVerification}
                disabled={verifyBusy}
                className="h-11 desktop:h-8 px-3 rounded-lg border border-border text-xs desktop:text-[11px] text-silver hover:border-silver/50 transition disabled:opacity-50 inline-flex items-center gap-1.5"
              >
                {verifyBusy && <Spinner className="w-3.5 h-3.5" />}
                Подтвердить email
              </button>
            ) : (
              <span className="text-[10px] text-muted">почта пока не подключена</span>
            )}
          </div>
          {!user?.emailVerified && emailConfigured && !verifyMessage && !verifyError && (
            <div className="text-[10px] text-muted mt-1.5">Подтвердите email, чтобы получать письма и восстанавливать пароль.</div>
          )}
          {verifyError && <div role="alert" className="text-xs text-danger mt-1.5">{verifyError}</div>}
          {verifyMessage && <div role="status" className="text-xs text-emerald-300 mt-1.5">{verifyMessage}</div>}

          {canChangeEmail && !emailChangeOpen && (
            <div className="mt-2">
              <button
                type="button"
                onClick={openEmailChange}
                disabled={Boolean(emailChangeBusy)}
                className="h-11 desktop:h-9 px-3 rounded-lg border border-border text-xs desktop:text-[11px] text-silver hover:border-silver/50 transition disabled:opacity-40"
              >
                Изменить email
              </button>
            </div>
          )}
          {emailChangeMessage && !emailChangeOpen && (
            <div role="status" className="text-xs text-emerald-300 mt-1.5">{emailChangeMessage}</div>
          )}

          {emailChangeOpen && (
            <div className="mt-2.5 rounded-xl border border-border bg-bg/40 p-3 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="text-xs font-semibold text-white">Смена email</div>
                <button
                  type="button"
                  onClick={closeEmailChange}
                  disabled={Boolean(emailChangeBusy)}
                  className="min-h-11 desktop:min-h-8 px-2 rounded-lg text-[11px] text-muted hover:text-silver transition disabled:opacity-40"
                >
                  Отмена
                </button>
              </div>
              {emailChangeStep === 'form' ? (
                <>
                  <label className="block">
                    <span className="block text-[10px] text-muted mb-1">Текущий пароль</span>
                    <input
                      type="password"
                      value={emailChangePassword}
                      onChange={(event) => {
                        setEmailChangePassword(event.target.value)
                        if (emailChangeError) setEmailChangeError('')
                      }}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') {
                          event.preventDefault()
                          startEmailChange('setup')
                        }
                      }}
                      placeholder="Текущий пароль"
                      autoComplete="current-password"
                      className="w-full h-11 bg-bg border border-border rounded-lg px-3.5 text-base desktop:text-sm text-text placeholder:text-muted/60 outline-none focus:border-silver/60 transition"
                    />
                  </label>
                  <label className="block">
                    <span className="block text-[10px] text-muted mb-1">Новый email</span>
                    <input
                      type="email"
                      value={emailChangeNewEmail}
                      onChange={(event) => {
                        setEmailChangeNewEmail(event.target.value)
                        if (emailChangeError) setEmailChangeError('')
                      }}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') {
                          event.preventDefault()
                          startEmailChange('setup')
                        }
                      }}
                      placeholder="new@example.com"
                      autoComplete="email"
                      className="w-full h-11 bg-bg border border-border rounded-lg px-3.5 text-base desktop:text-sm text-text placeholder:text-muted/60 outline-none focus:border-silver/60 transition"
                    />
                  </label>
                  <div className="text-[10px] text-muted leading-relaxed">
                    На новый адрес придёт 6-значный код подтверждения. Текущий email останется активным до подтверждения.
                  </div>
                  {emailChangeError && <div role="alert" className="text-xs text-danger leading-relaxed">{emailChangeError}</div>}
                  <button
                    type="button"
                    onClick={() => startEmailChange('setup')}
                    disabled={Boolean(emailChangeBusy) || !emailChangePassword || !emailChangeNewEmail.trim()}
                    className="h-11 desktop:h-9 px-3.5 rounded-lg bg-silver text-bg text-xs desktop:text-[11px] font-semibold hover:opacity-90 transition disabled:opacity-40 inline-flex items-center gap-2"
                  >
                    {emailChangeBusy === 'setup' && <Spinner className="w-3.5 h-3.5" label="" />}
                    Отправить код
                  </button>
                </>
              ) : (
                <>
                  <div className="text-[11px] text-silver/90 leading-relaxed">
                    Код отправлен на <span className="break-all text-silver">{emailChangeSentTo || emailChangeNewEmail}</span>. Введите 6 цифр из письма.
                  </div>
                  {emailChangeMessage && <div role="status" className="text-[11px] text-muted">{emailChangeMessage}</div>}
                  <label className="block">
                    <span className="block text-[10px] text-muted mb-1">Код из письма</span>
                    <input
                      value={emailChangeCode}
                      onChange={(event) => {
                        setEmailChangeCode(event.target.value)
                        if (emailChangeError) setEmailChangeError('')
                      }}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') {
                          event.preventDefault()
                          confirmEmailChange()
                        }
                      }}
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      maxLength={6}
                      placeholder="6 цифр"
                      className="w-full h-11 bg-bg border border-border rounded-lg px-3.5 text-base desktop:text-sm text-text placeholder:text-muted/50 outline-none focus:border-silver/60 transition tracking-[0.16em]"
                    />
                  </label>
                  {emailChangeRemaining > 0 ? (
                    <div className="text-[10px] text-muted" role="status">
                      Код действует ещё <span className="text-silver font-medium">{formatCountdown(emailChangeRemaining)}</span>
                    </div>
                  ) : (
                    <div className="text-[10px] text-amber-300" role="status">Срок действия кода истёк — запросите новый.</div>
                  )}
                  {emailChangeError && <div role="alert" className="text-xs text-danger leading-relaxed">{emailChangeError}</div>}
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={confirmEmailChange}
                      disabled={Boolean(emailChangeBusy) || !emailChangeCode.trim()}
                      className="h-11 desktop:h-9 px-3.5 rounded-lg bg-silver text-bg text-xs desktop:text-[11px] font-semibold hover:opacity-90 transition disabled:opacity-40 inline-flex items-center gap-2"
                    >
                      {emailChangeBusy === 'confirm' && <Spinner className="w-3.5 h-3.5" label="" />}
                      Подтвердить email
                    </button>
                    <button
                      type="button"
                      onClick={() => startEmailChange('resend')}
                      disabled={Boolean(emailChangeBusy) || emailChangeResendWait > 0}
                      className="h-11 desktop:h-9 px-3.5 rounded-lg border border-border text-xs desktop:text-[11px] text-silver hover:border-silver/50 transition disabled:opacity-40 inline-flex items-center gap-2"
                    >
                      {emailChangeBusy === 'resend' && <Spinner className="w-3.5 h-3.5" label="" />}
                      {emailChangeResendWait > 0
                        ? `Отправить ещё раз через ${formatCountdown(emailChangeResendWait)}`
                        : 'Отправить код ещё раз'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setEmailChangeStep('form')
                        setEmailChangeCode('')
                        setEmailChangeError('')
                      }}
                      disabled={Boolean(emailChangeBusy)}
                      className="h-11 desktop:h-9 px-3.5 rounded-lg border border-border text-xs desktop:text-[11px] text-muted hover:text-silver hover:border-silver/50 transition disabled:opacity-40"
                    >
                      Изменить адрес
                    </button>
                  </div>
                </>
              )}
            </div>
          )}
        </div>

        <div className="border-t border-border pt-4 space-y-3">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <div className="text-[11px] uppercase tracking-wider text-muted">Уведомления</div>
              <div className="text-[10px] text-muted mt-1 leading-relaxed">Куда и о каких событиях присылать уведомления.</div>
            </div>
            <button
              type="button"
              onClick={testNotifications}
              disabled={notifyTestBusy}
              className="h-11 desktop:h-9 px-3 rounded-lg border border-border text-xs desktop:text-[11px] text-silver hover:border-silver/50 transition disabled:opacity-40 inline-flex items-center gap-2"
            >
              {notifyTestBusy && <Spinner className="w-3.5 h-3.5" label="" />}
              Проверить уведомления
            </button>
          </div>
          {notifyTestError && <div role="alert" className="text-xs text-danger leading-relaxed">{notifyTestError}</div>}
          {notifyTestMessage && <div role="status" className="text-xs text-emerald-300 leading-relaxed">{notifyTestMessage}</div>}

          <div className="grid gap-3 sm:grid-cols-3">
            <div className="rounded-xl border border-border bg-bg/30 p-3 space-y-1">
              <div className="text-[10px] uppercase tracking-wider text-muted">Email</div>
              <NotifyToggle
                label="Комментарии и правки клиентов"
                checked={notifyPrefs.email.comments}
                onChange={(value) => updateNotifyPref('email', 'comments', value)}
              />
              <NotifyToggle
                label="Нет правок после просмотра"
                checked={notifyPrefs.email.noEdits}
                onChange={(value) => updateNotifyPref('email', 'noEdits', value)}
              />
              <NotifyToggle
                label="Истекает срок ссылки"
                checked={notifyPrefs.email.linkExpiry}
                onChange={(value) => updateNotifyPref('email', 'linkExpiry', value)}
              />
              {!emailConfigured && (
                <div className="text-[10px] text-muted leading-relaxed">Отправка писем на сервере не настроена.</div>
              )}
              {emailConfigured && !user?.emailVerified && (
                <div className="text-[10px] text-amber-300/80 leading-relaxed">Письма начнут приходить после подтверждения email.</div>
              )}
            </div>
            <div className="rounded-xl border border-border bg-bg/30 p-3 space-y-1">
              <div className="text-[10px] uppercase tracking-wider text-muted">Telegram</div>
              <NotifyToggle
                label="Комментарии и правки"
                checked={notifyPrefs.telegram.comments}
                onChange={(value) => updateNotifyPref('telegram', 'comments', value)}
              />
              <NotifyToggle
                label="Нет правок после просмотра"
                checked={notifyPrefs.telegram.noEdits}
                onChange={(value) => updateNotifyPref('telegram', 'noEdits', value)}
              />
              <NotifyToggle
                label="Истекает срок ссылки"
                checked={notifyPrefs.telegram.linkExpiry}
                onChange={(value) => updateNotifyPref('telegram', 'linkExpiry', value)}
              />
            </div>
            <div className="rounded-xl border border-border bg-bg/30 p-3 space-y-1">
              <div className="text-[10px] uppercase tracking-wider text-muted">Webhook</div>
              <NotifyToggle
                label="Комментарии и правки"
                checked={notifyPrefs.webhook.comments}
                onChange={(value) => updateNotifyPref('webhook', 'comments', value)}
              />
              <NotifyToggle
                label="Нет правок после просмотра"
                checked={notifyPrefs.webhook.noEdits}
                onChange={(value) => updateNotifyPref('webhook', 'noEdits', value)}
              />
              <NotifyToggle
                label="Истекает срок ссылки"
                checked={notifyPrefs.webhook.linkExpiry}
                onChange={(value) => updateNotifyPref('webhook', 'linkExpiry', value)}
              />
            </div>
          </div>

          <div className="rounded-xl border border-border bg-bg/30 p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="text-[11px] uppercase tracking-wider text-muted">Последние уведомления</div>
              <button
                type="button"
                onClick={() => { void refreshNotifyLog() }}
                disabled={notifyLogLoading}
                className="min-h-11 desktop:min-h-8 px-3 rounded-lg border border-border text-[11px] text-silver hover:border-silver/50 transition disabled:opacity-40 inline-flex items-center gap-1.5"
              >
                {notifyLogLoading && <Spinner className="w-3.5 h-3.5" label="" />}
                Обновить
              </button>
            </div>
            {notifyLogError ? (
              <div role="alert" className="text-[11px] text-danger leading-relaxed">{notifyLogError}</div>
            ) : notifyLogLoading && notifyLog.length === 0 ? (
              <div className="text-[11px] text-muted" role="status">Загружаем журнал…</div>
            ) : notifyLog.length === 0 ? (
              <div className="text-[11px] text-muted">Пока нет отправленных уведомлений.</div>
            ) : (
              <ul className="space-y-1.5">
                {notifyLog.slice(0, 5).map((entry, index) => {
                  const at = entry?.at || entry?.createdAt || entry?.sentAt || entry?.time
                  const channelRaw = String(entry?.channel || entry?.type || '').toLowerCase()
                  const channel = NOTIFY_LOG_CHANNEL_LABELS[channelRaw] || entry?.channel || ''
                  const statusRaw = String(entry?.status || entry?.result || '').toLowerCase()
                  const status = NOTIFY_LOG_STATUS_LABELS[statusRaw] || entry?.status || ''
                  const detail = entry?.detail || entry?.message || entry?.error || ''
                  return (
                    <li key={`${at || ''}-${index}`} className="text-[11px] text-muted leading-snug flex flex-wrap gap-x-2">
                      <span className="text-silver/90 whitespace-nowrap">{formatWhen(at)}</span>
                      {channel && <span>{channel}</span>}
                      {(entry?.kind || entry?.event) && <span>{entry.kind || entry.event}</span>}
                      {status && (
                        <span className={/error|fail/i.test(statusRaw) ? 'text-danger' : 'text-emerald-300/90'}>{status}</span>
                      )}
                      {detail && <span className="break-all text-silver/75">{String(detail).slice(0, 200)}</span>}
                    </li>
                  )
                })}
              </ul>
            )}
          </div>
        </div>
          </div>
        )}

        {section === 'portfolio' && (
          <div id="profile-panel-portfolio" role="tabpanel" aria-labelledby="profile-tab-portfolio" className="space-y-3">
          <div className="border-t border-border pt-4 space-y-3">
          <div className="text-[11px] uppercase tracking-wider text-muted">Портфолио</div>
          <label className="block">
            <span className="block text-[10px] text-muted mb-1.5">О себе и работах</span>
            <textarea
              value={portfolio}
              onChange={(event) => setPortfolio(event.target.value)}
              rows={3}
              maxLength={2000}
              placeholder="Коротко о специализации, опыте и изделиях"
              className="w-full bg-bg border border-border rounded-lg px-3.5 py-2.5 text-base desktop:text-sm text-text placeholder:text-muted/60 outline-none focus:border-silver/60 focus:ring-1 focus:ring-silver/20 transition resize-y"
            />
            <span className="block text-[10px] text-muted mt-1 text-right">{portfolio.length}/2000</span>
          </label>
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="block text-[10px] text-muted">
                Ссылки на фриланс-ресурсы, соцсети или сайт
              </span>
              <button
                type="button"
                onClick={() => setPortfolioLinks((current) => (
                  current.length >= 8 ? current : [...current, newPortfolioLinkRow()]
                ))}
                disabled={portfolioLinks.length >= 8}
                className="min-h-11 desktop:min-h-8 px-3 rounded-lg border border-border text-xs desktop:text-[11px] text-silver hover:border-silver/50 transition disabled:opacity-40 inline-flex items-center gap-1.5 shrink-0"
              >
                <PlusIcon className="w-3.5 h-3.5" />
                Добавить ссылку
              </button>
            </div>
            {portfolioLinks.length === 0 ? (
              <div className="text-[11px] text-muted leading-relaxed border border-dashed border-border rounded-lg px-3 py-2.5">
                Добавьте страницы, где с вами можно связаться или заказать работу: Kwork, FL.ru, Freelancehunt, Behance и др.
                Ссылки появятся в публичном портфолио.
              </div>
            ) : (
              <div className="space-y-2">
                {portfolioLinks.map((item, index) => (
                  <div key={item.key} className="flex flex-col sm:flex-row gap-2">
                    <input
                      value={item.label}
                      onChange={(event) => setPortfolioLinks((current) => current.map((row) => (
                        row.key === item.key ? { ...row, label: event.target.value } : row
                      )))}
                      list="portfolio-link-presets"
                      maxLength={40}
                      placeholder="Название (Kwork)"
                      aria-label={`Название ссылки ${index + 1}`}
                      className="sm:w-40 shrink-0 h-11 bg-bg border border-border rounded-lg px-3.5 text-base desktop:text-sm text-text placeholder:text-muted/60 outline-none focus:border-silver/60 focus:ring-1 focus:ring-silver/20 transition"
                    />
                    <div className="flex items-center gap-2 flex-1 min-w-0">
                      <input
                        data-link-url={index}
                        value={item.url}
                        onChange={(event) => setPortfolioLinks((current) => current.map((row) => (
                          row.key === item.key ? { ...row, url: event.target.value } : row
                        )))}
                        maxLength={500}
                        inputMode="url"
                        autoComplete="url"
                        placeholder="https://..."
                        aria-label={`Адрес ссылки ${index + 1}`}
                        className="flex-1 min-w-0 h-11 bg-bg border border-border rounded-lg px-3.5 text-base desktop:text-sm text-text placeholder:text-muted/60 outline-none focus:border-silver/60 focus:ring-1 focus:ring-silver/20 transition"
                      />
                      <button
                        type="button"
                        onClick={() => setPortfolioLinks((current) => current.filter((row) => row.key !== item.key))}
                        title="Удалить ссылку"
                        aria-label={`Удалить ссылку ${index + 1}`}
                        className="w-11 h-11 rounded-lg border border-border text-muted hover:text-danger hover:border-danger/40 transition flex items-center justify-center shrink-0"
                      >
                        <TrashIcon className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
            <datalist id="portfolio-link-presets">
              {PORTFOLIO_LINK_PRESETS.map((label) => <option key={label} value={label} />)}
            </datalist>
            <div className="text-[10px] text-muted">До 8 ссылок. Название можно выбрать из подсказок или вписать своё.</div>
          </div>
          {user?.id && (
            <a
              href={`/p/${encodeURIComponent(user.id)}`}
              target="_blank"
              rel="noreferrer"
                className="inline-flex items-center gap-1.5 min-h-11 desktop:min-h-6 text-xs desktop:text-[11px] text-silver/80 hover:text-silver underline underline-offset-2"
              >
                <LinkIcon className="w-3.5 h-3.5" />
                Открыть публичное портфолио
              </a>
            )}
        </div>
        </div>
        )}

        {section === 'security' && (
          <div id="profile-panel-security" role="tabpanel" aria-labelledby="profile-tab-security" className="space-y-3">
        <div className="border-t border-border pt-4 space-y-3">
          <div className="text-[11px] uppercase tracking-wider text-muted">Смена пароля</div>
          <div className="grid sm:grid-cols-2 gap-3">
            <PasswordField
              label="Текущий пароль"
              value={currentPassword}
              onChange={(value) => {
                setCurrentPassword(value)
                if (pwError) setPwError('')
              }}
              placeholder="Текущий пароль"
              autoComplete="current-password"
            />
            <PasswordField
              label="Новый пароль"
              value={newPassword}
              onChange={(value) => {
                setNewPassword(value)
                if (pwError) setPwError('')
              }}
              placeholder="Новый пароль (минимум 8 символов)"
              autoComplete="new-password"
            />
          </div>
          <PasswordField
            label="Повторите новый пароль"
            value={confirmPassword}
            onChange={(value) => {
              setConfirmPassword(value)
              if (pwError) setPwError('')
            }}
            placeholder="Ещё раз"
            autoComplete="new-password"
            error={passwordMismatch ? 'Пароли не совпадают' : ''}
            hint="После смены пароля сессии на других устройствах завершатся."
          />
          <button
            type="button"
            onClick={changePassword}
            disabled={pwBusy || !currentPassword || !newPassword || !confirmPassword || passwordMismatch}
            className="h-11 desktop:h-9 px-3 rounded-lg border border-border text-xs desktop:text-[11px] text-silver hover:border-silver/50 transition disabled:opacity-40 inline-flex items-center gap-2"
          >
            {pwBusy && <Spinner className="w-3.5 h-3.5" />}
            Изменить пароль
          </button>
          {pwError && <div className="text-xs text-danger" role="alert">{pwError}</div>}
          {pwMessage && <div role="status" className="text-xs text-emerald-300">{pwMessage}</div>}
        </div>

        <div className="border-t border-border pt-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-[11px] uppercase tracking-wider text-muted">Двухфакторная аутентификация</div>
              <div className="text-[10px] text-muted mt-1 leading-relaxed">
                Дополнительная защита входа: код на email или приложение-аутентификатор (TOTP). Для доступа к админ-панели 2FA может быть обязательна по настройкам сервера.
              </div>
            </div>
            {!twoFactorStatusLoading && !twoFactorStatusError && (
              <span className={`inline-flex items-center gap-1.5 px-2 py-1 rounded-full border text-[10px] ${
                twoFactorStatus.enabled
                  ? 'border-emerald-400/30 bg-emerald-400/10 text-emerald-300'
                  : 'border-border bg-bg/50 text-muted'
              }`}>
                <span className={`w-1.5 h-1.5 rounded-full ${twoFactorStatus.enabled ? 'bg-emerald-400' : 'bg-muted'}`} />
                {twoFactorStatus.enabled ? 'Включена' : 'Выключена'}
              </span>
            )}
          </div>

          {twoFactorStatusLoading ? (
            <div className="flex items-center gap-2 text-[11px] text-muted" role="status">
              <Spinner className="w-3.5 h-3.5" />
              Проверяем статус двухфакторной аутентификации…
            </div>
          ) : twoFactorStatusError ? (
            <div role="alert" className="rounded-xl border border-danger/30 bg-danger/10 px-3 py-2.5 text-xs text-danger space-y-2">
              <div>{twoFactorStatusError}</div>
              <button
                type="button"
                onClick={retryTwoFactorStatus}
                className="h-11 desktop:h-9 px-3 rounded-lg border border-border bg-bg/40 text-xs text-silver hover:border-silver/50 transition inline-flex items-center gap-2"
              >
                Повторить
              </button>
            </div>
          ) : (
            <>
          {recoveryLow && (
            <div
              role="status"
              className={`rounded-xl border px-3.5 py-2.5 text-xs leading-relaxed ${
                twoFactorStatus.recoveryCodesLeft === 0
                  ? 'border-danger/40 bg-danger/10 text-danger'
                  : 'border-amber-400/35 bg-amber-400/10 text-amber-100'
              }`}
            >
              {twoFactorStatus.recoveryCodesLeft === 0
                ? 'Резервные коды закончились. Создайте новые, чтобы не потерять доступ при утере приложения.'
                : `Резервных кодов осталось мало: ${twoFactorStatus.recoveryCodesLeft}. Создайте новые коды.`}
            </div>
          )}
          {twoFactorRecoveryCodes.length > 0 && (
            <div className="rounded-xl border border-amber-400/40 bg-amber-400/10 p-3 space-y-2.5">
              <div className="text-xs font-semibold text-amber-100">Резервные коды (показываются один раз)</div>
              <div className="text-[11px] text-amber-100/80 leading-relaxed">
                Сохраните их в надёжном месте. Каждый код можно использовать один раз, если нет доступа к приложению.
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5 font-mono text-xs text-amber-50">
                {twoFactorRecoveryCodes.map((code) => (
                  <span key={code} className="rounded-md border border-amber-300/25 bg-bg/40 px-2 py-1.5 text-center tracking-wider select-all">
                    {code}
                  </span>
                ))}
              </div>
              {codesCopied && (
                <div
                  role={codesCopied === 'failed' ? 'alert' : 'status'}
                  className={`text-[11px] leading-relaxed ${codesCopied === 'failed' ? 'text-danger' : 'text-emerald-300'}`}
                >
                  {codesCopied === 'copied'
                    ? 'Коды скопированы в буфер обмена.'
                    : codesCopied === 'downloaded'
                      ? 'Файл с кодами сохранён.'
                      : 'Не удалось скопировать — выделите коды вручную или скачайте файл.'}
                </div>
              )}
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={copyRecoveryCodes}
                  className="h-11 desktop:h-9 px-3 rounded-lg border border-border text-xs desktop:text-[11px] text-silver hover:border-silver/50 transition inline-flex items-center gap-1.5"
                >
                  {codesCopied === 'copied' ? <CheckIcon className="w-3.5 h-3.5" /> : <CopyIcon className="w-3.5 h-3.5" />}
                  {codesCopied === 'copied' ? 'Скопировано' : 'Скопировать коды'}
                </button>
                <button
                  type="button"
                  onClick={downloadRecoveryCodes}
                  className="h-11 desktop:h-9 px-3 rounded-lg border border-border text-xs desktop:text-[11px] text-silver hover:border-silver/50 transition inline-flex items-center gap-1.5"
                >
                  <DownloadIcon className="w-3.5 h-3.5" />
                  Скачать .txt
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setTwoFactorRecoveryCodes([])
                    setCodesCopied('')
                  }}
                  className="h-11 desktop:h-9 px-3 rounded-lg border border-border text-xs desktop:text-[11px] text-silver hover:border-silver/50 transition"
                >
                  Я сохранил коды
                </button>
              </div>
            </div>
          )}

          {!twoFactorStatus.enabled && !twoFactorSetup && !twoFactorEmailSetup && (
            <div className="rounded-xl border border-border bg-bg/40 p-3 space-y-2.5">
              <label className="block">
                <span className="block text-[10px] text-muted mb-1">Текущий пароль для настройки 2FA</span>
                <input
                  type="password"
                  value={twoFactorSetupPassword}
                  onChange={(event) => { setTwoFactorSetupPassword(event.target.value); setTwoFactorError('') }}
                  placeholder="Текущий пароль"
                  autoComplete="current-password"
                  className="w-full h-11 bg-bg border border-border rounded-lg px-3.5 text-base desktop:text-sm text-text placeholder:text-muted/60 outline-none focus:border-silver/60 transition"
                />
              </label>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={startEmailTwoFactorSetup}
                  disabled={twoFactorBusy || !twoFactorSetupPassword || demoReadOnly || !emailConfigured || !user?.emailVerified}
                  className="h-11 desktop:h-9 px-3.5 rounded-lg bg-silver text-bg text-xs desktop:text-[11px] font-semibold hover:opacity-90 transition disabled:opacity-40 inline-flex items-center gap-2"
                >
                  {twoFactorBusyAction === 'email' && <Spinner className="w-3.5 h-3.5" />}
                  Код на email
                </button>
                <button
                  type="button"
                  onClick={startTwoFactorSetup}
                  disabled={twoFactorBusy || !twoFactorSetupPassword || demoReadOnly}
                  className="h-11 desktop:h-9 px-3.5 rounded-lg border border-border text-xs desktop:text-[11px] text-silver hover:border-silver/50 transition disabled:opacity-40 inline-flex items-center gap-2"
                >
                  {twoFactorBusyAction === 'totp' && <Spinner className="w-3.5 h-3.5" />}
                  Приложение (TOTP)
                </button>
              </div>
              {(!emailConfigured || !user?.emailVerified) && (
                <div className="text-[11px] text-muted leading-relaxed">
                  {!emailConfigured
                    ? 'Код на email недоступен: отправка писем не настроена.'
                    : 'Чтобы включить код на email, сначала подтвердите email в профиле.'}
                </div>
              )}
            </div>
          )}

          {!twoFactorStatus.enabled && twoFactorEmailSetup && (
            <div className="rounded-xl border border-border bg-bg/40 p-3 space-y-3">
              <div className="text-xs text-text/90 leading-relaxed">
                Код подтверждения отправлен на <span className="text-silver break-all">{twoFactorEmailSetup.email || user?.email}</span>.
                Введите 6 цифр из письма.
              </div>
              <label className="block">
                <span className="block text-[10px] text-muted mb-1">Код из письма</span>
                <input
                  value={twoFactorCode}
                  onChange={(event) => { setTwoFactorCode(event.target.value); setTwoFactorError('') }}
                  placeholder="6 цифр"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  className="w-full h-11 bg-bg border border-border rounded-lg px-3.5 text-base desktop:text-sm text-text placeholder:text-muted/50 outline-none focus:border-silver/60 transition tracking-[0.16em]"
                />
              </label>
              {emailSetupExpiresAt > 0 && (
                <div className={`text-[11px] leading-relaxed ${emailSetupRemaining > 0 ? 'text-muted' : 'text-amber-300'}`} role="status">
                  {emailSetupRemaining > 0
                    ? <>Код действует ещё <span className="text-silver font-medium">{formatCountdown(emailSetupRemaining)}</span></>
                    : 'Срок действия кода истёк — запросите новый.'}
                </div>
              )}
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={confirmEmailTwoFactor}
                  disabled={twoFactorBusy || !twoFactorCode.trim() || emailSetupRemaining <= 0}
                  className="h-11 desktop:h-9 px-3.5 rounded-lg bg-silver text-bg text-xs desktop:text-[11px] font-semibold hover:opacity-90 transition disabled:opacity-40 inline-flex items-center gap-2"
                >
                  {twoFactorBusy && <Spinner className="w-3.5 h-3.5" />}
                  Подтвердить и включить
                </button>
                <button
                  type="button"
                  onClick={resendEmailTwoFactorSetup}
                  disabled={twoFactorBusy || !twoFactorSetupPassword || emailSetupResendWait > 0}
                  className="h-11 desktop:h-9 px-3.5 rounded-lg border border-border text-xs desktop:text-[11px] text-silver hover:border-silver/50 transition disabled:opacity-40 inline-flex items-center gap-2"
                >
                  {twoFactorBusyAction === 'email-resend' && <Spinner className="w-3.5 h-3.5" />}
                  {emailSetupResendWait > 0
                    ? `Отправить ещё раз через ${formatCountdown(emailSetupResendWait)}`
                    : 'Отправить код ещё раз'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setTwoFactorEmailSetup(null)
                    setTwoFactorSetupPassword('')
                    setTwoFactorCode('')
                    setTwoFactorError('')
                    setEmailSetupResendAt(0)
                  }}
                  disabled={twoFactorBusy}
                  className="h-11 desktop:h-9 px-3.5 rounded-lg border border-border text-xs desktop:text-[11px] text-silver hover:border-silver/50 transition disabled:opacity-40"
                >
                  Отмена
                </button>
              </div>
            </div>
          )}

          {!twoFactorStatus.enabled && twoFactorSetup && (
            <div className="rounded-xl border border-border bg-bg/40 p-3 space-y-3">
              <div className="text-xs text-text/90 leading-relaxed">
                Отсканируйте QR-код в приложении-аутентификаторе (Google Authenticator, 1Password, Aegis и др.)
                или введите секрет вручную, затем подтвердите 6-значный код.
              </div>
              <div className="flex flex-col sm:flex-row gap-3 sm:items-center">
                {twoFactorSetup.qr && (
                  <div className="w-40 h-40 rounded-xl bg-white p-2 shrink-0 self-center sm:self-start">
                    <img src={twoFactorSetup.qr} alt="QR-код для настройки 2FA" className="w-full h-full object-contain" />
                  </div>
                )}
                <div className="min-w-0 flex-1 space-y-2">
                  <div className="text-[10px] uppercase tracking-wider text-muted">Секрет для ручного ввода</div>
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="rounded-lg border border-border bg-bg px-3 py-2 font-mono text-xs text-silver break-all select-all flex-1 min-w-[160px]">
                      {twoFactorSetup.secret}
                    </div>
                    <button
                      type="button"
                      onClick={copyTwoFactorSecret}
                      disabled={!twoFactorSetup.secret}
                      className="h-11 desktop:h-9 px-3 rounded-lg border border-border text-xs desktop:text-[11px] text-silver hover:border-silver/50 transition disabled:opacity-40 inline-flex items-center gap-1.5"
                    >
                      {secretCopied === 'copied' ? <CheckIcon className="w-3.5 h-3.5" /> : <CopyIcon className="w-3.5 h-3.5" />}
                      {secretCopied === 'copied' ? 'Скопировано' : 'Скопировать'}
                    </button>
                  </div>
                  {secretCopied === 'failed' && (
                    <div role="alert" className="text-[10px] text-danger">Не удалось скопировать — выделите секрет вручную.</div>
                  )}
                  {twoFactorSetupExpiresAt > 0 && (
                    <div className={`text-[11px] leading-relaxed ${twoFactorSetupRemaining > 0 ? 'text-muted' : 'text-amber-300'}`} role="status">
                      {twoFactorSetupRemaining > 0
                        ? `Секрет действует ещё ${formatCountdown(twoFactorSetupRemaining)}`
                        : 'Срок действия секрета истёк — получите новый секрет.'}
                    </div>
                  )}
                  <label className="block">
                    <span className="block text-[10px] text-muted mb-1">Код из приложения</span>
                    <input
                      value={twoFactorCode}
                      onChange={(event) => { setTwoFactorCode(event.target.value); setTwoFactorError('') }}
                      placeholder="6 цифр"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      maxLength={6}
                      className="w-full h-11 bg-bg border border-border rounded-lg px-3.5 text-base desktop:text-sm text-text placeholder:text-muted/50 outline-none focus:border-silver/60 transition tracking-[0.16em]"
                    />
                  </label>
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={enableTwoFactor}
                  disabled={twoFactorBusy || !twoFactorCode.trim() || twoFactorSetupRemaining <= 0}
                  className="h-11 desktop:h-9 px-3.5 rounded-lg bg-silver text-bg text-xs desktop:text-[11px] font-semibold hover:opacity-90 transition disabled:opacity-40 inline-flex items-center gap-2"
                >
                  {twoFactorBusy && <Spinner className="w-3.5 h-3.5" />}
                  Включить 2FA
                </button>
                {twoFactorSetupRemaining <= 0 && (
                  <button
                    type="button"
                    onClick={startTwoFactorSetup}
                    disabled={twoFactorBusy || !twoFactorSetupPassword}
                    className="h-11 desktop:h-9 px-3.5 rounded-lg border border-silver/40 text-xs desktop:text-[11px] text-silver hover:border-silver/70 transition disabled:opacity-40"
                  >
                    Получить новый секрет
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setTwoFactorSetup(null)
                    setTwoFactorSetupPassword('')
                    setTwoFactorCode('')
                    setTwoFactorError('')
                    setSecretCopied('')
                  }}
                  disabled={twoFactorBusy}
                  className="h-11 desktop:h-9 px-3.5 rounded-lg border border-border text-xs desktop:text-[11px] text-silver hover:border-silver/50 transition disabled:opacity-40"
                >
                  Отмена
                </button>
              </div>
            </div>
          )}

          {twoFactorStatus.enabled && (
            <div className="space-y-2.5">
              <div className="text-[11px] text-muted">
                {twoFactorStatus.method === 'email'
                  ? 'Способ: код на email.'
                  : <>Резервных кодов осталось: <span className="text-silver font-medium">{twoFactorStatus.recoveryCodesLeft}</span></>}
              </div>
              {regenOpen ? (
                <div className="rounded-xl border border-border bg-bg/40 p-3 space-y-2.5">
                  <div className="text-xs font-semibold text-white">Создать новые резервные коды</div>
                  <div className="text-[11px] text-muted leading-relaxed">
                    {isEmailTwoFactor
                      ? 'Введите текущий пароль, запросите код на email и подтвердите создание новых кодов.'
                      : 'Введите текущий пароль и код из приложения-аутентификатора или один из резервных кодов.'}
                  </div>
                  <label className="block">
                    <span className="block text-[10px] text-muted mb-1">Текущий пароль</span>
                    <input
                      type="password"
                      value={regenPassword}
                      onChange={(event) => {
                        setRegenPassword(event.target.value)
                        if (regenError) setRegenError('')
                      }}
                      placeholder="Текущий пароль"
                      autoComplete="current-password"
                      className="w-full h-11 bg-bg border border-border rounded-lg px-3.5 text-base desktop:text-sm text-text placeholder:text-muted/60 outline-none focus:border-silver/60 transition"
                    />
                  </label>
                  {isEmailTwoFactor ? (
                    regenEmail ? (
                      <>
                        <div className="text-[11px] text-silver/90 leading-relaxed">
                          Код отправлен на <span className="break-all text-silver">{regenEmail.email || user?.email}</span>.
                        </div>
                        <label className="block">
                          <span className="block text-[10px] text-muted mb-1">Код из письма</span>
                          <input
                            value={regenCode}
                            onChange={(event) => {
                              setRegenCode(event.target.value)
                              if (regenError) setRegenError('')
                            }}
                            placeholder="6 цифр"
                            inputMode="numeric"
                            autoComplete="one-time-code"
                            maxLength={6}
                            className="w-full h-11 bg-bg border border-border rounded-lg px-3.5 text-base desktop:text-sm text-text placeholder:text-muted/50 outline-none focus:border-silver/60 transition tracking-[0.16em]"
                          />
                        </label>
                        <div className="flex flex-wrap items-center gap-2">
                          {regenEmailExpiresAt > 0 && (
                            <span
                              role="status"
                              className={`text-[10px] leading-relaxed ${regenEmailRemaining > 0 ? 'text-muted' : 'text-amber-300'}`}
                            >
                              {regenEmailRemaining > 0
                                ? `Код действует ещё ${formatCountdown(regenEmailRemaining)}`
                                : 'Срок действия кода истёк — запросите новый.'}
                            </span>
                          )}
                          <button
                            type="button"
                            onClick={sendRegenEmailCode}
                            disabled={regenBusy || !regenPassword || regenResendWait > 0}
                            className="h-11 desktop:h-9 px-3 rounded-lg border border-border text-xs desktop:text-[11px] text-silver hover:border-silver/50 transition disabled:opacity-40 inline-flex items-center gap-2"
                          >
                            {regenBusyAction === 'email' && <Spinner className="w-3.5 h-3.5" />}
                            {regenResendWait > 0
                              ? `Отправить ещё раз через ${formatCountdown(regenResendWait)}`
                              : 'Отправить код ещё раз'}
                          </button>
                        </div>
                      </>
                    ) : (
                      <button
                        type="button"
                        onClick={sendRegenEmailCode}
                        disabled={regenBusy || !regenPassword}
                        className="h-11 desktop:h-9 px-3.5 rounded-lg border border-silver/40 bg-bg/40 text-xs desktop:text-[11px] text-silver hover:border-silver/70 transition disabled:opacity-40 inline-flex items-center gap-2"
                      >
                        {regenBusyAction === 'email' && <Spinner className="w-3.5 h-3.5" />}
                        Отправить код на email
                      </button>
                    )
                  ) : (
                    <label className="block">
                      <span className="block text-[10px] text-muted mb-1">Код из приложения или резервный код</span>
                      <input
                        value={regenCode}
                        onChange={(event) => {
                          setRegenCode(event.target.value)
                          if (regenError) setRegenError('')
                        }}
                        placeholder="123456 или резервный код"
                        inputMode="text"
                        autoComplete="one-time-code"
                        maxLength={32}
                        className="w-full h-11 bg-bg border border-border rounded-lg px-3.5 text-base desktop:text-sm text-text placeholder:text-muted/60 outline-none focus:border-silver/60 transition"
                      />
                    </label>
                  )}
                  {regenError && (
                    <div role="alert" className="text-xs text-danger bg-danger/10 border border-danger/25 rounded-lg px-3 py-2 leading-relaxed">
                      {regenError}
                    </div>
                  )}
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={regenerateRecoveryCodes}
                      disabled={
                        regenBusy
                        || !regenPassword
                        || (isEmailTwoFactor ? (!regenEmail || !regenCode.trim()) : !regenCode.trim())
                      }
                      className="h-11 desktop:h-9 px-3.5 rounded-lg bg-silver text-bg text-xs desktop:text-[11px] font-semibold hover:opacity-90 transition disabled:opacity-40 inline-flex items-center gap-2"
                    >
                      {regenBusyAction === 'submit' && <Spinner className="w-3.5 h-3.5" />}
                      Создать новые коды
                    </button>
                    <button
                      type="button"
                      onClick={closeRegen}
                      disabled={regenBusy}
                      className="h-11 desktop:h-9 px-3.5 rounded-lg border border-border text-xs desktop:text-[11px] text-silver hover:border-silver/50 transition disabled:opacity-40"
                    >
                      Отмена
                    </button>
                  </div>
                </div>
              ) : !twoFactorDisableOpen ? (
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={openRegen}
                    disabled={twoFactorBusy || regenBusy || demoReadOnly}
                    className="h-11 desktop:h-9 px-3.5 rounded-lg border border-border text-xs desktop:text-[11px] text-silver hover:border-silver/50 transition disabled:opacity-40"
                  >
                    Создать новые коды
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      resetTwoFactorDisableFields()
                      setTwoFactorDisableOpen(true)
                      setTwoFactorError('')
                      setTwoFactorMessage('')
                    }}
                    disabled={twoFactorBusy || demoReadOnly}
                    className="h-11 desktop:h-9 px-3.5 rounded-lg border border-danger/35 text-xs desktop:text-[11px] text-danger hover:bg-danger/10 transition disabled:opacity-40"
                  >
                    Отключить 2FA
                  </button>
                </div>
              ) : (
                <div className="rounded-xl border border-danger/30 bg-danger/[0.06] p-3 space-y-2.5">
                  <div className="text-[11px] text-muted leading-relaxed">
                    {isEmailTwoFactor
                      ? (twoFactorDisableEmail
                        ? 'Введите код из письма и подтвердите отключение.'
                        : 'Введите текущий пароль и запросите код подтверждения на email.')
                      : (twoFactorDisableUseRecovery
                        ? 'Введите текущий пароль и резервный код.'
                        : 'Для отключения подтвердите пароль и текущий код из приложения (или резервный код).')}
                  </div>
                  <div className={`grid gap-3 ${isEmailTwoFactor && !twoFactorDisableEmail ? '' : 'sm:grid-cols-2'}`}>
                    <input
                      type="password"
                      value={twoFactorDisablePassword}
                      onChange={(event) => setTwoFactorDisablePassword(event.target.value)}
                      placeholder="Текущий пароль"
                      aria-label="Текущий пароль"
                      autoComplete="current-password"
                      className="h-11 bg-bg border border-border rounded-lg px-3.5 text-base desktop:text-sm text-text placeholder:text-muted/60 outline-none focus:border-danger/60 transition"
                    />
                    {isEmailTwoFactor ? (
                      twoFactorDisableEmail && (
                        <label className="block">
                          <span className="block text-[10px] text-muted mb-1">Код из письма</span>
                          <input
                            value={twoFactorDisableCode}
                            onChange={(event) => setTwoFactorDisableCode(event.target.value)}
                            placeholder="6 цифр"
                            aria-label="Код из письма"
                            inputMode="numeric"
                            autoComplete="one-time-code"
                            maxLength={6}
                            className="w-full h-11 bg-bg border border-border rounded-lg px-3.5 text-base desktop:text-sm text-text placeholder:text-muted/60 outline-none focus:border-danger/60 transition tracking-[0.16em]"
                          />
                        </label>
                      )
                    ) : (
                      <input
                        value={twoFactorDisableCode}
                        onChange={(event) => setTwoFactorDisableCode(event.target.value)}
                        placeholder={twoFactorDisableUseRecovery ? 'Резервный код (XXXX-XXXX)' : 'Код из приложения (6 цифр)'}
                        aria-label={twoFactorDisableUseRecovery ? 'Резервный код' : 'Код из приложения'}
                        inputMode={twoFactorDisableUseRecovery ? 'text' : 'numeric'}
                        autoComplete="one-time-code"
                        maxLength={32}
                        className="h-11 bg-bg border border-border rounded-lg px-3.5 text-base desktop:text-sm text-text placeholder:text-muted/60 outline-none focus:border-danger/60 transition"
                      />
                    )}
                  </div>

                  {isEmailTwoFactor && !twoFactorDisableEmail && (
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={sendTwoFactorDisableEmail}
                        disabled={twoFactorBusy || !twoFactorDisablePassword}
                        className="h-11 desktop:h-9 px-3.5 rounded-lg border border-silver/40 bg-bg/40 text-xs desktop:text-[11px] text-silver hover:border-silver/70 transition disabled:opacity-40 inline-flex items-center gap-2"
                      >
                        {twoFactorBusyAction === 'disable-email-send' && <Spinner className="w-3.5 h-3.5" />}
                        Отправить код на email
                      </button>
                    </div>
                  )}

                  {isEmailTwoFactor && twoFactorDisableEmail && (
                    <div className="space-y-1.5 rounded-lg border border-border/70 bg-bg/30 px-3 py-2.5">
                      <div className="text-xs text-emerald-300" role="status">
                        Код отправлен на email · действует 10 минут
                      </div>
                      {twoFactorDisableEmail.email && (
                        <div className="text-[10px] text-muted">
                          Отправлено на <span className="text-silver break-all">{twoFactorDisableEmail.email}</span>
                        </div>
                      )}
                      {twoFactorDisableEmailRemaining > 0 ? (
                        <div className="text-[10px] text-muted">
                          Код действует ещё <span className="text-silver font-medium">{formatCountdown(twoFactorDisableEmailRemaining)}</span>
                        </div>
                      ) : (
                        <div className="text-[10px] text-amber-300">
                          Срок действия кода истёк — запросите новый.
                        </div>
                      )}
                    </div>
                  )}

                  {!isEmailTwoFactor && (
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setTwoFactorDisableUseRecovery((value) => !value)
                          setTwoFactorDisableCode('')
                          setTwoFactorError('')
                          setTwoFactorDisableNeedsRelogin(false)
                        }}
                        disabled={twoFactorBusy}
                        className="min-h-11 desktop:min-h-8 text-xs text-silver/80 hover:text-silver underline underline-offset-2 disabled:opacity-40"
                      >
                        {twoFactorDisableUseRecovery ? 'Ввести код из приложения' : 'Использовать резервный код'}
                      </button>
                      <span className="text-[10px] text-muted">
                        {twoFactorDisableUseRecovery ? 'Резервный код одноразовый' : 'Можно ввести резервный код'}
                      </span>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={disableTwoFactor}
                      disabled={
                        twoFactorBusy
                        || !twoFactorDisablePassword
                        || (isEmailTwoFactor
                          ? (!twoFactorDisableEmail || !/^\d{6}$/.test(twoFactorDisableCode.trim()))
                          : !twoFactorDisableCode.trim())
                      }
                      className="h-11 desktop:h-9 px-3.5 rounded-lg bg-danger text-white text-xs desktop:text-[11px] font-semibold hover:opacity-90 transition disabled:opacity-40 inline-flex items-center gap-2"
                    >
                      {twoFactorBusyAction === 'disable' && <Spinner className="w-3.5 h-3.5" />}
                      Отключить 2FA
                    </button>
                    {isEmailTwoFactor && twoFactorDisableEmail && (
                      <>
                        <button
                          type="button"
                          onClick={sendTwoFactorDisableEmail}
                          disabled={twoFactorBusy || !twoFactorDisablePassword || twoFactorDisableResendWait > 0}
                          className="h-11 desktop:h-9 px-3.5 rounded-lg border border-border text-xs desktop:text-[11px] text-silver hover:border-silver/50 transition disabled:opacity-40 inline-flex items-center gap-2"
                        >
                          {twoFactorBusyAction === 'disable-email-send' && <Spinner className="w-3.5 h-3.5" />}
                          Отправить код ещё раз
                        </button>
                        {twoFactorDisableResendWait > 0 && (
                          <span className="text-[10px] text-muted">
                            Повторить можно через {formatCountdown(twoFactorDisableResendWait)}
                          </span>
                        )}
                      </>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setTwoFactorDisableOpen(false)
                        resetTwoFactorDisableFields()
                        setTwoFactorError('')
                      }}
                      disabled={twoFactorBusy}
                      className="h-11 desktop:h-9 px-3.5 rounded-lg border border-border text-xs desktop:text-[11px] text-silver hover:border-silver/50 transition disabled:opacity-40"
                    >
                      Отмена
                    </button>
                  </div>

                  {twoFactorError && (
                    <div role="alert" className="text-xs text-danger bg-danger/10 border border-danger/25 rounded-lg px-3 py-2 leading-relaxed space-y-2">
                      <div>{twoFactorError}</div>
                      {twoFactorDisableNeedsRelogin && (
                        <button
                          type="button"
                          onClick={handleTwoFactorRelogin}
                          disabled={twoFactorBusy}
                          className="h-11 desktop:h-9 px-3 rounded-lg border border-border bg-bg/40 text-xs text-silver hover:border-silver/50 transition disabled:opacity-40 inline-flex items-center gap-2"
                        >
                          {twoFactorBusyAction === 'relogin' && <Spinner className="w-3.5 h-3.5" />}
                          Выйти и войти заново
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {twoFactorError && !twoFactorDisableOpen && <div className="text-xs text-danger" role="alert">{twoFactorError}</div>}
          {twoFactorMessage && <div role="status" className="text-xs text-emerald-300">{twoFactorMessage}</div>}
            </>
          )}
        </div>

        <div className="border-t border-border pt-4 space-y-3">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <div className="text-[11px] uppercase tracking-wider text-muted">Активные сессии</div>
              <div className="text-[10px] text-muted mt-0.5 leading-relaxed">Устройства, с которых выполнен вход в аккаунт.</div>
            </div>
            {!sessionsLoading && sessions.some((item) => !item.current) && (
              confirmRevokeOthers ? (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[10px] text-amber-200">Завершить все другие сессии?</span>
                  <button
                    type="button"
                    onClick={revokeOtherSessions}
                    disabled={Boolean(sessionBusy)}
                    className="h-11 desktop:h-9 px-3 rounded-lg bg-danger text-white text-xs font-semibold hover:opacity-90 transition disabled:opacity-40 inline-flex items-center gap-2"
                  >
                    {sessionBusy === 'others' && <Spinner className="w-3.5 h-3.5" />}
                    Завершить
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmRevokeOthers(false)}
                    disabled={Boolean(sessionBusy)}
                    className="h-11 desktop:h-9 px-3 rounded-lg border border-border text-xs text-silver hover:border-silver/50 transition disabled:opacity-40"
                  >
                    Отмена
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmRevokeOthers(true)}
                  disabled={Boolean(sessionBusy)}
                  className="h-11 desktop:h-9 px-3 rounded-lg border border-danger/35 text-xs desktop:text-[11px] text-danger hover:bg-danger/10 transition disabled:opacity-40"
                >
                  Завершить другие сессии
                </button>
              )
            )}
          </div>
          {sessionsMessage && <div role="status" className="text-xs text-emerald-300">{sessionsMessage}</div>}
          {sessionsError && <div role="alert" className="text-xs text-danger leading-relaxed">{sessionsError}</div>}
          {sessionsLoading ? (
            <div className="flex items-center gap-2 text-[11px] text-muted" role="status">
              <Spinner className="w-3.5 h-3.5" label="" />
              Загружаем сессии…
            </div>
          ) : sessionsError && sessions.length === 0 ? null : sessions.length === 0 ? (
            <div className="text-[11px] text-muted">Активных сессий не найдено.</div>
          ) : (
            <div className="space-y-2">
              {sessions.map((session) => (
                <div key={session.id} className="rounded-xl border border-border bg-bg/40 p-3 flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-xs font-semibold text-silver break-all">{session.device || 'Устройство'}</span>
                      {session.current && (
                        <span className="inline-flex items-center px-2 py-0.5 rounded-full border border-emerald-400/30 bg-emerald-400/10 text-emerald-300 text-[10px]">
                          текущая
                        </span>
                      )}
                      {session.twoFactor && (
                        <span className="inline-flex items-center px-2 py-0.5 rounded-full border border-silver/40 bg-silver/10 text-silver text-[10px]">
                          2FA
                        </span>
                      )}
                      {session.admin && (
                        <span className="inline-flex items-center px-2 py-0.5 rounded-full border border-[#D4AF37]/40 bg-[#D4AF37]/10 text-[#E2C275] text-[10px]">
                          админ
                        </span>
                      )}
                    </div>
                    <div className="text-[10px] text-muted leading-relaxed break-all">
                      {session.ip ? `IP: ${session.ip} · ` : ''}
                      Вход: {formatWhen(session.createdAt)}
                      {session.lastSeenAt ? ` · Активность: ${formatWhen(session.lastSeenAt)}` : ''}
                    </div>
                  </div>
                  {!session.current && (
                    <button
                      type="button"
                      onClick={() => revokeSession(session.id)}
                      disabled={Boolean(sessionBusy)}
                      className="h-11 desktop:h-9 px-3 rounded-lg border border-danger/35 text-xs desktop:text-[11px] text-danger hover:bg-danger/10 transition disabled:opacity-40 inline-flex items-center gap-1.5 shrink-0"
                    >
                      {sessionBusy === session.id && <Spinner className="w-3.5 h-3.5" label="" />}
                      Завершить
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="border-t border-border pt-4 space-y-3">
          <div className="text-[11px] uppercase tracking-wider text-muted">Журнал безопасности</div>
          {securityLogLoading ? (
            <div className="flex items-center gap-2 text-[11px] text-muted" role="status">
              <Spinner className="w-3.5 h-3.5" label="" />
              Загружаем журнал…
            </div>
          ) : securityLogError ? (
            <div role="alert" className="rounded-xl border border-danger/30 bg-danger/10 px-3 py-2.5 text-xs text-danger space-y-2">
              <div>{securityLogError}</div>
              <button
                type="button"
                onClick={() => setSecurityReload((value) => value + 1)}
                className="h-11 desktop:h-9 px-3 rounded-lg border border-border bg-bg/40 text-xs text-silver hover:border-silver/50 transition"
              >
                Повторить
              </button>
            </div>
          ) : securityLog.length === 0 ? (
            <div className="text-[11px] text-muted">Журнал событий безопасности пока пуст.</div>
          ) : (
            <div className="space-y-1.5">
              {securityLog.slice(0, 30).map((entry, index) => (
                <div key={`${entry.at || ''}-${index}`} className="rounded-lg border border-border/70 bg-bg/40 px-3 py-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs text-silver">{SECURITY_EVENT_LABELS[entry.type] || entry.type || 'Событие'}</span>
                    <span className="text-[10px] text-muted whitespace-nowrap">{formatWhen(entry.at)}</span>
                  </div>
                  {entry.detail && <div className="text-[10px] text-muted mt-1 break-all leading-relaxed">{String(entry.detail)}</div>}
                </div>
              ))}
            </div>
          )}
        </div>
          </div>
        )}

        {section === 'data' && (
          <div id="profile-panel-data" role="tabpanel" aria-labelledby="profile-tab-data" className="space-y-3">
        <div className="border-t border-border pt-4 space-y-3">
          <div className="text-[11px] uppercase tracking-wider text-muted">Данные и аккаунт</div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={exportData}
              disabled={exportBusy}
              className="h-11 desktop:h-9 px-3 rounded-lg border border-border text-xs desktop:text-[11px] text-silver hover:border-silver/50 transition disabled:opacity-50 inline-flex items-center gap-2"
            >
              {exportBusy && <Spinner className="w-3.5 h-3.5" />}
              Скачать мои данные
            </button>
            <button
              type="button"
              onClick={() => {
                setDeleteOpen((value) => !value)
                setDeletePassword('')
                setDeleteError('')
              }}
              disabled={deleteBusy}
              className="h-11 desktop:h-9 px-3 rounded-lg border border-danger/35 text-xs desktop:text-[11px] text-danger hover:bg-danger/10 transition disabled:opacity-50 inline-flex items-center gap-2"
            >
              <TrashIcon className="w-3.5 h-3.5" />
              Удалить аккаунт
            </button>
          </div>
          {exportError && <div role="alert" className="text-xs text-danger">{exportError}</div>}
          {exportMessage && <div role="status" className="text-xs text-emerald-300">{exportMessage}</div>}
          {deleteOpen && (
            <div className="rounded-xl border border-danger/30 bg-danger/[0.06] p-3 space-y-2.5">
              <div className="text-xs text-text/90 leading-relaxed">
                Аккаунт, все модели, публичные ссылки, правки и загруженные файлы будут удалены безвозвратно.
                Скачайте нужные данные заранее.
              </div>
              <div className="rounded-lg border border-danger/25 bg-bg/40 px-3 py-2 text-[11px] text-silver leading-relaxed">
                {dataSummary.loading ? (
                  <span role="status">Считаем объём данных…</span>
                ) : dataSummary.error ? (
                  <span role="alert" className="text-danger">
                    {dataSummary.error}{' '}
                    <button
                      type="button"
                      onClick={() => setDataSummaryAttempt((value) => value + 1)}
                      className="min-h-11 desktop:min-h-0 underline underline-offset-2 text-silver"
                    >
                      Повторить
                    </button>
                  </span>
                ) : (
                  <>
                    Будет удалено:{' '}
                    <span className="text-white font-medium">{dataSummary.models}</span> моделей ·{' '}
                    <span className="text-white font-medium">{dataSummary.works}</span> работ портфолио ·{' '}
                    <span className="text-white font-medium">{formatBytes(dataSummary.bytes)}</span>
                  </>
                )}
              </div>
              <button
                type="button"
                onClick={exportData}
                disabled={exportBusy}
                className="h-11 desktop:h-9 px-3 rounded-lg border border-border text-xs desktop:text-[11px] text-silver hover:border-silver/50 transition disabled:opacity-50 inline-flex items-center gap-2"
              >
                {exportBusy ? <Spinner className="w-3.5 h-3.5" label="" /> : <DownloadIcon className="w-3.5 h-3.5" />}
                Скачать данные
              </button>
              <input
                type="password"
                value={deletePassword}
                onChange={(event) => setDeletePassword(event.target.value)}
                placeholder="Текущий пароль для подтверждения"
                aria-label="Текущий пароль для подтверждения удаления аккаунта"
                autoComplete="current-password"
                className="w-full h-11 bg-bg border border-border rounded-lg px-3.5 text-base desktop:text-sm text-text placeholder:text-muted/60 outline-none focus:border-danger/60 transition"
              />
              {deleteError && <div role="alert" className="text-xs text-danger">{deleteError}</div>}
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={deleteAccount}
                  disabled={deleteBusy || !deletePassword}
                  className="flex-1 min-w-[140px] h-11 rounded-lg bg-danger text-white text-sm font-semibold hover:opacity-90 transition disabled:opacity-50 inline-flex items-center justify-center gap-2"
                >
                  {deleteBusy && <Spinner className="w-4 h-4" />}
                  Удалить навсегда
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setDeleteOpen(false)
                    setDeletePassword('')
                    setDeleteError('')
                  }}
                  disabled={deleteBusy}
                  className="h-11 px-4 rounded-lg border border-border text-xs text-silver hover:border-silver/50 transition disabled:opacity-40"
                >
                  Отмена
                </button>
              </div>
            </div>
          )}
        </div>
          </div>
        )}
        </fieldset>
      </form>
    </Modal>
  )
}
