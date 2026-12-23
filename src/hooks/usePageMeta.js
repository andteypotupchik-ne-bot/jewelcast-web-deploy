import { useEffect } from 'react'

// Управление мета-тегами страницы: RouteShell задаёт базовые значения для
// маршрута, а страницы могут уточнять их через usePageMeta (заголовок с именем
// модели, описание и т.п.). Оверлей страницы имеет приоритет над базой маршрута
// и снимается при размонтировании.

export const SITE_NAME = 'JewelCast'
export const DEFAULT_TITLE = 'JewelCast — 3D-просмотр ювелирных моделей и правки клиента онлайн'
export const DEFAULT_DESCRIPTION =
  'JewelCast — онлайн-сервис для ювелирных дизайнеров: загрузка STL, 3D-просмотр украшения в металле, ссылка для клиента без регистрации, правки на модели, защищённый 2D-режим, техкарта и портфолио.'

const ROBOTS_NOINDEX = 'noindex, nofollow'
const ROBOTS_INDEX = 'index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1'

let baseMeta = { title: DEFAULT_TITLE, description: DEFAULT_DESCRIPTION, noindex: false, canonical: undefined }
let pageMeta = null
let pageOwner = null

function normalizeMeta(meta) {
  if (typeof meta === 'string') {
    const title = meta.trim()
    return title ? { title } : {}
  }
  if (!meta || typeof meta !== 'object') return {}
  const normalized = {}
  if (typeof meta.title === 'string' && meta.title.trim()) normalized.title = meta.title.trim()
  if (typeof meta.description === 'string' && meta.description.trim()) {
    normalized.description = meta.description.trim()
  }
  if (typeof meta.noindex === 'boolean') normalized.noindex = meta.noindex
  if (typeof meta.canonical === 'string' && meta.canonical.trim()) normalized.canonical = meta.canonical.trim()
  else if (meta.canonical === null) normalized.canonical = null
  return normalized
}

export function resolveEffectiveMeta() {
  const overlay = pageMeta || {}
  const canonical = overlay.canonical !== undefined ? overlay.canonical : baseMeta.canonical
  return {
    title: overlay.title || baseMeta.title || DEFAULT_TITLE,
    description: overlay.description || baseMeta.description || DEFAULT_DESCRIPTION,
    noindex: overlay.noindex !== undefined ? overlay.noindex : Boolean(baseMeta.noindex),
    canonical,
  }
}

function updateNamedMeta(name, content) {
  if (!content) return
  const all = Array.from(document.head.querySelectorAll(`meta[name="${name}"]`))
  let element = all.shift()
  for (const extra of all) extra.remove()
  if (!element) {
    element = document.createElement('meta')
    element.setAttribute('name', name)
    document.head.appendChild(element)
  }
  if (element.getAttribute('content') !== content) element.setAttribute('content', content)
}

function updatePropertyMetaIfPresent(property, content) {
  if (!content) return
  const all = Array.from(document.head.querySelectorAll(`meta[property="${property}"]`))
  const element = all.shift()
  for (const extra of all) extra.remove()
  if (element && element.getAttribute('content') !== content) element.setAttribute('content', content)
}

function updateNameMetaIfPresent(name, content) {
  if (!content) return
  const all = Array.from(document.head.querySelectorAll(`meta[name="${name}"]`))
  const element = all.shift()
  for (const extra of all) extra.remove()
  if (element && element.getAttribute('content') !== content) element.setAttribute('content', content)
}

// Ровно один meta robots: noindex для приватных/служебных маршрутов, index для публичных.
function syncRobots(noindex) {
  const all = Array.from(document.head.querySelectorAll('meta[name="robots"]'))
  let element = all.shift() || null
  for (const extra of all) extra.remove()
  if (!element) {
    element = document.createElement('meta')
    element.setAttribute('name', 'robots')
    document.head.appendChild(element)
  }
  const content = noindex ? ROBOTS_NOINDEX : ROBOTS_INDEX
  if (element.getAttribute('content') !== content) element.setAttribute('content', content)
}

function syncCanonical(canonical) {
  if (canonical === undefined) return
  const all = Array.from(document.head.querySelectorAll('link[rel="canonical"]'))
  let element = all.shift() || null
  for (const extra of all) extra.remove()
  if (canonical === null) {
    if (element) element.remove()
    return
  }
  if (!element) {
    element = document.createElement('link')
    element.setAttribute('rel', 'canonical')
    document.head.appendChild(element)
  }
  if (element.getAttribute('href') !== canonical) element.setAttribute('href', canonical)
}

function syncDocumentMeta() {
  const effective = resolveEffectiveMeta()
  if (typeof document === 'undefined') return effective
  if (document.title !== effective.title) document.title = effective.title
  updateNamedMeta('description', effective.description)
  updatePropertyMetaIfPresent('og:title', effective.title)
  updatePropertyMetaIfPresent('og:description', effective.description)
  updateNameMetaIfPresent('twitter:title', effective.title)
  updateNameMetaIfPresent('twitter:description', effective.description)
  syncRobots(effective.noindex)
  syncCanonical(effective.canonical)
  return effective
}

// Вызывается из RouteShell при смене маршрута.
export function setRouteMeta(meta) {
  const normalized = normalizeMeta(meta)
  baseMeta = {
    title: normalized.title || DEFAULT_TITLE,
    description: normalized.description || DEFAULT_DESCRIPTION,
    noindex: normalized.noindex === true,
    canonical: normalized.canonical !== undefined ? normalized.canonical : null,
  }
  return syncDocumentMeta()
}

// usePageMeta({ title, description, noindex, canonical }) — уточняет мета-теги на время
// жизни страницы; при размонтировании возвращает значения маршрута.
export function usePageMeta(meta) {
  const title = typeof meta === 'string' ? meta : meta?.title
  const description = typeof meta === 'string' ? undefined : meta?.description
  const noindex = typeof meta === 'string' ? undefined : meta?.noindex
  const canonical = typeof meta === 'string' ? undefined : meta?.canonical

  useEffect(() => {
    const owner = {}
    pageOwner = owner
    pageMeta = normalizeMeta({ title, description, noindex, canonical })
    syncDocumentMeta()
    return () => {
      if (pageOwner !== owner) return
      pageOwner = null
      pageMeta = null
      syncDocumentMeta()
    }
  }, [title, description, noindex, canonical])
}

export default usePageMeta
