import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { useAuth } from '../AuthContext'
import { api, formatDate, formatBytes } from '../api'
import Logo from '../components/ui/Logo'
import Modal from '../components/ui/Modal'
import UploadModal from '../components/UploadModal'
import ShareModal from '../components/ShareModal'
import ProfileModal from '../components/ProfileModal'
import Tutorial from '../components/Tutorial'
import RenameModelModal from '../components/RenameModelModal'
import { Badge, Spinner } from '../components/ui/Bits'
import {
  subscribeNotifications, pushNotification, markAllRead, clearNotifications,
} from '../notifications'
import {
  UploadIcon, PlusIcon, LinkIcon, TrashIcon, EyeIcon, DownloadIcon, MessageIcon,
  CubeIcon, LogoutIcon, UserIcon, SearchIcon, ChevronDownIcon, CloseIcon, ClockIcon, TelegramIcon, ShieldIcon, BellIcon, PortfolioIcon,
  MoreIcon, CopyIcon,
} from '../components/ui/icons'

const TOUR_KEY_PREFIX = 'jewelcast_tour_v2:'
const LEGACY_TOUR_KEY = 'jewelcast_tour_v1'
const TELEGRAM_INTENT_KEY = 'jc_pending_telegram_connect'
const DESKTOP_POINTER_QUERY = '(min-width: 1024px) and (pointer: fine)'
const MAX_TAGS = 8
const MAX_TAG_LENGTH = 24
const CARD_MENU_ITEM = 'w-full min-h-12 px-3 rounded-xl text-sm text-silver hover:bg-panelLight active:bg-panelLight transition-colors flex items-center gap-3 text-left disabled:opacity-50 disabled:cursor-not-allowed'

function tourStorageKey(userId) {
  return `${TOUR_KEY_PREFIX}${userId || 'anonymous'}`
}

function useDesktopPointer() {
  const [matches, setMatches] = useState(() => (
    typeof window !== 'undefined' && Boolean(window.matchMedia?.(DESKTOP_POINTER_QUERY).matches)
  ))
  useEffect(() => {
    const media = window.matchMedia?.(DESKTOP_POINTER_QUERY)
    if (!media) return undefined
    const update = () => setMatches(media.matches)
    update()
    media.addEventListener?.('change', update)
    return () => media.removeEventListener?.('change', update)
  }, [])
  return matches
}

function readTelegramIntent(consume = false) {
  try {
    const raw = sessionStorage.getItem(TELEGRAM_INTENT_KEY)
    if (!raw) return false
    if (consume) sessionStorage.removeItem(TELEGRAM_INTENT_KEY)
    const at = Number(raw)
    return !Number.isFinite(at) || Date.now() - at < 10 * 60 * 1000
  } catch {
    return false
  }
}

function PencilIcon({ className = 'w-4 h-4' }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <path d="M4 20h4l10.5-10.5a2.1 2.1 0 0 0-3-3L5 17v3Z" />
      <path d="m13.5 6.5 3 3" />
    </svg>
  )
}

function modelTags(model) {
  if (!Array.isArray(model?.tags)) return []
  return model.tags
    .map((tag) => (typeof tag === 'string' ? tag.trim() : ''))
    .filter(Boolean)
}

