import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader'
import { useStore } from '../store'
import { api, formatDate } from '../api'
import Viewport from '../components/Viewport'
import Logo from '../components/ui/Logo'
import Modal from '../components/ui/Modal'
import ShareModal from '../components/ShareModal'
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
  CloseIcon, RulerIcon, HomeIcon, CheckIcon,
} from '../components/ui/icons'

const TABS = [
  { id: 'info', label: 'Модель', icon: HomeIcon },
  { id: 'comments', label: 'Правки', icon: MessageIcon },
  { id: 'analytics', label: 'Аналитика', icon: ChartIcon },
]

export default function ModelWorkspace() {
  const { id } = useParams()
  const navigate = useNavigate()
  const setModel = useStore((s) => s.setModel)
  const clearModel = useStore((s) => s.clearModel)
  const clearMeasurements = useStore((s) => s.clearMeasurements)
  const setActiveTool = useStore((s) => s.setActiveTool)
  const setIsExporting = useStore((s) => s.setIsExporting)
  const setExportShrink = useStore((s) => s.setExportShrink)
  const setExportFormat = useStore((s) => s.setExportFormat)
  const setClippingEnabled = useStore((s) => s.setClippingEnabled)
  const activeMaterialId = useStore((s) => s.activeMaterialId)
  const materials = useStore((s) => s.materials)
  const activeMaterial = materials.find((m) => m.id === activeMaterialId)

  const [data, setData] = useState(null)
  const [selectedPart, setSelectedPart] = useState('assembly')
  const [error, setError] = useState('')
  const [tab, setTab] = useState('info')
  const [panelOpen, setPanelOpen] = useState(false)
  const [share, setShare] = useState({ open: false, token: '' })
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
      setError('')
    } catch (err) {
      setError(err.message || 'Не удалось открыть модель')
    }
  }, [id])

  useEffect(() => {
    setData(null)
    setError('')
    load()
  }, [load])

  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') load()
    }, 20_000)
    return () => clearInterval(timer)
  }, [load])

  useEffect(() => {
    if (!toast) return
    const timer = setTimeout(() => setToast(''), 3200)
    return () => clearTimeout(timer)
  }, [toast])

  useEffect(() => {
    if (!model?.id) return
    const source = new EventSource(`/api/models/${model.id}/stream`)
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
      scheduleRefresh()
      if (payload.kind === 'event' && payload.event) {
        const ev = payload.event
        if (ev.meta?.kind === 'designer') return
        const who = ev.visitorLabel || 'Гость'
        if (ev.type === 'view') setToast(`${who} открыл модель`)
        else if (ev.type === 'download-model') setToast(`${who} скачал STL`)
        else if (ev.type === 'download-card') setToast(`${who} скачал техкарту`)
        else if (ev.type === 'comment') setToast(`${who} оставил правку`)
      } else if (payload.kind === 'comment-added' && payload.authorType === 'client') {
        setToast('Клиент оставил новую правку')
      } else if (payload.kind === 'comment-updated' && payload.authorType === 'client') {
        setToast('Клиент обновил правку')
      }
    }
    return () => {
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
    )
    return () => {
      clearModel()
      clearMeasurements()
      setActiveTool('select')
      setIsExporting(false)
      setClippingEnabled(false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [model?.id, selectedPart])

  const annotations = activeComments
  const unresolvedCount = annotations.filter((comment) => !comment.resolved && !comment.hidden).length

  const openShare = async () => {
    try {
      let token = model.shareToken
      const linkExpired = model.shareExpiresAt && new Date(model.shareExpiresAt).getTime() < Date.now()
      if (!model.shareAlive || linkExpired) {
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
            shareAlive: true,
          },
        }))
      }
      setShare({ open: true, token })
    } catch (err) {
      setError(err.message || 'Не удалось создать ссылку')
    }
  }

  const handleSelectComment = (comment) => {
    setSelectedComment(comment)
    setTab('comments')
    setPanelOpen(true)
  }

  const startComment = () => {
    setPanelOpen(false)
    setTab('comments')
    setActiveTool('comment')
  }

  const saveComment = async ({ text, sketch, point }) => {
    setSavingComment(true)
    try {
      const result = await api.addDesignerComment(model.id, { text, sketch, point, partId: selectedPart })
      setCommentOpen(false)
      setCommentPoint(null)
      setActiveTool('select')
      await load()
      if (result?.comment) setSelectedComment(result.comment)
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
      await api.resolveComment(model.id, comment.id, !comment.resolved)
      await load()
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
      await api.updateComment(model.id, comment.id, { reply })
      await load()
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
      await api.updateComment(model.id, comment.id, { hidden: nextHidden })
      if (selectedComment?.id === comment.id) setSelectedComment(null)
      await load()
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
      if (selectedComment?.id === target.id) setSelectedComment(null)
      setCommentToDelete(null)
      await load()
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

  const downloadCard = ({ format = 'png' } = {}) => {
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
      <div className="h-screen flex items-center justify-center bg-bg text-muted">
        <Spinner className="w-6 h-6" />
      </div>
    )
  }

  if (!model) {
    return (
      <div className="h-screen flex flex-col items-center justify-center gap-4 bg-bg px-6 text-center">
        <Logo />
        <div className="text-sm text-danger">{error || 'Модель не найдена'}</div>
        <button onClick={() => navigate('/library')} className="h-10 px-4 rounded-lg bg-silver text-bg text-sm font-semibold">
          Вернуться в библиотеку
        </button>
      </div>
    )
  }

  return (
    <div className="h-screen flex flex-col bg-bg text-text overflow-hidden">
      <header className="relative z-30 h-16 bg-panel border-b border-border flex items-center justify-between gap-3 px-3 md:px-5 shrink-0">
        <div className="flex items-center gap-2 md:gap-4 min-w-0">
          <button
            type="button"
            onClick={() => navigate('/library')}
            className="w-9 h-9 rounded-lg border border-border text-muted hover:text-white hover:border-silver/40 transition flex items-center justify-center shrink-0"
            title="В библиотеку"
          >
            <ArrowLeftIcon className="w-4 h-4" />
          </button>
          <div className="min-w-0">
            <div className="text-sm font-semibold text-white truncate max-w-[42vw] md:max-w-[320px]">{model.name}</div>
            <div className="text-[10px] text-muted truncate">
              {activePartName ? `Деталь: ${activePartName}` : model.fileName} · {formatDate(model.createdAt)}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5 md:gap-2">
          <div className="hidden md:flex items-center gap-3 text-[11px] text-muted mr-2">
            <span className="inline-flex items-center gap-1"><EyeIcon className="w-3.5 h-3.5" />{model.counts.views}</span>
            <span className="inline-flex items-center gap-1"><DownloadIcon className="w-3.5 h-3.5" />{model.counts.downloads}</span>
            <span className="inline-flex items-center gap-1"><MessageIcon className="w-3.5 h-3.5" />{model.counts.comments}</span>
          </div>

          <button
            type="button"
            onClick={openShare}
            className="h-9 px-2.5 md:px-3 rounded-lg bg-silver text-bg text-xs font-semibold inline-flex items-center gap-1.5 hover:opacity-90 transition"
          >
            <LinkIcon className="w-4 h-4" />
            <span className="hidden md:inline">Ссылка клиенту</span>
          </button>
          <button
            type="button"
            onClick={() => setDownload({ open: true, kind: 'model' })}
            title="Скачать модель"
            className="w-9 h-9 rounded-lg border border-border text-muted hover:text-silver hover:border-silver/40 transition flex items-center justify-center"
          >
            <DownloadIcon className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => setDownload({ open: true, kind: 'card' })}
            title="Скачать техкарту"
            className="w-9 h-9 rounded-lg border border-border text-muted hover:text-silver hover:border-silver/40 transition hidden sm:flex items-center justify-center"
          >
            <RulerIcon className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => setDeleteOpen(true)}
            title="Удалить модель"
            className="w-9 h-9 rounded-lg border border-border text-muted hover:text-danger hover:border-danger/40 transition hidden sm:flex items-center justify-center"
          >
            <TrashIcon className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => setPanelOpen(true)}
            className="h-9 px-2.5 rounded-lg border border-border text-xs text-silver lg:hidden inline-flex items-center gap-1.5"
          >
            Панель
            {unresolvedCount > 0 && (
              <span className="min-w-[16px] h-4 px-1 rounded-full bg-danger text-white text-[9px] font-bold flex items-center justify-center">
                {unresolvedCount}
              </span>
            )}
          </button>
          <Logo compact className="ml-1" />
        </div>
      </header>

      <div className="flex-1 flex min-h-0 relative">
        <div className="flex-1 flex flex-col min-w-0 relative">
          <Viewport
            annotations={annotations}
            selectedAnnotationId={selectedComment?.id}
            onAnnotationClick={(point) => { setCommentPoint(point); setCommentOpen(true) }}
            onSelectAnnotation={handleSelectComment}
          />
          <PartSwitcher
            parts={parts}
            active={selectedPart}
            commentCounts={commentCounts}
            onChange={(partId) => { setSelectedPart(partId); setSelectedComment(null) }}
          />
          <ViewerDock canComment />
        </div>

        <aside className="hidden lg:flex w-[360px] shrink-0 bg-panel border-l border-border flex-col min-h-0">
          <PanelTabs tab={tab} setTab={setTab} commentsCount={annotations.filter((c) => !c.resolved && !c.hidden).length} />
          <div className="flex-1 min-h-0 overflow-y-auto">
            {tab === 'info' && (
              <ModelInfoPanel
                model={model}
                material={activeMaterial}
                stats={activeStats}
                meshCheck={activeMesh}
                partName={activePartName}
                onTogglePortfolio={togglePortfolio}
                onDownloadModel={() => setDownload({ open: true, kind: 'model' })}
                onDownloadCard={() => setDownload({ open: true, kind: 'card' })}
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
                onResolve={resolveComment}
                onDelete={setCommentToDelete}
                onReply={replyComment}
                onModerate={moderateComment}
                onStartComment={startComment}
                busyId={busyCommentId}
              />
            )}
            {tab === 'analytics' && (
              <AnalyticsPanel counts={model.counts} events={model.events} visitors={model.visitors} modelName={model.name} />
            )}
          </div>
        </aside>
      </div>

      {panelOpen && (
        <div className="fixed inset-0 z-[70] lg:hidden">
          <button type="button" aria-label="Закрыть панель" className="absolute inset-0 bg-black/70" onClick={() => setPanelOpen(false)} />
          <div className="absolute right-0 top-0 h-full w-[min(92vw,380px)] bg-panel border-l border-border flex flex-col shadow-2xl">
            <div className="h-14 px-4 flex items-center justify-between border-b border-border shrink-0">
              <span className="text-xs uppercase tracking-[0.16em] text-muted">
                {tab === 'comments' ? 'Правки' : tab === 'analytics' ? 'Аналитика' : 'Модель'}
              </span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => { setPanelOpen(false); setDeleteOpen(true) }}
                  title="Удалить модель"
                  className="w-9 h-9 rounded-lg border border-border text-muted hover:text-danger hover:border-danger/40 transition flex items-center justify-center"
                >
                  <TrashIcon className="w-4 h-4" />
                </button>
                <button type="button" onClick={() => setPanelOpen(false)} className="w-9 h-9 flex items-center justify-center text-muted hover:text-white">
                  <CloseIcon className="w-5 h-5" />
                </button>
              </div>
            </div>
            <PanelTabs tab={tab} setTab={setTab} commentsCount={annotations.filter((c) => !c.resolved && !c.hidden).length} />
            <div className="flex-1 min-h-0 overflow-y-auto">
              {tab === 'info' && (
                <ModelInfoPanel
                  model={model}
                  material={activeMaterial}
                  stats={activeStats}
                  meshCheck={activeMesh}
                  partName={activePartName}
                  onTogglePortfolio={togglePortfolio}
                  onDownloadModel={() => setDownload({ open: true, kind: 'model' })}
                  onDownloadCard={() => setDownload({ open: true, kind: 'card' })}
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
                  onResolve={resolveComment}
                  onDelete={setCommentToDelete}
                  onReply={replyComment}
                  onModerate={moderateComment}
                  onStartComment={startComment}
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

      <ShareModal
        open={share.open}
        onClose={() => setShare({ open: false, token: '' })}
        token={share.token}
        modelId={model.id}
        modelName={model.name}
        shareExpiresAt={model.shareExpiresAt}
        shareHasPassword={model.shareHasPassword}
        onShareSettings={(settings) => {
          setData((prev) => ({
            ...prev,
            model: {
              ...prev.model,
              shareExpiresAt: settings.shareExpiresAt ?? null,
              shareHasPassword: Boolean(settings.shareHasPassword),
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
        <div className="fixed bottom-24 inset-x-0 z-[80] flex flex-col items-center gap-2 px-4 pointer-events-none">
          {toast && (
            <div className="pointer-events-auto max-w-[min(92vw,440px)] text-xs text-silver bg-panel border border-border rounded-lg px-3.5 py-2 shadow-xl animate-fade-in inline-flex items-center gap-2">
              <CheckIcon className="w-3.5 h-3.5 text-emerald-300 shrink-0" />
              {toast}
            </div>
          )}
          {error && model && (
            <div className="pointer-events-auto max-w-[min(92vw,440px)] text-xs text-danger bg-panel border border-danger/40 rounded-lg pl-3.5 pr-2 py-2 shadow-xl animate-fade-in flex items-start gap-2">
              <span className="flex-1 text-left leading-relaxed">{error}</span>
              <button
                type="button"
                onClick={() => setError('')}
                aria-label="Скрыть ошибку"
                className="w-6 h-6 -mt-0.5 -mr-0.5 rounded-md text-danger/70 hover:text-danger hover:bg-danger/10 flex items-center justify-center transition-colors shrink-0"
              >
                <CloseIcon className="w-3.5 h-3.5" />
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
              active ? 'border-silver text-white bg-panelLight/40' : 'border-transparent text-muted hover:text-silver'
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
