import { calculateWeight, shrinkFactor } from '../../utils'
import { formatBytes, formatDate } from '../../api'
import { Badge } from '../ui/Bits'
import { CubeIcon, RulerIcon, MessageIcon } from '../ui/icons'

export default function ModelInfoPanel({
  model,
  material,
  stats,
  meshCheck,
  smoothing,
  onToggleSmoothing,
  partName,
  onDownloadModel,
  onDownloadCard,
}) {
  if (!model?.stats) return null
  const displayStats = stats || model.stats
  const displayMesh = meshCheck || model.meshCheck
  const weight = calculateWeight(displayStats.volume, material?.density || 10.4)
  const factor = shrinkFactor(material?.shrinkage || 0)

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
          <span className="text-silver">усадка ~{material?.shrinkage}%</span>
        </div>
      </div>

      <div className="flex items-center justify-between gap-3 bg-panelLight/40 border border-border rounded-xl px-3 py-2.5">
        <div>
          <div className="text-xs font-medium text-text">Сглаживание граней</div>
          <div className="text-[10px] text-muted mt-0.5">Для сборки и всех деталей</div>
        </div>
        <button
          type="button"
          onClick={() => onToggleSmoothing?.(!smoothing)}
          disabled={!onToggleSmoothing}
          className={`h-8 px-3 rounded-lg text-[11px] font-semibold border transition-colors ${
            smoothing
              ? 'bg-silver text-bg border-silver'
              : 'bg-bg text-silver border-border hover:border-silver/50'
          } disabled:opacity-50`}
        >
          {smoothing ? 'Гладко' : 'Грани'}
        </button>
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

      <div>
        <div className="text-[10px] uppercase tracking-wider text-muted mb-2">Файл</div>
        <div className="space-y-0.5 text-xs">
          <Row label="Имя" value={model.fileName || '—'} />
          <Row label="Размер" value={formatBytes(model.size)} />
          <Row label="Загружена" value={formatDate(model.createdAt)} />
          {model.ownerName && <Row label="Дизайнер" value={model.ownerName} />}
        </div>
      </div>

      {(onDownloadModel || onDownloadCard) && (
        <div className="grid grid-cols-2 gap-2 pt-1">
          {onDownloadModel && (
            <button
              type="button"
              onClick={onDownloadModel}
              className="h-10 rounded-lg bg-silver text-bg text-xs font-semibold inline-flex items-center justify-center gap-1.5 hover:opacity-90 transition"
            >
              <CubeIcon className="w-4 h-4" /> Модель
            </button>
          )}
          {onDownloadCard && (
            <button
              type="button"
              onClick={onDownloadCard}
              className="h-10 rounded-lg border border-border text-silver text-xs font-semibold inline-flex items-center justify-center gap-1.5 hover:border-silver/50 transition"
            >
              <RulerIcon className="w-4 h-4" /> Техкарта
            </button>
          )}
        </div>
      )}

      <div className="text-[10px] text-muted flex items-center gap-1.5 pt-1">
        <MessageIcon className="w-3 h-3" />
        Правки на модели видны в соседней вкладке
      </div>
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
