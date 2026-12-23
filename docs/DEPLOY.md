# Деплой

## Прод: HB.BY (jewelcast.by)

- **URL:** <https://jewelcast.by>
- **Клиентская ссылка:** <https://jewelcast.by/v/demo-link> (канонический `/v/<token>`:
  сервер отдаёт Open Graph-разметку и переадресует в `/#/v/<token>`)
- **Портфолио:** <https://jewelcast.by/p/demo-designer> (OG-разметка + редирект в `/#/p/<demo-designer>`)
- **Хостинг:** HB.BY (виртуальный хостинг, Node.js + FTP/ISPmanager). Продовое состояние и файлы
  хранятся локально в каталоге приложения: `server/data/db.json` и `server/data/uploads/`
  (`/api/health` отвечает `{"ok":true,"storage":"local","db":"local","files":"local"}`).
  Там же при первом старте создаётся ключ шифрования паролей ссылок
  `server/data/.jc-secret.key` (права 600; можно задать `JEWELCAST_SECRET_KEY` в env) —
  его нельзя удалять при деплоях и не стоит класть в один публичный бэкап с `db.json`;
  без ключа сохранённые пароли не расшифруются (их можно задать заново в настройках).
  При первом старте после обновления старые открытые `sharePasswordValue` в `db.json`
  автоматически шифруются.
  Postgres (`DATABASE_URL`) и S3/R2 (`S3_*`) поддерживаются опционально и включаются переменными окружения.
- **Почта и Telegram:** настроены через переменные окружения хостинга (SMTP/Resend и бот
  `@jewelcast_bot`); секреты в репозитории не хранятся. Проверить состояние можно в
  `/#/admin` → «Обзор/Диагностика» и `/api/config`.
- **Репозиторий деплоя:** `deploy` = <https://github.com/andteypotupchik-ne-bot/jewelcast-web-deploy>
  (ветка `main`); пуш в `deploy` из рабочей ветки `render-deploy`.
- **Старый Render:** веб-сервис `jewelcast-web-deploy` переведён в **Suspended**; резервная копия
  состояния на момент переезда лежит локально в `backups/render-before-move/` (gitignored).

### Сборка и выкладка на HB.BY

1. Локально: `npm ci`, `npm test`, `npm run lint`, `npm run build`.
2. Выложить на хостинг изменённые `server/*.mjs` (включая новые `server/captcha.mjs` и
   `server/secrets.mjs`, а также
   короткую точку входа
   `server/index.mjs`; все старые `server/*.js`, включая `server/index.js`, удалить —
   nginx на HB.BY отдаёт существующие `.js` из docroot напрямую), `package.json` и
   `package-lock.json` (из `package.json` PM2 запускает `npm start` →
   `node --env-file=server/runtime.env --env-file-if-exists=server/.env.production --v8-pool-size=1 server/index.mjs`,
   а `overrides` фиксирует пропатченный
   `postcss-selector-parser`), `server/runtime.env`
   (`UV_THREADPOOL_SIZE=1`; вместе с `--v8-pool-size=1` это обязательный обход
   жёсткого лимита потоков на HB.BY — без него первый же запрос к статике
   роняет процесс с `SIGABRT`), `server/demo-strict-frames/*.bin`
   (108 предрендеренных кадров постоянной демо-ссылки `/v/demo-strict`: 3×16 проекций +
   12×5 свободного обзора), новые/изменённые
   `scripts/*.mjs` и
   **весь** `dist/`: `dist/index.html`, `dist/assets/*` (ленивые чанки Vite), `manifest.webmanifest`,
   `sw.js`, иконки, `og-cover.png`, `logo-mark.*`, шрифты, `robots.txt`. Нельзя оставлять
   старый `index.html` без новых файлов в `dist/assets/` — приложение не найдёт чанки.
   Серверный код специально хранится в `.mjs`: `.js`-файлы в docroot nginx может отдать
   напрямую как статику (поэтому точка входа — `server/index.mjs` с импортом `./main.mjs`,
   а `.js` в `server/` после деплоя не должно оставаться вовсе).
   Зависимости `node_modules` тоже держим **вне docroot**: на HB.BY папка перенесена из
   `/www/jewelcast.by/node_modules` в корень FTP-аккаунта `/node_modules`
   (`/var/www/u48112-0406/data/node_modules`); Node находит их как пакеты из родительского
   каталога, а nginx больше не отдаёт `*.js` из `node_modules` по HTTP. Если запускаете
   `npm install`/`npm ci` в каталоге сайта (или кнопку Npm install в ISPmanager), после
   установки перенесите появившуюся `node_modules` обратно за docroot и перезапустите
   приложение (`mv /www/jewelcast.by/node_modules /node_modules` через FTP/панель).
   Продовые переменные окружения (`NODE_ENV`, `HOST`, `APP_URL`, `ADMIN_EMAILS`,
   `SUPPORT_EMAIL`, `EMAIL_*`, `SMTP_*`) хранятся **только на хостинге** в
   `server/.env.production` (chmod 600, не в git; локально его нет, флаг
   `--env-file-if-exists` это допускает). При деплое этот файл не перезаписывать и не
   удалять. Если он пропал, `/api/config` вернёт пустой `supportEmail` и
   `email.configured: false`, а владельцы из `ADMIN_EMAILS` перестанут быть защищены.
