import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import {
  buildCommentNotification,
  buildNoEditsNotification,
  buildRequest3dNotification,
  buildPasswordNotification,
  buildLinkSettingsMessage,
  buildModelListMessage,
  buildPasswordListMessage,
  decodeSketchImage,
  escapeHtml,
  sendTelegramPhoto,
} from '../server/telegram.mjs'

test('escapeHtml escapes Telegram HTML special characters', () => {
  assert.equal(escapeHtml('<b>Клиент & "тест"</b>'), '&lt;b&gt;Клиент &amp; "тест"&lt;/b&gt;')
})

test('comment notification escapes user content and adds model buttons', () => {
  const built = buildCommentNotification({
    model: { id: 'model-1', name: 'Кольцо <script>', shareToken: 'tok123', shareRevokedAt: null },
    comment: { text: '<b>сделай</b> & проверь', authorName: 'Гость 1' },
    visitorLabel: 'Гость 7',
    appUrl: 'https://example.com/',
  })
  assert.ok(built.html.includes('Гость 7'))
  assert.ok(built.html.includes('Кольцо &lt;script&gt;'))
  assert.ok(built.html.includes('&lt;b&gt;сделай&lt;/b&gt; &amp; проверь'))
  assert.ok(!built.html.includes('<script>'))
  assert.equal(built.modelUrl, 'https://example.com/#/model/model-1')
  assert.equal(built.publicUrl, 'https://example.com/v/tok123')
  const flat = JSON.stringify(built.replyMarkup)
  assert.ok(flat.includes('https://example.com/#/model/model-1'))
  assert.ok(flat.includes('https://example.com/v/tok123'))
})

test('comment notification handles empty text and revoked links', () => {
  const built = buildCommentNotification({
    model: { id: 'm2', name: 'Кафф', shareToken: 'tok', shareRevokedAt: '2026-01-01' },
    comment: { text: '   ' },
    visitorLabel: 'Гость 2',
    appUrl: 'https://example.com',
  })
  assert.ok(built.html.includes('Без текста'))
  assert.equal(built.publicUrl, null)
  assert.ok(!JSON.stringify(built.replyMarkup).includes('/v/'))
})

test('comment notification truncates long text', () => {
  const built = buildCommentNotification({
    model: { id: 'm3', name: 'Модель' },
    comment: { text: 'x'.repeat(1000) },
    visitorLabel: 'Гость 1',
    appUrl: 'https://example.com',
  })
  assert.ok(built.html.includes('x'.repeat(600)))
  assert.ok(!built.html.includes('x'.repeat(601)))
})

test('comment notification builds a safe photo caption for sketches', () => {
  const built = buildCommentNotification({
    model: { id: 'm4', name: 'Кольцо <b>' },
    comment: { text: '&'.repeat(2000), sketch: 'data:image/png;base64,iVBORw0KGgo=' },
    visitorLabel: 'Гость <5>',
    appUrl: 'https://example.com',
  })
  assert.ok(built.photoCaption.includes('Новая правка с рисунком'))
  assert.ok(built.photoCaption.includes('&lt;b&gt;'))
  assert.ok(built.photoCaption.includes('&lt;5&gt;'))
  assert.ok(!built.photoCaption.includes('Кольцо <b>'))
  assert.ok(built.photoCaption.length <= 1024)
})

test('decodeSketchImage accepts only raster data URLs', () => {
  const photo = decodeSketchImage(`data:image/jpeg;base64,${Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]).toString('base64')}`)
  assert.ok(photo)
  assert.equal(photo.mime, 'image/jpeg')
  assert.equal(photo.ext, 'jpg')
  assert.deepEqual([...photo.buffer], [0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4])
  assert.equal(decodeSketchImage('data:image/svg+xml;base64,PHN2Zz4='), null)
  assert.equal(decodeSketchImage('javascript:alert(1)'), null)
  assert.equal(decodeSketchImage(null), null)
})

