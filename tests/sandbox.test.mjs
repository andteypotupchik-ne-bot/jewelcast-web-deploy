import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js'
import { MATERIALS, DEFAULT_MATERIAL_ID } from '../src/materials.js'
import { analyzeGeometry, calculateWeight } from '../src/utils.js'
import { SANDBOX_COPY } from '../src/landingContent.js'
import {
  SANDBOX_BASE_AZIMUTH_DEG,
  SANDBOX_ELEVATION_DEG,
  SANDBOX_FRAME_COUNT,
  SANDBOX_FRAME_HEIGHT,
  SANDBOX_FRAME_STEP_DEG,
  SANDBOX_FRAME_WIDTH,
  SANDBOX_METAL_IDS,
  SANDBOX_POSTER_URL,
  SANDBOX_RING_URL,
  normalizeSandboxFrame,
  sandboxFrameAngleDeg,
  sandboxFrameUrl,
} from '../src/sandboxRing.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const PUBLIC_DIR = path.join(ROOT, 'public')

test('sandbox metal switcher uses valid library materials including default silver', () => {
  assert.equal(SANDBOX_METAL_IDS[0], DEFAULT_MATERIAL_ID)
  assert.ok(SANDBOX_METAL_IDS.length >= 4)
  const ids = new Set(MATERIALS.map((item) => item.id))
  for (const id of SANDBOX_METAL_IDS) {
    assert.ok(ids.has(id), `unknown sandbox material: ${id}`)
  }
  assert.ok(SANDBOX_METAL_IDS.includes('ag925'))
  assert.ok(SANDBOX_METAL_IDS.some((id) => id.startsWith('au')))
  assert.ok(SANDBOX_METAL_IDS.includes('pt950'))
})

test('demo ring STL is small, has expected dimensions and weight estimates', () => {
  const stlPath = path.join(PUBLIC_DIR, SANDBOX_RING_URL.replace(/^\//, ''))
  assert.ok(fs.existsSync(stlPath), 'public/demo-ring.stl must exist')
  const buffer = fs.readFileSync(stlPath)
  assert.ok(buffer.length < 400 * 1024, 'demo ring STL must stay lightweight')
  const arrayBuffer = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength)
  const geometry = new STLLoader().parse(arrayBuffer)
  const info = analyzeGeometry(geometry)
  assert.equal(info.polygons, 5200)
  assert.ok(Math.abs(info.volume - 247.46) < 0.5, `unexpected demo ring volume: ${info.volume}`)
  assert.ok(info.bbox.x > 21 && info.bbox.x < 22)
  assert.ok(info.bbox.y > 24.5 && info.bbox.y < 25)
  assert.ok(info.bbox.z > 5.8 && info.bbox.z < 6)
  const ag925 = MATERIALS.find((item) => item.id === 'ag925')
  const au585 = MATERIALS.find((item) => item.id === 'au585')
  const weightAg = calculateWeight(info.volume, ag925.density)
  const weightAu = calculateWeight(info.volume, au585.density)
  assert.ok(Math.abs(weightAg - 2.57) < 0.01, `ag925 weight: ${weightAg}`)
  assert.ok(Math.abs(weightAu - 3.34) < 0.01, `au585 weight: ${weightAu}`)
  assert.ok(weightAu > weightAg, 'gold 585 must weigh more than silver 925')
})

test('async 2D sandbox frames and poster assets exist as WebP images', () => {
  const posterPath = path.join(PUBLIC_DIR, SANDBOX_POSTER_URL.replace(/^\//, ''))
  assert.ok(fs.existsSync(posterPath), 'poster.webp must exist')
  const poster = fs.readFileSync(posterPath)
  assert.equal(poster.subarray(0, 4).toString('ascii'), 'RIFF')
  assert.equal(poster.subarray(8, 12).toString('ascii'), 'WEBP')
  assert.ok(poster.length > 5000 && poster.length < 120 * 1024)

  let totalBytes = 0
  for (let i = 0; i < SANDBOX_FRAME_COUNT; i++) {
    const url = sandboxFrameUrl(i)
    assert.match(url, /^\/demo-ring\/frame-\d{2}\.webp$/)
    const filePath = path.join(PUBLIC_DIR, url.replace(/^\//, ''))
    assert.ok(fs.existsSync(filePath), `missing frame asset: ${url}`)
    const bytes = fs.readFileSync(filePath)
    assert.equal(bytes.subarray(0, 4).toString('ascii'), 'RIFF')
    assert.equal(bytes.subarray(8, 12).toString('ascii'), 'WEBP')
    assert.ok(bytes.length > 3000 && bytes.length < 120 * 1024, `unexpected frame size: ${url}`)
    totalBytes += bytes.length
  }
  assert.ok(totalBytes < 700 * 1024, `frames should stay lightweight, got ${totalBytes}`)
  assert.equal(SANDBOX_FRAME_WIDTH, 960)
  assert.equal(SANDBOX_FRAME_HEIGHT, 720)
})

test('sandbox frame index and angle helpers wrap around correctly', () => {
  assert.equal(SANDBOX_FRAME_COUNT, 12)
  assert.equal(SANDBOX_BASE_AZIMUTH_DEG, 22)
  assert.equal(SANDBOX_ELEVATION_DEG, 12)
  assert.equal(SANDBOX_FRAME_STEP_DEG, 30)
  assert.equal(normalizeSandboxFrame(0), 0)
  assert.equal(normalizeSandboxFrame(11), 11)
  assert.equal(normalizeSandboxFrame(12), 0)
  assert.equal(normalizeSandboxFrame(13), 1)
  assert.equal(normalizeSandboxFrame(-1), 11)
  assert.equal(normalizeSandboxFrame(-13), 11)
  assert.equal(normalizeSandboxFrame('52'), 4)
  assert.equal(normalizeSandboxFrame(undefined), 0)
  assert.equal(sandboxFrameUrl(0), '/demo-ring/frame-00.webp')
  assert.equal(sandboxFrameUrl(11), '/demo-ring/frame-11.webp')
  assert.equal(sandboxFrameUrl(12), '/demo-ring/frame-00.webp')
  assert.equal(sandboxFrameUrl(-1), '/demo-ring/frame-11.webp')
  assert.equal(sandboxFrameAngleDeg(0), 22)
  assert.equal(sandboxFrameAngleDeg(11), 352)
  assert.equal(sandboxFrameAngleDeg(12), 22)
})

test('sandbox copy covers protection toggle and both demo links', () => {
  assert.equal(SANDBOX_COPY.protectionLabel, 'Защищённый 2D-режим')
  assert.equal(SANDBOX_COPY.protection3d, '3D-модель')
  assert.equal(SANDBOX_COPY.protection2d, '2D-кадры')
  assert.equal(SANDBOX_COPY.editLabel, 'Правка точкой')
  assert.match(SANDBOX_COPY.text, /2D/)
  assert.match(SANDBOX_COPY.mode2dHint, /3D-геометрия/)
  assert.ok(Array.isArray(SANDBOX_COPY.features) && SANDBOX_COPY.features.length >= 3)
})
