import { useEffect, useMemo, useState } from 'react'
import Modal from './ui/Modal'
import { useAuth } from '../AuthContext'
import { CopyIcon, CheckIcon } from './ui/icons'

export default function ShareModal({ open, onClose, token, modelName, onRevoke }) {
  const { user } = useAuth()
  const [copied, setCopied] = useState(false)
  const [revokeArmed, setRevokeArmed] = useState(false)

  const link = useMemo(() => {
    if (!token) return ''
    return `${window.location.origin}${window.location.pathname}#/v/${token}`
  }, [token])

  useEffect(() => {
    if (!open) {
      setCopied(false)
      setRevokeArmed(false)
    }
  }, [open])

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
            className="flex-1 h-11 rounded-lg bg-silver text-bg text-sm font-semibold hover:opacity-90 transition inline-flex items-center justify-center gap-2"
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
        <div className="bg-bg border border-border rounded-lg p-3 flex items-center gap-2">
          <input
            readOnly
            value={link}
            onFocus={(event) => event.target.select()}
            className="flex-1 bg-transparent text-xs md:text-sm text-silver outline-none truncate"
          />
          <button type="button" onClick={copy} className="text-muted hover:text-white transition-colors p-1" title="Скопировать">
            {copied ? <CheckIcon className="w-4 h-4" /> : <CopyIcon className="w-4 h-4" />}
          </button>
        </div>

        <div className="text-xs text-muted leading-relaxed space-y-1.5">
          <p>Клиенту не нужна регистрация: он откроет модель в металле, сможет её покрутить, замерить, скачать STL и техкарту.</p>
          <p>Все просмотры и скачивания появятся в аналитике модели — вы увидите, кто и когда открывал ссылку.</p>
          <p className="text-danger/80">Ссылку можно отозвать — она сразу перестанет работать для всех.</p>
        </div>

        <div className="flex items-center justify-between text-[11px] text-muted border-t border-border pt-3">
          <span>Открывать без входа</span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
            {user ? `Дизайнер: ${user.name}` : 'Публичная ссылка'}
          </span>
        </div>

        {onRevoke && (
          <button
            type="button"
            onClick={() => {
              if (revokeArmed) onRevoke()
              else setRevokeArmed(true)
            }}
            className={`text-[11px] transition-colors underline underline-offset-2 ${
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
