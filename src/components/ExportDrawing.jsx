import { useEffect, useRef } from 'react'
import { useThree } from '@react-three/fiber'
import { useStore } from '../store'
import * as THREE from 'three'
import { calculateWeight, shrinkFactor, scaledStats, downloadBlob } from '../utils'
import { DFM_THIN_WALL_MM, summarizeDfm } from '../dfm'

const SHEET_W = 3508
const SHEET_H = 2480
const FRAME = 64
const HEADER_H = 228
const FOOTER_H = 96
const CONTENT_TOP = FRAME + HEADER_H
const CONTENT_BOTTOM = SHEET_H - FRAME - FOOTER_H
const RIGHT = SHEET_W - FRAME
const SIDEBAR_W = 1200
const SIDEBAR_X = RIGHT - SIDEBAR_W
const VIEW_SPLIT_X = FRAME + Math.round((SIDEBAR_X - FRAME) / 2)
const SPLIT_Y = CONTENT_TOP + Math.round((CONTENT_BOTTOM - CONTENT_TOP) / 2)

const FONT = 'Inter, "Segoe UI", Arial, sans-serif'
const THEMES = {
  normal: {
    ink: '#17181C',
    // Контраст на белом листе/подложке #F7F8FA: muted ≥ 4.5:1, accent ≥ 4.5:1,
    // soft (линии-выноски) ≥ 3:1.
    muted: '#5E636C',
    soft: '#7A808A',
    accent: '#805E1C',
    grid: '#DDE0E6',
    headerBg: '#17181C',
    headerText: '#FFFFFF',
    headerMuted: '#B8BDC7',
    headerSub: '#A8ADB7',
    headerDivider: 'rgba(255,255,255,0.18)',
    logoTint: null,
    logoFallback: '#C0C5CE',
    passportBg: '#F7F8FA',
    tileBg: '#FFFFFF',
    tileBorder: '#E1E4EA',
    noteBorder: '#E1E4EA',
    noteText: '#4F545E',
    meshOk: '#1F7A4D',
    meshBad: '#C0392B',
    dotOutline: 'rgba(0,0,0,0.18)',
    headerLine: null,
  },
  ink: {
    ink: '#141518',
    muted: '#4E535C',
    soft: '#6F7580',
    accent: '#4E535C',
    grid: '#CFD3DA',
    headerBg: '#FFFFFF',
    headerText: '#141518',
    headerMuted: '#4E535C',
    headerSub: '#4E535C',
    headerDivider: '#B8BDC6',
    logoTint: '#141518',
    logoFallback: '#141518',
    passportBg: '#FFFFFF',
    tileBg: '#FFFFFF',
    tileBorder: '#C9CED6',
    noteBorder: '#C9CED6',
    noteText: '#33373F',
    meshOk: '#145A37',
    meshBad: '#8E1F16',
    dotOutline: 'rgba(0,0,0,0.22)',
    headerLine: '#141518',
  },
}

function setFont(ctx, weight, size) {
  ctx.font = `${weight} ${Math.max(1, Math.round(size))}px ${FONT}`
}

function fitFontSize(ctx, text, maxWidth, weight, maxSize, minSize = 18) {
  let size = maxSize
  setFont(ctx, weight, size)
  while (size > minSize && ctx.measureText(text).width > maxWidth) {
    size -= 2
    setFont(ctx, weight, size)
  }
  return size
}

function fitText(ctx, text, maxWidth, weight, maxSize, minSize = 18) {
  let value = String(text ?? '')
  const size = fitFontSize(ctx, value, maxWidth, weight, maxSize, minSize)
  setFont(ctx, weight, size)
  if (ctx.measureText(value).width > maxWidth) {
    while (value.length > 1 && ctx.measureText(`${value}…`).width > maxWidth) {
      value = value.slice(0, -1)
    }
    value = `${value.trimEnd()}…`
  }
  return { text: value, size }
}

function wrapLines(ctx, text, maxWidth, maxLines, weight, maxSize) {
  const words = String(text || '').trim().split(/\s+/).filter(Boolean)
  if (words.length === 0) return ['Без названия']
  const size = fitFontSize(ctx, words[0], maxWidth, weight, maxSize, 24)
  setFont(ctx, weight, size)
  const fits = (value) => ctx.measureText(value).width <= maxWidth
  const ellipsize = (value) => {
    let trimmed = value
    while (trimmed.length > 1 && !fits(`${trimmed}…`)) {
      trimmed = trimmed.slice(0, -1)
    }
    return `${trimmed.trimEnd()}…`
  }

  // Слишком длинное слово (например, длинное имя файла без пробелов) режем
  // на части, каждая из которых помещается в строку.
  const tokens = []
  for (const word of words) {
    if (fits(word)) {
      tokens.push({ text: word, spaceBefore: tokens.length > 0 })
      continue
    }
    const spaceBeforeWord = tokens.length > 0
    let rest = word
    let first = true
    while (rest.length > 0) {
      if (fits(rest)) {
        tokens.push({ text: rest, spaceBefore: first ? spaceBeforeWord : false })
        rest = ''
        break
      }
      let end = rest.length - 1
      while (end > 1 && !fits(rest.slice(0, end))) end -= 1
      const cut = Math.max(1, end)
      tokens.push({ text: rest.slice(0, cut), spaceBefore: first ? spaceBeforeWord : false })
      rest = rest.slice(cut)
      first = false
    }
  }

  const lines = []
  let current = ''
  let truncated = false
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    const separator = current && token.spaceBefore ? ' ' : ''
    const candidate = current ? `${current}${separator}${token.text}` : token.text
    if (fits(candidate)) {
      current = candidate
      continue
    }
    if (current) {
      lines.push(current)
      current = ''
      if (lines.length >= maxLines) {
        truncated = true
        break
      }
    }
    current = token.text
  }
  if (current) {
    if (lines.length < maxLines) lines.push(current)
    else truncated = true
  }
  if (truncated && lines.length > 0) {
    lines[lines.length - 1] = ellipsize(lines[lines.length - 1])
  }
  return lines.slice(0, maxLines)
}

