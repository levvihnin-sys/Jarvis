# Telegram-версия «Рядом»

Бот: **@RyadomNow_bot**. Состав:

```
telegram-app/      Mini App (React + Vite) — открывается кнопкой бота или по QR заведения
telegram-worker/   бэкенд на Cloudflare Workers + Durable Objects: Mini App, кабинет, бот, зоны
shared/src/tg.ts   протокол Mini App ↔ Worker (zod-схемы, проверка initData)
```

## Как это работает

1. Человек открывает Mini App (кнопка «Открыть» у бота или QR на столике `t.me/RyadomNow_bot?startapp=v_<id заведения>`).
2. Mini App подключается по WebSocket и передаёт подписанный Telegram `initData`. Worker проверяет подпись токеном бота.
3. Зона определяется Worker'ом:
   * QR заведения → зона этого заведения;
   * иначе — по адресу сети (`CF-Connecting-IP`: IPv4, IPv6 /64); если сеть привязана к заведению — зона заведения;
   * мобильный интернет → зона из одного себя (подключитесь к Wi‑Fi или отсканируйте QR).
4. Человек «отмечается» на выбранное время (по умолчанию 1 час) и может закрыть Mini App — он остаётся виден.
5. «👋 Помахать» — бот присылает уведомление. «Хочу познакомиться» — тайная симпатия; если взаимно,
   бот присылает обоим контакт друг друга, и общение продолжается в обычном Telegram.

Собеседники видят только псевдоним (`pid` = HMAC от Telegram ID) и анкету. Telegram-контакт раскрывается
только при взаимной симпатии.

## VPN и геолокация

В России VPN включён у многих, и тогда адрес сети — это адрес VPN-сервера: по нему «одну Wi‑Fi» не определить,
а через один VPN-сервер выходят тысячи незнакомых людей. Поэтому:

* **VPN распознаётся** по провайдеру адреса (данные Cloudflare: хостинги и дата-центры) — в зоне `vpnSuspected: true`,
  Mini App показывает подсказку: отключить VPN, **отсканировать QR** (встроенный сканер Telegram) или
  **включить поиск по геолокации** (настройка в «Я», по умолчанию выключена).
* **VPN или мобильный интернет + геолокация**: подтверждённое заведение ближе 100 м → его зона (вместе с гостями,
  пришедшими по Wi‑Fi и QR); иначе зона «рядом с вами» — видны люди ближе 150 м. Точка огрубляется до 50 м на устройстве.
* **VPN без геолокации** — человек один в зоне (не смешивается с незнакомцами).
* **Без VPN** геолокация не используется — решает Wi‑Fi сеть.

Название Wi‑Fi сети веб-приложениям (и Mini App) недоступно. В Android-приложении телефон отправляет хэш точки доступа
(BSSID без последнего байта) — телефоны у одного роутера находят друг друга и с VPN.

## Контракт API

Все сообщения — `shared/src/tg.ts`.

### WebSocket

```
wss://<host>/api/tg/ws?initData=<urlencoded initData>&net=<wifi|cellular|unknown>[&qr=<venueId>]
```

Браузер не видит HTTP-статус неудачного апгрейда, поэтому сервер всегда принимает соединение и при отказе
присылает `{t:'error'}` и закрывает его с кодом: `4401` — неверный или просроченный (старше 24 ч) initData,
`4403` — временный бан, `4404` — неизвестное заведение в `qr`, `4409` — приложение открыто в другом месте.

Клиент сначала шлёт `hello` (профиль, уведомления, минуты отметки, локальный список блокировок),
сервер отвечает `welcome` (зона, люди, `me`). Дальше `update`, `leave`, `like`, `wave`, `block`, `report`, `ping`.
Сервер шлёт `peer`, `peer_left`, `peers`, `zone`, `me`, `wave`, `match`, `left`, `error`, `pong`.

### HTTP

