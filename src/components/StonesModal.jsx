import { useEffect, useRef, useState } from 'react'
import Modal from './ui/Modal'
import { Spinner } from './ui/Bits'
import { api, formatBytes } from '../api'
import { fileToBase64 } from '../upload'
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

export default function StonesModal({ open, onClose, model, onChanged }) {
  const [rows, setRows] = useState([])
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
  const fileRef = useRef(null)
  const rowsRef = useRef(null)
  const errorRef = useRef(null)
  const aliveRef = useRef(true)
  const openRef = useRef(open)
  const sessionRef = useRef(0)
  const opRef = useRef(0)
  const busyRef = useRef(false)

  const busy = uploading || saving || removing
  const hasStones = Boolean(model?.stones)

  useEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
    }
  }, [])

  useEffect(() => {
    openRef.current = open
    sessionRef.current += 1
    opRef.current += 1
    busyRef.current = false
    if (!open) return undefined
    setRows(initialRows(model))
    setDirect(null)
    setConfigError('')
    setError('')
    setNotice('')
    setRemoveArmed(false)
    setUploading(false)
    setSaving(false)
    setRemoving(false)
    setFocusKey('')
    // eslint-disable-next-line react-hooks/exhaustive-deps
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
    setUploading(true)
    setError('')
    setNotice('')
    setRemoveArmed(false)
    try {
      let payload
      if (direct) {
        const presigned = await api.presignStones(model.id, { fileName: file.name, size: file.size })
        const response = await fetch(presigned.uploadUrl, {
          method: presigned.method || 'PUT',
          headers: presigned.headers || { 'Content-Type': 'model/stl' },
          body: file,
        })
        if (!response.ok) {
          const error = new Error(`Не удалось загрузить камни в хранилище (${response.status})`)
          error.status = response.status
          throw error
        }
        if (!isCurrent(op)) return
        payload = { fileName: file.name, directKey: presigned.key }
      } else {
        const dataBase64 = await fileToBase64(file)
        if (!isCurrent(op)) return
        payload = { fileName: file.name, dataBase64 }
      }
      const result = await api.uploadStones(model.id, payload)
      if (result?.model) onChanged?.(result.model)
      if (isCurrent(op)) setNotice('STL камней импортирован — камни показаны в 3D как бриллианты, без сглаживания')
    } catch (err) {
      if (isCurrent(op)) setError(describeRequestError(err, 'Не удалось импортировать камни'))
    } finally {
      if (opRef.current === op) {
        busyRef.current = false
        if (isCurrent(op)) setUploading(false)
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
    if (busyRef.current || !model?.id) return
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
    const op = beginOp()
    if (!op) return
    setSaving(true)
    setError('')
    setNotice('')
    setRemoveArmed(false)
    try {
      const clean = rows
        .map((row) => ({ size: row.size.trim(), count: row.count.trim() }))
        .filter((row) => row.size || row.count)
      const result = await api.updateModel(model.id, { stonesTable: clean })
      if (result?.model) onChanged?.(result.model)
      if (isCurrent(op)) {
        setRows(initialRows(result?.model || { stonesTable: clean }))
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

  return (
    <Modal
      open={open}
      onClose={busy ? undefined : onClose}
      title="Камни и бриллианты"
      subtitle={model?.name ? `Модель «${model.name}»` : undefined}
      width="max-w-2xl"
      footer={
        <div className="flex flex-col sm:flex-row gap-2">
          <button
            type="button"
            onClick={saveTable}
            disabled={busy}
            className="w-full sm:flex-1 h-11 rounded-lg bg-silver text-bg text-sm font-semibold hover:opacity-90 transition disabled:opacity-50 inline-flex items-center justify-center gap-2"
          >
            {saving && <Spinner className="w-4 h-4" />}
            Сохранить таблицу
          </button>
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="w-full sm:w-auto h-11 px-4 rounded-lg border border-border text-silver text-sm hover:border-silver/50 transition disabled:opacity-40"
          >
            Закрыть
          </button>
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
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="text-xs font-semibold text-text flex items-center gap-1.5">
                <DiamondIcon className="w-4 h-4 text-sky-200" />
                Таблица камней
              </div>
              <div className="text-[11px] text-muted mt-0.5 leading-relaxed">
                Размеры и количество вводятся вручную — автоматически из STL не считаются. Клиент увидит таблицу
                только если она заполнена; на техкарте она выводится отдельным блоком.
              </div>
            </div>
            <button
              type="button"
              onClick={addRow}
              disabled={busy || rows.length >= MAX_TABLE_ROWS}
              className="h-11 desktop:h-8 px-3 rounded-lg border border-border text-xs desktop:text-[11px] text-silver hover:border-silver/50 transition disabled:opacity-40 inline-flex items-center gap-1.5 shrink-0"
            >
              <PlusIcon className="w-3.5 h-3.5" />
              Строка
            </button>
          </div>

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
  )
}
