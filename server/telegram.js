import crypto from 'node:crypto'

const DEFAULT_APP_URL = 'https://jewelcast-web-deploy.onrender.com'

let botUsername = process.env.TELEGRAM_BOT_USERNAME || ''
let botInfoPromise = null
const generatedWebhookSecret = crypto.randomBytes(24).toString('hex')

export function getTelegramWebhookSecret() {
  return process.env.TELEGRAM_WEBHOOK_SECRET || generatedWebhookSecret
}

export function isTelegramConfigured() {
  return Boolean(process.env.TELEGRAM_BOT_TOKEN)
}

export function getTelegramBotUsername() {
  return botUsername
}

export function getAppUrl() {
  const raw = process.env.APP_URL || process.env.RENDER_EXTERNAL_URL || DEFAULT_APP_URL
  return String(raw).replace(/\/+$/, '')
}

function telegramApiBase() {
  return String(process.env.TELEGRAM_API_BASE || 'https://api.telegram.org').replace(/\/+$/, '')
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
    if (webhookUrl && process.env.TELEGRAM_AUTO_WEBHOOK !== 'false') {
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

export function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
}

export function buildCommentNotification({ model, comment, visitorLabel, appUrl = getAppUrl() }) {
  const base = String(appUrl || DEFAULT_APP_URL).replace(/\/+$/, '')
  const modelName = String(model?.name || 'Модель').slice(0, 160)
  const who = String(visitorLabel || comment?.authorName || 'Клиент').slice(0, 120)
  const rawText = String(comment?.text || '').trim()
  const textPreview = (rawText || 'Без текста — оставлена метка или рисунок на модели').slice(0, 600)
  const modelUrl = `${base}/#/model/${encodeURIComponent(model.id)}`
  const publicUrl = model.shareToken && !model.shareRevokedAt
    ? `${base}/#/v/${encodeURIComponent(model.shareToken)}`
    : null

  const html = [
    '💬 <b>Новая правка в JewelCast</b>',
    `<b>Модель:</b> «${escapeHtml(modelName)}»`,
    `<b>Клиент:</b> ${escapeHtml(who)}`,
    '',
    escapeHtml(textPreview),
  ].join('\n')

  const buttons = [[{ text: 'Открыть правку', url: modelUrl }]]
  if (publicUrl) buttons.push([{ text: 'Публичная ссылка', url: publicUrl }])

  return {
    html,
    text: `${html.replace(/<[^>]+>/g, '')}\n\n${modelUrl}`,
    modelUrl,
    publicUrl,
    replyMarkup: { inline_keyboard: buttons },
  }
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
  const built = buildCommentNotification({ model, comment, visitorLabel, appUrl })

  if (isTelegramConfigured() && owner?.telegramChatId) {
    try {
      await sendTelegramMessage(owner.telegramChatId, built.html, { replyMarkup: built.replyMarkup })
      delivered.push('telegram')
    } catch (error) {
      console.error('Telegram notification failed:', error.message)
    }
  }

  const webhookUrl = process.env.NOTIFY_WEBHOOK_URL
  if (webhookUrl) {
    try {
      const headers = { 'Content-Type': 'application/json' }
      if (process.env.NOTIFY_WEBHOOK_SECRET) {
        headers['x-jewelcast-secret'] = process.env.NOTIFY_WEBHOOK_SECRET
      }
      await fetch(webhookUrl, {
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
      delivered.push('webhook')
    } catch (error) {
      console.error('Notification webhook failed:', error.message)
    }
  }

  return delivered
}