function drawSpacedText(ctx, text, x, y, spacing = 2) {
  let cursor = x
  for (const char of String(text)) {
    ctx.fillText(char, cursor, y)
    cursor += ctx.measureText(char).width + spacing
  }
}

function fillRoundRect(ctx, x, y, w, h, r, fill, stroke = null, lineWidth = 2) {
  const radius = Math.min(r, w / 2, h / 2)
  ctx.beginPath()
  ctx.moveTo(x + radius, y)
  ctx.lineTo(x + w - radius, y)
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius)
  ctx.lineTo(x + w, y + h - radius)
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h)
  ctx.lineTo(x + radius, y + h)
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius)
  ctx.lineTo(x, y + radius)
  ctx.quadraticCurveTo(x, y, x + radius, y)
  ctx.closePath()
  if (fill) {
    ctx.fillStyle = fill
    ctx.fill()
  }
  if (stroke) {
    ctx.strokeStyle = stroke
    ctx.lineWidth = lineWidth
    ctx.stroke()
  }
}

function loadImage(src) {
  return new Promise((resolve) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => resolve(null)
    img.src = src
  })
}

function drawLogo(ctx, img, box, theme) {
  ctx.save()
  if (img) {
    try {
      const off = document.createElement('canvas')
      off.width = img.naturalWidth || img.width
      off.height = img.naturalHeight || img.height
      const octx = off.getContext('2d')
      octx.drawImage(img, 0, 0)
      const { data, width, height } = octx.getImageData(0, 0, off.width, off.height)
      let minX = width
      let minY = height
      let maxX = -1
      let maxY = -1
      for (let y = 0; y < height; y += 2) {
        for (let x = 0; x < width; x += 2) {
          if (data[(y * width + x) * 4 + 3] > 28) {
            if (x < minX) minX = x
            if (x > maxX) maxX = x
            if (y < minY) minY = y
            if (y > maxY) maxY = y
          }
        }
      }
      if (maxX > minX && maxY > minY) {
        const sw = maxX - minX + 2
        const sh = maxY - minY + 2
        const scale = Math.min(box.w / sw, box.h / sh)
        const dw = sw * scale
        const dh = sh * scale
        const dx = box.x + box.w - dw
        const dy = box.y + (box.h - dh) / 2
        if (theme.logoTint) {
          // В режиме экономии краски перекрашиваем логотип в тёмный силуэт
          const tinted = document.createElement('canvas')
          tinted.width = sw
          tinted.height = sh
          const tctx = tinted.getContext('2d')
          tctx.drawImage(img, minX, minY, sw, sh, 0, 0, sw, sh)
          tctx.globalCompositeOperation = 'source-in'
          tctx.fillStyle = theme.logoTint
          tctx.fillRect(0, 0, sw, sh)
          ctx.drawImage(tinted, dx, dy, dw, dh)
        } else {
          ctx.drawImage(img, minX, minY, sw, sh, dx, dy, dw, dh)
        }
        ctx.restore()
        return true
      }
    } catch {
      // ниже — текстовая запасная версия
    }
  }
  ctx.fillStyle = theme.logoFallback
  ctx.textAlign = 'right'
  ctx.textBaseline = 'middle'
  setFont(ctx, 'bold', 42)
  ctx.fillText('JEWELCAST', box.x + box.w, box.y + box.h / 2)
  ctx.restore()
  return false
}

function drawDimension(ctx, x1, y1, x2, y2, text, isVertical, extStart, extEnd, theme) {
  if (extStart && extEnd) {
    const overshoot = 22
    ctx.strokeStyle = theme.soft
    ctx.lineWidth = 2.5
    ctx.beginPath()
    if (isVertical) {
      ctx.moveTo(extStart, y1)
      ctx.lineTo(extEnd + overshoot, y1)
      ctx.moveTo(extStart, y2)
      ctx.lineTo(extEnd + overshoot, y2)
    } else {
      ctx.moveTo(x1, extStart)
      ctx.lineTo(x1, extEnd + overshoot)
      ctx.moveTo(x2, extStart)
      ctx.lineTo(x2, extEnd + overshoot)
    }
    ctx.stroke()
  }

  ctx.strokeStyle = theme.ink
  ctx.lineWidth = 4
  ctx.beginPath()
  ctx.moveTo(x1, y1)
  ctx.lineTo(x2, y2)
  ctx.stroke()

  const angle = Math.atan2(y2 - y1, x2 - x1)
  const arrowSize = 26
  ctx.fillStyle = theme.ink
  const drawArrow = (x, y, a) => {
    ctx.beginPath()
    ctx.moveTo(x, y)
    ctx.lineTo(x + arrowSize * Math.cos(a + 0.32), y + arrowSize * Math.sin(a + 0.32))
    ctx.lineTo(x + arrowSize * Math.cos(a - 0.32), y + arrowSize * Math.sin(a - 0.32))
    ctx.closePath()
    ctx.fill()
  }
  drawArrow(x1, y1, angle)
  drawArrow(x2, y2, angle + Math.PI)

  ctx.fillStyle = theme.ink
  setFont(ctx, 'bold', 36)
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  const midX = (x1 + x2) / 2
  const midY = (y1 + y2) / 2
  if (!isVertical) {
    ctx.fillText(text, midX, midY - 30)
  } else {
    ctx.save()
    ctx.translate(midX - 30, midY)
    ctx.rotate(-Math.PI / 2)
    ctx.fillText(text, 0, 0)
    ctx.restore()
  }
}