3. Перезапустить Node-процесс приложения. При перезаписи файлов на работающем сервере
   загружать их в отдельный каталог и переименовывать (FTP `rename`), затем перезапускать
   процесс; cron-задачу ежедневного бэкапа (`backup-daily`) не трогать.
4. Проверить: `GET /api/health` (`200 ok`), `GET /api/config` (провайдер капчи и
   непустые `supportEmail`/`email.configured` на проде), `/v/demo-link` (OG + редирект + 3D),
   `/v/demo-strict` (защищённые 2D-проекции), `/p/demo-designer`
   (OG + редирект), `/manifest.webmanifest`, `/sw.js`, файл из `dist/assets/`, вход в кабинет,
   библиотеку, рабочее место модели и `/#/admin`.

### Бэкапы, восстановление и обслуживание

- Бэкап включает JSON-состояние (`state.json` для Postgres или `db.json` для локального режима),
  файлы из Postgres (`files/`) и/или S3 (`files/`, с префиксом `S3_KEY_PREFIX`, по умолчанию
  `uploads/`), изображения портфолио и `manifest.json` с размерами и SHA-256 состояния и
  каждого файла. В локальном режиме вместо `files/` используется `uploads/`.
- Запуск: `npm run backup` (локальная папка `backups/jewelcast-<UTC-время>`) или
  `npm run backup -- --s3`. При `--s3` бэкап пишется в уникальный префикс
  `s3://<бакет>/<BACKUP_S3_PREFIX><ГГГГММДД-ЧЧММССммм>/` (по умолчанию `backups/…`); для
  отдельного бакета/ключей бэкапов используйте `BACKUP_S3_BUCKET`, `BACKUP_S3_ENDPOINT`,
  `BACKUP_S3_REGION`, `BACKUP_S3_ACCESS_KEY_ID`, `BACKUP_S3_SECRET_ACCESS_KEY`,
  `BACKUP_S3_FORCE_PATH_STYLE` (имеют приоритет над `S3_*`).
- **Проверка:** `node scripts/verify-backup.mjs backups/jewelcast-<timestamp>` (или
  `--from-s3 backups/<timestamp>/`, `--json`) проверяет manifest, размеры, SHA-256 и наличие
  всех файлов, на которые ссылается состояние.
- **Восстановление:** `npm run restore -- backups/jewelcast-<timestamp> --dry-run` — проверка без
  изменений; без `--dry-run` добавьте `--yes`. Из S3: `npm run restore -- --from-s3 backups/<имя>/ --yes`.
  Перед восстановлением **остановите приложение** (или задайте `SKIP_SHUTDOWN_SAVE=1` перед
  остановкой, если иначе нельзя), иначе работающий процесс перезапишет БД/состояние своим.