| Метод | Путь | Заголовок | Ответ |
|---|---|---|---|
| GET | `/api/tg/config` | — | `{ botUsername }` |
| GET | `/api/tg/map?bbox=minLon,minLat,maxLon,maxLat` | `X-Init-Data` | `TgMapResponse` (людей видно, только если вы сами на карте) |
| PUT | `/api/tg/map/location` | `X-Init-Data` | `204`; тело `{lat, lon, precision}` — огрублено на клиенте, сервер огрубляет повторно; живёт 30 минут |
| DELETE | `/api/tg/map/location` | `X-Init-Data` | `204` |
| GET | `/api/venues/:id` | — | `PublicVenue` |
| GET | `/api/venues?bbox=…` | — | `{ venues }` |
| POST | `/api/auth/telegram` | — | `AuthResponse` по `{ initData }` — вход владельца заведения в кабинет |

Кабинет (`/cabinet/`) использует те же `/api/cabinet/*`, что и Node-сервер (`docs/API.md`), но вход — только через Telegram.

### Бот

* `/start` — приветствие и кнопка открытия Mini App;
* `/cabinet` — кабинет заведения (Mini App на `/cabinet/`);
* `/leave` — снять свою отметку;
* `/help`, `/privacy`.

Уведомления: «👋 Вам помахали…», «💫 Взаимно!» с контактом. Только если человек не выключил их в настройках.

## Развёртывание на Cloudflare (≈10 минут, бесплатный план)

Durable Objects на бесплатном плане работают с SQLite-хранилищем — так они и объявлены (`new_sqlite_classes`).

1. Зарегистрируйтесь на <https://dash.cloudflare.com> (бесплатно).
2. **Workers & Pages → Create → Import a repository** → GitHub → `levvihnin-sys/Jarvis`.
3. Настройки проекта:
   * **Project name**: `ryadom-tg` (должно совпадать с `name` в `telegram-worker/wrangler.jsonc`);
   * **Branch**: `ccr-3fc03e42-ekuw1y`;
   * **Root directory**: `/` (корень репозитория);
   * **Build command**:
     ```
     npx -y npm@11 ci --workspace=@ryadom/shared --workspace=@ryadom/telegram-app --workspace=@ryadom/venue-dashboard --workspace=@ryadom/telegram-worker --include-workspace-root && npm run build -w @ryadom/telegram-worker
     ```
   * **Deploy command**: `npx wrangler deploy --config telegram-worker/wrangler.jsonc`;
   * **Build variables**: `NODE_VERSION` = `22`.
4. **Deploy**. Адрес будет вида `https://ryadom-tg.<ваш-поддомен>.workers.dev`.
5. Worker → **Settings → Variables and Secrets** → добавьте три значения типа **Secret**:
   | Имя | Значение |
   |---|---|
   | `TELEGRAM_BOT_TOKEN` | токен от @BotFather |
   | `WEBHOOK_SECRET` | длинная случайная строка (латиница и цифры) |
   | `ZONE_SECRET` | другая длинная случайная строка |
6. Откройте один раз в браузере: `https://ryadom-tg.<…>.workers.dev/api/tg/setup?key=<WEBHOOK_SECRET>` — должно прийти
   `"ok": true`. Это подключит webhook бота, команды и кнопку «Открыть».
7. В @BotFather: `/mybots` → @RyadomNow_bot → **Bot Settings → Configure Mini App → Enable Mini App** → URL
   `https://ryadom-tg.<…>.workers.dev`. Это нужно для ссылок `t.me/RyadomNow_bot?startapp=…` (QR-коды заведений).
8. Проверьте: напишите боту `/start` → «Открыть «Рядом»». С двух телефонов в одной Wi‑Fi вы должны увидеть друг друга.

Кабинет заведения: боту `/cabinet` → «Открыть кабинет» (вход по Telegram, без пароля).
Вкладка **QR для столиков** — готовый к печати код.

## Локальная разработка

```bash
npm run build -w @ryadom/telegram-worker   # собрать Mini App и кабинет в telegram-worker/public
npm run dev -w @ryadom/telegram-worker     # wrangler dev на http://localhost:8787 (нужен .dev.vars с секретами)
npm test -w @ryadom/telegram-worker        # интеграционные тесты: настоящий workerd + поддельный Bot API
```

