import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { MATERIALS, DEFAULT_MATERIAL_ID } from '../materials'
import { calculateWeight } from '../utils'
import { SANDBOX_COPY } from '../landingContent'
import {
  SANDBOX_FRAME_COUNT,
  SANDBOX_FRAME_HEIGHT,
  SANDBOX_FRAME_WIDTH,
  SANDBOX_METAL_IDS,
  SANDBOX_POSTER_URL,
  normalizeSandboxFrame,
  sandboxFrameAngleDeg,
  sandboxFrameUrl,
} from '../sandboxModel'
import { RulerIcon } from './ui/icons'
import SandboxTechCardModal from './SandboxTechCardModal'
import { createSandboxEngine } from './sandbox/engine'

const ROTATE_STEP = Math.PI / 12 // 15°
const MAX_SANDBOX_EDITS = 12

const frameImageCache = new Map()

function loadFrameImage(index) {
  if (!frameImageCache.has(index)) {
    const promise = new Promise((resolve, reject) => {
      const image = new Image()
      image.decoding = 'async'
      image.onload = () => resolve(image)
      image.onerror = () => {
        frameImageCache.delete(index)
        reject(new Error('Не удалось загрузить 2D-кадр'))
      }
      image.src = sandboxFrameUrl(index)
    })
    frameImageCache.set(index, promise)
  }
  return frameImageCache.get(index)
}

function seededRandom(seed) {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let value = Math.imul(state ^ (state >>> 15), 1 | state)
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296
  }
}

function TrapIcon() {
  return (
    <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="4.5" y="10.5" width="15" height="10" rx="2" />
      <path d="M8 10.5V7.5a4 4 0 0 1 8 0v3" />
    </svg>
  )
}

function RotateIcon({ direction = 'right' }) {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {direction === 'left'
        ? <path d="M15 6l-6 6 6 6" />
        : <path d="M9 6l6 6-6 6" />}
    </svg>
  )
}

function CloseIcon() {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
      <path d="M6 6l12 12M18 6L6 18" />
    </svg>
  )
}

function MarkerDot() {
  return (
    <span className="inline-block h-3 w-3 rounded-full border-2 border-white bg-[#ff453a]" aria-hidden="true" />
  )
}

