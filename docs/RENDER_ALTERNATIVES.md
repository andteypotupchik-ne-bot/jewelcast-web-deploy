# Замена Render: сравнение хостингов и план переезда

Дата: 20.12.2026. Цены и лимиты взяты с официальных страниц провайдеров (ссылки ниже);
они меняются, перед оплатой проверяйте актуальные условия и регион.

## Итог: выбран Northflank Sandbox + Cloudflare R2 (переезд выполнен 20.12.2026)

- **Приложение:** https://p01--jewelcast-web--7gtw4fb4c5f8.code.run (Northflank, Free Sandbox: `nf-compute-20` 0.2 vCPU / 512 МБ, always-on, авто-деплой из `main` через Dockerfile).
- **База:** Northflank addon `jewelcast-db`, PostgreSQL 17, 6 ГБ NVMe, приватная сеть; состояние и файлы перенесены с Render через `npm run backup` + `restore-db.mjs --from-s3`; настроен недельный snapshot-бэкап (120 дней хранения).
- **Файлы:** Cloudflare R2, бакет `jewelcast-files`, 10 ГБ free-tier, zero egress, CORS только для домена приложения и localhost; прямая загрузка STL из браузера по presigned PUT проверена на проде.
- **Стоимость:** $0 в рамках Sandbox-лимитов (нужна карта для верификации); R2 $0 в рамках 10 ГБ.
- **Render:** веб-сервис Suspended, Postgres оставлен холодным резервом; старый `keepalive.yml` удалён.
- **Почта:** временно заглушка (`EMAIL_ENABLED=false`): Resend-ключ и тестовый `EMAIL_FROM` сохранены, но письма не отправляются; на странице входа показывается «сервис писем настраивается». На неделе нужно купить домен, подтвердить его в Resend и включить почту (убрать `EMAIL_ENABLED=false`). Telegram-бот `@jewelcast_bot` работает.
- **Осталось подключить:** домен для почты, при желании `SENTRY_DSN` и `METRICS_TOKEN`.

## Почему текущий Render Free — временное решение

- веб-сервис на Free засыпает после ~15 минут простоя, первый запрос ждёт до ~50 секунд;
- 512 МБ RAM — загрузка STL через base64 в JSON может упираться в память;
- бесплатный Render Postgres живёт **30 дней**, объём ~1 ГБ и без бэкапов (см. `docs/DEPLOY.md`);
- Hobby-план Render: 5 ГБ трафика в месяц, далее $0.15/ГБ — для раздачи STL это важно;
- данные физически в Европе/США — для российских клиентов и 152-ФЗ может понадобиться
  российская площадка.

## Что уже сделано в коде для переносимости

- **S3/R2 для файлов**: задайте `S3_BUCKET`, `S3_ENDPOINT`, `S3_REGION`,
  `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` — новые STL пишутся в объектное хранилище,
  а браузер загружает их напрямую в S3 по presigned PUT (сервер проверяет размер и сигнатуру);
  старые файлы из Postgres читаются как fallback (`server/s3.js`, `server/files.js`).
- **Sentry** (опционально): `SENTRY_DSN` — ошибки сервера уходят в Sentry.
- **Метрики**: `METRICS_TOKEN` + `GET /api/metrics` (запросы, ошибки, SSE-подключения,
  память, хранилище); `GET /api/health` проверяет БД и показывает тип файлового бэкенда.
- **Бэкапы**: `npm run backup -- --s3` выгружает состояние и файлы в S3/R2; есть
  GitHub Actions `backup.yml` (по расписанию, если заданы секреты).
- **Docker**: `Dockerfile`, `.dockerignore`, `docker-compose.yml` (app + Postgres),
  `.env.example` — можно деплоить на любой PaaS с Docker, Fly.io, Northflank, Amvera,
  Timeweb или собственный VPS.

## Сравнение вариантов

