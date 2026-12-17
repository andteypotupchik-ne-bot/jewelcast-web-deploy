export async function streamSSE(url, { headers = {}, signal, onMessage } = {}) {
  const response = await fetch(url, { credentials: 'include', headers, signal })
  if (!response.ok || !response.body) {
    const error = new Error(`SSE ${response.status}`)
    error.status = response.status
    throw error
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  while (true) {
    const { value, done } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n')
    let idx = buffer.indexOf('\n\n')
    while (idx !== -1) {
      const raw = buffer.slice(0, idx)
      buffer = buffer.slice(idx + 2)
      const data = raw
        .split('\n')
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).trim())
        .join('\n')
      if (data) {
        try {
          onMessage?.(JSON.parse(data))
        } catch {
          // игнорируем некорректный кадр
        }
      }
      idx = buffer.indexOf('\n\n')
    }
  }
}
