import { useState } from 'react'
import { useStore } from '../../store'
import { RulerIcon, MessageIcon, ScissorsIcon, HomeIcon, ChevronDownIcon } from '../ui/icons'

const VIEW_MODES = [
  { id: 'solid', icon: '●', label: 'solid' },
  { id: 'wireframe', icon: '▦', label: 'сетка' },
  { id: 'xray', icon: '◐', label: 'xray' },
]

export default function ViewerDock({ canComment = false, tourId = null, commentTourId = null }) {
  const activeTool = useStore((s) => s.activeTool)
  const setActiveTool = useStore((s) => s.setActiveTool)
  const clearMeasurements = useStore((s) => s.clearMeasurements)
  const viewMode = useStore((s) => s.viewMode)
  const setViewMode = useStore((s) => s.setViewMode)
  const clippingEnabled = useStore((s) => s.clippingEnabled)
  const setClippingEnabled = useStore((s) => s.setClippingEnabled)
  const clippingHeight = useStore((s) => s.clippingHeight)
  const setClippingHeight = useStore((s) => s.setClippingHeight)
  const clippingAxis = useStore((s) => s.clippingAxis)
  const setClippingAxis = useStore((s) => s.setClippingAxis)
  const activeMaterialId = useStore((s) => s.activeMaterialId)
  const setActiveMaterial = useStore((s) => s.setActiveMaterial)
  const materials = useStore((s) => s.materials)
  const resetCamera = useStore((s) => s.resetCamera)
  const measurements = useStore((s) => s.measurements)

  const [materialOpen, setMaterialOpen] = useState(false)
  const activeMaterial = materials.find((m) => m.id === activeMaterialId)
  const mode = VIEW_MODES.find((m) => m.id === viewMode) || VIEW_MODES[0]

  const toolClass = (active) =>
    `w-9 h-9 rounded-lg flex items-center justify-center transition-colors ${
      active ? 'bg-silver text-bg' : 'text-muted hover:text-white hover:bg-panelLight'
    }`

  const mobileToolClass = (active) =>
    `w-10 h-10 rounded-lg flex items-center justify-center transition-colors ${
      active ? 'bg-silver text-bg' : 'text-muted hover:text-white hover:bg-panelLight'
    }`

  const toggleMeasure = () => {
    if (activeTool === 'measure') {
      setActiveTool('select')
      clearMeasurements()
    } else {
      setActiveTool('measure')
    }
  }

  const toggleComment = () => {
    if (!canComment) return
    setActiveTool(activeTool === 'comment' ? 'select' : 'comment')
  }

  const cycleViewMode = () => {
    const index = VIEW_MODES.findIndex((m) => m.id === viewMode)
    setViewMode(VIEW_MODES[(index + 1) % VIEW_MODES.length].id)
  }

  const materialMenu = materialOpen && (
    <div className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2 w-60 bg-panel border border-border rounded-lg shadow-2xl overflow-hidden z-30">
      {materials.map((material) => (
        <button
          key={material.id}
          type="button"
          onClick={() => { setActiveMaterial(material.id); setMaterialOpen(false) }}
          className={`w-full text-left px-3 py-2.5 text-xs flex items-center gap-2.5 transition-colors ${
            material.id === activeMaterialId ? 'bg-panelLight text-white' : 'text-muted hover:text-silver'
          }`}
        >
          <span className="w-3 h-3 rounded-full shrink-0" style={{ backgroundColor: material.color }} />
          <span className="flex-1">{material.name}</span>
          <span className="text-[10px] text-muted">{material.shrinkage}%</span>
        </button>
      ))}
    </div>
  )

  const clippingPanel = clippingEnabled && (
    <div className="w-full bg-panel/95 backdrop-blur border border-border rounded-xl px-3 py-2.5 shadow-xl flex items-center gap-3">
      <div className="flex items-center gap-1 bg-bg p-1 rounded-lg border border-border shrink-0">
        {['x', 'y', 'z'].map((axis) => (
          <button
            key={axis}
            onClick={() => { setClippingAxis(axis); setClippingHeight(0) }}
            className={`w-7 h-7 flex items-center justify-center rounded text-[11px] uppercase font-bold ${
              clippingAxis === axis ? 'bg-silver text-bg' : 'text-muted hover:text-silver'
            }`}
          >
            {axis}
          </button>
        ))}
      </div>
      <input
        type="range"
        min="-30"
        max="30"
        step="0.5"
        value={clippingHeight}
        onChange={(event) => setClippingHeight(Number(event.target.value))}
        className="flex-1 accent-silver cursor-pointer"
      />
      <span className="text-xs text-silver w-9 text-right shrink-0">{clippingHeight.toFixed(1)}</span>
    </div>
  )

  const hint = activeTool === 'measure'
    ? measurements.length > 0
      ? `Замеров: ${measurements.length}. Кликните ещё две точки`
      : 'Кликните две точки на модели'
    : activeTool === 'comment'
      ? 'Кликните по модели, чтобы оставить правку'
      : ''

  const hintBar = hint && !clippingEnabled && (
    <div className="pointer-events-auto max-w-full bg-panel/90 backdrop-blur border border-border rounded-full pl-3 pr-2 py-1.5 text-[10px] text-silver shadow-xl flex items-center gap-2">
      <span className="w-1.5 h-1.5 rounded-full bg-silver animate-pulse-soft shrink-0" />
      <span className="truncate">{hint}</span>
      {activeTool === 'measure' && measurements.length > 0 && (
        <button
          type="button"
          onClick={clearMeasurements}
          className="shrink-0 text-muted hover:text-white transition-colors underline underline-offset-2"
        >
          очистить
        </button>
      )}
    </div>
  )

  return (
    <div
      data-tour={tourId || undefined}
      className="absolute bottom-3 md:bottom-4 left-1/2 -translate-x-1/2 z-20 flex flex-col items-center gap-2 px-2 w-[calc(100%-16px)] max-w-[560px]"
    >
      {clippingPanel}
      {hintBar}
      {materialMenu}

      {/* Мобильная панель: крупные кнопки без лишних переключателей */}
      <div className="md:hidden w-full bg-panel/95 backdrop-blur border border-border rounded-2xl shadow-2xl px-2 py-2 flex items-center justify-between gap-1">
        <button type="button" onClick={toggleMeasure} className={`${mobileToolClass(activeTool === 'measure')} relative`} title="Линейка">
          <RulerIcon className="w-5 h-5" />
          {measurements.length > 0 && (
            <span className="absolute -top-0.5 -right-0.5 min-w-[15px] h-[15px] px-1 rounded-full bg-danger text-white text-[9px] font-bold flex items-center justify-center">
              {measurements.length}
            </span>
          )}
        </button>
        {canComment && (
          <button type="button" data-tour={commentTourId || undefined} onClick={toggleComment} className={mobileToolClass(activeTool === 'comment')} title="Правка на модели">
            <MessageIcon className="w-5 h-5" />
          </button>
        )}
        <button
          type="button"
          onClick={() => { setClippingEnabled(!clippingEnabled); if (!clippingEnabled) setClippingHeight(0) }}
          className={mobileToolClass(clippingEnabled)}
          title="Сечение"
        >
          <ScissorsIcon className="w-5 h-5" />
        </button>

        <div className="w-px h-7 bg-border mx-0.5" />

        <button
          type="button"
          onClick={cycleViewMode}
          className={`${mobileToolClass(false)} flex-col gap-0.5`}
          title={`Режим: ${mode.label}`}
        >
          <span className="text-base leading-none">{mode.icon}</span>
          <span className="text-[8px] uppercase tracking-wide">{mode.label}</span>
        </button>

        <button
          type="button"
          onClick={() => setMaterialOpen((open) => !open)}
          className={`${mobileToolClass(false)} flex-col gap-1`}
          title={activeMaterial?.name}
        >
          <span className="w-4 h-4 rounded-full border border-white/15" style={{ backgroundColor: activeMaterial?.color }} />
          <span className="text-[8px] text-muted truncate max-w-[44px]">{activeMaterial?.name?.split(' ')[0]}</span>
        </button>

        <button type="button" onClick={resetCamera} className={mobileToolClass(false)} title="Сбросить камеру">
          <HomeIcon className="w-5 h-5" />
        </button>
      </div>

      {/* Десктопная панель */}
      <div className="hidden md:flex w-full bg-panel/95 backdrop-blur border border-border rounded-xl shadow-2xl px-2.5 py-2 items-center gap-1.5">
        <button type="button" onClick={() => setActiveTool('select')} className={toolClass(activeTool === 'select')} title="Выбор">
          <svg viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="m5 3 6.5 17 2.5-6.5 6.5-2.5L5 3Z" />
          </svg>
        </button>

        <button type="button" onClick={toggleMeasure} className={`${toolClass(activeTool === 'measure')} relative`} title="Линейка">
          <RulerIcon className="w-4 h-4" />
          {measurements.length > 0 && (
            <span className="absolute -top-0.5 -right-0.5 min-w-[15px] h-[15px] px-1 rounded-full bg-danger text-white text-[9px] font-bold flex items-center justify-center">
              {measurements.length}
            </span>
          )}
        </button>

        {canComment && (
          <button type="button" data-tour={commentTourId || undefined} onClick={toggleComment} className={toolClass(activeTool === 'comment')} title="Правка на модели">
            <MessageIcon className="w-4 h-4" />
          </button>
        )}

        <button
          type="button"
          onClick={() => { setClippingEnabled(!clippingEnabled); if (!clippingEnabled) setClippingHeight(0) }}
          className={toolClass(clippingEnabled)}
          title="Сечение"
        >
          <ScissorsIcon className="w-4 h-4" />
        </button>

        <div className="w-px h-6 bg-border mx-1" />

        <div className="flex items-center gap-0.5 bg-bg p-0.5 rounded-lg border border-border">
          {VIEW_MODES.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setViewMode(item.id)}
              title={item.label}
              className={`w-7 h-7 rounded-md text-xs flex items-center justify-center transition-colors ${
                viewMode === item.id ? 'bg-silver text-bg' : 'text-muted hover:text-silver'
              }`}
            >
              {item.icon}
            </button>
          ))}
        </div>

        <div className="relative flex-1 min-w-0 flex justify-end">
          <button
            type="button"
            onClick={() => setMaterialOpen((open) => !open)}
            className="h-8 px-2 rounded-lg border border-border bg-bg text-[11px] text-silver inline-flex items-center gap-1.5 max-w-full"
          >
            <span className="w-2.5 h-2.5 rounded-full border border-white/10 shrink-0" style={{ backgroundColor: activeMaterial?.color }} />
            <span className="truncate max-w-[84px] hidden sm:inline">{activeMaterial?.name}</span>
            <ChevronDownIcon className="w-3 h-3 text-muted" />
          </button>
        </div>

        <button type="button" onClick={resetCamera} className="w-9 h-9 rounded-lg text-muted hover:text-white hover:bg-panelLight flex items-center justify-center" title="Сбросить камеру">
          <HomeIcon className="w-4 h-4" />
        </button>
      </div>
    </div>
  )
}
