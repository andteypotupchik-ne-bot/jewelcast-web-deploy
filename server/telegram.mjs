import crypto from 'node:crypto'
import { logNotify, normalizeNotifyPrefs } from './db.mjs'

const DEV_APP_URL = `http://localhost:${Number(process.env.PORT) || 3001}`

let botUsername = process.env.TELEGRAM_BOT_USERNAME || ''
let botInfoPromise = null

function isProductionLikeDeploy() {
  return process.env.NODE_ENV === 'production'
    || Boolean(process.env.RENDER)
    || Boolean(process.env.RENDER_EXTERNAL_URL)
}

function envBoolean(name, fallback) {
  const raw = String(process.env[name] ?? '').trim().toLowerCase()
  if (!raw) return fallback
  if (['1', 'true', 'yes', 'on'].includes(raw)) return true
  if (['0', 'false', 'no', 'off'].includes(raw)) return false
  return fallback
}

let cachedWebhookSecret = ''

function derivedWebhookSecret() {
  if (cachedWebhookSecret) return cachedWebhookSecret
  const token = String(process.env.TELEGRAM_BOT_TOKEN || '')
  if (token) {
    cachedWebhookSecret = crypto.createHmac('sha256', token)
      .update('jewelcast-telegram-webhook')
      .digest('hex')
  } else {
    cachedWebhookSecret = crypto.randomBytes(24).toString('hex')
  }
  return cachedWebhookSecret
}

export function getTelegramWebhookSecret() {
  return process.env.TELEGRAM_WEBHOOK_SECRET || derivedWebhookSecret()
}

export function isTelegramConfigured() {
  return Boolean(process.env.TELEGRAM_BOT_TOKEN)
}

export function getTelegramBotUsername() {
  return botUsername
}

export function getAppUrl() {
  const raw = process.env.APP_URL || process.env.RENDER_EXTERNAL_URL
  if (raw) return String(raw).replace(/\/+$/, '')
  // Никаких боевых fallback-доменов: без APP_URL в production ссылки не строим.
  if (isProductionLikeDeploy()) return ''
  return DEV_APP_URL.replace(/\/+$/, '')
}

function telegramApiBase() {
  return String(process.env.TELEGRAM_API_BASE || 'https://api.telegram.org').replace(/\/+$/, '')
}

async function parseTelegramResponse(response) {
  let data = null
  try {
    data = await response.json()
  } catch {
    data = null
  }
  if (!response.ok || data?.ok === false) {
    throw new Error(data?.description || `telegram_http_${response.status}`)
  }
  return data?.result
}

