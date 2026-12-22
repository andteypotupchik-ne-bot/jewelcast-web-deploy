import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { useAuth } from '../AuthContext'
import { api, formatBytes, formatDate } from '../api'
import { resizeAvatar } from '../avatar'
import { PortfolioLinkIcon, portfolioLinkMeta } from '../portfolioLinks'
import Logo from '../components/ui/Logo'
import { Spinner } from '../components/ui/Bits'
import UploadModal from '../components/UploadModal'
import ConfirmDialog from '../components/ui/ConfirmDialog'
import {
  CubeIcon, LinkIcon, UserIcon, UploadIcon, PlusIcon, TrashIcon, EyeIcon, ShieldIcon, CopyIcon, CheckIcon, CloseIcon,
} from '../components/ui/icons'

const PORTFOLIO_LINK_PRESETS = ['Instagram', 'Telegram', 'WhatsApp', 'VK', 'Behance', 'Dribbble', 'Kwork', 'FL.ru', 'Freelancehunt', 'Etsy', 'Личный сайт']

let portfolioLinkCounter = 0
function newPortfolioLinkRow(label = '', url = '') {
  portfolioLinkCounter += 1
  return { key: `pl_${portfolioLinkCounter}`, label, url }
}

function normalizePortfolioLinkUrl(raw) {
  let url = String(raw || '').trim()
  if (!url) return ''
  if (!/^https?:\/\//i.test(url)) url = `https://${url}`
  const parsed = new URL(url)
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('bad_protocol')
  return url
}

function worksLabel(count) {
  const n10 = count % 10
  const n100 = count % 100
  if (n10 === 1 && n100 !== 11) return `${count} работа`
  if (n10 >= 2 && n10 <= 4 && (n100 < 12 || n100 > 14)) return `${count} работы`
  return `${count} работ`
}

function portfolioLinksOf(designer) {
  const list = Array.isArray(designer?.portfolioLinks) ? designer.portfolioLinks : []
  if (list.length > 0) return list
  if (designer?.portfolioLink) return [{ label: 'Портфолио', url: designer.portfolioLink }]
  return []
}

export default function Portfolio() {
  const { userId } = useParams()
  const { user, updateProfile } = useAuth()
  const isOwner = Boolean(user && user.id === userId)
  const [state, setState] = useState({ loading: true, error: '', data: null })
  const [uploadOpen, setUploadOpen] = useState(false)
  const [manageBusy, setManageBusy] = useState('')
  const [manageError, setManageError] = useState('')
  const [manageNotice, setManageNotice] = useState('')
  const [removeTarget, setRemoveTarget] = useState(null)
  const [copiedLink, setCopiedLink] = useState(false)
  const [editingProfile, setEditingProfile] = useState(false)
  const [profileName, setProfileName] = useState('')
  const [profileBio, setProfileBio] = useState('')
  const [profileAvatar, setProfileAvatar] = useState(null)
  const [profileLinks, setProfileLinks] = useState([])
  const [profileBusy, setProfileBusy] = useState(false)
  const [profileError, setProfileError] = useState('')
  const avatarInputRef = useRef(null)

  const copyPortfolioLink = async () => {
    const url = window.location.href
    try {
      await navigator.clipboard.writeText(url)
    } catch {
      const input = document.createElement('input')
      input.value = url
      document.body.appendChild(input)
      input.select()
      try { document.execCommand('copy') } catch { /* noop */ }
      input.remove()
    }
    setCopiedLink(true)
    setTimeout(() => setCopiedLink(false), 2200)
  }

  const refetch = useCallback(async () => {
    try {
      const data = await api.getPortfolio(userId)
      setState({ loading: false, error: '', data })
    } catch (err) {
      setState({ loading: false, error: err.message || 'Портфолио не найдено', data: null })
    }
  }, [userId])

  useEffect(() => {
    let alive = true
    setState({ loading: true, error: '', data: null })
    setManageError('')
    setManageNotice('')
    api
      .getPortfolio(userId)
      .then((data) => alive && setState({ loading: false, error: '', data }))
      .catch((err) => alive && setState({ loading: false, error: err.message || 'Портфолио не найдено', data: null }))
    return () => {
      alive = false
    }
  }, [userId])

  const startEditingProfile = () => {
    const designerData = state.data?.designer || {}
    setProfileName(user?.name || designerData.name || '')
    setProfileAvatar(user?.avatar || designerData.avatar || null)
    setProfileBio(user?.portfolio ?? designerData.portfolio ?? '')
    const sourceLinks = Array.isArray(user?.portfolioLinks) && user.portfolioLinks.length
      ? user.portfolioLinks
      : portfolioLinksOf(designerData)
    setProfileLinks(sourceLinks.map((item) => newPortfolioLinkRow(item?.label || '', item?.url || '')))
    setProfileError('')
    setManageError('')
    setManageNotice('')
    setEditingProfile(true)
  }

  const cancelEditingProfile = () => {
    setEditingProfile(false)
    setProfileError('')
  }

  const pickProfileAvatar = async (event) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    try {
      const dataUrl = await resizeAvatar(file)
      setProfileAvatar(dataUrl)
      setProfileError('')
    } catch (err) {
      setProfileError(err.message || 'Не удалось загрузить фото')
    }
  }

  const patchProfileLink = (key, patch) => {
    setProfileLinks((current) => current.map((row) => (row.key === key ? { ...row, ...patch } : row)))
  }

  const addProfileLink = () => {
    setProfileLinks((current) => (current.length >= 8 ? current : [...current, newPortfolioLinkRow()]))
  }

  const removeProfileLink = (key) => {
    setProfileLinks((current) => current.filter((row) => row.key !== key))
  }

  const saveProfile = async (event) => {
    event.preventDefault()
    const cleanName = profileName.trim()
    if (cleanName.length < 2) {
      setProfileError('Имя должно быть не короче 2 символов')
      return
    }
    const cleanLinks = []
    for (const row of profileLinks) {
      const label = String(row.label || '').trim().slice(0, 40)
      const rawUrl = String(row.url || '').trim()
      if (!rawUrl) {
        if (label) {
          setProfileError(`Укажите ссылку для «${label}» или удалите строку`)
          return
        }
        continue
      }
      let url
      try {
        url = normalizePortfolioLinkUrl(rawUrl)
      } catch {
        setProfileError(`Ссылка «${rawUrl}» должна начинаться с http:// или https://`)
        return
      }
      if (url.length > 500) {
        setProfileError('Ссылка слишком длинная (максимум 500 символов)')
        return
      }
      cleanLinks.push({ label, url })
    }
    if (cleanLinks.length > 8) {
      setProfileError('Можно добавить не больше 8 ссылок')
      return
    }
    setProfileBusy(true)
    setProfileError('')
    setManageError('')
    setManageNotice('')
    try {
      await updateProfile({
        name: cleanName,
        avatar: profileAvatar || null,
        portfolio: profileBio.trim().slice(0, 2000),
        portfolioLinks: cleanLinks,
        portfolioLink: cleanLinks[0]?.url || '',
      })
      setEditingProfile(false)
      await refetch()
      setManageNotice('Профиль портфолио обновлён')
    } catch (err) {
      setProfileError(err.message || 'Не удалось сохранить профиль портфолио')
    } finally {
      setProfileBusy(false)
    }
  }

  const removeFromPortfolio = async (model) => {
    setManageBusy(model.id)
    setManageError('')
    setManageNotice('')
    try {
      await api.updateModel(model.id, { portfolioVisible: false })
      setManageNotice(`Модель «${model.name}» скрыта из портфолио`)
      await refetch()
    } catch (err) {
      setManageError(err.message || 'Не удалось убрать модель из портфолио')
    } finally {
      setManageBusy('')
    }
  }

  const designer = state.data?.designer
  const models = state.data?.models || []
  const links = portfolioLinksOf(designer)
  const initial = designer?.name?.trim()?.[0] || ''

  return (
    <div className="brand-bg min-h-screen bg-bg text-text relative overflow-hidden">
      <div className="pointer-events-none absolute inset-0 opacity-60 [background:radial-gradient(ellipse_at_20%_0%,rgba(192,197,206,0.14),transparent_55%),radial-gradient(ellipse_at_90%_80%,rgba(212,175,55,0.10),transparent_50%)]" />
      <div className="pointer-events-none absolute inset-0 opacity-[0.06] [background-image:linear-gradient(rgba(255,255,255,0.6)_1px,transparent_1px),linear-gradient(90deg,rgba(255,255,255,0.6)_1px,transparent_1px)] [background-size:56px_56px]" />

      <div className="relative max-w-5xl mx-auto px-5 md:px-8 py-6 md:py-10">
        <header className="safe-top flex items-center justify-between gap-3">
          <Link
            to="/"
            aria-label="JewelCast — на главную"
            className="min-h-11 inline-flex items-center gap-2 rounded-lg text-silver hover:text-white transition-colors"
          >
            <Logo compact />
            <span className="brand-metal-text text-sm font-bold tracking-[0.14em]">JEWELCAST</span>
          </Link>
          <div className="flex items-center gap-2 shrink-0">
            {isOwner && (
              <Link
                to="/library"
                className="min-h-11 inline-flex items-center rounded-lg px-2 text-[11px] font-medium text-muted hover:text-silver transition-colors"
              >
                ← В кабинет
              </Link>
            )}
            <span className="text-right text-[10px] uppercase leading-tight tracking-[0.16em] text-muted">
              портфолио<br />дизайнера
            </span>
          </div>
        </header>

        {state.loading && (
          <div className="min-h-[50vh] flex flex-col items-center justify-center gap-3 text-muted">
            <Spinner className="w-6 h-6" />
            <span className="text-xs">Загружаем портфолио…</span>
          </div>
        )}

        {!state.loading && state.error && (
          <div className="min-h-[50vh] flex flex-col items-center justify-center text-center gap-3">
            <div className="text-lg font-semibold text-white">Портфолио не найдено</div>
            <div className="text-sm text-muted max-w-md">{state.error}</div>
            <Link to="/" className="mt-2 h-11 px-4 rounded-lg border border-border text-silver text-sm inline-flex items-center hover:border-silver/50 transition-colors">
              На главную
            </Link>
          </div>
        )}

        {!state.loading && designer && (
          <>
            {isOwner && (
              <section className="brand-glass relative mt-6 rounded-2xl border border-silver/20 p-4 md:p-5">
                <div className="flex flex-col gap-4">
                  <div className="flex flex-col lg:flex-row lg:items-start lg:justify-between gap-4">
                    <div className="flex items-start gap-3 min-w-0">
                      <span className="w-10 h-10 rounded-xl border border-silver/30 bg-silver/10 text-silver flex items-center justify-center shrink-0">
                        <ShieldIcon className="w-5 h-5" />
                      </span>
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-white">Это ваше публичное портфолио</div>
                        <p className="text-[11px] md:text-xs text-muted leading-relaxed mt-1 max-w-2xl">
                          Оформите шапку как профиль в Instagram: фото, имя, описание и ссылки с иконками площадок.
                          Гости видят работы только в 3D — скачивание STL и техкарты отключено.
                        </p>
                      </div>
                    </div>
                    <div className="flex flex-col xs:flex-row flex-wrap gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={copyPortfolioLink}
                        className="h-11 px-4 rounded-xl border border-border text-xs font-semibold text-silver hover:border-silver/50 transition inline-flex items-center justify-center gap-2"
                      >
                        {copiedLink ? <CheckIcon className="w-4 h-4 text-emerald-300" /> : <CopyIcon className="w-4 h-4" />}
                        {copiedLink ? 'Ссылка скопирована' : 'Скопировать ссылку'}
                      </button>
                      <button
                        type="button"
                        onClick={startEditingProfile}
                        disabled={editingProfile}
                        className="h-11 px-4 rounded-xl border border-border text-xs font-semibold text-silver hover:border-silver/50 transition inline-flex items-center justify-center gap-2 disabled:opacity-50"
                      >
                        <UserIcon className="w-4 h-4" />
                        {editingProfile ? 'Редактирование профиля' : 'Заполнить портфолио'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setUploadOpen(true)}
                        className="h-11 px-4 rounded-xl bg-silver text-bg text-xs font-semibold hover:opacity-90 transition inline-flex items-center justify-center gap-2"
                      >
                        <UploadIcon className="w-4 h-4" />
                        Загрузить модель
                      </button>
                    </div>
                  </div>
                  {!designer?.portfolio && !editingProfile && (
                    <div className="text-[11px] text-muted bg-bg/40 border border-border/70 rounded-xl px-3.5 py-2.5 leading-relaxed">
                      Профиль пока не заполнен — нажмите «Заполнить портфолио», чтобы добавить фото, имя, описание и ссылки с иконками площадок.
                    </div>
                  )}
                </div>
              </section>
            )}

            {(manageNotice || manageError) && (
              <div
                className={`mt-4 text-xs rounded-xl px-3.5 py-2.5 border leading-relaxed ${
                  manageError
                    ? 'text-danger bg-danger/10 border-danger/30'
                    : 'text-emerald-300 bg-emerald-400/10 border-emerald-400/25'
                }`}
              >
                {manageError || manageNotice}
              </div>
            )}

            {isOwner && editingProfile ? (
              <section className="brand-glass mt-8 md:mt-10 rounded-2xl border border-silver/25 p-4 md:p-6">
                <form onSubmit={saveProfile} className="space-y-5">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <h2 className="text-base md:text-lg font-bold text-white">Профиль портфолио</h2>
                      <p className="text-[11px] md:text-xs text-muted mt-1 leading-relaxed">
                        Заполните как профиль в Instagram — это увидят гости на публичной странице.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={cancelEditingProfile}
                      disabled={profileBusy}
                      aria-label="Закрыть редактирование"
                      className="w-11 h-11 -mt-2 -mr-2 rounded-xl text-muted hover:text-white hover:bg-panelLight flex items-center justify-center transition-colors shrink-0 disabled:opacity-40"
                    >
                      <CloseIcon className="w-4 h-4" />
                    </button>
                  </div>

                  <div className="flex flex-col sm:flex-row gap-4 sm:items-center">
                    <div className="flex items-center gap-3 shrink-0">
                      <div className="w-20 h-20 rounded-full overflow-hidden bg-panelLight border border-border flex items-center justify-center text-silver text-2xl font-bold shrink-0">
                        {profileAvatar ? (
                          <img src={profileAvatar} alt="Фото профиля" className="w-full h-full object-cover" />
                        ) : profileName.trim() ? (
                          <span className="uppercase">{profileName.trim()[0]}</span>
                        ) : (
                          <UserIcon className="w-8 h-8 text-muted" />
                        )}
                      </div>
                      <div className="flex flex-col gap-2">
                        <button
                          type="button"
                          onClick={() => avatarInputRef.current?.click()}
                          className="h-11 px-3 rounded-lg border border-border text-xs font-medium text-silver hover:border-silver/50 transition"
                        >
                          Загрузить фото
                        </button>
                        {profileAvatar && (
                          <button
                            type="button"
                            onClick={() => setProfileAvatar(null)}
                            className="h-11 px-3 rounded-lg border border-border text-xs text-muted hover:text-danger hover:border-danger/40 transition inline-flex items-center justify-center gap-1.5"
                          >
                            <TrashIcon className="w-3.5 h-3.5" />
                            Удалить фото
                          </button>
                        )}
                        <input ref={avatarInputRef} type="file" accept="image/*" className="hidden" onChange={pickProfileAvatar} />
                      </div>
                    </div>
                    <label className="block flex-1 min-w-0">
                      <span className="block text-[11px] uppercase tracking-wider text-muted mb-1.5">Имя / ник</span>
                      <input
                        value={profileName}
                        onChange={(event) => { setProfileName(event.target.value); setProfileError('') }}
                        maxLength={60}
                        disabled={profileBusy}
                        placeholder="Например, Анна Ювелир"
                        className="w-full h-11 bg-bg border border-border rounded-lg px-3.5 text-base desktop:text-sm text-text placeholder:text-muted/60 outline-none focus:border-silver/60 transition disabled:opacity-50"
                      />
                    </label>
                  </div>

                  <label className="block">
                    <span className="block text-[11px] uppercase tracking-wider text-muted mb-1.5">О себе</span>
                    <textarea
                      value={profileBio}
                      onChange={(event) => { setProfileBio(event.target.value); setProfileError('') }}
                      rows={4}
                      maxLength={2000}
                      disabled={profileBusy}
                      placeholder="Расскажите о себе: стиль, материалы, опыт, с какими задачами обращаться…"
                      className="w-full bg-bg border border-border rounded-lg px-3.5 py-2.5 text-base desktop:text-sm text-text placeholder:text-muted/60 outline-none focus:border-silver/60 transition resize-y disabled:opacity-50"
                    />
                    <span className="block text-[10px] text-muted text-right mt-1">{profileBio.length}/2000</span>
                  </label>

                  <div>
                    <div className="flex flex-wrap items-end justify-between gap-3">
                      <div>
                        <div className="text-[11px] uppercase tracking-wider text-muted">Ссылки</div>
                        <div className="text-[10px] text-muted mt-0.5">До 8 ссылок — иконка площадки подставится автоматически</div>
                      </div>
                      <button
                        type="button"
                        onClick={addProfileLink}
                        disabled={profileBusy || profileLinks.length >= 8}
                        className="h-11 desktop:h-9 px-3 rounded-lg border border-border text-xs desktop:text-[11px] text-silver hover:border-silver/50 transition inline-flex items-center gap-1.5 disabled:opacity-40"
                      >
                        <PlusIcon className="w-3.5 h-3.5" />
                        Добавить ссылку
                      </button>
                    </div>
                    <div className="mt-3 space-y-2">
                      {profileLinks.length === 0 && (
                        <div className="text-[11px] text-muted border border-dashed border-border rounded-xl px-3.5 py-3">
                          Ссылок пока нет. Добавьте Instagram, Telegram, Behance, Kwork или свой сайт — в шапке портфолио они появятся с понятными иконками.
                        </div>
                      )}
                      {profileLinks.map((row) => {
                        const meta = portfolioLinkMeta(row.url, row.label)
                        return (
                          <div key={row.key} className="grid grid-cols-[44px_minmax(0,1fr)_44px] sm:grid-cols-[44px_minmax(0,150px)_minmax(0,1fr)_44px] gap-2 items-center">
                            <span className="w-11 h-11 rounded-lg border border-border bg-bg text-silver flex items-center justify-center" title={meta.name}>
                              <PortfolioLinkIcon url={row.url} label={row.label} className="w-4 h-4" />
                            </span>
                            <input
                              value={row.label}
                              onChange={(event) => patchProfileLink(row.key, { label: event.target.value })}
                              list="portfolio-link-presets"
                              maxLength={40}
                              disabled={profileBusy}
                              placeholder="Площадка"
                              aria-label="Название площадки"
                              className="h-11 bg-bg border border-border rounded-lg px-3 text-base desktop:text-xs text-text placeholder:text-muted/50 outline-none focus:border-silver/60 transition disabled:opacity-50"
                            />
                            <input
                              value={row.url}
                              onChange={(event) => patchProfileLink(row.key, { url: event.target.value })}
                              inputMode="url"
                              maxLength={500}
                              disabled={profileBusy}
                              placeholder="https://instagram.com/…"
                              aria-label="Ссылка"
                              className="col-span-2 sm:col-span-1 h-11 bg-bg border border-border rounded-lg px-3 text-base desktop:text-xs text-text placeholder:text-muted/50 outline-none focus:border-silver/60 transition disabled:opacity-50"
                            />
                            <button
                              type="button"
                              onClick={() => removeProfileLink(row.key)}
                              disabled={profileBusy}
                              title="Удалить ссылку"
                              aria-label="Удалить ссылку"
                              className="w-11 h-11 rounded-lg border border-border text-muted hover:text-danger hover:border-danger/40 transition flex items-center justify-center disabled:opacity-40"
                            >
                              <TrashIcon className="w-4 h-4" />
                            </button>
                          </div>
                        )
                      })}
                      <datalist id="portfolio-link-presets">
                        {PORTFOLIO_LINK_PRESETS.map((label) => <option key={label} value={label} />)}
                      </datalist>
                    </div>
                  </div>

                  {profileError && (
                    <div role="alert" className="text-xs text-danger bg-danger/10 border border-danger/30 rounded-lg px-3.5 py-2.5 leading-relaxed">
                      {profileError}
                    </div>
                  )}

                  <div className="flex flex-col xs:flex-row gap-2">
                    <button
                      type="submit"
                      disabled={profileBusy}
                      className="flex-1 h-11 rounded-lg bg-silver text-bg text-sm font-semibold hover:opacity-90 transition disabled:opacity-50 inline-flex items-center justify-center gap-2"
                    >
                      {profileBusy && <Spinner className="w-4 h-4" />}
                      {profileBusy ? 'Сохраняем…' : 'Сохранить профиль'}
                    </button>
                    <button
                      type="button"
                      onClick={cancelEditingProfile}
                      disabled={profileBusy}
                      className="h-11 px-4 rounded-lg border border-border text-silver text-sm hover:border-silver/50 transition disabled:opacity-40"
                    >
                      Отмена
                    </button>
                  </div>
                </form>
              </section>
            ) : (
            <section className="mt-10 md:mt-14 flex flex-col md:flex-row md:items-start gap-6 border-b border-border pb-10">
              <div className="brand-avatar w-24 h-24 md:w-28 md:h-28 rounded-full overflow-hidden bg-panelLight border border-border flex items-center justify-center text-silver text-4xl font-bold uppercase shrink-0">
                {designer.avatar ? (
                  <img src={designer.avatar} alt={designer.name} className="w-full h-full object-cover" />
                ) : initial ? (
                  <span>{initial}</span>
                ) : (
                  <UserIcon className="w-10 h-10 text-muted" />
                )}
              </div>
              <div className="min-w-0 flex-1">
                <div className="brand-metal-text text-3xl md:text-4xl font-bold tracking-tight">{designer.name}</div>
                <div className="text-xs uppercase tracking-[0.18em] text-muted mt-2">Ювелирный 3D-дизайнер</div>
                {designer.portfolio ? (
                  <p className="text-sm md:text-base text-silver/90 mt-4 whitespace-pre-wrap leading-relaxed max-w-3xl">
                    {designer.portfolio}
                  </p>
                ) : isOwner ? (
                  <p className="text-xs md:text-sm text-muted mt-4">Добавьте описание о себе — гости увидят его здесь.</p>
                ) : null}
                {links.length > 0 && (
                  <div className="mt-4 flex flex-wrap gap-2">
                    {links.map((link, index) => {
                      const meta = portfolioLinkMeta(link.url, link.label)
                      const label = link.label && link.label.toLowerCase() !== 'портфолио' ? link.label : meta.name
                      return (
                        <a
                          key={`${link.url}-${index}`}
                          href={link.url}
                          target="_blank"
                          rel="noopener noreferrer nofollow"
                          title={link.url}
                          className="inline-flex items-center gap-2 min-h-11 desktop:min-h-9 px-3 py-1 rounded-xl border border-border bg-panel/60 text-xs text-silver hover:border-silver/50 hover:text-white transition-colors max-w-full"
                        >
                          <PortfolioLinkIcon url={link.url} label={link.label} className="w-4 h-4 text-silver shrink-0" />
                          <span className="flex flex-col min-w-0 text-left leading-tight">
                            <span className="font-medium truncate">{label}</span>
                            {meta.host && <span className="text-[10px] text-muted truncate max-w-[180px]">{meta.host}</span>}
                          </span>
                          <span className="text-[10px] text-muted shrink-0" aria-hidden="true">↗</span>
                        </a>
                      )
                    })}
                  </div>
                )}
                {isOwner && links.length === 0 && !editingProfile && (
                  <button
                    type="button"
                    onClick={startEditingProfile}
                    className="mt-4 inline-flex items-center gap-1.5 text-xs text-silver underline decoration-silver/30 underline-offset-4 hover:text-white transition-colors"
                  >
                    <LinkIcon className="w-3.5 h-3.5" />
                    Добавить ссылки на соцсети и профили
                  </button>
                )}
              </div>
            </section>
            )}

            <section className="mt-8">
              <div className="flex flex-wrap items-end justify-between gap-4">
                <div>
                  <h2 className="text-lg md:text-xl font-bold text-white">Работы</h2>
                  <div className="text-xs text-muted mt-1">
                    {isOwner ? 'Так портфолио видят гости · только 3D-просмотр' : 'Нажмите на работу, чтобы открыть 3D-просмотр'}
                  </div>
                </div>
                <div className="inline-flex items-center gap-1.5 rounded-full border border-border bg-panel/60 px-3 py-1.5 text-xs text-muted">
                  <CubeIcon className="w-3.5 h-3.5" />
                  {worksLabel(models.length)}
                </div>
              </div>

              {models.length > 0 && (
                <div className="mt-4 flex items-start gap-2.5 rounded-xl border border-border bg-panel/50 px-3.5 py-3 text-[11px] md:text-xs text-muted leading-relaxed">
                  <EyeIcon className="w-4 h-4 text-silver shrink-0 mt-0.5" />
                  <span>
                    Модели открываются в интерактивном 3D: их можно вращать, приближать и осматривать со всех сторон.
                    Скачивание STL и техкарты в портфолио отключено.
                  </span>
                </div>
              )}

              {models.length === 0 ? (
                isOwner ? (
                  <div className="mt-6 border border-dashed border-border rounded-2xl py-14 px-6 text-center">
                    <div className="w-14 h-14 rounded-full bg-panel border border-border text-silver flex items-center justify-center mx-auto">
                      <UploadIcon className="w-6 h-6" />
                    </div>
                    <div className="text-sm font-semibold text-white mt-4">В портфолио пока нет работ</div>
                    <div className="text-xs text-muted mt-1.5 max-w-md mx-auto leading-relaxed">
                      Загрузите STL-модель — она сразу появится здесь. Гости увидят её в 3D и не смогут скачать.
                    </div>
                    <button
                      type="button"
                      onClick={() => setUploadOpen(true)}
                      className="mt-5 h-11 px-4 rounded-xl bg-silver text-bg text-xs font-semibold hover:opacity-90 transition inline-flex items-center justify-center gap-2"
                    >
                      <PlusIcon className="w-4 h-4" />
                      Загрузить первую модель в портфолио
                    </button>
                  </div>
                ) : (
                  <div className="mt-6 border border-dashed border-border rounded-2xl py-16 px-6 text-center">
                    <div className="text-sm font-semibold text-white">Работ пока нет</div>
                    <div className="text-xs text-muted mt-1.5">Дизайнер ещё не добавил модели в портфолио — загляните позже.</div>
                  </div>
                )
              ) : (
                <div className="mt-5 grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
                  {models.map((model) => {
                    const viewUrl = model.portfolioToken ? `/v/${model.portfolioToken}` : null
                    return (
                    <article key={model.id} className="brand-card group bg-panel border border-border rounded-2xl overflow-hidden flex flex-col">
                      {viewUrl ? (
                        <Link to={viewUrl} aria-label={`Открыть 3D-модель ${model.name}`} className="relative h-44 bg-gradient-to-br from-panelLight to-bg flex items-center justify-center overflow-hidden">
                          {model.thumbnail ? (
                            <img src={model.thumbnail} alt={model.name} loading="lazy" decoding="async" className="w-full h-full object-contain p-3 transition-transform duration-300 group-hover:scale-[1.03]" />
                          ) : (
                            <CubeIcon className="w-14 h-14 text-border" />
                          )}
                          <span className="absolute top-2.5 left-2.5 inline-flex items-center gap-1.5 rounded-full border border-border bg-bg/80 px-2.5 py-1 text-[10px] text-silver">
                            <EyeIcon className="w-3 h-3" />
                            3D · только просмотр
                          </span>
                          <span className="absolute inset-x-0 bottom-0 h-12 bg-gradient-to-t from-bg/85 to-transparent opacity-0 group-hover:opacity-100 transition-opacity" />
                          <span className="absolute bottom-2.5 right-2.5 h-8 px-2.5 rounded-lg bg-silver text-bg text-[10px] font-semibold items-center gap-1.5 hidden group-hover:inline-flex">
                            <EyeIcon className="w-3 h-3" /> Открыть 3D
                          </span>
                        </Link>
                      ) : (
                        <div className="relative h-44 bg-gradient-to-br from-panelLight to-bg flex items-center justify-center overflow-hidden">
                          {model.thumbnail ? (
                            <img src={model.thumbnail} alt={model.name} loading="lazy" decoding="async" className="w-full h-full object-contain p-3" />
                          ) : (
                            <CubeIcon className="w-14 h-14 text-border" />
                          )}
                        </div>
                      )}
                      <div className="p-4 flex flex-col flex-1">
                        {viewUrl ? (
                          <Link to={viewUrl} className="text-sm font-semibold text-white truncate hover:text-silver transition-colors" title={model.name}>
                            {model.name}
                          </Link>
                        ) : (
                          <h3 className="text-sm font-semibold text-white truncate" title={model.name}>{model.name}</h3>
                        )}
                        <div className="text-[11px] text-muted mt-1">
                          {formatDate(model.createdAt)} · {formatBytes(model.size)}
                        </div>
                        <div className="mt-3 flex items-center gap-2">
                          {viewUrl ? (
                            <Link
                              to={viewUrl}
                              className="flex-1 h-11 desktop:h-10 rounded-lg bg-silver text-bg text-xs font-semibold inline-flex items-center justify-center gap-2 hover:opacity-90 transition-opacity"
                            >
                              <EyeIcon className="w-4 h-4" />
                              Смотреть в 3D
                            </Link>
                          ) : (
                            <span className="flex-1 h-11 desktop:h-10 rounded-lg border border-border text-muted text-xs inline-flex items-center justify-center">
                              Просмотр недоступен
                            </span>
                          )}
                        </div>
                        <div className="mt-2 flex items-center gap-1.5 text-[10px] text-muted">
                          <ShieldIcon className="w-3.5 h-3.5" />
                          Без скачивания STL и техкарты
                        </div>

                        {isOwner && (
                          <div className="mt-3 pt-3 border-t border-border/70 grid grid-cols-2 gap-2">
                            <Link
                              to={`/model/${model.id}`}
                              className="h-11 desktop:h-9 rounded-lg border border-border text-xs desktop:text-[11px] font-medium text-silver hover:border-silver/50 transition inline-flex items-center justify-center text-center px-2"
                            >
                              Открыть в кабинете
                            </Link>
                            <button
                              type="button"
                              onClick={() => setRemoveTarget(model)}
                              disabled={manageBusy === model.id}
                              className="h-11 desktop:h-9 rounded-lg border border-danger/30 text-xs desktop:text-[11px] font-medium text-danger hover:bg-danger/10 transition inline-flex items-center justify-center gap-1.5 px-2 disabled:opacity-40"
                            >
                              {manageBusy === model.id ? <Spinner className="w-3.5 h-3.5" /> : <TrashIcon className="w-3.5 h-3.5" />}
                              Скрыть из портфолио
                            </button>
                          </div>
                        )}
                      </div>
                    </article>
                    )
                  })}
                </div>
              )}
            </section>
          </>
        )}
      </div>
      <div className="safe-bottom-spacer" aria-hidden="true" />

      {isOwner && (
        <UploadModal
          open={uploadOpen}
          portfolioDefault
          onClose={() => setUploadOpen(false)}
          onUploaded={() => {
            setManageError('')
            setManageNotice('Модель добавлена в портфолио')
            refetch()
          }}
        />
      )}
      <ConfirmDialog
        open={Boolean(removeTarget)}
        title="Убрать модель из портфолио?"
        message={removeTarget ? `Модель «${removeTarget.name}» исчезнет из публичного портфолио, а ссылка на её просмотр перестанет работать. Вернуть модель можно в кабинете.` : ''}
        confirmLabel="Убрать из портфолио"
        tone="danger"
        onConfirm={() => {
          const target = removeTarget
          setRemoveTarget(null)
          if (target) removeFromPortfolio(target)
        }}
        onClose={() => setRemoveTarget(null)}
      />
    </div>
  )
}
