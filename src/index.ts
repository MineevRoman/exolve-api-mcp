#!/usr/bin/env node
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import {
  banner, defaultConfigPath, explainFetchError, guard, loadCatalog, loadConfig, normalizeMethod, readToken, redact,
  shortBanner, tokenInfo, type Config, type Risk,
} from "./core.js";

const VERSION = "0.1.0";
const args = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const configPath = opt("--config") ?? defaultConfigPath();
const hook = args.includes("--hook");

function startName(cfg: Config): string {
  const name = opt("--profile") ?? cfg.pinned ?? Object.keys(cfg.profiles)[0];
  if (!cfg.profiles[name]) throw new Error(`Unknown profile: ${name}`);
  return name;
}

function statusLine(cfg: Config, name: string): string {
  const p = cfg.profiles[name];
  let token = "";
  try { token = readToken(p); } catch (e) { return `exolve-api-mcp: профиль ${name} (${p.zone.toUpperCase()}) — токен не читается: ${(e as Error).message}`; }
  return banner(name, p, tokenInfo(token));
}

// CLI: `exolve-api-mcp status [--hook]`
if (args[0] === "status") {
  let line: string;
  try {
    const cfg = loadConfig(configPath);
    line = statusLine(cfg, startName(cfg));
  } catch (e) {
    line = `exolve-api-mcp: ${(e as Error).message}`;
  }
  console.log(hook ? JSON.stringify({ systemMessage: line }) : line);
  process.exit(0);
}

const cfg = loadConfig(configPath);
let current = startName(cfg);
const locked = args.includes("--lock");
const here = dirname(fileURLToPath(import.meta.url));
const catalog = loadCatalog(join(here, "..", "catalog.public.json"));

function cur() {
  const profile = cfg.profiles[current];
  const token = readToken(profile);
  const info = tokenInfo(token);
  return { profile, token, info };
}
const text = (s: string) => ({ content: [{ type: "text" as const, text: s }] });

const server = new McpServer(
  { name: "exolve-api-mcp", version: VERSION },
  {
    instructions:
      "Перед первым вызовом вызови current_profile и назови пользователю стенд и customer. " +
      "Первая строка каждого ответа — плашка стенда, не убирай её при пересказе. " +
      "Платные методы (risk=paid) вызывай с confirm:true только после явного «да» пользователя, повторив в вопросе стенд и customer. " +
      "Стенд нельзя указать в call_method: запросы идут на закреплённый профиль; смена только через use_profile.",
  },
);

server.tool("current_profile", "Показать закреплённый профиль: стенд, customer, приложение, срок токена.", {}, async () => {
  const { profile, info } = cur();
  return text(banner(current, profile, info) + `\nДоступные профили: ${Object.keys(cfg.profiles).join(", ")}${locked ? "\n(смена профиля заблокирована --lock)" : ""}`);
});

server.tool(
  "use_profile",
  "Сменить закреплённый профиль (стенд + customer + токен). Требует confirm:true.",
  { name: z.string(), confirm: z.boolean().default(false) },
  async ({ name, confirm }) => {
    if (locked) return text("Смена профиля заблокирована (--lock).");
    if (!cfg.profiles[name]) return text(`Нет профиля ${name}. Доступны: ${Object.keys(cfg.profiles).join(", ")}`);
    if (!confirm) return text(`Нужен confirm:true. Будет: ${current} → ${name} (${cfg.profiles[name].zone.toUpperCase()}). Спросите пользователя.`);
    const before = statusLine(cfg, current);
    current = name;
    return text(`Профиль сменён.\nБыло: ${before}\nСтало: ${statusLine(cfg, current)}`);
  },
);

server.tool(
  "list_methods",
  "Список методов каталога с классом риска (read/write/paid).",
  { query: z.string().optional() },
  async ({ query }) => {
    const { profile, info } = cur();
    const rows = Object.entries(catalog)
      .filter(([m]) => !query || m.toLowerCase().includes(query.toLowerCase()))
      .map(([m, e]) => `${e.risk.padEnd(5)} ${m}${e.description ? ` — ${e.description}` : ""}`);
    return text(`${shortBanner(profile, info)}\n${rows.join("\n") || "ничего не найдено"}`);
  },
);

server.tool("describe_method", "Описание и пример тела запроса.", { method: z.string() }, async ({ method }) => {
  const { profile, info } = cur();
  const m = normalizeMethod(method);
  const e = catalog[m];
  if (!e) return text(`${shortBanner(profile, info)}\nМетода ${m} нет в каталоге (при вызове будет считаться risk=write).`);
  return text(`${shortBanner(profile, info)}\n${m} [${e.risk}]\n${e.description ?? ""}\nПример тела: ${JSON.stringify(e.example ?? {})}`);
});

server.tool(
  "call_method",
  "Вызвать метод API на закреплённом профиле: POST {baseUrl}/{method} с JSON-телом. Платные требуют confirm:true.",
  { method: z.string(), body: z.record(z.unknown()).default({}), confirm: z.boolean().default(false) },
  async ({ method, body, confirm }) => {
    const { profile, token, info } = cur();
    const tag = shortBanner(profile, info);
    const m = normalizeMethod(method);
    if (!/^[A-Za-z0-9_]+(\/[A-Za-z0-9_]+)*$/.test(m)) return text(`${tag}\nОтклонено: недопустимый путь метода.`);
    const risk: Risk = catalog[m]?.risk ?? "write";
    const g = guard(profile, risk, confirm, info.expired);
    if (!g.allowed) return text(`${tag}\nОтклонено (${risk}): ${g.reason}`);
    try {
      // No retries on purpose: a repeated paid POST must not be sent twice.
      const res = await fetch(`${profile.baseUrl.replace(/\/+$/, "")}/${m}`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(15_000),
      });
      const raw = await res.text();
      const out = redact(raw.length > 20_000 ? raw.slice(0, 20_000) + "\n…обрезано" : raw, [token]);
      return text(`${tag}\nPOST /${m} → HTTP ${res.status}\n${out}`);
    } catch (e) {
      return text(`${tag}\nОшибка запроса (повтор не выполнялся): ${redact(explainFetchError(e), [token])}`);
    }
  },
);

console.error(redact(statusLine(cfg, current), []));
await server.connect(new StdioServerTransport());
