export const WEAK_LINK_PASSWORDS = new Set([
  '12345678', '123456789', '1234567890', '87654321', '11111111', '00000000',
  'password', 'password1', 'password123', 'qwerty123', 'qwertyui', 'qwerty12',
  'letmein1', 'iloveyou', 'jewelcast', 'jewelcast1', 'admin123', 'welcome1',
])

export function linkPasswordError(raw) {
  const password = String(raw ?? '').trim()
  if (password.length < 8) return 'Минимум 8 символов'
  if (password.length > 100) return 'Максимум 100 символов'
  if (WEAK_LINK_PASSWORDS.has(password.toLowerCase()) || /^(.)\1+$/.test(password)) {
    return 'Слишком простой пароль — придумайте более надёжный'
  }
  const groups = [/[A-Za-zА-Яа-яЁё]/, /\d/, /[^0-9A-Za-zА-Яа-яЁё]/].filter((pattern) => pattern.test(password)).length
  if (groups < 2 && password.length < 12) {
    return 'Нужно 8+ символов и хотя бы две группы (буквы, цифры, символы) или 12+ символов'
  }
  return ''
}

// Генератор пароля для формы ссылки: 12 букв/цифр и дефисы, без похожих
// символов (0/O, 1/l/I). Сервер дополнительно проверяет пароль по политике.
export function generateLinkPassword() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'
  let out = ''
  for (let index = 0; index < 12; index += 1) {
    let pick = 0
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      const bytes = new Uint8Array(1)
      crypto.getRandomValues(bytes)
      pick = bytes[0] % alphabet.length
    } else {
      pick = Math.floor(Math.random() * alphabet.length)
    }
    if (index === 4 || index === 8) out += '-'
    out += alphabet[pick]
  }
  return out
}
