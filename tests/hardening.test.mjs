import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import { fileURLToPath } from 'node:url'
import { generateTotp, verifyUserTwoFactor } from '../server/twofactor.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })
}

async function waitForHealth(base, child, source) {
  const deadline = Date.now() + 15_000
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`Сервер завершился при запуске:\n${source()}`)
    try {
      const response = await fetch(`${base}/api/health`)
      if (response.ok) return
    } catch {
      // сервер ещё стартует
    }
    await sleep(80)
  }
  throw new Error(`Сервер не ответил на /api/health:\n${source()}`)
}

async function startServer(extraEnv = {}, existingDataDir = null) {
  const port = await freePort()
  const dataDir = existingDataDir || fs.mkdtempSync(path.join(os.tmpdir(), 'jewelcast-hardening-'))
  const env = {
    ...process.env,
    PORT: String(port),
    HOST: '127.0.0.1',
    NODE_ENV: 'test',
    JEWELCAST_DATA_DIR: dataDir,
    DATABASE_URL: '',
    TELEGRAM_BOT_TOKEN: '',
    TELEGRAM_AUTO_WEBHOOK: 'false',
    EMAIL_DEV_MODE: '1',
    CAPTCHA_REQUIRED: '',
    TURNSTILE_SITE_KEY: '',
    TURNSTILE_SECRET_KEY: '',
    TURNSTILE_VERIFY_URL: '',
    TURNSTILE_ALLOWED_HOSTNAMES: '',
    ANTI_DDOS: '',
    ANTI_DDOS_IP_PER_MIN: '',
    ANTI_DDOS_GLOBAL_PER_MIN: '',
    ...extraEnv,
  }
  const child = spawn(process.execPath, ['server/index.mjs'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] })
  let logs = ''
  child.stdout.on('data', (chunk) => { logs += chunk })
  child.stderr.on('data', (chunk) => { logs += chunk })
  const base = `http://127.0.0.1:${port}`
  await waitForHealth(base, child, () => logs)
  return {
    base,
    dataDir,
    logs: () => logs,
    async stop() {
      if (child.exitCode === null) {
        const exited = new Promise((resolve) => child.once('exit', resolve))
        child.kill()
        await Promise.race([exited, sleep(3000)])
      }
      try {
        fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
      } catch {
        // временная папка останется в ОС — не влияет на результат теста
      }
    },
  }
}

function createClient(base) {
  let cookie = ''
  return {
    get cookie() {
      return cookie
    },
    async request(pathname, options = {}) {
      const headers = { ...options.headers }
      if (options.json !== undefined) headers['Content-Type'] = 'application/json'
      if (cookie) headers.Cookie = cookie
      if (options.origin) headers.Origin = options.origin
      const response = await fetch(`${base}${pathname}`, {
        method: options.method || 'GET',
        headers,
        body: options.json !== undefined ? JSON.stringify(options.json) : options.body,
      })
      const setCookie = response.headers.getSetCookie ? response.headers.getSetCookie() : []
      for (const raw of setCookie) {
        if (!raw.startsWith('jc_sid=')) continue
        const value = raw.split(';')[0]
        cookie = value === 'jc_sid=' ? '' : value
      }
      const text = await response.text()
      let data = null
      try {
        data = text ? JSON.parse(text) : null
      } catch {
        data = null
      }
      return { status: response.status, headers: response.headers, setCookie, text, data }
    },
  }
}

async function browserFetch(url, options = {}) {
  const headers = new Headers(options.headers || {})
  if (!headers.has('sec-fetch-site')) headers.set('sec-fetch-site', 'same-origin')
  if (!headers.has('x-visitor-id')) headers.set('x-visitor-id', 'test-visitor-0001')
  return fetch(url, { ...options, headers })
}

async function openSSE(url, headers) {
  const controller = new AbortController()
  const response = await fetch(url, { headers, signal: controller.signal })
  const frames = []
  const waiters = new Set()
  const notify = () => {
    for (const resolve of waiters) resolve()
    waiters.clear()
  }
  const decoder = new TextDecoder()
  if (response.ok && response.body) {
    const reader = response.body.getReader()
    let buffer = ''
    const pump = (async () => {
      try {
        while (true) {
          const { value, done } = await reader.read()
          if (done) break
          buffer += decoder.decode(value, { stream: true })
          let index
          while ((index = buffer.indexOf('\n\n')) >= 0) {
            const raw = buffer.slice(0, index)
            buffer = buffer.slice(index + 2)
            const line = raw.split('\n').find((item) => item.startsWith('data: '))
            if (!line) continue
            try {
              frames.push(JSON.parse(line.slice(6)))
            } catch {
              // некорректный кадр игнорируем
            }
            notify()
          }
        }
      } catch {
        // соединение прервано (abort или закрытие сервером)
      } finally {
        frames.push({ __closed: true })
        notify()
      }
    })()
    void pump
  } else {
    frames.push({ __closed: true })
  }
  const waitFor = async (predicate, timeoutMs = 3000) => {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      const found = frames.find(predicate)
      if (found) return found
      await new Promise((resolve) => {
        waiters.add(resolve)
        setTimeout(resolve, 50)
      })
    }
    return null
  }
  return {
    response,
    frames,
    waitFor,
    async waitClosed(timeoutMs = 3000) {
      return Boolean(await waitFor((frame) => frame.__closed, timeoutMs))
    },
    close() {
      controller.abort()
    },
  }
}

