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
- если `DATABASE_URL` не задан или база недоступна, сервер работает на локальном
  JSON-файле и данные сбрасываются при рестарте.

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
