# Обновление сайта на VPS

Этот проект уже настроен на VPS как `systemd`-сервис:

- проект: `/home/ubuntu/cloud-bridge-site`
- сервис: `cloud-bridge-site`

## Что нельзя трогать при обновлениях

На сервере есть рабочие данные, которые не должны затираться:

- `.env`
- `data/site-config.json`
- `data/leads-excel.csv`
- `data/support-chats.json`
- `uploads/`

Они не должны обновляться из GitHub.

## Обязательные переменные безопасности

В production `.env` должны быть заданы разные длинные секреты:

```bash
NODE_ENV=production
PUBLIC_BASE_URL=https://oblmost.ru
ALLOWED_HOSTS=oblmost.ru,www.oblmost.ru
ADMIN_PASSWORD=...
ADMIN_SESSION_SECRET=... # 32+ случайных символа
FILE_LINK_SECRET=...     # 32+ случайных символа, не равен паролю админки
```

Если `NODE_ENV=production`, сервер не запустится с пустыми или слабыми secret-значениями.

## Безопасный способ обновления

На VPS используйте скрипт:

```bash
cd /home/ubuntu/cloud-bridge-site
./scripts/deploy-update.sh
```

Что делает скрипт:

1. Проверяет текущую ветку и забирает свежий `origin/main`
2. Делает только `fast-forward` обновление
3. Ставит production-зависимости через `npm ci --omit=dev`
4. Запускает `npm audit --omit=dev`
5. Запускает `npm run check`
6. Перезапускает `cloud-bridge-site`
7. Показывает статус сервиса

## Если нужно выполнить вручную

```bash
cd /home/ubuntu/cloud-bridge-site
git pull --ff-only origin main
npm ci --omit=dev
npm audit --omit=dev
npm run check
sudo systemctl restart cloud-bridge-site
sudo systemctl status cloud-bridge-site --no-pager --full
```

## Полезные команды

Логи приложения:

```bash
sudo journalctl -u cloud-bridge-site -n 100 --no-pager
```

Перезапуск nginx:

```bash
sudo systemctl reload nginx
sudo nginx -t
```

## Чат поддержки через Telegram

Для виджета поддержки нужны переменные в `.env`:

```bash
TELEGRAM_BOT_TOKEN=...
SUPPORT_TELEGRAM_CHAT_ID=...
SUPPORT_TELEGRAM_WEBHOOK_SECRET=long-random-secret
SUPPORT_TELEGRAM_SECRET_TOKEN=another-long-random-secret
```

`SUPPORT_TELEGRAM_CHAT_ID` можно не указывать, если менеджерский чат тот же, что и
`TELEGRAM_CHAT_ID`.

После изменения `.env` перезапустите сервис и установите webhook:

```bash
sudo systemctl restart cloud-bridge-site
set -a
source .env
set +a
curl "https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/setWebhook?url=https://oblmost.ru/api/support-chat/telegram/${SUPPORT_TELEGRAM_WEBHOOK_SECRET}"
```

Если задан `SUPPORT_TELEGRAM_SECRET_TOKEN`, устанавливайте webhook с `secret_token`:

```bash
curl --get "https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/setWebhook" \
  --data-urlencode "url=https://oblmost.ru/api/support-chat/telegram/${SUPPORT_TELEGRAM_WEBHOOK_SECRET}" \
  --data-urlencode "secret_token=${SUPPORT_TELEGRAM_SECRET_TOKEN}"
```

Менеджер отвечает клиенту командой:

```text
/reply CB-XXXXXXXX текст ответа
```

или обычным ответом в Telegram на уведомление по чату.

После решения вопроса менеджер может завершить диалог:

```text
/close CB-XXXXXXXX
```

Клиент также может завершить диалог кнопкой в виджете. После завершения новый вопрос
создаст новый чат с новым номером.

## Важное правило

Не используйте на сервере:

- `git reset --hard`
- `git clean -fd`
- `git checkout -- .`

если не уверены, что не удалите рабочие файлы заказчика.
