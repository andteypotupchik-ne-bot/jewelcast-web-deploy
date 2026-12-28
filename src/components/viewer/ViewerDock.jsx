import { useEffect, useRef, useState } from 'react'
import { useStore } from '../../store'
import { MATERIAL_GROUPS } from '../../materials'
import { calculateWeight } from '../../utils'
import {
  RulerIcon, MessageIcon, ScissorsIcon, HomeIcon, ChevronDownIcon, FullscreenIcon, CloseIcon,
  CubeIcon, TrashIcon,
} from '../ui/icons'

const VIEW_MODES = [
  { id: 'solid', icon: '●', label: 'solid' },
  { id: 'wireframe', icon: '▦', label: 'сетка' },
  { id: 'xray', icon: '◐', label: 'xray' },
]

const VIEW_PRESETS = [
  { id: 'iso', label: 'Изометрия' },
  { id: 'front', label: 'Спереди' },
  { id: 'side', label: 'Сбоку' },
  { id: 'top', label: 'Сверху' },
]

function usePrefersReducedMotion() {
  const [reduced, setReduced] = useState(() => (
    typeof window !== 'undefined' && Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)
  ))
  useEffect(() => {
    const query = window.matchMedia?.('(prefers-reduced-motion: reduce)')
    if (!query) return undefined
    const update = () => setReduced(query.matches)
    update()
    query.addEventListener?.('change', update)
    return () => query.removeEventListener?.('change', update)
  }, [])
  return reduced
}

function formatMeasurement(item) {
  const start = item?.start
  const end = item?.end
  if (!start || !end) return '—'
  const distance = typeof start.distanceTo === 'function'
    ? start.distanceTo(end)
    : Math.hypot(
      (Number(end.x) || 0) - (Number(start.x) || 0),
      (Number(end.y) || 0) - (Number(start.y) || 0),
      (Number(end.z) || 0) - (Number(start.z) || 0),
    )
  return Number.isFinite(distance) ? `${distance.toFixed(2)} мм` : '—'
}

function formatWeight(weight) {
  if (!Number.isFinite(weight)) return ''
  return weight >= 10 ? weight.toFixed(1) : weight.toFixed(2)
}

