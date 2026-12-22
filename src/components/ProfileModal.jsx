import { useEffect, useRef, useState } from 'react'
import QRCode from 'qrcode'
import { useAuth } from '../AuthContext'
import { api } from '../api'
import { resizeAvatar } from '../avatar'
import Modal from './ui/Modal'
import { Spinner } from './ui/Bits'
import { UserIcon, TrashIcon, LinkIcon, TelegramIcon, PlusIcon } from './ui/icons'

const PORTFOLIO_LINK_PRESETS = ['Kwork', 'FL.ru', 'Freelancehunt', 'Behance', 'Dribbble', 'Instagram', 'Telegram', 'Личный сайт']
const PROFILE_TAB_IDS = ['profile', 'portfolio', 'security', 'data']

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

function formatCountdown(totalSeconds) {
  const safe = Math.max(0, Math.floor(totalSeconds))
  const minutes = Math.floor(safe / 60)
  const seconds = safe % 60
  return `${minutes}:${String(seconds).padStart(2, '0')}`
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
  const [notifyEmail, setNotifyEmail] = useState(true)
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
  const dirty = Boolean(
    !demoReadOnly && (
      name !== (user?.name || '')
      || (avatar || null) !== (user?.avatar || null)
      || portfolio !== (user?.portfolio || '')
      || notifyEmail !== (user?.notifyEmail !== false)
      || compareLinks(portfolioLinks) !== compareLinks(initialPortfolioLinks(user))
    ),
  )
  const showSave = !demoReadOnly && (section === 'profile' || section === 'portfolio')
  const interactionBusy = Boolean(
    busy || pwBusy || tgBusy || verifyBusy || exportBusy || deleteBusy || twoFactorBusy,
  )
  const twoFactorDisableEmailRemaining = twoFactorDisableEmail
    ? Math.max(0, Math.ceil((twoFactorDisableEmail.expiresAt - twoFactorDisableNow) / 1000))
    : 0
  const twoFactorDisableResendWait = twoFactorDisableEmail
    ? Math.max(0, Math.ceil((twoFactorDisableResendAt - twoFactorDisableNow) / 1000))
    : 0

  const resetTwoFactorDisableFields = () => {
    setTwoFactorDisablePassword('')
    setTwoFactorDisableCode('')
    setTwoFactorDisableEmail(null)
    setTwoFactorDisableResendAt(0)
    setTwoFactorDisableNow(Date.now())
    setTwoFactorDisableUseRecovery(false)
    setTwoFactorDisableNeedsRelogin(false)
  }

  const clearTransientState = () => {
    setName('')
    setAvatar(null)
    setPortfolio('')
    setPortfolioLinks([])
    setCurrentPassword('')
    setNewPassword('')
    setPwBusy(false)
    setPwMessage('')
    setPwError('')
    setTgStatus({ configured: false, botUsername: '', linked: false })
    setTgData(null)
    setTgBusy(false)
    setTgLoading(true)
    setTgMessage('')
    setTgError('')
    setBusy(false)
    setError('')
    setNotifyEmail(true)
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
    setSection('profile')
    setCloseConfirm(false)
  }

  const requestClose = () => {
    if (interactionBusy) return
    if (dirty) {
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
        field.scrollIntoView({ block: 'center', behavior: 'smooth' })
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
    setNotifyEmail(user?.notifyEmail !== false)
    setTwoFactorStatus({ enabled: Boolean(user?.twoFactorEnabled), method: null, recoveryCodesLeft: 0 })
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
              setTgData(data)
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
    const timer = setInterval(() => setTwoFactorDisableNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [open, twoFactorDisableOpen, twoFactorDisableEmail])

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
      await updateProfile({
        name: cleanName,
        avatar,
        portfolio,
        portfolioLinks: cleanLinks,
        portfolioLink: cleanLinks[0]?.url || '',
        notifyEmail,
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
    if (newPassword.length < 8) {
      setPwError('Новый пароль минимум 8 символов')
      return
    }
    setPwBusy(true)
    try {
      await api.changePassword({ currentPassword, newPassword })
      setCurrentPassword('')
      setNewPassword('')
      setPwMessage('Пароль изменён')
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
      setTwoFactorSetup({ ...data, qr })
      setTwoFactorEmailSetup(null)
      setTwoFactorSetupPassword('')
      setTwoFactorCode('')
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
      setTwoFactorEmailSetup({ ...data, email: data?.email || user?.email || '' })
      setTwoFactorSetup(null)
      setTwoFactorSetupPassword('')
      setTwoFactorCode('')
    } catch (err) {
      setTwoFactorError(twoFactorErrorMessage(err, 'Не удалось отправить код на email'))
    } finally {
      setTwoFactorBusy(false)
      setTwoFactorBusyAction('')
    }
  }

  const confirmEmailTwoFactor = async () => {
    if (twoFactorBusy) return
    const code = twoFactorCode.trim()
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
      setTwoFactorMessage('Двухфакторная аутентификация по коду на email включена.')
      await refresh()
    } catch (err) {
      setTwoFactorError(twoFactorErrorMessage(err, 'Не удалось включить 2FA'))
    } finally {
      setTwoFactorBusy(false)
    }
  }

  const enableTwoFactor = async () => {
    if (twoFactorBusy || !twoFactorSetup) return
    const code = twoFactorCode.trim()
    if (!code) {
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
      setTwoFactorStatus({ enabled: true, method: 'totp', recoveryCodesLeft: codes.length })
      setTwoFactorSetup(null)
      setTwoFactorEmailSetup(null)
      setTwoFactorCode('')
      setTwoFactorMessage('Двухфакторная аутентификация включена. Сохраните резервные коды — они показываются один раз.')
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
    const code = twoFactorDisableCode.trim()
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
      setTwoFactorMessage('Двухфакторная аутентификация отключена')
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
      setTgData(data)
      setTgStatus((prev) => ({ ...prev, ...data, configured: true }))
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

  const initial = user?.name?.trim()?.[0] || ''
  const isEmailTwoFactor = twoFactorStatus.method === 'email'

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
            <div className="text-[11px] text-muted mt-2">JPG или PNG, квадрат 256×256</div>
            <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={pickAvatar} />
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
                  className="brand-telegram group w-full h-11 rounded-xl bg-gradient-to-r from-[#2AABEE] to-[#229ED9] text-white text-sm font-semibold shadow-[0_8px_24px_rgba(42,171,238,0.32)] hover:brightness-110 active:scale-[0.99] transition-all disabled:opacity-50 disabled:active:scale-100 inline-flex items-center justify-center gap-2"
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
                  <div className="text-[11px] text-silver text-center">
                    или отправьте боту команду:
                    <code className="ml-1.5 px-2 py-1 rounded-lg bg-panelLight border border-border text-text">/start {tgData.code}</code>
                  </div>
                  <div className="text-[10px] text-muted text-center">
                    Код одноразовый и действует 10 минут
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
          {emailConfigured && (
            <>
              <label className="mt-2 flex items-center gap-3 min-h-11 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={notifyEmail}
                  onChange={(event) => setNotifyEmail(event.target.checked)}
                  className="w-6 h-6 accent-silver shrink-0"
                />
                <span className="text-xs text-text/85 leading-snug">Присылать письма о новых правках клиентов</span>
              </label>
              {notifyEmail && !user?.emailVerified && (
                <div className="text-[10px] text-amber-300/80 leading-relaxed">
                  Письма начнут приходить после подтверждения email.
                </div>
              )}
            </>
          )}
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
              href={`#/p/${user.id}`}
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
            <input
              type="password"
              value={currentPassword}
              onChange={(event) => setCurrentPassword(event.target.value)}
              placeholder="Текущий пароль"
              aria-label="Текущий пароль"
              autoComplete="current-password"
              className="h-11 desktop:h-10 bg-bg border border-border rounded-lg px-3 text-base desktop:text-sm text-text placeholder:text-muted/60 outline-none focus:border-silver/60 transition"
            />
            <input
              type="password"
              value={newPassword}
              onChange={(event) => setNewPassword(event.target.value)}
              placeholder="Новый пароль (минимум 8 символов)"
              aria-label="Новый пароль"
              minLength={8}
              autoComplete="new-password"
              className="h-11 desktop:h-10 bg-bg border border-border rounded-lg px-3 text-base desktop:text-sm text-text placeholder:text-muted/60 outline-none focus:border-silver/60 transition"
            />
          </div>
          <button
            type="button"
            onClick={changePassword}
            disabled={pwBusy || !currentPassword || !newPassword}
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
              <button
                type="button"
                onClick={() => setTwoFactorRecoveryCodes([])}
                className="h-11 desktop:h-9 px-3 rounded-lg border border-border text-xs text-silver hover:border-silver/50 transition"
              >
                Я сохранил коды
              </button>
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
                Введите 6 цифр из письма. Код действует 10 минут.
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
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={confirmEmailTwoFactor}
                  disabled={twoFactorBusy || !twoFactorCode.trim()}
                  className="h-11 desktop:h-9 px-3.5 rounded-lg bg-silver text-bg text-xs desktop:text-[11px] font-semibold hover:opacity-90 transition disabled:opacity-40 inline-flex items-center gap-2"
                >
                  {twoFactorBusy && <Spinner className="w-3.5 h-3.5" />}
                  Подтвердить и включить
                </button>
                <button
                  type="button"
                  onClick={() => { setTwoFactorEmailSetup(null); setTwoFactorCode(''); setTwoFactorError('') }}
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
                  <div className="rounded-lg border border-border bg-bg px-3 py-2 font-mono text-xs text-silver break-all select-all">
                    {twoFactorSetup.secret}
                  </div>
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
                  disabled={twoFactorBusy || !twoFactorCode.trim()}
                  className="h-11 desktop:h-9 px-3.5 rounded-lg bg-silver text-bg text-xs desktop:text-[11px] font-semibold hover:opacity-90 transition disabled:opacity-40 inline-flex items-center gap-2"
                >
                  {twoFactorBusy && <Spinner className="w-3.5 h-3.5" />}
                  Включить 2FA
                </button>
                <button
                  type="button"
                  onClick={() => { setTwoFactorSetup(null); setTwoFactorCode(''); setTwoFactorError('') }}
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
              {!twoFactorDisableOpen ? (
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
