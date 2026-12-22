import test from 'node:test'
import assert from 'node:assert/strict'
import { createPreviewMaskStream } from '../server/viewer.mjs'
import { decodePreviewBuffer } from '../src/previewCodec.js'

const TOKEN = 'ab12cd34' + '0'.repeat(40)

function tinyStl() {
  const buffer = Buffer.alloc(84 + 50)
  buffer.writeUInt32LE(1, 80)
  for (let index = 0; index < 50; index += 1) buffer[84 + index] = index % 251
  return buffer
}

function maskBuffer(buffer, token) {
  return new Promise((resolve, reject) => {
    const mask = createPreviewMaskStream(token)
    const chunks = []
    mask.on('data', (chunk) => chunks.push(chunk))
    mask.on('end', () => resolve(Buffer.concat(chunks)))
    mask.on('error', reject)
    mask.end(buffer)
  })
}

test('preview codec masks geometry and restores exact bytes for the viewer', async () => {
  const original = tinyStl()
  const masked = await maskBuffer(original, TOKEN)
  assert.equal(masked.length, original.length)
  assert.notDeepEqual(masked, original)
  const decoded = Buffer.from(decodePreviewBuffer(new Uint8Array(masked), TOKEN, 'jc1'))
  assert.deepEqual(decoded, original)
})

test('decoded preview can carry a protective watermark without changing triangles', async () => {
  const original = tinyStl()
  const masked = await maskBuffer(original, TOKEN)
  const decoded = Buffer.from(decodePreviewBuffer(new Uint8Array(masked), TOKEN, 'jc1', 'visitor:abc123'))
  assert.match(decoded.subarray(0, 80).toString('utf8'), /JewelCast preview \| visitor:abc123 \| protected copy/)
  assert.deepEqual(decoded.subarray(80), original.subarray(80))
})
