import { useCallback, useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { useAuth } from '../AuthContext'
import { api, formatBytes, formatDate } from '../api'
import Logo from '../components/ui/Logo'
import { Spinner } from '../components/ui/Bits'
import UploadModal from '../components/UploadModal'
import ProfileModal from '../components/ProfileModal'
import ConfirmDialog from '../components/ui/ConfirmDialog'
import {
  CubeIcon, LinkIcon, UserIcon, UploadIcon, PlusIcon, TrashIcon, EyeIcon, ShieldIcon, CopyIcon, CheckIcon,
} from '../components/ui/icons'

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
  const { user } = useAuth()
  const isOwner = Boolean(user && user.id === userId)
  const [state, setState] = useState({ loading: true, error: '', data: null })
  const [profileOpen, setProfileOpen] = useState(false)
  const [uploadOpen, setUploadOpen] = useState(false)
  const [manageBusy, setManageBusy] = useState('')
  const [manageError, setManageError] = useState('')
  const [manageNotice, setManageNotice] = useState('')
  const [removeTarget, setRemoveTarget] = useState(null)
  const [copiedLink, setCopiedLink] = useState(false)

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
                          Гости видят работы только в 3D: скачивание STL и техкарты отключено. Новые модели,
                          загруженные здесь, сразу появляются на этой странице.
                        </p>
                      </div>
                    </div>
                    <div className="flex flex-col xs:flex-row gap-2 shrink-0">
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
                        onClick={() => setProfileOpen(true)}
                        className="h-11 px-4 rounded-xl border border-border text-xs font-semibold text-silver hover:border-silver/50 transition inline-flex items-center justify-center gap-2"
                      >
                        <LinkIcon className="w-4 h-4" />
                        Редактировать портфолио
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
                  {!designer?.portfolio && (
                    <div className="text-[11px] text-muted bg-bg/40 border border-border/70 rounded-xl px-3.5 py-2.5 leading-relaxed">
                      В портфолио пока нет описания — нажмите «Редактировать портфолио», чтобы добавить текст о себе и ссылки на соцсети или фриланс-профили.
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

            <section className="mt-10 md:mt-14 flex flex-col md:flex-row md:items-start gap-6 border-b border-border pb-10">
              <div className="brand-avatar w-24 h-24 md:w-28 md:h-28 rounded-2xl overflow-hidden bg-panelLight border border-border flex items-center justify-center text-silver text-4xl font-bold uppercase shrink-0">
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
                {designer.portfolio && (
                  <p className="text-sm md:text-base text-silver/90 mt-4 whitespace-pre-wrap leading-relaxed max-w-3xl">
                    {designer.portfolio}
                  </p>
                )}
                {links.length > 0 && (
                  <div className="mt-4 flex flex-wrap gap-2">
                    {links.map((link, index) => (
                      <a
                        key={`${link.url}-${index}`}
                        href={link.url}
                        target="_blank"
                        rel="noopener noreferrer nofollow"
                        title={link.url}
                        className="inline-flex items-center gap-2 min-h-11 desktop:min-h-9 px-3.5 rounded-xl border border-border bg-panel/60 text-xs text-silver hover:border-silver/50 hover:text-white transition-colors max-w-full"
                      >
                        <LinkIcon className="w-3.5 h-3.5 text-muted shrink-0" />
                        <span className="font-medium truncate">{link.label}</span>
                        <span className="text-[10px] text-muted" aria-hidden="true">↗</span>
                      </a>
                    ))}
                  </div>
                )}
              </div>
            </section>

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
        <>
          <ProfileModal
            open={profileOpen}
            onClose={() => {
              setProfileOpen(false)
              refetch()
            }}
          />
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
        </>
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
