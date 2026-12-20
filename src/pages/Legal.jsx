import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { api } from '../api'
import Logo from '../components/ui/Logo'

const PRIVACY = [
  {
    title: '1. Общие положения',
    paragraphs: [
      'Настоящая политика описывает, какие данные обрабатывает сервис JewelCast (далее — Сервис), зачем и как долго они хранятся. Используя Сервис, вы соглашаетесь с этой политикой.',
    ],
  },
  {
    title: '2. Какие данные обрабатываются',
    paragraphs: [
      'Данные аккаунта дизайнера: email, имя (ник), пароль в виде необратимого хеша, аватар, текст портфолио и ссылка на внешнее портфолио, дата регистрации.',
      'Данные о работе: загруженные 3D-модели (STL) и файлы деталей, названия и превью моделей, настройки доступа по ссылке (срок действия, хеш пароля ссылки), комментарии и правки, включая рисунки, координаты точек и ответы дизайнера.',
      'Технические данные: IP-адрес (для ограничения частоты запросов и защиты от злоупотреблений), user-agent, referrer, идентификатор гостя в localStorage браузера, события просмотров, скачиваний и замеров.',
      'Cookie: только техническая cookie сессии (HttpOnly, SameSite=Lax); она не используется для рекламы или аналитики третьих сторон.',
      'При подключении Telegram: идентификатор чата и одноразовые коды привязки.',
    ],
  },
  {
    title: '3. Цели и основания обработки',
    paragraphs: [
      'Данные обрабатываются для работы аккаунта и входа, показа 3D-моделей клиентам по ссылке, приёма правок и уведомлений, ведения статистики просмотров и скачиваний, обеспечения безопасности и ограничения злоупотреблений.',
      'Основания обработки: исполнение договора об использовании Сервиса, согласие пользователя (при регистрации и отправке форм), законные интересы в области безопасности Сервиса.',
    ],
  },
  {
    title: '4. Хранение и передача',
    paragraphs: [
      'Данные хранятся на серверах хостинга Render (Render Postgres) и в локальном кэше сервера. Файлы моделей выдаются клиентам только по действующей ссылке или владельцу аккаунта.',
      'Для отправки писем может использоваться почтовый провайдер (например, Resend), для уведомлений — Telegram Bot API. Данные не продаются и не передаются рекламным сетям.',
      'Записи удалённых моделей хранятся ограниченное время (по умолчанию 30 дней) и затем удаляются вместе с файлами. При удалении аккаунта модели, файлы, комментарии и сессии удаляются безвозвратно.',
    ],
  },
  {
    title: '5. Права пользователя',
    paragraphs: [
      'Вы можете скачать свои данные в формате JSON в разделе «Профиль → Данные и аккаунт → Скачать мои данные», изменить профиль, сменить пароль или удалить аккаунт целиком в разделе «Профиль → Удалить аккаунт».',
      'Клиент по публичной ссылке может удалить свою правку или скрыть ссылку для своего браузера. По остальным запросам, связанным с персональными данными, напишите владельцу Сервиса.',
    ],
  },
  {
    title: '6. Безопасность',
    paragraphs: [
      'Сервис использует HTTPS, хранит пароли и токены только в виде хешей, ограничивает частоту запросов и доступ к API, проверяет Origin изменяющих запросов. Ни один способ хранения не даёт абсолютной гарантии, поэтому не загружайте данные, которые не готовы доверить онлайн-сервису.',
    ],
  },
  {
    title: '7. Изменения политики',
    paragraphs: [
      'Политика может обновляться; актуальная редакция всегда доступна на этой странице. Существенные изменения отражаются в дате редакции.',
    ],
  },
]