function drawViewCell(ctx, img, rect, number, label, dimW, dimH, modelSize, theme) {
  if (!img) return
  ctx.save()
  ctx.textBaseline = 'alphabetic'
  ctx.textAlign = 'left'
  const pad = 34
  const boxW = rect.w - pad * 2
  const boxH = rect.h - pad * 2
  const scale = Math.min(boxW / 1000, boxH / 1000)
  const dw = 1000 * scale
  const dh = 1000 * scale
  const dx = rect.x + (rect.w - dw) / 2
  const dy = rect.y + (rect.h - dh) / 2 + 14
  ctx.drawImage(img, dx, dy, dw, dh)

  if (dimW > 0 && dimH > 0) {
    const modelRatio = 0.714
    const modelPxW = (dimW / modelSize) * dw * modelRatio
    const modelPxH = (dimH / modelSize) * dh * modelRatio
    const leftX = dx + (dw - modelPxW) / 2
    const rightX = leftX + modelPxW
    const topY = dy + (dh - modelPxH) / 2
    const bottomY = topY + modelPxH
    drawDimension(
      ctx,
      leftX, bottomY + 92, rightX, bottomY + 92,
      `${dimW.toFixed(1)} мм`, false,
      bottomY, bottomY + 92, theme,
    )
    drawDimension(
      ctx,
      rightX + 92, topY, rightX + 92, bottomY,
      `${dimH.toFixed(1)} мм`, true,
      rightX, rightX + 92, theme,
    )
  }

  // Подпись вида рисуем последней, чтобы белое поле рендера не перекрывало текст.
  setFont(ctx, 'bold', 27)
  ctx.fillStyle = theme.accent
  ctx.fillText(number, rect.x + 56, rect.y + 72)
  setFont(ctx, 'bold', 30)
  ctx.fillStyle = theme.ink
  drawSpacedText(ctx, label, rect.x + 106, rect.y + 72, 1.8)
  ctx.fillStyle = theme.accent
  ctx.fillRect(rect.x + 56, rect.y + 90, 42, 3)
  ctx.restore()
}

function drawMetricTile(ctx, x, y, w, h, opts, theme) {
  const {
    label, value, unit, sub, maxValueSize = 58, valueOffset = 132, labelOffset = 46, subOffset = null,
  } = opts
  fillRoundRect(ctx, x, y, w, h, 20, theme.tileBg, theme.tileBorder, 2)
  ctx.save()
  ctx.textAlign = 'left'
  ctx.textBaseline = 'alphabetic'
  setFont(ctx, 'bold', 22)
  ctx.fillStyle = theme.muted
  drawSpacedText(ctx, label, x + 24, y + labelOffset, 1.4)

  const innerW = w - 48
  let unitW = 0
  if (unit) {
    setFont(ctx, 'bold', Math.round(maxValueSize * 0.48))
    unitW = ctx.measureText(unit).width + 10
  }
  const fitted = fitText(ctx, value, innerW - unitW, 'bold', maxValueSize, 24)
  const valueY = y + valueOffset
  setFont(ctx, 'bold', fitted.size)
  ctx.fillStyle = theme.ink
  ctx.fillText(fitted.text, x + 24, valueY)
  if (unit) {
    const valueWidth = ctx.measureText(fitted.text).width
    setFont(ctx, 'bold', Math.round(maxValueSize * 0.48))
    ctx.fillStyle = theme.muted
    ctx.fillText(unit, x + 24 + valueWidth + 8, valueY)
  }
  if (sub) {
    const subFit = fitText(ctx, sub, innerW, 'normal', 24, 16)
    setFont(ctx, 'normal', subFit.size)
    ctx.fillStyle = theme.muted
    ctx.fillText(subFit.text, x + 24, subOffset != null ? y + subOffset : y + h - 26)
  }
  ctx.restore()
}

function drawStonesBox(ctx, { x, y, w, h, rows }, theme) {
  fillRoundRect(ctx, x, y, w, h, 20, theme.tileBg, theme.noteBorder, 2)
  const x0 = x + 28
  const x1 = x + w - 28
  const countW = 170
  const sizeW = x1 - x0 - countW
  ctx.save()
  ctx.textAlign = 'left'
  ctx.textBaseline = 'alphabetic'
  setFont(ctx, 'bold', 23)
  ctx.fillStyle = theme.muted
  drawSpacedText(ctx, 'КАМНИ', x0, y + 48, 1.4)

  ctx.textBaseline = 'middle'
  setFont(ctx, 'bold', 19)
  ctx.fillStyle = theme.muted
  ctx.textAlign = 'left'
  ctx.fillText('РАЗМЕР', x0, y + 78)
  ctx.textAlign = 'right'
  ctx.fillText('КОЛ-ВО', x1, y + 78)

  ctx.strokeStyle = theme.grid
  ctx.lineWidth = 2
  ctx.beginPath()
  ctx.moveTo(x0, y + 96)
  ctx.lineTo(x1, y + 96)
  ctx.stroke()

  const visible = rows.length <= 5 ? rows : rows.slice(0, 4)
  const rowH = 40
  visible.forEach((row, index) => {
    const cy = y + 96 + rowH * index + rowH / 2
    if (index > 0) {
      ctx.strokeStyle = theme.grid
      ctx.lineWidth = 1.5
      ctx.beginPath()
      ctx.moveTo(x0, cy - rowH / 2)
      ctx.lineTo(x1, cy - rowH / 2)
      ctx.stroke()
    }
    const sizeFitted = fitText(ctx, row.size || '—', sizeW, '600', 27, 17)
    setFont(ctx, '600', sizeFitted.size)
    ctx.fillStyle = theme.ink
    ctx.textAlign = 'left'
    ctx.fillText(sizeFitted.text, x0, cy)

    const countFitted = fitText(ctx, row.count || '—', countW, 'bold', 27, 17)
    setFont(ctx, 'bold', countFitted.size)
    ctx.fillStyle = theme.ink
    ctx.textAlign = 'right'
    ctx.fillText(countFitted.text, x1, cy)
  })
  if (rows.length > 5) {
    const cy = y + 96 + rowH * 4 + rowH / 2
    ctx.strokeStyle = theme.grid
    ctx.lineWidth = 1.5
    ctx.beginPath()
    ctx.moveTo(x0, cy - rowH / 2)
    ctx.lineTo(x1, cy - rowH / 2)
    ctx.stroke()
    setFont(ctx, 'normal', 19)
    ctx.fillStyle = theme.muted
    ctx.textAlign = 'left'
    ctx.fillText(`… ещё ${rows.length - 4} строк`, x0, cy)
  }
  ctx.restore()
}

