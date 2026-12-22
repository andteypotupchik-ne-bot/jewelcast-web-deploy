import test from 'node:test'
import assert from 'node:assert/strict'
import {
  sanitizeVisitorId,
  sanitizeImageDataUrl,
  sanitizeHttpUrl,
  safeThumbnail,
  sanitizeStonesTable,
  decodeBase64Strict,
  looksLikeStl,
  looksLikeStlPrefix,
} from '../server/validation.mjs'

test('visitor id rejects prototype-pollution keys and invalid formats', () => {
  assert.equal(sanitizeVisitorId('__proto__'), null)
  assert.equal(sanitizeVisitorId('constructor'), null)
  assert.equal(sanitizeVisitorId('prototype'), null)
  assert.equal(sanitizeVisitorId('short'), null)
  assert.equal(sanitizeVisitorId('bad id with spaces'), null)
  assert.equal(sanitizeVisitorId('550e8400-e29b-41d4-a716-446655440000'), '550e8400-e29b-41d4-a716-446655440000')
  assert.equal(sanitizeVisitorId('guest-abc_12345'), 'guest-abc_12345')
})

test('client visitor id recovers from corrupt or unavailable localStorage', async () => {
  const previous = globalThis.localStorage
  try {
    const store = new Map([['jewelcast_visitor_id', 'bad id with spaces']])
    globalThis.localStorage = {
      getItem: (key) => (store.has(key) ? store.get(key) : null),
      setItem: (key, value) => { store.set(key, String(value)) },
    }
    const { getVisitorId } = await import('../src/api.js')
    const first = getVisitorId()
    assert.match(first, /^[A-Za-z0-9][A-Za-z0-9_-]{7,99}$/)
    assert.equal(store.get('jewelcast_visitor_id'), first)
    assert.equal(getVisitorId(), first)

    globalThis.localStorage = {
      getItem: () => { throw new Error('storage disabled') },
      setItem: () => { throw new Error('storage disabled') },
    }
    const fallback = getVisitorId()
    assert.match(fallback, /^[A-Za-z0-9][A-Za-z0-9_-]{7,99}$/)
    assert.equal(getVisitorId(), fallback)
  } finally {
    if (previous === undefined) delete globalThis.localStorage
    else globalThis.localStorage = previous
  }
})

test('image data URL allows only raster base64 formats', () => {
  assert.ok(sanitizeImageDataUrl('data:image/png;base64,iVBORw0KGgo='))
  assert.ok(sanitizeImageDataUrl('data:image/jpeg;base64,/9j/4AAQ'))
  const webp = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP')]).toString('base64')
  assert.ok(sanitizeImageDataUrl(`data:image/webp;base64,${webp}`))
  assert.equal(sanitizeImageDataUrl('data:image/svg+xml;base64,PHN2Zz4='), null)
  assert.equal(sanitizeImageDataUrl('data:text/html;base64,PHNjcmlwdD4='), null)
  assert.equal(sanitizeImageDataUrl('javascript:alert(1)'), null)
  assert.equal(sanitizeImageDataUrl('data:image/png;base64,' + 'A'.repeat(50), 20), null)
})

test('image data URL checks real raster magic bytes', () => {
  assert.equal(sanitizeImageDataUrl('data:image/png;base64,AAAA'), null)
  assert.equal(sanitizeImageDataUrl('data:image/jpeg;base64,AAAA'), null)
  assert.equal(sanitizeImageDataUrl('data:image/webp;base64,AAAA'), null)
  assert.equal(sanitizeImageDataUrl('data:image/jpeg;base64,iVBORw0KGgo='), null)
})

