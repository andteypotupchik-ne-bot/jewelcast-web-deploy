import { useEffect, useRef, useState } from 'react'
import Modal from './ui/Modal'
import { Spinner } from './ui/Bits'
import { api } from '../api'
import {
  prepareModelUpload,
  fileToBase64,
  MAX_MODEL_TOTAL_BYTES,
  MAX_MODEL_PARTS,
} from '../upload'
import { UploadIcon, PlusIcon, TrashIcon } from './ui/icons'

function isStlFile(file) {
  return typeof file?.name === 'string' && file.name.toLowerCase().endsWith('.stl')
}

function describeRequestError(error, fallback) {
  const message = typeof error?.message === 'string' ? error.message.trim() : ''
  const status = Number(error?.status)
  const hasServerMessage = message && message !== 'Что-то пошло не так' && message !== 'Ошибка запроса'
  if (status === 403) return hasServerMessage ? message : 'Недостаточно прав для этого действия'
  if (status === 429) return hasServerMessage ? message : 'Слишком много запросов. Попробуйте позже.'
  if (status === 401) return hasServerMessage ? message : 'Сессия истекла — войдите заново'
  if (!status && (error instanceof TypeError || /failed to fetch|networkerror|network request failed|load failed/i.test(message))) {
    return 'Нет связи с сервером. Проверьте подключение и попробуйте ещё раз.'
  }
  return message || fallback
}

