#!/usr/bin/env node
import { fileURLToPath } from "node:url";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { homedir } from "node:os";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { callMethod, MAX_RESPONSE, type CallLogEntry } from "./call.js";
import { defaultFilesDir } from "./files.js";
import { buildInternal, DEFAULT_EXCLUDE, routesFromGoFile, routesFromProtoDir, type Route } from "./proto.js";
import { crawlDocs, DOCS_ORIGIN, DOCS_ROOTS, fetchDocsPage, htmlToText, isDocsUrl, pageLinks, riskOf, updateIndex, type DocsFile } from "./docs.js";
import {
  appNamesPath, banner, docsPath, internalPath, defaultConfigPath, explainFetchError, expandHome, loadCatalog, loadConfig, normalizeMethod, readAppNames, readToken, redact,
  shortBanner, tokenInfo, withAppName, type CatalogEntry, type Config,
} from "./core.js";
import { profileFetch } from "./net.js";
import { mergeSchemas, schemaCache, type ResponseSchema } from "./humanize.js";

const here = dirname(fileURLToPath(import.meta.url));
const VERSION: string = JSON.parse(readFileSync(join(here, "..", "package.json"), "utf8")).version;
const args = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const optAll = (name: string) => args.flatMap((a, i) => (a === name && args[i + 1] ? [args[i + 1]] : []));
const configPath = opt("--config") ?? defaultConfigPath();
const hook = args.includes("--hook");

if (args[0] === "--version" || args[0] === "version") {
  console.log(VERSION);
  process.exit(0);
}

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
    const res = await profileFetch(prof)(`${prof.baseUrl.replace(/\/+$/, "")}/application/v1/GetList`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${webToken}` },
      body: "{}",
      signal: AbortSignal.timeout(15_000),
    });
    const raw = await res.text();
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${raw.slice(0, 300)}`);
    let j: { applications?: { application_uuid: string; application_name: string }[] };
    try { j = JSON.parse(raw); } catch { throw new Error(`ответ не JSON: ${raw.slice(0, 200)}`); }
    if (!j.applications) throw new Error("в ответе нет списка приложений");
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

