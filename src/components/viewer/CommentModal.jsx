import { useEffect, useRef, useState } from 'react'
import Modal from '../ui/Modal'
import SketchPad from './SketchPad'
import { Spinner } from '../ui/Bits'
import { MessageIcon } from '../ui/icons'

const isFinePointer = () => (
  typeof window !== 'undefined' && Boolean(window.matchMedia?.('(pointer: fine)').matches)
)

export default function CommentModal({ open, onClose, onSave, point, saving, title = 'Комментарий к модели', partName = '', hasParts = false }) {
  const [text, setText] = useState('')
  const [sketch, setSketch] = useState(null)
  const [padKey, setPadKey] = useState(0)
  const [wasOpen, setWasOpen] = useState(open)
  const submitLock = useRef(false)
  const focusTimer = useRef(null)
  const textareaRef = useRef(null)

  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) {
      setText('')
      setSketch(null)
      setPadKey((key) => key + 1)
    }
  }

  useEffect(() => {
    if (open) submitLock.current = false
  }, [open])

  useEffect(() => {
    if (!open || !isFinePointer()) return
    const field = textareaRef.current
    if (!field) return
    try {
      field.focus({ preventScroll: true })
    } catch {
      field.focus()
    }
  }, [open])

  useEffect(() => () => {
    if (focusTimer.current) window.clearTimeout(focusTimer.current)
  }, [])

  const canSave = Boolean(text.trim() || sketch)

  const submit = async () => {
    if (!canSave || saving || submitLock.current) return
    submitLock.current = true
    try {
      await onSave?.({ text: text.trim(), sketch, point })
    } finally {
      submitLock.current = false
    }
  }

  return (
    <Modal
      open={open}
      onClose={saving ? undefined : onClose}
      title={title}
      subtitle="Метка появится на модели в этом месте"
      width="max-w-2xl"
      footer={
        <div className="flex gap-2">
          <button
            type="button"
            onClick={submit}
            disabled={saving || !canSave}
            className="flex-1 h-11 rounded-lg bg-[#ff453a] text-white text-sm font-semibold hover:opacity-90 transition disabled:opacity-40 inline-flex items-center justify-center gap-2"
          >
            {saving && <Spinner className="w-4 h-4" />}
            {saving ? 'Сохраняем…' : 'Оставить правку'}
          </button>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="h-11 px-4 rounded-lg border border-border text-silver text-sm hover:border-silver/50 transition disabled:opacity-40"
          >
            Отмена
          </button>
        </div>
      }
    >
      <div className="space-y-4">
        <div className="inline-flex items-center gap-2 text-[11px] text-silver bg-panelLight/60 border border-border rounded-full px-3 py-1.5">
          <MessageIcon className="w-3.5 h-3.5 text-[#ff453a]" />
          {partName ? `Деталь: ${partName}` : hasParts ? 'Вся сборка' : 'Вся модель'}
        </div>

        <label className="block">
          <span className="block text-[11px] uppercase tracking-wider text-muted mb-1.5">Что поправить</span>
          <textarea
            ref={textareaRef}
            value={text}
            onChange={(event) => setText(event.target.value)}
            readOnly={saving}
            onFocus={(event) => {
              const field = event.currentTarget
              if (focusTimer.current) window.clearTimeout(focusTimer.current)
              focusTimer.current = window.setTimeout(() => {
                if (document.activeElement === field) field.scrollIntoView({ block: 'center' })
              }, 280)
            }}
            rows={3}
            maxLength={4000}
            placeholder="Например: сделайте шинку тоньше на 0,4 мм и добавьте каст под камень…"
            className="w-full bg-bg border border-border rounded-lg px-3 py-2.5 text-base desktop:text-sm text-text placeholder:text-muted/60 outline-none focus:border-silver/60 transition resize-none"
          />
          <span className="block text-[10px] text-muted mt-1.5">
            Можно оставить только рисунок — без текста.
          </span>
        </label>

        <SketchPad key={padKey} value={sketch} onChange={setSketch} disabled={saving} />

        {!canSave && (
          <div className="text-[11px] text-muted">
            Добавьте текст или рисунок, чтобы сохранить правку.
          </div>
        )}
      </div>
    </Modal>
  )
}
