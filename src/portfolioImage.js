export const PORTFOLIO_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp']
export const PORTFOLIO_IMAGE_ACCEPT = PORTFOLIO_IMAGE_TYPES.join(',')
export const PORTFOLIO_IMAGE_MAX_BYTES = 12 * 1024 * 1024
export const PORTFOLIO_IMAGE_MAX_SIDE = 1600

const ALLOWED_TYPES = new Set(PORTFOLIO_IMAGE_TYPES)
const JPEG_QUALITY = 0.86
// data URL состоит из ASCII-символов base64, поэтому длина строки ≈ размеру в байтах.
// Держим запас до серверного лимита ~2.8 МБ.
const MAX_DATA_URL_CHARS = Math.floor(2.2 * 1024 * 1024)
const LOAD_TIMEOUT_MS = 20_000
const WATERMARK_FONT = "'Inter', 'Segoe UI', Arial, sans-serif"
const WATERMARK_TEXT = 'JewelCast'
const CORNER_TEXT = 'JewelCast · jewelcast.by'
const CORNER_TEXT_SHORT = 'JewelCast'

function roundedRectPath(ctx, x, y, width, height, radius) {
  const r = Math.max(0, Math.min(radius, width / 2, height / 2))
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.lineTo(x + width - r, y)
  ctx.quadraticCurveTo(x + width, y, x + width, y + r)
  ctx.lineTo(x + width, y + height - r)
  ctx.quadraticCurveTo(x + width, y + height, x + width - r, y + height)
  ctx.lineTo(x + r, y + height)
  ctx.quadraticCurveTo(x, y + height, x, y + height - r)
  ctx.lineTo(x, y + r)
  ctx.quadraticCurveTo(x, y, x + r, y)
  ctx.closePath()
}

// Повторяющиеся диагональные надписи JewelCast по всей площади (~0.12 opacity).
function drawTiledWatermark(ctx, width, height) {
  const minSide = Math.min(width, height)
  const fontSize = Math.max(16, Math.round(minSide * 0.055))
  const diagonal = Math.hypot(width, height)

  ctx.save()
  ctx.font = `700 ${fontSize}px ${WATERMARK_FONT}`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.translate(width / 2, height / 2)
  ctx.rotate(-Math.PI / 6)

  const textWidth = ctx.measureText(WATERMARK_TEXT).width
  const stepX = Math.max(fontSize * 3, textWidth * 1.9)
  const stepY = Math.max(fontSize * 2.2, fontSize * 3.2)
  const radius = diagonal / 2 + stepX
  const cols = Math.ceil(radius / stepX)
  const rows = Math.ceil(radius / stepY)
  const lineWidth = Math.max(1, fontSize * 0.04)

  for (let row = -rows; row <= rows; row += 1) {
    const offset = row % 2 === 0 ? 0 : stepX / 2
    for (let col = -cols; col <= cols; col += 1) {
      const x = col * stepX + offset
      const y = row * stepY
      // Тёмный контур помогает надписи читаться на светлых участках фото.
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.10)'
      ctx.lineWidth = lineWidth
      ctx.strokeText(WATERMARK_TEXT, x, y)
      ctx.fillStyle = 'rgba(255, 255, 255, 0.12)'
      ctx.fillText(WATERMARK_TEXT, x, y)
    }
  }
  ctx.restore()
}

