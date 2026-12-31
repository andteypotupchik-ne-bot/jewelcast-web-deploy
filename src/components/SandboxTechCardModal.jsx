import { useCallback, useEffect, useRef, useState } from 'react'
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js'
import Modal from './ui/Modal'
import { analyzeGeometry, calculateWeight, checkMesh } from '../utils'
import { SANDBOX_COPY } from '../landingContent'
import { SANDBOX_MODEL_URL } from '../sandboxModel'
import { buildTechCardCanvas, downloadTechCardCanvas } from '../techCard'

function canvasToPreviewUrl(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(URL.createObjectURL(blob))
      else reject(new Error('Не удалось подготовить превью техкарты'))
    }, 'image/webp', 0.9)
  })
}

// Техкарта демо-модели на лендинге: строится в браузере тем же движком,
// что и в кабинете, и показывает выбранный металл, вес и четыре вида.
export default function SandboxTechCardModal({ open, onClose, material }) {
  const [format, setFormat] = useState('png')
  const [inkSaver, setInkSaver] = useState(false)
  const [status, setStatus] = useState('loading')
  const [error, setError] = useState('')
  const [actionError, setActionError] = useState('')
  const [previewUrl, setPreviewUrl] = useState('')
  const [downloading, setDownloading] = useState(false)
  const canvasRef = useRef(null)
  const modelRef = useRef(null)
  const previewUrlRef = useRef('')
  const requestRef = useRef(0)

  const loadModel = useCallback(async () => {
    if (modelRef.current) return modelRef.current
    const response = await fetch(SANDBOX_MODEL_URL)
    if (!response.ok) throw new Error(`Не удалось загрузить модель (${response.status})`)
    const buffer = await response.arrayBuffer()
    const geometry = new STLLoader().parse(buffer)
    modelRef.current = {
      geometry,
      stats: analyzeGeometry(geometry),
      meshCheck: checkMesh(geometry),
    }
    return modelRef.current
  }, [])

  useEffect(() => {
    if (!open) return undefined
    let cancelled = false
    const token = ++requestRef.current
    setStatus('loading')
    setError('')
    setActionError('')
    ;(async () => {
      try {
        const model = await loadModel()
        if (cancelled) return
        const weight = calculateWeight(model.stats.volume, material?.density || 10.4)
        const canvas = await buildTechCardCanvas({
          geometry: model.geometry,
          stats: model.stats,
          material,
          weight,
          modelTitle: 'JewelCast',
          fileName: 'test-model.stl',
          ownerName: 'JewelCast',
          dateStr: new Date().toLocaleDateString('ru-RU'),
          meshCheck: model.meshCheck,
          partsCount: 1,
          inkSaver,
        })
        if (cancelled || token !== requestRef.current) return
        const url = await canvasToPreviewUrl(canvas)
        if (cancelled || token !== requestRef.current) {
          URL.revokeObjectURL(url)
          return
        }
        if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current)
        previewUrlRef.current = url
        canvasRef.current = canvas
        setPreviewUrl(url)
        setStatus('ready')
      } catch (err) {
        if (cancelled || token !== requestRef.current) return
        console.warn('JewelCast sandbox tech card:', err)
        setError('Не удалось построить техкарту в этом браузере')
        setStatus('error')
      }
    })()
    return () => {
      cancelled = true
    }
  }, [open, inkSaver, material, loadModel])

  useEffect(() => () => {
    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current)
      previewUrlRef.current = ''
    }
    modelRef.current?.geometry?.dispose?.()
    modelRef.current = null
  }, [])

  const handleDownload = async () => {
    if (!canvasRef.current || downloading) return
    setDownloading(true)
    setActionError('')
    try {
      await downloadTechCardCanvas(canvasRef.current, 'JewelCast', format)
    } catch (err) {
      console.warn('JewelCast sandbox tech card download:', err)
      setActionError('Не удалось сохранить техкарту')
    } finally {
      setDownloading(false)
    }
  }

  const busy = status === 'loading'
  const ready = status === 'ready'

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={SANDBOX_COPY.techCardTitle}
      subtitle={SANDBOX_COPY.techCardSubtitle}
      width="max-w-3xl"
      busy={busy}
      footer={(
        <div className="flex flex-col gap-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1.5" role="group" aria-label={SANDBOX_COPY.techCardFormatLabel}>
              {[
                { id: 'png', label: 'PNG' },
                { id: 'pdf', label: 'PDF' },
              ].map((item) => {
                const active = format === item.id
                return (
                  <button
                    key={item.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setFormat(item.id)}
                    className={`min-h-11 px-4 rounded-lg border text-xs font-semibold transition ${
                      active
                        ? 'border-silver/70 bg-silver/15 text-white'
                        : 'border-border bg-bg/40 text-silver hover:border-silver/50'
                    }`}
                  >
                    {item.label}
                  </button>
                )
              })}
            </div>
            <label className="min-h-11 inline-flex items-center gap-2 rounded-lg border border-border bg-bg/40 px-3 text-xs text-silver cursor-pointer">
              <input
                type="checkbox"
                checked={inkSaver}
                onChange={(event) => setInkSaver(event.target.checked)}
                className="h-4 w-4 accent-[#c0c5ce]"
              />
              {SANDBOX_COPY.techCardInkSaver}
            </label>
            <button
              type="button"
              onClick={handleDownload}
              disabled={!ready || downloading}
              className="min-h-11 flex-1 basis-full sm:basis-auto sm:ml-auto min-w-[150px] rounded-lg bg-silver px-4 text-sm font-semibold text-bg hover:opacity-90 transition disabled:opacity-40 disabled:cursor-not-allowed inline-flex items-center justify-center gap-2"
            >
              {downloading ? 'Сохраняем…' : `Скачать ${format.toUpperCase()}`}
            </button>
          </div>
          {actionError && (
            <p role="alert" className="text-xs text-danger">{actionError}</p>
          )}
        </div>
      )}
    >
      <div className="relative overflow-hidden rounded-xl border border-border bg-white">
        {previewUrl && !busy && status !== 'error' && (
          <img
            src={previewUrl}
            alt={SANDBOX_COPY.techCardAlt}
            className="block h-auto w-full"
            draggable="false"
          />
        )}
        {busy && (
          <div className="flex aspect-[3508/2480] flex-col items-center justify-center gap-3 px-4 text-center" role="status">
            <span className="inline-block h-5 w-5 rounded-full border-2 border-muted/30 border-t-silver animate-spin" aria-hidden="true" />
            <span className="text-xs text-muted">{SANDBOX_COPY.techCardLoading}</span>
          </div>
        )}
        {status === 'error' && (
          <div className="flex aspect-[3508/2480] flex-col items-center justify-center gap-3 px-4 text-center" role="alert">
            <div className="text-sm font-semibold text-white">{error}</div>
            <p className="max-w-sm text-xs leading-relaxed text-muted">{SANDBOX_COPY.techCardErrorHint}</p>
          </div>
        )}
      </div>
      <p className="mt-2.5 text-[11px] leading-relaxed text-muted">
        {SANDBOX_COPY.techCardFootnote}
      </p>
    </Modal>
  )
}
