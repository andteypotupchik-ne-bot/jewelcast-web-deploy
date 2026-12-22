# Деплой

## Прод: Northflank Sandbox (с 20.12.2026)

- **URL:** https://p01--jewelcast-web--7gtw4fb4c5f8.code.run
- **Клиентская ссылка:** https://p01--jewelcast-web--7gtw4fb4c5f8.code.run/#/v/demo-link
- **Хостинг:** Northflank, проект `default`, сервис `jewelcast-web` (Dockerfile из репозитория, ветка `main`, регион Europe — West / London, план Free Sandbox: `nf-compute-20` 0.2 vCPU / 512 МБ, всегда включён, без сна)
- **База:** Northflank addon `jewelcast-db` (PostgreSQL 17, 6 ГБ NVMe, приватная сеть, `DATABASE_URL` в переменных сервиса). Настроен недельный snapshot-бэкап (Sun 00:00 UTC, хранение 120 дней).
- **Файлы STL и портфолио:** Cloudflare R2, бакет `jewelcast-files`, прямая загрузка STL из браузера по presigned PUT; CORS разрешает `PUT` с домена приложения и `localhost:5173`; старые файлы из Postgres читаются как fallback. Изображения портфолио хранятся там же через общий файловый слой.
- **Почта/Telegram:** почта временно в режиме заглушки (`EMAIL_ENABLED=false` в Northflank): ключ Resend («JewelCast 4», Sending access) и `EMAIL_FROM=JewelCast <onboarding@resend.dev>` сохранены, но письма не отправляются, а `/api/config` отдаёт `email.configured: false` — на странице входа показывается «сервис писем настраивается», восстановление пароля отвечает `503`. Пока почта выключена, новая регистрация при включённой по умолчанию `REGISTRATION_2FA_REQUIRED` тоже отвечает `503 email_not_configured`; для временного обхода (не рекомендуется) можно задать `REGISTRATION_2FA_REQUIRED=0`. На неделе: купить домен, добавить его в Resend → Domains (или настроить SMTP), подтвердить DNS-записи (MX, SPF, DKIM), заменить `EMAIL_FROM` на адрес домена и убрать `EMAIL_ENABLED=false`. Telegram-бот `@jewelcast_bot` привязан к `APP_URL`, вебхук устанавливается при старте. Секреты не хранятся в репозитории — только в Environment сервиса Northflank.
- **Публичный репозиторий деплоя:** https://github.com/andteypotupchik-ne-bot/jewelcast-web-deploy (пуш в `main` автоматически пересобирает сервис в Northflank).
- **Старый Render:** веб-сервис `jewelcast-web-deploy` переведён в **Suspended**, база Render Postgres оставлена как холодный резерв (не используется приложением). Резервная копия состояния на момент переезда: `backups/render-before-move/` (локально, gitignored) и `s3://jewelcast-files/backups/render-before-move/`.

### Бэкапы и восстановление на Northflank

- Бэкап включает JSON-состояние (`state.json` для Postgres или `db.json` для локального режима), файлы из Postgres (`files/`) и/или S3 (`files/`, с префиксом `S3_KEY_PREFIX`, по умолчанию `uploads/`), изображения портфолио и `manifest.json` с размерами и SHA-256 состояния и каждого файла. В локальном режиме вместо `files/` используется `uploads/`.
- Запуск бэкапа из Shell пода/задачи Northflank (в окружении уже есть `DATABASE_URL` и `S3_*`):
  ```bash
  npm run backup -- --s3
  ```
  Локальная папка по умолчанию — `backups/jewelcast-<UTC-время>`, а выгрузка в S3 идёт в **уникальный** префикс `s3://<S3_BUCKET>/<BACKUP_S3_PREFIX><ГГГГММДД-ЧЧММССммм>/` (по умолчанию `backups/…`). Каждый запуск создаёт новую папку/префикс и не перезаписывает предыдущие бэкапы. Для отдельного локального имени используйте `--out backups/jewelcast-<timestamp>`.