- **Ротация:** `node scripts/prune-backups.mjs --keep 7` (dry-run по умолчанию; для удаления
  добавьте `--delete`, при необходимости `--bucket <имя>`). Группы без `manifest.json` не трогаются;
  если найденных бэкапов меньше `--keep`, скрипт отказывается что-либо удалять.
- **Очистка сирот:** `node scripts/storage-cleanup.mjs` (dry-run по умолчанию; `--delete` —
  удалить). Проверяет локальные `uploads/` (или `JEWELCAST_DATA_DIR/uploads`) и S3 по ссылкам
  из состояния; файлы удалённых моделей сохраняются до истечения `DELETED_MODEL_RETENTION_DAYS`,
  файлы бэкапов (`BACKUP_S3_PREFIX`) не затрагиваются.
- **Health и БД.** `GET /api/health` возвращает `503` с `{ ok: false, storage: "degraded", db: "error" }`,
  если `DATABASE_URL` задан, но Postgres ещё не готов или ping не проходит (ping кэшируется на
  5 секунд). При старте с недоступной БД сервер делает несколько повторов и завершается с
  ошибкой, чтобы не работать с пустой/устаревшей базой.
- `backup.yml` в GitHub Actions полезен для внешнего Postgres: требует секреты `DATABASE_URL`,
  `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` и кладёт бэкап в уникальный префикс
  `s3://<bucket>/backups/<timestamp>/`. Для локального/приватного хостинга используйте cron
  хостинга или ручной запуск по расписанию.
- **Отдельный бакет и права.** Для продакшена желательно хранить бэкапы отдельно от рабочих
  файлов (отдельный бакет/аккаунт или префикс `backups/`), с отдельными ключами; бакет не должен
  быть публичным, включите шифрование и регулярно проверяйте восстановление.

## Render (legacy / резерв)

Приложение также собирается из `render.yaml` и `Dockerfile` на Render (сервис
`jewelcast-web-deploy`, регион Frankfurt). В `render.yaml` явно заданы
`NODE_ENV=production`, `HOST=0.0.0.0`, `NODE_VERSION=22` и `TRUST_PROXY=1` (Render стоит
за своим reverse-proxy, приложению нужен реальный IP клиента для rate limit и аудита).
На Free-плане сервис засыпал после ~15 минут простоя, а бесплатный Postgres жил 30 дней
без бэкапов — поэтому прод переехал на HB.BY (см. выше). Инструкции ниже по-прежнему актуальны
для локального запуска и Render как запасной площадки.

- инстанс засыпает после ~15 минут простоя; первый запрос после сна идёт до
  ~50 секунд (на HB.BY этой проблемы нет);
- постоянное хранение вынесено в **Render Postgres** (`DATABASE_URL`):
  метаданные, комментарии, аналитика и STL-файлы переживают рестарты и редеплои;
- бесплатная Render Postgres **живёт 30 дней** после создания и не имеет бэкапов.
  Для долгого хранения её нужно перевести на платный план ($6/мес) или перенести
  в другой Postgres;
- бесплатный web service всё равно может быть перезапущен Render в любой момент
  (короткая недоступность). Для SLA «всегда онлайн» нужен платный compute ($7/мес).
- если `DATABASE_URL` не задан, сервер работает на локальном JSON-файле
  (`server/data/`, данные теряются при рестарте). Если `DATABASE_URL` задан, но база
  недоступна при старте, сервер завершается с ошибкой, чтобы Render перезапустил его
  и не работал с пустой/устаревшей базой. Для прода нужны платный Postgres с бэкапами
  и регулярный `pg_dump` (см. `docs/BACKEND_AUDIT.md`).

## Как обновить

