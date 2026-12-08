# Разработка

```sh
npm install
npm run build   # tsc → dist/
npm test        # сборка и юнит-тесты (node --test)
```

## Структура

| Файл | Что внутри |
|---|---|
| `src/core.ts` | Профили, токены, плашки, каталог, защита, сборка запроса |
| `src/docs.ts` | Обход и разбор документации exolve.ru |
| `src/index.ts` | MCP-сервер и CLI (`status`, `resolve-names`, `sync-docs`) |
| `src/*.test.ts` | Тесты |
| `catalog.public.json` | Ручная разметка публичных методов |

## Выпуск версии

1. Поднимите версию в `package.json` и `VERSION` в `src/index.ts`.
2. `npm test`.
3. Закоммитьте и запушьте.
4. `npm publish --access public --auth-type=web` и подтвердите вход в браузере. Перед публикацией тесты запускаются автоматически.
