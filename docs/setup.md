# Установка и настройка

## Требования

- Node.js 20 или новее (проверялось на 22).
- Токен приложения Exolve нужного стенда. Где его взять: личный кабинет → приложение → «API-ключ» ([инструкция](https://exolve.ru/docs/ru/instructions/getting-api-key/)).

## Установка

Из npm:

```sh
npm install -g exolve-api-mcp
```

Без установки: `npx -y exolve-api-mcp` (так же прописывается в клиенте, см. [Подключение к клиентам](clients.md)).

Из исходников:

```sh
git clone https://github.com/MineevRoman/exolve-api-mcp.git
cd exolve-api-mcp
npm install
npm run build
npm i -g .
```

Проверка после настройки конфига: `exolve-api-mcp status`.

## Конфиг

Файл `~/.exolve-api-mcp.json` (на Windows `C:\Users\<вы>\.exolve-api-mcp.json`). Другой путь задаётся параметром `--config <путь>` или переменной `EXOLVE_API_MCP_CONFIG`. **Конфиг и файлы с токенами никогда не коммитьте.**

```json
{
  "pinned": "test",
  "profiles": {
    "test": {
      "zone": "test",
      "baseUrl": "https://api.example.test",
      "tokenFile": "~/.secrets/exolve-test.jwt"
    },
    "prod": {
      "zone": "prod",
      "baseUrl": "https://api.exolve.ru",
      "tokenFile": "~/.secrets/exolve-prod.jwt",
      "readOnly": true
    }
  }
}
```

| Поле профиля | Назначение |
|---|---|
| `zone` | `test`, `pp` или `prod`. От него зависят [правила защиты](catalog-and-safety.md#правила-защиты). |
| `baseUrl` | Базовый адрес API без завершающего `/`. |
| `tokenFile` | Путь к файлу с токеном приложения (одна строка). `~` раскрывается в домашний каталог. |
| `readOnly` | Только для `prod`. Чтобы разрешить запись, нужно `false` **и** запуск сервера с `EXOLVE_ALLOW_PROD=1`. |
| `appName` | Необязательно. Название приложения для плашки, перекрывает кэш. |

`pinned` — профиль по умолчанию. Если его нет, берётся первый.

## Параметры запуска

| Параметр | Действие |
|---|---|
| `--config <путь>` | Файл конфига. |
| `--profile <имя>` | Профиль на эту сессию вместо `pinned`. |
| `--lock` | Запретить смену профиля инструментом `use_profile`. |

## Команды

| Команда | Что делает |
|---|---|
| `exolve-api-mcp` | Запускает MCP-сервер (stdio). Так его вызывает клиент. |
| `exolve-api-mcp status [--hook]` | Печатает стенд, кастомера и приложение закреплённого профиля; `--hook` — в формате хука Claude Code. |
| `exolve-api-mcp sync-docs` | Скачивает документацию Exolve, см. [Инструменты](tools.md#документация-для-агента). |
| `exolve-api-mcp resolve-names --web-token-file <файл> [--profile <имя>]` | Запоминает названия приложений для плашки, см. ниже. |

## Где что лежит

| Путь | Что это | Кто создаёт |
|---|---|---|
| `~/.exolve-api-mcp.json` | Конфиг: профили, закреплённый профиль | Вы |
| файлы из `tokenFile` | Токены приложений | Вы |
| `~/.exolve-api-mcp/catalog.docs.json` | Документация: методы, параметры, примеры, инструкции | `sync-docs` |
| `~/.exolve-api-mcp/catalog.local.json` | Ваши методы и переопределения риска | Вы (необязательно) |
| `~/.exolve-api-mcp/app-names.json` | Кэш «UUID приложения → название» | `resolve-names` |
| `~/.claude/settings.json` | Хук с плашкой стенда для Claude Code | Вы (необязательно) |
| `~/.codex/config.toml` | Подключение к Codex | Вы |

## Названия приложений

В токене приложения есть только UUID приложения. Название отдаёт `application/v1/GetList`, но лишь по **токену веб-пользователя** (тот, что у личного кабинета). Поэтому название узнаётся один раз и кэшируется:

```sh
exolve-api-mcp resolve-names --profile test --web-token-file ~/.secrets/web-token.txt
```

Веб-токен нигде не сохраняется, файл с ним после выполнения можно удалить. Без кэша плашка покажет «приложение не определено»; можно также задать `appName` в профиле.

## Обновление и удаление

```sh
npm install -g exolve-api-mcp@latest   # обновить, затем перезапустить клиент
exolve-api-mcp sync-docs               # обновить документацию
npm uninstall -g exolve-api-mcp        # удалить; конфиг и ~/.exolve-api-mcp удаляются вручную
```