Код деплоя лежит в ветке `main` репозитория `jewelcast-web-deploy` (remote `deploy`).
Пуш в `main` обновляет deploy-репозиторий; на HB.BY код и статику выкладывают вручную
через FTP/ISPmanager по шагам из раздела «Сборка и выкладка на HB.BY» выше. Для Render
(legacy) — дашборд Render: сервис → **Manual Deploy** → **Deploy latest commit**.
Не забудьте выложить весь `dist/` вместе с `dist/assets/`.

Основной репозиторий `fhrest/jewelcast-web` не затрагивается: деплой-копия
опубликована отдельно, чтобы не ломать текущий Netlify-сайт.

## Переменные окружения

Полный шаблон без секретов — [`.env.example`](../.env.example). Значения секретов
задаются только в Environment хостинга/Docker, не в репозитории.

**Основное и прокси**

- `NODE_ENV=production` — включает production-like эвристики (2FA по умолчанию, demo readonly, Secure-cookie, HSTS, CSP по хешам `dist/index.html`; без `APP_URL` в production ссылки не строятся). Dockerfile и `docker-compose.yml` уже задают его; для Render он прописан в `render.yaml`.
- `HOST=0.0.0.0`, `PORT` (на хостинге/платформе обычно задаётся окружением; локально `3001`).
- `APP_URL` — **обязателен в production**: публичный https-URL приложения без завершающего `/`. Из него строятся ссылки в письмах (подтверждение, сброс пароля, 2FA), ссылки/подсказки Telegram и `setWebhook`. Без `APP_URL` в production ссылки не строятся (на Render как fallback используется `RENDER_EXTERNAL_URL`).
- `SUPPORT_EMAIL` — контактный email на страницах политики/условий и Reply-To для писем.
- `TRUST_PROXY` — доверие `X-Forwarded-For`: `1/true/yes/on` или `0/false/no/off`. Если пусто — авто: `1` при `RENDER`/`RENDER_EXTERNAL_URL` или `HOST` равном `127.0.0.1`/`localhost`/`::1`; в остальном production-like доверяем заголовку только для loopback-подключений (локальный nginx на том же хосте), а внешние прямые клиенты IP подделать не могут. За внешним reverse-proxy при необходимости явно ставьте `1`; при прямом доступе к порту (docker-compose) — `0`. На HB.BY локальный nginx приходит с loopback, поэтому `req.ip` для анти-DDoS-лимитов, капчи и аудита берётся из `X-Forwarded-For` безопасно.
- `COOKIE_SECURE` — пусто = авто (`Secure`-cookie в production-like); `1` — включить принудительно; `0` — отключить (только локально/HTTP-туннель). В production-like также включает HSTS.
- `DEMO_READONLY` — демо-аккаунт только для чтения; пусто = авто (включён в production-like), `0` — отключить.

**База и файлы**

- `DATABASE_URL` — строка подключения Postgres (опционально; на HB.BY сейчас локальный JSON-режим). Без неё — локальный JSON-файл в `JEWELCAST_DATA_DIR`.
- `DATABASE_SSL=true` — SSL для Postgres; `DATABASE_SSL_REJECT_UNAUTHORIZED=true` — проверка сертификата (по умолчанию включена; `false` — только при самоподписанном сертификате).
- `JEWELCAST_DATA_DIR` — каталог локального JSON и кэша файлов (по умолчанию `server/data`).
- `S3_BUCKET`, `S3_ENDPOINT`, `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_FORCE_PATH_STYLE`, `S3_KEY_PREFIX` — S3-совместимое хранилище для STL и изображений портфолио (Cloudflare R2, Timeweb S3, AWS S3, MinIO). Если заданы, новые файлы пишутся в S3, а браузер загружает STL напрямую по presigned PUT (`POST /api/uploads/presign`, до 150 МБ на файл, до 200 МБ на модель с деталями); старые файлы из Postgres/локального кэша читаются как fallback. На бакете нужен CORS: `AllowedOrigins: ["<ваш APP_URL>"]`, `AllowedMethods: ["PUT"]`, `AllowedHeaders: ["Content-Type"]`; CSP автоматически разрешает `connect-src` к origin из `S3_ENDPOINT`. Для presigned-загрузок подписываются `Content-Length` и `Content-Type`.