test('no-edits notification escapes content and adds buttons', () => {
  const built = buildNoEditsNotification({
    model: { id: 'model-9', name: 'Серьги <script>', shareToken: 'tok9', shareRevokedAt: null },
    visitorLabel: 'Гость <7>',
    appUrl: 'https://example.com/',
  })
  assert.ok(built.html.includes('Правки не нужны'))
  assert.ok(built.html.includes('Всё готово'))
  assert.ok(built.html.includes('Ссылка закрыта'))
  assert.ok(built.html.includes('новую ссылку'))
  assert.ok(built.html.includes('Серьги &lt;script&gt;'))
  assert.ok(built.html.includes('Гость &lt;7&gt;'))
  assert.ok(!built.html.includes('<script>'))
  const flat = JSON.stringify(built.replyMarkup)
  assert.ok(flat.includes('https://example.com/#/model/model-9'))
  assert.ok(flat.includes('https://example.com/v/tok9'))
})

test('comment notification compacts overlong escaped text before Telegram limit', () => {
  const built = buildCommentNotification({
    model: { id: 'm5', name: '&'.repeat(200) },
    comment: { text: '&'.repeat(2000) },
    visitorLabel: '&'.repeat(200),
    appUrl: 'https://example.com',
  })
  assert.ok(built.html.length <= 4000)
  assert.ok(built.html.includes('…'))
  assert.ok(!built.html.includes('&amp;amp;'))
})

test('request-3d notification has one-tap mode switch, password and settings controls', () => {
  const built = buildRequest3dNotification({
    model: {
      id: 'model-42',
      name: 'Кольцо <script>',
      shareToken: 'tok42',
      shareRevokedAt: null,
      shareStrictMode: true,
      sharePasswordHash: 'hash',
      sharePasswordValue: 'One-Time-1234',
      sharePasswordOneTime: true,
    },
    visitorLabel: 'Гость <7>',
    appUrl: 'https://example.com/',
  })
  assert.ok(built.html.includes('3D-правки'))
  assert.ok(built.html.includes('Кольцо &lt;script&gt;'))
  assert.ok(built.html.includes('Гость &lt;7&gt;'))
  assert.ok(!built.html.includes('<script>'))
  const flat = JSON.stringify(built.replyMarkup)
  assert.ok(flat.includes('"callback_data":"mode:off:model-42"'))
  assert.ok(flat.includes('"callback_data":"pw:show:model-42"'))
  assert.ok(flat.includes('"callback_data":"info:model-42"'))
  assert.ok(flat.includes('https://example.com/#/model/model-42'))
  assert.ok(flat.includes('https://example.com/v/tok42'))
  const callbacks = built.replyMarkup.inline_keyboard.flat().map((button) => button.callback_data).filter(Boolean)
  assert.ok(callbacks.every((value) => Buffer.byteLength(value, 'utf8') <= 64))
})

test('password notifications include new password for rotation and hide it when removed', () => {
  const model = {
    id: 'model-7',
    name: 'Печатка &amp; кольцо',
    shareToken: 'tok7',
    shareRevokedAt: null,
    shareStrictMode: false,
    sharePasswordHash: 'hash',
    sharePasswordValue: '<New-Pass-9>',
    sharePasswordOneTime: true,
  }
  const used = buildPasswordNotification({ model, password: '<New-Pass-9>', reason: 'used', appUrl: 'https://example.com' })
  assert.ok(used.html.includes('Одноразовый пароль использован'))
  assert.ok(used.html.includes('&lt;New-Pass-9&gt;'))
  assert.ok(!used.html.includes('<New-Pass-9>'))
  assert.ok(used.html.includes('одноразов'))
  const usedFlat = JSON.stringify(used.replyMarkup)
  assert.ok(usedFlat.includes('"callback_data":"pw:new:model-7"'))
  assert.ok(usedFlat.includes('"callback_data":"pw:one:0:model-7"'))
  assert.ok(usedFlat.includes('"callback_data":"mode:on:model-7"'))

  const removed = buildPasswordNotification({
    model: { ...model, sharePasswordHash: null, sharePasswordValue: null, sharePasswordOneTime: false },
    password: '',
    reason: 'removed',
    appUrl: 'https://example.com',
  })
  assert.ok(removed.html.includes('Пароль снят'))
  assert.ok(!removed.html.includes('New-Pass-9'))
  const removedFlat = JSON.stringify(removed.replyMarkup)
  assert.ok(removedFlat.includes('"callback_data":"mode:on:model-7"'))
  assert.ok(!removedFlat.includes('pw:new:'))
})