export default function ViewerDock({
  canComment = false,
  tourId = null,
  commentTourId = null,
  focusMode = false,
  onToggleFocus = null,
}) {
  const activeTool = useStore((s) => s.activeTool)
  const setActiveTool = useStore((s) => s.setActiveTool)
  const measureStart = useStore((s) => s.measureStart)
  const setMeasureStart = useStore((s) => s.setMeasureStart)
  const measurements = useStore((s) => s.measurements)
  const removeLastMeasurement = useStore((s) => s.removeLastMeasurement)
  const removeMeasurement = useStore((s) => s.removeMeasurement)
  const clearMeasurements = useStore((s) => s.clearMeasurements)
  const viewMode = useStore((s) => s.viewMode)
  const setViewMode = useStore((s) => s.setViewMode)
  const clippingEnabled = useStore((s) => s.clippingEnabled)
  const setClippingEnabled = useStore((s) => s.setClippingEnabled)
  const clippingHeight = useStore((s) => s.clippingHeight)
  const setClippingHeight = useStore((s) => s.setClippingHeight)
  const clippingAxis = useStore((s) => s.clippingAxis)
  const setClippingAxis = useStore((s) => s.setClippingAxis)
  const clippingInverted = useStore((s) => s.clippingInverted)
  const setClippingInverted = useStore((s) => s.setClippingInverted)
  const clipRange = useStore((s) => s.clipRange)
  const activeMaterialId = useStore((s) => s.activeMaterialId)
  const setActiveMaterial = useStore((s) => s.setActiveMaterial)
  const materials = useStore((s) => s.materials)
  const modelStats = useStore((s) => s.modelStats)
  const resetCamera = useStore((s) => s.resetCamera)
  const cameraView = useStore((s) => s.cameraView)
  const setCameraView = useStore((s) => s.setCameraView)
  const autoRotate = useStore((s) => s.autoRotate)
  const setAutoRotate = useStore((s) => s.setAutoRotate)
  const dfmHeatmap = useStore((s) => s.dfmHeatmap)
  const setDfmHeatmap = useStore((s) => s.setDfmHeatmap)
  const reducedMotion = usePrefersReducedMotion()

  const [materialOpen, setMaterialOpen] = useState(false)
  const [materialQuery, setMaterialQuery] = useState('')
  const [viewsOpen, setViewsOpen] = useState(false)
  const [measureListOpen, setMeasureListOpen] = useState(false)
  const materialSearchRef = useRef(null)
  const materialTriggerRef = useRef(null)
  const viewsTriggerRef = useRef(null)
  const measureListTriggerRef = useRef(null)
  const viewsMenuRef = useRef(null)
  const measureMenuRef = useRef(null)
  const activeMaterial = materials.find((m) => m.id === activeMaterialId)
  const modelVolume = Number(modelStats?.volume) || 0

  const closeMaterialMenu = (restoreFocus = false) => {
    setMaterialOpen(false)
    setMaterialQuery('')
    if (restoreFocus) {
      window.requestAnimationFrame(() => materialTriggerRef.current?.focus?.())
    }
  }
  const closeViewsMenu = (restoreFocus = false) => {
    setViewsOpen(false)
    if (restoreFocus) {
      window.requestAnimationFrame(() => viewsTriggerRef.current?.focus?.())
    }
  }
  const closeMeasureList = (restoreFocus = false) => {
    setMeasureListOpen(false)
    if (restoreFocus) {
      window.requestAnimationFrame(() => measureListTriggerRef.current?.focus?.())
    }
  }

  useEffect(() => {
    if (!materialOpen && !viewsOpen && !measureListOpen) return undefined
    const onKeyDown = (event) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      if (materialOpen) closeMaterialMenu(true)
      else if (viewsOpen) closeViewsMenu(true)
      else closeMeasureList(true)
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [materialOpen, viewsOpen, measureListOpen])

  useEffect(() => {
    if (!viewsOpen) return undefined
    const frame = window.requestAnimationFrame(() => {
      const first = viewsMenuRef.current?.querySelector('button:not([disabled])')
      first?.focus?.({ preventScroll: true })
    })
    return () => window.cancelAnimationFrame(frame)
  }, [viewsOpen])

  useEffect(() => {
    if (!measureListOpen) return undefined
    const frame = window.requestAnimationFrame(() => {
      const first = measureMenuRef.current?.querySelector('button:not([disabled])')
      first?.focus?.({ preventScroll: true })
    })
    return () => window.cancelAnimationFrame(frame)
  }, [measureListOpen])

  useEffect(() => {
    if (measurements.length === 0 && measureListOpen) setMeasureListOpen(false)
  }, [measurements.length, measureListOpen])

  useEffect(() => {
    if (activeTool !== 'measure' && measureListOpen) setMeasureListOpen(false)
  }, [activeTool, measureListOpen])

  const mode = VIEW_MODES.find((m) => m.id === viewMode) || VIEW_MODES[0]
  const materialTokens = materialQuery.trim().toLowerCase().replace(/ё/g, 'е').split(/\s+/).filter(Boolean)
  const materialGroups = MATERIAL_GROUPS
    .map((group) => ({
      ...group,
      items: materials.filter((material) => {
        if (material.group !== group.id) return false
        if (materialTokens.length === 0) return true
        const haystack = `${material.name} ${material.id} ${material.keywords || ''}`.toLowerCase().replace(/ё/g, 'е')
        return materialTokens.every((token) => haystack.includes(token))
      }),
    }))
    .filter((group) => group.items.length > 0)
  const materialMatches = materialGroups.flatMap((group) => group.items)

  const toggleMaterialMenu = (event) => {
    if (materialOpen) {
      closeMaterialMenu(false)
      return
    }
    closeViewsMenu(false)
    closeMeasureList(false)
    materialTriggerRef.current = event?.currentTarget || null
    setMaterialQuery('')
    setMaterialOpen(true)
  }

  const toggleViewsMenu = (event) => {
    if (viewsOpen) {
      closeViewsMenu(false)
      return
    }
    closeMaterialMenu(false)
    closeMeasureList(false)
    viewsTriggerRef.current = event?.currentTarget || null
    setViewsOpen(true)
  }

  const toggleMeasureList = (event) => {
    if (measureListOpen) {
      closeMeasureList(false)
      return
    }
    closeMaterialMenu(false)
    closeViewsMenu(false)
    measureListTriggerRef.current = event?.currentTarget || null
    setMeasureListOpen(true)
  }

  const chooseMaterial = (id) => {
    setActiveMaterial(id)
    closeMaterialMenu(true)
  }
  const activeMaterialShort = (() => {
    const name = activeMaterial?.name || ''
    if (!name) return 'Металл'
    const fineness = name.match(/\b(\d{3})\b/)?.[1]
    return fineness ? `${name.split(' ')[0]} ${fineness}` : name.split(' ')[0]
  })()

  const toolClass = (active) =>
    `w-9 h-9 rounded-lg flex items-center justify-center transition-colors ${
      active ? 'bg-silver text-bg' : 'text-muted hover:text-white hover:bg-panelLight'
    }`

  const mobileToolClass = (active) =>
    `relative flex-1 min-w-11 max-w-[68px] h-[54px] rounded-xl flex flex-col items-center justify-center gap-1 transition-colors ${
      active ? 'bg-silver text-bg' : 'text-muted active:bg-panelLight'
    }`

  const mobileLabel = 'text-[10px] leading-none font-medium max-w-full truncate'

  const toggleMeasure = () => {
    // Выключение линейки не стирает уже поставленные замеры.
    if (activeTool === 'measure') setActiveTool('select')
    else setActiveTool('measure')
  }

  const cancelLastMeasurement = () => {
    if (measureStart) {
      setMeasureStart(null)
      return
    }
    if (measurements.length > 0) removeLastMeasurement()
  }

  const toggleComment = () => {
    if (!canComment) return
    setActiveTool(activeTool === 'comment' ? 'select' : 'comment')
  }

  const cycleViewMode = () => {
    const index = VIEW_MODES.findIndex((m) => m.id === viewMode)
    setViewMode(VIEW_MODES[(index + 1) % VIEW_MODES.length].id)
  }

  const toggleDfmHeatmap = () => {
    const next = !dfmHeatmap
    setDfmHeatmap(next)
    if (next && viewMode !== 'solid') setViewMode('solid')
  }

  const rangeMin = Number.isFinite(Number(clipRange?.min)) ? Number(clipRange.min) : -30
  const rawRangeMax = Number.isFinite(Number(clipRange?.max)) ? Number(clipRange.max) : 30
  const rangeMax = rawRangeMax > rangeMin ? rawRangeMax : rangeMin + 1
  const safeHeight = Math.min(rangeMax, Math.max(rangeMin, Number(clippingHeight) || 0))
  const rangeSpan = rangeMax - rangeMin
  const heightStep = rangeSpan <= 6 ? 0.05 : rangeSpan <= 40 ? 0.1 : 0.5
  const heightDecimals = rangeSpan < 4 ? 2 : 1

  const materialMenu = materialOpen && (
    <>
      <button
        type="button"
        tabIndex={-1}
        aria-label="Закрыть выбор материала"
        className="fixed inset-0 z-30 cursor-default"
        onClick={() => closeMaterialMenu(true)}
      />
      <div
        role="dialog"
        aria-label="Выбор материала"
        className="brand-glass absolute bottom-full left-1/2 -translate-x-1/2 mb-2 w-80 max-w-[calc(100vw-24px)] max-h-[min(68dvh,460px)] bg-panel border border-border rounded-xl shadow-2xl overflow-hidden z-40 flex flex-col"
      >
        <div className="p-2 border-b border-border shrink-0">
          <form
            className="relative"
            onSubmit={(event) => {
              event.preventDefault()
              if (materialMatches.length > 0) chooseMaterial(materialMatches[0].id)
            }}
          >
            <input
              ref={materialSearchRef}
              type="text"
              inputMode="search"
              enterKeyHint="search"
              autoComplete="off"
              autoFocus={typeof window !== 'undefined' && Boolean(window.matchMedia?.('(pointer: fine)').matches)}
              value={materialQuery}
              onChange={(event) => setMaterialQuery(event.target.value)}
              placeholder="Поиск: золото 585, серебро, pd950"
              aria-label="Поиск материала"
              className="w-full h-11 bg-bg border border-border rounded-lg pl-3 pr-11 text-base desktop:text-sm text-text placeholder:text-muted/60 outline-none focus:border-silver/60 focus:ring-1 focus:ring-silver/20 transition"
            />
            {materialQuery && (
              <button
                type="button"
                aria-label="Очистить поиск"
                title="Очистить поиск"
                onClick={() => { setMaterialQuery(''); materialSearchRef.current?.focus() }}
                className="absolute right-0 top-0 w-11 h-11 rounded-lg text-muted hover:text-white flex items-center justify-center transition-colors"
              >
                <CloseIcon className="w-4 h-4" />
              </button>
            )}
          </form>
        </div>
        <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain py-1">
          {materialGroups.length === 0 && (
            <div className="px-4 py-6 text-center text-xs text-muted">
              <div>Материал не найден</div>
              <button
                type="button"
                onClick={() => { setMaterialQuery(''); materialSearchRef.current?.focus() }}
                className="mt-3 h-11 px-4 rounded-lg border border-border text-xs text-silver hover:border-silver/50 transition-colors"
              >
                Сбросить поиск
              </button>
            </div>
          )}
          {materialGroups.map((group) => (
            <div key={group.id}>
              <div className="px-3 pt-2 pb-1 text-[10px] uppercase tracking-wider text-muted">{group.name}</div>
              {group.items.map((material) => {
                const weight = modelVolume > 0
                  ? calculateWeight(modelVolume, Number(material.density) || 0)
                  : null
                return (
                  <button
                    key={material.id}
                    type="button"
                    title={`${material.name}: плотность ${material.density} г/см³, усадка ${material.shrinkage}%`}
                    aria-pressed={material.id === activeMaterialId}
                    onClick={() => chooseMaterial(material.id)}
                    className={`w-full text-left px-3 py-2.5 min-h-12 text-xs flex items-center gap-2.5 transition-colors ${
                      material.id === activeMaterialId ? 'bg-panelLight text-white' : 'text-muted hover:text-silver'
                    }`}
                  >
                    <span className="w-3.5 h-3.5 rounded-full border border-white/10 shrink-0" style={{ backgroundColor: material.color }} />
                    <span className="flex-1 min-w-0 truncate">{material.name}</span>
                    <span className="text-[10px] text-muted tabular-nums whitespace-nowrap">
                      {weight != null ? `≈ ${formatWeight(weight)} г` : `${Number(material.shrinkage).toFixed(1)}%`}
                    </span>
                  </button>
                )
              })}
            </div>
          ))}
        </div>
      </div>
    </>
  )

  const viewsMenu = viewsOpen && (
    <>
      <button
        type="button"
        tabIndex={-1}
        aria-label="Закрыть выбор ракурса"
        className="fixed inset-0 z-30 cursor-default"
        onClick={() => closeViewsMenu(true)}
      />
      <div
        ref={viewsMenuRef}
        role="dialog"
        aria-label="Ракурсы камеры"
        className="brand-glass absolute bottom-full left-1/2 -translate-x-1/2 mb-2 w-64 max-w-[calc(100vw-24px)] bg-panel border border-border rounded-xl shadow-2xl z-40 p-2 space-y-2"
      >
        <div className="px-1 text-[10px] uppercase tracking-wider text-muted">Ракурсы</div>
        <div className="grid grid-cols-2 gap-1.5">
          {VIEW_PRESETS.map((preset) => {
            const active = cameraView === preset.id
            return (
              <button
                key={preset.id}
                type="button"
                aria-pressed={active}
                onClick={() => {
                  setCameraView(preset.id)
                  closeViewsMenu(true)
                }}
                className={`min-h-11 px-2 rounded-lg border text-xs font-medium transition-colors ${
                  active
                    ? 'border-silver bg-silver/15 text-white'
                    : 'border-border text-muted hover:text-silver hover:border-silver/40'
                }`}
              >
                {preset.label}
              </button>
            )
          })}
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={autoRotate}
          disabled={reducedMotion}
          onClick={() => { if (!reducedMotion) setAutoRotate(!autoRotate) }}
          title={reducedMotion
            ? 'Автоповорот недоступен: в системе включено уменьшение движения'
            : 'Плавно вращать модель вокруг оси'}
          className={`w-full min-h-11 px-3 rounded-lg border text-xs font-medium flex items-center justify-between gap-2 transition-colors disabled:opacity-45 disabled:cursor-not-allowed ${
            autoRotate
              ? 'border-silver/60 bg-silver/10 text-white'
              : 'border-border text-silver hover:border-silver/40'
          }`}
        >
          <span>Автоповорот</span>
          <span
            className={`relative w-9 h-5 rounded-full border transition-colors ${autoRotate ? 'bg-silver border-silver' : 'bg-panelLight border-border'}`}
            aria-hidden="true"
          >
            <span
              className={`absolute left-[3px] top-1/2 -translate-y-1/2 w-3.5 h-3.5 rounded-full bg-white shadow-sm transition-transform ${
                autoRotate ? 'translate-x-[15px]' : 'translate-x-0'
              }`}
            />
          </span>
        </button>
        <button
          type="button"
          onClick={() => {
            resetCamera()
            closeViewsMenu(true)
          }}
          className="w-full min-h-11 px-3 rounded-lg border border-border text-xs text-silver hover:border-silver/50 hover:bg-panelLight transition-colors inline-flex items-center justify-center gap-2"
        >
          <HomeIcon className="w-4 h-4" />
          Сбросить камеру
        </button>
      </div>
    </>
  )

  const measureListMenu = measureListOpen && measurements.length > 0 && (
    <>
      <button
        type="button"
        tabIndex={-1}
        aria-label="Закрыть список замеров"
        className="fixed inset-0 z-30 cursor-default"
        onClick={() => closeMeasureList(true)}
      />
      <div
        ref={measureMenuRef}
        role="dialog"
        aria-label="Список замеров"
        className="brand-glass absolute bottom-full left-1/2 -translate-x-1/2 mb-2 w-72 max-w-[calc(100vw-24px)] max-h-[min(52dvh,360px)] bg-panel border border-border rounded-xl shadow-2xl overflow-hidden z-40 flex flex-col"
      >
        <div className="px-3 py-2 border-b border-border flex items-center justify-between gap-2 shrink-0">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-muted">Замеры</span>
          <span className="text-[10px] text-muted tabular-nums">{measurements.length}</span>
        </div>
        <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain p-1.5 space-y-1">
          {measurements.map((measurement, index) => (
            <div
              key={index}
              className="flex items-center gap-2 rounded-lg border border-border/70 bg-bg/40 pl-2.5 pr-1 py-1"
            >
              <span className="text-[10px] text-muted w-5 shrink-0 tabular-nums">{index + 1}.</span>
              <span className="flex-1 text-xs text-silver tabular-nums whitespace-nowrap">
                {formatMeasurement(measurement)}
              </span>
              <button
                type="button"
                onClick={() => removeMeasurement(index)}
                aria-label={`Удалить замер ${index + 1}`}
                title="Удалить замер"
                className="w-11 h-11 desktop:w-8 desktop:h-8 rounded-lg text-muted hover:text-danger hover:bg-danger/10 flex items-center justify-center transition-colors shrink-0"
              >
                <TrashIcon className="w-4 h-4" />
              </button>
            </div>
          ))}
        </div>
        <div className="p-1.5 border-t border-border shrink-0">
          <button
            type="button"
            onClick={() => {
              clearMeasurements()
              closeMeasureList(false)
            }}
            className="w-full h-11 desktop:h-9 rounded-lg border border-border text-xs text-silver hover:border-danger/40 hover:text-danger transition-colors"
          >
            Очистить все
          </button>
        </div>
      </div>
    </>
  )

  const clippingPanel = clippingEnabled && (
    <div className="brand-glass w-full bg-panel/95 border border-border rounded-2xl desktop:rounded-xl px-2.5 desktop:px-3 py-2.5 shadow-xl flex flex-wrap items-center gap-2 sm:gap-2.5">
      <div className="flex items-center gap-1 bg-bg p-1 rounded-lg border border-border shrink-0">
        {['x', 'y', 'z'].map((axis) => (
          <button
            key={axis}
            type="button"
            onClick={() => { setClippingAxis(axis); setClippingHeight(0) }}
            aria-label={`Сечение по оси ${axis.toUpperCase()}`}
            aria-pressed={clippingAxis === axis}
            className={`w-11 h-11 desktop:w-7 desktop:h-7 flex items-center justify-center rounded-md text-xs desktop:text-[11px] uppercase font-bold ${
              clippingAxis === axis ? 'bg-silver text-bg' : 'text-muted hover:text-silver'
            }`}
          >
            {axis}
          </button>
        ))}
      </div>
      <div className="flex-1 min-w-[120px] flex items-center gap-2">
        <input
          type="range"
          aria-label="Высота сечения"
          min={rangeMin}
          max={rangeMax}
          step={heightStep}
          value={safeHeight}
          onChange={(event) => setClippingHeight(Math.min(rangeMax, Math.max(rangeMin, Number(event.target.value))))}
          className="flex-1 min-w-0 h-11 desktop:h-auto accent-silver cursor-pointer"
        />
        <span className="text-xs text-silver w-10 desktop:w-11 text-right shrink-0 tabular-nums">
          {safeHeight.toFixed(heightDecimals)}
        </span>
      </div>
      <button
        type="button"
        onClick={() => setClippingInverted(!clippingInverted)}
        aria-pressed={clippingInverted}
        title={clippingInverted
          ? 'Инверсия включена: показана верхняя часть модели'
          : 'Показать противоположную часть модели'}
        className={`shrink-0 h-11 desktop:h-8 px-3 rounded-lg border text-xs desktop:text-[11px] font-medium transition-colors ${
          clippingInverted
            ? 'border-silver bg-silver text-bg'
            : 'border-border text-muted hover:text-silver hover:border-silver/40'
        }`}
      >
        Перевернуть
      </button>
    </div>
  )

  const hint = activeTool === 'measure'
    ? measureStart
      ? 'Кликните вторую точку на модели'
      : measurements.length > 0
        ? `Замеров: ${measurements.length}. Кликните ещё две точки`
        : 'Кликните две точки на модели'
    : activeTool === 'comment'
      ? 'Кликните по модели, чтобы оставить правку'
      : ''

  const hintBar = hint && (
    <div className="brand-glass pointer-events-auto max-w-[min(100%,460px)] bg-panel/95 border border-border rounded-2xl pl-3 pr-1.5 py-1.5 desktop:py-1 text-[11px] desktop:text-[10px] text-silver shadow-xl flex items-center gap-1.5 flex-wrap">
      <span className="w-1.5 h-1.5 rounded-full bg-silver animate-pulse-soft shrink-0" />
      <span className="min-w-0 flex-1 truncate px-0.5">{hint}</span>
      {activeTool === 'measure' && (
        <div className="flex items-center gap-1 shrink-0">
          {(measureStart || measurements.length > 0) && (
            <button
              type="button"
              onClick={cancelLastMeasurement}
              title={measureStart ? 'Отменить начатый замер' : 'Удалить последний замер'}
              className="h-11 desktop:h-8 -my-2 desktop:-my-1 px-2.5 rounded-lg border border-border text-silver hover:text-white hover:bg-panelLight transition-colors"
            >
              Отменить
            </button>
          )}
          {measurements.length > 0 && (
            <>
              <button
                type="button"
                onClick={toggleMeasureList}
                aria-haspopup="dialog"
                aria-expanded={measureListOpen}
                className="h-11 desktop:h-8 -my-2 desktop:-my-1 px-2.5 rounded-lg border border-border text-silver hover:text-white hover:bg-panelLight transition-colors"
              >
                Замеры ({measurements.length})
              </button>
              <button
                type="button"
                onClick={() => {
                  clearMeasurements()
                  closeMeasureList(false)
                }}
                className="h-11 desktop:h-8 -my-2 desktop:-my-1 px-2.5 rounded-lg text-muted hover:text-white hover:bg-panelLight transition-colors"
              >
                Очистить
              </button>
            </>
          )}
        </div>
      )}
    </div>
  )

  return (
    <div
      data-tour={tourId || undefined}
      className="viewer-dock absolute left-1/2 -translate-x-1/2 z-20 flex flex-col items-center gap-2 px-2 w-[calc(100%-16px)] max-w-[560px]"
    >
      {onToggleFocus && !focusMode && (
        <button
          type="button"
          onClick={onToggleFocus}
          title={focusMode ? 'Свернуть экран' : 'Во весь экран (F)'}
          aria-label={focusMode ? 'Свернуть экран' : 'Во весь экран'}
          aria-keyshortcuts="F"
          className="brand-glass desktop:hidden absolute -top-14 right-0 w-11 h-11 rounded-xl border border-border bg-panel/95 text-silver shadow-xl flex items-center justify-center active:bg-panelLight transition-colors"
        >
          {focusMode ? <CloseIcon className="w-5 h-5" /> : <FullscreenIcon className="w-5 h-5" />}
        </button>
      )}

      {viewsMenu}
      {measureListMenu}
      {clippingPanel}
      {hintBar}
      {materialMenu}

      {/* Мобильная панель: крупные кнопки 48–54 px с подписями, удобно для пальца */}
      <div
        role="group"
        aria-label="Инструменты просмотра"
        className="viewer-dock-mobile brand-glass desktop:hidden w-full bg-panel/95 border border-border rounded-2xl shadow-2xl px-1.5 py-1.5 flex items-stretch justify-between gap-0.5 overflow-x-auto overscroll-x-contain"
      >
        <button
          type="button"
          onClick={toggleMeasure}
          className={mobileToolClass(activeTool === 'measure')}
          title="Линейка (M)"
          aria-label="Линейка"
          aria-keyshortcuts="M"
          aria-pressed={activeTool === 'measure'}
        >
          <RulerIcon className="w-5 h-5" />
          <span className={mobileLabel}>Линейка</span>
          {measurements.length > 0 && (
            <span className="absolute top-1 right-1 min-w-[16px] h-4 px-1 rounded-full bg-danger text-white text-[9px] font-bold flex items-center justify-center">
              {measurements.length}
            </span>
          )}
        </button>

        {canComment && (
          <button
            type="button"
            data-tour={commentTourId || undefined}
            onClick={toggleComment}
            className={mobileToolClass(activeTool === 'comment')}
            title="Правка на модели (C)"
            aria-label="Правка на модели"
            aria-keyshortcuts="C"
            aria-pressed={activeTool === 'comment'}
          >
            <MessageIcon className="w-5 h-5" />
            <span className={mobileLabel}>Правка</span>
          </button>
        )}

        <button
          type="button"
          onClick={() => { setClippingEnabled(!clippingEnabled); if (!clippingEnabled) setClippingHeight(0) }}
          className={mobileToolClass(clippingEnabled)}
          title="Сечение (S)"
          aria-label="Сечение"
          aria-keyshortcuts="S"
          aria-pressed={clippingEnabled}
        >
          <ScissorsIcon className="w-5 h-5" />
          <span className={mobileLabel}>Сечение</span>
        </button>

        <button
          type="button"
          onClick={cycleViewMode}
          className={mobileToolClass(false)}
          title={`Режим: ${mode.label} (V — сменить)`}
          aria-label={`Режим отображения: ${mode.label}`}
          aria-keyshortcuts="V"
        >
          <span className="text-lg leading-none">{mode.icon}</span>
          <span className={mobileLabel}>{mode.label}</span>
        </button>

        <button
          type="button"
          onClick={toggleDfmHeatmap}
          className={mobileToolClass(dfmHeatmap)}
          title="Тепловая карта толщины стенок"
          aria-label="Тепловая карта толщины стенок"
          aria-pressed={dfmHeatmap}
        >
          <span
            className="w-5 h-5 rounded-full border border-white/20"
            style={{ background: 'conic-gradient(#ef4444, #facc15, #22c55e, #3b82f6, #ef4444)' }}
            aria-hidden="true"
          />
          <span className={mobileLabel}>Стенки</span>
        </button>

        <button
          type="button"
          onClick={toggleMaterialMenu}
          className={mobileToolClass(materialOpen)}
          title={`Материал: ${activeMaterial?.name || 'Металл'}`}
          aria-label={`Материал: ${activeMaterial?.name || 'Металл'}`}
          aria-haspopup="dialog"
          aria-expanded={materialOpen}
        >
          <span className="w-4 h-4 rounded-full border border-white/20 shrink-0" style={{ backgroundColor: activeMaterial?.color }} />
          <span className={mobileLabel}>{activeMaterialShort}</span>
        </button>

        <button
          type="button"
          onClick={toggleViewsMenu}
          className={mobileToolClass(viewsOpen)}
          title="Ракурсы камеры"
          aria-label="Ракурсы камеры"
          aria-haspopup="dialog"
          aria-expanded={viewsOpen}
        >
          <CubeIcon className="w-5 h-5" />
          <span className={mobileLabel}>Ракурсы</span>
        </button>

        <button
          type="button"
          onClick={resetCamera}
          className={mobileToolClass(false)}
          title="Сбросить камеру (R)"
          aria-label="Сбросить камеру"
          aria-keyshortcuts="R"
        >
          <HomeIcon className="w-5 h-5" />
          <span className={mobileLabel}>Сброс</span>
        </button>
      </div>

      {/* Десктопная панель */}
      <div
        role="group"
        aria-label="Инструменты просмотра"
        className="brand-glass hidden desktop:flex w-full bg-panel/95 border border-border rounded-xl shadow-2xl px-2.5 py-2 items-center gap-1.5"
      >
        <button type="button" onClick={() => setActiveTool('select')} className={toolClass(activeTool === 'select')} title="Выбор" aria-label="Выбор" aria-pressed={activeTool === 'select'}>
          <svg viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="m5 3 6.5 17 2.5-6.5 6.5-2.5L5 3Z" />
          </svg>
        </button>

        <button type="button" onClick={toggleMeasure} className={`${toolClass(activeTool === 'measure')} relative`} title="Линейка (M)" aria-label="Линейка" aria-keyshortcuts="M" aria-pressed={activeTool === 'measure'}>
          <RulerIcon className="w-4 h-4" />
          {measurements.length > 0 && (
            <span className="absolute -top-0.5 -right-0.5 min-w-[15px] h-[15px] px-1 rounded-full bg-danger text-white text-[9px] font-bold flex items-center justify-center">
              {measurements.length}
            </span>
          )}
        </button>

        {canComment && (
          <button type="button" data-tour={commentTourId || undefined} onClick={toggleComment} className={toolClass(activeTool === 'comment')} title="Правка на модели (C)" aria-label="Правка на модели" aria-keyshortcuts="C" aria-pressed={activeTool === 'comment'}>
            <MessageIcon className="w-4 h-4" />
          </button>
        )}

        <button
          type="button"
          onClick={() => { setClippingEnabled(!clippingEnabled); if (!clippingEnabled) setClippingHeight(0) }}
          className={toolClass(clippingEnabled)}
          title="Сечение (S)"
          aria-label="Сечение"
          aria-keyshortcuts="S"
          aria-pressed={clippingEnabled}
        >
          <ScissorsIcon className="w-4 h-4" />
        </button>

        <div className="w-px h-6 bg-border mx-1" />

        <div className="flex items-center gap-0.5 bg-bg p-0.5 rounded-lg border border-border">
          {VIEW_MODES.map((item, index) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setViewMode(item.id)}
              title={`${item.label} (${index + 1})`}
              aria-label={`Режим: ${item.label}`}
              aria-keyshortcuts={String(index + 1)}
              aria-pressed={viewMode === item.id}
              className={`w-8 h-8 rounded-md text-xs flex items-center justify-center transition-colors ${
                viewMode === item.id ? 'bg-silver text-bg' : 'text-muted hover:text-silver'
              }`}
            >
              {item.icon}
            </button>
          ))}
        </div>

        <button
          type="button"
          onClick={toggleDfmHeatmap}
          className={toolClass(dfmHeatmap)}
          title="Тепловая карта толщины стенок (DFM)"
          aria-label="Тепловая карта толщины стенок"
          aria-pressed={dfmHeatmap}
        >
          <span
            className="w-4 h-4 rounded-full border border-white/15"
            style={{ background: 'linear-gradient(135deg, #ef4444, #facc15, #22c55e, #3b82f6)' }}
            aria-hidden="true"
          />
        </button>

        <div className="relative flex-1 min-w-0 flex justify-end">
          <button
            type="button"
            onClick={toggleMaterialMenu}
            aria-label={`Материал: ${activeMaterial?.name || 'Металл'}`}
            title={`Материал: ${activeMaterial?.name || 'Металл'}`}
            aria-haspopup="dialog"
            aria-expanded={materialOpen}
            className="h-9 px-2.5 rounded-lg border border-border bg-bg text-[11px] text-silver inline-flex items-center gap-1.5 max-w-full"
          >
            <span className="w-2.5 h-2.5 rounded-full border border-white/10 shrink-0" style={{ backgroundColor: activeMaterial?.color }} />
            <span className="truncate max-w-[84px] hidden sm:inline">{activeMaterial?.name}</span>
            <ChevronDownIcon className="w-3 h-3 text-muted shrink-0" />
          </button>
        </div>

        <button
          type="button"
          onClick={toggleViewsMenu}
          className={toolClass(viewsOpen)}
          title="Ракурсы камеры"
          aria-label="Ракурсы камеры"
          aria-haspopup="dialog"
          aria-expanded={viewsOpen}
        >
          <CubeIcon className="w-4 h-4" />
        </button>

        <button type="button" onClick={resetCamera} className="w-9 h-9 rounded-lg text-muted hover:text-white hover:bg-panelLight flex items-center justify-center" title="Сбросить камеру (R)" aria-label="Сбросить камеру" aria-keyshortcuts="R">
          <HomeIcon className="w-4 h-4" />
        </button>
      </div>
    </div>
  )
}
