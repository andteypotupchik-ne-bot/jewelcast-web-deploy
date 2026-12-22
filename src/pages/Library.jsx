import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '../AuthContext'
import { api, formatDate } from '../api'
import Logo from '../components/ui/Logo'
import Modal from '../components/ui/Modal'
import UploadModal from '../components/UploadModal'
import ShareModal from '../components/ShareModal'
import ProfileModal from '../components/ProfileModal'
import Tutorial from '../components/Tutorial'
import { Badge, Spinner } from '../components/ui/Bits'
import {
  UploadIcon, PlusIcon, LinkIcon, TrashIcon, EyeIcon, DownloadIcon, MessageIcon,
  CubeIcon, LogoutIcon, UserIcon, SearchIcon, ChevronDownIcon, CloseIcon, ClockIcon, TelegramIcon, ShieldIcon, BellIcon, PortfolioIcon,
} from '../components/ui/icons'

const TOUR_KEY = 'jewelcast_tour_v1'
const TELEGRAM_INTENT_KEY = 'jc_pending_telegram_connect'
const DESKTOP_POINTER_QUERY = '(min-width: 1024px) and (pointer: fine)'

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
  if (status === 410) return hasServerMessage ? message : 'Модель больше недоступна'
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
    target: 'filters',
    title: 'Поиск и фильтры',
    text: 'Ищите модель по названию или файлу, фильтруйте по правкам и статусу ссылки.',
  },
  {
    target: 'models',
    title: 'Карточки моделей',
    text: 'Откройте модель, чтобы смотреть 3D, правки и аналитику. Кнопка-ссылка создаёт ссылку клиенту, корзина удаляет модель.',
  },
  {
    target: 'profile',
    title: 'Профиль',
    text: 'Нажмите на свой профиль, чтобы сменить ник и поставить аватар.',
  },
  {
    target: 'profile',
    title: 'Telegram-уведомления',
    text: 'Нажмите кнопку — откроем профиль и сразу сгенерируем ссылку для привязки чата. Один аккаунт — один чат с ботом.',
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
]

const FILTERS = [
  { id: 'all', label: 'Все' },
  { id: 'comments', label: 'С правками' },
  { id: 'live', label: 'Ссылка активна' },
  { id: 'draft', label: 'Без ссылки' },
]