function tinyBinaryStl() {
  const buffer = Buffer.alloc(84 + 50)
  buffer.writeUInt32LE(1, 80)
  return buffer
}

function binaryStlWithPayload() {
  const buffer = Buffer.alloc(84 + 50)
  buffer.writeUInt32LE(1, 80)
  for (let index = 0; index < 50; index += 1) buffer[84 + index] = (index * 7 + 3) & 0xff
  return buffer
}

function asciiStl() {
  return Buffer.from([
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
}

async function waitForEmailToken(srv, email, kind, timeoutMs = 3000) {
  const needle = `[email:dev] to=${email} `
  const pattern = new RegExp(`#/${kind}\\?token=([a-f0-9]{64})`)
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const logs = srv.logs()
    const idx = logs.lastIndexOf(needle)
    if (idx >= 0) {
      const match = logs.slice(idx, idx + 2000).match(pattern)
      if (match) return match[1]
    }
    await sleep(30)
  }
  return null
}

async function waitForEmailCode(srv, email, subject, pattern, timeoutMs = 3000) {
  const needle = `[email:dev] to=${email} subject=${subject}\n`
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const logs = srv.logs()
    const idx = logs.lastIndexOf(needle)
    if (idx >= 0) {
      const match = logs.slice(idx, idx + 3000).match(pattern)
      if (match) return match[1]
    }
    await sleep(30)
  }
  return null
}

async function verifyEmailFor(srv, client, email) {
  const token = await waitForEmailToken(srv, email, 'verify-email')
  assert.ok(token, `verification token for ${email}`)
  const verified = await client.request('/api/auth/verify-email', {
    method: 'POST',
    json: { token },
  })
  assert.equal(verified.status, 200)
}

function countResetEmails(logs, email) {
  return logs.split(`[email:dev] to=${email} subject=JewelCast — сброс пароля`).length - 1
}

