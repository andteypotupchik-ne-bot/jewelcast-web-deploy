import { useEffect, useMemo, useRef, useState } from 'react'
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader'
import QRCode from 'qrcode'
import Modal from './ui/Modal'
import ConfirmDialog from './ui/ConfirmDialog'
import { Badge, Spinner } from './ui/Bits'
import { useAuth } from '../AuthContext'
import { api, formatDate } from '../api'
import {
  TURNTABLE_FRAMES,
  TURNTABLE_AXES,
  TURNTABLE_ORBIT_YAW,
  TURNTABLE_ORBIT_PITCH,
  TURNTABLE_WIDTH,
  TURNTABLE_HEIGHT,
  makeTurntableAllFrames,
} from '../thumbnail'
import { CopyIcon, CheckIcon, LinkIcon, ChevronDownIcon, DownloadIcon, EyeIcon, ShieldIcon } from './ui/icons'
import { linkPasswordError, generateLinkPassword } from '../linkPassword'

const EXPIRY_PRESETS = [
  { label: '1 день', days: 1 },
  { label: '7 дней', days: 7 },
  { label: '30 дней', days: 30 },
  { label: 'Бессрочно', days: null },
]

function toLocalInput(value) {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  const pad = (n) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function formatNumber(value) {
  return Number(value || 0).toLocaleString('ru-RU')
}

function formatExpiryForText(value) {
  if (!value) return ''
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return ''
  return date.toLocaleString('ru-RU', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function linkStatusOf({ token, shareFinishedAt, shareRevokedAt, shareExpiresAt, shareAlive }) {
  if (!token) return 'none'
  if (shareFinishedAt) return 'finished'
  if (shareRevokedAt) return 'revoked'
  if (shareExpiresAt) {
    const expiresAt = new Date(shareExpiresAt).getTime()
    if (Number.isFinite(expiresAt) && expiresAt < Date.now()) return 'expired'
  }
  if (shareAlive === false) return 'expired'
  return 'active'
}

function linkStatusPresentation(status) {
  if (status === 'active') {
    return { label: 'Ссылка активна', badge: 'активна', tone: 'success', dot: 'bg-emerald-400' }
  }
  if (status === 'finished') {
    return { label: 'Клиент завершил — нужна новая ссылка', badge: 'ссылка закрыта', tone: 'gold', dot: 'bg-amber-400' }
  }
  if (status === 'revoked') {
    return { label: 'Ссылка отозвана', badge: 'отозвана', tone: 'danger', dot: 'bg-rose-400' }
  }
  if (status === 'expired') {
    return { label: 'Срок ссылки истёк', badge: 'срок истёк', tone: 'gold', dot: 'bg-amber-400' }
  }
  return { label: 'Ссылка не создана', badge: 'не создана', tone: 'default', dot: 'bg-border' }
}

function describeRequestError(error, fallback) {
  const message = typeof error?.message === 'string' ? error.message.trim() : ''
  const status = Number(error?.status)
  const hasServerMessage = message && message !== 'Что-то пошло не так' && message !== 'Ошибка запроса'
  if (status === 403) return hasServerMessage ? message : 'Недостаточно прав для этого действия'
  if (status === 409) return hasServerMessage ? message : 'Действие сейчас недоступно — попробуйте позже'
  if (status === 413) return hasServerMessage ? message : 'Недостаточно места в хранилище'
  if (status === 429) return hasServerMessage ? message : 'Слишком много запросов. Попробуйте позже.'
  if (status === 401) return 'Сессия истекла — войдите заново'
  if (!status && (error instanceof TypeError || /failed to fetch|networkerror|network request failed|load failed/i.test(message))) {
    return 'Нет связи с сервером. Проверьте подключение и попробуйте ещё раз.'
  }
  return message || fallback
}

async function copyTextToClipboard(text) {
  try {
    if (!navigator.clipboard?.writeText) throw new Error('clipboard unavailable')
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    let input = null
    try {
      input = document.createElement('textarea')
      input.value = text
      input.setAttribute('readonly', '')
      input.style.position = 'fixed'
      input.style.top = '-1000px'
      input.style.opacity = '0'
      document.body.appendChild(input)
      input.select()
      input.setSelectionRange?.(0, text.length)
      return document.execCommand('copy') === true
    } catch {
      return false
    } finally {
      if (input) input.remove()
    }
  }
}

export default function ShareModal({
  open,
  onClose,
  token,
  modelId,
  modelName,
  shareExpiresAt,
  shareHasPassword,
  sharePassword = '',
  sharePasswordOneTime = false,
  sharePasswordRotatedAt = null,
  shareDownloadsDisabled = false,
  shareStrictMode = false,
  shareAiProtection = true,
  viewFrames = null,
  strictModeRequestedAt = null,
  shareFinishedAt,
  shareRevokedAt,
  shareAlive,
  counts,
  lastClientAt,
  readOnly = false,
  onShareSettings,
  onRevoke,
}) {
  const { user } = useAuth()
  const [copied, setCopied] = useState(false)
  const [copyError, setCopyError] = useState('')
  const [copiedText, setCopiedText] = useState(false)
  const [copyTextError, setCopyTextError] = useState('')
  const [copiedPassword, setCopiedPassword] = useState(false)
  const [passwordBusy, setPasswordBusy] = useState(false)
  const [revokeArmed, setRevokeArmed] = useState(false)
  const [revoking, setRevoking] = useState(false)
  const [revokeError, setRevokeError] = useState('')
  const [qr, setQr] = useState('')
  const [expiresAt, setExpiresAt] = useState('')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [removePassword, setRemovePassword] = useState(false)
  const [passwordOneTime, setPasswordOneTime] = useState(false)
  const [currentPassword, setCurrentPassword] = useState('')
  const [rotatedAt, setRotatedAt] = useState(null)
  const [downloadsDisabled, setDownloadsDisabled] = useState(false)
  const [strictMode, setStrictMode] = useState(false)
  const [aiProtection, setAiProtection] = useState(true)
  const [framesInfo, setFramesInfo] = useState(null)
  const [framesBusy, setFramesBusy] = useState(false)
  const [framesError, setFramesError] = useState('')
  const [savingSettings, setSavingSettings] = useState(false)
  const [settingsMessage, setSettingsMessage] = useState('')
  const [settingsError, setSettingsError] = useState('')
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [closeConfirmOpen, setCloseConfirmOpen] = useState(false)
  const [minExpiresAt, setMinExpiresAt] = useState(() => toLocalInput(new Date()))
  const aliveRef = useRef(true)
  const sessionRef = useRef(0)
  const initialSettingsRef = useRef({ expiresAt: '', downloadsDisabled: false, strictMode: false, aiProtection: true, passwordOneTime: false })
  const framesBusyRef = useRef(false)
  const copyTimerRef = useRef(null)
  const copyTextTimerRef = useRef(null)
  const passwordCopyTimerRef = useRef(null)
  const revokeTimerRef = useRef(null)
  const savingRef = useRef(false)
  const passwordBusyRef = useRef(false)
  const revokingRef = useRef(false)

  const origin = typeof window !== 'undefined' ? window.location.origin : ''
  const link = useMemo(() => {
    if (!token) return ''
    return `${origin}/v/${encodeURIComponent(token)}`
  }, [origin, token])
  const previewLink = useMemo(() => {
    if (!token) return ''
    return `${origin}/#/v/${encodeURIComponent(token)}?preview=1`
  }, [origin, token])
  const status = linkStatusOf({ token, shareFinishedAt, shareRevokedAt, shareExpiresAt, shareAlive })
  const statusMeta = linkStatusPresentation(status)
  const hasPassword = Boolean(shareHasPassword) && !removePassword
  const effectiveOneTime = Boolean(passwordOneTime) && !(removePassword && !String(password || '').trim())

  const clearCopyTimer = () => {
    if (copyTimerRef.current) {
      clearTimeout(copyTimerRef.current)
      copyTimerRef.current = null
    }
  }

  const clearCopyTextTimer = () => {
    if (copyTextTimerRef.current) {
      clearTimeout(copyTextTimerRef.current)
      copyTextTimerRef.current = null
    }
  }

  const clearRevokeTimer = () => {
    if (revokeTimerRef.current) {
      clearTimeout(revokeTimerRef.current)
      revokeTimerRef.current = null
    }
  }

  useEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
      if (copyTextTimerRef.current) clearTimeout(copyTextTimerRef.current)
      if (passwordCopyTimerRef.current) clearTimeout(passwordCopyTimerRef.current)
      if (revokeTimerRef.current) clearTimeout(revokeTimerRef.current)
    }
  }, [])

  useEffect(() => {
    if (!open) return undefined
    const updateMin = () => setMinExpiresAt(toLocalInput(new Date()))
    updateMin()
    const timer = setInterval(updateMin, 30_000)
    return () => clearInterval(timer)
  }, [open])

  useEffect(() => {
    sessionRef.current += 1
    savingRef.current = false
    revokingRef.current = false
    clearCopyTimer()
    clearCopyTextTimer()
    clearRevokeTimer()
    if (passwordCopyTimerRef.current) clearTimeout(passwordCopyTimerRef.current)
    passwordCopyTimerRef.current = null
    setCopied(false)
    setCopyError('')
    setCopiedText(false)
    setCopyTextError('')
    setCopiedPassword(false)
    setRevokeArmed(false)
    setRevoking(false)
    setRevokeError('')
    setPassword('')
    setShowPassword(false)
    setRemovePassword(false)
    setPasswordBusy(false)
    passwordBusyRef.current = false
    setSettingsMessage('')
    setSettingsError('')
    setSavingSettings(false)
    setFramesBusy(false)
    setFramesError('')
    framesBusyRef.current = false
    setCloseConfirmOpen(false)
    if (!open) return
    const downloadsDefault = shareDownloadsDisabled ?? false
    const initialExpiresAt = toLocalInput(shareExpiresAt)
    const initialStrictMode = Boolean(shareStrictMode)
    const initialAiProtection = shareAiProtection !== false
    const initialOneTime = Boolean(sharePasswordOneTime)
    setExpiresAt(initialExpiresAt)
    setDownloadsDisabled(Boolean(downloadsDefault))
    setStrictMode(initialStrictMode)
    setAiProtection(initialAiProtection)
    setPasswordOneTime(initialOneTime)
    setCurrentPassword(sharePassword || '')
    setRotatedAt(sharePasswordRotatedAt || null)
    setFramesInfo(viewFrames || null)
    initialSettingsRef.current = {
      expiresAt: initialExpiresAt,
      downloadsDisabled: Boolean(downloadsDefault),
      strictMode: initialStrictMode,
      aiProtection: initialAiProtection,
      passwordOneTime: initialOneTime,
    }
    setMinExpiresAt(toLocalInput(new Date()))
    // Настройки раскрываем только если у ссылки уже есть явные ограничения;
    // запрет скачивания по умолчанию сам по себе не должен разворачивать аккордеон.
    setSettingsOpen(Boolean(shareExpiresAt || shareHasPassword || initialStrictMode || sharePasswordOneTime))
    // Обновляем поля только при открытии окна, чтобы не сбрасывать введённые значения
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  // Пока окно открыто, подхватываем изменения с сервера (например, новый пароль
  // после одноразового входа клиента или переключение режима из Telegram).
  useEffect(() => {
    if (!open) return
    setCurrentPassword(sharePassword || '')
    setRotatedAt(sharePasswordRotatedAt || null)
  }, [open, sharePassword, sharePasswordRotatedAt])

  useEffect(() => {
    if (!open) return
    const next = Boolean(sharePasswordOneTime)
    setPasswordOneTime(next)
    initialSettingsRef.current = { ...initialSettingsRef.current, passwordOneTime: next }
  }, [open, sharePasswordOneTime])

  useEffect(() => {
    let alive = true
    if (!open || !link) {
      setQr('')
      return undefined
    }
    QRCode.toDataURL(link, {
      width: 240,
      margin: 1,
      errorCorrectionLevel: 'M',
      color: { dark: '#0E0E11', light: '#FFFFFF' },
    })
      .then((url) => alive && setQr(url))
      .catch(() => alive && setQr(''))
    return () => {
      alive = false
    }
  }, [open, link])

  const markCopied = () => {
    if (!aliveRef.current) return
    setCopied(true)
    setCopyError('')
    clearCopyTimer()
    copyTimerRef.current = setTimeout(() => {
      copyTimerRef.current = null
      if (aliveRef.current) setCopied(false)
    }, 2200)
  }

  const markCopiedText = () => {
    if (!aliveRef.current) return
    setCopiedText(true)
    setCopyTextError('')
    clearCopyTextTimer()
    copyTextTimerRef.current = setTimeout(() => {
      copyTextTimerRef.current = null
      if (aliveRef.current) setCopiedText(false)
    }, 2200)
  }

  const copy = async () => {
    if (!link) {
      setCopyError('Ссылка ещё не создана')
      return
    }
    const ok = await copyTextToClipboard(link)
    if (ok) markCopied()
    else if (aliveRef.current) setCopyError('Не удалось скопировать ссылку — выделите её и скопируйте вручную')
  }

  const clientText = useMemo(() => {
    if (!link) return ''
    const parts = [
      modelName
        ? `Здравствуйте! Отправляю модель «${modelName}» в JewelCast.`
        : 'Здравствуйте! Отправляю модель в JewelCast.',
      `Ссылка: ${link}`,
    ]
    const expiryLabel = formatExpiryForText(expiresAt)
    if (expiryLabel) parts.push(`Ссылка действует до ${expiryLabel}.`)
    if (strictMode) parts.push('Модель открывается в защищённом 2D-режиме: проекции и свободный обзор, без 3D-геометрии.')
    if (hasPassword || password.trim() || passwordOneTime) {
      parts.push(effectiveOneTime
        ? 'Для входа понадобится одноразовый пароль — пришлю его отдельным сообщением; после входа он сменится.'
        : 'Для открытия понадобится пароль — пришлю его отдельным сообщением.')
    }
    if (downloadsDisabled) {
      parts.push(strictMode
        ? 'Скачивание STL и техкарты отключено.'
        : 'Скачивание по ссылке отключено: модель можно смотреть в 3D и оставлять правки.')
    }
    return parts.join(' ')
  }, [link, modelName, expiresAt, hasPassword, password, passwordOneTime, effectiveOneTime, downloadsDisabled, strictMode])

  const nativeShareText = useMemo(() => {
    if (!link) return ''
    const parts = [
      modelName
        ? `Здравствуйте! Отправляю модель «${modelName}» в JewelCast.`
        : 'Здравствуйте! Отправляю модель в JewelCast.',
    ]
    const expiryLabel = formatExpiryForText(expiresAt)
    if (expiryLabel) parts.push(`Ссылка действует до ${expiryLabel}.`)
    if (strictMode) parts.push('Модель открывается в защищённом 2D-режиме: проекции и свободный обзор, без 3D-геометрии.')
    if (hasPassword || password.trim() || passwordOneTime) {
      parts.push(effectiveOneTime
        ? 'Для входа понадобится одноразовый пароль — пришлю его отдельным сообщением; после входа он сменится.'
        : 'Для открытия понадобится пароль — пришлю его отдельным сообщением.')
    }
    if (downloadsDisabled) {
      parts.push(strictMode
        ? 'Скачивание STL и техкарты отключено.'
        : 'Скачивание по ссылке отключено: модель можно смотреть в 3D и оставлять правки.')
    }
    return parts.join(' ')
  }, [link, modelName, expiresAt, hasPassword, password, passwordOneTime, effectiveOneTime, downloadsDisabled, strictMode])

  const copyClientText = async () => {
    if (!clientText) {
      setCopyTextError('Ссылка ещё не создана')
      return
    }
    const ok = await copyTextToClipboard(clientText)
    if (ok) markCopiedText()
    else if (aliveRef.current) setCopyTextError('Не удалось скопировать текст — выделите ссылку и скопируйте вручную')
  }

  const canNativeShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function'

  const nativeShare = async () => {
    if (!link) {
      setCopyError('Ссылка ещё не создана')
      return
    }
    if (!canNativeShare) {
      await copyClientText()
      return
    }
    try {
      await navigator.share({ title: 'Jewelcast', text: nativeShareText, url: link })
    } catch (err) {
      if (err?.name === 'AbortError') return
      await copyClientText()
    }
  }

  const applyExpiryPreset = (days) => {
    if (savingRef.current) return
    if (days == null) {
      setExpiresAt('')
    } else {
      const date = new Date(Date.now() + days * 24 * 60 * 60 * 1000)
      date.setSeconds(0, 0)
      setExpiresAt(toLocalInput(date))
    }
    setSettingsMessage('')
    setSettingsError('')
  }

  const generateViewFrames = async (aiProtectionOption = aiProtection) => {
    if (!modelId || framesBusyRef.current) return null
    const framesAiProtection = aiProtectionOption !== false
    framesBusyRef.current = true
    setFramesBusy(true)
    setFramesError('')
    setSettingsError('')
    setSettingsMessage(framesAiProtection
      ? 'Готовим 2D-проекции и свободный обзор с защитой от ИИ: рендерим кадры в браузере…'
      : 'Готовим чистые 2D-проекции и свободный обзор: рендерим кадры в браузере…')
    try {
      const response = await fetch(`/api/models/${encodeURIComponent(modelId)}/model`, { credentials: 'include' })
      if (!response.ok) throw new Error('Не удалось прочитать файл модели для 2D-проекций')
      const buffer = await response.arrayBuffer()
      const geometry = new STLLoader().parse(buffer)
      let frameSets = {}
      try {
        frameSets = makeTurntableAllFrames(geometry, '#C0C5CE', {
          count: TURNTABLE_FRAMES,
          width: TURNTABLE_WIDTH,
          height: TURNTABLE_HEIGHT,
          protected: framesAiProtection,
        })
      } finally {
        geometry?.dispose?.()
      }
      const frames = []
      const projections = {}
      for (const axis of TURNTABLE_AXES) {
        const list = Array.isArray(frameSets?.[axis]) ? frameSets[axis] : []
        if (list.length < 8) throw new Error('Браузер не смог отрисовать 2D-проекции (проверьте WebGL)')
        projections[axis] = list.length
        frames.push(...list)
      }
      const orbitFrames = Array.isArray(frameSets?.orbit) ? frameSets.orbit : []
      const orbitYaw = Number(frameSets?.orbitMeta?.yaw) || TURNTABLE_ORBIT_YAW
      const orbitPitch = Number(frameSets?.orbitMeta?.pitch) || TURNTABLE_ORBIT_PITCH
      if (orbitFrames.length !== orbitYaw * orbitPitch) {
        throw new Error('Браузер не смог отрисовать свободный обзор (проверьте WebGL)')
      }
      frames.push(...orbitFrames)
      if (!frames.length) {
        throw new Error('Браузер не смог отрисовать 2D-проекции (проверьте WebGL)')
      }
      setSettingsMessage('Сохраняем 2D-проекции и свободный обзор на сервере…')
      const result = await api.request(`/api/models/${encodeURIComponent(modelId)}/view-frames`, {
        method: 'POST',
        body: {
          frames,
          projections,
          orbit: { yaw: orbitYaw, pitch: orbitPitch },
          width: TURNTABLE_WIDTH,
          height: TURNTABLE_HEIGHT,
          aiProtection: framesAiProtection,
        },
      })
      const next = result?.viewFrames || null
      if (!next?.count) throw new Error('Сервер не сохранил кадры 2D-проекций')
      setFramesInfo(next)
      onShareSettings?.({
        viewFrames: next,
        ...(typeof result?.shareAiProtection === 'boolean' ? { shareAiProtection: result.shareAiProtection } : {}),
      })
      return next
    } catch (err) {
      setFramesError(describeRequestError(err, 'Не удалось подготовить 2D-проекции'))
      return null
    } finally {
      framesBusyRef.current = false
      setFramesBusy(false)
    }
  }

  const saveSettings = async () => {
    if (!modelId || savingRef.current || framesBusyRef.current) return
    // Ведущие и хвостовые пробелы не передаются в HTTP-заголовке пароля,
    // поэтому нормализуем их при сохранении и проверке (внутренние пробелы сохраняются).
    const normalizedPassword = password.trim()
    if (password) {
      const passwordIssue = linkPasswordError(normalizedPassword)
      if (passwordIssue) {
        setSettingsMessage('')
        setSettingsError(passwordIssue)
        return
      }
    }
    let expiresIso = null
    if (expiresAt) {
      const date = new Date(expiresAt)
      const time = date.getTime()
      if (!Number.isFinite(time)) {
        setSettingsMessage('')
        setSettingsError('Некорректная дата окончания')
        return
      }
      if (time <= Date.now()) {
        setSettingsMessage('')
        setSettingsError('Дата окончания должна быть в будущем')
        return
      }
      expiresIso = date.toISOString()
    }
    const savedExpiresAt = expiresAt
    const savedDownloadsDisabled = Boolean(downloadsDisabled)
    const savedStrictMode = Boolean(strictMode)
    const savedAiProtection = Boolean(aiProtection)
    const savedPasswordOneTime = Boolean(passwordOneTime) && !(removePassword && !normalizedPassword)
    const session = sessionRef.current
    savingRef.current = true
    setSavingSettings(true)
    setSettingsError('')
    setSettingsMessage('')
    try {
      if (savedStrictMode && (
        !(Number(framesInfo?.count) > 0)
        || (framesInfo?.aiProtection !== false) !== savedAiProtection
      )) {
        const generated = await generateViewFrames(savedAiProtection)
        if (!aliveRef.current || sessionRef.current !== session) return
        if (!(Number(generated?.count) > 0)) {
          setSettingsMessage('')
          return
        }
      }
      const payload = {
        expiresAt: expiresIso,
        downloadsDisabled: savedDownloadsDisabled,
        strictMode: savedStrictMode,
        aiProtection: savedAiProtection,
        passwordOneTime: savedPasswordOneTime,
      }
      if (removePassword) payload.password = normalizedPassword || null
      else if (normalizedPassword) payload.password = normalizedPassword
      const result = await api.updateShare(modelId, payload)
      onShareSettings?.(result)
      if (!aliveRef.current || sessionRef.current !== session) return
      setPassword('')
      setShowPassword(false)
      setRemovePassword(false)
      const persistedDownloadsDisabled = typeof result?.shareDownloadsDisabled === 'boolean'
        ? result.shareDownloadsDisabled
        : savedDownloadsDisabled
      if (typeof result?.shareDownloadsDisabled === 'boolean') {
        setDownloadsDisabled(result.shareDownloadsDisabled)
      }
      const persistedStrictMode = typeof result?.shareStrictMode === 'boolean'
        ? result.shareStrictMode
        : savedStrictMode
      setStrictMode(persistedStrictMode)
      const persistedAiProtection = typeof result?.shareAiProtection === 'boolean'
        ? result.shareAiProtection
        : savedAiProtection
      setAiProtection(persistedAiProtection)
      const persistedPasswordOneTime = typeof result?.sharePasswordOneTime === 'boolean'
        ? result.sharePasswordOneTime
        : savedPasswordOneTime
      setPasswordOneTime(persistedPasswordOneTime)
      if (result && Object.prototype.hasOwnProperty.call(result, 'sharePassword')) {
        setCurrentPassword(result.sharePassword || '')
      } else if (removePassword && !normalizedPassword) {
        setCurrentPassword('')
      }
      if (result && Object.prototype.hasOwnProperty.call(result, 'sharePasswordRotatedAt')) {
        setRotatedAt(result.sharePasswordRotatedAt || null)
      }
      if (result?.viewFrames) setFramesInfo(result.viewFrames)
      initialSettingsRef.current = {
        expiresAt: savedExpiresAt,
        downloadsDisabled: persistedDownloadsDisabled,
        strictMode: persistedStrictMode,
        aiProtection: persistedAiProtection,
        passwordOneTime: persistedPasswordOneTime,
      }
      setSettingsMessage('Настройки ссылки сохранены')
    } catch (err) {
      if (aliveRef.current && sessionRef.current === session) {
        setSettingsError(describeRequestError(err, 'Не удалось сохранить настройки'))
      }
    } finally {
      if (sessionRef.current === session) {
        savingRef.current = false
        if (aliveRef.current) setSavingSettings(false)
      }
    }
  }

  const copyPassword = async () => {
    if (!currentPassword) return
    const ok = await copyTextToClipboard(currentPassword)
    if (!ok || !aliveRef.current) return
    setCopiedPassword(true)
    if (passwordCopyTimerRef.current) clearTimeout(passwordCopyTimerRef.current)
    passwordCopyTimerRef.current = setTimeout(() => {
      passwordCopyTimerRef.current = null
      if (aliveRef.current) setCopiedPassword(false)
    }, 2200)
  }

  const rotatePassword = async () => {
    if (!modelId || readOnly || passwordBusyRef.current || savingRef.current) return
    const session = sessionRef.current
    passwordBusyRef.current = true
    setPasswordBusy(true)
    setSettingsError('')
    setSettingsMessage('')
    try {
      const result = await api.updateShare(modelId, { generatePassword: true })
      onShareSettings?.(result)
      if (!aliveRef.current || sessionRef.current !== session) return
      setPassword('')
      setShowPassword(false)
      setRemovePassword(false)
      if (result && Object.prototype.hasOwnProperty.call(result, 'sharePassword')) {
        setCurrentPassword(result.sharePassword || '')
      }
      if (result && Object.prototype.hasOwnProperty.call(result, 'sharePasswordRotatedAt')) {
        setRotatedAt(result.sharePasswordRotatedAt || null)
      }
      if (typeof result?.sharePasswordOneTime === 'boolean') {
        setPasswordOneTime(result.sharePasswordOneTime)
      }
      setSettingsMessage('Новый пароль создан и отправлен в Telegram, если он подключён')
    } catch (err) {
      if (aliveRef.current && sessionRef.current === session) {
        setSettingsError(describeRequestError(err, 'Не удалось создать новый пароль'))
      }
    } finally {
      passwordBusyRef.current = false
      if (aliveRef.current && sessionRef.current === session) setPasswordBusy(false)
    }
  }

  const handleRevoke = async () => {
    if (revokingRef.current || !onRevoke) return
    if (!revokeArmed) {
      setRevokeError('')
      setRevokeArmed(true)
      clearRevokeTimer()
      revokeTimerRef.current = setTimeout(() => {
        revokeTimerRef.current = null
        if (aliveRef.current) setRevokeArmed(false)
      }, 5000)
      return
    }
    clearRevokeTimer()
    const session = sessionRef.current
    revokingRef.current = true
    setRevoking(true)
    setRevokeArmed(false)
    setRevokeError('')
    try {
      await onRevoke()
    } catch (err) {
      if (aliveRef.current && sessionRef.current === session) {
        setRevokeError(describeRequestError(err, 'Не удалось отозвать ссылку'))
      }
    } finally {
      if (sessionRef.current === session) {
        revokingRef.current = false
        if (aliveRef.current) setRevoking(false)
      }
    }
  }

  const initialSettings = initialSettingsRef.current
  const dirty = Boolean(password)
    || removePassword
    || expiresAt !== initialSettings.expiresAt
    || downloadsDisabled !== initialSettings.downloadsDisabled
    || strictMode !== initialSettings.strictMode
    || aiProtection !== initialSettings.aiProtection
    || passwordOneTime !== initialSettings.passwordOneTime

  const requestClose = () => {
    if (typeof onClose !== 'function') return
    if (dirty) {
      setCloseConfirmOpen(true)
      return
    }
    onClose()
  }

  const discardAndClose = () => {
    setCloseConfirmOpen(false)
    if (typeof onClose === 'function') onClose()
  }

  const shareText = encodeURIComponent(modelName ? `Модель «${modelName}» в JewelCast` : 'Модель в JewelCast')
  const encodedLink = encodeURIComponent(link)
  const shareDisabled = !link
  const passwordLabel = shareHasPassword
    ? (removePassword
      ? (password ? '(новый пароль)' : '(будет снят)')
      : (sharePasswordOneTime ? '(установлен, одноразовый)' : '(установлен)'))
    : '(необязательно)'
  const qrFileName = `jewelcast-${String(token || 'qr').replace(/[^a-zA-Z0-9_-]+/g, '').slice(0, 40) || 'qr'}.png`
  const viewsValue = Number(counts?.views)
  const hasViews = Boolean(counts) && Number.isFinite(viewsValue)
  const lastOpenedAt = lastClientAt && Number.isFinite(new Date(lastClientAt).getTime()) ? lastClientAt : null
  const lastOpenedLabel = lastOpenedAt
    ? `последнее открытие ${formatDate(lastOpenedAt)}`
    : lastClientAt === true
      ? 'ссылку открывали'
      : 'ссылку ещё не открывали'
  const extraCounts = []
  if (counts && typeof counts === 'object') {
    if (Number.isFinite(Number(counts.downloads))) extraCounts.push(`Скачиваний ${formatNumber(counts.downloads)}`)
    if (Number.isFinite(Number(counts.comments))) extraCounts.push(`Правок ${formatNumber(counts.comments)}`)
    if (Number.isFinite(Number(counts.visitors))) extraCounts.push(`Гостей ${formatNumber(counts.visitors)}`)
  }

  return (
    <>
      <Modal
        open={open}
        onClose={typeof onClose === 'function' ? requestClose : undefined}
        title="Ссылка для клиента"
        subtitle={modelName ? `Модель «${modelName}»` : undefined}
        footer={
          <div className="flex flex-col sm:flex-row gap-2">
            <button
              type="button"
              onClick={copy}
              disabled={!link}
              className="w-full sm:flex-1 sm:w-auto h-11 rounded-lg bg-silver text-bg text-sm font-semibold hover:opacity-90 transition disabled:opacity-40 disabled:cursor-not-allowed inline-flex items-center justify-center gap-2 shrink-0"
            >
              {copied ? <CheckIcon className="w-4 h-4" /> : <CopyIcon className="w-4 h-4" />}
              {copied ? 'Скопировано' : 'Скопировать ссылку'}
            </button>
            <button
              type="button"
              onClick={requestClose}
              className="h-11 px-4 rounded-lg border border-border text-silver text-sm hover:border-silver/50 transition"
            >
              Готово
            </button>
          </div>
        }
      >
      <div className="space-y-4">
        <div className="bg-bg border border-border rounded-lg p-1.5 pl-3 flex items-center gap-2">
          <input
            readOnly
            value={link}
            aria-label="Ссылка для клиента"
            onFocus={(event) => event.target.select()}
            className="flex-1 min-w-0 h-11 bg-transparent text-base desktop:text-sm text-silver outline-none truncate"
          />
          <button
            type="button"
            onClick={copy}
            disabled={!link}
            className="w-11 h-11 rounded-lg text-muted hover:text-white hover:bg-panelLight transition-colors flex items-center justify-center shrink-0 disabled:opacity-40 disabled:cursor-not-allowed"
            title="Скопировать"
            aria-label="Скопировать ссылку"
          >
            {copied ? <CheckIcon className="w-4 h-4" /> : <CopyIcon className="w-4 h-4" />}
          </button>
        </div>
        {copyError && <div role="alert" className="text-[11px] text-danger">{copyError}</div>}

        <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
          <Badge tone={statusMeta.tone}>{statusMeta.badge}</Badge>
          <span className="inline-flex items-center gap-1.5 text-[11px] text-muted">
            <span className={`w-1.5 h-1.5 rounded-full ${statusMeta.dot}`} />
            {statusMeta.label}
          </span>
        </div>

        {(hasViews || counts || lastClientAt) && (
          <div className="rounded-xl border border-border bg-bg/40 px-3 py-2.5 space-y-1 text-[11px] text-muted">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              {hasViews && (
                <>
                  <span className="text-silver">Просмотров {formatNumber(viewsValue)}</span>
                  <span aria-hidden="true">·</span>
                </>
              )}
              <span>{lastOpenedLabel}</span>
            </div>
            {extraCounts.length > 0 && (
              <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[10px]">
                {extraCounts.map((text) => <span key={text}>{text}</span>)}
              </div>
            )}
          </div>
        )}

        <div className="flex flex-col sm:flex-row sm:items-center gap-4">
          <div className="shrink-0 space-y-2">
            <div className="w-28 h-28 rounded-xl bg-white p-1.5 flex items-center justify-center">
              {qr ? (
                <img src={qr} alt="QR-код ссылки" className="w-full h-full object-contain" />
              ) : (
                <span className="text-[10px] text-black/50">QR-код</span>
              )}
            </div>
            {qr && (
              <a
                href={qr}
                download={qrFileName}
                className="w-28 h-11 desktop:h-8 rounded-lg border border-border text-xs desktop:text-[11px] text-silver hover:border-silver/50 transition inline-flex items-center justify-center gap-1.5"
              >
                <DownloadIcon className="w-3.5 h-3.5" /> Скачать QR
              </a>
            )}
          </div>
          <div className="min-w-0 flex-1 space-y-2">
            <div className="text-xs font-medium text-text">Поделиться ссылкой</div>
            <div className="flex flex-wrap gap-2">
              <a
                href={link ? `https://t.me/share/url?url=${encodedLink}&text=${shareText}` : undefined}
                target="_blank"
                rel="noreferrer"
                aria-disabled={shareDisabled || undefined}
                tabIndex={shareDisabled ? -1 : undefined}
                onClick={(event) => {
                  event.stopPropagation()
                  if (shareDisabled) event.preventDefault()
                }}
                className={`h-11 desktop:h-8 px-3.5 desktop:px-3 rounded-lg border border-border text-xs desktop:text-[11px] text-silver hover:border-silver/50 transition inline-flex items-center gap-1.5 ${
                  shareDisabled ? 'pointer-events-none opacity-40' : ''
                }`}
              >
                <LinkIcon className="w-3.5 h-3.5" /> Telegram
              </a>
              <a
                href={link ? `https://wa.me/?text=${encodeURIComponent(`${modelName ? `Модель «${modelName}»: ` : ''}${link}`)}` : undefined}
                target="_blank"
                rel="noreferrer"
                aria-disabled={shareDisabled || undefined}
                tabIndex={shareDisabled ? -1 : undefined}
                onClick={(event) => {
                  event.stopPropagation()
                  if (shareDisabled) event.preventDefault()
                }}
                className={`h-11 desktop:h-8 px-3.5 desktop:px-3 rounded-lg border border-border text-xs desktop:text-[11px] text-silver hover:border-silver/50 transition inline-flex items-center gap-1.5 ${
                  shareDisabled ? 'pointer-events-none opacity-40' : ''
                }`}
              >
                <LinkIcon className="w-3.5 h-3.5" /> WhatsApp
              </a>
              {canNativeShare && (
                <button
                  type="button"
                  onClick={nativeShare}
                  disabled={!link}
                  className="h-11 desktop:h-8 px-3.5 desktop:px-3 rounded-lg border border-border text-xs desktop:text-[11px] text-silver hover:border-silver/50 transition disabled:opacity-40 inline-flex items-center gap-1.5"
                >
                  <LinkIcon className="w-3.5 h-3.5" /> Поделиться…
                </button>
              )}
              <button
                type="button"
                onClick={copyClientText}
                disabled={!link}
                className="h-11 desktop:h-8 px-3.5 desktop:px-3 rounded-lg border border-border text-xs desktop:text-[11px] text-silver hover:border-silver/50 transition disabled:opacity-40 inline-flex items-center gap-1.5"
              >
                {copiedText ? <CheckIcon className="w-3.5 h-3.5" /> : <CopyIcon className="w-3.5 h-3.5" />}
                {copiedText ? 'Текст скопирован' : 'Скопировать текст для клиента'}
              </button>
              {previewLink && status === 'active' && (
                <a
                  href={previewLink}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={(event) => event.stopPropagation()}
                  className="h-11 desktop:h-8 px-3.5 desktop:px-3 rounded-lg border border-sky-400/40 text-xs desktop:text-[11px] text-sky-200 hover:bg-sky-400/10 transition inline-flex items-center gap-1.5"
                >
                  <EyeIcon className="w-3.5 h-3.5" /> Открыть как клиент
                </a>
              )}
            </div>
            {copyTextError && <div role="alert" className="text-[11px] text-danger">{copyTextError}</div>}
            <div className="text-[10px] text-muted leading-relaxed">
              Наведите камеру телефона или отправьте ссылку в мессенджер. «Открыть как клиент» покажет модель
              глазами клиента без отправки ссылки.
            </div>
          </div>
        </div>

        {modelId && !readOnly && (
          <div className="border-t border-border pt-4 space-y-3">
            <button
              type="button"
              aria-expanded={settingsOpen}
              onClick={() => setSettingsOpen((value) => !value)}
              className="flex min-h-11 w-full items-center justify-between gap-3 rounded-xl border border-border bg-bg/40 px-3 text-left transition-colors hover:border-silver/40"
            >
              <span className="text-xs font-medium text-silver">
                Настройки ссылки
                <span className="font-normal text-muted"> · срок, пароль, скачивание и защищённый режим</span>
              </span>
              <ChevronDownIcon className={`h-4 w-4 shrink-0 text-muted transition-transform ${settingsOpen ? 'rotate-180' : ''}`} />
            </button>
            {settingsOpen && (
              <div className="space-y-3">
            {shareHasPassword && !removePassword && (
              <div className="rounded-xl border border-border bg-bg/40 p-3 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-silver">
                    <ShieldIcon className="w-3.5 h-3.5" /> Текущий пароль ссылки
                  </span>
                  {sharePasswordOneTime && <Badge tone="gold">одноразовый</Badge>}
                </div>
                {currentPassword ? (
                  <div className="flex items-center gap-2">
                    <code className="min-w-0 flex-1 rounded-lg border border-border bg-bg px-2.5 py-2 text-sm text-silver break-all select-all">
                      {currentPassword}
                    </code>
                    <button
                      type="button"
                      onClick={copyPassword}
                      className="w-11 h-11 rounded-lg border border-border text-silver hover:border-silver/50 transition inline-flex items-center justify-center shrink-0"
                      title="Скопировать пароль"
                      aria-label="Скопировать пароль"
                    >
                      {copiedPassword ? <CheckIcon className="w-4 h-4" /> : <CopyIcon className="w-4 h-4" />}
                    </button>
                  </div>
                ) : (
                  <div className="text-[11px] text-muted leading-relaxed">
                    Пароль установлен, но не сохранён в открытом виде. Нажмите «Новый пароль», чтобы создать и увидеть его.
                  </div>
                )}
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => { void rotatePassword() }}
                    disabled={passwordBusy || savingSettings || framesBusy}
                    className="min-h-11 px-3 rounded-lg border border-border text-xs text-silver hover:border-silver/50 transition disabled:opacity-40 inline-flex items-center gap-1.5"
                  >
                    {passwordBusy ? <Spinner className="w-3.5 h-3.5" /> : <ShieldIcon className="w-3.5 h-3.5" />}
                    {passwordBusy ? 'Создаём…' : 'Новый пароль'}
                  </button>
                  {rotatedAt && <span className="text-[10px] text-muted">Изменён {formatDate(rotatedAt)}</span>}
                  {copiedPassword && <span className="text-[10px] text-emerald-300">Скопировано</span>}
                </div>
                <div className="text-[10px] text-muted leading-relaxed">
                  {sharePasswordOneTime
                    ? 'Одноразовый режим: после входа клиента по паролю старый перестанет действовать, новый автоматически создастся и придёт в Telegram (и появится здесь).'
                    : 'Новый пароль также отправляется в Telegram, если он подключён. Включите «Одноразовый пароль», чтобы он менялся после каждого входа.'}
                </div>
              </div>
            )}
            <div className="grid sm:grid-cols-2 gap-3">
              <div>
                <label className="block">
                  <span className="block text-[11px] text-muted mb-1">Действует до</span>
                  <input
                    type="datetime-local"
                    value={expiresAt}
                    min={minExpiresAt}
                    onChange={(event) => {
                      setExpiresAt(event.target.value)
                      setSettingsMessage('')
                      setSettingsError('')
                    }}
                    className="w-full h-11 desktop:h-9 bg-bg border border-border rounded-lg px-2.5 text-base desktop:text-xs text-silver outline-none focus:border-silver/60"
                  />
                </label>
                <div className="mt-2 flex flex-wrap gap-1.5" role="group" aria-label="Быстрый срок действия ссылки">
                  {EXPIRY_PRESETS.map((preset) => (
                    <button
                      key={preset.label}
                      type="button"
                      onClick={() => applyExpiryPreset(preset.days)}
                      disabled={savingSettings}
                      className="h-11 desktop:h-8 px-3 rounded-lg border border-border text-xs desktop:text-[11px] text-silver hover:border-silver/50 hover:bg-panelLight transition disabled:opacity-40"
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
                <span className="block text-[10px] text-muted mt-1">Местное время. Пустое поле — бессрочно.</span>
              </div>
              <div>
                <label className="block">
                  <span className="block text-[11px] text-muted mb-1">
                    Пароль {passwordLabel}
                  </span>
                  <input
                    type={showPassword ? 'text' : 'password'}
                    value={password}
                    disabled={hasPassword}
                    minLength={8}
                    maxLength={100}
                    autoComplete="new-password"
                    onChange={(event) => {
                      setPassword(event.target.value)
                      setSettingsMessage('')
                      setSettingsError('')
                    }}
                    placeholder={hasPassword ? '••••••' : (removePassword ? 'Оставьте пустым, чтобы снять' : '8+ символов, буквы и цифры/символы')}
                    className="w-full h-11 desktop:h-9 bg-bg border border-border rounded-lg px-2.5 text-base desktop:text-xs text-silver placeholder:text-muted/50 outline-none focus:border-silver/60 disabled:opacity-50"
                  />
                </label>
                {!hasPassword && (
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      onClick={() => setShowPassword((value) => !value)}
                      className="min-h-11 desktop:min-h-8 px-3 rounded-lg border border-border text-xs desktop:text-[11px] text-silver hover:border-silver/50 transition disabled:opacity-40"
                      aria-pressed={showPassword}
                    >
                      {showPassword ? 'Скрыть пароль' : 'Показать пароль'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setPassword(generateLinkPassword())
                        setShowPassword(true)
                        setSettingsMessage('')
                        setSettingsError('')
                      }}
                      disabled={savingSettings}
                      className="min-h-11 desktop:min-h-8 px-3 rounded-lg border border-border text-xs desktop:text-[11px] text-silver hover:border-silver/50 transition disabled:opacity-40"
                    >
                      Сгенерировать пароль
                    </button>
                  </div>
                )}
                {!hasPassword && !removePassword && (
                  <span className="block text-[10px] text-muted mt-1 leading-relaxed">
                    Минимум 8 символов и хотя бы две группы (буквы, цифры, символы) или 12+ символов; простые пароли вроде 12345678 не подойдут. Клиент вводит пароль один раз — далее используется защищённая HttpOnly-cookie, сам сайт не хранит пароль в localStorage/sessionStorage. Пароль виден в настройках ссылки и приходит в Telegram при изменении.
                  </span>
                )}
              </div>
            </div>
            <label className="flex items-start gap-3 rounded-xl border border-amber-400/25 bg-amber-400/5 px-3 py-2.5 min-h-11 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={Boolean(passwordOneTime)}
                disabled={removePassword && !password.trim()}
                onChange={(event) => {
                  setPasswordOneTime(event.target.checked)
                  setSettingsMessage('')
                  setSettingsError('')
                }}
                className="w-6 h-6 mt-0.5 accent-silver shrink-0"
              />
              <span className="min-w-0">
                <span className="block text-xs font-medium text-silver">Одноразовый пароль — менять после каждого входа</span>
                <span className="block text-[10px] text-muted mt-0.5 leading-relaxed">
                  После успешного входа клиента по паролю старый пароль перестаёт действовать, а новый автоматически создаётся и приходит в Telegram (и появляется в настройках ссылки). Если пароля ещё нет, он будет создан при сохранении. Клиент, который уже вошёл, продолжает работу по защищённой cookie.
                </span>
              </span>
            </label>
            <label className="flex items-start gap-3 rounded-xl border border-border bg-bg/40 px-3 py-2.5 min-h-11 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={downloadsDisabled}
                onChange={(event) => {
                  setDownloadsDisabled(event.target.checked)
                  setSettingsMessage('')
                  setSettingsError('')
                }}
                className="w-6 h-6 mt-0.5 accent-silver shrink-0"
              />
              <span className="min-w-0">
                <span className="block text-xs font-medium text-silver">Запретить скачивание по ссылке</span>
                <span className="block text-[10px] text-muted mt-0.5 leading-relaxed">
                  В обычном 3D-режиме клиент сможет смотреть модель и оставлять правки, но кнопки скачивания STL и техкарты будут скрыты.
                  В защищённом режиме 3D-геометрия не передаётся вовсе. Новая ссылка по умолчанию разрешает скачивание — запретите его здесь, если не хотите передавать исходную геометрию.
                </span>
              </span>
            </label>
            {!downloadsDisabled && !strictMode && (
              <div role="note" className="rounded-xl border border-amber-400/35 bg-amber-400/10 px-3 py-2.5 text-[11px] leading-relaxed text-amber-100">
                <b>Внимание:</b> скачивание разрешено — клиент сможет скачать исходный STL и техкарту. Исходная 3D-геометрия станет доступна для копирования.
              </div>
            )}
            <label className="flex items-start gap-3 rounded-xl border border-amber-400/30 bg-amber-400/5 px-3 py-2.5 min-h-11 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={strictMode}
                onChange={(event) => {
                  setStrictMode(event.target.checked)
                  setSettingsMessage('')
                  setSettingsError('')
                  setFramesError('')
                }}
                className="w-6 h-6 mt-0.5 accent-silver shrink-0"
              />
              <span className="min-w-0">
                <span className="block text-xs font-medium text-silver">Защищённый режим — 2D-проекции и свободный обзор, без 3D-геометрии</span>
                <span className="block text-[10px] text-muted mt-0.5 leading-relaxed">
                  Клиент увидит три проекции по {TURNTABLE_FRAMES} кадров: «Оборот» (вокруг вертикали), «Наклон» (вверх-вниз)
                  и «Поворот» (в плоскости экрана), а также режим «Свободный» — поворот и наклон одновременно одним движением.
                  Защита от ИИ (зерно, водяные знаки, сетка и шум) включается тумблером ниже. STL, камни и 3D-геометрия не передаются,
                  правки точками недоступны. Если клиенту понадобятся правки, он нажмёт «Запросить 3D-правки» — вы получите
                  запрос и снимете эту галочку, чтобы вернуть интерактивный 3D и правки по этой же ссылке.
                </span>
              </span>
            </label>
            {strictMode && (
              <label className="flex items-start gap-3 rounded-xl border border-border bg-bg/40 px-3 py-2.5 min-h-11 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={aiProtection}
                  disabled={savingSettings || framesBusy}
                  onChange={(event) => {
                    setAiProtection(event.target.checked)
                    setSettingsMessage('')
                    setSettingsError('')
                    setFramesError('')
                  }}
                  className="w-6 h-6 mt-0.5 accent-silver shrink-0"
                />
                <span className="min-w-0">
                  <span className="block text-xs font-medium text-silver">Защита от ИИ — зерно на 2D-кадрах</span>
                  <span className="block text-[10px] text-muted mt-0.5 leading-relaxed">
                    {aiProtection
                      ? 'Включена: в кадры запекаются зерно, водяные знаки, сетка и шум, а просмотрщик добавляет зерно на сессию.'
                      : 'Выключена: кадры генерируются чистыми, без зерна и шума (при сохранении кадры перегенерируются).'}
                  </span>
                </span>
              </label>
            )}
            <div className="rounded-xl border border-border bg-bg/40 p-3 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-[11px] text-silver">
                  {framesInfo?.count
                    ? `2D-проекции готовы: ${framesInfo.count} кадров${framesInfo.orbit ? ' · свободный обзор' : ''}${framesInfo.axes?.length > 1 ? ' · 3 проекции' : ''} · ${framesInfo.aiProtection === false ? 'без зерна' : 'защита от ИИ'}${framesInfo.updatedAt ? ` · ${formatDate(framesInfo.updatedAt)}` : ''}`
                    : '2D-проекции ещё не сгенерированы'}
                </div>
                <button
                  type="button"
                  onClick={() => { void generateViewFrames() }}
                  disabled={framesBusy || savingSettings}
                  className="min-h-11 desktop:min-h-8 px-3 rounded-lg border border-border text-xs desktop:text-[11px] text-silver hover:border-silver/50 transition disabled:opacity-40 inline-flex items-center gap-1.5"
                >
                  {framesBusy ? 'Готовим 2D-проекции…' : (framesInfo?.count ? 'Пересоздать 2D-проекции' : 'Сгенерировать 2D-проекции')}
                </button>
              </div>
              <div className="text-[10px] text-muted leading-relaxed">
                Кадры трёх проекций рендерятся из модели в вашем браузере и хранятся как 2D-изображения
                ({aiProtection ? 'с зерном, водяными знаками, сеткой и шумом' : 'чистые, без зерна и шума'}).
                Для существующих моделей без проекций нажмите «Сгенерировать 2D-проекции» перед сохранением защищённого режима.
              </div>
              {strictMode && framesInfo?.count && framesInfo.aiProtection !== aiProtection && (
                <div role="status" className="rounded-lg border border-amber-400/35 bg-amber-400/10 px-3 py-2 text-[11px] text-amber-100 leading-relaxed">
                  Сохранённые кадры сделаны с другой настройкой защиты от ИИ — при сохранении они будут перегенерированы под текущий тумблер.
                </div>
              )}
              {strictModeRequestedAt && strictMode && (
                <div role="status" className="rounded-lg border border-amber-400/35 bg-amber-400/10 px-3 py-2 text-[11px] text-amber-100 leading-relaxed">
                  Клиент запросил 3D-правки{formatDate(strictModeRequestedAt) ? ` · ${formatDate(strictModeRequestedAt)}` : ''}.
                  Снимите галочку «Защищённый режим» и сохраните настройки — ссылка вернётся в интерактивный 3D-режим с правками.
                </div>
              )}
              {framesError && <div role="alert" className="text-[11px] text-danger leading-relaxed">{framesError}</div>}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={saveSettings}
                disabled={savingSettings || framesBusy || !dirty}
                className="h-11 desktop:h-9 px-3.5 desktop:px-3 rounded-lg border border-border text-xs desktop:text-[11px] text-silver hover:border-silver/50 transition disabled:opacity-40"
              >
                {savingSettings ? 'Сохраняем…' : 'Сохранить настройки'}
              </button>
              {hasPassword && (
                <button
                  type="button"
                  onClick={() => {
                    setRemovePassword(true)
                    setPassword('')
                    setPasswordOneTime(false)
                    setSettingsMessage('')
                    setSettingsError('')
                  }}
                  className="h-11 desktop:h-9 px-3.5 desktop:px-3 rounded-lg border border-border text-xs desktop:text-[11px] text-muted hover:text-danger hover:border-danger/40 transition"
                >
                  Снять пароль
                </button>
              )}
              {removePassword && (
                <button
                  type="button"
                  onClick={() => {
                    setRemovePassword(false)
                    setPassword('')
                    setPasswordOneTime(Boolean(sharePasswordOneTime))
                    setSettingsMessage('')
                    setSettingsError('')
                  }}
                  className="h-11 desktop:h-9 px-3.5 desktop:px-3 rounded-lg border border-border text-xs desktop:text-[11px] text-silver transition"
                >
                  Вернуть пароль
                </button>
              )}
            </div>
            {settingsError && <div className="text-[11px] text-danger" role="alert">{settingsError}</div>}
            {settingsMessage && <div role="status" className="text-[11px] text-emerald-300">{settingsMessage}</div>}
            <div className="text-[11px] text-muted leading-relaxed">
              {removePassword
                ? 'Нажмите «Сохранить настройки», чтобы снять пароль. Если ввести новый пароль (минимум 8 символов), он заменит действующий.'
                : 'Если оставить поле пароля пустым, действующий пароль не изменится. Новый пароль — минимум 8 символов, максимум 100. «Новый пароль» выше сразу создаёт и сохраняет случайный пароль. Срок жизни можно снять, очистив дату или выбрав «Бессрочно».'}
            </div>
              </div>
            )}
            {downloadsDisabled && !settingsOpen && (
              <div className="text-[11px] text-amber-200/80 leading-relaxed">
                Скачивание по ссылке запрещено — клиент увидит модель только для просмотра и правок.
              </div>
            )}
            {!downloadsDisabled && !strictMode && !settingsOpen && (
              <div className="text-[11px] text-amber-200/80 leading-relaxed">
                Внимание: скачивание разрешено — клиент сможет скачать исходный STL и техкарту.
              </div>
            )}
          </div>
        )}

        <div className="text-xs text-muted leading-relaxed space-y-1.5">
          <p>
            {downloadsDisabled
              ? 'Клиенту не нужна регистрация: он откроет модель в металле, сможет её покрутить и замерить, но скачивание STL и техкарты по ссылке сейчас запрещено.'
              : 'Клиенту не нужна регистрация: он откроет модель в металле, сможет её покрутить, замерить, скачать STL и техкарту.'}
          </p>
          <p>В аналитике будет видно, сколько гостей открывало ссылку, когда и с каких устройств/источников (гости подписываются как „Гость 1“, „Гость 2“…).</p>
          {readOnly ? (
            <p className="text-amber-200/80">Демо-режим: ссылку можно копировать и отправлять, менять настройки и отзывать её нельзя.</p>
          ) : (
            <p className="text-danger/80">Ссылку можно отозвать — она сразу перестанет работать для всех.</p>
          )}
        </div>

        <div className="flex items-center justify-between text-[11px] text-muted border-t border-border pt-3">
          <span>Открывать без входа</span>
          <span className="inline-flex items-center gap-1.5">
            <span className={`w-1.5 h-1.5 rounded-full ${status === 'active' ? 'bg-emerald-400' : 'bg-amber-400'}`} />
            {user ? `Дизайнер: ${user.name}` : 'Публичная ссылка'}
          </span>
        </div>

        {onRevoke && !readOnly && (
          <div className="space-y-2">
            <button
              type="button"
              onClick={handleRevoke}
              disabled={revoking}
              className={`min-h-11 desktop:min-h-6 px-2 desktop:px-0 -mx-2 desktop:mx-0 rounded-lg text-xs desktop:text-[11px] transition-colors underline underline-offset-2 disabled:opacity-50 ${
                revokeArmed ? 'text-danger' : 'text-muted hover:text-danger'
              }`}
            >
              {revoking
                ? 'Отзываем ссылку…'
                : revokeArmed
                  ? 'Нажмите ещё раз, чтобы отозвать ссылку'
                  : 'Отозвать ссылку — она сразу перестанет работать'}
            </button>
            {revokeError && <div role="alert" className="text-[11px] text-danger">{revokeError}</div>}
          </div>
        )}
      </div>
      </Modal>
      <ConfirmDialog
        open={closeConfirmOpen}
        title="Несохранённые настройки"
        message="Есть несохранённые настройки ссылки. Закрыть без сохранения?"
        confirmLabel="Закрыть без сохранения"
        cancelLabel="Остаться"
        onConfirm={discardAndClose}
        onClose={() => setCloseConfirmOpen(false)}
      />
    </>
  )
}