| Вариант | Цена для этого проекта | Плюсы | Минусы |
|---|---|---|---|
| **Render (как есть)** | $0, но 30 дней БД и сон; платно: web 512 МБ **$7/мес** + Postgres 256 МБ **$6/мес** = **$13/мес** + 5 ГБ трафика, далее $0.15/ГБ | Ничего не менять, `render.yaml` уже есть | Free Postgres умирает через 30 дней; сон; 512 МБ RAM; трафик платный |
| **Northflank (Sandbox Free)** | **$0** в рамках Sandbox: 2 сервиса, 2 job, 1 БД, до **$20/мес** ресурсов, always-on | Нет сна, есть БД и бэкапы, custom domains, Docker/Git; для 1 app + 1 Postgres хватает с запасом | Нужна карта для верификации; сверх $20 — pay-as-you-go ($0.01667/vCPU·ч, $0.00833/ГБ·ч); нет бесплатного Redis |
| **Railway Hobby** | **$5/мес** (включено $5 usage; Express + Postgres в примере Railway ≈ $2.12) | Always-on на Hobby, простой деплой из GitHub/Docker, one-click Postgres, 2 домена, per-second billing | На Free сервисы засыпают (5–10 мин) и 0.5 ГБ RAM; managed БД — только с Hobby; egress $0.05/ГБ |
| **Fly.io** | ≈ **$9.4/мес**: app 512 МБ shared-cpu-1x $3.69 + 10 ГБ volume $1.50 + Managed Postgres Developer $4 | Docker, регион Frankfurt, «плати за секунды», авто-стоп; free $5/мес с картой | Managed Postgres Developer до 5 ГБ/20 соединений и без встроенных длительных бэкапов (Basic $38/мес); нужен Docker-деплой и понимание CLI |
| **Amvera (РФ)** | Приложение «Начальный» **290 ₽/мес** (0.5 ГБ RAM, 5 ГБ) + PostgreSQL «Начальный» **290 ₽/мес** + диск 18 ₽/ГБ ≈ **580–650 ₽/мес** | Российская компания, оплата картами РФ/СБП, 152-ФЗ, PITR 7 дней, GitHub-деплой Node | Меньше RAM на дешёвом тарифе; цены в рублях; возможен холодный старт? Нет, always-on |
| **Timeweb Cloud (РФ)** | App Platform (Docker/Compose от 1 ₽ на старте, зависит от конфигурации) + PostgreSQL DBaaS + S3; VPS от **1 920 ₽/мес** | 152-ФЗ, дата-центры в РФ/ЕС, S3, DBaaS, VPS, GitHub-деплой и Docker Compose | Сложнее выбрать тариф; итоговая цена зависит от конфигурации; поддержка и документация менее «zero-config», чем Render |
| **Koyeb** | Pro **$29/мес** + compute; Postgres от **$29.76/мес** | Хороший EU-регион, масштабирование | Бесплатного compute фактически нет (Free 5 ч/мес Postgres), дорого для пет-проекта |
| **VPS + docker-compose** (Hetzner/Timeweb) | от ~€4–9/мес (Hetzner CX/CPX) или от 1 920 ₽/мес (Timeweb) | Полный контроль, фиксированная цена, любые БД/Redis/бэкапы | Нужно самому ставить TLS (Caddy/Traefik), обновления, мониторинг, бэкапы |

