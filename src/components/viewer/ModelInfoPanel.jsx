import { useEffect, useRef, useState } from 'react'
import { useStore } from '../../store'
import { calculateWeight, shrinkFactor } from '../../utils'
import { DFM_THIN_WALL_MM, summarizeDfm } from '../../dfm'
import { STONE_TYPES, calculateStoneCarats } from '../../components3d'
import { formatBytes, formatDate } from '../../api'
import { Badge } from '../ui/Bits'
import { CubeIcon, RulerIcon, MessageIcon, DiamondIcon, CopyIcon, CheckIcon, EyeIcon, EyeOffIcon, DownloadIcon } from '../ui/icons'

const DEFAULT_MATERIAL = { name: 'Серебро 925', density: 10.4, shrinkage: 4, color: '#D9DDE3' }

function buildSpecsText({
  model,
  partName,
  material,
  volume,
  weight,
  bbox,
  polygons,
  meshKnown,
  meshOk,
  mesh,
  dfm,
  stonesTable,
  stonesCarats,
  stonesWeight,
  stoneType,
}) {
  const lines = [
    `Изделие: ${model.name || '—'}`,
    partName ? `Деталь: ${partName}` : null,
    `Материал: ${material.name} (плотность ${material.density ?? '—'} г/см³, усадка ~${Number(material.shrinkage ?? 0).toFixed(1)}%)`,
    `Вес металла: ${weight.toFixed(2)} г`,
    stonesCarats != null ? `Вставки (${stoneType?.name || 'Бриллиант'}, оценка по STL): ≈ ${stonesCarats.toFixed(2)} ct` : null,
    stonesWeight != null ? `Общий вес с камнями (оценка): ≈ ${(weight + stonesWeight).toFixed(2)} г` : null,
    `Габариты: ${bbox.x.toFixed(1)} × ${bbox.y.toFixed(1)} × ${bbox.z.toFixed(1)} мм`,
    `Объём: ${volume.toFixed(2)} мм³`,
    `Полигоны: ${polygons.toLocaleString('ru-RU')}`,
    `Сетка: ${meshKnown ? (meshOk ? 'герметична' : `${Number(mesh?.openEdges) || 0} дыр`) : '—'}`,
    dfm.known
      ? `Мин. толщина стенки: ${dfm.minWallThickness != null ? `${dfm.minWallThickness.toFixed(2)} мм` : '—'}; тоньше ${String(DFM_THIN_WALL_MM).replace('.', ',')} мм: ${dfm.thinAreaPercent.toFixed(1)}% площади`
      : null,
    dfm.known
      ? `Самопересечения: ${dfm.selfIntersections}; вывернутые нормали: ${dfm.invertedNormals ? 'да' : 'нет'}`
      : null,
    model.fileName ? `Файл: ${model.fileName}` : null,
    model.ownerName ? `Дизайнер: ${model.ownerName}` : null,
  ]
  if (stonesTable.length > 0) {
    lines.push('Камни (таблица):')
    for (const row of stonesTable) {
      lines.push(`  ${row.size || '—'} — ${row.count || '—'}`)
    }
  }
  if (stonesCarats != null) {
    lines.push(`Вставки — оценка по объёму STL камней (${stoneType?.name || 'Бриллиант'}, плотность ${String(stoneType?.density ?? 3.52).replace('.', ',')} г/см³, 1 г = 5 ct); не входят в вес металла, STL и техкарту.`)
  }
  return lines.filter(Boolean).join('\n')
}

async function copyToClipboard(text) {
  try {
    if (!navigator.clipboard?.writeText) throw new Error('clipboard unavailable')
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    let input = null
    try {
      input = document.createElement('textarea')
      input.value = text
      input.setAttribute('readonly', '')
      input.style.position = 'fixed'
      input.style.top = '-1000px'
      input.style.opacity = '0'
      document.body.appendChild(input)
      input.select()
      input.setSelectionRange?.(0, text.length)
      const ok = document.execCommand('copy')
      return Boolean(ok)
    } catch {
      return false
    } finally {
      if (input) input.remove()
    }
  }
}

