import { useEffect, useRef, useState } from 'react'
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader'
import Modal from './ui/Modal'
import { Spinner } from './ui/Bits'
import { api, formatBytes } from '../api'
import {
  prepareModelUpload,
  fileToBase64,
  uploadFileWithProgress,
  isAbortError,
  MAX_MODEL_TOTAL_BYTES,
  MAX_MODEL_PARTS,
} from '../upload'
import {
  TURNTABLE_FRAMES,
  TURNTABLE_AXES,
  TURNTABLE_ORBIT_YAW,
  TURNTABLE_ORBIT_PITCH,
  TURNTABLE_WIDTH,
  TURNTABLE_HEIGHT,
  makeTurntableAllFrames,
} from '../thumbnail'
import { linkPasswordError, generateLinkPassword } from '../linkPassword'
import { DFM_THIN_WALL_MM, summarizeDfm } from '../dfm'
import { calculateStoneCarats, extractModelComponents, guessComponentRole, isConvertibleModelFile, isStlModelFile, isSupportedModelFile, mergeStlFilesToOne, MODEL_ACCEPT, MODEL_FORMATS_LABEL, UNSUPPORTED_MODEL_MESSAGE } from '../components3d'
import { UploadIcon, PlusIcon, TrashIcon, ChevronDownIcon, ShieldIcon } from './ui/icons'

const SECURITY_PRESETS = [
  {
    id: 'open',
    label: '3D + скачивание',
    hint: 'По умолчанию',
    desc: '3D-просмотр и скачивание STL/техкарты. Обычная ссылка для клиента.',
  },
  {
    id: 'edits',
    label: '3D без скачивания',
    hint: '',
    desc: 'Интерактивный 3D и правки точками. Скачивание STL и техкарты запрещено.',
  },
  {
    id: 'strict',
    label: 'Максимальная защита',
    hint: 'Защищённый 2D',
    desc: 'Три 2D-проекции и свободный обзор без 3D и скачивания. Одноразовый пароль, 7 дней.',
  },
]

const PASSWORD_MODES = [
  { id: 'none', label: 'Без пароля' },
  { id: 'static', label: 'Обычный' },
  { id: 'oneTime', label: 'Одноразовый' },
]

const EXPIRY_OPTIONS = [
  { days: 1, label: '1 день' },
  { days: 7, label: '7 дней' },
  { days: 30, label: '30 дней' },
  { days: null, label: 'Бессрочно' },
]

function isStlFile(file) {
  return isStlModelFile(file)
}

function fileIdentity(file) {
  return `${file?.name || ''}:${file?.size || 0}:${file?.lastModified || 0}`
}

function resolvePartName(part, index) {
  const raw = typeof part?.name === 'string' ? part.name.trim() : ''
  if (raw) return raw.slice(0, 80)
  const base = typeof part?.fileName === 'string'
    ? part.fileName.replace(/\.stl$/i, '').replace(/[_-]+/g, ' ').trim()
    : ''
  return base.slice(0, 80) || `Деталь ${index + 1}`
}

function normalizeUsage(raw) {
  if (!raw || typeof raw !== 'object') return null
  const source = raw.usage && typeof raw.usage === 'object' ? raw.usage : raw
  const usedBytes = Number(source.usedBytes)
  const maxBytes = Number(source.maxBytes ?? source.limitBytes)
  const activeCount = Number(source.activeCount)
  const maxModels = Number(source.maxModels)
  const hasBytes = Number.isFinite(usedBytes) && Number.isFinite(maxBytes) && maxBytes > 0
  const hasModels = Number.isFinite(activeCount) && Number.isFinite(maxModels) && maxModels > 0
  if (!hasBytes && !hasModels) return null
  return {
    usedBytes: hasBytes ? usedBytes : null,
    maxBytes: hasBytes ? maxBytes : null,
    activeCount: hasModels ? activeCount : null,
    maxModels: hasModels ? maxModels : null,
  }
}

function describeRequestError(error, fallback) {
  const message = typeof error?.message === 'string' ? error.message.trim() : ''
  const status = Number(error?.status)
  const hasServerMessage = message && message !== 'Что-то пошло не так' && message !== 'Ошибка запроса'
  if (status === 403) return hasServerMessage ? message : 'Недостаточно прав для этого действия'
  if (status === 409) return hasServerMessage ? message : 'Действие сейчас недоступно — попробуйте позже'
  if (status === 413) return hasServerMessage ? message : 'Недостаточно места в хранилище'
  if (status === 429) return hasServerMessage ? message : 'Слишком много запросов. Попробуйте позже.'
  if (status === 401) return hasServerMessage ? message : 'Сессия истекла — войдите заново'
  if (!status && (error instanceof TypeError || /failed to fetch|networkerror|network request failed|load failed/i.test(message))) {
    return 'Нет связи с сервером. Проверьте подключение и попробуйте ещё раз.'
  }
  return message || fallback
}

