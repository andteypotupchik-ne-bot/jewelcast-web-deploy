import test from 'node:test'
import assert from 'node:assert/strict'
import {
  canDeliverEmail,
  isEmailProviderConfigured,
  isResendConfigured,
  isSmtpConfigured,
} from '../server/email.mjs'

function withEnv(overrides, fn) {
  const previous = {}
  for (const key of Object.keys(overrides)) {
    previous[key] = process.env[key]
    if (overrides[key] === undefined) delete process.env[key]
    else process.env[key] = overrides[key]
  }
  try {
    return fn()
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}

test('email provider: SMTP has priority over Resend and enables delivery', () => {
  withEnv({
    NODE_ENV: 'production',
    EMAIL_ENABLED: undefined,
    SMTP_HOST: 'mail.example.test',
    SMTP_USER: 'no-reply@example.test',
    SMTP_PASS: 'test-password',
    EMAIL_FROM: 'JewelCast <no-reply@example.test>',
    RESEND_API_KEY: 're_test_key',
  }, () => {
    assert.equal(isSmtpConfigured(), true)
    assert.equal(isResendConfigured(), true)
    assert.equal(isEmailProviderConfigured(), true)
    assert.equal(canDeliverEmail(), true)
  })
})

test('email provider: Resend works when SMTP is not configured', () => {
  withEnv({
    NODE_ENV: 'production',
    EMAIL_ENABLED: undefined,
    SMTP_HOST: undefined,
    SMTP_USER: undefined,
    SMTP_PASS: undefined,
    EMAIL_FROM: 'JewelCast <no-reply@example.test>',
    RESEND_API_KEY: 're_test_key',
  }, () => {
    assert.equal(isSmtpConfigured(), false)
    assert.equal(isResendConfigured(), true)
    assert.equal(canDeliverEmail(), true)
  })
})

test('email provider: disabled flag wins and production does not fall back to dev logging', () => {
  withEnv({
    NODE_ENV: 'production',
    EMAIL_ENABLED: 'false',
    SMTP_HOST: 'mail.example.test',
    SMTP_USER: 'no-reply@example.test',
    SMTP_PASS: 'test-password',
    EMAIL_FROM: 'JewelCast <no-reply@example.test>',
    EMAIL_DEV_MODE: '1',
  }, () => {
    assert.equal(isEmailProviderConfigured(), true)
    assert.equal(canDeliverEmail(), false)
  })
  withEnv({
    NODE_ENV: 'production',
    EMAIL_ENABLED: undefined,
    SMTP_HOST: undefined,
    SMTP_USER: undefined,
    SMTP_PASS: undefined,
    EMAIL_FROM: undefined,
    RESEND_API_KEY: undefined,
    EMAIL_DEV_MODE: '1',
  }, () => {
    assert.equal(isEmailProviderConfigured(), false)
    assert.equal(canDeliverEmail(), false)
  })
})