`.dev.vars` для локального запуска (не коммитится):

```
TELEGRAM_BOT_TOKEN=000:test
WEBHOOK_SECRET=dev-secret
ZONE_SECRET=dev-zone-secret
DEV_IP_HEADER=x-test-ip
```

## Прямой деплой из командной строки

Если Git-интеграция Cloudflare не нужна, можно задеплоить с машины разработчика:

```bash
export CLOUDFLARE_API_TOKEN=…          # токен с правами «Edit Cloudflare Workers»
export CLOUDFLARE_ACCOUNT_ID=…
npm run deploy -w @ryadom/telegram-worker          # обычный вариант: статика через Workers Static Assets
npm run deploy:direct -w @ryadom/telegram-worker   # статика встроена в код Worker'а (wrangler.embedded.jsonc)
```

`deploy:direct` нужен там, где загрузка статики через API недоступна (например, за прокси, который
подменяет заголовок `Authorization`). Встроенная статика (~1,3 МБ, ~0,5 МБ в gzip) обслуживается самим Worker'ом.

Текущий стенд: **https://ryadom-tg.myplace.workers.dev**.

## Модерация заведений

Чтобы мошенник не мог создать фейковое заведение или выдать себя за чужое кафе:

* **Новое заведение — «На проверке»** и полностью скрыто от гостей (нет на карте, в шапке зоны, QR не работает),
  пока администратор его не подтвердит.
* **Реквизиты обязательны**: ИНН (проверяется контрольная сумма) и телефон заведения. Гости их не видят.
* **Повторная проверка** при изменении названия, категории, адреса, точки на карте или ИНН у подтверждённого заведения.
  Исправленное после отказа заведение тоже уходит на проверку.
* **Wi‑Fi — только текущая сеть**: владелец может привязать только сеть, к которой подключён сейчас.
  Ручной ввод IP доступен лишь администратору — иначе можно было бы подменить название чужого кафе у его гостей.
* **Жалобы гостей** («Пожаловаться на заведение» в Mini App): после `VENUE_REPORT_THRESHOLD` (по умолчанию 3) разных
  жалоб заведение скрывается до повторной проверки, администраторам приходит уведомление.

### Владелец и администраторы

* **Владелец** — секрет Worker'а `OWNER_USERNAME` (username без @) или `OWNER_TG_ID`. При первом появлении владельца
  его Telegram ID закрепляется навсегда: смена username ничего не меняет, а новый человек со старым username прав не получит.
  Проверка: боту `/whoami` → «Роль: 👑 владелец».
* **Права администраторов**: проверять заявки (`venues.review`), блокировать заведения (`venues.suspend`),
  снимать баны пользователей (`users.bans`). Готовые роли: «Модератор» (заявки) и «Старший модератор» (всё).
  Управлять командой может только владелец.
* **Назначение**: админка → «Команда» → роль → «Создать ссылку» → отправить человеку. Ссылка
  `t.me/RyadomNow_bot?start=adm_<код>` одноразовая и действует 24 часа; бот выдаёт права и сообщает владельцу.
* **Новая заявка** → карточка в боте владельцу и всем с правом проверки: название, адрес со ссылкой на карту, ИНН со ссылкой
  на проверку, телефон, владелец, город и провайдер, откуда подана заявка и привязан Wi‑Fi. Кнопки «✅ Подтвердить» и
  «❌ Отклонить» (с причиной); владелец заведения получает уведомление.
* `/admin` — админка в кабинете (`/cabinet/#/admin`): «Заявки», «Команда», «Баны» — по правам.
* API: `GET /api/admin/venues[?status=]`, `GET /api/admin/venues/:id`, `POST /api/admin/venues/:id/status`,
  `GET /api/admin/team`, `POST /api/admin/invites`, `DELETE /api/admin/invites/:code`, `PUT|DELETE /api/admin/team/:tgId`,
  `GET /api/admin/bans`, `DELETE /api/admin/bans/:tgId`.