function drawPassportCell(ctx, cell, data, theme) {
  const { stats, weight, material, meshCheck, partsCount, fileName, ownerName, dateStr } = data
  const stonesTable = Array.isArray(data.stonesTable)
    ? data.stonesTable.filter((row) => row && (String(row.size || '').trim() || String(row.count || '').trim()))
    : []
  const hasStones = stonesTable.length > 0
  const x0 = cell.x + 56
  const x1 = cell.x + cell.w - 56
  const innerW = x1 - x0
  const y0 = cell.y

  ctx.save()
  ctx.textAlign = 'left'
  ctx.textBaseline = 'alphabetic'
  setFont(ctx, 'bold', 32)
  ctx.fillStyle = theme.ink
  drawSpacedText(ctx, 'ПАСПОРТ ИЗДЕЛИЯ', x0, y0 + 92, 1.8)

  const gap = 18
  const tileTop = y0 + 136
  const weightH = 272
  const bbox = stats.bbox || { x: 0, y: 0, z: 0 }
  drawMetricTile(ctx, x0, tileTop, innerW, weightH, {
    label: 'ВЕС ИЗДЕЛИЯ',
    value: weight.toFixed(2),
    unit: 'г',
    sub: material?.name || '—',
    maxValueSize: 96,
    labelOffset: 58,
    valueOffset: 186,
    subOffset: weightH - 34,
  }, theme)

  const row2Top = tileTop + weightH + gap
  const row2H = 236
  const tileW = (innerW - gap) / 2
  drawMetricTile(ctx, x0, row2Top, tileW, row2H, {
    label: 'ГАБАРИТЫ, ММ',
    value: `${bbox.x.toFixed(1)} × ${bbox.y.toFixed(1)} × ${bbox.z.toFixed(1)}`,
    unit: '',
    sub: 'Д × Ш × В',
    maxValueSize: 42,
    labelOffset: 52,
    valueOffset: 148,
    subOffset: row2H - 34,
  }, theme)
  drawMetricTile(ctx, x0 + tileW + gap, row2Top, tileW, row2H, {
    label: 'ОБЪЁМ',
    value: stats.volume.toFixed(1),
    unit: 'мм³',
    sub: 'по геометрии STL',
    maxValueSize: 60,
    labelOffset: 52,
    valueOffset: 148,
    subOffset: row2H - 34,
  }, theme)

  const meshKnown = Boolean(meshCheck && typeof meshCheck.isWatertight === 'boolean')
  const meshOk = Boolean(meshCheck?.isWatertight)
  const meshText = meshKnown ? (meshOk ? 'герметична' : `${Number(meshCheck.openEdges) || 0} дыр`) : '—'
  const dfm = summarizeDfm(meshCheck)
  const defectParts = []
  if (dfm.known) {
    if (dfm.selfIntersections > 0) defectParts.push(`перес.: ${dfm.selfIntersections}`)
    if (dfm.invertedNormals) defectParts.push('нормали')
  }
  const dfmRows = dfm.known ? [
    {
      label: 'МИН. СТЕНКА',
      value: dfm.minWallThickness != null ? `${dfm.minWallThickness.toFixed(2)} мм` : '—',
      color: dfm.hasThinWall ? theme.meshBad : theme.ink,
    },
    {
      label: `ТОНЬШЕ ${String(DFM_THIN_WALL_MM).replace('.', ',')} ММ`,
      value: `${dfm.thinAreaPercent.toFixed(1)} %`,
      color: dfm.hasThinArea ? theme.meshBad : theme.ink,
    },
    {
      label: 'ДЕФЕКТЫ',
      value: defectParts.length ? defectParts.join(' · ') : 'нет',
      color: defectParts.length ? theme.meshBad : theme.meshOk,
    },
  ] : []
  const rows = [
    { label: 'МАТЕРИАЛ', value: material?.name || '—', dot: material?.color || null },
    { label: 'ПЛОТНОСТЬ', value: `${material?.density ?? '—'} г/см³` },
    { label: 'УСАДКА', value: material?.shrinkage != null ? `≈ ${Number(material.shrinkage).toFixed(1)} %` : '—' },
    { label: 'ПОЛИГОНЫ', value: Number(stats.polygons || 0).toLocaleString('ru-RU') },
    { label: 'СЕТКА', value: meshText, color: meshKnown ? (meshOk ? theme.meshOk : theme.meshBad) : theme.ink },
    ...dfmRows,
    { label: 'ДЕТАЛЕЙ', value: String(Number.isFinite(Number(partsCount)) ? Number(partsCount) : 0) },
    { label: 'ФАЙЛ', value: fileName || '—' },
    { label: 'ДИЗАЙНЕР', value: ownerName || '—' },
    { label: 'ДАТА', value: dateStr },
  ]

  const notesH = 252
  const notesTop = y0 + cell.h - 56 - notesH
  const stonesH = hasStones ? 340 : 0
  const stonesBoxTop = hasStones ? notesTop - 28 - stonesH : notesTop
  const tableTop = row2Top + row2H + 34
  const tableBottom = hasStones ? stonesBoxTop - 26 : notesTop - 28
  const rowH = (tableBottom - tableTop) / rows.length
  ctx.strokeStyle = theme.grid
  ctx.lineWidth = 2
  ctx.beginPath()
  ctx.moveTo(x0, tableTop)
  ctx.lineTo(x1, tableTop)
  ctx.stroke()

  rows.forEach((row, index) => {
    const top = tableTop + index * rowH
    const cy = top + rowH / 2
    if (index > 0) {
      ctx.strokeStyle = theme.grid
      ctx.lineWidth = 2
      ctx.beginPath()
      ctx.moveTo(x0, top)
      ctx.lineTo(x1, top)
      ctx.stroke()
    }
    ctx.textBaseline = 'middle'
    ctx.textAlign = 'left'
    setFont(ctx, 'bold', 24)
    ctx.fillStyle = theme.muted
    drawSpacedText(ctx, row.label, x0, cy, 1.2)

    const dotPad = row.dot ? 32 : 0
    const fitted = fitText(ctx, row.value, innerW * 0.62 - dotPad, '600', 31, 18)
    setFont(ctx, '600', fitted.size)
    ctx.fillStyle = row.color || theme.ink
    ctx.textAlign = 'right'
    ctx.fillText(fitted.text, x1, cy)
    if (row.dot) {
      const valueWidth = ctx.measureText(fitted.text).width
      ctx.fillStyle = theme.logoTint ? theme.muted : row.dot
      ctx.beginPath()
      ctx.arc(x1 - valueWidth - 20, cy, 9, 0, Math.PI * 2)
      ctx.fill()
      ctx.strokeStyle = theme.dotOutline
      ctx.lineWidth = 2
      ctx.stroke()
    }
  })
  ctx.strokeStyle = theme.grid
  ctx.lineWidth = 2
  ctx.beginPath()
  ctx.moveTo(x0, tableBottom)
  ctx.lineTo(x1, tableBottom)
  ctx.stroke()

  if (hasStones) {
    drawStonesBox(ctx, { x: x0, y: stonesBoxTop, w: innerW, h: stonesH, rows: stonesTable }, theme)
  }

  // Примечание внизу боковой колонки
  fillRoundRect(ctx, x0, notesTop, innerW, notesH, 20, theme.tileBg, theme.noteBorder, 2)
  ctx.textAlign = 'left'
  ctx.textBaseline = 'alphabetic'
  setFont(ctx, 'bold', 23)
  ctx.fillStyle = theme.muted
  drawSpacedText(ctx, 'ПРИМЕЧАНИЕ', x0 + 28, notesTop + 58, 1.4)
  const notes = [
    'Вес рассчитан по объёму модели и плотности выбранного металла.',
    'Усадка указана справочно: коэффициент 1 / (1 − s / 100).',
    'Перед производством проверьте геометрию, допуски и технологию.',
  ]
  notes.forEach((line, index) => {
    const baseline = notesTop + 112 + index * 48
    ctx.fillStyle = theme.accent
    ctx.beginPath()
    ctx.arc(x0 + 34, baseline - 8, 4, 0, Math.PI * 2)
    ctx.fill()
    const fitted = fitText(ctx, line, innerW - 84, 'normal', 24, 16)
    setFont(ctx, 'normal', fitted.size)
    ctx.fillStyle = theme.noteText
    ctx.fillText(fitted.text, x0 + 52, baseline)
  })
  ctx.restore()
}

