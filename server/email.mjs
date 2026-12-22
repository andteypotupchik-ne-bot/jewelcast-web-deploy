import nodemailer from 'nodemailer'
import { getAppUrl } from './telegram.mjs'

function isEmailDisabled() {
  const value = String(process.env.EMAIL_ENABLED ?? '').trim().toLowerCase()
  return value === 'false' || value === '0' || value === 'off'
}

function envFlag(name, fallback) {
  const value = String(process.env[name] ?? '').trim().toLowerCase()
  if (!value) return fallback
  if (value === '1' || value === 'true' || value === 'yes' || value === 'on') return true
  if (value === '0' || value === 'false' || value === 'no' || value === 'off') return false
  return fallback
}

export function isSmtpConfigured() {
  return Boolean(
    String(process.env.SMTP_HOST || '').trim()
    && String(process.env.SMTP_USER || '').trim()
    && process.env.SMTP_PASS
    && String(process.env.EMAIL_FROM || '').trim(),
  )
}

export function isResendConfigured() {
  return Boolean(process.env.RESEND_API_KEY && String(process.env.EMAIL_FROM || '').trim())
}

export function isEmailProviderConfigured() {
  return isSmtpConfigured() || isResendConfigured()
}

function isProductionLikeDeploy() {
  return process.env.NODE_ENV === 'production'
    || Boolean(process.env.RENDER)
    || Boolean(process.env.RENDER_EXTERNAL_URL)
}

function isDevEmailLoggingAllowed() {
  return process.env.EMAIL_DEV_MODE === '1' && !isProductionLikeDeploy()
}

export function canDeliverEmail() {
  if (isEmailDisabled()) return false
  if (isEmailProviderConfigured()) return true
  // Печать писем с токенами в лог разрешена только при явном EMAIL_DEV_MODE=1
  // и только вне production-like окружения.
  return isDevEmailLoggingAllowed()
}

export function getEmailAppUrl() {
  return getAppUrl()
}

let smtpTransport = null
let smtpTransportKey = ''

function getSmtpTransport() {
  const host = String(process.env.SMTP_HOST || '').trim()
  const port = Number(process.env.SMTP_PORT || 587) || 587
  const secure = envFlag('SMTP_SECURE', port === 465)
  const requireTLS = envFlag('SMTP_REQUIRE_TLS', !secure)
  const rejectUnauthorized = envFlag('SMTP_TLS_REJECT_UNAUTHORIZED', true)
  const user = String(process.env.SMTP_USER || '').trim()
  const pass = process.env.SMTP_PASS || ''
  const key = [host, port, secure, requireTLS, rejectUnauthorized, user, pass].join('\u0000')
  if (smtpTransport && smtpTransportKey === key) return smtpTransport
  if (smtpTransport) {
    try { smtpTransport.close() } catch { /* ignore */ }
  }
  smtpTransportKey = key
  smtpTransport = nodemailer.createTransport({
    host,
    port,
    secure,
    requireTLS,
    auth: { user, pass },
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
    tls: { rejectUnauthorized },
  })
  return smtpTransport
}

function cleanSubject(subject) {
  return String(subject || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 200)
}

export async function sendEmail({ to, subject, text, html }) {
  if (isEmailDisabled()) throw new Error('email_not_configured')
  if (isSmtpConfigured()) {
    try {
      await getSmtpTransport().sendMail({
        from: String(process.env.EMAIL_FROM || '').trim(),
        to,
        replyTo: String(process.env.EMAIL_REPLY_TO || process.env.SUPPORT_EMAIL || '').trim() || undefined,
        subject: cleanSubject(subject),
        text,
        html: html || undefined,
      })
      return { delivered: true, provider: 'smtp' }
    } catch (error) {
      const code = String(error?.code || error?.responseCode || '').replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 40)
      const response = String(error?.response || error?.message || '').replace(/\s+/g, ' ').slice(0, 200)
      throw new Error(`smtp_send_failed${code ? `_${code}` : ''}${response ? `: ${response}` : ''}`)
    }
  }
  if (isResendConfigured()) {
    const replyTo = String(process.env.EMAIL_REPLY_TO || process.env.SUPPORT_EMAIL || '').trim() || undefined
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: process.env.EMAIL_FROM,
        to: [to],
        ...(replyTo ? { reply_to: replyTo } : {}),
        subject: cleanSubject(subject),
        text,
        html: html || undefined,
      }),
      signal: AbortSignal.timeout(10_000),
    })
    if (!response.ok) {
      let detail = ''
      try {
        const data = await response.json()
        detail = data?.message || data?.error || ''
      } catch {
        detail = ''
      }
      throw new Error(`resend_http_${response.status}${detail ? `: ${String(detail).slice(0, 200)}` : ''}`)
    }
    return { delivered: true, provider: 'resend' }
  }
  if (canDeliverEmail()) {
    // Локальная разработка/тесты: письмо печатается в лог сервера вместо отправки
    console.log(`[email:dev] to=${to} subject=${subject}\n${text}`)
    return { delivered: false, dev: true }
  }
  throw new Error('email_not_configured')
}
