const ALLOWED_AVATAR_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp'])
const MAX_AVATAR_BYTES = 12 * 1024 * 1024
const MAX_AVATAR_SIDE = 12000
const AVATAR_SIZE = 256
const AVATAR_TIMEOUT_MS = 15_000

export function resizeAvatar(file) {
  return new Promise((resolve, reject) => {
    if (!file) {
      reject(new Error('Выберите картинку'))
      return
    }
    const type = typeof file.type === 'string' ? file.type.toLowerCase() : ''
    if (!ALLOWED_AVATAR_TYPES.has(type)) {
      reject(new Error('Поддерживаются только JPG, PNG и WebP'))
      return
    }
    if (Number(file.size) > MAX_AVATAR_BYTES) {
      reject(new Error('Файл больше 12 МБ'))
      return
    }

    let settled = false
    let timeoutId = null
    let objectUrl = ''
    const cleanups = []
    const image = new Image()

    const revokeObjectUrl = () => {
      if (!objectUrl) return
      const url = objectUrl
      objectUrl = ''
      try {
        URL.revokeObjectURL(url)
      } catch {
        // URL уже недоступен
      }
    }

    const cleanup = () => {
      if (timeoutId !== null) {
        clearTimeout(timeoutId)
        timeoutId = null
      }
      image.onload = null
      image.onerror = null
      try {
        image.src = ''
      } catch {
        // изображение уже недоступно
      }
      for (const run of cleanups.splice(0)) {
        try {
          run()
        } catch {
          // очистка не должна влиять на результат
        }
      }
    }

    const settle = (callback, value) => {
      if (settled) return
      settled = true
      cleanup()
      callback(value)
    }
    const fail = (error) => settle(reject, error)
    const succeed = (value) => settle(resolve, value)

    image.onerror = () => fail(new Error('Не удалось открыть картинку'))
    image.onload = () => {
      try {
        const width = image.naturalWidth
        const height = image.naturalHeight
        if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
          fail(new Error('Некорректный размер изображения'))
          return
        }
        if (width > MAX_AVATAR_SIDE || height > MAX_AVATAR_SIDE) {
          fail(new Error('Изображение слишком большое'))
          return
        }
        const canvas = document.createElement('canvas')
        canvas.width = AVATAR_SIZE
        canvas.height = AVATAR_SIZE
        const ctx = canvas.getContext('2d')
        if (!ctx) {
          fail(new Error('Не удалось обработать изображение'))
          return
        }
        const side = Math.min(width, height)
        const sx = (width - side) / 2
        const sy = (height - side) / 2
        ctx.drawImage(image, sx, sy, side, side, 0, 0, AVATAR_SIZE, AVATAR_SIZE)
        const dataUrl = canvas.toDataURL('image/jpeg', 0.86)
        if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/')) {
          fail(new Error('Не удалось обработать изображение'))
          return
        }
        succeed(dataUrl)
      } catch {
        fail(new Error('Не удалось обработать изображение'))
      }
    }

    timeoutId = setTimeout(() => {
      fail(new Error('Не удалось загрузить картинку: превышено время ожидания'))
    }, AVATAR_TIMEOUT_MS)

    const startWithFileReader = () => {
      if (typeof FileReader !== 'function') {
        fail(new Error('Не удалось прочитать файл'))
        return
      }
      const reader = new FileReader()
      cleanups.push(() => {
        reader.onload = null
        reader.onerror = null
        reader.onabort = null
      })
      reader.onload = () => {
        if (settled) return
        if (typeof reader.result !== 'string' || !reader.result) {
          fail(new Error('Не удалось прочитать файл'))
          return
        }
        try {
          image.src = reader.result
        } catch {
          fail(new Error('Не удалось открыть картинку'))
        }
      }
      reader.onerror = () => fail(new Error('Не удалось прочитать файл'))
      reader.onabort = () => fail(new Error('Не удалось прочитать файл'))
      try {
        reader.readAsDataURL(file)
      } catch {
        fail(new Error('Не удалось прочитать файл'))
      }
    }

    try {
      if (
        typeof URL !== 'undefined' &&
        typeof URL.createObjectURL === 'function' &&
        typeof URL.revokeObjectURL === 'function'
      ) {
        objectUrl = URL.createObjectURL(file)
      }
    } catch {
      objectUrl = ''
    }

    if (objectUrl) {
      cleanups.push(revokeObjectUrl)
      try {
        image.src = objectUrl
      } catch {
        fail(new Error('Не удалось открыть картинку'))
      }
    } else {
      startWithFileReader()
    }
  })
}