test('hardening: portfolio gallery, email validation, blocked reset, TOTP, STL, CSP, SSE and watermark', async (t) => {
  const server = await startServer({
    MAX_PORTFOLIO_WORKS: '2',
    ADMIN_EMAILS: 'admin@example.test',
    ADMIN_2FA_REQUIRED: '0',
    REGISTRATION_2FA_REQUIRED: '0',
  })
  t.after(() => server.stop())
  const { base } = server

  let adminClient = null
  async function getAdmin() {
    if (adminClient) return adminClient
    const admin = createClient(base)
    const registered = await admin.request('/api/auth/register', {
      method: 'POST',
      json: { email: 'admin@example.test', name: 'Администратор', password: 'admin-pass-123' },
    })
    assert.equal(registered.status, 200)
    await verifyEmailFor(server, admin, 'admin@example.test')
    const me = await admin.request('/api/me')
    assert.equal(me.status, 200)
    assert.equal(me.data.user.isAdmin, true)
    adminClient = admin
    return admin
  }

  await t.test('portfolio gallery: works CRUD, image bytes, limits and no 3D models', async () => {
    const designer = createClient(base)
    const registered = await designer.request('/api/auth/register', {
      method: 'POST',
      json: { email: 'gallery@example.test', name: 'Галерея', password: 'gallery-pass-123' },
    })
    assert.equal(registered.status, 200)
    const designerId = registered.data.user.id
    const pngDataUrl = 'data:image/png;base64,iVBORw0KGgo='
    const pngBytes = Buffer.from('iVBORw0KGgo=', 'base64')

    const badImage = await designer.request('/api/me/portfolio/works', {
      method: 'POST',
      json: { imageDataUrl: 'data:image/png;base64,AAAA', title: 'Битая картинка' },
    })
    assert.equal(badImage.status, 400)
    assert.equal(badImage.data.error, 'bad_image')

    const badType = await designer.request('/api/me/portfolio/works', {
      method: 'POST',
      json: { imageDataUrl: 'data:image/svg+xml;base64,PHN2Zz4=', title: 'SVG' },
    })
    assert.equal(badType.status, 400)
    assert.equal(badType.data.error, 'bad_image')

    const tooLong = await designer.request('/api/me/portfolio/works', {
      method: 'POST',
      json: { imageDataUrl: `data:image/png;base64,${'A'.repeat(2_800_000)}`, title: 'Слишком большая' },
    })
    assert.equal(tooLong.status, 400)
    assert.equal(tooLong.data.error, 'bad_image')

    const created = await designer.request('/api/me/portfolio/works', {
      method: 'POST',
      json: {
        imageDataUrl: pngDataUrl,
        title: 'Кольцо с сапфиром',
        description: 'Ручная работа',
        width: 800,
        height: 600,
      },
    })
    assert.equal(created.status, 200)
    assert.equal(created.data.ok, true)
    const work1 = created.data.work
    assert.equal(work1.title, 'Кольцо с сапфиром')
    assert.equal(work1.description, 'Ручная работа')
    assert.equal(work1.width, 800)
    assert.equal(work1.height, 600)
    assert.equal(work1.imageUrl, `/api/portfolio/${designerId}/works/${work1.id}/image`)
    assert.equal(work1.storedName, undefined)

    const second = await designer.request('/api/me/portfolio/works', {
      method: 'POST',
      json: { imageDataUrl: pngDataUrl, title: 'Серьги', description: 'Пара серег' },
    })
    assert.equal(second.status, 200)
    const work2 = second.data.work

    // Лимит MAX_PORTFOLIO_WORKS=2
    const third = await designer.request('/api/me/portfolio/works', {
      method: 'POST',
      json: { imageDataUrl: pngDataUrl, title: 'Третья работа' },
    })
    assert.equal(third.status, 409)
    assert.equal(third.data.error, 'too_many_works')

    const portfolioResponse = await fetch(`${base}/api/portfolio/${designerId}`)
    assert.equal(portfolioResponse.status, 200)
    const portfolio = await portfolioResponse.json()
    assert.ok(Array.isArray(portfolio.works))
    assert.equal(portfolio.works.length, 2)
    assert.equal(Object.hasOwn(portfolio, 'models'), false)

    // Публичные портфолио индексируются, отдают canonical/JSON-LD и попадают в sitemap.
    const portfolioHtmlResponse = await fetch(`${base}/p/${encodeURIComponent(designerId)}`)
    assert.equal(portfolioHtmlResponse.status, 200)
    assert.equal(String(portfolioHtmlResponse.headers.get('x-robots-tag') || '').includes('noindex'), false)
    const portfolioHtml = await portfolioHtmlResponse.text()
    assert.match(portfolioHtml, /<meta name="robots" content="index, follow/)
    assert.match(portfolioHtml, /<link rel="canonical" href="[^"]*\/p\//)
    assert.ok(portfolioHtml.includes('application/ld+json'))
    assert.ok(portfolioHtml.includes('ProfilePage'))
    assert.ok(portfolioHtml.includes(`/p/${encodeURIComponent(designerId)}`))
    const missingPortfolioHtml = await fetch(`${base}/p/no-such-designer`)
    assert.equal(missingPortfolioHtml.status, 404)
    assert.match(missingPortfolioHtml.headers.get('x-robots-tag') || '', /noindex/)
    const sitemapResponse = await fetch(`${base}/sitemap.xml`)
    assert.equal(sitemapResponse.status, 200)
    assert.match(sitemapResponse.headers.get('content-type') || '', /application\/xml/)
    const sitemapXml = await sitemapResponse.text()
    assert.match(sitemapXml, /<urlset/)
    assert.ok(sitemapXml.includes(`/p/${encodeURIComponent(designerId)}`))
    const portfolioText = JSON.stringify(portfolio)
    for (const forbidden of ['portfolioToken', 'shareToken', 'storedName']) {
      assert.equal(portfolioText.includes(forbidden), false, `portfolio must not contain ${forbidden}`)
    }
    const listedWork = portfolio.works.find((work) => work.id === work1.id)
    assert.ok(listedWork)
    assert.equal(listedWork.imageUrl, work1.imageUrl)
    assert.equal(listedWork.title, 'Кольцо с сапфиром')
    assert.ok(portfolio.works.some((work) => work.id === work2.id))

    const portfolioRoot = await fetch(`${base}/api/portfolio`)
    assert.equal(portfolioRoot.status, 404)

    const imageResponse = await fetch(`${base}${work1.imageUrl}`)
    assert.equal(imageResponse.status, 200)
    assert.equal(imageResponse.headers.get('content-type'), 'image/png')
    const imageBytes = Buffer.from(await imageResponse.arrayBuffer())
    assert.deepEqual(imageBytes, pngBytes)

    const patched = await designer.request(`/api/me/portfolio/works/${work1.id}`, {
      method: 'PATCH',
      json: { title: 'Новое кольцо', description: 'Обновлённое описание' },
    })
    assert.equal(patched.status, 200)
    assert.equal(patched.data.work.title, 'Новое кольцо')
    assert.equal(patched.data.work.description, 'Обновлённое описание')
    const afterPatch = await fetch(`${base}/api/portfolio/${designerId}`).then((response) => response.json())
    assert.equal(afterPatch.works.find((work) => work.id === work1.id).title, 'Новое кольцо')

    const foreign = createClient(base)
    const foreignRegistered = await foreign.request('/api/auth/register', {
      method: 'POST',
      json: { email: 'foreign-gallery@example.test', name: 'Чужой', password: 'foreign-pass-123' },
    })
    assert.equal(foreignRegistered.status, 200)
    const foreignPatch = await foreign.request(`/api/me/portfolio/works/${work1.id}`, {
      method: 'PATCH',
      json: { title: 'Взлом' },
    })
    assert.equal(foreignPatch.status, 404)
    const foreignDelete = await foreign.request(`/api/me/portfolio/works/${work1.id}`, { method: 'DELETE' })
    assert.equal(foreignDelete.status, 404)
    const stillThere = await fetch(`${base}/api/portfolio/${designerId}`).then((response) => response.json())
    assert.equal(stillThere.works.length, 2)
    assert.equal(stillThere.works.find((work) => work.id === work1.id).title, 'Новое кольцо')

    const deleted = await designer.request(`/api/me/portfolio/works/${work1.id}`, { method: 'DELETE' })
    assert.equal(deleted.status, 200)
    assert.equal(deleted.data.ok, true)
    const goneImage = await fetch(`${base}${work1.imageUrl}`)
    assert.equal(goneImage.status, 404)
    const afterDelete = await fetch(`${base}/api/portfolio/${designerId}`).then((response) => response.json())
    assert.equal(afterDelete.works.length, 1)
    assert.equal(afterDelete.works.some((work) => work.id === work1.id), false)

    // После удаления место в лимите снова свободно
    const replacement = await designer.request('/api/me/portfolio/works', {
      method: 'POST',
      json: { imageDataUrl: pngDataUrl, title: 'Новая работа', description: 'После удаления' },
    })
    assert.equal(replacement.status, 200)

    // Пакетное добавление кадров модели: проверка лимита, валидации и атомарности
    const overBatch = await designer.request('/api/me/portfolio/works/batch', {
      method: 'POST',
      json: { works: [{ imageDataUrl: pngDataUrl, title: 'Лишняя работа' }] },
    })
    assert.equal(overBatch.status, 409)
    assert.equal(overBatch.data.error, 'too_many_works')
    const removeReplacement = await designer.request(`/api/me/portfolio/works/${replacement.data.work.id}`, { method: 'DELETE' })
    assert.equal(removeReplacement.status, 200)
    const badBatch = await designer.request('/api/me/portfolio/works/batch', {
      method: 'POST',
      json: { works: [{ imageDataUrl: 'data:image/svg+xml;base64,PHN2Zz4=', title: 'SVG' }] },
    })
    assert.equal(badBatch.status, 400)
    assert.equal(badBatch.data.error, 'bad_image')
    const batch = await designer.request('/api/me/portfolio/works/batch', {
      method: 'POST',
      json: {
        works: [{
          imageDataUrl: pngDataUrl,
          title: 'Кадр из модели',
          description: 'Описание кадра',
          width: 800,
          height: 600,
        }],
      },
    })
    assert.equal(batch.status, 200)
    assert.equal(batch.data.works.length, 1)
    assert.equal(batch.data.works[0].title, 'Кадр из модели')
    assert.equal(batch.data.user.portfolioWorks.length, 2)
    const overBatch2 = await designer.request('/api/me/portfolio/works/batch', {
      method: 'POST',
      json: { works: [{ imageDataUrl: pngDataUrl, title: 'Ещё лишняя' }] },
    })
    assert.equal(overBatch2.status, 409)
    assert.equal(overBatch2.data.error, 'too_many_works')

    // «Всё готово» → флаг предложения портфолио и его подтверждение владельцем
    const offerUpload = await designer.request('/api/models', {
      method: 'POST',
      json: {
        name: 'Принятая модель',
        fileName: 'accepted.stl',
        dataBase64: tinyBinaryStl().toString('base64'),
      },
    })
    assert.equal(offerUpload.status, 200)
    const offerModelId = offerUpload.data.model.id
    const finishedShare = await designer.request(`/api/models/${offerModelId}/share`, { method: 'POST' })
    assert.equal(finishedShare.status, 200)
    const finishedVisitor = 'finish-visitor-0001'
    const finishEvent = await fetch(`${base}/api/public/${finishedShare.data.token}/events`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'sec-fetch-site': 'same-origin',
        'x-visitor-id': finishedVisitor,
      },
      body: JSON.stringify({ visitorId: finishedVisitor, type: 'no-edits' }),
    })
    assert.equal(finishEvent.status, 200)
    assert.equal((await finishEvent.json()).linkClosed, true)
    const afterFinish = await designer.request('/api/models')
    const finishedModel = afterFinish.data.models.find((model) => model.id === offerModelId)
    assert.ok(finishedModel.shareFinishedAt)
    assert.equal(finishedModel.portfolioOfferSeenAt, null)
    const offerSeen = await designer.request(`/api/models/${offerModelId}/portfolio-offer-seen`, { method: 'POST' })
    assert.equal(offerSeen.status, 200)
    assert.match(offerSeen.data.portfolioOfferSeenAt, /^\d{4}-\d{2}-\d{2}T/)
    const afterOfferSeen = await designer.request('/api/models')
    assert.ok(afterOfferSeen.data.models.find((model) => model.id === offerModelId).portfolioOfferSeenAt)
  })

  await t.test('email validation rejects malformed addresses', async () => {
    const badEmails = ['x,victim@example.com', '"<victim@example.com>"', 'a;b@example.com']
    for (const email of badEmails) {
      const registered = await createClient(base).request('/api/auth/register', {
        method: 'POST',
        json: { email, name: 'Плохой адрес', password: 'valid-pass-123' },
      })
      assert.equal(registered.status, 400, `register must reject ${email}`)
      assert.equal(registered.data.error, 'bad_email')
      const forgot = await createClient(base).request('/api/auth/forgot-password', {
        method: 'POST',
        json: { email },
      })
      assert.equal(forgot.status, 400, `forgot-password must reject ${email}`)
      assert.equal(forgot.data.error, 'bad_email')
    }

    const goodEmail = 'normal-email@example.test'
    const registered = await createClient(base).request('/api/auth/register', {
      method: 'POST',
      json: { email: goodEmail, name: 'Нормальный адрес', password: 'valid-pass-123' },
    })
    assert.equal(registered.status, 200)
    const forgot = await createClient(base).request('/api/auth/forgot-password', {
      method: 'POST',
      json: { email: goodEmail },
    })
    assert.equal(forgot.status, 200)
    assert.equal(forgot.data.ok, true)
  })

  await t.test('blocked user cannot reset password and reset emails stop', async () => {
    const admin = await getAdmin()
    const victimEmail = 'blocked-victim@example.test'
    const victim = createClient(base)
    const victimRegistered = await victim.request('/api/auth/register', {
      method: 'POST',
      json: { email: victimEmail, name: 'Заблокированный', password: 'victim-pass-123' },
    })
    assert.equal(victimRegistered.status, 200)
    const victimId = victimRegistered.data.user.id
    await verifyEmailFor(server, victim, victimEmail)

    const forgot = await createClient(base).request('/api/auth/forgot-password', {
      method: 'POST',
      json: { email: victimEmail },
    })
    assert.equal(forgot.status, 200)
    const resetToken = await waitForEmailToken(server, victimEmail, 'reset-password')
    assert.match(resetToken, /^[a-f0-9]{64}$/)
    const resetEmailsBefore = countResetEmails(server.logs(), victimEmail)
    assert.equal(resetEmailsBefore, 1)

    const block = await admin.request(`/api/admin/users/${victimId}/block`, {
      method: 'POST',
      json: { blocked: true, reason: 'Проверка hardening' },
    })
    assert.equal(block.status, 200)
    assert.equal(block.data.user.blocked, true)

    // Блокировка отзывает pending-секреты (включая reset-токен), поэтому он уже недействителен.
    const resetAfterBlock = await createClient(base).request('/api/auth/reset-password', {
      method: 'POST',
      json: { token: resetToken, password: 'new-victim-pass-456' },
    })
    assert.equal(resetAfterBlock.status, 400)
    assert.equal(resetAfterBlock.data.error, 'bad_token')

    const forgotBlocked = await createClient(base).request('/api/auth/forgot-password', {
      method: 'POST',
      json: { email: victimEmail },
    })
    assert.equal(forgotBlocked.status, 200)
    assert.equal(forgotBlocked.data.ok, true)
    await sleep(200)
    assert.equal(countResetEmails(server.logs(), victimEmail), resetEmailsBefore)

    const blockedLogin = await createClient(base).request('/api/auth/login', {
      method: 'POST',
      json: { email: victimEmail, password: 'victim-pass-123' },
    })
    assert.equal(blockedLogin.status, 403)
    assert.equal(blockedLogin.data.error, 'account_blocked')
  })

  await t.test('admin revoke-sessions clears pending reset token', async () => {
    const admin = await getAdmin()
    const email = 'revoke-reset@example.test'
    const target = createClient(base)
    const registered = await target.request('/api/auth/register', {
      method: 'POST',
      json: { email, name: 'Цель отзыва', password: 'revoke-pass-123' },
    })
    assert.equal(registered.status, 200)
    const userId = registered.data.user.id
    await verifyEmailFor(server, target, email)

    const forgot = await createClient(base).request('/api/auth/forgot-password', {
      method: 'POST',
      json: { email },
    })
    assert.equal(forgot.status, 200)
    const resetToken = await waitForEmailToken(server, email, 'reset-password')
    assert.match(resetToken, /^[a-f0-9]{64}$/)

    const revoke = await admin.request(`/api/admin/users/${userId}/revoke-sessions`, { method: 'POST' })
    assert.equal(revoke.status, 200)
    assert.equal(revoke.data.ok, true)

    const reset = await createClient(base).request('/api/auth/reset-password', {
      method: 'POST',
      json: { token: resetToken, password: 'new-revoke-pass-456' },
    })
    assert.equal(reset.status, 400)
    assert.equal(reset.data.error, 'bad_token')
  })

  await t.test('TOTP login rejects replayed code', async () => {
    const email = 'totp-user@example.test'
    const client = createClient(base)
    const registered = await client.request('/api/auth/register', {
      method: 'POST',
      json: { email, name: 'Тотп Пользователь', password: 'totp-pass-123' },
    })
    assert.equal(registered.status, 200)
    const setup = await client.request('/api/me/2fa/setup', {
      method: 'POST',
      json: { password: 'totp-pass-123' },
    })
    assert.equal(setup.status, 200)
    const secret = setup.data.secret
    assert.equal(typeof secret, 'string')
    const enrollmentCode = generateTotp(secret)
    const enabled = await client.request('/api/me/2fa/enable', {
      method: 'POST',
      json: { code: enrollmentCode },
    })
    assert.equal(enabled.status, 200)
    assert.equal(enabled.data.method, 'totp')
    assert.equal(enabled.data.recoveryCodes.length, 10)
    assert.equal((await client.request('/api/auth/logout', { method: 'POST' })).status, 200)

    const first = createClient(base)
    const login1 = await first.request('/api/auth/login', {
      method: 'POST',
      json: { email, password: 'totp-pass-123' },
    })
    assert.equal(login1.status, 200)
    assert.equal(login1.data.twoFactorRequired, true)
    assert.equal(login1.data.method, 'totp')
    const code = generateTotp(secret, { offset: 1 })
    const verified = await first.request('/api/auth/2fa', {
      method: 'POST',
      json: { challengeToken: login1.data.challengeToken, code },
    })
    assert.equal(verified.status, 200)
    assert.equal(verified.data.user.email, email)

    // Код, использованный при включении 2FA, больше не принимается для входа.
    const enrollReplayClient = createClient(base)
    const enrollReplayLogin = await enrollReplayClient.request('/api/auth/login', {
      method: 'POST',
      json: { email, password: 'totp-pass-123' },
    })
    const enrollReplay = await enrollReplayClient.request('/api/auth/2fa', {
      method: 'POST',
      json: { challengeToken: enrollReplayLogin.data.challengeToken, code: enrollmentCode },
    })
    assert.equal(enrollReplay.status, 401)
    assert.equal(enrollReplay.data.error, 'bad_two_factor_code')

    const second = createClient(base)
    const login2 = await second.request('/api/auth/login', {
      method: 'POST',
      json: { email, password: 'totp-pass-123' },
    })
    assert.equal(login2.status, 200)
    assert.equal(login2.data.twoFactorRequired, true)
    const replay = await second.request('/api/auth/2fa', {
      method: 'POST',
      json: { challengeToken: login2.data.challengeToken, code },
    })
    assert.equal(replay.status, 401)
    assert.equal(replay.data.error, 'bad_two_factor_code')
    assert.equal((await second.request('/api/me')).data.user, null)
  })

  await t.test('strict STL validation on model upload', async () => {
    const client = createClient(base)
    const registered = await client.request('/api/auth/register', {
      method: 'POST',
      json: { email: 'stl-strict@example.test', name: 'Строгий STL', password: 'stl-pass-123' },
    })
    assert.equal(registered.status, 200)

    const withTail = Buffer.concat([tinyBinaryStl(), Buffer.from([0x01])])
    const rejected = await client.request('/api/models', {
      method: 'POST',
      json: { name: 'С хвостом', fileName: 'tail.stl', dataBase64: withTail.toString('base64') },
    })
    assert.equal(rejected.status, 400)
    assert.equal(rejected.data.error, 'bad_file')

    const ascii = asciiStl()
    const accepted = await client.request('/api/models', {
      method: 'POST',
      json: { name: 'ASCII куб', fileName: 'cube.stl', dataBase64: ascii.toString('base64') },
    })
    assert.equal(accepted.status, 200)
    assert.equal(accepted.data.model.name, 'ASCII куб')
    assert.equal(accepted.data.model.size, ascii.length)
  })

  await t.test('health and CSP are strict', async () => {
    const health = await fetch(`${base}/api/health`)
    assert.equal(health.status, 200)
    const body = await health.json()
    assert.equal(body.ok, true)
    assert.equal(body.storage, 'local')
    assert.equal(body.db, 'local')
    assert.equal(body.files, 'local')

    const csp = health.headers.get('content-security-policy') || ''
    assert.ok(csp)
    const directives = new Map()
    for (const part of csp.split(';')) {
      const trimmed = part.trim()
      if (!trimmed) continue
      const [name, ...values] = trimmed.split(/\s+/)
      directives.set(name, values.join(' '))
    }
    const scriptSrc = directives.get('script-src') || ''
    assert.ok(scriptSrc.length > 0)
    assert.equal(scriptSrc.includes('blob:'), false)
    assert.equal(scriptSrc.includes("'unsafe-inline'"), false)
    assert.equal(directives.get('worker-src'), "'self'")
  })

  await t.test('public SSE closes when visitor deletes the link', async () => {
    const visitor = 'sse-close-visitor-0001'
    const owner = createClient(base)
    const registered = await owner.request('/api/auth/register', {
      method: 'POST',
      json: { email: 'sse-owner@example.test', name: 'SSE Владелец', password: 'sse-pass-123' },
    })
    assert.equal(registered.status, 200)
    const upload = await owner.request('/api/models', {
      method: 'POST',
      json: { name: 'SSE модель', fileName: 'sse.stl', dataBase64: tinyBinaryStl().toString('base64') },
    })
    assert.equal(upload.status, 200)
    const modelId = upload.data.model.id
    const share = await owner.request(`/api/models/${modelId}/share`, { method: 'POST' })
    assert.equal(share.status, 200)
    const token = share.data.token

    const stream = await openSSE(`${base}/api/public/${token}/stream`, {
      'x-visitor-id': visitor,
      'sec-fetch-site': 'same-origin',
    })
    try {
      assert.equal(stream.response.status, 200)
      assert.ok(await stream.waitFor((frame) => frame.kind === 'connected'))
      const deleted = await browserFetch(`${base}/api/public/${token}/delete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-visitor-id': visitor },
        body: JSON.stringify({ visitorId: visitor }),
      })
      assert.equal(deleted.status, 200)
      assert.equal((await deleted.json()).ok, true)
      assert.equal(await stream.waitClosed(3000), true)
    } finally {
      stream.close()
    }
  })

  await t.test('public download watermark and download event', async () => {
    const visitor = 'download-visitor-0001'
    const owner = createClient(base)
    const registered = await owner.request('/api/auth/register', {
      method: 'POST',
      json: { email: 'download-owner@example.test', name: 'Скачивание', password: 'download-pass-123' },
    })
    assert.equal(registered.status, 200)
    const original = binaryStlWithPayload()
    const upload = await owner.request('/api/models', {
      method: 'POST',
      json: { name: 'Модель для скачивания', fileName: 'ring.stl', dataBase64: original.toString('base64') },
    })
    assert.equal(upload.status, 200)
    const modelId = upload.data.model.id
    const share = await owner.request(`/api/models/${modelId}/share`, { method: 'POST' })
    assert.equal(share.status, 200)
    assert.equal(share.data.shareDownloadsDisabled, false)
    const token = share.data.token

    const download = await browserFetch(`${base}/api/public/${token}/model?download=1&shrinkPct=4`, {
      headers: { 'x-visitor-id': visitor },
    })
    assert.equal(download.status, 200)
    assert.match(download.headers.get('content-disposition') || '', /^attachment;/)
    const downloadId = download.headers.get('x-jewelcast-download-id') || ''
    assert.match(downloadId, /^[a-f0-9]{12}$/)
    const bytes = Buffer.from(await download.arrayBuffer())
    assert.equal(bytes.length, original.length)
    const header = bytes.subarray(0, 80).toString('ascii').trim()
    assert.equal(
      header,
      `JewelCast STL | visitor:${visitor.slice(0, 16)} | link:${token.slice(0, 8)} | dl:${downloadId}`,
    )
    assert.deepEqual(bytes.subarray(80), original.subarray(80))

    const ownerModel = await owner.request(`/api/models/${modelId}`)
    assert.equal(ownerModel.status, 200)
    const downloadEvents = ownerModel.data.model.events.filter((event) => event.type === 'download-model')
    assert.equal(downloadEvents.length, 1)
    const downloadEvent = downloadEvents[0]
    assert.equal(downloadEvent.visitorId, visitor)
    assert.equal(downloadEvent.meta?.shrinkPct, 4)
  })
})

test('registration 2FA: reset password requires fresh login and preserves 2FA', async (t) => {
  const server = await startServer({
    REGISTRATION_2FA_REQUIRED: '1',
    ADMIN_EMAILS: '',
    ADMIN_2FA_REQUIRED: '0',
  })
  t.after(() => server.stop())
  const { base } = server
  const email = 'reg2fa@example.test'

  const client = createClient(base)
  const registered = await client.request('/api/auth/register', {
    method: 'POST',
    json: { email, name: 'Двухфакторный', password: 'old-pass-123' },
  })
  assert.equal(registered.status, 200)
  assert.equal(registered.data.registrationVerificationRequired, true)
  assert.match(registered.data.pendingToken, /^[a-f0-9]{64}$/)
  assert.equal((await client.request('/api/me')).data.user, null)

  const code = await waitForEmailCode(
    server,
    email,
    'JewelCast — подтверждение регистрации',
    /Код для завершения регистрации в JewelCast: (\d{6})/,
  )
  assert.ok(code)
  const verified = await client.request('/api/auth/register/verify', {
    method: 'POST',
    json: { pendingToken: registered.data.pendingToken, code },
  })
  assert.equal(verified.status, 200)
  assert.equal(verified.data.user.email, email)
  assert.equal(verified.data.user.emailVerified, true)
  assert.equal(verified.data.user.twoFactorEnabled, true)
  assert.equal((await client.request('/api/me')).data.user.email, email)
  assert.equal((await client.request('/api/me')).data.user.twoFactorEnabled, true)

  const logout = await client.request('/api/auth/logout', { method: 'POST' })
  assert.equal(logout.status, 200)
  assert.equal((await client.request('/api/me')).data.user, null)

  const forgot = await createClient(base).request('/api/auth/forgot-password', {
    method: 'POST',
    json: { email },
  })
  assert.equal(forgot.status, 200)
  const resetToken = await waitForEmailToken(server, email, 'reset-password')
  assert.match(resetToken, /^[a-f0-9]{64}$/)

  const resetClient = createClient(base)
  const reset = await resetClient.request('/api/auth/reset-password', {
    method: 'POST',
    json: { token: resetToken, password: 'new-pass-456' },
  })
  assert.equal(reset.status, 200)
  assert.equal(reset.data.ok, true)
  assert.equal(reset.data.requiresLogin, true)
  assert.equal(reset.data.user, undefined)
  assert.equal(
    reset.setCookie.some((raw) => raw.startsWith('jc_sid=') && !raw.startsWith('jc_sid=;')),
    false,
  )
  assert.equal((await resetClient.request('/api/me')).data.user, null)

  const reused = await createClient(base).request('/api/auth/reset-password', {
    method: 'POST',
    json: { token: resetToken, password: 'new-pass-789' },
  })
  assert.equal(reused.status, 400)
  assert.equal(reused.data.error, 'bad_token')

  const oldLogin = await createClient(base).request('/api/auth/login', {
    method: 'POST',
    json: { email, password: 'old-pass-123' },
  })
  assert.equal(oldLogin.status, 401)

  const newLoginClient = createClient(base)
  const newLogin = await newLoginClient.request('/api/auth/login', {
    method: 'POST',
    json: { email, password: 'new-pass-456' },
  })
  assert.equal(newLogin.status, 200)
  assert.equal(newLogin.data.twoFactorRequired, true)
  assert.equal(newLogin.data.method, 'email')
  assert.match(newLogin.data.challengeToken, /^[a-f0-9]{64}$/)
  assert.equal((await newLoginClient.request('/api/me')).data.user, null)

  const loginCode = await waitForEmailCode(server, email, 'JewelCast — код для входа', /Код: (\d{6})/)
  assert.ok(loginCode)
  const twoFactor = await newLoginClient.request('/api/auth/2fa', {
    method: 'POST',
    json: { challengeToken: newLogin.data.challengeToken, code: loginCode },
  })
  assert.equal(twoFactor.status, 200)
  assert.equal(twoFactor.data.user.email, email)
  assert.equal((await newLoginClient.request('/api/me')).data.user.email, email)
})

test('legacy model portfolio tokens are removed on startup', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jewelcast-legacy-'))
  fs.mkdirSync(path.join(dataDir, 'uploads'), { recursive: true })
  const now = new Date().toISOString()
  const legacyPortfolioToken = 'legacyportfolio0000000000000000000000'
  const legacyModel = {
    id: 'legacy-model',
    ownerId: 'legacy-owner',
    ownerName: 'Legacy',
    name: 'Legacy',
    fileName: 'legacy.stl',
    storedName: 'legacy.stl',
    size: 134,
    stats: { volume: 1, polygons: 1, bbox: { x: 1, y: 1, z: 1 } },
    meshCheck: { isWatertight: true, openEdges: 0, totalEdges: 3 },
    smoothing: true,
    parts: [],
    stones: null,
    stonesTable: [],
    thumbnail: null,
    shareToken: 'legacy-share-token-00000000000000000000',
    shareRevokedAt: null,
    shareExpiresAt: null,
    sharePasswordSalt: null,
    sharePasswordHash: null,
    shareDownloadsDisabled: true,
    portfolioToken: legacyPortfolioToken,
    portfolioVisible: true,
    createdAt: now,
    updatedAt: now,
    comments: [],
    events: [],
    visitors: {},
    deletedFor: {},
    deletedAt: null,
  }
  fs.writeFileSync(path.join(dataDir, 'db.json'), JSON.stringify({
    users: [],
    sessions: {},
    models: [legacyModel],
    auditLog: [],
    pendingUploads: {},
    securityMigration: { ownerVerificationDone: true },
  }))
  const server = await startServer({
    ADMIN_EMAILS: '',
    REGISTRATION_2FA_REQUIRED: '0',
    ADMIN_2FA_REQUIRED: '0',
  }, dataDir)
  t.after(() => server.stop())

  const response = await browserFetch(`${server.base}/api/public/${legacyPortfolioToken}`, {
    headers: { 'x-visitor-id': 'legacy-visitor-0001' },
  })
  assert.equal(response.status, 404)

  const migrated = JSON.parse(fs.readFileSync(path.join(dataDir, 'db.json'), 'utf8'))
  const migratedModel = migrated.models.find((model) => model.id === 'legacy-model')
  assert.ok(migratedModel)
  assert.equal(Object.hasOwn(migratedModel, 'portfolioToken'), false)
  assert.equal(migratedModel.portfolioVisible, false)
  assert.equal(migratedModel.shareToken, legacyModel.shareToken)
})

test('TOTP replay protection uses last used step', () => {
  const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'
  const code = generateTotp(secret)
  const first = verifyUserTwoFactor({ twoFactorSecret: secret }, code)
  assert.equal(first.ok, true)
  assert.equal(first.kind, 'totp')
  assert.ok(Number.isInteger(first.step))
  const replay = verifyUserTwoFactor({ twoFactorSecret: secret, twoFactorLastUsedStep: first.step }, code)
  assert.equal(replay.ok, false)
  assert.equal(replay.replay, true)
  const nextCode = generateTotp(secret, { timestamp: (first.step + 1) * 30_000 })
  const next = verifyUserTwoFactor({ twoFactorSecret: secret, twoFactorLastUsedStep: first.step }, nextCode)
  assert.equal(next.ok, true)
  assert.equal(next.step, first.step + 1)
})
