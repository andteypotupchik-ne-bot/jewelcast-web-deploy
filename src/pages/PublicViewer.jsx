import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useParams, Link } from 'react-router-dom'
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader'
import { useStore } from '../store'
import { api, getVisitorId, setLinkPassword, getVisitorHeaders } from '../api'
import { streamSSE } from '../sse'
import { decodePreviewBuffer } from '../previewCodec'
import useMediaQuery from '../useMediaQuery'
import Viewport from '../components/Viewport'
import Logo from '../components/ui/Logo'
import Modal from '../components/ui/Modal'
import Tutorial from '../components/Tutorial'
import DownloadModal from '../components/viewer/DownloadModal'
import CommentModal from '../components/viewer/CommentModal'
import CommentsPanel from '../components/viewer/CommentsPanel'
import ModelInfoPanel from '../components/viewer/ModelInfoPanel'
import ViewerDock from '../components/viewer/ViewerDock'
import PartSwitcher from '../components/viewer/PartSwitcher'
import { Spinner } from '../components/ui/Bits'
import { downloadSTL, shrinkFactor } from '../utils'
import {
  DownloadIcon, TrashIcon, MessageIcon, RulerIcon, HomeIcon, CloseIcon, CheckIcon, LinkIcon,
  MoreIcon, FullscreenIcon, ArrowLeftIcon,
} from '../components/ui/icons'

const TABS = [
  { id: 'info', label: 'Модель', icon: HomeIcon },
  { id: 'comments', label: 'Правки', icon: MessageIcon },
]

const PUBLIC_TOUR_KEY = 'jewelcast_public_tour_v1'
const TOUCH_HINT_KEY = 'jewelcast_public_touch_hint_v1'
const WATERMARK_TILES = Array.from({ length: 12 }, (_, index) => index)
const PUBLIC_TOUR_STEPS = [
  {
    target: 'client-view',
    title: '3D-просмотр модели',
    text: 'Вращайте изделие мышью или пальцем, приближайте колесом или жестом. Справа — вес, габариты и параметры модели.',
  },
  {
    target: 'client-dock',
    title: 'Инструменты просмотра',
    text: 'Линейка, правки, сечение, режимы solid / сетка / x-ray, металл и сброс камеры — на нижней панели. Для правки включите иконку сообщения и кликните по изделию.',
  },
  {
    target: 'client-download',
    title: 'Скачать модель',
    text: 'STL для печати или фрезеровки. Здесь же можно включить компенсацию усадки для литья.',
  },
  {
    target: 'client-card',
    title: 'Техническая карта',
    text: 'PNG или PDF A4 с видами, размерами, весом и материалом — без регистрации.',
  },
  {
    target: 'client-help',
    title: 'Подсказки всегда рядом',
    text: 'Запустить этот мини-туториал заново можно кнопкой с вопросительным знаком.',
  },
]
const MOBILE_PUBLIC_TOUR_STEPS = [
  {
    target: 'client-view',
    title: '3D-просмотр модели',
    text: 'Вращайте изделие одним пальцем, приближайте щипком. Вес металла и вставок показан поверх модели, остальные параметры — в кнопке «Панель».',
  },
  {
    target: 'client-dock',
    title: 'Инструменты просмотра',
    text: 'Линейка, правка, сечение, режим вида, металл и сброс камеры — на нижней панели. Для правки включите «Правка» и коснитесь изделия.',
  },
  {
    target: 'client-download',
    title: 'Скачать модель',
    text: 'STL для печати или фрезеровки. Здесь же можно включить компенсацию усадки для литья.',
  },
  {
    target: 'client-more',
    title: 'Техкарта и полный экран',
    text: 'Техкарта PNG/PDF, полный экран и подсказки — в меню «⋯» в шапке.',
  },
  {
    target: 'client-more',
    title: 'Подсказки всегда рядом',
    text: 'Запустить этот мини-туториал заново можно через «⋯» → «Как смотреть».',
  },
]

