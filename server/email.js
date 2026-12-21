import { getAppUrl } from './telegram.js'

function isEmailDisabled() {
  const value = String(process.env.EMAIL_ENABLED ?? '').trim().toLowerCase()
  return value === 'false' || value === '0' || value === 'off'
}

export function isEmailProviderConfigured() {
  return Boolean(process.env.RESEND_API_KEY && process.env.EMAIL_FROM)
}

export function canDeliverEmail() {
  if (isEmailDisabled()) return false
  if (isEmailProviderConfigured()) return true
  // Dev-лог с токенами внутри писем запрещён в production, даже если забыли EMAIL_DEV_MODE=1
  if (process.env.EMAIL_DEV_MODE === '1' && process.env.NODE_ENV !== 'production') return true
  return process.env.NODE_ENV !== 'production'
}

export function getEmailAppUrl() {
  return getAppUrl()
}

export async function sendEmail({ to, subject, text, html }) {
  if (isEmailDisabled()) throw new Error('email_not_configured')
  if (isEmailProviderConfigured()) {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: process.env.EMAIL_FROM,
        to: [to],
        subject: String(subject || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 200),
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
    return { delivered: true }
  }
  if (canDeliverEmail()) {
    // Локальная разработка/тесты: письмо печатается в лог сервера вместо отправки
    console.log(`[email:dev] to=${to} subject=${subject}\n${text}`)
    return { delivered: false, dev: true }
  }
  throw new Error('email_not_configured')
}