function drawScaleBar(ctx, { modelSize, theme, minX, maxRight }) {
  const safeSize = Math.max(Number(modelSize) || 0, 0.001)
  // Та же математика, что и у ортографических видов: камера охватывает
  // квадрат со стороной 2 * frameSize (frameSize = modelSize * 0.7) и
  // рендерит его в квадрат 1000×1000, который затем вписывается в ячейку вида.
  const frameSize = safeSize * 0.7
  const pad = 34
  const boxW = (VIEW_SPLIT_X - FRAME) - pad * 2
  const boxH = (SPLIT_Y - CONTENT_TOP) - pad * 2
  const viewScale = Math.min(boxW / 1000, boxH / 1000)
  const pxPerMm = (1000 * viewScale) / (2 * frameSize)
  if (!Number.isFinite(pxPerMm) || pxPerMm <= 0) return

  const maxBarPx = 360
  const candidates = [50, 20, 10, 5, 2, 1]
  let lengthMm = candidates[candidates.length - 1]
  for (const candidate of candidates) {
    if (candidate * pxPerMm <= maxBarPx) {
      lengthMm = candidate
      break
    }
  }
  const barPx = Math.max(20, lengthMm * pxPerMm)
  const centerY = CONTENT_BOTTOM + FOOTER_H / 2
  const labelY = centerY - 22
  const barY = centerY - 2
  const barH = 12
  const barX = Math.max(minX + barPx, maxRight - barPx)

  ctx.save()
  ctx.textBaseline = 'middle'
  ctx.textAlign = 'center'
  setFont(ctx, 'bold', 22)
  ctx.fillStyle = theme.ink
  ctx.fillText(`${lengthMm} мм`, barX + barPx / 2, labelY)

  // Полосатая линейка: половина залита, половина светлая — читается в обеих темах.
  ctx.fillStyle = theme.tileBg
  ctx.fillRect(barX, barY, barPx, barH)
  ctx.fillStyle = theme.ink
  ctx.fillRect(barX, barY, barPx / 2, barH)
  ctx.strokeStyle = theme.ink
  ctx.lineWidth = 2.5
  ctx.strokeRect(barX, barY, barPx, barH)
  ctx.beginPath()
  ctx.moveTo(barX + barPx / 2, barY - 4)
  ctx.lineTo(barX + barPx / 2, barY + barH + 4)
  ctx.moveTo(barX, barY - 4)
  ctx.lineTo(barX, barY + barH + 4)
  ctx.moveTo(barX + barPx, barY - 4)
  ctx.lineTo(barX + barPx, barY + barH + 4)
  ctx.stroke()

  const caption = 'Масштаб видов'
  setFont(ctx, 'normal', 18)
  const captionW = ctx.measureText(caption).width
  if (barX - captionW - 14 >= minX) {
    ctx.textAlign = 'right'
    ctx.fillStyle = theme.muted
    ctx.fillText(caption, barX - 14, barY + barH / 2)
  }
  ctx.restore()
}

