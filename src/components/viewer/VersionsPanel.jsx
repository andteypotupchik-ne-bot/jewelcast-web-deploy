import { useEffect, useRef, useState } from 'react'
import { api, formatBytes, formatDate } from '../../api'
import { summarizeDfm } from '../../dfm'
import { calculateWeight } from '../../utils'
import {
  MAX_FILE_BYTES,
  fileToBase64,
  prepareModelUpload,
  uploadFileWithProgress,
} from '../../upload'
import {
  extractModelComponents,
  isConvertibleModelFile,
  isSupportedModelFile,
  MODEL_ACCEPT,
  MODEL_FORMATS_LABEL,
  UNSUPPORTED_MODEL_MESSAGE,
} from '../../components3d'
import Modal from '../ui/Modal'
import { Spinner } from '../ui/Bits'
import { PlusIcon, TrashIcon, EyeIcon, UploadIcon, ClockIcon } from '../ui/icons'

export const MAX_MODEL_VERSIONS = 20

function versionNumberLabel(model) {
  const count = Array.isArray(model?.versions) ? model.versions.length : 0
  return `Версия ${count + 1}`
}

function dfmSummaryText(meshCheck) {
  const dfm = summarizeDfm(meshCheck)
  if (!dfm.known) return ''
  const parts = []
  parts.push(`Стенка от ${dfm.minWallThickness != null ? `${dfm.minWallThickness.toFixed(2)} мм` : '—'}`)
  parts.push(`<0,5 мм: ${dfm.thinAreaPercent.toFixed(1)}%`)
  if (dfm.selfIntersections > 0) parts.push(`пересечений: ${dfm.selfIntersections}`)
  if (dfm.invertedNormals) parts.push('нормали вывернуты')
  return parts.join(' · ')
}