export default function PublicViewer() {
  const { token } = useParams()
  const copyMark = useMemo(() => `${getVisitorId().slice(0, 8)} · ${token.slice(0, 8)}`, [token])
  const setModel = useStore((s) => s.setModel)
  const clearModel = useStore((s) => s.clearModel)
  const setStonesTable = useStore((s) => s.setStonesTable)
  const setStonesUrl = useStore((s) => s.setStonesUrl)
  const clearMeasurements = useStore((s) => s.clearMeasurements)
  const setActiveTool = useStore((s) => s.setActiveTool)
  const setIsExporting = useStore((s) => s.setIsExporting)
  const setExportShrink = useStore((s) => s.setExportShrink)
  const setExportInkSaver = useStore((s) => s.setExportInkSaver)
  const setExportFormat = useStore((s) => s.setExportFormat)
  const setClippingEnabled = useStore((s) => s.setClippingEnabled)
  const activeMaterialId = useStore((s) => s.activeMaterialId)
  const materials = useStore((s) => s.materials)
  const activeMaterial = materials.find((m) => m.id === activeMaterialId)
  const modelUrl = useStore((s) => s.modelUrl)
  const isTouchUi = useMediaQuery('(max-width: 1023px), (pointer: coarse)')

  const [state, setState] = useState('loading')
  const [meta, setMeta] = useState(null)
  const [comments, setComments] = useState([])
  const [selectedPart, setSelectedPart] = useState('assembly')
  const [tab, setTab] = useState('info')
  const [panelOpen, setPanelOpen] = useState(false)
  const [moreOpen, setMoreOpen] = useState(false)
  const [focusMode, setFocusMode] = useState(false)
  const focusHistoryRef = useRef(false)
  const viewerTokenRef = useRef('')
  const stonesTokenRef = useRef('')
  const tokenUsedRef = useRef({ model: false, stones: false })
  const [showGestureHint, setShowGestureHint] = useState(false)
  const [download, setDownload] = useState({ open: false, kind: 'model' })
  const [downloading, setDownloading] = useState(false)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [commentPoint, setCommentPoint] = useState(null)
  const [commentOpen, setCommentOpen] = useState(false)
  const [savingComment, setSavingComment] = useState(false)
  const [selectedComment, setSelectedComment] = useState(null)
  const [commentToDelete, setCommentToDelete] = useState(null)
  const [deletingComment, setDeletingComment] = useState(false)
  const [error, setError] = useState('')
  const [toast, setToast] = useState('')
  const [password, setPassword] = useState(() => {
    try {
      return sessionStorage.getItem(`jc_link_pw_${token}`) || ''
    } catch {
      return ''
    }
  })
  const [passwordInput, setPasswordInput] = useState('')
  const [passwordError, setPasswordError] = useState('')
  const [tourOpen, setTourOpen] = useState(false)
  const [finishOpen, setFinishOpen] = useState(false)
  const [finishing, setFinishing] = useState(false)

  const visitorLabel = meta?.visitor?.label || ''
  const adminPreview = Boolean(meta?.adminPreview)
  const portfolioView = Boolean(meta?.portfolioView)
  const readOnlyView = adminPreview || portfolioView
  const demoLink = Boolean(meta?.demoLink)
  const canFinish = !readOnlyView && !demoLink
  const model = meta?.model
  const downloadsDisabled = Boolean(model?.downloadsDisabled)
  const canDownload = !portfolioView && !downloadsDisabled
  const parts = model?.parts || []
  const stonesVersion = model?.stones ? String(model.stones.createdAt || model.stones.size || '') : ''
  const activePart = selectedPart === 'assembly' ? null : parts.find((part) => part.id === selectedPart) || null
  const activeStats = activePart?.stats || model?.stats
  const activeMesh = activePart?.meshCheck || model?.meshCheck
  const activePartName = activePart?.name || ''
  const activeComments = useMemo(
    () => comments.filter((comment) => (comment.partId || 'assembly') === selectedPart),
    [comments, selectedPart],
  )
  const commentCounts = useMemo(() => {
    const counts = {}
    for (const comment of comments) {
      if (comment.resolved) continue
      const key = comment.partId || 'assembly'
      counts[key] = (counts[key] || 0) + 1
    }
    return counts
  }, [comments])

  const load = useCallback(async () => {
    setLinkPassword(password)
    try {
      const result = await api.publicMeta(token)
      if (result.deleted) {
        setState('deleted')
        setMeta(result)
        setError('')
        return
      }
      viewerTokenRef.current = result.viewerToken || ''
      stonesTokenRef.current = result.stonesToken || result.viewerToken || ''
      tokenUsedRef.current = { model: false, stones: false }
      setMeta(result)
      setComments(result.model.comments || [])
      setStonesTable(result.model.stonesTable || [])
      setError('')
      setPasswordError('')
      setState('ready')
    } catch (err) {
      if (err.status === 401) {
        setState('locked')
        setPasswordError(err.data?.error === 'bad_password' ? 'Неверный пароль' : '')
        try {
          sessionStorage.removeItem(`jc_link_pw_${token}`)
        } catch {
          // ignore
        }
        return
      }
      setError(err.message || 'Ссылка недействительна')
      setState(err.status === 404 ? 'missing' : 'error')
    }
  }, [token, password, setStonesTable])

  useEffect(() => {
    // Публичные страницы моделей не должны попадать в поиск и кэш роботов.
    const meta = document.createElement('meta')
    meta.name = 'robots'
    meta.content = 'noindex, nofollow, noarchive, nosnippet'
    document.head.appendChild(meta)
    return () => meta.remove()
  }, [])

  useEffect(() => {
    setState('loading')
    setMeta(null)
    setComments([])
    setSelectedPart('assembly')
    setSelectedComment(null)
    setError('')
    setPasswordError('')
    setFinishOpen(false)
    setFinishing(false)
    setStonesTable([])
    load()
  }, [load, token, setStonesTable])

  const unlockLink = (event) => {
    event.preventDefault()
    const next = passwordInput.trim()
    if (!next) {
      setPasswordError('Введите пароль')
      return
    }
    try {
      sessionStorage.setItem(`jc_link_pw_${token}`, next)
    } catch {
      // ignore
    }
    setPasswordInput('')
    if (next === password) load()
    else setPassword(next)
  }

  useEffect(() => {
    if (!model?.fileUrl) return undefined
    let cancelled = false
    let objectUrl = null
    let stonesObjectUrl = null
    const part = selectedPart === 'assembly' ? null : (model.parts || []).find((item) => item.id === selectedPart)
    const baseUrl = part
      ? `/api/public/${token}/model?part=${encodeURIComponent(part.id)}`
      : `/api/public/${token}/model`

    const refreshTokens = async () => {
      try {
        const fresh = await api.publicMeta(token)
        if (!fresh?.viewerToken) return false
        viewerTokenRef.current = fresh.viewerToken
        stonesTokenRef.current = fresh.stonesToken || fresh.viewerToken
        tokenUsedRef.current = { model: false, stones: false }
        if (!fresh.deleted) {
          setMeta(fresh)
          setComments(fresh.model?.comments || [])
        }
        return true
      } catch {
        return false
      }
    }

    const tokenFor = (kind) => (kind === 'stones' ? stonesTokenRef.current : viewerTokenRef.current)

    const fetchPreviewBlob = async (url, kind = 'model') => {
      const request = () => {
        const headers = getVisitorHeaders()
        const tokenValue = tokenFor(kind)
        if (tokenValue) headers['x-jewelcast-view'] = tokenValue
        return fetch(url, { credentials: 'include', headers })
      }
      let response = await request()
      if (response.status === 403) {
        // Сессия просмотра одноразовая/могла истечь: обновляем метаданные и пробуем снова.
        if (await refreshTokens()) response = await request()
      }
      if (!response.ok) throw new Error('Не удалось загрузить файл модели')
      tokenUsedRef.current[kind] = true
      const encoding = response.headers.get('x-jewelcast-encoding') || ''
      const raw = await response.arrayBuffer()
      const decoded = decodePreviewBuffer(raw, tokenFor(kind), encoding, `visitor:${getVisitorId().slice(0, 16)}`)
      return new Blob([decoded], { type: 'model/stl' })
    }

    const loadPart = async () => {
      try {
        if (tokenUsedRef.current.model) await refreshTokens()
        const blob = await fetchPreviewBlob(baseUrl, 'model')
        if (cancelled) return
        objectUrl = URL.createObjectURL(blob)
        setModel(
          objectUrl,
          part ? `${model.name} · ${part.name}` : model.name,
          part?.stats || model.stats,
          part?.meshCheck || model.meshCheck,
          {
            fileName: part?.fileName || model.fileName || model.name,
            ownerName: model.ownerName || '',
            partsCount: (model.parts || []).length,
            stonesUrl: null,
            stonesTable: model.stonesTable || [],
          },
        )
        if (!part && model.stones) {
          try {
            if (tokenUsedRef.current.stones) await refreshTokens()
            const stonesBlob = await fetchPreviewBlob(`/api/public/${token}/stones?v=${encodeURIComponent(stonesVersion)}`, 'stones')
            if (cancelled || stonesObjectUrl) return
            stonesObjectUrl = URL.createObjectURL(stonesBlob)
            setStonesUrl(stonesObjectUrl)
          } catch {
            // Слой камней необязателен — модель уже показана
          }
        }
      } catch (err) {
        if (!cancelled) setError(err?.message || 'Не удалось загрузить файл модели')
      }
    }
    loadPart()
    return () => {
      cancelled = true
      if (objectUrl) URL.revokeObjectURL(objectUrl)
      if (stonesObjectUrl) URL.revokeObjectURL(stonesObjectUrl)
      clearModel()
      clearMeasurements()
      setActiveTool('select')
      setIsExporting(false)
      setClippingEnabled(false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [model?.fileUrl, stonesVersion, selectedPart, token, password])

  useEffect(() => {
    if (state !== 'ready' || !model?.fileUrl || readOnlyView) return
    const controller = new AbortController()
    let refreshTimer = null
    const handlePayload = (payload) => {
      if (!payload || payload.kind === 'connected') return
      clearTimeout(refreshTimer)
      refreshTimer = setTimeout(() => load(), 220)
      if (payload.kind === 'comment-updated' && payload.authorType === 'designer') {
        setToast('Дизайнер обновил правку')
      } else if (payload.kind === 'comment-added' && payload.authorType === 'designer') {
        setToast('Дизайнер оставил правку')
      } else if (payload.kind === 'event' && payload.event?.type === 'comment' && payload.event?.meta?.kind === 'designer') {
        setToast('Дизайнер оставил правку')
      }
    }
    const connect = async () => {
      while (!controller.signal.aborted) {
        try {
          await streamSSE(`/api/public/${token}/stream`, {
            headers: getVisitorHeaders(),
            signal: controller.signal,
            onMessage: handlePayload,
          })
          // Сервер мог закрыть поток после смены условий ссылки — перечитываем метаданные
          if (!controller.signal.aborted) load()
        } catch (err) {
          if (controller.signal.aborted) break
          if ([401, 403, 404, 410].includes(err?.status)) {
            load()
            break
          }
        }
        if (controller.signal.aborted) break
        await new Promise((resolve) => setTimeout(resolve, 2000))
      }
    }
    connect()
    return () => {
      clearTimeout(refreshTimer)
      controller.abort()
    }
  }, [state, model?.fileUrl, token, password, load, readOnlyView])

  useEffect(() => {
    if (state !== 'ready' || !model || readOnlyView) return
    let seenTour = false
    let seenHint = false
    try {
      seenTour = Boolean(localStorage.getItem(PUBLIC_TOUR_KEY))
      seenHint = Boolean(localStorage.getItem(TOUCH_HINT_KEY))
    } catch {
      // ignore
    }
    if (seenTour) return
    if (isTouchUi) {
      if (!seenHint) setShowGestureHint(true)
      return
    }
    setTourOpen(true)
  }, [state, model, isTouchUi, readOnlyView])

  // В режиме только просмотра (портфолио / предпросмотр админа) или при запрете
  // скачивания блокируем сохранение страницы горячей клавишей.
  useEffect(() => {
    if (!canDownload) {
      setDownload((current) => (current.open ? { ...current, open: false } : current))
    }
  }, [canDownload])

  useEffect(() => {
    if (!readOnlyView && !downloadsDisabled) return undefined
    const onKeyDown = (event) => {
      if ((event.ctrlKey || event.metaKey) && String(event.key || '').toLowerCase() === 's') {
        event.preventDefault()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [readOnlyView, downloadsDisabled])

  const hideHint = useCallback(() => {
    setShowGestureHint(false)
    try {
      localStorage.setItem(TOUCH_HINT_KEY, '1')
      localStorage.setItem(PUBLIC_TOUR_KEY, '1')
    } catch {
      // ignore
    }
  }, [])

  useEffect(() => {
    if (!showGestureHint) return undefined
    const timer = window.setTimeout(hideHint, 9000)
    return () => window.clearTimeout(timer)
  }, [showGestureHint, hideHint])

  const closeTour = useCallback(() => {
    setTourOpen(false)
    try {
      localStorage.setItem(PUBLIC_TOUR_KEY, '1')
    } catch {
      // ignore
    }
  }, [])

  const openTour = () => {
    setMoreOpen(false)
    setTourOpen(true)
  }

  const exitFocus = useCallback(() => {
    setFocusMode(false)
    if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {})
    if (focusHistoryRef.current) {
      focusHistoryRef.current = false
      try {
        if (window.history.state?.jcFocus) window.history.back()
      } catch {
        // ignore
      }
    }
  }, [])

  const toggleFocus = useCallback(() => {
    setMoreOpen(false)
    hideHint()
    if (focusMode) {
      exitFocus()
      return
    }
    setFocusMode(true)
    try {
      window.history.pushState({ ...window.history.state, jcFocus: true }, '')
      focusHistoryRef.current = true
    } catch {
      // ignore
    }
    try {
      const root = document.documentElement
      if (root.requestFullscreen && !document.fullscreenElement) {
        root.requestFullscreen().catch(() => {})
      }
    } catch {
      // iOS Safari: остаёмся в псевдо-полноэкранном режиме
    }
  }, [focusMode, exitFocus, hideHint])

  useEffect(() => {
    const onChange = () => {
      if (document.fullscreenElement) return
      setFocusMode(false)
      if (focusHistoryRef.current) {
        focusHistoryRef.current = false
        try {
          if (window.history.state?.jcFocus) window.history.back()
        } catch {
          // ignore
        }
      }
    }
    document.addEventListener('fullscreenchange', onChange)
    return () => document.removeEventListener('fullscreenchange', onChange)
  }, [])

  useEffect(() => {
    const onPop = () => {
      if (!focusHistoryRef.current) return
      focusHistoryRef.current = false
      setFocusMode(false)
      if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {})
    }
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])

  useEffect(() => {
    if (!focusMode) return undefined
    const onKey = (event) => {
      if (event.key !== 'Escape') return
      if (panelOpen || tourOpen || document.querySelector('[role="dialog"]')) return
      exitFocus()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [focusMode, panelOpen, tourOpen, exitFocus])

  useEffect(() => {
    if (!panelOpen) return undefined
    const onKey = (event) => {
      if (event.key === 'Escape') setPanelOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [panelOpen])

  useEffect(() => () => {
    if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {})
  }, [])

  useEffect(() => {
    if (!toast) return undefined
    const timer = setTimeout(() => setToast(''), 3000)
    return () => clearTimeout(timer)
  }, [toast])

  const tourSteps = useMemo(() => {
    const base = isTouchUi ? MOBILE_PUBLIC_TOUR_STEPS : PUBLIC_TOUR_STEPS
    if (canDownload) return base
    return base
      .filter((step) => step.target !== 'client-download' && step.target !== 'client-card')
      .map((step) => (
        step.target === 'client-more'
          ? { ...step, text: 'Полный экран, подсказки и меню — в кнопке «⋯» в шапке.' }
          : step
      ))
  }, [isTouchUi, canDownload])

  const annotations = activeComments
  const unresolvedCount = annotations.filter((comment) => !comment.resolved).length

  const handleAnnotationClick = useCallback((point) => {
    if (readOnlyView) return
    setCommentPoint(point)
    setCommentOpen(true)
  }, [readOnlyView])

  const handleSelectAnnotation = useCallback((comment) => {
    setSelectedComment(comment)
    setTab('comments')
    setPanelOpen(true)
  }, [])

  const handleUserInteract = useCallback(() => {
    if (showGestureHint) hideHint()
  }, [showGestureHint, hideHint])

  const startComment = () => {
    setPanelOpen(false)
    setTab('comments')
    setActiveTool('comment')
  }

  const saveComment = async ({ text, sketch, point }) => {
    setSavingComment(true)
    try {
      const result = await api.publicComment(token, { text, sketch, point, partId: selectedPart })
      setComments((prev) => [...prev, result.comment])
      setSelectedComment(result.comment)
      setCommentOpen(false)
      setCommentPoint(null)
      setActiveTool('select')
      setTab('comments')
      setPanelOpen(true)
      setToast('Правка отправлена дизайнеру')
    } catch (err) {
      setError(err.message || 'Не удалось отправить правку')
    } finally {
      setSavingComment(false)
    }
  }

  const deleteComment = async () => {
    if (!commentToDelete) return
    const target = commentToDelete
    setDeletingComment(true)
    try {
      await api.publicDeleteComment(token, target.id)
      setComments((prev) => prev.filter((comment) => comment.id !== target.id))
      if (selectedComment?.id === target.id) setSelectedComment(null)
      setCommentToDelete(null)
      setToast('Правка удалена')
    } catch (err) {
      setError(err.message || 'Не удалось удалить правку')
    } finally {
      setDeletingComment(false)
    }
  }

  const downloadModel = async ({ shrinkPct }) => {
    if (!canDownload) return
    setDownloading(true)
    try {
      const params = new URLSearchParams({ download: '1' })
      if (selectedPart !== 'assembly') params.set('part', selectedPart)
      const response = await fetch(`/api/public/${token}/model?${params.toString()}`, {
        credentials: 'include',
        headers: getVisitorHeaders(),
      })
      if (!response.ok) {
        let message = 'Не удалось скачать модель'
        try {
          const data = await response.json()
          if (data?.message) message = data.message
        } catch {
          // ответ не JSON — оставляем общий текст
        }
        throw new Error(message)
      }
      const buffer = await response.arrayBuffer()
      const geometry = new STLLoader().parse(buffer)
      const factor = shrinkFactor(shrinkPct)
      const suffix = shrinkPct > 0 ? `_cast_${shrinkPct}pct` : ''
      const sourceName = activePart?.fileName || model.fileName || 'model.stl'
      const partSuffix = activePart
        ? `_${activePart.name.replace(/[\\/:*?"<>|«»]/g, '').trim().replace(/\s+/g, '_')}`
        : ''
      const base = sourceName.replace(/\.stl$/i, '')
      const watermark = `JewelCast STL | visitor:${getVisitorId().slice(0, 16)} | link:${token.slice(0, 8)}`
      downloadSTL(geometry, factor, `${base}${partSuffix}${suffix}.stl`, watermark)
      await api.publicEvent(token, { type: 'download-model', shrinkPct }).catch(() => {})
      setDownload({ open: false, kind: 'model' })
      setToast('Модель скачана')
    } catch (err) {
      setError(err.message || 'Ошибка скачивания')
    } finally {
      setDownloading(false)
    }
  }

  const downloadCard = ({ format = 'png', inkSaver = false } = {}) => {
    if (!canDownload) return
    setExportInkSaver(Boolean(inkSaver))
    setExportShrink(0)
    setExportFormat(format)
    setIsExporting(true)
    setDownload({ open: false, kind: 'card' })
    api.publicEvent(token, { type: 'download-card', shrinkPct: 0 }).catch(() => {})
    setToast('Готовим техкарту — файл скачается автоматически')
  }

  const askFinish = () => {
    if (!canFinish || finishing) return
    setMoreOpen(false)
    setPanelOpen(false)
    setError('')
    setFinishOpen(true)
  }

  const confirmFinish = async () => {
    if (!canFinish || finishing) return
    setFinishing(true)
    setError('')
    try {
      await api.publicEvent(token, { type: 'no-edits' })
      setFinishOpen(false)
      setState('finished')
    } catch (err) {
      setFinishOpen(false)
      setError(err.message || 'Не удалось закрыть ссылку')
    } finally {
      setFinishing(false)
    }
  }

  const deleteForMe = async () => {
    setDeleting(true)
    try {
      await api.publicDelete(token)
      setState('deleted')
      setDeleteOpen(false)
    } catch (err) {
      setError(err.message || 'Не удалось удалить модель')
      setDeleting(false)
    }
  }

  if (state === 'loading') {
    return (
      <div className="brand-bg viewport-shell flex flex-col items-center justify-center gap-4 bg-bg text-muted">
        <Logo />
        <Spinner className="w-6 h-6" />
        <div className="text-xs">Открываем модель…</div>
      </div>
    )
  }

  if (state === 'deleted') {
    return (
      <div className="brand-bg viewport-min bg-bg text-text flex flex-col">
        <PublicHeader minimal />
        <div className="flex-1 flex items-center justify-center px-6">
          <div className="max-w-md text-center">
            <div className="w-14 h-14 rounded-full bg-emerald-500/15 border border-emerald-400/30 text-emerald-300 flex items-center justify-center mx-auto">
              <CheckIcon className="w-6 h-6" />
            </div>
            <h1 className="text-xl font-bold text-white mt-5">Модель удалена у вас</h1>
            <p className="text-sm text-muted mt-3 leading-relaxed">
              Ссылка больше не открывает модель в этом браузере. У дизайнера копия осталась в библиотеке —
              если изделие понадобится снова, он пришлёт новую ссылку.
            </p>
            <Link to="/" className="inline-flex mt-6 h-10 px-4 items-center rounded-lg border border-border text-silver text-sm hover:border-silver/50 transition">
              На главную JewelCast
            </Link>
          </div>
        </div>
      </div>
    )
  }

  if (state === 'finished') {
    return (
      <div className="brand-bg viewport-min bg-bg text-text flex flex-col">
        <PublicHeader minimal />
        <div className="flex-1 flex items-center justify-center px-6">
          <div className="max-w-md text-center">
            <div className="w-14 h-14 rounded-full bg-emerald-500/15 border border-emerald-400/30 text-emerald-300 flex items-center justify-center mx-auto">
              <CheckIcon className="w-6 h-6" />
            </div>
            <h1 className="text-xl font-bold text-white mt-5">Всё готово!</h1>
            <p className="text-sm text-muted mt-3 leading-relaxed">
              Дизайнер получил уведомление, что правки не нужны. Ссылка закрыта и больше не открывается.
            </p>
            <p className="text-xs text-amber-200/80 mt-2 leading-relaxed">
              Если позже понадобятся изменения, попросите у дизайнера новую ссылку — эта восстановиться не сможет.
            </p>
            <Link to="/" className="inline-flex mt-6 h-11 px-4 items-center rounded-lg border border-border text-silver text-sm hover:border-silver/50 transition">
              На главную JewelCast
            </Link>
          </div>
        </div>
      </div>
    )
  }

  if (state === 'locked') {
    return (
      <div className="brand-bg viewport-min bg-bg text-text flex flex-col">
        <header className="safe-header border-b border-border flex items-center justify-between">
          <span className="text-[10px] uppercase tracking-[0.18em] text-muted">Просмотр модели</span>
          <Logo compact />
        </header>
        <div className="flex-1 flex items-center justify-center px-6">
          <form onSubmit={unlockLink} className="w-full max-w-sm bg-panel border border-border rounded-2xl p-6 shadow-2xl">
            <div className="w-12 h-12 rounded-full bg-panelLight border border-border text-silver flex items-center justify-center mx-auto">
              <LinkIcon className="w-5 h-5" />
            </div>
            <h1 className="text-lg font-bold text-white text-center mt-4">Ссылка защищена паролем</h1>
            <p className="text-xs text-muted text-center mt-2 leading-relaxed">
              Введите пароль, который передал дизайнер, чтобы открыть модель.
            </p>
            <input
              type="password"
              value={passwordInput}
              onChange={(event) => { setPasswordInput(event.target.value); setPasswordError('') }}
              placeholder="Пароль"
              autoFocus
              className="mt-5 w-full h-11 bg-bg border border-border rounded-lg px-3.5 text-sm text-text placeholder:text-muted/60 outline-none focus:border-silver/60 transition"
            />
            {passwordError && <div className="mt-2 text-xs text-danger">{passwordError}</div>}
            <button
              type="submit"
              className="mt-4 w-full h-11 rounded-lg bg-silver text-bg text-sm font-semibold hover:opacity-90 transition"
            >
              Открыть модель
            </button>
          </form>
        </div>
      </div>
    )
  }

  if (state === 'missing' || state === 'error') {
    return (
      <div className="brand-bg viewport-min bg-bg text-text flex flex-col">
        <PublicHeader minimal />
        <div className="flex-1 flex items-center justify-center px-6">
          <div className="max-w-md text-center">
            <div className="w-14 h-14 rounded-full bg-panelLight border border-border text-muted flex items-center justify-center mx-auto">
              <LinkIcon className="w-6 h-6" />
            </div>
            <h1 className="text-xl font-bold text-white mt-5">Ссылка не работает</h1>
            <p className="text-sm text-muted mt-3 leading-relaxed">
              {error || 'Возможно, дизайнер отозвал доступ или удалил модель. Попросите новую ссылку.'}
            </p>
          </div>
        </div>
      </div>
    )
  }

  const headerIconBtn = 'w-11 h-11 rounded-xl border border-border text-muted hover:text-silver hover:border-silver/40 transition-colors flex items-center justify-center shrink-0'
  const menuItem = 'w-full min-h-12 px-3 rounded-xl text-sm text-silver hover:bg-panelLight active:bg-panelLight transition-colors flex items-center gap-3 text-left'

  return (
    <div
      className="brand-bg viewport-shell flex flex-col bg-bg text-text overflow-hidden"
      onContextMenu={portfolioView || downloadsDisabled ? (event) => event.preventDefault() : undefined}
    >
      {!focusMode && (
        <header className="safe-header relative z-40 bg-panel border-b border-border flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <div className="min-w-0 flex-1">
              <div className="text-sm font-semibold text-white truncate leading-tight max-[319px]:whitespace-normal max-[319px]:line-clamp-2">{model.name}</div>
              <div className="text-[11px] text-muted truncate leading-tight mt-0.5 max-[319px]:hidden">
                {activePartName ? `Деталь: ${activePartName}` : model.ownerName ? `Дизайнер: ${model.ownerName}` : 'Просмотр модели'}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5 desktop:gap-2 shrink-0">
            {canFinish && (
              <button
                type="button"
                onClick={askFinish}
                disabled={finishing}
                title="Всё готово — закрыть ссылку и сообщить дизайнеру"
                aria-label="Всё готово — закрыть ссылку"
                className="hidden desktop:inline-flex h-10 px-3 rounded-xl border border-emerald-400/40 text-emerald-200 hover:bg-emerald-400/10 text-xs font-semibold items-center gap-1.5 transition-colors shrink-0 disabled:opacity-60"
              >
                {finishing ? <Spinner className="w-4 h-4" /> : <CheckIcon className="w-4 h-4" />}
                Всё готово
              </button>
            )}

            {canDownload && (
              <>
                <button
                  type="button"
                  data-tour="client-download"
                  onClick={() => setDownload({ open: true, kind: 'model' })}
                  title="Скачать модель"
                  aria-label="Скачать модель"
                  className="h-11 px-3 desktop:h-10 desktop:px-3 rounded-xl bg-silver text-bg text-xs font-semibold inline-flex items-center gap-1.5 hover:opacity-90 active:scale-[0.98] transition shrink-0 max-[359px]:w-11 max-[359px]:px-0 max-[359px]:justify-center"
                >
                  <DownloadIcon className="w-4 h-4" />
                  <span className="hidden sm:inline max-[359px]:hidden">Скачать модель</span>
                  <span className="sm:hidden max-[359px]:hidden">STL</span>
                </button>

                <button
                  type="button"
                  data-tour="client-card"
                  onClick={() => setDownload({ open: true, kind: 'card' })}
                  title="Скачать техкарту"
                  aria-label="Скачать техкарту"
                  className={`hidden desktop:inline-flex ${headerIconBtn}`}
                >
                  <RulerIcon className="w-4 h-4" />
                </button>
              </>
            )}

            {!readOnlyView && (
              <button
                type="button"
                onClick={() => setDeleteOpen(true)}
                title="Удалить модель у себя"
                aria-label="Удалить модель у себя"
                className={`hidden desktop:inline-flex ${headerIconBtn} hover:text-danger hover:border-danger/40`}
              >
                <TrashIcon className="w-4 h-4" />
              </button>
            )}

            <button
              type="button"
              onClick={() => { setMoreOpen(false); setPanelOpen(true) }}
              className="h-11 px-3 rounded-xl border border-border text-xs text-silver hover:border-silver/40 transition-colors desktop:hidden inline-flex items-center gap-1.5 shrink-0"
            >
              Панель
              {unresolvedCount > 0 && (
                <span className="min-w-[16px] h-4 px-1 rounded-full bg-danger text-white text-[9px] font-bold flex items-center justify-center">
                  {unresolvedCount}
                </span>
              )}
            </button>

            <div className="relative desktop:hidden">
              <button
                type="button"
                data-tour="client-more"
                onClick={() => setMoreOpen((open) => !open)}
                title="Ещё"
                aria-label="Ещё"
                aria-haspopup="menu"
                aria-expanded={moreOpen}
                className={`${headerIconBtn} ${moreOpen ? 'bg-panelLight text-white border-silver/40' : ''}`}
              >
                <MoreIcon className="w-5 h-5" />
              </button>
              {moreOpen && (
                <>
                  <div
                    className="fixed inset-0 z-30 cursor-default"
                    aria-hidden="true"
                    onClick={() => setMoreOpen(false)}
                  />
                  <div
                    role="menu"
                    aria-label="Дополнительные действия"
                    className="absolute right-0 top-[calc(100%+8px)] z-50 w-[min(280px,calc(100vw-24px))] rounded-2xl border border-border bg-panel p-1.5 shadow-2xl animate-fade-in"
                  >
                    {canDownload && (
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => { setMoreOpen(false); setDownload({ open: true, kind: 'card' }) }}
                        className={menuItem}
                      >
                        <RulerIcon className="w-4 h-4 text-muted shrink-0" />
                        <span className="flex-1">
                          Техкарта
                          <span className="block text-[10px] text-muted mt-0.5">PNG или PDF A4</span>
                        </span>
                      </button>
                    )}
                    <button
                      type="button"
                      role="menuitem"
                      onClick={toggleFocus}
                      className={menuItem}
                    >
                      <FullscreenIcon className="w-4 h-4 text-muted shrink-0" />
                      <span className="flex-1">Во весь экран</span>
                    </button>
                    {!portfolioView && (
                      <button
                        type="button"
                        role="menuitem"
                        onClick={openTour}
                        className={menuItem}
                      >
                        <span className="w-4 text-center text-xs font-bold text-muted shrink-0" aria-hidden="true">?</span>
                        <span className="flex-1">Как смотреть</span>
                      </button>
                    )}
                    {!readOnlyView && (
                      <>
                        {canFinish && (
                          <>
                            <div className="my-1.5 h-px bg-border" />
                            <button
                              type="button"
                              role="menuitem"
                              onClick={askFinish}
                              disabled={finishing}
                              className={`${menuItem} text-emerald-200 disabled:opacity-70`}
                            >
                              {finishing ? <Spinner className="w-4 h-4 shrink-0" /> : <CheckIcon className="w-4 h-4 shrink-0" />}
                              <span className="flex-1">
                                Всё готово
                                <span className="block text-[10px] text-muted mt-0.5">
                                  Закрыть ссылку и сообщить дизайнеру
                                </span>
                              </span>
                            </button>
                          </>
                        )}
                        <div className="my-1.5 h-px bg-border" />
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => { setMoreOpen(false); setDeleteOpen(true) }}
                          className={`${menuItem} text-danger hover:bg-danger/10`}
                        >
                          <TrashIcon className="w-4 h-4 shrink-0" />
                          <span className="flex-1">Удалить модель у себя</span>
                        </button>
                      </>
                    )}
                  </div>
                </>
              )}
            </div>

            {!portfolioView && (
              <button
                type="button"
                data-tour="client-help"
                onClick={openTour}
                title="Мини-туториал"
                aria-label="Мини-туториал"
                className={`hidden desktop:inline-flex ${headerIconBtn} text-sm font-bold`}
              >
                ?
              </button>
            )}
            <Logo compact className="hidden desktop:flex ml-1" />
          </div>
        </header>
      )}

      {focusMode && (
        <button
          type="button"
          onClick={exitFocus}
          aria-label="Выйти из полноэкранного режима"
          title="Свернуть экран"
          className="fixed z-50 w-11 h-11 rounded-xl border border-border bg-panel/95 text-silver shadow-xl flex items-center justify-center active:bg-panelLight transition-colors"
          style={{ top: 'max(12px, env(safe-area-inset-top))', left: 'max(12px, env(safe-area-inset-left))' }}
        >
          <CloseIcon className="w-5 h-5" />
        </button>
      )}

      <div className="flex-1 flex min-h-0 relative">
        <div className="flex-1 flex flex-col min-w-0 relative">
          <Viewport
            tourId="client-view"
            annotations={annotations}
            selectedAnnotationId={selectedComment?.id}
            onAnnotationClick={handleAnnotationClick}
            onSelectAnnotation={handleSelectAnnotation}
            fallbackTestObject={false}
            onUserInteract={handleUserInteract}
          />
          <div className="pointer-events-none absolute inset-0 z-[6] overflow-hidden select-none" aria-hidden="true">
            <div className="absolute inset-0 flex flex-wrap content-center justify-center gap-x-16 gap-y-14 -rotate-[24deg] scale-125 opacity-[0.06]">
              {WATERMARK_TILES.map((index) => (
                <span key={index} className="whitespace-nowrap text-[11px] font-semibold uppercase tracking-[0.28em] text-white">
                  JewelCast · {copyMark}
                </span>
              ))}
            </div>
          </div>
          {!modelUrl && (
            <div className="absolute inset-0 z-10 flex items-center justify-center pointer-events-none px-4">
              <div className="brand-glass flex items-center gap-2.5 rounded-2xl border border-border bg-panel/95 px-4 py-3 text-xs text-silver shadow-xl">
                <Spinner className="w-4 h-4" />
                Загружаем модель…
              </div>
            </div>
          )}
          <PartSwitcher
            parts={parts}
            active={selectedPart}
            commentCounts={commentCounts}
            onChange={(partId) => { setSelectedPart(partId); setSelectedComment(null) }}
          />
          {!focusMode && (
            <div className="absolute top-3 left-3 z-10 pointer-events-none max-w-[calc(100%-178px)]">
              {portfolioView ? (
                <Link
                  to={model.ownerId ? `/p/${model.ownerId}` : '/'}
                  aria-label={`Вернуться в портфолио${model.ownerName ? ` ${model.ownerName}` : ''}`}
                  className="pointer-events-auto inline-flex min-h-11 max-w-full items-center gap-2 rounded-xl border border-border bg-panel/95 px-3 py-2 text-[11px] text-silver hover:border-silver/45 hover:text-white transition-colors"
                >
                  <ArrowLeftIcon className="w-3.5 h-3.5 text-muted shrink-0" />
                  <span className="truncate font-medium">Портфолио{model.ownerName ? ` · ${model.ownerName}` : ''}</span>
                  <span className="text-muted shrink-0">· просмотр</span>
                </Link>
              ) : (
                <div className="bg-panel/95 border border-border rounded-lg px-3 py-2 text-[11px] text-muted inline-flex items-center gap-1.5">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0" />
                  <span className="text-silver/90 font-medium truncate">{adminPreview ? 'Предпросмотр администратора' : (visitorLabel || 'Гость')}</span>
                  <span className="text-muted/60 max-[339px]:hidden">·</span>
                  <span className="truncate max-[339px]:hidden">{readOnlyView ? 'только просмотр' : <>правки <span className="hidden xs:inline">точками </span>на модели</>}</span>
                </div>
              )}
            </div>
          )}
          <ViewerDock
            canComment={!readOnlyView}
            tourId="client-dock"
            focusMode={focusMode}
            onToggleFocus={toggleFocus}
          />
          {showGestureHint && !focusMode && (
            <div className="viewer-hint absolute inset-x-0 z-20 flex justify-center px-3 pointer-events-none">
              <div className="brand-glass pointer-events-auto flex items-center gap-2 rounded-2xl border border-border bg-panel/95 pl-3 pr-1.5 py-1.5 text-[11px] text-silver shadow-2xl max-w-full">
                <span className="w-1.5 h-1.5 rounded-full bg-[#2AABEE] shrink-0" />
                <span className="truncate">Один палец — вращение · щипок — масштаб</span>
                <button
                  type="button"
                  onClick={hideHint}
                  aria-label="Скрыть подсказку"
                  className="w-11 h-11 -my-2.5 -mr-1.5 rounded-xl text-muted hover:text-white flex items-center justify-center shrink-0"
                >
                  <CloseIcon className="w-4 h-4" />
                </button>
              </div>
            </div>
          )}
        </div>

        {!isTouchUi && (
        <aside className="brand-panel hidden desktop:flex w-[360px] shrink-0 bg-panel border-l border-border flex-col min-h-0">
          <PanelTabs tab={tab} setTab={setTab} commentsCount={unresolvedCount} hideComments={portfolioView} />
          <div className="flex-1 min-h-0 overflow-y-auto">
            {tab === 'info' && (
              <ModelInfoPanel
                model={model}
                material={activeMaterial}
                stats={activeStats}
                meshCheck={activeMesh}
                partName={activePartName}
                onDownloadModel={canDownload ? () => setDownload({ open: true, kind: 'model' }) : undefined}
                onDownloadCard={canDownload ? () => setDownload({ open: true, kind: 'card' }) : undefined}
                downloadsDisabled={downloadsDisabled && !portfolioView}
                showCommentsHint={!portfolioView}
              />
            )}
            {tab === 'comments' && (
              <CommentsPanel
                comments={annotations}
                allComments={comments}
                activePartId={selectedPart}
                activePartName={activePartName}
                hasParts={parts.length > 0}
                visitorLabel={visitorLabel}
                selectedId={selectedComment?.id}
                onSelect={setSelectedComment}
                onDelete={readOnlyView ? undefined : setCommentToDelete}
                onStartComment={readOnlyView ? undefined : startComment}
                onNoEdits={canFinish ? askFinish : undefined}
                noEditsBusy={finishing}
              />
            )}
          </div>
          <div className="px-4 py-3 border-t border-border text-[10px] text-muted flex items-center justify-between">
            <span>{adminPreview ? 'Предпросмотр админа' : portfolioView ? 'Портфолио' : 'Без регистрации'}</span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
              {readOnlyView ? 'Только просмотр' : 'Живая ссылка'}
            </span>
          </div>
        </aside>
        )}
      </div>

      {isTouchUi && panelOpen && (
        <div className="fixed inset-0 z-[70] desktop:hidden">
          <button
            type="button"
            aria-label="Закрыть панель"
            className="absolute inset-0 bg-black/65 desktop:backdrop-blur-[2px]"
            onClick={() => setPanelOpen(false)}
          />
          <div
            className="brand-glass absolute inset-x-0 bottom-0 mx-auto w-full sm:max-w-2xl h-[min(82dvh,720px)] max-h-[calc(100dvh-24px)] bg-panel border-t border-border rounded-t-2xl flex flex-col shadow-2xl overflow-hidden animate-slide-up"
            style={{ paddingBottom: 'env(safe-area-inset-bottom, 0px)' }}
          >
            <div className="pt-2.5 pb-1 flex justify-center shrink-0" aria-hidden="true">
              <span className="brand-handle w-10 h-1 rounded-full bg-border" />
            </div>
            <div className="px-4 pb-2 flex items-center justify-between shrink-0">
              <span className="text-[11px] font-semibold uppercase tracking-[0.16em] text-muted">
                {tab === 'comments' ? 'Правки' : 'Модель'}
              </span>
              <button
                type="button"
                onClick={() => setPanelOpen(false)}
                aria-label="Закрыть панель"
                className="w-11 h-11 -mr-2 rounded-xl text-muted hover:text-white hover:bg-panelLight flex items-center justify-center transition-colors"
              >
                <CloseIcon className="w-5 h-5" />
              </button>
            </div>
            <PanelTabs tab={tab} setTab={setTab} commentsCount={unresolvedCount} hideComments={portfolioView} />
            <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain">
              {tab === 'info' && (
                <ModelInfoPanel
                  model={model}
                  material={activeMaterial}
                  stats={activeStats}
                  meshCheck={activeMesh}
                  partName={activePartName}
                  onDownloadModel={canDownload ? () => setDownload({ open: true, kind: 'model' }) : undefined}
                  onDownloadCard={canDownload ? () => setDownload({ open: true, kind: 'card' }) : undefined}
                  downloadsDisabled={downloadsDisabled && !portfolioView}
                  showCommentsHint={!portfolioView}
                />
              )}
              {tab === 'comments' && (
                <CommentsPanel
                  comments={annotations}
                  allComments={comments}
                  activePartId={selectedPart}
                  activePartName={activePartName}
                  hasParts={parts.length > 0}
                  visitorLabel={visitorLabel}
                  selectedId={selectedComment?.id}
                  onSelect={setSelectedComment}
                  onDelete={readOnlyView ? undefined : setCommentToDelete}
                  onStartComment={readOnlyView ? undefined : startComment}
                  onNoEdits={canFinish ? askFinish : undefined}
                  noEditsBusy={finishing}
                />
              )}
            </div>
          </div>
        </div>
      )}

      <DownloadModal
        open={download.open && canDownload}
        onClose={() => setDownload({ open: false, kind: download.kind })}
        onConfirm={download.kind === 'card' ? downloadCard : downloadModel}
        material={activeMaterial}
        stats={activeStats}
        kind={download.kind}
        busy={downloading}
      />

      <CommentModal
        open={commentOpen}
        onClose={() => { setCommentOpen(false); setActiveTool('select') }}
        onSave={saveComment}
        point={commentPoint}
        saving={savingComment}
        title="Правка к модели"
        partName={activePartName}
        hasParts={parts.length > 0}
      />

      <Modal
        open={deleteOpen}
        onClose={() => setDeleteOpen(false)}
        title="Удалить модель у себя?"
        subtitle="У дизайнера копия останется"
        footer={
          <div className="flex gap-2">
            <button
              type="button"
              onClick={deleteForMe}
              disabled={deleting}
              className="flex-1 h-11 rounded-lg bg-danger text-white text-sm font-semibold hover:opacity-90 inline-flex items-center justify-center gap-2 disabled:opacity-50"
            >
              {deleting && <Spinner className="w-4 h-4" />} Удалить у себя
            </button>
            <button type="button" onClick={() => setDeleteOpen(false)} className="h-11 px-4 rounded-lg border border-border text-silver text-sm">
              Отмена
            </button>
          </div>
        }
      >
        <p className="text-sm text-muted leading-relaxed">
          Ссылка больше не будет открывать модель в этом браузере. Если изделие понадобится снова,
          попросите у дизайнера новую ссылку.
        </p>
      </Modal>

      <Modal
        open={Boolean(commentToDelete)}
        onClose={() => setCommentToDelete(null)}
        title="Удалить свою правку?"
        subtitle={commentToDelete?.text ? `«${commentToDelete.text.slice(0, 80)}${commentToDelete.text.length > 80 ? '…' : ''}»` : 'Текст и рисунок будут удалены'}
        footer={
          <div className="flex gap-2">
            <button
              type="button"
              onClick={deleteComment}
              disabled={deletingComment}
              className="flex-1 h-11 rounded-lg bg-danger text-white text-sm font-semibold hover:opacity-90 transition disabled:opacity-50 inline-flex items-center justify-center gap-2"
            >
              {deletingComment && <Spinner className="w-4 h-4" />}
              Удалить правку
            </button>
            <button type="button" onClick={() => setCommentToDelete(null)} className="h-11 px-4 rounded-lg border border-border text-silver text-sm">
              Отмена
            </button>
          </div>
        }
      >
        <p className="text-sm text-muted leading-relaxed">
          Метка на модели и комментарий исчезнут. Дизайнер больше не увидит эту правку.
        </p>
      </Modal>

      <Modal
        open={finishOpen}
        onClose={finishing ? undefined : () => setFinishOpen(false)}
        title="Всё готово?"
        subtitle="Закрыть ссылку и сообщить дизайнеру"
        footer={
          <div className="flex flex-col-reverse sm:flex-row gap-2">
            <button
              type="button"
              onClick={confirmFinish}
              disabled={finishing}
              className="w-full sm:flex-1 h-11 rounded-lg bg-danger text-white text-sm font-semibold hover:opacity-90 transition disabled:opacity-50 inline-flex items-center justify-center gap-2"
            >
              {finishing && <Spinner className="w-4 h-4" />}
              Да, всё готово
            </button>
            <button
              type="button"
              onClick={() => setFinishOpen(false)}
              disabled={finishing}
              className="w-full sm:w-auto h-11 px-4 rounded-lg border border-border text-silver text-sm hover:border-silver/50 transition disabled:opacity-40"
            >
              Отмена
            </button>
          </div>
        }
      >
        <div className="space-y-3 text-sm text-muted leading-relaxed">
          <div className="rounded-xl border border-amber-400/35 bg-amber-400/10 px-3.5 py-3 text-xs text-amber-100 leading-relaxed">
            <b>Внимание:</b> после нажатия «Да, всё готово» эта ссылка будет удалена и перестанет открываться у вас и у других получателей.
          </div>
          <p>
            Дизайнер получит уведомление, что правки не нужны. Если позже понадобятся изменения, для последующих правок понадобится создать новую ссылку — восстановить эту будет нельзя.
          </p>
        </div>
      </Modal>

      {(toast || error) && (
        <div
          className="fixed inset-x-0 z-[80] flex flex-col items-center gap-2 px-4 pointer-events-none"
          style={{ bottom: 'calc(96px + env(safe-area-inset-bottom, 0px))' }}
        >
          {toast && (
            <div className="brand-glass pointer-events-auto max-w-[min(92vw,440px)] text-xs text-silver bg-panel border border-border rounded-lg px-3.5 py-2 shadow-xl animate-fade-in inline-flex items-center gap-2">
              <CheckIcon className="w-3.5 h-3.5 text-emerald-300 shrink-0" />
              {toast}
            </div>
          )}
          {error && (
            <div className="brand-glass !border-danger/40 pointer-events-auto max-w-[min(92vw,440px)] text-xs text-danger bg-panel border rounded-lg pl-3.5 pr-1 py-1 shadow-xl animate-fade-in flex items-start gap-2">
              <span className="flex-1 text-left leading-relaxed py-1.5">{error}</span>
              <button
                type="button"
                onClick={() => setError('')}
                aria-label="Скрыть ошибку"
                className="w-11 h-11 -my-1.5 rounded-lg text-danger/70 hover:text-danger hover:bg-danger/10 flex items-center justify-center transition-colors shrink-0"
              >
                <CloseIcon className="w-4 h-4" />
              </button>
            </div>
          )}
        </div>
      )}

      <Tutorial open={tourOpen} steps={tourSteps} onClose={closeTour} />
    </div>
  )
}

function PublicHeader({ minimal }) {
  return (
    <header className="safe-header border-b border-border flex items-center justify-between">
      {!minimal ? <span className="text-[10px] uppercase tracking-[0.18em] text-muted">Просмотр модели</span> : <span />}
      <Logo compact />
    </header>
  )
}

function PanelTabs({ tab, setTab, commentsCount = 0, hideComments = false }) {
  const tabs = hideComments ? TABS.filter((item) => item.id !== 'comments') : TABS
  return (
    <div className={`grid ${tabs.length > 1 ? 'grid-cols-2' : 'grid-cols-1'} border-b border-border shrink-0`}>
      {tabs.map((item) => {
        const active = tab === item.id
        return (
          <button
            key={item.id}
            type="button"
            onClick={() => setTab(item.id)}
            className={`h-12 flex items-center justify-center gap-1.5 text-[11px] font-medium border-b-2 transition-colors ${
              active ? 'brand-tab-active border-silver text-white bg-panelLight/40' : 'border-transparent text-muted hover:text-silver'
            }`}
          >
            <item.icon className="w-3.5 h-3.5" />
            {item.label}
            {item.id === 'comments' && commentsCount > 0 && (
              <span className="text-[10px] px-1.5 rounded bg-[#ff453a]/15 text-[#ff453a]">{commentsCount}</span>
            )}
          </button>
        )
      })}
    </div>
  )
}
