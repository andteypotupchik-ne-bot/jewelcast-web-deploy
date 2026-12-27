import { useEffect, useMemo, useRef, useState } from 'react'
import Modal from './ui/Modal'
import ConfirmDialog from './ui/ConfirmDialog'
import { Spinner } from './ui/Bits'
import { api, formatBytes } from '../api'
import { fileToBase64, uploadFileWithProgress, isAbortError } from '../upload'
import { DiamondIcon, PlusIcon, TrashIcon, UploadIcon } from './ui/icons'

const MAX_STONES_MB = 100
const MAX_TABLE_ROWS = 30

let rowCounter = 0
function newRow(size = '', count = '') {
  rowCounter += 1
  return { key: `stone-${rowCounter}`, size, count }
}

function initialRows(model) {
  const list = Array.isArray(model?.stonesTable) ? model.stonesTable : []
  return list.slice(0, MAX_TABLE_ROWS).map((row) => newRow(
    row?.size == null ? '' : String(row.size),
    row?.count == null ? '' : String(row.count),
  ))
}

function snapshotFromRows(rows) {
  return (Array.isArray(rows) ? rows : [])
    .map((row) => ({
      size: row?.size == null ? '' : String(row.size).trim(),
      count: row?.count == null ? '' : String(row.count).trim(),
    }))
    .filter((row) => row.size || row.count)
}

function initialSnapshot(model) {
  const list = Array.isArray(model?.stonesTable) ? model.stonesTable : []
  return list.slice(0, MAX_TABLE_ROWS)
    .map((row) => ({
      size: row?.size == null ? '' : String(row.size).trim(),
      count: row?.count == null ? '' : String(row.count).trim(),
    }))
    .filter((row) => row.size || row.count)
}

function snapshotsEqual(a, b) {
  if (a.length !== b.length) return false
  for (let index = 0; index < a.length; index += 1) {
    if (a[index].size !== b[index].size || a[index].count !== b[index].count) return false
  }
  return true
}

function looksLikeHeader(cells) {
  const first = cells[0].toLowerCase()
  const second = cells[1].toLowerCase()
  return /^(размер|size|камень|stone)/.test(first) && /^(кол|count|шт|qty|quantity)/.test(second)
}

function parsePastedTable(text) {
  const rawLines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n')
  const rows = []
  const errors = []
  let skippedHeader = false
  let tooManyReported = false
  rawLines.forEach((rawLine, lineIndex) => {
    const line = rawLine.trim()
    if (!line) return
    const hasTab = line.includes('\t')
    // Запятая не считается разделителем: «1,2 мм» — это размер, а не две колонки
    const cells = (hasTab ? line.split('\t') : line.split(';')).map((cell) => cell.trim())
    while (cells.length > 2 && cells[cells.length - 1] === '') cells.pop()
    if (cells.length !== 2) {
      errors.push(`Строка ${lineIndex + 1}: нужно две колонки — размер и количество (через табуляцию или «;»)`)
      return
    }
    if (!cells[0] || !cells[1]) {
      errors.push(`Строка ${lineIndex + 1}: заполните и размер, и количество`)
      return
    }
    if (rows.length === 0 && errors.length === 0 && !skippedHeader && looksLikeHeader(cells)) {
      skippedHeader = true
      return
    }
    if (rows.length >= MAX_TABLE_ROWS) {
      if (!tooManyReported) {
        tooManyReported = true
        errors.push(`В таблице не больше ${MAX_TABLE_ROWS} строк — лишние строки не помещаются`)
      }
      return
    }
    rows.push({ size: cells[0].slice(0, 40), count: cells[1].slice(0, 20) })
  })
  return { rows, errors }
}

