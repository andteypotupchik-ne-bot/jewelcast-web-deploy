import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader'
import { useAuth } from '../AuthContext'
import { useStore } from '../store'
import { api, formatDate } from '../api'
import useMediaQuery from '../useMediaQuery'
import Viewport from '../components/Viewport'
import Logo from '../components/ui/Logo'
import Modal from '../components/ui/Modal'
import ShareModal from '../components/ShareModal'
import StonesModal from '../components/StonesModal'
import RenameModelModal from '../components/RenameModelModal'
import { pushNotification } from '../notifications'
import DownloadModal from '../components/viewer/DownloadModal'
import CommentModal from '../components/viewer/CommentModal'
import CommentsPanel from '../components/viewer/CommentsPanel'
import AnalyticsPanel from '../components/viewer/AnalyticsPanel'
import ModelInfoPanel from '../components/viewer/ModelInfoPanel'
import ViewerDock from '../components/viewer/ViewerDock'
import PartSwitcher from '../components/viewer/PartSwitcher'
import { VersionsPanel, VersionUploadModal } from '../components/viewer/VersionsPanel'
import HistoryPanel from '../components/viewer/HistoryPanel'
import { Badge, Spinner } from '../components/ui/Bits'
import { downloadSTL, shrinkFactor } from '../utils'
import {
  ArrowLeftIcon, LinkIcon, DownloadIcon, TrashIcon, MessageIcon, EyeIcon, ChartIcon,
  CloseIcon, RulerIcon, HomeIcon, CheckIcon, MoreIcon, DiamondIcon, CopyIcon, CubeIcon, ChevronDownIcon,
  ClockIcon, JournalIcon,
} from '../components/ui/icons'

const TABS = [
  { id: 'info', label: 'Модель', icon: HomeIcon },
  { id: 'comments', label: 'Правки', icon: MessageIcon },
  { id: 'analytics', label: 'Аналитика', icon: ChartIcon },
  { id: 'versions', label: 'Версии', icon: ClockIcon },
  { id: 'history', label: 'Журнал', icon: JournalIcon },
]

function isShareAlive(model) {
  if (!model?.shareToken) return false
  if (model.shareRevokedAt || model.shareFinishedAt) return false
  if (model.shareExpiresAt) {
    const expiresAt = new Date(model.shareExpiresAt).getTime()
    if (Number.isFinite(expiresAt) && expiresAt < Date.now()) return false
  }
  if (typeof model.shareAlive === 'boolean') return model.shareAlive
  return true
}

function buildPreviewLink(token) {
  if (!token || typeof window === 'undefined') return ''
  return `${window.location.origin}/#/v/${encodeURIComponent(token)}?preview=1`
}

function modelTagsOf(model) {
  if (!Array.isArray(model?.tags)) return []
  return model.tags.map((tag) => (typeof tag === 'string' ? tag.trim() : '')).filter(Boolean)
}

function normalizeTag(raw) {
  return String(raw ?? '').trim().replace(/^#+/, '').replace(/\s+/g, ' ').slice(0, 24)
}

function lastClientActivity(model) {
  const raw = model?.lastClientAt || (typeof model?.linkOpened === 'string' ? model.linkOpened : '')
  if (!raw) return null
  const time = new Date(raw).getTime()
  return Number.isFinite(time) ? raw : null
}

function describeRequestError(error, fallback) {
  const message = typeof error?.message === 'string' ? error.message.trim() : ''
  const status = Number(error?.status)
  const hasServerMessage = message && message !== 'Что-то пошло не так' && message !== 'Ошибка запроса'
  if (status === 401) return 'Сессия истекла — войдите заново'
  if (status === 403) return hasServerMessage ? message : 'Недостаточно прав для этого действия'
  if (status === 404) return hasServerMessage ? message : 'Модель не найдена'
  if (status === 409) return hasServerMessage ? message : 'Действие сейчас недоступно — попробуйте позже'
  if (status === 410) return hasServerMessage ? message : 'Модель больше недоступна'
  if (status === 413) return hasServerMessage ? message : 'Недостаточно места в хранилище'
  if (status === 429) return hasServerMessage ? message : 'Слишком много запросов. Попробуйте позже.'
  if (status >= 500) return hasServerMessage ? message : 'Сервер временно недоступен. Попробуйте позже.'
  if (!status && (error instanceof TypeError || /failed to fetch|networkerror|network request failed|load failed/i.test(message))) {
    return 'Нет связи с сервером. Проверьте подключение и попробуйте ещё раз.'
  }
  return hasServerMessage ? message : fallback
}

function PencilIcon({ className = 'w-4 h-4' }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <path d="M4 20h4l10.5-10.5a2.1 2.1 0 0 0-3-3L5 17v3Z" />
      <path d="m13.5 6.5 3 3" />
    </svg>
  )
}