**Почта и уведомления**

- `EMAIL_ENABLED=false` — временно отключает отправку писем (режим заглушки), даже если SMTP/Resend настроены. Без провайдера/при `false` подтверждение email, сброс пароля, email-2FA и регистрация с обязательным кодом отвечают `503`.
- `EMAIL_DEV_MODE=1` — печатать письма в лог сервера **только для локальной разработки**; в production-like окружении игнорируется.
- `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_REQUIRE_TLS`, `SMTP_TLS_REJECT_UNAUTHORIZED`, `SMTP_USER`, `SMTP_PASS` — отправка через SMTP (приоритетнее Resend). Для порта `587` обычно `SMTP_SECURE=false`, `SMTP_REQUIRE_TLS=true`; для `465` — `SMTP_SECURE=true`. `SMTP_TLS_REJECT_UNAUTHORIZED=true` по умолчанию.
- `EMAIL_REPLY_TO` — необязательный адрес для ответов (по умолчанию берётся `SUPPORT_EMAIL`).
- `RESEND_API_KEY` и `EMAIL_FROM` — отправка через Resend API, если SMTP не задан.
- `TELEGRAM_BOT_TOKEN` — токен Telegram-бота от @BotFather; `TELEGRAM_BOT_USERNAME` — необязательно, username без `@` (иначе берётся из `getMe`).
- `TELEGRAM_WEBHOOK_SECRET` — секрет проверки вебхука (`X-Telegram-Bot-Api-Secret-Token`); если не задан, выводится из токена бота (лучше задать явную случайную строку).
- `TELEGRAM_WEBHOOK_URL` — явный URL вебхука; если не задан и есть `APP_URL` (или `RENDER_EXTERNAL_URL`), используется `<APP_URL>/api/telegram/webhook`.
- `TELEGRAM_AUTO_WEBHOOK=false` — отключить автоматический `setWebhook` при старте.
- `TELEGRAM_API_BASE` — базовый URL Bot API (по умолчанию `https://api.telegram.org`; меняют только для локального Bot API server/тестов).
- `NOTIFY_WEBHOOK_URL` — необязательный внешний webhook для событий (`comment.created`, `no-edits`, `link.expiring`, `link.expired`); `NOTIFY_WEBHOOK_SECRET` — необязательный секрет в заголовке `x-jewelcast-secret`. Настройки по каналам и событиям — в профиле (`notifyPrefs`), журнал доставки — `GET /api/me/notify-log`.
- `LINK_EXPIRY_REMINDER_HOURS` — за сколько часов до истечения ссылки напоминать владельцу (по умолчанию `24`).
- `LINK_EXPIRY_CHECK_MIN` — как часто проверять ссылки фоновой задачей, минут (по умолчанию `15`; внутренние `LINK_EXPIRY_INITIAL_DELAY_SEC`/`LINK_EXPIRY_CHECK_SEC` — только для тестов/тонкой настройки).

**Защита от ботов, капча и анти-DDoS**

