import { create } from 'zustand'
import { MATERIALS, DEFAULT_MATERIAL_ID } from './materials'

const DEFAULT_CLIP_RANGE = { min: -30, max: 30 }

// Дефолты пользовательской/вьюерной сессии. Должны совпадать с начальным
// состоянием стора; каталог материалов сюда не входит и не сбрасывается.
const VIEWER_SESSION_DEFAULTS = {
  modelUrl: null,
  modelName: null,
  modelStats: null,
  meshCheck: null,
  modelFileName: null,
  modelOwnerName: '',
  modelPartsCount: 0,
  modelVersionLabel: '',
  compareModelUrl: null,
  compareInfo: null,
  compareMix: 50,
  stonesUrl: null,
  stonesTable: [],
  stonesVolume: null,
  measureStart: null,
  viewMode: 'solid',
  activeMaterialId: DEFAULT_MATERIAL_ID,
  activeTool: 'select',
  measurements: [],
  clippingEnabled: false,
  clippingHeight: 0,
  clippingAxis: 'y',
  clippingInverted: false,
  clipRange: { ...DEFAULT_CLIP_RANGE },
  cameraResetTrigger: 0,
  cameraViewTrigger: 0,
  cameraView: 'iso',
  autoRotate: false,
  stonesVisible: true,
  dfmHeatmap: false,
  isExporting: false,
  exportShrink: 0,
  exportFormat: 'png',
  exportInkSaver: false,
}

function createViewerSessionState() {
  return {
    ...VIEWER_SESSION_DEFAULTS,
    // Новые массивы/объекты на каждую сессию, чтобы не делить ссылки между сбросами.
    stonesTable: [],
    measurements: [],
    clipRange: { ...DEFAULT_CLIP_RANGE },
  }
}

function resetModelViewState() {
  return {
    measurements: [],
    measureStart: null,
    clippingHeight: 0,
    clippingInverted: false,
    clipRange: { ...DEFAULT_CLIP_RANGE },
    cameraView: 'iso',
    autoRotate: false,
    stonesVisible: true,
    dfmHeatmap: false,
  }
}

export const useStore = create((set) => ({
  ...createViewerSessionState(),
  setStonesTable: (stonesTable) => set({ stonesTable: Array.isArray(stonesTable) ? stonesTable : [] }),
  setStonesUrl: (stonesUrl) => set({ stonesUrl: stonesUrl || null }),
  setStonesVolume: (value) => {
    const number = Number(value)
    set({ stonesVolume: value == null || !Number.isFinite(number) ? null : number })
  },
  // Для линейки
  setMeasureStart: (p) => set({ measureStart: p }),
  setModelName: (name) => set({ modelName: name }),
  setModel: (url, name, stats, meshCheck, meta = {}) =>
    set({
      modelUrl: url,
      modelName: name,
      modelStats: stats,
      meshCheck,
      modelFileName: meta.fileName || name,
      modelOwnerName: meta.ownerName || '',
      modelPartsCount: Number.isFinite(Number(meta.partsCount)) ? Number(meta.partsCount) : 0,
      modelVersionLabel: meta.versionLabel || '',
      stonesUrl: meta.stonesUrl || null,
      stonesTable: Array.isArray(meta.stonesTable) ? meta.stonesTable : [],
      stonesVolume: null,
      ...resetModelViewState(),
    }),
  clearModel: () =>
    set({
      modelUrl: null,
      modelName: null,
      modelStats: null,
      meshCheck: null,
      modelFileName: null,
      modelOwnerName: '',
      modelPartsCount: 0,
      modelVersionLabel: '',
      compareModelUrl: null,
      compareInfo: null,
      compareMix: 50,
      stonesUrl: null,
      stonesTable: [],
      stonesVolume: null,
      ...resetModelViewState(),
    }),

  setCompareModelUrl: (url) => set({ compareModelUrl: url || null }),
  setCompareInfo: (info) => set({ compareInfo: info && typeof info === 'object' ? info : null }),
  setCompareMix: (value) => {
    const number = Number(value)
    set({ compareMix: Number.isFinite(number) ? Math.min(100, Math.max(0, Math.round(number))) : 50 })
  },
  clearCompare: () => set({ compareModelUrl: null, compareInfo: null, compareMix: 50 }),

  materials: MATERIALS,

  setActiveMaterial: (id) => set({ activeMaterialId: id }),
  setViewMode: (mode) => set({ viewMode: mode }),
  setActiveTool: (tool) => set((state) => ({
    activeTool: tool,
    measureStart: tool === 'measure' ? state.measureStart : null,
  })),

  addMeasurement: (m) => set((state) => ({ measurements: [...state.measurements, m] })),
  removeLastMeasurement: () => set((state) => ({ measurements: state.measurements.slice(0, -1) })),
  removeMeasurement: (index) => set((state) => ({
    measurements: state.measurements.filter((_, itemIndex) => itemIndex !== index),
  })),
  clearMeasurements: () => set({ measurements: [], measureStart: null }),

  // Настройки сечений
  setClippingEnabled: (v) => set({ clippingEnabled: Boolean(v) }),
  setClippingHeight: (v) => set((state) => {
    const value = Number(v)
    if (!Number.isFinite(value)) return {}
    const min = Number(state.clipRange?.min)
    const max = Number(state.clipRange?.max)
    const next = Number.isFinite(min) && Number.isFinite(max) && max > min
      ? Math.min(max, Math.max(min, value))
      : value
    return { clippingHeight: next }
  }),
  setClippingAxis: (axis) => set({ clippingAxis: axis }),
  setClippingInverted: (v) => set({ clippingInverted: Boolean(v) }),
  setClipRange: (range) => set((state) => {
    const min = Number(range?.min)
    const max = Number(range?.max)
    if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min) return {}
    const currentHeight = Number(state.clippingHeight) || 0
    const nextHeight = Math.min(max, Math.max(min, currentHeight))
    const previous = state.clipRange
    if (previous && previous.min === min && previous.max === max && nextHeight === state.clippingHeight) return {}
    return { clipRange: { min, max }, clippingHeight: nextHeight }
  }),

  // Управление камерой
  resetCamera: () => set((state) => ({
    cameraResetTrigger: state.cameraResetTrigger + 1,
    cameraView: 'iso',
  })),
  setCameraView: (view) => set((state) => ({
    cameraView: view || 'iso',
    cameraViewTrigger: state.cameraViewTrigger + 1,
  })),
  setAutoRotate: (v) => set({ autoRotate: Boolean(v) }),
  setStonesVisible: (v) => set({ stonesVisible: Boolean(v) }),
  setDfmHeatmap: (v) => set({ dfmHeatmap: Boolean(v) }),

  // Экспорт
  setIsExporting: (val) => set({ isExporting: val }),
  setExportShrink: (val) => set({ exportShrink: val }),
  setExportFormat: (val) => set({ exportFormat: val }),
  setExportInkSaver: (val) => set({ exportInkSaver: Boolean(val) }),
  // Дублирует именованный экспорт ниже для вызова через useStore.getState().
  resetViewerSessionState: () => set(createViewerSessionState()),
}))

// Сброс пользовательских/вьюерных данных при logout или смене аккаунта.
// Действия и каталог materials сохраняются.
export function resetViewerSessionState() {
  useStore.setState(createViewerSessionState())
}
