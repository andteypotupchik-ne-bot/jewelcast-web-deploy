const MAX_FRAME_BUFFER = 1024 * 1024
const SSE_CONTENT_TYPE = 'text/event-stream'

function createStreamError(message, status) {
  const error = new Error(message)
  if (status !== undefined) error.status = status
  return error
}

function createFrameTooLargeError() {
  return createStreamError('Кадр SSE превышает максимальный размер буфера')
}

function emitFrame(rawFrame, onMessage) {
  const data = rawFrame
    .split('\n')
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice(5).trim())
    .join('\n')
  if (!data) return
  try {
    onMessage?.(JSON.parse(data))
  } catch {
    // игнорируем некорректный кадр
  }
}

export async function streamSSE(url, { method = 'GET', headers = {}, signal, onMessage, onError } = {}) {
  let notified = false
  const notifyError = (error) => {
    if (notified) return error
    notified = true
    if (typeof onError === 'function') {
      try {
        onError(error)
      } catch {
        // ошибка в обработчике не должна скрывать исходную ошибку
      }
    }
    return error
  }

  try {
    const response = await fetch(url, { method, credentials: 'include', headers, signal })
    if (!response.ok) {
      try {
        await response.body?.cancel?.()
      } catch {
        // тело уже могло быть закрыто
      }
      throw createStreamError(`SSE ${response.status}`, response.status)
    }
    const contentType = String(response.headers?.get?.('content-type') || '')
    if (contentType.split(';')[0].trim().toLowerCase() !== SSE_CONTENT_TYPE) {
      try {
        await response.body?.cancel?.()
      } catch {
        // ignore
      }
      throw createStreamError(
        `Некорректный Content-Type SSE: ${contentType || 'не указан'}`,
        response.status,
      )
    }
    if (!response.body) {
      throw createStreamError('SSE: пустой ответ сервера', response.status)
    }

    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let pendingCR = false
    let completed = false

    const pushText = (text) => {
      if (!text) return
      let chunk = pendingCR ? `\r${text}` : text
      pendingCR = false
      if (chunk.endsWith('\r')) {
        pendingCR = true
        chunk = chunk.slice(0, -1)
      }
      if (chunk) buffer += chunk.replace(/\r\n|\r/g, '\n')
    }

    const drain = () => {
      while (true) {
        const idx = buffer.indexOf('\n\n')
        if (idx === -1) {
          if (buffer.length > MAX_FRAME_BUFFER) throw createFrameTooLargeError()
          break
        }
        if (idx > MAX_FRAME_BUFFER) throw createFrameTooLargeError()
        const rawFrame = buffer.slice(0, idx)
        buffer = buffer.slice(idx + 2)
        emitFrame(rawFrame, onMessage)
      }
    }

    try {
      while (true) {
        const { value, done } = await reader.read()
        if (done) break
        pushText(decoder.decode(value, { stream: true }))
        drain()
      }
      pushText(decoder.decode())
      if (pendingCR) {
        pendingCR = false
        buffer += '\n'
      }
      drain()
      if (buffer) {
        const remaining = buffer
        buffer = ''
        emitFrame(remaining, onMessage)
      }
      completed = true
    } finally {
      if (!completed) {
        try {
          await reader.cancel?.()
        } catch {
          // поток уже мог быть закрыт
        }
      }
      try {
        reader.releaseLock?.()
      } catch {
        // блокировка уже снята
      }
    }
  } catch (error) {
    if (signal?.aborted && error?.name === 'AbortError') throw error
    throw notifyError(error)
  }
}