test('link settings, model list and password list messages expose controls safely', () => {
  const model = {
    id: 'model-9',
    name: 'Серьги <b>',
    shareToken: 'tok9',
    shareRevokedAt: null,
    shareStrictMode: true,
    shareDownloadsDisabled: true,
    shareExpiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
    sharePasswordHash: 'hash',
    sharePasswordValue: 'p<&>',
    sharePasswordOneTime: true,
  }
  const card = buildLinkSettingsMessage({ model, appUrl: 'https://example.com' })
  assert.ok(card.html.includes('Серьги &lt;b&gt;'))
  assert.ok(card.html.includes('p&lt;&amp;&gt;'))
  assert.ok(card.html.includes('защищённый 2D'))
  assert.ok(card.html.includes('одноразовый'))
  const cardFlat = JSON.stringify(card.replyMarkup)
  assert.ok(cardFlat.includes('"callback_data":"mode:off:model-9"'))
  assert.ok(cardFlat.includes('"callback_data":"pw:new:model-9"'))
  assert.ok(cardFlat.includes('"callback_data":"pw:one:0:model-9"'))

  const list = buildModelListMessage({ models: [model, { id: 'm2', name: 'Без ссылки' }] })
  assert.ok(list.html.includes('Режим 3D / 2D'))
  const listButtons = list.replyMarkup.inline_keyboard.flat()
  assert.equal(listButtons.length, 2)
  assert.equal(listButtons[0].callback_data, 'info:model-9')
  assert.ok(listButtons[0].text.includes('2D'))
  assert.equal(listButtons[1].callback_data, 'info:m2')
  assert.ok(listButtons[1].text.includes('без ссылки'))

  const passwords = buildPasswordListMessage({ models: [model] })
  assert.ok(passwords.html.includes('p&lt;&amp;&gt;'))
  assert.ok(passwords.html.includes('одноразовый'))
  assert.equal(passwords.replyMarkup.inline_keyboard[0][0].callback_data, 'info:model-9')
})

test('sendTelegramPhoto uploads multipart photo with caption', async (t) => {
  const requests = []
  const server = http.createServer((req, res) => {
    const chunks = []
    req.on('data', (chunk) => chunks.push(chunk))
    req.on('end', () => {
      requests.push({
        url: req.url,
        contentType: req.headers['content-type'] || '',
        body: Buffer.concat(chunks).toString('latin1'),
      })
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ ok: true, result: { message_id: 7 } }))
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const prevToken = process.env.TELEGRAM_BOT_TOKEN
  const prevBase = process.env.TELEGRAM_API_BASE
  t.after(() => {
    server.close()
    if (prevToken === undefined) delete process.env.TELEGRAM_BOT_TOKEN
    else process.env.TELEGRAM_BOT_TOKEN = prevToken
    if (prevBase === undefined) delete process.env.TELEGRAM_API_BASE
    else process.env.TELEGRAM_API_BASE = prevBase
  })
  process.env.TELEGRAM_BOT_TOKEN = '123:test'
  process.env.TELEGRAM_API_BASE = `http://127.0.0.1:${server.address().port}`

  const photo = decodeSketchImage('data:image/jpeg;base64,/9j/4AAQ')
  assert.ok(photo)
  const result = await sendTelegramPhoto('42', 'caption <b>ok</b>', photo, { replyMarkup: { inline_keyboard: [] } })
  assert.equal(result.message_id, 7)
  assert.equal(requests.length, 1)
  assert.equal(requests[0].url, '/bot123:test/sendPhoto')
  assert.match(requests[0].contentType, /^multipart\/form-data; boundary=/)
  assert.ok(requests[0].body.includes('name="chat_id"'))
  assert.ok(requests[0].body.includes('\r\n\r\n42\r\n'))
  assert.ok(requests[0].body.includes('name="caption"'))
  assert.ok(requests[0].body.includes('caption <b>ok</b>'))
  assert.ok(requests[0].body.includes('filename="sketch.jpg"'))
})
