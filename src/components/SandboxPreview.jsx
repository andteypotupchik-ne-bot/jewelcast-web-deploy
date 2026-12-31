import { SANDBOX_COPY } from '../landingContent'
import { SANDBOX_FRAME_HEIGHT, SANDBOX_FRAME_WIDTH, SANDBOX_POSTER_URL } from '../sandboxModel'

// Лёгкая статичная карточка песочницы: показывается, пока подгружается ленивый
// 3D-чанк (Suspense) или если он не загрузился. Повторяет структуру статического
// пререндера лендинга, поэтому подмена при гидратации проходит без скачка вёрстки.
export default function SandboxPreview({ loading = true }) {
  return (
    <section
      aria-labelledby="sandbox-preview-heading"
      className="brand-glass rounded-2xl border border-border bg-panel/80 p-3 sm:p-4"
      aria-busy={loading ? 'true' : undefined}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="text-[10px] sm:text-[11px] uppercase tracking-[0.14em] sm:tracking-[0.16em] leading-tight text-muted">{SANDBOX_COPY.kicker}</div>
          <h2 id="sandbox-preview-heading" className="mt-0.5 truncate text-sm font-semibold leading-tight text-white">
            {SANDBOX_COPY.shortTitle}
          </h2>
        </div>
        <span className="brand-chip shrink-0 rounded-xl border px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-silver">
          3D / 2D
        </span>
      </div>
      <div className="relative mt-2.5 aspect-[4/3] overflow-hidden rounded-xl border border-border bg-[#0d0d11]">
        <img
          src={SANDBOX_POSTER_URL}
          alt={SANDBOX_COPY.posterAlt}
          width={SANDBOX_FRAME_WIDTH}
          height={SANDBOX_FRAME_HEIGHT}
          className="block h-full w-full object-cover"
          decoding="async"
          fetchPriority="high"
          draggable="false"
        />
        {loading && (
          <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 flex items-center gap-2 bg-gradient-to-t from-black/75 to-transparent p-3 text-xs text-silver">
            <span className="inline-block h-3.5 w-3.5 rounded-full border-2 border-silver/30 border-t-silver animate-spin" aria-hidden="true" />
            Загружаем интерактивную песочницу…
          </div>
        )}
      </div>
      <p className="mt-2.5 text-xs leading-relaxed text-silver/85">{SANDBOX_COPY.text}</p>
      <ul className="mt-2 flex flex-wrap gap-1.5">
        {SANDBOX_COPY.features.map((feature) => (
          <li key={feature} className="rounded-full border border-border bg-bg/40 px-2.5 py-1 text-[11px] text-silver/80">
            {feature}
          </li>
        ))}
      </ul>
      <div className="mt-2.5 flex flex-wrap items-center gap-x-3">
        <a
          href="/v/demo-link"
          className="min-h-11 desktop:min-h-6 inline-flex items-center text-xs text-silver underline underline-offset-2 hover:text-white"
        >
          {SANDBOX_COPY.demo3dLabel} →
        </a>
        <a
          href="/v/demo-strict"
          className="min-h-11 desktop:min-h-6 inline-flex items-center text-xs text-silver underline underline-offset-2 hover:text-white"
        >
          {SANDBOX_COPY.demoStrictLabel} →
        </a>
      </div>
    </section>
  )
}
