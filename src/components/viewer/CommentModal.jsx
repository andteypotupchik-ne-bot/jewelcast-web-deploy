import { useEffect, useRef, useState } from 'react'
import Modal from '../ui/Modal'
import SketchPad from './SketchPad'
import { Spinner } from '../ui/Bits'
import { MessageIcon } from '../ui/icons'

const QUICK_PHRASES = ['Толще', 'Тоньше', 'Убрать элемент', 'Добавить камень', 'Увеличить', 'Уменьшить']

const isFinePointer = () => (
  typeof window !== 'undefined' && Boolean(window.matchMedia?.('(pointer: fine)').matches)
)

function formatCoordinate(value) {
  const number = Number(value)
  return Number.isFinite(number) ? number.toFixed(1) : '0.0'
}

export default function CommentModal({ open, onClose, onSave, point, saving, title = 'Комментарий к модели', partName = '', hasParts = false }) {
  const [text, setText] = useState('')
  const [sketch, setSketch] = useState(null)
  const [padKey, setPadKey] = useState(0)
  const [wasOpen, setWasOpen] = useState(open)
  const [confirmClose, setConfirmClose] = useState(false)
  const submitLock = useRef(false)
  const focusTimer = useRef(null)
  const textareaRef = useRef(null)

  if (open !== wasOpen) {
    setWasOpen(open)
    setConfirmClose(false)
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

  const dirty = Boolean(text.trim() || sketch)
  const canSave = dirty
  const hasPoint = Boolean(point) && ['x', 'y', 'z'].every((axis) => Number.isFinite(Number(point[axis])))

  const requestClose = () => {
    if (saving) return
    if (confirmClose) {
      setConfirmClose(false)
      return
    }
    if (dirty) {
      setConfirmClose(true)
      return
    }
    onClose?.()
  }

  const discardAndClose = () => {
    if (saving) return
    setConfirmClose(false)
    setText('')
    setSketch(null)
    setPadKey((key) => key + 1)
    onClose?.()
  }

  const appendPhrase = (phrase) => {
    if (saving) return
    setConfirmClose(false)
    setText((current) => {
      const base = current.replace(/[ \t]+$/, '')
      let next
      if (!base) next = phrase
      else if (current.endsWith('\n')) next = `${current}${phrase}`
      else if (/[.!?…,;:]$/.test(base)) next = `${base} ${phrase}`
      else next = `${base}. ${phrase}`
      return next.slice(0, 4000)
    })
    window.requestAnimationFrame(() => {
      const field = textareaRef.current
      if (!field) return
      try {
        field.focus({ preventScroll: true })
      } catch {
        field.focus()
      }
    })
  }

  const submit = async () => {
    if (!canSave || saving || submitLock.current) return
    submitLock.current = true
    try {
      const result = await onSave?.({ text: text.trim(), sketch, point })
      if (result === false) return
      setConfirmClose(false)
    } catch {
      // Ошибку показывает родитель; черновик правки сохраняем.
    } finally {
      submitLock.current = false
    }
  }

  return (
    <Modal
      open={open}
      onClose={saving ? undefined : requestClose}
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
            onClick={requestClose}
            disabled={saving}
            className="h-11 px-4 rounded-lg border border-border text-silver text-sm hover:border-silver/50 transition disabled:opacity-40"
          >
            Отмена
          </button>
        </div>
      }
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex items-center gap-2 text-[11px] text-silver bg-panelLight/60 border border-border rounded-full px-3 py-1.5">
            <MessageIcon className="w-3.5 h-3.5 text-[#ff453a]" />
            {partName ? `Деталь: ${partName}` : hasParts ? 'Вся сборка' : 'Вся модель'}
          </div>
          {hasPoint && (
            <div
              className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-border bg-bg/60 px-3 py-1.5 text-[11px] text-muted"
              title={`x: ${formatCoordinate(point.x)}, y: ${formatCoordinate(point.y)}, z: ${formatCoordinate(point.z)} мм`}
            >
              <span className="w-1.5 h-1.5 rounded-full bg-[#ff453a] shrink-0" />
              <span className="truncate">
                Точка: {formatCoordinate(point.x)}; {formatCoordinate(point.y)}; {formatCoordinate(point.z)} мм
              </span>
            </div>
          )}
        </div>

        <div>
          <div className="text-[11px] uppercase tracking-wider text-muted mb-1.5">Быстрые фразы</div>
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Быстрые фразы для правки">
            {QUICK_PHRASES.map((phrase) => (
              <button
                key={phrase}
                type="button"
                disabled={saving}
                onClick={() => appendPhrase(phrase)}
                className="min-h-11 px-3 rounded-full border border-border bg-panelLight/40 text-xs desktop:text-[11px] text-silver hover:border-silver/50 hover:bg-panelLight transition-colors disabled:opacity-40"
              >
                {phrase}
              </button>
            ))}
          </div>
        </div>

        <label className="block">
          <span className="block text-[11px] uppercase tracking-wider text-muted mb-1.5">Что поправить</span>
          <textarea
            ref={textareaRef}
            value={text}
            onChange={(event) => {
              setText(event.target.value)
              if (confirmClose) setConfirmClose(false)
            }}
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

        <SketchPad key={padKey} value={sketch} onChange={(next) => { setSketch(next); if (confirmClose) setConfirmClose(false) }} disabled={saving} />

        {!canSave && (
          <div className="text-[11px] text-muted">
            Добавьте текст или рисунок, чтобы сохранить правку.
          </div>
        )}

        {confirmClose && (
          <div
            role="alertdialog"
            aria-label="Закрыть окно без сохранения?"
            className="rounded-xl border border-amber-400/35 bg-amber-400/10 p-3 space-y-2.5"
          >
            <div className="text-xs text-amber-100 leading-relaxed">
              Черновик правки не сохранён. Закрыть окно без сохранения?
            </div>
            <div className="flex flex-col-reverse sm:flex-row gap-2">
              <button
                type="button"
                onClick={discardAndClose}
                disabled={saving}
                className="h-11 px-4 rounded-lg bg-danger text-white text-xs font-semibold hover:opacity-90 transition disabled:opacity-40"
              >
                Закрыть без сохранения
              </button>
              <button
                type="button"
                onClick={() => {
                  setConfirmClose(false)
                  const field = textareaRef.current
                  if (field) {
                    try {
                      field.focus({ preventScroll: true })
                    } catch {
                      field.focus()
                    }
                  }
                }}
                className="h-11 px-4 rounded-lg border border-border text-silver text-xs font-medium hover:border-silver/50 transition"
              >
                Продолжить редактирование
              </button>
            </div>
          </div>
        )}
      </div>
    </Modal>
  )
}