async function telegramApi(method, payload = {}, timeoutMs = 10_000) {
  const token = process.env.TELEGRAM_BOT_TOKEN
  if (!token) throw new Error('telegram_not_configured')
  const response = await fetch(`${telegramApiBase()}/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(timeoutMs),
  })
  return parseTelegramResponse(response)
}

async function telegramApiForm(method, form, timeoutMs = 10_000) {
  const token = process.env.TELEGRAM_BOT_TOKEN
  if (!token) throw new Error('telegram_not_configured')
  const response = await fetch(`${telegramApiBase()}/bot${token}/${method}`, {
    method: 'POST',
    body: form,
    signal: AbortSignal.timeout(timeoutMs),
  })
  return parseTelegramResponse(response)
}

export async function ensureTelegramBotInfo(force = false) {
  if (!isTelegramConfigured()) return false
  if (botUsername && !force) return true
  if (!botInfoPromise || force) {
    botInfoPromise = telegramApi('getMe', {}, 6000)
      .then((me) => {
        if (me?.username) botUsername = String(me.username)
        return true
      })
      .catch((error) => {
        console.error('Telegram getMe failed:', error.message)
        return false
      })
      .finally(() => {
        botInfoPromise = null
      })
  }
  return botInfoPromise
}

export async function initTelegram() {
  if (!isTelegramConfigured()) return false
  try {
    await ensureTelegramBotInfo()
    const publicBase = process.env.APP_URL || process.env.RENDER_EXTERNAL_URL || ''
    const webhookUrl = process.env.TELEGRAM_WEBHOOK_URL
      || (publicBase ? `${publicBase.replace(/\/+$/, '')}/api/telegram/webhook` : '')
    if (webhookUrl && envBoolean('TELEGRAM_AUTO_WEBHOOK', true)) {
      await telegramApi('setWebhook', {
        url: webhookUrl,
        secret_token: getTelegramWebhookSecret(),
        allowed_updates: ['message'],
      })
      console.log(`Telegram: бот @${botUsername || '?'} подключён, вебхук установлен`)
    }
    return true
  } catch (error) {
    console.error('Telegram init failed:', error.message)
    return false
  }
}

export function getTelegramStatus(user) {
  return {
    configured: isTelegramConfigured(),
    botUsername,
    linked: Boolean(user?.telegramChatId),
  }
}

export async function sendTelegramMessage(chatId, html, options = {}) {
  if (!chatId) throw new Error('no_chat')
  return telegramApi('sendMessage', {
    chat_id: String(chatId),
    text: String(html).slice(0, 4096),
    parse_mode: 'HTML',
    disable_web_page_preview: true,
    ...(options.replyMarkup ? { reply_markup: options.replyMarkup } : {}),
  })
}

export function decodeSketchImage(sketch) {
  if (typeof sketch !== 'string') return null
  const match = /^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/]+={0,2})$/i.exec(sketch)
  if (!match) return null
  const buffer = Buffer.from(match[2], 'base64')
  if (!buffer.length || buffer.length > 2_000_000) return null
  const kind = match[1].toLowerCase()
  const ext = kind === 'jpeg' || kind === 'jpg' ? 'jpg' : kind
  const mime = kind === 'jpg' ? 'image/jpeg' : `image/${kind}`
  return { buffer, ext, mime }
}

export async function sendTelegramPhoto(chatId, caption, photo, options = {}) {
  if (!chatId) throw new Error('no_chat')
  if (!photo?.buffer?.length) throw new Error('bad_photo')
  const form = new FormData()
  form.append('chat_id', String(chatId))
  form.append('caption', String(caption).slice(0, 1024))
  form.append('parse_mode', 'HTML')
  if (options.replyMarkup) form.append('reply_markup', JSON.stringify(options.replyMarkup))
  form.append('photo', new Blob([photo.buffer], { type: photo.mime }), `sketch.${photo.ext}`)
  return telegramApiForm('sendPhoto', form, 15_000)
}

export function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
}

function clipEscaped(value, maxLength) {
  const raw = String(value ?? '')
  let out = ''
  for (const ch of raw) {
    const piece = ch === '&' ? '&amp;' : ch === '<' ? '&lt;' : ch === '>' ? '&gt;' : ch
    if (out.length + piece.length > maxLength - 1) return `${out}…`
    out += piece
  }
  return out
}

export function buildCommentNotification({ model, comment, visitorLabel, appUrl = getAppUrl() }) {
  const base = String(appUrl || getAppUrl() || '').replace(/\/+$/, '')
  const modelName = String(model?.name || 'Модель').slice(0, 160)
  const who = String(visitorLabel || comment?.authorName || 'Клиент').slice(0, 120)
  const rawText = String(comment?.text || '').trim()
  const textPreview = (rawText || 'Без текста — оставлена метка или рисунок на модели').slice(0, 600)
  const modelUrl = base ? `${base}/#/model/${encodeURIComponent(model.id)}` : ''
  const publicUrl = base && model.shareToken && !model.shareRevokedAt
    ? `${base}/v/${encodeURIComponent(model.shareToken)}`
    : null

  let html = [
    '💬 <b>Новая правка в JewelCast</b>',
    `<b>Модель:</b> «${escapeHtml(modelName)}»`,
    `<b>Клиент:</b> ${escapeHtml(who)}`,
    '',
    escapeHtml(textPreview),
  ].join('\n')
  // Telegram режет сообщения на 4096 символах; если экранирование раздуло текст, собираем компактную версию целиком
  if (html.length > 4000) {
    html = [
      '💬 <b>Новая правка в JewelCast</b>',
      `<b>Модель:</b> «${clipEscaped(modelName, 160)}»`,
      `<b>Клиент:</b> ${clipEscaped(who, 80)}`,
      '',
      clipEscaped(textPreview, 520),
    ].join('\n')
  }

  const buttons = modelUrl ? [[{ text: 'Открыть правку', url: modelUrl }]] : []
  if (publicUrl) buttons.push([{ text: 'Публичная ссылка', url: publicUrl }])

  const photoCaption = [
    '💬 <b>Новая правка с рисунком</b>',
    `<b>Модель:</b> «${clipEscaped(modelName, 120)}»`,
    `<b>Клиент:</b> ${clipEscaped(who, 80)}`,
    '',
    clipEscaped(textPreview || 'Клиент приложил рисунок к правке', 520),
  ].join('\n')

  return {
    html,
    text: `${html.replace(/<[^>]+>/g, '')}${modelUrl ? `\n\n${modelUrl}` : ''}`,
    photoCaption,
    modelUrl,
    publicUrl,
    replyMarkup: { inline_keyboard: buttons },
  }
}

export function buildNoEditsNotification({ model, visitorLabel, appUrl = getAppUrl() }) {
  const base = String(appUrl || getAppUrl() || '').replace(/\/+$/, '')
  const modelName = String(model?.name || 'Модель').slice(0, 160)
  const who = String(visitorLabel || 'Клиент').slice(0, 120)
  const modelUrl = base ? `${base}/#/model/${encodeURIComponent(model.id)}` : ''
  const publicUrl = base && model.shareToken && !model.shareRevokedAt
    ? `${base}/v/${encodeURIComponent(model.shareToken)}`
    : null
  const html = [
    '✅ <b>Клиент нажал «Всё готово»</b>',
    `<b>Модель:</b> «${escapeHtml(modelName)}»`,
    `<b>Клиент:</b> ${escapeHtml(who)}`,
    '',
    'Правки не нужны. Ссылка закрыта и больше не открывается.',
    'Для новых правок создайте новую ссылку в кабинете.',
  ].join('\n')
  const buttons = modelUrl ? [[{ text: 'Открыть модель', url: modelUrl }]] : []
  if (publicUrl) buttons.push([{ text: 'Публичная ссылка', url: publicUrl }])
  return { html, modelUrl, publicUrl, replyMarkup: { inline_keyboard: buttons } }
}

export function buildLinkExpiryNotification({ model, kind = 'expiring', hoursLeft = 0, hoursAgo = 0, appUrl = getAppUrl() }) {
  const base = String(appUrl || getAppUrl() || '').replace(/\/+$/, '')
  const modelName = String(model?.name || 'Модель').slice(0, 160)
  const modelUrl = base ? `${base}/#/model/${encodeURIComponent(model.id)}` : ''
  const expired = kind === 'expired'
  const safeName = escapeHtml(modelName)
  let html
  if (expired) {
    const when = Number(hoursAgo) >= 24
      ? `${Math.max(1, Math.round(Number(hoursAgo) / 24))} дн. назад`
      : `${Math.max(1, Math.round(Number(hoursAgo) || 1))} ч. назад`
    html = [
      '⏳ <b>Срок ссылки истёк</b>',
      `<b>Модель:</b> «${safeName}»`,
      '',
      `Ссылка для клиента перестала работать (${when}).`,
      'Если клиенту ещё нужны правки или просмотр, создайте новую ссылку в кабинете.',
    ].join('\n')
  } else {
    const hours = Math.max(1, Math.ceil(Number(hoursLeft) || 1))
    html = [
      '⏳ <b>Ссылка скоро истекает</b>',
      `<b>Модель:</b> «${safeName}»`,
      '',
      `Ссылка для клиента действует ещё примерно ${hours} ч.`,
      'После окончания срока клиент не сможет открыть модель по этой ссылке — при необходимости создайте новую в кабинете.',
    ].join('\n')
  }
  const buttons = modelUrl ? [[{ text: 'Открыть модель', url: modelUrl }]] : []
  return {
    html,
    text: `${html.replace(/<[^>]+>/g, '')}${modelUrl ? `\n\n${modelUrl}` : ''}`,
    modelUrl,
    replyMarkup: { inline_keyboard: buttons },
  }
}

export async function notifyLinkExpiry({ model, owner, kind = 'expiring', hoursLeft = 0, hoursAgo = 0, appUrl }) {
  const delivered = []
  const prefs = normalizeNotifyPrefs(owner?.notifyPrefs)
  const built = buildLinkExpiryNotification({ model, kind, hoursLeft, hoursAgo, appUrl })
  const event = kind === 'expired' ? 'link.expired' : 'link.expiring'
  const log = (channel, status, detail = '') => logNotify({
    userId: owner?.id || null,
    modelId: model?.id || null,
    channel,
    event,
    status,
    detail,
  })
  if (isTelegramConfigured() && owner?.telegramChatId && prefs.telegram.linkExpiry !== false) {
    try {
      await sendTelegramMessage(owner.telegramChatId, built.html, { replyMarkup: built.replyMarkup })
      delivered.push('telegram')
      log('telegram', 'sent')
    } catch (error) {
      console.error('Telegram link expiry notification failed:', error.message)
      log('telegram', 'failed', error.message)
    }
  }
  const webhookUrl = process.env.NOTIFY_WEBHOOK_URL
  if (webhookUrl && prefs.webhook.linkExpiry !== false) {
    try {
      const headers = { 'Content-Type': 'application/json' }
      if (process.env.NOTIFY_WEBHOOK_SECRET) {
        headers['x-jewelcast-secret'] = process.env.NOTIFY_WEBHOOK_SECRET
      }
      const response = await fetch(webhookUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          event,
          createdAt: new Date().toISOString(),
          model: { id: model.id, name: model.name },
          kind,
          expiresAt: model.shareExpiresAt || null,
          hoursLeft: kind === 'expiring' ? Math.max(1, Math.ceil(Number(hoursLeft) || 1)) : 0,
          hoursAgo: kind === 'expired' ? Math.max(0, Math.floor(Number(hoursAgo) || 0)) : 0,
          url: built.modelUrl,
        }),
        signal: AbortSignal.timeout(10_000),
      })
      if (!response.ok) throw new Error(`webhook_http_${response.status}`)
      delivered.push('webhook')
      log('webhook', 'sent')
    } catch (error) {
      console.error('Link expiry webhook failed:', error.message)
      log('webhook', 'failed', error.message)
    }
  }
  return delivered
}

