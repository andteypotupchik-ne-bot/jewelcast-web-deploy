import { useEffect, useRef, useState } from 'react'
import { useAuth } from '../AuthContext'
import { api } from '../api'
import Modal from './ui/Modal'
import { Spinner } from './ui/Bits'
import { UserIcon, TrashIcon, LinkIcon, TelegramIcon, PlusIcon } from './ui/icons'

const PORTFOLIO_LINK_PRESETS = ['Kwork', 'FL.ru', 'Freelancehunt', 'Behance', 'Dribbble', 'Instagram', 'Telegram', 'Личный сайт']

function newPortfolioLinkRow(label = '', url = '') {
  return { key: `pl_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`, label, url }
}

function initialPortfolioLinks(user) {
  const list = Array.isArray(user?.portfolioLinks) ? user.portfolioLinks : []
  if (list.length > 0) return list.map((item) => newPortfolioLinkRow(item?.label || '', item?.url || ''))
  if (user?.portfolioLink) return [newPortfolioLinkRow('Портфолио', user.portfolioLink)]
  return []
}

function resizeAvatar(file) {
  return new Promise((resolve, reject) => {
    if (!file || !file.type.startsWith('image/')) {
      reject(new Error('Выберите картинку'))
      return
    }
    if (file.size > 12 * 1024 * 1024) {
      reject(new Error('Файл больше 12 МБ'))
      return
    }
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('Не удалось прочитать файл'))
    reader.onload = () => {
      const image = new Image()
      image.onerror = () => reject(new Error('Не удалось открыть картинку'))
      image.onload = () => {
        const size = 256
        const canvas = document.createElement('canvas')
        canvas.width = size
        canvas.height = size
        const ctx = canvas.getContext('2d')
        const side = Math.min(image.naturalWidth || image.width, image.naturalHeight || image.height) || size
        const sx = ((image.naturalWidth || image.width) - side) / 2
        const sy = ((image.naturalHeight || image.height) - side) / 2
        ctx.drawImage(image, sx, sy, side, side, 0, 0, size, size)
        resolve(canvas.toDataURL('image/jpeg', 0.86))
      }
      image.src = String(reader.result)
    }
    reader.readAsDataURL(file)
  })
}

