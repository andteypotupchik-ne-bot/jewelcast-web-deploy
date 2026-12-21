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
  return list.map((row) => newRow(row?.size || '', row?.count || ''))
}

export default function StonesModal({ open, onClose, model, onChanged }) {
  const [rows, setRows] = useState([])
  const [direct, setDirect] = useState(null)
  const [uploading, setUploading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [removing, setRemoving] = useState(false)
  const [removeArmed, setRemoveArmed] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const fileRef = useRef(null)

  const busy = uploading || saving || removing
  const hasStones = Boolean(model?.stones)

  useEffect(() => {
    if (!open) return
    setRows(initialRows(model))
    setError('')
    setNotice('')
    setRemoveArmed(false)
    setUploading(false)
    setSaving(false)
    setRemoving(false)
    let alive = true
    api.getConfig()
      .then((data) => {
        if (alive) setDirect(Boolean(data?.uploads?.direct))
      })
      .catch(() => {
        if (alive) setDirect(false)
      })
    return () => {
      alive = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, model?.id])

  const patchRow = (key, patch) => {
    setRows((current) => current.map((row) => (row.key === key ? { ...row, ...patch } : row)))
    setNotice('')
  }

  const addRow = () => {
    if (rows.length >= MAX_TABLE_ROWS) return
    setRows((current) => [...current, newRow()])
    setNotice('')
  }

  const removeRow = (key) => {
    setRows((current) => current.filter((row) => row.key !== key))
    setNotice('')
  }

  const uploadFile = async (file) => {
    if (!file || busy) return
    if (!file.name.toLowerCase().endsWith('.stl')) {
      setError('Импортировать можно только STL-файл камней')
      return
    }
    if (!file.size) {
      setError('Файл камней пустой')
      return
    }
    if (file.size > MAX_STONES_MB * 1024 * 1024) {
      setError(`Файл камней больше ${MAX_STONES_MB} МБ`)
      return
    }
    if (direct === null) {
      setError('Подождите секунду — проверяем хранилище')
      return
    }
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
        if (!response.ok) throw new Error(`Не удалось загрузить камни в хранилище (${response.status})`)
        payload = { fileName: file.name, directKey: presigned.key }
      } else {
        payload = { fileName: file.name, dataBase64: await fileToBase64(file) }
      }
      const result = await api.uploadStones(model.id, payload)
      onChanged?.(result?.model)
      setNotice('STL камней импортирован — камни показаны в 3D как бриллианты, без сглаживания')
    } catch (err) {
      setError(err.message || 'Не удалось импортировать камни')
    } finally {
      setUploading(false)
    }
  }

  const removeStones = async () => {
    if (busy || !hasStones) return
    if (!removeArmed) {
      setRemoveArmed(true)
      return
    }
    setRemoving(true)
    setError('')
    setNotice('')
    setRemoveArmed(false)
    try {
      const result = await api.deleteStones(model.id)
      onChanged?.(result?.model)
      setNotice('STL камней удалён из 3D')
    } catch (err) {
      setError(err.message || 'Не удалось удалить камни')
    } finally {
      setRemoving(false)
    }
  }

  const saveTable = async () => {
    if (busy) return
    setSaving(true)
    setError('')
    setNotice('')
    try {
      const clean = rows
        .map((row) => ({ size: row.size.trim(), count: row.count.trim() }))
        .filter((row) => row.size || row.count)
      const result = await api.updateModel(model.id, { stonesTable: clean })
      onChanged?.(result?.model)
      setRows(initialRows(result?.model || { stonesTable: clean }))
      setNotice(clean.length
        ? 'Таблица камней сохранена — клиент увидит её и она попадёт на техкарту'
        : 'Таблица очищена — клиент не увидит блок камней')
    } catch (err) {
      setError(err.message || 'Не удалось сохранить таблицу камней')
    } finally {
      setSaving(false)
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
                  Заменить STL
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
            <div className="mt-3 space-y-2">
              <div className="grid grid-cols-[1fr_110px_44px] gap-2 px-1 text-[10px] uppercase tracking-wider text-muted">
                <span>Размер камня</span>
                <span>Кол-во</span>
                <span />
              </div>
              {rows.map((row, index) => (
                <div key={row.key} className="grid grid-cols-[1fr_110px_44px] gap-2 items-center">
                  <input
                    value={row.size}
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
            До {MAX_TABLE_ROWS} строк. Пустые строки не сохраняются.
          </div>
        </section>

        {error && (
          <div role="alert" className="text-xs text-danger bg-danger/10 border border-danger/30 rounded-lg px-3 py-2 leading-relaxed">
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
