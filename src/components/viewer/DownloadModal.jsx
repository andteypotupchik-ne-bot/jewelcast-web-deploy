import { useEffect, useState } from 'react'
import Modal from '../ui/Modal'
import { Spinner } from '../ui/Bits'
import { shrinkFactor, scaledStats } from '../../utils'

export default function DownloadModal({ open, onClose, onConfirm, material, stats, kind = 'model', busy }) {
  const [shrink, setShrink] = useState(false)

  useEffect(() => {
    if (open) setShrink(false)
  }, [open])

  const factor = shrink ? shrinkFactor(material?.shrinkage || 0) : 1
  const adjusted = stats ? scaledStats(stats, factor) : null
  const isCard = kind === 'card'

  return (
    <Modal
      open={open}
      onClose={busy ? undefined : onClose}
      title={isCard ? 'Техническая карта' : 'Скачать модель'}
      subtitle={isCard ? 'PNG A4 · виды, размеры, вес' : 'STL для печати или фрезеровки'}
      footer={
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => onConfirm?.({ shrinkPct: shrink ? material?.shrinkage || 0 : 0 })}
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
          <div className="text-right">
            <div className="text-[10px] uppercase tracking-wider text-muted">Усадка</div>
            <div className="text-sm text-text font-medium mt-0.5">~{material?.shrinkage ?? 4}%</div>
          </div>
        </div>

        <label className="flex items-start gap-3 bg-panelLight/40 border border-border rounded-xl p-3.5 cursor-pointer select-none">
          <input
            type="checkbox"
            checked={shrink}
            onChange={(event) => setShrink(event.target.checked)}
            className="mt-0.5 w-4 h-4 accent-silver"
          />
          <span>
            <span className="text-sm text-text font-medium">Учесть усадку при литье</span>
            <span className="block text-[11px] text-muted mt-1 leading-relaxed">
              Модель масштабируется на ×{factor.toFixed(3)}, чтобы после заливки металла изделие совпало с 3D-размером.
            </span>
          </span>
        </label>

        {stats && (
          <div className="grid grid-cols-2 gap-2 text-xs">
            <div className="bg-bg border border-border rounded-lg px-3 py-2">
              <div className="text-[10px] text-muted">Габариты {shrink ? 'под литьё' : 'модели'}</div>
              <div className="text-silver font-medium mt-0.5">
                {adjusted.bbox.x.toFixed(1)} × {adjusted.bbox.y.toFixed(1)} × {adjusted.bbox.z.toFixed(1)} мм
              </div>
            </div>
            <div className="bg-bg border border-border rounded-lg px-3 py-2">
              <div className="text-[10px] text-muted">Коэффициент</div>
              <div className="text-silver font-medium mt-0.5">×{factor.toFixed(3)}</div>
            </div>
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