function drawSheet(ctx, data) {
  const { topImg, frontImg, sideImg, isoImg, logoImg, stats } = data
  const theme = data.inkSaver ? THEMES.ink : THEMES.normal
  const bbox = stats.bbox || { x: 0, y: 0, z: 0 }
  const modelSize = Math.max(bbox.x, bbox.y, bbox.z) || 20

  ctx.fillStyle = '#FFFFFF'
  ctx.fillRect(0, 0, SHEET_W, SHEET_H)

  // Фон паспорта изделия — правая колонка на всю высоту
  ctx.fillStyle = theme.passportBg
  ctx.fillRect(SIDEBAR_X, CONTENT_TOP, RIGHT - SIDEBAR_X, CONTENT_BOTTOM - CONTENT_TOP)

  // Шапка (в обычном режиме тёмная, в режиме экономии краски — белая)
  ctx.fillStyle = theme.headerBg
  ctx.fillRect(FRAME, FRAME, RIGHT - FRAME, HEADER_H)

  // Сетка листа: 4 окна видов слева + паспорт справа
  ctx.strokeStyle = theme.grid
  ctx.lineWidth = 2
  ctx.beginPath()
  ctx.moveTo(VIEW_SPLIT_X, CONTENT_TOP)
  ctx.lineTo(VIEW_SPLIT_X, CONTENT_BOTTOM)
  ctx.moveTo(FRAME, SPLIT_Y)
  ctx.lineTo(SIDEBAR_X, SPLIT_Y)
  ctx.moveTo(SIDEBAR_X, CONTENT_TOP)
  ctx.lineTo(SIDEBAR_X, CONTENT_BOTTOM)
  ctx.moveTo(FRAME, CONTENT_BOTTOM)
  ctx.lineTo(RIGHT, CONTENT_BOTTOM)
  if (theme.headerLine) {
    ctx.moveTo(FRAME, CONTENT_TOP)
    ctx.lineTo(RIGHT, CONTENT_TOP)
  }
  ctx.stroke()

  // Шапка: бренд и заголовок
  ctx.save()
  ctx.textAlign = 'left'
  ctx.textBaseline = 'alphabetic'
  ctx.fillStyle = theme.headerMuted
  setFont(ctx, 'bold', 26)
  drawSpacedText(ctx, 'JEWELCAST', FRAME + 56, FRAME + 80, 5)
  ctx.fillStyle = theme.headerText
  setFont(ctx, 'bold', 64)
  ctx.fillText('ТЕХНИЧЕСКАЯ КАРТА', FRAME + 56, FRAME + 166)

  ctx.strokeStyle = theme.headerDivider
  ctx.lineWidth = 2
  ctx.beginPath()
  ctx.moveTo(860, FRAME + 50)
  ctx.lineTo(860, FRAME + HEADER_H - 50)
  ctx.stroke()

  const modelLines = wrapLines(ctx, data.modelTitle, 1900, 2, 'bold', 44)
  const lineH = 52
  const firstBaseline = modelLines.length > 1 ? FRAME + 86 : FRAME + 102
  ctx.textBaseline = 'alphabetic'
  modelLines.forEach((line, index) => {
    setFont(ctx, 'bold', 44)
    ctx.fillStyle = theme.headerText
    ctx.fillText(line, 902, firstBaseline + index * lineH)
  })
  const dateBaseline = firstBaseline + (modelLines.length - 1) * lineH + 54
  setFont(ctx, 'normal', 26)
  ctx.fillStyle = theme.headerSub
  ctx.fillText(`Дата: ${data.dateStr}`, 902, dateBaseline)

  drawLogo(ctx, logoImg, { x: RIGHT - 56 - 300, y: FRAME + 40, w: 300, h: 150 }, theme)
  ctx.restore()

  // Четыре вида: три ортографических + изометрия
  const cellW = VIEW_SPLIT_X - FRAME
  const cellH = SPLIT_Y - CONTENT_TOP
  drawViewCell(
    ctx,
    topImg,
    { x: FRAME, y: CONTENT_TOP, w: cellW, h: cellH },
    '01', 'ВИД СВЕРХУ', bbox.x, bbox.z, modelSize, theme,
  )
  drawViewCell(
    ctx,
    frontImg,
    { x: FRAME, y: SPLIT_Y, w: cellW, h: CONTENT_BOTTOM - SPLIT_Y },
    '02', 'ВИД СПЕРЕДИ', bbox.x, bbox.y, modelSize, theme,
  )
  drawViewCell(
    ctx,
    sideImg,
    { x: VIEW_SPLIT_X, y: CONTENT_TOP, w: SIDEBAR_X - VIEW_SPLIT_X, h: cellH },
    '03', 'ВИД СБОКУ', bbox.z, bbox.y, modelSize, theme,
  )
  drawViewCell(
    ctx,
    isoImg,
    { x: VIEW_SPLIT_X, y: SPLIT_Y, w: SIDEBAR_X - VIEW_SPLIT_X, h: CONTENT_BOTTOM - SPLIT_Y },
    '04', 'ИЗОМЕТРИЯ', 0, 0, modelSize, theme,
  )

  drawPassportCell(ctx, {
    x: SIDEBAR_X,
    y: CONTENT_TOP,
    w: RIGHT - SIDEBAR_X,
    h: CONTENT_BOTTOM - CONTENT_TOP,
  }, data, theme)

  // Рамка листа
  ctx.strokeStyle = theme.ink
  ctx.lineWidth = 4
  ctx.strokeRect(FRAME, FRAME, RIGHT - FRAME, CONTENT_BOTTOM - FRAME)

  // Подвал
  ctx.save()
  ctx.textBaseline = 'middle'
  ctx.textAlign = 'left'
  setFont(ctx, 'normal', 23)
  const footerNote = 'Расчёты справочные: вес = объём × плотность; усадка по формуле 1/(1 − s/100).'
  const footerNoteWidth = ctx.measureText(footerNote).width
  ctx.fillStyle = theme.muted
  ctx.fillText(footerNote, FRAME + 56, CONTENT_BOTTOM + FOOTER_H / 2)
  const pageLabel = 'JewelCast · 1 / 1'
  setFont(ctx, 'bold', 24)
  const pageLabelWidth = ctx.measureText(pageLabel).width
  ctx.textAlign = 'right'
  ctx.fillStyle = theme.ink
  ctx.fillText(pageLabel, RIGHT - 56, CONTENT_BOTTOM + FOOTER_H / 2)
  ctx.restore()

  drawScaleBar(ctx, {
    modelSize,
    theme,
    minX: FRAME + 56 + footerNoteWidth + 36,
    maxRight: RIGHT - 56 - pageLabelWidth - 44,
  })
}

const EDGE_SYNC_TRI_LIMIT = 3000
const EDGE_TRI_LIMIT = 60_000

function extractEdgesSync(geometry) {
  const edges = new THREE.EdgesGeometry(geometry, 6)
  const attr = edges.attributes?.position
  const result = attr ? attr.array.slice() : new Float32Array(0)
  edges.dispose()
  return result
}

