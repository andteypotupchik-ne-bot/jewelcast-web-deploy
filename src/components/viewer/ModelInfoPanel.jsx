import { calculateWeight, shrinkFactor } from '../../utils'
import { formatBytes, formatDate } from '../../api'
import { Badge } from '../ui/Bits'
import { CubeIcon, RulerIcon, MessageIcon, DiamondIcon } from '../ui/icons'

export default function ModelInfoPanel({
  model,
  material,
  stats,
  meshCheck,
  partName,
  onTogglePortfolio,
  onDownloadModel,
  onDownloadCard,
  onImportStones,
  downloadsDisabled = false,
  showCommentsHint = true,
}) {
  if (!model?.stats) return null
  const displayStats = stats || model.stats
  const displayMesh = meshCheck || model.meshCheck
  const weight = calculateWeight(displayStats.volume, material?.density || 10.4)
  const factor = shrinkFactor(material?.shrinkage || 0)
  const stonesTable = Array.isArray(model.stonesTable) ? model.stonesTable : []

  return (
    <div className="p-4 space-y-4">
      {partName && (
        <div className="text-[11px] text-silver bg-panelLight/50 border border-border rounded-lg px-3 py-2">
          Деталь: <span className="font-semibold">{partName}</span>
        </div>
      )}

      <div className="bg-panelLight border border-border rounded-xl p-4 relative overflow-hidden">
        <div className="absolute left-0 top-0 bottom-0 w-1 bg-silver" />
        <div className="text-[10px] text-muted uppercase tracking-wider">{partName ? 'Вес детали' : 'Вес изделия'}</div>
        <div className="flex items-baseline gap-1.5 mt-1">
          <span className="text-3xl font-bold text-white">{weight.toFixed(2)}</span>
          <span className="text-silver text-sm">г</span>
        </div>
        <div className="flex items-center justify-between mt-3 pt-3 border-t border-border/50 text-[11px]">
          <span className="text-muted flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full border border-white/10" style={{ backgroundColor: material?.color }} />
            {material?.name}
          </span>
          <span className="text-silver">усадка ~{Number(material?.shrinkage ?? 0).toFixed(1)}%</span>
        </div>
      </div>

      <div>
        <div className="text-[10px] uppercase tracking-wider text-muted mb-2">Геометрия</div>
        <div className="space-y-0.5 text-xs">
          <Row label="Объём" value={`${displayStats.volume.toFixed(2)} мм³`} />
          <Row
            label="Габариты"
            value={`${displayStats.bbox.x.toFixed(1)} × ${displayStats.bbox.y.toFixed(1)} × ${displayStats.bbox.z.toFixed(1)} мм`}
          />
          <Row label="Полигоны" value={displayStats.polygons.toLocaleString('ru-RU')} />
          <Row label="Под литьё" value={`${(displayStats.bbox.x * factor).toFixed(1)} × ${(displayStats.bbox.y * factor).toFixed(1)} × ${(displayStats.bbox.z * factor).toFixed(1)} мм`} />
        </div>
      </div>

      <div>
        <div className="text-[10px] uppercase tracking-wider text-muted mb-2">Целостность</div>
        <Row
          label="Сетка"
          value={displayMesh?.isWatertight ? 'Герметична' : `${displayMesh?.openEdges || 0} дыр`}
          color={displayMesh?.isWatertight ? 'text-white' : 'text-danger'}
          badge={displayMesh?.isWatertight ? 'OK' : 'WARN'}
        />
      </div>

      {(onImportStones || stonesTable.length > 0 || model.stones) && (
        <div>
          <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-wider text-muted mb-2">
            <DiamondIcon className="w-3.5 h-3.5" />
            Камни
          </div>
          {onImportStones && (
            <button
              type="button"
              onClick={onImportStones}
              className="w-full h-11 desktop:h-9 rounded-lg border border-sky-400/40 text-sky-200 hover:bg-sky-400/10 text-xs desktop:text-[11px] font-semibold inline-flex items-center justify-center gap-1.5 transition-colors"
            >
              <DiamondIcon className="w-4 h-4 desktop:w-3.5 desktop:h-3.5" />
              {model.stones ? 'Камни и таблица' : 'Импортировать камни'}
            </button>
          )}
          {stonesTable.length > 0 && (
            <div className="mt-2 rounded-lg border border-border overflow-hidden text-xs">
              <div className="grid grid-cols-[1fr_auto] gap-2 bg-panelLight/60 px-3 py-2 text-[10px] uppercase tracking-wider text-muted">
                <span>Размер камня</span>
                <span className="text-right">Кол-во</span>
              </div>
              {stonesTable.map((row, index) => (
                <div key={`${index}-${row.size}-${row.count}`} className="grid grid-cols-[1fr_auto] gap-2 px-3 py-2 border-t border-border/50">
                  <span className="text-silver break-words">{row.size || '—'}</span>
                  <span className="text-text font-semibold text-right tabular-nums whitespace-nowrap">{row.count || '—'}</span>
                </div>
              ))}
            </div>
          )}
          {model.stones && stonesTable.length === 0 && (
            <div className="mt-2 text-[11px] text-muted">STL камней загружен и показан в 3D.</div>
          )}
          <div className="mt-1.5 text-[10px] text-muted leading-relaxed">
            Камни — справочный 3D-слой: не входят в расчёт веса и геометрии. Таблица заполняется вручную, на техкарте отображается только она.
          </div>
        </div>
      )}

      <div>
        <div className="text-[10px] uppercase tracking-wider text-muted mb-2">Файл</div>
        <div className="space-y-0.5 text-xs">
          <Row label="Название" value={model.name || '—'} />
          <Row label="Имя" value={model.fileName || '—'} />
          <Row label="Размер" value={formatBytes(model.size)} />
          <Row label="Загружена" value={formatDate(model.createdAt)} />
          {model.ownerName && <Row label="Дизайнер" value={model.ownerName} />}
        </div>
      </div>

      {onTogglePortfolio && (
        <button
          type="button"
          onClick={onTogglePortfolio}
          className={`w-full h-11 desktop:h-9 rounded-lg border text-xs desktop:text-[11px] font-medium transition-colors ${
            model.portfolioVisible
              ? 'border-emerald-400/30 text-emerald-300 hover:bg-emerald-400/10'
              : 'border-border text-muted hover:text-silver hover:border-silver/40'
          }`}
        >
          {model.portfolioVisible ? 'Показывается в портфолио — скрыть' : 'Показать модель в портфолио'}
        </button>
      )}

      {downloadsDisabled && (
        <div className="rounded-lg border border-border bg-bg/40 px-3 py-2.5 text-[11px] text-muted leading-relaxed">
          <span className="text-silver font-medium">Скачивание отключено.</span>{' '}
          Дизайнер запретил скачивание STL и техкарты по этой ссылке — модель доступна только для просмотра и правок.
        </div>
      )}

      {(onDownloadModel || onDownloadCard) && (
        <div className="grid grid-cols-2 gap-2 pt-1">
          {onDownloadModel && (
            <button
              type="button"
              onClick={onDownloadModel}
              className="h-11 desktop:h-10 rounded-lg bg-silver text-bg text-xs font-semibold inline-flex items-center justify-center gap-1.5 hover:opacity-90 transition"
            >
              <CubeIcon className="w-4 h-4" /> Модель
            </button>
          )}
          {onDownloadCard && (
            <button
              type="button"
              onClick={onDownloadCard}
              className="h-11 desktop:h-10 rounded-lg border border-border text-silver text-xs font-semibold inline-flex items-center justify-center gap-1.5 hover:border-silver/50 transition"
            >
              <RulerIcon className="w-4 h-4" /> Техкарта
            </button>
          )}
        </div>
      )}

      {showCommentsHint && (
        <div className="text-[10px] text-muted flex items-center gap-1.5 pt-1">
          <MessageIcon className="w-3 h-3" />
          Правки на модели видны в соседней вкладке
        </div>
      )}
    </div>
  )
}

function Row({ label, value, color = 'text-silver', badge }) {
  return (
    <div className="flex justify-between items-center py-1.5 border-b border-border/40 last:border-0 gap-3">
      <span className="text-muted shrink-0">{label}</span>
      <div className="flex items-center gap-1.5 min-w-0">
        <span className={`${color} font-medium truncate`} title={value}>{value}</span>
        {badge && (
          <Badge tone={badge === 'OK' ? 'success' : 'danger'}>{badge}</Badge>
        )}
      </div>
    </div>
  )
}