test('http URL sanitizer blocks script and control characters', () => {
  assert.equal(sanitizeHttpUrl('https://kwork.ru/user/test'), 'https://kwork.ru/user/test')
  assert.equal(sanitizeHttpUrl('http://example.com/a?b=1'), 'http://example.com/a?b=1')
  assert.equal(sanitizeHttpUrl('javascript:alert(1)'), null)
  assert.equal(sanitizeHttpUrl('data:text/html,<script>'), null)
  assert.equal(sanitizeHttpUrl('https://example.com/\nnext'), null)
  assert.equal(sanitizeHttpUrl('https://example.com/ path'), null)
  assert.equal(sanitizeHttpUrl(''), null)
  assert.equal(sanitizeHttpUrl(null), null)
})

test('thumbnail guard allows only local paths and raster data URLs', () => {
  assert.equal(safeThumbnail('/demo-thumb.png'), '/demo-thumb.png')
  assert.equal(safeThumbnail('/../secret.png'), null)
  assert.equal(safeThumbnail('//evil.example/x.png'), null)
  assert.equal(safeThumbnail('javascript:alert(1)'), null)
  assert.equal(safeThumbnail('data:image/svg+xml;base64,PHN2Zz4='), null)
  assert.ok(safeThumbnail('data:image/png;base64,iVBORw0KGgo='))
})

test('stones table sanitizer trims cells, strips control chars and caps rows', () => {
  assert.deepEqual(sanitizeStonesTable(null), [])
  assert.deepEqual(sanitizeStonesTable('bad'), [])
  assert.deepEqual(sanitizeStonesTable([
    { size: '  1.2\tмм  ', count: ' 4 ' },
    { size: '', count: '' },
    { size: 'x\u0000y', count: 2 },
    { size: 'z'.repeat(80), count: '1'.repeat(40) },
  ]), [
    { size: '1.2 мм', count: '4' },
    { size: 'xy', count: '2' },
    { size: 'z'.repeat(40), count: '1'.repeat(20) },
  ])
  const many = Array.from({ length: 40 }, (_, i) => ({ size: `${i}`, count: '1' }))
  assert.equal(sanitizeStonesTable(many).length, 30)
})

test('strict base64 decoder enforces format and size', () => {
  assert.equal(decodeBase64Strict('not base64!!', 100).error, 'bad_file')
  assert.equal(decodeBase64Strict(undefined, 100).error, 'bad_file')
  assert.equal(decodeBase64Strict(Buffer.alloc(20).toString('base64'), 10).error, 'too_large')
  const decoded = decodeBase64Strict(Buffer.from('hello').toString('base64'), 10)
  assert.equal(decoded.buffer.toString(), 'hello')
})

import { canDeliverEmail } from '../server/email.mjs'
import {
  generateTotp,
  verifyTotp,
  buildOtpAuthUrl,
  generateRecoveryCodes,
  hashRecoveryCodes,
  findRecoveryCodeHash,
  verifyUserTwoFactor,
} from '../server/twofactor.mjs'

