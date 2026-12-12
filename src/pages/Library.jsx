import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '../AuthContext'
import { api, formatDate } from '../api'
import Logo from '../components/ui/Logo'
import Modal from '../components/ui/Modal'
import UploadModal from '../components/UploadModal'
import ShareModal from '../components/ShareModal'
import { Badge, Spinner } from '../components/ui/Bits'
import {
  UploadIcon, PlusIcon, LinkIcon, TrashIcon, EyeIcon, DownloadIcon, MessageIcon,
  CubeIcon, LogoutIcon, UserIcon, ChartIcon, SearchIcon, ChevronDownIcon, CloseIcon,
} from '../components/ui/icons'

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
  const [error, setError] = useState('')
  const [uploadOpen, setUploadOpen] = useState(false)
  const [share, setShare] = useState({ open: false, token: '', modelName: '', id: '' })
  const [deleteTarget, setDeleteTarget] = useState(null)
  const [removing, setRemoving] = useState(false)
  const [busyId, setBusyId] = useState('')
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState('newest')
  const [filter, setFilter] = useState('all')

  const load = async () => {
    try {
      const result = await api.listModels()
      setData(result)
      setError('')
    } catch (err) {
      setError(err.message || 'Не удалось загрузить библиотеку')
    }
  }

  useEffect(() => {
    load()
  }, [])

  const models = data?.models || []
  const totals = data?.totals

  const filteredModels = useMemo(() => {
    const search = query.trim().toLowerCase()
    const alive = (model) => Boolean(model.shareToken && !model.shareRevokedAt)
    const list = models.filter((model) => {
      if (search && !`${model.name} ${model.fileName}`.toLowerCase().includes(search)) return false
      if (filter === 'comments' && !(model.counts?.comments > 0)) return false
      if (filter === 'live' && !alive(model)) return false
      if (filter === 'draft' && alive(model)) return false
      return true
    })
    const sorted = [...list]
    if (sort === 'newest') sorted.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
    if (sort === 'oldest') sorted.sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt))
    if (sort === 'name') sorted.sort((a, b) => a.name.localeCompare(b.name, 'ru'))
    if (sort === 'comments') sorted.sort((a, b) => (b.counts?.comments || 0) - (a.counts?.comments || 0))
    return sorted
  }, [models, query, sort, filter])

  const filterCounts = useMemo(
    () => ({
      all: models.length,
      comments: models.filter((model) => model.counts?.comments > 0).length,
      live: models.filter((model) => model.shareToken && !model.shareRevokedAt).length,
      draft: models.filter((model) => !model.shareToken || model.shareRevokedAt).length,
    }),
    [models],
  )

  const isFiltering = Boolean(query.trim()) || filter !== 'all'

  const openShare = async (model) => {
    setBusyId(model.id)
    try {
      let token = model.shareToken
      if (!token || model.shareRevokedAt) {
        const result = await api.shareModel(model.id)
        token = result.token
        setData((prev) => prev && {
          ...prev,
          models: prev.models.map((m) => (m.id === model.id ? { ...m, shareToken: token, shareRevokedAt: null } : m)),
        })
      }
      setShare({ open: true, token, modelName: model.name, id: model.id })
    } catch (err) {
      setError(err.message || 'Не удалось создать ссылку')
    } finally {
      setBusyId('')
    }
  }

  const confirmDelete = async () => {
    if (!deleteTarget) return
    setRemoving(true)
    try {
      await api.deleteModel(deleteTarget.id)
      setDeleteTarget(null)
      await load()
    } catch (err) {
      setError(err.message || 'Не удалось удалить модель')
    } finally {
      setRemoving(false)
    }
  }

  const handleLogout = async () => {
    await logout()
    navigate('/', { replace: true })
  }

  const stats = useMemo(
    () => [
      { icon: CubeIcon, label: 'моделей', value: formatNumber(models.length) },
      { icon: EyeIcon, label: 'просмотров', value: formatNumber(totals?.views ?? 0) },
      { icon: DownloadIcon, label: 'скачиваний', value: formatNumber(totals?.downloads ?? 0) },
      { icon: MessageIcon, label: 'комментариев', value: formatNumber(totals?.comments ?? 0) },
    ],
    [models.length, totals],
  )

  return (
    <div className="min-h-screen bg-bg text-text">
      <header className="sticky top-0 z-30 bg-panel/90 backdrop-blur border-b border-border">
        <div className="max-w-6xl mx-auto h-16 px-4 md:px-6 flex items-center justify-between gap-4">
          <div className="flex items-center gap-4 min-w-0">
            <Logo compact />
            <div className="hidden sm:block h-6 w-px bg-border" />
            <div className="hidden sm:block text-[11px] uppercase tracking-[0.18em] text-muted truncate">
              Кабинет дизайнера
            </div>
          </div>

          <div className="flex items-center gap-2 md:gap-3">
            <button
              type="button"
              onClick={() => setUploadOpen(true)}
              className="h-9 px-3 md:px-4 rounded-lg bg-silver text-bg text-xs md:text-sm font-semibold hover:opacity-90 transition inline-flex items-center gap-2"
            >
              <PlusIcon className="w-4 h-4" />
              <span className="hidden xs:inline">Загрузить модель</span>
              <span className="xs:hidden">STL</span>
            </button>
            <button
              type="button"
              onClick={handleLogout}
              title="Выйти"
              className="md:hidden w-9 h-9 rounded-lg border border-border text-muted hover:text-white transition flex items-center justify-center"
            >
              <LogoutIcon className="w-4 h-4" />
            </button>
            <div className="hidden md:flex items-center gap-2 pl-3 border-l border-border">
              <div className="w-7 h-7 rounded-full bg-panelLight border border-border flex items-center justify-center text-silver text-[11px] font-bold uppercase">
                {user?.name?.trim()?.[0] || <UserIcon className="w-3.5 h-3.5" />}
              </div>
              <div className="leading-tight">
                <div className="text-xs text-text font-medium max-w-[140px] truncate">{user?.name}</div>
                <div className="text-[10px] text-muted max-w-[140px] truncate">{user?.email}</div>
              </div>
              <button
                type="button"
                onClick={handleLogout}
                title="Выйти"
                className="ml-1 w-8 h-8 rounded-lg border border-border text-muted hover:text-white hover:border-silver/40 transition flex items-center justify-center"
              >
                <LogoutIcon className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>
      </header>

      <main className="max-w-6xl mx-auto px-4 md:px-6 py-8 md:py-10">
        <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-6">
          <div>
            <h1 className="text-2xl md:text-3xl font-bold text-white tracking-tight">Библиотека моделей</h1>
            <p className="text-sm text-muted mt-2 max-w-2xl">
              Загрузите STL и получите ссылку для клиента. Просмотры, скачивания и правки собираются по каждой модели.
            </p>
          </div>
          <div className="grid grid-cols-4 gap-2 md:gap-3">
            {stats.map((stat) => (
              <div key={stat.label} className="bg-panel border border-border rounded-xl px-3 py-2.5 min-w-[74px]">
                <stat.icon className="w-4 h-4 text-silver/70" />
                <div className="text-lg font-bold text-white leading-tight mt-1.5">{stat.value}</div>
                <div className="text-[10px] text-muted">{stat.label}</div>
              </div>
            ))}
          </div>
        </div>

        {error && (
          <div className="mt-6 text-xs text-danger bg-danger/10 border border-danger/30 rounded-lg px-3 py-2">{error}</div>
        )}

        <div className="mt-8 flex flex-col gap-3">
          <div className="flex flex-col sm:flex-row gap-2">
            <div className="relative flex-1">
              <SearchIcon className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted" />
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Поиск по названию или файлу"
                aria-label="Поиск моделей"
                className="w-full h-10 pl-9 pr-9 bg-panel border border-border rounded-lg text-sm text-text placeholder:text-muted/60 outline-none focus:border-silver/60 focus:ring-1 focus:ring-silver/20 transition"
              />
              {query && (
                <button
                  type="button"
                  onClick={() => setQuery('')}
                  title="Очистить поиск"
                  className="absolute right-2 top-1/2 -translate-y-1/2 w-6 h-6 rounded-md text-muted hover:text-white hover:bg-panelLight flex items-center justify-center transition-colors"
                >
                  <CloseIcon className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
            <div className="relative shrink-0">
              <select
                value={sort}
                onChange={(event) => setSort(event.target.value)}
                aria-label="Сортировка"
                className="appearance-none w-full sm:w-[190px] h-10 pl-3 pr-9 bg-panel border border-border rounded-lg text-xs text-silver outline-none focus:border-silver/60 focus:ring-1 focus:ring-silver/20 transition cursor-pointer"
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
                    className={`h-8 px-3 rounded-full border text-[11px] font-medium whitespace-nowrap transition-colors ${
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

        {!data && !error && (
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
              className="mt-4 h-9 px-4 rounded-lg border border-border text-xs text-silver hover:border-silver/50 transition"
            >
              Сбросить фильтры
            </button>
          </div>
        )}

        {data && models.length === 0 && (
          <button
            type="button"
            onClick={() => setUploadOpen(true)}
            className="mt-4 w-full border-2 border-dashed border-border hover:border-silver/40 rounded-2xl py-16 flex flex-col items-center gap-3 transition-colors group"
          >
            <div className="w-14 h-14 rounded-full bg-panel border border-border flex items-center justify-center text-silver group-hover:border-silver/40 transition-colors">
              <UploadIcon className="w-6 h-6" />
            </div>
            <div className="text-sm font-semibold text-text">Загрузите первую модель</div>
            <div className="text-xs text-muted">Перетащите STL сюда или нажмите — посчитаем объём и вес</div>
          </button>
        )}

        <div className="mt-4 grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {filteredModels.map((model) => {
            const linkAlive = Boolean(model.shareToken && !model.shareRevokedAt)
            return (
            <article
              key={model.id}
              className="group bg-panel border border-border rounded-2xl overflow-hidden hover:border-silver/40 transition-colors flex flex-col"
            >
              <button
                type="button"
                onClick={() => navigate(`/model/${model.id}`)}
                className="relative h-44 bg-gradient-to-br from-panelLight to-bg flex items-center justify-center overflow-hidden text-left"
              >
                {model.thumbnail ? (
                  <img
                    src={model.thumbnail}
                    alt={model.name}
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
                  {model.shareRevokedAt && <Badge>ссылка отозвана</Badge>}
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
                    <div className="mt-1.5 inline-flex items-center gap-1.5 text-[10px] text-muted">
                      <span className={`w-1.5 h-1.5 rounded-full ${linkAlive ? 'bg-emerald-400' : 'bg-border'}`} />
                      {linkAlive ? 'Ссылка активна' : 'Ссылка не создана'}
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
                    onClick={() => navigate(`/model/${model.id}`)}
                    className="flex-1 h-9 rounded-lg bg-panelLight border border-border text-xs font-semibold text-silver hover:border-silver/40 transition"
                  >
                    Открыть
                  </button>
                  <button
                    type="button"
                    onClick={() => openShare(model)}
                    disabled={busyId === model.id}
                    title={linkAlive ? 'Ссылка для клиента' : 'Создать ссылку для клиента'}
                    className="w-9 h-9 rounded-lg border border-border text-muted hover:text-silver hover:border-silver/40 transition flex items-center justify-center disabled:opacity-40"
                  >
                    {busyId === model.id ? <Spinner className="w-4 h-4" /> : <LinkIcon className="w-4 h-4" />}
                  </button>
                  <button
                    type="button"
                    onClick={() => setDeleteTarget(model)}
                    title="Удалить модель"
                    className="w-9 h-9 rounded-lg border border-border text-muted hover:text-danger hover:border-danger/40 transition flex items-center justify-center"
                  >
                    <TrashIcon className="w-4 h-4" />
                  </button>
                </div>
              </div>
            </article>
            )
          })}
        </div>

        <div className="mt-10 grid md:grid-cols-3 gap-3 text-xs text-muted">
          <InfoCard icon={LinkIcon} title="Ссылка без регистрации" text="Клиент открывает модель сразу — без аккаунта и приложения." />
          <InfoCard icon={MessageIcon} title="Правки точками" text="Клик по модели оставляет комментарий или рисунок в этом месте." />
          <InfoCard icon={ChartIcon} title="Аналитика" text="Видно, кто смотрел, скачивал и оставлял правки." />
        </div>
      </main>

      <UploadModal open={uploadOpen} onClose={() => setUploadOpen(false)} onUploaded={load} />
      <ShareModal
        open={share.open}
        onClose={() => setShare({ open: false, token: '', modelName: '', id: '' })}
        token={share.token}
        modelName={share.modelName}
        onRevoke={async () => {
          try {
            await api.revokeShare(share.id)
            setData((prev) => prev && {
              ...prev,
              models: prev.models.map((m) => (m.id === share.id ? { ...m, shareRevokedAt: new Date().toISOString() } : m)),
            })
            setShare({ open: false, token: '', modelName: '', id: '' })
          } catch (err) {
            setError(err.message || 'Не удалось отозвать ссылку')
          }
        }}
      />

      <Modal
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        title="Удалить модель?"
        subtitle={deleteTarget ? `«${deleteTarget.name}» исчезнет из библиотеки` : undefined}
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
              onClick={() => setDeleteTarget(null)}
              className="h-11 px-4 rounded-lg border border-border text-silver text-sm hover:border-silver/50 transition"
            >
              Оставить
            </button>
          </div>
        }
      >
        <p className="text-sm text-muted leading-relaxed">
          Публичная ссылка перестанет работать, а просмотры и правки будут потеряны.
          У клиентов, которые уже скачали модель, файл останется.
        </p>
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

function InfoCard({ icon: Icon, title, text }) {
  return (
    <div className="bg-panel border border-border rounded-xl p-4 flex gap-3">
      <div className="w-8 h-8 rounded-lg bg-panelLight border border-border flex items-center justify-center text-silver shrink-0">
        <Icon className="w-4 h-4" />
      </div>
      <div>
        <div className="text-xs font-semibold text-text">{title}</div>
        <div className="text-[11px] text-muted mt-1 leading-relaxed">{text}</div>
      </div>
    </div>
  )
}