function csvEscape(value) {
  const text = String(value ?? '')
  if (/[";\r\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`
  return text
}

function safeFileBase(name) {
  const base = String(name || 'model')
    .replace(/[\\/:*?"<>|]+/g, ' ')
    .trim()
    .replace(/\s+/g, '_')
    .slice(0, 60)
  return base || 'model'
}

function downloadCsv(filename, content) {
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.style.display = 'none'
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

function plural(count, forms) {
  const n = Math.abs(count) % 100
  const n1 = n % 10
  if (n > 10 && n < 20) return forms[2]
  if (n1 > 1 && n1 < 5) return forms[1]
  if (n1 === 1) return forms[0]
  return forms[2]
}

function describeRequestError(error, fallback) {
  const message = typeof error?.message === 'string' ? error.message.trim() : ''
  const status = Number(error?.status)
  const hasServerMessage = message && message !== 'Что-то пошло не так' && message !== 'Ошибка запроса'
  if (status === 403) return hasServerMessage ? message : 'Недостаточно прав для этого действия'
  if (status === 409) return hasServerMessage ? message : 'Действие сейчас недоступно — попробуйте позже'
  if (status === 413) return hasServerMessage ? message : 'Недостаточно места в хранилище'
  if (status === 429) return hasServerMessage ? message : 'Слишком много запросов. Попробуйте позже.'
  if (status === 401) return hasServerMessage ? message : 'Сессия истекла — войдите заново'
  if (!status && (error instanceof TypeError || /failed to fetch|networkerror|network request failed|load failed/i.test(message))) {
    return 'Нет связи с сервером. Проверьте подключение и попробуйте ещё раз.'
  }
  return message || fallback
}

export default function StonesModal({ open, onClose, model, onChanged }) {
  const [rows, setRows] = useState([])
  const [baseline, setBaseline] = useState([])
  const [direct, setDirect] = useState(null)
  const [configError, setConfigError] = useState('')
  const [configAttempt, setConfigAttempt] = useState(0)
  const [uploading, setUploading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [removing, setRemoving] = useState(false)
  const [removeArmed, setRemoveArmed] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [focusKey, setFocusKey] = useState('')
  const [progress, setProgress] = useState(null)
  const [pasteOpen, setPasteOpen] = useState(false)
  const [pasteText, setPasteText] = useState('')
  const [closeConfirmOpen, setCloseConfirmOpen] = useState(false)
  const fileRef = useRef(null)
  const rowsRef = useRef(null)
  const errorRef = useRef(null)
  const aliveRef = useRef(true)
  const openRef = useRef(open)
  const sessionRef = useRef(0)
  const opRef = useRef(0)
  const busyRef = useRef(false)
  const abortRef = useRef(null)

  const busy = uploading || saving || removing
  const hasStones = Boolean(model?.stones)
  const dirty = !snapshotsEqual(snapshotFromRows(rows), baseline)
  const exportableCount = snapshotFromRows(rows).length
  const pasteResult = useMemo(() => parsePastedTable(pasteText), [pasteText])
  const totals = useMemo(() => {
    let stones = 0
    let hasNumeric = false
    for (const row of rows) {
      const match = /^\d+/.exec(String(row.count ?? '').trim())
      if (!match) continue
      const value = Number(match[0])
      if (!Number.isSafeInteger(value)) continue
      hasNumeric = true
      stones += value
    }
    return { rowCount: rows.length, stones, hasNumeric }
  }, [rows])

  useEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
      try {
        abortRef.current?.abort?.()
      } catch {
        // ignore
      }
    }
  }, [])

  useEffect(() => {
    openRef.current = open
    sessionRef.current += 1
    opRef.current += 1
    busyRef.current = false
    if (!open) {
      try {
        abortRef.current?.abort?.()
      } catch {
        // ignore
      }
      abortRef.current = null
      return undefined
    }
    setRows(initialRows(model))
    setBaseline(initialSnapshot(model))
    setDirect(null)
    setConfigError('')
    setError('')
    setNotice('')
    setRemoveArmed(false)
    setUploading(false)
    setSaving(false)
    setRemoving(false)
    setFocusKey('')
    setProgress(null)
    setPasteOpen(false)
    setPasteText('')
    setCloseConfirmOpen(false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
    return undefined
  }, [open, model?.id])

  useEffect(() => {
    if (!open) return undefined
    let alive = true
    const session = sessionRef.current
    setDirect(null)
    setConfigError('')
    api.getConfig()
      .then((data) => {
        if (alive && aliveRef.current && sessionRef.current === session) {
          setDirect(Boolean(data?.uploads?.direct))
          setConfigError('')
        }
      })
      .catch((err) => {
        if (!alive || !aliveRef.current || sessionRef.current !== session) return
        setDirect(null)
        setConfigError(describeRequestError(err, 'Не удалось проверить хранилище загрузок'))
      })
    return () => {
      alive = false
    }
  }, [open, model?.id, configAttempt])

  useEffect(() => {
    if (!error) return
    errorRef.current?.scrollIntoView?.({ block: 'nearest' })
  }, [error])

  useEffect(() => {
    if (!focusKey) return undefined
    const frame = requestAnimationFrame(() => {
      const input = rowsRef.current?.querySelector(`input[data-row-key="${focusKey}"]`)
      if (input) {
        input.focus()
        input.scrollIntoView?.({ block: 'nearest' })
      }
      setFocusKey((current) => (current === focusKey ? '' : current))
    })
    return () => cancelAnimationFrame(frame)
  }, [focusKey, rows])

  const beginOp = () => {
    if (busyRef.current) return 0
    busyRef.current = true
    opRef.current += 1
    return opRef.current
  }

  const isCurrent = (op) => aliveRef.current && openRef.current && opRef.current === op

  const patchRow = (key, patch) => {
    setRows((current) => current.map((row) => (row.key === key ? { ...row, ...patch } : row)))
    setNotice('')
    setError('')
    setRemoveArmed(false)
  }

  const addRow = () => {
    if (busyRef.current || rows.length >= MAX_TABLE_ROWS) return
    const row = newRow()
    setRows((current) => (current.length >= MAX_TABLE_ROWS ? current : [...current, row]))
    setFocusKey(row.key)
    setNotice('')
    setError('')
    setRemoveArmed(false)
  }

  const removeRow = (key) => {
    if (busyRef.current) return
    setRows((current) => current.filter((row) => row.key !== key))
    setNotice('')
    setError('')
    setRemoveArmed(false)
  }

  const cancelUpload = () => {
    try {
      abortRef.current?.abort?.()
    } catch {
      // ignore
    }
  }

  const uploadFile = async (file) => {
    if (!file || busyRef.current || !model?.id) return
    setRemoveArmed(false)
    const reject = (message) => {
      setNotice('')
      setError(message)
    }
    if (typeof file.name !== 'string' || !file.name.toLowerCase().endsWith('.stl')) {
      reject('Импортировать можно только STL-файл камней')
      return
    }
    if (!file.size) {
      reject('Файл камней пустой')
      return
    }
    if (file.size > MAX_STONES_MB * 1024 * 1024) {
      reject(`Файл камней больше ${MAX_STONES_MB} МБ`)
      return
    }
    if (configError) {
      reject(configError)
      return
    }
    if (direct === null) {
      reject('Подождите секунду — проверяем хранилище')
      return
    }
    const op = beginOp()
    if (!op) return
    const controller = new AbortController()
    abortRef.current = controller
    const signal = controller.signal
    setUploading(true)
    setError('')
    setNotice('')
    setRemoveArmed(false)
    setProgress({ loaded: 0, total: file.size || 0, percent: 0 })
    try {
      let payload
      if (direct) {
        const presigned = await api.request(`/api/models/${encodeURIComponent(model.id)}/stones/presign`, {
          method: 'POST',
          body: { fileName: file.name, size: file.size },
          signal,
        })
        if (!presigned?.uploadUrl || !presigned?.key) {
          throw new Error('Сервер не вернул адрес для загрузки камней')
        }
        await uploadFileWithProgress(
          presigned.uploadUrl,
          file,
          presigned.headers || { 'Content-Type': 'model/stl' },
          {
            signal,
            onProgress: ({ loaded, total, percent }) => {
              if (isCurrent(op)) {
                setProgress({ loaded, total: total || file.size || 0, percent })
              }
            },
          },
        )
        if (!isCurrent(op)) return
        payload = { fileName: file.name, directKey: presigned.key }
      } else {
        const dataBase64 = await fileToBase64(file, { signal })
        if (!isCurrent(op)) return
        setProgress({ loaded: file.size || 0, total: file.size || 0, percent: 100 })
        payload = { fileName: file.name, dataBase64 }
      }
      const result = await api.request(`/api/models/${encodeURIComponent(model.id)}/stones`, {
        method: 'POST',
        body: payload,
        signal,
      })
      if (result?.model) onChanged?.(result.model)
      if (isCurrent(op)) setNotice('STL камней импортирован — камни показаны в 3D как бриллианты, без сглаживания')
    } catch (err) {
      if (isCurrent(op)) {
        if (isAbortError(err) || signal.aborted) setError('Загрузка камней отменена — можно повторить')
        else setError(describeRequestError(err, 'Не удалось импортировать камни'))
      }
    } finally {
      if (abortRef.current === controller) abortRef.current = null
      if (opRef.current === op) {
        busyRef.current = false
        if (isCurrent(op)) {
          setUploading(false)
          setProgress(null)
        }
      }
    }
  }

  const removeStones = async () => {
    if (busyRef.current || !hasStones || !model?.id) return
    if (!removeArmed) {
      setRemoveArmed(true)
      return
    }
    const op = beginOp()
    if (!op) return
    setRemoving(true)
    setError('')
    setNotice('')
    setRemoveArmed(false)
    try {
      const result = await api.deleteStones(model.id)
      if (result?.model) onChanged?.(result.model)
      if (isCurrent(op)) setNotice('STL камней удалён из 3D')
    } catch (err) {
      if (isCurrent(op)) setError(describeRequestError(err, 'Не удалось удалить камни'))
    } finally {
      if (opRef.current === op) {
        busyRef.current = false
        if (isCurrent(op)) setRemoving(false)
      }
    }
  }

  const saveTable = async () => {
    if (busyRef.current || !model?.id || !dirty) return
    if (rows.length > MAX_TABLE_ROWS) {
      setError(`В таблице не больше ${MAX_TABLE_ROWS} строк`)
      return
    }
    const incompleteIndex = rows.findIndex((row) => {
      const size = row.size.trim()
      const count = row.count.trim()
      return Boolean(size) !== Boolean(count)
    })
    if (incompleteIndex >= 0) {
      setNotice('')
      setError(`Строка ${incompleteIndex + 1}: укажите и размер камня, и количество — или очистите строку`)
      return
    }
    const clean = rows
      .map((row) => ({ size: row.size.trim(), count: row.count.trim() }))
      .filter((row) => row.size || row.count)
    const op = beginOp()
    if (!op) return
    setSaving(true)
    setError('')
    setNotice('')
    setRemoveArmed(false)
    try {
      const result = await api.updateModel(model.id, { stonesTable: clean })
      if (result?.model) onChanged?.(result.model)
      if (isCurrent(op)) {
        const savedModel = result?.model || { stonesTable: clean }
        setRows(initialRows(savedModel))
        setBaseline(initialSnapshot(savedModel))
        setCloseConfirmOpen(false)
        setNotice(clean.length
          ? 'Таблица камней сохранена — клиент увидит её и она попадёт на техкарту'
          : 'Таблица очищена — клиент не увидит блок камней')
      }
    } catch (err) {
      if (isCurrent(op)) setError(describeRequestError(err, 'Не удалось сохранить таблицу камней'))
    } finally {
      if (opRef.current === op) {
        busyRef.current = false
        if (isCurrent(op)) setSaving(false)
      }
    }
  }

  const applyPaste = () => {
    if (busyRef.current) return
    const result = parsePastedTable(pasteText)
    if (result.errors.length || result.rows.length === 0) return
    setRows(result.rows.map((row) => newRow(row.size, row.count)))
    setPasteOpen(false)
    setPasteText('')
    setNotice('')
    setError('')
    setRemoveArmed(false)
  }

  const exportCsv = () => {
    const clean = snapshotFromRows(rows)
    if (!clean.length) return
    const lines = ['Размер;Количество', ...clean.map((row) => `${csvEscape(row.size)};${csvEscape(row.count)}`)]
    const content = `\uFEFF${lines.join('\r\n')}\r\n`
    downloadCsv(`stones-${safeFileBase(model?.name)}.csv`, content)
  }

  const requestClose = () => {
    if (busyRef.current) return
    if (dirty) {
      setCloseConfirmOpen(true)
      return
    }
    onClose?.()
  }

  const discardAndClose = () => {
    setCloseConfirmOpen(false)
    onClose?.()
  }

  return (
    <>
      <Modal
        open={open}
        onClose={busy ? undefined : requestClose}
        title="Камни и бриллианты"
        subtitle={model?.name ? `Модель «${model.name}»` : undefined}
        width="max-w-2xl"
        busy={busy}
        footer={
          <div className="space-y-2">
            {!dirty && !busy && (
              <div className="text-[11px] text-muted text-center sm:text-left">
                Нет изменений — таблица совпадает с сохранённой
              </div>
            )}
            <div className="flex flex-col sm:flex-row gap-2">
              <button
                type="button"
                onClick={saveTable}
                disabled={busy || !dirty}
                title={!dirty ? 'Нет изменений для сохранения' : undefined}
                className="w-full sm:flex-1 h-11 rounded-lg bg-silver text-bg text-sm font-semibold hover:opacity-90 transition disabled:opacity-40 disabled:cursor-not-allowed inline-flex items-center justify-center gap-2"
              >
                {saving && <Spinner className="w-4 h-4" />}
                Сохранить таблицу
              </button>
              <button
                type="button"
                onClick={requestClose}
                disabled={busy}
                className="w-full sm:w-auto h-11 px-4 rounded-lg border border-border text-silver text-sm hover:border-silver/50 transition disabled:opacity-40"
              >
                Закрыть
              </button>
            </div>
          </div>
        }
      >
        <div className="space-y-5">
          <div className="rounded-xl border border-sky-400/30 bg-sky-400/[0.07] px-3.5 py-3 text-xs text-sky-100/90 leading-relaxed">
            Камни — отдельный STL в координатах модели: он показывается в 3D вместе с изделием как бриллианты,
            не сглаживается, не входит в расчёт веса и геометрии и не попадает в виды техкарты. На техкарту
            выводится только таблица размеров и количества.
          </div>

          {configError && (
            <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-danger/30 bg-danger/10 px-3.5 py-2.5 text-xs text-danger leading-relaxed">
              <span className="min-w-0 flex-1">{configError}. Импорт STL камней временно недоступен.</span>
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

          <section className="border-t border-border pt-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="text-xs font-semibold text-text flex items-center gap-1.5">
                  <DiamondIcon className="w-4 h-4 text-sky-200" />
                  STL камней
                </div>
                <div className="text-[11px] text-muted mt-0.5 leading-relaxed">
                  Импортируйте STL с камнями в тех же координатах, что и модель (до {MAX_STONES_MB} МБ).
                </div>
              </div>
            </div>

            {hasStones ? (
              <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-bg/50 px-3.5 py-3">
                <div className="flex items-center gap-3 min-w-0">
                  <span className="w-10 h-10 rounded-xl border border-sky-400/30 bg-sky-400/10 text-sky-200 flex items-center justify-center shrink-0">
                    <DiamondIcon className="w-5 h-5" />
                  </span>
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-silver truncate" title={model.stones.fileName}>{model.stones.fileName}</div>
                    <div className="text-[10px] text-muted mt-0.5">
                      {formatBytes(model.stones.size || 0)} · импортирован {model.stones.createdAt ? new Date(model.stones.createdAt).toLocaleString('ru-RU') : '—'}
                    </div>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => fileRef.current?.click()}
                    disabled={busy || direct === null}
                    className="h-11 desktop:h-9 px-3 rounded-lg border border-border text-xs desktop:text-[11px] text-silver hover:border-silver/50 transition disabled:opacity-40 inline-flex items-center gap-1.5"
                  >
                    {uploading ? <Spinner className="w-3.5 h-3.5" /> : <UploadIcon className="w-3.5 h-3.5" />}
                    {uploading ? 'Заменяем STL…' : 'Заменить STL'}
                  </button>
                  <button
                    type="button"
                    onClick={removeStones}
                    disabled={busy}
                    className={`h-11 desktop:h-9 px-3 rounded-lg border text-xs desktop:text-[11px] transition disabled:opacity-40 inline-flex items-center gap-1.5 ${
                      removeArmed
                        ? 'border-danger text-danger bg-danger/10'
                        : 'border-danger/35 text-danger hover:bg-danger/10'
                    }`}
                  >
                    {removing ? <Spinner className="w-3.5 h-3.5" /> : <TrashIcon className="w-3.5 h-3.5" />}
                    {removeArmed ? 'Нажмите ещё раз' : 'Удалить камни'}
                  </button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                disabled={busy || direct === null}
                className="mt-3 w-full min-h-[132px] border-2 border-dashed border-border hover:border-sky-400/50 rounded-xl flex flex-col items-center justify-center gap-2 transition-colors disabled:opacity-50"
              >
                <span className="w-11 h-11 rounded-full bg-sky-400/10 border border-sky-400/30 text-sky-200 flex items-center justify-center">
                  {uploading ? <Spinner className="w-5 h-5" /> : <UploadIcon className="w-5 h-5" />}
                </span>
                <span className="text-sm font-semibold text-text">
                  {uploading ? 'Импортируем камни…' : 'Импортировать камни'}
                </span>
                <span className="text-[11px] text-muted">STL камней в координатах модели</span>
              </button>
            )}
            {uploading && progress && (
              <div className="mt-3 rounded-xl border border-border bg-bg/60 px-3.5 py-3 space-y-2">
                <div className="flex items-center justify-between gap-2 text-[11px] text-muted">
                  <span>Загрузка STL камней… {progress.percent}%</span>
                  <span>{formatBytes(progress.loaded)} из {formatBytes(progress.total)}</span>
                </div>
                <div
                  className="h-2 rounded-full bg-panelLight overflow-hidden"
                  role="progressbar"
                  aria-label="Прогресс загрузки камней"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={progress.percent}
                >
                  <div className="h-full w-full origin-left bg-sky-300 transition-transform duration-200" style={{ transform: `scaleX(${Math.min(1, Math.max(0, progress.percent / 100))})` }} />
                </div>
                <button
                  type="button"
                  onClick={cancelUpload}
                  className="h-11 desktop:h-8 px-3 rounded-lg border border-danger/40 text-danger text-xs hover:bg-danger/10 transition inline-flex items-center justify-center"
                >
                  Отменить загрузку
                </button>
              </div>
            )}
            <input
              ref={fileRef}
              type="file"
              accept=".stl"
              disabled={busy || direct === null}
              className="hidden"
              onChange={(event) => {
                const file = event.target.files?.[0]
                event.target.value = ''
                if (file) uploadFile(file)
              }}
            />
          </section>

          <section className="border-t border-border pt-4">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <div className="min-w-0">
                <div className="text-xs font-semibold text-text flex items-center gap-1.5">
                  <DiamondIcon className="w-4 h-4 text-sky-200" />
                  Таблица камней
                </div>
                <div className="text-[11px] text-muted mt-0.5 leading-relaxed">
                  Размеры и количество вводятся вручную — автоматически из STL не считаются. Клиент увидит таблицу
                  только если она заполнена; на техкарте она выводится отдельным блоком.
                </div>
                <div className="text-[11px] text-silver mt-1.5" aria-live="polite">
                  Строк {totals.rowCount}
                  {totals.hasNumeric ? ` · камней ${totals.stones.toLocaleString('ru-RU')}` : ''}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={addRow}
                  disabled={busy || rows.length >= MAX_TABLE_ROWS}
                  className="h-11 desktop:h-8 px-3 rounded-lg border border-border text-xs desktop:text-[11px] text-silver hover:border-silver/50 transition disabled:opacity-40 inline-flex items-center gap-1.5"
                >
                  <PlusIcon className="w-3.5 h-3.5" />
                  Строка
                </button>
                <button
                  type="button"
                  onClick={() => setPasteOpen((value) => !value)}
                  disabled={busy}
                  aria-expanded={pasteOpen}
                  className="h-11 desktop:h-8 px-3 rounded-lg border border-border text-xs desktop:text-[11px] text-silver hover:border-silver/50 transition disabled:opacity-40 inline-flex items-center justify-center"
                >
                  Вставить из таблицы
                </button>
                <button
                  type="button"
                  onClick={exportCsv}
                  disabled={busy || exportableCount === 0}
                  title={exportableCount === 0 ? 'Нет строк для экспорта' : 'Скачать таблицу в CSV'}
                  className="h-11 desktop:h-8 px-3 rounded-lg border border-border text-xs desktop:text-[11px] text-silver hover:border-silver/50 transition disabled:opacity-40 inline-flex items-center justify-center"
                >
                  Экспорт CSV
                </button>
              </div>
            </div>

            {pasteOpen && (
              <div className="mt-3 rounded-xl border border-border bg-bg/60 p-3 space-y-2.5">
                <label className="block">
                  <span className="block text-[11px] font-medium text-silver mb-1.5">
                    Вставьте строки из таблицы (Excel, Google Sheets)
                  </span>
                  <textarea
                    value={pasteText}
                    onChange={(event) => setPasteText(event.target.value)}
                    rows={5}
                    disabled={busy}
                    maxLength={20000}
                    placeholder={'1,2 мм · 0.01 ct\t6\n1.5 мм;4'}
                    aria-label="Строки таблицы камней"
                    className="w-full rounded-lg border border-border bg-bg px-3 py-2 text-base desktop:text-xs text-text placeholder:text-muted/40 outline-none focus:border-silver/60 resize-y disabled:opacity-50"
                  />
                </label>
                <div className="text-[10px] text-muted leading-relaxed">
                  Колонки: размер камня и количество. Разделитель — табуляция (при копировании из таблицы) или «;».
                  Десятичная запятая в размере не разделяет колонки. Текущая таблица будет заменена (до {MAX_TABLE_ROWS} строк).
                </div>
                {pasteText.trim() && (
                  <div className="text-[11px] space-y-1">
                    {pasteResult.errors.length > 0 ? (
                      <div role="alert" className="text-danger space-y-0.5">
                        {pasteResult.errors.slice(0, 4).map((message) => <div key={message}>{message}</div>)}
                        {pasteResult.errors.length > 4 && <div>…и ещё {pasteResult.errors.length - 4}</div>}
                      </div>
                    ) : pasteResult.rows.length > 0 ? (
                      <div className="text-emerald-300">
                        Готово к вставке: {pasteResult.rows.length} {plural(pasteResult.rows.length, ['строка', 'строки', 'строк'])}.
                        <div className="mt-1.5 max-h-28 overflow-y-auto rounded-lg border border-border/70 bg-bg/50 p-2 text-muted space-y-0.5">
                          {pasteResult.rows.slice(0, 8).map((row, index) => (
                            <div key={`${row.size}-${index}`} className="truncate">{row.size} — {row.count} шт.</div>
                          ))}
                          {pasteResult.rows.length > 8 && <div>…и ещё {pasteResult.rows.length - 8}</div>}
                        </div>
                      </div>
                    ) : (
                      <div className="text-muted">Вставьте данные, чтобы увидеть предпросмотр.</div>
                    )}
                  </div>
                )}
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={applyPaste}
                    disabled={busy || pasteResult.errors.length > 0 || pasteResult.rows.length === 0}
                    className="h-11 desktop:h-9 px-3.5 rounded-lg bg-silver text-bg text-xs font-semibold hover:opacity-90 transition disabled:opacity-40"
                  >
                    Применить
                  </button>
                  <button
                    type="button"
                    onClick={() => { setPasteOpen(false); setPasteText('') }}
                    disabled={busy}
                    className="h-11 desktop:h-9 px-3.5 rounded-lg border border-border text-xs text-silver hover:border-silver/50 transition disabled:opacity-40"
                  >
                    Отмена
                  </button>
                </div>
              </div>
            )}

            {rows.length === 0 ? (
              <div className="mt-3 border border-dashed border-border rounded-xl px-4 py-5 text-center text-[11px] text-muted leading-relaxed">
                Таблица пуста. Клиент не увидит блок камней, пока вы не добавите хотя бы одну строку.
              </div>
            ) : (
              <div ref={rowsRef} className="mt-3 space-y-2">
                <div className="grid grid-cols-[1fr_110px_44px] gap-2 px-1 text-[10px] uppercase tracking-wider text-muted">
                  <span>Размер камня</span>
                  <span>Кол-во</span>
                  <span />
                </div>
                {rows.map((row, index) => (
                  <div key={row.key} className="grid grid-cols-[1fr_110px_44px] gap-2 items-center">
                    <input
                      value={row.size}
                      data-row-key={row.key}
                      onChange={(event) => patchRow(row.key, { size: event.target.value })}
                      maxLength={40}
                      disabled={busy}
                      placeholder={`Напр. ${index === 0 ? '1.2 мм · 0.01 ct' : 'размер'}`}
                      aria-label={`Размер камня, строка ${index + 1}`}
                      className="w-full h-11 bg-bg border border-border rounded-lg px-3 text-base desktop:text-xs text-text placeholder:text-muted/50 outline-none focus:border-silver/60 transition disabled:opacity-50"
                    />
                    <input
                      value={row.count}
                      onChange={(event) => patchRow(row.key, { count: event.target.value })}
                      onKeyDown={(event) => {
                        if (event.key !== 'Enter') return
                        event.preventDefault()
                        if (busyRef.current) return
                        if (rows.length >= MAX_TABLE_ROWS) {
                          setError(`В таблице не больше ${MAX_TABLE_ROWS} строк`)
                          return
                        }
                        addRow()
                      }}
                      maxLength={20}
                      disabled={busy}
                      placeholder="Кол-во"
                      aria-label={`Количество камней, строка ${index + 1}`}
                      className="w-full h-11 bg-bg border border-border rounded-lg px-3 text-base desktop:text-xs text-text placeholder:text-muted/50 outline-none focus:border-silver/60 transition disabled:opacity-50"
                    />
                    <button
                      type="button"
                      onClick={() => removeRow(row.key)}
                      disabled={busy}
                      title="Удалить строку"
                      aria-label={`Удалить строку ${index + 1}`}
                      className="w-11 h-11 rounded-lg border border-border text-muted hover:text-danger hover:border-danger/40 hover:bg-danger/10 transition flex items-center justify-center disabled:opacity-40"
                    >
                      <TrashIcon className="w-4 h-4" />
                    </button>
                  </div>
                ))}
              </div>
            )}
            <div className="mt-2 text-[10px] text-muted">
              До {MAX_TABLE_ROWS} строк. Пустые строки не сохраняются; в заполненной строке нужны и размер, и количество.
              Enter в поле количества добавляет новую строку.
            </div>
          </section>

          {error && (
            <div ref={errorRef} role="alert" className="text-xs text-danger bg-danger/10 border border-danger/30 rounded-lg px-3 py-2 leading-relaxed">
              {error}
            </div>
          )}
          {notice && (
            <div role="status" className="text-xs text-emerald-300 bg-emerald-400/10 border border-emerald-400/25 rounded-lg px-3 py-2 leading-relaxed">
              {notice}
            </div>
          )}
        </div>
      </Modal>
      <ConfirmDialog
        open={closeConfirmOpen}
        title="Закрыть без сохранения?"
        message="В таблице камней есть несохранённые изменения. Если закрыть окно сейчас, они пропадут."
        confirmLabel="Закрыть без сохранения"
        cancelLabel="Остаться"
        onConfirm={discardAndClose}
        onClose={() => setCloseConfirmOpen(false)}
      />
    </>
  )
}