export default function ProfileModal({ open, onClose, autoConnectTelegram = false }) {
  const { user, updateProfile, logout } = useAuth()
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
  const [section, setSection] = useState('profile')
  const [closeConfirm, setCloseConfirm] = useState(false)
  const fileRef = useRef(null)
  const formRef = useRef(null)
  const autoLinkedRef = useRef(false)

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

  const requestClose = () => {
    if (busy) return
    if (dirty) {
      setCloseConfirm(true)
      return
    }
    setCloseConfirm(false)
    onClose?.()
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

  useEffect(() => {
    if (!open) {
      autoLinkedRef.current = false
      return
    }
    let alive = true
    setName(user?.name || '')
    setAvatar(user?.avatar || null)
    setPortfolio(user?.portfolio || '')
    setPortfolioLinks(initialPortfolioLinks(user))
    setCurrentPassword('')
    setNewPassword('')
    setPwMessage('')
    setPwError('')
    setTgData(null)
    setTgMessage('')
    setTgError('')
    setError('')
    setBusy(false)
    setNotifyEmail(user?.notifyEmail !== false)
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
    setSection('profile')
    setCloseConfirm(false)
    api.getConfig()
      .then((data) => {
        if (alive) setEmailConfigured(Boolean(data?.email?.configured))
      })
      .catch(() => {})
    api.getTelegram()
      .then((status) => {
        if (!alive) return
        const nextStatus = status || { configured: false, linked: false }
        setTgStatus(nextStatus)
        if (autoConnectTelegram && nextStatus.configured && !nextStatus.linked && !autoLinkedRef.current) {
          autoLinkedRef.current = true
          api.linkTelegram()
            .then((data) => {
              if (!alive) return
              setTgData(data)
              setTgStatus((prev) => ({ ...prev, ...data, configured: true }))
            })
            .catch((err) => {
              if (alive) setTgError(err.message || 'Не удалось создать код подключения')
            })
        }
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [open, user, autoConnectTelegram])

  const pickAvatar = async (event) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    try {
      const dataUrl = await resizeAvatar(file)
      setAvatar(dataUrl)
      setError('')
    } catch (err) {
      setError(err.message || 'Не удалось загрузить аватар')
    }
  }

  const submit = async (event) => {
    event.preventDefault()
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
      setError(err.message || 'Не удалось сохранить профиль')
    } finally {
      setBusy(false)
    }
  }

  const changePassword = async () => {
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
      setPwError(err.message || 'Не удалось изменить пароль')
    } finally {
      setPwBusy(false)
    }
  }

  const connectTelegram = async () => {
    setTgBusy(true)
    setTgError('')
    setTgMessage('')
    try {
      const data = await api.linkTelegram()
      setTgData(data)
      setTgStatus((prev) => ({ ...prev, ...data, configured: true }))
    } catch (err) {
      setTgError(err.message || 'Не удалось создать код подключения')
    } finally {
      setTgBusy(false)
    }
  }

  const unlinkTelegram = async () => {
    setTgBusy(true)
    setTgError('')
    setTgMessage('')
    try {
      const status = await api.unlinkTelegram()
      setTgStatus((prev) => ({ ...prev, ...status }))
      setTgData(null)
      setTgMessage('Telegram отключён')
    } catch (err) {
      setTgError(err.message || 'Не удалось отключить Telegram')
    } finally {
      setTgBusy(false)
    }
  }

  const testTelegram = async () => {
    setTgBusy(true)
    setTgError('')
    setTgMessage('')
    try {
      await api.testTelegram()
      setTgMessage('Тестовое сообщение отправлено в Telegram')
    } catch (err) {
      setTgError(err.message || 'Не удалось отправить сообщение')
    } finally {
      setTgBusy(false)
    }
  }

  const resendVerification = async () => {
    setVerifyBusy(true)
    setVerifyMessage('')
    setVerifyError('')
    try {
      await api.resendVerification()
      setVerifyMessage(`Письмо с подтверждением отправлено на ${user?.email || 'вашу почту'}`)
    } catch (err) {
      setVerifyError(err.message || 'Не удалось отправить письмо')
    } finally {
      setVerifyBusy(false)
    }
  }

  const exportData = async () => {
    setExportBusy(true)
    setExportMessage('')
    setExportError('')
    try {
      const response = await api.exportData()
      const blob = await response.blob()
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = `jewelcast-data-${new Date().toISOString().slice(0, 10)}.json`
      document.body.appendChild(link)
      link.click()
      link.remove()
      URL.revokeObjectURL(url)
      setExportMessage('Файл с вашими данными скачан')
    } catch (err) {
      setExportError(err.message || 'Не удалось подготовить экспорт данных')
    } finally {
      setExportBusy(false)
    }
  }

  const deleteAccount = async () => {
    if (!deletePassword) {
      setDeleteError('Введите пароль для подтверждения')
      return
    }
    setDeleteBusy(true)
    setDeleteError('')
    try {
      await api.deleteAccount(deletePassword)
      onClose?.()
      await logout()
    } catch (err) {
      setDeleteError(err.message || 'Не удалось удалить аккаунт')
      setDeleteBusy(false)
    }
  }

  const initial = user?.name?.trim()?.[0] || ''

  return (
    <Modal
      open={open}
      onClose={busy ? undefined : requestClose}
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
                onClick={() => { setCloseConfirm(false); onClose?.() }}
                className="flex-1 h-11 rounded-lg bg-danger text-white text-sm font-semibold hover:opacity-90 transition"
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
                disabled={busy}
                className="h-11 px-4 rounded-lg border border-border text-silver text-sm hover:border-silver/50 transition disabled:opacity-40"
              >
                Отмена
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={requestClose}
              disabled={busy}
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
              type="button"
              role="tab"
              aria-selected={section === item.id}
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
          <div role="tabpanel" aria-label="Профиль" className="space-y-5">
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
                {tgStatus?.configured && !tgStatus.linked && (
                  <div className="text-[10px] mt-0.5 text-muted">
                    пришлём сообщение о новой правке
                  </div>
                )}
              </div>
            </div>
            {tgStatus?.configured && (
              <span className="inline-flex items-center gap-1.5 text-[10px] px-2 py-1 rounded-full border border-border bg-bg/50 text-muted">
                <span className={`w-1.5 h-1.5 rounded-full ${tgStatus.linked ? 'bg-emerald-400' : 'bg-border'}`} />
                {tgStatus.linked ? 'подключён' : 'не подключён'}
              </span>
            )}
          </div>

          {!tgStatus?.configured ? (
            <div className="relative text-[11px] text-muted leading-relaxed">
              Бот не настроен на сервере. Добавьте <code className="text-silver">TELEGRAM_BOT_TOKEN</code> в переменные окружения Northflank.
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

              {tgError && <div className="text-xs text-danger">{tgError}</div>}
              {tgMessage && <div className="text-xs text-emerald-300">{tgMessage}</div>}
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
          {verifyError && <div className="text-xs text-danger mt-1.5">{verifyError}</div>}
          {verifyMessage && <div className="text-xs text-emerald-300 mt-1.5">{verifyMessage}</div>}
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
          <div role="tabpanel" aria-label="Портфолио" className="space-y-3">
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
          <div role="tabpanel" aria-label="Безопасность" className="space-y-3">
        <div className="border-t border-border pt-4 space-y-3">
          <div className="text-[11px] uppercase tracking-wider text-muted">Смена пароля</div>
          <div className="grid sm:grid-cols-2 gap-3">
            <input
              type="password"
              value={currentPassword}
              onChange={(event) => setCurrentPassword(event.target.value)}
              placeholder="Текущий пароль"
              autoComplete="current-password"
              className="h-11 desktop:h-10 bg-bg border border-border rounded-lg px-3 text-base desktop:text-sm text-text placeholder:text-muted/60 outline-none focus:border-silver/60 transition"
            />
            <input
              type="password"
              value={newPassword}
              onChange={(event) => setNewPassword(event.target.value)}
              placeholder="Новый пароль (минимум 8 символов)"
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
          {pwMessage && <div className="text-xs text-emerald-300">{pwMessage}</div>}
        </div>
          </div>
        )}

        {section === 'data' && (
          <div role="tabpanel" aria-label="Данные и аккаунт" className="space-y-3">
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
          {exportError && <div className="text-xs text-danger">{exportError}</div>}
          {exportMessage && <div className="text-xs text-emerald-300">{exportMessage}</div>}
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
                autoComplete="current-password"
                className="w-full h-11 bg-bg border border-border rounded-lg px-3.5 text-base desktop:text-sm text-text placeholder:text-muted/60 outline-none focus:border-danger/60 transition"
              />
              {deleteError && <div className="text-xs text-danger">{deleteError}</div>}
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