// Заметная подпись в правом нижнем углу на тёмной плашке с контрастным текстом.
function drawCornerBadge(ctx, width, height) {
  const minSide = Math.min(width, height)
  const margin = Math.max(
    1,
    Math.min(Math.round(minSide * 0.022) || 1, Math.floor(width * 0.08), Math.floor(height * 0.08)),
  )
  const maxWidth = Math.max(1, width - margin * 2)
  const label = width < 260 ? CORNER_TEXT_SHORT : CORNER_TEXT
  let fontSize = Math.max(
    9,
    Math.min(Math.round(minSide * 0.026), Math.round(width * 0.04), Math.round(height * 0.12), 34),
  )

  ctx.save()
  ctx.font = `700 ${fontSize}px ${WATERMARK_FONT}`
  let textWidth = ctx.measureText(label).width
  let padX = Math.round(fontSize * 0.65)
  let padY = Math.round(fontSize * 0.42)
  while (fontSize > 7 && textWidth + padX * 2 > maxWidth) {
    fontSize -= 1
    padX = Math.round(fontSize * 0.65)
    padY = Math.round(fontSize * 0.42)
    ctx.font = `700 ${fontSize}px ${WATERMARK_FONT}`
    textWidth = ctx.measureText(label).width
  }

  const badgeWidth = Math.min(maxWidth, Math.ceil(textWidth + padX * 2))
  const badgeHeight = Math.ceil(fontSize + padY * 2)
  const x = Math.round(width - margin - badgeWidth)
  const y = Math.round(height - margin - badgeHeight)

  roundedRectPath(ctx, x, y, badgeWidth, badgeHeight, Math.min(12, badgeHeight / 2))
  ctx.fillStyle = 'rgba(10, 10, 14, 0.74)'
  ctx.fill()
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.36)'
  ctx.lineWidth = Math.max(1, Math.round(fontSize * 0.06))
  ctx.stroke()

  ctx.fillStyle = 'rgba(255, 255, 255, 0.95)'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(label, x + badgeWidth / 2, y + badgeHeight / 2 + fontSize * 0.04, badgeWidth - padX * 2)
  ctx.restore()
}

function loadImage(url, timeoutMs) {
  return new Promise((resolve, reject) => {
    const image = new Image()
    let settled = false
    let timer = null

    const cleanup = () => {
      if (timer) clearTimeout(timer)
      timer = null
      image.onload = null
      image.onerror = null
      image.onabort = null
    }

    const fail = (message) => {
      if (settled) return
      settled = true
      cleanup()
      reject(new Error(message))
    }

    timer = setTimeout(() => {
      fail('Не удалось загрузить изображение: превышено время ожидания')
    }, timeoutMs)

    image.onload = () => {
      if (settled) return
      settled = true
      cleanup()
      resolve(image)
    }
    image.onerror = () => fail('Не удалось открыть изображение. Возможно, файл повреждён.')
    image.onabort = () => fail('Загрузка изображения была прервана')
    image.decoding = 'async'
    try {
      image.src = url
    } catch {
      fail('Не удалось открыть изображение. Возможно, файл повреждён.')
    }
  })
}

function renderWork(canvas, image, width, height) {
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Браузер не поддерживает обработку изображений')

  // Тёмный нейтральный фон: прозрачные PNG после экспорта в JPEG не станут чёрными/белыми дырами.
  ctx.fillStyle = '#111116'
  ctx.fillRect(0, 0, width, height)
  ctx.imageSmoothingEnabled = true
  if ('imageSmoothingQuality' in ctx) ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(image, 0, 0, width, height)

  drawTiledWatermark(ctx, width, height)
  drawCornerBadge(ctx, width, height)
}

async function encodeWatermarkedImage(image, naturalWidth, naturalHeight) {
  if (naturalWidth < 1 || naturalHeight < 1) {
    throw new Error('Не удалось определить размер изображения')
  }

  const scale = Math.min(1, PORTFOLIO_IMAGE_MAX_SIDE / Math.max(naturalWidth, naturalHeight))
  const targetWidth = Math.max(1, Math.round(naturalWidth * scale))
  const targetHeight = Math.max(1, Math.round(naturalHeight * scale))

  let canvas
  try {
    canvas = document.createElement('canvas')
  } catch {
    throw new Error('Не удалось подготовить изображение')
  }

  let exportScale = 1
  let quality = JPEG_QUALITY
  let renderedWidth = 0
  let renderedHeight = 0
  let lastResult = null

  for (let attempt = 0; attempt < 14; attempt += 1) {
    const outWidth = Math.max(1, Math.round(targetWidth * exportScale))
    const outHeight = Math.max(1, Math.round(targetHeight * exportScale))

    if (outWidth !== renderedWidth || outHeight !== renderedHeight) {
      try {
        renderWork(canvas, image, outWidth, outHeight)
      } catch (err) {
        throw new Error(err?.message || 'Не удалось обработать изображение')
      }
      renderedWidth = outWidth
      renderedHeight = outHeight
    }

    let dataUrl
    try {
      dataUrl = canvas.toDataURL('image/jpeg', quality)
    } catch {
      throw new Error('Не удалось сохранить изображение')
    }
    if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/jpeg')) {
      throw new Error('Не удалось сохранить изображение')
    }

    lastResult = { dataUrl, width: outWidth, height: outHeight }
    if (dataUrl.length <= MAX_DATA_URL_CHARS) {
      return lastResult
    }

    // Слишком большой data URL: сначала снижаем качество JPEG, затем уменьшаем сторону.
    if (quality > 0.62) {
      quality = Math.max(0.62, Number((quality - 0.07).toFixed(2)))
    } else {
      const largestSide = Math.max(outWidth, outHeight)
      if (largestSide <= 420) break
      exportScale *= 0.78
      quality = 0.82
    }
  }

  return lastResult
}

