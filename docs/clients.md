# Подключение к клиентам

После подключения перезапустите клиент и попросите агента: «покажи текущий профиль exolve».

## Claude Code

```sh
claude mcp add --scope user exolve-api -- exolve-api-mcp
# без глобальной установки:
claude mcp add --scope user exolve-api -- npx -y exolve-api-mcp
```

Если нужны переменные окружения, имя сервера пишется **до** `-e`: параметр `-e` принимает несколько значений и иначе «съест» имя.

```sh
claude mcp add --scope user exolve-api -e EXOLVE_ALLOW_PROD=1 -- exolve-api-mcp
```

Для внутреннего стенда с самоподписанным сертификатом удобнее задать `caFile` в профиле, чем `NODE_EXTRA_CA_CERTS` в каждом клиенте: см. [Установка и настройка](setup.md#конфиг).

Чтобы стенд был виден при старте сессии, добавьте хук в `~/.claude/settings.json`:

```json
{
  "hooks": {
    "SessionStart": [
      { "hooks": [ { "type": "command", "command": "exolve-api-mcp status --hook" } ] }
    ]
  }
}
```

Хук выводит строку вида `exolve-api-mcp: стенд TEST · customer 123 · MyApp`; Claude Code показывает её пользователю напрямую, без участия агента. Для `prod` строка начинается с `⚠` и содержит режим («только чтение» или «ЗАПИСЬ РАЗРЕШЕНА»).

## Codex

`~/.codex/config.toml`:

```toml
[mcp_servers.exolve-api]
command = "exolve-api-mcp"
# без глобальной установки:
# command = "npx"
# args = ["-y", "exolve-api-mcp"]
```

Добавьте в `AGENTS.md`:

> Перед первым вызовом exolve-api вызови `current_profile` и назови пользователю стенд и customer. Перед каждым платным вызовом повтори их в вопросе на подтверждение.

Хука со стартовым сообщением в Codex может не быть (зависит от версии), но плашка в начале каждого ответа инструмента остаётся.

## Другие клиенты MCP

Сервер работает по stdio: команда `exolve-api-mcp` (или `npx -y exolve-api-mcp`), без аргументов. Параметры запуска — в [Установке и настройке](setup.md#параметры-запуска).

Некоторые клиенты запускают сервер с урезанным окружением. Например, клиент из MCP SDK по умолчанию не передаёт `NODE_EXTRA_CA_CERTS`. Ещё одна причина пользоваться `caFile`.

## Работа с продом

Для сессии, где нужен только прод, запускайте отдельный экземпляр, который нельзя переключить:

```sh
claude mcp add --scope user exolve-prod -- exolve-api-mcp --profile prod --lock
```