export default function UploadModal({ open, onClose, onUploaded, usage = null }) {
  const [prepared, setPrepared] = useState(null)
  const [parts, setParts] = useState([])
  const [busy, setBusy] = useState(false)
  const [partsBusy, setPartsBusy] = useState(false)
  const [phase, setPhase] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [dragging, setDragging] = useState(false)
  const [directUpload, setDirectUpload] = useState(null)
  const [configError, setConfigError] = useState('')
  const [configAttempt, setConfigAttempt] = useState(0)
  const [storage, setStorage] = useState(null)
  const [progress, setProgress] = useState(null)
  const [strictMode, setStrictMode] = useState(false)
  const [aiProtection, setAiProtection] = useState(true)
  const [allowDownloads, setAllowDownloads] = useState(true)
  const [passwordMode, setPasswordMode] = useState('none')
  const [linkPassword, setLinkPassword] = useState('')
  const [showLinkPassword, setShowLinkPassword] = useState(false)
  const [expiryDays, setExpiryDays] = useState(null)
  const [postUpload, setPostUpload] = useState(null)
  const mainInputRef = useRef(null)
  const partsInputRef = useRef(null)
  const aliveRef = useRef(true)
  const openRef = useRef(open)
  const pickLockRef = useRef(false)
  const partsLockRef = useRef(false)
  const uploadLockRef = useRef(false)
  const pickSeqRef = useRef(0)
  const partsSeqRef = useRef(0)
  const uploadSeqRef = useRef(0)
  const abortRef = useRef(null)
  const directKeysRef = useRef(new Map())
  const createdModelRef = useRef(null)

  useEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
      try {
        abortRef.current?.abort?.()
      } catch {
        // ignore
      }
    }
  }, [])

  useEffect(() => {
    openRef.current = open
    if (!open) {
      try {
        abortRef.current?.abort?.()
      } catch {
        // ignore
      }
      abortRef.current = null
      pickSeqRef.current += 1
      partsSeqRef.current += 1
      uploadSeqRef.current += 1
      pickLockRef.current = false
      partsLockRef.current = false
      uploadLockRef.current = false
      directKeysRef.current.clear()
      setPrepared(null)
      setParts([])
      setBusy(false)
      setPartsBusy(false)
      setPhase('')
      setError('')
      setNotice('')
      setDragging(false)
      setProgress(null)
      setStorage(null)
      setStrictMode(false)
      setAiProtection(true)
      setAllowDownloads(true)
      setPasswordMode('none')
      setLinkPassword('')
      setShowLinkPassword(false)
      setExpiryDays(null)
      setPostUpload(null)
      createdModelRef.current = null
    }
  }, [open])

  useEffect(() => {
    if (!open) return undefined
    let alive = true
    setDirectUpload(null)
    setConfigError('')
    api.getConfig()
      .then((data) => {
        if (!alive) return
        setDirectUpload(Boolean(data?.uploads?.direct))
      })
      .catch((err) => {
        if (!alive) return
        setDirectUpload(null)
        setConfigError(describeRequestError(err, 'Не удалось проверить хранилище загрузок'))
      })
    return () => {
      alive = false
    }
  }, [open, configAttempt])

  useEffect(() => {
    if (!open) return undefined
    let alive = true
    setStorage(null)
    api.request('/api/me/storage')
      .then((data) => {
        if (alive) setStorage(normalizeUsage(data))
      })
      .catch(() => {
        // Эндпоинт может быть недоступен — лимиты покажем из prop usage, если он передан
        if (alive) setStorage(null)
      })
    return () => {
      alive = false
    }
  }, [open])

  const storageUsage = normalizeUsage(storage)
  const propUsage = normalizeUsage(usage)
  const quota = storageUsage || propUsage ? {
    usedBytes: storageUsage?.usedBytes ?? propUsage?.usedBytes ?? null,
    maxBytes: storageUsage?.maxBytes ?? propUsage?.maxBytes ?? null,
    activeCount: propUsage?.activeCount ?? storageUsage?.activeCount ?? null,
    maxModels: propUsage?.maxModels ?? storageUsage?.maxModels ?? null,
  } : null
  const preparedDfm = summarizeDfm(prepared?.meshCheck)
  const selectedBytes = (prepared?.file?.size || 0)
    + parts.reduce((sum, part) => sum + (part.file?.size || 0), 0)
  const freeBytes = quota && quota.maxBytes != null && quota.usedBytes != null
    ? Math.max(0, quota.maxBytes - quota.usedBytes)
    : null
  const overQuota = Boolean(prepared && freeBytes != null && selectedBytes > freeBytes)
  const activePreset = strictMode && !allowDownloads && passwordMode === 'oneTime' && expiryDays === 7
    ? 'strict'
    : (!strictMode && !allowDownloads && passwordMode === 'none' && expiryDays === null
      ? 'edits'
      : (!strictMode && allowDownloads && passwordMode === 'none' && expiryDays === null
        ? 'open'
        : 'custom'))

  const clearPostUploadMessage = () => {
    setError('')
    setNotice('')
  }

  const applySecurityPreset = (presetId) => {
    if (busy || partsBusy) return
    clearPostUploadMessage()
    if (presetId === 'strict') {
      setStrictMode(true)
      setAiProtection(true)
      setAllowDownloads(false)
      setPasswordMode('oneTime')
      setExpiryDays(7)
      setLinkPassword('')
      setShowLinkPassword(false)
    } else if (presetId === 'edits') {
      setStrictMode(false)
      setAllowDownloads(false)
      setPasswordMode('none')
      setExpiryDays(null)
      setLinkPassword('')
      setShowLinkPassword(false)
    } else if (presetId === 'open') {
      setStrictMode(false)
      setAllowDownloads(true)
      setPasswordMode('none')
      setExpiryDays(null)
      setLinkPassword('')
      setShowLinkPassword(false)
    }
  }

  const finalizeSecuritySetup = async (model, signal, stillCurrent) => {
    const modelId = model?.id
    if (!modelId) throw new Error('Модель не создана')
    // Сначала готовим и сохраняем 2D-кадры (если включён защищённый режим), и только
    // затем одной операцией создаём ссылку сразу с нужными настройками защиты.
    // Если генерация/сохранение кадров или проверка настроек не удались, активная
    // ссылка с небезопасными настройками по умолчанию не появится.
    if (strictMode) {
      if (stillCurrent()) setPhase('Готовим 2D-проекции и свободный обзор для защищённого режима…')
      const file = prepared?.file
      if (!file) throw new Error('Файл модели недоступен для 2D-проекций')
      let buffer
      try {
        buffer = await file.arrayBuffer()
      } catch {
        throw new Error('Не удалось прочитать файл для 2D-проекций')
      }
      if (signal?.aborted) {
        const aborted = new Error('Операция отменена')
        aborted.name = 'AbortError'
        throw aborted
      }
      const geometry = new STLLoader().parse(buffer)
      let frameSets = {}
      try {
        frameSets = makeTurntableAllFrames(geometry, '#C0C5CE', {
          count: TURNTABLE_FRAMES,
          width: TURNTABLE_WIDTH,
          height: TURNTABLE_HEIGHT,
          protected: aiProtection,
        })
      } finally {
        geometry?.dispose?.()
      }
      const frames = []
      const projections = {}
      for (const axis of TURNTABLE_AXES) {
        const list = Array.isArray(frameSets?.[axis]) ? frameSets[axis] : []
        if (list.length < 8) throw new Error('Браузер не смог отрисовать 2D-проекции (проверьте WebGL)')
        projections[axis] = list.length
        frames.push(...list)
      }
      const orbitFrames = Array.isArray(frameSets?.orbit) ? frameSets.orbit : []
      const orbitYaw = Number(frameSets?.orbitMeta?.yaw) || TURNTABLE_ORBIT_YAW
      const orbitPitch = Number(frameSets?.orbitMeta?.pitch) || TURNTABLE_ORBIT_PITCH
      if (orbitFrames.length !== orbitYaw * orbitPitch) {
        throw new Error('Браузер не смог отрисовать свободный обзор (проверьте WebGL)')
      }
      frames.push(...orbitFrames)
      if (stillCurrent()) setPhase('Сохраняем 2D-проекции и свободный обзор на сервере…')
      await api.request(`/api/models/${encodeURIComponent(modelId)}/view-frames`, {
        method: 'POST',
        body: {
          frames,
          projections,
          orbit: { yaw: orbitYaw, pitch: orbitPitch },
          width: TURNTABLE_WIDTH,
          height: TURNTABLE_HEIGHT,
          aiProtection: Boolean(aiProtection),
        },
        signal,
      })
    }
    const payload = {
      downloadsDisabled: !allowDownloads,
      strictMode: Boolean(strictMode),
      aiProtection: Boolean(aiProtection),
    }
    if (expiryDays != null) {
      payload.expiresAt = new Date(Date.now() + expiryDays * 24 * 60 * 60 * 1000).toISOString()
    }
    if (passwordMode !== 'none') {
      payload.passwordOneTime = passwordMode === 'oneTime'
      const custom = linkPassword.trim()
      if (custom) payload.password = custom
      else payload.generatePassword = true
    }
    if (stillCurrent()) setPhase('Создаём ссылку и применяем защиту…')
    // POST /api/models/:id/share атомарно создаёт ссылку и применяет переданные
    // настройки (скачивание, защищённый режим, срок, пароль).
    return api.request(`/api/models/${encodeURIComponent(modelId)}/share`, {
      method: 'POST',
      body: payload,
      signal,
    })
  }

  const applyPostUploadSecurity = async (model, signal, stillCurrent, { notifyCreated = false } = {}) => {
    if (notifyCreated) {
      createdModelRef.current = model
      if (aliveRef.current && model) onUploaded?.(model)
    }
    try {
      await finalizeSecuritySetup(model, signal, stillCurrent)
      if (!aliveRef.current || !stillCurrent()) return { ok: false, stale: true }
      createdModelRef.current = null
      setPostUpload(null)
      if (aliveRef.current && model) onUploaded?.(model)
      return { ok: true }
    } catch (err) {
      if (!aliveRef.current || !stillCurrent()) return { ok: false, stale: true }
      if (isAbortError(err) || signal?.aborted) {
        setNotice('Модель загружена, но публичная ссылка не создана — настройка защиты отменена. Нажмите «Повторить настройку» или настройте ссылку вручную.')
        setPostUpload({ id: model.id, name: model.name })
        return { ok: false, aborted: true }
      }
      setNotice('')
      setError(`Модель загружена, но ссылка не создана: ${describeRequestError(err, 'ошибка настройки')}. Нажмите «Повторить настройку» или закройте окно и настройте ссылку вручную — до этого публичной ссылки нет.`)
      setPostUpload({ id: model.id, name: model.name })
      return { ok: false, error: err }
    }
  }

  const retrySecurity = async () => {
    if (!postUpload || busy || uploadLockRef.current) return
    const customPassword = linkPassword.trim()
    if (passwordMode !== 'none' && customPassword) {
      const issue = linkPasswordError(customPassword)
      if (issue) {
        setError(issue)
        return
      }
    }
    const seq = ++uploadSeqRef.current
    uploadLockRef.current = true
    const controller = new AbortController()
    abortRef.current = controller
    const signal = controller.signal
    const stillCurrent = () => aliveRef.current && openRef.current && seq === uploadSeqRef.current
    setBusy(true)
    setError('')
    setNotice('')
    setPhase(strictMode ? 'Готовим 2D-проекции и защиту ссылки…' : 'Настраиваем защиту ссылки…')
    try {
      const outcome = await applyPostUploadSecurity(postUpload, signal, stillCurrent)
      if (outcome.ok && stillCurrent()) onClose?.()
    } finally {
      if (abortRef.current === controller) abortRef.current = null
      if (seq === uploadSeqRef.current) {
        uploadLockRef.current = false
        if (aliveRef.current && openRef.current) {
          setBusy(false)
          setPhase('')
        }
      }
    }
  }

  const pickInitial = async (files) => {
    if (pickLockRef.current || partsLockRef.current || uploadLockRef.current) return
    const all = Array.from(files || [])
    if (!all.length) return
    const gltfFile = all.find(isConvertibleModelFile)
    if (gltfFile) {
      const seq = ++pickSeqRef.current
      pickLockRef.current = true
      const controller = new AbortController()
      abortRef.current = controller
      const signal = controller.signal
      setError('')
      setNotice('')
      setBusy(true)
      setPhase('Читаем ' + gltfFile.name.split('.').pop().toUpperCase() + ' и разбираем на компоненты…')
      try {
        const extracted = await extractModelComponents(gltfFile)
        if (!aliveRef.current || !openRef.current || seq !== pickSeqRef.current) return
        const data = await prepareModelUpload(extracted.assemblyFile, { withThumbnail: true, signal })
        if (!aliveRef.current || !openRef.current || seq !== pickSeqRef.current) return
        setPrepared({ ...data, name: gltfFile.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim() || data.name })
        const added = []
        for (const comp of extracted.components.slice(0, MAX_MODEL_PARTS)) {
          if (!aliveRef.current || !openRef.current || seq !== pickSeqRef.current) return
          const partData = await prepareModelUpload(comp.file, { withThumbnail: false, signal })
          added.push({
            name: comp.name || partData.name,
            role: comp.role || guessComponentRole(comp.name || partData.fileName),
            fileName: partData.fileName,
            file: partData.file,
            stats: partData.stats,
            meshCheck: partData.meshCheck,
          })
        }
        if (aliveRef.current && openRef.current && seq === pickSeqRef.current) {
          setParts(added)
        }
      } catch (err) {
        if (aliveRef.current && openRef.current && seq === pickSeqRef.current && !isAbortError(err)) {
          setError(err?.message || 'Не удалось разобрать файл')
        }
      } finally {
        if (abortRef.current === controller) abortRef.current = null
        if (seq === pickSeqRef.current) {
          pickLockRef.current = false
          if (aliveRef.current && openRef.current) {
            setBusy(false)
            setPhase('')
          }
        }
      }
      return
    }
    const stl = all.filter(isStlFile)
    const rejected = all.filter((file) => !isSupportedModelFile(file))
    if (!stl.length) {
      setError(UNSUPPORTED_MODEL_MESSAGE)
      return
    }
    const [assemblyFile, ...restFiles] = stl
    const seq = ++pickSeqRef.current
    pickLockRef.current = true
    const controller = new AbortController()
    abortRef.current = controller
    const signal = controller.signal
    let addedParts = []
    setError('')
    setNotice('')
    setBusy(true)
    setPhase('Читаем сборку и считаем объём…')
    try {
      const data = await prepareModelUpload(assemblyFile, { withThumbnail: true, signal })
      if (!aliveRef.current || !openRef.current || seq !== pickSeqRef.current) return
      setPrepared(data)
      let nextError = rejected.length
        ? `Пропущены неподдерживаемые файлы: ${rejected.map((file) => file?.name || 'файл').join(', ')}`
        : ''
      if (restFiles.length) {
        setPhase(`Читаем детали (${restFiles.length})…`)
        const added = []
        addedParts = added
        const failed = []
        let totalBytes = data.file?.size || 0
        for (const file of restFiles) {
          if (!aliveRef.current || !openRef.current || seq !== pickSeqRef.current) return
          if (added.length >= MAX_MODEL_PARTS) {
            failed.push(`${file.name || 'файл'}: максимум ${MAX_MODEL_PARTS} деталей`)
            continue
          }
          if (totalBytes + (file.size || 0) > MAX_MODEL_TOTAL_BYTES) {
            failed.push(`${file.name || 'файл'}: суммарный размер больше 200 МБ`)
            continue
          }
          try {
            const partData = await prepareModelUpload(file, { withThumbnail: false, signal })
            added.push({
              name: partData.name,
              role: guessComponentRole(partData.name || partData.fileName),
              fileName: partData.fileName,
              file: partData.file,
              stats: partData.stats,
              meshCheck: partData.meshCheck,
            })
            totalBytes += file.size || 0
          } catch (err) {
            if (isAbortError(err)) throw err
            failed.push(`${file.name || 'файл'}: ${err?.message || 'не удалось прочитать'}`)
          }
        }
        addedParts = added
        if (!aliveRef.current || !openRef.current || seq !== pickSeqRef.current) return
        if (added.length) setParts(added)
        if (failed.length) {
          const failureText = failed.length === 1
            ? `Не удалось добавить деталь ${failed[0]}`
            : `Не удалось добавить детали: ${failed.join('; ')}`
          nextError = [nextError, failureText].filter(Boolean).join('. ')
        }
      }
      if (nextError) setError(nextError)
    } catch (err) {
      if (!aliveRef.current || !openRef.current || seq !== pickSeqRef.current) return
      if (isAbortError(err) || signal.aborted) {
        if (addedParts.length) setParts(addedParts)
        setNotice('Чтение файла отменено — можно выбрать файлы заново')
      } else {
        setError(describeRequestError(err, 'Не удалось прочитать STL'))
        setPrepared(null)
      }
    } finally {
      if (abortRef.current === controller) abortRef.current = null
      if (seq === pickSeqRef.current) {
        pickLockRef.current = false
        if (aliveRef.current && openRef.current) {
          setBusy(false)
          setPhase('')
        }
      }
    }
  }

  const addParts = async (files) => {
    if (partsLockRef.current || pickLockRef.current || uploadLockRef.current) return
    const all = Array.from(files || [])
    if (!all.length) return
    const list = all.filter(isSupportedModelFile)
    const rejected = all.filter((file) => !isSupportedModelFile(file))
    if (!list.length) {
      setError(UNSUPPORTED_MODEL_MESSAGE)
      return
    }
    if (parts.length + list.length > MAX_MODEL_PARTS) {
      setError(`Слишком много деталей: максимум ${MAX_MODEL_PARTS}`)
      return
    }
    const totalBytes = (prepared?.file?.size || 0)
      + parts.reduce((sum, part) => sum + (part.file?.size || 0), 0)
      + list.reduce((sum, file) => sum + (file.size || 0), 0)
    if (totalBytes > MAX_MODEL_TOTAL_BYTES) {
      setError('Суммарный размер сборки и деталей больше 200 МБ')
      return
    }
    const seq = ++partsSeqRef.current
    partsLockRef.current = true
    const controller = new AbortController()
    abortRef.current = controller
    const signal = controller.signal
    setPartsBusy(true)
    setNotice('')
    setError('')
    const added = []
    const failed = rejected.map((file) => `${file?.name || 'файл'}: ${UNSUPPORTED_MODEL_MESSAGE.toLowerCase()}`)
    try {
      for (const file of list) {
        if (!aliveRef.current || !openRef.current || seq !== partsSeqRef.current) return
        try {
          if (isConvertibleModelFile(file)) {
            const extracted = await extractModelComponents(file)
            for (const comp of extracted.components) {
              if (added.length >= MAX_MODEL_PARTS) break
              const compData = await prepareModelUpload(comp.file, { withThumbnail: false, signal })
              added.push({
                name: comp.name || compData.name,
                role: comp.role || guessComponentRole(comp.name || compData.fileName),
                fileName: compData.fileName,
                file: compData.file,
                stats: compData.stats,
                meshCheck: compData.meshCheck,
              })
            }
            continue
          }
          const data = await prepareModelUpload(file, { withThumbnail: false, signal })
          added.push({
            name: data.name,
            fileName: data.fileName,
            file: data.file,
            stats: data.stats,
            meshCheck: data.meshCheck,
          })
        } catch (err) {
          if (isAbortError(err)) throw err
          failed.push(`${file.name || 'файл'}: ${err?.message || 'не удалось прочитать'}`)
        }
      }
      if (!aliveRef.current || !openRef.current || seq !== partsSeqRef.current) return
      if (added.length) setParts((current) => [...current, ...added])
      if (failed.length) {
        setError(failed.length === 1
          ? `Не удалось добавить деталь ${failed[0]}`
          : `Не удалось добавить детали: ${failed.join('; ')}`)
      }
    } catch (err) {
      if (!aliveRef.current || !openRef.current || seq !== partsSeqRef.current) return
      if (isAbortError(err) || signal.aborted) {
        if (added.length) setParts((current) => [...current, ...added])
        setNotice('Добавление деталей отменено')
      } else {
        setError(describeRequestError(err, 'Не удалось добавить детали'))
      }
    } finally {
      if (abortRef.current === controller) abortRef.current = null
      if (seq === partsSeqRef.current) {
        partsLockRef.current = false
        if (aliveRef.current && openRef.current) setPartsBusy(false)
      }
    }
  }

  const togglePartRole = (index, nextRole) => {
    setParts((current) => current.map((part, i) => (i === index ? { ...part, role: nextRole } : part)))
  }

  const updatePartName = (index, name) => {
    setParts((current) => current.map((part, i) => (i === index ? { ...part, name } : part)))
  }

  const movePart = (index, delta) => {
    if (busy || partsBusy) return
    setParts((current) => {
      const target = index + delta
      if (target < 0 || target >= current.length) return current
      const next = [...current]
      const [item] = next.splice(index, 1)
      next.splice(target, 0, item)
      return next
    })
  }

  const removePart = (index) => {
    if (busy || partsBusy) return
    setParts((current) => current.filter((_, i) => i !== index))
  }

  const cancelActive = () => {
    const controller = abortRef.current
    if (!controller) return
    try {
      controller.abort()
    } catch {
      // ignore
    }
    setPhase((current) => current || 'Отменяем…')
  }

  const upload = async () => {
    if (!prepared || uploadLockRef.current || pickLockRef.current || partsLockRef.current) return
    if (directUpload === null) {
      setError(configError || 'Подождите секунду — проверяем хранилище загрузок')
      return
    }
    const selected = prepared
    const allTaggedParts = parts.map((part, index) => ({ ...part, name: resolvePartName(part, index), role: part.role === 'stone' ? 'stone' : 'metal' }))
    const selectedParts = allTaggedParts.filter((part) => part.role !== 'stone')
    const stoneParts = allTaggedParts.filter((part) => part.role === 'stone')
    const attachStoneParts = async (createdModel) => {
      if (!stoneParts.length || !createdModel?.id) return createdModel
      if (stillCurrent()) setPhase('Объединяем вставки и считаем караты…')
      try {
        const merged = await mergeStlFilesToOne(stoneParts.map((p) => p.file), 'stones.stl')
        const stonesBase64 = await fileToBase64(merged.file, { signal })
        const res = await api.request(`/api/models/${encodeURIComponent(createdModel.id)}/stones`, {
          method: 'POST',
          body: { fileName: merged.file.name, dataBase64: stonesBase64, stats: merged.stats },
          signal,
        })
        return res?.model || createdModel
      } catch {
        return createdModel
      }
    }
    const totalBytes = (selected.file?.size || 0)
      + selectedParts.reduce((sum, part) => sum + (part.file?.size || 0), 0)
    if (totalBytes > MAX_MODEL_TOTAL_BYTES) {
      setError('Суммарный размер сборки и деталей больше 200 МБ')
      return
    }
    if (overQuota) {
      setError('Недостаточно места в хранилище: выбранные файлы не помещаются в оставшийся лимит')
      return
    }
    if (passwordMode !== 'none' && linkPassword.trim()) {
      const passwordIssue = linkPasswordError(linkPassword)
      if (passwordIssue) {
        setError(passwordIssue)
        return
      }
    }
    const seq = ++uploadSeqRef.current
    uploadLockRef.current = true
    const controller = new AbortController()
    abortRef.current = controller
    const signal = controller.signal
    const stillCurrent = () => aliveRef.current && openRef.current && seq === uploadSeqRef.current
    const cleanName = (selected.name || '').trim().slice(0, 160) || 'Без названия'
    const percentOf = (loaded) => (totalBytes > 0 ? Math.min(100, Math.round((Math.min(totalBytes, loaded) / totalBytes) * 100)) : 0)
    setBusy(true)
    setNotice('')
    setError('')
    setPhase(selectedParts.length ? 'Загружаем сборку и детали…' : 'Загружаем модель в библиотеку…')
    setProgress({
      loaded: 0,
      total: totalBytes,
      percent: 0,
      fileName: '',
      fileLoaded: 0,
      fileTotal: 0,
      filePercent: 0,
    })
    try {
      if (directUpload) {
        let retriedAfterExpired = false
        while (true) {
          let completedBytes = 0
          const uploadDirectFile = async (file, fileName) => {
            const identity = fileIdentity(file)
            const cachedKey = directKeysRef.current.get(identity)
            if (cachedKey) {
              completedBytes += file.size || 0
              if (stillCurrent()) {
                setProgress({
                  loaded: Math.min(totalBytes, completedBytes),
                  total: totalBytes,
                  percent: percentOf(completedBytes),
                  fileName,
                  fileLoaded: file.size || 0,
                  fileTotal: file.size || 0,
                  filePercent: 100,
                })
              }
              return cachedKey
            }
            if (stillCurrent()) setPhase(`Загружаем ${fileName} в хранилище…`)
            const presigned = await api.request('/api/uploads/presign', {
              method: 'POST',
              body: { fileName, size: file.size },
              signal,
            })
            if (!presigned?.uploadUrl || !presigned?.key) {
              throw new Error('Сервер не вернул адрес для загрузки файла')
            }
            if (stillCurrent()) {
              setProgress({
                loaded: Math.min(totalBytes, completedBytes),
                total: totalBytes,
                percent: percentOf(completedBytes),
                fileName,
                fileLoaded: 0,
                fileTotal: file.size || 0,
                filePercent: 0,
              })
            }
            const baseCompleted = completedBytes
            await uploadFileWithProgress(
              presigned.uploadUrl,
              file,
              presigned.headers || { 'Content-Type': 'model/stl' },
              {
                signal,
                onProgress: ({ loaded, total, percent }) => {
                  if (!stillCurrent()) return
                  const overallLoaded = Math.min(totalBytes, baseCompleted + loaded)
                  setProgress({
                    loaded: overallLoaded,
                    total: totalBytes,
                    percent: percentOf(overallLoaded),
                    fileName,
                    fileLoaded: loaded,
                    fileTotal: total || file.size || 0,
                    filePercent: percent,
                  })
                },
              },
            )
            directKeysRef.current.set(identity, presigned.key)
            completedBytes = baseCompleted + (file.size || 0)
            if (stillCurrent()) {
              setProgress({
                loaded: Math.min(totalBytes, completedBytes),
                total: totalBytes,
                percent: percentOf(completedBytes),
                fileName,
                fileLoaded: file.size || 0,
                fileTotal: file.size || 0,
                filePercent: 100,
              })
            }
            return presigned.key
          }

          const directKey = await uploadDirectFile(selected.file, selected.fileName)
          if (!stillCurrent()) return
          const directParts = []
          for (const part of selectedParts) {
            if (!stillCurrent()) return
            const storedKey = await uploadDirectFile(part.file, part.fileName)
            directParts.push({
              name: part.name,
              fileName: part.fileName,
              storedKey,
              stats: part.stats,
              meshCheck: part.meshCheck,
            })
          }
          const payload = {
            name: cleanName,
            fileName: selected.fileName,
            directKey,
            thumbnail: selected.thumbnail,
            stats: selected.stats,
            meshCheck: selected.meshCheck,
            parts: directParts,
          }
          if (stillCurrent()) setPhase('Сохраняем модель в библиотеке…')
          try {
            const data = await api.request('/api/models', { method: 'POST', body: payload, signal })
            if (!data?.model) throw new Error('Сервер не вернул данные модели')
            const finalModel = await attachStoneParts(data.model)
        const outcome = await applyPostUploadSecurity(finalModel, signal, stillCurrent, { notifyCreated: true })
            if (outcome.ok && stillCurrent()) onClose?.()
            return
          } catch (err) {
            if (isAbortError(err) || signal.aborted) throw err
            const code = err?.data?.error || err?.error
            if (code === 'upload_not_found') {
              // Ключи прямой загрузки истекли по TTL — сбрасываем и один раз грузим файлы заново
              directKeysRef.current.clear()
              if (!retriedAfterExpired) {
                retriedAfterExpired = true
                if (stillCurrent()) setNotice('Временная загрузка устарела — загружаем файлы заново…')
                continue
              }
            }
            throw err
          }
        }
      } else {
        if (stillCurrent()) setPhase('Кодируем файлы…')
        let completedBytes = 0
        const partsPayload = []
        for (const part of selectedParts) {
          if (!stillCurrent()) return
          const fileSize = part.file?.size || 0
          setProgress({
            loaded: completedBytes,
            total: totalBytes,
            percent: percentOf(completedBytes),
            fileName: part.fileName,
            fileLoaded: 0,
            fileTotal: fileSize,
            filePercent: 0,
          })
          const dataBase64 = await fileToBase64(part.file, { signal })
          completedBytes += fileSize
          if (!stillCurrent()) return
          setProgress({
            loaded: Math.min(totalBytes, completedBytes),
            total: totalBytes,
            percent: percentOf(completedBytes),
            fileName: part.fileName,
            fileLoaded: fileSize,
            fileTotal: fileSize,
            filePercent: 100,
          })
          partsPayload.push({
            name: part.name,
            fileName: part.fileName,
            dataBase64,
            stats: part.stats,
            meshCheck: part.meshCheck,
          })
        }
        if (!stillCurrent()) return
        setPhase('Кодируем сборку…')
        const mainSize = selected.file?.size || 0
        setProgress({
          loaded: completedBytes,
          total: totalBytes,
          percent: percentOf(completedBytes),
          fileName: selected.fileName,
          fileLoaded: 0,
          fileTotal: mainSize,
          filePercent: 0,
        })
        const dataBase64 = await fileToBase64(selected.file, { signal })
        completedBytes += mainSize
        if (!stillCurrent()) return
        setProgress({
          loaded: Math.min(totalBytes, completedBytes),
          total: totalBytes,
          percent: percentOf(completedBytes),
          fileName: selected.fileName,
          fileLoaded: mainSize,
          fileTotal: mainSize,
          filePercent: 100,
        })
        const payload = {
          name: cleanName,
          fileName: selected.fileName,
          dataBase64,
          thumbnail: selected.thumbnail,
          stats: selected.stats,
          meshCheck: selected.meshCheck,
          parts: partsPayload,
        }
        if (stillCurrent()) setPhase('Сохраняем модель в библиотеке…')
        const data = await api.request('/api/models', { method: 'POST', body: payload, signal })
        if (!data?.model) throw new Error('Сервер не вернул данные модели')
        const finalModel = await attachStoneParts(data.model)
        const outcome = await applyPostUploadSecurity(finalModel, signal, stillCurrent, { notifyCreated: true })
        if (outcome.ok && stillCurrent()) onClose?.()
      }
    } catch (err) {
      if (!stillCurrent()) return
      if (isAbortError(err) || signal.aborted) {
        setNotice('Загрузка отменена — можно повторить')
      } else {
        setNotice('')
        setError(describeRequestError(err, 'Не удалось загрузить модель'))
      }
    } finally {
      if (abortRef.current === controller) abortRef.current = null
      if (seq === uploadSeqRef.current) {
        uploadLockRef.current = false
        if (aliveRef.current && openRef.current) {
          setBusy(false)
          setPhase('')
          setProgress(null)
        }
      }
    }
  }

  const resetPicked = () => {
    if (busy || partsBusy || postUpload) return
    directKeysRef.current.clear()
    setPrepared(null)
    setParts([])
    setError('')
    setNotice('')
    setProgress(null)
  }

  return (
    <Modal
      open={open}
      onClose={busy || partsBusy ? undefined : onClose}
      title="Новая модель"
      subtitle={MODEL_FORMATS_LABEL + ": файл до 150 МБ, суммарно до 200 МБ"}
      width="max-w-2xl"
      busy={busy || partsBusy}
      footer={
        <div className="flex gap-2">
          <button
            type="button"
            onClick={postUpload ? retrySecurity : upload}
            disabled={postUpload ? busy : (!prepared || busy || partsBusy || directUpload === null || overQuota)}
            className="flex-1 min-w-0 h-11 px-3 rounded-lg bg-silver text-bg text-sm font-semibold hover:opacity-90 transition disabled:opacity-40 inline-flex items-center justify-center gap-2"
          >
            {busy && <Spinner className="w-4 h-4 shrink-0" />}
            <span className="truncate">
              {busy
                ? phase || 'Загрузка…'
                : postUpload
                  ? 'Повторить настройку'
                  : `Добавить в библиотеку${parts.length ? ` · ${parts.length} дет.` : ''}`}
            </span>
          </button>
          {busy || partsBusy ? (
            <button
              type="button"
              onClick={cancelActive}
              className="h-11 px-4 rounded-lg border border-danger/40 text-danger text-sm hover:bg-danger/10 transition shrink-0 inline-flex items-center justify-center"
            >
              Отменить
            </button>
          ) : (
            <button
              type="button"
              onClick={onClose}
              className="h-11 px-4 rounded-lg border border-border text-silver text-sm hover:border-silver/50 transition shrink-0"
            >
              {postUpload ? 'Закрыть' : 'Отмена'}
            </button>
          )}
        </div>
      }
    >
      <div className="space-y-4">
        {quota && (
          <div className="rounded-xl border border-border bg-bg/50 px-3.5 py-2.5 text-[11px] text-muted leading-relaxed">
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
              {quota.maxBytes != null && quota.usedBytes != null ? (
                <span>
                  Свободно в хранилище:{' '}
                  <span className="font-semibold text-silver">{formatBytes(freeBytes)}</span>{' '}
                  из {formatBytes(quota.maxBytes)}
                </span>
              ) : (
                <span>Лимиты хранилища</span>
              )}
              {quota.maxModels != null && (
                <span>Модели: {quota.activeCount} / {quota.maxModels}</span>
              )}
            </div>
            {prepared && selectedBytes > 0 && (
              <div className={overQuota ? 'mt-1 text-danger' : 'mt-1'}>
                Выбрано файлов на {formatBytes(selectedBytes)}
                {overQuota ? ' — не помещается в оставшееся место. Уберите детали или освободите место в библиотеке.' : ''}
              </div>
            )}
          </div>
        )}

        {postUpload && (
          <div role="status" className="rounded-xl border border-amber-400/30 bg-amber-400/10 px-3.5 py-2.5 text-xs text-amber-100 leading-relaxed">
            Модель «{postUpload.name}» уже загружена в библиотеку. Проверьте настройки безопасности ниже и нажмите «Повторить настройку» — ссылка и защита будут созданы без повторной загрузки файла.
          </div>
        )}

        {configError && (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-danger/30 bg-danger/10 px-3.5 py-2.5 text-xs text-danger leading-relaxed">
            <span className="min-w-0 flex-1">{configError}. Без проверки хранилища большие файлы могут не загрузиться.</span>
            <button
              type="button"
              onClick={() => setConfigAttempt((value) => value + 1)}
              disabled={busy}
              className="h-11 desktop:h-9 px-3 rounded-lg border border-border bg-bg/40 text-xs text-silver hover:border-silver/50 transition disabled:opacity-40 shrink-0"
            >
              Повторить
            </button>
          </div>
        )}

        {busy && progress && (
          <div className="rounded-xl border border-border bg-bg/60 px-3.5 py-3 space-y-2" aria-live="polite">
            <div className="flex items-center justify-between gap-2 text-[11px] text-muted">
              <span className="min-w-0 truncate">
                {progress.fileName ? `Файл: ${progress.fileName}` : phase || 'Загрузка…'}
              </span>
              <span className="shrink-0 text-silver font-semibold">{progress.percent}%</span>
            </div>
            <div
              className="h-2 rounded-full bg-panelLight overflow-hidden"
              role="progressbar"
              aria-label="Общий прогресс загрузки"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={progress.percent}
            >
              <div className="h-full w-full origin-left bg-silver transition-transform duration-200" style={{ transform: `scaleX(${Math.min(1, Math.max(0, progress.percent / 100))})` }} />
            </div>
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[10px] text-muted">
              <span>Всего: {formatBytes(progress.loaded)} из {formatBytes(progress.total)}</span>
              {progress.fileName && (
                <span className="min-w-0 truncate">
                  Текущий файл: {progress.filePercent}% · {formatBytes(progress.fileLoaded)} из {formatBytes(progress.fileTotal)}
                </span>
              )}
            </div>
          </div>
        )}

        {!prepared && (
          <div
            role="button"
            tabIndex={0}
            aria-label="Выбрать файл сборки"
            aria-busy={busy}
            onDragOver={(event) => { event.preventDefault(); if (!busy) setDragging(true) }}
            onDragLeave={(event) => {
              event.preventDefault()
              const next = event.relatedTarget
              if (!(next instanceof Node) || !event.currentTarget.contains(next)) setDragging(false)
            }}
            onDrop={(event) => {
              event.preventDefault()
              setDragging(false)
              if (!busy) pickInitial(event.dataTransfer.files)
            }}
            onClick={() => { if (!busy) mainInputRef.current?.click() }}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' && event.key !== ' ') return
              event.preventDefault()
              if (!busy) mainInputRef.current?.click()
            }}
            className={`border-2 border-dashed rounded-xl min-h-[220px] flex flex-col items-center justify-center gap-3 cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-silver/50 ${
              dragging ? 'border-silver bg-silver/5' : 'border-border hover:border-silver/40'
            }`}
          >
            <div className="w-12 h-12 rounded-full bg-panelLight border border-border flex items-center justify-center text-silver">
              {busy ? <Spinner /> : <UploadIcon className="w-5 h-5" />}
            </div>
            <div className="text-center px-3">
              <div className="text-sm font-semibold text-text">
                {busy ? phase : 'Перетащите файл сборки или нажмите'}
              </div>
              <div className="text-xs text-muted mt-1">
                {MODEL_FORMATS_LABEL}. Несколько STL: первый станет сборкой, остальные — деталями
              </div>
            </div>
            <input
              ref={mainInputRef}
              type="file"
              accept={MODEL_ACCEPT}
              multiple
              className="hidden"
              onChange={(event) => {
                const files = Array.from(event.target.files || [])
                event.target.value = ''
                pickInitial(files)
              }}
            />
          </div>
        )}

        {prepared && (
          <div className="grid md:grid-cols-[220px_1fr] gap-5">
            <div className="bg-bg border border-border rounded-xl overflow-hidden aspect-[4/3] md:aspect-square flex items-center justify-center">
              {prepared.thumbnail ? (
                <img src={prepared.thumbnail} alt={prepared.name} className="w-full h-full object-contain p-2" />
              ) : (
                <div className="text-muted text-xs">Без превью</div>
              )}
            </div>
            <div className="space-y-3">
              <label className="block">
                <span className="block text-[11px] uppercase tracking-wider text-muted mb-1.5">Название модели</span>
                <input
                  value={prepared.name}
                  onChange={(event) => setPrepared({ ...prepared, name: event.target.value })}
                  disabled={busy}
                  className="w-full h-11 desktop:h-10 bg-bg border border-border rounded-lg px-3 text-base desktop:text-sm text-text outline-none focus:border-silver/60 transition disabled:opacity-50"
                  maxLength={160}
                />
              </label>
              <div className="grid grid-cols-2 gap-2 text-xs">
                <Stat label="Объём" value={`${prepared.stats.volume.toFixed(1)} мм³`} />
                <Stat label="Полигоны" value={prepared.stats.polygons.toLocaleString('ru-RU')} />
                <Stat
                  label="Габариты"
                  value={`${prepared.stats.bbox.x.toFixed(0)} × ${prepared.stats.bbox.y.toFixed(0)} × ${prepared.stats.bbox.z.toFixed(0)}`}
                />
                <Stat
                  label="Сетка"
                  value={prepared.meshCheck.isWatertight ? 'герметична' : `${prepared.meshCheck.openEdges} дыр`}
                  danger={!prepared.meshCheck.isWatertight}
                />
                <Stat
                  label="Мин. стенка"
                  value={preparedDfm.minWallThickness != null ? `${preparedDfm.minWallThickness.toFixed(2)} мм` : '—'}
                  danger={preparedDfm.hasThinWall}
                />
                <Stat
                  label={`Тоньше ${String(DFM_THIN_WALL_MM).replace('.', ',')} мм`}
                  value={`${preparedDfm.thinAreaPercent.toFixed(1)}%`}
                  warn={preparedDfm.hasThinArea}
                />
                {preparedDfm.known && (preparedDfm.selfIntersections > 0 || preparedDfm.invertedNormals) && (
                  <div className="col-span-2 rounded-lg border border-danger/40 bg-danger/10 px-2.5 py-2 text-[11px] text-danger leading-relaxed">
                    DFM: {preparedDfm.selfIntersections > 0 ? `самопересечения — ${preparedDfm.selfIntersections}` : ''}
                    {preparedDfm.selfIntersections > 0 && preparedDfm.invertedNormals ? ', ' : ''}
                    {preparedDfm.invertedNormals ? 'вывернутые нормали' : ''}. Исправьте перед печатью или литьём.
                  </div>
                )}
              </div>
              <button
                type="button"
                onClick={resetPicked}
                disabled={busy || partsBusy || Boolean(postUpload)}
                className="min-h-11 desktop:min-h-6 inline-flex items-center text-xs desktop:text-[11px] text-muted hover:text-silver underline underline-offset-2 transition-colors disabled:opacity-40"
              >
                Выбрать другую сборку
              </button>
            </div>
          </div>
        )}

        {prepared && (
          <div className="rounded-xl border border-border bg-bg/40 p-3.5 space-y-3">
            <div className="flex items-start gap-2.5">
              <ShieldIcon className="w-4 h-4 text-silver mt-0.5 shrink-0" />
              <div>
                <div className="text-xs font-semibold text-text">Безопасность ссылки для клиента</div>
                <div className="text-[11px] text-muted mt-0.5 leading-relaxed">
                  Настройте защиту сразу при загрузке. Ссылка, пароль и режим потом доступны в «Ссылка клиенту» и в Telegram.
                </div>
              </div>
            </div>
            <div className="grid sm:grid-cols-3 gap-2">
              {SECURITY_PRESETS.map((preset) => {
                const active = activePreset === preset.id
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => applySecurityPreset(preset.id)}
                    disabled={busy || partsBusy}
                    aria-pressed={active}
                    className={`min-h-11 rounded-xl border px-3 py-2.5 text-left transition disabled:opacity-40 ${
                      active
                        ? 'border-silver bg-silver/10 text-silver shadow-[inset_0_0_0_1px_rgba(192,197,206,0.25)]'
                        : 'border-border bg-panel/30 text-silver hover:border-silver/50'
                    }`}
                  >
                    <span className="flex items-center justify-between gap-1.5">
                      <span className="text-xs font-semibold">{preset.label}</span>
                      {preset.hint && <span className="text-[9px] uppercase tracking-wide text-muted">{preset.hint}</span>}
                    </span>
                    <span className="block text-[10px] text-muted mt-1 leading-relaxed">{preset.desc}</span>
                  </button>
                )
              })}
            </div>
            <div className="grid sm:grid-cols-2 gap-2">
              <label className="flex items-start gap-2.5 rounded-lg border border-border bg-panel/30 px-3 py-2.5 min-h-11 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={strictMode}
                  disabled={busy || partsBusy}
                  onChange={(event) => {
                    const checked = event.target.checked
                    setStrictMode(checked)
                    if (checked) setAllowDownloads(false)
                    clearPostUploadMessage()
                  }}
                  className="w-6 h-6 mt-0.5 accent-silver shrink-0"
                />
                <span className="min-w-0">
                  <span className="block text-xs font-medium text-silver">Защищённый 2D-режим (3 проекции + свободный обзор)</span>
                  <span className="block text-[10px] text-muted mt-0.5 leading-relaxed">
                    Три набора по {TURNTABLE_FRAMES} кадров и свободный обзор по двум осям. 3D-геометрия и STL не передаются. Защита от ИИ (зерно и шум) включается тумблером ниже.
                  </span>
                </span>
              </label>
              <label className={`flex items-start gap-2.5 rounded-lg border border-border bg-panel/30 px-3 py-2.5 min-h-11 select-none ${
                strictMode ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'
              }`}>
                <input
                  type="checkbox"
                  checked={allowDownloads && !strictMode}
                  disabled={busy || partsBusy || strictMode}
                  onChange={(event) => {
                    setAllowDownloads(event.target.checked)
                    clearPostUploadMessage()
                  }}
                  className="w-6 h-6 mt-0.5 accent-silver shrink-0"
                />
                <span className="min-w-0">
                  <span className="block text-xs font-medium text-silver">Разрешить скачивание STL и техкарты</span>
                  <span className="block text-[10px] text-muted mt-0.5 leading-relaxed">
                    {allowDownloads && !strictMode
                      ? 'Клиент сможет скачать исходную геометрию (STL помечается водяным знаком).'
                      : 'Скачивание запрещено — клиент видит модель только в просмотрщике.'}
                  </span>
                </span>
              </label>
            </div>
            {strictMode && (
              <label className="flex items-start gap-2.5 rounded-lg border border-border bg-panel/30 px-3 py-2.5 min-h-11 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={aiProtection}
                  disabled={busy || partsBusy}
                  onChange={(event) => {
                    setAiProtection(event.target.checked)
                    clearPostUploadMessage()
                  }}
                  className="w-6 h-6 mt-0.5 accent-silver shrink-0"
                />
                <span className="min-w-0">
                  <span className="block text-xs font-medium text-silver">Защита от ИИ — зерно на 2D-кадрах</span>
                  <span className="block text-[10px] text-muted mt-0.5 leading-relaxed">
                    {aiProtection
                      ? 'Включена: в кадры запекаются зерно, водяные знаки, сетка и шум, а просмотрщик добавляет зерно на сессию.'
                      : 'Выключена: кадры генерируются чистыми, без зерна и шума.'}
                  </span>
                </span>
              </label>
            )}
            <div className="rounded-lg border border-border bg-panel/30 p-3 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] font-medium text-silver">Пароль на ссылку</span>
                <div className="flex flex-wrap gap-1.5" role="group" aria-label="Режим пароля">
                  {PASSWORD_MODES.map((mode) => {
                    const active = passwordMode === mode.id
                    return (
                      <button
                        key={mode.id}
                        type="button"
                        disabled={busy || partsBusy}
                        aria-pressed={active}
                        onClick={() => {
                          setPasswordMode(mode.id)
                          if (mode.id === 'none') {
                            setLinkPassword('')
                            setShowLinkPassword(false)
                          }
                          clearPostUploadMessage()
                        }}
                        className={`min-h-11 px-3 rounded-lg border text-xs transition disabled:opacity-40 ${
                          active
                            ? 'border-silver bg-silver/10 text-silver font-medium'
                            : 'border-border text-muted hover:text-silver hover:border-silver/50'
                        }`}
                      >
                        {mode.label}
                      </button>
                    )
                  })}
                </div>
              </div>
              {passwordMode !== 'none' && (
                <>
                  <label className="block">
                    <span className="block text-[11px] text-muted mb-1">
                      Пароль {passwordMode === 'oneTime' ? '· одноразовый' : '· обычный'}
                    </span>
                    <input
                      type={showLinkPassword ? 'text' : 'password'}
                      value={linkPassword}
                      disabled={busy || partsBusy}
                      minLength={8}
                      maxLength={100}
                      autoComplete="new-password"
                      onChange={(event) => {
                        setLinkPassword(event.target.value)
                        clearPostUploadMessage()
                      }}
                      placeholder="Оставьте пустым — сгенерируем надёжный автоматически"
                      className="w-full h-11 bg-bg border border-border rounded-lg px-3 text-base desktop:text-xs text-silver placeholder:text-muted/50 outline-none focus:border-silver/60 disabled:opacity-50"
                    />
                  </label>
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      onClick={() => setShowLinkPassword((value) => !value)}
                      disabled={busy || partsBusy}
                      className="min-h-11 px-3 rounded-lg border border-border text-xs text-silver hover:border-silver/50 transition disabled:opacity-40"
                      aria-pressed={showLinkPassword}
                    >
                      {showLinkPassword ? 'Скрыть пароль' : 'Показать пароль'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setLinkPassword(generateLinkPassword())
                        setShowLinkPassword(true)
                        clearPostUploadMessage()
                      }}
                      disabled={busy || partsBusy}
                      className="min-h-11 px-3 rounded-lg border border-border text-xs text-silver hover:border-silver/50 transition disabled:opacity-40"
                    >
                      Сгенерировать пароль
                    </button>
                  </div>
                  <div className="text-[10px] text-muted leading-relaxed">
                    {passwordMode === 'oneTime'
                      ? 'После входа клиента по паролю старый перестанет действовать, новый создастся автоматически и придёт в Telegram; он также появится в настройках ссылки.'
                      : 'Пароль будет виден в настройках ссылки и придёт в Telegram при изменении. Клиент вводит его один раз — дальше работает защищённая HttpOnly-cookie.'}
                  </div>
                </>
              )}
            </div>
            <div>
              <div className="text-[11px] font-medium text-silver mb-1.5">Срок действия ссылки</div>
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="Срок действия ссылки">
                {EXPIRY_OPTIONS.map((option) => {
                  const active = expiryDays === option.days
                  return (
                    <button
                      key={option.label}
                      type="button"
                      disabled={busy || partsBusy}
                      aria-pressed={active}
                      onClick={() => {
                        setExpiryDays(option.days)
                        clearPostUploadMessage()
                      }}
                      className={`min-h-11 px-3 rounded-lg border text-xs transition disabled:opacity-40 ${
                        active
                          ? 'border-silver bg-silver/10 text-silver font-medium'
                          : 'border-border text-muted hover:text-silver hover:border-silver/50'
                      }`}
                    >
                      {option.label}
                    </button>
                  )
                })}
              </div>
            </div>
            <div role="note" className="rounded-lg border border-emerald-400/25 bg-emerald-400/5 px-3 py-2.5 text-[11px] text-silver leading-relaxed">
              <span className="font-semibold text-emerald-200">Что увидит клиент: </span>
              {strictMode
                ? `только 3 проекции 2D и свободный обзор (по ${TURNTABLE_FRAMES} кадров на проекцию + сетка ракурсов), без 3D-геометрии и STL. ${aiProtection ? 'Защита от ИИ включена: зерно, шум и водяные знаки на кадрах.' : 'Защита от ИИ выключена: кадры чистые, без зерна и шума.'}`
                : 'интерактивный 3D-просмотр и правки точками.'}
              {' '}
              {allowDownloads && !strictMode ? 'Скачивание STL и техкарты разрешено.' : 'Скачивание STL и техкарты запрещено.'}
              {passwordMode === 'none'
                ? ''
                : ` ${passwordMode === 'oneTime'
                  ? 'Вход по одноразовому паролю: после входа он сменится, новый придёт в Telegram и появится в настройках ссылки.'
                  : 'Вход по постоянному паролю; пароль виден в настройках ссылки и в Telegram.'}`}
              {' '}
              {expiryDays != null
                ? `Ссылка будет действовать ${expiryDays === 1 ? '1 день' : `${expiryDays} дн.`}`
                : 'Ссылка бессрочная.'}
            </div>
            {allowDownloads && !strictMode && (
              <div role="note" className="rounded-lg border border-amber-400/35 bg-amber-400/10 px-3 py-2.5 text-[11px] leading-relaxed text-amber-100">
                <b>Внимание:</b> скачивание разрешено — клиент сможет скачать исходный STL и техкарту. Исходная 3D-геометрия станет доступна для копирования. Если это не нужно, выберите «3D без скачивания» или запретите скачивание.
              </div>
            )}
          </div>
        )}

        {prepared && (
          <div className="border-t border-border pt-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="text-xs font-semibold text-text">Детали</div>
                <div className="text-[11px] text-muted mt-0.5">
                  Необязательно. Наверху просмотра появятся кнопки «Сборка», 1, 2, 3… Название и порядок можно изменить.
                </div>
              </div>
              <button
                type="button"
                onClick={() => partsInputRef.current?.click()}
                disabled={partsBusy || busy}
                className="h-11 desktop:h-8 px-3 rounded-lg border border-border text-xs desktop:text-[11px] text-silver hover:border-silver/50 transition inline-flex items-center gap-1.5 disabled:opacity-40 shrink-0"
              >
                {partsBusy ? <Spinner className="w-3.5 h-3.5" /> : <PlusIcon className="w-3.5 h-3.5" />}
                Добавить деталь
              </button>
              <input
                ref={partsInputRef}
                type="file"
                accept={MODEL_ACCEPT}
                multiple
                disabled={partsBusy || busy}
                className="hidden"
                onChange={(event) => {
                  const files = Array.from(event.target.files || [])
                  event.target.value = ''
                  addParts(files)
                }}
              />
            </div>

            {parts.length === 0 ? (
              <div className="mt-3 text-[11px] text-muted border border-dashed border-border rounded-lg px-3 py-3">
                Если модель цельная — оставь только сборку.
              </div>
            ) : (
              <div className="mt-3 space-y-2">
                {(() => {
                  const stones = parts.filter((p) => p.role === 'stone')
                  if (!stones.length) return null
                  const totalStoneVol = stones.reduce((sum, p) => sum + (Number(p.stats?.volume) || 0), 0)
                  const diam = calculateStoneCarats(totalStoneVol, 'diamond')
                  const cz = calculateStoneCarats(totalStoneVol, 'cz')
                  return (
                    <div className="rounded-lg border border-sky-400/35 bg-sky-500/10 px-3 py-2 text-[11px] text-sky-100 space-y-0.5">
                      <div className="font-semibold">Вставки ({stones.length} комп., {totalStoneVol.toFixed(1)} мм³)</div>
                      <div className="text-sky-200/90 tabular-nums">
                        Бриллиант (3,52 г/см³): <strong>≈ {diam.carats.toFixed(2)} ct</strong> ({diam.grams.toFixed(2)} г) · Фианит (5,80 г/см³): <strong>≈ {cz.carats.toFixed(2)} ct</strong> ({cz.grams.toFixed(2)} г)
                      </div>
                    </div>
                  )
                })()}
                {parts.map((part, index) => (
                  <div key={`${part.fileName}-${index}`} className="flex items-center gap-2 bg-bg border border-border rounded-lg px-2.5 py-2">
                    <span className="w-6 h-6 rounded-md bg-panelLight border border-border text-[11px] font-bold text-silver flex items-center justify-center shrink-0">
                      {index + 1}
                    </span>
                    <div className="min-w-0 flex-1">
                      <input
                        value={part.name}
                        onChange={(event) => updatePartName(index, event.target.value)}
                        disabled={busy || partsBusy}
                        maxLength={80}
                        placeholder={`Деталь ${index + 1}`}
                        aria-label={`Название детали ${index + 1}`}
                        className="w-full h-11 desktop:h-9 bg-panel border border-border rounded-lg px-2.5 text-base desktop:text-xs text-text placeholder:text-muted/50 outline-none focus:border-silver/60 transition disabled:opacity-50"
                      />
                      <div className="mt-1.5 flex items-center gap-1.5 flex-wrap">
                        <button
                          type="button"
                          onClick={() => togglePartRole(index, 'metal')}
                          disabled={busy || partsBusy}
                          aria-pressed={part.role !== 'stone'}
                          className={`h-7 px-2 rounded-md border text-[11px] font-medium transition ${
                            part.role !== 'stone'
                              ? 'border-silver bg-silver/15 text-white'
                              : 'border-border bg-panel text-muted hover:text-silver'
                          }`}
                        >
                          Металл
                        </button>
                        <button
                          type="button"
                          onClick={() => togglePartRole(index, 'stone')}
                          disabled={busy || partsBusy}
                          aria-pressed={part.role === 'stone'}
                          className={`h-7 px-2 rounded-md border text-[11px] font-medium transition ${
                            part.role === 'stone'
                              ? 'border-sky-400/60 bg-sky-500/20 text-sky-100'
                              : 'border-border bg-panel text-muted hover:text-silver'
                          }`}
                        >
                          Камень
                        </button>
                        {part.role === 'stone' && part.stats?.volume > 0 && (
                          <span className="text-[10px] text-sky-200/90 tabular-nums">
                            ≈ {calculateStoneCarats(part.stats.volume, 'diamond').carats.toFixed(2)} ct брилл. / {calculateStoneCarats(part.stats.volume, 'cz').carats.toFixed(2)} ct фианит
                          </span>
                        )}
                      </div>
                      <div className="text-[10px] text-muted mt-1 truncate" title={part.fileName}>
                        {part.fileName} · {part.stats.volume.toFixed(0)} мм³ · {part.stats.polygons.toLocaleString('ru-RU')} полигонов
                        {!part.meshCheck.isWatertight && <span className="text-danger"> · {part.meshCheck.openEdges} дыр</span>}
                        {summarizeDfm(part.meshCheck).minWallThickness != null && (
                          <span className={summarizeDfm(part.meshCheck).hasThinWall ? 'text-danger' : undefined}>
                            {' '}· стенка {summarizeDfm(part.meshCheck).minWallThickness.toFixed(2)} мм
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-0.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => movePart(index, -1)}
                        disabled={busy || partsBusy || index === 0}
                        className="w-11 h-11 rounded-lg text-muted hover:text-silver hover:bg-panelLight transition flex items-center justify-center shrink-0 disabled:opacity-30 disabled:hover:bg-transparent"
                        title="Поднять деталь выше"
                        aria-label={`Поднять деталь ${index + 1} выше`}
                      >
                        <ChevronDownIcon className="w-4 h-4 rotate-180" />
                      </button>
                      <button
                        type="button"
                        onClick={() => movePart(index, 1)}
                        disabled={busy || partsBusy || index === parts.length - 1}
                        className="w-11 h-11 rounded-lg text-muted hover:text-silver hover:bg-panelLight transition flex items-center justify-center shrink-0 disabled:opacity-30 disabled:hover:bg-transparent"
                        title="Опустить деталь ниже"
                        aria-label={`Опустить деталь ${index + 1} ниже`}
                      >
                        <ChevronDownIcon className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => removePart(index)}
                        disabled={busy || partsBusy}
                        className="w-11 h-11 rounded-lg text-muted hover:text-danger hover:bg-danger/10 transition flex items-center justify-center shrink-0 disabled:opacity-40"
                        title="Убрать деталь"
                        aria-label={`Убрать деталь ${index + 1}`}
                      >
                        <TrashIcon className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {notice && (
          <div role="status" className="text-xs text-amber-200 bg-amber-400/10 border border-amber-400/25 rounded-lg px-3 py-2">
            {notice}
          </div>
        )}

        {error && (
          <div role="alert" className="text-xs text-danger bg-danger/10 border border-danger/30 rounded-lg px-3 py-2">
            {error}
          </div>
        )}
      </div>
    </Modal>
  )
}

function Stat({ label, value, danger, warn }) {
  return (
    <div className="bg-bg border border-border rounded-lg px-2.5 py-2">
      <div className="text-[10px] uppercase tracking-wide text-muted">{label}</div>
      <div className={`text-xs font-semibold mt-0.5 ${danger ? 'text-danger' : (warn ? 'text-amber-200' : 'text-silver')}`}>{value}</div>
    </div>
  )
}
