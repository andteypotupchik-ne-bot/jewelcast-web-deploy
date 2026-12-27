import { useEffect, useId, useRef, useState } from 'react'
import { Navigate, useNavigate } from 'react-router-dom'
import { useAuth } from '../AuthContext'
import { api } from '../api'
import Logo from '../components/ui/Logo'
import { Spinner } from '../components/ui/Bits'
import CaptchaField, { useCaptcha } from '../components/ui/CaptchaField'
import TurnstileField, { useTurnstile } from '../components/ui/TurnstileField'
import { EyeIcon, EyeOffIcon } from '../components/ui/icons'

const bullets = [
  'Хранение всех проектов в одном месте',
  'Пароль и 2FA: код на email или приложение-аутентификатор',
  'Ссылка клиенту без регистрации: 3D-просмотр и правки',
  'Параметры модели, вес по металлу и техкарта',
  'Пароль и срок действия ссылки; скачивание STL и техкарты разрешено по умолчанию и отключается в настройках',
  'Портфолио дизайнера: авторские рендеры и фото работ с водяным знаком JewelCast, а не 3D-модели',
]

const SEO_FEATURES = [
  {
    title: '3D-просмотр украшения в металле',
    text: 'Модель кольца, серег, подвески или браслета открывается в браузере в выбранном металле: её можно вращать, приближать, включать сечение и измерять размеры.',
  },
  {
    title: 'Правки клиента без регистрации',
    text: 'Клиент открывает ссылку на телефоне или компьютере и оставляет правки точками, текстом или рисунком. Дизайнер видит их в кабинете и получает уведомление в Telegram.',
  },
  {
    title: 'Защищённый 2D-режим',
    text: 'Для чувствительных моделей включается защищённый просмотр: три 2D-проекции, свободный обзор и защита от ИИ с переключаемым зерном — без передачи STL и 3D-геометрии.',
  },
  {
    title: 'Вес, усадка и техкарта',
    text: 'Сервис считает объём, вес по плотности выбранного металла и габариты, учитывает усадку при экспорте STL и формирует технологическую карту для производства.',
  },
  {
    title: 'Ссылка для заказчика',
    text: 'Каноническая ссылка /v/…, QR-код и отправка в Telegram или WhatsApp. Можно задать пароль, одноразовый пароль, срок действия и запрет скачивания.',
  },
  {
    title: 'Публичное портфолио',
    text: 'Отдельная страница дизайнера с обложкой, описанием, ссылками и галереей работ. Из 2D-кадров модели можно выбрать до 10 фото для портфолио в пару кликов.',
  },
]

const SEO_STEPS = [
  {
    title: 'Загрузите STL-модель',
    text: 'Добавьте сборку и детали в STL до 150 МБ. JewelCast проверит геометрию, посчитает объём, вес, габариты и подготовит превью.',
  },
  {
    title: 'Отправьте ссылку клиенту',
    text: 'Настройте безопасность ссылки: обычный 3D-просмотр, запрет скачивания или защищённый 2D-режим с паролем и сроком действия.',
  },
  {
    title: 'Получите правки и согласуйте',
    text: 'Клиент оставляет замечания прямо на модели, а вы отвечаете, вносите изменения и выгружаете обновлённый STL с учётом усадки.',
  },
]

const SEO_FAQ = [
  {
    question: 'Что такое JewelCast?',
    answer: 'JewelCast — онлайн-сервис для ювелирных дизайнеров: загрузка 3D-моделей в STL, просмотр украшения в металле, ссылка для клиента и согласование правок.',
  },
  {
    question: 'Нужна ли регистрация клиенту?',
    answer: 'Нет. Клиент открывает ссылку в браузере на компьютере или телефоне, может вращать 3D-модель и оставлять правки без создания аккаунта.',
  },
  {
    question: 'Можно ли запретить скачивание STL?',
    answer: 'Да. По умолчанию скачивание STL и техкарты разрешено; дизайнер может запретить его в настройках ссылки. В защищённом 2D-режиме 3D-геометрия, STL и камни не передаются.',
  },
  {
    question: 'Как защитить модель от копирования?',
    answer: 'Включите защищённый 2D-режим: клиент увидит только защищённые кадры трёх проекций и свободный обзор, а не 3D-геометрию. Тумблер «Защита от ИИ» добавляет или убирает зерно и шум на кадрах.',
  },
  {
    question: 'Какие форматы поддерживаются?',
    answer: 'Для загрузки — STL (бинарный и ASCII), до 150 МБ на файл. Для портфолио — JPEG, PNG и WebP. Ссылку можно открыть в любом современном браузере.',
  },
  {
    question: 'Есть ли портфолио у дизайнера?',
    answer: 'Да, у дизайнера есть публичная страница портфолио с работами, обложкой и ссылками; её можно отправить заказчику.',
  },
]

const RESEND_COOLDOWN_SEC = 60
const DEFAULT_CODE_TTL_SEC = 600

function sanitizeReason(value) {
  if (typeof value !== 'string') return ''
  let clean = ''
  for (const char of value) {
    const code = char.charCodeAt(0)
    clean += code < 32 || code === 127 ? ' ' : char
  }
  return clean.replace(/\s+/g, ' ').trim().slice(0, 300)
}

function friendlyError(error, fallback) {
  const message = typeof error?.message === 'string' ? error.message.trim() : ''
  if (!error?.status && (error?.name === 'TypeError' || /failed to fetch|networkerror|network request failed|load failed/i.test(message))) {
    return 'Нет связи с сервером. Проверьте подключение и попробуйте ещё раз.'
  }
  const reason = sanitizeReason(error?.data?.reason)
  if (error?.data?.error === 'account_blocked') {
    if (reason) return `Аккаунт заблокирован. Причина: ${reason}`
    return message || 'Аккаунт заблокирован. Обратитесь в поддержку.'
  }
  if (reason && !message) return `${fallback || 'Не получилось.'} Причина: ${reason}`
  return message || fallback
}

function blockedInfo(err) {
  const reason = sanitizeReason(err?.data?.reason)
  const rawMessage = typeof err?.message === 'string' ? err.message.trim() : ''
  return {
    reason,
    message: rawMessage && !reason ? rawMessage : (rawMessage || 'Аккаунт заблокирован. Войдите позже или обратитесь в поддержку.'),
  }
}

function fieldForError(code) {
  if (code === 'bad_name') return 'name'
  if (code === 'bad_email' || code === 'email_taken') return 'email'
  if (code === 'bad_password' || code === 'bad_credentials') return 'password'
  if (code === 'bad_captcha' || code === 'captcha_unavailable') return 'captcha'
  return 'form'
}

function formatCountdown(totalSeconds) {
  const safe = Math.max(0, Math.ceil(Number(totalSeconds) || 0))
  const minutes = Math.floor(safe / 60)
  const seconds = safe % 60
  return `${minutes}:${String(seconds).padStart(2, '0')}`
}

function expiryFromResult(result, now) {
  const seconds = Number(result?.expiresIn)
  const ttl = Number.isFinite(seconds) && seconds > 0 ? seconds : DEFAULT_CODE_TTL_SEC
  return now + ttl * 1000
}