function extractEdgesInWorker(geometry) {
  return new Promise((resolve) => {
    let worker = null
    try {
      worker = new Worker(new URL('../workers/edgesWorker.js', import.meta.url), { type: 'module' })
    } catch {
      resolve(extractEdgesSync(geometry))
      return
    }
    let settled = false
    const finish = (value) => {
      if (settled) return
      settled = true
      worker.terminate()
      resolve(value)
    }
    const fallback = () => {
      try {
        finish(extractEdgesSync(geometry))
      } catch {
        finish(new Float32Array(0))
      }
    }
    worker.onmessage = (event) => {
      const data = event.data || {}
      if (!data.ok || !data.positions) {
        // Воркер не смог построить рёбра — не теряем контуры, считаем синхронно.
        fallback()
        return
      }
      finish(new Float32Array(data.positions))
    }
    worker.onerror = fallback
    worker.onmessageerror = fallback
    const positions = geometry.attributes.position.array.slice()
    try {
      worker.postMessage({ positions, threshold: 6 }, [positions.buffer])
    } catch {
      fallback()
    }
  })
}

export default function ExportDrawing({ geometry, onError = null }) {
  const { gl, invalidate } = useThree()
  const isExporting = useStore((s) => s.isExporting)
  const setIsExporting = useStore((s) => s.setIsExporting)

  const onErrorRef = useRef(onError)
  onErrorRef.current = onError
  const exportingRef = useRef(isExporting)
  exportingRef.current = isExporting

  // Не оставляем вечный спиннер, если экспорт запущен без геометрии/статистики.
  useEffect(() => {
    if (!isExporting) return
    if (geometry && useStore.getState().modelStats) return
    setIsExporting(false)
    onErrorRef.current?.('Не удалось подготовить модель к экспорту')
  }, [isExporting, geometry, setIsExporting])

  // При размонтировании во время экспорта сбрасываем флаг, чтобы спиннер не завис.
  useEffect(() => () => {
    if (exportingRef.current) setIsExporting(false)
  }, [setIsExporting])

  useEffect(() => {
    if (!isExporting || !geometry) return undefined
    // Снимок данных читаем на старте экспорта через getState, а не через
    // подписки-селекторы: SSE-обновления создают новый массив stonesTable и
    // новые объекты метаданных, но не должны отменять уже идущую техкарту.
    const store = useStore.getState()
    const rawStats = store.modelStats
    if (!rawStats) return undefined
    const exportShrink = store.exportShrink
    const exportFormat = store.exportFormat
    const exportInkSaver = store.exportInkSaver
    const modelName = store.modelName
    const modelFileName = store.modelFileName
    const modelOwnerName = store.modelOwnerName
    const partsCount = store.modelPartsCount
    const stonesTable = store.stonesTable
    const meshCheck = store.meshCheck
    const material = store.materials.find((m) => m.id === store.activeMaterialId)
    let cancelled = false
    let drawGeometry = null
    let fillMaterial = null
    let outlineMaterial = null
    let edgeGeometry = null
    let edgeMaterial = null

    const fail = (error) => {
      if (cancelled) return
      console.error('Не удалось сформировать техкарту:', error)
      setIsExporting(false)
      onErrorRef.current?.(error?.message || 'Не удалось сформировать техкарту')
    }

    try {
      const factor = shrinkFactor(exportShrink)
      const stats = scaledStats(rawStats, factor)
      const activeMaterial = material || { name: 'Серебро 925', density: 10.4, shrinkage: 4, color: '#C0C5CE' }
      const weight = calculateWeight(stats.volume, activeMaterial.density || 10.4)

      // 1. Рендерим три ортографических вида и изометрию в offscreen-канвас
      const drawScene = new THREE.Scene()
      drawScene.background = new THREE.Color('#ffffff')

      drawGeometry = geometry.clone()
      if (factor !== 1) drawGeometry.scale(factor, factor, factor)

      drawGeometry.computeBoundingBox()
      const bb = drawGeometry.boundingBox
      const modelSize = Math.max(bb.max.x - bb.min.x, bb.max.y - bb.min.y, bb.max.z - bb.min.z) || 20
      // Центрируем саму геометрию, а не только group: тогда outline.scale
      // масштабируется вокруг центра bbox даже для моделей, далёких от нуля.
      drawGeometry.translate(
        -(bb.min.x + bb.max.x) / 2,
        -(bb.min.y + bb.max.y) / 2,
        -(bb.min.z + bb.max.z) / 2,
      )
      drawGeometry.computeBoundingBox()

      fillMaterial = new THREE.MeshBasicMaterial({
        color: exportInkSaver ? '#ffffff' : '#e8e8e8',
        side: THREE.DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: 2,
        polygonOffsetUnits: 2,
      })
      outlineMaterial = new THREE.MeshBasicMaterial({ color: '#111111', side: THREE.BackSide })

      const mesh = new THREE.Mesh(drawGeometry, fillMaterial)
      mesh.renderOrder = 1
      const outline = new THREE.Mesh(drawGeometry, outlineMaterial)
      outline.scale.setScalar(1.004)

      const group = new THREE.Group()
      group.add(outline)
      group.add(mesh)
      drawScene.add(group)

      const triCount = Math.floor((drawGeometry.attributes?.position?.count || 0) / 3)

      const renderSize = 1000
      const drawCamera = new THREE.OrthographicCamera(-40, 40, 40, -40, 0.1, 2000)
      const frameSize = modelSize * 0.7
      drawCamera.left = -frameSize
      drawCamera.right = frameSize
      drawCamera.top = frameSize
      drawCamera.bottom = -frameSize
      drawCamera.updateProjectionMatrix()

      const cameraDist = frameSize * 5

      const run = async () => {
        // Рёберные линии для средних моделей считаем в фоне, а очень большие
        // рисуем только силуэтом, чтобы экспорт не зависал на десятки секунд.
        let edgePositions = new Float32Array(0)
        if (triCount > 0 && triCount <= EDGE_TRI_LIMIT) {
          edgePositions = triCount <= EDGE_SYNC_TRI_LIMIT
            ? extractEdgesSync(drawGeometry)
            : await extractEdgesInWorker(drawGeometry)
        }
        if (cancelled) return
        if (edgePositions.length > 0) {
          edgeGeometry = new THREE.BufferGeometry()
          edgeGeometry.setAttribute('position', new THREE.BufferAttribute(edgePositions, 3))
          edgeMaterial = new THREE.LineBasicMaterial({ color: '#000000', transparent: false })
          const line = new THREE.LineSegments(edgeGeometry, edgeMaterial)
          line.renderOrder = 2
          group.add(line)
        }

        let urlTop
        let urlFront
        let urlSide
        let urlIso
        const oldSize = new THREE.Vector2()
        gl.getSize(oldSize)
        const oldPixelRatio = typeof gl.getPixelRatio === 'function' ? gl.getPixelRatio() : 1
        const oldScissorTest = typeof gl.getScissorTest === 'function' ? gl.getScissorTest() : null
        let resized = false
        let ratioChanged = false
        try {
          if (typeof gl.setPixelRatio === 'function' && oldPixelRatio !== 1) {
            gl.setPixelRatio(1)
            ratioChanged = true
          }
          gl.setSize(renderSize, renderSize, false)
          resized = true
          gl.setScissorTest(false)

          drawCamera.position.set(0, cameraDist, 0.1)
          drawCamera.up.set(0, 0, -1)
          drawCamera.lookAt(0, 0, 0)
          gl.render(drawScene, drawCamera)
          urlTop = gl.domElement.toDataURL('image/png')

          drawCamera.position.set(0, 0.1, cameraDist)
          drawCamera.up.set(0, 1, 0)
          drawCamera.lookAt(0, 0, 0)
          gl.render(drawScene, drawCamera)
          urlFront = gl.domElement.toDataURL('image/png')

          // Вид сбоку (справа): камера на +X, вертикаль — Y
          drawCamera.position.set(cameraDist, 0, 0)
          drawCamera.up.set(0, 1, 0)
          drawCamera.lookAt(0, 0, 0)
          gl.render(drawScene, drawCamera)
          urlSide = gl.domElement.toDataURL('image/png')

          drawCamera.position.set(cameraDist, cameraDist, cameraDist)
          drawCamera.up.set(0, 1, 0)
          drawCamera.lookAt(0, 0, 0)
          gl.render(drawScene, drawCamera)
          urlIso = gl.domElement.toDataURL('image/png')
        } finally {
          if (resized) gl.setSize(oldSize.x, oldSize.y, false)
          if (ratioChanged) gl.setPixelRatio(oldPixelRatio)
          if (oldScissorTest !== null && typeof gl.setScissorTest === 'function') {
            gl.setScissorTest(oldScissorTest)
          }
          invalidate()
        }

        const [topImg, frontImg, sideImg, isoImg, logoImg] = await Promise.all([
          loadImage(urlTop),
          loadImage(urlFront),
          loadImage(urlSide),
          loadImage(urlIso),
          loadImage('/jewelcast-logo-dark.png'),
        ])
        if (cancelled) return
        const canvas = document.createElement('canvas')
        canvas.width = SHEET_W
        canvas.height = SHEET_H
        const ctx = canvas.getContext('2d')
        drawSheet(ctx, {
          topImg,
          frontImg,
          sideImg,
          isoImg,
          logoImg,
          stats,
          weight,
          material: activeMaterial,
          modelTitle: modelName || 'Без названия',
          fileName: modelFileName || modelName || 'model.stl',
          ownerName: modelOwnerName || '—',
          dateStr: new Date().toLocaleDateString('ru-RU'),
          meshCheck,
          partsCount,
          stonesTable,
          inkSaver: exportInkSaver,
        })
        await downloadCanvas(canvas, setIsExporting, modelName, exportFormat)
      }
      run().catch(fail)
    } catch (error) {
      fail(error)
    }

    return () => {
      cancelled = true
      drawGeometry?.dispose()
      edgeGeometry?.dispose()
      fillMaterial?.dispose()
      outlineMaterial?.dispose()
      edgeMaterial?.dispose()
    }
  }, [
    isExporting, geometry, gl, setIsExporting, invalidate,
  ])

  return null
}

