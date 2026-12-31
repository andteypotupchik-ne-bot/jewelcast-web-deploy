import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import { fileURLToPath } from 'node:url'
import {
  MAX_MODEL_HISTORY,
  appendModelHistory,
  materializeModelHistory,
  modelHistoryFor,
} from '../server/history.mjs'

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

async function startServer(dataDir) {
  const port = await freePort()
  const child = spawn(process.execPath, ['server/index.mjs'], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      JEWELCAST_DATA_DIR: dataDir,
      DATA_DIR: dataDir,
      NODE_ENV: 'test',
      EMAIL_ENABLED: 'false',
      EMAIL_DEV_MODE: 'true',
      RATE_LIMIT_DISABLED: 'true',
      CAPTCHA_REQUIRED: '',
      TURNSTILE_SITE_KEY: '',
      TURNSTILE_SECRET_KEY: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const base = `http://127.0.0.1:${port}`
  let output = ''
  child.stdout.on('data', (chunk) => { output += chunk.toString() })
  child.stderr.on('data', (chunk) => { output += chunk.toString() })
  for (let i = 0; i < 80; i += 1) {
    try {
      const res = await fetch(`${base}/api/health`)
      if (res.ok) return { child, base, logs: () => output }
    } catch {}
    await new Promise((r) => setTimeout(r, 150))
  }
  child.kill()
  throw new Error(`Сервер не запустился:\n${output}`)
}

async function stopServer(server) {
  if (!server?.child) return
  server.child.kill()
  await new Promise((r) => setTimeout(r, 300))
}

async function login(base, email = 'demo@jewelcast.local', password = 'jewelcast') {
  const res = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password }),
  })
  assert.equal(res.status, 200)
  return (res.headers.getSetCookie?.() || []).map((c) => c.split(';')[0]).join('; ')
}

async function getOwnerModel(base, cookie, modelId) {
  const res = await fetch(`${base}/api/models/${encodeURIComponent(modelId)}`, {
    headers: { cookie },
  })
  const text = await res.text()
  assert.equal(res.status, 200, `GET model ${res.status}: ${text}`)
  return JSON.parse(text).model
}

function assertChronologicalDesc(history) {
  assert.ok(Array.isArray(history))
  for (let i = 1; i < history.length; i += 1) {
    assert.ok(
      Date.parse(history[i - 1].at) >= Date.parse(history[i].at),
      `Журнал должен идти от новых к старым: ${history[i - 1].at} < ${history[i].at}`,
    )
  }
  for (const entry of history) {
    assert.equal(Object.prototype.hasOwnProperty.call(entry, 'legacyRef'), false)
    assert.ok(entry.id && entry.at && entry.type && entry.summary)
    assert.ok(['designer', 'client', 'system'].includes(entry.actorType))
    assert.ok(typeof entry.actorName === 'string' && entry.actorName.length > 0)
  }
}

