import crypto from 'node:crypto'
import { logNotify, normalizeNotifyPrefs } from './db.mjs'
import { getSharePasswordValue } from './secrets.mjs'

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
        allowed_updates: ['message', 'callback_query'],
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

export async function answerTelegramCallback(callbackQueryId, text = '', options = {}) {
  if (!callbackQueryId) return null
  return telegramApi('answerCallbackQuery', {
    callback_query_id: String(callbackQueryId),
    ...(text ? { text: String(text).slice(0, 200) } : {}),
    ...(options.showAlert ? { show_alert: true } : {}),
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

function safeCallbackModelId(model) {
  const raw = String(model?.id || '')
  return /^[A-Za-z0-9_-]{1,48}$/.test(raw) ? raw : ''
}

function linkActiveForButtons(model) {
  if (!model?.shareToken || model.shareRevokedAt || model.shareFinishedAt) return false
  if (model.shareExpiresAt) {
    const expires = new Date(model.shareExpiresAt).getTime()
    if (Number.isFinite(expires) && expires < Date.now()) return false
  }
  return true
}

// Инлайн-кнопки управления режимом/паролем в Telegram. callback_data ≤ 64 байт:
// mode:on|off:<id> (до 58), info:<id>, pw:show|new:<id>, pw:one:<0|1>:<id>.
export function buildOwnerControlRows(model, { includeMode = true } = {}) {
  const id = safeCallbackModelId(model)
  if (!id) return []
  const rows = []
  const active = linkActiveForButtons(model)
  if (active && includeMode) {
    const strict = Boolean(model.shareStrictMode)
    rows.push([{
      text: strict ? '⚙️ Включить 3D-правки' : '🔒 Включить защищённый 2D-режим',
      callback_data: `${strict ? 'mode:off' : 'mode:on'}:${id}`,
    }])
  }
  const actionRow = []
  if (active && model.sharePasswordHash) {
    actionRow.push({ text: '🔑 Пароль', callback_data: `pw:show:${id}` })
  }
  actionRow.push({ text: '⚙️ Настройки ссылки', callback_data: `info:${id}` })
  rows.push(actionRow)
  return rows
}

function modelWorkspaceUrl(model, appUrl) {
  const base = String(appUrl || '').replace(/\/+$/, '')
  return base && model?.id ? `${base}/#/model/${encodeURIComponent(model.id)}` : ''
}

function modelPublicUrl(model, appUrl) {
  const base = String(appUrl || '').replace(/\/+$/, '')
  return base && model?.shareToken && !model.shareRevokedAt && !model.shareFinishedAt
    ? `${base}/v/${encodeURIComponent(model.shareToken)}`
    : ''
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
  buttons.push(...buildOwnerControlRows(model))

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
  buttons.push(...buildOwnerControlRows(model))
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
  buttons.push(...buildOwnerControlRows(model))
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

export function buildRequest3dNotification({ model, visitorLabel, appUrl = getAppUrl() }) {
  const base = String(appUrl || '').replace(/\/+$/, '')
  const modelName = String(model?.name || 'Модель').slice(0, 160)
  const who = String(visitorLabel || 'Клиент').slice(0, 120)
  const modelUrl = modelWorkspaceUrl(model, base)
  const publicUrl = modelPublicUrl(model, base)
  const html = [
    '🔁 <b>Клиент просит 3D-правки</b>',
    `<b>Модель:</b> «${clipEscaped(modelName, 160)}»`,
    `<b>Клиент:</b> ${clipEscaped(who, 120)}`,
    '',
    'Ссылка открыта в защищённом режиме: клиент видит только 2D-оборот и не может оставлять правки точками.',
    'Включите 3D-правки кнопкой ниже или снимите защищённый режим в настройках ссылки — интерактивный 3D и правки вернутся по этой же ссылке.',
  ].join('\n')
  const buttons = []
  const id = safeCallbackModelId(model)
  if (id) buttons.push([{ text: '⚙️ Включить 3D-правки', callback_data: `mode:off:${id}` }])
  if (modelUrl) buttons.push([{ text: 'Открыть модель', url: modelUrl }])
  if (publicUrl) buttons.push([{ text: 'Публичная ссылка', url: publicUrl }])
  if (id) {
    const row = []
    if (model.sharePasswordHash) row.push({ text: '🔑 Пароль', callback_data: `pw:show:${id}` })
    row.push({ text: '⚙️ Настройки ссылки', callback_data: `info:${id}` })
    buttons.push(row)
  }
  return {
    html,
    text: `${html.replace(/<[^>]+>/g, '')}${modelUrl ? `\n\n${modelUrl}` : ''}`,
    modelUrl,
    publicUrl,
    replyMarkup: { inline_keyboard: buttons },
  }
}

export function buildPasswordNotification({ model, password = '', reason = 'changed', appUrl = getAppUrl() }) {
  const base = String(appUrl || '').replace(/\/+$/, '')
  const modelName = String(model?.name || 'Модель').slice(0, 160)
  const modelUrl = modelWorkspaceUrl(model, base)
  const publicUrl = modelPublicUrl(model, base)
  const value = String(password || '').trim()
  const titles = {
    used: '🔐 <b>Одноразовый пароль использован</b>',
    removed: '🔓 <b>Пароль ссылки снят</b>',
    generated: '🔑 <b>Новый пароль ссылки</b>',
    'one-time-on': '🔐 <b>Одноразовый пароль включён</b>',
    'one-time-off': '🔓 <b>Одноразовый пароль выключен</b>',
    changed: '🔑 <b>Пароль ссылки обновлён</b>',
  }
  const title = titles[reason] || titles.changed
  const lines = [title, `<b>Модель:</b> «${clipEscaped(modelName, 160)}»`, '']
  if (reason === 'used') {
    lines.push('Клиент вошёл по одноразовому паролю. Старый пароль больше не действует.')
    if (value) lines.push(`Новый пароль: <code>${escapeHtml(value)}</code>`)
    lines.push('Передайте новый пароль клиенту, если ему ещё нужен доступ по ссылке.')
  } else if (reason === 'removed') {
    lines.push('Пароль снят — ссылка теперь открывается без пароля.')
  } else {
    if (value) lines.push(`Пароль: <code>${escapeHtml(value)}</code>`)
    else if (model?.sharePasswordHash) lines.push('Пароль установлен, но не сохранён в открытом виде. Создайте новый кнопкой «Новый пароль».')
    else lines.push('Пароль не установлен.')
    if (model?.sharePasswordHash && (reason === 'one-time-on' || model.sharePasswordOneTime)) {
      lines.push('Режим: одноразовый — после каждого входа клиента пароль сменится, новый придёт сюда и появится в настройках ссылки.')
    } else if (model?.sharePasswordHash) {
      lines.push('Режим: постоянный пароль.')
    }
  }
  if (publicUrl) lines.push('', `<b>Ссылка:</b> ${escapeHtml(publicUrl)}`)
  const html = lines.join('\n')
  const buttons = []
  const id = safeCallbackModelId(model)
  if (id) {
    if (linkActiveForButtons(model)) {
      const strict = Boolean(model.shareStrictMode)
      buttons.push([{
        text: strict ? '⚙️ Включить 3D-правки' : '🔒 Включить защищённый 2D-режим',
        callback_data: `${strict ? 'mode:off' : 'mode:on'}:${id}`,
      }])
    }
    if (reason !== 'removed' && model?.shareToken) {
      const row = [{ text: '🔑 Новый пароль', callback_data: `pw:new:${id}` }]
      if (model.sharePasswordHash) {
        row.push({
          text: model.sharePasswordOneTime ? 'Одноразовый: выкл' : 'Одноразовый: вкл',
          callback_data: `pw:one:${model.sharePasswordOneTime ? 0 : 1}:${id}`,
        })
      }
      buttons.push(row)
    }
    buttons.push([{ text: '⚙️ Настройки ссылки', callback_data: `info:${id}` }])
  }
  if (modelUrl) buttons.push([{ text: 'Открыть модель', url: modelUrl }])
  if (publicUrl) buttons.push([{ text: 'Публичная ссылка', url: publicUrl }])
  return {
    html,
    text: html.replace(/<[^>]+>/g, ''),
    modelUrl,
    publicUrl,
    replyMarkup: { inline_keyboard: buttons },
  }
}

export function buildLinkSettingsMessage({ model, appUrl = getAppUrl() }) {
  const base = String(appUrl || '').replace(/\/+$/, '')
  const modelName = String(model?.name || 'Модель').slice(0, 160)
  const modelUrl = modelWorkspaceUrl(model, base)
  const publicUrl = modelPublicUrl(model, base)
  const strict = Boolean(model?.shareStrictMode)
  const hasPassword = Boolean(model?.sharePasswordHash)
  const passwordValue = String(getSharePasswordValue(model)).trim()
  const oneTime = Boolean(model?.sharePasswordOneTime)
  const expires = model?.shareExpiresAt ? new Date(model.shareExpiresAt) : null
  const expiresLabel = expires && Number.isFinite(expires.getTime())
    ? expires.toLocaleString('ru-RU', {
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      })
    : 'бессрочно'
  const passwordLine = !hasPassword
    ? 'не установлен'
    : passwordValue
      ? `<code>${escapeHtml(passwordValue)}</code>${oneTime ? ' · одноразовый' : ' · постоянный'}`
      : `установлен${oneTime ? ' · одноразовый' : ''} (не сохранён — создайте новый)`
  const lines = [
    '⚙️ <b>Настройки ссылки JewelCast</b>',
    `<b>Модель:</b> «${escapeHtml(modelName)}»`,
    `<b>Режим:</b> ${strict ? '🔒 защищённый 2D-оборот (без 3D-геометрии)' : '🧊 интерактивный 3D и правки точками'}`,
    `<b>Пароль:</b> ${passwordLine}`,
    `<b>Скачивание:</b> ${model?.shareDownloadsDisabled ? 'запрещено' : 'разрешено'}`,
    `<b>Срок:</b> ${expiresLabel}`,
  ]
  if (publicUrl) lines.push(`<b>Ссылка:</b> ${escapeHtml(publicUrl)}`)
  else if (model?.shareToken) lines.push('Ссылка сейчас неактивна (закрыта, отозвана или истекла).')
  else lines.push('Ссылка ещё не создана.')
  const rows = []
  const id = safeCallbackModelId(model)
  if (id && linkActiveForButtons(model)) {
    rows.push([{
      text: strict ? '⚙️ Включить 3D-правки' : '🔒 Включить защищённый 2D-режим',
      callback_data: `${strict ? 'mode:off' : 'mode:on'}:${id}`,
    }])
    rows.push([
      { text: '🔑 Новый пароль', callback_data: `pw:new:${id}` },
      { text: oneTime ? 'Одноразовый: выкл' : 'Одноразовый: вкл', callback_data: `pw:one:${oneTime ? 0 : 1}:${id}` },
    ])
  }
  if (modelUrl) rows.push([{ text: 'Открыть модель', url: modelUrl }])
  if (publicUrl) rows.push([{ text: 'Публичная ссылка', url: publicUrl }])
  const html = lines.join('\n')
  return {
    html,
    text: html.replace(/<[^>]+>/g, ''),
    modelUrl,
    publicUrl,
    replyMarkup: { inline_keyboard: rows },
  }
}

export function buildModelListMessage({ models = [] } = {}) {
  const list = (Array.isArray(models) ? models : []).slice(0, 12)
  const rows = []
  const lines = ['⚙️ <b>Режим 3D / 2D</b>', 'Выберите модель — откроются настройки ссылки с переключателем режима.']
  for (const model of list) {
    const id = safeCallbackModelId(model)
    if (!id) continue
    const name = String(model?.name || 'Модель').slice(0, 28)
    const marker = !model.shareToken ? '○ без ссылки' : model.shareStrictMode ? '🔒 2D' : '🧊 3D'
    rows.push([{ text: `${marker} · ${name}`, callback_data: `info:${id}` }])
  }
  if (!rows.length) lines.push('', 'У вас пока нет активных моделей.')
  const html = lines.join('\n')
  return { html, text: html.replace(/<[^>]+>/g, ''), replyMarkup: { inline_keyboard: rows } }
}

export function buildPasswordListMessage({ models = [] } = {}) {
  const list = (Array.isArray(models) ? models : []).slice(0, 10)
  const rows = []
  const lines = [
    '🔑 <b>Пароли ссылок</b>',
    'Сообщение видно только в этом чате. Нажмите на модель, чтобы сменить пароль или режим.',
  ]
  for (const model of list) {
    const id = safeCallbackModelId(model)
    const name = String(model?.name || 'Модель').slice(0, 60)
    const value = String(getSharePasswordValue(model)).trim()
    let status = 'без пароля'
    if (model?.sharePasswordHash) {
      status = value
        ? `<code>${escapeHtml(value)}</code>${model.sharePasswordOneTime ? ' · одноразовый' : ''}`
        : `установлен${model.sharePasswordOneTime ? ' · одноразовый' : ''} (не сохранён)`
    }
    lines.push(`• <b>${escapeHtml(name)}</b> — ${status}`)
    if (id) {
      rows.push([{
        text: `🔑 ${name.replace(/[<>&]/g, '').slice(0, 28)}`,
        callback_data: `info:${id}`,
      }])
    }
  }
  if (!list.length) lines.push('', 'У вас пока нет моделей со ссылкой.')
  const html = lines.join('\n')
  return { html, text: html.replace(/<[^>]+>/g, ''), replyMarkup: { inline_keyboard: rows } }
}

export async function notifyRequest3d({ model, owner, visitorLabel, appUrl }) {
  const delivered = []
  const prefs = normalizeNotifyPrefs(owner?.notifyPrefs)
  const built = buildRequest3dNotification({ model, visitorLabel, appUrl })
  const log = (channel, status, detail = '') => logNotify({
    userId: owner?.id || null,
    modelId: model?.id || null,
    channel,
    event: 'request-3d',
    status,
    detail,
  })
  if (isTelegramConfigured() && owner?.telegramChatId && prefs.telegram.comments !== false) {
    try {
      await sendTelegramMessage(owner.telegramChatId, built.html, { replyMarkup: built.replyMarkup })
      delivered.push('telegram')
      log('telegram', 'sent')
    } catch (error) {
      console.error('Telegram request-3d notification failed:', error.message)
      log('telegram', 'failed', error.message)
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
          event: 'request-3d',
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
      console.error('Request-3d webhook failed:', error.message)
      log('webhook', 'failed', error.message)
    }
  }
  return delivered
}

export async function notifyLinkPasswordUpdated({ model, owner, password = '', reason = 'changed', appUrl }) {
  const delivered = []
  const built = buildPasswordNotification({ model, password, reason, appUrl })
  const log = (status, detail = '') => logNotify({
    userId: owner?.id || null,
    modelId: model?.id || null,
    channel: 'telegram',
    event: 'share.password',
    status,
    detail: detail || reason,
  })
  if (isTelegramConfigured() && owner?.telegramChatId) {
    try {
      await sendTelegramMessage(owner.telegramChatId, built.html, { replyMarkup: built.replyMarkup })
      delivered.push('telegram')
      log('sent')
    } catch (error) {
      console.error('Telegram password notification failed:', error.message)
      log('failed', error.message)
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