function canvasToJpegBytes(canvas, quality = 0.94) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(async (blob) => {
      if (!blob) {
        reject(new Error('Не удалось подготовить изображение для PDF'))
        return
      }
      try {
        resolve(new Uint8Array(await blob.arrayBuffer()))
      } catch (error) {
        reject(error)
      }
    }, 'image/jpeg', quality)
  })
}

function buildPdfFromJpeg(jpeg, width, height) {
  const encoder = new TextEncoder()
  const chunks = []
  let length = 0
  const push = (part) => {
    const bytes = typeof part === 'string' ? encoder.encode(part) : part
    chunks.push(bytes)
    length += bytes.length
  }
  const offsets = [0]
  const pageW = 841.89
  const pageH = 595.28

  push('%PDF-1.4\n')
  offsets[1] = length
  push('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n')
  offsets[2] = length
  push('2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n')
  offsets[3] = length
  push(`3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageW} ${pageH}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>\nendobj\n`)
  offsets[4] = length
  push(`4 0 obj\n<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`)
  push(jpeg)
  push('\nendstream\nendobj\n')
  const content = `q ${pageW} 0 0 ${pageH} 0 0 cm\n/Im0 Do\nQ\n`
  offsets[5] = length
  push(`5 0 obj\n<< /Length ${encoder.encode(content).length} >>\nstream\n${content}endstream\nendobj\n`)
  const xrefOffset = length
  push(`xref\n0 6\n0000000000 65535 f \n${offsets.slice(1).map((off) => `${String(off).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`)

  return new Blob(chunks, { type: 'application/pdf' })
}

function canvasToBlob(canvas, type, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob)
      else reject(new Error('Не удалось сохранить техкарту'))
    }, type, quality)
  })
}

async function downloadCanvas(canvas, setIsExporting, modelName, exportFormat = 'png') {
  const safeName = String(modelName || 'model').replace(/[\\/:*?"<>|«»]/g, '').trim().replace(/\s+/g, '_') || 'model'
  try {
    if (exportFormat === 'pdf') {
      const jpeg = await canvasToJpegBytes(canvas)
      downloadBlob(buildPdfFromJpeg(jpeg, canvas.width, canvas.height), `JewelCast_${safeName}.pdf`)
      return
    }
    const png = await canvasToBlob(canvas, 'image/png')
    downloadBlob(png, `JewelCast_${safeName}.png`)
  } finally {
    setIsExporting(false)
  }
}
