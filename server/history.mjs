import crypto from 'node:crypto'

// Хронологический журнал изменений модели (владелец видит его в кабинете).
// Хранится в model.history (последние MAX_MODEL_HISTORY записей), а для моделей,
// созданных до появления журнала, недостающие события восстанавливаются из
// версий и правок (derivedLegacyHistory) и дедуплицируются по legacyRef.

export const MAX_MODEL_HISTORY = 300
const MAX_DETAIL = 600
const MAX_META_KEYS = 24
const ALLOWED_ACTOR_TYPES = new Set(['designer', 'client', 'system'])

function cleanLine(value, max) {
  return String(value ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
}

function cleanMultiline(value, max) {
  return String(value ?? '')
    .replace(/\r\n?/g, '\n')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ')
    .trim()
    .slice(0, max)
}

function toIso(value) {
  if (!value) return null
  if (typeof value === 'string') {
    const time = Date.parse(value)
    return Number.isFinite(time) ? new Date(time).toISOString() : null
  }
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value.toISOString() : null
  }
  return null
}

function cleanMetaValue(value, depth = 0) {
  if (value === null || typeof value === 'boolean') return value
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null
    return Math.round(value * 1000) / 1000
  }
  if (typeof value === 'string') return cleanLine(value, 200)
  if (depth >= 2) return null
  if (Array.isArray(value)) {
    const list = value.slice(0, 12).map((item) => cleanMetaValue(item, depth + 1))
    return list.filter((item) => item !== null && item !== undefined)
  }
  if (typeof value === 'object') {
    const out = {}
    let count = 0
    for (const [key, item] of Object.entries(value)) {
      if (count >= MAX_META_KEYS) break
      if (!/^[A-Za-z0-9_.-]{1,40}$/.test(key)) continue
      if (item === undefined) continue
      const cleaned = cleanMetaValue(item, depth + 1)
      if (cleaned === null || cleaned === undefined) continue
      out[key] = cleaned
      count += 1
    }
    return count ? out : null
  }
  return null
}

function cleanMeta(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const cleaned = cleanMetaValue(value, 0)
  return cleaned && typeof cleaned === 'object' && !Array.isArray(cleaned) ? cleaned : null
}

function normalizeEntry(raw, { generatingId = true } = {}) {
  if (!raw || typeof raw !== 'object') return null
  const id = cleanLine(raw.id, 80) || (generatingId ? crypto.randomUUID() : '')
  if (!id) return null
  const actorType = ALLOWED_ACTOR_TYPES.has(raw.actorType) ? raw.actorType : 'designer'
  return {
    id,
    at: toIso(raw.at) || new Date().toISOString(),
    type: cleanLine(raw.type, 48) || 'update',
    actorType,
    actorName: cleanLine(raw.actorName, 80)
      || (actorType === 'client' ? 'Клиент' : actorType === 'system' ? 'Система' : 'Дизайнер'),
    summary: cleanLine(raw.summary, 200) || 'Изменение модели',
    detail: cleanMultiline(raw.detail, MAX_DETAIL),
    versionId: raw.versionId ? cleanLine(raw.versionId, 80) : null,
    versionLabel: raw.versionLabel ? cleanLine(raw.versionLabel, 80) : null,
    meta: cleanMeta(raw.meta),
    legacyRef: raw.legacyRef ? cleanLine(raw.legacyRef, 140) : null,
  }
}

function toPublicEntry(entry) {
  return {
    id: entry.id,
    at: entry.at,
    type: entry.type,
    actorType: entry.actorType,
    actorName: entry.actorName,
    summary: entry.summary,
    detail: entry.detail,
    versionId: entry.versionId,
    versionLabel: entry.versionLabel,
    meta: entry.meta,
  }
}

export function appendModelHistory(model, rawEntry) {
  if (!model || typeof model !== 'object') return null
  const entry = normalizeEntry(rawEntry)
  if (!entry) return null
  // Новый массив, а не push: вызывающий код может держать снимок model.history
  // для отката транзакции (например, при ошибке сохранения версии).
  const next = Array.isArray(model.history) ? [...model.history] : []
  next.push(entry)
  if (next.length > MAX_MODEL_HISTORY) {
    next.splice(0, next.length - MAX_MODEL_HISTORY)
  }
  model.history = next
  return entry
}

