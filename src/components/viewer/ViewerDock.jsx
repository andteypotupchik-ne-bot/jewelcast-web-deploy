import { useState } from 'react'
import { useStore } from '../../store'
import { RulerIcon, MessageIcon, ScissorsIcon, HomeIcon, ChevronDownIcon } from '../ui/icons'

export default function ViewerDock({ canComment = false, onOpenComments }) {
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

  const [materialOpen, setMaterialOpen] = useState(false)
  const activeMaterial = materials.find((m) => m.id === activeMaterialId)

  const toolClass = (active) =>
    `w-9 h-9 rounded-lg flex items-center justify-center transition-colors ${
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

  return (
    <div className="absolute bottom-4 left-1/2 -translate-x-1/2 z-20 flex flex-col items-center gap-2 px-2 w-[calc(100%-16px)] max-w-[560px]">
      {clippingEnabled && (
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
      )}

      <div className="w-full bg-panel/95 backdrop-blur border border-border rounded-xl shadow-2xl px-2.5 py-2 flex items-center gap-1.5">
        <button type="button" onClick={() => setActiveTool('select')} className={toolClass(activeTool === 'select')} title="Выбор">
          <svg viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="m5 3 6.5 17 2.5-6.5 6.5-2.5L5 3Z" />
          </svg>
        </button>

        <button type="button" onClick={toggleMeasure} className={toolClass(activeTool === 'measure')} title="Линейка">
          <RulerIcon className="w-4 h-4" />
        </button>

        {canComment && (
          <button type="button" onClick={toggleComment} className={toolClass(activeTool === 'comment')} title="Правка на модели">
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
          {[{ id: 'solid', label: '●' }, { id: 'wireframe', label: '▦' }, { id: 'xray', label: '◐' }].map((mode) => (
            <button
              key={mode.id}
              type="button"
              onClick={() => setViewMode(mode.id)}
              title={mode.id}
              className={`w-7 h-7 rounded-md text-xs flex items-center justify-center transition-colors ${
                viewMode === mode.id ? 'bg-silver text-bg' : 'text-muted hover:text-silver'
              }`}
            >
              {mode.label}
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
          {materialOpen && (
            <div className="absolute bottom-full right-0 mb-2 w-56 bg-panel border border-border rounded-lg shadow-2xl overflow-hidden">
              {materials.map((material) => (
                <button
                  key={material.id}
                  type="button"
                  onClick={() => { setActiveMaterial(material.id); setMaterialOpen(false) }}
                  className={`w-full text-left px-3 py-2 text-xs flex items-center gap-2.5 transition-colors ${
                    material.id === activeMaterialId ? 'bg-panelLight text-white' : 'text-muted hover:text-silver'
                  }`}
                >
                  <span className="w-3 h-3 rounded-full shrink-0" style={{ backgroundColor: material.color }} />
                  <span className="flex-1">{material.name}</span>
                  <span className="text-[10px] text-muted">{material.shrinkage}%</span>
                </button>
              ))}
            </div>
          )}
        </div>

        <button type="button" onClick={resetCamera} className="w-9 h-9 rounded-lg text-muted hover:text-white hover:bg-panelLight flex items-center justify-center" title="Сбросить камеру">
          <HomeIcon className="w-4 h-4" />
        </button>

        {onOpenComments && (
          <button type="button" onClick={onOpenComments} className="w-9 h-9 rounded-lg text-muted hover:text-white hover:bg-panelLight flex items-center justify-center lg:hidden" title="Комментарии">
            <MessageIcon className="w-4 h-4" />
          </button>
        )}
      </div>
    </div>
  )
}