export async function sendTestTelegram(user) {
  if (!user?.telegramChatId) throw new Error('telegram_not_linked')
  await sendTelegramMessage(
    user.telegramChatId,
    '✅ <b>JewelCast</b>\nTelegram подключён. Сюда будут приходить уведомления о новых правках клиентов.',
  )
}

export async function notifyNewComment({ model, comment, owner, visitorLabel, appUrl }) {
  const delivered = []
  const prefs = normalizeNotifyPrefs(owner?.notifyPrefs)
  const built = buildCommentNotification({ model, comment, visitorLabel, appUrl })
  const log = (channel, status, detail = '') => logNotify({
    userId: owner?.id || null,
    modelId: model?.id || null,
    channel,
    event: 'comment.created',
    status,
    detail,
  })

  const photo = decodeSketchImage(comment?.sketch)

  if (isTelegramConfigured() && owner?.telegramChatId && prefs.telegram.comments !== false) {
    if (photo) {
      try {
        await sendTelegramPhoto(owner.telegramChatId, built.photoCaption, photo, { replyMarkup: built.replyMarkup })
        delivered.push('telegram')
        log('telegram', 'sent', 'photo')
      } catch (error) {
        console.error('Telegram photo notification failed:', error.message)
        try {
          await sendTelegramMessage(owner.telegramChatId, built.html, { replyMarkup: built.replyMarkup })
          delivered.push('telegram')
          log('telegram', 'sent', 'text')
        } catch (fallbackError) {
          console.error('Telegram notification failed:', fallbackError.message)
          log('telegram', 'failed', fallbackError.message)
        }
      }
    } else {
      try {
        await sendTelegramMessage(owner.telegramChatId, built.html, { replyMarkup: built.replyMarkup })
        delivered.push('telegram')
        log('telegram', 'sent')
      } catch (error) {
        console.error('Telegram notification failed:', error.message)
        log('telegram', 'failed', error.message)
      }
    }
  }

  const webhookUrl = process.env.NOTIFY_WEBHOOK_URL
  if (webhookUrl && prefs.webhook.comments !== false) {
    try {
      const headers = { 'Content-Type': 'application/json' }
      if (process.env.NOTIFY_WEBHOOK_SECRET) {
        headers['x-jewelcast-secret'] = process.env.NOTIFY_WEBHOOK_SECRET
      }
      const response = await fetch(webhookUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          event: 'comment.created',
          createdAt: new Date().toISOString(),
          model: { id: model.id, name: model.name },
          comment: {
            id: comment.id,
            authorName: comment.authorName || visitorLabel || 'Клиент',
            text: comment.text || '',
            partId: comment.partId || 'assembly',
            createdAt: comment.createdAt,
          },
          url: built.modelUrl,
          publicUrl: built.publicUrl,
        }),
        signal: AbortSignal.timeout(10_000),
      })
      if (!response.ok) throw new Error(`webhook_http_${response.status}`)
      delivered.push('webhook')
      log('webhook', 'sent')
    } catch (error) {
      console.error('Notification webhook failed:', error.message)
      log('webhook', 'failed', error.message)
    }
  }

  return delivered
}

