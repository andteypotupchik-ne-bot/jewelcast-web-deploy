import test from 'node:test'
import assert from 'node:assert/strict'
import {
  collectLinkExpiryNotices,
  linkExpiryKey,
  markLinkExpiryNotified,
} from '../server/reminders.mjs'
import { buildLinkExpiryNotification } from '../server/telegram.mjs'
import { crc32, sanitizeArchiveFileName } from '../server/archive.mjs'

const HOUR = 60 * 60 * 1000
const NOW = Date.parse('2026-05-01T12:00:00.000Z')

function modelAt(expiresOffsetMs, extra = {}) {
  const expiresAt = new Date(NOW + expiresOffsetMs).toISOString()
  return {
    id: `m-${expiresOffsetMs}`,
    name: 'Кольцо',
    shareToken: 'token-a',
    shareExpiresAt: expiresAt,
    ...extra,
  }
}

test('collectLinkExpiryNotices reminds once within 24h before expiry', () => {
  const soon = modelAt(5 * HOUR)
  const far = modelAt(48 * HOUR)
  const noExpiry = { ...modelAt(2 * HOUR), shareExpiresAt: null }
  const revoked = modelAt(2 * HOUR, { shareRevokedAt: new Date(NOW).toISOString() })
  const finished = modelAt(2 * HOUR, { shareFinishedAt: new Date(NOW).toISOString() })
  const deleted = modelAt(2 * HOUR, { deletedAt: new Date(NOW).toISOString() })
  const notices = collectLinkExpiryNotices([soon, far, noExpiry, revoked, finished, deleted], { now: NOW })
  assert.equal(notices.length, 1)
  assert.equal(notices[0].model, soon)
  assert.equal(notices[0].kind, 'expiring')
  assert.equal(notices[0].hoursLeft, 5)
  assert.equal(notices[0].key, linkExpiryKey(soon))

  // Повторно то же напоминание не отправляем, пока не истечёт срок или не сменится токен.
  assert.equal(markLinkExpiryNotified(soon, notices[0]), true)
  assert.equal(soon.shareExpiryRemindedFor, notices[0].key)
  assert.equal(collectLinkExpiryNotices([soon], { now: NOW }).length, 0)
  const replacedToken = { ...soon, shareToken: 'token-b' }
  assert.equal(collectLinkExpiryNotices([replacedToken], { now: NOW }).length, 1)
})

test('collectLinkExpiryNotices reports expired links once and skips old or inactive ones', () => {
  const justExpired = modelAt(-3 * HOUR)
  const oldExpired = modelAt(-8 * 24 * HOUR)
  const alreadyNotified = modelAt(-1 * HOUR)
  const key = linkExpiryKey(alreadyNotified)
  alreadyNotified.shareExpiredNotifiedFor = key
  const revokedAfterExpiry = modelAt(-2 * HOUR, { shareRevokedAt: new Date(NOW - HOUR).toISOString() })
  const notices = collectLinkExpiryNotices([justExpired, oldExpired, alreadyNotified, revokedAfterExpiry], { now: NOW })
  assert.equal(notices.length, 1)
  assert.equal(notices[0].model, justExpired)
  assert.equal(notices[0].kind, 'expired')
  assert.equal(notices[0].hoursAgo, 3)

  assert.equal(markLinkExpiryNotified(justExpired, notices[0]), true)
  assert.equal(justExpired.shareExpiredNotifiedFor, notices[0].key)
  assert.equal(collectLinkExpiryNotices([justExpired], { now: NOW }).length, 0)
})

test('collectLinkExpiryNotices respects custom reminder window', () => {
  const model = modelAt(40 * HOUR)
  assert.equal(collectLinkExpiryNotices([model], { now: NOW }).length, 0)
  assert.equal(collectLinkExpiryNotices([model], { now: NOW, reminderHours: 48 }).length, 1)
})

test('link expiry notifications escape content and build a model button', () => {
  const model = { id: 'model-1', name: 'Кольцо <script>', shareExpiresAt: new Date(NOW + HOUR).toISOString() }
  const expiring = buildLinkExpiryNotification({
    model,
    kind: 'expiring',
    hoursLeft: 5,
    appUrl: 'https://example.com/',
  })
  assert.ok(expiring.html.includes('Ссылка скоро истекает'))
  assert.ok(expiring.html.includes('Кольцо &lt;script&gt;'))
  assert.ok(expiring.html.includes('5 ч.'))
  assert.ok(!expiring.html.includes('<script>'))
  assert.equal(expiring.modelUrl, 'https://example.com/#/model/model-1')
  assert.ok(JSON.stringify(expiring.replyMarkup).includes('https://example.com/#/model/model-1'))

  const expired = buildLinkExpiryNotification({
    model: { id: 'model-2', name: 'Серьги & кольцо' },
    kind: 'expired',
    hoursAgo: 26,
    appUrl: 'https://example.com',
  })
  assert.ok(expired.html.includes('Срок ссылки истёк'))
  assert.ok(expired.html.includes('Серьги &amp; кольцо'))
  assert.ok(expired.html.includes('1 дн. назад'))
})

test('archive helpers: CRC32 and safe file names', () => {
  assert.equal(crc32(Buffer.from('123456789')), 0xcbf43926)
  assert.equal(sanitizeArchiveFileName('qa ring.stl'), 'qa ring.stl')
  assert.equal(sanitizeArchiveFileName('../../etc/passwd'), '_.._etc_passwd')
  assert.equal(sanitizeArchiveFileName('a/b\\c:d*e?.stl'), 'a_b_c_d_e_.stl')
  assert.equal(sanitizeArchiveFileName('   ', 'model.stl'), 'model.stl')
  assert.equal(sanitizeArchiveFileName('x'.repeat(200) + '.stl').length, 120)
  assert.match(sanitizeArchiveFileName('x'.repeat(200) + '.stl'), /\.stl$/)
})
