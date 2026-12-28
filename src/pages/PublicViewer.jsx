import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useParams, Link, useSearchParams } from 'react-router-dom'
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader'
import { useStore } from '../store'
import { api, getVisitorId, setLinkPassword, getVisitorHeaders, formatBytes } from '../api'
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
import StrictPublicView from '../components/viewer/StrictPublicView'
import ViewerDock from '../components/viewer/ViewerDock'
import PartSwitcher from '../components/viewer/PartSwitcher'
import { Spinner } from '../components/ui/Bits'
import { downloadBlob, downloadSTL, shrinkFactor } from '../utils'
import {
  DownloadIcon, TrashIcon, MessageIcon, RulerIcon, HomeIcon, CloseIcon, CheckIcon, LinkIcon,
  MoreIcon, FullscreenIcon, ArrowLeftIcon, ClockIcon,
} from '../components/ui/icons'

const TABS = [
  { id: 'info', label: 'Модель', icon: HomeIcon },
  { id: 'comments', label: 'Правки', icon: MessageIcon },
]

const PUBLIC_TOUR_KEY = 'jewelcast_public_tour_v1'
const TOUCH_HINT_KEY = 'jewelcast_public_touch_hint_v1'
const LEGACY_PASSWORD_KEY_PREFIX = 'jc_link_pw_'

// Старые версии хранили пароль ссылки в sessionStorage. Очищаем унаследованный ключ:
// после успешного ввода пароля сервер выдаёт HttpOnly-cookie разблокировки.
function clearLegacyStoredPassword(token) {
  try {
    sessionStorage.removeItem(`${LEGACY_PASSWORD_KEY_PREFIX}${token}`)
  } catch {
    // sessionStorage недоступен — чистить нечего
  }
}

function describeLoadError(err, fallback) {
  return err?.data?.message || err?.message || fallback
}

function linkErrorCode(err) {
  return err?.data?.error || err?.data?.code || ''
}

function plural(count, forms) {
  const n = Math.abs(count) % 100
  const n1 = n % 10
  if (n > 10 && n < 20) return forms[2]
  if (n1 > 1 && n1 < 5) return forms[1]
  if (n1 === 1) return forms[0]
  return forms[2]
}

// Читает тело ответа (в т.ч. бинарный поток модели) чанками, чтобы показывать
// прогресс загрузки по Content-Length. Без тела/заголовка возвращает arrayBuffer.
async function readResponseBuffer(response, onProgress) {
  const lengthHeader = response.headers?.get?.('content-length')
  const parsedTotal = Number(lengthHeader)
  const total = Number.isFinite(parsedTotal) && parsedTotal > 0 ? parsedTotal : 0
  const body = response.body
  if (!body || typeof body.getReader !== 'function') {
    const buffer = await response.arrayBuffer()
    onProgress?.({ loaded: buffer.byteLength, total })
    return buffer
  }
  const reader = body.getReader()
  const chunks = []
  let loaded = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (value && value.byteLength) {
        chunks.push(value)
        loaded += value.byteLength
        onProgress?.({ loaded, total })
      }
    }
  } finally {
    try {
      reader.releaseLock?.()
    } catch {
      // блокировка уже снята
    }
  }
  const output = new Uint8Array(loaded)
  let offset = 0
  for (const chunk of chunks) {
    output.set(chunk, offset)
    offset += chunk.byteLength
  }
  return output.buffer
}

