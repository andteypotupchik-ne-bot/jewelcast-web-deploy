import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { useAuth } from '../AuthContext'
import { api } from '../api'
import { usePageMeta } from '../hooks/usePageMeta'
import { resizeAvatar } from '../avatar'
import { workImageSrc } from '../portfolioImage'
import { PortfolioLinkIcon, portfolioLinkMeta } from '../portfolioLinks'
import Logo from '../components/ui/Logo'
import { Spinner } from '../components/ui/Bits'
import ConfirmDialog from '../components/ui/ConfirmDialog'
import {
  PortfolioLightboxModal,
  PortfolioAddWorkModal,
  PortfolioWorkEditModal,
  PortfolioWatermark,
} from '../components/portfolio/PortfolioWorkModal'
import {
  CheckIcon,
  CloseIcon,
  CopyIcon,
  EyeIcon,
  EyeOffIcon,
  LinkIcon,
  PlusIcon,
  ShieldIcon,
  TrashIcon,
  UploadIcon,
  UserIcon,
} from '../components/ui/icons'

const MAX_PORTFOLIO_WORKS = 100
const MAX_PORTFOLIO_WORKS_PER_MODEL = 10
const PORTFOLIO_LINK_PRESETS = ['Instagram', 'Telegram', 'WhatsApp', 'VK', 'Behance', 'Dribbble', 'Kwork', 'FL.ru', 'Freelancehunt', 'Etsy', 'Личный сайт']

const localIconProps = {
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.8,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  viewBox: '0 0 24 24',
  'aria-hidden': true,
  focusable: 'false',
}

function ArrowUpIcon({ className = 'h-4 w-4' }) {
  return (
    <svg {...localIconProps} className={className}>
      <path d="M12 19V5" />
      <path d="m6 11 6-6 6 6" />
    </svg>
  )
}

function ArrowDownIcon({ className = 'h-4 w-4' }) {
  return (
    <svg {...localIconProps} className={className}>
      <path d="M12 5v14" />
      <path d="m6 13 6 6 6-6" />
    </svg>
  )
}

function StarIcon({ className = 'h-4 w-4' }) {
  return (
    <svg {...localIconProps} className={className}>
      <path d="m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9Z" />
    </svg>
  )
}

function StarOffIcon({ className = 'h-4 w-4' }) {
  return (
    <svg {...localIconProps} className={className}>
      <path d="m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9Z" />
      <path d="m4 4 16 16" />
    </svg>
  )
}

let portfolioLinkCounter = 0

function newPortfolioLinkRow(label = '', url = '') {
  portfolioLinkCounter += 1
  return { key: `pl_${portfolioLinkCounter}`, label, url }
}

