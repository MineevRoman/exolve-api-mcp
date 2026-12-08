# Подключение к клиентам

После подключения перезапустите клиент и попросите агента: «покажи текущий профиль exolve».

## Claude Code

```sh
claude mcp add --scope user exolve-api -- exolve-api-mcp
# без глобальной установки:
claude mcp add --scope user exolve-api -- npx -y exolve-api-mcp
```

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
