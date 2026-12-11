import { useEffect, useRef, useState } from 'react'
import Modal from './ui/Modal'
import { Spinner } from './ui/Bits'
import { api } from '../api'
import { prepareModelUpload } from '../upload'
import { UploadIcon, PlusIcon, TrashIcon } from './ui/icons'

export default function UploadModal({ open, onClose, onUploaded }) {
  const [prepared, setPrepared] = useState(null)
  const [pendingFile, setPendingFile] = useState(null)
  const [parts, setParts] = useState([])
  const [smoothing, setSmoothing] = useState(true)
  const [busy, setBusy] = useState(false)
  const [partsBusy, setPartsBusy] = useState(false)
  const [phase, setPhase] = useState('')
  const [error, setError] = useState('')
  const [dragging, setDragging] = useState(false)
  const mainInputRef = useRef(null)
  const partsInputRef = useRef(null)

  useEffect(() => {
    if (!open) {
      setPrepared(null)
      setPendingFile(null)
      setParts([])
      setSmoothing(true)
      setBusy(false)
      setPartsBusy(false)
      setPhase('')
      setError('')
      setDragging(false)
    }
  }, [open])

  const pickAssembly = async (file) => {
    if (!file) return
    setError('')
    setBusy(true)
    setPhase('Читаем сборку и считаем объём…')
    try {
      const data = await prepareModelUpload(file, { smoothing, withThumbnail: true })
      setPendingFile(file)
      setPrepared(data)
    } catch (err) {
      setError(err.message || 'Не удалось прочитать STL')
      setPrepared(null)
      setPendingFile(null)
    } finally {
      setBusy(false)
      setPhase('')
    }
  }

  const changeSmoothing = async (value) => {
    setSmoothing(value)
    if (!prepared || !pendingFile) return
    setBusy(true)
    setPhase('Обновляем превью…')
    setError('')
    try {
      const data = await prepareModelUpload(pendingFile, { smoothing: value, withThumbnail: true })
      data.name = prepared.name
      setPrepared(data)
    } catch (err) {
      setError(err.message || 'Не удалось обновить превью')
    } finally {
      setBusy(false)
      setPhase('')
    }
  }

  const addParts = async (files) => {
    const list = Array.from(files || []).filter((file) => file.name.toLowerCase().endsWith('.stl'))
    if (!list.length) return
    setPartsBusy(true)
    setError('')
    try {
      const added = []
      for (const file of list) {
        const data = await prepareModelUpload(file, { smoothing, withThumbnail: false })
        added.push({
          name: data.name,
          fileName: data.fileName,
          dataBase64: data.dataBase64,
          stats: data.stats,
          meshCheck: data.meshCheck,
        })
      }
      setParts((current) => [...current, ...added])
    } catch (err) {
      setError(err.message || 'Не удалось прочитать деталь')
    } finally {
      setPartsBusy(false)
    }
  }

  const upload = async () => {
    if (!prepared) return
    setBusy(true)
    setPhase(parts.length ? 'Загружаем сборку и детали…' : 'Загружаем модель в библиотеку…')
    setError('')
    try {
      const payload = {
        name: prepared.name,
        fileName: prepared.fileName,
        dataBase64: prepared.dataBase64,
        thumbnail: prepared.thumbnail,
        stats: prepared.stats,
        meshCheck: prepared.meshCheck,
        smoothing,
        parts,
      }
      const data = await api.uploadModel(payload)
      onUploaded?.(data.model)
      onClose?.()
    } catch (err) {
      setError(err.message || 'Не удалось загрузить модель')
    } finally {
      setBusy(false)
      setPhase('')
    }
  }

  const smoothingSwitch = (
    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-panelLight/40 border border-border rounded-xl p-3">
      <div>
        <div className="text-xs font-semibold text-text">Отображение граней</div>
        <div className="text-[11px] text-muted mt-0.5">Применяется ко всей сборке и всем деталям сразу</div>
      </div>
      <div className="flex items-center gap-0.5 bg-bg p-0.5 rounded-lg border border-border shrink-0">
        <button
          type="button"
          onClick={() => changeSmoothing(true)}
          className={`px-3 h-8 rounded-md text-[11px] transition-colors ${smoothing ? 'bg-silver text-bg font-semibold' : 'text-muted hover:text-silver'}`}
        >
          Сглаживание
        </button>
        <button
          type="button"
          onClick={() => changeSmoothing(false)}
          className={`px-3 h-8 rounded-md text-[11px] transition-colors ${!smoothing ? 'bg-silver text-bg font-semibold' : 'text-muted hover:text-silver'}`}
        >
          Острые грани
        </button>
      </div>
    </div>
  )

  return (
    <Modal
      open={open}
      onClose={busy ? undefined : onClose}
      title="Новая модель"
      subtitle="Сборка и детали в STL, до 200 МБ суммарно"
      width="max-w-2xl"
      footer={
        <div className="flex gap-2">
          <button
            type="button"
            onClick={upload}
            disabled={!prepared || busy || partsBusy}
            className="flex-1 h-11 rounded-lg bg-silver text-bg text-sm font-semibold hover:opacity-90 transition disabled:opacity-40 inline-flex items-center justify-center gap-2"
          >
            {busy && <Spinner className="w-4 h-4" />}
            {busy ? phase || 'Загрузка…' : `Добавить в библиотеку${parts.length ? ` · ${parts.length} дет.` : ''}`}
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
      <div className="space-y-4">
        {smoothingSwitch}

        {!prepared && (
          <div
            onDragOver={(event) => { event.preventDefault(); setDragging(true) }}
            onDragLeave={(event) => { event.preventDefault(); setDragging(false) }}
            onDrop={(event) => {
              event.preventDefault()
              setDragging(false)
              pickAssembly(event.dataTransfer.files?.[0])
            }}
            onClick={() => mainInputRef.current?.click()}
            className={`border-2 border-dashed rounded-xl min-h-[220px] flex flex-col items-center justify-center gap-3 cursor-pointer transition-colors ${
              dragging ? 'border-silver bg-silver/5' : 'border-border hover:border-silver/40'
            }`}
          >
            <div className="w-12 h-12 rounded-full bg-panelLight border border-border flex items-center justify-center text-silver">
              {busy ? <Spinner /> : <UploadIcon className="w-5 h-5" />}
            </div>
            <div className="text-center">
              <div className="text-sm font-semibold text-text">
                {busy ? phase : 'Перетащите STL сборки или нажмите'}
              </div>
              <div className="text-xs text-muted mt-1">Потом можно добавить отдельные детали</div>
            </div>
            <input
              ref={mainInputRef}
              type="file"
              accept=".stl"
              className="hidden"
              onChange={(event) => pickAssembly(event.target.files?.[0])}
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
                onClick={() => { setPrepared(null); setPendingFile(null); setParts([]); setError('') }}
                className="text-[11px] text-muted hover:text-silver underline underline-offset-2 transition-colors"
              >
                Выбрать другую сборку
              </button>
            </div>
          </div>
        )}

        {prepared && (
          <div className="border-t border-border pt-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="text-xs font-semibold text-text">Детали</div>
                <div className="text-[11px] text-muted mt-0.5">
                  Необязательно. Наверху просмотра появятся кнопки «Сборка», 1, 2, 3…
                </div>
              </div>
              <button
                type="button"
                onClick={() => partsInputRef.current?.click()}
                disabled={partsBusy || busy}
                className="h-8 px-3 rounded-lg border border-border text-[11px] text-silver hover:border-silver/50 transition inline-flex items-center gap-1.5 disabled:opacity-40 shrink-0"
              >
                {partsBusy ? <Spinner className="w-3.5 h-3.5" /> : <PlusIcon className="w-3.5 h-3.5" />}
                Добавить STL
              </button>
              <input
                ref={partsInputRef}
                type="file"
                accept=".stl"
                multiple
                className="hidden"
                onChange={(event) => { addParts(event.target.files); event.target.value = '' }}
              />
            </div>

            {parts.length === 0 ? (
              <div className="mt-3 text-[11px] text-muted border border-dashed border-border rounded-lg px-3 py-3">
                Если модель цельная — оставь только сборку.
              </div>
            ) : (
              <div className="mt-3 space-y-2">
                {parts.map((part, index) => (
                  <div key={`${part.fileName}-${index}`} className="flex items-center gap-3 bg-bg border border-border rounded-lg px-3 py-2">
                    <span className="w-6 h-6 rounded-md bg-panelLight border border-border text-[11px] font-bold text-silver flex items-center justify-center shrink-0">
                      {index + 1}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="text-xs text-text truncate">{part.name}</div>
                      <div className="text-[10px] text-muted">
                        {part.stats.volume.toFixed(0)} мм³ · {part.stats.polygons.toLocaleString('ru-RU')} полигонов
                        {!part.meshCheck.isWatertight && <span className="text-danger"> · {part.meshCheck.openEdges} дыр</span>}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setParts((current) => current.filter((_, i) => i !== index))}
                      className="w-8 h-8 rounded-lg text-muted hover:text-danger hover:bg-danger/10 transition flex items-center justify-center shrink-0"
                      title="Убрать деталь"
                    >
                      <TrashIcon className="w-4 h-4" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {error && (
          <div className="text-xs text-danger bg-danger/10 border border-danger/30 rounded-lg px-3 py-2">{error}</div>
        )}
      </div>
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
