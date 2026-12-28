import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address()
      srv.close(() => resolve(port))
    })
    srv.on('error', reject)
  })
}

function makeBinaryStl(scale = 1) {
  const buf = Buffer.alloc(84 + 50)
  buf.write('JewelCast test STL', 0, 'ascii')
  buf.writeUInt32LE(1, 80)
  buf.writeFloatLE(0, 84)
  buf.writeFloatLE(0, 88)
  buf.writeFloatLE(1, 92)
  buf.writeFloatLE(0, 96)
  buf.writeFloatLE(0, 100)
  buf.writeFloatLE(0, 104)
  buf.writeFloatLE(10 * scale, 108)
  buf.writeFloatLE(0, 112)
  buf.writeFloatLE(0, 116)
  buf.writeFloatLE(0, 120)
  buf.writeFloatLE(10 * scale, 124)
  buf.writeFloatLE(0, 128)
  return buf
}

test('Stage 3: model versions lifecycle (create, owner ?version=, public ?version=, delete)', async () => {
  const port = await freePort()
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jc-versions-test-'))
  const child = spawn(process.execPath, ['server/index.mjs'], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      DATA_DIR: tmpDir,
      NODE_ENV: 'test',
      EMAIL_ENABLED: 'false',
      EMAIL_DEV_MODE: 'true',
      RATE_LIMIT_DISABLED: 'true',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })

  const base = `http://127.0.0.1:${port}`
  try {
    for (let i = 0; i < 60; i += 1) {
      try {
        const res = await fetch(`${base}/api/health`)
        if (res.ok) break
      } catch {}
      await new Promise((r) => setTimeout(r, 150))
    }

    // Login as seeded demo designer
    const loginRes = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'demo@jewelcast.local', password: 'jewelcast' }),
    })
    assert.equal(loginRes.status, 200)
    const authCookie = (loginRes.headers.getSetCookie?.() || []).map((c) => c.split(';')[0]).join('; ')
    assert.ok(authCookie.length > 0)

    // Create initial model (v1)
    const stlV1 = makeBinaryStl(1)
    const createRes = await fetch(`${base}/api/models`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: authCookie },
      body: JSON.stringify({
        name: 'Кольцо с версиями',
        fileName: 'ring_v1.stl',
        dataBase64: stlV1.toString('base64'),
        stats: { volume: 120, polygons: 1, bbox: { x: 10, y: 10, z: 2 } },
        meshCheck: { isWatertight: true, openEdges: 0, minWallThickness: 0.72 },
      }),
    })
    assert.ok(createRes.ok)
    const { model: m1 } = await createRes.json()
    assert.ok(m1.id)
    const v1Id = m1.currentVersionId

    // Upload v2 version
    const stlV2 = makeBinaryStl(2)
    const v2Res = await fetch(`${base}/api/models/${encodeURIComponent(m1.id)}/versions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: authCookie },
      body: JSON.stringify({
        fileName: 'ring_v2.stl',
        dataBase64: stlV2.toString('base64'),
        label: 'v2 — утолщена шинка',
        note: 'Шинка увеличена с 0.72 до 1.15 мм',
        stats: { volume: 155, polygons: 1, bbox: { x: 20, y: 20, z: 2 } },
        meshCheck: { isWatertight: true, openEdges: 0, minWallThickness: 1.15 },
      }),
    })
    assert.ok(v2Res.ok)
    const { model: m2 } = await v2Res.json()
    assert.equal(m2.versions.length, 2)
    assert.equal(m2.versionLabel, 'v2 — утолщена шинка')
    assert.equal(m2.versionNote, 'Шинка увеличена с 0.72 до 1.15 мм')

    // Owner fetches historical v1 STL via ?version=
    const ownV1 = await fetch(`${base}/api/models/${encodeURIComponent(m1.id)}/model?version=${encodeURIComponent(v1Id)}`, {
      headers: { cookie: authCookie },
    })
    assert.equal(ownV1.status, 200)
    const ownV1Buf = Buffer.from(await ownV1.arrayBuffer())
    assert.deepEqual(ownV1Buf, stlV1)

    // Share publicly and verify public ?version= meta + model
    const shareRes = await fetch(`${base}/api/models/${encodeURIComponent(m1.id)}/share`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: authCookie },
      body: JSON.stringify({}),
    })
    assert.equal(shareRes.status, 200)
    const shareData = await shareRes.json(); const shareToken = shareData.token || shareData.link?.token
    assert.ok(shareToken)

    const pubHeaders = { 'sec-fetch-site': 'same-origin', 'x-visitor-id': 'visitor-ver-test-01' }
    const pubMetaRes = await fetch(`${base}/api/public/${encodeURIComponent(shareToken)}?version=${encodeURIComponent(v1Id)}`, {
      headers: pubHeaders,
    })
    assert.equal(pubMetaRes.status, 200)
    const pubMeta = await pubMetaRes.json()
    assert.equal(pubMeta.model.selectedVersionId, v1Id)
    assert.equal(pubMeta.model.versions.length, 2)
    assert.equal(pubMeta.model.stats.volume, 120)

    const pubCookie = (pubMetaRes.headers.getSetCookie?.() || []).map((c) => c.split(';')[0]).join('; ')
    const pubModelRes = await fetch(`${base}/api/public/${encodeURIComponent(shareToken)}/model?version=${encodeURIComponent(v1Id)}`, {
      headers: { ...pubHeaders, cookie: pubCookie, 'x-jewelcast-view': pubMeta.viewerToken },
    })
    assert.equal(pubModelRes.status, 200)

    // Delete historical version v1
    const delRes = await fetch(`${base}/api/models/${encodeURIComponent(m1.id)}/versions/${encodeURIComponent(v1Id)}`, {
      method: 'DELETE',
      headers: { cookie: authCookie },
    })
    assert.equal(delRes.status, 200)
    const { model: m3 } = await delRes.json()
    assert.equal(m3.versions.length, 1)
  } finally {
    child.kill()
    await new Promise((r) => setTimeout(r, 250))
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

