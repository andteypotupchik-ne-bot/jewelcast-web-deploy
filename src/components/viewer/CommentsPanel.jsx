import { useState } from 'react'
import { Badge } from '../ui/Bits'
import Modal from '../ui/Modal'
import { CheckIcon, MessageIcon } from '../ui/icons'
import { formatDate } from '../../api'

export default function CommentsPanel({ comments = [], isDesigner = false, visitorLabel = '', selectedId, onSelect, onResolve, busyId }) {
  const [showResolved, setShowResolved] = useState(true)
  const [sketch, setSketch] = useState(null)
  const visible = comments.filter((comment) => showResolved || !comment.resolved)
  const unresolvedCount = comments.filter((c) => !c.resolved).length

  return (
    <div className="flex flex-col h-full">
      <div className="flex items-center justify-between px-4 pt-4 pb-2">
        <div className="flex items-center gap-2">
          <span className="text-[11px] uppercase tracking-[0.16em] text-muted">Правки на модели</span>
          {unresolvedCount > 0 && <Badge tone="danger">{unresolvedCount}</Badge>}
        </div>
        <label className="flex items-center gap-1.5 text-[10px] text-muted cursor-pointer select-none">
          <input
            type="checkbox"
            checked={showResolved}
            onChange={(event) => setShowResolved(event.target.checked)}
            className="accent-silver"
          />
          решённые
        </label>
      </div>

      <div className="flex-1 overflow-y-auto px-3 pb-4 space-y-2">
        {visible.length === 0 && (
          <div className="mt-8 text-center text-xs text-muted px-6 leading-relaxed">
            <MessageIcon className="w-8 h-8 mx-auto text-border mb-2" />
            {isDesigner ? (
              <>Пока никто не оставлял правок.<br />Клиент увидит инструмент «комментарий» по ссылке.</>
            ) : (
              <>Правок пока нет.<br />Нажмите на модель инструментом «комментарий».</>
            )}
          </div>
        )}

        {visible.map((comment) => {
          const label = comment.authorType === 'designer'
            ? 'Дизайнер'
            : visitorLabel && comment.authorName === visitorLabel
              ? 'Вы'
              : comment.authorName || 'Клиент'
          const originalIndex = comments.indexOf(comment)
          return (
            <button
              key={comment.id}
              type="button"
              onClick={() => onSelect?.(comment)}
              className={`w-full text-left rounded-xl border p-3 transition-colors ${
                selectedId === comment.id
                  ? 'border-silver/50 bg-panelLight'
                  : comment.resolved
                    ? 'border-border bg-bg/40 opacity-70'
                    : 'border-border bg-panelLight/40 hover:border-silver/30'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <span className={`w-5 h-5 rounded-full text-[10px] font-bold flex items-center justify-center shrink-0 ${
                    comment.resolved ? 'bg-border text-muted' : 'bg-[#ff453a] text-white'
                  }`}>
                    {originalIndex + 1}
                  </span>
                  <span className="text-xs font-semibold text-text truncate">{label}</span>
                  <Badge tone={comment.authorType === 'designer' ? 'silver' : 'danger'}>
                    {comment.authorType === 'designer' ? 'designer' : 'client'}
                  </Badge>
                </div>
                <span className="text-[10px] text-muted shrink-0">{formatDate(comment.createdAt)}</span>
              </div>

              {comment.text && <p className="text-xs text-silver/90 mt-2 whitespace-pre-wrap leading-relaxed">{comment.text}</p>}
              {comment.sketch && (
                <img
                  src={comment.sketch}
                  alt="Рисунок к правке"
                  className="mt-2 rounded-md border border-border max-h-28 w-auto bg-white"
                  onClick={(event) => { event.stopPropagation(); setSketch(comment.sketch) }}
                />
              )}

              {isDesigner && (
                <div className="mt-2 flex items-center justify-end">
                  <span
                    role="button"
                    tabIndex={0}
                    onClick={(event) => { event.stopPropagation(); onResolve?.(comment) }}
                    onKeyDown={(event) => { if (event.key === 'Enter') { event.stopPropagation(); onResolve?.(comment) } }}
                    className={`inline-flex items-center gap-1 text-[10px] px-2 py-1 rounded border transition-colors cursor-pointer ${
                      comment.resolved
                        ? 'border-border text-muted hover:text-silver'
                        : 'border-emerald-400/30 text-emerald-300 hover:bg-emerald-400/10'
                    } ${busyId === comment.id ? 'opacity-50 pointer-events-none' : ''}`}
                  >
                    <CheckIcon className="w-3 h-3" />
                    {comment.resolved ? 'Вернуть в работу' : 'Отметить решённой'}
                  </span>
                </div>
              )}
            </button>
          )
        })}
      </div>

      <Modal open={Boolean(sketch)} onClose={() => setSketch(null)} title="Рисунок к правке" width="max-w-2xl">
        {sketch && <img src={sketch} alt="Рисунок" className="w-full rounded-lg bg-white" />}
      </Modal>
    </div>
  )
}
