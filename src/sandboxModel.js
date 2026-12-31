// Демо-модель JewelCast в песочнице на лендинге: тот же STL, что в
// демо-аккаунте, и набор статичных 2D-кадров для защищённого режима.
export const SANDBOX_MODEL_URL = '/test-model.stl'
export const SANDBOX_POSTER_URL = '/demo-jewelcast/poster.webp'
export const SANDBOX_FRAME_COUNT = 12
export const SANDBOX_FRAME_STEP_DEG = 30
export const SANDBOX_BASE_AZIMUTH_DEG = 22
export const SANDBOX_ELEVATION_DEG = 12
export const SANDBOX_FRAME_WIDTH = 960
export const SANDBOX_FRAME_HEIGHT = 720

// Популярные сплавы для переключателя металла (id из src/materials.js).
export const SANDBOX_METAL_IDS = ['ag925', 'au585', 'au585white', 'au585rose', 'pt950']

export function normalizeSandboxFrame(index) {
  const value = Math.trunc(Number(index) || 0)
  return ((value % SANDBOX_FRAME_COUNT) + SANDBOX_FRAME_COUNT) % SANDBOX_FRAME_COUNT
}

export function sandboxFrameUrl(index) {
  return `/demo-jewelcast/frame-${String(normalizeSandboxFrame(index)).padStart(2, '0')}.webp`
}

export function sandboxFrameAngleDeg(index) {
  return SANDBOX_BASE_AZIMUTH_DEG + normalizeSandboxFrame(index) * SANDBOX_FRAME_STEP_DEG
}
