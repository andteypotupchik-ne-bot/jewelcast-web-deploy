import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { api, formatBytes, formatDate } from '../api'
import Logo from '../components/ui/Logo'
import { Spinner } from '../components/ui/Bits'
import { CubeIcon, LinkIcon, UserIcon } from '../components/ui/icons'

export default function Portfolio() {
  const { userId } = useParams()
  const [state, setState] = useState({ loading: true, error: '', data: null })

  useEffect(() => {
    let alive = true
    setState({ loading: true, error: '', data: null })
    api
      .getPortfolio(userId)
      .then((data) => alive && setState({ loading: false, error: '', data }))
      .catch((err) => alive && setState({ loading: false, error: err.message || 'Портфолио не найдено', data: null }))
    return () => {
      alive = false
    }
  }, [userId])

  const designer = state.data?.designer
  const models = state.data?.models || []
  const initial = designer?.name?.trim()?.[0] || ''

  return (
    <div className="brand-bg min-h-screen bg-bg text-text relative overflow-hidden">
      <div className="pointer-events-none absolute inset-0 opacity-60 [background:radial-gradient(ellipse_at_20%_0%,rgba(192,197,206,0.14),transparent_55%),radial-gradient(ellipse_at_90%_80%,rgba(212,175,55,0.10),transparent_50%)]" />
      <div className="pointer-events-none absolute inset-0 opacity-[0.06] [background-image:linear-gradient(rgba(255,255,255,0.6)_1px,transparent_1px),linear-gradient(90deg,rgba(255,255,255,0.6)_1px,transparent_1px)] [background-size:56px_56px]" />

      <div className="relative max-w-5xl mx-auto px-5 md:px-8 py-6 md:py-10">
        <header className="flex items-center justify-between gap-4">
          <Link to="/" className="min-h-11 desktop:min-h-0 inline-flex items-center text-[11px] uppercase tracking-[0.2em] text-muted hover:text-silver transition-colors">
            JewelCast · портфолио дизайнера
          </Link>
          <Logo />
        </header>

        {state.loading && (
          <div className="min-h-[50vh] flex items-center justify-center text-muted">
            <Spinner className="w-6 h-6" />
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
                {designer.portfolioLink && (
                  <a
                    href={designer.portfolioLink}
                    target="_blank"
                    rel="noreferrer"
                    className="mt-4 inline-flex items-center gap-2 h-11 desktop:h-9 px-3 rounded-lg border border-border text-xs text-silver hover:border-silver/50 transition-colors"
                  >
                    <LinkIcon className="w-4 h-4" />
                    Внешнее портфолио
                  </a>
                )}
              </div>
            </section>

            <section className="mt-8">
              <div className="flex items-end justify-between gap-4">
                <div>
                  <h2 className="text-lg md:text-xl font-bold text-white">Работы</h2>
                  <div className="text-xs text-muted mt-1">Модели, которые дизайнер открыл для публичного просмотра</div>
                </div>
                <div className="text-xs text-muted">{models.length} работ</div>
              </div>

              {models.length === 0 ? (
                <div className="mt-6 border border-dashed border-border rounded-2xl py-16 px-6 text-center text-sm text-muted">
                  Дизайнер ещё не добавил работы в портфолио.
                </div>
              ) : (
                <div className="mt-5 grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
                  {models.map((model) => (
                    <article key={model.id} className="brand-card bg-panel border border-border rounded-2xl overflow-hidden flex flex-col">
                      <div className="h-44 bg-gradient-to-br from-panelLight to-bg flex items-center justify-center overflow-hidden">
                        {model.thumbnail ? (
                          <img src={model.thumbnail} alt={model.name} className="w-full h-full object-contain p-3" />
                        ) : (
                          <CubeIcon className="w-14 h-14 text-border" />
                        )}
                      </div>
                      <div className="p-4 flex flex-col flex-1">
                        <h3 className="text-sm font-semibold text-white truncate" title={model.name}>{model.name}</h3>
                        <div className="text-[11px] text-muted mt-1">
                          {formatDate(model.createdAt)} · {formatBytes(model.size)}
                        </div>
                        <div className="mt-3 flex items-center gap-2">
                          {model.shareToken ? (
                            <Link
                              to={`/v/${model.shareToken}`}
                              className="flex-1 h-11 desktop:h-9 rounded-lg bg-silver text-bg text-xs font-semibold inline-flex items-center justify-center hover:opacity-90 transition-opacity"
                            >
                              {model.shareHasPassword ? 'Открыть по паролю' : 'Смотреть модель'}
                            </Link>
                          ) : (
                            <span className="flex-1 h-11 desktop:h-9 rounded-lg border border-border text-muted text-xs inline-flex items-center justify-center">
                              Ссылка не активна
                            </span>
                          )}
                        </div>
                      </div>
                    </article>
                  ))}
                </div>
              )}
            </section>
          </>
        )}
      </div>
    </div>
  )
}