- `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY` — ключи Cloudflare Turnstile для виджета. Если оба заданы (через env или файл `server/data/turnstile.json` с полями `siteKey`/`secretKey`, права 600, из HTTP недоступен), включается Cloudflare Turnstile: виджет на лендинге и серверная проверка `siteverify` с проверкой `hostname`; `TURNSTILE_ALLOWED_HOSTNAMES` (по умолчанию `jewelcast.by,www.jewelcast.by`). Без ключей используется встроенная SVG-капча как fallback. На HB.BY ключи удобно положить в `/www/jewelcast.by/server/data/turnstile.json` (не коммитить в git; env имеет приоритет) и перезапустить Node.
- `TURNSTILE_VERIFY_URL` — необязательный override URL `siteverify` (только для тестов/локального mock; по умолчанию `https://challenges.cloudflare.com/turnstile/v0/siteverify`).
- `CAPTCHA_REQUIRED` — требовать капчу (Turnstile или встроенную fallback) на входе, регистрации и восстановлении пароля (пусто = авто: включена в production-like окружении или при заданных ключах Turnstile; `1/true` — включить; `0/false` — отключить). При Turnstile секрет хранится только на сервере; при недоступности Cloudflare возвращается `503 captcha_unavailable`.
- `ANTI_DDOS` — прикладной антибот/анти-DDoS-фильтр (по умолчанию включён; `0/false` — отключить, не рекомендуется в production). Отсекает сканеров/вредные пути, ограничивает частоту и одновременные запросы; лимиты считаются до отсечки сканеров.
- `ANTI_DDOS_IP_PER_MIN` (по умолчанию `600`), `ANTI_DDOS_GLOBAL_PER_MIN` (`12000`) — лимиты запросов за минуту на IP и на весь процесс; при превышении `429 rate_limited` и `Retry-After`.
- `ANTI_DDOS_IP_CONCURRENCY` (`128`), `ANTI_DDOS_GLOBAL_CONCURRENCY` (`1024`) — лимиты одновременных запросов с IP и всего; при превышении `503 server_busy`. `MAX_CONNECTIONS` (`2048`) — максимум TCP-соединений сервера. Волюметрический DDoS принимает хостинг/reverse-proxy/CDN; для корректных лимитов за nginx нужен `TRUST_PROXY=1`.

**Доступ и 2FA**

- `ADMIN_EMAILS` — email владельца сервиса через запятую (например `owner@example.com`). Владелец получает админку только после подтверждения email (уже существующие владельцы переводятся в подтверждённые однократной миграцией при старте); его нельзя снять, заблокировать или завершить его сессии из панели. Демо-аккаунт админом не является.
- `REGISTRATION_2FA_REQUIRED` — обязательная 2FA по коду на email для новых регистраций (пусто = авто: включена в production-like окружении; `1/true` — включить; `0/false` — отключить). Аккаунт создаётся только после ввода 6-значного кода из письма, после чего 2FA уже включена. При включённой опции без работающей почты регистрация отвечает `503`.
- `ADMIN_2FA_REQUIRED` — требовать включённую 2FA (TOTP или код на email) и сессию, подтверждённую вторым фактором, для `/api/admin/*` и предпросмотра моделей (пусто = авто: включена в production-like окружении; `0/false` — отключить, не рекомендуется). Настройка 2FA — в профиле, раздел «Безопасность».
- `ADMIN_SESSION_TTL_HOURS` — срок жизни сессии администратора в часах (1–168, по умолчанию `12`).

**Мониторинг и лимиты**

