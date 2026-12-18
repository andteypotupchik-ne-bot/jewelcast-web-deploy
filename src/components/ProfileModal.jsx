import { useEffect, useRef, useState } from 'react'
import { useAuth } from '../AuthContext'
import { api } from '../api'
import Modal from './ui/Modal'
import { Spinner } from './ui/Bits'
import { UserIcon, TrashIcon, LinkIcon } from './ui/icons'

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

export default function ProfileModal({ open, onClose }) {
  const { user, updateProfile } = useAuth()
  const [name, setName] = useState('')
  const [avatar, setAvatar] = useState(null)
  const [portfolio, setPortfolio] = useState('')
  const [portfolioLink, setPortfolioLink] = useState('')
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
  const fileRef = useRef(null)

  useEffect(() => {
    if (!open) return
    setName(user?.name || '')
    setAvatar(user?.avatar || null)
    setPortfolio(user?.portfolio || '')
    setPortfolioLink(user?.portfolioLink || '')
    setCurrentPassword('')
    setNewPassword('')
    setPwMessage('')
    setPwError('')
    setTgData(null)
    setTgMessage('')
    setTgError('')
    setError('')
    setBusy(false)
    api.getTelegram()
      .then((status) => setTgStatus(status || { configured: false, linked: false }))
      .catch(() => {})
  }, [open, user])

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
      setError('Ник должен быть не короче 2 символов')
      return
    }
    setBusy(true)
    setError('')
    try {
      let link = portfolioLink.trim()
      if (link && !/^https?:\/\//i.test(link)) link = `https://${link}`
      await updateProfile({ name: cleanName, avatar, portfolio, portfolioLink: link })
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

  const initial = user?.name?.trim()?.[0] || ''

  return (
    <Modal
      open={open}
      onClose={busy ? undefined : onClose}
      title="Профиль"
      subtitle="Аватар и ник видны в кабинете"
      footer={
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
            onClick={onClose}
            disabled={busy}
            className="h-11 px-4 rounded-lg border border-border text-silver text-sm hover:border-silver/50 transition disabled:opacity-40"
          >
            Отмена
          </button>
        </div>
      }
    >
      <form id="profile-form" onSubmit={submit} className="space-y-5">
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
                className="h-9 px-3 rounded-lg border border-border text-xs font-medium text-silver hover:border-silver/50 transition"
              >
                Загрузить фото
              </button>
              {avatar && (
                <button
                  type="button"
                  onClick={() => setAvatar(null)}
                  className="h-9 px-3 rounded-lg border border-border text-xs text-muted hover:text-danger hover:border-danger/40 transition inline-flex items-center gap-1.5"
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

        <div className="border-t border-border pt-4 space-y-3">
          <div className="flex items-center justify-between gap-3">
            <div className="text-[11px] uppercase tracking-wider text-muted">Telegram-уведомления</div>
            {tgStatus?.configured && (
              <span className={`inline-flex items-center gap-1.5 text-[10px] ${tgStatus.linked ? 'text-emerald-300' : 'text-muted'}`}>
                <span className={`w-1.5 h-1.5 rounded-full ${tgStatus.linked ? 'bg-emerald-400' : 'bg-border'}`} />
                {tgStatus.linked ? 'подключён' : 'не подключён'}
              </span>
            )}
          </div>
          {!tgStatus?.configured ? (
            <div className="text-[11px] text-muted leading-relaxed">
              Бот не настроен на сервере. Добавьте <code className="text-silver">TELEGRAM_BOT_TOKEN</code> в переменные окружения Render.
            </div>
          ) : (
            <>
              <div className="text-[11px] text-muted leading-relaxed">
                Бот пришлёт уведомление о новой правке клиента. Один аккаунт — один чат с ботом:
                при подключении нового чата старый отключается.
              </div>
              {tgData && (
                <div className="rounded-xl border border-silver/30 bg-silver/5 p-3 space-y-2">
                  {tgData.deepLink && (
                    <a
                      href={tgData.deepLink}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex h-9 px-3 rounded-lg bg-silver text-bg text-xs font-semibold items-center hover:opacity-90 transition"
                    >
                      Открыть бота и подключить чат
                    </a>
                  )}
                  <div className="text-[11px] text-silver">
                    Или отправьте боту команду:
                    <code className="ml-1 px-1.5 py-0.5 rounded bg-bg border border-border text-text">/start {tgData.code}</code>
                  </div>
                  <div className="text-[10px] text-muted">
                    Код одноразовый и действует 10 минут.
                  </div>
                </div>
              )}
              <div className="flex flex-wrap gap-2">
                {!tgStatus.linked ? (
                  <button
                    type="button"
                    onClick={connectTelegram}
                    disabled={tgBusy}
                    className="h-8 px-3 rounded-lg border border-border text-[11px] text-silver hover:border-silver/50 transition disabled:opacity-50 inline-flex items-center gap-1.5"
                  >
                    {tgBusy && <Spinner className="w-3.5 h-3.5" />}
                    Подключить Telegram
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={testTelegram}
                      disabled={tgBusy}
                      className="h-8 px-3 rounded-lg border border-border text-[11px] text-silver hover:border-silver/50 transition disabled:opacity-50 inline-flex items-center gap-1.5"
                    >
                      {tgBusy && <Spinner className="w-3.5 h-3.5" />}
                      Проверить уведомление
                    </button>
                    <button
                      type="button"
                      onClick={connectTelegram}
                      disabled={tgBusy}
                      className="h-8 px-3 rounded-lg border border-border text-[11px] text-muted hover:text-silver hover:border-silver/50 transition disabled:opacity-50"
                    >
                      Подключить другой чат
                    </button>
                    <button
                      type="button"
                      onClick={unlinkTelegram}
                      disabled={tgBusy}
                      className="h-8 px-3 rounded-lg border border-border text-[11px] text-muted hover:text-danger hover:border-danger/40 transition disabled:opacity-50"
                    >
                      Отключить
                    </button>
                  </>
                )}
              </div>
              {tgError && <div className="text-xs text-danger">{tgError}</div>}
              {tgMessage && <div className="text-xs text-emerald-300">{tgMessage}</div>}
            </>
          )}
        </div>

        <label className="block">
          <span className="block text-[11px] uppercase tracking-wider text-muted mb-1.5">Ник</span>
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={60}
            placeholder="Как вас показывать"
            className="w-full h-11 bg-bg border border-border rounded-lg px-3.5 text-sm text-text placeholder:text-muted/60 outline-none focus:border-silver/60 focus:ring-1 focus:ring-silver/20 transition"
          />
        </label>

        <div>
          <span className="block text-[11px] uppercase tracking-wider text-muted mb-1.5">Email</span>
          <div className="h-11 bg-bg/50 border border-border rounded-lg px-3.5 text-sm text-muted flex items-center">
            {user?.email || '—'}
          </div>
        </div>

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
              className="w-full bg-bg border border-border rounded-lg px-3.5 py-2.5 text-sm text-text placeholder:text-muted/60 outline-none focus:border-silver/60 focus:ring-1 focus:ring-silver/20 transition resize-y"
            />
          </label>
          <label className="block">
            <span className="block text-[10px] text-muted mb-1.5">Ссылка на портфолио</span>
            <input
              value={portfolioLink}
              onChange={(event) => setPortfolioLink(event.target.value)}
              maxLength={300}
              placeholder="https://..."
              className="w-full h-11 bg-bg border border-border rounded-lg px-3.5 text-sm text-text placeholder:text-muted/60 outline-none focus:border-silver/60 focus:ring-1 focus:ring-silver/20 transition"
            />
          </label>
          {user?.id && (
            <a
              href={`#/p/${user.id}`}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 text-[11px] text-silver/80 hover:text-silver underline underline-offset-2"
            >
              <LinkIcon className="w-3.5 h-3.5" />
              Открыть публичное портфолио
            </a>
          )}
        </div>

        {error && (
          <div className="text-xs text-danger bg-danger/10 border border-danger/30 rounded-lg px-3 py-2">
            {error}
          </div>
        )}

        <div className="border-t border-border pt-4 space-y-3">
          <div className="text-[11px] uppercase tracking-wider text-muted">Смена пароля</div>
          <div className="grid sm:grid-cols-2 gap-3">
            <input
              type="password"
              value={currentPassword}
              onChange={(event) => setCurrentPassword(event.target.value)}
              placeholder="Текущий пароль"
              autoComplete="current-password"
              className="h-10 bg-bg border border-border rounded-lg px-3 text-sm text-text placeholder:text-muted/60 outline-none focus:border-silver/60 transition"
            />
            <input
              type="password"
              value={newPassword}
              onChange={(event) => setNewPassword(event.target.value)}
              placeholder="Новый пароль (минимум 8 символов)"
              minLength={8}
              autoComplete="new-password"
              className="h-10 bg-bg border border-border rounded-lg px-3 text-sm text-text placeholder:text-muted/60 outline-none focus:border-silver/60 transition"
            />
          </div>
          <button
            type="button"
            onClick={changePassword}
            disabled={pwBusy || !currentPassword || !newPassword}
            className="h-9 px-3 rounded-lg border border-border text-xs text-silver hover:border-silver/50 transition disabled:opacity-40 inline-flex items-center gap-2"
          >
            {pwBusy && <Spinner className="w-3.5 h-3.5" />}
            Изменить пароль
          </button>
          {pwError && <div className="text-xs text-danger">{pwError}</div>}
          {pwMessage && <div className="text-xs text-emerald-300">{pwMessage}</div>}
        </div>
      </form>
    </Modal>
  )
}
