import { create } from 'zustand'
import { MATERIALS, DEFAULT_MATERIAL_ID } from './materials'

export const useStore = create((set) => ({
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
  setStonesTable: (stonesTable) => set({ stonesTable: Array.isArray(stonesTable) ? stonesTable : [] }),
  setStonesUrl: (stonesUrl) => set({ stonesUrl: stonesUrl || null }),
  setStonesVolume: (value) => {
    const number = Number(value)
    set({ stonesVolume: value == null || !Number.isFinite(number) ? null : number })
  },
  // Для линейки
  measureStart: null,
  setMeasureStart: (p) => set({ measureStart: p }),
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

  activeMaterialId: DEFAULT_MATERIAL_ID,
  setActiveMaterial: (id) => set({ activeMaterialId: id }),

  viewMode: 'solid',
  setViewMode: (mode) => set({ viewMode: mode }),

  activeTool: 'select',
  setActiveTool: (tool) => set({ activeTool: tool }),

  measurements: [],
  addMeasurement: (m) => set((state) => ({ measurements: [...state.measurements, m] })),
  clearMeasurements: () => set({ measurements: [], measureStart: null }),

  // Новые настройки для сечений
  // Новые настройки для сечений
  clippingEnabled: false,
  setClippingEnabled: (v) => set({ clippingEnabled: v }),
  clippingHeight: 0,
  setClippingHeight: (v) => set({ clippingHeight: v }),
  clippingAxis: 'y', // 'x' | 'y' | 'z'
  setClippingAxis: (axis) => set({ clippingAxis: axis }),
    // Управление камерой
    // Управление камерой
  cameraResetTrigger: 0,
  resetCamera: () => set((state) => ({ cameraResetTrigger: state.cameraResetTrigger + 1 })),
    // Экспорт
  isExporting: false,
  setIsExporting: (val) => set({ isExporting: val }),
  exportShrink: 0,
  setExportShrink: (val) => set({ exportShrink: val }),
  exportFormat: 'png',
  setExportFormat: (val) => set({ exportFormat: val }),
  exportInkSaver: false,
  setExportInkSaver: (val) => set({ exportInkSaver: Boolean(val) }),
    // Модальное окно расчетов
  isCalcOpen: false,
  setIsCalcOpen: (val) => set({ isCalcOpen: val }),
}))