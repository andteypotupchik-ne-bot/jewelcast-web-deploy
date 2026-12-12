import { useCallback, useEffect, useMemo, useState } from 'react'
import { useParams, Link } from 'react-router-dom'
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader'
import { useStore } from '../store'
import { api, getVisitorId } from '../api'
import Viewport from '../components/Viewport'
import Logo from '../components/ui/Logo'
import Modal from '../components/ui/Modal'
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
} from '../components/ui/icons'

const TABS = [
  { id: 'info', label: 'Модель', icon: HomeIcon },
  { id: 'comments', label: 'Правки', icon: MessageIcon },
]

export default function PublicViewer() {
  const { token } = useParams()
  const setModel = useStore((s) => s.setModel)
  const clearModel = useStore((s) => s.clearModel)
  const clearMeasurements = useStore((s) => s.clearMeasurements)
  const setActiveTool = useStore((s) => s.setActiveTool)
  const setIsExporting = useStore((s) => s.setIsExporting)
  const setExportShrink = useStore((s) => s.setExportShrink)
  const setClippingEnabled = useStore((s) => s.setClippingEnabled)
  const activeMaterialId = useStore((s) => s.activeMaterialId)
  const materials = useStore((s) => s.materials)
  const activeMaterial = materials.find((m) => m.id === activeMaterialId)

  const [state, setState] = useState('loading')
  const [meta, setMeta] = useState(null)
  const [comments, setComments] = useState([])
  const [selectedPart, setSelectedPart] = useState('assembly')
  const [tab, setTab] = useState('info')
  const [panelOpen, setPanelOpen] = useState(false)
  const [download, setDownload] = useState({ open: false, kind: 'model' })
  const [downloading, setDownloading] = useState(false)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [commentPoint, setCommentPoint] = useState(null)
  const [commentOpen, setCommentOpen] = useState(false)
  const [savingComment, setSavingComment] = useState(false)
  const [selectedComment, setSelectedComment] = useState(null)
  const [error, setError] = useState('')
  const [toast, setToast] = useState('')

  const visitorLabel = meta?.visitor?.label || ''
  const model = meta?.model
  const parts = model?.parts || []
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
    try {
      const result = await api.publicMeta(token)
      if (result.deleted) {
        setState('deleted')
        setMeta(result)
        setError('')
        return
      }
      setMeta(result)
      setComments(result.model.comments || [])
      setError('')
      setState('ready')
    } catch (err) {
      setError(err.message || 'Ссылка недействительна')
      setState(err.status === 404 ? 'missing' : 'error')
    }
  }, [token])

  useEffect(() => {
    setState('loading')
    setMeta(null)
    setComments([])
    setSelectedPart('assembly')
    setSelectedComment(null)
    setError('')
    load()
  }, [load])

  useEffect(() => {
    if (!model?.fileUrl) return
    const part = selectedPart === 'assembly' ? null : (model.parts || []).find((item) => item.id === selectedPart)
    const url = part
      ? `/api/public/${token}/model?part=${encodeURIComponent(part.id)}`
      : model.fileUrl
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
  }, [model?.fileUrl, selectedPart, token])

  useEffect(() => {
    if (!toast) return
    const timer = setTimeout(() => setToast(''), 3000)
    return () => clearTimeout(timer)
  }, [toast])

  const annotations = activeComments
  const unresolvedCount = annotations.filter((comment) => !comment.resolved).length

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

  const downloadModel = async ({ shrinkPct }) => {
    setDownloading(true)
    try {
      const partQuery = selectedPart === 'assembly' ? '' : `?part=${encodeURIComponent(selectedPart)}`
      const response = await fetch(`/api/public/${token}/model${partQuery}`, {
        credentials: 'include',
        headers: { 'x-visitor-id': getVisitorId() },
      })
      if (!response.ok) throw new Error('Не удалось скачать модель')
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
      await api.publicEvent(token, { type: 'download-model', shrinkPct }).catch(() => {})
      setDownload({ open: false, kind: 'model' })
      setToast('Модель скачана')
    } catch (err) {
      setError(err.message || 'Ошибка скачивания')
    } finally {
      setDownloading(false)
    }
  }

  const downloadCard = ({ shrinkPct }) => {
    setExportShrink(shrinkPct)
    setIsExporting(true)
    setDownload({ open: false, kind: 'card' })
    api.publicEvent(token, { type: 'download-card', shrinkPct }).catch(() => {})
    setToast('Готовим техкарту — файл скачается автоматически')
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
      <div className="h-screen flex flex-col items-center justify-center gap-4 bg-bg text-muted">
        <Logo />
        <Spinner className="w-6 h-6" />
        <div className="text-xs">Открываем модель…</div>
      </div>
    )
  }

  if (state === 'deleted') {
    return (
      <div className="min-h-screen bg-bg text-text flex flex-col">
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

  if (state === 'missing' || state === 'error') {
    return (
      <div className="min-h-screen bg-bg text-text flex flex-col">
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

  return (
    <div className="h-screen flex flex-col bg-bg text-text overflow-hidden">
      <header className="relative z-30 h-16 bg-panel border-b border-border flex items-center justify-between gap-3 px-3 md:px-5 shrink-0">
        <div className="flex items-center gap-3 md:gap-4 min-w-0">
          <Logo compact />
          <div className="hidden sm:block h-6 w-px bg-border" />
          <div className="min-w-0">
            <div className="text-sm font-semibold text-white truncate max-w-[40vw] md:max-w-[380px]">{model.name}</div>
            <div className="text-[10px] text-muted truncate">
              {activePartName ? `Деталь: ${activePartName}` : model.ownerName ? `Дизайнер: ${model.ownerName}` : 'Просмотр модели'}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5 md:gap-2">
          <button
            type="button"
            onClick={() => setDownload({ open: true, kind: 'model' })}
            className="h-9 px-2.5 md:px-3 rounded-lg bg-silver text-bg text-xs font-semibold inline-flex items-center gap-1.5 hover:opacity-90 transition"
          >
            <DownloadIcon className="w-4 h-4" />
            <span className="hidden md:inline">Скачать модель</span>
            <span className="md:hidden">STL</span>
          </button>
          <button
            type="button"
            onClick={() => setDownload({ open: true, kind: 'card' })}
            title="Скачать техкарту"
            className="w-9 h-9 rounded-lg border border-border text-muted hover:text-silver hover:border-silver/40 transition flex items-center justify-center"
          >
            <RulerIcon className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => setDeleteOpen(true)}
            title="Удалить модель у себя"
            className="w-9 h-9 rounded-lg border border-border text-muted hover:text-danger hover:border-danger/40 transition flex items-center justify-center"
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
        </div>
      </header>

      <div className="flex-1 flex min-h-0 relative">
        <div className="flex-1 flex flex-col min-w-0 relative">
          <Viewport
            annotations={annotations}
            selectedAnnotationId={selectedComment?.id}
            onAnnotationClick={(point) => { setCommentPoint(point); setCommentOpen(true) }}
            onSelectAnnotation={(comment) => { setSelectedComment(comment); setTab('comments'); setPanelOpen(true) }}
          />
          <PartSwitcher
            parts={parts}
            active={selectedPart}
            commentCounts={commentCounts}
            onChange={(partId) => { setSelectedPart(partId); setSelectedComment(null) }}
          />
          <ViewerDock canComment />
          <div className="absolute top-4 left-4 z-10 pointer-events-none">
            <div className="bg-panel/80 backdrop-blur border border-border rounded-lg px-3 py-1.5 text-[10px] text-muted inline-flex items-center gap-1.5">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0" />
              <span className="text-silver/90 font-medium">{visitorLabel || 'Гость'}</span>
              <span className="text-muted/60">·</span>
              <span>правки точками на модели</span>
            </div>
          </div>
        </div>

        <aside className="hidden lg:flex w-[360px] shrink-0 bg-panel border-l border-border flex-col min-h-0">
          <PanelTabs tab={tab} setTab={setTab} commentsCount={unresolvedCount} />
          <div className="flex-1 min-h-0 overflow-y-auto">
            {tab === 'info' && (
              <ModelInfoPanel
                model={model}
                material={activeMaterial}
                stats={activeStats}
                meshCheck={activeMesh}
                partName={activePartName}
                onDownloadModel={() => setDownload({ open: true, kind: 'model' })}
                onDownloadCard={() => setDownload({ open: true, kind: 'card' })}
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
                onStartComment={startComment}
              />
            )}
          </div>
          <div className="px-4 py-3 border-t border-border text-[10px] text-muted flex items-center justify-between">
            <span>Без регистрации</span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
              Живая ссылка
            </span>
          </div>
        </aside>
      </div>

      {panelOpen && (
        <div className="fixed inset-0 z-[70] lg:hidden">
          <button type="button" aria-label="Закрыть панель" className="absolute inset-0 bg-black/70" onClick={() => setPanelOpen(false)} />
          <div className="absolute right-0 top-0 h-full w-[min(92vw,380px)] bg-panel border-l border-border flex flex-col shadow-2xl">
            <div className="h-14 px-4 flex items-center justify-between border-b border-border shrink-0">
              <span className="text-xs uppercase tracking-[0.16em] text-muted">
                {tab === 'comments' ? 'Правки' : 'Модель'}
              </span>
              <button type="button" onClick={() => setPanelOpen(false)} className="text-muted hover:text-white">
                <CloseIcon className="w-5 h-5" />
              </button>
            </div>
            <PanelTabs tab={tab} setTab={setTab} commentsCount={unresolvedCount} />
            <div className="flex-1 min-h-0 overflow-y-auto">
              {tab === 'info' && (
                <ModelInfoPanel
                  model={model}
                  material={activeMaterial}
                  stats={activeStats}
                  meshCheck={activeMesh}
                  partName={activePartName}
                  onDownloadModel={() => setDownload({ open: true, kind: 'model' })}
                  onDownloadCard={() => setDownload({ open: true, kind: 'card' })}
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
                  onStartComment={startComment}
                />
              )}
            </div>
          </div>
        </div>
      )}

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

      {(toast || error) && (
        <div className="fixed bottom-24 inset-x-0 z-[80] flex flex-col items-center gap-2 px-4 pointer-events-none">
          {toast && (
            <div className="pointer-events-auto max-w-[min(92vw,440px)] text-xs text-silver bg-panel border border-border rounded-lg px-3.5 py-2 shadow-xl animate-fade-in inline-flex items-center gap-2">
              <CheckIcon className="w-3.5 h-3.5 text-emerald-300 shrink-0" />
              {toast}
            </div>
          )}
          {error && (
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

function PublicHeader({ minimal }) {
  return (
    <header className="h-16 border-b border-border flex items-center justify-between px-4 md:px-6">
      <Logo compact />
      {!minimal && <span className="text-[10px] uppercase tracking-[0.18em] text-muted">Просмотр модели</span>}
    </header>
  )
}

function PanelTabs({ tab, setTab, commentsCount = 0 }) {
  return (
    <div className="grid grid-cols-2 border-b border-border shrink-0">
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
              <span className="text-[10px] px-1.5 rounded bg-[#ff453a]/15 text-[#ff453a]">{commentsCount}</span>
            )}
          </button>
        )
      })}
    </div>
  )
}
