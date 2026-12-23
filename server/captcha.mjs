import crypto from 'node:crypto'

// Встроенная капча без внешних сервисов и зависимостей: 5-символьный код
// рисуется как SVG из пиксельных глифов с персональным шумом. Ответ хранится
// только на сервере (в памяти, одноразово) и в JSON не возвращается.

export const CAPTCHA_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
export const CAPTCHA_LENGTH = 5
export const CAPTCHA_PIXEL_SIZE = 4
export const CAPTCHA_TTL_MS = 5 * 60 * 1000

export const CAPTCHA_GLYPHS = {
  A: ['.###.', '#...#', '#...#', '#####', '#...#', '#...#', '#...#'],
  B: ['####.', '#...#', '#...#', '####.', '#...#', '#...#', '####.'],
  C: ['.###.', '#...#', '#....', '#....', '#....', '#...#', '.###.'],
  D: ['####.', '#...#', '#...#', '#...#', '#...#', '#...#', '####.'],
  E: ['#####', '#....', '#....', '####.', '#....', '#....', '#####'],
  F: ['#####', '#....', '#....', '####.', '#....', '#....', '#....'],
  G: ['.###.', '#...#', '#....', '#.###', '#...#', '#...#', '.####'],
  H: ['#...#', '#...#', '#...#', '#####', '#...#', '#...#', '#...#'],
  J: ['..###', '...#.', '...#.', '...#.', '...#.', '#..#.', '.##..'],
  K: ['#...#', '#..#.', '#.#..', '##...', '#.#..', '#..#.', '#...#'],
  L: ['#....', '#....', '#....', '#....', '#....', '#....', '#####'],
  M: ['#...#', '##.##', '#.#.#', '#.#.#', '#...#', '#...#', '#...#'],
  N: ['#...#', '##..#', '#.#.#', '#..##', '#...#', '#...#', '#...#'],
  P: ['####.', '#...#', '#...#', '####.', '#....', '#....', '#....'],
  Q: ['.###.', '#...#', '#...#', '#...#', '#.#.#', '#..#.', '.##.#'],
  R: ['####.', '#...#', '#...#', '####.', '#.#..', '#..#.', '#...#'],
  S: ['.####', '#....', '#....', '.###.', '....#', '....#', '####.'],
  T: ['#####', '..#..', '..#..', '..#..', '..#..', '..#..', '..#..'],
  U: ['#...#', '#...#', '#...#', '#...#', '#...#', '#...#', '.###.'],
  V: ['#...#', '#...#', '#...#', '#...#', '#...#', '.#.#.', '..#..'],
  W: ['#...#', '#...#', '#...#', '#.#.#', '#.#.#', '##.##', '#...#'],
  X: ['#...#', '#...#', '.#.#.', '..#..', '.#.#.', '#...#', '#...#'],
  Y: ['#...#', '#...#', '.#.#.', '..#..', '..#..', '..#..', '..#..'],
  Z: ['#####', '....#', '...#.', '..#..', '.#...', '#....', '#####'],
  2: ['.###.', '#...#', '....#', '...#.', '..#..', '.#...', '#####'],
  3: ['####.', '....#', '....#', '.###.', '....#', '....#', '####.'],
  4: ['...#.', '..##.', '.#.#.', '#..#.', '#####', '...#.', '...#.'],
  5: ['#####', '#....', '####.', '....#', '....#', '#...#', '.###.'],
  6: ['.###.', '#....', '#....', '####.', '#...#', '#...#', '.###.'],
  7: ['#####', '....#', '...#.', '..#..', '.#...', '.#...', '.#...'],
  8: ['.###.', '#...#', '#...#', '.###.', '#...#', '#...#', '.###.'],
  9: ['.###.', '#...#', '#...#', '.####', '....#', '....#', '.###.'],
}

const GLYPH_COLORS = ['#F5F7FA', '#D9DDE4', '#CBD1DA', '#E2E4E9', '#B8C0CC']

function randomInt(min, max) {
  return crypto.randomInt(0, max - min + 1) + min
}

function pick(list) {
  return list[randomInt(0, list.length - 1)]
}

