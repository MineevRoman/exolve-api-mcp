# exolve-api-mcp

Unofficial MCP server for the [MTS Exolve](https://docs.exolve.ru) public API. Not affiliated with or endorsed by MTS.

- **Pinned profile** = zone (test / pp / prod) + customer + token. Every call goes to the pinned profile; the zone cannot be passed per call.
- **Always visible zone**: a banner `[TEST · customer 123]` is the first line of every tool answer, and `exolve-api-mcp status --hook` prints it to the user at session start.
- **Guards**: paid methods need `confirm:true`; prod is read-only unless the profile has `"readOnly": false` **and** the server is started with `EXOLVE_ALLOW_PROD=1`; unknown methods count as `write`; write requests are never retried.
- **Secrets stay local**: tokens live in files you point to, are decoded locally (only the customer id is shown) and are masked in all output.

## Install

```sh
npm i -g exolve-api-mcp   # or: npx -y exolve-api-mcp
```

Config `~/.exolve-api-mcp.json` (see `config.example.json`; never commit it):

```json
{ "pinned": "test", "profiles": { "test": { "zone": "test", "baseUrl": "https://api.example.test", "tokenFile": "~/.secrets/exolve-test.jwt" } } }
```

The banner shows `zone · customer · application name`. A token carries only the application UUID, so the name is looked up once with a web-user token (an application token cannot list applications) and cached locally:

```sh
exolve-api-mcp resolve-names --profile test --web-token-file ~/.secrets/web-token.txt
```

The web token is read once and never stored; only `uuid -> name` goes to `~/.exolve-api-mcp/app-names.json`. A profile may also set `appName` to override the cache.

Options: `--config <path>`, `--profile <name>`, `--lock` (disable `use_profile`).

## Claude Code

```sh
claude mcp add exolve-api -- exolve-api-mcp
```

Show the zone to the user at session start (`.claude/settings.json`):

```json
{ "hooks": { "SessionStart": [ { "hooks": [ { "type": "command", "command": "exolve-api-mcp status --hook" } ] } ] } }
```

## Codex

`~/.codex/config.toml`:

```toml
[mcp_servers.exolve-api]
command = "exolve-api-mcp"
```

Add to `AGENTS.md`: *"Before the first exolve-api call, run `current_profile` and tell the user the zone and customer. Repeat them when asking to confirm a paid call."*

## Tools

`current_profile`, `use_profile`, `list_methods`, `describe_method`, `call_method`.
Methods are classified `read | write | paid` in `catalog.public.json`. Extra private methods can be added in `~/.exolve-api-mcp/catalog.local.json` (same format, stays on your machine).

## Disclaimer

Use at your own risk. Paid methods can spend real money on your account.