- Postgres приватный (недоступен из интернета), поэтому восстанавливать нужно из Shell/одноразовой job в сети Northflank **при остановленном приложении**:
  1. Остановите/приостановите сервис `jewelcast-web` (или убедитесь, что под не запущен), чтобы старый процесс не сохранил своё состояние поверх восстановленного. Если нельзя гарантировать чистую остановку без сохранения, перед остановкой задайте в Environment `SKIP_SHUTDOWN_SAVE=1` и перезапустите/остановите сервис — при SIGTERM он не запишет состояние в БД.
  2. В Shell/задаче с теми же `DATABASE_URL` и `S3_*` выполните восстановление (скрипт проверит размеры и SHA-256 по `manifest.json`, обновит `jewelcast_state` в транзакции и вернёт S3-файлы в бакет):
     ```bash
     node scripts/restore-db.mjs --from-s3 backups/<timestamp>/ --yes
     ```
     Для локальной копии бэкапа: `node scripts/restore-db.mjs backups/jewelcast-<timestamp> --yes`.
     Если S3 временно не настроен в окружении восстановления, файлы из S3-записей manifest вернутся в `jewelcast_files` как fallback.
  3. Запустите сервис, проверьте `/api/health` (`db: ok`, `files: s3`), `/api/config`, демо-ссылку и вход. Удалите `SKIP_SHUTDOWN_SAVE`, если задавали его.
- **Отдельный бакет и права.** Для продакшена желательно хранить бэкапы отдельно от рабочих файлов: используйте отдельный бакет/аккаунт (или как минимум отдельный префикс `backups/`), отдельные ключи и жизненный цикл/retention. Скрипт `--s3` читает файлы из `S3_BUCKET` и пишет бэкап в тот же бакет под `BACKUP_S3_PREFIX`; чтобы получить отдельный бакет бэкапов, настройте репликацию/копирование префикса `backups/` в него отдельной задачей с бэкап-ключами. Ключи приложения не должны иметь прав на бэкап-бакет (и наоборот), бакет не должен быть публичным; включите шифрование и проверяйте восстановление.
- **Health и БД.** `GET /api/health` возвращает `503` с `{ ok: false, storage: "degraded", db: "error" }`, если `DATABASE_URL` задан, но Postgres ещё не готов или ping не проходит (ping кэшируется на 5 секунд). При старте с недоступной БД сервер делает несколько повторов и завершается с ошибкой, чтобы не работать с пустой/устаревшей базой. На Render `healthCheckPath: /api/health` и Docker `HEALTHCHECK` учитывают этот статус.
- `backup.yml` в GitHub Actions полезен для внешнего (публичного) Postgres: он требует секреты `DATABASE_URL`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` и кладёт бэкап в уникальный префикс `s3://<bucket>/backups/<timestamp>/` (артефакты в репозиторий не пишутся). Для текущей приватной базы Northflank используйте встроенный Backup schedule и/или `npm run backup -- --s3` из shell.

## Render (legacy / резерв)

Приложение также собирается из `render.yaml` и `Dockerfile` на Render (сервис
`jewelcast-web-deploy`, регион Frankfurt). В `render.yaml` явно заданы
`NODE_ENV=production`, `HOST=0.0.0.0`, `NODE_VERSION=22` и `TRUST_PROXY=1` (Render стоит
за своим reverse-proxy, приложению нужен реальный IP клиента для rate limit и аудита).
На Free-плане сервис засыпал после ~15 минут простоя, а бесплатный Postgres жил 30 дней
без бэкапов — поэтому прод переехал на Northflank. Инструкции ниже по-прежнему актуальны
для локального запуска и Render как запасной площадки.

- инстанс засыпает после ~15 минут простоя; первый запрос после сна идёт до
  ~50 секунд (на Northflank этой проблемы нет);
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

Код деплоя лежит в ветке `main` репозитория `jewelcast-web-deploy`.
Пуш в `main` автоматически пересобирает сервис в Northflank (Dockerfile). Для старого
Render-сервиса при необходимости: дашборд Render: сервис → **Manual Deploy** →
**Deploy latest commit**.