- `SENTRY_DSN`, `SENTRY_ENVIRONMENT`, `SENTRY_TRACES_SAMPLE_RATE` — опциональная отправка ошибок сервера в Sentry.
- `METRICS_TOKEN` — включает `GET /api/metrics` (заголовок `Authorization: Bearer <токен>` или `X-Metrics-Token`); без токена эндпоинт отдаёт 404.
- `LOG_REQUESTS=1` — логировать все API-запросы (по умолчанию только ошибки, медленные > 1.5 с и изменяющие запросы).
- `GOOGLE_SITE_VERIFICATION` — токен подтверждения прав на сайт в Google Search Console (meta `google-site-verification` подставляется в `<head>` главной страницы). После подтверждения домена добавьте в Search Console sitemap `https://jewelcast.by/sitemap.xml` и запросите индексацию главной и публичных портфолио `/p/...`.
- `MAX_MODELS_PER_USER` — максимум активных моделей на аккаунт (по умолчанию `100`).
- `MAX_USER_STORAGE_MB` — лимит суммарного размера активных моделей, деталей и камней на аккаунт в МБ (по умолчанию `500`).
- `MAX_COMMENTS_PER_MODEL` — лимит правок у одной модели (по умолчанию `2000`).
- `MAX_PORTFOLIO_WORKS` — максимум работ в портфолио дизайнера всего (по умолчанию `100`).
- `MAX_PORTFOLIO_WORKS_PER_MODEL` — максимум работ в портфолио из одной модели (по умолчанию `10`).
- `DELETED_MODEL_RETENTION_DAYS` — сколько дней хранить мягко удалённые модели (по умолчанию `30`).
- `MAX_MODEL_SKETCH_MB` — лимит суммарного размера рисунков правок на модель (по умолчанию `25`).
- `MAX_STONES_MB` — лимит файла камней (по умолчанию `100`).
- `MAX_PENDING_UPLOAD_MB` (по умолчанию `250`), `MAX_PENDING_UPLOADS` (`64`), `DIRECT_UPLOAD_TTL_SEC` (`1800`) — лимиты незавершённых presigned-загрузок в S3/R2.
- `MAX_SESSIONS_PER_USER` — активных сессий на пользователя (по умолчанию `50`).
- `MAX_CONCURRENT_MODEL_UPLOADS` — сколько тяжёлых загрузок модели/камней может идти одновременно во всём процессе (по умолчанию `1`; остальные получают `429 too_many_uploads`).
- `SKIP_SHUTDOWN_SAVE=1` — временный флаг только для восстановления БД: не сохранять состояние при SIGTERM, чтобы старый под не перезаписал восстановленные данные; после restore удалите его.
- `BACKUP_S3_PREFIX` — префикс для `npm run backup -- --s3` (по умолчанию `backups/`; каждый запуск добавляет уникальный timestamp).
- `BACKUP_S3_BUCKET`, `BACKUP_S3_ENDPOINT`, `BACKUP_S3_REGION`, `BACKUP_S3_ACCESS_KEY_ID`, `BACKUP_S3_SECRET_ACCESS_KEY`, `BACKUP_S3_FORCE_PATH_STYLE` — отдельные бакет/ключи бэкапов (приоритет над `S3_*` в backup/restore/verify-backup/prune-backups; `storage-cleanup` читает `S3_*` для рабочих файлов).

### Бэкапы

```powershell
# с DATABASE_URL (Postgres) или без него (локальный server/data / JEWELCAST_DATA_DIR)
npm run backup
# то же с выгрузкой в S3/R2: локальная папка backups/jewelcast-<timestamp>,
# объекты в s3://<S3_BUCKET>/<BACKUP_S3_PREFIX><timestamp>/
npm run backup -- --s3
# свой локальный каталог (уникальное имя на каждый запуск)
npm run backup -- --out backups/jewelcast-20261222-120000 --s3
# проверка бэкапа (размеры, SHA-256, manifest, наличие файлов из состояния)
node scripts/verify-backup.mjs backups/jewelcast-20261222-120000
node scripts/verify-backup.mjs --from-s3 backups/20261222-120000123/
# восстановление локального бэкапа: сначала dry-run, затем с подтверждением
npm run restore -- backups/jewelcast-20261222-120000 --dry-run
npm run restore -- backups/jewelcast-20261222-120000 --yes
# восстановление из S3/R2 (S3_*/BACKUP_S3_* должны быть заданы; приложение остановлено)
npm run restore -- --from-s3 backups/20261222-120000123/ --yes
# ротация старых S3-бэкапов (dry-run по умолчанию; удаление — --delete)
node scripts/prune-backups.mjs --keep 7
node scripts/prune-backups.mjs --keep 7 --delete
# очистка файлов-сирот в локальном uploads и S3 (dry-run по умолчанию)
node scripts/storage-cleanup.mjs
node scripts/storage-cleanup.mjs --delete
```

