import { useEffect, useRef, useState } from 'react'
import Modal from './ui/Modal'
import { Spinner } from './ui/Bits'
import { api } from '../api'
import { prepareModelUpload } from '../upload'
import { UploadIcon } from './ui/icons'

export default function UploadModal({ open, onClose, onUploaded }) {
  const [prepared, setPrepared] = useState(null)
  const [busy, setBusy] = useState(false)
  const [phase, setPhase] = useState('')
  const [error, setError] = useState('')
  const [dragging, setDragging] = useState(false)
  const inputRef = useRef(null)

  useEffect(() => {
    if (!open) {
      setPrepared(null)
      setBusy(false)
      setPhase('')
      setError('')
      setDragging(false)
    }
  }, [open])

  const pick = async (file) => {
    if (!file) return
    setError('')
    setBusy(true)
    setPhase('Читаем геометрию и считаем объём…')
    try {
      const data = await prepareModelUpload(file)
      setPrepared(data)
    } catch (err) {
      setError(err.message || 'Не удалось прочитать STL')
      setPrepared(null)
    } finally {
      setBusy(false)
      setPhase('')
    }
  }

  const upload = async () => {
    if (!prepared) return
    setBusy(true)
    setPhase('Загружаем модель в библиотеку…')
    setError('')
    try {
      const data = await api.uploadModel(prepared)
      onUploaded?.(data.model)
      onClose?.()
    } catch (err) {
      setError(err.message || 'Не удалось загрузить модель')
    } finally {
      setBusy(false)
      setPhase('')
    }
  }

  return (
    <Modal
      open={open}
      onClose={busy ? undefined : onClose}
      title="Новая модель"
      subtitle="STL-файл, до 150 МБ"
      width="max-w-2xl"
      footer={
        <div className="flex gap-2">
          <button
            type="button"
            onClick={upload}
            disabled={!prepared || busy}
            className="flex-1 h-11 rounded-lg bg-silver text-bg text-sm font-semibold hover:opacity-90 transition disabled:opacity-40 inline-flex items-center justify-center gap-2"
          >
            {busy && <Spinner className="w-4 h-4" />}
            {busy ? phase || 'Загрузка…' : 'Добавить в библиотеку'}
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
      {!prepared && (
        <div
          onDragOver={(event) => { event.preventDefault(); setDragging(true) }}
          onDragLeave={(event) => { event.preventDefault(); setDragging(false) }}
          onDrop={(event) => {
            event.preventDefault()
            setDragging(false)
            pick(event.dataTransfer.files?.[0])
          }}
          onClick={() => inputRef.current?.click()}
          className={`border-2 border-dashed rounded-xl min-h-[260px] flex flex-col items-center justify-center gap-3 cursor-pointer transition-colors ${
            dragging ? 'border-silver bg-silver/5' : 'border-border hover:border-silver/40'
          }`}
        >
          <div className="w-12 h-12 rounded-full bg-panelLight border border-border flex items-center justify-center text-silver">
            {busy ? <Spinner /> : <UploadIcon className="w-5 h-5" />}
          </div>
          <div className="text-center">
            <div className="text-sm font-semibold text-text">
              {busy ? phase : 'Перетащите STL или нажмите'}
            </div>
            <div className="text-xs text-muted mt-1">Объём, габариты и герметичность посчитаем сами</div>
          </div>
          <input
            ref={inputRef}
            type="file"
            accept=".stl"
            className="hidden"
            onChange={(event) => pick(event.target.files?.[0])}
          />
        </div>
      )}

      {prepared && (
        <div className="grid md:grid-cols-[220px_1fr] gap-5">
          <div className="bg-bg border border-border rounded-xl overflow-hidden aspect-[4/3] md:aspect-square flex items-center justify-center">
            {prepared.thumbnail ? (
              <img src={prepared.thumbnail} alt={prepared.name} className="w-full h-full object-contain p-2" />
            ) : (
              <div className="text-muted text-xs">Без превью</div>
            )}
          </div>
          <div className="space-y-3">
            <label className="block">
              <span className="block text-[11px] uppercase tracking-wider text-muted mb-1.5">Название модели</span>
              <input
                value={prepared.name}
                onChange={(event) => setPrepared({ ...prepared, name: event.target.value })}
                className="w-full h-10 bg-bg border border-border rounded-lg px-3 text-sm text-text outline-none focus:border-silver/60 transition"
                maxLength={160}
              />
            </label>
            <div className="grid grid-cols-2 gap-2 text-xs">
              <Stat label="Объём" value={`${prepared.stats.volume.toFixed(1)} мм³`} />
              <Stat label="Полигоны" value={prepared.stats.polygons.toLocaleString('ru-RU')} />
              <Stat
                label="Габариты"
                value={`${prepared.stats.bbox.x.toFixed(0)} × ${prepared.stats.bbox.y.toFixed(0)} × ${prepared.stats.bbox.z.toFixed(0)}`}
              />
              <Stat
                label="Сетка"
                value={prepared.meshCheck.isWatertight ? 'герметична' : `${prepared.meshCheck.openEdges} дыр`}
                danger={!prepared.meshCheck.isWatertight}
              />
            </div>
            <button
              type="button"
              onClick={() => { setPrepared(null); setError('') }}
              className="text-[11px] text-muted hover:text-silver underline underline-offset-2 transition-colors"
            >
              Выбрать другой файл
            </button>
          </div>
        </div>
      )}

      {error && (
        <div className="mt-4 text-xs text-danger bg-danger/10 border border-danger/30 rounded-lg px-3 py-2">{error}</div>
      )}
    </Modal>
  )
}

function Stat({ label, value, danger }) {
  return (
    <div className="bg-bg border border-border rounded-lg px-2.5 py-2">
      <div className="text-[10px] uppercase tracking-wide text-muted">{label}</div>
      <div className={`text-xs font-semibold mt-0.5 ${danger ? 'text-danger' : 'text-silver'}`}>{value}</div>
    </div>
  )
}
