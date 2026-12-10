# Деплой на Render

Приложение задеплоено на бесплатный Render Web Service:

- **URL:** https://jewelcast-web-deploy.onrender.com
- **Клиентская ссылка:** https://jewelcast-web-deploy.onrender.com/#/v/demo-link
- **Render-сервис:** `jewelcast-web-deploy` (Frankfurt, Free)
- **Публичный репозиторий деплоя:** https://github.com/andteypotupchik-ne-bot/jewelcast-web-deploy

## Что важно знать про Free

- инстанс засыпает после ~15 минут простоя; первый запрос после сна идёт до ~50 секунд;
- диск эфемерный: загруженные STL, комментарии и аналитика теряются при рестарте
  или редеплое;
- при старте сервер заново создаёт демо-пользователя, модель и токен `demo-link`;
- для постоянного хранения нужен платный Render-план с persistent disk либо
  внешняя БД/хранилище.

## Как обновить

Код деплоя лежит в ветке `main` репозитория `jewelcast-web-deploy`.
После пуша в неё Render может пересобрать сервис автоматически; если нет —
в дашборде Render: сервис → **Manual Deploy** → **Deploy latest commit**.

Основной репозиторий `fhrest/jewelcast-web` не затрагивается: деплой-копия
опубликована отдельно, чтобы не ломать текущий Netlify-сайт.

## Переменные окружения

- `HOST=0.0.0.0`
- `NODE_VERSION=22`

Render сам передаёт `PORT`; сервер слушает его и раздаёт `dist/` вместе с API.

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
