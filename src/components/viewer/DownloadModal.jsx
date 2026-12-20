import { useEffect, useState } from 'react'
import Modal from '../ui/Modal'
import { Spinner } from '../ui/Bits'
import { shrinkFactor, scaledStats } from '../../utils'

export default function DownloadModal({ open, onClose, onConfirm, material, stats, kind = 'model', busy }) {
  const [shrink, setShrink] = useState(false)
  const [format, setFormat] = useState('png')
  const [inkSaver, setInkSaver] = useState(false)
  const isCard = kind === 'card'

  useEffect(() => {
    if (open) {
      setShrink(false)
      setFormat('png')
      setInkSaver(false)
    }
  }, [open, kind])

  const appliedShrink = !isCard && shrink
  const factor = appliedShrink ? shrinkFactor(material?.shrinkage || 0) : 1
  const adjusted = stats ? scaledStats(stats, factor) : null

  return (
    <Modal
      open={open}
      onClose={busy ? undefined : onClose}
      title={isCard ? 'Техническая карта' : 'Скачать модель'}
      subtitle={isCard ? 'A4 · виды, размеры и паспорт изделия' : 'STL для печати или фрезеровки'}
      footer={
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => onConfirm?.({ shrinkPct: appliedShrink ? material?.shrinkage || 0 : 0, format, inkSaver: isCard ? inkSaver : false })}
            disabled={busy}
            className="flex-1 h-11 rounded-lg bg-silver text-bg text-sm font-semibold hover:opacity-90 transition disabled:opacity-50 inline-flex items-center justify-center gap-2"
          >
            {busy && <Spinner className="w-4 h-4" />}
            {busy ? 'Готовим файл…' : isCard ? 'Скачать техкарту' : 'Скачать STL'}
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
        <div className="bg-bg border border-border rounded-xl p-4 flex items-center justify-between gap-4">
          <div>
            <div className="text-[10px] uppercase tracking-wider text-muted">Материал</div>
            <div className="text-sm text-text font-medium mt-0.5 flex items-center gap-2">
              <span className="w-3 h-3 rounded-full border border-white/10" style={{ backgroundColor: material?.color }} />
              {material?.name || 'Серебро 925'}
            </div>
          </div>
          {!isCard && (
            <div className="text-right">
              <div className="text-[10px] uppercase tracking-wider text-muted">Усадка</div>
              <div className="text-sm text-text font-medium mt-0.5">~{material?.shrinkage ?? 4}%</div>
            </div>
          )}
        </div>

        {isCard && (
          <>
            <div className="bg-bg border border-border rounded-xl p-3.5">
              <div className="text-[10px] uppercase tracking-wider text-muted mb-2">Формат файла</div>
              <div className="grid grid-cols-2 gap-2">
                {[
                  { id: 'png', label: 'PNG', hint: 'A4, 3508×2480' },
                  { id: 'pdf', label: 'PDF', hint: 'A4, для печати' },
                ].map((option) => (
                  <button
                    key={option.id}
                    type="button"
                    onClick={() => setFormat(option.id)}
                    className={`rounded-lg border px-3 py-2 text-left transition-colors ${
                      format === option.id
                        ? 'border-silver bg-silver/10 text-white'
                        : 'border-border text-muted hover:text-silver hover:border-silver/40'
                    }`}
                  >
                    <div className="text-xs font-semibold">{option.label}</div>
                    <div className="text-[10px] text-muted mt-0.5">{option.hint}</div>
                  </button>
                ))}
              </div>
            </div>

            <div className="bg-bg border border-border rounded-xl p-3.5 space-y-2.5">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div id="ink-saver-label" className="text-sm text-text font-medium">Режим экономии краски</div>
                  <div className="text-[11px] text-muted mt-0.5">Для печати черновиков и на домашнем принтере</div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={inkSaver}
                  aria-labelledby="ink-saver-label"
                  onClick={() => setInkSaver((value) => !value)}
                  className="relative w-12 h-11 shrink-0 rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-silver/50"
                >
                  <span
                    className={`absolute left-1 top-1/2 -translate-y-1/2 w-10 h-6 rounded-full border transition-colors ${
                      inkSaver ? 'bg-silver border-silver' : 'bg-panelLight border-border'
                    }`}
                  />
                  <span
                    className={`absolute top-1/2 -translate-y-1/2 w-5 h-5 rounded-full bg-white shadow-sm transition-all ${
                      inkSaver ? 'left-[22px]' : 'left-[6px]'
                    }`}
                  />
                </button>
              </div>
              <div className="flex items-start gap-2 text-[11px] text-muted leading-relaxed bg-panelLight/40 border border-border rounded-lg px-3 py-2">
                <span className="mt-0.5 w-4 h-4 rounded-full border border-border text-[10px] font-semibold text-silver flex items-center justify-center shrink-0" aria-hidden="true">i</span>
                <span>
                  Убирает тёмную шапку, серую подложку и заливку модели: лист остаётся белым, только тонкие контуры, размеры и текст. Данные, паспорт и логотип не меняются — экономится тонер и краска.
                </span>
              </div>
            </div>
          </>
        )}

        {!isCard && (
          <label className="flex items-start gap-3 bg-panelLight/40 border border-border rounded-xl p-3.5 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={shrink}
              onChange={(event) => setShrink(event.target.checked)}
              className="mt-0.5 w-4 h-4 accent-silver"
            />
            <span className="text-sm text-text font-medium">Учесть усадку при литье</span>
          </label>
        )}

        {stats && (
          <div className={`grid gap-2 text-xs ${isCard ? 'grid-cols-1' : 'grid-cols-2'}`}>
            <div className="bg-bg border border-border rounded-lg px-3 py-2">
              <div className="text-[10px] text-muted">Габариты {appliedShrink ? 'под литьё' : 'модели'}</div>
              <div className="text-silver font-medium mt-0.5">
                {adjusted.bbox.x.toFixed(1)} × {adjusted.bbox.y.toFixed(1)} × {adjusted.bbox.z.toFixed(1)} мм
              </div>
            </div>
            {!isCard && (
              <div className="bg-bg border border-border rounded-lg px-3 py-2">
                <div className="text-[10px] text-muted">Коэффициент</div>
                <div className="text-silver font-medium mt-0.5">×{factor.toFixed(3)}</div>
              </div>
            )}
          </div>
        )}

        {!isCard && shrink && (
          <div className="text-[11px] text-amber-300/90 bg-amber-400/10 border border-amber-400/20 rounded-lg px-3 py-2 leading-relaxed">
            Для литья сначала печатается восковая/смоляная мастер-модель с этим увеличением. Не используйте
            масштабированный файл для контроля готового изделия.
          </div>
        )}
      </div>
    </Modal>
  )
}