Перед восстановлением **остановите приложение** (или задайте `SKIP_SHUTDOWN_SAVE=1` перед
остановкой, если иначе нельзя), иначе работающий процесс может перезаписать БД своим
состоянием. `restore-db.mjs` проверяет размеры и SHA-256 из `manifest.json` (и `--yes`,
`--dry-run` — без изменений); для локального режима `db.json` пишется атомарно.
`verify-backup.mjs` дополнительно сверяет, что все файлы из состояния присутствуют в
manifest; `prune-backups.mjs` удаляет только целые группы с `manifest.json` и отказывается
работать, если бэкапов меньше `--keep`; `storage-cleanup.mjs` сохраняет файлы корзины до
`DELETED_MODEL_RETENTION_DAYS` и не трогает префикс бэкапов. В `manifest.json` (format 2)
есть `sha256` для `state.json`/`db.json` и для каждого файла, а S3-бэкап каждого запуска
кладётся в уникальный timestamp-префикс, поэтому восстановление не затирает другие копии.
Не храните бэкапы в публичном бакете и не давайте приложению лишних прав на бэкап-хранилище.

Для прода настройте регулярный запуск (GitHub Actions `backup.yml` для внешней БД или
cron/задача хостинга для приватной) и проверяйте восстановление. Бесплатный Render Postgres
живёт 30 дней и не имеет встроенных бэкапов — для прода нужен платный план с PITR или
другой провайдер.

### Docker и переезд с Render

В репозитории есть `Dockerfile`, `docker-compose.yml` (app + Postgres), `.env.example`.
Локально/на VPS:

```bash
cp .env.example .env   # заполнить POSTGRES_PASSWORD, DATABASE_URL и нужные ключи
docker compose up -d --build
```

`docker-compose.yml` задаёт `NODE_ENV=production`, `HOST=0.0.0.0`, `TRUST_PROXY=0`
(сервис слушает порт напрямую, без reverse-proxy) и `DATABASE_SSL=false` для локального
Postgres. Пароль в `DATABASE_URL` должен быть URL-encoded.

Сравнение альтернатив Render (Northflank, Railway, Fly.io, Amvera, Timeweb, VPS) и план
переезда — в [`RENDER_ALTERNATIVES.md`](RENDER_ALTERNATIVES.md).

### Telegram-бот

1. Создайте бота у @BotFather и получите токен.
2. Добавьте `TELEGRAM_BOT_TOKEN` в Environment сервиса (и при необходимости
   `TELEGRAM_WEBHOOK_SECRET` со случайной строкой, `APP_URL`, `TELEGRAM_WEBHOOK_URL`).
3. Передеплойте сервис — сервер сам вызовет `setWebhook` на `APP_URL/api/telegram/webhook`
   (или на `TELEGRAM_WEBHOOK_URL`) с `allowed_updates: ['message', 'callback_query']`;
   `callback_query` обязателен для инлайн-кнопок смены режима/пароля. Для ручной настройки
   задайте `TELEGRAM_AUTO_WEBHOOK=false` и при ручном `setWebhook` тоже включите
   `callback_query`.
4. Дизайнер открывает профиль → «Подключить Telegram» → переходит по ссылке и отправляет боту `/start <код>`.
5. Один аккаунт — один чат; один чат не может быть привязан к двум аккаунтам. `/unlink` отвязывает чат, `/status` показывает состояние, `/mode` открывает список моделей с переключателем строгого 2D/3D-режима и настройками ссылки, `/password` показывает текущие пароли ссылок.

Хостинг сам передаёт `PORT`; сервер слушает его и раздаёт `dist/` вместе с API.
Без `DATABASE_URL` приложение работает на локальном `server/data/db.json` (или в
`JEWELCAST_DATA_DIR`). `/api/health` вернёт `503`, если Postgres настроен, но недоступен.

## Локальный запуск

```powershell
npm install
npm run dev:all
```

Прод-сборка:

```powershell
npm run build
npm start
```