function versionMetaFromData(stats, meshCheck) {
  const meta = {}
  const volume = Number(stats?.volume)
  if (Number.isFinite(volume) && volume > 0) meta.volume = volume
  const bbox = stats?.bbox
  if (bbox && typeof bbox === 'object') {
    const x = Number(bbox.x)
    const y = Number(bbox.y)
    const z = Number(bbox.z)
    if ([x, y, z].every((value) => Number.isFinite(value) && value >= 0)) meta.bbox = { x, y, z }
  }
  const wall = Number(meshCheck?.minWallThickness)
  if (Number.isFinite(wall) && wall > 0) meta.minWallThickness = wall
  return Object.keys(meta).length ? meta : null
}

function currentVersionIdFor(model) {
  return cleanLine(model?.currentVersionId, 80) || 'current'
}

function currentLabelFor(model) {
  const label = cleanLine(model?.versionLabel, 80)
  if (label) return label
  const count = Array.isArray(model?.versions) ? model.versions.length : 0
  return `Версия ${count + 1}`
}

function commentExcerpt(comment) {
  const text = cleanMultiline(comment?.text, 300)
  if (text) return text
  return comment?.sketch ? 'Рисунок без текста' : 'Без текста'
}

function versionContextAt(model, at, currentId, currentLabel) {
  const currentCreated = toIso(model?.versionCreatedAt || model?.createdAt)
  const moment = toIso(at)
  if (!moment) return {}
  if (currentCreated && Date.parse(moment) < Date.parse(currentCreated)) return {}
  return { versionId: currentId, versionLabel: currentLabel }
}

function derivedLegacyHistory(model) {
  if (!model || typeof model !== 'object') return []
  const ownerName = cleanLine(model.ownerName, 80) || 'Дизайнер'
  const snapshots = Array.isArray(model.versions)
    ? model.versions.filter((item) => item && typeof item === 'object' && item.id)
    : []
  const currentId = currentVersionIdFor(model)
  const currentLabel = currentLabelFor(model)
  const createdAt = toIso(model.createdAt) || toIso(model.updatedAt) || new Date().toISOString()
  const initialId = snapshots.length ? cleanLine(snapshots[0].id, 80) || currentId : currentId
  const initialLabel = snapshots.length ? cleanLine(snapshots[0].label, 80) || 'Версия 1' : currentLabel
  const initialNote = snapshots.length ? cleanMultiline(snapshots[0].note, 400) : cleanMultiline(model.versionNote, 400)
  const entries = []

  entries.push({
    id: `legacy-create-${initialId}`,
    at: createdAt,
    type: 'model-create',
    actorType: 'designer',
    actorName: ownerName,
    summary: 'Модель загружена',
    detail: initialNote,
    versionId: initialId,
    versionLabel: initialLabel,
    legacyRef: `legacy:create:${initialId}`,
    meta: { after: versionMetaFromData(snapshots[0]?.stats, snapshots[0]?.meshCheck) },
  })

  for (let index = 1; index < snapshots.length; index += 1) {
    const snapshot = snapshots[index]
    const id = cleanLine(snapshot.id, 80)
    if (!id) continue
    const label = cleanLine(snapshot.label, 80) || `Версия ${index + 1}`
    entries.push({
      id: `legacy-version-${id}`,
      at: toIso(snapshot.createdAt) || toIso(snapshot.savedAt) || createdAt,
      type: 'version-upload',
      actorType: 'designer',
      actorName: ownerName,
      summary: `Загружена версия «${label}»`,
      detail: cleanMultiline(snapshot.note, 400),
      versionId: id,
      versionLabel: label,
      legacyRef: `legacy:version:${id}`,
      meta: { after: versionMetaFromData(snapshot.stats, snapshot.meshCheck) },
    })
  }

  if (snapshots.length > 0 || currentId !== initialId) {
    entries.push({
      id: `legacy-version-${currentId}`,
      at: toIso(model.versionCreatedAt) || toIso(model.updatedAt) || createdAt,
      type: 'version-upload',
      actorType: 'designer',
      actorName: ownerName,
      summary: `Загружена версия «${currentLabel}»`,
      detail: cleanMultiline(model.versionNote, 400),
      versionId: currentId,
      versionLabel: currentLabel,
      legacyRef: `legacy:version:${currentId}`,
      meta: { after: versionMetaFromData(model.stats, model.meshCheck) },
    })
  }

  for (const comment of Array.isArray(model.comments) ? model.comments : []) {
    if (!comment || typeof comment !== 'object' || !comment.id) continue
    const commentId = cleanLine(comment.id, 80)
    if (!commentId) continue
    const authorType = comment.authorType === 'client' ? 'client' : 'designer'
    const authorName = cleanLine(comment.authorName, 80) || (authorType === 'client' ? 'Клиент' : ownerName)
    const baseMeta = {
      commentId,
      partId: cleanLine(comment.partId, 80) || 'assembly',
    }

    const addedAt = toIso(comment.createdAt)
    if (addedAt) {
      entries.push({
        id: `legacy-comment-add-${commentId}`,
        at: addedAt,
        type: 'comment-add',
        actorType: authorType,
        actorName: authorName,
        summary: authorType === 'client' ? 'Клиент оставил правку' : 'Дизайнер добавил правку',
        detail: commentExcerpt(comment),
        legacyRef: `legacy:comment-add:${commentId}`,
        meta: {
          ...baseMeta,
          hasSketch: Boolean(comment.sketch),
          ...versionContextAt(model, addedAt, currentId, currentLabel),
        },
      })
    }

    const repliedAt = toIso(comment.repliedAt)
    if (comment.reply && repliedAt) {
      entries.push({
        id: `legacy-comment-reply-${commentId}`,
        at: repliedAt,
        type: 'comment-reply',
        actorType: 'designer',
        actorName: ownerName,
        summary: 'Дизайнер ответил на правку',
        detail: cleanMultiline(comment.reply, 400),
        legacyRef: `legacy:comment-reply:${commentId}`,
        meta: { commentId, ...versionContextAt(model, repliedAt, currentId, currentLabel) },
      })
    }

    const resolvedAt = toIso(comment.resolvedAt)
    if (comment.resolved && resolvedAt) {
      entries.push({
        id: `legacy-comment-resolve-${commentId}`,
        at: resolvedAt,
        type: 'comment-resolve',
        actorType: 'designer',
        actorName: ownerName,
        summary: 'Правка отмечена решённой',
        detail: commentExcerpt(comment),
        legacyRef: `legacy:comment-resolve:${commentId}`,
        meta: { commentId },
      })
    }

    const hiddenAt = toIso(comment.hiddenAt)
    if (comment.hidden && hiddenAt) {
      entries.push({
        id: `legacy-comment-hide-${commentId}`,
        at: hiddenAt,
        type: 'comment-hide',
        actorType: 'designer',
        actorName: ownerName,
        summary: 'Правка скрыта от клиента',
        detail: commentExcerpt(comment),
        legacyRef: `legacy:comment-hide:${commentId}`,
        meta: { commentId },
      })
    }
  }

  return entries
}

