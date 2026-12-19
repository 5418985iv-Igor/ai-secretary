# Запуск «Мой AI-секретарь» на российском VDS в Docker

Проект подготовлен для запуска в Docker Compose с PostgreSQL 16, серверной авторизацией через **Google OAuth 2.0**, белым списком Gmail-адресов, ролями (`admin` / `user`), журналом действий и безопасными миграциями без потери данных.

## 1. Требования на VDS
- Linux (Ubuntu 22.04/24.04 или Debian 12)
- Установленные Docker и Docker Compose plugin (`docker compose version`)
- Домен, направленный A-записью на IP сервера (для HTTPS — необходимо для Google OAuth, защищённых HttpOnly-cookie, микрофона и геолокации)

## 2. Настройка переменных окружения
Скопируйте шаблон и заполните значения (не добавляйте `.env` в Git):

```bash
cp .env.example .env
nano .env
```

Обязательные переменные:
- `LITELLM_API_KEY` — опциональный ключ доступа к вашему шлюзу LiteLLM / LLM-серверу (Virtual Key или Master Key, **не** ключ OpenAI; если шлюз работает без авторизации по ключу, оставьте пустым)
- `LITELLM_BASE_URL` — базовый адрес LiteLLM / локального LLM-шлюза (по умолчанию `https://ai-gateway.vivonline.ru/v1`)
- `LITELLM_MODEL` — имя модели, зарегистрированной на шлюзе (по умолчанию `deepseek-chat`)
- `POSTGRES_PASSWORD` — надёжный пароль для PostgreSQL
- `APP_URL` — публичный HTTPS-адрес сайта, например `https://brain.example.com` (без `/` на конце)
- `GOOGLE_CLIENT_ID` — OAuth 2.0 Client ID из Google Cloud Console
- `GOOGLE_CLIENT_SECRET` — OAuth 2.0 Client Secret (хранится **только** на сервере)
- `INITIAL_ADMIN_EMAIL` — Gmail-адрес владельца системы (например `owner@gmail.com`), который получит роль `admin` при старте или первом входе через Google
- `DOMAIN` — ваш домен без `https://` (если используете встроенный Caddy)

> Если `INITIAL_ADMIN_EMAIL` не задан, система **не назначает** администратора автоматически и выводит ошибку конфигурации в логи контейнера. При изменении `INITIAL_ADMIN_EMAIL` права ранее назначенных администраторов автоматически **не понижаются**.

## 3. Настройка Google OAuth 2.0
1. Откройте **Google Cloud Console → APIs & Services → Credentials**.
2. Создайте **OAuth 2.0 Client ID** (тип: *Web application*).
3. В **Authorized redirect URIs** добавьте точный адрес:
   ```
   https://brain.example.com/auth/callback
   ```
4. Скопируйте `Client ID` и `Client Secret` в `.env` на сервере:
   - `GOOGLE_CLIENT_ID=...`
   - `GOOGLE_CLIENT_SECRET=...`
5. В **OAuth consent screen** добавьте нужных пользователей (если приложение в режиме *Testing*) или опубликуйте его (*In production*). Доступ внутрь приложения всё равно контролируется **белым списком Gmail** на вашем сервере.

## 4. Запуск и обновление

### Вариант A: С автоматическим HTTPS (Caddy + Let's Encrypt)
```bash
docker compose --profile with-caddy up -d --build
```

### Вариант B: За вашим Nginx / другим прокси
Приложение доступно локально на `127.0.0.1:3000`:
```bash
docker compose up -d --build
```

Пример проксирования в Nginx:
```nginx
location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
}
```

### Обновление существующего сервера (без потери данных)
Перед обновлением рекомендуется сделать резервную копию PostgreSQL:
```bash
docker compose exec postgres pg_dump -U second_brain second_brain > backup-$(date +%F).sql
git pull
# убедитесь, что в .env добавлены GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, INITIAL_ADMIN_EMAIL и APP_URL
docker compose up -d --build
```
При запуске контейнера автоматически выполняется идемпотентная миграция `src/db/migrations/001_auth_rbac.sql`, которая:
- сохраняет все существующие таблицы и данные (`users`, `categories`, `projects`, `notes`, `tasks`, `decisions`, `daily_reviews`);
- добавляет поля `google_sub`, `name`, `avatar_url`, `role`, `is_active`, `last_login_at`;
- создаёт таблицы `allowed_emails`, `user_sessions`, `admin_audit_logs`, `app_config`;
- однократно переносит email существующих пользователей в `allowed_emails`, чтобы никто не потерял доступ;
- применяет `INITIAL_ADMIN_EMAIL` (повышает существующего пользователя до `admin` или добавляет email в белый список с ролью `admin`).

Том `pgdata` сохраняется между перезапусками и обновлениями контейнеров. Сессии хранятся в PostgreSQL, поэтому пользователи не теряют данные и могут безопасно работать после перезапуска Docker.

## 5. Проверка и управление
```bash
# Статус и healthcheck
docker compose ps

# Логи приложения (проверка миграции и INITIAL_ADMIN_EMAIL)
docker compose logs -f app

# Остановка (данные БД сохраняются в volume pgdata)
docker compose down
```

## 6. Резервная копия и восстановление PostgreSQL
```bash
# Бэкап
docker compose exec postgres pg_dump -U second_brain second_brain > backup-$(date +%F).sql

# Восстановление
cat backup-YYYY-MM-DD.sql | docker compose exec -T postgres psql -U second_brain second_brain
```

## 7. Основные API-адреса авторизации и администрирования
- `GET /api/auth/config` — состояние конфигурации Google OAuth (без секретов)
- `GET /api/auth/me` — текущая серверная сессия
- `GET /api/auth/google/url` — ссылка входа Google OAuth 2.0 (PKCE + CSRF state)
- `GET /auth/callback` — серверный обмен кода и проверка Google ID Token (`sub`, `iss`, `aud`, `exp`, `nonce`, `email_verified`)
- `POST /api/auth/logout` — выход и отзыв серверной сессии
- Административные маршруты (строго `requireAuth` + `requireAdmin`, для `user` возвращают `403`):
  - `GET /api/admin/users`
  - `POST /api/admin/allowed-emails`
  - `PUT /api/admin/allowed-emails/:id`
  - `DELETE /api/admin/allowed-emails/:id`
  - `PUT /api/admin/users/:id`
  - `PUT /api/admin/users/:id/role`
  - `PUT /api/admin/users/:id/status`
  - `DELETE /api/admin/users/:id`
  - `GET /api/admin/audit-logs`

## Внешняя база PostgreSQL (опционально)
Если вы используете уже существующий сервер PostgreSQL, укажите в `.env` переменную `DATABASE_URL` (и при необходимости `SQL_SSL=true`).