Источники: [Render Pricing](https://render.com/pricing), [Railway Pricing](https://railway.com/pricing),
[Fly.io Pricing](https://fly.io/docs/about/pricing/), [Northflank Pricing](https://northflank.com/pricing),
[Koyeb Pricing](https://www.koyeb.com/pricing), [Amvera Тарифы](https://amvera.ru/pricing),
[Timeweb Cloud VPS](https://timeweb.cloud/services/vds-vps), [Timeweb App Platform](https://timeweb.cloud/services/apps),
[Cloudflare R2 Pricing](https://developers.cloudflare.com/r2/pricing/).

### Про объектное хранилище и почту

- **Cloudflare R2**: 10 ГБ-мес бесплатно, 1 млн Class A и 10 млн Class B операций в месяц,
  исходящий трафик бесплатный; с 01.01.2027 хранение $0.0185/ГБ-мес (для новых подписок).
  Отлично подходит под `S3_*` настройки JewelCast — трафик STL клиентам не тарифицируется.
- **Timeweb S3 / Amvera S3 / AWS S3 / MinIO** — то же API, можно использовать любой
  S3-совместимый бакет (в `server/s3.js` уже поддержаны кастомный endpoint и path-style).
- **Resend** — письма (подтверждение email, сброс пароля, уведомления о правках).
- **Sentry** — ошибки; в коде уже есть опциональная интеграция по `SENTRY_DSN`.

## Рекомендации

1. **Быстро и бесплатно, без сна — Northflank Sandbox.** Один web-сервис (Dockerfile из
   репозитория) + один managed Postgres, always-on, до $20/мес ресурсов, бэкапы БД.
   Файлы — в R2 (10 ГБ бесплатно). Подходит, если есть карта для верификации.
2. **Проще всего и предсказуемо — Railway Hobby ($5/мес).** Деплой из GitHub, Postgres
   в один клик, всегда работает, usage Express+Postgres укладывается во включённые $5.
   Файлы — в R2, чтобы не платить за egress и не раздувать базу.
3. **Если аудитория и юрлицо в РФ — Amvera (≈600 ₽/мес) или Timeweb Cloud.**
   Российские платежи, 152-ФЗ, PITR у Amvera; файлы — в Timeweb S3 или R2 (если
   допустимо хранение файлов за рубежом; для строгого 152-ФЗ — Timeweb S3).
4. **Максимальный контроль и минимум сюрпризов — VPS + `docker-compose.yml`**
   (Hetzner/Timeweb) с Caddy/Traefik для HTTPS и `npm run backup -- --s3` в R2.
   Фиксированная цена, но обновления и мониторинг — на вас.
5. **Остаться на Render, но убрать риски** — перейти на платные web 512 МБ ($7) +
   Postgres ($6) = $13/мес, вынести файлы в R2, оставить `npm run backup`. Самый быстрый
   путь, но дороже альтернатив и без российского присутствия.

## План переезда (пример для Northflank/Railway/Fly/Amvera)

1. **Сделать бэкап текущей базы**: `DATABASE_URL=... npm run backup -- --out backups/before-move --s3`
   (или без `--s3`, затем вручную скопировать папку).
2. **Создать Postgres** у нового провайдера и **S3-бакет** (R2/Timeweb S3), завести ключи.
3. **Задеплоить приложение** из ветки `render-deploy` (содержит `Dockerfile`):
   - build command: `npm ci && npm run build` (или Dockerfile);
   - start command: `npm start`;
   - health check: `/api/health`;
   - порт из `PORT` (по умолчанию 3001).
4. **Задать переменные окружения** (см. `.env.example`): `APP_URL` (новый домен),
   `DATABASE_URL`, `DATABASE_SSL`, `S3_*`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`,
   `RESEND_API_KEY`, `EMAIL_FROM`, `SUPPORT_EMAIL`, `SENTRY_DSN`, `METRICS_TOKEN`.
   Для Postgres на том же частном хосте (docker-compose) — `DATABASE_SSL=false`.
5. **Восстановить данные**: `DATABASE_URL=<новый> npm run restore -- backups/before-move --yes`
   (файлы из `files/` загрузятся в `jewelcast_files`; новые загрузки после переезда пойдут в S3,
   а старые будут читаться из Postgres как fallback — можно затем разово перенести файлы в S3,
   скачав их через `ensureLocalFile`/`npm run backup`).
6. **Проверить**: `/api/health` (`db: ok`, `files: s3|postgres`), `/api/config`, вход демо,
   публичная ссылка `/#/v/demo-link`, скачивание STL, SSE, отправка тестового письма,
   метрики `/api/metrics` с токеном.
7. **Переключить Telegram webhook**: при старте сервер сам вызовет `setWebhook` на новый
   `APP_URL` (или задайте `TELEGRAM_WEBHOOK_URL`).
8. **Обновить DNS/домен** и `keepalive.yml` (если новый провайдер не требует пингов —
   вообще убрать пинги; на Northflank/Railway Hobby/Fly сервис не засыпает).
9. **Настроить бэкапы**: секреты `DATABASE_URL`, `S3_BUCKET`, `S3_*` в GitHub Actions для
   `backup.yml` (или cron на VPS).
10. **Удалить старый сервис Render** после нескольких дней стабильной работы.

## Что учесть по данным

- Сейчас состояние всё ещё хранится одним JSONB-снимком + файлы в `jewelcast_files`/S3.
  При росте числа моделей и комментариев стоит перейти на нормализованные таблицы
  (миграции) и пагинацию — это следующий архитектурный шаг, не зависящий от провайдера.
- При переезде в РФ по 152-ФЗ: персональные данные (email, имена, комментарии) должны
  оказаться в российской БД (Timeweb/Amvera), а файлы — в российском S3; Telegram и
  Resend/Sentry — иностранные получатели, для них нужно отдельно оценить согласия.
