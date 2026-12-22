// Клиентское декодирование защищённого потока предпросмотра.
// Сервер отдаёт геометрию только по viewer-токену и в замаскированном виде,
// чтобы прямой запрос к файлу не возвращал готовый STL.
export function decodePreviewBuffer(buffer, viewerToken, encoding = '') {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer)
  if (encoding !== 'jc1') return bytes
  let state = (Number.parseInt(String(viewerToken || '').slice(0, 8), 16) >>> 0) || 0x9e3779b9
  for (let index = 0; index < bytes.length; index += 1) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    bytes[index] ^= state >>> 24
  }
  return bytes
}
