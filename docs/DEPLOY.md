# Деплой на Render

Приложение задеплоено на бесплатный Render Web Service:

- **URL:** https://jewelcast-web-deploy.onrender.com
- **Клиентская ссылка:** https://jewelcast-web-deploy.onrender.com/#/v/demo-link
- **Render-сервис:** `jewelcast-web-deploy` (Frankfurt, Free)
- **Публичный репозиторий деплоя:** https://github.com/andteypotupchik-ne-bot/jewelcast-web-deploy

## Что важно знать про Free

- инстанс засыпает после ~15 минут простоя; первый запрос после сна идёт до
  ~50 секунд. GitHub Actions `keepalive.yml` пингует сайт каждые 5 минут;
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
После пуша в неё Render может пересобрать сервис автоматически; если нет —
в дашборде Render: сервис → **Manual Deploy** → **Deploy latest commit**.

Основной репозиторий `fhrest/jewelcast-web` не затрагивается: деплой-копия
опубликована отдельно, чтобы не ломать текущий Netlify-сайт.

## Переменные окружения

- `HOST=0.0.0.0`
- `NODE_VERSION=22`
- `DATABASE_URL` — строка подключения Render Postgres (External Database URL)
- `DATABASE_SSL=true` — для внешнего Render Postgres
- `DATABASE_SSL_REJECT_UNAUTHORIZED=false` — только если сертификат БД не проходит проверку (по умолчанию проверяется)
- `TELEGRAM_BOT_TOKEN` — токен Telegram-бота от @BotFather (уведомления о новых правках)
- `TELEGRAM_BOT_USERNAME` — необязательно, username бота без `@` (иначе берётся из `getMe`)
- `APP_URL` — публичный URL приложения (для ссылок и вебхука; на Render также используется `RENDER_EXTERNAL_URL`)
- `TELEGRAM_WEBHOOK_SECRET` — необязательно, секрет проверки вебхука (если не задан, генерируется на старте)
- `TELEGRAM_AUTO_WEBHOOK=false` — отключить автоматический `setWebhook` при старте
- `NOTIFY_WEBHOOK_URL` — необязательный внешний webhook для событий `comment.created`
- `NOTIFY_WEBHOOK_SECRET` — необязательный секрет в заголовке `x-jewelcast-secret`
- `MAX_MODELS_PER_USER` — максимум активных моделей на аккаунт (по умолчанию `100`)
- `MAX_USER_STORAGE_MB` — лимит суммарного размера активных моделей на аккаунт в МБ (по умолчанию `500`)
- `MAX_COMMENTS_PER_MODEL` — лимит правок у одной модели (по умолчанию `2000`)
- `JEWELCAST_DATA_DIR` — каталог локального JSON и кэша файлов (по умолчанию `server/data`)
- `TRUST_PROXY=0` — отключить доверие `X-Forwarded-For` (в production/Render включено по умолчанию)
- `RESEND_API_KEY` и `EMAIL_FROM` — отправка писем (подтверждение email, сброс пароля) через Resend; без них в production письма не отправляются, а API восстановления отвечает `503`
- `EMAIL_DEV_MODE=1` — печатать письма в лог сервера (локальная разработка; в production не используйте)
- `SUPPORT_EMAIL` — контактный email, который показывается на страницах политики и условий
- `DELETED_MODEL_RETENTION_DAYS` — сколько дней хранить мягко удалённые модели (по умолчанию `30`)
- `S3_BUCKET`, `S3_ENDPOINT`, `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_FORCE_PATH_STYLE`, `S3_KEY_PREFIX` — S3-совместимое хранилище для STL (Cloudflare R2, Timeweb S3, AWS S3, MinIO). Если заданы, новые файлы пишутся в S3, а браузер загружает их напрямую по presigned PUT (`POST /api/uploads/presign`, до 150 МБ на файл); старые файлы из Postgres/локального кэша читаются как fallback. На бакете нужен CORS: `AllowedOrigins: ["<ваш APP_URL>"]`, `AllowedMethods: ["PUT"]`, `AllowedHeaders: ["Content-Type"]`; CSP автоматически разрешает `connect-src` к origin из `S3_ENDPOINT`
- `SENTRY_DSN`, `SENTRY_ENVIRONMENT`, `SENTRY_TRACES_SAMPLE_RATE` — опциональная отправка ошибок сервера в Sentry (без DSN ничего не подключается)
- `METRICS_TOKEN` — включает `GET /api/metrics` (заголовок `Authorization: Bearer <токен>`); без токена эндпоинт отдаёт 404
- `LOG_REQUESTS=1` — логировать все API-запросы (по умолчанию только ошибки, медленные > 1.5 с и изменяющие запросы)
- `TRUST_PROXY=0` — отключить доверие `X-Forwarded-For` (в production/Render включено по умолчанию)

### Бэкапы

```powershell
# с DATABASE_URL (Postgres) или без него (локальный server/data)
npm run backup
# то же, но с выгрузкой в S3/R2 (S3_BUCKET, S3_ENDPOINT, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY)
npm run backup -- --out backups/run --s3
# восстановление (перезаписывает текущие данные)
npm run restore -- backups/jewelcast-ГГГГММДД-ЧЧММСС --yes
# восстановление из S3/R2 (S3_* должны быть заданы; удобно запускать внутри сети хостинга)
npm run restore -- --from-s3 backups/jewelcast-ГГГГММДД-ЧЧММСС --yes
```

Есть GitHub Actions `backup.yml` (ежедневно в 03:00 UTC): если в секретах репозитория заданы
`DATABASE_URL`, `S3_BUCKET` и S3-ключи, бэкап уходит в `s3://<bucket>/backups/<timestamp>/`
(артефакты в репозиторий не кладутся). Для прода настройте регулярный запуск и храните
копии вне сервера. Бесплатный Render Postgres живёт 30 дней и не имеет встроенных бэкапов —
для прода нужен платный план с PITR или другой провайдер.

### Docker и переезд с Render

В репозитории есть `Dockerfile`, `docker-compose.yml` (app + Postgres), `.env.example`.
Локально/на VPS:

```bash
cp .env.example .env   # заполнить POSTGRES_PASSWORD и нужные ключи
docker compose up -d --build
```

Сравнение альтернатив Render (Northflank, Railway, Fly.io, Amvera, Timeweb, VPS) и план
переезда — в [`RENDER_ALTERNATIVES.md`](RENDER_ALTERNATIVES.md).

### Telegram-бот

1. Создайте бота у @BotFather и получите токен.
2. Добавьте `TELEGRAM_BOT_TOKEN` в Environment сервиса Render (и при необходимости `TELEGRAM_WEBHOOK_SECRET` со случайной строкой).
3. Передеплойте сервис — сервер сам вызовет `setWebhook` на `APP_URL/api/telegram/webhook`.
4. Дизайнер открывает профиль → «Подключить Telegram» → переходит по ссылке и отправляет боту `/start <код>`.
5. Один аккаунт — один чат; один чат не может быть привязан к двум аккаунтам. `/unlink` отвязывает чат, `/status` показывает состояние.

Render сам передаёт `PORT`; сервер слушает его и раздаёт `dist/` вместе с API.
Без `DATABASE_URL` приложение работает на локальном `server/data/db.json`.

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