function VersionCard({
  version,
  isCurrent,
  isViewing,
  isCompared,
  compareMode,
  demoReadOnly,
  busy,
  onView,
  onCompare,
  onDelete,
}) {
  const stats = version.stats || {}
  const volumeCm3 = Number(stats.volume) > 0 ? Number(stats.volume) / 1000 : null
  const polygons = Number(stats.polygons) || 0
  const dfmText = dfmSummaryText(version.meshCheck)
  const created = formatDate(version.createdAt || version.savedAt || '')

  const badge = isCurrent
    ? { text: 'Текущая', cls: 'border-emerald-400/35 bg-emerald-400/10 text-emerald-200' }
    : isCompared
      ? { text: 'Было', cls: 'border-amber-400/40 bg-amber-400/10 text-amber-200' }
      : { text: 'История', cls: 'border-border bg-bg text-muted' }

  return (
    <li
      className={`rounded-xl border px-3 py-2.5 transition-colors ${
        isCompared
          ? 'border-amber-400/45 bg-amber-400/5'
          : isViewing
            ? 'border-sky-400/45 bg-sky-400/5'
            : 'border-border bg-bg/60'
      }`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="text-sm font-semibold text-white leading-snug break-words">{version.label || 'Версия'}</div>
          {version.note ? (
            <div className="mt-1 text-[11px] leading-relaxed text-silver/85 whitespace-pre-line break-words">{version.note}</div>
          ) : null}
        </div>
        <span className={`shrink-0 inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-medium ${badge.cls}`}>
          {badge.text}
        </span>
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[10px] text-muted tabular-nums">
        {created ? <span>{created}</span> : null}
        {version.size ? <span>{formatBytes(version.size)}</span> : null}
        {volumeCm3 != null ? <span>{volumeCm3.toLocaleString('ru-RU', { maximumFractionDigits: 2 })} см³</span> : null}
        {polygons ? <span>{polygons.toLocaleString('ru-RU')} треуг.</span> : null}
        {Number(version.partsCount) > 0 ? <span>деталей: {version.partsCount}</span> : null}
        {version.hasStones ? <span>с камнями</span> : null}
      </div>
      {dfmText ? (
        <div className="mt-1 text-[10px] leading-relaxed text-muted/90">{dfmText}</div>
      ) : null}
      {version.fileName ? (
        <div className="mt-1 text-[10px] text-muted/70 truncate" title={version.fileName}>{version.fileName}</div>
      ) : null}

      {(!isCurrent || compareMode) && (
        <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
          {!isCurrent && (
            <button
              type="button"
              onClick={() => onView?.(isViewing ? '' : version.id)}
              disabled={busy}
              className={`min-h-11 h-11 desktop:min-h-9 desktop:h-9 px-3 rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 transition disabled:opacity-50 ${
                isViewing
                  ? 'border-sky-400/50 bg-sky-400/10 text-sky-100'
                  : 'border-border text-silver hover:border-silver/50 hover:text-white'
              }`}
            >
              <EyeIcon className="w-3.5 h-3.5 shrink-0" />
              {isViewing ? 'Открыта' : 'Открыть'}
            </button>
          )}
          {!isCurrent && (
            <button
              type="button"
              onClick={() => onCompare?.(isCompared ? '' : version.id)}
              disabled={busy}
              className={`min-h-11 h-11 desktop:min-h-9 desktop:h-9 px-3 rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 transition disabled:opacity-50 ${
                isCompared
                  ? 'border-amber-400/55 bg-amber-400/10 text-amber-100'
                  : 'border-border text-silver hover:border-silver/50 hover:text-white'
              }`}
            >
              <span className="w-2 h-2 rounded-full bg-amber-400 shrink-0" aria-hidden="true" />
              {isCompared ? 'В сравнении' : 'Сравнить'}
            </button>
          )}
          {!isCurrent && !demoReadOnly && (
            <button
              type="button"
              onClick={() => onDelete?.(version)}
              disabled={busy}
              title="Удалить версию"
              aria-label={`Удалить версию ${version.label || ''}`}
              className="ml-auto w-11 h-11 desktop:w-9 desktop:h-9 rounded-lg border border-border text-muted hover:text-danger hover:border-danger/40 inline-flex items-center justify-center transition disabled:opacity-50"
            >
              {busy ? <Spinner className="w-3.5 h-3.5" /> : <TrashIcon className="w-4 h-4" />}
            </button>
          )}
        </div>
      )}
    </li>
  )
}

export function VersionsPanel({
  model,
  viewVersionId = '',
  compareVersionId = '',
  isHistorical = false,
  demoReadOnly = false,
  busyVersionId = '',
  onView,
  onCompare,
  onDelete,
  onUpload,
}) {
  const versions = Array.isArray(model?.versions) ? model.versions : []
  const currentId = model?.currentVersionId || 'current'
  const limitReached = versions.length >= MAX_MODEL_VERSIONS
  const compareVersion = compareVersionId ? versions.find((item) => item.id === compareVersionId) : null
  const historicalVersion = isHistorical ? versions.find((item) => item.id === viewVersionId) : null
  const currentLabel = model?.versionLabel || versions.find((item) => item.isCurrent)?.label || 'Текущая версия'

  return (
    <div className="p-3.5 space-y-3">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="text-sm font-semibold text-white">Версии модели</div>
          <div className="mt-0.5 text-[11px] text-muted leading-relaxed">
            История изменений внутри одной ссылки · {versions.length} из {MAX_MODEL_VERSIONS}
          </div>
        </div>
        <span className="shrink-0 inline-flex items-center gap-1 rounded-full border border-border bg-bg px-2 py-0.5 text-[10px] text-muted">
          <ClockIcon className="w-3 h-3" />
          {versions.length}/{MAX_MODEL_VERSIONS}
        </span>
      </div>

      <button
        type="button"
        onClick={onUpload}
        disabled={demoReadOnly || limitReached}
        className="w-full min-h-11 h-11 rounded-xl bg-silver text-bg text-sm font-semibold inline-flex items-center justify-center gap-2 hover:opacity-90 transition disabled:opacity-45 disabled:cursor-not-allowed"
      >
        <PlusIcon className="w-4 h-4" />
        Загрузить новую версию
      </button>
      {demoReadOnly && (
        <div className="text-[11px] text-muted leading-relaxed">
          В демо-режиме загрузка новых версий недоступна — можно смотреть историю и сравнивать «Было / Стало».
        </div>
      )}
      {limitReached && !demoReadOnly && (
        <div className="text-[11px] text-amber-200/90 leading-relaxed">
          Достигнут лимит {MAX_MODEL_VERSIONS} версий. Удалите старую версию, чтобы загрузить новую.
        </div>
      )}

      {historicalVersion && (
        <div className="rounded-xl border border-sky-400/35 bg-sky-400/10 px-3 py-2 text-[11px] leading-relaxed text-sky-100">
          <div className="flex items-start gap-2">
            <EyeIcon className="w-3.5 h-3.5 mt-0.5 shrink-0" />
            <div className="flex-1 min-w-0">
              Открыта историческая версия «{historicalVersion.label}». Правки и аннотации относятся к текущей версии.
            </div>
          </div>
          <button
            type="button"
            onClick={() => onView?.('')}
            className="mt-2 min-h-11 h-11 desktop:min-h-9 desktop:h-9 px-3 rounded-lg border border-sky-400/40 text-sky-100 text-xs font-medium hover:bg-sky-400/10 transition"
          >
            Вернуться к текущей версии
          </button>
        </div>
      )}

      {compareVersion && (
        <div className="rounded-xl border border-amber-400/35 bg-amber-400/10 px-3 py-2 text-[11px] leading-relaxed text-amber-100">
          <div className="flex items-start gap-2">
            <span className="mt-1 w-2 h-2 rounded-full bg-amber-400 shrink-0" aria-hidden="true" />
            <div className="flex-1 min-w-0">
              Сравнение «Было / Стало»: «{compareVersion.label}» (было) ↔ «{currentLabel}» (стало). Управляйте наложением ползунком в окне просмотра.
            </div>
          </div>
          <button
            type="button"
            onClick={() => onCompare?.('')}
            className="mt-2 min-h-11 h-11 desktop:min-h-9 desktop:h-9 px-3 rounded-lg border border-amber-400/45 text-amber-100 text-xs font-medium hover:bg-amber-400/10 transition"
          >
            Выйти из сравнения
          </button>
        </div>
      )}

      <ul className="space-y-2">
        {versions.map((version) => {
          const isCurrent = version.isCurrent || version.id === currentId
          const isViewing = isCurrent
            ? !isHistorical && !compareVersionId
            : isHistorical && viewVersionId === version.id
          const isCompared = !isCurrent && compareVersionId === version.id
          return (
            <VersionCard
              key={version.id}
              version={version}
              isCurrent={isCurrent}
              isViewing={isViewing}
              isCompared={isCompared}
              compareMode={Boolean(compareVersionId)}
              demoReadOnly={demoReadOnly}
              busy={busyVersionId === version.id}
              onView={onView}
              onCompare={onCompare}
              onDelete={onDelete}
            />
          )
        })}
      </ul>

      <div className="rounded-xl border border-border bg-bg/50 px-3 py-2.5 text-[11px] text-muted leading-relaxed">
        Каждая новая версия сохраняет предыдущую в историю. Текущая версия — та, что видят клиенты по ссылке.
        Сравнение «Было / Стало» накладывает прошлую и текущую геометрию полупрозрачными цветами: тёплый — было,
        холодный — стало. В сводке видны изменения габаритов, объёма, веса и толщины стенок (шинки) из DFM-проверки.
      </div>
    </div>
  )
}

function describeVersionError(error, fallback) {
  const status = Number(error?.status)
  const message = typeof error?.message === 'string' ? error.message.trim() : ''
  const usable = message && message !== 'Что-то пошло не так' && message !== 'Ошибка запроса'
  if (status === 403) return usable ? message : 'Недостаточно прав для этого действия'
  if (status === 404) return usable ? message : 'Модель или версия не найдена'
  if (status === 409) return usable ? message : 'Действие сейчас недоступно — попробуйте позже'
  if (status === 413) return usable ? message : 'Недостаточно места в хранилище или файл слишком большой'
  if (status === 429) return usable ? message : 'Слишком много запросов. Попробуйте позже.'
  if (status >= 500) return usable ? message : 'Сервер временно недоступен. Попробуйте позже.'
  if (!status && (error instanceof TypeError || /failed to fetch|networkerror|network request failed|load failed/i.test(message))) {
    return 'Нет связи с сервером. Проверьте подключение и попробуйте ещё раз.'
  }
  return usable ? message : fallback
}

export function VersionUploadModal({
  open,
  model,
  material,
  onClose,
  onUploaded,
}) {
  const inputRef = useRef(null)
  const parseAbortRef = useRef(null)
  const uploadAbortRef = useRef(null)
  const [file, setFile] = useState(null)
  const [parsed, setParsed] = useState(null)
  const [parsing, setParsing] = useState(false)
  const [parseError, setParseError] = useState('')
  const [label, setLabel] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [phase, setPhase] = useState('idle')
  const [progress, setProgress] = useState(0)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!open) return
    parseAbortRef.current?.abort()
    uploadAbortRef.current?.abort()
    setFile(null)
    setParsed(null)
    setParsing(false)
    setParseError('')
    setLabel(versionNumberLabel(model))
    setNote('')
    setBusy(false)
    setPhase('idle')
    setProgress(0)
    setError('')
    if (inputRef.current) inputRef.current.value = ''
    // Черновик сбрасываем только при открытии/смене модели
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, model?.id])

  useEffect(() => () => {
    parseAbortRef.current?.abort()
    uploadAbortRef.current?.abort()
  }, [])

  const chooseFile = async (nextFile) => {
    if (!nextFile || busy) return
    parseAbortRef.current?.abort()
    const controller = new AbortController()
    parseAbortRef.current = controller
    setError('')
    setParseError('')
    setParsed(null)
    setProgress(0)
    if (!isSupportedModelFile(nextFile)) {
      setFile(null)
      setParseError(UNSUPPORTED_MODEL_MESSAGE)
      return
    }
    if (!nextFile.size) {
      setFile(null)
      setParseError('Файл пустой')
      return
    }
    if (nextFile.size > MAX_FILE_BYTES) {
      setFile(null)
      setParseError('Файл больше 150 МБ')
      return
    }
    setFile(nextFile)
    setParsing(true)
    try {
      let sourceFile = nextFile
      if (isConvertibleModelFile(nextFile)) {
        // Другие форматы переводим в STL в браузере: сервер хранит версии как STL
        const extracted = await extractModelComponents(nextFile)
        sourceFile = extracted.fullFile
      }
      if (controller.signal.aborted) return
      const result = await prepareModelUpload(sourceFile, { withThumbnail: true, signal: controller.signal })
      if (controller.signal.aborted) return
      setFile(sourceFile)
      setParsed({ ...result, fileName: nextFile.name })
    } catch (err) {
      if (err?.name === 'AbortError' || controller.signal.aborted) return
      setParseError(err?.message || 'Не удалось разобрать файл')
    } finally {
      if (!controller.signal.aborted) setParsing(false)
    }
  }

  const close = () => {
    if (busy) return
    parseAbortRef.current?.abort()
    onClose?.()
  }

  const cancelOrClose = () => {
    if (busy) {
      uploadAbortRef.current?.abort()
    }
    onClose?.()
  }

  const submit = async () => {
    if (busy || parsing || !file || !parsed) return
    setError('')
    setBusy(true)
    const controller = new AbortController()
    uploadAbortRef.current = controller
    try {
      let directKey = ''
      let useBase64 = false
      try {
        setPhase('uploading')
        setProgress(0)
        const pre = await api.presignModelVersion(model.id, { size: file.size })
        if (!pre?.uploadUrl || !pre?.key) {
          const error = new Error('Прямая загрузка недоступна')
          error.code = 'direct_upload_unavailable'
          throw error
        }
        await uploadFileWithProgress(
          pre.uploadUrl,
          file,
          pre.headers || { 'Content-Type': 'model/stl' },
          {
            signal: controller.signal,
            onProgress: ({ percent }) => setProgress(Math.max(0, Math.min(100, Number(percent) || 0))),
          },
        )
        directKey = pre.key
      } catch (err) {
        if (err?.name === 'AbortError') throw err
        const code = err?.code || err?.data?.error
        if (code === 'direct_upload_unavailable' || err?.status === 502) {
          useBase64 = true
          directKey = ''
        } else {
          throw err
        }
      }
      const basePayload = {
        fileName: file.name,
        stats: parsed.stats,
        meshCheck: parsed.meshCheck,
        smoothing: model?.smoothing !== false,
        parts: [],
        label: label.trim().slice(0, 80),
        note: note.trim().slice(0, 400),
        thumbnail: parsed.thumbnail || null,
      }
      let payload
      if (directKey && !useBase64) {
        payload = { ...basePayload, directKey }
      } else {
        setPhase('encoding')
        setProgress(35)
        const dataBase64 = await fileToBase64(file, { signal: controller.signal })
        if (controller.signal.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' })
        setProgress(60)
        payload = { ...basePayload, dataBase64 }
      }
      setPhase('saving')
      const result = await api.uploadModelVersion(model.id, payload)
      if (!result?.model) throw new Error('Сервер не вернул данные модели')
      if (controller.signal.aborted) return
      setBusy(false)
      setPhase('idle')
      setProgress(0)
      onUploaded?.(result.model)
    } catch (err) {
      if (err?.name === 'AbortError' || controller.signal.aborted) {
        setBusy(false)
        setPhase('idle')
        setProgress(0)
        return
      }
      setError(describeVersionError(err, 'Не удалось загрузить версию'))
      setBusy(false)
      setPhase('idle')
      setProgress(0)
    }
  }

  const parsedVolume = Number(parsed?.stats?.volume) || 0
  const parsedDensity = Number(material?.density) || 10.4
  const parsedWeight = parsedVolume > 0 ? calculateWeight(parsedVolume, parsedDensity) : null
  const parsedBbox = parsed?.stats?.bbox || null
  const parsedDfm = dfmSummaryText(parsed?.meshCheck)
  const parsedPolygons = Number(parsed?.stats?.polygons) || 0

  const phaseText = phase === 'uploading'
    ? `Загружаем файл… ${Math.round(progress)}%`
    : phase === 'encoding'
      ? 'Кодируем файл для отправки…'
      : phase === 'saving'
        ? 'Сохраняем новую версию…'
        : ''

  return (
    <Modal
      open={open}
      onClose={busy ? undefined : close}
      title="Новая версия"
      subtitle={model?.name ? `Модель «${model.name}»` : 'Загрузка новой версии и сохранение текущей в историю'}
      busy={busy}
      footer={
        <div className="flex gap-2">
          <button
            type="button"
            onClick={submit}
            disabled={busy || parsing || !file || !parsed}
            className="flex-1 h-11 rounded-lg bg-silver text-bg text-sm font-semibold hover:opacity-90 transition disabled:opacity-50 inline-flex items-center justify-center gap-2"
          >
            {busy && <Spinner className="w-4 h-4" />}
            {busy ? (phase === 'saving' ? 'Сохраняем…' : 'Загружаем…') : 'Загрузить версию'}
          </button>
          <button
            type="button"
            onClick={cancelOrClose}
            className="h-11 px-4 rounded-lg border border-border text-silver text-sm hover:border-silver/50 transition"
          >
            {busy ? 'Отменить' : 'Отмена'}
          </button>
        </div>
      }
    >
      <div className="space-y-3.5">
        <div>
          <input
            ref={inputRef}
            id="jc-version-stl-input"
            type="file"
            accept={MODEL_ACCEPT}
            className="sr-only"
            disabled={busy || parsing}
            onChange={(event) => {
              const next = event.target.files?.[0] || null
              void chooseFile(next)
              event.target.value = ''
            }}
          />
          <label
            htmlFor="jc-version-stl-input"
            className={`w-full min-h-11 h-11 rounded-xl border border-border bg-bg text-sm font-medium text-silver hover:border-silver/50 transition inline-flex items-center justify-center gap-2 cursor-pointer ${
              busy || parsing ? 'opacity-50 pointer-events-none' : ''
            }`}
          >
            <UploadIcon className="w-4 h-4" />
            {file ? 'Выбрать другой файл' : 'Выбрать файл модели'}
          </label>
          {file && (
            <div className="mt-2 flex items-center justify-between gap-2 text-[11px] text-muted">
              <span className="truncate" title={file.name}>{file.name}</span>
              <span className="shrink-0 tabular-nums">{formatBytes(file.size)}</span>
            </div>
          )}
        </div>

        {parsing && (
          <div role="status" className="flex items-center gap-2 rounded-xl border border-border bg-bg px-3 py-2.5 text-xs text-silver">
            <Spinner className="w-4 h-4 shrink-0" />
            Разбираем STL, считаем объём и проверяем стенки…
          </div>
        )}

        {parseError && (
          <div role="alert" className="text-xs text-danger bg-danger/10 border border-danger/30 rounded-lg px-3 py-2 leading-relaxed">
            {parseError}
          </div>
        )}

        {parsed && (
          <div className="rounded-xl border border-border bg-bg/70 px-3 py-2.5 text-[11px] text-silver/90 leading-relaxed space-y-1">
            <div className="flex flex-wrap gap-x-3 gap-y-1 tabular-nums">
              {parsedPolygons > 0 && <span>Треугольников: {parsedPolygons.toLocaleString('ru-RU')}</span>}
              {parsedVolume > 0 && (
                <span>Объём: {(parsedVolume / 1000).toLocaleString('ru-RU', { maximumFractionDigits: 2 })} см³</span>
              )}
              {parsedWeight != null && (
                <span>Вес ({material?.name || 'серебро 925'}): {parsedWeight.toFixed(2)} г</span>
              )}
            </div>
            {parsedBbox && (
              <div className="tabular-nums">
                Габариты: {Number(parsedBbox.x || 0).toFixed(1)} × {Number(parsedBbox.y || 0).toFixed(1)} × {Number(parsedBbox.z || 0).toFixed(1)} мм
              </div>
            )}
            {parsedDfm && <div className="text-muted">{parsedDfm}</div>}
          </div>
        )}

        <div>
          <label htmlFor="jc-version-label" className="block text-[11px] font-medium text-muted mb-1">
            Название версии
          </label>
          <input
            id="jc-version-label"
            value={label}
            onChange={(event) => { setLabel(event.target.value); if (error) setError('') }}
            disabled={busy}
            maxLength={80}
            placeholder={versionNumberLabel(model)}
            className="w-full h-11 bg-bg border border-border rounded-lg px-3 text-base desktop:text-sm text-text placeholder:text-muted/50 outline-none focus:border-silver/60 transition disabled:opacity-50"
          />
          <div className="mt-1 text-right text-[10px] text-muted tabular-nums">{label.length}/80</div>
        </div>

        <div>
          <label htmlFor="jc-version-note" className="block text-[11px] font-medium text-muted mb-1">
            Что изменилось <span className="text-muted/70">(необязательно)</span>
          </label>
          <textarea
            id="jc-version-note"
            value={note}
            onChange={(event) => { setNote(event.target.value); if (error) setError('') }}
            disabled={busy}
            maxLength={400}
            rows={2}
            placeholder="Например: утолщили шинку до 1,2 мм, поправили форму каста под камень"
            className="w-full min-h-[76px] bg-bg border border-border rounded-lg px-3 py-2 text-base desktop:text-sm text-text placeholder:text-muted/50 outline-none focus:border-silver/60 transition resize-y disabled:opacity-50"
          />
          <div className="mt-1 text-right text-[10px] text-muted tabular-nums">{note.length}/400</div>
        </div>

        {busy && (
          <div role="status" className="space-y-1.5">
            <div className="flex items-center justify-between text-[11px] text-silver">
              <span>{phaseText}</span>
              {phase === 'uploading' && <span className="tabular-nums">{Math.round(progress)}%</span>}
            </div>
            <div
              role="progressbar"
              aria-label="Загрузка версии"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={phase === 'uploading' ? Math.round(progress) : undefined}
              className="h-1.5 rounded-full bg-bg border border-border overflow-hidden"
            >
              <div
                className={`h-full rounded-full bg-silver transition-all duration-150 ${phase === 'uploading' ? 'w-full origin-left' : 'w-2/3 animate-pulse-soft'}`}
                style={phase === 'uploading' ? { transform: `scaleX(${Math.min(1, Math.max(0, progress / 100))})` } : undefined}
              />
            </div>
          </div>
        )}

        {error && (
          <div role="alert" className="text-xs text-danger bg-danger/10 border border-danger/30 rounded-lg px-3 py-2 leading-relaxed">
            {error}
          </div>
        )}

        <div className="text-[11px] text-muted leading-relaxed">
          Текущая версия сохранится в истории, а загруженная станет текущей: её увидят клиенты по ссылке.
          Файл — {MODEL_FORMATS_LABEL}, до 150 МБ, до 20 версий на модель. История и сравнение «Было / Стало» работают внутри той же ссылки.
        </div>
      </div>
    </Modal>
  )
}
