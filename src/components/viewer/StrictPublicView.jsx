import { useCallback, useEffect, useRef, useState } from 'react'
import Logo from '../ui/Logo'
import Modal from '../ui/Modal'
import { Spinner } from '../ui/Bits'
import { CheckIcon, MessageIcon, TrashIcon } from '../ui/icons'

const DRAG_STEP_PX = 18

function ChevronIcon({ direction = 'left', className = 'w-5 h-5' }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      {direction === 'left' ? <path d="m15 18-6-6 6-6" /> : <path d="m9 18 6-6-6-6" />}
    </svg>
  )
}

export default function StrictPublicView({
  token,
  model,
  ownerPreview = false,
  adminPreview = false,
  requested = false,
  onRequest3d,
  onFinish,
  finishing = false,
  onDeleteForMe,
  deleting = false,
  error = '',
  onRetry,
}) {
  const count = Math.max(0, Number(model?.viewFrames?.count) || 0)
  const width = Number(model?.viewFrames?.width) || 480
  const height = Number(model?.viewFrames?.height) || 360
  const updatedAt = model?.viewFrames?.updatedAt || ''
  const [frameIndex, setFrameIndex] = useState(0)
  const [preloaded, setPreloaded] = useState(false)
  const [frameError, setFrameError] = useState('')
  const [autoRotate, setAutoRotate] = useState(false)
  const [requesting, setRequesting] = useState(false)
  const [requestedLocal, setRequestedLocal] = useState(Boolean(requested))
  const [requestError, setRequestError] = useState('')
  const [confirmFinishOpen, setConfirmFinishOpen] = useState(false)
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false)
  const dragRef = useRef(null)
  const frameRef = useRef(0)
  frameRef.current = frameIndex

  useEffect(() => {
    setRequestedLocal(Boolean(requested))
  }, [requested])

  useEffect(() => {
    setFrameIndex(0)
  }, [token, count, updatedAt])

  const frameUrl = useCallback((index) => {
    const query = updatedAt ? `?v=${encodeURIComponent(updatedAt)}` : ''
    return `/api/public/${encodeURIComponent(token)}/view/${index}${query}`
  }, [token, updatedAt])

  useEffect(() => {
    if (!count) {
      setPreloaded(false)
      return undefined
    }
    let cancelled = false
    let done = 0
    setPreloaded(false)
    setFrameError('')
    const images = []
    for (let index = 0; index < count; index += 1) {
      const image = new Image()
      image.decoding = 'async'
      const finish = () => {
        done += 1
        if (!cancelled && done >= count) setPreloaded(true)
      }
      image.onload = finish
      image.onerror = () => {
        if (!cancelled) setFrameError('Не удалось загрузить кадры 2D-оборота')
        finish()
      }
      image.src = frameUrl(index)
      images.push(image)
    }
    return () => {
      cancelled = true
      for (const image of images) {
        image.onload = null
        image.onerror = null
      }
    }
  }, [count, frameUrl])

  useEffect(() => {
    if (!autoRotate || count <= 1) return undefined
    const timer = window.setInterval(() => {
      if (dragRef.current) return
      setFrameIndex((value) => (value + 1) % count)
    }, 280)
    return () => window.clearInterval(timer)
  }, [autoRotate, count])

  const shiftFrame = useCallback((delta) => {
    if (count <= 1) return
    setFrameIndex((value) => ((value + delta) % count + count) % count)
  }, [count])

  const handlePointerDown = (event) => {
    if (count <= 1 || event.button > 0) return
    dragRef.current = { pointerId: event.pointerId, startX: event.clientX, startIndex: frameRef.current, moved: false }
    try {
      event.currentTarget.setPointerCapture?.(event.pointerId)
    } catch {
      // ignore
    }
  }

  const handlePointerMove = (event) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    const delta = Math.round((drag.startX - event.clientX) / DRAG_STEP_PX)
    if (delta === 0) return
    drag.moved = true
    setFrameIndex(((drag.startIndex + delta) % count + count) % count)
  }

  const endDrag = (event) => {
    const drag = dragRef.current
    if (!drag || (event && drag.pointerId !== event.pointerId)) return
    dragRef.current = null
    try {
      event?.currentTarget?.releasePointerCapture?.(drag.pointerId)
    } catch {
      // ignore
    }
  }

  const handleKeyDown = (event) => {
    if (count <= 1) return
    if (event.key === 'ArrowLeft') {
      event.preventDefault()
      shiftFrame(-1)
    } else if (event.key === 'ArrowRight') {
      event.preventDefault()
      shiftFrame(1)
    }
  }

  const request3d = async () => {
    if (!onRequest3d || requesting || requestedLocal) return
    setRequesting(true)
    setRequestError('')
    try {
      await onRequest3d()
      setRequestedLocal(true)
    } catch (err) {
      setRequestError(err?.data?.message || err?.message || 'Не удалось отправить запрос')
    } finally {
      setRequesting(false)
    }
  }

  const readOnlyPreview = ownerPreview || adminPreview
  const shareActions = !readOnlyPreview && (onFinish || onDeleteForMe)

  return (
    <main id="main-content" className="brand-bg viewport-shell flex flex-col bg-bg text-text overflow-hidden">
      <header className="safe-header relative z-40 bg-panel border-b border-border flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <div className="min-w-0 flex-1">
            <div className="text-sm font-semibold text-white truncate leading-tight">{model?.name || 'Модель'}</div>
            <div className="text-[11px] text-muted truncate leading-tight mt-0.5">
              {model?.ownerName ? `Дизайнер: ${model.ownerName}` : 'Строгий просмотр'}
            </div>
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <span className="hidden sm:inline-flex items-center gap-1.5 rounded-full border border-amber-400/35 bg-amber-400/10 px-2.5 py-1 text-[10px] font-medium text-amber-100">
            Строгий режим · 2D-оборот
          </span>
          <Logo compact />
        </div>
      </header>

      {ownerPreview && (
        <div role="status" className="shrink-0 border-b border-sky-400/30 bg-sky-400/10 px-3 py-1.5 text-center text-[11px] leading-snug text-sky-100">
          Предпросмотр: так ссылку видит клиент · статистика не записывается
        </div>
      )}
      {adminPreview && (
        <div role="status" className="shrink-0 border-b border-sky-400/30 bg-sky-400/10 px-3 py-1.5 text-center text-[11px] leading-snug text-sky-100">
          Предпросмотр администратора · только чтение
        </div>
      )}

      <div className="flex-1 min-h-0 overflow-y-auto">
        <div className="mx-auto w-full max-w-5xl px-3 sm:px-5 py-4 space-y-4">
          <div className="rounded-2xl border border-amber-400/25 bg-amber-400/5 px-3.5 py-3 text-[11px] leading-relaxed text-amber-100/90">
            <b className="text-amber-100">Строгий просмотр.</b> Клиенту передаётся только 2D-оборот из {count || 16} кадров с водяным знаком —
            без STL, камней и 3D-геометрии. Линейка, сечение и правки точками в этом режиме недоступны.
          </div>

          {error && (
            <div role="alert" className="rounded-xl border border-danger/40 bg-danger/10 px-3.5 py-2.5 text-xs text-danger leading-relaxed">
              {error}
            </div>
          )}

          {count === 0 ? (
            <div className="rounded-2xl border border-border bg-panel p-6 text-center">
              <div className="text-sm font-semibold text-white">2D-оборот ещё не готов</div>
              <p className="mt-2 text-xs text-muted leading-relaxed">
                Дизайнер ещё не сгенерировал кадры строгого просмотра. Попросите его обновить ссылку.
              </p>
              {onRetry && (
                <button
                  type="button"
                  onClick={onRetry}
                  className="mt-4 min-h-11 h-11 px-4 rounded-lg border border-border text-silver text-sm hover:border-silver/50 transition"
                >
                  Проверить снова
                </button>
              )}
            </div>
          ) : (
            <div className="rounded-2xl border border-border bg-panel overflow-hidden shadow-2xl">
              <div
                role="group"
                aria-label={`2D-оборот модели «${model?.name || 'Модель'}». Стрелки влево и вправо переключают кадры, можно тянуть мышью или пальцем.`}
                tabIndex={0}
                onKeyDown={handleKeyDown}
                onPointerDown={handlePointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={endDrag}
                onPointerCancel={endDrag}
                onContextMenu={(event) => event.preventDefault()}
                className="relative w-full bg-[radial-gradient(circle_at_50%_35%,#262a33_0%,#121418_62%,#0b0c0f_100%)] select-none touch-none outline-none focus-visible:ring-2 focus-visible:ring-silver/60 cursor-grab active:cursor-grabbing"
                style={{ aspectRatio: `${width} / ${height}` }}
              >
                {!preloaded && !frameError && (
                  <div className="absolute inset-0 flex items-center justify-center text-xs text-muted gap-2" role="status">
                    <Spinner className="w-5 h-5" label="" /> Загружаем 2D-оборот…
                  </div>
                )}
                {frameError && (
                  <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 px-4 text-center" role="alert">
                    <div className="text-xs text-danger">{frameError}</div>
                    {onRetry && (
                      <button
                        type="button"
                        onClick={onRetry}
                        className="min-h-11 h-11 px-4 rounded-lg border border-border text-silver text-sm hover:border-silver/50 transition"
                      >
                        Обновить
                      </button>
                    )}
                  </div>
                )}
                {!frameError && (
                  <img
                    src={frameUrl(frameIndex)}
                    alt={`${model?.name || 'Модель'} — кадр ${frameIndex + 1} из ${count}`}
                    width={width}
                    height={height}
                    draggable={false}
                    onError={() => setFrameError('Не удалось загрузить кадр 2D-оборота')}
                    className={`block w-full h-full object-contain pointer-events-none transition-opacity duration-200 ${preloaded ? 'opacity-100' : 'opacity-0'}`}
                  />
                )}
                <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
                  <div className="absolute left-1/2 top-1/2 w-[150%] -translate-x-1/2 -translate-y-1/2 -rotate-[24deg] text-center font-semibold uppercase tracking-[0.35em] text-white/[0.06] text-xl sm:text-2xl whitespace-nowrap select-none">
                    JewelCast · только просмотр · JewelCast
                  </div>
                </div>
                <div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-center justify-between gap-2 bg-gradient-to-t from-black/70 to-transparent px-3 pb-3 pt-8 text-[11px] text-silver/90">
                  <span>{model?.ownerName ? `Дизайнер: ${model.ownerName}` : 'JewelCast'}</span>
                  <span className="tabular-nums">{frameIndex + 1} / {count}</span>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-3 py-2.5">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => shiftFrame(-1)}
                    disabled={count <= 1}
                    aria-label="Предыдущий кадр"
                    title="Предыдущий кадр"
                    className="w-11 h-11 rounded-xl border border-border text-silver hover:border-silver/50 transition disabled:opacity-40 flex items-center justify-center"
                  >
                    <ChevronIcon direction="left" />
                  </button>
                  <button
                    type="button"
                    onClick={() => shiftFrame(1)}
                    disabled={count <= 1}
                    aria-label="Следующий кадр"
                    title="Следующий кадр"
                    className="w-11 h-11 rounded-xl border border-border text-silver hover:border-silver/50 transition disabled:opacity-40 flex items-center justify-center"
                  >
                    <ChevronIcon direction="right" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setAutoRotate((value) => !value)}
                    disabled={count <= 1}
                    aria-pressed={autoRotate}
                    className={`min-h-11 h-11 px-3 rounded-xl border text-xs font-medium transition disabled:opacity-40 ${
                      autoRotate ? 'bg-silver text-bg border-silver' : 'border-border text-silver hover:border-silver/50'
                    }`}
                  >
                    {autoRotate ? 'Остановить' : 'Автоповорот'}
                  </button>
                </div>
                <div className="text-[10px] text-muted leading-relaxed text-right">
                  Тяните мышью/пальцем или используйте ← →
                </div>
              </div>
            </div>
          )}

          {model?.stonesTable?.length > 0 && (
            <div className="rounded-xl border border-border bg-panel/70 p-3">
              <div className="text-[10px] uppercase tracking-wider text-muted mb-2">Камни (таблица размеров)</div>
              <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
                {model.stonesTable.map((row, index) => (
                  <div key={`${index}-${row.size}-${row.count}`} className="flex items-center justify-between gap-2 border-b border-border/40 py-1 last:border-0">
                    <span className="text-silver truncate">{row.size || '—'}</span>
                    <span className="text-text font-semibold tabular-nums">{row.count || '—'}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {!readOnlyPreview && onRequest3d && (
            <div className="rounded-2xl border border-border bg-panel p-4">
              <div className="text-sm font-semibold text-white">Нужны правки на модели?</div>
              <p className="mt-1.5 text-xs text-muted leading-relaxed">
                В строгом режиме 3D-геометрия не передаётся, поэтому оставить правку точкой нельзя.
                Нажмите кнопку — дизайнер получит запрос и включит интерактивный 3D-режим с правками по этой же ссылке.
              </p>
              {requestedLocal ? (
                <div role="status" className="mt-3 rounded-xl border border-emerald-400/30 bg-emerald-400/10 px-3 py-2.5 text-xs text-emerald-200 leading-relaxed">
                  Запрос отправлен дизайнеру. Когда он включит 3D-правки, страница обновится автоматически.
                </div>
              ) : (
                <button
                  type="button"
                  onClick={request3d}
                  disabled={requesting}
                  className="mt-3 min-h-11 h-11 px-4 rounded-xl border border-sky-400/40 bg-sky-400/10 text-sky-100 text-xs font-semibold hover:bg-sky-400/15 transition disabled:opacity-50 inline-flex items-center justify-center gap-2"
                >
                  {requesting ? <Spinner className="w-4 h-4" label="" /> : <MessageIcon className="w-4 h-4" />}
                  {requesting ? 'Отправляем…' : 'Запросить 3D-правки'}
                </button>
              )}
              {requestError && (
                <div role="alert" className="mt-2 text-[11px] text-danger leading-relaxed">{requestError}</div>
              )}
            </div>
          )}

          {shareActions && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-border bg-panel p-3">
              {onFinish && (
                <button
                  type="button"
                  onClick={() => setConfirmFinishOpen(true)}
                  disabled={finishing}
                  className="min-h-11 h-11 px-4 rounded-xl border border-emerald-400/40 text-emerald-200 text-xs font-semibold hover:bg-emerald-400/10 transition disabled:opacity-50 inline-flex items-center gap-2"
                >
                  <CheckIcon className="w-4 h-4" /> Всё готово
                </button>
              )}
              {onDeleteForMe && (
                <button
                  type="button"
                  onClick={() => setConfirmDeleteOpen(true)}
                  disabled={deleting}
                  className="min-h-11 h-11 px-4 rounded-xl border border-border text-muted hover:text-danger hover:border-danger/40 text-xs font-semibold transition disabled:opacity-50 inline-flex items-center gap-2"
                >
                  <TrashIcon className="w-4 h-4" /> Удалить модель у себя
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      <Modal
        open={confirmFinishOpen}
        onClose={finishing ? undefined : () => setConfirmFinishOpen(false)}
        title="Всё готово?"
        subtitle="Закрыть ссылку и отметить, что правки не нужны"
        footer={
          <div className="flex flex-col-reverse sm:flex-row gap-2">
            <button
              type="button"
              onClick={async () => {
                if (!onFinish) return
                await onFinish()
                setConfirmFinishOpen(false)
              }}
              disabled={finishing}
              className="w-full sm:flex-1 h-11 rounded-lg bg-danger text-white text-sm font-semibold hover:opacity-90 transition disabled:opacity-50 inline-flex items-center justify-center gap-2"
            >
              {finishing && <Spinner className="w-4 h-4" label="" />}
              Да, всё готово
            </button>
            <button
              type="button"
              onClick={() => setConfirmFinishOpen(false)}
              disabled={finishing}
              className="w-full sm:w-auto h-11 px-4 rounded-lg border border-border text-silver text-sm hover:border-silver/50 transition disabled:opacity-40"
            >
              Отмена
            </button>
          </div>
        }
      >
        <div className="space-y-3 text-sm text-muted leading-relaxed">
          <div className="rounded-xl border border-amber-400/35 bg-amber-400/10 px-3.5 py-3 text-xs text-amber-100">
            <b>Внимание:</b> после нажатия «Да, всё готово» эта ссылка будет удалена и перестанет открываться у вас и у других получателей.
          </div>
          <p>Дизайнер увидит отметку «Всё готово» в кабинете и аналитике.</p>
        </div>
      </Modal>

      <Modal
        open={confirmDeleteOpen}
        onClose={deleting ? undefined : () => setConfirmDeleteOpen(false)}
        title="Удалить модель у себя?"
        subtitle="У дизайнера копия останется"
        footer={
          <div className="flex gap-2">
            <button
              type="button"
              onClick={async () => {
                if (!onDeleteForMe) return
                await onDeleteForMe()
                setConfirmDeleteOpen(false)
              }}
              disabled={deleting}
              className="flex-1 h-11 rounded-lg bg-danger text-white text-sm font-semibold hover:opacity-90 inline-flex items-center justify-center gap-2 disabled:opacity-50"
            >
              {deleting && <Spinner className="w-4 h-4" label="" />} Удалить у себя
            </button>
            <button type="button" onClick={() => setConfirmDeleteOpen(false)} className="h-11 px-4 rounded-lg border border-border text-silver text-sm">
              Отмена
            </button>
          </div>
        }
      >
        <p className="text-sm text-muted leading-relaxed">
          В этом браузере модель больше не откроется, даже по новой ссылке. Чтобы посмотреть снова,
          откройте ссылку в другом браузере или очистите данные сайта.
        </p>
      </Modal>
    </main>
  )
}