// CLI: `exolve-api-mcp sync-docs` — optional local cache of descriptions and parameters in ~/.exolve-api-mcp/catalog.docs.json.
if (args[0] === "sync-docs") {
  try {
    const docs = await crawlDocs({ log: (s) => console.error(s) });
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

// CLI for the maintainer before a release:
//   exolve-api-mcp update-catalog [--out catalog.public.json] [--no-docs]
//     [--proto <dir>]... [--routes-go <file>]... [--exclude <prefix,...>] [--internal <file>]
// Documentation → shipped index (verb, risk, link). Gateway sources → internal catalog of undocumented methods
// (~/.exolve-api-mcp/catalog.internal.json by default), which is never shipped. Hand-written fields are kept.
if (args[0] === "update-catalog") {
  const out = resolve(opt("--out") ?? "catalog.public.json");
  if (!existsSync(out)) { console.error(`Нет файла ${out}`); process.exit(2); }
  const file = JSON.parse(readFileSync(out, "utf8"));
  try {
    let documented = file.methods ?? {};
    if (!args.includes("--no-docs")) {
      const docs = await crawlDocs({ log: (s) => console.error(s) });
      if (Object.keys(docs.methods).length === 0) throw new Error("не найдено ни одного метода, файл не изменён");
      const r = updateIndex(file.methods ?? {}, docs.methods);
      writeFileSync(out, JSON.stringify({ ...file, methods: r.methods }, null, 2) + "\n");
      documented = r.methods;
      console.log(`Документированных методов: ${Object.keys(r.methods).length}. Добавлено: ${r.added.length}.`);
      if (r.added.length) console.log(`Новые:\n  ${r.added.join("\n  ")}`);
      if (r.gone.length) console.log(`Пропали из документации (не удалены, проверьте вручную):\n  ${r.gone.join("\n  ")}`);
    }
    const routes: Route[] = [...optAll("--proto").flatMap((d) => routesFromProtoDir(resolve(expandHome(d)))),
      ...optAll("--routes-go").flatMap((f) => routesFromGoFile(resolve(expandHome(f))))];
    if (routes.length) {
      const internalFile = resolve(expandHome(opt("--internal") ?? internalPath()));
      const existing = existsSync(internalFile) ? JSON.parse(readFileSync(internalFile, "utf8")).methods ?? {} : {};
      const exclude = [...DEFAULT_EXCLUDE, ...(opt("--exclude")?.split(",").filter(Boolean) ?? [])];
      const r = buildInternal(existing, documented, routes, exclude);
      // Response schemas of every gateway route (documented ones too): readable enum meanings in answers.
      const schemas = Object.fromEntries(routes.filter((x) => x.schema).map((x) => [x.path, x.schema]));
      for (const e of Object.values(r.methods)) delete e.schema;
      mkdirSync(dirname(internalFile), { recursive: true });
      writeFileSync(internalFile, JSON.stringify({ _note: "Undocumented gateway methods and response schemas. Local only, never publish.", methods: r.methods, schemas }, null, 2) + "\n", { mode: 0o600 });
      console.log(`Схем ответов из proto: ${Object.keys(schemas).length}.`);
      console.log(`Недокументированных методов: ${Object.keys(r.methods).length} → ${internalFile}. Добавлено: ${r.added.length}.`);
      if (r.added.length) console.log(`Новые (проверьте класс риска):\n  ${r.added.map((m) => `${r.methods[m].risk.padEnd(6)} ${m}`).join("\n  ")}`);
      if (r.gone.length) console.log(`Пропали из исходников (удалены из внутреннего каталога):\n  ${r.gone.join("\n  ")}`);
    }
    process.exit(0);
  } catch (e) {
    console.error(`Не удалось обновить каталог: ${explainFetchError(e)}`);
    process.exit(1);
  }
}

function readGuides(): DocsFile["guides"] {
  try { return (JSON.parse(readFileSync(docsPath(), "utf8")) as DocsFile).guides ?? []; } catch { return []; }
}

const cfg = loadConfig(configPath);
let current = startName(cfg);
const locked = args.includes("--lock");
const catalog = loadCatalog(join(here, "..", "catalog.public.json"));
const filesDir = resolve(expandHome(cfg.filesDir ?? defaultFilesDir()));
const logPath = join(homedir(), ".exolve-api-mcp", "calls.log");
const docsSchema = schemaCache(undefined, fetchDocsPage);
const protoSchemas: Record<string, ResponseSchema> = (() => {
  try { return JSON.parse(readFileSync(internalPath(), "utf8")).schemas ?? {}; } catch { return {}; }
})();
const schemaFor = async (m: string, e: CatalogEntry | undefined) =>
  mergeSchemas(protoSchemas[m] ?? e?.schema, e?.docUrl ? await docsSchema(m, e.docUrl) : undefined);
const writeLog = (e: CallLogEntry) => {
  if (cfg.log === false) return;
  try { mkdirSync(dirname(logPath), { recursive: true }); appendFileSync(logPath, JSON.stringify(e) + "\n", { mode: 0o600 }); } catch { /* the log must never break a call */ }
};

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
      "Платные (risk=paid) и опасные (risk=danger: сброс доступов, секреты, массовое удаление) методы вызывай с confirm:true " +
      "только после явного «да» пользователя, повторив в вопросе стенд, customer и что именно произойдёт. " +
      "Стенд нельзя указать в call_method: запросы идут на закреплённый профиль; смена только через use_profile. " +
      "Перед вызовом незнакомого метода посмотри describe_method. Если метод помечен как сверенный, доверяй описанию. " +
      "Если не сверен или описания нет, прочитай его страницу через read_docs (ссылка в describe_method) и только потом вызывай. " +
      "Для сценариев из нескольких шагов открой read_docs без параметров и найди инструкцию. " +
      `Двоичные ответы (аудио, PDF) сервер сохраняет в ${filesDir} и возвращает путь; чтобы отправить файл, положи его в каталог файлов и передай в call_method.files. ` +
      "После создания ресурса на тесте удаляй его методом, который подскажет ответ.",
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
  "Список методов каталога с классом риска (read/write/paid/danger). ✓ — описание сверено вручную, ~ — метода нет в документации (только в proto).",
  { query: z.string().optional() },
  async ({ query }) => {
    const { profile, info } = cur();
    const rows = Object.entries(catalog)
      .filter(([m]) => !query || m.toLowerCase().includes(query.toLowerCase()))
      .map(([m, e]) => `${e.risk.padEnd(6)} ${e.verified ? "✓" : e.undocumented ? "~" : " "} ${m}${e.description ? ` — ${e.description}` : ""}`);
    return text(`${shortBanner(profile, info)}\n${rows.join("\n") || "ничего не найдено"}`);
  },
);

server.tool(
  "describe_method",
  "Описание метода: риск, глагол, параметры (обязательные отмечены *), пример, сверено ли вручную и ссылка на страницу документации.",
  { method: z.string() },
  async ({ method }) => {
    const { profile, info } = cur();
    const m = normalizeMethod(method);
    const e = catalog[m];
    if (!e) {
      return text(`${shortBanner(profile, info)}\nМетода ${m} нет в каталоге. Риск по имени: ${riskOf(catalog, m)}. ` +
        `Найдите его страницу: read_docs ${DOCS_ORIGIN}${DOCS_ROOTS[0]}`);
    }
    const lines = [`${shortBanner(profile, info)}`, `${e.http ?? "POST"} ${m} [${e.risk}]${e.title ? ` — ${e.title}` : ""}`];
    if (e.description) lines.push(e.description);
    if (e.note) lines.push(`Заметка: ${e.note}`);
    if (e.auth === "web") lines.push("Принимает только токен личного кабинета: с токеном приложения сервер вызов не отправит.");
    if (e.timeoutMs) lines.push(`Таймаут: ${e.timeoutMs / 1000} с.`);
    if (e.source) lines.push(`Источник: ${e.source}`);
    if (e.params?.length) {
      lines.push("Параметры:");
      for (const p of e.params) lines.push(`  ${p.required ? "*" : " "} ${p.group ? `${p.group}.` : ""}${p.name}: ${p.type} — ${p.description}`);
    }
    if (e.example !== undefined) lines.push(`Пример запроса: ${typeof e.example === "string" ? e.example : JSON.stringify(e.example)}`);
    if (e.response !== undefined) lines.push(`Пример ответа: ${typeof e.response === "string" ? e.response : JSON.stringify(e.response)}`);
    if (e.verified) lines.push(`Сверено вручную (${e.verified}). Документацию читать не нужно; если ответ не сходится, сообщите пользователю.`);
    else if (e.undocumented) lines.push("Метода нет в документации Exolve, он найден в исходниках шлюза. Параметры взяты из proto (обязательные отмечены *); если назначение неясно, спросите пользователя.");
    else if (e.docUrl) lines.push(`Не сверено. Перед вызовом прочитайте страницу: read_docs ${e.docUrl}`);
    else lines.push(`Не сверено, ссылки нет. Найдите страницу метода: read_docs ${DOCS_ORIGIN}${DOCS_ROOTS[0]}`);
    return text(lines.join("\n").slice(0, MAX_RESPONSE));
  },
);

server.tool(
  "read_docs",
  "Документация Exolve. С url — текст страницы https://exolve.ru/docs/… и ссылки с неё (справочник метода, раздел, инструкция). " +
    "Без url — список инструкций, если они скачаны, иначе адреса корневых разделов.",
  { url: z.string().optional() },
  async ({ url }) => {
    if (!url) {
      const g = readGuides();
      const roots = DOCS_ROOTS.map((r) => DOCS_ORIGIN + r).join("\n");
      if (g.length === 0) return text(`Откройте нужный раздел через read_docs с url:\n${roots}`);
      return text(g.map((x) => `${x.title}\n  ${x.url}\n  ${x.summary}`).join("\n") + `\n\nРазделы:\n${roots}`);
    }
    if (!isDocsUrl(url)) return text("Разрешены только страницы https://exolve.ru/docs/");
    try {
      const html = await fetchDocsPage(url);
      const t = htmlToText(html);
      const body = t.length > MAX_RESPONSE ? t.slice(0, MAX_RESPONSE) + "\n…обрезано" : t;
      const links = pageLinks(html);
      return text(links.length ? `${body}\n\nСсылки на странице:\n${links.join("\n")}` : body);
    } catch (e) {
      return text(`Не удалось загрузить страницу: ${explainFetchError(e)}`);
    }
  },
);

server.tool(
  "call_method",
  "Вызвать метод API на закреплённом профиле. Глагол берётся из каталога: POST с JSON-телом или GET (body уходит в строку запроса, только простые значения). " +
    "Платные и опасные требуют confirm:true. files: {\"путь.в.теле\": \"имя файла\"} — подставить base64 файла из каталога файлов, например {\"file.content\": \"contacts.csv\"}. " +
    "saveTo: \"имя.json\" — записать весь ответ в файл в каталоге файлов и не выводить его в сессию (для выгрузок с персональными данными). " +
    "Коды в ответе (статусы, операторы, типы) заменяются словами из документации; raw: true — ответ как есть.",
  {
    method: z.string(),
    body: z.record(z.string(), z.unknown()).default({}),
    confirm: z.boolean().default(false),
    files: z.record(z.string(), z.string()).optional(),
    saveTo: z.string().optional(),
    raw: z.boolean().optional(),
  },
  async ({ method, body, confirm, files, saveTo, raw }) => {
    const { profile, token, info } = cur();
    return text(await callMethod({
      profile, profileName: current, token, info, catalog, method, body, confirm, files, saveTo, raw, schemaFor, filesDir, log: writeLog, fetch: profileFetch(profile),
    }));
  },
);

console.error(redact(statusLine(cfg, current), []));
await server.connect(new StdioServerTransport());
