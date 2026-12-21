import { create } from 'zustand'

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
  setStonesTable: (stonesTable) => set({ stonesTable: Array.isArray(stonesTable) ? stonesTable : [] }),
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
    }),

  materials: [
    { id: 'ag925', name: 'Серебро 925', density: 10.4, shrinkage: 4.0, color: '#D9DDE3', roughness: 0.18, envMapIntensity: 1.55 },
    { id: 'au585', name: 'Золото 585', density: 13.5, shrinkage: 3.5, color: '#D4AF37', roughness: 0.2, envMapIntensity: 1.5 },
    { id: 'au750', name: 'Золото 750', density: 15.5, shrinkage: 3.2, color: '#E5C15A', roughness: 0.17, envMapIntensity: 1.55 },
    { id: 'au585white', name: 'Белое золото 585', density: 14.0, shrinkage: 3.5, color: '#E7E3DA', roughness: 0.16, envMapIntensity: 1.6 },
    { id: 'au585rose', name: 'Розовое золото 585', density: 13.2, shrinkage: 3.5, color: '#E0A28F', roughness: 0.18, envMapIntensity: 1.5 },
    { id: 'pt950', name: 'Платина 950', density: 20.7, shrinkage: 2.5, color: '#E8ECF4', roughness: 0.15, envMapIntensity: 1.65 },
    { id: 'wax', name: 'Воск (для печати)', density: 1.0, shrinkage: 0.5, color: '#5A9A5A', metalness: 0.05, roughness: 0.78, envMapIntensity: 0.7 },
  ],

  activeMaterialId: 'ag925',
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