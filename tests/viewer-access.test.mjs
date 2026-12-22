import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createLinkUnlockToken,
  verifyLinkUnlockToken,
  linkUnlockCookieName,
  viewerPasswordTag,
  createViewerSession,
  verifyViewerSession,
} from '../server/viewer.mjs'

const PASSWORD = { passwordSalt: 'salt-1', passwordHash: 'a'.repeat(64) }

test('link unlock token verifies before expiry and rejects expiry, tampering and password change', () => {
  const now = 1_800_000_000_000
  const created = createLinkUnlockToken('share-token-1', { ...PASSWORD, now, ttlMs: 60_000 })
  assert.ok(created)
  assert.equal(created.name, linkUnlockCookieName('share-token-1'))
  assert.match(created.token, /^\d{9,12}\.[a-f0-9]{64}$/)
  assert.equal(created.maxAgeSec, 60)
  assert.equal(verifyLinkUnlockToken(created.token, 'share-token-1', { ...PASSWORD, now: now + 30_000 }), true)
  assert.equal(verifyLinkUnlockToken(created.token, 'share-token-1', { ...PASSWORD, now: now + 60_001 }), false)
  assert.equal(verifyLinkUnlockToken(created.token, 'share-token-2', { ...PASSWORD, now: now + 1000 }), false)
  assert.equal(verifyLinkUnlockToken(`${created.token}x`, 'share-token-1', { ...PASSWORD, now: now + 1000 }), false)
  assert.equal(verifyLinkUnlockToken(created.token, 'share-token-1', { ...PASSWORD, passwordHash: 'b'.repeat(64), now: now + 1000 }), false)
  assert.equal(verifyLinkUnlockToken(created.token, 'share-token-1', { passwordSalt: '', passwordHash: '', now: now + 1000 }), false)
  assert.equal(createLinkUnlockToken('share-token-1', { passwordSalt: '', passwordHash: '' }), null)
})

test('viewer session is bound to the password tag', () => {
  const tag = viewerPasswordTag(PASSWORD.passwordSalt, PASSWORD.passwordHash)
  assert.match(tag, /^[a-f0-9]{64}$/)
  assert.equal(viewerPasswordTag('', ''), '')
  const token = createViewerSession({
    modelId: 'model-1',
    accessToken: 'share-token-1',
    visitorId: 'visitor-1',
    userAgent: 'test-agent',
    kind: 'model',
    cookieSecret: 'cookie-secret',
    passwordTag: tag,
  })
  const base = {
    modelId: 'model-1',
    accessToken: 'share-token-1',
    visitorId: 'visitor-1',
    userAgent: 'test-agent',
    kind: 'model',
    cookieSecret: 'cookie-secret',
    passwordTag: tag,
  }
  // Неверный тег (например, после смены пароля) не должен проходить проверку.
  assert.equal(verifyViewerSession(token, { ...base, passwordTag: viewerPasswordTag('salt-1', 'b'.repeat(64)) }), false)
  assert.equal(verifyViewerSession(token, { ...base, passwordTag: '' }), false)
  assert.equal(verifyViewerSession(token, base), true)
  assert.equal(verifyViewerSession(token, { ...base, consume: true }), true)
  assert.equal(verifyViewerSession(token, base), false)
})