function imageDimensions(image) {
  return {
    naturalWidth: Math.round(Number(image?.naturalWidth || image?.width) || 0),
    naturalHeight: Math.round(Number(image?.naturalHeight || image?.height) || 0),
  }
}

/**
 * Готовит изображение для портфолио: проверяет формат/размер, уменьшает до 1600 px
 * по большей стороне, впечатывает водяные знаки JewelCast и экспортирует в JPEG.
 * @param {File} file
 * @returns {Promise<{ dataUrl: string, width: number, height: number }>}
 */
export async function preparePortfolioImage(file) {
  if (!file) throw new Error('Выберите изображение')
  const type = String(file.type || '').toLowerCase().split(';')[0].trim()
  if (!ALLOWED_TYPES.has(type)) {
    throw new Error('Поддерживаются только изображения JPEG, PNG и WebP')
  }
  if (Number(file.size) > PORTFOLIO_IMAGE_MAX_BYTES) {
    throw new Error('Файл больше 12 МБ. Выберите изображение поменьше.')
  }
  if (typeof document === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    throw new Error('Обработка изображений недоступна в этом браузере')
  }

  let objectUrl = ''
  try {
    objectUrl = URL.createObjectURL(file)
  } catch {
    throw new Error('Не удалось прочитать файл изображения')
  }

  let image
  try {
    image = await loadImage(objectUrl, LOAD_TIMEOUT_MS)
  } finally {
    URL.revokeObjectURL(objectUrl)
  }
  const { naturalWidth, naturalHeight } = imageDimensions(image)
  return encodeWatermarkedImage(image, naturalWidth, naturalHeight)
}

/**
 * Готовит чистый 2D-кадр модели для портфолио: впечатывает водяной знак JewelCast
 * и сохраняет в JPEG (в выборе кадры показываются без шума и водяных знаков).
 * @param {string} dataUrl
 * @returns {Promise<{ dataUrl: string, width: number, height: number }>}
 */
export async function preparePortfolioFrame(dataUrl) {
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/')) {
    throw new Error('Некорректный кадр модели')
  }
  if (typeof document === 'undefined') {
    throw new Error('Обработка изображений недоступна в этом браузере')
  }
  const image = await loadImage(dataUrl, LOAD_TIMEOUT_MS)
  const { naturalWidth, naturalHeight } = imageDimensions(image)
  return encodeWatermarkedImage(image, naturalWidth, naturalHeight)
}

/**
 * Добавляет к URL изображения работы версию (?v=updatedAt|createdAt), чтобы
 * браузер не показывал старый кэш после замены изображения.
 * @param {{ imageUrl?: string, updatedAt?: string, createdAt?: string } | null | undefined} work
 * @returns {string}
 */
export function workImageSrc(work) {
  const raw = typeof work?.imageUrl === 'string' ? work.imageUrl.trim() : ''
  if (!raw) return ''
  const version = work?.updatedAt || work?.createdAt || ''
  if (!version) return raw
  const hashIndex = raw.indexOf('#')
  const base = hashIndex === -1 ? raw : raw.slice(0, hashIndex)
  const hash = hashIndex === -1 ? '' : raw.slice(hashIndex)
  const separator = base.includes('?') ? '&' : '?'
  return `${base}${separator}v=${encodeURIComponent(String(version))}${hash}`
}

export default preparePortfolioImage
