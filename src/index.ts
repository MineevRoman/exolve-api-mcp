#!/usr/bin/env node
import { fileURLToPath } from "node:url";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { crawlDocs, fetchDocsPage, htmlToText, isDocsUrl, type DocsFile } from "./docs.js";
import {
  appNamesPath, banner, docsPath, defaultConfigPath, explainFetchError, expandHome, buildRequest, guard, loadCatalog, loadConfig, normalizeMethod, readAppNames, readToken, redact,
  shortBanner, tokenInfo, withAppName, type Config, type Risk,
} from "./core.js";

const VERSION = "0.2.1";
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
  return banner(p, withAppName(p, tokenInfo(token)));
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

// CLI: `exolve-api-mcp resolve-names --web-token-file <file> [--profile <name>]`
// An application token cannot list applications, a web-user token can. The web token is read once and never stored;
// only the uuid -> name map is cached in ~/.exolve-api-mcp/app-names.json.
if (args[0] === "resolve-names") {
  const file = opt("--web-token-file");
  if (!file) { console.error("Нужен --web-token-file <файл с токеном веб-пользователя>"); process.exit(2); }
  const c = loadConfig(configPath);
  const prof = c.profiles[startName(c)];
  const webToken = readFileSync(expandHome(file), "utf8").trim();
  try {
    const res = await fetch(`${prof.baseUrl.replace(/\/+$/, "")}/application/v1/GetList`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${webToken}` },
      body: "{}",
      signal: AbortSignal.timeout(15_000),
    });
    const j = JSON.parse(await res.text()) as { applications?: { application_uuid: string; application_name: string }[]; error?: string };
    if (!res.ok || !j.applications) throw new Error(redact(`HTTP ${res.status}: ${j.error ?? "нет списка приложений"}`, [webToken]));
    const names = readAppNames();
    for (const a of j.applications) names[a.application_uuid] = a.application_name;
    mkdirSync(dirname(appNamesPath()), { recursive: true });
    writeFileSync(appNamesPath(), JSON.stringify(names, null, 2));
    console.log(`Записано приложений: ${j.applications.length} (${j.applications.map((a) => a.application_name).join(", ")})`);
  } catch (e) {
    console.error(`Не удалось получить список: ${redact(explainFetchError(e), [webToken])}`);
    process.exit(1);
  }
  process.exit(0);
}

// CLI: `exolve-api-mcp sync-docs` — download the public documentation into ~/.exolve-api-mcp/catalog.docs.json.
if (args[0] === "sync-docs") {
  try {
    const docs = await crawlDocs((s) => console.error(s));
    if (Object.keys(docs.methods).length === 0) throw new Error("не найдено ни одного метода, файл не перезаписан");
    mkdirSync(dirname(docsPath()), { recursive: true });
    writeFileSync(docsPath(), JSON.stringify(docs, null, 2));
    console.log(`Записано в ${docsPath()}: методов ${Object.keys(docs.methods).length}, инструкций ${docs.guides.length}`);
    process.exit(0);
  } catch (e) {
    console.error(`Не удалось синхронизировать документацию: ${explainFetchError(e)}`);
    process.exit(1);
  }
}

function readGuides(): DocsFile["guides"] {
  try { return (JSON.parse(readFileSync(docsPath(), "utf8")) as DocsFile).guides ?? []; } catch { return []; }
}

const cfg = loadConfig(configPath);
let current = startName(cfg);
const locked = args.includes("--lock");
const here = dirname(fileURLToPath(import.meta.url));
const catalog = loadCatalog(join(here, "..", "catalog.public.json"));

function cur() {
  const profile = cfg.profiles[current];
  const token = readToken(profile);
  const info = withAppName(profile, tokenInfo(token));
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
      "Стенд нельзя указать в call_method: запросы идут на закреплённый профиль; смена только через use_profile. " +
      "Перед вызовом незнакомого метода посмотри describe_method (параметры и пример тела); для сценариев из нескольких шагов смотри read_docs.",
  },
);

server.tool("current_profile", "Показать закреплённый профиль: стенд, customer, приложение, срок токена.", {}, async () => {
  const { profile, info } = cur();
  return text(banner(profile, info) + `\nДоступные профили: ${Object.keys(cfg.profiles).join(", ")}${locked ? "\n(смена профиля заблокирована --lock)" : ""}`);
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

server.tool(
  "describe_method",
  "Описание метода: риск, глагол, параметры (обязательные отмечены *), пример запроса и ответа, ссылка на документацию.",
  { method: z.string() },
  async ({ method }) => {
    const { profile, info } = cur();
    const m = normalizeMethod(method);
    const e = catalog[m];
    if (!e) return text(`${shortBanner(profile, info)}\nМетода ${m} нет в каталоге (при вызове будет считаться risk=write).`);
    const lines = [`${shortBanner(profile, info)}`, `${e.http ?? "POST"} ${m} [${e.risk}]${e.title ? ` — ${e.title}` : ""}`];
    if (e.description) lines.push(e.description);
    if (e.note) lines.push(`Заметка: ${e.note}`);
    if (e.params?.length) {
      lines.push("Параметры:");
      for (const p of e.params) lines.push(`  ${p.required ? "*" : " "} ${p.group ? `${p.group}.` : ""}${p.name}: ${p.type} — ${p.description}`);
    }
    if (e.example !== undefined) lines.push(`Пример запроса: ${typeof e.example === "string" ? e.example : JSON.stringify(e.example)}`);
    if (e.response !== undefined) lines.push(`Пример ответа: ${typeof e.response === "string" ? e.response : JSON.stringify(e.response)}`);
    if (e.docUrl) lines.push(`Документация: ${e.docUrl} (полный текст: read_docs)`);
    return text(lines.join("\n").slice(0, 20_000));
  },
);

server.tool(
  "read_docs",
  "Документация Exolve. Без url — список инструкций (как купить номер, отправить SMS, запустить рассылку и т. д.). С url — текст страницы https://exolve.ru/docs/… (справочник метода или инструкция).",
  { url: z.string().optional() },
  async ({ url }) => {
    if (!url) {
      const g = readGuides();
      if (g.length === 0) return text("Инструкций нет: выполните `exolve-api-mcp sync-docs` и перезапустите клиент.");
      return text(g.map((x) => `${x.title}\n  ${x.url}\n  ${x.summary}`).join("\n"));
    }
    if (!isDocsUrl(url)) return text("Разрешены только страницы https://exolve.ru/docs/");
    try {
      const t = htmlToText(await fetchDocsPage(url));
      return text(t.length > 20_000 ? t.slice(0, 20_000) + "\n…обрезано" : t);
    } catch (e) {
      return text(`Не удалось загрузить страницу: ${explainFetchError(e)}`);
    }
  },
);

server.tool(
  "call_method",
  "Вызвать метод API на закреплённом профиле. Глагол берётся из каталога: POST с JSON-телом или GET (body уходит в строку запроса). Платные требуют confirm:true.",
  { method: z.string(), body: z.record(z.string(), z.unknown()).default({}), confirm: z.boolean().default(false) },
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
      const req = buildRequest(profile.baseUrl, m, catalog[m], body, token);
      const res = await fetch(req.url, { ...req.init, signal: AbortSignal.timeout(15_000) });
      const raw = await res.text();
      const out = redact(raw.length > 20_000 ? raw.slice(0, 20_000) + "\n…обрезано" : raw, [token]);
      return text(`${tag}\n${req.init.method} /${m} → HTTP ${res.status}\n${out}`);
    } catch (e) {
      return text(`${tag}\nОшибка запроса (повтор не выполнялся): ${redact(explainFetchError(e), [token])}`);
    }
  },
);

console.error(redact(statusLine(cfg, current), []));
await server.connect(new StdioServerTransport());
