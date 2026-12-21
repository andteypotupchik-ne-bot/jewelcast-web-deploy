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
import DownloadModal from '../components/viewer/DownloadModal'
import CommentModal from '../components/viewer/CommentModal'
import CommentsPanel from '../components/viewer/CommentsPanel'
import AnalyticsPanel from '../components/viewer/AnalyticsPanel'
import ModelInfoPanel from '../components/viewer/ModelInfoPanel'
import ViewerDock from '../components/viewer/ViewerDock'
import PartSwitcher from '../components/viewer/PartSwitcher'
import { Badge, Spinner } from '../components/ui/Bits'
import { downloadSTL, shrinkFactor } from '../utils'
import {
  ArrowLeftIcon, LinkIcon, DownloadIcon, TrashIcon, MessageIcon, EyeIcon, ChartIcon,
  CloseIcon, RulerIcon, HomeIcon, CheckIcon, MoreIcon, DiamondIcon,
} from '../components/ui/icons'

const TABS = [
  { id: 'info', label: 'Модель', icon: HomeIcon },
  { id: 'comments', label: 'Правки', icon: MessageIcon },
  { id: 'analytics', label: 'Аналитика', icon: ChartIcon },
]

export default function ModelWorkspace() {
  const { id } = useParams()
  const { user } = useAuth()
  const navigate = useNavigate()
  const demoReadOnly = Boolean(user?.isDemo)
  const setModel = useStore((s) => s.setModel)
  const clearModel = useStore((s) => s.clearModel)
  const setStonesTable = useStore((s) => s.setStonesTable)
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
  const streamConnectedRef = useRef(false)

  const [data, setData] = useState(null)
  const [selectedPart, setSelectedPart] = useState('assembly')
  const [error, setError] = useState('')
  const [tab, setTab] = useState('info')
  const [panelOpen, setPanelOpen] = useState(false)
  const [moreOpen, setMoreOpen] = useState(false)
  const [share, setShare] = useState({ open: false, token: '' })
  const [stonesOpen, setStonesOpen] = useState(false)
  const [download, setDownload] = useState({ open: false, kind: 'model' })
  const [downloading, setDownloading] = useState(false)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [commentPoint, setCommentPoint] = useState(null)
  const [commentOpen, setCommentOpen] = useState(false)
  const [savingComment, setSavingComment] = useState(false)
  const [selectedComment, setSelectedComment] = useState(null)
  const [commentToDelete, setCommentToDelete] = useState(null)
  const [busyCommentId, setBusyCommentId] = useState('')
  const [toast, setToast] = useState('')

  const model = data?.model
  const parts = model?.parts || []
  const stonesFileUrl = model?.stones
    ? `/api/models/${model.id}/stones?v=${encodeURIComponent(model.stones.createdAt || model.stones.size || '')}`
    : null
  const activePart = selectedPart === 'assembly' ? null : parts.find((part) => part.id === selectedPart) || null
  const activeStats = activePart?.stats || model?.stats
  const activeMesh = activePart?.meshCheck || model?.meshCheck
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
    try {
      const result = await api.getModel(id)
      setData(result)
      setStonesTable(result?.model?.stonesTable || [])
      setError('')
    } catch (err) {
      setError(err.message || 'Не удалось открыть модель')
    }
  }, [id, setStonesTable])

  useEffect(() => {
    setData(null)
    setError('')
    load()
  }, [load])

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
      setPanelOpen(false)
      setMoreOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [panelOpen, moreOpen])

  useEffect(() => {
    if (!model?.id) return
    const source = new EventSource(`/api/models/${model.id}/stream`)
    streamConnectedRef.current = false
    source.onopen = () => { streamConnectedRef.current = true }
    source.onerror = () => { streamConnectedRef.current = false }
    let refreshTimer = null
    const scheduleRefresh = () => {
      clearTimeout(refreshTimer)
      refreshTimer = setTimeout(() => load(), 220)
    }
    source.onmessage = (event) => {
      let payload
      try {
        payload = JSON.parse(event.data)
      } catch {
        return
      }
      if (!payload || payload.kind === 'connected') return
      // Свои действия с правками уже применены локально — не перечитываем тяжёлую
      // модель целиком из-за эха SSE; чужие изменения и опрос раз в 20 с подстрахуют.
      const ownCommentChange = (
        payload.kind === 'comment-added'
        || payload.kind === 'comment-updated'
        || payload.kind === 'comment-deleted'
      ) && payload.authorType === 'designer'
      if (!ownCommentChange) scheduleRefresh()
      if (payload.kind === 'event' && payload.event) {
        const ev = payload.event
        if (ev.meta?.kind === 'designer') return
        const who = ev.visitorLabel || 'Гость'
        if (ev.type === 'view') setToast(`${who} открыл модель`)
        else if (ev.type === 'download-model') setToast(`${who} скачал STL`)
        else if (ev.type === 'download-card') setToast(`${who} скачал техкарту`)
        else if (ev.type === 'comment') setToast(`${who} оставил правку`)
        else if (ev.type === 'no-edits') setToast(`${who}: всё готово — ссылка закрыта`)
      } else if (payload.kind === 'comment-added' && payload.authorType === 'client') {
        setToast('Клиент оставил новую правку')
      } else if (payload.kind === 'comment-updated' && payload.authorType === 'client') {
        setToast('Клиент обновил правку')
      }
    }
    return () => {
      streamConnectedRef.current = false
      clearTimeout(refreshTimer)
      source.close()
    }
  }, [model?.id, load])

  useEffect(() => {
    setSelectedPart('assembly')
  }, [id])

  useEffect(() => {
    if (!model) return
    if (selectedPart !== 'assembly' && !(model.parts || []).some((part) => part.id === selectedPart)) {
      setSelectedPart('assembly')
      return
    }
    const part = selectedPart === 'assembly' ? null : (model.parts || []).find((item) => item.id === selectedPart)
    const url = part
      ? `/api/models/${model.id}/model?part=${encodeURIComponent(part.id)}`
      : `/api/models/${model.id}/model`
    setModel(
      url,
      part ? `${model.name} · ${part.name}` : model.name,
      part?.stats || model.stats,
      part?.meshCheck || model.meshCheck,
      {
        fileName: part?.fileName || model.fileName || model.name,
        ownerName: model.ownerName || '',
        partsCount: (model.parts || []).length,
        stonesUrl: part ? null : stonesFileUrl,
        stonesTable: model.stonesTable || [],
      },
    )
    return () => {
      clearModel()
      clearMeasurements()
      setActiveTool('select')
      setIsExporting(false)
      setClippingEnabled(false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [model?.id, selectedPart, stonesFileUrl])

  const annotations = activeComments
  const unresolvedCount = annotations.filter((comment) => !comment.resolved && !comment.hidden).length

  const openShare = async () => {
    try {
      let token = model.shareToken
      const linkExpired = model.shareExpiresAt && new Date(model.shareExpiresAt).getTime() < Date.now()
      if (!model.shareAlive || linkExpired) {
        if (demoReadOnly) {
          setError('В демо-режиме нельзя создавать новые ссылки. Зарегистрируйте свой кабинет, чтобы делиться моделями.')
          return
        }
        const result = await api.shareModel(model.id)
        token = result.token
        setData((prev) => ({
          ...prev,
          model: {
            ...prev.model,
            shareToken: token,
            shareRevokedAt: null,
            shareExpiresAt: result.shareExpiresAt ?? null,
            shareHasPassword: Boolean(result.shareHasPassword),
            shareDownloadsDisabled: Boolean(result.shareDownloadsDisabled),
            shareAlive: true,
          },
        }))
      }
      setShare({ open: true, token })
    } catch (err) {
      setError(err.message || 'Не удалось создать ссылку')
    }
  }

  const handleSelectComment = useCallback((comment) => {
    setSelectedComment(comment)
    setTab('comments')
    setPanelOpen(true)
  }, [])

  const handleAnnotationClick = useCallback((point) => {
    if (demoReadOnly) return
    setCommentPoint(point)
    setCommentOpen(true)
  }, [demoReadOnly])

  const startComment = () => {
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
      setError(err.message || 'Не удалось сохранить правку')
    } finally {
      setSavingComment(false)
    }
  }

  const resolveComment = async (comment) => {
    setBusyCommentId(comment.id)
    try {
      const result = await api.resolveComment(model.id, comment.id, !comment.resolved)
      if (result?.comment) {
        updateComments((comments) => comments.map((item) => (item.id === comment.id ? result.comment : item)))
        if (selectedComment?.id === comment.id) setSelectedComment(result.comment)
      }
      setToast(comment.resolved ? 'Правка возвращена в работу' : 'Правка отмечена решённой')
    } catch (err) {
      setError(err.message || 'Не удалось обновить правку')
    } finally {
      setBusyCommentId('')
    }
  }

  const replyComment = async (comment, reply) => {
    setBusyCommentId(comment.id)
    try {
      const result = await api.updateComment(model.id, comment.id, { reply })
      if (result?.comment) {
        updateComments((comments) => comments.map((item) => (item.id === comment.id ? result.comment : item)))
        if (selectedComment?.id === comment.id) setSelectedComment(result.comment)
      }
      setToast(reply ? 'Ответ сохранён' : 'Ответ удалён')
    } catch (err) {
      setError(err.message || 'Не удалось сохранить ответ')
    } finally {
      setBusyCommentId('')
    }
  }

  const moderateComment = async (comment) => {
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
      setError(err.message || 'Не удалось изменить видимость правки')
    } finally {
      setBusyCommentId('')
    }
  }

  const togglePortfolio = async () => {
    try {
      const next = !model.portfolioVisible
      await api.updateModel(model.id, { portfolioVisible: next })
      await load()
      setToast(next ? 'Модель добавлена в портфолио' : 'Модель скрыта из портфолио')
    } catch (err) {
      setError(err.message || 'Не удалось обновить портфолио')
    }
  }

  const deleteComment = async () => {
    if (!commentToDelete) return
    const target = commentToDelete
    setBusyCommentId(target.id)
    try {
      await api.deleteComment(model.id, target.id)
      updateComments((comments) => comments.filter((item) => item.id !== target.id))
      if (selectedComment?.id === target.id) setSelectedComment(null)
      setCommentToDelete(null)
      setToast('Правка удалена')
    } catch (err) {
      setError(err.message || 'Не удалось удалить правку')
    } finally {
      setBusyCommentId('')
    }
  }

  const downloadModel = async ({ shrinkPct }) => {
    setDownloading(true)
    try {
      const partQuery = selectedPart === 'assembly' ? '' : `?part=${encodeURIComponent(selectedPart)}`
      const response = await fetch(`/api/models/${model.id}/model${partQuery}`, { credentials: 'include' })
      if (!response.ok) throw new Error('Не удалось получить файл модели')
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
      setError(err.message || 'Ошибка скачивания')
    } finally {
      setDownloading(false)
    }
  }

  const downloadCard = ({ format = 'png', inkSaver = false } = {}) => {
    setExportInkSaver(Boolean(inkSaver))
    setExportShrink(0)
    setExportFormat(format)
    setIsExporting(true)
    setDownload({ open: false, kind: 'card' })
  }

  const confirmDelete = async () => {
    setDeleting(true)
    try {
      await api.deleteModel(model.id)
      navigate('/library', { replace: true })
    } catch (err) {
      setError(err.message || 'Не удалось удалить модель')
      setDeleting(false)
    }
  }

  if (!model && !error) {
    return (
      <div className="brand-bg viewport-shell flex items-center justify-center bg-bg text-muted">
        <Spinner className="w-6 h-6" />
      </div>
    )
  }

  if (!model) {
    return (
      <div className="brand-bg viewport-shell flex flex-col items-center justify-center gap-4 bg-bg px-6 text-center">
        <Logo />
        <div className="text-sm text-danger">{error || 'Модель не найдена'}</div>
        <button onClick={() => navigate('/library')} className="h-11 px-4 rounded-lg bg-silver text-bg text-sm font-semibold">
          Вернуться в библиотеку
        </button>
      </div>
    )
  }

  const menuItem = 'w-full min-h-12 px-3 rounded-xl text-sm text-silver hover:bg-panelLight active:bg-panelLight transition-colors flex items-center gap-3 text-left'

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
            <div className="text-sm font-semibold text-white truncate leading-tight max-[359px]:whitespace-normal max-[359px]:line-clamp-2">{model.name}</div>
            <div className="text-[11px] text-muted truncate leading-tight mt-0.5 max-[319px]:hidden">
              {demoReadOnly
                ? 'Демо-режим · только просмотр'
                : `${activePartName ? `Деталь: ${activePartName}` : model.fileName} · ${formatDate(model.createdAt)}`}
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
          {!demoReadOnly && (
            <button
              type="button"
              onClick={() => setStonesOpen(true)}
              title="Импортировать камни и таблица размеров"
              className="h-10 px-3 rounded-xl border border-sky-400/40 text-sky-200 text-xs font-semibold inline-flex items-center gap-1.5 hover:bg-sky-400/10 transition"
            >
              <DiamondIcon className="w-4 h-4" />
              Камни
            </button>
          )}
          <button
            type="button"
            onClick={openShare}
            className="h-10 px-3 rounded-xl bg-silver text-bg text-xs font-semibold inline-flex items-center gap-1.5 hover:opacity-90 transition"
          >
            <LinkIcon className="w-4 h-4" />
            Ссылка клиенту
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
          {!demoReadOnly && (
            <button
              type="button"
              onClick={() => setDeleteOpen(true)}
              title="Удалить модель"
              aria-label="Удалить модель"
              className="w-11 h-11 rounded-xl border border-border text-muted hover:text-danger hover:border-danger/40 transition flex items-center justify-center"
            >
              <TrashIcon className="w-4 h-4" />
            </button>
          )}
          <Logo compact className="ml-1" />
        </div>

        {/* Тач: телефон, планшет, фолд */}
        <div className="flex desktop:hidden items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={openShare}
            title="Ссылка клиенту"
            aria-label="Ссылка клиенту"
            className="w-11 h-11 rounded-xl bg-silver text-bg hover:opacity-90 active:scale-[0.98] transition flex items-center justify-center shrink-0"
          >
            <LinkIcon className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => { setMoreOpen(false); setPanelOpen(true) }}
            className="h-11 px-3 rounded-xl border border-border text-xs text-silver hover:border-silver/40 transition-colors inline-flex items-center gap-1.5 shrink-0"
          >
            Панель
            {unresolvedCount > 0 && (
              <span className="min-w-[16px] h-4 px-1 rounded-full bg-danger text-white text-[9px] font-bold flex items-center justify-center">
                {unresolvedCount}
              </span>
            )}
          </button>
          <div className="relative">
            <button
              type="button"
              onClick={() => setMoreOpen((open) => !open)}
              title="Ещё"
              aria-label="Ещё"
              aria-haspopup="menu"
              aria-expanded={moreOpen}
              className={`w-11 h-11 rounded-xl border border-border text-muted hover:text-silver hover:border-silver/40 transition-colors flex items-center justify-center ${moreOpen ? 'bg-panelLight text-white border-silver/40' : ''}`}
            >
              <MoreIcon className="w-5 h-5" />
            </button>
            {moreOpen && (
              <>
                <div className="fixed inset-0 z-30 cursor-default" aria-hidden="true" onClick={() => setMoreOpen(false)} />
                <div
                  role="menu"
                  aria-label="Дополнительные действия"
                  className="absolute right-0 top-[calc(100%+8px)] z-50 w-[min(280px,calc(100vw-24px))] rounded-2xl border border-border bg-panel p-1.5 shadow-2xl animate-fade-in"
                >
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
                  {!demoReadOnly && (
                    <>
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
                        onClick={() => { setMoreOpen(false); setDeleteOpen(true) }}
                        className={`${menuItem} text-danger hover:bg-danger/10`}
                      >
                        <TrashIcon className="w-4 h-4 shrink-0" />
                        <span className="flex-1">Удалить модель</span>
                      </button>
                    </>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      </header>

      <div className="flex-1 flex min-h-0 relative">
        <div className="flex-1 flex flex-col min-w-0 relative">
          <Viewport
            annotations={annotations}
            selectedAnnotationId={selectedComment?.id}
            onAnnotationClick={demoReadOnly ? undefined : handleAnnotationClick}
            onSelectAnnotation={handleSelectComment}
            fallbackTestObject={false}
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
          <div className="flex-1 min-h-0 overflow-y-auto">
            {tab === 'info' && (
              <ModelInfoPanel
                model={model}
                material={activeMaterial}
                stats={activeStats}
                meshCheck={activeMesh}
                partName={activePartName}
                onTogglePortfolio={demoReadOnly ? undefined : togglePortfolio}
                onDownloadModel={() => setDownload({ open: true, kind: 'model' })}
                onDownloadCard={() => setDownload({ open: true, kind: 'card' })}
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
                onDelete={demoReadOnly ? undefined : setCommentToDelete}
                onReply={demoReadOnly ? undefined : replyComment}
                onModerate={demoReadOnly ? undefined : moderateComment}
                onStartComment={demoReadOnly ? undefined : startComment}
                busyId={busyCommentId}
              />
            )}
            {tab === 'analytics' && (
              <AnalyticsPanel counts={model.counts} events={model.events} visitors={model.visitors} modelName={model.name} />
            )}
          </div>
        </aside>
        )}
      </div>

      {isTouchUi && panelOpen && (
        <div className="fixed inset-0 z-[70] desktop:hidden">
          <button type="button" aria-label="Закрыть панель" className="absolute inset-0 bg-black/65 desktop:backdrop-blur-[2px]" onClick={() => setPanelOpen(false)} />
          <div
            className="brand-glass absolute inset-x-0 bottom-0 mx-auto w-full sm:max-w-2xl h-[min(82dvh,720px)] max-h-[calc(100dvh-24px)] bg-panel border-t border-border rounded-t-2xl flex flex-col shadow-2xl overflow-hidden animate-slide-up"
            style={{ paddingBottom: 'env(safe-area-inset-bottom, 0px)' }}
          >
            <div className="pt-2.5 pb-1 flex justify-center shrink-0" aria-hidden="true">
              <span className="brand-handle w-10 h-1 rounded-full bg-border" />
            </div>
            <div className="px-4 pb-2 flex items-center justify-between shrink-0">
              <span className="text-[11px] font-semibold uppercase tracking-[0.16em] text-muted">
                {tab === 'comments' ? 'Правки' : tab === 'analytics' ? 'Аналитика' : 'Модель'}
              </span>
              <div className="flex items-center gap-1">
                {!demoReadOnly && (
                  <button
                    type="button"
                    onClick={() => { setPanelOpen(false); setDeleteOpen(true) }}
                    title="Удалить модель"
                    aria-label="Удалить модель"
                    className="w-11 h-11 rounded-xl border border-border text-muted hover:text-danger hover:border-danger/40 transition flex items-center justify-center"
                  >
                    <TrashIcon className="w-4 h-4" />
                  </button>
                )}
                <button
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
            <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain">
              {tab === 'info' && (
                <ModelInfoPanel
                  model={model}
                  material={activeMaterial}
                  stats={activeStats}
                  meshCheck={activeMesh}
                  partName={activePartName}
                  onTogglePortfolio={demoReadOnly ? undefined : togglePortfolio}
                  onDownloadModel={() => setDownload({ open: true, kind: 'model' })}
                  onDownloadCard={() => setDownload({ open: true, kind: 'card' })}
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
                  onDelete={demoReadOnly ? undefined : setCommentToDelete}
                  onReply={demoReadOnly ? undefined : replyComment}
                  onModerate={demoReadOnly ? undefined : moderateComment}
                  onStartComment={demoReadOnly ? undefined : startComment}
                  busyId={busyCommentId}
                />
              )}
              {tab === 'analytics' && (
                <AnalyticsPanel counts={model.counts} events={model.events} visitors={model.visitors} modelName={model.name} />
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
        shareDownloadsDisabled={model.shareDownloadsDisabled}
        onShareSettings={(settings) => {
          setData((prev) => ({
            ...prev,
            model: {
              ...prev.model,
              shareExpiresAt: settings.shareExpiresAt ?? null,
              shareHasPassword: Boolean(settings.shareHasPassword),
              shareDownloadsDisabled: Boolean(settings.shareDownloadsDisabled),
              shareAlive: Boolean(prev.model.shareToken && !prev.model.shareRevokedAt && !(settings.shareExpiresAt && new Date(settings.shareExpiresAt).getTime() < Date.now())),
            },
          }))
        }}
        onRevoke={async () => {
          try {
            await api.revokeShare(model.id)
            setData((prev) => ({ ...prev, model: { ...prev.model, shareRevokedAt: new Date().toISOString(), shareAlive: false } }))
            setShare({ open: false, token: '' })
          } catch (err) {
            setError(err.message || 'Не удалось отозвать ссылку')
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
        onClose={() => setDeleteOpen(false)}
        title="Удалить модель?"
        subtitle={`«${model.name}» исчезнет из библиотеки и по ссылке`}
        footer={
          <div className="flex gap-2">
            <button
              type="button"
              onClick={confirmDelete}
              disabled={deleting}
              className="flex-1 h-11 rounded-lg bg-danger text-white text-sm font-semibold hover:opacity-90 inline-flex items-center justify-center gap-2 disabled:opacity-50"
            >
              {deleting && <Spinner className="w-4 h-4" />} Удалить
            </button>
            <button type="button" onClick={() => setDeleteOpen(false)} className="h-11 px-4 rounded-lg border border-border text-silver text-sm">
              Отмена
            </button>
          </div>
        }
      >
        <p className="text-sm text-muted leading-relaxed">
          Ссылка перестанет работать. У клиентов, которые уже скачали файл, модель останется.
        </p>
      </Modal>

      <Modal
        open={Boolean(commentToDelete)}
        onClose={() => setCommentToDelete(null)}
        title="Удалить правку?"
        subtitle={commentToDelete?.text ? `«${commentToDelete.text.slice(0, 80)}${commentToDelete.text.length > 80 ? '…' : ''}»` : 'Текст и рисунок будут удалены'}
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
            <button type="button" onClick={() => setCommentToDelete(null)} className="h-11 px-4 rounded-lg border border-border text-silver text-sm">
              Отмена
            </button>
          </div>
        }
      >
        <p className="text-sm text-muted leading-relaxed">
          Метка на модели и комментарий исчезнут для дизайнера и клиента.
        </p>
      </Modal>

      {(toast || (error && model)) && (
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
          {error && model && (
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
    </div>
  )
}

function PanelTabs({ tab, setTab, commentsCount = 0 }) {
  return (
    <div className="grid grid-cols-3 border-b border-border shrink-0">
      {TABS.map((item) => {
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
              <Badge tone="danger">{commentsCount}</Badge>
            )}
          </button>
        )
      })}
    </div>
  )
}