export default function Library() {
  const { user, logout } = useAuth()
  const navigate = useNavigate()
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
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState('newest')
  const [filter, setFilter] = useState('all')
  const [profileOpen, setProfileOpen] = useState(false)
  const [profileAutoConnect, setProfileAutoConnect] = useState(false)
  const [tourOpen, setTourOpen] = useState(false)
  const [notifications, setNotifications] = useState([])
  const [unread, setUnread] = useState(0)
  const [notifOpen, setNotifOpen] = useState(false)
  const [liveToast, setLiveToast] = useState('')
  const [tgLinked, setTgLinked] = useState(false)
  const [profileMenuOpen, setProfileMenuOpen] = useState(false)
  const isDesktopPointer = useDesktopPointer()
  const loadSeqRef = useRef(0)
  const notifOpenRef = useRef(false)
  const notifButtonRef = useRef(null)
  const profileButtonRef = useRef(null)

  useEffect(() => {
    notifOpenRef.current = notifOpen
  }, [notifOpen])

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

  const load = useCallback(async () => {
    const seq = ++loadSeqRef.current
    setLoading(true)
    setLoadError('')
    try {
      const result = await api.listModels()
      if (seq !== loadSeqRef.current) return
      setData(result)
      setLoadError('')
    } catch (err) {
      if (seq !== loadSeqRef.current) return
      setLoadError(describeRequestError(err, 'Не удалось загрузить библиотеку'))
    } finally {
      if (seq === loadSeqRef.current) setLoading(false)
    }
  }, [])

  useEffect(() => {
    load()
    return () => {
      loadSeqRef.current += 1
    }
  }, [load])

  useEffect(() => {
    if (!liveToast) return
    const timer = setTimeout(() => setLiveToast(''), 3400)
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
        if (!text) return
        const item = {
          id: ev.id || `${Date.now()}-${Math.random()}`,
          text,
          at: ev.at,
          modelId: payload.modelId,
        }
        setNotifications((prev) => [item, ...prev].slice(0, 30))
        if (!notifOpenRef.current) setUnread((value) => value + 1)
        setLiveToast(text)
      }
    }
    return () => {
      disposed = true
      clearTimeout(refreshTimer)
      source.close()
    }
  }, [load])

  useEffect(() => {
    if (!data) return
    if (readTelegramIntent(false)) {
      readTelegramIntent(true)
      try {
        localStorage.setItem(TOUR_KEY, '1')
      } catch {
        // ignore
      }
      setProfileAutoConnect(true)
      setProfileOpen(true)
      return
    }
    try {
      if (!user?.isDemo && !localStorage.getItem(TOUR_KEY)) setTourOpen(true)
    } catch {
      // localStorage недоступен — просто не показываем авто-туториал
    }
  }, [data, user?.isDemo])

  const closeTour = () => {
    setTourOpen(false)
    try {
      localStorage.setItem(TOUR_KEY, '1')
    } catch {
      // ignore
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
  const isDemo = Boolean(user?.isDemo)

  const filteredModels = useMemo(() => {
    const search = query.trim().toLowerCase()
    const list = models.filter((model) => {
      if (search && !`${model.name} ${model.fileName}`.toLowerCase().includes(search)) return false
      if (filter === 'comments' && !(model.counts?.comments > 0)) return false
      if (filter === 'live' && linkState(model) !== 'active') return false
      if (filter === 'draft' && linkState(model) !== 'none') return false
      return true
    })
    const sorted = [...list]
    if (sort === 'newest') sorted.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
    if (sort === 'oldest') sorted.sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt))
    if (sort === 'name') sorted.sort((a, b) => a.name.localeCompare(b.name, 'ru'))
    if (sort === 'comments') sorted.sort((a, b) => (b.counts?.comments || 0) - (a.counts?.comments || 0))
    return sorted
  }, [models, query, sort, filter])

  const filterCounts = useMemo(() => {
    const counts = { all: models.length, comments: 0, live: 0, draft: 0 }
    for (const model of models) {
      if (model.counts?.comments > 0) counts.comments += 1
      const state = linkState(model)
      if (state === 'active') counts.live += 1
      else if (state === 'none') counts.draft += 1
    }
    return counts
  }, [models])

  const isFiltering = Boolean(query.trim()) || filter !== 'all'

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
            shareDownloadsDisabled: Boolean(result.shareDownloadsDisabled),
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

  const openDelete = (model) => {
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
      setDeleteTarget(null)
      await load()
    } catch (err) {
      setDeleteError(describeRequestError(err, 'Не удалось удалить модель'))
    } finally {
      setRemoving(false)
    }
  }

  const handleLogout = async () => {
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
                  if (next) setUnread(0)
                  setProfileMenuOpen(false)
                }}
                title="Уведомления"
                aria-label="Уведомления"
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
                    <span className="text-[10px] uppercase tracking-[0.16em] text-muted">Уведомления</span>
                    <button
                      type="button"
                      onClick={() => setNotifications([])}
                      className="min-h-11 desktop:min-h-6 px-2 rounded-lg text-[10px] text-muted hover:text-silver hover:bg-panelLight transition-colors inline-flex items-center"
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
                        onClick={() => {
                          setNotifOpen(false)
                          if (isDemo) {
                            const target = models.find((model) => model.id === item.modelId)
                            if (target) openModel(target)
                          } else if (item.modelId) {
                            navigate(`/model/${item.modelId}`)
                          }
                        }}
                        className="w-full min-h-12 text-left px-2.5 py-2 rounded-lg hover:bg-panelLight/70 transition-colors"
                      >
                        <div className="text-[11px] text-silver leading-snug">{item.text}</div>
                        <div className="text-[10px] text-muted mt-0.5">{formatDate(item.at)}</div>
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

      <main className="max-w-6xl mx-auto px-4 md:px-6 py-8 md:py-10">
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

        {data && (
        <div data-tour="filters" className="mt-8 flex flex-col gap-3 rounded-xl">
          <div className="flex flex-col sm:flex-row gap-2">
            <div className="relative flex-1">
              <SearchIcon className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted" />
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Поиск по названию или файлу"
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
                onChange={(event) => setSort(event.target.value)}
                aria-label="Сортировка"
                className="appearance-none w-full sm:w-[190px] h-11 desktop:h-10 pl-3 pr-9 bg-panel border border-border rounded-lg text-base desktop:text-xs text-silver outline-none focus:border-silver/60 focus:ring-1 focus:ring-silver/20 transition cursor-pointer"
              >
                {SORTS.map((option) => (
                  <option key={option.id} value={option.id}>{option.label}</option>
                ))}
              </select>
              <ChevronDownIcon className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-muted" />
            </div>
          </div>

          <div className="flex items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-1.5 pb-0.5 sm:flex-nowrap sm:overflow-x-auto">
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
        </div>
        )}

        <div data-tour="models" className="rounded-2xl">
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
              onClick={() => { setQuery(''); setFilter('all') }}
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
              className="brand-card group bg-panel border border-border rounded-2xl overflow-hidden hover:border-silver/40 transition-colors flex flex-col"
            >
              <button
                type="button"
                onClick={() => openModel(model)}
                aria-label={isDemo ? `Открыть публичную ссылку модели ${model.name}` : `Открыть модель ${model.name}`}
                className="relative h-44 bg-gradient-to-br from-panelLight to-bg flex items-center justify-center overflow-hidden text-left"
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
                  {model.counts.comments > 0 && (
                    <Badge tone="danger">
                      {model.counts.comments} {plural(model.counts.comments, ['правка', 'правки', 'правок'])}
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
                  </div>
                </div>

                <div className="mt-3 flex items-center gap-3 text-[11px] text-muted">
                  <span className="inline-flex items-center gap-1" title="Просмотры"><EyeIcon className="w-3.5 h-3.5" />{formatNumber(model.counts.views)}</span>
                  <span className="inline-flex items-center gap-1" title="Скачивания"><DownloadIcon className="w-3.5 h-3.5" />{formatNumber(model.counts.downloads)}</span>
                  <span className="inline-flex items-center gap-1" title="Правки"><MessageIcon className="w-3.5 h-3.5" />{formatNumber(model.counts.comments)}</span>
                  <span className="ml-auto inline-flex items-center gap-1" title="Посетители"><UserIcon className="w-3.5 h-3.5" />{formatNumber(model.counts.visitors)}</span>
                </div>

                <div className="mt-4 pt-3 border-t border-border/70 flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => openModel(model)}
                    className="flex-1 h-11 desktop:h-9 px-3 rounded-lg bg-panelLight border border-border text-xs font-semibold text-silver hover:border-silver/40 transition"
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
                    <button
                      type="button"
                      onClick={() => openDelete(model)}
                      title="Удалить модель"
                      aria-label="Удалить модель"
                      className="h-11 px-2.5 desktop:w-9 desktop:h-9 desktop:px-0 rounded-lg border border-border text-muted hover:text-danger hover:border-danger/40 transition inline-flex items-center justify-center gap-1.5 shrink-0"
                    >
                      <TrashIcon className="w-4 h-4" />
                      <span className="desktop:hidden text-[11px] font-medium">Удалить</span>
                    </button>
                  )}
                </div>
              </div>
            </article>
            )
          })}
        </div>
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
              className="pointer-events-auto max-w-[min(92vw,440px)] text-xs text-silver bg-panel border border-border rounded-lg px-3.5 py-2 shadow-xl animate-fade-in inline-flex items-center gap-2"
            >
              <ClockIcon className="w-3.5 h-3.5 text-emerald-300 shrink-0" />
              {liveToast}
            </div>
          )}
        </div>
      )}

      <UploadModal open={uploadOpen} onClose={() => setUploadOpen(false)} onUploaded={load} />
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
        shareExpiresAt={models.find((m) => m.id === share.id)?.shareExpiresAt}
        shareHasPassword={models.find((m) => m.id === share.id)?.shareHasPassword}
        shareDownloadsDisabled={models.find((m) => m.id === share.id)?.shareDownloadsDisabled}
        onShareSettings={(settings) => {
          setData((prev) => prev && {
            ...prev,
            models: prev.models.map((m) => (m.id === share.id ? {
              ...m,
              shareExpiresAt: settings.shareExpiresAt ?? null,
              shareHasPassword: Boolean(settings.shareHasPassword),
              shareDownloadsDisabled: Boolean(settings.shareDownloadsDisabled),
              shareAlive: !(settings.shareExpiresAt && new Date(settings.shareExpiresAt).getTime() < Date.now()),
            } : m)),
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

      <Modal
        open={Boolean(deleteTarget)}
        onClose={removing ? undefined : closeDelete}
        title="Удалить модель навсегда?"
        subtitle={deleteTarget ? `«${deleteTarget.name}» будет удалена без возможности восстановления` : undefined}
        footer={
          <div className="flex gap-2">
            <button
              type="button"
              onClick={confirmDelete}
              disabled={removing}
              className="flex-1 h-11 rounded-lg bg-danger text-white text-sm font-semibold hover:opacity-90 transition disabled:opacity-50 inline-flex items-center justify-center gap-2"
            >
              {removing && <Spinner className="w-4 h-4" />}
              Удалить навсегда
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
        <p className="text-sm text-muted leading-relaxed">
          Модель исчезнет из библиотеки и портфолио, публичная ссылка перестанет работать,
          а правки, аналитика и файлы будут удалены без возможности восстановления.
          У клиентов, которые уже скачали модель, копия файла останется.
        </p>
        {deleteError && (
          <div role="alert" className="mt-3 text-xs text-danger bg-danger/10 border border-danger/30 rounded-lg px-3 py-2 leading-relaxed">
            {deleteError}
          </div>
        )}
      </Modal>
    </div>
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