function glyphRectPath(char) {
  const rows = CAPTCHA_GLYPHS[char] || CAPTCHA_GLYPHS.A
  const pixel = CAPTCHA_PIXEL_SIZE
  const rects = []
  for (let row = 0; row < rows.length; row += 1) {
    const line = rows[row]
    for (let col = 0; col < line.length; col += 1) {
      if (line[col] !== '#') continue
      rects.push(`<rect x="${col * pixel}" y="${row * pixel}" width="${pixel + 0.35}" height="${pixel + 0.35}" rx="0.7"/>`)
    }
  }
  return rects.join('')
}

export function renderCaptchaSvg(code) {
  const width = 200
  const height = 64
  const pixel = CAPTCHA_PIXEL_SIZE
  const glyphWidth = 5 * pixel
  const step = 31
  const totalWidth = (code.length - 1) * step + glyphWidth
  const startX = Math.floor((width - totalWidth) / 2)
  const parts = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-hidden="true">`,
    '<defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#141418"/><stop offset="1" stop-color="#1E1E26"/></linearGradient></defs>',
    `<rect width="${width}" height="${height}" rx="12" fill="url(#bg)"/>`,
  ]

  for (let index = 0; index < 5; index += 1) {
    const y1 = randomInt(8, height - 8)
    const y2 = randomInt(8, height - 8)
    const c1 = randomInt(20, width - 60)
    const c2 = randomInt(60, width - 20)
    const stroke = pick(['#8C919B', '#A5ADBA', '#5E6470', '#C9A66B'])
    parts.push(
      `<path d="M${randomInt(0, 20)} ${y1} C${c1} ${randomInt(0, height)} ${c2} ${randomInt(0, height)} ${width - randomInt(0, 20)} ${y2}" fill="none" stroke="${stroke}" stroke-width="${randomInt(1, 2)}" opacity="${(randomInt(16, 38) / 100).toFixed(2)}"/>`,
    )
  }

  for (let index = 0; index < 26; index += 1) {
    parts.push(
      `<circle cx="${randomInt(4, width - 4)}" cy="${randomInt(4, height - 4)}" r="${randomInt(1, 3)}" fill="${pick(['#F5F7FA', '#9AA0AA', '#C9A66B'])}" opacity="${(randomInt(12, 32) / 100).toFixed(2)}"/>`,
    )
  }

  for (let index = 0; index < code.length; index += 1) {
    const char = code[index]
    const angle = randomInt(-17, 17)
    const x = startX + index * step + randomInt(-3, 3)
    const y = randomInt(14, 23)
    const cx = x + glyphWidth / 2
    const cy = y + 7 * pixel / 2
    parts.push(
      `<g transform="rotate(${angle} ${cx} ${cy}) translate(${x} ${y})" fill="${pick(GLYPH_COLORS)}">${glyphRectPath(char)}</g>`,
    )
  }

  const waveY1 = randomInt(18, height - 18)
  const waveY2 = randomInt(18, height - 18)
  parts.push(
    `<path d="M8 ${waveY1} Q${randomInt(50, 90)} ${randomInt(0, height)} ${randomInt(105, 140)} ${randomInt(8, height - 8)} T${width - 8} ${waveY2}" fill="none" stroke="#F5F7FA" stroke-width="1.3" opacity="0.34"/>`,
  )
  parts.push('</svg>')
  return parts.join('')
}

export function createCaptcha({ length = CAPTCHA_LENGTH, ttlMs = CAPTCHA_TTL_MS } = {}) {
  const safeLength = Math.max(4, Math.min(8, Math.floor(Number(length) || CAPTCHA_LENGTH)))
  let answer = ''
  for (let index = 0; index < safeLength; index += 1) {
    answer += CAPTCHA_ALPHABET[randomInt(0, CAPTCHA_ALPHABET.length - 1)]
  }
  const id = crypto.randomBytes(18).toString('base64url')
  const svg = renderCaptchaSvg(answer)
  const image = `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`
  return {
    id,
    answer,
    image,
    expiresAt: Date.now() + ttlMs,
  }
}

export function normalizeCaptchaAnswer(value) {
  return String(value ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 16)
}

export function verifyCaptchaAnswer(expected, rawInput) {
  const answer = normalizeCaptchaAnswer(expected)
  const input = normalizeCaptchaAnswer(rawInput)
  if (!answer || !input || answer.length !== input.length) return false
  const a = Buffer.from(answer, 'utf8')
  const b = Buffer.from(input, 'utf8')
  if (a.length !== b.length) return false
  return crypto.timingSafeEqual(a, b)
}
