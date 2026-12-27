import { useEffect, useRef, useState } from 'react'
import { Badge, Spinner } from '../ui/Bits'
import Modal from '../ui/Modal'
import { CheckIcon, EyeIcon, EyeOffIcon, MessageIcon, PlusIcon, TrashIcon } from '../ui/icons'
import { formatDate } from '../../api'

const FILTERS = [
  { id: 'all', label: 'Все' },
  { id: 'active', label: 'Активные' },
  { id: 'resolved', label: 'Решённые' },
  { id: 'hidden', label: 'Скрытые' },
]

const SCOPES = [
  { id: 'part', label: 'Текущая деталь' },
  { id: 'all', label: 'Все детали' },
]

export default function CommentsPanel({
  comments = [],
  allComments = [],
  parts = [],
  unreadIds = [],
  activePartId = 'assembly',
  activePartName = '',
  hasParts = false,
  isDesigner = false,
  visitorLabel = '',
  selectedId,
  onSelect,
  onResolve,
  onDelete,
  onReply,
  onModerate,
  onStartComment,
  onNoEdits,
  noEditsBusy = false,
  busyId,
}) {
  const [filter, setFilter] = useState('all')
  const [scope, setScope] = useState('part')
  const [sketch, setSketch] = useState(null)
  const [replyId, setReplyId] = useState(null)
  const [replyText, setReplyText] = useState('')
  const cardRefs = useRef(new Map())
  const busy = Boolean(busyId)
  const unreadSet = unreadIds instanceof Set ? unreadIds : new Set(Array.isArray(unreadIds) ? unreadIds : [])
  const effectiveScope = hasParts ? scope : 'part'
  const allPartComments = Array.isArray(allComments) && allComments.length > 0 ? allComments : comments
  const baseComments = effectiveScope === 'all' ? allPartComments : comments
  // Клиенту скрытые правки не показываем даже в режиме «Все детали».
  const scopedComments = isDesigner ? baseComments : baseComments.filter((comment) => !comment.hidden)

  const partNames = new Map((Array.isArray(parts) ? parts : []).filter(Boolean).map((part) => [part.id, part.name]))
  const partLabelFor = (comment) => {
    const partId = comment?.partId || 'assembly'
    if (partId === 'assembly') return 'Вся сборка'
    return partNames.get(partId) || (partId === activePartId ? activePartName : '') || 'Деталь'
  }

  const unresolvedCount = scopedComments.filter((comment) => !comment.resolved && !comment.hidden).length
  const resolvedCount = scopedComments.filter((comment) => comment.resolved && !comment.hidden).length
  const hiddenCount = scopedComments.filter((comment) => comment.hidden).length
  const filters = isDesigner ? FILTERS : FILTERS.filter((option) => option.id !== 'hidden')
  const activeFilter = filters.some((option) => option.id === filter) ? filter : 'all'
  const visible = scopedComments.filter((comment) => {
    if (activeFilter === 'active') return !comment.resolved && !comment.hidden
    if (activeFilter === 'resolved') return comment.resolved && !comment.hidden
    if (activeFilter === 'hidden') return comment.hidden
    return true
  })
  const otherCount = allPartComments.filter((comment) => (
    !comment.hidden && (comment.partId || 'assembly') !== activePartId
  )).length
  const contextLabel = effectiveScope === 'all'
    ? 'Все детали'
    : activePartName
      ? `Деталь: ${activePartName}`
      : hasParts
        ? 'Вся сборка'
        : 'Вся модель'
  const commentNumbers = new Map(scopedComments.map((comment, index) => [comment.id, index + 1]))
  const selectedComment = selectedId ? scopedComments.find((comment) => comment.id === selectedId) : null
  const selectedHidden = Boolean(selectedComment?.hidden)
  const selectedResolved = Boolean(selectedComment?.resolved)

  useEffect(() => {
    if (!selectedId || !selectedComment) return
    if (selectedHidden && activeFilter !== 'all' && activeFilter !== 'hidden') setFilter('all')
    if (!selectedHidden && activeFilter === 'hidden') setFilter('all')
    if (!selectedHidden && activeFilter === 'active' && selectedResolved) setFilter('all')
    if (!selectedHidden && activeFilter === 'resolved' && !selectedResolved) setFilter('all')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId, selectedHidden, selectedResolved, effectiveScope])

  useEffect(() => {
    if (!selectedId) return
    const node = cardRefs.current.get(selectedId)
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    node?.scrollIntoView?.({ block: 'center', behavior: reduced ? 'auto' : 'smooth' })
  }, [selectedId, activeFilter, effectiveScope])

  useEffect(() => {
    if (!replyId) return
    const target = scopedComments.find((comment) => comment.id === replyId)
    if (!target || target.hidden) {
      setReplyId(null)
      setReplyText('')
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scopedComments, replyId])

  return (
    <div className="flex flex-col h-full">
      <div className="px-4 pt-4 pb-3 border-b border-border/60">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="text-[11px] uppercase tracking-[0.16em] text-muted">Правки</span>
              {unresolvedCount > 0 && <Badge tone="danger">{unresolvedCount} в работе</Badge>}
            </div>
            <div className="mt-1 text-[11px] text-silver truncate" title={contextLabel}>{contextLabel}</div>
          </div>
          {onStartComment && scopedComments.length > 0 && (
            <button
              type="button"
              onClick={onStartComment}
              className="h-11 px-3.5 desktop:h-8 desktop:px-2.5 rounded-lg bg-silver text-bg text-xs desktop:text-[11px] font-semibold inline-flex items-center gap-1.5 hover:opacity-90 transition shrink-0"
            >
              <PlusIcon className="w-4 h-4 desktop:w-3.5 desktop:h-3.5" />
              Добавить
            </button>
          )}
        </div>

        {hasParts && (
          <div
            role="group"
            aria-label="Область показа правок"
            className="mt-3 grid grid-cols-2 gap-1 rounded-lg border border-border bg-bg p-1"
          >
            {SCOPES.map((option) => {
              const active = effectiveScope === option.id
              return (
                <button
                  key={option.id}
                  type="button"
                  onClick={() => setScope(option.id)}
                  aria-pressed={active}
                  className={`min-h-11 desktop:min-h-8 px-2 rounded-md text-xs desktop:text-[11px] font-medium transition-colors ${
                    active
                      ? 'bg-silver text-bg'
                      : 'text-muted hover:text-silver hover:bg-panelLight/60'
                  }`}
                >
                  {option.label}
                </button>
              )
            })}
          </div>
        )}

        {onNoEdits && (
          <div className="mt-3">
            <button
              type="button"
              onClick={onNoEdits}
              disabled={noEditsBusy}
              className="w-full h-11 desktop:h-9 rounded-lg border border-emerald-400/40 text-emerald-200 hover:bg-emerald-400/10 transition-colors disabled:opacity-60 text-xs desktop:text-[11px] font-semibold inline-flex items-center justify-center gap-1.5"
            >
              {noEditsBusy ? <Spinner className="w-4 h-4 desktop:w-3.5 desktop:h-3.5" /> : <CheckIcon className="w-4 h-4 desktop:w-3.5 desktop:h-3.5" />}
              {noEditsBusy ? 'Закрываем ссылку…' : 'Всё готово'}
            </button>
            <div className="mt-1.5 text-[10px] text-muted leading-relaxed text-center">
              Ссылка закроется. Для новых правок дизайнер создаст новую.
            </div>
          </div>
        )}

        {scopedComments.length > 0 && (
          <div className="mt-3 flex flex-wrap items-center gap-1.5">
            {filters.map((option) => {
              const active = activeFilter === option.id
              const count = option.id === 'all'
                ? scopedComments.length
                : option.id === 'active'
                  ? unresolvedCount
                  : option.id === 'resolved'
                    ? resolvedCount
                    : hiddenCount
              return (
                <button
                  key={option.id}
                  type="button"
                  onClick={() => setFilter(option.id)}
                  aria-pressed={active}
                  className={`h-11 px-3 desktop:h-7 desktop:px-2.5 rounded-full border text-xs desktop:text-[10px] font-medium whitespace-nowrap transition-colors ${
                    active
                      ? 'bg-silver text-bg border-silver'
                      : 'border-border text-muted hover:text-silver hover:border-silver/40'
                  }`}
                >
                  {option.label}
                  <span className={`ml-1.5 ${active ? 'text-bg/60' : 'text-muted/70'}`}>{count}</span>
                </button>
              )
            })}
          </div>
        )}

        {hasParts && effectiveScope === 'part' && otherCount > 0 && (
          <button
            type="button"
            onClick={() => setScope('all')}
            className="mt-2.5 w-full min-h-11 desktop:min-h-0 rounded-lg px-0 py-1 text-left text-[10px] text-muted hover:text-silver leading-relaxed break-words transition-colors underline decoration-border underline-offset-2 hover:decoration-silver"
          >
            {activePartId === 'assembly'
              ? `Ещё ${otherCount} ${plural(otherCount, ['правка', 'правки', 'правок'])} на деталях — показать все детали.`
              : `Ещё ${otherCount} ${plural(otherCount, ['правка', 'правки', 'правок'])} на сборке и других деталях — показать все детали.`}
          </button>
        )}
      </div>

      <div className="flex-1 overflow-y-auto px-3 py-3 space-y-2">
        {visible.length === 0 && (
          <div className="mt-6 text-center text-xs text-muted px-4 leading-relaxed">
            <MessageIcon className="w-8 h-8 mx-auto text-border mb-2" />
            {scopedComments.length === 0 ? (
              <>
                <div className="text-xs font-semibold text-text">Правок пока нет</div>
                <div className="mt-1 text-[11px]">
                  {isDesigner
                    ? onStartComment
                      ? 'Оставьте первую правку — она появится меткой на модели.'
                      : 'Когда клиент оставит правку, она появится здесь.'
                    : onStartComment
                      ? onNoEdits
                        ? 'Оставьте правку по кнопке ниже или нажмите «Всё готово».'
                        : 'Нажмите кнопку ниже и кликните по изделию в нужном месте.'
                      : 'В этом режиме правки недоступны.'}
                </div>
                {onStartComment && (
                  <button
                    type="button"
                    onClick={onStartComment}
                    className="mt-3 h-11 px-4 rounded-lg bg-silver text-bg text-xs desktop:h-8 desktop:px-3 desktop:text-[11px] font-semibold inline-flex items-center gap-1.5 hover:opacity-90 transition"
                  >
                    <PlusIcon className="w-4 h-4 desktop:w-3.5 desktop:h-3.5" />
                    Оставить правку
                  </button>
                )}
              </>
            ) : (
              <>
                <div className="text-xs font-semibold text-text">
                  {activeFilter === 'hidden'
                    ? 'Скрытых правок нет'
                    : activeFilter === 'active'
                      ? 'Активных правок нет'
                      : 'Решённых правок нет'}
                </div>
                <div className="mt-1 text-[11px]">
                  {activeFilter === 'hidden'
                    ? 'Скрытые от клиента правки появятся здесь — их можно вернуть в любой момент.'
                    : activeFilter === 'active'
                      ? effectiveScope === 'all'
                        ? 'Все правки уже отмечены решёнными.'
                        : 'Все правки по этой детали уже отмечены решёнными.'
                      : 'Отметьте правку решённой — она появится здесь.'}
                </div>
                <button
                  type="button"
                  onClick={() => setFilter('all')}
                  className="mt-3 h-11 px-4 desktop:h-8 desktop:px-3 rounded-lg border border-border text-xs desktop:text-[11px] text-silver hover:border-silver/50 transition"
                >
                  Показать все
                </button>
              </>
            )}
          </div>
        )}

        {visible.map((comment) => {
          const number = commentNumbers.get(comment.id) || 0
          const selected = selectedId === comment.id
          const itemBusy = busyId === comment.id
          const unread = unreadSet.has(comment.id)
          const label = comment.authorType === 'designer'
            ? (isDesigner ? 'Вы' : 'Дизайнер')
            : visitorLabel && comment.authorName === visitorLabel
              ? 'Вы'
              : comment.authorName || 'Клиент'
          const canDelete = Boolean(onDelete) && (isDesigner || label === 'Вы')
          return (
            <div
              key={comment.id}
              ref={(node) => {
                if (node) cardRefs.current.set(comment.id, node)
                else cardRefs.current.delete(comment.id)
              }}
              onClick={() => onSelect?.(comment)}
              className={`w-full text-left rounded-xl border p-3 transition-colors cursor-pointer ${
                selected
                  ? 'border-silver/50 bg-panelLight'
                  : comment.hidden
                    ? 'border-dashed border-border bg-bg/30 opacity-80'
                    : comment.resolved
                      ? 'border-border bg-bg/40'
                      : 'border-border bg-panelLight/40 hover:border-silver/30'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <button
                  type="button"
                  onClick={(event) => { event.stopPropagation(); onSelect?.(comment) }}
                  aria-pressed={selected}
                  className="flex items-center gap-2 min-w-0 text-left rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-silver/50"
                >
                  <span className={`w-6 h-6 rounded-full text-[10px] font-bold flex items-center justify-center shrink-0 ${
                    comment.hidden
                      ? 'bg-panelLight text-muted border border-border'
                      : comment.resolved
                        ? 'bg-border text-muted'
                        : 'bg-[#ff453a] text-white'
                  }`}>
                    {number}
                  </span>
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="text-xs font-semibold text-text truncate min-w-0">{label}</span>
                      {unread && (
                        <span
                          className="w-2 h-2 rounded-full bg-sky-400 shrink-0"
                          title="Есть новое обновление от дизайнера"
                        >
                          <span className="sr-only">новое обновление</span>
                        </span>
                      )}
                      {comment.authorType !== 'designer' && label !== 'Вы' && (
                        <Badge tone="danger" className="shrink-0">клиент</Badge>
                      )}
                    </div>
                    <div className="text-[10px] text-muted mt-0.5">{formatDate(comment.createdAt)}</div>
                  </div>
                </button>
                <div className="flex items-center gap-1.5 shrink-0">
                  {comment.hidden ? (
                    <Badge>скрыто</Badge>
                  ) : (
                    <Badge tone={comment.resolved ? 'success' : 'danger'}>
                      {comment.resolved ? 'решено' : 'в работе'}
                    </Badge>
                  )}
                  {isDesigner && onModerate && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={(event) => { event.stopPropagation(); onModerate(comment) }}
                      title={comment.hidden ? 'Показать правку клиенту' : 'Скрыть правку от клиента'}
                      aria-label={comment.hidden ? 'Показать правку клиенту' : 'Скрыть правку от клиента'}
                      className={`w-11 h-11 desktop:w-6 desktop:h-6 rounded-lg desktop:rounded-md border transition-colors flex items-center justify-center disabled:opacity-40 ${
                        comment.hidden
                          ? 'border-silver/40 text-silver hover:border-silver/70'
                          : 'border-border text-muted hover:text-silver hover:border-silver/40'
                      }`}
                    >
                      {itemBusy ? (
                        <Spinner className="w-3 h-3" />
                      ) : comment.hidden ? (
                        <EyeIcon className="w-3.5 h-3.5" />
                      ) : (
                        <EyeOffIcon className="w-3.5 h-3.5" />
                      )}
                    </button>
                  )}
                  {canDelete && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={(event) => { event.stopPropagation(); onDelete?.(comment) }}
                      title="Удалить правку"
                      aria-label="Удалить правку"
                      className="w-11 h-11 desktop:w-6 desktop:h-6 rounded-lg desktop:rounded-md border border-border text-muted hover:text-danger hover:border-danger/40 transition-colors flex items-center justify-center disabled:opacity-40"
                    >
                      <TrashIcon className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>

              {hasParts && (
                <div className="mt-2">
                  <span className="inline-flex max-w-full items-center rounded-md border border-border bg-bg/60 px-1.5 py-0.5 text-[10px] text-muted">
                    <span className="truncate">{partLabelFor(comment)}</span>
                  </span>
                </div>
              )}

              {comment.hidden && (
                <div className="mt-2 text-[10px] text-muted leading-relaxed break-words">
                  Правка скрыта из публичной ссылки и не показывается клиенту.
                </div>
              )}

              {comment.text && (
                <p className={`text-xs mt-2.5 whitespace-pre-wrap break-words leading-relaxed ${
                  comment.hidden ? 'text-muted line-through decoration-border' : comment.resolved ? 'text-muted' : 'text-silver/90'
                }`}>
                  {comment.text}
                </p>
              )}

              {comment.sketch && (
                <button
                  type="button"
                  onClick={(event) => { event.stopPropagation(); setSketch(comment.sketch) }}
                  className="mt-2 block rounded-md border border-border overflow-hidden bg-white hover:border-silver/50 transition-colors"
                  title="Открыть рисунок"
                  aria-label="Открыть рисунок к правке"
                >
                  <img src={comment.sketch} alt="Рисунок к правке" className="max-h-28 w-auto" />
                </button>
              )}

              {comment.reply && (
                <div className="mt-2.5 rounded-lg border border-silver/20 bg-silver/5 px-2.5 py-2">
                  <div className="text-[10px] uppercase tracking-wider text-muted">Ответ дизайнера</div>
                  <p className="text-xs text-silver mt-1 whitespace-pre-wrap break-words leading-relaxed">{comment.reply}</p>
                  {comment.repliedAt && (
                    <div className="text-[10px] text-muted mt-1">{formatDate(comment.repliedAt)}</div>
                  )}
                </div>
              )}

              {isDesigner && onReply && !comment.hidden && (
                replyId === comment.id ? (
                  <div className="mt-2.5 space-y-1.5" onClick={(event) => event.stopPropagation()}>
                    <textarea
                      value={replyText}
                      onChange={(event) => setReplyText(event.target.value)}
                      autoFocus
                      rows={2}
                      maxLength={2000}
                      aria-label="Ответ клиенту"
                      placeholder="Что исправлено или что уточнить у клиента"
                      className="w-full bg-bg border border-border rounded-lg px-2.5 py-2 text-base desktop:text-xs text-text placeholder:text-muted/60 outline-none focus:border-silver/60 resize-y"
                    />
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={async () => {
                          if (busy) return
                          const nextReply = replyText.trim()
                          try {
                            const saved = await onReply?.(comment, nextReply)
                            if (saved !== false) {
                              setReplyId(null)
                              setReplyText('')
                            }
                          } catch {
                            // Ошибку показывает родитель; черновик ответа сохраняем.
                          }
                        }}
                        className="flex-1 h-11 desktop:h-8 rounded-lg bg-silver text-bg text-xs desktop:text-[11px] font-semibold hover:opacity-90 transition disabled:opacity-50 inline-flex items-center justify-center gap-1.5"
                      >
                        {itemBusy && <Spinner className="w-3.5 h-3.5" />}
                        Сохранить ответ
                      </button>
                      <button
                        type="button"
                        onClick={() => { setReplyId(null); setReplyText('') }}
                        className="h-11 desktop:h-8 px-3 desktop:px-2.5 rounded-lg border border-border text-xs desktop:text-[11px] text-muted hover:text-silver transition"
                      >
                        Отмена
                      </button>
                    </div>
                  </div>
                ) : (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={(event) => {
                      event.stopPropagation()
                      setReplyId(comment.id)
                      setReplyText(comment.reply || '')
                    }}
                    className="mt-2 w-full h-11 desktop:h-8 rounded-lg border border-border text-xs desktop:text-[11px] font-medium text-silver hover:border-silver/50 transition-colors disabled:opacity-50"
                  >
                    {comment.reply ? 'Изменить ответ' : 'Ответить клиенту'}
                  </button>
                )
              )}

              {isDesigner && comment.hidden && onModerate && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={(event) => { event.stopPropagation(); onModerate(comment) }}
                  className="mt-2 w-full h-11 desktop:h-8 rounded-lg border border-silver/30 text-xs desktop:text-[11px] font-medium text-silver inline-flex items-center justify-center gap-1.5 hover:bg-silver/10 transition-colors disabled:opacity-50"
                >
                  {itemBusy ? <Spinner className="w-3.5 h-3.5" /> : <EyeIcon className="w-3.5 h-3.5" />}
                  Показать клиенту
                </button>
              )}

              {isDesigner && onResolve && !comment.hidden && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={(event) => { event.stopPropagation(); onResolve(comment) }}
                  className={`mt-2 w-full h-11 desktop:h-8 rounded-lg border text-xs desktop:text-[11px] font-medium inline-flex items-center justify-center gap-1.5 transition-colors disabled:opacity-50 ${
                    comment.resolved
                      ? 'border-border text-muted hover:text-silver hover:border-silver/40'
                      : 'border-emerald-400/30 text-emerald-300 hover:bg-emerald-400/10'
                  }`}
                >
                  {itemBusy ? <Spinner className="w-3.5 h-3.5" /> : <CheckIcon className="w-3.5 h-3.5" />}
                  {comment.resolved ? 'Вернуть в работу' : 'Отметить решённой'}
                </button>
              )}
            </div>
          )
        })}
      </div>

      <Modal open={Boolean(sketch)} onClose={() => setSketch(null)} title="Рисунок к правке" width="max-w-2xl">
        {sketch && <img src={sketch} alt="Рисунок" className="w-full rounded-lg bg-white" />}
      </Modal>
    </div>
  )
}

function plural(count, forms) {
  const n = Math.abs(count) % 100
  const n1 = n % 10
  if (n > 10 && n < 20) return forms[2]
  if (n1 > 1 && n1 < 5) return forms[1]
  if (n1 === 1) return forms[0]
  return forms[2]
}