export default function ModelWorkspace() {
  const { id } = useParams()
  const { user } = useAuth()
  const navigate = useNavigate()
  const demoReadOnly = Boolean(user?.isDemo)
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
  const setCompareModelUrl = useStore((s) => s.setCompareModelUrl)
  const setCompareInfo = useStore((s) => s.setCompareInfo)
  const clearCompare = useStore((s) => s.clearCompare)
  const activeMaterialId = useStore((s) => s.activeMaterialId)
  const materials = useStore((s) => s.materials)
  const activeMaterial = materials.find((m) => m.id === activeMaterialId)
  const modelUrl = useStore((s) => s.modelUrl)
  const isTouchUi = useMediaQuery('(max-width: 1023px), (pointer: coarse)')
  const streamConnectedRef = useRef(false)
  const loadSeqRef = useRef(0)
  const analyticsSeqRef = useRef(0)
  const dataRef = useRef(null)
  const moreButtonRef = useRef(null)
  const moreMenuRef = useRef(null)
  const panelButtonRef = useRef(null)
  const sheetRef = useRef(null)
  const sheetCloseRef = useRef(null)

  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(true)
  const [fatal, setFatal] = useState(null)
  const [loadError, setLoadError] = useState('')
  const [selectedPart, setSelectedPart] = useState('assembly')
  const [error, setError] = useState('')
  const [tab, setTab] = useState('info')
  const [panelOpen, setPanelOpen] = useState(false)
  const [moreOpen, setMoreOpen] = useState(false)
  const [share, setShare] = useState({ open: false, token: '' })
  const [sharing, setSharing] = useState(false)
  const [stonesOpen, setStonesOpen] = useState(false)
  const [download, setDownload] = useState({ open: false, kind: 'model' })
  const [downloading, setDownloading] = useState(false)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState('')
  const [commentPoint, setCommentPoint] = useState(null)
  const [commentOpen, setCommentOpen] = useState(false)
  const [savingComment, setSavingComment] = useState(false)
  const [selectedComment, setSelectedComment] = useState(null)
  const [commentToDelete, setCommentToDelete] = useState(null)
  const [commentDeleteError, setCommentDeleteError] = useState('')
  const [busyCommentId, setBusyCommentId] = useState('')
  const [toast, setToast] = useState('')
  const [renameOpen, setRenameOpen] = useState(false)
  const [partsOpen, setPartsOpen] = useState(false)
  const [partsDraft, setPartsDraft] = useState([])
  const [partsBusy, setPartsBusy] = useState(false)
  const [partsError, setPartsError] = useState('')
  const [tagsOpen, setTagsOpen] = useState(false)
  const [duplicating, setDuplicating] = useState(false)
  const [analyticsDays, setAnalyticsDays] = useState(7)
  const [analytics, setAnalytics] = useState(null)
  const [analyticsLoading, setAnalyticsLoading] = useState(false)
  const [analyticsError, setAnalyticsError] = useState('')
  const [viewVersionId, setViewVersionId] = useState('')
  const [compareVersionId, setCompareVersionId] = useState('')
  const [versionUploadOpen, setVersionUploadOpen] = useState(false)
  const [busyVersionId, setBusyVersionId] = useState('')
  const [versionToDelete, setVersionToDelete] = useState(null)
  const [versionDeleteBusy, setVersionDeleteBusy] = useState(false)
  const [versionDeleteError, setVersionDeleteError] = useState('')

  const model = data?.model
  dataRef.current = data
  const parts = model?.parts || []
  const archiveUrl = !demoReadOnly && model?.id
    ? `/api/models/${encodeURIComponent(model.id)}/export/archive`
    : null
  const modelVersions = Array.isArray(model?.versions) ? model.versions : []
  const currentVersionId = model?.currentVersionId || 'current'
  const viewingVersion = viewVersionId && viewVersionId !== currentVersionId
    ? modelVersions.find((version) => version.id === viewVersionId) || null
    : null
  const viewingHistorical = Boolean(viewingVersion)
  const compareVersion = compareVersionId && compareVersionId !== currentVersionId
    ? modelVersions.find((version) => version.id === compareVersionId) || null
    : null
  const viewParts = viewingHistorical ? (viewingVersion.parts || []) : parts
  const viewingStones = viewingHistorical ? viewingVersion.stones : model?.stones
  const stonesFileUrl = model?.id && viewingStones
    ? `/api/models/${model.id}/stones?v=${encodeURIComponent(viewingStones.createdAt || viewingStones.size || '')}${viewingHistorical ? `&version=${encodeURIComponent(viewVersionId)}` : ''}`
    : null
  const activePart = selectedPart === 'assembly' ? null : viewParts.find((part) => part.id === selectedPart) || null
  const activeStats = activePart?.stats || (viewingHistorical ? viewingVersion.stats : model?.stats)
  const activeMesh = activePart?.meshCheck || (viewingHistorical ? viewingVersion.meshCheck : model?.meshCheck)
  const activePartName = activePart?.name || ''
  const activeComments = useMemo(
    () => (model?.comments || []).filter((comment) => (comment.partId || 'assembly') === selectedPart),
    [model?.comments, selectedPart],
  )
  const commentCounts = useMemo(() => {
    const counts = {}
    for (const comment of model?.comments || []) {
      if (comment.resolved || comment.hidden) continue
      const key = comment.partId || 'assembly'
      counts[key] = (counts[key] || 0) + 1
    }
    return counts
  }, [model?.comments])

  const load = useCallback(async () => {
    const targetId = id
    const seq = ++loadSeqRef.current
    try {
      const result = await api.getModel(targetId)
      if (seq !== loadSeqRef.current) return
      const nextModel = result?.model
      if (!nextModel || nextModel.id !== targetId) {
        if (dataRef.current?.model?.id === targetId) {
          setLoadError('Получены некорректные данные модели. Показаны последние загруженные данные.')
        } else {
          setFatal({ message: 'Не удалось загрузить модель', retryable: true })
        }
        return
      }
      setData(result)
      setStonesTable(nextModel.stonesTable || [])
      setFatal(null)
      setLoadError('')
    } catch (err) {
      if (seq !== loadSeqRef.current) return
      const status = Number(err?.status)
      if (status === 404 || status === 403 || status === 410) {
        setData(null)
        setStonesTable([])
        setSelectedComment(null)
        setCommentToDelete(null)
        setCommentDeleteError('')
        setCommentOpen(false)
        setShare({ open: false, token: '' })
        setDeleteOpen(false)
        setDeleteError('')
        setPanelOpen(false)
        setMoreOpen(false)
        setRenameOpen(false)
        setPartsOpen(false)
        setTagsOpen(false)
        setDuplicating(false)
        setViewVersionId('')
        setCompareVersionId('')
        setVersionUploadOpen(false)
        setBusyVersionId('')
        setVersionToDelete(null)
        setVersionDeleteBusy(false)
        setVersionDeleteError('')
        clearCompare()
        setFatal({
          message: describeRequestError(err, status === 404 ? 'Модель не найдена' : 'Модель недоступна'),
          retryable: false,
        })
        setError('')
        setLoadError('')
        return
      }
      const message = describeRequestError(err, 'Не удалось открыть модель')
      if (dataRef.current?.model?.id === targetId) {
        setLoadError(`${message} Показаны последние загруженные данные.`)
      } else {
        setFatal({ message, retryable: true })
      }
    } finally {
      if (seq === loadSeqRef.current) setLoading(false)
    }
  }, [id, setStonesTable])

  useEffect(() => {
    loadSeqRef.current += 1
    analyticsSeqRef.current += 1
    setData(null)
    setStonesTable([])
    setFatal(null)
    setLoadError('')
    setError('')
    setLoading(true)
    setAnalytics(null)
    setAnalyticsError('')
    setAnalyticsLoading(false)
    setSelectedPart('assembly')
    setSelectedComment(null)
    setCommentToDelete(null)
    setCommentDeleteError('')
    setCommentOpen(false)
    setShare({ open: false, token: '' })
    setDeleteOpen(false)
    setDeleteError('')
    setPanelOpen(false)
    setMoreOpen(false)
    setRenameOpen(false)
    setPartsOpen(false)
    setPartsBusy(false)
    setPartsError('')
    setTagsOpen(false)
    setDuplicating(false)
    setSharing(false)
    setViewVersionId('')
    setCompareVersionId('')
    setVersionUploadOpen(false)
    setBusyVersionId('')
    setVersionToDelete(null)
    setVersionDeleteBusy(false)
    setVersionDeleteError('')
    clearCompare()
    load()
    return () => {
      loadSeqRef.current += 1
    }
  }, [id, load, setStonesTable, clearCompare])

  const retryLoad = () => {
    if (loading) return
    setFatal(null)
    setError('')
    setLoadError('')
    setLoading(true)
    load()
  }

  const analyticsSignature = model
    ? `${model.id}|${model.counts?.views || 0}|${model.counts?.downloads || 0}|${model.counts?.cards || 0}|${model.counts?.comments || 0}`
    : ''
  const loadAnalytics = useCallback(async () => {
    const modelId = model?.id
    if (!modelId) return
    const seq = ++analyticsSeqRef.current
    setAnalyticsLoading(true)
    setAnalyticsError('')
    try {
      const result = await api.modelAnalytics(modelId, { days: analyticsDays, compare: 1 })
      if (seq !== analyticsSeqRef.current) return
      setAnalytics(result)
    } catch (err) {
      if (seq !== analyticsSeqRef.current) return
      setAnalyticsError(describeRequestError(err, 'Не удалось загрузить аналитику'))
    } finally {
      if (seq === analyticsSeqRef.current) setAnalyticsLoading(false)
    }
  }, [model?.id, analyticsDays])
  useEffect(() => {
    if (tab !== 'analytics' || !model?.id) return
    void loadAnalytics()
    // analyticsSignature меняется при новых событиях модели — обновляем сводку за период
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, model?.id, analyticsDays, analyticsSignature, loadAnalytics])

  useEffect(() => {
    // Резервный опрос нужен только если живой SSE-поток не подключён.
    // При активном SSE не дёргаем тяжёлую модель каждые 20 секунд.
    const refresh = () => {
      if (document.visibilityState === 'visible' && !streamConnectedRef.current) load()
    }
    const timer = setInterval(refresh, 20_000)
    const onVisibility = () => { if (document.visibilityState === 'visible') load() }
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [load])

  useEffect(() => {
    if (!toast) return undefined
    const timer = setTimeout(() => setToast(''), 3200)
    return () => clearTimeout(timer)
  }, [toast])

  useEffect(() => {
    if (!panelOpen && !moreOpen) return undefined
    const onKey = (event) => {
      if (event.key !== 'Escape') return
      if (moreOpen) {
        setMoreOpen(false)
        moreButtonRef.current?.focus?.()
      }
      if (panelOpen) setPanelOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [panelOpen, moreOpen])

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

  useEffect(() => {
    if (!moreOpen) return undefined
    const frame = requestAnimationFrame(() => {
      const first = moreMenuRef.current?.querySelector('[role="menuitem"]:not([disabled])')
      first?.focus?.({ preventScroll: true })
    })
    return () => cancelAnimationFrame(frame)
  }, [moreOpen])

  useEffect(() => {
    if (!model?.id) return undefined
    const source = new EventSource(`/api/models/${model.id}/stream`)
    streamConnectedRef.current = false
    let disposed = false
    source.onopen = () => { if (!disposed) streamConnectedRef.current = true }
    source.onerror = () => { if (!disposed) streamConnectedRef.current = false }
    let refreshTimer = null
    let lastRefreshAt = 0
    const THROTTLE_MS = 600
    // Обновляем модель по любому событию правок (включая свои действия из других
    // вкладок), но не чаще раза в THROTTLE_MS — без debounce-голодания.
    const scheduleRefresh = () => {
      if (disposed || refreshTimer) return
      const wait = Math.max(0, THROTTLE_MS - (Date.now() - lastRefreshAt))
      if (wait === 0) {
        lastRefreshAt = Date.now()
        load()
        return
      }
      refreshTimer = setTimeout(() => {
        refreshTimer = null
        if (disposed) return
        lastRefreshAt = Date.now()
        load()
      }, wait)
    }
    source.onmessage = (event) => {
      let payload
      try {
        payload = JSON.parse(event.data)
      } catch {
        return
      }
      if (!payload || payload.kind === 'connected') return
      scheduleRefresh()
      const currentModel = dataRef.current?.model
      const modelName = currentModel?.name || payload.modelName || 'модель'
      const modelId = currentModel?.id || payload.modelId || model?.id
      const token = currentModel?.shareToken || null
      const notify = (text, id, at, kind) => {
        if (!user?.id) return
        pushNotification(user.id, {
          id,
          text,
          at: at || new Date().toISOString(),
          modelId,
          token,
          kind,
        })
      }
      if (payload.kind === 'event' && payload.event) {
        const ev = payload.event
        if (ev.meta?.kind === 'designer') return
        const who = ev.visitorLabel || 'Гость'
        const eventId = ev.id || `${modelId || 'model'}-${ev.type}-${ev.at || ''}`
        if (ev.type === 'view') {
          setToast(`${who} открыл модель`)
          notify(`${who} открыл «${modelName}»`, eventId, ev.at, ev.type)
        } else if (ev.type === 'download-model') {
          setToast(`${who} скачал STL`)
          notify(`${who} скачал STL «${modelName}»`, eventId, ev.at, ev.type)
        } else if (ev.type === 'download-card') {
          setToast(`${who} скачал техкарту`)
          notify(`${who} скачал техкарту «${modelName}»`, eventId, ev.at, ev.type)
        } else if (ev.type === 'comment') {
          setToast(`${who} оставил правку`)
          notify(`${who} оставил правку в «${modelName}»`, eventId, ev.at, ev.type)
        } else if (ev.type === 'no-edits') {
          setToast(`${who}: всё готово — ссылка закрыта`)
          notify(`${who}: всё готово — ссылка закрыта («${modelName}»)`, eventId, ev.at, ev.type)
        } else if (ev.type === 'request-3d') {
          setToast(`${who} просит включить 3D-правки — откройте настройки ссылки`)
          notify(`${who} просит включить 3D-правки в «${modelName}»`, eventId, ev.at, ev.type)
        }
      } else if (payload.kind === 'comment-added' && payload.authorType === 'client') {
        setToast('Клиент оставил новую правку')
        notify(
          `Клиент оставил новую правку в «${modelName}»`,
          `comment-added:${payload.commentId || payload.id || payload.at || Date.now()}`,
          payload.at || payload.comment?.createdAt,
          'comment-added',
        )
      } else if (payload.kind === 'comment-updated' && payload.authorType === 'client') {
        setToast('Клиент обновил правку')
        notify(
          `Клиент обновил правку в «${modelName}»`,
          `comment-updated:${payload.commentId || payload.id || payload.at || Date.now()}`,
          payload.at || payload.comment?.updatedAt,
          'comment-updated',
        )
      }
    }
    return () => {
      disposed = true
      streamConnectedRef.current = false
      clearTimeout(refreshTimer)
      source.close()
    }
  }, [model?.id, load, user?.id])

  useEffect(() => {
    setSelectedPart('assembly')
  }, [id])

  useEffect(() => {
    if (!model) return undefined
    if (selectedPart !== 'assembly' && !(model.parts || []).some((part) => part.id === selectedPart)) {
      setSelectedPart('assembly')
      return undefined
    }
    const sourceParts = viewingHistorical ? (viewingVersion.parts || []) : (model.parts || [])
    const part = selectedPart === 'assembly' ? null : sourceParts.find((item) => item.id === selectedPart)
    const versionQuery = viewingHistorical ? `version=${encodeURIComponent(viewVersionId)}` : ''
    const url = part
      ? `/api/models/${model.id}/model?part=${encodeURIComponent(part.id)}${versionQuery ? `&${versionQuery}` : ''}`
      : viewingHistorical
        ? `/api/models/${model.id}/model?${versionQuery}`
        : `/api/models/${model.id}/model`
    setModel(
      url,
      part ? `${model.name} · ${part.name}` : model.name,
      part?.stats || (viewingHistorical ? viewingVersion.stats : model.stats),
      part?.meshCheck || (viewingHistorical ? viewingVersion.meshCheck : model.meshCheck),
      {
        fileName: part?.fileName || (viewingHistorical ? viewingVersion.fileName : model.fileName) || model.name,
        ownerName: model.ownerName || '',
        partsCount: sourceParts.length,
        stonesUrl: part ? null : stonesFileUrl,
        stonesTable: (viewingHistorical ? viewingVersion.stonesTable : model.stonesTable) || [],
        versionLabel: viewingHistorical ? (viewingVersion.label || '') : (model.versionLabel || ''),
      },
    )
    return () => {
      clearModel()
      clearMeasurements()
      setActiveTool('select')
      setIsExporting(false)
      setClippingEnabled(false)
    }
    // stonesFileUrl намеренно не входит в зависимости: обновление файла камней
    // не должно пересоздавать модель и сбрасывать измерения.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [model?.id, selectedPart, viewVersionId, viewingHistorical])

  useEffect(() => {
    setStonesUrl(activePart ? null : stonesFileUrl)
  }, [activePart, stonesFileUrl, setStonesUrl])

  useEffect(() => {
    if (!compareVersionId || !model?.id || !compareVersion) {
      clearCompare()
      return
    }
    setCompareModelUrl(`/api/models/${model.id}/model?version=${encodeURIComponent(compareVersionId)}`)
    setCompareInfo(compareVersion)
  }, [compareVersionId, compareVersion, model?.id, setCompareModelUrl, setCompareInfo, clearCompare])

  const annotations = activeComments
  const unresolvedCount = annotations.filter((comment) => !comment.resolved && !comment.hidden).length

  const openShare = async () => {
    if (!model || sharing) return
    setError('')
    if (demoReadOnly && !isShareAlive(model)) {
      setError('В демо-режиме нельзя создавать новые ссылки. Зарегистрируйте свой кабинет, чтобы делиться моделями.')
      return
    }
    try {
      let token = model.shareToken
      if (!isShareAlive(model)) {
        setSharing(true)
        const result = await api.shareModel(model.id)
        token = result.token
        setData((prev) => prev?.model ? {
          ...prev,
          model: {
            ...prev.model,
            shareToken: token,
            shareRevokedAt: null,
            shareFinishedAt: null,
            shareExpiresAt: result.shareExpiresAt ?? null,
            shareHasPassword: Boolean(result.shareHasPassword),
            sharePassword: result.sharePassword || null,
            sharePasswordOneTime: Boolean(result.sharePasswordOneTime),
            sharePasswordRotatedAt: result.sharePasswordRotatedAt || null,
            shareDownloadsDisabled: Boolean(result.shareDownloadsDisabled),
            shareStrictMode: Boolean(result.shareStrictMode),
            shareAiProtection: result.shareAiProtection !== false,
            strictModeRequestedAt: result.strictModeRequestedAt || null,
            viewFrames: result.viewFrames ?? null,
            shareAlive: true,
          },
        } : prev)
      }
      setShare({ open: true, token })
    } catch (err) {
      setError(describeRequestError(err, 'Не удалось создать ссылку'))
    } finally {
      setSharing(false)
    }
  }

  const handleSelectComment = useCallback((comment) => {
    setSelectedComment(comment)
    setTab('comments')
    setPanelOpen(true)
  }, [])

  const handleAnnotationClick = useCallback((point) => {
    if (demoReadOnly) return
    setError('')
    setCommentPoint(point)
    setCommentOpen(true)
  }, [demoReadOnly])

  const startComment = () => {
    if (demoReadOnly) return
    setError('')
    setPanelOpen(false)
    setTab('comments')
    setActiveTool('comment')
  }

  const updateComments = (updater) => {
    setData((prev) => {
      if (!prev?.model) return prev
      const nextComments = updater(prev.model.comments || [])
      return {
        ...prev,
        model: {
          ...prev.model,
          comments: nextComments,
          counts: {
            ...prev.model.counts,
            comments: nextComments.filter((comment) => !comment.hidden).length,
          },
        },
      }
    })
  }

  const saveComment = async ({ text, sketch, point }) => {
    if (!model || savingComment) return
    setError('')
    setSavingComment(true)
    try {
      const result = await api.addDesignerComment(model.id, { text, sketch, point, partId: selectedPart })
      const comment = result?.comment
      if (comment) {
        updateComments((comments) => [...comments, comment])
        setSelectedComment(comment)
      }
      setCommentOpen(false)
      setCommentPoint(null)
      setActiveTool('select')
      setTab('comments')
      setPanelOpen(true)
      setToast('Правка добавлена — метка стоит на модели')
    } catch (err) {
      setError(describeRequestError(err, 'Не удалось сохранить правку'))
    } finally {
      setSavingComment(false)
    }
  }

  const resolveComment = async (comment) => {
    if (!model) return
    setError('')
    setBusyCommentId(comment.id)
    try {
      const result = await api.resolveComment(model.id, comment.id, !comment.resolved)
      if (result?.comment) {
        updateComments((comments) => comments.map((item) => (item.id === comment.id ? result.comment : item)))
        if (selectedComment?.id === comment.id) setSelectedComment(result.comment)
      }
      setToast(comment.resolved ? 'Правка возвращена в работу' : 'Правка отмечена решённой')
    } catch (err) {
      setError(describeRequestError(err, 'Не удалось обновить правку'))
    } finally {
      setBusyCommentId('')
    }
  }

  const replyComment = async (comment, reply) => {
    if (!model) return false
    setError('')
    setBusyCommentId(comment.id)
    try {
      const result = await api.updateComment(model.id, comment.id, { reply })
      if (result?.comment) {
        updateComments((comments) => comments.map((item) => (item.id === comment.id ? result.comment : item)))
        if (selectedComment?.id === comment.id) setSelectedComment(result.comment)
      }
      setToast(reply ? 'Ответ сохранён' : 'Ответ удалён')
      return true
    } catch (err) {
      setError(describeRequestError(err, 'Не удалось сохранить ответ'))
      return false
    } finally {
      setBusyCommentId('')
    }
  }

  const moderateComment = async (comment) => {
    if (!model) return
    setError('')
    setBusyCommentId(comment.id)
    try {
      const nextHidden = !comment.hidden
      const result = await api.updateComment(model.id, comment.id, { hidden: nextHidden })
      if (result?.comment) {
        updateComments((comments) => comments.map((item) => (item.id === comment.id ? result.comment : item)))
      }
      if (selectedComment?.id === comment.id) setSelectedComment(null)
      setToast(nextHidden ? 'Правка скрыта от клиента' : 'Правка снова видна клиенту')
    } catch (err) {
      setError(describeRequestError(err, 'Не удалось изменить видимость правки'))
    } finally {
      setBusyCommentId('')
    }
  }

  const openDelete = () => {
    setError('')
    setDeleteError('')
    setDeleteOpen(true)
  }

  const closeDelete = () => {
    if (deleting) return
    setDeleteOpen(false)
    setDeleteError('')
  }

  const deleteComment = async () => {
    if (!commentToDelete || busyCommentId) return
    const target = commentToDelete
    setError('')
    setCommentDeleteError('')
    setBusyCommentId(target.id)
    try {
      await api.deleteComment(model.id, target.id)
      updateComments((comments) => comments.filter((item) => item.id !== target.id))
      if (selectedComment?.id === target.id) setSelectedComment(null)
      setCommentToDelete(null)
      setCommentDeleteError('')
      setToast('Правка удалена')
    } catch (err) {
      setCommentDeleteError(describeRequestError(err, 'Не удалось удалить правку'))
    } finally {
      setBusyCommentId('')
    }
  }

  const downloadModel = async ({ shrinkPct }) => {
    if (!model || downloading) return
    if (demoReadOnly) {
      setError('В демо-режиме скачивание файла из кабинета недоступно.')
      return
    }
    setError('')
    setDownloading(true)
    try {
      const partQuery = selectedPart === 'assembly' ? '' : `?part=${encodeURIComponent(selectedPart)}`
      const response = await fetch(`/api/models/${model.id}/model${partQuery}`, { credentials: 'include' })
      if (!response.ok) {
        let payload = null
        try {
          payload = await response.json()
        } catch {
          payload = null
        }
        const error = new Error(payload?.message || '')
        error.status = response.status
        throw error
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
      downloadSTL(geometry, factor, `${base}${partSuffix}${suffix}.stl`)
      setDownload({ open: false, kind: 'model' })
    } catch (err) {
      setError(describeRequestError(err, 'Не удалось скачать модель'))
    } finally {
      setDownloading(false)
    }
  }

  const downloadCard = ({ format = 'png', inkSaver = false } = {}) => {
    if (demoReadOnly) {
      setError('В демо-режиме экспорт техкарты из кабинета недоступен.')
      return
    }
    if (isExporting) {
      setError('Техкарта уже формируется — дождитесь окончания текущего экспорта.')
      return
    }
    setExportInkSaver(Boolean(inkSaver))
    setExportShrink(0)
    setExportFormat(format)
    setIsExporting(true)
    setDownload({ open: false, kind: 'card' })
  }

  const confirmDelete = async () => {
    if (!model || deleting) return
    setDeleting(true)
    setDeleteError('')
    setError('')
    try {
      await api.deleteModel(model.id)
      try {
        sessionStorage.setItem('jc_notice', 'Модель перемещена в корзину')
      } catch {
        // ignore
      }
      navigate('/library', { replace: true })
    } catch (err) {
      setDeleteError(describeRequestError(err, 'Не удалось переместить модель в корзину'))
    } finally {
      setDeleting(false)
    }
  }

  const openRename = () => {
    if (!model || demoReadOnly) return
    setError('')
    setRenameOpen(true)
  }

  const submitRename = async (nextName) => {
    if (!model) return
    const targetId = model.id
    const previousName = model.name || ''
    setError('')
    setData((prev) => prev?.model && prev.model.id === targetId ? { ...prev, model: { ...prev.model, name: nextName } } : prev)
    try {
      const result = await api.updateModel(targetId, { name: nextName })
      const savedName = result?.model?.name || nextName
      useStore.getState().setModelName?.(savedName)
      setData((prev) => prev?.model && prev.model.id === targetId ? { ...prev, model: { ...prev.model, name: savedName } } : prev)
      setToast('Название модели сохранено')
    } catch (err) {
      setData((prev) => prev?.model && prev.model.id === targetId ? { ...prev, model: { ...prev.model, name: previousName } } : prev)
      throw new Error(describeRequestError(err, 'Не удалось переименовать модель'))
    }
  }

  const openParts = () => {
    if (!model || demoReadOnly) return
    setError('')
    setPartsError('')
    setPartsDraft((model.parts || []).map((part) => ({
      id: part.id,
      name: part.name || '',
      fileName: part.fileName || '',
    })))
    setPartsOpen(true)
  }

  const closeParts = () => {
    if (partsBusy) return
    setPartsOpen(false)
    setPartsError('')
  }

  const updatePartDraft = (index, name) => {
    setPartsDraft((current) => current.map((part, i) => (i === index ? { ...part, name } : part)))
  }

  const movePartDraft = (index, delta) => {
    if (partsBusy) return
    setPartsDraft((current) => {
      const target = index + delta
      if (target < 0 || target >= current.length) return current
      const next = [...current]
      const [item] = next.splice(index, 1)
      next.splice(target, 0, item)
      return next
    })
  }

  const saveParts = async () => {
    if (!model || partsBusy) return
    const targetId = model.id
    const sourceParts = model.parts || []
    const payload = partsDraft.map((part, index) => ({
      id: part.id,
      name: (part.name || '').trim().slice(0, 80) || sourceParts.find((item) => item.id === part.id)?.name || `Деталь ${index + 1}`,
    }))
    setPartsBusy(true)
    setPartsError('')
    try {
      const result = await api.updateModel(targetId, { parts: payload })
      const savedParts = Array.isArray(result?.model?.parts)
        ? result.model.parts
        : payload.map((part) => {
          const existing = sourceParts.find((item) => item.id === part.id) || {}
          return { ...existing, id: part.id, name: part.name }
        })
      setData((prev) => prev?.model && prev.model.id === targetId ? {
        ...prev,
        model: {
          ...prev.model,
          ...result?.model,
          parts: savedParts,
          partsCount: savedParts.length,
        },
      } : prev)
      const activeSavedPart = selectedPart === 'assembly' ? null : savedParts.find((part) => part.id === selectedPart)
      useStore.getState().setModelName?.(activeSavedPart ? `${model.name} · ${activeSavedPart.name}` : model.name)
      setPartsOpen(false)
      setToast('Детали сохранены')
      // Подтягиваем актуальные данные с сервера; другим вкладкам обновление придёт по SSE
      load()
    } catch (err) {
      setPartsError(describeRequestError(err, 'Не удалось сохранить детали'))
    } finally {
      setPartsBusy(false)
    }
  }

  const openTags = () => {
    if (!model || demoReadOnly) return
    setError('')
    setTagsOpen(true)
  }

  const submitTags = async (nextTags) => {
    if (!model) return
    const targetId = model.id
    const result = await api.updateModel(targetId, { tags: nextTags })
    const savedTags = Array.isArray(result?.model?.tags) ? result.model.tags : nextTags
    setData((prev) => prev?.model && prev.model.id === targetId ? {
      ...prev,
      model: {
        ...prev.model,
        ...result?.model,
        tags: savedTags,
      },
    } : prev)
    setToast('Теги сохранены')
  }

  const duplicateModel = async () => {
    if (!model || duplicating || demoReadOnly) return
    setMoreOpen(false)
    setError('')
    setDuplicating(true)
    try {
      const result = await api.request(`/api/models/${encodeURIComponent(model.id)}/duplicate`, { method: 'POST' })
      const created = result?.model || result?.copy || null
      const newId = created?.id || result?.id || result?.modelId || ''
      if (!newId) {
        setToast('Копия создана')
        navigate('/library')
        return
      }
      navigate(`/model/${encodeURIComponent(newId)}`)
    } catch (err) {
      setError(describeRequestError(err, 'Не удалось создать копию модели'))
    } finally {
      setDuplicating(false)
    }
  }

  if (!model && !fatal) {
    return (
      <main id="main-content" className="brand-bg viewport-shell flex items-center justify-center bg-bg text-muted">
        <Spinner className="w-6 h-6" />
      </main>
    )
  }

  if (!model) {
    return (
      <main id="main-content" className="brand-bg viewport-shell flex flex-col items-center justify-center gap-4 bg-bg px-6 text-center">
        <Logo />
        <div role="alert" className="text-sm text-danger">{fatal?.message || 'Модель не найдена'}</div>
        <div className="flex flex-wrap items-center justify-center gap-2">
          {fatal?.retryable && (
            <button
              type="button"
              onClick={retryLoad}
              disabled={loading}
              className="h-11 px-4 rounded-lg border border-border text-silver text-sm hover:border-silver/50 transition disabled:opacity-50 inline-flex items-center gap-2"
            >
              {loading && <Spinner className="w-4 h-4" />}
              Повторить
            </button>
          )}
          <button type="button" onClick={() => navigate('/library')} className="h-11 px-4 rounded-lg bg-silver text-bg text-sm font-semibold">
            Вернуться в библиотеку
          </button>
        </div>
      </main>
    )
  }

  const menuItem = 'w-full min-h-12 px-3 rounded-xl text-sm text-silver hover:bg-panelLight active:bg-panelLight transition-colors flex items-center gap-3 text-left disabled:opacity-50 disabled:cursor-not-allowed'
  const shareAlive = isShareAlive(model)
  const demoShareBlocked = demoReadOnly && !shareAlive
  const shareDisabled = sharing || demoShareBlocked
  const shareTitle = demoShareBlocked ? 'В демо-режиме нельзя создать новую ссылку' : 'Ссылка клиенту'
  const previewLink = shareAlive ? buildPreviewLink(model.shareToken) : ''
  const tags = modelTagsOf(model)

  const handleMoreMenuKeyDown = (event) => {
    if (event.key === 'Escape') {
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


  const handleViewVersion = (versionId) => {
    setViewVersionId(versionId || '')
    if (versionId) setCompareVersionId('')
    setSelectedPart('assembly')
  }

  const handleCompareVersion = (versionId) => {
    setCompareVersionId(versionId || '')
    if (versionId) setViewVersionId('')
  }

  const mergeModelFromResponse = (prev, nextModel) => {
    if (!prev) return prev
    if (!nextModel) return prev
    const merged = { ...prev.model, ...nextModel }
    if (!Array.isArray(nextModel.history) && Array.isArray(prev.model?.history)) {
      merged.history = prev.model.history
    }
    return { ...prev, model: merged }
  }

  const handleVersionUploaded = (nextModel) => {
    if (nextModel) {
      setData((prev) => mergeModelFromResponse(prev, nextModel))
      void load()
    } else {
      void load()
    }
    setViewVersionId('')
    setCompareVersionId('')
    setVersionUploadOpen(false)
    clearCompare()
  }

  const deleteVersion = async () => {
    if (!versionToDelete || !model?.id || versionDeleteBusy) return
    setVersionDeleteBusy(true)
    setVersionDeleteError('')
    setBusyVersionId(versionToDelete.id)
    try {
      const result = await api.deleteModelVersion(model.id, versionToDelete.id)
      if (result?.model) setData((prev) => mergeModelFromResponse(prev, result.model))
      if (viewVersionId === versionToDelete.id) setViewVersionId('')
      if (compareVersionId === versionToDelete.id) setCompareVersionId('')
      setVersionToDelete(null)
    } catch (err) {
      setVersionDeleteError(err?.message || 'Не удалось удалить версию')
    } finally {
      setVersionDeleteBusy(false)
      setBusyVersionId('')
    }
  }

  return (
    <div className="brand-bg viewport-shell flex flex-col bg-bg text-text overflow-hidden">
      <header className="safe-header relative z-40 bg-panel border-b border-border flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 desktop:gap-4 min-w-0 flex-1">
          <button
            type="button"
            onClick={() => navigate('/library')}
            className="w-11 h-11 rounded-xl border border-border text-muted hover:text-white hover:border-silver/40 transition flex items-center justify-center shrink-0"
            title="В библиотеку"
            aria-label="В библиотеку"
          >
            <ArrowLeftIcon className="w-4 h-4" />
          </button>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1 min-w-0">
              <div className="text-sm font-semibold text-white truncate leading-tight max-[359px]:whitespace-normal max-[359px]:line-clamp-2">{model.name}</div>
              {!demoReadOnly && (
                <>
                  <button
                    type="button"
                    onClick={openRename}
                    title="Переименовать модель"
                    aria-label="Переименовать модель"
                    className="hidden desktop:flex w-8 h-8 rounded-lg text-muted hover:text-silver hover:bg-panelLight transition items-center justify-center shrink-0"
                  >
                    <PencilIcon className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={openTags}
                    title={tags.length ? `Теги: ${tags.map((tag) => `#${tag}`).join(' ')}` : 'Добавить теги модели'}
                    aria-label="Редактировать теги модели"
                    className="hidden desktop:flex w-8 h-8 rounded-lg text-muted hover:text-silver hover:bg-panelLight transition items-center justify-center shrink-0 text-sm font-bold"
                  >
                    #
                  </button>
                </>
              )}
            </div>
            <div className="text-[11px] text-muted truncate leading-tight mt-0.5 max-[319px]:hidden">
              {demoReadOnly
                ? 'Демо-режим · только просмотр'
                : `${activePartName ? `Деталь: ${activePartName}` : model.fileName} · ${formatDate(model.createdAt)}${tags.length ? ` · ${tags.map((tag) => `#${tag}`).join(' ')}` : ''}`}
            </div>
          </div>
        </div>

        {/* Десктоп: мышка/трекпад */}
        <div className="hidden desktop:flex items-center gap-2 shrink-0">
          <div className="flex items-center gap-3 text-[11px] text-muted mr-2">
            <span className="inline-flex items-center gap-1"><EyeIcon className="w-3.5 h-3.5" />{model.counts.views}</span>
            <span className="inline-flex items-center gap-1"><DownloadIcon className="w-3.5 h-3.5" />{model.counts.downloads}</span>
            <span className="inline-flex items-center gap-1"><MessageIcon className="w-3.5 h-3.5" />{model.counts.comments}</span>
          </div>
          {!demoReadOnly && parts.length > 0 && (
            <button
              type="button"
              onClick={openParts}
              title="Названия и порядок деталей"
              className="h-11 px-3 rounded-xl border border-border text-silver text-xs font-semibold inline-flex items-center gap-1.5 hover:border-silver/50 transition"
            >
              <CubeIcon className="w-4 h-4" />
              Детали
            </button>
          )}
          {!demoReadOnly && (
            <button
              type="button"
              onClick={() => setStonesOpen(true)}
              title="Импортировать камни и таблица размеров"
              className="h-11 px-3 rounded-xl border border-sky-400/40 text-sky-200 text-xs font-semibold inline-flex items-center gap-1.5 hover:bg-sky-400/10 transition"
            >
              <DiamondIcon className="w-4 h-4" />
              Камни
            </button>
          )}
          <button
            type="button"
            onClick={openShare}
            disabled={shareDisabled}
            title={shareTitle}
            aria-label="Ссылка клиенту"
            aria-busy={sharing || undefined}
            className="h-11 px-3 rounded-xl bg-silver text-bg text-xs font-semibold inline-flex items-center gap-1.5 hover:opacity-90 transition disabled:opacity-40 disabled:cursor-not-allowed"
          >
            {sharing ? <Spinner className="w-4 h-4" /> : <LinkIcon className="w-4 h-4" />}
            Ссылка клиенту
          </button>
          {previewLink && (
            <a
              href={previewLink}
              target="_blank"
              rel="noopener noreferrer"
              title="Открыть как клиент (предпросмотр)"
              aria-label="Открыть как клиент (предпросмотр)"
              className="w-11 h-11 rounded-xl border border-sky-400/40 text-sky-200 hover:bg-sky-400/10 transition flex items-center justify-center"
            >
              <EyeIcon className="w-4 h-4" />
            </a>
          )}
          {!demoReadOnly && (
            <>
              <button
                type="button"
                onClick={duplicateModel}
                disabled={duplicating}
                title="Создать копию модели"
                aria-label="Создать копию модели"
                aria-busy={duplicating || undefined}
                className="w-11 h-11 rounded-xl border border-border text-muted hover:text-silver hover:border-silver/40 transition flex items-center justify-center disabled:opacity-40"
              >
                {duplicating ? <Spinner className="w-4 h-4" /> : <CopyIcon className="w-4 h-4" />}
              </button>
              <button
                type="button"
                onClick={() => setDownload({ open: true, kind: 'model' })}
                title="Скачать модель"
                aria-label="Скачать модель"
                className="w-11 h-11 rounded-xl border border-border text-muted hover:text-silver hover:border-silver/40 transition flex items-center justify-center"
              >
                <DownloadIcon className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => setDownload({ open: true, kind: 'card' })}
                title="Скачать техкарту"
                aria-label="Скачать техкарту"
                className="w-11 h-11 rounded-xl border border-border text-muted hover:text-silver hover:border-silver/40 transition flex items-center justify-center"
              >
                <RulerIcon className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={openDelete}
                title="Удалить модель"
                aria-label="Удалить модель"
                className="w-11 h-11 rounded-xl border border-border text-muted hover:text-danger hover:border-danger/40 transition flex items-center justify-center"
              >
                <TrashIcon className="w-4 h-4" />
              </button>
            </>
          )}
          <Logo compact className="ml-1" />
        </div>

        {/* Тач: телефон, планшет, фолд */}
        <div className="flex desktop:hidden items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={openShare}
            disabled={shareDisabled}
            title={shareTitle}
            aria-label="Ссылка клиенту"
            aria-busy={sharing || undefined}
            className="w-11 h-11 rounded-xl bg-silver text-bg hover:opacity-90 active:scale-[0.98] transition flex items-center justify-center shrink-0 disabled:opacity-40 disabled:cursor-not-allowed"
          >
            {sharing ? <Spinner className="w-4 h-4" /> : <LinkIcon className="w-4 h-4" />}
          </button>
          <button
            ref={panelButtonRef}
            type="button"
            onClick={() => { setMoreOpen(false); setPanelOpen(true) }}
            aria-haspopup="dialog"
            aria-expanded={panelOpen}
            aria-controls="model-mobile-panel"
            className="h-11 px-3 rounded-xl border border-border text-xs text-silver hover:border-silver/40 transition-colors inline-flex items-center gap-1.5 shrink-0"
          >
            Панель
            {unresolvedCount > 0 && (
              <span className="min-w-[16px] h-4 px-1 rounded-full bg-danger text-white text-[9px] font-bold flex items-center justify-center">
                {unresolvedCount}
              </span>
            )}
          </button>
          {!demoReadOnly && (
          <div className="relative">
            <button
              ref={moreButtonRef}
              type="button"
              onClick={() => setMoreOpen((open) => !open)}
              title="Ещё"
              aria-label="Ещё"
              aria-haspopup="menu"
              aria-expanded={moreOpen}
              aria-controls="model-more-menu"
              className={`w-11 h-11 rounded-xl border border-border text-muted hover:text-silver hover:border-silver/40 transition-colors flex items-center justify-center ${moreOpen ? 'bg-panelLight text-white border-silver/40' : ''}`}
            >
              <MoreIcon className="w-5 h-5" />
            </button>
            {moreOpen && (
              <>
                <div className="fixed inset-0 z-30 cursor-default" aria-hidden="true" onClick={() => setMoreOpen(false)} />
                <div
                  ref={moreMenuRef}
                  id="model-more-menu"
                  role="menu"
                  aria-label="Дополнительные действия"
                  onKeyDown={handleMoreMenuKeyDown}
                  className="absolute right-0 top-[calc(100%+8px)] z-50 w-[min(280px,calc(100vw-24px))] rounded-2xl border border-border bg-panel p-1.5 shadow-2xl animate-fade-in"
                >
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => { setMoreOpen(false); openRename() }}
                    className={menuItem}
                  >
                    <PencilIcon className="w-4 h-4 text-muted shrink-0" />
                    <span className="flex-1">Переименовать</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => { setMoreOpen(false); openTags() }}
                    className={menuItem}
                  >
                    <span className="w-4 text-center text-sm font-bold text-muted shrink-0" aria-hidden="true">#</span>
                    <span className="flex-1">
                      Теги
                      {tags.length > 0 && <span className="block text-[10px] text-muted mt-0.5 truncate">{tags.map((tag) => `#${tag}`).join(' ')}</span>}
                    </span>
                  </button>
                  {parts.length > 0 && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => { setMoreOpen(false); openParts() }}
                      className={menuItem}
                    >
                      <CubeIcon className="w-4 h-4 text-muted shrink-0" />
                      <span className="flex-1">
                        Детали
                        <span className="block text-[10px] text-muted mt-0.5">названия и порядок</span>
                      </span>
                    </button>
                  )}
                  <button
                    type="button"
                    role="menuitem"
                    onClick={duplicateModel}
                    disabled={duplicating}
                    className={menuItem}
                  >
                    {duplicating ? <Spinner className="w-4 h-4 shrink-0" /> : <CopyIcon className="w-4 h-4 text-muted shrink-0" />}
                    <span className="flex-1">{duplicating ? 'Создаём копию…' : 'Создать копию'}</span>
                  </button>
                  {previewLink && (
                    <a
                      role="menuitem"
                      href={previewLink}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() => setMoreOpen(false)}
                      className={menuItem}
                    >
                      <EyeIcon className="w-4 h-4 text-sky-200 shrink-0" />
                      <span className="flex-1">Открыть как клиент</span>
                    </a>
                  )}
                  <div className="my-1.5 h-px bg-border" />
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => { setMoreOpen(false); setDownload({ open: true, kind: 'model' }) }}
                    className={menuItem}
                  >
                    <DownloadIcon className="w-4 h-4 text-muted shrink-0" />
                    <span className="flex-1">Скачать модель</span>
                  </button>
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
                  {archiveUrl && (
                    <a
                      role="menuitem"
                      href={archiveUrl}
                      download
                      onClick={() => setMoreOpen(false)}
                      className={menuItem}
                    >
                      <DownloadIcon className="w-4 h-4 text-muted shrink-0" />
                      <span className="flex-1">
                        Скачать архив
                        <span className="block text-[10px] text-muted mt-0.5">STL, детали, камни, правки (ZIP)</span>
                      </span>
                    </a>
                  )}
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => { setMoreOpen(false); setStonesOpen(true) }}
                    className={menuItem}
                  >
                    <DiamondIcon className="w-4 h-4 shrink-0 text-sky-200" />
                    <span className="flex-1">Импортировать камни</span>
                  </button>
                  <div className="my-1.5 h-px bg-border" />
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => { setMoreOpen(false); openDelete() }}
                    className={`${menuItem} text-danger hover:bg-danger/10`}
                  >
                    <TrashIcon className="w-4 h-4 shrink-0" />
                    <span className="flex-1">Переместить в корзину</span>
                  </button>
                </div>
              </>
            )}
          </div>
          )}
        </div>
      </header>

      {model?.shareStrictMode && model?.strictModeRequestedAt && !demoReadOnly && (
        <div role="status" className="shrink-0 border-b border-amber-400/30 bg-amber-400/10 px-3 py-2 flex flex-wrap items-center justify-center gap-2 text-center text-[11px] leading-snug text-amber-100">
          <span>Клиент запросил 3D-правки — снимите защищённый режим, чтобы вернуть интерактивный 3D и правки по ссылке.</span>
          <button
            type="button"
            onClick={openShare}
            className="min-h-11 desktop:min-h-7 px-3 rounded-lg border border-amber-400/40 text-amber-100 hover:bg-amber-400/10 transition"
          >
            Настройки ссылки
          </button>
        </div>
      )}

      <main id="main-content" className="flex-1 flex min-h-0 relative">
        <div className="flex-1 flex flex-col min-w-0 relative">
          <Viewport
            annotations={annotations}
            selectedAnnotationId={selectedComment?.id}
            onAnnotationClick={demoReadOnly ? undefined : handleAnnotationClick}
            onSelectAnnotation={handleSelectComment}
            fallbackTestObject={false}
            onError={(message) => setError(message || 'Не удалось сформировать техкарту')}
          />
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
          <ViewerDock canComment={!demoReadOnly} />
        </div>

        {!isTouchUi && (
        <aside className="brand-panel hidden desktop:flex w-[360px] shrink-0 bg-panel border-l border-border flex-col min-h-0">
          <PanelTabs tab={tab} setTab={setTab} commentsCount={annotations.filter((c) => !c.resolved && !c.hidden).length} />
          <div className="flex-1 min-h-0 overflow-y-auto" role="tabpanel">
            {tab === 'info' && (
              <ModelInfoPanel
                model={model}
                material={activeMaterial}
                stats={activeStats}
                meshCheck={activeMesh}
                partName={activePartName}
                archiveUrl={archiveUrl}
                onDownloadModel={demoReadOnly ? undefined : () => setDownload({ open: true, kind: 'model' })}
                onDownloadCard={demoReadOnly ? undefined : () => setDownload({ open: true, kind: 'card' })}
                onImportStones={demoReadOnly ? undefined : () => setStonesOpen(true)}
              />
            )}
            {tab === 'comments' && (
              <CommentsPanel
                comments={annotations}
                allComments={model.comments || []}
                activePartId={selectedPart}
                activePartName={activePartName}
                hasParts={parts.length > 0}
                isDesigner
                selectedId={selectedComment?.id}
                onSelect={setSelectedComment}
                onResolve={demoReadOnly ? undefined : resolveComment}
                onDelete={demoReadOnly ? undefined : (comment) => { setCommentDeleteError(''); setCommentToDelete(comment) }}
                onReply={demoReadOnly ? undefined : replyComment}
                onModerate={demoReadOnly ? undefined : moderateComment}
                onStartComment={demoReadOnly ? undefined : startComment}
                busyId={busyCommentId}
              />
            )}
            {tab === 'analytics' && (
              <AnalyticsPanel
                counts={model.counts}
                events={model.events}
                visitors={model.visitors}
                modelName={model.name}
                analytics={analytics}
                loading={analyticsLoading}
                error={analyticsError}
                days={analyticsDays}
                onDaysChange={setAnalyticsDays}
                onRetry={() => { void loadAnalytics() }}
              />
            )}
            {tab === 'versions' && (
              <VersionsPanel
                model={model}
                viewVersionId={viewVersionId}
                compareVersionId={compareVersionId}
                isHistorical={viewingHistorical}
                demoReadOnly={demoReadOnly}
                busyVersionId={busyVersionId}
                onView={handleViewVersion}
                onCompare={handleCompareVersion}
                onDelete={(version) => { setVersionDeleteError(''); setVersionToDelete(version) }}
                onUpload={() => setVersionUploadOpen(true)}
              />
            )}
            {tab === 'history' && (
              <HistoryPanel model={model} onRefresh={load} />
            )}
          </div>
        </aside>
        )}
      </main>

      {isTouchUi && panelOpen && (
        <div className="fixed inset-0 z-[70] desktop:hidden">
          <button type="button" tabIndex={-1} aria-label="Закрыть панель" className="absolute inset-0 bg-black/65 desktop:backdrop-blur-[2px]" onClick={() => setPanelOpen(false)} />
          <div
            ref={sheetRef}
            id="model-mobile-panel"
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
                {tab === 'comments' ? 'Правки' : tab === 'analytics' ? 'Аналитика' : tab === 'versions' ? 'Версии' : tab === 'history' ? 'Журнал' : 'Модель'}
              </span>
              <div className="flex items-center gap-1">
                {!demoReadOnly && (
                  <button
                    type="button"
                    onClick={() => { setPanelOpen(false); openDelete() }}
                    title="Удалить модель"
                    aria-label="Удалить модель"
                    className="w-11 h-11 rounded-xl border border-border text-muted hover:text-danger hover:border-danger/40 transition flex items-center justify-center"
                  >
                    <TrashIcon className="w-4 h-4" />
                  </button>
                )}
                <button
                  ref={sheetCloseRef}
                  type="button"
                  onClick={() => setPanelOpen(false)}
                  aria-label="Закрыть панель"
                  className="w-11 h-11 -mr-2 rounded-xl flex items-center justify-center text-muted hover:text-white hover:bg-panelLight transition-colors"
                >
                  <CloseIcon className="w-5 h-5" />
                </button>
              </div>
            </div>
            <PanelTabs tab={tab} setTab={setTab} commentsCount={annotations.filter((c) => !c.resolved && !c.hidden).length} />
            <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain" role="tabpanel">
              {tab === 'info' && (
                <ModelInfoPanel
                  model={model}
                  material={activeMaterial}
                  stats={activeStats}
                  meshCheck={activeMesh}
                  partName={activePartName}
                  archiveUrl={archiveUrl}
                  onDownloadModel={demoReadOnly ? undefined : () => setDownload({ open: true, kind: 'model' })}
                  onDownloadCard={demoReadOnly ? undefined : () => setDownload({ open: true, kind: 'card' })}
                  onImportStones={demoReadOnly ? undefined : () => { setPanelOpen(false); setStonesOpen(true) }}
                />
              )}
              {tab === 'comments' && (
                <CommentsPanel
                  comments={annotations}
                  allComments={model.comments || []}
                  activePartId={selectedPart}
                  activePartName={activePartName}
                  hasParts={parts.length > 0}
                  isDesigner
                  selectedId={selectedComment?.id}
                  onSelect={setSelectedComment}
                  onResolve={demoReadOnly ? undefined : resolveComment}
                  onDelete={demoReadOnly ? undefined : (comment) => { setCommentDeleteError(''); setCommentToDelete(comment) }}
                  onReply={demoReadOnly ? undefined : replyComment}
                  onModerate={demoReadOnly ? undefined : moderateComment}
                  onStartComment={demoReadOnly ? undefined : startComment}
                  busyId={busyCommentId}
                />
              )}
              {tab === 'analytics' && (
                <AnalyticsPanel
                  counts={model.counts}
                  events={model.events}
                  visitors={model.visitors}
                  modelName={model.name}
                  analytics={analytics}
                  loading={analyticsLoading}
                  error={analyticsError}
                  days={analyticsDays}
                  onDaysChange={setAnalyticsDays}
                  onRetry={() => { void loadAnalytics() }}
                />
              )}
            {tab === 'versions' && (
              <VersionsPanel
                model={model}
                viewVersionId={viewVersionId}
                compareVersionId={compareVersionId}
                isHistorical={viewingHistorical}
                demoReadOnly={demoReadOnly}
                busyVersionId={busyVersionId}
                onView={handleViewVersion}
                onCompare={handleCompareVersion}
                onDelete={(version) => { setVersionDeleteError(''); setVersionToDelete(version) }}
                onUpload={() => setVersionUploadOpen(true)}
              />
            )}
            {tab === 'history' && (
              <HistoryPanel model={model} onRefresh={load} />
            )}
            </div>
          </div>
        </div>
      )}

      <StonesModal
        open={stonesOpen}
        onClose={() => setStonesOpen(false)}
        model={model}
        onChanged={() => load()}
      />

      <ShareModal
        open={share.open}
        onClose={() => setShare({ open: false, token: '' })}
        token={share.token}
        modelId={model.id}
        readOnly={demoReadOnly}
        modelName={model.name}
        shareExpiresAt={model.shareExpiresAt}
        shareHasPassword={model.shareHasPassword}
        sharePassword={model.sharePassword || ''}
        sharePasswordOneTime={Boolean(model.sharePasswordOneTime)}
        sharePasswordRotatedAt={model.sharePasswordRotatedAt || null}
        shareDownloadsDisabled={model.shareDownloadsDisabled}
        shareStrictMode={model.shareStrictMode}
        shareAiProtection={model.shareAiProtection !== false}
        viewFrames={model.viewFrames}
        strictModeRequestedAt={model.strictModeRequestedAt}
        shareFinishedAt={model.shareFinishedAt}
        shareRevokedAt={model.shareRevokedAt}
        shareAlive={shareAlive}
        counts={model.counts}
        lastClientAt={lastClientActivity(model)}
        onShareSettings={(settings) => {
          setData((prev) => {
            if (!prev?.model) return prev
            const has = (key) => Object.prototype.hasOwnProperty.call(settings || {}, key)
            const nextExpiresAt = has('shareExpiresAt') ? (settings.shareExpiresAt ?? null) : (prev.model.shareExpiresAt || null)
            const expiresMs = nextExpiresAt ? new Date(nextExpiresAt).getTime() : 0
            return {
              ...prev,
              model: {
                ...prev.model,
                shareExpiresAt: nextExpiresAt,
                shareHasPassword: has('shareHasPassword')
                  ? Boolean(settings.shareHasPassword)
                  : prev.model.shareHasPassword,
                sharePassword: has('sharePassword')
                  ? (settings.sharePassword || null)
                  : (prev.model.sharePassword ?? null),
                sharePasswordOneTime: has('sharePasswordOneTime')
                  ? Boolean(settings.sharePasswordOneTime)
                  : Boolean(prev.model.sharePasswordOneTime),
                sharePasswordRotatedAt: has('sharePasswordRotatedAt')
                  ? (settings.sharePasswordRotatedAt || null)
                  : (prev.model.sharePasswordRotatedAt ?? null),
                shareDownloadsDisabled: has('shareDownloadsDisabled')
                  ? Boolean(settings.shareDownloadsDisabled)
                  : prev.model.shareDownloadsDisabled,
                shareStrictMode: has('shareStrictMode')
                  ? Boolean(settings.shareStrictMode)
                  : Boolean(prev.model.shareStrictMode),
                shareAiProtection: has('shareAiProtection')
                  ? Boolean(settings.shareAiProtection)
                  : (prev.model.shareAiProtection !== false),
                strictModeRequestedAt: has('strictModeRequestedAt')
                  ? (settings.strictModeRequestedAt || null)
                  : (prev.model.strictModeRequestedAt || null),
                viewFrames: has('viewFrames')
                  ? (settings.viewFrames || null)
                  : (prev.model.viewFrames || null),
                shareAlive: Boolean(
                  prev.model.shareToken
                  && !prev.model.shareRevokedAt
                  && !prev.model.shareFinishedAt
                  && !(Number.isFinite(expiresMs) && expiresMs > 0 && expiresMs < Date.now()),
                ),
              },
            }
          })
        }}
        onRevoke={demoReadOnly ? undefined : async () => {
          try {
            await api.revokeShare(model.id)
            setData((prev) => prev?.model ? { ...prev, model: { ...prev.model, shareRevokedAt: new Date().toISOString(), shareAlive: false } } : prev)
            setShare({ open: false, token: '' })
          } catch (err) {
            throw new Error(describeRequestError(err, 'Не удалось отозвать ссылку'))
          }
        }}
      />

      <DownloadModal
        open={download.open}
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
        title="Правка дизайнера"
        partName={activePartName}
        hasParts={parts.length > 0}
      />

      <Modal
        open={deleteOpen}
        onClose={closeDelete}
        title="Переместить модель в корзину?"
        subtitle={`«${model.name}» перестанет быть доступна в библиотеке и по публичной ссылке`}
        busy={deleting}
        footer={
          <div className="flex gap-2">
            <button
              type="button"
              onClick={confirmDelete}
              disabled={deleting}
              className="flex-1 h-11 rounded-lg bg-danger text-white text-sm font-semibold hover:opacity-90 transition disabled:opacity-50 inline-flex items-center justify-center gap-2"
            >
              {deleting && <Spinner className="w-4 h-4" />}
              {deleting ? 'Перемещаем…' : 'Переместить в корзину'}
            </button>
            <button
              type="button"
              onClick={closeDelete}
              disabled={deleting}
              className="h-11 px-4 rounded-lg border border-border text-silver text-sm hover:border-silver/50 transition disabled:opacity-40"
            >
              Оставить
            </button>
          </div>
        }
      >
        <div className="space-y-2.5 text-sm text-muted leading-relaxed">
          <p>
            Модель исчезнет из библиотеки и портфолио, публичная ссылка перестанет работать,
            а файлы, правки и аналитика станут недоступны клиентам.
          </p>
          <p>
            Восстановить модель можно в корзине в течение срока хранения. После его окончания модель и файлы
            удаляются автоматически без возможности восстановления.
          </p>
          <p className="text-xs text-muted/80">
            У клиентов, которые уже скачали модель, копия файла останется.
          </p>
        </div>
        {deleteError && (
          <div role="alert" className="mt-3 text-xs text-danger bg-danger/10 border border-danger/30 rounded-lg px-3 py-2 leading-relaxed">
            {deleteError}
          </div>
        )}
      </Modal>

      <Modal
        open={Boolean(commentToDelete)}
        onClose={busyCommentId === commentToDelete?.id ? undefined : () => { setCommentToDelete(null); setCommentDeleteError('') }}
        title="Удалить правку?"
        subtitle={commentToDelete?.text ? `«${commentToDelete.text.slice(0, 80)}${commentToDelete.text.length > 80 ? '…' : ''}»` : 'Текст и рисунок будут удалены'}
        busy={Boolean(commentToDelete) && busyCommentId === commentToDelete?.id}
        footer={
          <div className="flex gap-2">
            <button
              type="button"
              onClick={deleteComment}
              disabled={busyCommentId === commentToDelete?.id}
              className="flex-1 h-11 rounded-lg bg-danger text-white text-sm font-semibold hover:opacity-90 transition disabled:opacity-50 inline-flex items-center justify-center gap-2"
            >
              {busyCommentId === commentToDelete?.id && <Spinner className="w-4 h-4" />}
              Удалить правку
            </button>
            <button
              type="button"
              onClick={() => { setCommentToDelete(null); setCommentDeleteError('') }}
              disabled={busyCommentId === commentToDelete?.id}
              className="h-11 px-4 rounded-lg border border-border text-silver text-sm transition disabled:opacity-40"
            >
              Отмена
            </button>
          </div>
        }
      >
        <p className="text-sm text-muted leading-relaxed">
          Метка на модели и комментарий исчезнут для дизайнера и клиента.
        </p>
        {commentDeleteError && (
          <div role="alert" className="mt-3 text-xs text-danger bg-danger/10 border border-danger/30 rounded-lg px-3 py-2 leading-relaxed">
            {commentDeleteError}
          </div>
        )}
      </Modal>

      <RenameModelModal
        open={renameOpen}
        onClose={() => setRenameOpen(false)}
        currentName={model.name || ''}
        onSubmit={submitRename}
      />

      <PartsModal
        open={partsOpen}
        parts={partsDraft}
        busy={partsBusy}
        error={partsError}
        onClose={closeParts}
        onChangeName={updatePartDraft}
        onMove={movePartDraft}
        onSave={saveParts}
      />

      <ModelTagsModal
        open={tagsOpen}
        model={model}
        onClose={() => setTagsOpen(false)}
        onSave={submitTags}
      />

      {(toast || error || loadError) && (
        <div
          className="fixed inset-x-0 z-[300] flex flex-col items-center gap-2 px-4 pointer-events-none"
          style={{ bottom: 'calc(96px + env(safe-area-inset-bottom, 0px))' }}
        >
          {toast && (
            <div role="status" className="brand-glass pointer-events-auto max-w-[min(92vw,440px)] text-xs text-silver bg-panel border border-border rounded-lg px-3.5 py-2 shadow-xl animate-fade-in inline-flex items-center gap-2">
              <CheckIcon className="w-3.5 h-3.5 text-emerald-300 shrink-0" />
              {toast}
            </div>
          )}
          {error && (
            <div role="alert" className="brand-glass !border-danger/40 pointer-events-auto max-w-[min(92vw,440px)] text-xs text-danger bg-panel border rounded-lg pl-3.5 pr-1 py-1 shadow-xl animate-fade-in flex items-start gap-2">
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
          {loadError && (
            <div role="alert" className="brand-glass !border-amber-400/40 pointer-events-auto max-w-[min(92vw,440px)] text-xs text-amber-200 bg-panel border rounded-lg pl-3.5 pr-1 py-1 shadow-xl animate-fade-in flex items-start gap-2">
              <span className="flex-1 text-left leading-relaxed py-1.5">{loadError}</span>
              <button
                type="button"
                onClick={() => setLoadError('')}
                aria-label="Скрыть уведомление"
                className="w-11 h-11 -my-1.5 rounded-lg text-amber-200/70 hover:text-amber-200 hover:bg-amber-400/10 flex items-center justify-center transition-colors shrink-0"
              >
                <CloseIcon className="w-4 h-4" />
              </button>
            </div>
          )}
        </div>
      )}
      <VersionUploadModal
        open={versionUploadOpen}
        model={model}
        material={activeMaterial}
        onClose={() => setVersionUploadOpen(false)}
        onUploaded={handleVersionUploaded}
      />

      <Modal
        open={Boolean(versionToDelete)}
        onClose={versionDeleteBusy ? undefined : () => { setVersionToDelete(null); setVersionDeleteError('') }}
        title="Удалить версию?"
        subtitle={versionToDelete?.label ? `«${versionToDelete.label}» будет удалена из истории.` : 'Версия будет удалена из истории.'}
        busy={versionDeleteBusy}
        footer={
          <div className="flex gap-2">
            <button
              type="button"
              onClick={deleteVersion}
              disabled={versionDeleteBusy}
              className="flex-1 h-11 rounded-lg bg-danger text-white text-sm font-semibold hover:opacity-90 transition disabled:opacity-50 inline-flex items-center justify-center gap-2"
            >
              {versionDeleteBusy && <Spinner className="w-4 h-4" />}
              Удалить версию
            </button>
            <button
              type="button"
              onClick={() => { setVersionToDelete(null); setVersionDeleteError('') }}
              disabled={versionDeleteBusy}
              className="flex-1 h-11 rounded-lg border border-border text-sm font-medium hover:bg-panelLight transition disabled:opacity-50"
            >
              Отмена
            </button>
          </div>
        }
      >
        {versionDeleteError && (
          <div role="alert" className="text-xs text-danger bg-danger/10 border border-danger/30 rounded-lg px-3 py-2 leading-relaxed">
            {versionDeleteError}
          </div>
        )}
      </Modal>
    </div>
  )
}

function PanelTabs({ tab, setTab, commentsCount = 0 }) {
  return (
    <div role="tablist" aria-label="Разделы панели модели" className="grid grid-cols-5 border-b border-border shrink-0">
      {TABS.map((item) => {
        const active = tab === item.id
        const badge = item.id === 'comments' && commentsCount > 0 ? commentsCount : null
        return (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={active}
            aria-label={badge ? `${item.label}, новых: ${badge}` : item.label}
            onClick={() => setTab(item.id)}
            className={`h-12 min-w-0 flex flex-col items-center justify-center gap-0.5 px-1 text-[10px] font-medium leading-none border-b-2 transition-colors ${
              active ? 'brand-tab-active border-silver text-white bg-panelLight/40' : 'border-transparent text-muted hover:text-silver'
            }`}
          >
            <item.icon className="w-4 h-4 shrink-0" />
            <span className="max-w-full truncate inline-flex items-center gap-1">
              {item.label}
              {badge && (
                <Badge tone="danger" className="px-1.5 py-0 leading-[14px] text-[9px]">{badge}</Badge>
              )}
            </span>
          </button>
        )
      })}
    </div>
  )
}

function PartsModal({ open, parts, busy, error, onClose, onChangeName, onMove, onSave }) {
  return (
    <Modal
      open={open}
      onClose={busy ? undefined : onClose}
      title="Детали модели"
      subtitle="Переименуйте и упорядочите детали — так они появятся в переключателе и у клиента"
      busy={busy}
      footer={
        <div className="flex gap-2">
          <button
            type="button"
            onClick={onSave}
            disabled={busy || parts.length === 0}
            className="flex-1 h-11 rounded-lg bg-silver text-bg text-sm font-semibold hover:opacity-90 transition disabled:opacity-50 inline-flex items-center justify-center gap-2"
          >
            {busy && <Spinner className="w-4 h-4" />}
            {busy ? 'Сохраняем…' : 'Сохранить детали'}
          </button>
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="h-11 px-4 rounded-lg border border-border text-silver text-sm hover:border-silver/50 transition disabled:opacity-40"
          >
            Отмена
          </button>
        </div>
      }
    >
      <div className="space-y-3">
        {parts.length === 0 ? (
          <div className="rounded-xl border border-dashed border-border px-4 py-6 text-center text-xs text-muted">
            У модели нет деталей — она загружена одной сборкой.
          </div>
        ) : (
          <div className="space-y-2">
            {parts.map((part, index) => (
              <div key={part.id} className="flex items-center gap-2 rounded-xl border border-border bg-bg px-2.5 py-2">
                <span className="w-6 h-6 rounded-md bg-panelLight border border-border text-[11px] font-bold text-silver flex items-center justify-center shrink-0">
                  {index + 1}
                </span>
                <div className="min-w-0 flex-1">
                  <input
                    value={part.name}
                    onChange={(event) => onChangeName(index, event.target.value)}
                    disabled={busy}
                    maxLength={80}
                    placeholder={`Деталь ${index + 1}`}
                    aria-label={`Название детали ${index + 1}`}
                    className="w-full h-11 bg-panel border border-border rounded-lg px-2.5 text-base desktop:text-xs text-text placeholder:text-muted/50 outline-none focus:border-silver/60 transition disabled:opacity-50"
                  />
                  {part.fileName && (
                    <div className="text-[10px] text-muted mt-1 truncate" title={part.fileName}>{part.fileName}</div>
                  )}
                </div>
                <div className="flex items-center gap-0.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => onMove(index, -1)}
                    disabled={busy || index === 0}
                    title="Поднять выше"
                    aria-label={`Поднять деталь ${index + 1} выше`}
                    className="w-11 h-11 rounded-lg text-muted hover:text-silver hover:bg-panelLight transition flex items-center justify-center disabled:opacity-30 disabled:hover:bg-transparent"
                  >
                    <ChevronDownIcon className="w-4 h-4 rotate-180" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onMove(index, 1)}
                    disabled={busy || index === parts.length - 1}
                    title="Опустить ниже"
                    aria-label={`Опустить деталь ${index + 1} ниже`}
                    className="w-11 h-11 rounded-lg text-muted hover:text-silver hover:bg-panelLight transition flex items-center justify-center disabled:opacity-30 disabled:hover:bg-transparent"
                  >
                    <ChevronDownIcon className="w-4 h-4" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
        <div className="text-[11px] text-muted leading-relaxed">
          Порядок деталей определяет номера кнопок в переключателе «Сборка / 1 / 2…». Пустое название заменится на исходное или «Деталь N».
        </div>
        {error && (
          <div role="alert" className="text-xs text-danger bg-danger/10 border border-danger/30 rounded-lg px-3 py-2 leading-relaxed">
            {error}
          </div>
        )}
      </div>
    </Modal>
  )
}

function ModelTagsModal({ open, model, onClose, onSave }) {
  const [tags, setTags] = useState([])
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const busyRef = useRef(false)

  useEffect(() => {
    if (!open) return
    setTags(modelTagsOf(model))
    setInput('')
    setError('')
    setBusy(false)
    busyRef.current = false
    // Сбрасываем черновик только при открытии/смене модели
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, model?.id])

  const addTag = (raw) => {
    if (busyRef.current) return
    const tag = normalizeTag(raw)
    if (!tag) return
    setError('')
    if (tags.length >= 8) {
      setError('Можно добавить не больше 8 тегов')
      return
    }
    if (tags.some((existing) => existing.toLowerCase() === tag.toLowerCase())) {
      setInput('')
      return
    }
    setTags((current) => [...current, tag])
    setInput('')
  }

  const removeTag = (tag) => {
    if (busyRef.current) return
    setTags((current) => current.filter((item) => item !== tag))
    setError('')
  }

  const close = () => {
    if (busyRef.current) return
    setError('')
    onClose?.()
  }

  const submit = async () => {
    if (busyRef.current) return
    const pending = normalizeTag(input)
    let nextTags = tags
    if (pending) {
      if (tags.length >= 8) {
        setError('Можно добавить не больше 8 тегов')
        return
      }
      if (!tags.some((existing) => existing.toLowerCase() === pending.toLowerCase())) {
        nextTags = [...tags, pending]
      }
    }
    const cleaned = nextTags.map(normalizeTag).filter(Boolean)
    busyRef.current = true
    setBusy(true)
    setError('')
    try {
      await onSave?.(cleaned)
      busyRef.current = false
      setBusy(false)
      onClose?.()
    } catch (err) {
      busyRef.current = false
      setBusy(false)
      setError(describeRequestError(err, 'Не удалось сохранить теги'))
    }
  }

  return (
    <Modal
      open={open}
      onClose={close}
      title="Теги модели"
      subtitle={model?.name ? `Модель «${model.name}»` : 'До 8 тегов для поиска и фильтрации'}
      busy={busy}
      footer={
        <div className="flex gap-2">
          <button
            type="button"
            onClick={submit}
            disabled={busy}
            className="flex-1 h-11 rounded-lg bg-silver text-bg text-sm font-semibold hover:opacity-90 transition disabled:opacity-50 inline-flex items-center justify-center gap-2"
          >
            {busy && <Spinner className="w-4 h-4" />}
            {busy ? 'Сохраняем…' : 'Сохранить теги'}
          </button>
          <button
            type="button"
            onClick={close}
            disabled={busy}
            className="h-11 px-4 rounded-lg border border-border text-silver text-sm hover:border-silver/50 transition disabled:opacity-40"
          >
            Отмена
          </button>
        </div>
      }
    >
      <div className="space-y-3">
        <div className="flex flex-wrap gap-1.5 min-h-11">
          {tags.length === 0 ? (
            <span className="text-xs text-muted self-center">Тегов пока нет — добавьте первый.</span>
          ) : tags.map((tag) => (
            <span key={tag} className="inline-flex items-center gap-0.5 h-11 desktop:h-9 pl-3 pr-0.5 rounded-full border border-border bg-bg text-xs text-silver">
              #{tag}
              <button
                type="button"
                onClick={() => removeTag(tag)}
                disabled={busy}
                aria-label={`Удалить тег ${tag}`}
                title="Удалить тег"
                className="w-11 h-11 desktop:w-8 desktop:h-8 rounded-full text-muted hover:text-danger hover:bg-danger/10 transition flex items-center justify-center disabled:opacity-40"
              >
                <CloseIcon className="w-3.5 h-3.5" />
              </button>
            </span>
          ))}
        </div>
        <div className="flex gap-2">
          <input
            value={input}
            onChange={(event) => {
              setInput(event.target.value)
              if (error) setError('')
            }}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' && event.key !== ',') return
              event.preventDefault()
              addTag(input)
            }}
            disabled={busy || tags.length >= 8}
            maxLength={25}
            placeholder={tags.length >= 8 ? 'Достигнут лимит 8 тегов' : 'Например, кольца'}
            aria-label="Новый тег"
            className="flex-1 min-w-0 h-11 bg-bg border border-border rounded-lg px-3 text-base desktop:text-sm text-text placeholder:text-muted/50 outline-none focus:border-silver/60 transition disabled:opacity-50"
          />
          <button
            type="button"
            onClick={() => addTag(input)}
            disabled={busy || !input.trim() || tags.length >= 8}
            className="h-11 px-3 rounded-lg border border-border text-xs text-silver hover:border-silver/50 transition disabled:opacity-40 shrink-0"
          >
            Добавить
          </button>
        </div>
        <div className="text-[11px] text-muted leading-relaxed">
          До 8 тегов, до 24 символов. Теги видны в библиотеке и участвуют в поиске и фильтре по тегам.
        </div>
        {error && (
          <div role="alert" className="text-xs text-danger bg-danger/10 border border-danger/30 rounded-lg px-3 py-2 leading-relaxed">
            {error}
          </div>
        )}
      </div>
    </Modal>

  )
}