test('history module: legacy synthesis, dedupe, sanitizing and limit', () => {
  const model = {
    id: 'legacy-1',
    ownerName: 'Анна',
    createdAt: '2026-01-01T10:00:00.000Z',
    updatedAt: '2026-01-03T12:00:00.000Z',
    currentVersionId: 'v3',
    versionLabel: 'Версия 3',
    versionNote: 'Финальная',
    versionCreatedAt: '2026-01-03T11:00:00.000Z',
    stats: { volume: 300, bbox: { x: 20, y: 10, z: 5 } },
    meshCheck: { minWallThickness: 1.2 },
    versions: [
      {
        id: 'v1',
        label: 'Версия 1',
        note: 'Первая',
        createdAt: '2026-01-01T10:00:00.000Z',
        stats: { volume: 100, bbox: { x: 10, y: 10, z: 5 } },
        meshCheck: { minWallThickness: 0.6 },
      },
      {
        id: 'v2',
        label: 'Версия 2',
        note: 'Утолщение',
        createdAt: '2026-01-02T10:00:00.000Z',
        stats: { volume: 200, bbox: { x: 15, y: 10, z: 5 } },
        meshCheck: { minWallThickness: 0.9 },
      },
    ],
    comments: [
      {
        id: 'c1',
        authorType: 'client',
        authorName: 'Гость 1',
        partId: 'assembly',
        text: 'Добавьте камень',
        createdAt: '2026-01-02T12:00:00.000Z',
        reply: 'Добавлено в v3',
        repliedAt: '2026-01-03T10:00:00.000Z',
        resolved: true,
        resolvedAt: '2026-01-03T10:30:00.000Z',
        hidden: true,
        hiddenAt: '2026-01-03T11:30:00.000Z',
      },
    ],
  }

  const derived = modelHistoryFor(model)
  assertChronologicalDesc(derived)
  const types = derived.map((item) => item.type)
  assert.ok(types.includes('model-create'))
  assert.equal(types.filter((type) => type === 'version-upload').length, 2)
  assert.ok(types.includes('comment-add'))
  assert.ok(types.includes('comment-reply'))
  assert.ok(types.includes('comment-resolve'))
  assert.ok(types.includes('comment-hide'))
  const clientComment = derived.find((item) => item.type === 'comment-add')
  assert.equal(clientComment.actorType, 'client')
  assert.equal(clientComment.actorName, 'Гость 1')
  const v3 = derived.find((item) => item.type === 'version-upload' && item.versionId === 'v3')
  assert.equal(v3.detail, 'Финальная')
  assert.equal(v3.meta.after.volume, 300)

  // Явные записи не дублируют восстановленные legacy-события.
  const migrated = { ...model, history: [] }
  appendModelHistory(migrated, {
    id: 'explicit-create',
    at: '2026-01-01T10:00:00.000Z',
    type: 'model-create',
    actorType: 'designer',
    actorName: 'Анна',
    summary: 'Модель загружена',
    versionId: 'v1',
    versionLabel: 'Версия 1',
    legacyRef: 'legacy:create:v1',
  })
  appendModelHistory(migrated, {
    id: 'explicit-comment',
    at: '2026-01-02T12:00:00.000Z',
    type: 'comment-add',
    actorType: 'client',
    actorName: 'Гость 1',
    summary: 'Клиент оставил правку',
    legacyRef: 'legacy:comment-add:c1',
    meta: { commentId: 'c1' },
  })
  const merged = modelHistoryFor(migrated)
  assert.equal(merged.filter((item) => item.type === 'model-create').length, 1)
  assert.equal(merged.filter((item) => item.type === 'comment-add').length, 1)
  assert.ok(merged.some((item) => item.id === 'explicit-create'))
  assert.ok(merged.some((item) => item.id === 'explicit-comment'))

  // materializeModelHistory переносит legacy-события в хранилище один раз.
  materializeModelHistory(migrated)
  const persistedCount = migrated.history.length
  materializeModelHistory(migrated)
  assert.equal(migrated.history.length, persistedCount)
  assert.equal(modelHistoryFor(migrated).filter((item) => item.type === 'comment-add').length, 1)

  // Санитизация и лимит записей.
  const capped = { id: 'cap', history: [] }
  for (let i = 0; i < MAX_MODEL_HISTORY + 15; i += 1) {
    appendModelHistory(capped, {
      type: 'note',
      actorType: 'unknown',
      summary: `  Событие ${i}\u0000  `,
      detail: 'строка\n'.repeat(200),
      meta: { bad: undefined, fn: () => {}, value: 1.23456, nested: { a: 1 } },
      at: new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString(),
    })
  }
  assert.equal(capped.history.length, MAX_MODEL_HISTORY)
  assert.equal(capped.history[0].summary, 'Событие 15')
  assert.equal(capped.history[0].actorType, 'designer')
  assert.ok(capped.history[0].detail.length <= 600)
  assert.deepEqual(capped.history[0].meta, { value: 1.235, nested: { a: 1 } })

  // Снимок истории для отката транзакции не меняется при добавлении записи.
  const snapModel = { history: [] }
  const snap = snapModel.history
  appendModelHistory(snapModel, { type: 'note', summary: 'Новая запись' })
  assert.equal(snap.length, 0)
  assert.equal(snapModel.history.length, 1)
  assert.notEqual(snapModel.history, snap)
})

