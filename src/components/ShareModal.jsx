import { useEffect, useMemo, useState } from 'react'
import QRCode from 'qrcode'
import Modal from './ui/Modal'
import { useAuth } from '../AuthContext'
import { api } from '../api'
import { CopyIcon, CheckIcon, LinkIcon, ChevronDownIcon } from './ui/icons'

function toLocalInput(value) {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  const pad = (n) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export default function ShareModal({
  open,
  onClose,
  token,
  modelId,
  modelName,
  shareExpiresAt,
  shareHasPassword,
  shareDownloadsDisabled = false,
  readOnly = false,
  onShareSettings,
  onRevoke,
}) {
  const { user } = useAuth()
  const [copied, setCopied] = useState(false)
  const [revokeArmed, setRevokeArmed] = useState(false)
  const [qr, setQr] = useState('')
  const [expiresAt, setExpiresAt] = useState('')
  const [password, setPassword] = useState('')
  const [removePassword, setRemovePassword] = useState(false)
  const [downloadsDisabled, setDownloadsDisabled] = useState(false)
  const [savingSettings, setSavingSettings] = useState(false)
  const [settingsMessage, setSettingsMessage] = useState('')
  const [settingsError, setSettingsError] = useState('')
  const [settingsOpen, setSettingsOpen] = useState(false)

  const link = useMemo(() => {
    if (!token) return ''
    return `${window.location.origin}/#/v/${token}`
  }, [token])

  useEffect(() => {
    if (!open) {
      setCopied(false)
      setRevokeArmed(false)
      setPassword('')
      setRemovePassword(false)
      setSettingsMessage('')
      setSettingsError('')
    }
  }, [open])

  useEffect(() => {
    if (!open) return
    setExpiresAt(toLocalInput(shareExpiresAt))
    setPassword('')
    setRemovePassword(false)
    setDownloadsDisabled(Boolean(shareDownloadsDisabled))
    setSettingsMessage('')
    setSettingsError('')
    setSettingsOpen(Boolean(shareExpiresAt || shareHasPassword || shareDownloadsDisabled))
    // Обновляем поля только при открытии окна, чтобы не сбрасывать введённые значения
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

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

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link)
      setCopied(true)
      setTimeout(() => setCopied(false), 2200)
    } catch {
      const input = document.createElement('input')
      input.value = link
      document.body.appendChild(input)
      input.select()
      document.execCommand('copy')
      input.remove()
      setCopied(true)
      setTimeout(() => setCopied(false), 2200)
    }
  }

  const saveSettings = async () => {
    if (!modelId) return
    setSavingSettings(true)
    setSettingsError('')
    setSettingsMessage('')
    try {
      let expiresIso = null
      if (expiresAt) {
        const date = new Date(expiresAt)
        if (Number.isNaN(date.getTime())) throw new Error('Некорректная дата окончания')
        expiresIso = date.toISOString()
      }
      const payload = { expiresAt: expiresIso, downloadsDisabled: Boolean(downloadsDisabled) }
      if (removePassword) payload.password = null
      else if (password.trim()) payload.password = password.trim()
      const result = await api.updateShare(modelId, payload)
      onShareSettings?.(result)
      setPassword('')
      setRemovePassword(false)
      setSettingsMessage('Настройки ссылки сохранены')
    } catch (err) {
      setSettingsError(err.message || 'Не удалось сохранить настройки')
    } finally {
      setSavingSettings(false)
    }
  }

  const shareText = encodeURIComponent(modelName ? `Модель «${modelName}» в JewelCast` : 'Модель в JewelCast')
  const encodedLink = encodeURIComponent(link)
  const hasPassword = Boolean(shareHasPassword) && !removePassword

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Ссылка для клиента"
      subtitle={modelName ? `Модель «${modelName}»` : undefined}
      footer={
        <div className="flex flex-col sm:flex-row gap-2">
          <button
            type="button"
            onClick={copy}
            className="w-full sm:flex-1 sm:w-auto h-11 rounded-lg bg-silver text-bg text-sm font-semibold hover:opacity-90 transition inline-flex items-center justify-center gap-2 shrink-0"
          >
            {copied ? <CheckIcon className="w-4 h-4" /> : <CopyIcon className="w-4 h-4" />}
            {copied ? 'Скопировано' : 'Скопировать ссылку'}
          </button>
          <button
            type="button"
            onClick={onClose}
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
            onFocus={(event) => event.target.select()}
            className="flex-1 min-w-0 h-11 bg-transparent text-base desktop:text-sm text-silver outline-none truncate"
          />
          <button type="button" onClick={copy} className="w-11 h-11 rounded-lg text-muted hover:text-white hover:bg-panelLight transition-colors flex items-center justify-center shrink-0" title="Скопировать" aria-label="Скопировать ссылку">
            {copied ? <CheckIcon className="w-4 h-4" /> : <CopyIcon className="w-4 h-4" />}
          </button>
        </div>

        <div className="flex items-center gap-4">
          <div className="w-28 h-28 rounded-xl bg-white p-1.5 shrink-0 flex items-center justify-center">
            {qr ? (
              <img src={qr} alt="QR-код ссылки" className="w-full h-full object-contain" />
            ) : (
              <span className="text-[10px] text-black/50">QR-код</span>
            )}
          </div>
          <div className="min-w-0 flex-1 space-y-2">
            <div className="text-xs font-medium text-text">Поделиться ссылкой</div>
            <div className="flex flex-wrap gap-2">
              <a
                href={`https://t.me/share/url?url=${encodedLink}&text=${shareText}`}
                target="_blank"
                rel="noreferrer"
                onClick={(event) => event.stopPropagation()}
                className="h-11 desktop:h-8 px-3.5 desktop:px-3 rounded-lg border border-border text-xs desktop:text-[11px] text-silver hover:border-silver/50 transition inline-flex items-center gap-1.5"
              >
                <LinkIcon className="w-3.5 h-3.5" /> Telegram
              </a>
              <a
                href={`https://wa.me/?text=${encodeURIComponent(`${modelName ? `Модель «${modelName}»: ` : ''}${link}`)}`}
                target="_blank"
                rel="noreferrer"
                onClick={(event) => event.stopPropagation()}
                className="h-11 desktop:h-8 px-3.5 desktop:px-3 rounded-lg border border-border text-xs desktop:text-[11px] text-silver hover:border-silver/50 transition inline-flex items-center gap-1.5"
              >
                <LinkIcon className="w-3.5 h-3.5" /> WhatsApp
              </a>
            </div>
            <div className="text-[10px] text-muted leading-relaxed">
              Наведите камеру телефона или отправьте ссылку в мессенджер.
            </div>
          </div>
        </div>

        {modelId && !readOnly && (
          <div className="border-t border-border pt-4 space-y-3">
            <button
              type="button"
              aria-expanded={settingsOpen}
              onClick={() => setSettingsOpen((open) => !open)}
              className="flex min-h-11 w-full items-center justify-between gap-3 rounded-xl border border-border bg-bg/40 px-3 text-left transition-colors hover:border-silver/40"
            >
              <span className="text-xs font-medium text-silver">
                Настройки ссылки
                <span className="font-normal text-muted"> · срок, пароль и скачивание</span>
              </span>
              <ChevronDownIcon className={`h-4 w-4 shrink-0 text-muted transition-transform ${settingsOpen ? 'rotate-180' : ''}`} />
            </button>
            {settingsOpen && (
              <div className="space-y-3">
            <div className="grid sm:grid-cols-2 gap-3">
              <label className="block">
                <span className="block text-[11px] text-muted mb-1">Действует до</span>
                <input
                  type="datetime-local"
                  value={expiresAt}
                  onChange={(event) => { setExpiresAt(event.target.value); setSettingsMessage('') }}
                  className="w-full h-11 desktop:h-9 bg-bg border border-border rounded-lg px-2.5 text-base desktop:text-xs text-silver outline-none focus:border-silver/60"
                />
              </label>
              <label className="block">
                <span className="block text-[11px] text-muted mb-1">
                  Пароль {hasPassword ? '(установлен)' : '(необязательно)'}
                </span>
                <input
                  type="password"
                  value={password}
                  disabled={hasPassword}
                  onChange={(event) => { setPassword(event.target.value); setSettingsMessage('') }}
                  placeholder={hasPassword ? '••••••' : 'Минимум 4 символа'}
                  className="w-full h-11 desktop:h-9 bg-bg border border-border rounded-lg px-2.5 text-base desktop:text-xs text-silver placeholder:text-muted/50 outline-none focus:border-silver/60 disabled:opacity-50"
                />
              </label>
            </div>
            <label className="flex items-start gap-3 rounded-xl border border-border bg-bg/40 px-3 py-2.5 min-h-11 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={downloadsDisabled}
                onChange={(event) => { setDownloadsDisabled(event.target.checked); setSettingsMessage('') }}
                className="w-6 h-6 mt-0.5 accent-silver shrink-0"
              />
              <span className="min-w-0">
                <span className="block text-xs font-medium text-silver">Запретить скачивание по ссылке</span>
                <span className="block text-[10px] text-muted mt-0.5 leading-relaxed">
                  Клиент сможет смотреть модель в 3D и оставлять правки, но кнопки скачивания STL и техкарты будут скрыты.
                  Новая ссылка по умолчанию создаётся с запретом скачивания.
                </span>
              </span>
            </label>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={saveSettings}
                disabled={savingSettings}
                className="h-11 desktop:h-9 px-3.5 desktop:px-3 rounded-lg border border-border text-xs desktop:text-[11px] text-silver hover:border-silver/50 transition disabled:opacity-50"
              >
                {savingSettings ? 'Сохраняем…' : 'Сохранить настройки'}
              </button>
              {hasPassword && (
                <button
                  type="button"
                  onClick={() => { setRemovePassword(true); setSettingsMessage('') }}
                  className="h-11 desktop:h-9 px-3.5 desktop:px-3 rounded-lg border border-border text-xs desktop:text-[11px] text-muted hover:text-danger hover:border-danger/40 transition"
                >
                  Снять пароль
                </button>
              )}
              {removePassword && (
                <button
                  type="button"
                  onClick={() => setRemovePassword(false)}
                  className="h-11 desktop:h-9 px-3.5 desktop:px-3 rounded-lg border border-border text-xs desktop:text-[11px] text-silver transition"
                >
                  Вернуть пароль
                </button>
              )}
            </div>
            {settingsError && <div className="text-[11px] text-danger" role="alert">{settingsError}</div>}
            {settingsMessage && <div className="text-[11px] text-emerald-300">{settingsMessage}</div>}
            <div className="text-[11px] text-muted leading-relaxed">
              Если оставить поле пароля пустым, действующий пароль не изменится. Срок жизни можно снять, очистив дату.
            </div>
              </div>
            )}
            {downloadsDisabled && !settingsOpen && (
              <div className="text-[11px] text-amber-200/80 leading-relaxed">
                Скачивание по ссылке запрещено — клиент увидит модель только для просмотра и правок.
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
          <p>Все просмотры и скачивания появятся в аналитике модели — вы увидите, кто и когда открывал ссылку.</p>
          {readOnly ? (
            <p className="text-amber-200/80">Демо-режим: ссылку можно копировать и отправлять, менять настройки и отзывать её нельзя.</p>
          ) : (
            <p className="text-danger/80">Ссылку можно отозвать — она сразу перестанет работать для всех.</p>
          )}
        </div>

        <div className="flex items-center justify-between text-[11px] text-muted border-t border-border pt-3">
          <span>Открывать без входа</span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
            {user ? `Дизайнер: ${user.name}` : 'Публичная ссылка'}
          </span>
        </div>

        {onRevoke && !readOnly && (
          <button
            type="button"
            onClick={() => {
              if (revokeArmed) onRevoke()
              else setRevokeArmed(true)
            }}
            className={`min-h-11 desktop:min-h-6 px-2 desktop:px-0 -mx-2 desktop:mx-0 rounded-lg text-xs desktop:text-[11px] transition-colors underline underline-offset-2 ${
              revokeArmed ? 'text-danger' : 'text-muted hover:text-danger'
            }`}
          >
            {revokeArmed ? 'Нажмите ещё раз, чтобы отозвать ссылку' : 'Отозвать ссылку — она сразу перестанет работать'}
          </button>
        )}
      </div>
    </Modal>
  )
}
