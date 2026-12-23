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
  const step = 32
  const totalWidth = (code.length - 1) * step + glyphWidth
  const startX = Math.floor((width - totalWidth) / 2)
  const seed = randomInt(1, 9_999_999)
  const warpScale = (randomInt(22, 34) / 10).toFixed(1)
  const parts = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-hidden="true">`,
    `<defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#121216"/><stop offset="1" stop-color="#20202a"/></linearGradient><filter id="warp" x="-12%" y="-12%" width="124%" height="124%" color-interpolation-filters="sRGB"><feTurbulence type="fractalNoise" baseFrequency="0.032 0.048" numOctaves="2" seed="${seed}" result="n"/><feDisplacementMap in="SourceGraphic" in2="n" scale="${warpScale}" xChannelSelector="R" yChannelSelector="G"/></filter></defs>`,
    `<rect width="${width}" height="${height}" rx="12" fill="url(#bg)"/>`,
  ]

  for (let index = 0; index < 7; index += 1) {
    const y1 = randomInt(6, height - 6)
    const y2 = randomInt(6, height - 6)
    const c1 = randomInt(15, width - 50)
    const c2 = randomInt(50, width - 15)
    const stroke = pick(['#6E7480', '#8C919B', '#A5ADBA', '#4F5560', '#C9A66B'])
    parts.push(
      `<path d="M${randomInt(0, 16)} ${y1} C${c1} ${randomInt(0, height)} ${c2} ${randomInt(0, height)} ${width - randomInt(0, 16)} ${y2}" fill="none" stroke="${stroke}" stroke-width="${(randomInt(10, 24) / 10).toFixed(1)}" opacity="${(randomInt(18, 42) / 100).toFixed(2)}"/>`,
    )
  }

  for (let index = 0; index < 34; index += 1) {
    parts.push(
      `<circle cx="${randomInt(4, width - 4)}" cy="${randomInt(4, height - 4)}" r="${(randomInt(8, 26) / 10).toFixed(1)}" fill="${pick(['#F5F7FA', '#9AA0AA', '#C9A66B', '#5E6470'])}" opacity="${(randomInt(12, 36) / 100).toFixed(2)}"/>`,
    )
  }

  // Несколько коротких «ложных» штрихов, похожих на части символов.
  for (let index = 0; index < 5; index += 1) {
    const x = randomInt(8, width - 30)
    const y = randomInt(10, height - 10)
    parts.push(
      `<path d="M${x} ${y} l${randomInt(8, 20)} ${randomInt(-8, 8)}" fill="none" stroke="${pick(['#D9DDE4', '#9AA0AA', '#C9A66B'])}" stroke-width="${randomInt(2, 4)}" opacity="0.3" stroke-linecap="round"/>`,
    )
  }

  const glyphs = []
  for (let index = 0; index < code.length; index += 1) {
    const char = code[index]
    const angle = randomInt(-21, 21)
    const x = startX + index * step + randomInt(-4, 4)
    const y = randomInt(12, 23)
    const cx = x + glyphWidth / 2
    const cy = y + 7 * pixel / 2
    const sx = (randomInt(84, 114) / 100).toFixed(2)
    const sy = (randomInt(88, 118) / 100).toFixed(2)
    const skew = randomInt(-10, 10)
    glyphs.push(
      `<g transform="rotate(${angle} ${cx} ${cy}) translate(${x} ${y}) skewX(${skew}) scale(${sx} ${sy})" fill="${pick(GLYPH_COLORS)}">${glyphRectPath(char)}</g>`,
    )
  }
  parts.push(`<g filter="url(#warp)">${glyphs.join('')}</g>`)

  const waveY1 = randomInt(18, height - 18)
  const waveY2 = randomInt(18, height - 18)
  parts.push(
    `<path d="M6 ${waveY1} Q${randomInt(45, 90)} ${randomInt(0, height)} ${randomInt(105, 140)} ${randomInt(8, height - 8)} T${width - 6} ${waveY2}" fill="none" stroke="#F5F7FA" stroke-width="1.4" opacity="0.38"/>`,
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

// В памяти сервера хранится только солёный хеш ответа, а не открытый код.
export function hashCaptchaAnswer(answer, salt) {
  const normalized = normalizeCaptchaAnswer(answer)
  if (!normalized) return ''
  return crypto.createHash('sha256').update(`${String(salt || '')}:${normalized}`).digest('hex')
}

export function verifyCaptchaHash(expectedHash, salt, rawInput) {
  if (typeof expectedHash !== 'string' || !/^[a-f0-9]{64}$/.test(expectedHash)) return false
  const input = normalizeCaptchaAnswer(rawInput)
  if (!input) return false
  const actual = Buffer.from(hashCaptchaAnswer(input, salt), 'hex')
  const expected = Buffer.from(expectedHash, 'hex')
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual)
}