export default function ModelInfoPanel({
  model,
  material,
  stats,
  meshCheck,
  partName,
  onDownloadModel,
  onDownloadCard,
  onImportStones,
  archiveUrl = '',
  downloadsDisabled = false,
  showCommentsHint = true,
}) {
  const stonesVolume = useStore((s) => s.stonesVolume)
  const stonesVisible = useStore((s) => s.stonesVisible)
  const setStonesVisible = useStore((s) => s.setStonesVisible)
  const dfmHeatmap = useStore((s) => s.dfmHeatmap)
  const setDfmHeatmap = useStore((s) => s.setDfmHeatmap)
  const setViewMode = useStore((s) => s.setViewMode)
  const viewMode = useStore((s) => s.viewMode)
  const [copyStatus, setCopyStatus] = useState('')
  const copyTimerRef = useRef(null)

  useEffect(() => () => {
    if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current)
  }, [])

  if (!model) return null
  const displayStats = stats || model.stats
  if (!displayStats) return null
  const displayMesh = meshCheck || model.meshCheck
  const activeMaterial = material || DEFAULT_MATERIAL
  const volume = Number(displayStats.volume) || 0
  const rawBbox = displayStats.bbox || {}
  const bbox = {
    x: Number(rawBbox.x) || 0,
    y: Number(rawBbox.y) || 0,
    z: Number(rawBbox.z) || 0,
  }
  const polygons = Number(displayStats.polygons) || 0
  const weight = calculateWeight(volume, Number(activeMaterial.density) || 10.4)
  const factor = shrinkFactor(activeMaterial.shrinkage || 0)
  const meshKnown = Boolean(displayMesh && typeof displayMesh.isWatertight === 'boolean')
  const meshOk = Boolean(displayMesh?.isWatertight)
  const dfm = summarizeDfm(displayMesh)
  const stonesTable = (Array.isArray(model.stonesTable) ? model.stonesTable : [])
    .filter((row) => row && (String(row.size ?? '').trim() || String(row.count ?? '').trim()))
  const hasStonesLayer = Boolean(model.stones) || stonesVolume != null
  const [stoneTypeId, setStoneTypeId] = useState('diamond')
  const stoneCalc = Number.isFinite(stonesVolume) && stonesVolume > 0
    ? calculateStoneCarats(stonesVolume, stoneTypeId)
    : null
  const stonesCarats = stoneCalc ? stoneCalc.carats : null
  const stonesWeight = stoneCalc ? stoneCalc.grams : null
  const activeStoneType = stoneCalc?.stoneType || STONE_TYPES[0]
  const totalWithStones = stonesWeight != null ? weight + stonesWeight : null
  const specsText = buildSpecsText({
    model,
    partName,
    material: activeMaterial,
    volume,
    weight,
    bbox,
    polygons,
    meshKnown,
    meshOk,
    mesh: displayMesh,
    dfm,
    stonesTable,
    stonesCarats,
    stonesWeight,
    stoneType: activeStoneType,
  })
  const hasStonesOrTable = Boolean(model.stones) || stonesTable.length > 0
  const importStonesLabel = hasStonesOrTable ? 'Изменить камни' : 'Импортировать камни'

  const handleCopy = async () => {
    const ok = await copyToClipboard(specsText)
    setCopyStatus(ok ? 'copied' : 'error')
    if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current)
    copyTimerRef.current = window.setTimeout(() => {
      copyTimerRef.current = null
      setCopyStatus('')
    }, ok ? 2200 : 8000)
  }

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
            <span className="w-2.5 h-2.5 rounded-full border border-white/10" style={{ backgroundColor: activeMaterial.color }} />
            {activeMaterial.name}
          </span>
          <span className="text-silver">усадка ~{Number(activeMaterial.shrinkage ?? 0).toFixed(1)}%</span>
        </div>
      </div>

      {hasStonesLayer && (
        <div className="rounded-xl border border-border bg-bg/40 px-3.5 py-3 text-xs space-y-2">
          <div className="flex items-center justify-between gap-3">
            <span className="text-muted">Вставки</span>
            <span className="text-silver font-medium tabular-nums">
              {stonesCarats != null ? `≈ ${stonesCarats.toFixed(2)} ct` : '—'}
            </span>
          </div>
          <div className="flex items-center justify-between gap-3">
            <span className="text-muted">Всего с камнями</span>
            <span className="text-white font-semibold tabular-nums">
              {totalWithStones != null ? `≈ ${totalWithStones.toFixed(2)} г` : '—'}
            </span>
          </div>
          <div className="flex items-center gap-1.5" role="group" aria-label="Плотность вставок">
            {STONE_TYPES.map((st) => (
              <button
                key={st.id}
                type="button"
                onClick={() => setStoneTypeId(st.id)}
                aria-pressed={stoneTypeId === st.id}
                className={`flex-1 h-8 rounded-lg border text-[11px] font-medium transition ${
                  stoneTypeId === st.id
                    ? 'border-sky-400/60 bg-sky-500/15 text-sky-100'
                    : 'border-border bg-bg/40 text-muted hover:text-silver'
                }`}
              >
                {st.shortName} · {String(st.density).replace('.', ',')}
              </button>
            ))}
          </div>
          <p className="text-[10px] text-muted leading-relaxed">
            Оценка вставок по объёму STL камней: {activeStoneType.name.toLowerCase()}, плотность {String(activeStoneType.density).replace('.', ',')} г/см³, 1 г = 5 ct.
            Камни не входят в вес металла, STL и техкарту.
          </p>
          <button
            type="button"
            onClick={() => setStonesVisible(!stonesVisible)}
            aria-pressed={stonesVisible}
            className="w-full h-11 desktop:h-9 rounded-lg border border-border text-silver hover:border-silver/50 hover:bg-panelLight/40 text-xs desktop:text-[11px] font-medium inline-flex items-center justify-center gap-1.5 transition-colors"
          >
            {stonesVisible ? <EyeOffIcon className="w-4 h-4 desktop:w-3.5 desktop:h-3.5" /> : <EyeIcon className="w-4 h-4 desktop:w-3.5 desktop:h-3.5" />}
            {stonesVisible ? 'Скрыть камни' : 'Показать камни'}
          </button>
        </div>
      )}

      <div>
        <div className="text-[10px] uppercase tracking-wider text-muted mb-2">Геометрия</div>
        <div className="space-y-0.5 text-xs">
          <Row label="Объём" value={`${volume.toFixed(2)} мм³`} />
          <Row
            label="Габариты"
            value={`${bbox.x.toFixed(1)} × ${bbox.y.toFixed(1)} × ${bbox.z.toFixed(1)} мм`}
          />
          <Row label="Полигоны" value={polygons.toLocaleString('ru-RU')} />
          <Row label="Под литьё" value={`${(bbox.x * factor).toFixed(1)} × ${(bbox.y * factor).toFixed(1)} × ${(bbox.z * factor).toFixed(1)} мм`} />
        </div>
      </div>

      <div>
        <div className="text-[10px] uppercase tracking-wider text-muted mb-2">Целостность и DFM</div>
        <Row
          label="Сетка"
          value={meshKnown ? (meshOk ? 'Герметична' : `${Number(displayMesh.openEdges) || 0} дыр`) : '—'}
          color={meshKnown ? (meshOk ? 'text-white' : 'text-danger') : 'text-muted'}
          badge={meshKnown ? (meshOk ? 'OK' : 'WARN') : undefined}
        />
        <Row
          label="Мин. стенка"
          value={dfm.known ? (dfm.minWallThickness != null ? `${dfm.minWallThickness.toFixed(2)} мм` : '—') : '—'}
          color={dfm.known && dfm.hasThinWall ? 'text-danger' : 'text-white'}
          badge={dfm.known && dfm.minWallThickness != null ? (dfm.hasThinWall ? 'WARN' : 'OK') : undefined}
        />
        <Row
          label={`Тоньше ${String(DFM_THIN_WALL_MM).replace('.', ',')} мм`}
          value={dfm.known ? `${dfm.thinAreaPercent.toFixed(1)}%` : '—'}
          color={dfm.known && dfm.hasThinArea ? 'text-amber-200' : 'text-white'}
          badge={dfm.known && dfm.hasThinArea ? 'WARN' : undefined}
        />
        <Row
          label="Самопересечения"
          value={dfm.known ? dfm.selfIntersections.toLocaleString('ru-RU') : '—'}
          color={dfm.known && dfm.selfIntersections > 0 ? 'text-danger' : 'text-white'}
          badge={dfm.known ? (dfm.selfIntersections > 0 ? 'WARN' : 'OK') : undefined}
        />
        <Row
          label="Нормали"
          value={dfm.known ? (dfm.invertedNormals ? 'Вывернуты' : 'В порядке') : '—'}
          color={dfm.known && dfm.invertedNormals ? 'text-danger' : 'text-white'}
          badge={dfm.known && dfm.invertedNormals ? 'WARN' : undefined}
        />
        {dfm.known && dfm.hasIssues && (
          <p className="mt-2 text-[10px] text-muted leading-relaxed">
            Красным на тепловой карте отмечены стенки тоньше {String(DFM_THIN_WALL_MM).replace('.', ',')} мм — проверьте
            их перед литьём или печатью.
          </p>
        )}
        <button
          type="button"
          onClick={() => {
            const next = !dfmHeatmap
            setDfmHeatmap(next)
            if (next && viewMode !== 'solid') setViewMode('solid')
          }}
          aria-pressed={dfmHeatmap}
          className={`mt-2 w-full h-11 desktop:h-9 rounded-lg border text-xs desktop:text-[11px] font-medium inline-flex items-center justify-center gap-1.5 transition-colors ${
            dfmHeatmap
              ? 'border-sky-400/50 bg-sky-400/10 text-sky-200'
              : 'border-border text-silver hover:border-silver/50 hover:bg-panelLight/40'
          }`}
        >
          <span
            className="w-3.5 h-3.5 rounded-full border border-white/15"
            style={{ background: 'linear-gradient(135deg, #ef4444, #facc15, #22c55e, #3b82f6)' }}
            aria-hidden="true"
          />
          {dfmHeatmap ? 'Скрыть карту толщины' : 'Карта толщины стенок'}
        </button>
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
              {importStonesLabel}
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
            Камни — справочный 3D-слой: не входят в расчёт веса металла и геометрии.
            Оценка карат по объёму STL приведена выше, на техкарте отображается только таблица.
          </div>
        </div>
      )}

      <div>
        <div className="text-[10px] uppercase tracking-wider text-muted mb-2">Файл</div>
        <div className="space-y-0.5 text-xs">
          <Row label="Название" value={model.name || '—'} />
          <Row label="Имя" value={model.fileName || '—'} />
          <Row label="Размер" value={model.size ? formatBytes(model.size) : '—'} />
          <Row label="Загружена" value={formatDate(model.createdAt) || '—'} />
          {model.ownerName && <Row label="Дизайнер" value={model.ownerName} />}
        </div>
        {archiveUrl && (
          <a
            href={archiveUrl}
            download
            title="Скачать ZIP: исходные STL, детали, камни, таблица и правки"
            className="mt-2 w-full min-h-11 desktop:min-h-9 rounded-lg border border-border text-silver text-xs desktop:text-[11px] font-semibold inline-flex items-center justify-center gap-1.5 px-3 py-2 hover:border-silver/50 hover:bg-panelLight/40 transition-colors"
          >
            <DownloadIcon className="w-4 h-4 desktop:w-3.5 desktop:h-3.5" />
            Скачать архив (.zip)
          </a>
        )}
      </div>

      <div>
        <button
          type="button"
          onClick={handleCopy}
          className="w-full h-11 rounded-lg border border-border text-silver text-xs desktop:text-[11px] font-semibold inline-flex items-center justify-center gap-1.5 hover:border-silver/50 hover:bg-panelLight/40 transition-colors"
        >
          {copyStatus === 'copied'
            ? <CheckIcon className="w-4 h-4 desktop:w-3.5 desktop:h-3.5 text-emerald-300" />
            : <CopyIcon className="w-4 h-4 desktop:w-3.5 desktop:h-3.5" />}
          <span aria-live="polite">{copyStatus === 'copied' ? 'Скопировано' : 'Скопировать характеристики'}</span>
        </button>
        {copyStatus === 'error' && (
          <div role="alert" className="mt-2 space-y-1.5">
            <div className="text-[11px] text-danger leading-relaxed">
              Не удалось скопировать автоматически — выделите текст и скопируйте вручную.
            </div>
            <textarea
              readOnly
              value={specsText}
              rows={5}
              aria-label="Характеристики модели для ручного копирования"
              onFocus={(event) => event.currentTarget.select()}
              className="w-full bg-bg border border-border rounded-lg px-2.5 py-2 text-base desktop:text-[11px] text-silver outline-none resize-y"
            />
          </div>
        )}
      </div>

      {downloadsDisabled && (
        <div className="rounded-lg border border-border bg-bg/40 px-3 py-2.5 text-[11px] text-muted leading-relaxed">
          <span className="text-silver font-medium">Скачивание отключено.</span>{' '}
          Дизайнер запретил скачивание STL и техкарты по этой ссылке — модель доступна только для просмотра и правок.
        </div>
      )}

      {(onDownloadModel || onDownloadCard) && !downloadsDisabled && (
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
          <Badge tone={badge === 'OK' ? 'success' : (badge === 'WARN' ? 'gold' : 'danger')}>{badge}</Badge>
        )}
      </div>
    </div>
  )
}