export default function UploadModal({ open, onClose, onUploaded }) {
  const [prepared, setPrepared] = useState(null)
  const [parts, setParts] = useState([])
  const [busy, setBusy] = useState(false)
  const [partsBusy, setPartsBusy] = useState(false)
  const [phase, setPhase] = useState('')
  const [error, setError] = useState('')
  const [dragging, setDragging] = useState(false)
  const [directUpload, setDirectUpload] = useState(null)
  const [configError, setConfigError] = useState('')
  const [configAttempt, setConfigAttempt] = useState(0)
  const mainInputRef = useRef(null)
  const partsInputRef = useRef(null)
  const aliveRef = useRef(true)
  const openRef = useRef(open)
  const pickLockRef = useRef(false)
  const partsLockRef = useRef(false)
  const uploadLockRef = useRef(false)
  const pickSeqRef = useRef(0)
  const partsSeqRef = useRef(0)
  const uploadSeqRef = useRef(0)

  useEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
    }
  }, [])

  useEffect(() => {
    openRef.current = open
    if (!open) {
      pickSeqRef.current += 1
      partsSeqRef.current += 1
      uploadSeqRef.current += 1
      pickLockRef.current = false
      partsLockRef.current = false
      uploadLockRef.current = false
      setPrepared(null)
      setParts([])
      setBusy(false)
      setPartsBusy(false)
      setPhase('')
      setError('')
      setDragging(false)
    }
  }, [open])

  useEffect(() => {
    if (!open) return undefined
    let alive = true
    setDirectUpload(null)
    setConfigError('')
    api.getConfig()
      .then((data) => {
        if (!alive) return
        setDirectUpload(Boolean(data?.uploads?.direct))
      })
      .catch((err) => {
        if (!alive) return
        setDirectUpload(null)
        setConfigError(describeRequestError(err, 'Не удалось проверить хранилище загрузок'))
      })
    return () => {
      alive = false
    }
  }, [open, configAttempt])

  const pickAssembly = async (file) => {
    if (!file || pickLockRef.current || partsLockRef.current || uploadLockRef.current) return
    const seq = ++pickSeqRef.current
    pickLockRef.current = true
    setError('')
    setBusy(true)
    setPhase('Читаем сборку и считаем объём…')
    try {
      const data = await prepareModelUpload(file, { withThumbnail: true })
      if (!aliveRef.current || !openRef.current || seq !== pickSeqRef.current) return
      setPrepared(data)
    } catch (err) {
      if (!aliveRef.current || !openRef.current || seq !== pickSeqRef.current) return
      setError(describeRequestError(err, 'Не удалось прочитать STL'))
      setPrepared(null)
    } finally {
      if (seq === pickSeqRef.current) {
        pickLockRef.current = false
        if (aliveRef.current && openRef.current) {
          setBusy(false)
          setPhase('')
        }
      }
    }
  }

  const addParts = async (files) => {
    if (partsLockRef.current || pickLockRef.current || uploadLockRef.current) return
    const all = Array.from(files || [])
    if (!all.length) return
    const list = all.filter(isStlFile)
    if (!list.length) {
      setError('Поддерживаются только STL-файлы')
      return
    }
    if (parts.length + list.length > MAX_MODEL_PARTS) {
      setError(`Слишком много деталей: максимум ${MAX_MODEL_PARTS}`)
      return
    }
    const totalBytes = (prepared?.file?.size || 0)
      + parts.reduce((sum, part) => sum + (part.file?.size || 0), 0)
      + list.reduce((sum, file) => sum + (file.size || 0), 0)
    if (totalBytes > MAX_MODEL_TOTAL_BYTES) {
      setError('Суммарный размер сборки и деталей больше 200 МБ')
      return
    }
    const seq = ++partsSeqRef.current
    partsLockRef.current = true
    setPartsBusy(true)
    setError('')
    const added = []
    const failed = all
      .filter((file) => !isStlFile(file))
      .map((file) => `${file?.name || 'файл'}: поддерживаются только STL-файлы`)
    try {
      for (const file of list) {
        if (!aliveRef.current || !openRef.current || seq !== partsSeqRef.current) return
        try {
          const data = await prepareModelUpload(file, { withThumbnail: false })
          added.push({
            name: data.name,
            fileName: data.fileName,
            file: data.file,
            stats: data.stats,
            meshCheck: data.meshCheck,
          })
        } catch (err) {
          failed.push(`${file.name || 'файл'}: ${err?.message || 'не удалось прочитать'}`)
        }
      }
      if (!aliveRef.current || !openRef.current || seq !== partsSeqRef.current) return
      if (added.length) setParts((current) => [...current, ...added])
      if (failed.length) {
        setError(failed.length === 1
          ? `Не удалось добавить деталь ${failed[0]}`
          : `Не удалось добавить детали: ${failed.join('; ')}`)
      }
    } finally {
      if (seq === partsSeqRef.current) {
        partsLockRef.current = false
        if (aliveRef.current && openRef.current) setPartsBusy(false)
      }
    }
  }

  const upload = async () => {
    if (!prepared || uploadLockRef.current || pickLockRef.current || partsLockRef.current) return
    if (directUpload === null) {
      setError(configError || 'Подождите секунду — проверяем хранилище загрузок')
      return
    }
    const selected = prepared
    const selectedParts = parts
    const totalBytes = (selected.file?.size || 0)
      + selectedParts.reduce((sum, part) => sum + (part.file?.size || 0), 0)
    if (totalBytes > MAX_MODEL_TOTAL_BYTES) {
      setError('Суммарный размер сборки и деталей больше 200 МБ')
      return
    }
    const seq = ++uploadSeqRef.current
    uploadLockRef.current = true
    const stillCurrent = () => aliveRef.current && openRef.current && seq === uploadSeqRef.current
    setBusy(true)
    setPhase(selectedParts.length ? 'Загружаем сборку и детали…' : 'Загружаем модель в библиотеку…')
    setError('')
    try {
      let payload
      if (directUpload) {
        const uploadDirectFile = async (file, fileName) => {
          if (stillCurrent()) setPhase(`Загружаем ${fileName} в хранилище…`)
          const presigned = await api.presignUpload({ fileName, size: file.size })
          const response = await fetch(presigned.uploadUrl, {
            method: presigned.method || 'PUT',
            headers: presigned.headers || { 'Content-Type': 'model/stl' },
            body: file,
          })
          if (!response.ok) throw new Error(`Не удалось загрузить ${fileName} в хранилище (${response.status})`)
          return presigned.key
        }
        const directKey = await uploadDirectFile(selected.file, selected.fileName)
        if (!stillCurrent()) return
        const directParts = []
        for (const part of selectedParts) {
          if (!stillCurrent()) return
          const storedKey = await uploadDirectFile(part.file, part.fileName)
          directParts.push({
            name: part.name,
            fileName: part.fileName,
            storedKey,
            stats: part.stats,
            meshCheck: part.meshCheck,
          })
        }
        payload = {
          name: selected.name,
          fileName: selected.fileName,
          directKey,
          thumbnail: selected.thumbnail,
          stats: selected.stats,
          meshCheck: selected.meshCheck,
          parts: directParts,
        }
      } else {
        if (stillCurrent()) setPhase('Кодируем файлы…')
        const partsPayload = []
        for (const part of selectedParts) {
          if (!stillCurrent()) return
          partsPayload.push({
            name: part.name,
            fileName: part.fileName,
            dataBase64: await fileToBase64(part.file),
            stats: part.stats,
            meshCheck: part.meshCheck,
          })
        }
        if (!stillCurrent()) return
        payload = {
          name: selected.name,
          fileName: selected.fileName,
          dataBase64: await fileToBase64(selected.file),
          thumbnail: selected.thumbnail,
          stats: selected.stats,
          meshCheck: selected.meshCheck,
          parts: partsPayload,
        }
      }
      if (!stillCurrent()) return
      const data = await api.uploadModel(payload)
      if (aliveRef.current && data?.model) onUploaded?.(data.model)
      if (stillCurrent()) onClose?.()
    } catch (err) {
      if (stillCurrent()) setError(describeRequestError(err, 'Не удалось загрузить модель'))
    } finally {
      if (seq === uploadSeqRef.current) {
        uploadLockRef.current = false
        if (aliveRef.current && openRef.current) {
          setBusy(false)
          setPhase('')
        }
      }
    }
  }

  const smoothingNote = (
    <div className="flex items-start gap-3 bg-panelLight/40 border border-border rounded-xl p-3">
      <div className="w-2 h-2 rounded-full bg-silver mt-1.5 shrink-0" />
      <div>
        <div className="text-xs font-semibold text-text">Сглаживание автоматическое</div>
        <div className="text-[11px] text-muted mt-0.5 leading-relaxed">
          По углу между гранями: сфера и кольцо будут плавными, камни, коробка и другие
          острые рёбра останутся гранёными. Для всей сборки и деталей сразу.
        </div>
      </div>
    </div>
  )

  return (
    <Modal
      open={open}
      onClose={busy ? undefined : onClose}
      title="Новая модель"
      subtitle="Сборка и детали в STL: файл до 150 МБ, суммарно до 200 МБ"
      width="max-w-2xl"
      footer={
        <div className="flex gap-2">
          <button
            type="button"
            onClick={upload}
            disabled={!prepared || busy || partsBusy || directUpload === null}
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
        {smoothingNote}

        {configError && (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-danger/30 bg-danger/10 px-3.5 py-2.5 text-xs text-danger leading-relaxed">
            <span className="min-w-0 flex-1">{configError}. Без проверки хранилища большие файлы могут не загрузиться.</span>
            <button
              type="button"
              onClick={() => setConfigAttempt((value) => value + 1)}
              disabled={busy}
              className="h-11 desktop:h-9 px-3 rounded-lg border border-border bg-bg/40 text-xs text-silver hover:border-silver/50 transition disabled:opacity-40 shrink-0"
            >
              Повторить
            </button>
          </div>
        )}

        {!prepared && (
          <div
            role="button"
            tabIndex={0}
            aria-label="Выбрать STL сборки"
            aria-busy={busy}
            onDragOver={(event) => { event.preventDefault(); if (!busy) setDragging(true) }}
            onDragLeave={(event) => {
              event.preventDefault()
              const next = event.relatedTarget
              if (!(next instanceof Node) || !event.currentTarget.contains(next)) setDragging(false)
            }}
            onDrop={(event) => {
              event.preventDefault()
              setDragging(false)
              if (!busy) pickAssembly(event.dataTransfer.files?.[0])
            }}
            onClick={() => { if (!busy) mainInputRef.current?.click() }}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' && event.key !== ' ') return
              event.preventDefault()
              if (!busy) mainInputRef.current?.click()
            }}
            className={`border-2 border-dashed rounded-xl min-h-[220px] flex flex-col items-center justify-center gap-3 cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-silver/50 ${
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
              onChange={(event) => {
                const file = event.target.files?.[0]
                event.target.value = ''
                pickAssembly(file)
              }}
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
                  disabled={busy}
                  className="w-full h-11 desktop:h-10 bg-bg border border-border rounded-lg px-3 text-base desktop:text-sm text-text outline-none focus:border-silver/60 transition disabled:opacity-50"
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
                onClick={() => { setPrepared(null); setParts([]); setError('') }}
                disabled={busy || partsBusy}
                className="min-h-11 desktop:min-h-6 inline-flex items-center text-xs desktop:text-[11px] text-muted hover:text-silver underline underline-offset-2 transition-colors disabled:opacity-40"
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
                className="h-11 desktop:h-8 px-3 rounded-lg border border-border text-xs desktop:text-[11px] text-silver hover:border-silver/50 transition inline-flex items-center gap-1.5 disabled:opacity-40 shrink-0"
              >
                {partsBusy ? <Spinner className="w-3.5 h-3.5" /> : <PlusIcon className="w-3.5 h-3.5" />}
                Добавить STL
              </button>
              <input
                ref={partsInputRef}
                type="file"
                accept=".stl"
                multiple
                disabled={partsBusy || busy}
                className="hidden"
                onChange={(event) => {
                  const files = Array.from(event.target.files || [])
                  event.target.value = ''
                  addParts(files)
                }}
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
                      disabled={busy || partsBusy}
                      className="w-11 h-11 desktop:w-8 desktop:h-8 rounded-lg text-muted hover:text-danger hover:bg-danger/10 transition flex items-center justify-center shrink-0 disabled:opacity-40"
                      title="Убрать деталь"
                      aria-label="Убрать деталь"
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
          <div role="alert" className="text-xs text-danger bg-danger/10 border border-danger/30 rounded-lg px-3 py-2">{error}</div>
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