export async function notifyNoEdits({ model, owner, visitorLabel, appUrl }) {
  const delivered = []
  const prefs = normalizeNotifyPrefs(owner?.notifyPrefs)
  const built = buildNoEditsNotification({ model, visitorLabel, appUrl })
  const log = (channel, status, detail = '') => logNotify({
    userId: owner?.id || null,
    modelId: model?.id || null,
    channel,
    event: 'no-edits',
    status,
    detail,
  })
  if (isTelegramConfigured() && owner?.telegramChatId && prefs.telegram.noEdits !== false) {
    try {
      await sendTelegramMessage(owner.telegramChatId, built.html, { replyMarkup: built.replyMarkup })
      delivered.push('telegram')
      log('telegram', 'sent')
    } catch (error) {
      console.error('Telegram no-edits notification failed:', error.message)
      log('telegram', 'failed', error.message)
    }
  }
  const webhookUrl = process.env.NOTIFY_WEBHOOK_URL
  if (webhookUrl && prefs.webhook.noEdits !== false) {
    try {
      const headers = { 'Content-Type': 'application/json' }
      if (process.env.NOTIFY_WEBHOOK_SECRET) {
        headers['x-jewelcast-secret'] = process.env.NOTIFY_WEBHOOK_SECRET
      }
      const response = await fetch(webhookUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          event: 'no-edits',
          createdAt: new Date().toISOString(),
          model: { id: model.id, name: model.name },
          visitorLabel: String(visitorLabel || 'Клиент').slice(0, 120),
          url: built.modelUrl,
          publicUrl: built.publicUrl,
        }),
        signal: AbortSignal.timeout(10_000),
      })
      if (!response.ok) throw new Error(`webhook_http_${response.status}`)
      delivered.push('webhook')
      log('webhook', 'sent')
    } catch (error) {
      console.error('No-edits webhook failed:', error.message)
      log('webhook', 'failed', error.message)
    }
  }
  return delivered
}
