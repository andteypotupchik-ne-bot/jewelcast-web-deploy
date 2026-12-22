import { create } from 'zustand'
import { MATERIALS, DEFAULT_MATERIAL_ID } from './materials'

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
  isExporting: false,
  exportShrink: 0,
  exportFormat: 'png',
  exportInkSaver: false,
}

function createViewerSessionState() {
  return {
    ...VIEWER_SESSION_DEFAULTS,
    // Новые массивы на каждую сессию, чтобы не делить ссылки между сбросами.
    stonesTable: [],
    measurements: [],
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
      stonesUrl: meta.stonesUrl || null,
      stonesTable: Array.isArray(meta.stonesTable) ? meta.stonesTable : [],
      stonesVolume: null,
      measurements: [],
      measureStart: null,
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
      stonesUrl: null,
      stonesTable: [],
      stonesVolume: null,
    }),

  materials: MATERIALS,

  setActiveMaterial: (id) => set({ activeMaterialId: id }),
  setViewMode: (mode) => set({ viewMode: mode }),
  setActiveTool: (tool) => set((state) => ({
    activeTool: tool,
    measureStart: tool === 'measure' ? state.measureStart : null,
  })),

  addMeasurement: (m) => set((state) => ({ measurements: [...state.measurements, m] })),
  clearMeasurements: () => set({ measurements: [], measureStart: null }),

  // Новые настройки для сечений
  // Новые настройки для сечений
  setClippingEnabled: (v) => set({ clippingEnabled: v }),
  setClippingHeight: (v) => set({ clippingHeight: v }),
  clippingAxis: 'y', // 'x' | 'y' | 'z'
  setClippingAxis: (axis) => set({ clippingAxis: axis }),
    // Управление камерой
    // Управление камерой
  cameraResetTrigger: 0,
  resetCamera: () => set((state) => ({ cameraResetTrigger: state.cameraResetTrigger + 1 })),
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