function Sandbox3DStage({ metal, editMode, edits, onPick, onVolume, onStatus, apiRef }) {
  const containerRef = useRef(null)
  const [status, setStatus] = useState('loading')
  const [retryKey, setRetryKey] = useState(0)
  const latest = useRef({ metal, editMode, edits, onPick, onVolume, onStatus })
  latest.current = { metal, editMode, edits, onPick, onVolume, onStatus }

  useEffect(() => {
    const container = containerRef.current
    if (!container) return undefined
    let cancelled = false
    let controller = null
    setStatus('loading')
    latest.current.onStatus?.('loading')
    createSandboxEngine({
      container,
      metal: latest.current.metal,
      onPick: (hit) => latest.current.onPick?.(hit),
    }).then((engine) => {
      if (cancelled) {
        engine.dispose()
        return
      }
      controller = engine
      apiRef.current = engine
      engine.setEditMode(latest.current.editMode)
      engine.setMarkers(latest.current.edits)
      engine.setMetal(latest.current.metal)
      latest.current.onVolume?.(engine.volume)
      setStatus('ready')
      latest.current.onStatus?.('ready')
    }).catch((error) => {
      if (cancelled) return
      console.warn('JewelCast sandbox 3D:', error)
      setStatus('error')
      latest.current.onStatus?.('error')
    })
    return () => {
      cancelled = true
      if (controller) {
        if (apiRef.current === controller) apiRef.current = null
        controller.dispose()
        controller = null
      }
    }
  }, [apiRef, retryKey])

  useEffect(() => {
    if (status !== 'ready') return
    apiRef.current?.setMetal(metal)
  }, [apiRef, metal, status])

  useEffect(() => {
    if (status !== 'ready') return
    apiRef.current?.setEditMode(editMode)
  }, [apiRef, editMode, status])

  useEffect(() => {
    if (status !== 'ready') return
    apiRef.current?.setMarkers(edits)
  }, [apiRef, edits, status])

  return (
    <>
      <img
        src={SANDBOX_POSTER_URL}
        alt=""
        aria-hidden="true"
        width={SANDBOX_FRAME_WIDTH}
        height={SANDBOX_FRAME_HEIGHT}
        className="absolute inset-0 h-full w-full object-cover"
        draggable="false"
      />
      <div ref={containerRef} className="absolute inset-0 z-10" />
      {status === 'loading' && (
        <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center bg-[#0d0d11]/55 px-4" role="status">
          <div className="brand-glass flex items-center gap-2.5 rounded-xl border border-border bg-panel/95 px-3.5 py-2.5 text-xs text-silver shadow-xl">
            <span className="inline-block h-4 w-4 rounded-full border-2 border-silver/30 border-t-silver animate-spin" aria-hidden="true" />
            Загружаем 3D-модель…
          </div>
        </div>
      )}
      {status === 'error' && (
        <div className="absolute inset-0 z-20 flex items-center justify-center bg-[#0d0d11]/80 px-4">
          <div role="alert" className="brand-glass max-w-xs rounded-xl border border-border bg-panel/95 px-4 py-3.5 text-center text-xs text-silver shadow-xl">
            <div className="font-semibold text-white">3D-просмотр недоступен в этом браузере</div>
            <p className="mt-1.5 leading-relaxed text-muted">
              Включите защищённый 2D-режим — 2D-кадры работают и без WebGL.
            </p>
            <button
              type="button"
              onClick={() => setRetryKey((value) => value + 1)}
              className="mt-3 min-h-11 rounded-lg border border-border px-4 text-xs text-silver hover:border-silver/50 transition"
            >
              Повторить
            </button>
          </div>
        </div>
      )}
    </>
  )
}

function SandboxFrames2D({ frameIndex, onFrameChange, editMode, edits, onPick }) {
  const canvasRef = useRef(null)
  const noiseCanvasRef = useRef(null)
  const sessionSeedRef = useRef(Math.floor(Math.random() * 0xffffffff))
  const dragRef = useRef(null)
  const [frameImage, setFrameImage] = useState(null)
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let cancelled = false
    setFailed(false)
    setFrameImage(null)
    loadFrameImage(frameIndex).then((image) => {
      if (!cancelled) setFrameImage(image)
    }).catch(() => {
      if (!cancelled) {
        setFrameImage(null)
        setFailed(true)
      }
    })
    return () => {
      cancelled = true
    }
  }, [frameIndex, attempt])

  useEffect(() => {
    if (!frameImage) return undefined
    const timer = window.setTimeout(() => {
      for (const delta of [1, -1, 2]) {
        loadFrameImage(normalizeSandboxFrame(frameIndex + delta)).catch(() => {})
      }
    }, 100)
    return () => window.clearTimeout(timer)
  }, [frameImage, frameIndex])

  const drawFrame = useCallback(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    const width = canvas.width
    const height = canvas.height
    ctx.clearRect(0, 0, width, height)
    if (!frameImage) return
    const rnd = seededRandom((sessionSeedRef.current ^ Math.imul(frameIndex + 1, 2654435761)) >>> 0)
    // Лёгкий сдвиг и наклон кадра на сессию — как в защищённом 2D-просмотре.
    ctx.save()
    ctx.translate(width / 2 + (rnd() - 0.5) * 3.6, height / 2 + (rnd() - 0.5) * 3.6)
    ctx.rotate((rnd() - 0.5) * 0.008)
    ctx.scale(1.025, 1.025)
    ctx.drawImage(frameImage, -width / 2, -height / 2, width, height)
    ctx.restore()

    let noise = noiseCanvasRef.current
    if (!noise) {
      noise = document.createElement('canvas')
      noise.width = 240
      noise.height = 180
      const noiseCtx = noise.getContext('2d')
      if (noiseCtx) {
        const data = noiseCtx.createImageData(noise.width, noise.height)
        const noiseRnd = seededRandom(sessionSeedRef.current ^ 0x51ed270b)
        for (let i = 0; i < data.data.length; i += 4) {
          const value = Math.floor(noiseRnd() * 256)
          data.data[i] = value
          data.data[i + 1] = value
          data.data[i + 2] = value
          data.data[i + 3] = 255
        }
        noiseCtx.putImageData(data, 0, 0)
        noiseCanvasRef.current = noise
      }
    }
    if (noise) {
      ctx.save()
      ctx.globalCompositeOperation = 'source-atop'
      ctx.globalAlpha = 0.05 + rnd() * 0.025
      ctx.imageSmoothingEnabled = false
      ctx.drawImage(noise, 0, 0, width, height)
      ctx.restore()
    }
    ctx.save()
    ctx.globalAlpha = 0.08
    ctx.fillStyle = '#ffffff'
    ctx.font = '700 17px Arial, sans-serif'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.translate(width / 2, height / 2)
    ctx.rotate(-Math.PI / 7)
    ctx.fillText('JewelCast · защищённый 2D-режим · не для копирования', 0, 0)
    ctx.restore()
  }, [frameImage, frameIndex])

  useEffect(() => {
    drawFrame()
  }, [drawFrame])

  const handlePointerDown = (event) => {
    if (!event.isPrimary) {
      dragRef.current = null
      return
    }
    dragRef.current = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      startFrame: frameIndex,
      moved: false,
    }
    try {
      event.currentTarget.setPointerCapture(event.pointerId)
    } catch {
      // захват указателя может быть недоступен
    }
  }

  const handlePointerMove = (event) => {
    const drag = dragRef.current
    if (!drag || drag.id !== event.pointerId) return
    const dx = event.clientX - drag.x
    if (!drag.moved && Math.abs(dx) < 14) return
    drag.moved = true
    const steps = Math.trunc(dx / 26)
    const next = normalizeSandboxFrame(drag.startFrame - steps)
    if (next !== frameIndex) onFrameChange(next)
  }

  const finishPointer = (event, cancelled) => {
    const drag = dragRef.current
    dragRef.current = null
    if (!drag || drag.id !== event.pointerId) return
    try {
      event.currentTarget.releasePointerCapture(event.pointerId)
    } catch {
      // ignore
    }
    if (cancelled) return
    const moved = drag.moved || Math.hypot(event.clientX - drag.x, event.clientY - drag.y) > 8
    if (moved || !editMode || !onPick) return
    const rect = event.currentTarget.getBoundingClientRect()
    if (!rect.width || !rect.height) return
    const u = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width))
    const v = Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height))
    onPick({ u, v })
  }

  const frameMarkers = edits
    .map((edit, index) => ({ edit, number: index + 1 }))
    .filter(({ edit }) => edit.mode === '2d' && edit.frame === frameIndex)

  return (
    <div className="absolute inset-0 z-10">
      <canvas
        ref={canvasRef}
        width={SANDBOX_FRAME_WIDTH}
        height={SANDBOX_FRAME_HEIGHT}
        className={`block h-full w-full touch-pan-y select-none ${editMode ? 'cursor-crosshair' : ''}`}
        role="img"
        aria-label={`Защищённый 2D-кадр ${frameIndex + 1} из ${SANDBOX_FRAME_COUNT}`}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={(event) => finishPointer(event, false)}
        onPointerCancel={(event) => finishPointer(event, true)}
      />
      {frameMarkers.map(({ edit, number }) => (
        <span
          key={edit.id}
          className="pointer-events-none absolute z-20 flex h-6 w-6 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border-2 border-white bg-[#ff453a] text-[11px] font-bold text-white shadow-lg"
          style={{ left: `${edit.u * 100}%`, top: `${edit.v * 100}%` }}
          aria-hidden="true"
        >
          {number}
        </span>
      ))}
      {!frameImage && !failed && (
        <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center bg-[#0d0d11]/55 px-4" role="status">
          <div className="brand-glass flex items-center gap-2.5 rounded-xl border border-border bg-panel/95 px-3.5 py-2.5 text-xs text-silver shadow-xl">
            <span className="inline-block h-4 w-4 rounded-full border-2 border-silver/30 border-t-silver animate-spin" aria-hidden="true" />
            Загружаем 2D-кадр…
          </div>
        </div>
      )}
      {failed && (
        <div className="absolute inset-0 z-20 flex items-center justify-center bg-[#0d0d11]/80 px-4">
          <div role="alert" className="brand-glass max-w-xs rounded-xl border border-border bg-panel/95 px-4 py-3.5 text-center text-xs text-silver shadow-xl">
            <div className="font-semibold text-white">Не удалось загрузить 2D-кадр</div>
            <button
              type="button"
              onClick={() => setAttempt((value) => value + 1)}
              className="mt-3 min-h-11 rounded-lg border border-border px-4 text-xs text-silver hover:border-silver/50 transition"
            >
              Повторить
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

export default function LandingSandbox() {
  const [metalId, setMetalId] = useState(DEFAULT_MATERIAL_ID)
  const [protectedMode, setProtectedMode] = useState(false)
  const [editMode, setEditMode] = useState(false)
  const [edits, setEdits] = useState([])
  const [volume, setVolume] = useState(null)
  const [viewer3dStatus, setViewer3dStatus] = useState('loading')
  const [frameIndex, setFrameIndex] = useState(0)
  const [cardOpen, setCardOpen] = useState(false)
  const nextIdRef = useRef(1)
  const viewerApiRef = useRef(null)

  const sandboxMetals = useMemo(
    () => SANDBOX_METAL_IDS.map((id) => MATERIALS.find((item) => item.id === id)).filter(Boolean),
    [],
  )
  const material = useMemo(
    () => MATERIALS.find((item) => item.id === metalId) || MATERIALS[0],
    [metalId],
  )
  const weight = volume != null ? calculateWeight(volume, material.density) : null
  const edits3d = useMemo(
    () => edits.filter((edit) => edit.mode === '3d' && Array.isArray(edit.position)),
    [edits],
  )

  const add3dEdit = useCallback(({ position }) => {
    setEdits((list) => {
      if (list.length >= MAX_SANDBOX_EDITS || !Array.isArray(position)) return list
      return [...list, { id: nextIdRef.current++, mode: '3d', position, text: '' }]
    })
  }, [])

  const add2dEdit = useCallback(({ u, v }) => {
    setEdits((list) => {
      if (list.length >= MAX_SANDBOX_EDITS) return list
      return [...list, {
        id: nextIdRef.current++,
        mode: '2d',
        frame: frameIndex,
        u: Math.min(1, Math.max(0, u)),
        v: Math.min(1, Math.max(0, v)),
        text: '',
      }]
    })
  }, [frameIndex])

  const updateEditText = useCallback((id, text) => {
    setEdits((list) => list.map((edit) => (edit.id === id ? { ...edit, text } : edit)))
  }, [])

  const removeEdit = useCallback((id) => {
    setEdits((list) => list.filter((edit) => edit.id !== id))
  }, [])

  const clearEdits = useCallback(() => {
    setEdits([])
  }, [])

  const rotate3d = useCallback((delta) => {
    viewerApiRef.current?.rotateBy(delta)
  }, [])
  const reset3dView = useCallback(() => {
    viewerApiRef.current?.resetView()
  }, [])

  const setFrame = useCallback((next) => {
    setFrameIndex(normalizeSandboxFrame(next))
  }, [])

  // В защищённом 2D-режиме показываются только 2D-кадры модели JewelCast в серебре 925:
  // 3D-движок размонтируется, металл и вес не передаются.
  const toggleProtectedMode = () => {
    const next = !protectedMode
    setProtectedMode(next)
    if (next) setMetalId(DEFAULT_MATERIAL_ID)
  }

  const editHint = protectedMode
    ? (editMode ? SANDBOX_COPY.edit2dHint : SANDBOX_COPY.mode2dHint)
    : (editMode ? SANDBOX_COPY.edit3dHint : SANDBOX_COPY.mode3dHint)

  return (
    <section
      aria-labelledby="sandbox-heading"
      className="brand-glass rounded-2xl border border-border bg-panel/80 p-3 sm:p-4"
    >
      <p className="sr-only">
        {SANDBOX_COPY.title}. {SANDBOX_COPY.features.join('. ')}.
      </p>
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="text-[10px] sm:text-[11px] uppercase tracking-[0.14em] sm:tracking-[0.16em] leading-tight text-muted">{SANDBOX_COPY.kicker}</div>
          <h2 id="sandbox-heading" className="mt-0.5 truncate text-sm font-semibold leading-tight text-white">
            {SANDBOX_COPY.shortTitle}
          </h2>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={protectedMode}
          aria-label={`${SANDBOX_COPY.protectionLabel}: показывать 2D-кадры вместо 3D-модели`}
          onClick={toggleProtectedMode}
          className={`min-h-11 shrink-0 rounded-xl border px-2.5 inline-flex items-center gap-2 text-[11px] font-semibold transition ${
            protectedMode
              ? 'border-silver/60 bg-silver/15 text-white'
              : 'border-border bg-bg/40 text-silver hover:border-silver/40'
          }`}
        >
          <TrapIcon />
          <span className="whitespace-nowrap">2D-защита</span>
          <span
            className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors ${
              protectedMode ? 'border-silver/60 bg-silver/35' : 'border-border bg-panelLight'
            }`}
            aria-hidden="true"
          >
            <span
              className={`absolute left-0.5 h-3.5 w-3.5 rounded-full bg-silver transition-transform ${
                protectedMode ? 'translate-x-4' : 'translate-x-0'
              }`}
            />
          </span>
        </button>
      </div>

      <div className="relative mt-2.5 aspect-[4/3] overflow-hidden rounded-xl border border-border bg-[#0d0d11]">
        <div
          className="pointer-events-none absolute left-2 top-2 z-30 max-w-[calc(100%-16px)] truncate rounded-lg border border-border/80 bg-panel/85 px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-silver backdrop-blur"
          aria-live="polite"
        >
          {protectedMode ? '2D-кадры · без 3D и STL' : `3D · ${material.name}`}
        </div>
        {protectedMode ? (
          <SandboxFrames2D
            frameIndex={frameIndex}
            onFrameChange={setFrame}
            editMode={editMode}
            edits={edits}
            onPick={add2dEdit}
          />
        ) : (
          <Sandbox3DStage
            metal={material}
            editMode={editMode}
            edits={edits3d}
            onPick={add3dEdit}
            onVolume={setVolume}
            onStatus={setViewer3dStatus}
            apiRef={viewerApiRef}
          />
        )}
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-2">
        {protectedMode ? (
          <>
            <button
              type="button"
              onClick={() => setFrame(frameIndex - 1)}
              aria-label="Предыдущий 2D-кадр"
              className="inline-flex h-11 w-11 min-h-11 min-w-11 items-center justify-center rounded-lg border border-border text-silver hover:border-silver/50 transition"
            >
              <RotateIcon direction="left" />
            </button>
            <label className="sr-only" htmlFor="sandbox-frame-range">Поворот 2D-кадра</label>
            <input
              id="sandbox-frame-range"
              type="range"
              min="0"
              max={SANDBOX_FRAME_COUNT - 1}
              step="1"
              value={frameIndex}
              onChange={(event) => setFrame(Number(event.target.value))}
              className="h-11 min-w-[96px] flex-1 accent-[#c0c5ce]"
            />
            <button
              type="button"
              onClick={() => setFrame(frameIndex + 1)}
              aria-label="Следующий 2D-кадр"
              className="inline-flex h-11 w-11 min-h-11 min-w-11 items-center justify-center rounded-lg border border-border text-silver hover:border-silver/50 transition"
            >
              <RotateIcon direction="right" />
            </button>
            <span className="ml-auto text-[11px] tabular-nums text-muted whitespace-nowrap">
              Кадр {frameIndex + 1}/{SANDBOX_FRAME_COUNT} · {sandboxFrameAngleDeg(frameIndex)}°
            </span>
          </>
        ) : (
          <>
            <button
              type="button"
              onClick={() => rotate3d(-ROTATE_STEP)}
              disabled={viewer3dStatus !== 'ready'}
              aria-label="Повернуть модель влево"
              className="inline-flex h-11 w-11 min-h-11 min-w-11 items-center justify-center rounded-lg border border-border text-silver hover:border-silver/50 transition disabled:opacity-40"
            >
              <RotateIcon direction="left" />
            </button>
            <button
              type="button"
              onClick={() => rotate3d(ROTATE_STEP)}
              disabled={viewer3dStatus !== 'ready'}
              aria-label="Повернуть модель вправо"
              className="inline-flex h-11 w-11 min-h-11 min-w-11 items-center justify-center rounded-lg border border-border text-silver hover:border-silver/50 transition disabled:opacity-40"
            >
              <RotateIcon direction="right" />
            </button>
            <button
              type="button"
              onClick={reset3dView}
              disabled={viewer3dStatus !== 'ready'}
              className="min-h-11 rounded-lg border border-border px-3 text-xs text-silver hover:border-silver/50 transition disabled:opacity-40"
            >
              Сбросить ракурс
            </button>
          </>
        )}
        <button
          type="button"
          aria-pressed={editMode}
          onClick={() => setEditMode((value) => !value)}
          className={`ml-auto min-h-11 rounded-lg border px-3 inline-flex items-center gap-2 text-xs font-semibold transition ${
            editMode
              ? 'border-[#ff453a]/70 bg-[#ff453a]/15 text-white'
              : 'border-border bg-bg/40 text-silver hover:border-silver/50'
          }`}
        >
          <MarkerDot />
          {SANDBOX_COPY.editLabel}
        </button>
      </div>
      <p className="mt-1.5 text-[11px] leading-snug text-muted" aria-live="polite">{editHint}</p>

      <div className="mt-2.5 flex items-baseline justify-between gap-2">
        <span className="text-[10px] uppercase tracking-wider text-muted">{SANDBOX_COPY.metalLabel}</span>
        <span
          className="text-xs font-semibold text-white tabular-nums"
          title={protectedMode ? 'В защищённом 2D-режиме геометрия и вес не передаются' : 'Оценка по объёму металлической части модели и плотности сплава'}
        >
          {protectedMode
            ? <span className="font-normal text-muted">{SANDBOX_COPY.weightHidden2d}</span>
            : weight != null
              ? `≈ ${weight.toFixed(2)} г`
              : '…'}
        </span>
      </div>
      <div className="mt-1.5 flex flex-wrap gap-1.5" role="group" aria-label={SANDBOX_COPY.metalLabel}>
        {sandboxMetals.map((item) => {
          const active = item.id === metalId
          return (
            <button
              key={item.id}
              type="button"
              disabled={protectedMode}
              aria-pressed={active}
              title={`${item.name}: плотность ${item.density} г/см³, усадка ${item.shrinkage}%`}
              onClick={() => setMetalId(item.id)}
              className={`min-h-11 rounded-lg border px-2.5 inline-flex items-center gap-1.5 text-[11px] font-medium transition disabled:cursor-not-allowed disabled:opacity-45 ${
                active
                  ? 'border-silver/70 bg-silver/15 text-white'
                  : 'border-border bg-bg/40 text-silver hover:border-silver/45'
              }`}
            >
              <span
                className="inline-block h-3 w-3 shrink-0 rounded-full border border-white/25"
                style={{ backgroundColor: item.color }}
                aria-hidden="true"
              />
              {item.name}
            </button>
          )
        })}
      </div>

      <div className="mt-2.5 flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={protectedMode}
          onClick={() => setCardOpen(true)}
          title={protectedMode ? SANDBOX_COPY.techCardHidden2d : SANDBOX_COPY.techCardHint}
          className="min-h-11 rounded-lg border border-border px-3 inline-flex items-center gap-2 text-xs font-semibold text-silver hover:border-silver/50 transition disabled:cursor-not-allowed disabled:opacity-45"
        >
          <RulerIcon className="h-4 w-4 shrink-0" />
          {SANDBOX_COPY.techCardLabel}
        </button>
        <span className="text-[11px] leading-snug text-muted">
          {protectedMode ? SANDBOX_COPY.techCardHidden2d : SANDBOX_COPY.techCardHint}
        </span>
      </div>

      <div className="mt-3 border-t border-border/70 pt-2">
        <div className="flex items-center justify-between gap-2">
          <div className="text-[10px] uppercase tracking-wider text-muted">
            {SANDBOX_COPY.editsTitle}{edits.length > 0 ? ` · ${edits.length}` : ''}
          </div>
          {edits.length > 0 && (
            <button
              type="button"
              onClick={clearEdits}
              className="min-h-11 desktop:min-h-7 px-2 -mr-2 rounded-lg text-[11px] text-silver/80 underline underline-offset-2 hover:text-silver"
            >
              {SANDBOX_COPY.clearEdits}
            </button>
          )}
        </div>
        {edits.length === 0 ? (
          <p className="mt-0.5 text-[11px] leading-snug text-muted">{SANDBOX_COPY.editsEmpty}</p>
        ) : (
          <ul className="mt-1.5 space-y-1.5">
            {edits.map((edit, index) => (
              <li key={edit.id} className="flex items-center gap-1.5">
                <span
                  className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-white/70 bg-[#ff453a] text-[11px] font-bold text-white"
                  title={edit.mode === '3d' ? 'Правка на 3D-модели' : `Правка на 2D-кадре ${edit.frame + 1}`}
                >
                  {index + 1}
                </span>
                <span className="hidden sm:inline-flex shrink-0 rounded border border-border px-1.5 py-0.5 text-[10px] text-muted">
                  {edit.mode === '3d' ? '3D' : `2D · кадр ${edit.frame + 1}`}
                </span>
                <input
                  value={edit.text}
                  onChange={(event) => updateEditText(edit.id, event.target.value)}
                  placeholder={SANDBOX_COPY.editPlaceholder}
                  aria-label={`Комментарий к правке ${index + 1}`}
                  maxLength={200}
                  className="h-11 min-w-0 flex-1 rounded-lg border border-border bg-bg px-3 text-base desktop:text-sm text-text placeholder:text-muted/60 outline-none focus:border-silver/60"
                />
                <button
                  type="button"
                  onClick={() => removeEdit(edit.id)}
                  aria-label={`Удалить правку ${index + 1}`}
                  className="inline-flex h-11 w-11 min-h-11 min-w-11 shrink-0 items-center justify-center rounded-lg border border-border text-silver hover:border-silver/50 transition"
                >
                  <CloseIcon />
                </button>
              </li>
            ))}
          </ul>
        )}
        <span className="sr-only" aria-live="polite">{edits.length > 0 ? `Правок: ${edits.length}` : ''}</span>
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-x-3 border-t border-border/70 pt-1">
        <a
          href="/v/demo-link"
          className="min-h-11 desktop:min-h-6 inline-flex items-center text-[11px] text-silver/85 underline underline-offset-2 hover:text-silver"
        >
          {SANDBOX_COPY.demo3dLabel} →
        </a>
        <a
          href="/v/demo-strict"
          className="min-h-11 desktop:min-h-6 inline-flex items-center text-[11px] text-silver/85 underline underline-offset-2 hover:text-silver"
        >
          {SANDBOX_COPY.demoStrictLabel} →
        </a>
      </div>
      {cardOpen && (
        <SandboxTechCardModal
          open={cardOpen}
          onClose={() => setCardOpen(false)}
          material={material}
        />
      )}
    </section>
  )
}
