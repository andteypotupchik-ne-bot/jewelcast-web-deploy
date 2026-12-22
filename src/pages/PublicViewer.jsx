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
import { downloadBlob, downloadSTL, shrinkFactor } from '../utils'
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
const PASSWORD_KEY_PREFIX = 'jc_link_pw_'

function readStoredPassword(token) {
  try {
    return sessionStorage.getItem(`${PASSWORD_KEY_PREFIX}${token}`) || ''
  } catch {
    return ''
  }
}

function storeStoredPassword(token, password) {
  if (!password) return
  try {
    sessionStorage.setItem(`${PASSWORD_KEY_PREFIX}${token}`, password)
  } catch {
    // sessionStorage недоступен (приватный режим/запрет) — пароль живёт только в памяти
  }
}

function clearStoredPassword(token) {
  try {
    sessionStorage.removeItem(`${PASSWORD_KEY_PREFIX}${token}`)
  } catch {
    // ignore
  }
}

function describeLoadError(err, fallback) {
  return err?.data?.message || err?.message || fallback
}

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
  const setModel = useStore((s) => s.setModel)
  const clearModel = useStore((s) => s.clearModel)
  const setStonesTable = useStore((s) => s.setStonesTable)
  const setStonesUrl = useStore((s) => s.setStonesUrl)
  const clearMeasurements = useStore((s) => s.clearMeasurements)
  const setActiveTool = useStore((s) => s.setActiveTool)
  const isExporting = useStore((s) => s.isExporting)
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
  const tokenUsedRef = useRef({ model: '', stones: '' })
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
  const [passwordInput, setPasswordInput] = useState('')
  const [passwordError, setPasswordError] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [unlocking, setUnlocking] = useState(false)
  const [reloadKey, setReloadKey] = useState(0)
  const [fileError, setFileError] = useState('')
  const [fileLoading, setFileLoading] = useState(false)
  const [stonesError, setStonesError] = useState('')
  const [syncError, setSyncError] = useState('')
  const [syncRetryKey, setSyncRetryKey] = useState(0)
  const [fileRetryKey, setFileRetryKey] = useState(0)
  const [tourOpen, setTourOpen] = useState(false)
  const [finishOpen, setFinishOpen] = useState(false)
  const [finishing, setFinishing] = useState(false)

  const passwordRef = useRef('')
  const passwordTokenRef = useRef('')
  const stateRef = useRef(state)
  stateRef.current = state
  const metaRef = useRef(null)
  metaRef.current = meta
  const mountedRef = useRef(true)
  const metaSeqRef = useRef(0)
  const metaLockRef = useRef(Promise.resolve())
  const localCommentsVersionRef = useRef(0)
  const modelObjectUrlRef = useRef(null)
  const stonesObjectUrlRef = useRef(null)
  const sheetRef = useRef(null)
  const sheetCloseRef = useRef(null)

  const visitorLabel = meta?.visitor?.label || ''
  const adminPreview = Boolean(meta?.adminPreview)
  const portfolioView = Boolean(meta?.portfolioView)
  const readOnlyView = adminPreview || portfolioView
  const demoLink = Boolean(meta?.demoLink)
  const canFinish = !readOnlyView && !demoLink
  const model = meta?.model
  const downloadsDisabled = Boolean(model?.downloadsDisabled)
  const canDownload = !readOnlyView && !downloadsDisabled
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

  const forgetPassword = useCallback(() => {
    passwordRef.current = ''
    setLinkPassword('')
    clearStoredPassword(token)
  }, [token])

  const requestPublicMeta = useCallback(async () => {
    // Публичный meta выдаёт одноразовые токены и обновляет view-cookie.
    // Параллельные запросы могут перетереть cookie друг друга, поэтому
    // выстраиваем их в очередь.
    let release
    const previous = metaLockRef.current
    metaLockRef.current = new Promise((resolve) => { release = resolve })
    try {
      await previous.catch(() => {})
      return await api.publicMeta(token)
    } finally {
      release()
    }
  }, [token])

  const loadMeta = useCallback(async ({ mode = 'foreground', pwd } = {}) => {
    const isBackground = mode === 'background'
    const attemptPassword = pwd !== undefined ? pwd : passwordRef.current
    const seq = ++metaSeqRef.current
    const commentsVersion = localCommentsVersionRef.current
    if (!isBackground || attemptPassword) setLinkPassword(isBackground ? passwordRef.current : attemptPassword)
    const stale = () => seq !== metaSeqRef.current || !mountedRef.current

    try {
      const result = await requestPublicMeta()
      if (stale()) return { ok: false, stale: true }
      if (result?.deleted) {
        forgetPassword()
        viewerTokenRef.current = ''
        stonesTokenRef.current = ''
        tokenUsedRef.current = { model: '', stones: '' }
        metaRef.current = result
        setMeta(result)
        setError('')
        setPasswordError('')
        setPasswordInput('')
        setSyncError('')
        setState('deleted')
        return { ok: false, status: 410, deleted: true }
      }
      if (isBackground) {
        if (result?.viewerToken) {
          viewerTokenRef.current = result.viewerToken
          stonesTokenRef.current = result.stonesToken || result.viewerToken
          tokenUsedRef.current = { model: '', stones: '' }
        }
        metaRef.current = result
        setMeta(result)
        if (result.model?.name) useStore.getState().setModelName?.(result.model.name)
        // Локальные правки, отправленные/удалённые во время запроса, не
        // перетираем устаревшим ответом сервера.
        if (commentsVersion === localCommentsVersionRef.current) {
          setComments(result.model?.comments || [])
        }
        setStonesTable(result.model?.stonesTable || [])
        setSyncError('')
        return { ok: true }
      }
      viewerTokenRef.current = result.viewerToken || ''
      stonesTokenRef.current = result.stonesToken || result.viewerToken || ''
      tokenUsedRef.current = { model: '', stones: '' }
      passwordRef.current = attemptPassword
      if (attemptPassword) storeStoredPassword(token, attemptPassword)
      metaRef.current = result
      setMeta(result)
      if (commentsVersion === localCommentsVersionRef.current) {
        setComments(result.model.comments || [])
      }
      setStonesTable(result.model.stonesTable || [])
      setError('')
      setPasswordError('')
      setPasswordInput('')
      setShowPassword(false)
      setSyncError('')
      setState('ready')
      return { ok: true }
    } catch (err) {
      if (stale()) return { ok: false, stale: true }
      const status = Number(err?.status || 0)
      const serverMessage = describeLoadError(err, '')
      const invalidateViewer = () => {
        viewerTokenRef.current = ''
        stonesTokenRef.current = ''
        tokenUsedRef.current = { model: '', stones: '' }
      }

      if (isBackground) {
        if (status === 401) {
          invalidateViewer()
          forgetPassword()
          setError('')
          setPasswordInput('')
          setPasswordError(err?.data?.error === 'bad_password' ? 'Неверный пароль' : '')
          setSyncError('')
          setState('locked')
          return { ok: false, status, error: serverMessage }
        }
        if (status === 403 || status === 404 || status === 410) {
          invalidateViewer()
          if (status !== 403) forgetPassword()
          setPasswordError('')
          setError(serverMessage || (status === 403 ? 'Доступ к модели закрыт' : 'Ссылка больше не работает'))
          setSyncError('')
          setState(status === 403 ? 'error' : 'missing')
          return { ok: false, status, error: serverMessage }
        }
        // Фоновое обновление не должно ломать уже открытую страницу:
        // показываем мягкий статус с кнопкой «Повторить» и оставляем state='ready'.
        const message = status === 429
          ? (serverMessage || 'Слишком много запросов — обновление приостановлено')
          : status === 0
            ? (serverMessage || 'Нет связи с сервером — данные могли устареть')
            : (serverMessage || 'Не удалось обновить данные')
        setSyncError(message)
        return { ok: false, status, error: serverMessage, rateLimited: status === 429 }
      }

      if (status === 401) {
        invalidateViewer()
        forgetPassword()
        setError('')
        setPasswordInput('')
        setPasswordError(err?.data?.error === 'bad_password' ? 'Неверный пароль' : '')
        setState('locked')
        return { ok: false, status: 401 }
      }

      if (status === 429) {
        const message = serverMessage || 'Слишком много попыток. Попробуйте позже.'
        // Фоновое обновление уже открытой страницы не должно превращать её в фатальный экран.
        if (mode === 'unlock' || stateRef.current === 'locked' || attemptPassword) {
          // Форму пароля не убираем: пользователь должен увидеть сообщение и повторить позже.
          setError('')
          setPasswordError(message)
          setState('locked')
          return { ok: false, status: 429, rateLimited: true, error: message }
        }
        setError(message)
        setPasswordError('')
        setState('rate_limited')
        return { ok: false, status: 429, rateLimited: true, error: message }
      }

      if (status === 404 || status === 410) {
        invalidateViewer()
        forgetPassword()
        setPasswordError('')
        setError(serverMessage || '')
        setState('missing')
        return { ok: false, status, error: serverMessage }
      }

      // Сетевые/5xx ошибки не должны стирать сохранённый пароль ссылки:
      // после «Повторить» он должен по-прежнему отправляться на сервер.
      setPasswordError('')
      setError(serverMessage || 'Не удалось подключиться к серверу. Проверьте соединение и попробуйте ещё раз.')
      setState('error')
      return { ok: false, status, error: serverMessage }
    }
  }, [token, forgetPassword, setStonesTable, requestPublicMeta])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    // Публичные страницы моделей не должны попадать в поиск и кэш роботов.
    const meta = document.createElement('meta')
    meta.name = 'robots'
    meta.content = 'noindex, nofollow, noarchive, nosnippet'
    document.head.appendChild(meta)
    return () => meta.remove()
  }, [])

  // При реальном уходе со страницы/смене токена не держим пароль в sessionStorage.
  useEffect(() => () => {
    clearStoredPassword(token)
  }, [token])

  useEffect(() => {
    let stored = ''
    if (passwordTokenRef.current !== token) {
      stored = readStoredPassword(token)
      passwordTokenRef.current = token
      passwordRef.current = stored
    } else {
      stored = passwordRef.current
    }
    localCommentsVersionRef.current += 1
    metaRef.current = null
    setState('loading')
    setMeta(null)
    setComments([])
    setSelectedPart('assembly')
    setSelectedComment(null)
    setError('')
    setPasswordError('')
    setPasswordInput('')
    setShowPassword(false)
    setUnlocking(false)
    setFileError('')
    setFileLoading(false)
    setStonesError('')
    setSyncError('')
    setFileRetryKey(0)
    setFinishOpen(false)
    setFinishing(false)
    setDownload({ open: false, kind: 'model' })
    setStonesTable([])
    loadMeta({ mode: 'foreground', pwd: stored })
    return () => {
      metaSeqRef.current += 1
      setLinkPassword('')
      if (modelObjectUrlRef.current) {
        URL.revokeObjectURL(modelObjectUrlRef.current)
        modelObjectUrlRef.current = null
      }
      if (stonesObjectUrlRef.current) {
        URL.revokeObjectURL(stonesObjectUrlRef.current)
        stonesObjectUrlRef.current = null
      }
      clearModel()
      setStonesUrl(null)
      clearMeasurements()
      setActiveTool('select')
      setIsExporting(false)
      setClippingEnabled(false)
      setFileLoading(false)
      setFileError('')
      setStonesError('')
      setSyncError('')
    }
  }, [token, reloadKey, loadMeta, setStonesTable, clearModel, setStonesUrl, clearMeasurements, setActiveTool, setIsExporting, setClippingEnabled])

  const unlockLink = async (event) => {
    event.preventDefault()
    if (unlocking) return
    const next = passwordInput.trim()
    if (!next) {
      setPasswordError('Введите пароль')
      return
    }
    setUnlocking(true)
    setPasswordError('')
    const result = await loadMeta({ mode: 'unlock', pwd: next })
    if (!mountedRef.current) return
    if (result?.ok) setPasswordInput('')
    else if (result?.status !== 429) setPasswordInput('')
    setUnlocking(false)
  }

  const retryLoad = () => {
    if (stateRef.current === 'loading') return
    setReloadKey((value) => value + 1)
  }

  const showPasswordForm = () => {
    setError('')
    setPasswordError('')
    setPasswordInput('')
    setShowPassword(false)
    setState('locked')
  }

  useEffect(() => {
    if (state !== 'ready' || !model?.fileUrl) return undefined
    const controller = new AbortController()
    const { signal } = controller
    let cancelled = false
    let refreshGeneration = 0
    const part = selectedPart === 'assembly' ? null : (model.parts || []).find((item) => item.id === selectedPart)
    const baseUrl = part
      ? `/api/public/${token}/model?part=${encodeURIComponent(part.id)}`
      : `/api/public/${token}/model`

    const isActive = () => !cancelled && !signal.aborted
    const abortError = () => {
      const error = new Error('Загрузка отменена')
      error.name = 'AbortError'
      return error
    }

    setFileError('')
    setStonesError('')
    setFileLoading(true)

    const tokenFor = (kind) => (kind === 'stones' ? stonesTokenRef.current : viewerTokenRef.current)

    const refreshTokens = async () => {
      const generation = ++refreshGeneration
      const commentsVersion = localCommentsVersionRef.current
      let fresh
      try {
        fresh = await requestPublicMeta()
      } catch {
        return false
      }
      // Устаревший ответ (отменённый эффект или более новый refresh) не должен
      // перетирать токены, meta и comments.
      if (!isActive() || generation !== refreshGeneration) return false
      if (fresh?.deleted) {
        forgetPassword()
        viewerTokenRef.current = ''
        stonesTokenRef.current = ''
        tokenUsedRef.current = { model: '', stones: '' }
        metaRef.current = fresh
        setMeta(fresh)
        setError('')
        setPasswordError('')
        setPasswordInput('')
        setSyncError('')
        setState('deleted')
        throw abortError()
      }
      if (!fresh?.viewerToken) return false
      viewerTokenRef.current = fresh.viewerToken
      stonesTokenRef.current = fresh.stonesToken || fresh.viewerToken
      tokenUsedRef.current = { model: '', stones: '' }
      metaRef.current = fresh
      setMeta(fresh)
      if (fresh.model?.name) useStore.getState().setModelName?.(fresh.model.name)
      if (commentsVersion === localCommentsVersionRef.current) {
        setComments(fresh.model?.comments || [])
      }
      setStonesTable(fresh.model?.stonesTable || [])
      return true
    }

    const fetchPreviewBlob = async (url, kind = 'model') => {
      const request = async (tokenValue) => {
        const headers = getVisitorHeaders()
        if (tokenValue) headers['x-jewelcast-view'] = tokenValue
        const response = await fetch(url, { credentials: 'include', headers, signal })
        return { response, tokenUsed: tokenValue }
      }
      let { response, tokenUsed } = await request(tokenFor(kind))
      if (!isActive()) throw abortError()
      if (response.status === 403) {
        // Сессия просмотра одноразовая/могла истечь: обновляем метаданные и пробуем снова.
        if (await refreshTokens()) {
          if (!isActive()) throw abortError()
          ;({ response, tokenUsed } = await request(tokenFor(kind)))
        }
      }
      if (!response.ok) {
        let message = 'Не удалось загрузить файл модели'
        try {
          const data = await response.json()
          if (data?.message) message = data.message
        } catch {
          // ответ не JSON — оставляем общий текст
        }
        const error = new Error(message)
        error.status = response.status
        throw error
      }
      if (tokenUsed && tokenFor(kind) === tokenUsed) tokenUsedRef.current[kind] = tokenUsed
      const encoding = response.headers.get('x-jewelcast-encoding') || ''
      const raw = await response.arrayBuffer()
      if (!isActive()) throw abortError()
      const decoded = decodePreviewBuffer(raw, tokenUsed, encoding, `visitor:${getVisitorId().slice(0, 16)}`)
      return new Blob([decoded], { type: 'model/stl' })
    }

    const loadPart = async () => {
      try {
        const currentModelToken = tokenFor('model')
        if (currentModelToken && tokenUsedRef.current.model === currentModelToken) {
          await refreshTokens()
          if (!isActive()) return
        }
        const blob = await fetchPreviewBlob(baseUrl, 'model')
        if (!isActive()) return
        const nextUrl = URL.createObjectURL(blob)
        const previousUrl = modelObjectUrlRef.current
        modelObjectUrlRef.current = nextUrl
        const latestMeta = metaRef.current
        const latestModel = latestMeta?.model || model
        const latestPart = selectedPart === 'assembly'
          ? null
          : (latestModel.parts || []).find((item) => item.id === selectedPart) || part
        setModel(
          nextUrl,
          latestPart ? `${latestModel.name} · ${latestPart.name}` : latestModel.name,
          latestPart?.stats || latestModel.stats,
          latestPart?.meshCheck || latestModel.meshCheck,
          {
            fileName: latestPart?.fileName || latestModel.fileName || latestModel.name,
            ownerName: latestModel.ownerName || '',
            partsCount: (latestModel.parts || []).length,
            stonesUrl: null,
            stonesTable: latestModel.stonesTable || [],
          },
        )
        if (previousUrl && previousUrl !== nextUrl) URL.revokeObjectURL(previousUrl)
        setFileError('')
        setFileLoading(false)
        if (part || !model.stones) {
          if (stonesObjectUrlRef.current) {
            URL.revokeObjectURL(stonesObjectUrlRef.current)
            stonesObjectUrlRef.current = null
          }
          setStonesError('')
          setStonesUrl(null)
        }
        if (!part && model.stones) {
          try {
            const currentStonesToken = tokenFor('stones')
            if (currentStonesToken && tokenUsedRef.current.stones === currentStonesToken) {
              await refreshTokens()
              if (!isActive()) return
            }
            const stonesBlob = await fetchPreviewBlob(`/api/public/${token}/stones?v=${encodeURIComponent(stonesVersion)}`, 'stones')
            if (!isActive()) return
            const nextStonesUrl = URL.createObjectURL(stonesBlob)
            const previousStonesUrl = stonesObjectUrlRef.current
            stonesObjectUrlRef.current = nextStonesUrl
            setStonesUrl(nextStonesUrl)
            if (previousStonesUrl && previousStonesUrl !== nextStonesUrl) {
              URL.revokeObjectURL(previousStonesUrl)
            }
          } catch (err) {
            if (isActive() && err?.name !== 'AbortError') {
              setStonesError(describeLoadError(err, 'Не удалось загрузить камни'))
            }
          }
        }
      } catch (err) {
        if (isActive() && err?.name !== 'AbortError') {
          setFileError(err?.message || 'Не удалось загрузить файл модели')
          setFileLoading(false)
        }
      }
    }
    loadPart()
    return () => {
      cancelled = true
      controller.abort()
      // Текущую модель не очищаем: при смене детали/ошибке старая модель
      // остаётся на экране, а оверлей загрузки снимается по завершении запроса.
      clearMeasurements()
      setActiveTool('select')
      setIsExporting(false)
      setClippingEnabled(false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    state, model?.fileUrl, stonesVersion, selectedPart, token, fileRetryKey,
    requestPublicMeta, setModel, setStonesTable, setStonesUrl, clearMeasurements,
    setActiveTool, setIsExporting, setClippingEnabled,
  ])

  useEffect(() => {
    if (state !== 'ready' || !model?.fileUrl || readOnlyView) return undefined
    const controller = new AbortController()
    const { signal } = controller
    let refreshTimer = null
    let refreshRetryTimer = null
    let streamCleanup = null
    let attempt = 0
    let refreshAttempt = 0
    let refreshStopped = false
    let disposed = false
    const relevantEvents = new Set(['model-updated', 'comment-added', 'comment-updated', 'comment-deleted'])

    const wait = (ms) => new Promise((resolve) => {
      if (signal.aborted) {
        resolve()
        return
      }
      let timer = null
      const done = () => {
        if (timer) clearTimeout(timer)
        signal.removeEventListener('abort', done)
        resolve()
      }
      timer = setTimeout(done, ms)
      signal.addEventListener('abort', done, { once: true })
    })

    const waitUntilOnline = () => new Promise((resolve) => {
      if (signal.aborted || typeof navigator === 'undefined' || navigator.onLine !== false) {
        resolve()
        return
      }
      const done = () => {
        if (typeof window !== 'undefined') window.removeEventListener('online', done)
        signal.removeEventListener('abort', done)
        resolve()
      }
      if (typeof window !== 'undefined') window.addEventListener('online', done, { once: true })
      signal.addEventListener('abort', done, { once: true })
    })

    const clearRefreshTimers = () => {
      if (refreshTimer) clearTimeout(refreshTimer)
      refreshTimer = null
      if (refreshRetryTimer) clearTimeout(refreshRetryTimer)
      refreshRetryTimer = null
    }

    const runBackgroundRefresh = async () => {
      if (signal.aborted || disposed || refreshStopped) return
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        setSyncError('Нет сети — обновление приостановлено')
        refreshStopped = true
        return
      }
      const result = await loadMeta({ mode: 'background' })
      if (signal.aborted || disposed) return
      if (result?.ok || result?.stale) {
        if (result?.ok) refreshAttempt = 0
        return
      }
      const status = Number(result?.status || 0)
      if (status === 429) {
        refreshStopped = true
        return
      }
      if (status === 0 || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
        setSyncError('Нет связи с сервером — обновление приостановлено')
        refreshStopped = true
        return
      }
      if ([401, 403, 404, 410].includes(status)) return
      refreshAttempt = Math.min(refreshAttempt + 1, 6)
      const delay = Math.min(30_000, 1000 * (2 ** (refreshAttempt - 1)))
      const jitter = 0.75 + Math.random() * 0.5
      refreshRetryTimer = setTimeout(() => {
        refreshRetryTimer = null
        if (!signal.aborted && !disposed && !refreshStopped) runBackgroundRefresh()
      }, Math.round(delay * jitter))
    }

    const scheduleRefresh = () => {
      if (refreshStopped) return
      clearRefreshTimers()
      refreshTimer = setTimeout(() => {
        refreshTimer = null
        if (!signal.aborted && !disposed) runBackgroundRefresh()
      }, 220)
    }

    const handlePayload = (payload) => {
      if (!payload || signal.aborted) return
      const kind = payload.kind
      if (kind === 'connected') {
        attempt = 0
        return
      }
      if (kind === 'comment-added' && payload.authorType === 'designer') {
        setToast('Дизайнер оставил правку')
      } else if (kind === 'comment-updated' && payload.authorType === 'designer') {
        setToast('Дизайнер обновил правку')
      } else if (kind === 'comment-deleted' && payload.authorType === 'designer') {
        setToast('Дизайнер удалил правку')
      } else if (kind === 'event' && payload.event?.type === 'comment' && payload.event?.meta?.kind === 'designer') {
        setToast('Дизайнер оставил правку')
      }
      const isCommentEvent = kind === 'event' && payload.event?.type === 'comment'
      // measure/view/download и прочие события не должны перечитывать метаданные.
      if (relevantEvents.has(kind) || isCommentEvent) scheduleRefresh()
    }

    const runStreamCleanup = () => {
      if (!streamCleanup) return
      const cleanup = streamCleanup
      streamCleanup = null
      try {
        cleanup()
      } catch {
        // ignore
      }
    }

    const captureStreamReturn = (result) => {
      if (typeof result === 'function') {
        streamCleanup = result
      } else if (result && typeof result.abort === 'function') {
        streamCleanup = () => result.abort()
      } else if (result && typeof result.cancel === 'function') {
        streamCleanup = () => result.cancel()
      }
    }

    const backoffDelay = (errors) => {
      const exp = Math.min(15_000, 1000 * (2 ** Math.min(Math.max(errors - 1, 0), 5)))
      const jitter = 0.75 + Math.random() * 0.5
      return Math.max(500, Math.round(exp * jitter))
    }

    const onOffline = () => {
      if (signal.aborted || disposed) return
      setSyncError('Нет сети — обновление приостановлено')
      refreshStopped = true
      clearRefreshTimers()
    }
    const onOnline = () => {
      if (signal.aborted || disposed) return
      refreshStopped = false
      refreshAttempt = 0
      setSyncError('')
      runBackgroundRefresh()
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('offline', onOffline)
      window.addEventListener('online', onOnline)
    }

    const connect = async () => {
      while (!signal.aborted && !disposed) {
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
          setSyncError('Нет сети — обновление приостановлено')
          refreshStopped = true
          await waitUntilOnline()
          if (signal.aborted || disposed) break
          refreshStopped = false
          setSyncError('')
          continue
        }
        let streamError = null
        const onError = (err) => {
          if (!streamError) streamError = err || new Error('SSE error')
        }
        try {
          const result = await streamSSE(`/api/public/${token}/stream`, {
            headers: getVisitorHeaders(),
            signal,
            onMessage: handlePayload,
            onError,
          })
          if (!signal.aborted) captureStreamReturn(result)
        } catch (err) {
          if (!streamError) streamError = err
        }
        if (signal.aborted || disposed) break

        const status = Number(streamError?.status || 0)
        // Поток закрылся (в т.ч. после отзыва/завершения ссылки) — тихо перечитываем
        // метаданные фоном, не переводя готовую страницу в loading.
        if (!streamError || [401, 403, 404, 410].includes(status)) {
          const result = await loadMeta({ mode: 'background' })
          if (signal.aborted || disposed) break
          if (result?.stale) {
            await wait(150)
            if (signal.aborted || disposed) break
            continue
          }
          if (result?.status === 429) {
            refreshStopped = true
            break
          }
          if (result?.status === 0 || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
            refreshStopped = true
            await waitUntilOnline()
            if (signal.aborted || disposed) break
            refreshStopped = false
            setSyncError('')
            continue
          }
          if (!result?.ok) break
        }
        runStreamCleanup()
        if (signal.aborted || disposed) break

        if (status === 429) {
          // При 429 не устраиваем бесконечный reconnect-шторм: останавливаемся
          // до ручного «Повторить».
          setSyncError('Слишком много запросов — обновление приостановлено')
          refreshStopped = true
          break
        }
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
          setSyncError('Нет сети — обновление приостановлено')
          refreshStopped = true
          await waitUntilOnline()
          if (signal.aborted || disposed) break
          refreshStopped = false
          setSyncError('')
          continue
        }
        attempt = Math.min(attempt + 1, 10)
        await wait(backoffDelay(attempt))
      }
    }
    connect()
    return () => {
      disposed = true
      clearRefreshTimers()
      if (typeof window !== 'undefined') {
        window.removeEventListener('offline', onOffline)
        window.removeEventListener('online', onOnline)
      }
      controller.abort()
      runStreamCleanup()
    }
  }, [state, model?.fileUrl, token, readOnlyView, loadMeta, syncRetryKey])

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

  useEffect(() => {
    if (!isTouchUi || !panelOpen) return undefined
    const previous = document.activeElement
    const frame = requestAnimationFrame(() => {
      sheetCloseRef.current?.focus?.({ preventScroll: true })
    })
    return () => {
      cancelAnimationFrame(frame)
      if (previous && typeof previous.focus === 'function' && document.contains(previous)) {
        try {
          previous.focus({ preventScroll: true })
        } catch {
          previous.focus()
        }
      }
    }
  }, [isTouchUi, panelOpen])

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
      .map((step) => {
        if (!isTouchUi || step.target !== 'client-more') return step
        // В мобильном туре два шага ведут на «⋯»: переписываем только шаг про
        // техкарту/полный экран, сохраняя инструкцию про повторный запуск тура.
        return step.title === 'Техкарта и полный экран'
          ? { ...step, title: 'Полный экран', text: 'Во весь экран — в меню «⋯» в шапке.' }
          : step
      })
  }, [isTouchUi, canDownload])

  const annotations = activeComments
  const unresolvedCount = annotations.filter((comment) => !comment.resolved).length

  const handleSheetKeyDown = (event) => {
    if (event.key === 'Escape') {
      event.stopPropagation()
      setPanelOpen(false)
      return
    }
    if (event.key !== 'Tab') return
    const root = sheetRef.current
    if (!root) return
    const items = Array.from(root.querySelectorAll(
      'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    )).filter((element) => {
      const rect = element.getBoundingClientRect()
      return rect.width > 0 && rect.height > 0
    })
    if (!items.length) {
      event.preventDefault()
      return
    }
    const first = items[0]
    const last = items[items.length - 1]
    if (!root.contains(document.activeElement)) {
      event.preventDefault()
      first.focus()
    } else if (event.shiftKey && document.activeElement === first) {
      event.preventDefault()
      last.focus()
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault()
      first.focus()
    }
  }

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
    setError('')
    try {
      const result = await api.publicComment(token, { text, sketch, point, partId: selectedPart })
      localCommentsVersionRef.current += 1
      setComments((prev) => (
        prev.some((comment) => comment.id === result.comment.id)
          ? prev.map((comment) => (comment.id === result.comment.id ? result.comment : comment))
          : [...prev, result.comment]
      ))
      setSelectedComment(result.comment)
      setCommentOpen(false)
      setCommentPoint(null)
      setActiveTool('select')
      setTab('comments')
      setPanelOpen(true)
      setError('')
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
    setError('')
    try {
      await api.publicDeleteComment(token, target.id)
      localCommentsVersionRef.current += 1
      setComments((prev) => prev.filter((comment) => comment.id !== target.id))
      if (selectedComment?.id === target.id) setSelectedComment(null)
      setCommentToDelete(null)
      setError('')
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
    setError('')
    try {
      const params = new URLSearchParams({ download: '1' })
      if (selectedPart !== 'assembly') params.set('part', selectedPart)
      const safeShrink = Number(shrinkPct)
      if (Number.isFinite(safeShrink) && safeShrink > 0 && safeShrink <= 25) {
        params.set('shrinkPct', String(safeShrink))
      }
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
      const factor = shrinkFactor(shrinkPct)
      const suffix = factor !== 1 ? `_cast_${shrinkPct}pct` : ''
      const sourceName = activePart?.fileName || model.fileName || 'model.stl'
      const partSuffix = activePart
        ? `_${activePart.name.replace(/[\\/:*?"<>|«»]/g, '').trim().replace(/\s+/g, '_')}`
        : ''
      const base = sourceName.replace(/\.stl$/i, '')
      const fileName = `${base}${partSuffix}${suffix}.stl`
      if (factor === 1) {
        // Сервер уже отдал файл с водяным знаком и неизменённой геометрией —
        // скачиваем его как есть, без парсинга и перекодирования на главном потоке.
        const blob = await response.blob()
        downloadBlob(blob, fileName)
      } else {
        const buffer = await response.arrayBuffer()
        const geometry = new STLLoader().parse(buffer)
        try {
          const watermark = `JewelCast STL | visitor:${getVisitorId().slice(0, 16)} | link:${token.slice(0, 8)}`
          downloadSTL(geometry, factor, fileName, watermark)
        } finally {
          geometry?.dispose?.()
        }
      }
      setDownload({ open: false, kind: 'model' })
      setError('')
      setToast('Модель скачана')
    } catch (err) {
      setError(err.message || 'Ошибка скачивания')
    } finally {
      setDownloading(false)
    }
  }

  const downloadCard = ({ format = 'png', inkSaver = false } = {}) => {
    if (!canDownload) return
    if (isExporting) {
      setError('Техкарта уже формируется — дождитесь окончания текущего экспорта.')
      return
    }
    setError('')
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
      forgetPassword()
      setFinishOpen(false)
      setError('')
      setState('finished')
    } catch (err) {
      setError(err.message || 'Не удалось закрыть ссылку')
    } finally {
      setFinishing(false)
    }
  }

  const deleteForMe = async () => {
    setDeleting(true)
    setError('')
    try {
      await api.publicDelete(token)
      forgetPassword()
      setError('')
      setState('deleted')
      setDeleteOpen(false)
    } catch (err) {
      setError(err.message || 'Не удалось удалить модель')
      setDeleting(false)
    }
  }

  const retryModelLoad = () => {
    setFileError('')
    setStonesError('')
    setFileLoading(true)
    setSelectedComment(null)
    setFileRetryKey((value) => value + 1)
  }

  const retrySync = () => {
    setSyncError('')
    setSyncRetryKey((value) => value + 1)
    loadMeta({ mode: 'background' })
  }

  const handleExportError = useCallback((message) => {
    setIsExporting(false)
    setError(message || 'Не удалось сформировать техкарту')
  }, [setIsExporting])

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
              В этом браузере модель больше не откроется, даже по новой ссылке. Чтобы посмотреть снова,
              откройте ссылку в другом браузере или очистите данные сайта.
            </p>
            <Link to="/" className="inline-flex mt-6 min-h-11 h-11 px-4 items-center justify-center rounded-lg border border-border text-silver text-sm hover:border-silver/50 transition">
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
              Ссылка закрыта и больше не открывается. Дизайнер увидит отметку «Всё готово» в кабинете и аналитике;
              уведомление придёт, если у него подключён Telegram.
            </p>
            <p className="text-xs text-amber-200/80 mt-2 leading-relaxed">
              Если позже понадобятся изменения, попросите у дизайнера новую ссылку — эта уже не восстановится.
            </p>
            <Link to="/" className="inline-flex mt-6 min-h-11 h-11 px-4 items-center justify-center rounded-lg border border-border text-silver text-sm hover:border-silver/50 transition">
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
          <form onSubmit={unlockLink} className="w-full max-w-sm bg-panel border border-border rounded-2xl p-6 shadow-2xl" aria-busy={unlocking || undefined}>
            <div className="w-12 h-12 rounded-full bg-panelLight border border-border text-silver flex items-center justify-center mx-auto">
              <LinkIcon className="w-5 h-5" />
            </div>
            <h1 className="text-lg font-bold text-white text-center mt-4">Ссылка защищена паролем</h1>
            <p className="text-xs text-muted text-center mt-2 leading-relaxed">
              Введите пароль, который передал дизайнер, чтобы открыть модель.
            </p>
            <label htmlFor="public-viewer-password" className="mt-5 block text-xs font-medium text-silver">
              Пароль
            </label>
            <div className="relative mt-1.5">
              <input
                id="public-viewer-password"
                name="password"
                type={showPassword ? 'text' : 'password'}
                value={passwordInput}
                onChange={(event) => { setPasswordInput(event.target.value); setPasswordError('') }}
                placeholder="Введите пароль"
                autoFocus
                autoComplete="current-password"
                aria-label="Пароль"
                aria-invalid={passwordError ? 'true' : undefined}
                aria-describedby={passwordError ? 'public-viewer-password-error' : undefined}
                className="w-full h-11 min-h-11 bg-bg border border-border rounded-lg pl-3.5 pr-24 text-base desktop:text-sm text-text placeholder:text-muted/60 outline-none focus:border-silver/60 transition"
              />
              <button
                type="button"
                onClick={() => setShowPassword((value) => !value)}
                aria-label={showPassword ? 'Скрыть пароль' : 'Показать пароль'}
                aria-pressed={showPassword}
                className="absolute inset-y-0 right-0 h-11 min-h-11 px-3 rounded-lg text-xs font-medium text-muted hover:text-silver transition-colors"
              >
                {showPassword ? 'Скрыть' : 'Показать'}
              </button>
            </div>
            {passwordError && (
              <div id="public-viewer-password-error" role="alert" className="mt-2 text-xs text-danger leading-relaxed">
                {passwordError}
              </div>
            )}
            <button
              type="submit"
              disabled={unlocking}
              className="mt-4 w-full h-11 min-h-11 rounded-lg bg-silver text-bg text-sm font-semibold hover:opacity-90 transition inline-flex items-center justify-center gap-2 disabled:opacity-60"
            >
              {unlocking && <Spinner className="w-4 h-4" />}
              Открыть модель
            </button>
          </form>
        </div>
      </div>
    )
  }

  if (state === 'rate_limited') {
    return (
      <div className="brand-bg viewport-min bg-bg text-text flex flex-col">
        <PublicHeader minimal />
        <div className="flex-1 flex items-center justify-center px-6">
          <div className="max-w-md text-center">
            <div className="w-14 h-14 rounded-full bg-amber-400/10 border border-amber-400/30 text-amber-200 flex items-center justify-center mx-auto">
              <LinkIcon className="w-6 h-6" />
            </div>
            <h1 className="text-xl font-bold text-white mt-5">Слишком много запросов</h1>
            <p className="text-sm text-muted mt-3 leading-relaxed" role="alert">
              {error || 'Сервер временно ограничил доступ. Попробуйте позже.'}
            </p>
            <div className="mt-6 flex flex-wrap justify-center gap-2.5">
              <button
                type="button"
                onClick={retryLoad}
                className="min-h-11 h-11 px-4 rounded-lg bg-silver text-bg text-sm font-semibold hover:opacity-90 transition"
              >
                Повторить
              </button>
              <button
                type="button"
                onClick={showPasswordForm}
                className="min-h-11 h-11 px-4 rounded-lg border border-border text-silver text-sm font-semibold hover:border-silver/50 transition"
              >
                Ввести пароль
              </button>
              <Link
                to="/"
                className="inline-flex min-h-11 h-11 px-4 items-center justify-center rounded-lg border border-border text-silver text-sm hover:border-silver/50 transition"
              >
                На главную
              </Link>
            </div>
          </div>
        </div>
      </div>
    )
  }

  if (state === 'missing') {
    return (
      <div className="brand-bg viewport-min bg-bg text-text flex flex-col">
        <PublicHeader minimal />
        <div className="flex-1 flex items-center justify-center px-6">
          <div className="max-w-md text-center">
            <div className="w-14 h-14 rounded-full bg-panelLight border border-border text-muted flex items-center justify-center mx-auto">
              <LinkIcon className="w-6 h-6" />
            </div>
            <h1 className="text-xl font-bold text-white mt-5">Ссылка не работает</h1>
            <p className="text-sm text-muted mt-3 leading-relaxed" role="alert">
              {error || 'Возможно, дизайнер отозвал доступ или удалил модель. Попросите новую ссылку.'}
            </p>
            <div className="mt-6 flex flex-wrap justify-center gap-2.5">
              <button
                type="button"
                onClick={retryLoad}
                className="min-h-11 h-11 px-4 rounded-lg bg-silver text-bg text-sm font-semibold hover:opacity-90 transition"
              >
                Повторить
              </button>
              <Link
                to="/"
                className="inline-flex min-h-11 h-11 px-4 items-center justify-center rounded-lg border border-border text-silver text-sm font-semibold hover:border-silver/50 transition"
              >
                На главную
              </Link>
            </div>
          </div>
        </div>
      </div>
    )
  }

  if (state === 'error') {
    return (
      <div className="brand-bg viewport-min bg-bg text-text flex flex-col">
        <PublicHeader minimal />
        <div className="flex-1 flex items-center justify-center px-6">
          <div className="max-w-md text-center">
            <div className="w-14 h-14 rounded-full bg-panelLight border border-border text-muted flex items-center justify-center mx-auto">
              <LinkIcon className="w-6 h-6" />
            </div>
            <h1 className="text-xl font-bold text-white mt-5">Не удалось загрузить модель</h1>
            <p className="text-sm text-muted mt-3 leading-relaxed" role="alert">
              {error || 'Проверьте подключение к интернету и попробуйте ещё раз.'}
            </p>
            <div className="mt-6 flex flex-wrap justify-center gap-2.5">
              <button
                type="button"
                onClick={retryLoad}
                className="min-h-11 h-11 px-4 rounded-lg bg-silver text-bg text-sm font-semibold hover:opacity-90 transition"
              >
                Повторить
              </button>
              <button
                type="button"
                onClick={showPasswordForm}
                className="min-h-11 h-11 px-4 rounded-lg border border-border text-silver text-sm font-semibold hover:border-silver/50 transition"
              >
                Ввести пароль
              </button>
              <Link
                to="/"
                className="inline-flex min-h-11 h-11 px-4 items-center justify-center rounded-lg border border-border text-silver text-sm hover:border-silver/50 transition"
              >
                На главную
              </Link>
            </div>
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
      onContextMenu={canDownload ? undefined : (event) => event.preventDefault()}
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
                title="Всё готово — закрыть ссылку и отметить, что правок не нужно"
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
                                  Закрыть ссылку и отметить готово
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
            onError={handleExportError}
          />
          {fileError ? (
            <div className="absolute inset-0 z-10 flex items-center justify-center px-4">
              <div
                role="alert"
                className="brand-glass max-w-sm rounded-2xl border border-danger/40 bg-panel/95 px-4 py-3.5 text-center text-xs text-silver shadow-xl"
              >
                <div className="font-semibold text-danger">Не удалось загрузить файл модели</div>
                <div className="mt-1 text-muted leading-relaxed">{fileError}</div>
                <button
                  type="button"
                  onClick={retryModelLoad}
                  className="mt-3 min-h-11 h-11 px-4 rounded-xl bg-silver text-bg text-sm font-semibold hover:opacity-90 transition"
                >
                  Повторить
                </button>
              </div>
            </div>
          ) : (fileLoading || !modelUrl) && (
            <div className="absolute inset-0 z-10 flex items-center justify-center pointer-events-none px-4">
              <div className="brand-glass flex items-center gap-2.5 rounded-2xl border border-border bg-panel/95 px-4 py-3 text-xs text-silver shadow-xl">
                <Spinner className="w-4 h-4" />
                Загружаем модель…
              </div>
            </div>
          )}
          {(stonesError || syncError) && (
            <div className="absolute inset-x-0 bottom-24 z-[210] flex flex-col items-center gap-2 px-4 pointer-events-none">
              {stonesError && (
                <div
                  role="status"
                  className="brand-glass pointer-events-auto flex max-w-[min(92vw,420px)] items-center gap-2 rounded-xl border border-amber-400/35 bg-panel/95 px-3 py-1.5 text-[11px] text-amber-100 shadow-xl"
                >
                  <span className="flex-1 leading-relaxed">Камни не загружены: {stonesError}</span>
                  <button
                    type="button"
                    onClick={retryModelLoad}
                    className="min-h-11 h-11 px-3 desktop:min-h-9 desktop:h-9 desktop:px-2.5 rounded-lg border border-border text-silver hover:border-silver/50 transition shrink-0"
                  >
                    Повторить
                  </button>
                </div>
              )}
              {syncError && (
                <div
                  role="status"
                  className="brand-glass pointer-events-auto flex max-w-[min(92vw,420px)] items-center gap-2 rounded-xl border border-border bg-panel/95 px-3 py-1.5 text-[11px] text-silver shadow-xl"
                >
                  <span className="flex-1 leading-relaxed">{syncError}</span>
                  <button
                    type="button"
                    onClick={retrySync}
                    className="min-h-11 h-11 px-3 desktop:min-h-9 desktop:h-9 desktop:px-2.5 rounded-lg border border-border text-silver hover:border-silver/50 transition shrink-0"
                  >
                    Повторить
                  </button>
                </div>
              )}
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
          <div className="flex-1 min-h-0 overflow-y-auto" role="tabpanel">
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
            tabIndex={-1}
            aria-label="Закрыть панель"
            className="absolute inset-0 bg-black/65 desktop:backdrop-blur-[2px]"
            onClick={() => setPanelOpen(false)}
          />
          <div
            ref={sheetRef}
            id="public-mobile-panel"
            role="dialog"
            aria-modal="true"
            aria-label="Панель модели"
            onKeyDown={handleSheetKeyDown}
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
                ref={sheetCloseRef}
                type="button"
                onClick={() => setPanelOpen(false)}
                aria-label="Закрыть панель"
                className="w-11 h-11 -mr-2 rounded-xl text-muted hover:text-white hover:bg-panelLight flex items-center justify-center transition-colors"
              >
                <CloseIcon className="w-5 h-5" />
              </button>
            </div>
            <PanelTabs tab={tab} setTab={setTab} commentsCount={unresolvedCount} hideComments={portfolioView} />
            <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain" role="tabpanel">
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

      {canDownload && (
        <DownloadModal
          open={download.open}
          onClose={() => setDownload({ open: false, kind: download.kind })}
          onConfirm={download.kind === 'card' ? downloadCard : downloadModel}
          material={activeMaterial}
          stats={activeStats}
          kind={download.kind}
          busy={downloading}
        />
      )}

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
          В этом браузере модель больше не откроется, даже по новой ссылке. Чтобы посмотреть снова,
          откройте ссылку в другом браузере или очистите данные сайта.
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
        subtitle="Закрыть ссылку и отметить, что правки не нужны"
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
            Дизайнер увидит отметку «Всё готово» в кабинете и аналитике. Уведомление придёт,
            если у него подключён Telegram. Если позже понадобятся изменения, понадобится новая ссылка —
            восстановить эту будет нельзя.
          </p>
        </div>
      </Modal>

      {(toast || error) && (
        <div
          className="fixed inset-x-0 z-[220] flex flex-col items-center gap-2 px-4 pointer-events-none"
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
    <div role="tablist" aria-label="Разделы панели модели" className={`grid ${tabs.length > 1 ? 'grid-cols-2' : 'grid-cols-1'} border-b border-border shrink-0`}>
      {tabs.map((item) => {
        const active = tab === item.id
        return (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={active}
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