const TERMS = [
  {
    title: '1. Предмет',
    paragraphs: [
      'JewelCast — веб-сервис для хранения 3D-моделей изделий, передачи их клиентам по ссылке, сбора правок и подготовки справочных материалов (техкарта, расчёт веса, усадка).',
    ],
  },
  {
    title: '2. Аккаунт',
    paragraphs: [
      'Для работы дизайнеру нужен аккаунт с корректным email. Пользователь отвечает за сохранность пароля и действия в своём аккаунте. Один аккаунт — один владелец; передавать доступ третьим лицам не рекомендуется.',
    ],
  },
  {
    title: '3. Контент и права',
    paragraphs: [
      'Права на загруженные модели, комментарии и изображения остаются у пользователя. Загружая материалы, пользователь разрешает Сервису хранить, обрабатывать и показывать их клиентам по созданной ссылке и в публичном портфолио, если оно включено.',
      'Запрещено загружать вредоносные файлы, противоправный контент и материалы, нарушающие права третьих лиц.',
    ],
  },
  {
    title: '4. Публичные ссылки',
    paragraphs: [
      'Дизайнер сам определяет круг лиц, которым передаёт ссылку и пароль. Отзыв ссылки или удаление модели прекращает доступ по ссылке, но не отменяет уже скачанные клиентом файлы.',
    ],
  },
  {
    title: '5. Расчёты и техкарта',
    paragraphs: [
      'Вес, усадка, объём и техкарта рассчитываются автоматически и носят справочный характер. Перед литьём и производством проверяйте геометрию, допуски и параметры материала; Сервис не заменяет технологический контроль.',
    ],
  },
  {
    title: '6. Доступность и ответственность',
    paragraphs: [
      'Сервис предоставляется «как есть». Возможны перерывы из-за обновлений, сбоев хостинга или базы данных. Сервис не отвечает за косвенные убытки и упущенную выгоду; рекомендуем хранить исходники моделей у себя.',
    ],
  },
  {
    title: '7. Удаление данных',
    paragraphs: [
      'Пользователь может в любой момент удалить модель или аккаунт в профиле. Удаление аккаунта необратимо: модели, ссылки, правки и файлы удаляются с сервера.',
    ],
  },
  {
    title: '8. Изменения условий',
    paragraphs: [
      'Условия могут обновляться; актуальная редакция публикуется на этой странице. Продолжение использования Сервиса после изменений означает согласие с новой редакцией.',
    ],
  },
]

export default function Legal({ kind = 'privacy' }) {
  const isPrivacy = kind === 'privacy'
  const title = isPrivacy ? 'Политика конфиденциальности' : 'Условия использования'
  const sections = isPrivacy ? PRIVACY : TERMS
  const [supportEmail, setSupportEmail] = useState('')

  useEffect(() => {
    let alive = true
    api.getConfig()
      .then((data) => {
        if (alive && data?.supportEmail) setSupportEmail(String(data.supportEmail))
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [])

  return (
    <div className="brand-bg min-h-screen bg-bg text-text relative overflow-hidden">
      <div className="pointer-events-none absolute inset-0 opacity-50 [background:radial-gradient(ellipse_at_20%_0%,rgba(192,197,206,0.12),transparent_55%)]" />
      <div className="relative max-w-3xl mx-auto px-5 md:px-8 py-6 md:py-10">
        <header className="safe-top flex items-center justify-between gap-4 mb-8">
          <Link to="/" className="min-h-11 desktop:min-h-6 inline-flex items-center rounded-lg">
            <Logo />
          </Link>
          <Link
            to="/"
            className="min-h-11 desktop:min-h-6 px-3 rounded-lg border border-border bg-panel/70 text-xs text-silver hover:border-silver/50 inline-flex items-center transition-colors"
          >
            ← На главную
          </Link>
        </header>

        <article className="brand-glass bg-panel/85 border border-border rounded-2xl p-5 md:p-8 space-y-6">
          <div>
            <div className="brand-kicker mb-2">JewelCast · редакция от 20.12.2026</div>
            <h1 className="brand-metal-text text-2xl md:text-3xl font-bold tracking-tight">{title}</h1>
          </div>
          {sections.map((section) => (
            <section key={section.title} className="space-y-2.5">
              <h2 className="text-sm md:text-base font-semibold text-silver">{section.title}</h2>
              {section.paragraphs.map((text) => (
                <p key={text} className="text-[13px] md:text-sm text-text/85 leading-relaxed">
                  {text}
                </p>
              ))}
            </section>
          ))}
          <section className="space-y-2 border-t border-border pt-5">
            <h2 className="text-sm md:text-base font-semibold text-silver">Контакты</h2>
            <p className="text-[13px] md:text-sm text-text/85 leading-relaxed">
              По вопросам работы Сервиса и обработки данных используйте раздел «Профиль» в кабинете
              {supportEmail ? (
                <>
                  {' '}или напишите на{' '}
                  <a href={`mailto:${supportEmail}`} className="text-silver underline underline-offset-2 break-all">
                    {supportEmail}
                  </a>
                  .
                </>
              ) : (
                ' или свяжитесь с владельцем Сервиса.'
              )}
            </p>
          </section>
        </article>

        <footer className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-muted mt-6">
          <a href="#/privacy" className="min-h-11 desktop:min-h-6 inline-flex items-center hover:text-silver transition-colors">Политика конфиденциальности</a>
          <a href="#/terms" className="min-h-11 desktop:min-h-6 inline-flex items-center hover:text-silver transition-colors">Условия использования</a>
        </footer>
        <div className="safe-bottom-spacer" aria-hidden="true" />
      </div>
    </div>
  )
}