function retryAfterSeconds(err, fallback = RESEND_COOLDOWN_SEC) {
  const raw = err?.data?.retryAfter ?? err?.data?.retryAfterSec ?? err?.data?.retryAfterSeconds ?? err?.retryAfter
  const value = Number(raw)
  if (Number.isFinite(value) && value > 0) return Math.min(3600, Math.ceil(value))
  return fallback
}

export default function Landing() {
  const { user, loading, login, verifyTwoFactor, register, verifyRegistration } = useAuth()
  const navigate = useNavigate()
  const [savedAuthMode] = useState(() => {
    try {
      const saved = sessionStorage.getItem('jc_auth_mode')
      if (saved === 'login' || saved === 'register' || saved === 'forgot') return saved
    } catch {
      // ignore
    }
    return ''
  })
  const [mode, setMode] = useState(savedAuthMode || 'login')
  const [authOpen, setAuthOpen] = useState(Boolean(savedAuthMode))
  const [form, setForm] = useState({ name: '', email: '', password: '' })
  const [twoFactorChallenge, setTwoFactorChallenge] = useState(null)
  const [registrationChallenge, setRegistrationChallenge] = useState(null)
  const [twoFactorCode, setTwoFactorCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [resendBusy, setResendBusy] = useState(false)
  const [resendCooldownUntil, setResendCooldownUntil] = useState(0)
  const [forgotSent, setForgotSent] = useState(null)
  const [blocked, setBlocked] = useState(null)
  const [now, setNow] = useState(() => Date.now())
  const [error, setError] = useState('')
  const [errorField, setErrorField] = useState('')
  const [notice, setNotice] = useState('')
  const [emailConfigured, setEmailConfigured] = useState(false)
  const [captchaRequired, setCaptchaRequired] = useState(false)
  const [captchaProvider, setCaptchaProvider] = useState('builtin')
  const [turnstileSiteKey, setTurnstileSiteKey] = useState('')
  const [supportEmail, setSupportEmail] = useState('')
  const [configLoaded, setConfigLoaded] = useState(false)
  const [configError, setConfigError] = useState('')
  const [configAttempt, setConfigAttempt] = useState(0)
  const errorRef = useRef(null)
  const nameRef = useRef(null)
  const emailRef = useRef(null)
  const passwordRef = useRef(null)
  const codeRef = useRef(null)
  const captchaInputRef = useRef(null)
  const prevModeRef = useRef(mode)

  useEffect(() => {
    let alive = true
    try {
      sessionStorage.removeItem('jc_auth_mode')
    } catch {
      // ignore
    }
    try {
      const authNotice = sessionStorage.getItem('jc_auth_notice')
      if (authNotice) {
        sessionStorage.removeItem('jc_auth_notice')
        if (authNotice === 'session_ended' && alive) setNotice('Сессия завершена. Войдите снова.')
      }
    } catch {
      // ignore
    }
    api.getConfig()
      .then((data) => {
        if (!alive) return
        if (!data) throw new Error('Пустой ответ сервера')
        setConfigError('')
        setEmailConfigured(Boolean(data.email?.configured))
        setCaptchaRequired(Boolean(data.captcha?.required))
        const provider = data.captcha?.provider === 'turnstile' && data.captcha?.turnstileSiteKey ? 'turnstile' : 'builtin'
        setCaptchaProvider(provider)
        setTurnstileSiteKey(provider === 'turnstile' ? String(data.captcha.turnstileSiteKey) : '')
        const support = typeof data.supportEmail === 'string' ? data.supportEmail.trim() : ''
        setSupportEmail(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(support) ? support : '')
      })
      .catch((err) => {
        if (!alive) return
        setConfigError(friendlyError(err, 'Не удалось проверить доступность восстановления пароля'))
      })
      .finally(() => {
        if (alive) setConfigLoaded(true)
      })
    return () => {
      alive = false
    }
  }, [configAttempt])

  useEffect(() => {
    if (!error) return
    const target =
      (errorField === 'name' && nameRef.current)
      || (errorField === 'email' && emailRef.current)
      || (errorField === 'password' && passwordRef.current)
      || (errorField === 'code' && codeRef.current)
      || (errorField === 'captcha' && captchaInputRef.current)
      || errorRef.current
    if (!target) return
    try {
      target.focus()
    } catch {
      // ignore
    }
  }, [error, errorField])

  const hasChallenge = Boolean(registrationChallenge || twoFactorChallenge)
  const verificationChallenge = registrationChallenge || twoFactorChallenge
  const forgotUnavailable = !verificationChallenge && mode === 'forgot' && configLoaded && !configError && !emailConfigured
  const forgotChecking = !verificationChallenge && mode === 'forgot' && !configLoaded
  const forgotConfigError = !verificationChallenge && mode === 'forgot' && configLoaded && Boolean(configError)
  useEffect(() => {
    if (prevModeRef.current === mode) return undefined
    prevModeRef.current = mode
    if (blocked || hasChallenge) return undefined
    if (mode === 'login' || mode === 'forgot') {
      const frame = requestAnimationFrame(() => {
        try {
          emailRef.current?.focus({ preventScroll: true })
        } catch {
          // ignore
        }
      })
      return () => cancelAnimationFrame(frame)
    }
    return undefined
  }, [mode, blocked, hasChallenge])

  useEffect(() => {
    if (!registrationChallenge && !twoFactorChallenge && !forgotSent) return undefined
    setNow(Date.now())
    const timer = setInterval(() => {
      if (document.visibilityState !== 'hidden') setNow(Date.now())
    }, 1000)
    return () => clearInterval(timer)
  }, [registrationChallenge, twoFactorChallenge, forgotSent])

  // Виджет капчи должен включаться только когда форма реально смонтирована:
  // при loading/уже вошедшем пользователе Landing возвращает заглушку/Navigate,
  // и ref контейнера Turnstile остаётся пустым.
  const captchaEnabled = authOpen
    && captchaRequired
    && !loading
    && !user
    && !blocked
    && !hasChallenge
    && !(mode === 'forgot' && (forgotUnavailable || forgotChecking || forgotConfigError))
  const turnstileEnabled = captchaEnabled && captchaProvider === 'turnstile'
  const turnstile = useTurnstile(turnstileEnabled, turnstileSiteKey, mode)
  const captcha = useCaptcha(captchaEnabled && !turnstileEnabled, mode)

  useEffect(() => {
    if (turnstile.token && error && errorField === 'captcha') {
      setError('')
      setErrorField('')
    }
  }, [turnstile.token, error, errorField])

  if (loading) {
    return (
      <div className="h-screen flex items-center justify-center bg-bg text-silver">
        <Spinner className="w-6 h-6" />
      </div>
    )
  }
  if (user) return <Navigate to="/library" replace />

  const isEmailVerification = Boolean(registrationChallenge) || twoFactorChallenge?.method === 'email'
  const isRegistrationVerification = Boolean(registrationChallenge)
  const challengeRemaining = verificationChallenge?.expiresAtMs
    ? Math.max(0, Math.ceil((verificationChallenge.expiresAtMs - now) / 1000))
    : 0
  const resendCooldown = Math.max(0, Math.ceil((resendCooldownUntil - now) / 1000))
  const forgotCooldown = forgotSent ? Math.max(0, Math.ceil((forgotSent.cooldownUntil - now) / 1000)) : 0

  const clearError = () => {
    setError('')
    setErrorField('')
  }

  const showError = (message, field = 'form') => {
    setError(message)
    setErrorField(field)
  }

  const updateField = (key, value) => {
    setForm((current) => ({ ...current, [key]: value }))
    if (error && errorField === key) clearError()
  }

  const updateCode = (value) => {
    setTwoFactorCode(value)
    if (error && errorField === 'code') clearError()
  }

  const switchMode = (nextMode) => {
    clearError()
    setNotice('')
    setMode(nextMode)
  }

  const openAuth = (nextMode) => {
    if (busy) return
    clearError()
    setNotice('')
    setBlocked(null)
    setMode(nextMode)
    setAuthOpen(true)
    try {
      window.scrollTo(0, 0)
    } catch {
      // ignore
    }
  }

  const closeAuth = () => {
    if (busy) return
    clearError()
    setNotice('')
    setBlocked(null)
    setTwoFactorChallenge(null)
    setRegistrationChallenge(null)
    setTwoFactorCode('')
    setResendCooldownUntil(0)
    setAuthOpen(false)
    try {
      window.scrollTo(0, 0)
    } catch {
      // ignore
    }
  }

  const fillDemo = () => {
    clearError()
    setNotice('')
    setBlocked(null)
    setTwoFactorChallenge(null)
    setRegistrationChallenge(null)
    setTwoFactorCode('')
    setResendCooldownUntil(0)
    setMode('login')
    setAuthOpen(true)
    setForm((current) => ({ ...current, name: '', email: 'demo@jewelcast.local', password: 'jewelcast' }))
  }

  const resetBlocked = () => {
    setBlocked(null)
    clearError()
    setNotice('')
    setTwoFactorChallenge(null)
    setRegistrationChallenge(null)
    setTwoFactorCode('')
    setResendCooldownUntil(0)
    setMode('login')
    setForm((current) => ({ ...current, password: '' }))
  }

  const submit = async (event) => {
    event.preventDefault()
    if (busy || blocked) return
    clearError()
    setNotice('')
    if (registrationChallenge) {
      const code = twoFactorCode.replace(/[\s-]+/g, '')
      if (!/^\d{6}$/.test(code)) {
        showError('Введите 6-значный код из письма', 'code')
        return
      }
    } else if (twoFactorChallenge) {
      const isEmailCode = twoFactorChallenge.method === 'email'
      const code = isEmailCode ? twoFactorCode.replace(/[\s-]+/g, '') : twoFactorCode.trim()
      if (isEmailCode ? !/^\d{6}$/.test(code) : !code) {
        showError(
          isEmailCode ? 'Введите 6-значный код из письма' : 'Введите код из приложения-аутентификатора или резервный код',
          'code',
        )
        return
      }
    } else if (mode === 'forgot') {
      if (!emailConfigured) return
      if (!form.email.trim()) {
        showError('Укажите email', 'email')
        return
      }
      if (forgotCooldown > 0) {
        showError(`Письмо уже отправлено. Повторить можно через ${formatCountdown(forgotCooldown)}`, 'email')
        return
      }
    } else if (mode === 'login') {
      if (!form.email.trim()) {
        showError('Укажите email', 'email')
        return
      }
      if (!form.password) {
        showError('Введите пароль', 'password')
        return
      }
    } else {
      if (form.name.trim().length < 2) {
        showError('Укажите имя (минимум 2 символа)', 'name')
        return
      }
      if (!form.email.trim()) {
        showError('Укажите email', 'email')
        return
      }
      if (form.password.length < 8) {
        showError('Пароль минимум 8 символов', 'password')
        return
      }
    }
    if (!verificationChallenge && captchaRequired) {
      if (captchaProvider === 'turnstile') {
        if (turnstile.loading) {
          showError('Дождитесь загрузки проверки безопасности', 'captcha')
          return
        }
        if (!turnstile.token) {
          showError(turnstile.error || 'Подтвердите, что вы не робот', 'captcha')
          return
        }
      } else {
        if (captcha.loading) {
          showError('Дождитесь загрузки проверочного кода', 'captcha')
          return
        }
        if (!captcha.id) {
          showError(captcha.error || 'Обновите проверочный код и попробуйте снова', 'captcha')
          return
        }
        if (!captcha.answer.trim()) {
          showError('Введите код с картинки', 'captcha')
          return
        }
      }
    }
    const captchaPayload = captchaRequired && !verificationChallenge
      ? (captchaProvider === 'turnstile'
        ? { turnstileToken: turnstile.token }
        : { captchaId: captcha.id, captchaAnswer: captcha.answer.trim() })
      : {}
    setBusy(true)
    try {
      if (registrationChallenge) {
        const code = twoFactorCode.replace(/[\s-]+/g, '')
        await verifyRegistration({ pendingToken: registrationChallenge.pendingToken, code })
        setRegistrationChallenge(null)
        setTwoFactorCode('')
        setResendCooldownUntil(0)
        navigate('/library', { replace: true })
        return
      }
      if (twoFactorChallenge) {
        const isEmailCode = twoFactorChallenge.method === 'email'
        const code = isEmailCode ? twoFactorCode.replace(/[\s-]+/g, '') : twoFactorCode.trim()
        const result = await verifyTwoFactor({ challengeToken: twoFactorChallenge.challengeToken, code })
        setTwoFactorChallenge(null)
        setTwoFactorCode('')
        setResendCooldownUntil(0)
        if (result?.recoveryCodeUsed) {
          try {
            sessionStorage.setItem('jc_notice', `Использован резервный код. Осталось кодов: ${result.recoveryCodesLeft ?? 0}`)
          } catch {
            // ignore
          }
        }
        navigate('/library', { replace: true })
        return
      }
      if (mode === 'forgot') {
        const email = form.email.trim()
        const data = await api.forgotPassword(email, captchaPayload)
        const sentAt = Date.now()
        setForgotSent({
          email,
          message: typeof data?.message === 'string' ? data.message.trim() : '',
          cooldownUntil: sentAt + RESEND_COOLDOWN_SEC * 1000,
        })
        setNow(sentAt)
        setForm((current) => ({ ...current, password: '' }))
        if (captchaRequired) {
          if (captchaProvider === 'turnstile') turnstile.reset()
          else void captcha.refresh()
        }
        return
      }
      if (mode === 'login') {
        const result = await login(form.email.trim(), form.password, captchaPayload)
        if (result?.twoFactorRequired) {
          const receivedAt = Date.now()
          setTwoFactorChallenge({
            ...result,
            receivedAt,
            expiresAtMs: expiryFromResult(result, receivedAt),
          })
          setTwoFactorCode('')
          setResendCooldownUntil(receivedAt + RESEND_COOLDOWN_SEC * 1000)
          setNow(receivedAt)
          setForm((current) => ({ ...current, password: '' }))
          return
        }
      } else {
        const result = await register({
          ...form,
          name: form.name.trim(),
          email: form.email.trim(),
          ...captchaPayload,
        })
        if (result?.registrationVerificationRequired) {
          const receivedAt = Date.now()
          setRegistrationChallenge({
            ...result,
            receivedAt,
            expiresAtMs: expiryFromResult(result, receivedAt),
          })
          setTwoFactorCode('')
          setResendCooldownUntil(receivedAt + RESEND_COOLDOWN_SEC * 1000)
          setNow(receivedAt)
          setNotice('')
          return
        }
      }
      navigate('/library', { replace: true })
    } catch (err) {
      const code = err?.data?.error
      const wasChallenge = Boolean(registrationChallenge || twoFactorChallenge)
      if (captchaRequired && !wasChallenge) {
        if (captchaProvider === 'turnstile') turnstile.reset()
        else if (captcha.id) void captcha.refresh()
      }
      if (code === 'account_blocked') {
        setTwoFactorChallenge(null)
        setRegistrationChallenge(null)
        setTwoFactorCode('')
        setResendCooldownUntil(0)
        setBlocked(blockedInfo(err))
        return
      }
      if (code === 'challenge_expired' || code === 'too_many_attempts') {
        setTwoFactorChallenge(null)
        setRegistrationChallenge(null)
        setTwoFactorCode('')
        setResendCooldownUntil(0)
      }
      if (code === 'email_not_configured') {
        setEmailConfigured(false)
        if (mode === 'forgot') return
      }
      let message = friendlyError(err, 'Не получилось. Попробуйте ещё раз.')
      if (code === 'email_not_configured' && mode === 'register') {
        message = supportEmail
          ? `Регистрация временно недоступна: отправка писем не настроена. Напишите на ${supportEmail}.`
          : 'Регистрация временно недоступна: отправка писем не настроена. Попробуйте позже.'
      }
      let field = 'form'
      if (code === 'bad_captcha' || code === 'captcha_unavailable') {
        field = 'captcha'
      } else if (wasChallenge) {
        field = code === 'bad_two_factor_code' || code === 'rate_limited' ? 'code' : 'form'
      } else {
        field = fieldForError(code)
      }
      showError(message, field)
    } finally {
      setBusy(false)
    }
  }

  const resendCode = async () => {
    if (resendBusy || busy || !verificationChallenge) return
    if (resendCooldown > 0) return
    setResendBusy(true)
    clearError()
    setNotice('')
    try {
      const receivedAt = Date.now()
      let data
      if (registrationChallenge) {
        data = await api.resendRegistration({ pendingToken: registrationChallenge.pendingToken })
        setRegistrationChallenge((current) => (current ? {
          ...current,
          ...(data?.pendingToken ? { pendingToken: data.pendingToken } : {}),
          receivedAt,
          expiresAtMs: expiryFromResult(data, receivedAt),
        } : current))
      } else {
        data = await api.resendTwoFactor({ challengeToken: twoFactorChallenge.challengeToken })
        setTwoFactorChallenge((current) => (current ? {
          ...current,
          ...(data?.challengeToken ? { challengeToken: data.challengeToken } : {}),
          receivedAt,
          expiresAtMs: expiryFromResult(data, receivedAt),
        } : current))
      }
      setResendCooldownUntil(receivedAt + RESEND_COOLDOWN_SEC * 1000)
      setNow(receivedAt)
      setTwoFactorCode('')
      const ttl = Number(data?.expiresIn)
      setNotice(Number.isFinite(ttl) && ttl > 0
        ? `Код отправлен повторно. Действует ${formatCountdown(ttl)}.`
        : 'Код отправлен повторно.')
    } catch (err) {
      const code = err?.data?.error
      if (code === 'account_blocked') {
        setTwoFactorChallenge(null)
        setRegistrationChallenge(null)
        setTwoFactorCode('')
        setResendCooldownUntil(0)
        setBlocked(blockedInfo(err))
        return
      }
      if (code === 'challenge_expired' || code === 'too_many_attempts') {
        setTwoFactorChallenge(null)
        setRegistrationChallenge(null)
        setTwoFactorCode('')
        setResendCooldownUntil(0)
        showError(friendlyError(err, 'Код устарел. Войдите или зарегистрируйтесь заново.'), 'form')
        return
      }
      if (err?.status === 429 || code === 'rate_limited') {
        const wait = retryAfterSeconds(err)
        setResendCooldownUntil(Date.now() + wait * 1000)
        setNow(Date.now())
        showError(friendlyError(err, `Слишком часто. Повторить можно через ${formatCountdown(wait)}.`), 'code')
        return
      }
      showError(friendlyError(err, 'Не удалось отправить код ещё раз'), 'code')
    } finally {
      setResendBusy(false)
    }
  }

  const resetTwoFactor = () => {
    setTwoFactorChallenge(null)
    setRegistrationChallenge(null)
    setTwoFactorCode('')
    setResendCooldownUntil(0)
    clearError()
    setNotice('')
  }

  const openForgot = () => {
    clearError()
    setNotice('')
    setMode('forgot')
  }

  const showCaptcha = captchaEnabled
  const visibleFieldKeys = [
    ...(verificationChallenge
      ? ['code']
      : mode === 'forgot'
        ? (emailConfigured ? ['email'] : [])
        : mode === 'register'
          ? ['name', 'email', 'password']
          : ['email', 'password']),
    ...(showCaptcha ? ['captcha'] : []),
  ]
  const showFormAlert = Boolean(error) && !visibleFieldKeys.includes(errorField)
  const fieldError = (key) => (error && errorField === key ? error : '')
  const formErrorDescribedBy = showFormAlert ? 'landing-form-error' : undefined
  const forgotSubmitBlocked = mode === 'forgot' && forgotCooldown > 0

  return (
    <div className="brand-bg min-h-screen bg-bg text-text relative overflow-hidden">
      <div className="pointer-events-none absolute inset-0 opacity-60 [background:radial-gradient(ellipse_at_20%_0%,rgba(192,197,206,0.14),transparent_55%),radial-gradient(ellipse_at_90%_80%,rgba(212,175,55,0.10),transparent_50%)]" />
      <div className="pointer-events-none absolute inset-0 opacity-[0.06] [background-image:linear-gradient(rgba(255,255,255,0.6)_1px,transparent_1px),linear-gradient(90deg,rgba(255,255,255,0.6)_1px,transparent_1px)] [background-size:56px_56px]" />
      <img
        src="/jewelcast-logo.png"
        alt=""
        aria-hidden="true"
        className="pointer-events-none select-none absolute -right-40 bottom-[-10vh] w-[900px] max-w-none opacity-[0.055]"
      />

      <div className="relative max-w-6xl mx-auto px-5 md:px-8 py-5 md:py-10 flex flex-col min-h-screen">
        <header className="safe-top flex items-center justify-between gap-4">
          <div className="brand-kicker">Сервис для 3D дизайнеров</div>
          <Logo />
        </header>

        <main id="main-content" className="flex-1 flex flex-col py-6 lg:py-10">
          {!authOpen ? (
            <>
              <section className="relative overflow-hidden brand-card rounded-2xl border border-border bg-panel/60 p-5 sm:p-8 lg:p-10">
                <div className="pointer-events-none absolute -right-24 -top-24 h-64 w-64 rounded-full bg-silver/[0.05] blur-3xl" aria-hidden="true" />
                <div className="relative max-w-3xl">
                  <div className="text-[11px] uppercase tracking-[0.16em] text-muted mb-2.5">Добро пожаловать в JewelCast</div>
                  <h1 className="brand-metal-text text-4xl md:text-5xl lg:text-[56px] leading-[1.02] font-extrabold tracking-tight drop-shadow-[0_2px_22px_rgba(192,197,206,0.12)]">
                    JEWELCAST
                  </h1>
                  <p className="text-silver/90 text-lg md:text-xl mt-3 md:mt-4 max-w-xl leading-snug">
                    Веб-сервис для передачи, хранения и анализа 3D моделей
                  </p>
                  <p className="mt-3 max-w-2xl text-sm md:text-base leading-relaxed text-silver/80">
                    Показывайте ювелирные модели клиентам в металле, собирайте правки прямо на модели
                    и передавайте STL с техкартой в производство. Клиенту регистрация не нужна — достаточно ссылки.
                  </p>
                  <div className="mt-5 flex flex-col min-[380px]:flex-row gap-3">
                    <button
                      type="button"
                      onClick={() => openAuth('login')}
                      className="w-full min-[380px]:flex-1 min-h-12 rounded-lg bg-silver text-bg font-semibold text-sm hover:opacity-90 transition inline-flex items-center justify-center px-4"
                    >
                      Войти в кабинет
                    </button>
                    <button
                      type="button"
                      onClick={() => openAuth('register')}
                      className="w-full min-[380px]:flex-1 min-h-12 rounded-lg border border-border bg-panel/60 text-silver font-semibold text-sm hover:border-silver/50 hover:text-white transition inline-flex items-center justify-center px-4"
                    >
                      Создать кабинет
                    </button>
                  </div>
                  <div className="mt-2.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted">
                    <span>Хотите сначала посмотреть?</span>
                    <button
                      type="button"
                      onClick={fillDemo}
                      className="min-h-11 desktop:min-h-6 px-2 -mx-2 rounded-lg inline-flex items-center text-silver/85 hover:text-silver underline underline-offset-2 transition-colors"
                    >
                      Демо-доступ
                    </button>
                  </div>
                </div>
              </section>

              <section id="welcome-features" aria-labelledby="welcome-features-heading" className="mt-6 md:mt-8">
                <div className="mb-3">
                  <div className="text-[11px] uppercase tracking-[0.16em] text-muted mb-1">Коротко о сервисе</div>
                  <h2 id="welcome-features-heading" className="text-lg md:text-xl font-bold text-white">Что умеет JewelCast</h2>
                </div>
                <ul className="grid grid-cols-1 min-[380px]:grid-cols-2 lg:grid-cols-3 gap-2.5">
                  {bullets.map((item, index) => (
                    <li key={item} className="flex items-start gap-2.5 rounded-xl border border-border bg-panel/70 px-3.5 py-3">
                      <span className="w-6 h-6 mt-px rounded-md bg-panelLight border border-border text-silver text-[11px] font-bold flex items-center justify-center shrink-0">
                        {index + 1}
                      </span>
                      <span className="text-xs sm:text-sm text-text/90 leading-snug">{item}</span>
                    </li>
                  ))}
                </ul>
              </section>
            </>
          ) : (
          <div className="grid grid-cols-1 lg:grid-cols-[1.15fr_0.85fr] gap-5 lg:gap-16 items-center">
          <section className="flex min-w-0 flex-col">
            <button
              type="button"
              onClick={closeAuth}
              disabled={busy}
              className="self-start min-h-11 desktop:min-h-6 px-2 -mx-2 rounded-lg inline-flex items-center gap-1.5 text-xs text-silver/80 hover:text-silver transition-colors disabled:opacity-40"
            >
              ← На главную
            </button>
            <h1 className="brand-metal-text mt-3 md:mt-4 text-3xl md:text-5xl lg:text-[56px] leading-[1.02] font-extrabold tracking-tight drop-shadow-[0_2px_22px_rgba(192,197,206,0.12)]">
              JEWELCAST
            </h1>
            <p className="text-silver/90 text-base md:text-xl mt-2.5 md:mt-4 max-w-xl leading-snug">
              Вход и регистрация дизайнеров
            </p>

            <ol className="hidden lg:block mt-8 space-y-3 max-w-2xl">
              {bullets.map((item, index) => (
                <li key={item} className="brand-card flex items-center gap-4 bg-panel/70 border border-border rounded-xl px-4 py-3.5 hover:border-silver/40 transition-colors">
                  <span className="brand-chip w-8 h-8 rounded-lg bg-panelLight border border-border text-silver text-xs font-bold flex items-center justify-center shrink-0">
                    {index + 1}
                  </span>
                  <span className="text-sm md:text-base text-text font-medium leading-snug">{item}</span>
                </li>
              ))}
            </ol>
          </section>

          <section className="w-full max-w-md min-w-0 mx-auto lg:mx-0">
            {blocked ? (
              <div className="brand-glass bg-panel/90 border border-border rounded-2xl shadow-2xl overflow-hidden backdrop-blur">
                <div role="alert" className="p-6 space-y-4">
                  <div className="w-12 h-12 rounded-2xl border border-danger/40 bg-danger/10 text-danger flex items-center justify-center text-xl font-bold" aria-hidden="true">
                    !
                  </div>
                  <div>
                    <h2 className="text-lg font-bold text-white">Аккаунт заблокирован</h2>
                    <p className="text-xs text-muted mt-2 leading-relaxed">
                      {blocked.message || 'Вход в аккаунт ограничен администратором сервиса.'}
                    </p>
                  </div>
                  {blocked.reason && (
                    <div className="rounded-xl border border-danger/30 bg-danger/10 px-3.5 py-3 text-xs text-silver leading-relaxed">
                      <span className="text-muted">Причина:</span>{' '}
                      <span className="break-words">{blocked.reason}</span>
                    </div>
                  )}
                  <div className="space-y-2.5">
                    {supportEmail ? (
                      <a
                        href={`mailto:${supportEmail}?subject=${encodeURIComponent('JewelCast: доступ к аккаунту заблокирован')}`}
                        className="w-full min-h-11 rounded-lg bg-silver text-bg text-sm font-semibold hover:opacity-90 transition inline-flex items-center justify-center px-4 text-center"
                      >
                        Написать в поддержку
                      </a>
                    ) : (
                      <p className="text-[11px] text-muted leading-relaxed">
                        Чтобы уточнить причину блокировки, обратитесь к администратору сервиса.
                      </p>
                    )}
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={resetBlocked}
                        className="flex-1 min-w-[130px] min-h-11 rounded-lg border border-border text-sm text-silver hover:border-silver/50 transition"
                      >
                        На главную
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          try {
                            window.location.reload()
                          } catch {
                            // ignore
                          }
                        }}
                        className="flex-1 min-w-[130px] min-h-11 rounded-lg border border-border text-sm text-muted hover:text-silver hover:border-silver/50 transition"
                      >
                        Обновить
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            ) : (
            <div className="brand-glass bg-panel/90 border border-border rounded-2xl shadow-2xl overflow-hidden backdrop-blur">
              <div className="grid grid-cols-2 text-sm font-semibold">
                <button
                  type="button"
                  disabled={busy || Boolean(verificationChallenge)}
                  aria-pressed={mode === 'login'}
                  onClick={() => switchMode('login')}
                  className={`min-h-11 py-3.5 transition-colors disabled:opacity-50 ${mode === 'login' ? 'brand-tab-active bg-panelLight text-white' : 'text-muted hover:text-silver'}`}
                >
                  Вход
                </button>
                <button
                  type="button"
                  disabled={busy || Boolean(verificationChallenge)}
                  aria-pressed={mode === 'register'}
                  onClick={() => switchMode('register')}
                  className={`min-h-11 py-3.5 transition-colors disabled:opacity-50 ${mode === 'register' ? 'brand-tab-active bg-panelLight text-white' : 'text-muted hover:text-silver'}`}
                >
                  Регистрация
                </button>
              </div>

              <form onSubmit={submit} className="p-4 sm:p-6 space-y-4">
                {verificationChallenge ? (
                  <>
                    <div className="text-center">
                      <div className="text-sm font-semibold text-white">
                        {isRegistrationVerification ? 'Подтверждение регистрации' : 'Подтверждение входа'}
                      </div>
                      <p id="landing-code-hint" className="text-xs text-muted mt-1.5 leading-relaxed">
                        {isRegistrationVerification ? (
                          <>Мы отправили 6-значный код на <span className="text-silver break-all">{registrationChallenge.email || form.email}</span>. Введите его, чтобы завершить регистрацию и включить обязательную 2FA по коду на email.</>
                        ) : isEmailVerification ? (
                          <>Код подтверждения отправлен на <span className="text-silver break-all">{form.email}</span>. Введите 6 цифр из письма.</>
                        ) : (
                          <>Введите 6-значный код из приложения-аутентификатора или один из резервных кодов для{' '}
                          <span className="text-silver break-all">{form.email}</span>.</>
                        )}
                      </p>
                    </div>
                    <div>
                      <label htmlFor="landing-code" className="block text-[11px] uppercase tracking-wider text-muted mb-1.5">
                        {isEmailVerification ? 'Код из письма' : 'Код подтверждения'}
                      </label>
                      <input
                        id="landing-code"
                        ref={codeRef}
                        value={twoFactorCode}
                        onChange={(event) => updateCode(event.target.value)}
                        placeholder={isEmailVerification ? '6 цифр' : '123456 или резервный код'}
                        inputMode={isEmailVerification ? 'numeric' : 'text'}
                        autoComplete="one-time-code"
                        autoCapitalize={isEmailVerification ? 'off' : 'characters'}
                        spellCheck={false}
                        maxLength={isEmailVerification ? 6 : 32}
                        autoFocus
                        aria-invalid={error && errorField === 'code' ? 'true' : undefined}
                        aria-describedby={
                          error && errorField === 'code'
                            ? 'landing-code-error'
                            : showFormAlert
                              ? 'landing-form-error'
                              : 'landing-code-hint'
                        }
                        className={`w-full h-11 bg-bg border rounded-lg px-3.5 text-base desktop:text-sm text-text placeholder:text-muted/60 outline-none focus:ring-1 transition tracking-[0.08em] ${
                          error && errorField === 'code'
                            ? 'border-danger/60 focus:border-danger focus:ring-danger/20'
                            : 'border-border focus:border-silver/60 focus:ring-silver/20'
                        }`}
                      />
                      {error && errorField === 'code' && (
                        <p id="landing-code-error" className="mt-1.5 text-xs text-danger leading-relaxed">{error}</p>
                      )}
                    </div>
                    <div className="space-y-2">
                      {isEmailVerification && (
                        <button
                          type="button"
                          onClick={resendCode}
                          disabled={busy || resendBusy || resendCooldown > 0}
                          className="w-full min-h-11 rounded-lg border border-border text-xs text-silver hover:border-silver/50 transition disabled:opacity-40 inline-flex items-center justify-center gap-2 px-3"
                        >
                          {resendBusy && <Spinner className="w-3.5 h-3.5" label="" />}
                          {resendCooldown > 0
                            ? `Отправить код ещё раз через ${formatCountdown(resendCooldown)}`
                            : 'Отправить код ещё раз'}
                        </button>
                      )}
                      {verificationChallenge.expiresAtMs > 0 && (
                        <div
                          role="status"
                          className={`text-center text-[11px] leading-relaxed ${challengeRemaining > 0 ? 'text-muted' : 'text-amber-300'}`}
                        >
                          {challengeRemaining > 0
                            ? `Код действует ещё ${formatCountdown(challengeRemaining)}`
                            : 'Срок действия кода истёк — запросите новый код.'}
                        </div>
                      )}
                    </div>
                  </>
                ) : forgotChecking ? (
                  <div className="flex items-center justify-center gap-2 py-4 text-xs text-muted" role="status">
                    <Spinner className="w-4 h-4" label="" />
                    Проверяем доступность восстановления пароля…
                  </div>
                ) : forgotConfigError ? (
                  <div role="alert" className="rounded-xl border border-danger/30 bg-danger/10 px-3.5 py-3 space-y-2.5">
                    <div className="text-sm font-semibold text-white">Не удалось проверить восстановление пароля</div>
                    <p className="text-xs text-silver/90 leading-relaxed">{configError}</p>
                    <button
                      type="button"
                      onClick={() => {
                        setConfigLoaded(false)
                        setConfigError('')
                        setConfigAttempt((value) => value + 1)
                      }}
                      className="h-11 px-3.5 rounded-lg border border-border text-xs text-silver hover:border-silver/50 transition"
                    >
                      Повторить
                    </button>
                  </div>
                ) : forgotUnavailable ? (
                  <div role="status" className="rounded-xl border border-border bg-bg/60 px-3.5 py-3 space-y-2">
                    <div className="text-sm font-semibold text-white">Восстановление пароля по почте пока недоступно</div>
                    <p className="text-xs text-muted leading-relaxed">
                      Отправка писем на сервере ещё не настроена, поэтому ссылка для сброса пароля не придёт. Если вы помните пароль — вернитесь ко входу.
                    </p>
                    <p className="text-xs text-muted leading-relaxed">
                      {supportEmail ? (
                        <>Если войти не получается, напишите в поддержку:{' '}
                          <a href={`mailto:${supportEmail}`} className="min-h-11 desktop:min-h-6 inline-flex items-center text-silver underline underline-offset-2 break-all">
                            {supportEmail}
                          </a>
                          .
                        </>
                      ) : (
                        'Если войти не получается, обратитесь к администратору сервиса — он поможет восстановить доступ.'
                      )}
                    </p>
                  </div>
                ) : (
                  <>
                    {mode === 'register' && (
                      <Field
                        label="Как вас зовут"
                        value={form.name}
                        onChange={(value) => updateField('name', value)}
                        placeholder="Анна Ювелир"
                        autoComplete="name"
                        required
                        minLength={2}
                        inputRef={nameRef}
                        error={fieldError('name')}
                        describedBy={formErrorDescribedBy}
                      />
                    )}
                    <Field
                      label="Email"
                      type="email"
                      value={form.email}
                      onChange={(value) => updateField('email', value)}
                      placeholder="designer@jewelcast.ru"
                      autoComplete="email"
                      required
                      inputRef={emailRef}
                      error={fieldError('email')}
                      describedBy={formErrorDescribedBy}
                    />
                    {mode !== 'forgot' && (
                      <Field
                        label="Пароль"
                        type="password"
                        value={form.password}
                        onChange={(value) => updateField('password', value)}
                        placeholder={mode === 'register' ? 'Минимум 8 символов' : '••••••'}
                        minLength={mode === 'register' ? 8 : undefined}
                        autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
                        required
                        inputRef={passwordRef}
                        error={fieldError('password')}
                        describedBy={formErrorDescribedBy}
                        hint={mode === 'register' ? 'Минимум 8 символов.' : undefined}
                      />
                    )}

                    {mode === 'forgot' && (
                      <p className="text-xs text-muted leading-relaxed">
                        Укажите email аккаунта — пришлём ссылку для смены пароля. Она действует 30 минут.
                      </p>
                    )}

                    {showCaptcha && (
                      captchaProvider === 'turnstile' ? (
                        <TurnstileField
                          turnstile={turnstile}
                          error={fieldError('captcha')}
                        />
                      ) : (
                        <CaptchaField
                          captcha={captcha}
                          inputRef={captchaInputRef}
                          disabled={busy}
                          error={fieldError('captcha')}
                          onInput={() => {
                            if (error && errorField === 'captcha') clearError()
                          }}
                        />
                      )
                    )}

                    {mode === 'forgot' && forgotSent && (
                      <div className="rounded-xl border border-silver/25 bg-silver/[0.06] px-3.5 py-3 text-xs text-silver leading-relaxed space-y-1.5" role="status">
                        <div>
                          {forgotSent.message || 'Если аккаунт с таким email существует, мы отправили ссылку для сброса пароля.'}
                        </div>
                        <div className="text-[11px] text-muted">
                          Проверьте почту <span className="text-silver break-all">{forgotSent.email}</span>.
                          {' '}
                          {forgotCooldown > 0
                            ? `Повторно отправить можно через ${formatCountdown(forgotCooldown)}.`
                            : 'Письмо можно отправить ещё раз.'}
                        </div>
                      </div>
                    )}

                    {mode === 'login' && (
                      <div className="flex justify-end -mt-1">
                        <button
                          type="button"
                          onClick={openForgot}
                          className="min-h-11 desktop:min-h-6 px-2 -mx-2 rounded-lg inline-flex items-center text-xs text-silver/75 hover:text-silver underline underline-offset-2"
                        >
                          Забыли пароль?
                        </button>
                      </div>
                    )}
                  </>
                )}

                {notice && (
                  <div role="status" aria-live="polite" className="text-xs text-silver bg-silver/10 border border-silver/25 rounded-lg px-3 py-2.5 leading-relaxed">
                    {notice}
                  </div>
                )}
                {showFormAlert && (
                  <div
                    id="landing-form-error"
                    ref={errorRef}
                    tabIndex={-1}
                    role="alert"
                    className="text-xs text-danger bg-danger/10 border border-danger/30 rounded-lg px-3 py-2.5 leading-relaxed focus-visible:ring-2 focus-visible:ring-danger/50"
                  >
                    {error}
                  </div>
                )}

                {!forgotUnavailable && !forgotChecking && !forgotConfigError && (
                  <button
                    type="submit"
                    disabled={busy || forgotSubmitBlocked || (showCaptcha && (captchaProvider === 'turnstile'
                      ? (turnstile.loading && !turnstile.token)
                      : (captcha.loading && !captcha.id)))}
                    className="w-full h-11 rounded-lg bg-silver text-bg font-semibold text-sm hover:opacity-90 transition disabled:opacity-50 flex items-center justify-center gap-2"
                  >
                    {busy && <Spinner className="w-4 h-4" label="" />}
                    {verificationChallenge
                      ? 'Подтвердить код'
                      : mode === 'forgot'
                        ? (forgotCooldown > 0
                          ? `Отправить повторно через ${formatCountdown(forgotCooldown)}`
                          : (forgotSent ? 'Отправить ссылку ещё раз' : 'Отправить ссылку'))
                        : mode === 'login'
                          ? 'Войти в кабинет'
                          : 'Создать кабинет дизайнера'}
                  </button>
                )}

                {verificationChallenge ? (
                  <button
                    type="button"
                    onClick={resetTwoFactor}
                    disabled={busy || resendBusy}
                    className="w-full min-h-11 desktop:min-h-6 rounded-lg text-xs text-muted hover:text-silver transition-colors inline-flex items-center justify-center disabled:opacity-40"
                  >
                    ← {isRegistrationVerification ? 'Назад к регистрации' : 'Назад ко входу'}
                  </button>
                ) : mode === 'forgot' && (
                  <button
                    type="button"
                    onClick={() => switchMode('login')}
                    className="w-full min-h-11 desktop:min-h-6 rounded-lg text-xs text-muted hover:text-silver transition-colors inline-flex items-center justify-center"
                  >
                    ← Вернуться ко входу
                  </button>
                )}

                {mode === 'register' && !verificationChallenge && (
                  <p className="text-[11px] text-muted leading-relaxed">
                    Создавая аккаунт, вы принимаете{' '}
                    <a href="#/terms" className="text-silver/80 hover:text-silver underline underline-offset-2">условия использования</a>
                    {' '}и{' '}
                    <a href="#/privacy" className="text-silver/80 hover:text-silver underline underline-offset-2">политику конфиденциальности</a>.
                  </p>
                )}

                {!verificationChallenge && mode !== 'forgot' && (
                  <div className="rounded-xl border border-border/70 bg-bg/30 px-3 py-2.5 space-y-2">
                    <p className="text-[11px] text-muted leading-relaxed">
                      Клиенту регистрация не нужна: он получает ссылку на 3D-просмотр и правки. Скачивание STL и техкарты разрешено по умолчанию, его можно отключить в настройках ссылки; для защиты геометрии включите защищённый 2D-режим.
                    </p>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[11px] text-muted leading-snug">
                        Демо-доступ: кнопка заполнит поля входа демо-email и паролем.
                      </span>
                      <button
                        type="button"
                        onClick={fillDemo}
                        disabled={busy}
                        aria-label="Заполнить поля входа демо-данными"
                        className="min-h-11 desktop:min-h-6 px-2 -mx-2 rounded-lg inline-flex items-center text-[11px] desktop:text-xs text-silver/80 hover:text-silver hover:bg-panelLight desktop:hover:bg-transparent underline underline-offset-2 shrink-0 disabled:opacity-40"
                      >
                        Заполнить демо-данные
                      </button>
                    </div>
                  </div>
                )}
              </form>
            </div>
            )}

            <div className="flex flex-wrap items-center justify-center gap-x-2 gap-y-1 mt-5 text-[11px] text-muted">
              <span>STL · вес по металлу · техкарта · усадка</span>
              <span aria-hidden="true">·</span>
              <span>пароль и срок ссылки</span>
              <span aria-hidden="true">·</span>
              <span>настройки скачивания и защищённый 2D-режим</span>
              <span aria-hidden="true">·</span>
              <span>вход с 2FA</span>
            </div>
          </section>

          <section className="lg:hidden -mt-1 min-w-0">
            <div className="text-[11px] uppercase tracking-[0.16em] text-muted mb-2">Что умеет JewelCast</div>
            <ul className="grid grid-cols-1 min-[380px]:grid-cols-2 gap-2">
              {bullets.map((item, index) => (
                <li key={item} className="flex items-start gap-2.5 rounded-xl border border-border bg-panel/70 px-3 py-2.5">
                  <span className="w-5 h-5 mt-px rounded-md bg-panelLight border border-border text-silver text-[10px] font-bold flex items-center justify-center shrink-0">
                    {index + 1}
                  </span>
                  <span className="text-xs text-text/90 leading-snug">{item}</span>
                </li>
              ))}
            </ul>
          </section>
          </div>
          )}

          <section aria-labelledby="about-jewelcast-heading" className="mt-10 border-t border-border/60 pt-8 md:mt-12 md:pt-10 space-y-8">
          <div className="max-w-3xl">
            <div className="text-[11px] uppercase tracking-[0.16em] text-muted mb-2">Ювелирный 3D-дизайн онлайн</div>
            <h2 id="about-jewelcast-heading" className="text-xl md:text-2xl font-bold text-white leading-tight">
              3D-просмотр ювелирных моделей и согласование правок с заказчиком
            </h2>
            <p className="mt-3 text-sm leading-relaxed text-silver/85">
              JewelCast — онлайн-сервис для ювелирных дизайнеров и мастерских. Загрузите STL-модель
              кольца, серьги или подвески, отправьте клиенту ссылку и получите правки прямо на модели —
              без пересылки тяжёлых файлов в мессенджерах. Клиенту не нужна регистрация: он открывает
              ссылку в браузере на компьютере или смартфоне, вращает украшение в металле, измеряет
              размеры и оставляет комментарии.
            </p>
          </div>

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {SEO_FEATURES.map((feature) => (
              <article key={feature.title} className="brand-card rounded-2xl border border-border bg-panel/60 p-4">
                <h3 className="text-sm font-semibold text-white">{feature.title}</h3>
                <p className="mt-1.5 text-xs leading-relaxed text-muted">{feature.text}</p>
              </article>
            ))}
          </div>

          <div>
            <h2 className="text-lg md:text-xl font-bold text-white">Как это работает</h2>
            <ol className="mt-3 grid gap-3 md:grid-cols-3">
              {SEO_STEPS.map((step, index) => (
                <li key={step.title} className="rounded-2xl border border-border bg-bg/40 p-4">
                  <span className="brand-chip inline-flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-panelLight text-xs font-bold text-silver">
                    {index + 1}
                  </span>
                  <h3 className="mt-2.5 text-sm font-semibold text-white">{step.title}</h3>
                  <p className="mt-1.5 text-xs leading-relaxed text-muted">{step.text}</p>
                </li>
              ))}
            </ol>
          </div>

          <div>
            <h2 className="text-lg md:text-xl font-bold text-white">Частые вопросы о JewelCast</h2>
            <div className="mt-3 space-y-2">
              {SEO_FAQ.map((item) => (
                <details key={item.question} className="group rounded-2xl border border-border bg-panel/50 px-4 py-3">
                  <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 text-sm font-semibold text-silver [&::-webkit-details-marker]:hidden">
                    <span>{item.question}</span>
                    <span aria-hidden="true" className="text-lg leading-none text-muted transition-transform group-open:rotate-45">+</span>
                  </summary>
                  <p className="mt-1 pb-1 text-xs leading-relaxed text-muted">{item.answer}</p>
                </details>
              ))}
            </div>
          </div>
          </section>
        </main>

        <footer className="safe-bottom-pad flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-[11px] text-muted border-t border-border/60 pt-4 mt-8">
          <span>JewelCast, 2026</span>
          <div className="flex flex-wrap items-center gap-x-2">
            <a href="#/privacy" className="min-h-11 desktop:min-h-6 px-2 -mx-2 rounded-lg inline-flex items-center hover:text-silver transition-colors">
              Конфиденциальность
            </a>
            <a href="#/terms" className="min-h-11 desktop:min-h-6 px-2 -mx-2 rounded-lg inline-flex items-center hover:text-silver transition-colors">
              Условия
            </a>
            <a href="https://github.com/fhrest/jewelcast-web" className="min-h-11 desktop:min-h-6 px-2 -mx-2 rounded-lg inline-flex items-center hover:text-silver transition-colors" target="_blank" rel="noreferrer">
              GitHub
            </a>
          </div>
        </footer>
      </div>
    </div>
  )
}

