// Пререндер SEO-контента лендинга в dist/index.html после vite build.
// Без Next/Nuxt и без выполнения JavaScript: статическая разметка попадает
// прямо в <div id="root">, а React при загрузке страницы заменяет её живым
// приложением (createRoot().render). Инлайн-стилей и скриптов здесь нет,
// поэтому CSP (style-src 'self') не требует дополнительных хешей.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  LANDING_ABOUT,
  LANDING_HERO,
  SANDBOX_COPY,
  SEO_FAQ,
  SEO_FEATURES,
  SEO_STEPS,
  WELCOME_BULLETS,
  WELCOME_FEATURES_TITLE,
} from '../src/landingContent.js'
import {
  SANDBOX_FRAME_HEIGHT,
  SANDBOX_FRAME_WIDTH,
  SANDBOX_POSTER_URL,
} from '../src/sandboxModel.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const DIST_INDEX = path.join(ROOT, 'dist', 'index.html')
export const PRERENDER_ATTR = 'data-jc-prerender="landing"'

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function renderStaticLandingHtml() {
  const bullets = WELCOME_BULLETS.map((item, index) => `
            <li class="flex items-start gap-2.5 rounded-xl border border-border bg-panel/70 px-3.5 py-3">
              <span class="w-6 h-6 mt-px rounded-md bg-panelLight border border-border text-silver text-[11px] font-bold flex items-center justify-center shrink-0">${index + 1}</span>
              <span class="text-xs sm:text-sm text-text/90 leading-snug">${escapeHtml(item)}</span>
            </li>`).join('')

  const features = SEO_FEATURES.map((feature) => `
            <article class="brand-card rounded-2xl border border-border bg-panel/60 p-4">
              <h3 class="text-sm font-semibold text-white">${escapeHtml(feature.title)}</h3>
              <p class="mt-1.5 text-xs leading-relaxed text-muted">${escapeHtml(feature.text)}</p>
            </article>`).join('')

  const steps = SEO_STEPS.map((step, index) => `
              <li class="rounded-2xl border border-border bg-bg/40 p-4">
                <span class="brand-chip inline-flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-panelLight text-xs font-bold text-silver">${index + 1}</span>
                <h3 class="mt-2.5 text-sm font-semibold text-white">${escapeHtml(step.title)}</h3>
                <p class="mt-1.5 text-xs leading-relaxed text-muted">${escapeHtml(step.text)}</p>
              </li>`).join('')

  const faq = SEO_FAQ.map((item) => `
              <details class="group rounded-2xl border border-border bg-panel/50 px-4 py-3">
                <summary class="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 text-sm font-semibold text-silver [&amp;::-webkit-details-marker]:hidden">
                  <span>${escapeHtml(item.question)}</span>
                  <span aria-hidden="true" class="text-lg leading-none text-muted transition-transform group-open:rotate-45">+</span>
                </summary>
                <p class="mt-1 pb-1 text-xs leading-relaxed text-muted">${escapeHtml(item.answer)}</p>
              </details>`).join('')

  const sandboxFeatures = SANDBOX_COPY.features.map((feature) => `
          <li class="rounded-full border border-border bg-bg/40 px-2.5 py-1 text-[11px] text-silver/80">${escapeHtml(feature)}</li>`).join('')

  return `
      <div class="brand-bg min-h-screen bg-bg text-text relative overflow-hidden" ${PRERENDER_ATTR}>
        <div class="pointer-events-none absolute inset-0 opacity-60 [background:radial-gradient(ellipse_at_20%_0%,rgba(192,197,206,0.14),transparent_55%),radial-gradient(ellipse_at_90%_80%,rgba(212,175,55,0.10),transparent_50%)]"></div>
        <div class="pointer-events-none absolute inset-0 opacity-[0.06] [background-image:linear-gradient(rgba(255,255,255,0.6)_1px,transparent_1px),linear-gradient(90deg,rgba(255,255,255,0.6)_1px,transparent_1px)] [background-size:56px_56px]"></div>
        <img src="/jewelcast-logo.png" alt="" aria-hidden="true" class="pointer-events-none select-none absolute -right-40 bottom-[-10vh] w-[900px] max-w-none opacity-[0.055]" loading="lazy" decoding="async" width="1983" height="793" />
        <div class="relative max-w-6xl mx-auto px-5 md:px-8 py-5 md:py-10 flex flex-col min-h-screen">
          <header class="safe-top flex items-center justify-between gap-4">
            <div class="brand-kicker">Сервис для 3D дизайнеров</div>
            <div class="flex items-center select-none shrink-0">
              <picture class="h-14 w-14 md:h-16 md:w-16 block shrink-0">
                <source srcset="/logo-mark.webp" type="image/webp" />
                <img src="/logo-mark.png" alt="JewelCast" width="64" height="64" decoding="async" draggable="false" class="h-14 w-14 md:h-16 md:w-16 block object-contain" />
              </picture>
            </div>
          </header>
          <main id="main-content" class="flex-1 flex flex-col py-6 lg:py-10">
            <section class="relative overflow-hidden brand-card rounded-2xl border border-border bg-panel/60 p-5 sm:p-8 lg:p-10" aria-labelledby="landing-title">
              <div class="pointer-events-none absolute -right-24 -top-24 h-64 w-64 rounded-full bg-silver/[0.05] blur-3xl" aria-hidden="true"></div>
              <div class="relative grid gap-6 lg:grid-cols-[minmax(0,1.05fr)_minmax(0,0.95fr)] lg:gap-8 lg:items-center">
                <div class="min-w-0">
                  <div class="text-[11px] uppercase tracking-[0.16em] text-muted mb-2.5">${escapeHtml(LANDING_HERO.kicker)}</div>
                  <h1 id="landing-title" class="brand-metal-text text-4xl md:text-5xl lg:text-[56px] leading-[1.02] font-extrabold tracking-tight drop-shadow-[0_2px_22px_rgba(192,197,206,0.12)]">${escapeHtml(LANDING_HERO.title)}<span class="sr-only">${escapeHtml(LANDING_HERO.titleSuffix)}</span></h1>
                  <p class="text-silver/90 text-lg md:text-xl mt-3 md:mt-4 max-w-xl leading-snug">${escapeHtml(LANDING_HERO.tagline)}</p>
                  <p class="mt-3 max-w-2xl text-sm md:text-base leading-relaxed text-silver/80">${escapeHtml(LANDING_HERO.description)}</p>
                  <div class="mt-5 flex flex-col min-[380px]:flex-row gap-3">
                    <button type="button" class="w-full min-[380px]:flex-1 min-h-12 rounded-lg bg-silver text-bg font-semibold text-sm hover:opacity-90 transition inline-flex items-center justify-center px-4">${escapeHtml(LANDING_HERO.loginCta)}</button>
                    <button type="button" class="w-full min-[380px]:flex-1 min-h-12 rounded-lg border border-border bg-panel/60 text-silver font-semibold text-sm hover:border-silver/50 hover:text-white transition inline-flex items-center justify-center px-4">${escapeHtml(LANDING_HERO.registerCta)}</button>
                  </div>
                  <div class="mt-2.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted">
                    <span>${escapeHtml(LANDING_HERO.demoHint)}</span>
                    <button type="button" class="min-h-11 desktop:min-h-6 px-2 -mx-2 rounded-lg inline-flex items-center text-silver/85 hover:text-silver underline underline-offset-2 transition-colors">${escapeHtml(LANDING_HERO.demoCta)}</button>
                  </div>
                </div>
                <div class="min-w-0">
                  <section aria-labelledby="sandbox-preview-heading" class="brand-glass rounded-2xl border border-border bg-panel/80 p-3 sm:p-4">
                    <div class="flex items-center justify-between gap-2">
                      <div class="min-w-0">
                        <div class="text-[10px] sm:text-[11px] uppercase tracking-[0.14em] sm:tracking-[0.16em] leading-tight text-muted">${escapeHtml(SANDBOX_COPY.kicker)}</div>
                        <h2 id="sandbox-preview-heading" class="mt-0.5 truncate text-sm font-semibold leading-tight text-white">${escapeHtml(SANDBOX_COPY.shortTitle)}</h2>
                      </div>
                      <span class="brand-chip shrink-0 rounded-xl border px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-silver">3D / 2D</span>
                    </div>
                    <div class="relative mt-2.5 aspect-[4/3] overflow-hidden rounded-xl border border-border bg-[#0d0d11]">
                      <img src="${escapeHtml(SANDBOX_POSTER_URL)}" alt="${escapeHtml(SANDBOX_COPY.posterAlt)}" width="${SANDBOX_FRAME_WIDTH}" height="${SANDBOX_FRAME_HEIGHT}" class="block h-full w-full object-cover" decoding="async" fetchpriority="high" draggable="false" />
                    </div>
                    <p class="mt-2.5 text-xs leading-relaxed text-silver/85">${escapeHtml(SANDBOX_COPY.text)}</p>
                    <ul class="mt-2 flex flex-wrap gap-1.5">${sandboxFeatures}
                    </ul>
                    <div class="mt-2.5 flex flex-wrap items-center gap-x-3">
                      <a href="/v/demo-link" class="min-h-11 desktop:min-h-6 inline-flex items-center text-xs text-silver underline underline-offset-2 hover:text-white">${escapeHtml(SANDBOX_COPY.demo3dLabel)} →</a>
                      <a href="/v/demo-strict" class="min-h-11 desktop:min-h-6 inline-flex items-center text-xs text-silver underline underline-offset-2 hover:text-white">${escapeHtml(SANDBOX_COPY.demoStrictLabel)} →</a>
                    </div>
                  </section>
                </div>
              </div>
            </section>

            <section id="welcome-features" aria-labelledby="welcome-features-heading" class="mt-6 md:mt-8">
              <div class="mb-3">
                <div class="text-[11px] uppercase tracking-[0.16em] text-muted mb-1">Коротко о сервисе</div>
                <h2 id="welcome-features-heading" class="text-lg md:text-xl font-bold text-white">${escapeHtml(WELCOME_FEATURES_TITLE)}</h2>
              </div>
              <ul class="grid grid-cols-1 min-[380px]:grid-cols-2 lg:grid-cols-3 gap-2.5">${bullets}
              </ul>
            </section>

            <section aria-labelledby="about-jewelcast-heading" class="mt-10 border-t border-border/60 pt-8 md:mt-12 md:pt-10 space-y-8">
              <div class="max-w-3xl">
                <div class="text-[11px] uppercase tracking-[0.16em] text-muted mb-2">${escapeHtml(LANDING_ABOUT.kicker)}</div>
                <h2 id="about-jewelcast-heading" class="text-xl md:text-2xl font-bold text-white leading-tight">${escapeHtml(LANDING_ABOUT.title)}</h2>
                <p class="mt-3 text-sm leading-relaxed text-silver/85">${escapeHtml(LANDING_ABOUT.text)}</p>
              </div>
              <div class="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">${features}
              </div>
              <div>
                <h2 class="text-lg md:text-xl font-bold text-white">Как это работает</h2>
                <ol class="mt-3 grid gap-3 md:grid-cols-3">${steps}
                </ol>
              </div>
              <div>
                <h2 class="text-lg md:text-xl font-bold text-white">Частые вопросы о JewelCast</h2>
                <div class="mt-3 space-y-2">${faq}
                </div>
              </div>
            </section>
          </main>
          <footer class="safe-bottom-pad flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-[11px] text-muted border-t border-border/60 pt-4 mt-8">
            <span>JewelCast, 2026</span>
            <div class="flex flex-wrap items-center gap-x-2">
              <a href="#/privacy" class="min-h-11 desktop:min-h-6 px-2 -mx-2 rounded-lg inline-flex items-center hover:text-silver transition-colors">Конфиденциальность</a>
              <a href="#/terms" class="min-h-11 desktop:min-h-6 px-2 -mx-2 rounded-lg inline-flex items-center hover:text-silver transition-colors">Условия</a>
              <a href="https://github.com/fhrest/jewelcast-web" class="min-h-11 desktop:min-h-6 px-2 -mx-2 rounded-lg inline-flex items-center hover:text-silver transition-colors" target="_blank" rel="noreferrer">GitHub</a>
            </div>
          </footer>
        </div>
      </div>
    `
}

export function injectLandingPrerender(html, markup = renderStaticLandingHtml()) {
  const rootPattern = /<div id="root">\s*<\/div>/
  if (!rootPattern.test(html)) {
    throw new Error('В dist/index.html не найден пустой контейнер <div id="root"></div>')
  }
  return html.replace(rootPattern, `<div id="root">${markup}</div>`)
}

export function renderStaticLanding() {
  return renderStaticLandingHtml()
}

function main() {
  if (!fs.existsSync(DIST_INDEX)) {
    console.error(`Не найден ${DIST_INDEX}. Сначала выполните vite build.`)
    process.exit(1)
  }
  const source = fs.readFileSync(DIST_INDEX, 'utf8')
  const output = injectLandingPrerender(source)
  fs.writeFileSync(DIST_INDEX, output, 'utf8')
  console.log(`SEO-пререндер лендинга внедрён в dist/index.html (${output.length} байт)`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main()
}
