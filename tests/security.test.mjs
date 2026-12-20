import test from 'node:test'
import assert from 'node:assert/strict'
import {
  sanitizeVisitorId,
  sanitizeImageDataUrl,
  decodeBase64Strict,
  looksLikeStl,
  looksLikeStlPrefix,
} from '../server/validation.js'

test('visitor id rejects prototype-pollution keys and invalid formats', () => {
  assert.equal(sanitizeVisitorId('__proto__'), null)
  assert.equal(sanitizeVisitorId('constructor'), null)
  assert.equal(sanitizeVisitorId('prototype'), null)
  assert.equal(sanitizeVisitorId('short'), null)
  assert.equal(sanitizeVisitorId('bad id with spaces'), null)
  assert.equal(sanitizeVisitorId('550e8400-e29b-41d4-a716-446655440000'), '550e8400-e29b-41d4-a716-446655440000')
  assert.equal(sanitizeVisitorId('guest-abc_12345'), 'guest-abc_12345')
})

test('image data URL allows only raster base64 formats', () => {
  assert.ok(sanitizeImageDataUrl('data:image/png;base64,iVBORw0KGgo='))
  assert.ok(sanitizeImageDataUrl('data:image/jpeg;base64,/9j/4AAQ'))
  assert.equal(sanitizeImageDataUrl('data:image/svg+xml;base64,PHN2Zz4='), null)
  assert.equal(sanitizeImageDataUrl('data:text/html;base64,PHNjcmlwdD4='), null)
  assert.equal(sanitizeImageDataUrl('javascript:alert(1)'), null)
  assert.equal(sanitizeImageDataUrl('data:image/png;base64,' + 'A'.repeat(50), 20), null)
})

test('strict base64 decoder enforces format and size', () => {
  assert.equal(decodeBase64Strict('not base64!!', 100).error, 'bad_file')
  assert.equal(decodeBase64Strict(undefined, 100).error, 'bad_file')
  assert.equal(decodeBase64Strict(Buffer.alloc(20).toString('base64'), 10).error, 'too_large')
  const decoded = decodeBase64Strict(Buffer.from('hello').toString('base64'), 10)
  assert.equal(decoded.buffer.toString(), 'hello')
})

test('STL detection accepts binary and ASCII, rejects arbitrary payload', () => {
  const binary = Buffer.alloc(84 + 50)
  binary.writeUInt32LE(1, 80)
  assert.equal(looksLikeStl(binary), true)
  const ascii = Buffer.from('solid cube\nfacet normal 0 0 1\nouter loop\nendsolid cube\n')
  assert.equal(looksLikeStl(ascii), true)
  assert.equal(looksLikeStl(Buffer.from('<html><script>alert(1)</script></html>')), false)
  assert.equal(looksLikeStl(Buffer.alloc(0)), false)
  assert.equal(looksLikeStlPrefix(ascii.subarray(0, 30), ascii.length), true)
  assert.equal(looksLikeStlPrefix(binary.subarray(0, 100), binary.length), true)
  assert.equal(looksLikeStlPrefix(binary.subarray(0, 100), 100), false)
  assert.equal(looksLikeStlPrefix(Buffer.from('hello'), 100), false)
  assert.equal(looksLikeStlPrefix(binary.subarray(0, 100), Number.NaN), false)
  assert.equal(looksLikeStlPrefix(Buffer.alloc(0), 100), false)
})
