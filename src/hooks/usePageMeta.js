import { useEffect } from 'react'

// Управление мета-тегами страницы: RouteShell задаёт базовые значения для
// маршрута, а страницы могут уточнять их через usePageMeta (заголовок с именем
// модели, описание и т.п.). Оверлей страницы имеет приоритет над базой маршрута
// и снимается при размонтировании.

export const SITE_NAME = 'JewelCast'
export const DEFAULT_TITLE = 'JewelCast — украшение по одной ссылке'
export const DEFAULT_DESCRIPTION =
  'JewelCast — дизайнер загружает 3D-модель украшения и отправляет клиенту ссылку. Просмотр в металле, скачивание STL и техкарты, правки на модели и экспорт с учётом усадки.'

const ROBOTS_NOINDEX = 'noindex, nofollow'

let baseMeta = { title: DEFAULT_TITLE, description: DEFAULT_DESCRIPTION, noindex: false }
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
  return normalized
}

export function resolveEffectiveMeta() {
  const overlay = pageMeta || {}
  return {
    title: overlay.title || baseMeta.title || DEFAULT_TITLE,
    description: overlay.description || baseMeta.description || DEFAULT_DESCRIPTION,
    noindex: overlay.noindex !== undefined ? overlay.noindex : Boolean(baseMeta.noindex),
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

// Ровно один meta robots: noindex для приватных/служебных маршрутов, иначе тег удаляется.
function syncRobots(noindex) {
  const all = Array.from(document.head.querySelectorAll('meta[name="robots"]'))
  if (!noindex) {
    for (const element of all) element.remove()
    return
  }
  let element = all.shift()
  for (const extra of all) extra.remove()
  if (!element) {
    element = document.createElement('meta')
    element.setAttribute('name', 'robots')
    document.head.appendChild(element)
  }
  if (element.getAttribute('content') !== ROBOTS_NOINDEX) element.setAttribute('content', ROBOTS_NOINDEX)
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
  return effective
}

// Вызывается из RouteShell при смене маршрута.
export function setRouteMeta(meta) {
  const normalized = normalizeMeta(meta)
  baseMeta = {
    title: normalized.title || DEFAULT_TITLE,
    description: normalized.description || DEFAULT_DESCRIPTION,
    noindex: normalized.noindex === true,
  }
  return syncDocumentMeta()
}

// usePageMeta({ title, description, noindex }) — уточняет мета-теги на время
// жизни страницы; при размонтировании возвращает значения маршрута.
export function usePageMeta(meta) {
  const title = typeof meta === 'string' ? meta : meta?.title
  const description = typeof meta === 'string' ? undefined : meta?.description
  const noindex = typeof meta === 'string' ? undefined : meta?.noindex

  useEffect(() => {
    const owner = {}
    pageOwner = owner
    pageMeta = normalizeMeta({ title, description, noindex })
    syncDocumentMeta()
    return () => {
      if (pageOwner !== owner) return
      pageOwner = null
      pageMeta = null
      syncDocumentMeta()
    }
  }, [title, description, noindex])
}

export default usePageMeta
