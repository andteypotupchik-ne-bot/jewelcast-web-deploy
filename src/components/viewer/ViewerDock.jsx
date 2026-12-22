import { useEffect, useRef, useState } from 'react'
import { useStore } from '../../store'
import { MATERIAL_GROUPS } from '../../materials'
import {
  RulerIcon, MessageIcon, ScissorsIcon, HomeIcon, ChevronDownIcon, FullscreenIcon, CloseIcon,
} from '../ui/icons'

const VIEW_MODES = [
  { id: 'solid', icon: '●', label: 'solid' },
  { id: 'wireframe', icon: '▦', label: 'сетка' },
  { id: 'xray', icon: '◐', label: 'xray' },
]

export default function ViewerDock({
  canComment = false,
  tourId = null,
  commentTourId = null,
  focusMode = false,
  onToggleFocus = null,
}) {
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
  const [materialQuery, setMaterialQuery] = useState('')
  const materialSearchRef = useRef(null)
  const materialTriggerRef = useRef(null)
  const activeMaterial = materials.find((m) => m.id === activeMaterialId)

  useEffect(() => {
    if (!materialOpen) return undefined
    const onKeyDown = (event) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      setMaterialOpen(false)
      setMaterialQuery('')
      window.requestAnimationFrame(() => materialTriggerRef.current?.focus?.())
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [materialOpen])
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

  const closeMaterialMenu = (restoreFocus = false) => {
    setMaterialOpen(false)
    setMaterialQuery('')
    if (restoreFocus) {
      window.requestAnimationFrame(() => materialTriggerRef.current?.focus?.())
    }
  }

  const toggleMaterialMenu = (event) => {
    if (materialOpen) {
      closeMaterialMenu(false)
      return
    }
    materialTriggerRef.current = event?.currentTarget || null
    setMaterialQuery('')
    setMaterialOpen(true)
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
              {group.items.map((material) => (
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
                  <span className="text-[10px] text-muted tabular-nums whitespace-nowrap">{Number(material.shrinkage).toFixed(1)}%</span>
                </button>
              ))}
            </div>
          ))}
        </div>
      </div>
    </>
  )

  const clippingPanel = clippingEnabled && (
    <div className="brand-glass w-full bg-panel/95 border border-border rounded-2xl desktop:rounded-xl px-2.5 desktop:px-3 py-2.5 shadow-xl flex items-center gap-2 sm:gap-3">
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
      <input
        type="range"
        aria-label="Высота сечения"
        min="-30"
        max="30"
        step="0.5"
        value={clippingHeight}
        onChange={(event) => setClippingHeight(Number(event.target.value))}
        className="flex-1 min-w-0 h-11 desktop:h-auto accent-silver cursor-pointer"
      />
      <span className="text-xs text-silver w-10 desktop:w-9 text-right shrink-0">{Number(clippingHeight || 0).toFixed(1)}</span>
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
    <div className="brand-glass pointer-events-auto max-w-[min(100%,420px)] bg-panel/95 border border-border rounded-full pl-3 pr-2 py-2 desktop:py-1.5 text-[11px] desktop:text-[10px] text-silver shadow-xl flex items-center gap-2">
      <span className="w-1.5 h-1.5 rounded-full bg-silver animate-pulse-soft shrink-0" />
      <span className="truncate">{hint}</span>
      {activeTool === 'measure' && measurements.length > 0 && (
        <button
          type="button"
          onClick={clearMeasurements}
          className="shrink-0 h-11 desktop:h-8 -my-2.5 desktop:-my-1 px-2.5 desktop:px-2 rounded-lg text-silver hover:text-white hover:bg-panelLight transition-colors"
        >
          очистить
        </button>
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
          title={focusMode ? 'Свернуть экран' : 'Во весь экран'}
          aria-label={focusMode ? 'Свернуть экран' : 'Во весь экран'}
          className="brand-glass desktop:hidden absolute -top-14 right-0 w-11 h-11 rounded-xl border border-border bg-panel/95 text-silver shadow-xl flex items-center justify-center active:bg-panelLight transition-colors"
        >
          {focusMode ? <CloseIcon className="w-5 h-5" /> : <FullscreenIcon className="w-5 h-5" />}
        </button>
      )}

      {clippingPanel}
      {hintBar}
      {materialMenu}

      {/* Мобильная панель: крупные кнопки 48–54 px с подписями, удобно для пальца */}
      <div className="viewer-dock-mobile brand-glass desktop:hidden w-full bg-panel/95 border border-border rounded-2xl shadow-2xl px-1.5 py-1.5 flex items-stretch justify-between gap-0.5">
        <button type="button" onClick={toggleMeasure} className={mobileToolClass(activeTool === 'measure')} title="Линейка" aria-label="Линейка" aria-pressed={activeTool === 'measure'}>
          <RulerIcon className="w-5 h-5" />
          <span className={mobileLabel}>Линейка</span>
          {measurements.length > 0 && (
            <span className="absolute top-1 right-1 min-w-[16px] h-4 px-1 rounded-full bg-danger text-white text-[9px] font-bold flex items-center justify-center">
              {measurements.length}
            </span>
          )}
        </button>

        {canComment && (
          <button type="button" data-tour={commentTourId || undefined} onClick={toggleComment} className={mobileToolClass(activeTool === 'comment')} title="Правка на модели" aria-label="Правка на модели" aria-pressed={activeTool === 'comment'}>
            <MessageIcon className="w-5 h-5" />
            <span className={mobileLabel}>Правка</span>
          </button>
        )}

        <button
          type="button"
          onClick={() => { setClippingEnabled(!clippingEnabled); if (!clippingEnabled) setClippingHeight(0) }}
          className={mobileToolClass(clippingEnabled)}
          title="Сечение"
          aria-label="Сечение"
          aria-pressed={clippingEnabled}
        >
          <ScissorsIcon className="w-5 h-5" />
          <span className={mobileLabel}>Сечение</span>
        </button>

        <button
          type="button"
          onClick={cycleViewMode}
          className={mobileToolClass(false)}
          title={`Режим: ${mode.label}`}
          aria-label={`Режим отображения: ${mode.label}`}
        >
          <span className="text-lg leading-none">{mode.icon}</span>
          <span className={mobileLabel}>{mode.label}</span>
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

        <button type="button" onClick={resetCamera} className={mobileToolClass(false)} title="Сбросить камеру" aria-label="Сбросить камеру">
          <HomeIcon className="w-5 h-5" />
          <span className={mobileLabel}>Сброс</span>
        </button>
      </div>

      {/* Десктопная панель */}
      <div className="brand-glass hidden desktop:flex w-full bg-panel/95 border border-border rounded-xl shadow-2xl px-2.5 py-2 items-center gap-1.5">
        <button type="button" onClick={() => setActiveTool('select')} className={toolClass(activeTool === 'select')} title="Выбор" aria-label="Выбор" aria-pressed={activeTool === 'select'}>
          <svg viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="m5 3 6.5 17 2.5-6.5 6.5-2.5L5 3Z" />
          </svg>
        </button>

        <button type="button" onClick={toggleMeasure} className={`${toolClass(activeTool === 'measure')} relative`} title="Линейка" aria-label="Линейка" aria-pressed={activeTool === 'measure'}>
          <RulerIcon className="w-4 h-4" />
          {measurements.length > 0 && (
            <span className="absolute -top-0.5 -right-0.5 min-w-[15px] h-[15px] px-1 rounded-full bg-danger text-white text-[9px] font-bold flex items-center justify-center">
              {measurements.length}
            </span>
          )}
        </button>

        {canComment && (
          <button type="button" data-tour={commentTourId || undefined} onClick={toggleComment} className={toolClass(activeTool === 'comment')} title="Правка на модели" aria-label="Правка на модели" aria-pressed={activeTool === 'comment'}>
            <MessageIcon className="w-4 h-4" />
          </button>
        )}

        <button
          type="button"
          onClick={() => { setClippingEnabled(!clippingEnabled); if (!clippingEnabled) setClippingHeight(0) }}
          className={toolClass(clippingEnabled)}
          title="Сечение"
          aria-label="Сечение"
          aria-pressed={clippingEnabled}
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
              aria-label={`Режим: ${item.label}`}
              aria-pressed={viewMode === item.id}
              className={`w-8 h-8 rounded-md text-xs flex items-center justify-center transition-colors ${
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

        <button type="button" onClick={resetCamera} className="w-9 h-9 rounded-lg text-muted hover:text-white hover:bg-panelLight flex items-center justify-center" title="Сбросить камеру" aria-label="Сбросить камеру">
          <HomeIcon className="w-4 h-4" />
        </button>
      </div>
    </div>
  )
}
