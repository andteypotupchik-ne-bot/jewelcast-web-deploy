const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS

export const DEFAULT_LINK_EXPIRY_REMINDER_HOURS = 24
export const DEFAULT_LINK_EXPIRED_MAX_AGE_DAYS = 7

export function linkExpiryKey(model) {
  const token = String(model?.shareToken || '')
  const expiresAt = String(model?.shareExpiresAt || '')
  if (!token || !expiresAt) return ''
  return `${token}|${expiresAt}`
}

// Находит ссылки, по которым пора отправить владельцу напоминание:
// - за N часов до истечения (по умолчанию 24 ч) — один раз на пару токен+срок;
// - сразу после истечения (в пределах 7 дней) — один раз на пару токен+срок.
// Отозванные, закрытые клиентом и удалённые модели пропускаются.
export function collectLinkExpiryNotices(models, options = {}) {
  const nowRaw = Number(options.now)
  const now = Number.isFinite(nowRaw) ? nowRaw : Date.now()
  const hours = Number(options.reminderHours)
  const reminderHours = Number.isFinite(hours) && hours > 0 ? hours : DEFAULT_LINK_EXPIRY_REMINDER_HOURS
  const maxDaysRaw = Number(options.expiredMaxAgeDays)
  const maxDays = Number.isFinite(maxDaysRaw) && maxDaysRaw > 0 ? maxDaysRaw : DEFAULT_LINK_EXPIRED_MAX_AGE_DAYS
  const windowMs = reminderHours * HOUR_MS
  const expiredMaxAgeMs = maxDays * DAY_MS
  const notices = []

  for (const model of Array.isArray(models) ? models : []) {
    if (!model || model.deletedAt || model.shareRevokedAt || model.shareFinishedAt) continue
    const key = linkExpiryKey(model)
    if (!key) continue
    const expiresMs = new Date(model.shareExpiresAt).getTime()
    if (!Number.isFinite(expiresMs)) continue
    if (expiresMs > now) {
      const remaining = expiresMs - now
      if (remaining > windowMs) continue
      if (model.shareExpiryRemindedFor === key) continue
      notices.push({
        model,
        kind: 'expiring',
        key,
        expiresAt: model.shareExpiresAt,
        hoursLeft: Math.max(1, Math.ceil(remaining / HOUR_MS)),
      })
      continue
    }
    const elapsed = now - expiresMs
    if (elapsed > expiredMaxAgeMs) continue
    if (model.shareExpiredNotifiedFor === key) continue
    notices.push({
      model,
      kind: 'expired',
      key,
      expiresAt: model.shareExpiresAt,
      hoursAgo: Math.max(0, Math.floor(elapsed / HOUR_MS)),
    })
  }
  return notices
}

export function markLinkExpiryNotified(model, notice) {
  if (!model || !notice?.key) return false
  if (notice.kind === 'expiring') model.shareExpiryRemindedFor = notice.key
  else if (notice.kind === 'expired') model.shareExpiredNotifiedFor = notice.key
  else return false
  return true
}