function normalizeTag(raw) {
  return String(raw ?? '').trim().replace(/^#+/, '').replace(/\s+/g, ' ').slice(0, MAX_TAG_LENGTH)
}

function lastClientActivity(model) {
  const raw = model?.lastClientAt || (typeof model?.linkOpened === 'string' ? model.linkOpened : '')
  if (!raw) return null
  const time = new Date(raw).getTime()
  return Number.isFinite(time) ? raw : null
}

function linkState(model) {
  if (!model || !model.shareToken) return 'none'
  if (model.shareFinishedAt) return 'finished'
  if (model.shareRevokedAt) return 'revoked'
  if (model.shareExpiresAt) {
    const expiresAt = new Date(model.shareExpiresAt).getTime()
    if (Number.isFinite(expiresAt) && expiresAt < Date.now()) return 'expired'
  }
  if (model.shareAlive === false) return 'expired'
  return 'active'
}

function linkPresentation(model) {
  const state = linkState(model)
  if (state === 'active') {
    return { state, label: 'Ссылка активна', dot: 'bg-emerald-400', text: 'text-muted', badge: '', badgeTone: 'default' }
  }
  if (state === 'finished') {
    return { state, label: 'Клиент завершил — нужна новая ссылка', dot: 'bg-amber-400', text: 'text-amber-200', badge: 'ссылка закрыта', badgeTone: 'gold' }
  }
  if (state === 'revoked') {
    return { state, label: 'Ссылка отозвана', dot: 'bg-rose-400', text: 'text-rose-200', badge: 'ссылка отозвана', badgeTone: 'danger' }
  }
  if (state === 'expired') {
    return { state, label: 'Срок ссылки истёк', dot: 'bg-amber-400', text: 'text-amber-200', badge: 'срок истёк', badgeTone: 'gold' }
  }
  return { state: 'none', label: 'Ссылка не создана', dot: 'bg-border', text: 'text-muted', badge: '', badgeTone: 'default' }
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

const TOUR_STEPS = [
  {
    target: 'stats',
    title: 'Сводка по библиотеке',
    text: 'Здесь видно, сколько у вас моделей, просмотров, скачиваний и правок.',
  },
  {
    target: 'upload',
    title: 'Загрузка 3D-модели',
    text: 'Нажмите «Загрузить модель» и выберите STL. JewelCast посчитает объём, вес, габариты и сделает превью.',
  },
  {
    target: 'upload',
    title: 'Безопасность ссылки при загрузке',
    text: 'После выбора STL доступны пресеты: «3D + скачивание» (по умолчанию, с предупреждением о передаче исходной геометрии), «3D без скачивания» и «Максимальная защита» (защищённый 2D, одноразовый пароль, 7 дней). Строгий защищённый режим никогда не включается автоматически — только вручную. Здесь же можно настроить пароль, одноразовый пароль, срок и запрет скачивания.',
  },
  {
    target: 'filters',
    title: 'Поиск и фильтры',
    text: 'Ищите модель по названию, файлу или тегу, фильтруйте по правкам и статусу ссылки.',
  },
  {
    target: 'models',
    title: 'Карточки моделей',
    text: 'Откройте модель, чтобы смотреть 3D, правки и аналитику. Кнопка-ссылка создаёт ссылку клиенту, меню «Ещё» — переименование, теги, копия и корзина.',
  },
  {
    target: 'models',
    title: 'Ссылка клиенту и защищённый режим',
    text: 'В «Ссылка клиенту» — QR, пароль и одноразовый пароль, запрет скачивания и защищённый режим (по умолчанию выключен). В защищённом режиме клиент видит три 2D-проекции (оборот, наклон, поворот) и режим «Свободный» с одновременным поворотом и наклоном; кадры 800×600 защищены от ИИ. По кнопке «Запросить 3D-правки» запрос придёт в Telegram с кнопкой возврата 3D по той же ссылке. Пароли видны в настройках и приходят в Telegram.',
  },
  {
    target: 'profile',
    title: 'Профиль',
    text: 'Нажмите на свой профиль, чтобы сменить ник и поставить аватар.',
  },
  {
    target: 'profile',
    title: 'Telegram-уведомления',
    text: 'Нажмите кнопку — откроем профиль и сразу сгенерируем ссылку для привязки чата. Один аккаунт — один чат с ботом. Сюда приходят правки, запросы 3D-правок и новые пароли; команды /mode (переключение 2D/3D) и /password работают прямо из Telegram.',
    action: { id: 'telegram', label: 'Подключить Telegram' },
  },
  {
    target: 'help',
    title: 'Обучение всегда под рукой',
    text: 'Запустить этот мини-туториал заново можно кнопкой с вопросительным знаком.',
  },
]

const SORTS = [
  { id: 'newest', label: 'Сначала новые' },
  { id: 'oldest', label: 'Сначала старые' },
  { id: 'name', label: 'По названию' },
  { id: 'comments', label: 'Больше правок' },
  { id: 'activity', label: 'По активности клиента' },
]

const FILTERS = [
  { id: 'all', label: 'Все' },
  { id: 'comments', label: 'С правками' },
  { id: 'live', label: 'Ссылка активна' },
  { id: 'attention', label: 'Нужна новая ссылка' },
  { id: 'draft', label: 'Без ссылки' },
]

const FILTER_IDS = new Set(FILTERS.map((item) => item.id))
const SORT_IDS = new Set(SORTS.map((item) => item.id))

export default function Library() {
  const { user, logout } = useAuth()
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  const rawFilter = searchParams.get('filter') || 'all'
  const filter = FILTER_IDS.has(rawFilter) ? rawFilter : 'all'
  const rawSort = searchParams.get('sort') || 'newest'
  const sort = SORT_IDS.has(rawSort) ? rawSort : 'newest'
  const query = searchParams.get('q') || ''
  const tagFilter = searchParams.get('tag') || ''
  const updateParams = useCallback((patch) => {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev)
      for (const [key, value] of Object.entries(patch)) {
        if (value === '' || value == null || (key === 'filter' && value === 'all') || (key === 'sort' && value === 'newest')) {
          next.delete(key)
        } else {
          next.set(key, String(value))
        }
      }
      return next
    }, { replace: true })
  }, [setSearchParams])
  const setQuery = useCallback((value) => updateParams({ q: value }), [updateParams])
  const setFilter = useCallback((value) => updateParams({ filter: value }), [updateParams])
  const setSort = useCallback((value) => updateParams({ sort: value }), [updateParams])
  const setTagFilter = useCallback((value) => updateParams({ tag: value }), [updateParams])
  const resetFilters = useCallback(() => updateParams({ q: '', filter: 'all', tag: '' }), [updateParams])
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [actionError, setActionError] = useState('')
  const [deleteError, setDeleteError] = useState('')
  const [uploadOpen, setUploadOpen] = useState(false)
  const [share, setShare] = useState({ open: false, token: '', modelName: '', id: '' })
  const [deleteTarget, setDeleteTarget] = useState(null)
  const [removing, setRemoving] = useState(false)
  const [busyId, setBusyId] = useState('')
  const [view, setView] = useState('active')
  const [trash, setTrash] = useState({ loaded: false, loading: false, error: '', models: [] })
  const [restoringId, setRestoringId] = useState('')
  const [duplicatingId, setDuplicatingId] = useState('')
  const [cardMenuId, setCardMenuId] = useState('')
  const [tagTarget, setTagTarget] = useState(null)
  const [renameTarget, setRenameTarget] = useState(null)
  const [toastAction, setToastAction] = useState(null)
  const [profileOpen, setProfileOpen] = useState(false)
  const [profileAutoConnect, setProfileAutoConnect] = useState(false)
  const [tourOpen, setTourOpen] = useState(false)
  const [notifications, setNotifications] = useState([])
  const [unread, setUnread] = useState(0)
  const [notifOpen, setNotifOpen] = useState(false)
  const [liveToast, setLiveToast] = useState('')
  const [tgLinked, setTgLinked] = useState(false)
  const [profileMenuOpen, setProfileMenuOpen] = useState(false)
  const [portfolioOffer, setPortfolioOffer] = useState(null)
  const [portfolioOfferConfirm, setPortfolioOfferConfirm] = useState(false)
  const isDesktopPointer = useDesktopPointer()
  const loadSeqRef = useRef(0)
  const trashSeqRef = useRef(0)
  const notifOpenRef = useRef(false)
  const tourInitRef = useRef(false)
  const dismissedOffersRef = useRef(new Set())
  const lastOfferCheckRef = useRef(0)
  const notifButtonRef = useRef(null)
  const profileButtonRef = useRef(null)
  const userId = user?.id || ''
  const userIdRef = useRef(userId)
  userIdRef.current = userId

  useEffect(() => {
    notifOpenRef.current = notifOpen
  }, [notifOpen])

  useEffect(() => {
    dismissedOffersRef.current = new Set()
    lastOfferCheckRef.current = 0
    setPortfolioOffer(null)
    setPortfolioOfferConfirm(false)
  }, [userId])

  // Клиент нажал «Всё готово» — окно «Работа принята» показываем при заходе
  // и при любом обновлении данных/действии, пока предложение не закрыто.
  useEffect(() => {
    if (!userId || user?.isDemo || tourOpen || !data?.models) return
    if (portfolioOffer || portfolioOfferConfirm) return
    const pending = data.models.find((model) => (
      model
      && model.shareFinishedAt
      && !model.portfolioOfferSeenAt
      && !model.deletedAt
      && !dismissedOffersRef.current.has(model.id)
    ))
    if (pending) setPortfolioOffer(pending)
  }, [data, userId, user?.isDemo, tourOpen, portfolioOffer, portfolioOfferConfirm])

  const markPortfolioOfferSeen = useCallback((modelId) => {
    if (!modelId) return
    dismissedOffersRef.current.add(modelId)
    const seenAt = new Date().toISOString()
    setData((prev) => prev && {
      ...prev,
      models: prev.models.map((model) => (model.id === modelId ? { ...model, portfolioOfferSeenAt: seenAt } : model)),
    })
    api.request(`/api/models/${encodeURIComponent(modelId)}/portfolio-offer-seen`, { method: 'POST' }).catch(() => {})
  }, [])

  const closePortfolioOffer = () => {
    const target = portfolioOffer
    setPortfolioOfferConfirm(false)
    setPortfolioOffer(null)
    if (target?.id) markPortfolioOfferSeen(target.id)
  }

  const confirmPortfolioOffer = () => {
    const target = portfolioOffer
    if (!target?.id || !userId) return
    markPortfolioOfferSeen(target.id)
    setPortfolioOfferConfirm(false)
    setPortfolioOffer(null)
    navigate(`/p/${encodeURIComponent(userId)}?addModel=${encodeURIComponent(target.id)}`)
  }

  // Поиск/фильтры/сортировка/тег хранятся прямо в URL (replace): при возврате
  // «Назад» из модели библиотека восстанавливает состояние из query-параметров.
  useEffect(() => {
    if (!cardMenuId) return undefined
    const onKey = (event) => {
      if (event.key === 'Escape') setCardMenuId('')
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [cardMenuId])

  useEffect(() => {
    if (isDesktopPointer) setProfileMenuOpen(false)
  }, [isDesktopPointer])

  useEffect(() => {
    if (!profileMenuOpen && !notifOpen) return undefined
    const onKey = (event) => {
      if (event.key !== 'Escape') return
      if (notifOpen) {
        setNotifOpen(false)
        notifButtonRef.current?.focus?.()
      }
      if (profileMenuOpen) {
        setProfileMenuOpen(false)
        profileButtonRef.current?.focus?.()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [profileMenuOpen, notifOpen])

  // Постоянный центр уведомлений: localStorage по ключу пользователя,
  // общий с ModelWorkspace (события SSE из обоих экранов попадают сюда).
  useEffect(() => {
    if (!userId) {
      setNotifications([])
      setUnread(0)
      return undefined
    }
    const apply = (items) => {
      setNotifications(items)
      setUnread(items.filter((item) => !item.read).length)
    }
    const unsubscribe = subscribeNotifications(userId, apply)
    return () => {
      unsubscribe?.()
    }
  }, [userId])

  const tourSteps = useMemo(() => TOUR_STEPS.map((step) => (
    step.target === 'help' && !isDesktopPointer
      ? { ...step, target: 'profile', text: 'Запустить этот мини-туториал заново можно в меню профиля: «Мини-туториал».' }
      : step
  )), [isDesktopPointer])

  const refreshTelegramStatus = useCallback(() => {
    api.getTelegram()
      .then((status) => setTgLinked(Boolean(status?.linked)))
      .catch(() => {})
  }, [])

  useEffect(() => {
    refreshTelegramStatus()
    const onFocus = () => refreshTelegramStatus()
    window.addEventListener('focus', onFocus)
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') refreshTelegramStatus()
    }, 30000)
    return () => {
      window.removeEventListener('focus', onFocus)
      clearInterval(timer)
    }
  }, [refreshTelegramStatus])

  const load = useCallback(async ({ quiet = false } = {}) => {
    const seq = ++loadSeqRef.current
    if (!quiet) {
      setLoading(true)
      setLoadError('')
    }
    try {
      const result = await api.listModels()
      if (seq !== loadSeqRef.current) return
      setData(result)
      setLoadError('')
    } catch (err) {
      if (seq !== loadSeqRef.current) return
      setLoadError(describeRequestError(err, 'Не удалось загрузить библиотеку'))
    } finally {
      if (seq === loadSeqRef.current && !quiet) setLoading(false)
    }
  }, [])

  useEffect(() => {
    load()
    return () => {
      loadSeqRef.current += 1
      trashSeqRef.current += 1
    }
  }, [load])

  // Любое действие/возврат фокуса/переключение вкладки обновляет список и
  // проверяет, не нажал ли клиент «Всё готово» (окно предложения портфолио).
  useEffect(() => {
    if (!userId || user?.isDemo) return undefined
    const refreshOnActivity = () => {
      if (document.visibilityState === 'hidden' || portfolioOffer || portfolioOfferConfirm) return
      const now = Date.now()
      if (now - lastOfferCheckRef.current < 20_000) return
      lastOfferCheckRef.current = now
      void load({ quiet: true })
    }
    const onVisibility = () => {
      if (document.visibilityState === 'visible') refreshOnActivity()
    }
    window.addEventListener('focus', refreshOnActivity)
    window.addEventListener('pointerdown', refreshOnActivity, { passive: true })
    window.addEventListener('keydown', refreshOnActivity)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.removeEventListener('focus', refreshOnActivity)
      window.removeEventListener('pointerdown', refreshOnActivity)
      window.removeEventListener('keydown', refreshOnActivity)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [userId, user?.isDemo, load, portfolioOffer, portfolioOfferConfirm])

  useEffect(() => {
    if (!liveToast) return
    const timer = setTimeout(() => {
      setLiveToast('')
      setToastAction(null)
    }, 3400)
    return () => clearTimeout(timer)
  }, [liveToast])

  useEffect(() => {
    if (!actionError) return
    const timer = setTimeout(() => setActionError(''), 7000)
    return () => clearTimeout(timer)
  }, [actionError])

  useEffect(() => {
    try {
      const notice = sessionStorage.getItem('jc_notice')
      if (notice) {
        sessionStorage.removeItem('jc_notice')
        setToastAction(null)
        setLiveToast(notice)
      }
    } catch {
      // ignore
    }
  }, [])

  useEffect(() => {
    let disposed = false
    const source = new EventSource('/api/stream')
    let refreshTimer = null
    let lastRefreshAt = 0
    const THROTTLE_MS = 800
    // Троттлинг с trailing-запросом: поток событий не «голодает» и не отменяет
    // запланированную загрузку бесконечным debounce-сбросом.
    const scheduleLoad = () => {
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
      scheduleLoad()
      const currentUserId = userIdRef.current
      const deliver = (item) => {
        if (currentUserId) {
          pushNotification(currentUserId, item)
          if (notifOpenRef.current) markAllRead(currentUserId)
        } else {
          setNotifications((prev) => [item, ...prev].slice(0, 50))
          if (!notifOpenRef.current) setUnread((value) => value + 1)
        }
        setToastAction(null)
        setLiveToast(item.text)
      }
      if (payload.kind === 'event' && payload.event) {
        const ev = payload.event
        if (ev.meta?.kind === 'designer') return
        const who = ev.visitorLabel || 'Гость'
        const modelName = payload.modelName || 'модель'
        let text = ''
        if (ev.type === 'view') text = `${who} открыл «${modelName}»`
        else if (ev.type === 'download-model') text = `${who} скачал STL «${modelName}»`
        else if (ev.type === 'download-card') text = `${who} скачал техкарту «${modelName}»`
        else if (ev.type === 'comment') text = `${who} оставил правку в «${modelName}»`
        else if (ev.type === 'no-edits') text = `${who}: всё готово — ссылка закрыта («${modelName}»)`
        else if (ev.type === 'request-3d') text = `${who} просит 3D-правки в «${modelName}» — откройте настройки ссылки`
        if (!text) return
        deliver({
          id: ev.id || `${Date.now()}-${Math.random()}`,
          text,
          at: ev.at || new Date().toISOString(),
          modelId: payload.modelId,
          token: payload.token || null,
          kind: ev.type,
        })
        if (ev.type === 'request-3d' && payload.modelId) {
          setToastAction({ label: 'Открыть', modelId: payload.modelId })
        }
      } else if (payload.kind === 'comment-added' && payload.authorType === 'client') {
        const modelName = payload.modelName || 'модель'
        deliver({
          id: `comment-added:${payload.commentId || payload.id || payload.at || Date.now()}`,
          text: `Клиент оставил новую правку в «${modelName}»`,
          at: payload.at || payload.comment?.createdAt || new Date().toISOString(),
          modelId: payload.modelId,
          token: payload.token || null,
          kind: 'comment-added',
        })
      } else if (payload.kind === 'comment-updated' && payload.authorType === 'client') {
        const modelName = payload.modelName || 'модель'
        deliver({
          id: `comment-updated:${payload.commentId || payload.id || payload.at || Date.now()}`,
          text: `Клиент обновил правку в «${modelName}»`,
          at: payload.at || payload.comment?.updatedAt || new Date().toISOString(),
          modelId: payload.modelId,
          token: payload.token || null,
          kind: 'comment-updated',
        })
      }
    }
    return () => {
      disposed = true
      clearTimeout(refreshTimer)
      source.close()
    }
  }, [load])

  const markTourSeenRemote = useCallback(() => {
    if (!user?.id || user.isDemo) return
    void api.markTourSeen().catch(() => {})
  }, [user?.id, user?.isDemo])

  useEffect(() => {
    if (!data || !user?.id || tourInitRef.current) return
    tourInitRef.current = true
    const key = tourStorageKey(user.id)
    if (readTelegramIntent(false)) {
      readTelegramIntent(true)
      try {
        localStorage.setItem(key, '1')
        localStorage.removeItem(LEGACY_TOUR_KEY)
      } catch {
        // ignore
      }
      markTourSeenRemote()
      setProfileAutoConnect(true)
      setProfileOpen(true)
      return
    }
    if (user.isDemo) return
    let seenLocal = false
    let legacySeen = false
    let storageAvailable = true
    try {
      seenLocal = Boolean(localStorage.getItem(key))
      legacySeen = Boolean(localStorage.getItem(LEGACY_TOUR_KEY))
    } catch {
      storageAvailable = false
    }
    if (!storageAvailable) {
      // localStorage недоступен — ориентируемся на серверный флаг аккаунта.
      if (!user.tourSeen) {
        markTourSeenRemote()
        setTourOpen(true)
      }
      return
    }
    if (user.tourSeen || seenLocal || legacySeen) {
      try {
        localStorage.setItem(key, '1')
        if (legacySeen) localStorage.removeItem(LEGACY_TOUR_KEY)
      } catch {
        // ignore
      }
      if (!user.tourSeen) markTourSeenRemote()
      return
    }
    // Первый заход в аккаунт: показываем туториал один раз и сразу фиксируем
    // факт показа (локально и на сервере), чтобы перезагрузка/другое устройство
    // не открывали его повторно.
    try {
      localStorage.setItem(key, '1')
    } catch {
      // ignore
    }
    markTourSeenRemote()
    setTourOpen(true)
  }, [data, user?.id, user?.isDemo, user?.tourSeen, markTourSeenRemote])

  const closeTour = () => {
    setTourOpen(false)
    if (user?.id && !user.isDemo) {
      try {
        localStorage.setItem(tourStorageKey(user.id), '1')
      } catch {
        // ignore
      }
      markTourSeenRemote()
    }
  }

  const handleTourAction = (actionId) => {
    if (actionId !== 'telegram') return
    closeTour()
    setProfileAutoConnect(!user?.isDemo)
    setProfileOpen(true)
  }

  const openProfile = (autoConnect = false) => {
    setProfileAutoConnect(Boolean(autoConnect) && !user?.isDemo)
    setProfileOpen(true)
  }

  const models = data?.models || []
  const totals = data?.totals
  const usage = data?.usage || null
  const isDemo = Boolean(user?.isDemo)

  const allTags = useMemo(() => {
    const map = new Map()
    for (const model of models) {
      for (const tag of modelTags(model)) {
        map.set(tag, (map.get(tag) || 0) + 1)
      }
    }
    if (tagFilter && !map.has(tagFilter)) map.set(tagFilter, 0)
    return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0], 'ru'))
  }, [models, tagFilter])

  const filteredModels = useMemo(() => {
    const search = query.trim().toLowerCase()
    const list = models.filter((model) => {
      if (search) {
        const haystack = [model.name, model.fileName, ...modelTags(model)].filter(Boolean).join(' ').toLowerCase()
        if (!haystack.includes(search)) return false
      }
      if (tagFilter && !modelTags(model).some((tag) => tag.toLowerCase() === tagFilter.toLowerCase())) return false
      const state = linkState(model)
      if (filter === 'comments' && !(model.counts?.comments > 0)) return false
      if (filter === 'live' && state !== 'active') return false
      if (filter === 'attention' && !['finished', 'revoked', 'expired'].includes(state)) return false
      if (filter === 'draft' && state !== 'none') return false
      return true
    })
    const sorted = [...list]
    const timeOf = (value) => {
      const time = new Date(value).getTime()
      return Number.isFinite(time) ? time : 0
    }
    if (sort === 'newest') sorted.sort((a, b) => timeOf(b.createdAt) - timeOf(a.createdAt))
    if (sort === 'oldest') sorted.sort((a, b) => timeOf(a.createdAt) - timeOf(b.createdAt))
    if (sort === 'name') sorted.sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'ru'))
    if (sort === 'comments') sorted.sort((a, b) => (b.counts?.comments || 0) - (a.counts?.comments || 0))
    if (sort === 'activity') {
      sorted.sort((a, b) => {
        const ta = timeOf(lastClientActivity(a))
        const tb = timeOf(lastClientActivity(b))
        if (ta !== tb) return tb - ta
        return timeOf(b.createdAt) - timeOf(a.createdAt)
      })
    }
    return sorted
  }, [models, query, sort, filter, tagFilter])

  const filterCounts = useMemo(() => {
    const counts = { all: models.length, comments: 0, live: 0, attention: 0, draft: 0 }
    for (const model of models) {
      if (model.counts?.comments > 0) counts.comments += 1
      const state = linkState(model)
      if (state === 'active') counts.live += 1
      else if (state === 'none') counts.draft += 1
      else counts.attention += 1
    }
    return counts
  }, [models])

  const isFiltering = Boolean(query.trim()) || filter !== 'all' || Boolean(tagFilter)

  const openModel = (model) => {
    setActionError('')
    if (isDemo) {
      if (model?.shareToken && linkState(model) === 'active') {
        navigate(`/v/${model.shareToken}`)
      } else {
        setActionError('В демо-режиме модель доступна только по активной публичной ссылке.')
      }
      return
    }
    navigate(`/model/${model.id}`)
  }

  const handleNotificationClick = (item) => {
    setNotifOpen(false)
    if (isDemo) {
      const target = models.find((model) => model.id === item.modelId)
      if (target) openModel(target)
      else if (item.token) navigate(`/v/${item.token}`)
      return
    }
    if (item.modelId) navigate(`/model/${item.modelId}`)
    else if (item.token) navigate(`/v/${item.token}`)
  }

  const openShare = async (model) => {
    if (isDemo && linkState(model) !== 'active') {
      setActionError('В демо-режиме нельзя создавать новые ссылки. Зарегистрируйте свой кабинет, чтобы делиться моделями.')
      return
    }
    setActionError('')
    setBusyId(model.id)
    try {
      let token = model.shareToken
      if (linkState(model) !== 'active') {
        const result = await api.shareModel(model.id)
        token = result.token
        setData((prev) => prev && {
          ...prev,
          models: prev.models.map((m) => (m.id === model.id ? {
            ...m,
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
          } : m)),
        })
      }
      setShare({ open: true, token, modelName: model.name, id: model.id })
    } catch (err) {
      setActionError(describeRequestError(err, 'Не удалось создать ссылку'))
    } finally {
      setBusyId('')
    }
  }

  const openTags = (model) => {
    setCardMenuId('')
    setActionError('')
    setTagTarget(model)
  }

  const submitTags = async (nextTags) => {
    const target = tagTarget
    if (!target) return
    const result = await api.updateModel(target.id, { tags: nextTags })
    const savedTags = Array.isArray(result?.model?.tags) ? result.model.tags : nextTags
    setData((prev) => prev && {
      ...prev,
      models: prev.models.map((m) => (m.id === target.id ? { ...m, ...result?.model, tags: savedTags } : m)),
    })
    setToastAction(null)
    setLiveToast('Теги сохранены')
  }

  const openRename = (model) => {
    setCardMenuId('')
    setActionError('')
    setRenameTarget(model)
  }

  const submitRename = async (nextName) => {
    const target = renameTarget
    if (!target) return
    const result = await api.updateModel(target.id, { name: nextName })
    const savedName = result?.model?.name || nextName
    setData((prev) => prev && {
      ...prev,
      models: prev.models.map((m) => (m.id === target.id ? { ...m, ...result?.model, name: savedName } : m)),
    })
    setToastAction(null)
    setLiveToast('Название модели сохранено')
  }

  const duplicateModel = async (model) => {
    if (duplicatingId) return
    setCardMenuId('')
    setActionError('')
    setDuplicatingId(model.id)
    try {
      const result = await api.request(`/api/models/${encodeURIComponent(model.id)}/duplicate`, { method: 'POST' })
      const created = result?.model || result?.copy || null
      const newId = created?.id || result?.id || result?.modelId || ''
      setLiveToast(newId ? `Создана копия «${created?.name || model.name}»` : 'Копия модели создана')
      setToastAction(newId ? { label: 'Открыть', modelId: newId } : null)
      await load()
    } catch (err) {
      setActionError(describeRequestError(err, 'Не удалось создать копию модели'))
    } finally {
      setDuplicatingId('')
    }
  }

  const loadTrash = useCallback(async () => {
    const seq = ++trashSeqRef.current
    setTrash((prev) => ({ ...prev, loading: true, error: '' }))
    try {
      const result = await api.request('/api/models?trash=1')
      if (seq !== trashSeqRef.current) return
      const list = Array.isArray(result?.models) ? result.models : []
      setTrash({ loaded: true, loading: false, error: '', models: list })
    } catch (err) {
      if (seq !== trashSeqRef.current) return
      setTrash((prev) => ({
        ...prev,
        loading: false,
        error: describeRequestError(err, 'Не удалось загрузить корзину'),
      }))
    }
  }, [])

  const switchView = (next) => {
    if (next === view) return
    setView(next)
    setCardMenuId('')
    setActionError('')
    if (next === 'trash') loadTrash()
  }

  const restoreModel = async (item) => {
    if (restoringId) return
    setActionError('')
    setRestoringId(item.id)
    try {
      await api.request(`/api/models/${encodeURIComponent(item.id)}/restore`, { method: 'POST' })
      setTrash((prev) => ({ ...prev, models: prev.models.filter((model) => model.id !== item.id) }))
      setToastAction(null)
      setLiveToast(`Модель «${item.name || 'Без названия'}» восстановлена`)
      await load()
    } catch (err) {
      setActionError(describeRequestError(err, 'Не удалось восстановить модель'))
    } finally {
      setRestoringId('')
    }
  }

  const openDelete = (model) => {
    setCardMenuId('')
    setActionError('')
    setDeleteError('')
    setDeleteTarget(model)
  }

  const closeDelete = () => {
    if (removing) return
    setDeleteTarget(null)
    setDeleteError('')
  }

  const confirmDelete = async () => {
    if (!deleteTarget || removing) return
    const target = deleteTarget
    setRemoving(true)
    setDeleteError('')
    setActionError('')
    try {
      await api.deleteModel(target.id)
      setData((prev) => prev && {
        ...prev,
        models: prev.models.filter((model) => model.id !== target.id),
      })
      setTrash((prev) => ({ ...prev, loaded: false, models: [] }))
      setDeleteTarget(null)
      setToastAction(null)
      setLiveToast('Модель перемещена в корзину')
      await load()
    } catch (err) {
      setDeleteError(describeRequestError(err, 'Не удалось переместить модель в корзину'))
    } finally {
      setRemoving(false)
    }
  }

  const handleLogout = async () => {
    setNotifOpen(false)
    setProfileMenuOpen(false)
    setNotifications([])
    setUnread(0)
    await logout()
    navigate('/', { replace: true })
  }

  const goRegister = async () => {
    try {
      sessionStorage.setItem('jc_auth_mode', 'register')
    } catch {
      // ignore
    }
    await handleLogout()
  }

  const stats = useMemo(
    () => [
      { icon: CubeIcon, label: plural(models.length, ['модель', 'модели', 'моделей']), value: formatNumber(models.length) },
      { icon: EyeIcon, label: plural(totals?.views ?? 0, ['просмотр', 'просмотра', 'просмотров']), value: formatNumber(totals?.views ?? 0) },
      { icon: DownloadIcon, label: plural(totals?.downloads ?? 0, ['скачивание', 'скачивания', 'скачиваний']), value: formatNumber(totals?.downloads ?? 0) },
      { icon: MessageIcon, label: plural(totals?.comments ?? 0, ['правка', 'правки', 'правок']), value: formatNumber(totals?.comments ?? 0) },
    ],
    [models.length, totals],
  )

  const userInitial = user?.name?.trim()?.[0] || ''
  const shareModel = share.id ? models.find((model) => model.id === share.id) || null : null

  return (
    <div className="brand-bg min-h-screen bg-bg text-text">
      <header className="brand-header safe-top sticky top-0 z-30 bg-panel border-b border-border">
        <div className="max-w-6xl mx-auto h-16 px-4 md:px-6 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span className="flex min-[360px]:flex desktop:hidden shrink-0">
              <Logo compact />
            </span>
            <span className="hidden desktop:block text-[11px] uppercase tracking-[0.18em] text-muted truncate">
              Кабинет дизайнера
            </span>
          </div>

          <div className="flex items-center gap-1.5 desktop:gap-3 shrink-0">
            <div className="relative">
              <button
                ref={notifButtonRef}
                type="button"
                onClick={() => {
                  const next = !notifOpen
                  notifOpenRef.current = next
                  setNotifOpen(next)
                  if (next) {
                    if (userId) markAllRead(userId)
                    setUnread(0)
                  }
                  setProfileMenuOpen(false)
                }}
                title="Уведомления"
                aria-label={`Уведомления${unread > 0 ? `, ${unread} новых` : ''}`}
                aria-haspopup="true"
                aria-expanded={notifOpen}
                aria-controls="library-notifications"
                className="relative w-11 h-11 desktop:w-9 desktop:h-9 rounded-xl desktop:rounded-lg border border-border text-muted hover:text-silver hover:border-silver/40 transition flex items-center justify-center"
              >
                <BellIcon className="w-4 h-4" />
                {unread > 0 && (
                  <span className="absolute -top-1 -right-1 min-w-[16px] h-4 px-1 rounded-full bg-[#ff453a] text-white text-[9px] font-bold flex items-center justify-center">
                    {unread > 9 ? '9+' : unread}
                  </span>
                )}
              </button>
              {notifOpen && (
                <>
                  <button
                    type="button"
                    aria-label="Закрыть уведомления"
                    tabIndex={-1}
                    className="fixed inset-0 z-40 cursor-default"
                    onClick={() => setNotifOpen(false)}
                  />
                <div
                  id="library-notifications"
                  role="dialog"
                  aria-label="Уведомления"
                  className="brand-glass fixed right-3 top-[calc(4.5rem+env(safe-area-inset-top,0px))] desktop:absolute desktop:right-0 desktop:top-[calc(100%+8px)] w-[min(92vw,340px)] desktop:w-[min(88vw,340px)] bg-panel border border-border rounded-xl shadow-2xl z-50 overflow-hidden"
                >
                  <div className="flex items-center justify-between px-3 py-1.5 border-b border-border">
                    <span className="text-[10px] uppercase tracking-[0.16em] text-muted">
                      Уведомления{notifications.length > 0 ? ` · ${notifications.length}` : ''}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        if (userId) clearNotifications(userId)
                        else {
                          setNotifications([])
                          setUnread(0)
                        }
                      }}
                      disabled={notifications.length === 0}
                      className="min-h-11 desktop:min-h-6 px-2 rounded-lg text-[10px] text-muted hover:text-silver hover:bg-panelLight transition-colors inline-flex items-center disabled:opacity-40 disabled:hover:bg-transparent"
                    >
                      Очистить
                    </button>
                  </div>
                  <div className="max-h-72 overflow-y-auto p-1.5 space-y-1">
                    {notifications.length === 0 ? (
                      <div className="px-3 py-6 text-center text-[11px] text-muted">
                        Пока тихо. Здесь появятся просмотры, скачивания и правки клиентов.
                      </div>
                    ) : notifications.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => handleNotificationClick(item)}
                        className={`w-full min-h-12 text-left px-2.5 py-2 rounded-lg hover:bg-panelLight/70 transition-colors flex items-start gap-2 ${
                          item.read ? '' : 'bg-silver/[0.06]'
                        }`}
                      >
                        <span className={`mt-1.5 w-1.5 h-1.5 rounded-full shrink-0 ${item.read ? 'bg-transparent' : 'bg-[#ff453a]'}`} aria-hidden="true" />
                        <span className="min-w-0 flex-1">
                          <span className={`block text-[11px] leading-snug ${item.read ? 'text-muted' : 'text-silver font-medium'}`}>{item.text}</span>
                          <span className="block text-[10px] text-muted mt-0.5">{formatDate(item.at)}</span>
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
                </>
              )}
            </div>
            <button
              type="button"
              data-tour="telegram"
              onClick={() => openProfile(true)}
              title={tgLinked ? 'Telegram подключён' : 'Telegram-уведомления'}
              aria-label={tgLinked ? 'Telegram подключён' : 'Telegram-уведомления'}
              className={`w-11 h-11 desktop:w-9 desktop:h-9 rounded-xl desktop:rounded-lg border transition flex items-center justify-center ${
                tgLinked
                  ? 'border-border bg-panelLight/60 text-muted hover:text-silver hover:border-silver/40'
                  : 'border-[#2AABEE]/35 bg-[#2AABEE]/15 text-[#7ED0F7] hover:bg-[#2AABEE]/25 hover:border-[#2AABEE]/60 shadow-[0_4px_14px_rgba(42,171,238,0.15)]'
              }`}
            >
              <TelegramIcon className="w-4 h-4" />
            </button>
            <button
              type="button"
              data-tour="help"
              onClick={() => setTourOpen(true)}
              title="Мини-туториал"
              aria-label="Мини-туториал"
              className="hidden desktop:flex w-11 h-11 desktop:w-9 desktop:h-9 rounded-xl desktop:rounded-lg border border-border text-muted hover:text-silver hover:border-silver/40 transition items-center justify-center text-sm font-bold"
            >
              ?
            </button>
            <button
              type="button"
              onClick={() => navigate(`/p/${user.id}`)}
              title="Моё портфолио"
              aria-label="Моё портфолио"
              className="hidden desktop:inline-flex h-11 min-w-11 px-3 desktop:h-9 desktop:px-3 rounded-xl desktop:rounded-lg border border-border text-muted hover:text-silver hover:border-silver/40 transition items-center justify-center gap-1.5 shrink-0"
            >
              <PortfolioIcon className="w-4 h-4" />
              <span className="hidden xl:inline text-xs font-semibold">Моё портфолио</span>
            </button>
            <button
              type="button"
              data-tour="upload"
              onClick={() => (isDemo ? goRegister() : setUploadOpen(true))}
              title={isDemo ? 'Создать свой кабинет' : 'Загрузить модель'}
              className="h-11 px-2.5 desktop:h-9 desktop:px-4 rounded-xl desktop:rounded-lg bg-silver text-bg text-xs desktop:text-sm font-semibold hover:opacity-90 transition inline-flex items-center gap-1.5 desktop:gap-2 shrink-0"
            >
              <PlusIcon className="w-4 h-4" />
              {isDemo ? (
                <>
                  <span className="hidden desktop:inline">Свой кабинет</span>
                  <span className="desktop:hidden">Кабинет</span>
                </>
              ) : (
                <>
                  <span className="hidden min-[390px]:inline">Загрузить</span>
                  <span className="min-[390px]:hidden">STL</span>
                </>
              )}
            </button>
            <div className="relative">
              <button
                ref={profileButtonRef}
                type="button"
                data-tour="profile"
                onClick={() => {
                  if (isDesktopPointer) {
                    openProfile(false)
                  } else {
                    setProfileMenuOpen((open) => !open)
                    setNotifOpen(false)
                  }
                }}
                title={isDesktopPointer ? 'Открыть профиль' : 'Меню профиля'}
                aria-label={isDesktopPointer ? 'Открыть профиль' : 'Меню профиля'}
                aria-haspopup={isDesktopPointer ? undefined : 'menu'}
                aria-expanded={isDesktopPointer ? undefined : profileMenuOpen}
                aria-controls={isDesktopPointer ? undefined : 'library-profile-menu'}
                className="flex items-center gap-2 min-h-11 desktop:min-h-0 desktop:pl-3 desktop:pr-2 desktop:py-1 desktop:-my-1 desktop:rounded-lg desktop:border-l desktop:border-border hover:bg-panelLight/60 transition-colors text-left rounded-xl"
              >
                <span className="w-11 h-11 desktop:w-8 desktop:h-8 rounded-full overflow-hidden bg-panelLight border border-border flex items-center justify-center text-silver text-[11px] font-bold uppercase shrink-0">
                  {user?.avatar ? (
                    <img src={user.avatar} alt="Аватар" className="w-full h-full object-cover" />
                  ) : userInitial ? (
                    <span>{userInitial}</span>
                  ) : (
                    <UserIcon className="w-4 h-4 desktop:w-3.5 desktop:h-3.5" />
                  )}
                </span>
                <span className="hidden desktop:block leading-tight min-w-0">
                  <span className="block text-xs text-text font-medium max-w-[140px] truncate">{user?.name}</span>
                  <span className="block text-[10px] text-muted max-w-[140px] truncate">{user?.email}</span>
                </span>
              </button>
              {!isDesktopPointer && profileMenuOpen && (
                <>
                  <button
                    type="button"
                    aria-label="Закрыть меню"
                    tabIndex={-1}
                    className="fixed inset-0 z-40 cursor-default"
                    onClick={() => setProfileMenuOpen(false)}
                  />
                  <div
                    id="library-profile-menu"
                    role="menu"
                    aria-label="Меню профиля"
                    className="absolute right-0 top-[calc(100%+8px)] z-50 w-[min(84vw,280px)] overflow-hidden rounded-2xl border border-border bg-panel shadow-2xl animate-fade-in"
                  >
                    <div className="border-b border-border px-3.5 py-3">
                      <div className="truncate text-sm font-semibold text-white">{user?.name || 'Профиль'}</div>
                      <div className="mt-0.5 truncate text-[11px] text-muted">{user?.email}</div>
                    </div>
                    <div className="space-y-0.5 p-1.5">
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => { setProfileMenuOpen(false); openProfile(false) }}
                        className="flex min-h-12 w-full items-center gap-2.5 rounded-xl px-3 text-left text-sm text-silver hover:bg-panelLight transition-colors"
                      >
                        <UserIcon className="w-4 h-4 text-muted shrink-0" />
                        Профиль
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => { setProfileMenuOpen(false); navigate(`/p/${user.id}`) }}
                        className="flex min-h-12 w-full items-center gap-2.5 rounded-xl px-3 text-left text-sm text-silver hover:bg-panelLight transition-colors"
                      >
                        <PortfolioIcon className="w-4 h-4 text-muted shrink-0" />
                        <span className="flex-1">Моё портфолио</span>
                        <span className="text-[10px] text-muted">публичное</span>
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => { setProfileMenuOpen(false); openProfile(true) }}
                        className="flex min-h-12 w-full items-center gap-2.5 rounded-xl px-3 text-left text-sm text-silver hover:bg-panelLight transition-colors"
                      >
                        <TelegramIcon className={`w-4 h-4 shrink-0 ${tgLinked ? 'text-muted' : 'text-[#7ED0F7]'}`} />
                        <span className="flex-1">Telegram-уведомления</span>
                        <span className={`text-[10px] ${tgLinked ? 'text-emerald-300' : 'text-muted'}`}>
                          {tgLinked ? 'подключён' : 'не подключён'}
                        </span>
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => { setProfileMenuOpen(false); setTourOpen(true) }}
                        className="flex min-h-12 w-full items-center gap-2.5 rounded-xl px-3 text-left text-sm text-silver hover:bg-panelLight transition-colors"
                      >
                        <span className="flex h-4 w-4 items-center justify-center text-xs font-bold text-muted shrink-0">?</span>
                        Мини-туториал
                      </button>
                      {user?.isAdmin && (
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => { setProfileMenuOpen(false); navigate('/admin') }}
                          className="flex min-h-12 w-full items-center gap-2.5 rounded-xl px-3 text-left text-sm text-silver hover:bg-panelLight transition-colors"
                        >
                          <ShieldIcon className="w-4 h-4 text-silver shrink-0" />
                          Админ-панель
                        </button>
                      )}
                      <div className="my-1 h-px bg-border" />
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => { setProfileMenuOpen(false); handleLogout() }}
                        className="flex min-h-12 w-full items-center gap-2.5 rounded-xl px-3 text-left text-sm text-muted hover:bg-danger/10 hover:text-danger transition-colors"
                      >
                        <LogoutIcon className="w-4 h-4 shrink-0" />
                        Выйти
                      </button>
                    </div>
                  </div>
                </>
              )}
            </div>
            {user?.isAdmin && (
              <button
                type="button"
                onClick={() => navigate('/admin')}
                title="Админ-панель"
                aria-label="Админ-панель"
                className="hidden desktop:inline-flex h-11 min-w-11 px-3 desktop:h-9 desktop:px-3.5 rounded-xl desktop:rounded-lg border border-silver/40 bg-silver/10 text-silver hover:bg-silver/20 hover:border-silver/70 transition items-center justify-center gap-1.5 text-xs font-semibold shrink-0"
              >
                <ShieldIcon className="w-4 h-4" />
                <span>Админ</span>
              </button>
            )}
            <button
              type="button"
              onClick={handleLogout}
              title="Выйти"
              aria-label="Выйти"
              className="hidden desktop:flex w-11 h-11 desktop:w-8 desktop:h-8 rounded-xl desktop:rounded-lg border border-border text-muted hover:text-white hover:border-silver/40 transition items-center justify-center"
            >
              <LogoutIcon className="w-4 h-4" />
            </button>
            <Logo compact className="hidden desktop:flex" />
          </div>
        </div>
      </header>

      <main id="main-content" className="max-w-6xl mx-auto px-4 md:px-6 py-8 md:py-10">
        {isDemo && (
          <div className="mb-6 flex flex-col sm:flex-row sm:items-center gap-3 rounded-2xl border border-amber-400/30 bg-amber-400/10 px-4 py-3.5">
            <div className="flex items-start gap-3 min-w-0 flex-1">
              <ShieldIcon className="w-5 h-5 text-amber-200 mt-0.5 shrink-0" />
              <div className="min-w-0">
                <div className="text-sm font-semibold text-amber-100">Демо-режим: только просмотр</div>
                <div className="text-xs text-amber-200/80 leading-relaxed mt-0.5">
                  Можно открыть модель по активной публичной ссылке с 3D-просмотром. Загрузка, удаление и изменение настроек отключены — создайте свой кабинет, чтобы работать с моделями.
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={goRegister}
              className="h-11 px-4 rounded-xl bg-silver text-bg text-xs font-semibold hover:opacity-90 transition shrink-0 inline-flex items-center justify-center"
            >
              Создать свой кабинет
            </button>
          </div>
        )}
        <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-6">
          <div>
            <h1 className="brand-metal-text text-2xl md:text-3xl font-bold tracking-tight">Библиотека моделей</h1>
            {!isDemo && (
              <button
                type="button"
                onClick={() => navigate(`/p/${user.id}`)}
                className="desktop:hidden mt-3 h-11 px-4 rounded-xl border border-silver/30 bg-panel text-xs font-semibold text-silver hover:border-silver/60 transition inline-flex items-center gap-2"
              >
                <PortfolioIcon className="w-4 h-4" />
                Моё портфолио
              </button>
            )}
          </div>
          {data && (
            <div data-tour="stats" className="grid grid-cols-4 gap-2 md:gap-3 rounded-xl">
              {stats.map((stat) => (
                <div key={stat.label} className="brand-card bg-panel border border-border rounded-xl px-3 py-2.5 min-w-[74px]">
                  <stat.icon className="w-4 h-4 text-silver/70" />
                  <div className="text-lg font-bold text-white leading-tight mt-1.5">{stat.value}</div>
                  <div className="text-[10px] text-muted">{stat.label}</div>
                </div>
              ))}
            </div>
          )}
        </div>

        {data && usage && (
          <div className="mt-5 grid sm:grid-cols-2 gap-3">
            <UsageBar
              label="Модели"
              value={Number(usage.activeCount) || 0}
              max={Number(usage.maxModels) || 0}
              text={`${formatNumber(usage.activeCount || 0)} / ${formatNumber(usage.maxModels || 0)}`}
            />
            <UsageBar
              label="Хранилище"
              value={Number(usage.usedBytes) || 0}
              max={Number(usage.maxBytes) || 0}
              text={`${formatBytes(Number(usage.usedBytes) || 0)} / ${formatBytes(Number(usage.maxBytes) || 0)}`}
            />
          </div>
        )}

        {data && !isDemo && (
          <div className="mt-6 flex items-center gap-2">
            <div role="tablist" aria-label="Разделы библиотеки" className="inline-flex rounded-xl border border-border bg-panel p-1">
              <button
                type="button"
                role="tab"
                aria-selected={view === 'active'}
                onClick={() => switchView('active')}
                className={`h-11 desktop:h-9 px-4 rounded-lg text-xs font-semibold transition-colors inline-flex items-center gap-1.5 ${
                  view === 'active' ? 'bg-silver text-bg' : 'text-muted hover:text-silver'
                }`}
              >
                Модели
                <span className={`min-w-[16px] h-4 px-1 rounded-full text-[10px] inline-flex items-center justify-center ${
                  view === 'active' ? 'bg-bg/15 text-bg/70' : 'bg-panelLight text-muted'
                }`}>{models.length}</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={view === 'trash'}
                onClick={() => switchView('trash')}
                className={`h-11 desktop:h-9 px-4 rounded-lg text-xs font-semibold transition-colors inline-flex items-center gap-1.5 ${
                  view === 'trash' ? 'bg-silver text-bg' : 'text-muted hover:text-silver'
                }`}
              >
                <TrashIcon className="w-3.5 h-3.5" />
                Корзина
                {trash.loaded && trash.models.length > 0 && (
                  <span className={`min-w-[16px] h-4 px-1 rounded-full text-[10px] inline-flex items-center justify-center ${
                    view === 'trash' ? 'bg-bg/15 text-bg/70' : 'bg-panelLight text-muted'
                  }`}>{trash.models.length}</span>
                )}
              </button>
            </div>
          </div>
        )}

        {data && loadError && (
          <div role="alert" className="mt-6 flex flex-wrap items-center justify-between gap-2 text-xs text-danger bg-danger/10 border border-danger/30 rounded-lg px-3 py-2">
            <span className="min-w-0 flex-1">{loadError}</span>
            <button
              type="button"
              onClick={() => load()}
              disabled={loading}
              className="h-11 desktop:h-8 px-3 rounded-lg border border-danger/40 text-danger hover:bg-danger/10 transition inline-flex items-center gap-1.5 disabled:opacity-50"
            >
              {loading && <Spinner className="w-3.5 h-3.5" />}
              Повторить
            </button>
          </div>
        )}

        {data && view === 'active' && (
        <div data-tour="filters" className="mt-8 flex flex-col gap-3 rounded-xl">
          <div className="flex flex-col sm:flex-row gap-2">
            <div className="relative flex-1">
              <SearchIcon className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted" />
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Поиск по названию, файлу или тегу"
                aria-label="Поиск моделей"
                className="w-full h-11 desktop:h-10 pl-9 pr-11 bg-panel border border-border rounded-lg text-base desktop:text-sm text-text placeholder:text-muted/60 outline-none focus:border-silver/60 focus:ring-1 focus:ring-silver/20 transition"
              />
              {query && (
                <button
                  type="button"
                  onClick={() => setQuery('')}
                  title="Очистить поиск"
                  aria-label="Очистить поиск"
                  className="absolute right-0 top-1/2 -translate-y-1/2 w-11 h-11 rounded-lg text-muted hover:text-white hover:bg-panelLight flex items-center justify-center transition-colors"
                >
                  <CloseIcon className="w-4 h-4" />
                </button>
              )}
            </div>
            <div className="relative shrink-0">
              <select
                value={sort}
                onChange={(event) => setSort(SORT_IDS.has(event.target.value) ? event.target.value : 'newest')}
                aria-label="Сортировка"
                className="appearance-none w-full sm:w-[210px] h-11 desktop:h-10 pl-3 pr-9 bg-panel border border-border rounded-lg text-base desktop:text-xs text-silver outline-none focus:border-silver/60 focus:ring-1 focus:ring-silver/20 transition cursor-pointer"
              >
                {SORTS.map((option) => (
                  <option key={option.id} value={option.id}>{option.label}</option>
                ))}
              </select>
              <ChevronDownIcon className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-muted" />
            </div>
          </div>

          <div className="flex items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-1.5 pb-0.5">
              {FILTERS.map((option) => {
                const active = filter === option.id
                return (
                  <button
                    key={option.id}
                    type="button"
                    onClick={() => setFilter(option.id)}
                    aria-pressed={active}
                    className={`h-11 px-3.5 desktop:h-8 desktop:px-3 rounded-full border text-xs desktop:text-[11px] font-medium whitespace-nowrap transition-colors ${
                      active
                        ? 'bg-silver text-bg border-silver'
                        : 'border-border text-muted hover:text-silver hover:border-silver/40'
                    }`}
                  >
                    {option.label}
                    <span className={`ml-1.5 min-w-[16px] h-4 px-1 rounded-full text-[10px] inline-flex items-center justify-center ${
                      active ? 'bg-bg/15 text-bg/70' : 'bg-panelLight text-muted'
                    }`}>{filterCounts[option.id]}</span>
                  </button>
                )
              })}
            </div>
            <div className="hidden sm:block text-[11px] text-muted shrink-0">
              {isFiltering
                ? `${filteredModels.length} из ${models.length}`
                : models.length
                  ? `${models.length} ${plural(models.length, ['модель', 'модели', 'моделей'])}`
                  : 'Пока пусто'}
            </div>
          </div>

          {allTags.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Фильтр по тегам">
              <span className="text-[10px] uppercase tracking-[0.14em] text-muted mr-1">Теги:</span>
              {allTags.map(([tag, count]) => {
                const active = tagFilter.toLowerCase() === tag.toLowerCase() && Boolean(tagFilter)
                return (
                  <button
                    key={tag}
                    type="button"
                    onClick={() => setTagFilter(active ? '' : tag)}
                    aria-pressed={active}
                    className={`h-11 px-3 desktop:h-8 rounded-full border text-xs desktop:text-[11px] font-medium whitespace-nowrap transition-colors ${
                      active
                        ? 'bg-silver text-bg border-silver'
                        : 'border-border text-muted hover:text-silver hover:border-silver/40'
                    }`}
                  >
                    #{tag}
                    <span className={`ml-1.5 min-w-[16px] h-4 px-1 rounded-full text-[10px] inline-flex items-center justify-center ${
                      active ? 'bg-bg/15 text-bg/70' : 'bg-panelLight text-muted'
                    }`}>{count}</span>
                  </button>
                )
              })}
              {tagFilter && (
                <button
                  type="button"
                  onClick={() => setTagFilter('')}
                  className="h-11 desktop:h-8 px-2 rounded-lg text-[11px] text-muted hover:text-silver underline underline-offset-2 transition-colors"
                >
                  Сбросить тег
                </button>
              )}
            </div>
          )}
        </div>
        )}

        <div data-tour="models" className="rounded-2xl">
        {view === 'active' && (
        <>
        {!data && !loadError && (
          <div className="mt-4 grid sm:grid-cols-2 lg:grid-cols-3 gap-4" aria-hidden="true">
            {Array.from({ length: 6 }).map((_, index) => (
              <div key={index} className="bg-panel border border-border rounded-2xl overflow-hidden animate-pulse">
                <div className="h-44 bg-panelLight/70" />
                <div className="p-4 space-y-3">
                  <div className="h-3.5 w-2/3 rounded bg-panelLight" />
                  <div className="h-2.5 w-1/2 rounded bg-panelLight/70" />
                  <div className="h-2.5 w-1/3 rounded bg-panelLight/60" />
                  <div className="h-8 rounded-lg bg-panelLight/60 mt-4" />
                </div>
              </div>
            ))}
          </div>
        )}

        {!data && loadError && (
          <div role="alert" className="mt-8 rounded-2xl border border-danger/30 bg-danger/5 px-6 py-12 text-center">
            <div className="text-sm font-semibold text-danger">Не удалось загрузить библиотеку</div>
            <div className="mt-1.5 text-xs text-muted leading-relaxed">{loadError}</div>
            <button
              type="button"
              onClick={() => load()}
              disabled={loading}
              className="mt-4 h-11 px-4 rounded-lg bg-silver text-bg text-xs font-semibold hover:opacity-90 transition disabled:opacity-50 inline-flex items-center gap-2"
            >
              {loading && <Spinner className="w-3.5 h-3.5" />}
              Повторить
            </button>
          </div>
        )}

        {data && models.length > 0 && filteredModels.length === 0 && (
          <div className="mt-4 border border-dashed border-border rounded-2xl py-14 px-6 text-center">
            <div className="w-12 h-12 rounded-full bg-panel border border-border text-muted flex items-center justify-center mx-auto">
              <SearchIcon className="w-5 h-5" />
            </div>
            <div className="text-sm font-semibold text-text mt-4">Ничего не нашлось</div>
            <div className="text-xs text-muted mt-1">Попробуйте другое название или сбросьте фильтры.</div>
            <button
              type="button"
              onClick={resetFilters}
              className="mt-4 h-11 px-4 desktop:h-9 rounded-lg border border-border text-xs text-silver hover:border-silver/50 transition"
            >
              Сбросить фильтры
            </button>
          </div>
        )}

        {data && models.length === 0 && (
          <button
            type="button"
            onClick={() => (isDemo ? goRegister() : setUploadOpen(true))}
            className="mt-4 w-full border-2 border-dashed border-border hover:border-silver/40 rounded-2xl py-16 flex flex-col items-center gap-3 transition-colors group"
          >
            <div className="w-14 h-14 rounded-full bg-panel border border-border flex items-center justify-center text-silver group-hover:border-silver/40 transition-colors">
              <UploadIcon className="w-6 h-6" />
            </div>
            <div className="text-sm font-semibold text-text">{isDemo ? 'Создайте свой кабинет' : 'Загрузите первую модель'}</div>
            <div className="text-xs text-muted">
              {isDemo
                ? 'В демо-режиме модели доступны только для просмотра'
                : 'Нажмите, чтобы выбрать файл STL — посчитаем объём и вес'}
            </div>
          </button>
        )}

        <div className="mt-4 grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {filteredModels.map((model) => {
            const link = linkPresentation(model)
            const counts = model.counts || {}
            const tags = modelTags(model)
            const lastActivity = lastClientActivity(model)
            const menuOpen = cardMenuId === model.id
            const shareTitle = link.state === 'active'
              ? 'Ссылка для клиента'
              : link.state === 'finished'
                ? 'Создать новую ссылку для клиента'
                : link.state === 'expired'
                  ? 'Создать новую ссылку (срок истёк)'
                  : link.state === 'revoked'
                    ? 'Создать новую ссылку (прежняя отозвана)'
                    : 'Создать ссылку для клиента'
            return (
            <article
              key={model.id}
              className="brand-card group relative bg-panel border border-border rounded-2xl hover:border-silver/40 transition-colors flex flex-col"
            >
              <button
                type="button"
                onClick={() => openModel(model)}
                aria-label={isDemo ? `Открыть публичную ссылку модели ${model.name}` : `Открыть модель ${model.name}`}
                className="relative h-44 rounded-t-2xl bg-gradient-to-br from-panelLight to-bg flex items-center justify-center overflow-hidden text-left"
              >
                {model.thumbnail ? (
                  <img
                    src={model.thumbnail}
                    alt={model.name}
                    loading="lazy"
                    decoding="async"
                    className="w-full h-full object-contain p-3 transition-transform duration-300 group-hover:scale-[1.03]"
                  />
                ) : (
                  <CubeIcon className="w-14 h-14 text-border" />
                )}
                <div className="absolute top-2.5 left-2.5 flex flex-wrap gap-1.5">
                  {counts.comments > 0 && (
                    <Badge tone="danger">
                      {counts.comments} {plural(counts.comments, ['правка', 'правки', 'правок'])}
                    </Badge>
                  )}
                  {model.partsCount > 0 && <Badge tone="silver">{model.partsCount} дет.</Badge>}
                  {link.badge && <Badge tone={link.badgeTone}>{link.badge}</Badge>}
                </div>
                <div className="absolute inset-x-0 bottom-0 h-12 bg-gradient-to-t from-bg/80 to-transparent opacity-0 group-hover:opacity-100 transition-opacity" />
                <div className="absolute bottom-2.5 right-2.5 h-7 px-2.5 rounded-md bg-bg/80 backdrop-blur border border-border text-[10px] text-silver items-center gap-1 hidden group-hover:inline-flex">
                  <EyeIcon className="w-3 h-3" /> Открыть
                </div>
              </button>

              <div className="p-4 flex flex-col flex-1">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h2 className="text-sm font-semibold text-white truncate" title={model.name}>{model.name}</h2>
                    <div className="text-[11px] text-muted mt-1 truncate" title={`${model.fileName} · ${formatDate(model.createdAt)}`}>
                      {model.fileName} · {formatDate(model.createdAt)}
                    </div>
                    <div className={`mt-1.5 inline-flex items-center gap-1.5 text-[10px] ${link.text}`}>
                      <span className={`w-1.5 h-1.5 rounded-full ${link.dot}`} />
                      {link.label}
                    </div>
                    <div className="mt-1 inline-flex items-center gap-1.5 text-[10px] text-muted">
                      <ClockIcon className="w-3 h-3 shrink-0" />
                      {lastActivity
                        ? `Последняя активность: ${formatDate(lastActivity)}`
                        : model.linkOpened === true
                          ? 'Ссылку открывали'
                          : 'Ссылку ещё не открывали'}
                    </div>
                  </div>
                </div>

                {(tags.length > 0 || !isDemo) && (
                  <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                    {tags.map((tag) => {
                      const activeTag = Boolean(tagFilter) && tagFilter.toLowerCase() === tag.toLowerCase()
                      return (
                        <button
                          key={tag}
                          type="button"
                          onClick={() => setTagFilter(Boolean(tagFilter) && tagFilter.toLowerCase() === tag.toLowerCase() ? '' : tag)}
                          aria-pressed={activeTag}
                          title={`Фильтр по тегу #${tag}`}
                          className={`h-11 desktop:h-7 px-2.5 rounded-full border text-[11px] transition-colors ${
                            activeTag
                              ? 'bg-silver text-bg border-silver'
                              : 'border-border text-muted hover:text-silver hover:border-silver/40'
                          }`}
                        >
                          #{tag}
                        </button>
                      )
                    })}
                    {!isDemo && (
                      <button
                        type="button"
                        onClick={() => openTags(model)}
                        className="h-11 desktop:h-7 px-2.5 rounded-full border border-dashed border-border text-[11px] text-muted hover:text-silver hover:border-silver/40 transition-colors inline-flex items-center gap-1"
                      >
                        {tags.length ? 'Изменить теги' : 'Добавить теги'}
                      </button>
                    )}
                  </div>
                )}

                <div className="mt-3 flex items-center gap-3 text-[11px] text-muted">
                  <span className="inline-flex items-center gap-1" title="Просмотры"><EyeIcon className="w-3.5 h-3.5" />{formatNumber(counts.views)}</span>
                  <span className="inline-flex items-center gap-1" title="Скачивания"><DownloadIcon className="w-3.5 h-3.5" />{formatNumber(counts.downloads)}</span>
                  <span className="inline-flex items-center gap-1" title="Правки"><MessageIcon className="w-3.5 h-3.5" />{formatNumber(counts.comments)}</span>
                  <span className="ml-auto inline-flex items-center gap-1" title="Посетители"><UserIcon className="w-3.5 h-3.5" />{formatNumber(counts.visitors)}</span>
                </div>

                <div className="mt-auto pt-4">
                  <div className="pt-3 border-t border-border/70 flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => openModel(model)}
                      className="flex-1 min-w-0 h-11 desktop:h-9 px-3 rounded-lg bg-panelLight border border-border text-xs font-semibold text-silver hover:border-silver/40 transition"
                    >
                      Открыть
                    </button>
                    <button
                      type="button"
                      onClick={() => openShare(model)}
                      disabled={busyId === model.id}
                      title={shareTitle}
                      aria-label={shareTitle}
                      className="h-11 px-2.5 desktop:w-9 desktop:h-9 desktop:px-0 rounded-lg border border-border text-muted hover:text-silver hover:border-silver/40 transition inline-flex items-center justify-center gap-1.5 disabled:opacity-40 shrink-0"
                    >
                      {busyId === model.id ? <Spinner className="w-4 h-4" /> : <LinkIcon className="w-4 h-4" />}
                      <span className="desktop:hidden text-[11px] font-medium">Ссылка</span>
                    </button>
                    {!isDemo && (
                      <div className="relative shrink-0">
                        <button
                          type="button"
                          onClick={() => setCardMenuId((current) => (current === model.id ? '' : model.id))}
                          disabled={duplicatingId === model.id}
                          title="Ещё действия"
                          aria-label={`Ещё действия для модели ${model.name}`}
                          aria-haspopup="menu"
                          aria-expanded={menuOpen}
                          aria-controls={`card-menu-${model.id}`}
                          className={`h-11 px-2.5 desktop:w-9 desktop:h-9 desktop:px-0 rounded-lg border border-border text-muted hover:text-silver hover:border-silver/40 transition inline-flex items-center justify-center gap-1.5 shrink-0 disabled:opacity-50 ${
                            menuOpen ? 'bg-panelLight text-white border-silver/40' : ''
                          }`}
                        >
                          {duplicatingId === model.id ? <Spinner className="w-4 h-4" /> : <MoreIcon className="w-4 h-4" />}
                          <span className="desktop:hidden text-[11px] font-medium">
                            {duplicatingId === model.id ? 'Копия…' : 'Ещё'}
                          </span>
                        </button>
                        {menuOpen && (
                          <>
                            <button
                              type="button"
                              aria-label="Закрыть меню действий"
                              tabIndex={-1}
                              className="fixed inset-0 z-30 cursor-default"
                              onClick={() => setCardMenuId('')}
                            />
                            <div
                              id={`card-menu-${model.id}`}
                              role="menu"
                              aria-label={`Действия с моделью ${model.name}`}
                              onKeyDown={(event) => {
                                if (event.key !== 'Escape') return
                                event.stopPropagation()
                                setCardMenuId('')
                              }}
                              className="absolute right-0 bottom-[calc(100%+8px)] z-50 w-56 rounded-2xl border border-border bg-panel p-1.5 shadow-2xl animate-fade-in"
                            >
                              <button
                                type="button"
                                role="menuitem"
                                onClick={() => openRename(model)}
                                className={CARD_MENU_ITEM}
                              >
                                <PencilIcon className="w-4 h-4 text-muted shrink-0" />
                                <span className="flex-1">Переименовать</span>
                              </button>
                              <button
                                type="button"
                                role="menuitem"
                                onClick={() => openTags(model)}
                                className={CARD_MENU_ITEM}
                              >
                                <span className="w-4 text-center text-sm font-bold text-muted shrink-0" aria-hidden="true">#</span>
                                <span className="flex-1">Теги</span>
                              </button>
                              <button
                                type="button"
                                role="menuitem"
                                onClick={() => duplicateModel(model)}
                                disabled={Boolean(duplicatingId)}
                                className={CARD_MENU_ITEM}
                              >
                                {duplicatingId === model.id ? <Spinner className="w-4 h-4 shrink-0" /> : <CopyIcon className="w-4 h-4 text-muted shrink-0" />}
                                <span className="flex-1">{duplicatingId === model.id ? 'Создаём копию…' : 'Создать копию'}</span>
                              </button>
                              <div className="my-1.5 h-px bg-border" />
                              <button
                                type="button"
                                role="menuitem"
                                onClick={() => openDelete(model)}
                                className={`${CARD_MENU_ITEM} text-danger hover:bg-danger/10`}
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
                </div>
              </div>
            </article>
            )
          })}
        </div>
        </>
        )}

        {data && view === 'trash' && !isDemo && (
          <div className="mt-4 space-y-3">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="text-sm font-semibold text-white">Корзина</div>
                <div className="text-xs text-muted mt-0.5 leading-relaxed">
                  Удалённые модели можно восстановить в течение срока хранения. После его окончания модель и файлы удаляются автоматически без возможности восстановления.
                </div>
              </div>
              <button
                type="button"
                onClick={() => loadTrash()}
                disabled={trash.loading}
                className="h-11 px-3 rounded-lg border border-border text-xs text-silver hover:border-silver/50 transition inline-flex items-center gap-2 disabled:opacity-50 shrink-0"
              >
                {trash.loading && <Spinner className="w-3.5 h-3.5" />}
                Обновить
              </button>
            </div>

            {trash.error && (
              <div role="alert" className="flex flex-wrap items-center justify-between gap-2 text-xs text-danger bg-danger/10 border border-danger/30 rounded-lg px-3 py-2">
                <span className="min-w-0 flex-1">{trash.error}</span>
                <button
                  type="button"
                  onClick={() => loadTrash()}
                  disabled={trash.loading}
                  className="h-11 desktop:h-8 px-3 rounded-lg border border-danger/40 text-danger hover:bg-danger/10 transition inline-flex items-center gap-1.5 disabled:opacity-50"
                >
                  Повторить
                </button>
              </div>
            )}

            {trash.loading && trash.models.length === 0 ? (
              <div className="flex items-center justify-center gap-2 rounded-2xl border border-border bg-panel/60 py-12 text-xs text-muted">
                <Spinner className="w-4 h-4" />
                Загружаем корзину…
              </div>
            ) : !trash.loading && !trash.error && trash.models.length === 0 ? (
              <div className="border border-dashed border-border rounded-2xl py-14 px-6 text-center">
                <div className="w-12 h-12 rounded-full bg-panel border border-border text-muted flex items-center justify-center mx-auto">
                  <TrashIcon className="w-5 h-5" />
                </div>
                <div className="text-sm font-semibold text-text mt-4">Корзина пуста</div>
                <div className="text-xs text-muted mt-1">Сюда попадают удалённые модели — их можно восстановить, пока не истёк срок хранения.</div>
                <button
                  type="button"
                  onClick={() => switchView('active')}
                  className="mt-4 h-11 px-4 rounded-lg border border-border text-xs text-silver hover:border-silver/50 transition"
                >
                  Вернуться к моделям
                </button>
              </div>
            ) : (
              <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
                {trash.models.map((item) => (
                  <article key={item.id} className="brand-card bg-panel border border-border rounded-2xl overflow-hidden flex flex-col">
                    <div className="relative h-36 bg-gradient-to-br from-panelLight to-bg flex items-center justify-center overflow-hidden">
                      {item.thumbnail ? (
                        <img src={item.thumbnail} alt={item.name || 'Модель в корзине'} loading="lazy" decoding="async" className="w-full h-full object-contain p-3 opacity-70" />
                      ) : (
                        <CubeIcon className="w-12 h-12 text-border" />
                      )}
                      <div className="absolute top-2.5 left-2.5"><Badge tone="muted">в корзине</Badge></div>
                    </div>
                    <div className="p-4 flex flex-col flex-1">
                      <h3 className="text-sm font-semibold text-white truncate" title={item.name}>{item.name || 'Без названия'}</h3>
                      <div className="text-[11px] text-muted mt-1 truncate" title={item.fileName}>{item.fileName}</div>
                      <div className="mt-2.5 space-y-1 text-[11px] text-muted">
                        {item.deletedAt && <div>Удалена: {formatDate(item.deletedAt)}</div>}
                        <div className="text-amber-200">
                          Восстановить можно до: {item.restoreUntil ? formatDate(item.restoreUntil) : 'окончания срока хранения'}
                        </div>
                      </div>
                      <div className="mt-auto pt-4">
                        <div className="pt-3 border-t border-border/70">
                          <button
                            type="button"
                            onClick={() => restoreModel(item)}
                            disabled={restoringId === item.id}
                            className="w-full h-11 px-3 rounded-lg bg-silver text-bg text-xs font-semibold hover:opacity-90 transition disabled:opacity-50 inline-flex items-center justify-center gap-2"
                          >
                            {restoringId === item.id && <Spinner className="w-4 h-4" />}
                            {restoringId === item.id ? 'Восстанавливаем…' : 'Восстановить'}
                          </button>
                        </div>
                      </div>
                    </div>
                  </article>
                ))}
              </div>
            )}
          </div>
        )}
        </div>
      </main>
      <div className="safe-bottom-spacer" aria-hidden="true" />

      {(liveToast || actionError) && (
        <div className="fixed bottom-5 inset-x-0 z-[95] flex flex-col items-center gap-2 px-4 pointer-events-none">
          {actionError && (
            <div
              role="alert"
              className="pointer-events-auto max-w-[min(92vw,440px)] text-xs text-danger bg-panel border border-danger/40 rounded-lg pl-3.5 pr-1 py-1 shadow-xl animate-fade-in flex items-start gap-2"
            >
              <span className="flex-1 text-left leading-relaxed py-1.5">{actionError}</span>
              <button
                type="button"
                onClick={() => setActionError('')}
                aria-label="Скрыть ошибку"
                className="w-11 h-11 -my-1.5 rounded-lg text-danger/70 hover:text-danger hover:bg-danger/10 flex items-center justify-center transition-colors shrink-0"
              >
                <CloseIcon className="w-4 h-4" />
              </button>
            </div>
          )}
          {liveToast && (
            <div
              role="status"
              className="pointer-events-auto max-w-[min(92vw,440px)] text-xs text-silver bg-panel border border-border rounded-lg pl-3.5 pr-2 py-1 shadow-xl animate-fade-in flex items-center gap-2"
            >
              <ClockIcon className="w-3.5 h-3.5 text-emerald-300 shrink-0" />
              <span className="py-1.5 leading-relaxed">{liveToast}</span>
              {toastAction && (
                <button
                  type="button"
                  onClick={() => {
                    const targetId = toastAction.modelId
                    setLiveToast('')
                    setToastAction(null)
                    navigate(`/model/${encodeURIComponent(targetId)}`)
                  }}
                  className="ml-1 h-11 desktop:h-8 px-3 rounded-lg border border-silver/30 text-[11px] font-semibold text-silver hover:border-silver/60 transition shrink-0"
                >
                  {toastAction.label}
                </button>
              )}
            </div>
          )}
        </div>
      )}

      <UploadModal
        open={uploadOpen}
        onClose={() => setUploadOpen(false)}
        onUploaded={load}
        usage={usage}
      />
      <ProfileModal
        open={profileOpen}
        autoConnectTelegram={profileAutoConnect}
        onClose={() => {
          setProfileOpen(false)
          setProfileAutoConnect(false)
          refreshTelegramStatus()
        }}
      />
      <Tutorial open={tourOpen} steps={tourSteps} onClose={closeTour} onAction={handleTourAction} />
      <ShareModal
        open={share.open}
        onClose={() => setShare({ open: false, token: '', modelName: '', id: '' })}
        token={share.token}
        modelId={share.id}
        readOnly={isDemo}
        modelName={share.modelName}
        shareExpiresAt={shareModel?.shareExpiresAt}
        shareHasPassword={shareModel?.shareHasPassword}
        sharePassword={shareModel?.sharePassword || ''}
        sharePasswordOneTime={Boolean(shareModel?.sharePasswordOneTime)}
        sharePasswordRotatedAt={shareModel?.sharePasswordRotatedAt || null}
        shareDownloadsDisabled={shareModel?.shareDownloadsDisabled}
        shareStrictMode={Boolean(shareModel?.shareStrictMode)}
        shareAiProtection={shareModel?.shareAiProtection !== false}
        viewFrames={shareModel?.viewFrames || null}
        strictModeRequestedAt={shareModel?.strictModeRequestedAt || null}
        shareFinishedAt={shareModel?.shareFinishedAt}
        shareRevokedAt={shareModel?.shareRevokedAt}
        shareAlive={shareModel?.shareAlive}
        counts={shareModel?.counts}
        lastClientAt={lastClientActivity(shareModel)}
        onShareSettings={(settings) => {
          setData((prev) => prev && {
            ...prev,
            models: prev.models.map((m) => {
              if (m.id !== share.id) return m
              const has = (key) => Object.prototype.hasOwnProperty.call(settings || {}, key)
              const nextExpiresAt = has('shareExpiresAt') ? (settings.shareExpiresAt ?? null) : (m.shareExpiresAt ?? null)
              const expired = Boolean(nextExpiresAt && new Date(nextExpiresAt).getTime() < Date.now())
              return {
                ...m,
                shareExpiresAt: nextExpiresAt,
                shareHasPassword: has('shareHasPassword') ? Boolean(settings.shareHasPassword) : Boolean(m.shareHasPassword),
                sharePassword: has('sharePassword') ? (settings.sharePassword || null) : (m.sharePassword ?? null),
                sharePasswordOneTime: has('sharePasswordOneTime') ? Boolean(settings.sharePasswordOneTime) : Boolean(m.sharePasswordOneTime),
                sharePasswordRotatedAt: has('sharePasswordRotatedAt') ? (settings.sharePasswordRotatedAt || null) : (m.sharePasswordRotatedAt ?? null),
                shareDownloadsDisabled: has('shareDownloadsDisabled') ? Boolean(settings.shareDownloadsDisabled) : Boolean(m.shareDownloadsDisabled),
                shareStrictMode: has('shareStrictMode') ? Boolean(settings.shareStrictMode) : Boolean(m.shareStrictMode),
                shareAiProtection: has('shareAiProtection') ? Boolean(settings.shareAiProtection) : (m.shareAiProtection !== false),
                strictModeRequestedAt: has('strictModeRequestedAt') ? (settings.strictModeRequestedAt || null) : (m.strictModeRequestedAt || null),
                viewFrames: has('viewFrames') ? (settings.viewFrames || null) : (m.viewFrames ?? null),
                shareAlive: Boolean(m.shareToken && !m.shareRevokedAt && !m.shareFinishedAt && !expired),
              }
            }),
          })
        }}
        onRevoke={isDemo ? undefined : async () => {
          try {
            await api.revokeShare(share.id)
            setData((prev) => prev && {
              ...prev,
              models: prev.models.map((m) => (m.id === share.id ? { ...m, shareRevokedAt: new Date().toISOString(), shareAlive: false } : m)),
            })
            setShare({ open: false, token: '', modelName: '', id: '' })
          } catch (err) {
            throw new Error(describeRequestError(err, 'Не удалось отозвать ссылку'))
          }
        }}
      />

      <RenameModelModal
        open={Boolean(renameTarget)}
        onClose={() => setRenameTarget(null)}
        currentName={renameTarget?.name || ''}
        onSubmit={submitRename}
      />

      <TagsEditorModal
        open={Boolean(tagTarget)}
        model={tagTarget}
        onClose={() => setTagTarget(null)}
        onSave={submitTags}
      />

      <Modal
        open={Boolean(deleteTarget)}
        onClose={removing ? undefined : closeDelete}
        title="Переместить модель в корзину?"
        subtitle={deleteTarget ? `«${deleteTarget.name}» перестанет быть доступна в библиотеке и по публичной ссылке` : undefined}
        busy={removing}
        footer={
          <div className="flex gap-2">
            <button
              type="button"
              onClick={confirmDelete}
              disabled={removing}
              className="flex-1 h-11 rounded-lg bg-danger text-white text-sm font-semibold hover:opacity-90 transition disabled:opacity-50 inline-flex items-center justify-center gap-2"
            >
              {removing && <Spinner className="w-4 h-4" />}
              {removing ? 'Перемещаем…' : 'Переместить в корзину'}
            </button>
            <button
              type="button"
              onClick={closeDelete}
              disabled={removing}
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
        open={Boolean(portfolioOffer) && !portfolioOfferConfirm}
        onClose={closePortfolioOffer}
        title="Работа принята"
        subtitle={portfolioOffer ? `Модель «${portfolioOffer.name || 'Без названия'}»` : undefined}
        footer={
          <div className="flex flex-col-reverse gap-2 xs:flex-row">
            <button
              type="button"
              onClick={closePortfolioOffer}
              className="h-11 w-full shrink-0 rounded-lg border border-border px-4 text-sm text-silver transition hover:border-silver/50 xs:w-auto"
            >
              Позже
            </button>
            <button
              type="button"
              onClick={() => setPortfolioOfferConfirm(true)}
              className="inline-flex h-11 w-full shrink-0 items-center justify-center gap-2 rounded-lg bg-silver text-sm font-semibold text-bg transition hover:opacity-90 xs:flex-1"
            >
              <PortfolioIcon className="h-4 w-4" />
              Добавить в портфолио
            </button>
          </div>
        }
      >
        <div className="space-y-3 text-sm leading-relaxed text-muted">
          <div className="flex items-start gap-3">
            <div className="flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-border bg-bg">
              {portfolioOffer?.thumbnail
                ? <img src={portfolioOffer.thumbnail} alt="" className="h-full w-full object-contain" />
                : <PortfolioIcon className="h-6 w-6 text-silver" />}
            </div>
            <p>
              Клиент нажал <b className="text-silver">«Всё готово»</b> — работа принята, правки больше не требуются.
              Кадры этой модели можно добавить в портфолио: выберите до 10 фото из чистых 2D-кадров модели.
            </p>
          </div>
          <p className="text-xs">
            На каждое фото автоматически добавится водяной знак JewelCast. Название и описание работ потом можно изменить.
          </p>
        </div>
      </Modal>

      <Modal
        open={Boolean(portfolioOffer) && portfolioOfferConfirm}
        onClose={() => setPortfolioOfferConfirm(false)}
        title="Точно добавить в портфолио?"
        subtitle={portfolioOffer ? `Работа «${portfolioOffer.name || 'Без названия'}» появится в публичном портфолио` : undefined}
        footer={
          <div className="flex flex-col-reverse gap-2 xs:flex-row">
            <button
              type="button"
              onClick={() => setPortfolioOfferConfirm(false)}
              className="h-11 w-full shrink-0 rounded-lg border border-border px-4 text-sm text-silver transition hover:border-silver/50 xs:w-auto"
            >
              Нет, вернуться
            </button>
            <button
              type="button"
              onClick={confirmPortfolioOffer}
              className="inline-flex h-11 w-full shrink-0 items-center justify-center gap-2 rounded-lg bg-silver text-sm font-semibold text-bg transition hover:opacity-90 xs:flex-1"
            >
              Да, выбрать фото
            </button>
          </div>
        }
      >
        <div className="space-y-3 text-xs leading-relaxed text-muted">
          <div className="rounded-xl border border-amber-400/35 bg-amber-400/10 px-3.5 py-3 text-amber-100">
            <b>Внимание:</b> это публичное портфолио — фотографии будут видны всем посетителям вашей страницы.
            Убедитесь, что работа согласована с заказчиком и её можно показывать публично.
          </div>
          <p className="text-sm">
            Откроется выбор до 10 кадров этой модели (с учётом уже добавленных из неё). Модель и ссылка для клиента при этом не изменятся.
          </p>
        </div>
      </Modal>
    </div>
  )
}