test('Stage 5: owner-only model change journal records who/when/what across mutations', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jc-history-test-'))
  let server = null
  try {
    server = await startServer(dataDir)
    const { base } = server
    const cookie = await login(base)
    const jsonHeaders = { 'content-type': 'application/json', cookie }
    const publicHeaders = (visitorId) => ({
      'content-type': 'application/json',
      'sec-fetch-site': 'same-origin',
      'x-visitor-id': visitorId,
    })

    const createRes = await fetch(`${base}/api/models`, {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({
        name: 'Кольцо с журналом',
        fileName: 'ring_v1.stl',
        dataBase64: makeBinaryStl(1).toString('base64'),
        stats: { volume: 120, polygons: 1, bbox: { x: 10, y: 10, z: 2 } },
        meshCheck: { isWatertight: true, openEdges: 0, minWallThickness: 0.72 },
      }),
    })
    assert.ok(createRes.ok)
    const { model: created } = await createRes.json()
    const modelId = created.id
    const v1Id = created.currentVersionId

    let ownerModel = await getOwnerModel(base, cookie, modelId)
    assertChronologicalDesc(ownerModel.history)
    assert.equal(ownerModel.history.length, 1)
    assert.equal(ownerModel.history[0].type, 'model-create')
    assert.equal(ownerModel.history[0].actorType, 'designer')
    assert.equal(ownerModel.history[0].actorName, 'Анна Ювелир')
    assert.equal(ownerModel.history[0].versionLabel, 'Версия 1')
    assert.equal(ownerModel.history[0].meta.after.volume, 120)
    assert.equal(ownerModel.history[0].meta.after.minWallThickness, 0.72)

    const v2Res = await fetch(`${base}/api/models/${encodeURIComponent(modelId)}/versions`, {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({
        fileName: 'ring_v2.stl',
        dataBase64: makeBinaryStl(2).toString('base64'),
        label: 'v2 — утолщена шинка',
        note: 'Шинка увеличена с 0,72 до 1,15 мм',
        stats: { volume: 155, polygons: 1, bbox: { x: 20, y: 20, z: 2 } },
        meshCheck: { isWatertight: true, openEdges: 0, minWallThickness: 1.15 },
      }),
    })
    assert.ok(v2Res.ok)
    const { model: uploaded } = await v2Res.json()
    assert.ok(Array.isArray(uploaded.history))
    const uploadedEntry = uploaded.history.find((entry) => entry.type === 'version-upload')
    assert.ok(uploadedEntry)
    assert.equal(uploadedEntry.summary, 'Загружена версия «v2 — утолщена шинка»')
    assert.equal(uploadedEntry.detail, 'Шинка увеличена с 0,72 до 1,15 мм')
    assert.equal(uploadedEntry.versionLabel, 'v2 — утолщена шинка')
    assert.equal(uploadedEntry.actorType, 'designer')
    assert.equal(uploadedEntry.meta.before.volume, 120)
    assert.equal(uploadedEntry.meta.after.volume, 155)
    assert.equal(uploadedEntry.meta.after.minWallThickness, 1.15)

    // Переименование, теги и сглаживание
    const patchRes = await fetch(`${base}/api/models/${encodeURIComponent(modelId)}`, {
      method: 'PATCH',
      headers: jsonHeaders,
      body: JSON.stringify({ name: 'Кольцо v2', tags: ['обручальное', '925'], smoothing: false }),
    })
    assert.equal(patchRes.status, 200)
    ownerModel = await getOwnerModel(base, cookie, modelId)
    const patchTypes = ownerModel.history.map((entry) => entry.type)
    assert.ok(patchTypes.includes('rename'))
    assert.ok(patchTypes.includes('tags'))
    assert.ok(patchTypes.includes('smoothing'))
    const renameEntry = ownerModel.history.find((entry) => entry.type === 'rename')
    assert.match(renameEntry.detail, /Кольцо с журналом/)
    assert.match(renameEntry.detail, /Кольцо v2/)
    assert.ok(ownerModel.history.find((entry) => entry.type === 'tags').detail.includes('#925'))

    // Правка дизайнера, ответ, решено, скрытие
    const addCommentRes = await fetch(`${base}/api/models/${encodeURIComponent(modelId)}/comments`, {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({ point: { x: 1, y: 2, z: 3 }, text: 'Увеличить шинку до 1,2 мм', partId: 'assembly' }),
    })
    assert.equal(addCommentRes.status, 200)
    const { comment: designerComment } = await addCommentRes.json()
    const patchComment = async (body) => {
      const res = await fetch(`${base}/api/models/${encodeURIComponent(modelId)}/comments/${encodeURIComponent(designerComment.id)}`, {
        method: 'PATCH',
        headers: jsonHeaders,
        body: JSON.stringify(body),
      })
      assert.equal(res.status, 200)
      return res.json()
    }
    await patchComment({ reply: 'Сделаю в следующей версии' })
    await patchComment({ resolved: true })
    await patchComment({ hidden: true })

    ownerModel = await getOwnerModel(base, cookie, modelId)
    const designerCommentEntries = ownerModel.history.filter((entry) => entry.meta?.commentId === designerComment.id)
    const designerCommentTypes = designerCommentEntries.map((entry) => entry.type)
    for (const type of ['comment-add', 'comment-reply', 'comment-resolve', 'comment-hide']) {
      assert.ok(designerCommentTypes.includes(type), `Ожидалось событие ${type}`)
    }
    assert.equal(designerCommentEntries.find((entry) => entry.type === 'comment-add').detail, 'Увеличить шинку до 1,2 мм')
    assert.equal(designerCommentEntries.find((entry) => entry.type === 'comment-reply').detail, 'Сделаю в следующей версии')

    // Публичная ссылка: создание, настройки, отсутствие журнала в публичном payload
    const shareRes = await fetch(`${base}/api/models/${encodeURIComponent(modelId)}/share`, {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({}),
    })
    assert.equal(shareRes.status, 200)
    const { token } = await shareRes.json()
    assert.ok(token)
    const publicMetaRes = await fetch(`${base}/api/public/${encodeURIComponent(token)}`, {
      headers: publicHeaders('visitor-history-0001'),
    })
    assert.equal(publicMetaRes.status, 200)
    const publicMeta = await publicMetaRes.json()
    assert.equal(Object.prototype.hasOwnProperty.call(publicMeta.model, 'history'), false)
    assert.equal(JSON.stringify(publicMeta).includes('legacyRef'), false)

    const patchShare = async (body) => {
      const res = await fetch(`${base}/api/models/${encodeURIComponent(modelId)}/share`, {
        method: 'PATCH',
        headers: jsonHeaders,
        body: JSON.stringify(body),
      })
      assert.equal(res.status, 200)
    }
    await patchShare({ downloadsDisabled: true })
    const framePng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZBQAAAABJRU5ErkJggg=='
    const framesRes = await fetch(`${base}/api/models/${encodeURIComponent(modelId)}/view-frames`, {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({ frames: Array(8).fill(framePng), width: 480, height: 360 }),
    })
    assert.equal(framesRes.status, 200)
    await patchShare({ strictMode: true })

    ownerModel = await getOwnerModel(base, cookie, modelId)
    assert.ok(ownerModel.history.some((entry) => entry.type === 'share-create'))
    assert.ok(ownerModel.history.some((entry) => entry.type === 'frames-update'))
    const shareUpdates = ownerModel.history.filter((entry) => entry.type === 'share-update')
    assert.ok(shareUpdates.some((entry) => entry.detail.includes('скачивание STL отключено')))
    assert.ok(shareUpdates.some((entry) => entry.detail.includes('защищённый режим включён')))

    // Клиент запрашивает 3D-правки, оставляет и удаляет свою правку
    const visitorId = 'visitor-history-0001'
    const request3dRes = await fetch(`${base}/api/public/${encodeURIComponent(token)}/request-3d`, {
      method: 'POST',
      headers: publicHeaders(visitorId),
      body: JSON.stringify({ visitorId }),
    })
    assert.equal(request3dRes.status, 200)

    const clientCommentRes = await fetch(`${base}/api/public/${encodeURIComponent(token)}/comments`, {
      method: 'POST',
      headers: publicHeaders(visitorId),
      body: JSON.stringify({ visitorId, text: 'Клиент: нужна гравировка внутри' }),
    })
    assert.equal(clientCommentRes.status, 200)
    const { comment: clientComment } = await clientCommentRes.json()
    assert.ok(clientComment.id)

    ownerModel = await getOwnerModel(base, cookie, modelId)
    const clientAdd = ownerModel.history.find((entry) => entry.type === 'comment-add' && entry.meta?.commentId === clientComment.id)
    assert.ok(clientAdd)
    assert.equal(clientAdd.actorType, 'client')
    assert.ok(clientAdd.actorName.length > 0)
    assert.equal(clientAdd.detail, 'Клиент: нужна гравировка внутри')
    assert.equal(ownerModel.history.some((entry) => entry.type === 'request-3d' && entry.actorType === 'client'), true)

    const deleteClientComment = await fetch(`${base}/api/public/${encodeURIComponent(token)}/comments/${encodeURIComponent(clientComment.id)}`, {
      method: 'DELETE',
      headers: publicHeaders(visitorId),
      body: JSON.stringify({ visitorId }),
    })
    assert.equal(deleteClientComment.status, 200)
    ownerModel = await getOwnerModel(base, cookie, modelId)
    const clientDelete = ownerModel.history.find((entry) => entry.type === 'comment-delete' && entry.meta?.commentId === clientComment.id)
    assert.ok(clientDelete)
    assert.equal(clientDelete.actorType, 'client')

    // Клиент закрывает ссылку («правок нет»)
    const noEditsRes = await fetch(`${base}/api/public/${encodeURIComponent(token)}/events`, {
      method: 'POST',
      headers: publicHeaders(visitorId),
      body: JSON.stringify({ visitorId, type: 'no-edits' }),
    })
    assert.equal(noEditsRes.status, 200)

    // Удаление исторической версии v1
    const deleteVersionRes = await fetch(`${base}/api/models/${encodeURIComponent(modelId)}/versions/${encodeURIComponent(v1Id)}`, {
      method: 'DELETE',
      headers: { cookie },
    })
    assert.equal(deleteVersionRes.status, 200)
    const { model: afterVersionDelete } = await deleteVersionRes.json()
    assert.ok(Array.isArray(afterVersionDelete.history))
    const versionDelete = afterVersionDelete.history.find((entry) => entry.type === 'version-delete')
    assert.ok(versionDelete)
    assert.equal(versionDelete.meta.before.volume, 120)

    // Отзыв ссылки
    const revokeRes = await fetch(`${base}/api/models/${encodeURIComponent(modelId)}/share/revoke`, {
      method: 'POST',
      headers: { cookie },
    })
    assert.equal(revokeRes.status, 200)

    // Корзина и восстановление
    const deleteModelRes = await fetch(`${base}/api/models/${encodeURIComponent(modelId)}`, {
      method: 'DELETE',
      headers: { cookie },
    })
    assert.equal(deleteModelRes.status, 200)
    const restoreRes = await fetch(`${base}/api/models/${encodeURIComponent(modelId)}/restore`, {
      method: 'POST',
      headers: { cookie },
    })
    assert.equal(restoreRes.status, 200)

    ownerModel = await getOwnerModel(base, cookie, modelId)
    assertChronologicalDesc(ownerModel.history)
    const allTypes = new Set(ownerModel.history.map((entry) => entry.type))
    for (const type of [
      'model-create', 'version-upload', 'version-delete', 'rename', 'tags', 'smoothing',
      'comment-add', 'comment-reply', 'comment-resolve', 'comment-hide', 'comment-delete',
      'share-create', 'share-update', 'share-revoke', 'request-3d', 'no-edits', 'frames-update',
      'model-delete', 'model-restore',
    ]) {
      assert.ok(allTypes.has(type), `В журнале нет события ${type}`)
    }
    const ids = ownerModel.history.map((entry) => entry.id)
    assert.equal(new Set(ids).size, ids.length)
    assert.equal(ownerModel.history.some((entry) => JSON.stringify(entry).includes('legacyRef')), false)
  } finally {
    await stopServer(server)
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
})