Основной репозиторий `fhrest/jewelcast-web` не затрагивается: деплой-копия
опубликована отдельно, чтобы не ломать текущий Netlify-сайт.

## Переменные окружения

Полный шаблон без секретов — [`.env.example`](../.env.example). Значения секретов
задаются только в Environment хостинга/Docker, не в репозитории.

**Основное и прокси**

- `NODE_ENV=production` — включает production-like эвристики (2FA по умолчанию, demo readonly, Secure-cookie, HSTS, CSP по хешам `dist/index.html`; без `APP_URL` в production ссылки не строятся). Dockerfile и `docker-compose.yml` уже задают его; для Render он прописан в `render.yaml`.
- `HOST=0.0.0.0`, `PORT` (на Northflank/Render обычно задаёт платформа; локально `3001`).
- `APP_URL` — **обязателен в production**: публичный https-URL приложения без завершающего `/`. Из него строятся ссылки в письмах (подтверждение, сброс пароля, 2FA), ссылки/подсказки Telegram и `setWebhook`. Без `APP_URL` в production ссылки не строятся (на Render как fallback используется `RENDER_EXTERNAL_URL`).
- `SUPPORT_EMAIL` — контактный email на страницах политики/условий и Reply-To для писем.
- `TRUST_PROXY` — доверие `X-Forwarded-For`: `1/true/yes/on` или `0/false/no/off`. Если пусто — авто: `1` в production-like окружении при заданном `RENDER`/`RENDER_EXTERNAL_URL` или `HOST` равном `127.0.0.1`/`localhost`/`::1`, иначе `0`. За одним reverse-proxy (Northflank, Render, nginx) ставьте `1`; при прямом доступе к порту (docker-compose) — `0`, иначе клиент может подделать IP в rate limit.
- `COOKIE_SECURE` — пусто = авто (`Secure`-cookie в production-like); `1` — включить принудительно; `0` — отключить (только локально/HTTP-туннель). В production-like также включает HSTS.
- `DEMO_READONLY` — демо-аккаунт только для чтения; пусто = авто (включён в production-like), `0` — отключить.

**База и файлы**

- `DATABASE_URL` — строка подключения Postgres (Render/Northflank). Без неё — локальный JSON-файл.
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
- `NOTIFY_WEBHOOK_URL` — необязательный внешний webhook для событий (`comment.created` и др.); `NOTIFY_WEBHOOK_SECRET` — необязательный секрет в заголовке `x-jewelcast-secret`.

**Доступ и 2FA**

- `ADMIN_EMAILS` — email владельца сервиса через запятую (например `owner@example.com`). Владелец получает админку только после подтверждения email (уже существующие владельцы переводятся в подтверждённые однократной миграцией при старте); его нельзя снять, заблокировать или завершить его сессии из панели. Демо-аккаунт админом не является.
- `REGISTRATION_2FA_REQUIRED` — обязательная 2FA по коду на email для новых регистраций (пусто = авто: включена в production-like окружении; `1/true` — включить; `0/false` — отключить). Аккаунт создаётся только после ввода 6-значного кода из письма, после чего 2FA уже включена. При включённой опции без работающей почты регистрация отвечает `503`.
- `ADMIN_2FA_REQUIRED` — требовать включённую 2FA (TOTP или код на email) и сессию, подтверждённую вторым фактором, для `/api/admin/*` и предпросмотра моделей (пусто = авто: включена в production-like окружении; `0/false` — отключить, не рекомендуется). Настройка 2FA — в профиле, раздел «Безопасность».
- `ADMIN_SESSION_TTL_HOURS` — срок жизни сессии администратора в часах (1–168, по умолчанию `12`).

**Мониторинг и лимиты**

