// Клиентское декодирование защищённого потока предпросмотра.
// Сервер отдаёт геометрию только по viewer-токену и в замаскированном виде,
// чтобы прямой запрос к файлу не возвращал готовый STL.
function stampPreviewWatermark(bytes, mark) {
  if (!mark || bytes.length < 84) return
  const triangles = (bytes[80] | (bytes[81] << 8) | (bytes[82] << 16) | (bytes[83] << 24)) >>> 0
  if (bytes.length < 84 + triangles * 50) return
  const stats = bytes.subarray(0, 512)
  let ascii = ''
  for (let i = 0; i < Math.min(stats.length, 160); i += 1) {
    const code = stats[i]
    if (code === 0) break
    ascii += String.fromCharCode(code)
  }
  if (/^\s*solid\b/i.test(ascii) && /facet\s+normal/i.test(ascii)) return
  const current = new TextDecoder('latin1').decode(stats).trimStart()
  if (current.startsWith('JewelCast')) return
  const label = new TextEncoder().encode(`JewelCast preview | ${mark} | protected copy`)
  bytes.fill(0x20, 0, 80)
  bytes.set(label.subarray(0, 80), 0)
}

export function decodePreviewBuffer(buffer, viewerToken, encoding = '', watermark = '') {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer)
  if (encoding === 'jc1') {
    let state = (Number.parseInt(String(viewerToken || '').slice(0, 8), 16) >>> 0) || 0x9e3779b9
    for (let index = 0; index < bytes.length; index += 1) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0
      bytes[index] ^= state >>> 24
    }
    if (watermark) stampPreviewWatermark(bytes, watermark)
  }
  return bytes
}
