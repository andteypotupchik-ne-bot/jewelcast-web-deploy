import { useEffect, useId, useRef, useState } from 'react'
import Modal from './ui/Modal'
import { Spinner } from './ui/Bits'

function describeRequestError(error, fallback) {
  const message = typeof error?.message === 'string' ? error.message.trim() : ''
  const status = Number(error?.status)
  const hasServerMessage = message && message !== 'Что-то пошло не так' && message !== 'Ошибка запроса'
  if (status === 401) return 'Сессия истекла — войдите заново'
  if (status === 403) return hasServerMessage ? message : 'Недостаточно прав для этого действия'
  if (status === 404) return hasServerMessage ? message : 'Модель не найдена'
  if (status === 409) return hasServerMessage ? message : 'Действие недоступно для этой модели'
  if (status === 410) return hasServerMessage ? message : 'Модель больше недоступна'
  if (status === 413) return hasServerMessage ? message : 'Недостаточно места в хранилище'
  if (status === 429) return hasServerMessage ? message : 'Слишком много запросов. Попробуйте позже.'
  if (status >= 500) return hasServerMessage ? message : 'Сервер временно недоступен. Попробуйте позже.'
  if (!status && (error instanceof TypeError || /failed to fetch|networkerror|network request failed|load failed/i.test(message))) {
    return 'Нет связи с сервером. Проверьте подключение и попробуйте ещё раз.'
  }
  return hasServerMessage ? message : fallback
}

export default function RenameModelModal({
  open,
  onClose,
  currentName = '',
  onSubmit,
  title = 'Переименовать модель',
  subtitle = 'Новое название появится в библиотеке, в шапке и у клиента по ссылке',
}) {
  const [value, setValue] = useState(currentName || '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const errorId = useId()
  const busyRef = useRef(busy)
  busyRef.current = busy

  useEffect(() => {
    if (!open) return
    setValue(currentName || '')
    setError('')
    setBusy(false)
    busyRef.current = false
    // Сбрасываем поле только при открытии окна: оптимистичное переименование
    // меняет currentName, пока запрос ещё выполняется, и не должно сбрасывать busy.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const close = () => {
    if (busyRef.current) return
    setError('')
    onClose?.()
  }

  const submit = async () => {
    if (busyRef.current) return
    const nextName = value.trim()
    if (!nextName) {
      setError('Введите название модели')
      return
    }
    if (nextName.length > 160) {
      setError('Название слишком длинное (максимум 160 символов)')
      return
    }
    if (nextName === (currentName || '')) {
      setError('')
      onClose?.()
      return
    }
    busyRef.current = true
    setBusy(true)
    setError('')
    try {
      await onSubmit?.(nextName)
      busyRef.current = false
      setBusy(false)
      onClose?.()
    } catch (err) {
      busyRef.current = false
      setBusy(false)
      setError(describeRequestError(err, 'Не удалось переименовать модель'))
    }
  }

  return (
    <Modal
      open={open}
      onClose={close}
      title={title}
      subtitle={subtitle}
      busy={busy}
      footer={
        <div className="flex gap-2">
          <button
            type="button"
            onClick={submit}
            disabled={busy}
            className="flex-1 h-11 rounded-lg bg-silver text-bg text-sm font-semibold hover:opacity-90 transition disabled:opacity-50 inline-flex items-center justify-center gap-2"
          >
            {busy && <Spinner className="w-4 h-4" />}
            {busy ? 'Сохраняем…' : 'Сохранить'}
          </button>
          <button
            type="button"
            onClick={close}
            disabled={busy}
            className="h-11 px-4 rounded-lg border border-border text-silver text-sm hover:border-silver/50 transition disabled:opacity-40"
          >
            Отмена
          </button>
        </div>
      }
    >
      <label className="block">
        <span className="block text-[11px] uppercase tracking-wider text-muted mb-1.5">Название модели</span>
        <input
          value={value}
          onChange={(event) => {
            setValue(event.target.value)
            if (error) setError('')
          }}
          onKeyDown={(event) => {
            if (event.key !== 'Enter') return
            event.preventDefault()
            submit()
          }}
          disabled={busy}
          maxLength={160}
          autoFocus
          aria-invalid={Boolean(error)}
          aria-describedby={error ? errorId : undefined}
          placeholder="Например, Кольцо «Волна»"
          className="w-full h-11 bg-bg border border-border rounded-lg px-3 text-base desktop:text-sm text-text placeholder:text-muted/60 outline-none focus:border-silver/60 transition disabled:opacity-50"
        />
      </label>
      {error && (
        <div id={errorId} role="alert" className="mt-3 text-xs text-danger bg-danger/10 border border-danger/30 rounded-lg px-3 py-2 leading-relaxed">
          {error}
        </div>
      )}
    </Modal>
  )
}