function normalizePortfolioLinkUrl(raw) {
  let url = String(raw || '').trim()
  if (!url) return ''
  if (/^[a-z][a-z0-9+.-]*:/i.test(url) && !/^https?:\/\//i.test(url)) throw new Error('bad_protocol')
  if (!/^https?:\/\//i.test(url)) url = `https://${url}`
  const parsed = new URL(url)
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('bad_protocol')
  if (!parsed.hostname) throw new Error('bad_host')
  return url
}

function worksLabel(count) {
  const n10 = count % 10
  const n100 = count % 100
  if (n10 === 1 && n100 !== 11) return `${count} работа`
  if (n10 >= 2 && n10 <= 4 && (n100 < 12 || n100 > 14)) return `${count} работы`
  return `${count} работ`
}

function portfolioLinksOf(designer) {
  const list = Array.isArray(designer?.portfolioLinks) ? designer.portfolioLinks : []
  const cleaned = list
    .map((item) => ({
      label: String(item?.label || '').trim().slice(0, 40),
      url: String(item?.url || '').trim(),
    }))
    .filter((item) => item.url)
  if (cleaned.length > 0) return cleaned.slice(0, 8)
  if (designer?.portfolioLink) return [{ label: 'Портфолио', url: String(designer.portfolioLink).trim() }]
  return []
}

function shortTitle(value, max = 48) {
  const text = String(value || '').trim()
  if (!text) return 'Без названия'
  return text.length > max ? `${text.slice(0, max)}…` : text
}

function parseDate(value) {
  if (!value) return null
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

function formatProfileDate(value) {
  const date = parseDate(value)
  if (!date) return ''
  return date.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' })
}

function formatWorkDate(value) {
  const date = parseDate(value)
  if (!date) return ''
  return date.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric' })
}

function isNetworkError(err) {
  const message = typeof err?.message === 'string' ? err.message : ''
  return !err?.status && (
    err instanceof TypeError ||
    /failed to fetch|network\s*error|networkerror|network request failed|load failed|fetch failed|err_network/i.test(message)
  )
}

function describeLoadError(err) {
  const status = Number(err?.status) || 0
  if (status === 404) {
    return { notFound: true, message: 'Профиль дизайнера не найден или недоступен.' }
  }
  if (isNetworkError(err)) {
    return { notFound: false, message: 'Не удалось связаться с сервером. Проверьте подключение и попробуйте ещё раз.' }
  }
  if (status >= 500) {
    return { notFound: false, message: 'Сервер не смог загрузить портфолио. Попробуйте ещё раз чуть позже.' }
  }
  return { notFound: false, message: err?.message || 'Не удалось загрузить портфолио.' }
}

function describeActionError(err, fallback) {
  const status = Number(err?.status) || 0
  const message = typeof err?.message === 'string' ? err.message.trim() : ''
  const hasMessage = Boolean(message && message !== 'Что-то пошло не так' && message !== 'Ошибка запроса')
  if (status === 401) return 'Сессия истекла — войдите снова.'
  if (status === 403) return hasMessage ? message : 'Недостаточно прав для этого действия.'
  if (status === 404) return 'Работа не найдена — возможно, она уже удалена.'
  if (status === 429) return hasMessage ? message : 'Слишком много запросов. Попробуйте позже.'
  if (status >= 500) return 'Сервер не смог выполнить действие. Попробуйте ещё раз позже.'
  if (isNetworkError(err)) return 'Не удалось связаться с сервером. Проверьте подключение и попробуйте ещё раз.'
  return hasMessage ? message : fallback
}

function worksFromUser(user) {
  return Array.isArray(user?.portfolioWorks) ? user.portfolioWorks.filter((work) => work && typeof work === 'object') : null
}

function linksComparisonKey(links) {
  const list = Array.isArray(links) ? links : []
  return JSON.stringify(
    list
      .map((item) => ({
        label: String(item?.label || '').trim().slice(0, 40),
        url: String(item?.url || '').trim(),
      }))
      .filter((item) => item.label || item.url),
  )
}

function orderWorksByIds(works, ids) {
  const source = Array.isArray(works) ? works : []
  const byId = new Map(source.map((work) => [work.id, work]))
  const ordered = []
  const seen = new Set()
  for (const id of Array.isArray(ids) ? ids : []) {
    if (byId.has(id) && !seen.has(id)) {
      ordered.push(byId.get(id))
      seen.add(id)
    }
  }
  for (const work of source) {
    if (!seen.has(work.id)) {
      ordered.push(work)
      seen.add(work.id)
    }
  }
  return ordered
}

function portfolioPublicUrl(userId) {
  const origin = typeof window !== 'undefined' && window.location ? window.location.origin : ''
  return `${origin}/p/${encodeURIComponent(String(userId || ''))}`
}

function normalizePortfolioData(data) {
  const designer = data?.designer && typeof data.designer === 'object' ? data.designer : null
  const works = Array.isArray(data?.works) ? data.works.filter((work) => work && typeof work === 'object') : []
  return { designer, works }
}

export default function Portfolio() {
  const { userId } = useParams()
  const [searchParams, setSearchParams] = useSearchParams()
  const addModelParam = searchParams.get('addModel') || ''
  const { user, updateProfile } = useAuth()
  const isOwnProfile = Boolean(user && user.id === userId)
  const isDemoOwner = Boolean(isOwnProfile && user?.isDemo)
  const isOwner = isOwnProfile && !user?.isDemo

  const [state, setState] = useState({ loading: true, error: '', notFound: false, data: null })
  const [editingProfile, setEditingProfile] = useState(false)
  const [profileName, setProfileName] = useState('')
  const [profileBio, setProfileBio] = useState('')
  const [profileAvatar, setProfileAvatar] = useState(null)
  const [profileLinks, setProfileLinks] = useState([])
  const [profileBusy, setProfileBusy] = useState(false)
  const [profileError, setProfileError] = useState('')
  const [uploadOpen, setUploadOpen] = useState(false)
  const [addModelId, setAddModelId] = useState('')
  const [editTarget, setEditTarget] = useState(null)
  const [removeTarget, setRemoveTarget] = useState(null)
  const [deleteBusy, setDeleteBusy] = useState(false)
  const [lightboxId, setLightboxId] = useState(null)
  const [notice, setNotice] = useState('')
  const [worksError, setWorksError] = useState('')
  const [copiedLink, setCopiedLink] = useState(false)
  const [copyError, setCopyError] = useState('')
  const [guestPreview, setGuestPreview] = useState(false)
  const [orderBusy, setOrderBusy] = useState(false)
  const [coverBusyKey, setCoverBusyKey] = useState(null)
  const [profileInitial, setProfileInitial] = useState(null)
  const [confirmDiscardProfile, setConfirmDiscardProfile] = useState(false)

  const avatarInputRef = useRef(null)
  const copiedTimerRef = useRef(null)
  const requestSeqRef = useRef(0)
  const orderBusyRef = useRef(false)
  const coverBusyRef = useRef(false)

  const refetch = useCallback(async ({ quiet = false } = {}) => {
    const seq = ++requestSeqRef.current
    if (!quiet) {
      setState({ loading: true, error: '', notFound: false, data: null })
    }
    try {
      const data = await api.getPortfolio(userId)
      if (seq !== requestSeqRef.current) return false
      if (!data?.designer) throw new Error('Сервер вернул неполные данные портфолио')
      setState({ loading: false, error: '', notFound: false, data: normalizePortfolioData(data) })
      return true
    } catch (err) {
      if (seq !== requestSeqRef.current) return false
      if (quiet) return false
      const info = describeLoadError(err)
      setState({ loading: false, error: info.message, notFound: info.notFound, data: null })
      return false
    }
  }, [userId])

  useEffect(() => {
    if (!addModelParam || !isOwner || guestPreview || state.loading) return
    setAddModelId(addModelParam)
    setUploadOpen(true)
    const next = new URLSearchParams(searchParams)
    next.delete('addModel')
    setSearchParams(next, { replace: true })
  }, [addModelParam, isOwner, guestPreview, state.loading, searchParams, setSearchParams])

  useEffect(() => {
    setEditingProfile(false)
    setProfileError('')
    setUploadOpen(false)
    setAddModelId('')
    setEditTarget(null)
    setRemoveTarget(null)
    setDeleteBusy(false)
    setLightboxId(null)
    setNotice('')
    setWorksError('')
    setGuestPreview(false)
    orderBusyRef.current = false
    coverBusyRef.current = false
    setOrderBusy(false)
    setCoverBusyKey(null)
    setProfileInitial(null)
    setConfirmDiscardProfile(false)
    setCopiedLink(false)
    setCopyError('')
    refetch()
    return () => {
      requestSeqRef.current += 1
    }
  }, [userId, refetch])

  useEffect(() => {
    if (!isOwner) {
      setEditingProfile(false)
      setProfileError('')
      setUploadOpen(false)
      setEditTarget(null)
      setRemoveTarget(null)
      setGuestPreview(false)
      orderBusyRef.current = false
      coverBusyRef.current = false
      setOrderBusy(false)
      setCoverBusyKey(null)
      setProfileInitial(null)
      setConfirmDiscardProfile(false)
    }
  }, [isOwner])

  useEffect(() => () => {
    if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current)
  }, [])

  const startEditingProfile = () => {
    const designerData = state.data?.designer || {}
    const nextName = user?.name || designerData.name || ''
    const nextBio = user?.portfolio ?? designerData.portfolio ?? ''
    const nextAvatar = user?.avatar || designerData.avatar || null
    const sourceLinks = Array.isArray(user?.portfolioLinks)
      ? user.portfolioLinks
      : portfolioLinksOf(designerData)
    const nextLinks = sourceLinks.slice(0, 8).map((item) => newPortfolioLinkRow(item?.label || '', item?.url || ''))
    setProfileName(nextName)
    setProfileAvatar(nextAvatar)
    setProfileBio(nextBio)
    setProfileLinks(nextLinks)
    setProfileInitial({
      name: nextName,
      bio: nextBio,
      avatar: nextAvatar || null,
      linksKey: linksComparisonKey(nextLinks),
    })
    setConfirmDiscardProfile(false)
    setProfileError('')
    setNotice('')
    setWorksError('')
    setEditingProfile(true)
  }

  const closeProfileEditor = () => {
    setEditingProfile(false)
    setProfileError('')
    setProfileInitial(null)
    setConfirmDiscardProfile(false)
  }

  const cancelEditingProfile = () => {
    if (profileBusy) return
    const initial = profileInitial
    const dirty = Boolean(
      editingProfile && initial && (
        profileName !== initial.name ||
        profileBio !== initial.bio ||
        (profileAvatar || null) !== (initial.avatar || null) ||
        linksComparisonKey(profileLinks) !== initial.linksKey
      ),
    )
    if (dirty) {
      setConfirmDiscardProfile(true)
      return
    }
    closeProfileEditor()
  }

  const pickProfileAvatar = async (event) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    setProfileError('')
    try {
      const dataUrl = await resizeAvatar(file)
      setProfileAvatar(dataUrl)
    } catch (err) {
      setProfileError(err?.message || 'Не удалось загрузить фото')
    }
  }

  const patchProfileLink = (key, patch) => {
    setProfileLinks((current) => current.map((row) => (row.key === key ? { ...row, ...patch } : row)))
    if (profileError) setProfileError('')
  }

  const addProfileLink = () => {
    setProfileLinks((current) => (current.length >= 8 ? current : [...current, newPortfolioLinkRow()]))
    if (profileError) setProfileError('')
  }

  const removeProfileLink = (key) => {
    setProfileLinks((current) => current.filter((row) => row.key !== key))
    if (profileError) setProfileError('')
  }

  const saveProfile = async (event) => {
    event.preventDefault()
    if (profileBusy) return
    const cleanName = profileName.trim()
    if (cleanName.length < 2) {
      setProfileError('Имя должно быть не короче 2 символов')
      return
    }
    if (cleanName.length > 60) {
      setProfileError('Имя должно быть не длиннее 60 символов')
      return
    }
    const cleanLinks = []
    for (const row of profileLinks) {
      const label = String(row.label || '').trim().slice(0, 40)
      const rawUrl = String(row.url || '').trim()
      if (!rawUrl) {
        if (label) {
          setProfileError(`Укажите ссылку для «${label}» или удалите строку`)
          return
        }
        continue
      }
      let url
      try {
        url = normalizePortfolioLinkUrl(rawUrl)
      } catch {
        setProfileError(`Ссылка «${rawUrl}» должна начинаться с http:// или https://`)
        return
      }
      if (url.length > 500) {
        setProfileError('Ссылка слишком длинная (максимум 500 символов)')
        return
      }
      cleanLinks.push({ label, url })
    }
    if (cleanLinks.length > 8) {
      setProfileError('Можно добавить не больше 8 ссылок')
      return
    }

    setProfileBusy(true)
    setProfileError('')
    setNotice('')
    setWorksError('')
    try {
      const cleanBio = profileBio.trim().slice(0, 2000)
      const nextAvatar = profileAvatar || null
      const nextUser = await updateProfile({
        name: cleanName,
        avatar: nextAvatar,
        portfolio: cleanBio,
        portfolioLinks: cleanLinks,
      })
      setState((prev) => {
        if (!prev.data?.designer) return prev
        const prevDesigner = prev.data.designer
        const nextDesigner = {
          ...prevDesigner,
          name: nextUser?.name ?? cleanName,
          avatar: nextUser?.avatar ?? nextAvatar,
          portfolio: nextUser?.portfolio ?? cleanBio,
          portfolioLinks: Array.isArray(nextUser?.portfolioLinks) ? nextUser.portfolioLinks : cleanLinks,
          portfolioLink: nextUser?.portfolioLink ?? (cleanLinks[0]?.url || ''),
        }
        return { ...prev, data: { ...prev.data, designer: nextDesigner } }
      })
      closeProfileEditor()
      setNotice('Профиль портфолио обновлён')
      refetch({ quiet: true })
    } catch (err) {
      setProfileError(describeActionError(err, 'Не удалось сохранить профиль портфолио'))
    } finally {
      setProfileBusy(false)
    }
  }

  const copyPortfolioLink = async () => {
    setCopyError('')
    const url = portfolioPublicUrl(state.data?.designer?.id || userId)
    let copied = false
    try {
      await navigator.clipboard.writeText(url)
      copied = true
    } catch {
      const input = document.createElement('input')
      input.value = url
      input.setAttribute('readonly', '')
      input.style.position = 'fixed'
      input.style.opacity = '0'
      document.body.appendChild(input)
      input.select()
      try {
        copied = document.execCommand('copy') === true
      } catch {
        copied = false
      }
      input.remove()
    }
    if (!copied) {
      setCopiedLink(false)
      setCopyError('Не удалось скопировать ссылку автоматически — выделите и скопируйте адрес из строки браузера.')
      return
    }
    setCopiedLink(true)
    if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current)
    copiedTimerRef.current = setTimeout(() => setCopiedLink(false), 2200)
  }

  const openUpload = () => {
    setNotice('')
    setWorksError('')
    setEditTarget(null)
    setUploadOpen(true)
  }

  const uploadWork = async (payload) => {
    setNotice('')
    setWorksError('')
    if (typeof api.uploadPortfolioWork !== 'function') {
      throw new Error('Загрузка работ пока недоступна. Попробуйте позже.')
    }
    let data
    try {
      data = await api.uploadPortfolioWork(payload)
    } catch (err) {
      throw new Error(describeActionError(err, 'Не удалось загрузить работу'))
    }
    const created = data?.work || null
    const freshWorks = worksFromUser(data?.user)
    setState((prev) => {
      if (!prev.data) return prev
      const nextWorks = freshWorks || (created
        ? [created, ...prev.data.works.filter((work) => work.id !== created.id)]
        : prev.data.works)
      return { ...prev, data: { ...prev.data, works: nextWorks } }
    })
    setNotice(`Работа «${created?.title || payload.title}» добавлена в портфолио`)
  }

  const uploadWorks = async (items) => {
    setNotice('')
    setWorksError('')
    if (typeof api.uploadPortfolioWorks !== 'function') {
      throw new Error('Пакетное добавление работ пока недоступно. Попробуйте позже.')
    }
    let data
    try {
      data = await api.uploadPortfolioWorks({ works: items })
    } catch (err) {
      throw new Error(describeActionError(err, 'Не удалось добавить работы'))
    }
    const createdList = Array.isArray(data?.works) ? data.works : []
    const freshWorks = worksFromUser(data?.user)
    setState((prev) => {
      if (!prev.data) return prev
      const createdIds = new Set(createdList.map((work) => work.id))
      const nextWorks = freshWorks || (createdList.length
        ? [...createdList, ...prev.data.works.filter((work) => !createdIds.has(work.id))]
        : prev.data.works)
      return { ...prev, data: { ...prev.data, works: nextWorks } }
    })
    if (createdList.length === 1) {
      setNotice(`Работа «${createdList[0].title || items[0]?.title || 'Без названия'}» добавлена в портфолио`)
    } else {
      setNotice(`Добавлено работ в портфолио: ${createdList.length || items.length}`)
    }
  }

  const openEditWork = (work) => {
    setNotice('')
    setWorksError('')
    setEditTarget(work)
  }

  const updateWork = async (workId, patch) => {
    setNotice('')
    setWorksError('')
    if (typeof api.updatePortfolioWork !== 'function') {
      throw new Error('Редактирование работ пока недоступно. Попробуйте позже.')
    }
    let data
    try {
      data = await api.updatePortfolioWork(workId, patch)
    } catch (err) {
      throw new Error(describeActionError(err, 'Не удалось сохранить изменения работы'))
    }
    const updated = data?.work || null
    const freshWorks = worksFromUser(data?.user)
    const imageReplaced = Boolean(patch?.imageDataUrl)
    setState((prev) => {
      if (!prev.data) return prev
      const mergeUpdated = (work) => (
        work.id === workId
          ? {
              ...work,
              ...updated,
              title: updated?.title ?? patch.title ?? work.title,
              description: updated?.description ?? patch.description ?? work.description,
              // Если сервер не вернул work при замене изображения, меняем версию для сброса кэша.
              updatedAt: updated?.updatedAt ?? (imageReplaced && !updated ? new Date().toISOString() : work.updatedAt),
            }
          : work
      )
      const nextWorks = freshWorks ? freshWorks.map(mergeUpdated) : prev.data.works.map(mergeUpdated)
      return { ...prev, data: { ...prev.data, works: nextWorks } }
    })
    setNotice(imageReplaced ? 'Работа обновлена' : 'Подпись к работе обновлена')
  }

  const openRemoveWork = (work) => {
    setNotice('')
    setWorksError('')
    setRemoveTarget(work)
  }

  const confirmDeleteWork = async () => {
    if (!removeTarget || deleteBusy) return
    const target = removeTarget
    setDeleteBusy(true)
    setNotice('')
    setWorksError('')
    try {
      if (typeof api.deletePortfolioWork !== 'function') {
        throw new Error('Удаление работ пока недоступно. Попробуйте позже.')
      }
      const data = await api.deletePortfolioWork(target.id)
      const freshWorks = worksFromUser(data?.user)
      setState((prev) => {
        if (!prev.data) return prev
        const prevDesigner = prev.data.designer
        const nextDesigner = prevDesigner && prevDesigner.coverWorkId === target.id
          ? { ...prevDesigner, coverWorkId: null }
          : prevDesigner
        return {
          ...prev,
          data: {
            ...prev.data,
            designer: nextDesigner,
            works: (freshWorks || prev.data.works).filter((work) => work.id !== target.id),
          },
        }
      })
      setRemoveTarget(null)
      if (lightboxId === target.id) setLightboxId(null)
      if (editTarget?.id === target.id) setEditTarget(null)
      setNotice(`Работа «${target.title || 'Без названия'}» удалена из портфолио`)
      refetch({ quiet: true })
    } catch (err) {
      setRemoveTarget(null)
      setWorksError(describeActionError(err, 'Не удалось удалить работу'))
    } finally {
      setDeleteBusy(false)
    }
  }

  const setCoverWork = async (workId) => {
    const nextCoverId = workId || null
    if (!isOwner || guestPreview || coverBusyRef.current) return
    if ((state.data?.designer?.coverWorkId || null) === nextCoverId) return
    coverBusyRef.current = true
    setCoverBusyKey(nextCoverId ?? '__clear__')
    setNotice('')
    setWorksError('')
    try {
      await updateProfile({ portfolioCoverWorkId: nextCoverId })
      setState((prev) => {
        if (!prev.data?.designer) return prev
        return {
          ...prev,
          data: {
            ...prev.data,
            designer: { ...prev.data.designer, coverWorkId: nextCoverId },
          },
        }
      })
      const title = (state.data?.works || []).find((item) => item.id === nextCoverId)?.title
      setNotice(nextCoverId ? `Работа «${shortTitle(title, 40)}» назначена обложкой` : 'Обложка портфолио убрана')
    } catch (err) {
      setWorksError(describeActionError(err, 'Не удалось изменить обложку портфолио'))
    } finally {
      coverBusyRef.current = false
      setCoverBusyKey(null)
    }
  }

  const moveWork = async (work, direction) => {
    if (!isOwner || guestPreview || orderBusyRef.current || deleteBusy || coverBusyRef.current) return
    const currentWorks = state.data?.works || []
    const currentCoverId = state.data?.designer?.coverWorkId || null
    const hasCover = Boolean(currentCoverId && currentWorks.some((item) => item.id === currentCoverId))
    const visibleWorks = hasCover ? currentWorks.filter((item) => item.id !== currentCoverId) : currentWorks
    const visibleIndex = visibleWorks.findIndex((item) => item.id === work.id)
    if (visibleIndex < 0) return
    const targetVisibleIndex = direction < 0 ? visibleIndex - 1 : visibleIndex + 1
    if (targetVisibleIndex < 0 || targetVisibleIndex >= visibleWorks.length) return
    const neighbor = visibleWorks[targetVisibleIndex]
    const posA = currentWorks.findIndex((item) => item.id === work.id)
    const posB = currentWorks.findIndex((item) => item.id === neighbor.id)
    if (posA < 0 || posB < 0) return
    const nextWorks = [...currentWorks]
    nextWorks[posA] = currentWorks[posB]
    nextWorks[posB] = currentWorks[posA]
    const ids = nextWorks.map((item) => item.id)
    const previousIds = currentWorks.map((item) => item.id)

    orderBusyRef.current = true
    setOrderBusy(true)
    setNotice('')
    setWorksError('')
    setState((prev) => {
      if (!prev.data) return prev
      return { ...prev, data: { ...prev.data, works: orderWorksByIds(prev.data.works, ids) } }
    })

    try {
      const data = await api.request('/api/me/portfolio/works/reorder', {
        method: 'PATCH',
        body: { ids },
      })
      const responseWorks = Array.isArray(data?.works)
        ? data.works.filter((item) => item && typeof item === 'object')
        : null
      const userWorks = worksFromUser(data?.user)
      setState((prev) => {
        if (!prev.data) return prev
        const nextList = responseWorks && responseWorks.length > 0
          ? responseWorks
          : (userWorks && userWorks.length > 0 ? userWorks : orderWorksByIds(prev.data.works, ids))
        return { ...prev, data: { ...prev.data, works: nextList } }
      })
    } catch (err) {
      setState((prev) => {
        if (!prev.data) return prev
        return { ...prev, data: { ...prev.data, works: orderWorksByIds(prev.data.works, previousIds) } }
      })
      setWorksError(describeActionError(err, 'Не удалось изменить порядок работ'))
    } finally {
      orderBusyRef.current = false
      setOrderBusy(false)
    }
  }

  const designer = state.data?.designer || null
  const works = state.data?.works || []
  const maxWorks = Math.max(1, Math.floor(Number(designer?.maxWorks) || MAX_PORTFOLIO_WORKS))
  const maxWorksPerModel = Math.max(1, Math.floor(Number(designer?.maxWorksPerModel) || MAX_PORTFOLIO_WORKS_PER_MODEL))
  const coverId = designer?.coverWorkId || null
  const coverWork = coverId ? works.find((work) => work.id === coverId) || null : null
  const regularWorks = coverWork ? works.filter((work) => work.id !== coverWork.id) : works
  const displayWorks = coverWork ? [coverWork, ...regularWorks] : regularWorks
  const links = portfolioLinksOf(designer)
  const initial = designer?.name?.trim()?.[0] || ''
  const lightboxIndex = lightboxId !== null ? displayWorks.findIndex((work) => work.id === lightboxId) : -1
  const lightboxWork = lightboxIndex >= 0 ? displayWorks[lightboxIndex] : null
  const viewAsGuest = isOwner && guestPreview
  const canManage = isOwner && !guestPreview
  const coverBusy = coverBusyKey !== null
  const manageBusy = orderBusy || deleteBusy || coverBusy
  const atWorkLimit = works.length >= maxWorks
  const profileDate = formatProfileDate(designer?.createdAt)
  const shareUrl = designer ? portfolioPublicUrl(designer.id || userId) : ''
  const seoTitle = designer?.name
    ? `Портфолио ${designer.name} — JewelCast`
    : 'Портфолио дизайнера — JewelCast'
  const seoDescription = designer
    ? String(
      designer.portfolio?.trim()
      || `Портфолио ювелирного дизайнера ${designer.name || ''}: работы, украшения и ссылки.`.trim(),
    ).slice(0, 160)
    : 'Публичные работы ювелирного дизайнера в JewelCast: портфолио с рендерами украшений, описанием и ссылками.'
  const seoCanonical = designer?.id && typeof window !== 'undefined'
    ? `${window.location.origin}/p/${encodeURIComponent(designer.id)}`
    : undefined
  usePageMeta({
    title: seoTitle,
    description: seoDescription,
    noindex: Boolean(state.notFound || (!state.loading && !designer)),
    canonical: seoCanonical,
  })

  return (
    <div className="brand-bg relative min-h-screen overflow-hidden bg-bg text-text">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 opacity-60 [background:radial-gradient(ellipse_at_20%_0%,rgba(192,197,206,0.14),transparent_55%),radial-gradient(ellipse_at_90%_80%,rgba(212,175,55,0.10),transparent_50%)]"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 opacity-[0.06] [background-image:linear-gradient(rgba(255,255,255,0.6)_1px,transparent_1px),linear-gradient(90deg,rgba(255,255,255,0.6)_1px,transparent_1px)] [background-size:56px_56px]"
      />

      <div className="relative mx-auto max-w-5xl px-5 pb-10 pt-4 md:px-8 md:pt-7">
        <header className="safe-top">
          <div className="flex min-h-12 items-center justify-between gap-2">
            <Link
              to="/"
              aria-label="JewelCast — на главную"
              className="inline-flex min-h-11 min-w-0 items-center gap-2 rounded-lg text-silver transition-colors hover:text-white"
            >
              <Logo compact />
              <span className="brand-metal-text whitespace-nowrap text-xs font-bold tracking-[0.14em] xs:text-sm">JEWELCAST</span>
            </Link>
            <nav aria-label="Навигация" className="flex shrink-0 items-center gap-1">
              {isOwnProfile ? (
                <Link
                  to="/library"
                  className="inline-flex min-h-11 items-center whitespace-nowrap rounded-lg px-2 text-[11px] font-medium text-muted transition-colors hover:text-silver"
                >
                  ← В кабинет
                </Link>
              ) : (
                <span className="text-right text-[10px] uppercase leading-tight tracking-[0.16em] text-muted">
                  портфолио<br />дизайнера
                </span>
              )}
            </nav>
          </div>
        </header>

        <main id="main-content">
        {state.loading && (
          <div role="status" aria-live="polite" className="flex min-h-[50vh] flex-col items-center justify-center gap-3 text-muted">
            <Spinner className="h-6 w-6" />
            <span className="text-xs">Загружаем портфолио…</span>
          </div>
        )}

        {!state.loading && (state.error || state.notFound) && (
          <div role="alert" className="flex min-h-[50vh] flex-col items-center justify-center gap-3 text-center">
            <div className="flex h-14 w-14 items-center justify-center rounded-full border border-border bg-panel text-silver">
              <ShieldIcon className="h-6 w-6" />
            </div>
            <h1 className="text-lg font-semibold text-white">
              {state.notFound ? 'Портфолио не найдено' : 'Не удалось загрузить портфолио'}
            </h1>
            <div className="max-w-md break-words text-sm leading-relaxed text-muted">{state.error}</div>
            <div className="mt-2 flex w-full flex-col gap-2 xs:w-auto xs:flex-row">
              <button
                type="button"
                onClick={() => refetch()}
                className="inline-flex h-11 items-center justify-center rounded-lg bg-silver px-4 text-sm font-semibold text-bg transition hover:opacity-90"
              >
                Повторить
              </button>
              <Link
                to="/"
                className="inline-flex h-11 items-center justify-center rounded-lg border border-border px-4 text-sm text-silver transition-colors hover:border-silver/50"
              >
                На главную
              </Link>
            </div>
          </div>
        )}

        {!state.loading && designer && (
          <>
            {isDemoOwner && (
              <div
                role="status"
                className="mt-4 flex items-start gap-2.5 rounded-2xl border border-amber-400/30 bg-amber-400/10 px-4 py-3 text-xs leading-relaxed text-amber-100"
              >
                <ShieldIcon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <span className="min-w-0 break-words">
                  Демо-режим: портфолио открыто только для просмотра. Загрузка, редактирование и удаление работ недоступны.
                </span>
              </div>
            )}

            {viewAsGuest && (
              <section
                aria-label="Режим просмотра гостя"
                className="brand-glass relative mt-4 flex flex-col gap-3 rounded-2xl border border-silver/25 p-4 xs:flex-row xs:items-center xs:justify-between md:mt-6 md:p-5"
              >
                <div className="flex min-w-0 items-start gap-3">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-silver/30 bg-silver/10 text-silver">
                    <EyeIcon className="h-5 w-5" />
                  </span>
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-white">Режим просмотра гостя</div>
                    <p className="mt-1 max-w-2xl text-[11px] leading-relaxed text-muted md:text-xs">
                      Так портфолио видят гости: без кнопок управления, с водяным знаком JewelCast на каждом изображении.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setGuestPreview(false)}
                  className="inline-flex h-11 shrink-0 items-center justify-center gap-2 rounded-xl border border-silver/40 bg-silver/10 px-4 text-xs font-semibold text-silver transition hover:border-silver/60 hover:bg-silver/20"
                >
                  <EyeOffIcon className="h-4 w-4" />
                  Выйти
                </button>
              </section>
            )}

            {canManage && !editingProfile && (
              <section
                aria-label="Управление портфолио"
                className="brand-glass relative mt-4 rounded-2xl border border-silver/20 p-4 md:mt-6 md:p-5"
              >
                <div className="flex flex-col gap-4">
                  <div className="flex min-w-0 items-start gap-3">
                    <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-silver/30 bg-silver/10 text-silver">
                      <ShieldIcon className="h-5 w-5" />
                    </span>
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-white">Это ваше публичное портфолио</div>
                      <p className="mt-1 max-w-2xl text-[11px] leading-relaxed text-muted md:text-xs">
                        Гости видят галерею работ с водяным знаком JewelCast. Можно загрузить до {maxWorks} рендеров или фотографий — изображение автоматически уменьшается до 1600 px и подписывается.
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-col gap-2 xs:flex-row xs:flex-wrap">
                    <button
                      type="button"
                      onClick={copyPortfolioLink}
                      title={shareUrl || undefined}
                      aria-label={copiedLink ? 'Ссылка на портфолио скопирована' : 'Скопировать ссылку на портфолио'}
                      className="inline-flex h-11 items-center justify-center gap-2 rounded-xl border border-border px-4 text-xs font-semibold text-silver transition hover:border-silver/50"
                    >
                      {copiedLink ? <CheckIcon className="h-4 w-4 text-emerald-300" /> : <CopyIcon className="h-4 w-4" />}
                      {copiedLink ? 'Ссылка скопирована' : 'Скопировать ссылку'}
                    </button>
                    <button
                      type="button"
                      onClick={startEditingProfile}
                      disabled={profileBusy}
                      className="inline-flex h-11 items-center justify-center gap-2 rounded-xl border border-border px-4 text-xs font-semibold text-silver transition hover:border-silver/50 disabled:opacity-50"
                    >
                      <UserIcon className="h-4 w-4" />
                      Редактировать профиль
                    </button>
                    <button
                      type="button"
                      onClick={openUpload}
                      disabled={atWorkLimit}
                      title={atWorkLimit ? `Достигнут лимит ${maxWorks} работ` : undefined}
                      className="inline-flex h-11 items-center justify-center gap-2 rounded-xl bg-silver px-4 text-xs font-semibold text-bg transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <PlusIcon className="h-4 w-4" />
                      Добавить работу
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setGuestPreview(true)
                        setNotice('')
                        setWorksError('')
                        setCopyError('')
                        setProfileError('')
                      }}
                      disabled={profileBusy}
                      className="inline-flex h-11 items-center justify-center gap-2 rounded-xl border border-border px-4 text-xs font-semibold text-silver transition hover:border-silver/50 disabled:opacity-50"
                    >
                      <EyeIcon className="h-4 w-4" />
                      Как видят гости
                    </button>
                  </div>
                  {atWorkLimit && (
                    <div className="rounded-lg border border-amber-400/25 bg-amber-400/10 px-3 py-2 text-[11px] leading-relaxed text-amber-200">
                      Достигнут лимит {maxWorks} работ. Удалите одну из работ, чтобы добавить новую.
                    </div>
                  )}
                  {copyError && (
                    <div role="alert" className="text-[11px] leading-relaxed text-danger">{copyError}</div>
                  )}
                  <span role="status" aria-live="polite" className="sr-only">
                    {copiedLink ? 'Ссылка на портфолио скопирована' : ''}
                  </span>
                </div>
              </section>
            )}

            {notice && !viewAsGuest && (
              <div
                role="status"
                className="mt-4 break-words rounded-xl border border-emerald-400/25 bg-emerald-400/10 px-3.5 py-2.5 text-xs leading-relaxed text-emerald-300"
              >
                {notice}
              </div>
            )}

            {canManage && editingProfile ? (
              <section
                aria-labelledby="portfolio-profile-editor-heading"
                className="brand-glass mt-6 rounded-2xl border border-silver/25 p-4 md:mt-8 md:p-6"
              >
                <form onSubmit={saveProfile} noValidate className="space-y-5">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <h2 id="portfolio-profile-editor-heading" className="text-base font-bold text-white md:text-lg">
                        Профиль портфолио
                      </h2>
                      <p className="mt-1 text-[11px] leading-relaxed text-muted md:text-xs">
                        Заполните как профиль в Instagram — это увидят гости на публичной странице.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={cancelEditingProfile}
                      disabled={profileBusy}
                      aria-label="Закрыть редактирование профиля"
                      className="-mr-2 -mt-2 flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-muted transition-colors hover:bg-panelLight hover:text-white disabled:opacity-40"
                    >
                      <CloseIcon className="h-4 w-4" />
                    </button>
                  </div>

                  <fieldset disabled={profileBusy} className="m-0 min-w-0 space-y-5 border-0 p-0">
                    <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
                      <div className="flex shrink-0 items-center gap-3">
                        <div className="flex h-20 w-20 shrink-0 items-center justify-center overflow-hidden rounded-full border border-border bg-panelLight text-2xl font-bold text-silver">
                          {profileAvatar ? (
                            <img src={profileAvatar} alt="Фото профиля" className="h-full w-full object-cover" />
                          ) : profileName.trim() ? (
                            <span className="uppercase" aria-hidden="true">{profileName.trim()[0]}</span>
                          ) : (
                            <UserIcon className="h-8 w-8 text-muted" />
                          )}
                        </div>
                        <div className="flex flex-col gap-2">
                          <button
                            type="button"
                            onClick={() => avatarInputRef.current?.click()}
                            className="h-11 rounded-lg border border-border px-3 text-xs font-medium text-silver transition hover:border-silver/50"
                          >
                            Загрузить фото
                          </button>
                          {profileAvatar && (
                            <button
                              type="button"
                              onClick={() => setProfileAvatar(null)}
                              className="inline-flex h-11 items-center justify-center gap-1.5 rounded-lg border border-border px-3 text-xs text-muted transition hover:border-danger/40 hover:text-danger"
                            >
                              <TrashIcon className="h-3.5 w-3.5" />
                              Удалить фото
                            </button>
                          )}
                          <input
                            ref={avatarInputRef}
                            type="file"
                            accept="image/*"
                            className="sr-only"
                            tabIndex={-1}
                            aria-label="Выбрать фото профиля"
                            onChange={pickProfileAvatar}
                          />
                        </div>
                      </div>
                      <label className="block min-w-0 flex-1">
                        <span className="mb-1.5 block text-[11px] uppercase tracking-wider text-muted">Имя / ник</span>
                        <input
                          value={profileName}
                          onChange={(event) => {
                            setProfileName(event.target.value)
                            if (profileError) setProfileError('')
                          }}
                          maxLength={60}
                          required
                          minLength={2}
                          autoComplete="name"
                          placeholder="Например, Анна Ювелир"
                          className="h-11 w-full rounded-lg border border-border bg-bg px-3.5 text-base text-text placeholder:text-muted/60 outline-none transition focus:border-silver/60 focus:ring-1 focus:ring-silver/20 disabled:opacity-50 desktop:text-sm"
                        />
                      </label>
                    </div>

                    <label className="block">
                      <span className="mb-1.5 block text-[11px] uppercase tracking-wider text-muted">О себе</span>
                      <textarea
                        value={profileBio}
                        onChange={(event) => {
                          setProfileBio(event.target.value)
                          if (profileError) setProfileError('')
                        }}
                        rows={4}
                        maxLength={2000}
                        placeholder="Расскажите о себе: стиль, материалы, опыт, с какими задачами обращаться…"
                        className="w-full resize-y rounded-lg border border-border bg-bg px-3.5 py-2.5 text-base text-text placeholder:text-muted/60 outline-none transition focus:border-silver/60 focus:ring-1 focus:ring-silver/20 disabled:opacity-50 desktop:text-sm"
                      />
                      <span className="mt-1 block text-right text-[10px] text-muted">{profileBio.length}/2000</span>
                    </label>

                    <div>
                      <div className="flex flex-wrap items-end justify-between gap-3">
                        <div className="min-w-0">
                          <div className="text-[11px] uppercase tracking-wider text-muted">Ссылки</div>
                          <div className="mt-0.5 text-[10px] text-muted">
                            До 8 ссылок — иконка площадки подставится автоматически · {profileLinks.length}/8
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={addProfileLink}
                          disabled={profileBusy || profileLinks.length >= 8}
                          className="inline-flex h-11 items-center gap-1.5 rounded-lg border border-border px-3 text-xs text-silver transition hover:border-silver/50 disabled:opacity-40 desktop:h-9 desktop:text-[11px]"
                        >
                          <PlusIcon className="h-3.5 w-3.5" />
                          Добавить ссылку
                        </button>
                      </div>
                      <div className="mt-3 space-y-2">
                        {profileLinks.length === 0 && (
                          <div className="rounded-xl border border-dashed border-border px-3.5 py-3 text-[11px] leading-relaxed text-muted">
                            Ссылок пока нет. Добавьте Instagram, Telegram, Behance, Kwork или свой сайт — в шапке портфолио они появятся с понятными иконками.
                          </div>
                        )}
                        {profileLinks.map((row, index) => {
                          const meta = portfolioLinkMeta(row.url, row.label)
                          return (
                            <div
                              key={row.key}
                              className="grid grid-cols-[44px_minmax(0,1fr)_44px] items-center gap-2 sm:grid-cols-[44px_minmax(0,150px)_minmax(0,1fr)_44px]"
                            >
                              <span
                                className="flex h-11 w-11 items-center justify-center rounded-lg border border-border bg-bg text-silver"
                                title={meta.name}
                              >
                                <PortfolioLinkIcon url={row.url} label={row.label} className="h-4 w-4" />
                              </span>
                              <input
                                value={row.label}
                                onChange={(event) => patchProfileLink(row.key, { label: event.target.value })}
                                list="portfolio-link-presets"
                                maxLength={40}
                                placeholder="Площадка"
                                aria-label={`Название площадки ${index + 1}`}
                                className="h-11 w-full min-w-0 rounded-lg border border-border bg-bg px-3 text-base text-text placeholder:text-muted/50 outline-none transition focus:border-silver/60 focus:ring-1 focus:ring-silver/20 disabled:opacity-50 desktop:text-sm"
                              />
                              <input
                                value={row.url}
                                onChange={(event) => patchProfileLink(row.key, { url: event.target.value })}
                                inputMode="url"
                                autoComplete="url"
                                maxLength={500}
                                placeholder="https://instagram.com/…"
                                aria-label={`Ссылка ${index + 1}`}
                                className="col-span-2 h-11 w-full min-w-0 rounded-lg border border-border bg-bg px-3 text-base text-text placeholder:text-muted/50 outline-none transition focus:border-silver/60 focus:ring-1 focus:ring-silver/20 disabled:opacity-50 sm:col-span-1 desktop:text-sm"
                              />
                              <button
                                type="button"
                                onClick={() => removeProfileLink(row.key)}
                                disabled={profileBusy}
                                title="Удалить ссылку"
                                aria-label={`Удалить ссылку ${index + 1}`}
                                className="flex h-11 w-11 items-center justify-center rounded-lg border border-border text-muted transition hover:border-danger/40 hover:text-danger disabled:opacity-40"
                              >
                                <TrashIcon className="h-4 w-4" />
                              </button>
                            </div>
                          )
                        })}
                        <datalist id="portfolio-link-presets">
                          {PORTFOLIO_LINK_PRESETS.map((label) => <option key={label} value={label} />)}
                        </datalist>
                      </div>
                    </div>
                  </fieldset>

                  {profileError && (
                    <div
                      role="alert"
                      className="break-words rounded-lg border border-danger/30 bg-danger/10 px-3.5 py-2.5 text-xs leading-relaxed text-danger"
                    >
                      {profileError}
                    </div>
                  )}

                  <div className="flex flex-col gap-2 xs:flex-row">
                    <button
                      type="submit"
                      disabled={profileBusy}
                      className="inline-flex h-11 flex-1 items-center justify-center gap-2 rounded-lg bg-silver text-sm font-semibold text-bg transition hover:opacity-90 disabled:opacity-50"
                    >
                      {profileBusy && <Spinner className="h-4 w-4" />}
                      {profileBusy ? 'Сохраняем…' : 'Сохранить профиль'}
                    </button>
                    <button
                      type="button"
                      onClick={cancelEditingProfile}
                      disabled={profileBusy}
                      className="h-11 rounded-lg border border-border px-4 text-sm text-silver transition hover:border-silver/50 disabled:opacity-40"
                    >
                      Отмена
                    </button>
                  </div>
                </form>
              </section>
            ) : (
              <section
                aria-labelledby="portfolio-designer-name"
                className="mt-6 flex flex-col gap-5 border-b border-border pb-7 sm:flex-row sm:items-start md:mt-8 md:pb-9"
              >
                <div className="brand-avatar flex h-20 w-20 shrink-0 items-center justify-center overflow-hidden rounded-full border border-border bg-panelLight text-3xl font-bold uppercase text-silver md:h-24 md:w-24 md:text-4xl">
                  {designer.avatar ? (
                    <img src={designer.avatar} alt={`Аватар ${designer.name || 'дизайнера'}`} className="h-full w-full object-cover" />
                  ) : initial ? (
                    <span aria-hidden="true">{initial}</span>
                  ) : (
                    <UserIcon className="h-9 w-9 text-muted" />
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <h1
                    id="portfolio-designer-name"
                    className="brand-metal-text break-words text-2xl font-bold tracking-tight xs:text-3xl md:text-4xl"
                  >
                    {designer.name || 'Дизайнер'}
                  </h1>
                  <div className="mt-2 text-[10px] uppercase tracking-[0.18em] text-muted md:text-xs">
                    Портфолио дизайнера украшений
                  </div>
                  {designer.portfolio ? (
                    <p className="mt-4 max-w-3xl whitespace-pre-wrap break-words text-sm leading-relaxed text-silver/90 md:text-base">
                      {designer.portfolio}
                    </p>
                  ) : canManage ? (
                    <p className="mt-4 text-xs text-muted md:text-sm">Добавьте описание о себе — гости увидят его здесь.</p>
                  ) : null}
                  {profileDate && (
                    <div className="mt-3 text-[11px] text-muted">
                      На JewelCast с <time dateTime={parseDate(designer.createdAt)?.toISOString()}>{profileDate}</time>
                    </div>
                  )}
                  {links.length > 0 && (
                    <div className="mt-4 flex flex-wrap gap-2">
                      {links.map((link, index) => {
                        const meta = portfolioLinkMeta(link.url, link.label)
                        const label = link.label && link.label.toLowerCase() !== 'портфолио' ? link.label : meta.name
                        return (
                          <a
                            key={`${link.url}-${index}`}
                            href={link.url}
                            target="_blank"
                            rel="noopener noreferrer nofollow"
                            title={link.url}
                            className="inline-flex min-h-11 max-w-full items-center gap-2 rounded-xl border border-border bg-panel/60 px-3 py-1 text-xs text-silver transition-colors hover:border-silver/50 hover:text-white desktop:min-h-9"
                          >
                            <PortfolioLinkIcon url={link.url} label={link.label} className="h-4 w-4 shrink-0 text-silver" />
                            <span className="flex min-w-0 flex-col text-left leading-tight">
                              <span className="break-words font-medium">{label}</span>
                              {meta.host && <span className="max-w-[220px] break-all text-[10px] text-muted">{meta.host}</span>}
                            </span>
                            <span className="shrink-0 text-[10px] text-muted" aria-hidden="true">↗</span>
                          </a>
                        )
                      })}
                    </div>
                  )}
                  {canManage && links.length === 0 && (
                    <button
                      type="button"
                      onClick={startEditingProfile}
                      className="mt-4 inline-flex min-h-11 items-center gap-1.5 text-xs text-silver underline decoration-silver/30 underline-offset-4 transition-colors hover:text-white"
                    >
                      <LinkIcon className="h-3.5 w-3.5" />
                      Добавить ссылки на соцсети и профили
                    </button>
                  )}
                </div>
              </section>
            )}

            <section className="mt-8 md:mt-10" aria-labelledby="portfolio-works-heading">
              <div className="flex flex-wrap items-end justify-between gap-3">
                <div className="min-w-0">
                  <h2 id="portfolio-works-heading" className="text-lg font-bold text-white md:text-xl">Работы</h2>
                  <div className="mt-1 text-xs text-muted">
                    {canManage
                      ? 'Так портфолио видят гости · водяной знак JewelCast на каждом изображении'
                      : 'Нажмите на работу, чтобы открыть её крупнее'}
                  </div>
                </div>
                <div
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-border bg-panel/60 px-3 py-1.5 text-xs text-muted"
                  aria-label={canManage ? `Загружено ${works.length} из ${maxWorks} работ` : worksLabel(works.length)}
                >
                  <EyeIcon className="h-3.5 w-3.5" aria-hidden="true" />
                  {canManage ? `${works.length} / ${maxWorks}` : worksLabel(works.length)}
                </div>
              </div>

              {worksError && !viewAsGuest && (
                <div
                  role="alert"
                  className="mt-4 break-words rounded-xl border border-danger/30 bg-danger/10 px-3.5 py-2.5 text-xs leading-relaxed text-danger"
                >
                  {worksError}
                </div>
              )}

              {works.length === 0 ? (
                canManage ? (
                  <div className="mt-6 rounded-2xl border border-dashed border-border px-6 py-14 text-center">
                    <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full border border-border bg-panel text-silver">
                      <UploadIcon className="h-6 w-6" />
                    </div>
                    <div className="mt-4 text-sm font-semibold text-white">В портфолио пока нет работ</div>
                    <div className="mx-auto mt-1.5 max-w-md text-xs leading-relaxed text-muted">
                      Добавьте первый рендер или фотографию — изображение автоматически получит водяной знак JewelCast.
                    </div>
                    <button
                      type="button"
                      onClick={openUpload}
                      disabled={atWorkLimit}
                      className="mt-5 inline-flex h-11 items-center justify-center gap-2 rounded-xl bg-silver px-4 text-xs font-semibold text-bg transition hover:opacity-90 disabled:opacity-50"
                    >
                      <PlusIcon className="h-4 w-4" />
                      Добавить первую работу
                    </button>
                  </div>
                ) : (
                  <div className="mt-6 rounded-2xl border border-dashed border-border px-6 py-14 text-center">
                    <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full border border-border bg-panel text-silver">
                      <UploadIcon className="h-6 w-6" />
                    </div>
                    <div className="mt-4 text-sm font-semibold text-white">Дизайнер ещё не добавил работы</div>
                    <div className="mx-auto mt-1.5 max-w-md text-xs leading-relaxed text-muted">
                      Здесь появятся рендеры и фотографии работ. Загляните позже.
                    </div>
                  </div>
                )
              ) : (
                <>
                  {coverWork && (() => {
                    const coverTitle = String(coverWork.title || '').trim()
                    const coverDescription = String(coverWork.description || '').trim()
                    const coverDate = formatWorkDate(coverWork.createdAt)
                    const coverAlt = coverTitle
                      ? `Работа «${coverTitle}»${designer.name ? ` — ${designer.name}` : ''}`
                      : designer.name
                        ? `Работа дизайнера ${designer.name}`
                        : 'Работа дизайнера'
                    const isDeletingCover = deleteBusy && removeTarget?.id === coverWork.id
                    return (
                      <article
                        className="brand-card mt-5 overflow-hidden rounded-2xl border border-silver/30 bg-panel"
                        aria-label={`Обложка портфолио: ${coverTitle || 'Без названия'}`}
                      >
                        <div className="grid md:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]">
                          <button
                            type="button"
                            onClick={() => setLightboxId(coverWork.id)}
                            aria-label={`Открыть работу «${coverTitle || 'Без названия'}» крупнее`}
                            className="group relative block aspect-[4/3] w-full overflow-hidden bg-black/70 text-left md:aspect-auto md:min-h-[320px]"
                          >
                            <img
                              src={workImageSrc(coverWork)}
                              alt={coverAlt}
                              decoding="async"
                              className="absolute inset-0 h-full w-full object-contain transition-transform duration-300 group-hover:scale-[1.02]"
                            />
                            <PortfolioWatermark prominent />
                            <span className="pointer-events-none absolute left-2 top-2 inline-flex items-center gap-1.5 rounded-full border border-[#E2C275]/40 bg-black/70 px-2.5 py-1 text-[10px] font-semibold uppercase tracking-[0.12em] text-[#F0D48A]">
                              <StarIcon className="h-3 w-3" />
                              Обложка
                            </span>
                            <span
                              aria-hidden="true"
                              className="pointer-events-none absolute right-2 top-2 inline-flex items-center gap-1 rounded-full border border-white/20 bg-black/70 px-2 py-1 text-[10px] font-medium text-white/90 opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100"
                            >
                              <EyeIcon className="h-3 w-3" />
                              Увеличить
                            </span>
                          </button>
                          <div className="flex min-w-0 flex-col p-4 md:p-5">
                            <div className="inline-flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.16em] text-[#E2C275]">
                              <StarIcon className="h-3.5 w-3.5" />
                              Обложка портфолио
                            </div>
                            <h3 className="mt-2 break-words text-lg font-bold text-white md:text-xl">
                              {coverTitle || 'Без названия'}
                            </h3>
                            {coverDescription ? (
                              <p className="mt-2 whitespace-pre-line break-words text-sm leading-relaxed text-muted">
                                {coverDescription}
                              </p>
                            ) : null}
                            <div className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1 text-[10px] text-muted md:text-[11px]">
                              {coverDate ? <span>{coverDate}</span> : null}
                              {coverDate && coverWork.width && coverWork.height ? <span aria-hidden="true">·</span> : null}
                              {coverWork.width && coverWork.height ? <span>{coverWork.width} × {coverWork.height} px</span> : null}
                            </div>
                            {canManage && (
                              <div className="mt-4 space-y-2 border-t border-border/70 pt-4 md:mt-auto">
                                <button
                                  type="button"
                                  onClick={() => setCoverWork(null)}
                                  disabled={manageBusy}
                                  aria-label="Убрать обложку"
                                  className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-lg border border-border px-3 text-xs font-medium text-silver transition hover:border-silver/50 disabled:cursor-not-allowed disabled:opacity-40"
                                >
                                  {coverBusyKey === '__clear__' ? <Spinner className="h-3.5 w-3.5" /> : <StarOffIcon className="h-3.5 w-3.5" />}
                                  Убрать обложку
                                </button>
                                <div className="grid grid-cols-2 gap-2">
                                  <button
                                    type="button"
                                    onClick={() => openEditWork(coverWork)}
                                    disabled={manageBusy}
                                    aria-label={`Редактировать работу «${coverTitle || 'Без названия'}»`}
                                    className="inline-flex h-11 items-center justify-center rounded-lg border border-border px-2 text-xs font-medium text-silver transition hover:border-silver/50 disabled:opacity-40"
                                  >
                                    Редактировать
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => openRemoveWork(coverWork)}
                                    disabled={manageBusy}
                                    aria-label={`Удалить работу «${coverTitle || 'Без названия'}»`}
                                    className="inline-flex h-11 items-center justify-center gap-1.5 rounded-lg border border-danger/30 px-2 text-xs font-medium text-danger transition hover:bg-danger/10 disabled:opacity-40"
                                  >
                                    {isDeletingCover ? <Spinner className="h-3.5 w-3.5" /> : <TrashIcon className="h-3.5 w-3.5" />}
                                    Удалить
                                  </button>
                                </div>
                              </div>
                            )}
                          </div>
                        </div>
                      </article>
                    )
                  })()}

                  {regularWorks.length > 0 && (
                    <div className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-2 md:gap-5 lg:grid-cols-3">
                      {regularWorks.map((work, index) => {
                        const title = String(work.title || '').trim()
                        const description = String(work.description || '').trim()
                        const workDate = formatWorkDate(work.createdAt)
                        const imageAlt = title
                          ? `Работа «${title}»${designer.name ? ` — ${designer.name}` : ''}`
                          : designer.name
                            ? `Работа дизайнера ${designer.name}`
                            : 'Работа дизайнера'
                        const isDeleting = deleteBusy && removeTarget?.id === work.id
                        const moveUpDisabled = !canManage || manageBusy || index === 0
                        const moveDownDisabled = !canManage || manageBusy || index === regularWorks.length - 1
                        return (
                          <article
                            key={work.id}
                            className="brand-card group flex flex-col overflow-hidden rounded-2xl border border-border bg-panel"
                          >
                            <button
                              type="button"
                              onClick={() => setLightboxId(work.id)}
                              aria-label={`Открыть работу «${title || 'Без названия'}» крупнее`}
                              className="relative block aspect-[4/3] w-full overflow-hidden bg-black/60 text-left"
                            >
                              <img
                                src={workImageSrc(work)}
                                alt={imageAlt}
                                loading="lazy"
                                decoding="async"
                                className="h-full w-full object-contain transition-transform duration-300 group-hover:scale-[1.02]"
                              />
                              <PortfolioWatermark />
                              <span
                                aria-hidden="true"
                                className="pointer-events-none absolute left-2 top-2 inline-flex items-center gap-1 rounded-full border border-white/20 bg-black/70 px-2 py-1 text-[10px] font-medium text-white/90 opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100"
                              >
                                <EyeIcon className="h-3 w-3" />
                                Увеличить
                              </span>
                            </button>
                            <div className="flex min-w-0 flex-1 flex-col p-4">
                              <h3 className="break-words text-sm font-semibold text-white md:text-base">
                                {title || 'Без названия'}
                              </h3>
                              {description ? (
                                <p className="mt-1.5 whitespace-pre-line break-words text-xs leading-relaxed text-muted md:text-sm">
                                  {description}
                                </p>
                              ) : null}
                              <div className="mt-auto pt-3">
                                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[10px] text-muted md:text-[11px]">
                                  {workDate ? <span>{workDate}</span> : null}
                                  {workDate && work.width && work.height ? <span aria-hidden="true">·</span> : null}
                                  {work.width && work.height ? <span>{work.width} × {work.height} px</span> : null}
                                </div>
                                {canManage && (
                                  <div className="mt-3 space-y-2 border-t border-border/70 pt-3">
                                    <div className="flex items-stretch gap-2">
                                      <button
                                        type="button"
                                        onClick={() => moveWork(work, -1)}
                                        disabled={moveUpDisabled}
                                        aria-label="Переместить работу выше"
                                        title="Переместить выше"
                                        className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-border text-silver transition hover:border-silver/50 disabled:cursor-not-allowed disabled:opacity-40"
                                      >
                                        <ArrowUpIcon className="h-4 w-4" />
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => moveWork(work, 1)}
                                        disabled={moveDownDisabled}
                                        aria-label="Переместить работу ниже"
                                        title="Переместить ниже"
                                        className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-border text-silver transition hover:border-silver/50 disabled:cursor-not-allowed disabled:opacity-40"
                                      >
                                        <ArrowDownIcon className="h-4 w-4" />
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => setCoverWork(work.id)}
                                        disabled={manageBusy}
                                        className="inline-flex h-11 min-w-0 flex-1 items-center justify-center gap-1.5 rounded-lg border border-border px-2 text-xs font-medium text-silver transition hover:border-silver/50 disabled:cursor-not-allowed disabled:opacity-40"
                                      >
                                        {coverBusyKey === work.id ? <Spinner className="h-3.5 w-3.5" /> : <StarIcon className="h-3.5 w-3.5 shrink-0" />}
                                        <span className="truncate">Сделать обложкой</span>
                                      </button>
                                    </div>
                                    <div className="grid grid-cols-2 gap-2">
                                      <button
                                        type="button"
                                        onClick={() => openEditWork(work)}
                                        disabled={manageBusy}
                                        aria-label={`Редактировать работу «${title || 'Без названия'}»`}
                                        className="inline-flex h-11 items-center justify-center rounded-lg border border-border px-2 text-xs font-medium text-silver transition hover:border-silver/50 disabled:opacity-40"
                                      >
                                        Редактировать
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => openRemoveWork(work)}
                                        disabled={manageBusy}
                                        aria-label={`Удалить работу «${title || 'Без названия'}»`}
                                        className="inline-flex h-11 items-center justify-center gap-1.5 rounded-lg border border-danger/30 px-2 text-xs font-medium text-danger transition hover:bg-danger/10 disabled:opacity-40"
                                      >
                                        {isDeleting ? <Spinner className="h-3.5 w-3.5" /> : <TrashIcon className="h-3.5 w-3.5" />}
                                        Удалить
                                      </button>
                                    </div>
                                  </div>
                                )}
                              </div>
                            </div>
                          </article>
                        )
                      })}
                    </div>
                  )}
                </>
              )}
            </section>
          </>
        )}
        </main>
      </div>
      <div className="safe-bottom-spacer" aria-hidden="true" />

      <PortfolioLightboxModal
        open={Boolean(lightboxWork)}
        works={displayWorks}
        index={lightboxIndex >= 0 ? lightboxIndex : 0}
        designerName={designer?.name || ''}
        onClose={() => setLightboxId(null)}
        onNavigate={(nextIndex) => {
          const nextWork = displayWorks[nextIndex]
          if (nextWork) setLightboxId(nextWork.id)
        }}
      />

      {canManage && (
        <>
          <PortfolioAddWorkModal
            open={uploadOpen}
            onClose={() => {
              setUploadOpen(false)
              setAddModelId('')
            }}
            onUpload={uploadWork}
            onUploadMany={uploadWorks}
            initialModelId={addModelId}
            count={works.length}
            limit={maxWorks}
            works={works}
            maxPerModel={maxWorksPerModel}
          />
          <PortfolioWorkEditModal
            open={Boolean(editTarget)}
            work={editTarget}
            onClose={() => setEditTarget(null)}
            onSave={updateWork}
          />
          <ConfirmDialog
            open={Boolean(removeTarget)}
            title="Удалить работу из портфолио?"
            message={removeTarget
              ? `Работа «${shortTitle(removeTarget.title)}» исчезнет из публичного портфолио.${coverWork && coverWork.id === removeTarget.id ? ' Она также перестанет быть обложкой.' : ''} Это действие нельзя отменить.`
              : ''}
            confirmLabel={deleteBusy ? 'Удаляем…' : 'Удалить работу'}
            cancelLabel="Отмена"
            tone="danger"
            busy={deleteBusy}
            onConfirm={confirmDeleteWork}
            onClose={() => {
              if (!deleteBusy) setRemoveTarget(null)
            }}
          />
          <ConfirmDialog
            open={Boolean(confirmDiscardProfile)}
            title="Закрыть без сохранения?"
            message="Изменения в профиле портфолио не сохранены. Если закрыть редактор сейчас, они пропадут."
            confirmLabel="Закрыть без сохранения"
            cancelLabel="Продолжить редактирование"
            tone="danger"
            onConfirm={closeProfileEditor}
            onClose={() => setConfirmDiscardProfile(false)}
          />
        </>
      )}
    </div>
  )
}