function Field({
  label,
  value,
  onChange,
  type = 'text',
  error,
  hint,
  describedBy,
  inputRef,
  id,
  onKeyDown,
  onKeyUp,
  onBlur,
  ...inputProps
}) {
  const autoId = useId()
  const fieldId = id || autoId
  const [visible, setVisible] = useState(false)
  const [capsLock, setCapsLock] = useState(false)
  const isPassword = type === 'password'
  const errorId = error ? `${fieldId}-error` : ''
  const hintId = hint ? `${fieldId}-hint` : ''
  const capsId = isPassword && capsLock ? `${fieldId}-caps` : ''
  const describedByIds = [describedBy, hintId, capsId, errorId].filter(Boolean).join(' ') || undefined
  const updateCapsLock = (event) => {
    if (!isPassword || typeof event.getModifierState !== 'function') return
    try {
      setCapsLock(Boolean(event.getModifierState('CapsLock')))
    } catch {
      // ignore
    }
  }
  return (
    <div className="block">
      <label htmlFor={fieldId} className="block text-[11px] uppercase tracking-wider text-muted mb-1.5">
        {label}
      </label>
      <div className="relative">
        <input
          {...inputProps}
          id={fieldId}
          ref={inputRef}
          type={isPassword && visible ? 'text' : type}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => {
            updateCapsLock(event)
            if (onKeyDown) onKeyDown(event)
          }}
          onKeyUp={(event) => {
            updateCapsLock(event)
            if (onKeyUp) onKeyUp(event)
          }}
          onBlur={(event) => {
            if (isPassword) setCapsLock(false)
            if (onBlur) onBlur(event)
          }}
          aria-invalid={error ? 'true' : undefined}
          aria-describedby={describedByIds}
          className={`w-full h-11 bg-bg border rounded-lg px-3.5 ${isPassword ? 'pr-12' : ''} text-base desktop:text-sm text-text placeholder:text-muted/60 outline-none focus:ring-1 transition ${
            error
              ? 'border-danger/60 focus:border-danger focus:ring-danger/20'
              : 'border-border focus:border-silver/60 focus:ring-silver/20'
          }`}
        />
        {isPassword && (
          <button
            type="button"
            onClick={() => setVisible((current) => !current)}
            aria-label={visible ? 'Скрыть пароль' : 'Показать пароль'}
            aria-pressed={visible}
            title={visible ? 'Скрыть пароль' : 'Показать пароль'}
            className="absolute right-0 top-1/2 -translate-y-1/2 w-11 h-11 rounded-lg text-muted hover:text-silver hover:bg-panelLight flex items-center justify-center transition-colors"
          >
            {visible ? <EyeOffIcon className="w-4 h-4" /> : <EyeIcon className="w-4 h-4" />}
          </button>
        )}
      </div>
      {capsLock && (
        <p id={capsId} role="status" className="mt-1 text-[11px] text-amber-300 leading-relaxed">
          Включён Caps Lock
        </p>
      )}
      {hint && <p id={hintId} className="mt-1 text-[11px] text-muted leading-relaxed">{hint}</p>}
      {error && <p id={errorId} className="mt-1.5 text-xs text-danger leading-relaxed">{error}</p>}
    </div>
  )
}
