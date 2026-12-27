import { useEffect, useState } from 'react'
import Modal from '../ui/Modal'
import { Spinner } from '../ui/Bits'
import { shrinkFactor, scaledStats } from '../../utils'

const DEFAULT_MATERIAL = { name: 'Серебро 925', shrinkage: 4, color: '#D9DDE3' }

export default function DownloadModal({ open, onClose, onConfirm, material, stats, kind = 'model', busy, downloadsDisabled = false }) {
  const [shrink, setShrink] = useState(false)
  const [format, setFormat] = useState('png')
  const [inkSaver, setInkSaver] = useState(false)
  const [inkHelpHover, setInkHelpHover] = useState(false)
  const [inkHelpOpen, setInkHelpOpen] = useState(false)
  const showInkHelp = inkHelpHover || inkHelpOpen
  const isCard = kind === 'card'
  const activeMaterial = material || DEFAULT_MATERIAL
  const shrinkage = Number(activeMaterial.shrinkage ?? 0) || 0
  const blocked = Boolean(busy || downloadsDisabled)

  useEffect(() => {
    if (open) {
      setShrink(false)
      setFormat('png')
      setInkSaver(false)
      setInkHelpHover(false)
      setInkHelpOpen(false)
    }
  }, [open, kind])

  const appliedShrink = !isCard && shrink
  const factor = appliedShrink ? shrinkFactor(shrinkage) : 1
  const adjusted = stats ? scaledStats(stats, factor) : null
  const bbox = adjusted?.bbox

  const confirm = () => {
    if (blocked) return
    onConfirm?.({
      shrinkPct: appliedShrink ? shrinkage : 0,
      format: isCard ? format : 'png',
      inkSaver: isCard ? inkSaver : false,
    })
  }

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
            onClick={confirm}
            disabled={blocked}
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
              <span className="w-3 h-3 rounded-full border border-white/10" style={{ backgroundColor: activeMaterial.color }} />
              {activeMaterial.name}
            </div>
          </div>
          {!isCard && (
            <div className="text-right">
              <div className="text-[10px] uppercase tracking-wider text-muted">Усадка</div>
              <div className="text-sm text-text font-medium mt-0.5">~{shrinkage.toFixed(1)}%</div>
            </div>
          )}
        </div>

        {downloadsDisabled && (
          <div className="text-[11px] text-amber-300/90 bg-amber-400/10 border border-amber-400/20 rounded-lg px-3 py-2 leading-relaxed">
            Скачивание отключено дизайнером — файлы по этой ссылке недоступны.
          </div>
        )}

        {isCard && (
          <>
            <div className="bg-bg border border-border rounded-xl p-3.5">
              <div id="card-format-label" className="text-[10px] uppercase tracking-wider text-muted mb-2">Формат файла</div>
              <div className="grid grid-cols-2 gap-2" role="group" aria-labelledby="card-format-label">
                {[
                  { id: 'png', label: 'PNG', hint: 'A4, 3508×2480' },
                  { id: 'pdf', label: 'PDF', hint: 'A4, для печати' },
                ].map((option) => (
                  <button
                    key={option.id}
                    type="button"
                    onClick={() => setFormat(option.id)}
                    aria-pressed={format === option.id}
                    className={`min-h-11 rounded-lg border px-3 py-2 text-left transition-colors ${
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

            <div className="bg-bg border border-border rounded-xl p-3.5">
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div id="ink-saver-label" className="text-sm text-text font-medium">Режим экономии краски</div>
                  <div className="text-[11px] text-muted mt-0.5">Для печати черновиков и на домашнем принтере</div>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <div className="relative">
                    <button
                      type="button"
                      aria-label="Как работает режим экономии краски"
                      aria-expanded={showInkHelp}
                      aria-describedby={showInkHelp ? 'ink-saver-help' : undefined}
                      onPointerEnter={(event) => { if (event.pointerType === 'mouse') setInkHelpHover(true) }}
                      onPointerLeave={(event) => { if (event.pointerType === 'mouse') setInkHelpHover(false) }}
                      onClick={() => setInkHelpOpen((value) => !value)}
                      className="w-11 h-11 rounded-lg text-muted hover:text-silver focus:outline-none focus-visible:ring-2 focus-visible:ring-silver/50 flex items-center justify-center"
                    >
                      <span className="w-6 h-6 rounded-full border border-border text-xs font-bold flex items-center justify-center" aria-hidden="true">?</span>
                    </button>
                    {showInkHelp && (
                      <div
                        id="ink-saver-help"
                        role="tooltip"
                        className="absolute bottom-full -right-6 z-40 mb-1 w-[min(280px,calc(100vw-72px))] rounded-xl border border-border bg-panel p-3 text-[11px] leading-relaxed text-muted shadow-2xl animate-fade-in"
                      >
                        <div className="text-xs font-semibold text-silver mb-1">Режим экономии краски</div>
                        Убирает тёмную шапку, серую подложку и заливку модели: лист остаётся белым — только тонкие контуры, размеры и текст. Данные, паспорт и логотип не меняются. Меньше тонера и краски при печати.
                      </div>
                    )}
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
                      className={`absolute left-[6px] top-1/2 -translate-y-1/2 w-5 h-5 rounded-full bg-white shadow-sm transition-transform ${
                        inkSaver ? 'translate-x-4' : 'translate-x-0'
                      }`}
                    />
                  </button>
                </div>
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

        {stats && bbox && (
          <div className={`grid gap-2 text-xs ${isCard ? 'grid-cols-1' : 'grid-cols-2'}`}>
            <div className="bg-bg border border-border rounded-lg px-3 py-2">
              <div className="text-[10px] text-muted">Габариты {appliedShrink ? 'под литьё' : 'модели'}</div>
              <div className="text-silver font-medium mt-0.5">
                {(Number(bbox.x) || 0).toFixed(1)} × {(Number(bbox.y) || 0).toFixed(1)} × {(Number(bbox.z) || 0).toFixed(1)} мм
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

        {appliedShrink && shrinkage > 0 && (
          <div className="text-[11px] text-amber-300/90 bg-amber-400/10 border border-amber-400/20 rounded-lg px-3 py-2 leading-relaxed">
            Для литья сначала печатается восковая/смоляная мастер-модель с этим увеличением. Не используйте
            масштабированный файл для контроля готового изделия.
          </div>
        )}
      </div>
    </Modal>
  )
}