// Фиксирует текущие версии/правки в model.history перед изменением или удалением,
// чтобы восстановленные из старых данных события не пропали после удаления сущности.
export function materializeModelHistory(model) {
  if (!model || typeof model !== 'object') return
  if (!Array.isArray(model.history)) model.history = []
  const existingRefs = new Set()
  const existingIds = new Set()
  for (const item of model.history) {
    if (!item || typeof item !== 'object') continue
    if (item.legacyRef) existingRefs.add(item.legacyRef)
    if (item.id) existingIds.add(item.id)
  }
  let changed = false
  for (const legacyEntry of derivedLegacyHistory(model)) {
    if (existingRefs.has(legacyEntry.legacyRef) || existingIds.has(legacyEntry.id)) continue
    const entry = normalizeEntry(legacyEntry)
    if (!entry) continue
    model.history.push(entry)
    existingRefs.add(legacyEntry.legacyRef)
    existingIds.add(entry.id)
    changed = true
  }
  if (!changed) return
  model.history = model.history
    .filter((item) => item && typeof item === 'object')
    .sort((a, b) => (Date.parse(a.at) || 0) - (Date.parse(b.at) || 0))
  if (model.history.length > MAX_MODEL_HISTORY) {
    model.history.splice(0, model.history.length - MAX_MODEL_HISTORY)
  }
}

export function modelHistoryFor(model) {
  if (!model || typeof model !== 'object') return []
  const explicitRaw = Array.isArray(model.history) ? model.history : []
  const explicit = []
  const explicitRefs = new Set()
  const explicitIds = new Set()
  for (const raw of explicitRaw) {
    const entry = normalizeEntry(raw, { generatingId: false })
    if (!entry || !entry.id || explicitIds.has(entry.id)) continue
    explicit.push(entry)
    explicitIds.add(entry.id)
    if (entry.legacyRef) explicitRefs.add(entry.legacyRef)
  }
  const derived = []
  for (const raw of derivedLegacyHistory(model)) {
    const entry = normalizeEntry(raw)
    if (!entry) continue
    if (explicitRefs.has(entry.legacyRef) || explicitIds.has(entry.id)) continue
    derived.push(entry)
  }
  const combined = [...explicit, ...derived]
  combined.sort((a, b) => (Date.parse(b.at) || 0) - (Date.parse(a.at) || 0))
  return combined.slice(0, MAX_MODEL_HISTORY).map(toPublicEntry)
}