test('Stage 5: journal persists and restores legacy models without history', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jc-history-legacy-'))
  let server = null
  try {
    server = await startServer(dataDir)
    const email = 'legacy-history@example.test'
    const password = 'legacy-history-pass-1'
    const registerRes = await fetch(`${server.base}/api/auth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, name: 'Владелец архива', password }),
    })
    assert.equal(registerRes.status, 200)
    let cookie = await login(server.base, email, password)
    const jsonHeaders = { 'content-type': 'application/json', cookie }
    const createRes = await fetch(`${server.base}/api/models`, {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({
        name: 'Старая модель',
        fileName: 'legacy_v1.stl',
        dataBase64: makeBinaryStl(1).toString('base64'),
        stats: { volume: 100, polygons: 1, bbox: { x: 10, y: 10, z: 2 } },
        meshCheck: { isWatertight: true, openEdges: 0, minWallThickness: 0.7 },
      }),
    })
    assert.ok(createRes.ok)
    const { model: created } = await createRes.json()
    const modelId = created.id

    const v2Res = await fetch(`${server.base}/api/models/${encodeURIComponent(modelId)}/versions`, {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({
        fileName: 'legacy_v2.stl',
        dataBase64: makeBinaryStl(2).toString('base64'),
        label: 'Версия 2',
        note: 'Добавлен камень',
        stats: { volume: 180, polygons: 1, bbox: { x: 12, y: 10, z: 2 } },
        meshCheck: { isWatertight: true, openEdges: 0, minWallThickness: 0.8 },
      }),
    })
    assert.ok(v2Res.ok)
    const commentRes = await fetch(`${server.base}/api/models/${encodeURIComponent(modelId)}/comments`, {
      method: 'POST',
      headers: jsonHeaders,
      body: JSON.stringify({ point: { x: 1, y: 2, z: 3 }, text: 'Старая правка', partId: 'assembly' }),
    })
    assert.equal(commentRes.status, 200)

    await stopServer(server)
    server = null

    // Имитируем модель, созданную до появления журнала: удаляем history из базы.
    const dbFile = path.join(dataDir, 'db.json')
    const db = JSON.parse(fs.readFileSync(dbFile, 'utf8'))
    const legacyModel = db.models.find((item) => item.id === modelId)
    assert.ok(legacyModel)
    delete legacyModel.history
    fs.writeFileSync(dbFile, JSON.stringify(db, null, 2))

    server = await startServer(dataDir)
    cookie = await login(server.base, email, password)
    let ownerModel = await getOwnerModel(server.base, cookie, modelId)
    assertChronologicalDesc(ownerModel.history)
    const legacyTypes = ownerModel.history.map((entry) => entry.type)
    assert.ok(legacyTypes.includes('model-create'))
    assert.equal(legacyTypes.filter((type) => type === 'version-upload').length, 1)
    assert.ok(legacyTypes.includes('comment-add'))
    const legacyV2 = ownerModel.history.find((entry) => entry.type === 'version-upload' && entry.versionLabel === 'Версия 2')
    assert.ok(legacyV2)
    assert.equal(legacyV2.detail, 'Добавлен камень')
    assert.equal(legacyV2.meta.after.volume, 180)
    assert.equal(ownerModel.history.find((entry) => entry.type === 'comment-add').detail, 'Старая правка')

    // Любое новое изменение материализует legacy-журнал и не плодит дубли.
    const patchRes = await fetch(`${server.base}/api/models/${encodeURIComponent(modelId)}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ name: 'Старая модель (обновлено)' }),
    })
    assert.equal(patchRes.status, 200)
    ownerModel = await getOwnerModel(server.base, cookie, modelId)
    assert.ok(ownerModel.history.some((entry) => entry.type === 'rename'))
    assert.equal(ownerModel.history.filter((entry) => entry.type === 'version-upload').length, 1)
    assert.equal(ownerModel.history.filter((entry) => entry.type === 'comment-add').length, 1)

    const stored = JSON.parse(fs.readFileSync(dbFile, 'utf8')).models.find((item) => item.id === modelId)
    assert.ok(Array.isArray(stored.history) && stored.history.length >= 4)
    const storedTypes = new Set(stored.history.map((entry) => entry.type))
    for (const type of ['model-create', 'version-upload', 'comment-add', 'rename']) {
      assert.ok(storedTypes.has(type), `Материализованный журнал потерял событие ${type}`)
    }
  } finally {
    await stopServer(server)
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
})
