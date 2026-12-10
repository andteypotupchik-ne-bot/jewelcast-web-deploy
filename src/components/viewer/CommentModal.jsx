import { useEffect, useState } from 'react'
import Modal from '../ui/Modal'
import SketchPad from './SketchPad'
import { Spinner } from '../ui/Bits'

export default function CommentModal({ open, onClose, onSave, point, saving, title = 'Комментарий к модели' }) {
  const [text, setText] = useState('')
  const [sketch, setSketch] = useState(null)
  const [error, setError] = useState('')
  const [padKey, setPadKey] = useState(0)

  useEffect(() => {
    if (open) {
      setText('')
      setSketch(null)
      setError('')
      setPadKey((key) => key + 1)
    }
  }, [open])

  const submit = async () => {
    if (!text.trim() && !sketch) {
      setError('Добавьте текст или рисунок')
      return
    }
    setError('')
    await onSave?.({ text: text.trim(), sketch, point })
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
            disabled={saving}
            className="flex-1 h-11 rounded-lg bg-[#ff453a] text-white text-sm font-semibold hover:opacity-90 transition disabled:opacity-50 inline-flex items-center justify-center gap-2"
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
        <label className="block">
          <span className="block text-[11px] uppercase tracking-wider text-muted mb-1.5">Что поправить</span>
          <textarea
            value={text}
            onChange={(event) => setText(event.target.value)}
            rows={3}
            maxLength={4000}
            placeholder="Например: сделайте шинку тоньше на 0,4 мм и добавьте каст под камень…"
            className="w-full bg-bg border border-border rounded-lg px-3 py-2.5 text-sm text-text placeholder:text-muted/60 outline-none focus:border-silver/60 transition resize-none"
          />
        </label>
        <SketchPad key={padKey} value={sketch} onChange={setSketch} disabled={saving} />
        {error && <div className="text-xs text-danger">{error}</div>}
      </div>
    </Modal>
  )
}