function UsageBar({ label, value, max, text }) {
  const ratio = max > 0 ? Math.min(1, Math.max(0, value / max)) : 0
  const percent = Math.round(ratio * 100)
  const tone = ratio >= 0.95 ? 'bg-danger' : ratio >= 0.8 ? 'bg-amber-400' : 'bg-silver'
  return (
    <div className="rounded-xl border border-border bg-panel px-3.5 py-2.5">
      <div className="flex items-center justify-between gap-2 text-[11px]">
        <span className="text-muted">{label}</span>
        <span className="text-silver font-medium">{text}</span>
      </div>
      <div
        className="mt-2 h-1.5 rounded-full bg-panelLight overflow-hidden"
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={max || 0}
        aria-valuenow={value}
      >
        <div className={`h-full rounded-full ${tone} transition-[width] duration-300`} style={{ width: `${percent}%` }} />
      </div>
    </div>
  )
}

function TagsEditorModal({ open, model, onClose, onSave }) {
  const [tags, setTags] = useState([])
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const busyRef = useRef(false)

  useEffect(() => {
    if (!open) return
    setTags(modelTags(model))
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
    if (tags.length >= MAX_TAGS) {
      setError(`Можно добавить не больше ${MAX_TAGS} тегов`)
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
      if (tags.length >= MAX_TAGS) {
        setError(`Можно добавить не больше ${MAX_TAGS} тегов`)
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
      subtitle={model?.name ? `Модель «${model.name}»` : `До ${MAX_TAGS} тегов для поиска и фильтрации`}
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
            disabled={busy || tags.length >= MAX_TAGS}
            maxLength={MAX_TAG_LENGTH + 1}
            placeholder={tags.length >= MAX_TAGS ? 'Достигнут лимит 8 тегов' : 'Например, кольца'}
            aria-label="Новый тег"
            className="flex-1 min-w-0 h-11 bg-bg border border-border rounded-lg px-3 text-base desktop:text-sm text-text placeholder:text-muted/50 outline-none focus:border-silver/60 transition disabled:opacity-50"
          />
          <button
            type="button"
            onClick={() => addTag(input)}
            disabled={busy || !input.trim() || tags.length >= MAX_TAGS}
            className="h-11 px-3 rounded-lg border border-border text-xs text-silver hover:border-silver/50 transition disabled:opacity-40 shrink-0"
          >
            Добавить
          </button>
        </div>
        <div className="text-[11px] text-muted leading-relaxed">
          До {MAX_TAGS} тегов, до {MAX_TAG_LENGTH} символов. Теги видны в карточке модели, участвуют в поиске и в фильтре по тегам.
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

function plural(count, forms) {
  const n = Math.abs(count) % 100
  const n1 = n % 10
  if (n > 10 && n < 20) return forms[2]
  if (n1 > 1 && n1 < 5) return forms[1]
  if (n1 === 1) return forms[0]
  return forms[2]
}

function formatNumber(value) {
  return Number(value || 0).toLocaleString('ru-RU')
}
