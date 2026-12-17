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