const PUBLIC_TOUR_STEPS = [
  {
    target: 'client-view',
    title: '3D-просмотр модели',
    text: 'Вращайте изделие мышью или пальцем, приближайте колесом или жестом, двойной клик сбрасывает камеру. Справа — вес, габариты и параметры модели.',
  },
  {
    target: 'client-dock',
    title: 'Инструменты просмотра',
    text: 'Линейка (M), правки (C), сечение (S), режимы solid / сетка / x-ray (1/2/3 или V), ракурсы, металл и сброс камеры (R) — на нижней панели. Для правки включите иконку сообщения и кликните по изделию.',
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
    text: 'Линейка, правка, сечение, режим вида, ракурсы, металл и сброс камеры — на нижней панели. Для правки включите «Правка» и коснитесь изделия.',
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
  const [searchParams, setSearchParams] = useSearchParams()
  const ownerPreviewRequested = (() => {
    if (searchParams.get('preview') === '1') return true
    if (typeof window === 'undefined') return false
    const hash = window.location.hash || ''
    const queryIndex = hash.indexOf('?')
    if (queryIndex === -1) return false
    return new URLSearchParams(hash.slice(queryIndex + 1)).get('preview') === '1'
  })()
  const setModel = useStore((s) => s.setModel)
  const clearModel = useStore((s) => s.clearModel)
  const setStonesTable = useStore((s) => s.setStonesTable)
  const setStonesUrl = useStore((s) => s.setStonesUrl)
  const setCompareModelUrl = useStore((s) => s.setCompareModelUrl)
  const setCompareInfo = useStore((s) => s.setCompareInfo)
  const clearCompare = useStore((s) => s.clearCompare)
  const clearMeasurements = useStore((s) => s.clearMeasurements)
  const setActiveTool = useStore((s) => s.setActiveTool)
  const isExporting = useStore((s) => s.isExporting)
  const setIsExporting = useStore((s) => s.setIsExporting)
  const setExportShrink = useStore((s) => s.setExportShrink)
  const setExportInkSaver = useStore((s) => s.setExportInkSaver)
  const setExportFormat = useStore((s) => s.setExportFormat)
  const setClippingEnabled = useStore((s) => s.setClippingEnabled)
  const measurements = useStore((s) => s.measurements)
  const activeMaterialId = useStore((s) => s.activeMaterialId)
  const materials = useStore((s) => s.materials)
  const activeMaterial = materials.find((m) => m.id === activeMaterialId)
  const modelUrl = useStore((s) => s.modelUrl)
  const isTouchUi = useMediaQuery('(max-width: 1023px), (pointer: coarse)')
  const finePointer = useMediaQuery('(pointer: fine)')

  const [state, setState] = useState('loading')
  const [meta, setMeta] = useState(null)
  const [comments, setComments] = useState([])
  const [selectedPart, setSelectedPart] = useState('assembly')
  const requestedVersionId = searchParams.get('version') || ''
  const requestedCompareId = searchParams.get('compare') || ''
  const [viewVersionId, setViewVersionId] = useState(requestedVersionId)
  const [compareVersionId, setCompareVersionId] = useState(requestedCompareId)
  const viewVersionRef = useRef(viewVersionId)
  viewVersionRef.current = viewVersionId
  const compareObjectUrlRef = useRef(null)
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
  const [loadProgress, setLoadProgress] = useState(null)
  const [unreadCommentIds, setUnreadCommentIds] = useState([])
  const [syncStoppedByRate, setSyncStoppedByRate] = useState(false)
  const [isOnline, setIsOnline] = useState(() => (
    typeof navigator === 'undefined' || navigator.onLine !== false
  ))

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
  const sheetScrollRef = useRef(null)
  const sheetDragRef = useRef(null)
  const sheetResetTimerRef = useRef(null)
  const moreButtonRef = useRef(null)
  const moreMenuRef = useRef(null)
  const prevCommentsRef = useRef(null)
  const commentsRef = useRef([])
  const prevMeasurementsLenRef = useRef(measurements.length)
  const prevCommentsTabVisibleRef = useRef(false)

  commentsRef.current = comments

  const visitorLabel = meta?.visitor?.label || ''
  const adminPreview = Boolean(meta?.adminPreview)
  const portfolioView = Boolean(meta?.portfolioView)
  const ownerPreview = Boolean(meta?.ownerPreview)
  const readOnlyView = adminPreview || portfolioView || ownerPreview
  const canComment = !readOnlyView
  const demoLink = Boolean(meta?.demoLink)
  const canFinish = !readOnlyView && !demoLink
  const model = meta?.model
  const downloadsDisabled = Boolean(model?.downloadsDisabled)
  const canDownload = !adminPreview && !portfolioView && !downloadsDisabled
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
  const loadTotal = Number(loadProgress?.total) || 0
  const loadLoaded = Number(loadProgress?.loaded) || 0
  const hasLoadTotal = loadTotal > 0
  const loadPercent = hasLoadTotal
    ? Math.min(100, Math.max(0, Math.round((loadLoaded / loadTotal) * 100)))
    : null
  const commentsTabVisible = tab === 'comments' && (!isTouchUi || panelOpen)

  const forgetPassword = useCallback(() => {
    setLinkPassword('')
    clearLegacyStoredPassword(token)
  }, [token])

  const publicHeaders = useCallback((extra = {}) => {
    const headers = { ...getVisitorHeaders(), ...extra }
    if (ownerPreviewRequested) headers['x-jc-owner-preview'] = '1'
    return headers
  }, [ownerPreviewRequested])

  const postPublicEvent = useCallback((payload) => {
    // В предпросмотре/read-only статистику не пишем (сервер тоже её не учитывает).
    if (readOnlyView) return Promise.resolve(null)
    return api.request(`/api/public/${encodeURIComponent(token)}/events`, {
      method: 'POST',
      headers: publicHeaders(),
      body: { ...payload, visitorId: getVisitorId() },
    })
  }, [token, readOnlyView, publicHeaders])

  const syncCommentsFromServer = useCallback((nextComments, { markUnread = false } = {}) => {
    const list = Array.isArray(nextComments) ? nextComments : []
    const prevMap = prevCommentsRef.current
    const added = []
    if (markUnread && prevMap instanceof Map) {
      for (const comment of list) {
        if (!comment || !comment.id) continue
        const prev = prevMap.get(comment.id)
        if (!prev) {
          if (comment.authorType === 'designer') added.push(comment.id)
          continue
        }
        const reply = comment.reply || ''
        const repliedAt = comment.repliedAt || ''
        const resolved = Boolean(comment.resolved)
        if (prev.reply !== reply || prev.repliedAt !== repliedAt || prev.resolved !== resolved) {
          added.push(comment.id)
        }
      }
    }
    const nextMap = new Map()
    for (const comment of list) {
      if (!comment || !comment.id) continue
      nextMap.set(comment.id, {
        reply: comment.reply || '',
        repliedAt: comment.repliedAt || '',
        resolved: Boolean(comment.resolved),
      })
    }
    prevCommentsRef.current = nextMap
    setUnreadCommentIds((current) => {
      const validIds = new Set(list.map((comment) => comment?.id).filter(Boolean))
      const next = new Set()
      for (const id of current) {
        if (validIds.has(id)) next.add(id)
      }
      for (const id of added) next.add(id)
      if (next.size === current.length && current.every((id) => next.has(id))) return current
      return Array.from(next)
    })
  }, [])

  const requestPublicMeta = useCallback(async (versionOverride) => {
    // Публичный meta выдаёт одноразовые токены и обновляет view-cookie.
    // Параллельные запросы могут перетереть cookie друг друга, поэтому
    // выстраиваем их в очередь.
    let release
    const previous = metaLockRef.current
    metaLockRef.current = new Promise((resolve) => { release = resolve })
    const ver = versionOverride !== undefined ? versionOverride : viewVersionRef.current
    const query = ver ? `?version=${encodeURIComponent(ver)}` : ''
    try {
      await previous.catch(() => {})
      return await api.request(`/api/public/${encodeURIComponent(token)}${query}`, { headers: publicHeaders() })
    } finally {
      release()
    }
  }, [token, publicHeaders])

  const loadMeta = useCallback(async ({ mode = 'foreground', pwd } = {}) => {
    const isBackground = mode === 'background'
    const attemptPassword = pwd !== undefined ? pwd : ''
    const seq = ++metaSeqRef.current
    const commentsVersion = localCommentsVersionRef.current
    // Пароль передаётся только в запросе разблокировки; дальше браузер использует
    // HttpOnly-cookie, выданную сервером после успешной проверки.
    setLinkPassword(attemptPassword)
    const stale = () => seq !== metaSeqRef.current || !mountedRef.current

    try {
      const result = await requestPublicMeta()
      if (stale()) return { ok: false, stale: true }
      if (result?.deleted) {
        forgetPassword()
        viewerTokenRef.current = ''
        stonesTokenRef.current = ''
        tokenUsedRef.current = { model: '', stones: '' }
        prevCommentsRef.current = null
        setUnreadCommentIds([])
        metaRef.current = result
        setMeta(result)
        setError('')
        setPasswordError('')
        setPasswordInput('')
        setSyncError('')
        setSyncStoppedByRate(false)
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
          const nextComments = result.model?.comments || []
          syncCommentsFromServer(nextComments, { markUnread: true })
          setComments(nextComments)
        }
        setStonesTable(result.model?.stonesTable || [])
        setSyncError('')
        setSyncStoppedByRate(false)
        return { ok: true }
      }
      viewerTokenRef.current = result.viewerToken || ''
      stonesTokenRef.current = result.stonesToken || result.viewerToken || ''
      tokenUsedRef.current = { model: '', stones: '' }
      setLinkPassword('')
      metaRef.current = result
      setMeta(result)
      if (commentsVersion === localCommentsVersionRef.current) {
        const nextComments = result.model.comments || []
        syncCommentsFromServer(nextComments, { markUnread: false })
        setComments(nextComments)
      }
      setStonesTable(result.model.stonesTable || [])
      setError('')
      setPasswordError('')
      setPasswordInput('')
      setShowPassword(false)
      setSyncError('')
      setSyncStoppedByRate(false)
      setState('ready')
      return { ok: true }
    } catch (err) {
      if (stale()) return { ok: false, stale: true }
      const status = Number(err?.status || 0)
      const serverMessage = describeLoadError(err, '')
      const errorCode = linkErrorCode(err)
      const invalidateViewer = () => {
        viewerTokenRef.current = ''
        stonesTokenRef.current = ''
        tokenUsedRef.current = { model: '', stones: '' }
      }
      const applyTerminalState = (nextState) => {
        invalidateViewer()
        forgetPassword()
        prevCommentsRef.current = null
        setUnreadCommentIds([])
        setError('')
        setPasswordError('')
        setPasswordInput('')
        setSyncError('')
        setSyncStoppedByRate(false)
        setState(nextState)
      }

      if (errorCode === 'link_finished') {
        applyTerminalState('finished')
        return { ok: false, status, error: serverMessage, code: errorCode }
      }
      if (errorCode === 'link_expired') {
        applyTerminalState('expired')
        return { ok: false, status, error: serverMessage, code: errorCode }
      }

      if (isBackground) {
        if (status === 401) {
          invalidateViewer()
          forgetPassword()
          setError('')
          setPasswordInput(attemptPassword || '')
          setPasswordError(errorCode === 'bad_password' ? 'Неверный пароль' : '')
          setSyncError('')
          setSyncStoppedByRate(false)
          setState('locked')
          return { ok: false, status, error: serverMessage }
        }
        if (status === 403 || status === 404 || status === 410) {
          invalidateViewer()
          if (status !== 403) forgetPassword()
          prevCommentsRef.current = null
          setUnreadCommentIds([])
          setPasswordError('')
          setError(serverMessage || (status === 403 ? 'Доступ к модели закрыт' : 'Ссылка больше не работает'))
          setSyncError('')
          setSyncStoppedByRate(false)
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
        if (status === 429) setSyncStoppedByRate(true)
        setSyncError(message)
        return { ok: false, status, error: serverMessage, rateLimited: status === 429 }
      }

      if (status === 401) {
        invalidateViewer()
        forgetPassword()
        setError('')
        // Введённый пароль не стираем при ошибке: пользователь должен иметь
        // возможность поправить опечатку и повторить попытку.
        setPasswordInput(attemptPassword || '')
        setPasswordError(errorCode === 'bad_password' ? 'Неверный пароль' : '')
        setState('locked')
        return { ok: false, status: 401 }
      }

      if (status === 429) {
        const message = serverMessage || 'Слишком много попыток. Попробуйте позже.'
        // Фоновое обновление уже открытой страницы не должно превращать её в фатальный экран.
        if (mode === 'unlock' || stateRef.current === 'locked' || attemptPassword) {
          // Форму пароля не убираем: пользователь должен увидеть сообщение и повторить позже.
          setLinkPassword('')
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
        prevCommentsRef.current = null
        setUnreadCommentIds([])
        setPasswordError('')
        setError(serverMessage || '')
        setState('missing')
        return { ok: false, status, error: serverMessage }
      }

      // Сетевые/5xx ошибки не должны сбрасывать уже введённый пароль/сессию:
      // после «Повторить» запрос снова отправится с cookie разблокировки.
      setPasswordError('')
      setError(serverMessage || 'Не удалось подключиться к серверу. Проверьте соединение и попробуйте ещё раз.')
      setState('error')
      return { ok: false, status, error: serverMessage }
    }
  }, [token, forgetPassword, setStonesTable, requestPublicMeta, syncCommentsFromServer])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const requestStrict3d = useCallback(async () => {
    const result = await api.request(`/api/public/${encodeURIComponent(token)}/request-3d`, {
      method: 'POST',
      headers: publicHeaders(),
      body: { visitorId: getVisitorId() },
    })
    setMeta((prev) => (prev?.model ? { ...prev, model: { ...prev.model, strictRequested: true } } : prev))
    if (metaRef.current?.model) {
      metaRef.current = { ...metaRef.current, model: { ...metaRef.current.model, strictRequested: true } }
    }
    return result
  }, [token, publicHeaders])

  // Старые версии хранили пароль ссылки в sessionStorage — подчищаем унаследованный ключ.
  // После ввода пароля сервер выдаёт HttpOnly-cookie разблокировки; в JS пароль не хранится.
  useEffect(() => {
    clearLegacyStoredPassword(token)
  }, [token])

  useEffect(() => {
    localCommentsVersionRef.current += 1
    metaRef.current = null
    prevCommentsRef.current = null
    setUnreadCommentIds([])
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
    setLoadProgress(null)
    setStonesError('')
    setSyncError('')
    setSyncStoppedByRate(false)
    setFileRetryKey(0)
    setFinishOpen(false)
    setFinishing(false)
    setDownload({ open: false, kind: 'model' })
    setStonesTable([])
    loadMeta({ mode: 'foreground' })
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
      setLoadProgress(null)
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
    // Введённый пароль очищаем только после успешного открытия: при ошибке
    // (в т.ч. 401 bad_password) поле сохраняет значение для исправления.
    if (result?.ok) setPasswordInput('')
    setUnlocking(false)
  }

  const retryLoad = useCallback(() => {
    if (stateRef.current === 'loading') return
    setReloadKey((value) => value + 1)
  }, [])

  const retryModelLoad = useCallback(() => {
    setFileError('')
    setStonesError('')
    setFileLoading(true)
    setSelectedComment(null)
    setFileRetryKey((value) => value + 1)
  }, [])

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
    const modelParams = new URLSearchParams()
    if (part) modelParams.set('part', part.id)
    if (viewVersionId) modelParams.set('version', viewVersionId)
    const modelQs = modelParams.toString()
    const baseUrl = `/api/public/${encodeURIComponent(token)}/model${modelQs ? `?${modelQs}` : ''}`

    const isActive = () => !cancelled && !signal.aborted
    const abortError = () => {
      const error = new Error('Загрузка отменена')
      error.name = 'AbortError'
      return error
    }
    const invalidateViewerTokens = () => {
      viewerTokenRef.current = ''
      stonesTokenRef.current = ''
      tokenUsedRef.current = { model: '', stones: '' }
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
      } catch (err) {
        if (!isActive()) return false
        const code = linkErrorCode(err)
        const status = Number(err?.status || 0)
        if (code === 'link_finished' || code === 'link_expired') {
          invalidateViewerTokens()
          forgetPassword()
          prevCommentsRef.current = null
          setUnreadCommentIds([])
          setError('')
          setPasswordError('')
          setPasswordInput('')
          setSyncError('')
          setLoadProgress(null)
          setState(code === 'link_finished' ? 'finished' : 'expired')
          throw abortError()
        }
        if (status === 401) {
          invalidateViewerTokens()
          forgetPassword()
          setError('')
          setPasswordError(code === 'bad_password' ? 'Неверный пароль' : '')
          setPasswordInput('')
          setLoadProgress(null)
          setState('locked')
          throw abortError()
        }
        if (status === 403 || status === 404 || status === 410) {
          invalidateViewerTokens()
          if (status !== 403) {
            forgetPassword()
            prevCommentsRef.current = null
            setUnreadCommentIds([])
          }
          setPasswordError('')
          setError(describeLoadError(err, status === 403 ? 'Доступ к модели закрыт' : 'Ссылка больше не работает'))
          setLoadProgress(null)
          setState(status === 403 ? 'error' : 'missing')
          throw abortError()
        }
        return false
      }
      // Устаревший ответ (отменённый эффект или более новый refresh) не должен
      // перетирать токены, meta и comments.
      if (!isActive() || generation !== refreshGeneration) return false
      if (fresh?.deleted) {
        forgetPassword()
        invalidateViewerTokens()
        prevCommentsRef.current = null
        setUnreadCommentIds([])
        metaRef.current = fresh
        setMeta(fresh)
        setError('')
        setPasswordError('')
        setPasswordInput('')
        setSyncError('')
        setLoadProgress(null)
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
        const nextComments = fresh.model?.comments || []
        syncCommentsFromServer(nextComments, { markUnread: true })
        setComments(nextComments)
      }
      setStonesTable(fresh.model?.stonesTable || [])
      return true
    }

    const fetchPreviewBlob = async (url, kind = 'model') => {
      const request = async (tokenValue) => {
        const headers = publicHeaders()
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
      const raw = await readResponseBuffer(response, (progress) => {
        if (kind === 'model' && isActive()) {
          setLoadProgress({ loaded: progress.loaded, total: progress.total })
        }
      })
      if (!isActive()) throw abortError()
      const decoded = decodePreviewBuffer(raw, tokenUsed, encoding, `visitor:${getVisitorId().slice(0, 16)}`)
      return new Blob([decoded], { type: 'model/stl' })
    }

    const loadPart = async () => {
      try {
        setLoadProgress({ loaded: 0, total: 0 })
        const currentModelToken = tokenFor('model')
        if (currentModelToken && tokenUsedRef.current.model === currentModelToken) {
          await refreshTokens()
          if (!isActive()) return
        }
        const blob = await fetchPreviewBlob(baseUrl, 'model')
        if (!isActive()) return
        setLoadProgress(null)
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
            const stonesParams = new URLSearchParams({ v: stonesVersion })
            if (viewVersionId) stonesParams.set('version', viewVersionId)
            const stonesBlob = await fetchPreviewBlob(`/api/public/${encodeURIComponent(token)}/stones?${stonesParams.toString()}`, 'stones')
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
          setLoadProgress(null)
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
      setLoadProgress(null)
      clearMeasurements()
      setActiveTool('select')
      setIsExporting(false)
      setClippingEnabled(false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    state, model?.fileUrl, stonesVersion, selectedPart, viewVersionId, token, fileRetryKey,
    requestPublicMeta, setModel, setStonesTable, setStonesUrl, clearMeasurements,
    setActiveTool, setIsExporting, setClippingEnabled,
  ])

  const handleSelectVersion = useCallback((nextId) => {
    const normalized = nextId || ''
    const currentId = metaRef.current?.model?.currentVersionId || ''
    const effective = normalized && normalized !== currentId ? normalized : ''
    setViewVersionId(effective)
    viewVersionRef.current = effective
    setSelectedPart('assembly')
    setCompareVersionId((prev) => (prev && prev === (effective || currentId) ? '' : prev))
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev)
      if (effective) next.set('version', effective)
      else next.delete('version')
      if (next.get('compare') && next.get('compare') === (effective || currentId)) next.delete('compare')
      return next
    }, { replace: true })
    loadMeta({ mode: 'background' })
  }, [loadMeta, setSearchParams])

  const handleToggleCompare = useCallback((targetId) => {
    setCompareVersionId((prev) => {
      const nextId = prev === targetId ? '' : (targetId || '')
      setSearchParams((sp) => {
        const next = new URLSearchParams(sp)
        if (nextId) next.set('compare', nextId)
        else next.delete('compare')
        return next
      }, { replace: true })
      return nextId
    })
  }, [setSearchParams])

  useEffect(() => {
    const isStrict = Boolean(meta?.model?.strictMode)
    if (state !== 'ready' || isStrict || !compareVersionId || !meta?.model) {
      if (compareObjectUrlRef.current) {
        URL.revokeObjectURL(compareObjectUrlRef.current)
        compareObjectUrlRef.current = null
      }
      clearCompare()
      return undefined
    }
    const versionsList = Array.isArray(meta.model.versions) ? meta.model.versions : []
    const target = versionsList.find((v) => v.id === compareVersionId)
    if (!target) {
      clearCompare()
      return undefined
    }
    const controller = new AbortController()
    let cancelled = false
    const run = async () => {
      try {
        const fresh = await requestPublicMeta(compareVersionId)
        if (cancelled) return
        const cmpToken = fresh?.viewerToken || viewerTokenRef.current
        const headers = publicHeaders()
        if (cmpToken) headers['x-jewelcast-view'] = cmpToken
        const resp = await fetch(
          `/api/public/${encodeURIComponent(token)}/model?version=${encodeURIComponent(compareVersionId)}`,
          { credentials: 'include', headers, signal: controller.signal },
        )
        if (!resp.ok || cancelled) return
        const encoding = resp.headers.get('x-jewelcast-encoding') || ''
        const raw = await resp.arrayBuffer()
        if (cancelled) return
        const decoded = decodePreviewBuffer(raw, cmpToken, encoding, `visitor:${getVisitorId().slice(0, 16)}`)
        const blobUrl = URL.createObjectURL(new Blob([decoded], { type: 'model/stl' }))
        const oldUrl = compareObjectUrlRef.current
        compareObjectUrlRef.current = blobUrl
        setCompareModelUrl(blobUrl)
        setCompareInfo(target)
        if (oldUrl && oldUrl !== blobUrl) URL.revokeObjectURL(oldUrl)
      } catch {
        // ignore abort/network
      }
    }
    run()
    return () => {
      cancelled = true
      controller.abort()
    }
  }, [state, meta?.model?.strictMode, compareVersionId, meta?.model?.id, token, requestPublicMeta, publicHeaders, setCompareModelUrl, setCompareInfo, clearCompare])

  useEffect(() => () => {
    if (compareObjectUrlRef.current) {
      URL.revokeObjectURL(compareObjectUrlRef.current)
      compareObjectUrlRef.current = null
    }
    clearCompare()
  }, [clearCompare])

  useEffect(() => {
    // Владельческий предпросмотр тоже получает живые обновления (read-only),
    // а админ-предпросмотр и портфолио — нет. Строгому 2D-режиму SSE нужен,
    // чтобы автоматически переключиться на 3D, когда дизайнер снимет strictMode.
    const hasGeometry = Boolean(model?.fileUrl)
    const strictMode = Boolean(model?.strictMode)
    if (state !== 'ready' || (!hasGeometry && !strictMode) || adminPreview || portfolioView) return undefined
    const controller = new AbortController()
    const { signal } = controller
    let refreshTimer = null
    let refreshRetryTimer = null
    let streamCleanup = null
    let attempt = 0
    let refreshAttempt = 0
    let refreshStopped = false
    let stoppedByRateLimit = false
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

    const waitUntilVisible = () => new Promise((resolve) => {
      if (signal.aborted || typeof document === 'undefined' || document.visibilityState !== 'hidden') {
        resolve()
        return
      }
      const done = () => {
        if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', done)
        signal.removeEventListener('abort', done)
        resolve()
      }
      document.addEventListener('visibilitychange', done)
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
        if (result?.ok) {
          refreshAttempt = 0
          stoppedByRateLimit = false
          setSyncStoppedByRate(false)
        }
        return
      }
      const status = Number(result?.status || 0)
      if (status === 429) {
        refreshStopped = true
        stoppedByRateLimit = true
        setSyncStoppedByRate(true)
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
        stoppedByRateLimit = false
        setSyncStoppedByRate(false)
        setSyncError('')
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
      if (signal.aborted || disposed || stoppedByRateLimit) return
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
        // Не переподключаемся, пока вкладка скрыта: ждём возвращения на страницу.
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
          await waitUntilVisible()
          if (signal.aborted || disposed) break
          continue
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
        let streamError = null
        const onError = (err) => {
          if (!streamError) streamError = err || new Error('SSE error')
        }
        try {
          const result = await streamSSE(`/api/public/${encodeURIComponent(token)}/stream`, {
            headers: publicHeaders(),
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
            stoppedByRateLimit = true
            setSyncStoppedByRate(true)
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
          stoppedByRateLimit = true
          setSyncStoppedByRate(true)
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
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
          await waitUntilVisible()
          if (signal.aborted || disposed) break
        }
        attempt = Math.min(attempt + 1, 10)
        await wait(backoffDelay(attempt))
        if (signal.aborted || disposed) break
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
          await waitUntilVisible()
          if (signal.aborted || disposed) break
        }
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
  }, [state, model?.fileUrl, token, adminPreview, portfolioView, loadMeta, syncRetryKey, publicHeaders])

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
    // Туториал показываем только при первом заходе: отмечаем факт показа сразу,
    // чтобы перезагрузка страницы до закрытия подсказки не открывала его снова.
    try {
      localStorage.setItem(PUBLIC_TOUR_KEY, '1')
    } catch {
      // ignore
    }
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
    if (canDownload) return undefined
    const onKeyDown = (event) => {
      if ((event.ctrlKey || event.metaKey) && String(event.key || '').toLowerCase() === 's') {
        event.preventDefault()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [canDownload])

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

  // Аналитика замеров: отправляем только при добавлении нового замера,
  // не при очистке и не начальном монтировании; сервер дедуплицирует 2 c.
  useEffect(() => {
    const count = measurements.length
    const previous = prevMeasurementsLenRef.current
    prevMeasurementsLenRef.current = count
    if (count <= previous) return
    if (readOnlyView || state !== 'ready') return
    postPublicEvent({ type: 'measure' }).catch(() => {})
  }, [measurements.length, readOnlyView, state, postPublicEvent])

  // Непрочитанные ответы дизайнера сбрасываются, когда пользователь открывает вкладку правок.
  useEffect(() => {
    const wasVisible = prevCommentsTabVisibleRef.current
    prevCommentsTabVisibleRef.current = commentsTabVisible
    if (commentsTabVisible && !wasVisible) setUnreadCommentIds([])
  }, [commentsTabVisible])

  useEffect(() => {
    if (typeof window === 'undefined') return undefined
    const update = () => setIsOnline(typeof navigator === 'undefined' || navigator.onLine !== false)
    window.addEventListener('online', update)
    window.addEventListener('offline', update)
    update()
    return () => {
      window.removeEventListener('online', update)
      window.removeEventListener('offline', update)
    }
  }, [])

  // При возвращении сети повторяем то, что не удалось: загрузку, файл модели или синхронизацию.
  useEffect(() => {
    if (typeof window === 'undefined') return undefined
    const onOnline = () => {
      if (stateRef.current === 'error') {
        retryLoad()
        return
      }
      if (stateRef.current !== 'ready') return
      if (fileError) retryModelLoad()
      if (syncError && !syncStoppedByRate) setSyncRetryKey((value) => value + 1)
    }
    window.addEventListener('online', onOnline)
    return () => window.removeEventListener('online', onOnline)
  }, [fileError, syncError, syncStoppedByRate, retryLoad, retryModelLoad])

  // Возврат на вкладку: обновляем метаданные и переподключаем SSE с нулевым backoff.
  useEffect(() => {
    if (typeof document === 'undefined') return undefined
    const onVisibility = () => {
      if (document.visibilityState !== 'visible') return
      if (stateRef.current !== 'ready') return
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        setSyncError('Нет сети — обновление приостановлено')
        return
      }
      if (syncStoppedByRate) return
      loadMeta({ mode: 'background' })
      if (!adminPreview && !portfolioView) setSyncRetryKey((value) => value + 1)
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => document.removeEventListener('visibilitychange', onVisibility)
  }, [loadMeta, syncStoppedByRate, adminPreview, portfolioView])

  // Горячие клавиши публичного просмотрщика. Capture-фаза нужна, чтобы Escape
  // при активном замере не дошёл до глобального обработчика App и не сбросил всё.
  useEffect(() => {
    if (state !== 'ready') return undefined
    const onKeyDown = (event) => {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return
      const target = event.target
      if (target && typeof target.closest === 'function' && target.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""]')) return
      if (target?.isContentEditable) return
      if (document.querySelector('[role="dialog"]')) return
      if (moreOpen) return
      const store = useStore.getState()
      if (event.key === 'Escape') {
        if (store.measureStart) {
          event.preventDefault()
          event.stopPropagation()
          store.setMeasureStart(null)
        }
        return
      }
      if (event.repeat) return
      const code = String(event.code || '')
      const letter = /^Key[A-Z]$/.test(code) ? code.slice(3).toLowerCase() : String(event.key || '').toLowerCase()
      const digit = /^Digit[1-3]$/.test(code)
        ? code.slice(5)
        : /^Numpad[1-3]$/.test(code)
          ? code.slice(6)
          : event.key
      if (letter === 'r') {
        event.preventDefault()
        store.resetCamera()
        return
      }
      if (letter === 'm') {
        event.preventDefault()
        store.setActiveTool(store.activeTool === 'measure' ? 'select' : 'measure')
        return
      }
      if (letter === 'c') {
        if (!canComment) return
        event.preventDefault()
        store.setActiveTool(store.activeTool === 'comment' ? 'select' : 'comment')
        return
      }
      if (letter === 's') {
        event.preventDefault()
        const next = !store.clippingEnabled
        store.setClippingEnabled(next)
        if (next) store.setClippingHeight(0)
        return
      }
      if (letter === 'v') {
        event.preventDefault()
        const order = ['solid', 'wireframe', 'xray']
        const index = order.indexOf(store.viewMode)
        store.setViewMode(order[(index + 1) % order.length])
        return
      }
      if (digit === '1') {
        event.preventDefault()
        store.setViewMode('solid')
        return
      }
      if (digit === '2') {
        event.preventDefault()
        store.setViewMode('wireframe')
        return
      }
      if (digit === '3') {
        event.preventDefault()
        store.setViewMode('xray')
        return
      }
      if (letter === 'f') {
        event.preventDefault()
        toggleFocus()
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [state, canComment, moreOpen, toggleFocus])

  useEffect(() => {
    if (!moreOpen) return undefined
    const frame = requestAnimationFrame(() => {
      const first = moreMenuRef.current?.querySelector('[role="menuitem"]:not([disabled])')
      first?.focus?.({ preventScroll: true })
    })
    return () => cancelAnimationFrame(frame)
  }, [moreOpen])

  useEffect(() => {
    if (!moreOpen) return undefined
    const onKeyDown = (event) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      setMoreOpen(false)
      moreButtonRef.current?.focus?.()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [moreOpen])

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
  const totalUnresolvedCount = comments.filter((comment) => !comment.resolved && !comment.hidden).length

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

  const closeMoreMenu = useCallback((restoreFocus = false) => {
    setMoreOpen(false)
    if (restoreFocus) {
      window.requestAnimationFrame(() => moreButtonRef.current?.focus?.())
    }
  }, [])

  const handleMoreMenuKeyDown = (event) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      setMoreOpen(false)
      moreButtonRef.current?.focus?.()
      return
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    const items = Array.from(moreMenuRef.current?.querySelectorAll('[role="menuitem"]:not([disabled])') || [])
    if (!items.length) return
    const current = items.indexOf(document.activeElement)
    let next = current
    if (event.key === 'ArrowDown') next = current < 0 ? 0 : (current + 1) % items.length
    else if (event.key === 'ArrowUp') next = current < 0 ? items.length - 1 : (current - 1 + items.length) % items.length
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = items.length - 1
    items[next]?.focus?.()
  }

  const handleAnnotationClick = useCallback((point) => {
    if (readOnlyView) return
    setCommentPoint(point)
    setCommentOpen(true)
  }, [readOnlyView])

  const handleSelectComment = useCallback((comment) => {
    if (!comment) return
    setSelectedComment(comment)
    if (comment.id) setUnreadCommentIds((current) => current.filter((id) => id !== comment.id))
    setTab('comments')
    setPanelOpen(true)
    // Комментарий может относиться к другой детали — переключаем деталь,
    // выбранный комментарий сохраняется, а эффект загрузки подгрузит её STL.
    const partId = comment.partId || 'assembly'
    const currentParts = metaRef.current?.model?.parts || []
    if (partId === 'assembly' || currentParts.some((part) => part.id === partId)) {
      setSelectedPart((current) => (current === partId ? current : partId))
    }
  }, [])

  const handleSelectAnnotation = handleSelectComment

  const handleUserInteract = useCallback(() => {
    if (showGestureHint) hideHint()
  }, [showGestureHint, hideHint])

  const startComment = () => {
    if (readOnlyView) return
    setPanelOpen(false)
    setTab('comments')
    setActiveTool('comment')
  }

  const saveComment = async ({ text, sketch, point }) => {
    if (readOnlyView) return false
    setSavingComment(true)
    setError('')
    try {
      const result = await api.request(`/api/public/${encodeURIComponent(token)}/comments`, {
        method: 'POST',
        headers: publicHeaders(),
        body: { text, sketch, point, partId: selectedPart, visitorId: getVisitorId() },
      })
      localCommentsVersionRef.current += 1
      const base = commentsRef.current
      const nextComments = base.some((comment) => comment.id === result.comment.id)
        ? base.map((comment) => (comment.id === result.comment.id ? result.comment : comment))
        : [...base, result.comment]
      syncCommentsFromServer(nextComments, { markUnread: false })
      setComments(nextComments)
      setSelectedComment(result.comment)
      setCommentOpen(false)
      setCommentPoint(null)
      setActiveTool('select')
      setTab('comments')
      setPanelOpen(true)
      setError('')
      setToast('Правка отправлена дизайнеру')
      return true
    } catch (err) {
      setError(err.message || 'Не удалось отправить правку')
      return false
    } finally {
      setSavingComment(false)
    }
  }

  const deleteComment = async () => {
    if (!commentToDelete || readOnlyView) return
    const target = commentToDelete
    setDeletingComment(true)
    setError('')
    try {
      await api.request(`/api/public/${encodeURIComponent(token)}/comments/${encodeURIComponent(target.id)}`, {
        method: 'DELETE',
        headers: publicHeaders(),
        body: { visitorId: getVisitorId() },
      })
      localCommentsVersionRef.current += 1
      const nextComments = commentsRef.current.filter((comment) => comment.id !== target.id)
      syncCommentsFromServer(nextComments, { markUnread: false })
      setComments(nextComments)
      setUnreadCommentIds((current) => current.filter((id) => id !== target.id))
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
      const response = await fetch(`/api/public/${encodeURIComponent(token)}/model?${params.toString()}`, {
        credentials: 'include',
        headers: publicHeaders(),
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
    postPublicEvent({ type: 'download-card', shrinkPct: 0 }).catch(() => {})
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
      await postPublicEvent({ type: 'no-edits' })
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
    if (readOnlyView) return
    setDeleting(true)
    setError('')
    try {
      await api.request(`/api/public/${encodeURIComponent(token)}/delete`, {
        method: 'POST',
        headers: publicHeaders(),
        body: { visitorId: getVisitorId() },
      })
      forgetPassword()
      setError('')
      setState('deleted')
      setDeleteOpen(false)
    } catch (err) {
      setError(err.message || 'Не удалось удалить модель')
      setDeleting(false)
    }
  }

  const retrySync = () => {
    setSyncError('')
    setSyncStoppedByRate(false)
    setSyncRetryKey((value) => value + 1)
    loadMeta({ mode: 'background' })
  }

  // Свайп вниз по ручке/шапке мобильной шторки закрывает её (если контент
  // прокручен к началу). Живой transform пишем напрямую в DOM без ререндеров.
  const clearSheetDragStyles = useCallback(() => {
    if (sheetResetTimerRef.current) {
      window.clearTimeout(sheetResetTimerRef.current)
      sheetResetTimerRef.current = null
    }
    const sheet = sheetRef.current
    if (sheet) {
      sheet.style.transform = ''
      sheet.style.transition = ''
    }
  }, [])

  useEffect(() => {
    sheetDragRef.current = null
    clearSheetDragStyles()
    return clearSheetDragStyles
  }, [panelOpen, clearSheetDragStyles])

  const startSheetDrag = (event) => {
    if (event.isPrimary === false) return
    if (event.pointerType === 'mouse' && event.button !== 0) return
    if (event.target && typeof event.target.closest === 'function' && event.target.closest('button, a, input, textarea, select, [role="button"]')) return
    const scroller = sheetScrollRef.current
    if (scroller && scroller.scrollTop > 0) return
    if (sheetResetTimerRef.current) {
      window.clearTimeout(sheetResetTimerRef.current)
      sheetResetTimerRef.current = null
    }
    const sheet = sheetRef.current
    if (sheet) {
      sheet.style.transition = 'none'
      sheet.style.transform = ''
    }
    const reduced = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    sheetDragRef.current = {
      pointerId: event.pointerId,
      startY: event.clientY,
      startTime: performance.now(),
      lastY: event.clientY,
      active: true,
      reduced: Boolean(reduced),
    }
    try {
      event.currentTarget.setPointerCapture?.(event.pointerId)
    } catch {
      // ignore
    }
  }

  const moveSheetDrag = (event) => {
    const drag = sheetDragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    drag.lastY = event.clientY
    const deltaY = event.clientY - drag.startY
    if (drag.reduced) return
    const sheet = sheetRef.current
    if (!sheet) return
    if (deltaY > 0) {
      if (event.cancelable) event.preventDefault()
      const maxShift = typeof window !== 'undefined' ? (window.innerHeight || 800) : 800
      sheet.style.transform = `translateY(${Math.min(deltaY, maxShift)}px)`
    } else {
      sheet.style.transform = ''
    }
  }

  const endSheetDrag = (event, cancelled = false) => {
    const drag = sheetDragRef.current
    if (!drag || (event && drag.pointerId !== event.pointerId)) return
    sheetDragRef.current = null
    try {
      event?.currentTarget?.releasePointerCapture?.(drag.pointerId)
    } catch {
      // ignore
    }
    const endY = event?.clientY ?? drag.lastY
    const peakY = Math.max(endY, drag.lastY)
    const deltaY = Math.max(0, peakY - drag.startY)
    const elapsed = Math.max(1, performance.now() - drag.startTime)
    const velocity = deltaY / elapsed
    const shouldClose = !cancelled && (deltaY > 90 || (deltaY > 24 && velocity > 0.5))
    if (shouldClose) {
      clearSheetDragStyles()
      setPanelOpen(false)
      return
    }
    const sheet = sheetRef.current
    if (!sheet) return
    const reduced = drag.reduced
    if (reduced) {
      sheet.style.transform = ''
      sheet.style.transition = ''
      return
    }
    sheet.style.transition = 'transform 160ms ease-out'
    sheet.style.transform = ''
    sheetResetTimerRef.current = window.setTimeout(() => {
      sheetResetTimerRef.current = null
      if (sheetRef.current) {
        sheetRef.current.style.transition = ''
        sheetRef.current.style.transform = ''
      }
    }, 180)
  }

  const handleExportError = useCallback((message) => {
    setIsExporting(false)
    setError(message || 'Не удалось сформировать техкарту')
  }, [setIsExporting])

  if (state === 'loading') {
    return (
      <main id="main-content" className="brand-bg viewport-shell flex flex-col items-center justify-center gap-4 bg-bg text-muted">
        <Logo />
        <Spinner className="w-6 h-6" />
        <div className="text-xs">{isOnline ? 'Открываем модель…' : 'Нет сети — подключаемся…'}</div>
      </main>
    )
  }

  if (state === 'deleted') {
    return (
      <main id="main-content" className="brand-bg viewport-min bg-bg text-text flex flex-col">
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
      </main>
    )
  }

  if (state === 'finished') {
    return (
      <main id="main-content" className="brand-bg viewport-min bg-bg text-text flex flex-col">
        <PublicHeader minimal />
        <div className="flex-1 flex items-center justify-center px-6">
          <div className="max-w-md text-center">
            <div className="w-14 h-14 rounded-full bg-emerald-500/15 border border-emerald-400/30 text-emerald-300 flex items-center justify-center mx-auto">
              <CheckIcon className="w-6 h-6" />
            </div>
            <h1 className="text-xl font-bold text-white mt-5">Ссылка закрыта</h1>
            <p className="text-sm text-muted mt-3 leading-relaxed" role="status">
              Ссылка закрыта клиентом — попросите дизайнера создать новую. Эта ссылка больше не открывается.
            </p>
            <p className="text-xs text-amber-200/80 mt-2 leading-relaxed">
              Дизайнер увидит отметку «Всё готово» в кабинете и аналитике. Если понадобятся изменения,
              он создаст новую ссылку — эта уже не восстановится.
            </p>
            <div className="mt-6 flex flex-wrap justify-center gap-2.5">
              <Link to="/" className="inline-flex min-h-11 h-11 px-4 items-center justify-center rounded-lg bg-silver text-bg text-sm font-semibold hover:opacity-90 transition">
                На главную JewelCast
              </Link>
              <button
                type="button"
                onClick={retryLoad}
                className="min-h-11 h-11 px-4 rounded-lg border border-border text-silver text-sm hover:border-silver/50 transition"
              >
                Проверить снова
              </button>
            </div>
          </div>
        </div>
      </main>
    )
  }

  if (state === 'expired') {
    return (
      <main id="main-content" className="brand-bg viewport-min bg-bg text-text flex flex-col">
        <PublicHeader minimal />
        <div className="flex-1 flex items-center justify-center px-6">
          <div className="max-w-md text-center">
            <div className="w-14 h-14 rounded-full bg-amber-400/10 border border-amber-400/30 text-amber-200 flex items-center justify-center mx-auto">
              <ClockIcon className="w-6 h-6" />
            </div>
            <h1 className="text-xl font-bold text-white mt-5">Срок действия ссылки истёк</h1>
            <p className="text-sm text-muted mt-3 leading-relaxed" role="status">
              Срок действия ссылки истёк. Попросите дизайнера создать новую ссылку, чтобы снова открыть модель.
            </p>
            <div className="mt-6 flex flex-wrap justify-center gap-2.5">
              <Link to="/" className="inline-flex min-h-11 h-11 px-4 items-center justify-center rounded-lg bg-silver text-bg text-sm font-semibold hover:opacity-90 transition">
                На главную JewelCast
              </Link>
              <button
                type="button"
                onClick={retryLoad}
                className="min-h-11 h-11 px-4 rounded-lg border border-border text-silver text-sm hover:border-silver/50 transition"
              >
                Проверить снова
              </button>
            </div>
          </div>
        </div>
      </main>
    )
  }

  if (state === 'locked') {
    return (
      <main id="main-content" className="brand-bg viewport-min bg-bg text-text flex flex-col">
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
                name="link-password"
                type={showPassword ? 'text' : 'password'}
                value={passwordInput}
                onChange={(event) => { setPasswordInput(event.target.value); setPasswordError('') }}
                placeholder="Введите пароль"
                autoFocus={finePointer}
                autoComplete="off"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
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
            {!isOnline && (
              <div role="status" className="mt-2 text-xs text-amber-200 leading-relaxed">
                Нет сети — проверьте подключение и попробуйте снова.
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
      </main>
    )
  }

  if (state === 'rate_limited') {
    return (
      <main id="main-content" className="brand-bg viewport-min bg-bg text-text flex flex-col">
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
      </main>
    )
  }

  if (state === 'missing') {
    return (
      <main id="main-content" className="brand-bg viewport-min bg-bg text-text flex flex-col">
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
      </main>
    )
  }

  if (state === 'error') {
    return (
      <main id="main-content" className="brand-bg viewport-min bg-bg text-text flex flex-col">
        <PublicHeader minimal />
        <div className="flex-1 flex items-center justify-center px-6">
          <div className="max-w-md text-center">
            <div className="w-14 h-14 rounded-full bg-panelLight border border-border text-muted flex items-center justify-center mx-auto">
              <LinkIcon className="w-6 h-6" />
            </div>
            <h1 className="text-xl font-bold text-white mt-5">
              {isOnline ? 'Не удалось загрузить модель' : 'Нет сети'}
            </h1>
            <p className="text-sm text-muted mt-3 leading-relaxed" role="alert">
              {!isOnline
                ? 'Нет сети — проверьте подключение к интернету и попробуйте ещё раз.'
                : error || 'Проверьте подключение к интернету и попробуйте ещё раз.'}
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
      </main>
    )
  }

  if (state === 'ready' && model?.strictMode) {
    return (
      <StrictPublicView
        token={token}
        framesToken={meta?.framesToken || ''}
        model={model}
        ownerPreview={ownerPreview}
        adminPreview={adminPreview}
        demoLink={demoLink}
        requested={Boolean(model.strictRequested)}
        onRequest3d={requestStrict3d}
        onFinish={async () => { await confirmFinish() }}
        finishing={finishing}
        onDeleteForMe={async () => { await deleteForMe() }}
        deleting={deleting}
        error={error}
        onRetry={retryLoad}
        versions={Array.isArray(meta?.model?.versions) ? meta.model.versions : []}
        selectedVersionId={viewVersionId || meta?.model?.selectedVersionId || meta?.model?.currentVersionId || ''}
        currentVersionId={meta?.model?.currentVersionId || ''}
        selectedVersionNote={meta?.model?.versionNote || ''}
        onSelectVersion={handleSelectVersion}
      />
    )
  }

  const headerIconBtn = 'w-11 h-11 rounded-xl border border-border text-muted hover:text-silver hover:border-silver/40 transition-colors flex items-center justify-center shrink-0'
  const menuItem = 'w-full min-h-12 px-3 rounded-xl text-sm text-silver hover:bg-panelLight active:bg-panelLight transition-colors flex items-center gap-3 text-left'

  return (
    <main
      id="main-content"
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
              title={unreadCommentIds.length > 0 ? 'Есть новые ответы дизайнера' : 'Открыть панель'}
              className="h-11 px-3 rounded-xl border border-border text-xs text-silver hover:border-silver/40 transition-colors desktop:hidden inline-flex items-center gap-1.5 shrink-0"
            >
              Панель
              {unreadCommentIds.length > 0 && (
                <>
                  <span className="w-2 h-2 rounded-full bg-sky-400 shrink-0" aria-hidden="true" />
                  <span className="sr-only">есть новые ответы дизайнера</span>
                </>
              )}
              {unresolvedCount > 0 && (
                <span className="min-w-[16px] h-4 px-1 rounded-full bg-danger text-white text-[9px] font-bold flex items-center justify-center">
                  {unresolvedCount}
                </span>
              )}
            </button>

            <div className="relative desktop:hidden">
              <button
                ref={moreButtonRef}
                type="button"
                data-tour="client-more"
                id="public-more-button"
                onClick={() => {
                  if (moreOpen) closeMoreMenu(false)
                  else setMoreOpen(true)
                }}
                title="Ещё"
                aria-label="Ещё"
                aria-haspopup="menu"
                aria-controls="public-more-menu"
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
                    onClick={() => closeMoreMenu(true)}
                  />
                  <div
                    ref={moreMenuRef}
                    id="public-more-menu"
                    role="menu"
                    aria-label="Дополнительные действия"
                    onKeyDown={handleMoreMenuKeyDown}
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

      {ownerPreview && !focusMode && (
        <div
          role="status"
          className="shrink-0 border-b border-sky-400/30 bg-sky-400/10 px-3 py-1.5 text-center text-[11px] leading-snug text-sky-100"
        >
          Предпросмотр: так ссылку видит клиент · статистика не записывается
        </div>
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

      {ownerPreview && focusMode && (
        <div
          role="status"
          className="fixed z-40 left-1/2 -translate-x-1/2 pointer-events-none rounded-full border border-sky-400/35 bg-panel/95 px-3 py-1.5 text-[10px] text-sky-100 shadow-xl whitespace-nowrap"
          style={{ top: 'max(12px, env(safe-area-inset-top))' }}
        >
          Предпросмотр · статистика не записывается
        </div>
      )}

      <div className="flex-1 flex min-h-0 relative">
        <div className="flex-1 flex flex-col min-w-0 relative">
          {Array.isArray(model?.versions) && model.versions.length > 1 && (
            <div className="absolute top-3 left-3 z-20 flex items-center gap-2 flex-wrap max-w-[calc(100%-24px)] px-2.5 py-1.5 rounded-xl bg-panel/90 border border-border backdrop-blur-md shadow-lg">
              <select
                value={viewVersionId || model.selectedVersionId || model.currentVersionId || model.versions[0]?.id || ''}
                onChange={(e) => handleSelectVersion(e.target.value)}
                aria-label="Выбор версии модели"
                className="h-9 rounded-lg bg-panelLight border border-border px-2 text-base sm:text-xs text-white focus:outline-none focus:border-silver/60"
              >
                {model.versions.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.label || v.id}{v.isCurrent ? ' (текущая)' : ''}
                  </option>
                ))}
              </select>
              {(() => {
                const activeId = viewVersionId || model.selectedVersionId || model.currentVersionId || model.versions[0]?.id
                const other = model.versions.find((v) => v.id !== activeId)
                if (!other) return null
                const isComparing = Boolean(compareVersionId)
                return (
                  <button
                    type="button"
                    onClick={() => handleToggleCompare(isComparing ? compareVersionId : other.id)}
                    aria-pressed={isComparing}
                    className={`h-9 px-2.5 rounded-lg border text-xs font-medium transition ${
                      isComparing
                        ? 'bg-sky-500/20 border-sky-400/60 text-sky-200'
                        : 'border-border text-silver hover:text-white hover:border-silver/50'
                    }`}
                  >
                    {isComparing ? 'Скрыть Было/Стало' : `Было / Стало (${other.label || 'прошлая'})`}
                  </button>
                )
              })()}
            </div>
          )}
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
              <div
                role="status"
                aria-live="polite"
                className="brand-glass flex flex-col gap-2 rounded-2xl border border-border bg-panel/95 px-4 py-3 text-xs text-silver shadow-xl min-w-[220px] max-w-[min(92vw,340px)]"
              >
                <div className="flex items-center gap-2.5">
                  <Spinner className="w-4 h-4 shrink-0" />
                  <span className="flex-1">
                    {hasLoadTotal ? `Загружаем модель… ${loadPercent}%` : 'Загружаем модель…'}
                  </span>
                  {hasLoadTotal && (
                    <span className="text-[10px] text-muted tabular-nums whitespace-nowrap">
                      {formatBytes(loadLoaded)} / {formatBytes(loadTotal)}
                    </span>
                  )}
                </div>
                <div
                  className="h-1.5 rounded-full bg-bg overflow-hidden"
                  role="progressbar"
                  aria-label="Загрузка файла модели"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={hasLoadTotal ? loadPercent : undefined}
                >
                  <div
                    className={`h-full rounded-full bg-silver ${hasLoadTotal ? 'w-full origin-left transition-transform duration-150' : 'w-1/3 animate-pulse-soft'}`}
                    style={hasLoadTotal ? { transform: `scaleX(${Math.min(1, Math.max(0, loadPercent / 100))})` } : undefined}
                  />
                </div>
                {!isOnline && (
                  <div className="text-[10px] text-amber-200">Нет сети — загрузка приостановится до подключения</div>
                )}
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
                  <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${isOnline ? 'bg-emerald-400' : 'bg-amber-400'}`} />
                  <span className="text-silver/90 font-medium truncate">
                    {ownerPreview
                      ? 'Предпросмотр ссылки'
                      : adminPreview
                        ? 'Предпросмотр администратора'
                        : (visitorLabel || 'Гость')}
                  </span>
                  <span className="text-muted/60 max-[339px]:hidden">·</span>
                  <span className="truncate max-[339px]:hidden">
                    {!isOnline
                      ? 'нет сети'
                      : readOnlyView
                        ? 'только просмотр'
                        : <>правки <span className="hidden xs:inline">точками </span>на модели</>}
                  </span>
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
          <PanelTabs
            tab={tab}
            setTab={setTab}
            commentsCount={unresolvedCount}
            unreadCount={unreadCommentIds.length}
            hideComments={portfolioView}
          />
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
                parts={parts}
                unreadIds={unreadCommentIds}
                activePartId={selectedPart}
                activePartName={activePartName}
                hasParts={parts.length > 0}
                visitorLabel={visitorLabel}
                selectedId={selectedComment?.id}
                onSelect={handleSelectComment}
                onDelete={readOnlyView ? undefined : setCommentToDelete}
                onStartComment={readOnlyView ? undefined : startComment}
                onNoEdits={canFinish ? askFinish : undefined}
                noEditsBusy={finishing}
              />
            )}
          </div>
          <div className="px-4 py-3 border-t border-border text-[10px] text-muted flex items-center justify-between">
            <span>
              {ownerPreview
                ? 'Предпросмотр'
                : adminPreview
                  ? 'Предпросмотр админа'
                  : portfolioView
                    ? 'Портфолио'
                    : 'Без регистрации'}
            </span>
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
            <div
              className="shrink-0 touch-none select-none cursor-grab active:cursor-grabbing"
              onPointerDown={startSheetDrag}
              onPointerMove={moveSheetDrag}
              onPointerUp={(event) => endSheetDrag(event, false)}
              onPointerCancel={(event) => endSheetDrag(event, true)}
            >
              <div className="pt-2.5 pb-1 flex justify-center" aria-hidden="true">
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
            </div>
            <PanelTabs
              tab={tab}
              setTab={setTab}
              commentsCount={unresolvedCount}
              unreadCount={unreadCommentIds.length}
              hideComments={portfolioView}
            />
            <div
              ref={sheetScrollRef}
              className="flex-1 min-h-0 overflow-y-auto overscroll-contain"
              role="tabpanel"
            >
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
                  parts={parts}
                  unreadIds={unreadCommentIds}
                  activePartId={selectedPart}
                  activePartName={activePartName}
                  hasParts={parts.length > 0}
                  visitorLabel={visitorLabel}
                  selectedId={selectedComment?.id}
                  onSelect={handleSelectComment}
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
          {totalUnresolvedCount > 0 && (
            <div className="rounded-xl border border-amber-400/35 bg-amber-400/10 px-3.5 py-3 text-xs text-amber-100 leading-relaxed">
              <b>В работе ещё {totalUnresolvedCount} {plural(totalUnresolvedCount, ['правка', 'правки', 'правок'])}.</b>{' '}
              Они останутся в кабинете дизайнера, но ссылка закроется и клиент не сможет их дополнить.
            </div>
          )}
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

      <div
        className="fixed inset-x-0 z-[220] flex flex-col items-center gap-2 px-4 pointer-events-none"
        style={{ bottom: 'calc(96px + env(safe-area-inset-bottom, 0px))' }}
      >
        <div
          role="status"
          aria-live="polite"
          aria-atomic="true"
          className="flex flex-col items-center gap-2 pointer-events-none"
        >
          {toast && (
            <div className="brand-glass pointer-events-auto max-w-[min(92vw,440px)] text-xs text-silver bg-panel border border-border rounded-lg px-3.5 py-2 shadow-xl animate-fade-in inline-flex items-center gap-2">
              <CheckIcon className="w-3.5 h-3.5 text-emerald-300 shrink-0" />
              {toast}
            </div>
          )}
        </div>
        <div role="alert" className="flex flex-col items-center gap-2 pointer-events-none">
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
      </div>

      <Tutorial open={tourOpen} steps={tourSteps} onClose={closeTour} />
    </main>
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

function PanelTabs({ tab, setTab, commentsCount = 0, unreadCount = 0, hideComments = false }) {
  const tabs = hideComments ? TABS.filter((item) => item.id !== 'comments') : TABS
  return (
    <div role="tablist" aria-label="Разделы панели модели" className={`grid ${tabs.length > 1 ? 'grid-cols-2' : 'grid-cols-1'} border-b border-border shrink-0`}>
      {tabs.map((item) => {
        const active = tab === item.id
        const hasUnread = item.id === 'comments' && unreadCount > 0
        return (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => setTab(item.id)}
            title={hasUnread ? 'Есть новые ответы дизайнера' : undefined}
            className={`h-12 flex items-center justify-center gap-1.5 text-[11px] font-medium border-b-2 transition-colors ${
              active ? 'brand-tab-active border-silver text-white bg-panelLight/40' : 'border-transparent text-muted hover:text-silver'
            }`}
          >
            <item.icon className="w-3.5 h-3.5" />
            {item.label}
            {hasUnread && (
              <>
                <span className="w-2 h-2 rounded-full bg-sky-400 shrink-0" aria-hidden="true" />
                <span className="sr-only">есть новые ответы дизайнера</span>
              </>
            )}
            {item.id === 'comments' && commentsCount > 0 && (
              <span className="text-[10px] px-1.5 rounded bg-[#ff453a]/15 text-[#ff453a]">{commentsCount}</span>
            )}
          </button>
        )
      })}
    </div>
  )
}