- `SENTRY_DSN`, `SENTRY_ENVIRONMENT`, `SENTRY_TRACES_SAMPLE_RATE` — опциональная отправка ошибок сервера в Sentry.
- `METRICS_TOKEN` — включает `GET /api/metrics` (заголовок `Authorization: Bearer <токен>` или `X-Metrics-Token`); без токена эндпоинт отдаёт 404.
- `LOG_REQUESTS=1` — логировать все API-запросы (по умолчанию только ошибки, медленные > 1.5 с и изменяющие запросы).
- `MAX_MODELS_PER_USER` — максимум активных моделей на аккаунт (по умолчанию `100`).
- `MAX_USER_STORAGE_MB` — лимит суммарного размера активных моделей, деталей и камней на аккаунт в МБ (по умолчанию `500`).
- `MAX_COMMENTS_PER_MODEL` — лимит правок у одной модели (по умолчанию `2000`).
- `MAX_PORTFOLIO_WORKS` — максимум работ в портфолио дизайнера (по умолчанию `12`).
- `DELETED_MODEL_RETENTION_DAYS` — сколько дней хранить мягко удалённые модели (по умолчанию `30`).
- `MAX_MODEL_SKETCH_MB` — лимит суммарного размера рисунков правок на модель (по умолчанию `25`).
- `MAX_STONES_MB` — лимит файла камней (по умолчанию `100`).
- `MAX_PENDING_UPLOAD_MB` (по умолчанию `250`), `MAX_PENDING_UPLOADS` (`64`), `DIRECT_UPLOAD_TTL_SEC` (`1800`) — лимиты незавершённых presigned-загрузок в S3/R2.
- `MAX_SESSIONS_PER_USER` — активных сессий на пользователя (по умолчанию `50`).
- `MAX_CONCURRENT_MODEL_UPLOADS` — сколько тяжёлых загрузок модели/камней может идти одновременно во всём процессе (по умолчанию `1`; остальные получают `429 too_many_uploads`).
- `SKIP_SHUTDOWN_SAVE=1` — временный флаг только для восстановления БД: не сохранять состояние при SIGTERM, чтобы старый под не перезаписал восстановленные данные; после restore удалите его.
- `BACKUP_S3_PREFIX` — префикс для `npm run backup -- --s3` (по умолчанию `backups/`; каждый запуск добавляет уникальный timestamp).

### Бэкапы

```powershell
# с DATABASE_URL (Postgres) или без него (локальный server/data / JEWELCAST_DATA_DIR)
npm run backup
# то же с выгрузкой в S3/R2: локальная папка backups/jewelcast-<timestamp>,
# объекты в s3://<S3_BUCKET>/backups/<timestamp>/
npm run backup -- --s3
# свой локальный каталог (уникальное имя на каждый запуск)
npm run backup -- --out backups/jewelcast-20261222-120000 --s3
# восстановление локального бэкапа (перезаписывает текущие данные; приложение остановите)
npm run restore -- backups/jewelcast-20261222-120000 --yes
# восстановление из S3/R2 (S3_* должны быть заданы; приложение должно быть остановлено)
npm run restore -- --from-s3 backups/20261222-120000123/ --yes
```

Перед восстановлением **остановите приложение** (или задайте `SKIP_SHUTDOWN_SAVE=1` перед
остановкой, если иначе нельзя), иначе работающий процесс может перезаписать БД своим
состоянием. `restore-db.mjs` проверяет размеры и SHA-256 из `manifest.json` (и `--yes`);
для локального режима `db.json` пишется атомарно. В `manifest.json` (format 2) есть
`sha256` для `state.json`/`db.json` и для каждого файла, а S3-бэкап каждого запуска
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
   (или на `TELEGRAM_WEBHOOK_URL`); для ручной настройки задайте `TELEGRAM_AUTO_WEBHOOK=false`.
4. Дизайнер открывает профиль → «Подключить Telegram» → переходит по ссылке и отправляет боту `/start <код>`.
5. Один аккаунт — один чат; один чат не может быть привязан к двум аккаунтам. `/unlink` отвязывает чат, `/status` показывает состояние.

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
