import test from 'node:test'
import assert from 'node:assert/strict'
import { buildCommentNotification, escapeHtml } from '../server/telegram.js'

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
  assert.equal(built.publicUrl, 'https://example.com/#/v/tok123')
  const flat = JSON.stringify(built.replyMarkup)
  assert.ok(flat.includes('https://example.com/#/model/model-1'))
  assert.ok(flat.includes('https://example.com/#/v/tok123'))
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
  assert.ok(!JSON.stringify(built.replyMarkup).includes('#/v/'))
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