test('email dev logging requires explicit EMAIL_DEV_MODE and is disabled in production', () => {
  const previous = {
    NODE_ENV: process.env.NODE_ENV,
    EMAIL_DEV_MODE: process.env.EMAIL_DEV_MODE,
    EMAIL_ENABLED: process.env.EMAIL_ENABLED,
    RESEND_API_KEY: process.env.RESEND_API_KEY,
    EMAIL_FROM: process.env.EMAIL_FROM,
  }
  try {
    process.env.NODE_ENV = 'production'
    process.env.EMAIL_DEV_MODE = '1'
    delete process.env.EMAIL_ENABLED
    delete process.env.RESEND_API_KEY
    delete process.env.EMAIL_FROM
    assert.equal(canDeliverEmail(), false)
    process.env.NODE_ENV = 'test'
    delete process.env.EMAIL_DEV_MODE
    assert.equal(canDeliverEmail(), false)
    process.env.EMAIL_DEV_MODE = '1'
    assert.equal(canDeliverEmail(), true)
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
})

test('TOTP follows RFC 6238 test vectors; recovery codes are one-way and normalized', () => {
  const rfcSecret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'
  const vectors = [
    [59, '287082'],
    [1111111109, '081804'],
    [1234567890, '005924'],
    [2000000000, '279037'],
    [20000000000, '353130'],
  ]
  for (const [seconds, expected] of vectors) {
    assert.equal(generateTotp(rfcSecret, { timestamp: seconds * 1000 }), expected)
    assert.equal(verifyTotp(rfcSecret, expected, { timestamp: seconds * 1000 }), true)
  }
  assert.equal(verifyTotp(rfcSecret, '287082', { timestamp: 59 * 1000 + 30 * 1000 }), true)
  assert.equal(verifyTotp(rfcSecret, '287082', { timestamp: 59 * 1000 + 90 * 1000 }), false)
  assert.equal(verifyTotp(rfcSecret, '000000', { timestamp: 59 * 1000 }), false)
  assert.equal(verifyTotp(rfcSecret, 'abc', { timestamp: 59 * 1000 }), false)
  assert.match(buildOtpAuthUrl({ secret: rfcSecret, email: 'designer@example.test' }), /^otpauth:\/\/totp\/JewelCast%3Adesigner%40example\.test\?secret=/)

  const codes = generateRecoveryCodes(10)
  assert.equal(codes.length, 10)
  assert.equal(new Set(codes).size, 10)
  const user = { twoFactorRecoveryHashes: hashRecoveryCodes(codes) }
  assert.ok(findRecoveryCodeHash(user, codes[0].toLowerCase()))
  assert.equal(findRecoveryCodeHash(user, 'AAAA-BBBB'), null)
  assert.equal(findRecoveryCodeHash({ twoFactorRecoveryHashes: [] }, codes[0]), null)
  assert.equal(verifyUserTwoFactor({ twoFactorSecret: rfcSecret }, generateTotp(rfcSecret)).kind, 'totp')
  assert.equal(verifyUserTwoFactor(user, codes[1]).kind, 'recovery')
  assert.equal(verifyUserTwoFactor(user, 'nope').ok, false)
})

test('STL detection accepts binary and ASCII, rejects arbitrary payload', () => {
  const binary = Buffer.alloc(84 + 50)
  binary.writeUInt32LE(1, 80)
  assert.equal(looksLikeStl(binary), true)
  const ascii = Buffer.from([
    'solid cube',
    'facet normal 0 0 1',
    'outer loop',
    'vertex 0 0 0',
    'vertex 1 0 0',
    'vertex 0 1 0',
    'endloop',
    'endfacet',
    'endsolid cube',
    '',
  ].join('\n'))
  assert.equal(looksLikeStl(ascii), true)
  assert.equal(looksLikeStl(Buffer.from('<html><script>alert(1)</script></html>')), false)
  assert.equal(looksLikeStl(Buffer.alloc(0)), false)
  assert.equal(looksLikeStlPrefix(ascii.subarray(0, 100), ascii.length), true)
  assert.equal(looksLikeStlPrefix(binary.subarray(0, 100), binary.length), true)
  assert.equal(looksLikeStlPrefix(binary.subarray(0, 100), 100), false)
  assert.equal(looksLikeStlPrefix(Buffer.from('hello'), 100), false)
  assert.equal(looksLikeStlPrefix(binary.subarray(0, 100), Number.NaN), false)
  assert.equal(looksLikeStlPrefix(Buffer.alloc(0), 100), false)
  // Неканонический бинарный STL с хвостом и битый ASCII отклоняются
  const binaryWithTail = Buffer.concat([binary, Buffer.from([1])])
  assert.equal(looksLikeStl(binaryWithTail), false)
  assert.equal(looksLikeStlPrefix(binary, binary.length + 1), false)
  const asciiBroken = Buffer.from('solid x\nfacet normal 0 0 1\n' + 'A'.repeat(5000))
  assert.equal(looksLikeStl(asciiBroken), false)
  const asciiNoEnd = Buffer.from('solid cube\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendfacet\n')
  assert.equal(looksLikeStl(asciiNoEnd), false)
})
