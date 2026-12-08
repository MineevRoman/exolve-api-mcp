import { readFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export type Zone = "test" | "pp" | "prod";
export type Risk = "read" | "write" | "paid";

export interface Profile {
  zone: Zone;
  baseUrl: string;
  tokenFile: string;
  readOnly?: boolean;
  /** Optional human-readable application name shown in the banner (the token only carries a UUID). */
  appName?: string;
}
export interface Config {
  pinned?: string;
  profiles: Record<string, Profile>;
}
export interface CatalogEntry {
  risk: Risk;
  /** HTTP verb of the public API method; POST when omitted. */
  http?: "GET" | "POST";
  description?: string;
  example?: unknown;
  /** Filled from the documentation by `sync-docs`. */
  title?: string;
  docUrl?: string;
  params?: { name: string; type: string; required: boolean; description: string; group?: string }[];
  response?: unknown;
  /** Own description from the public or local catalog when the documentation also has one. */
  note?: string;
}
export interface TokenInfo {
  customerId?: string;
  clientId?: string;
  expiresAt?: Date;
  expired: boolean;
  appName?: string;
}

export function expandHome(p: string): string {
  return p.startsWith("~") ? join(homedir(), p.slice(1)) : p;
}

export function defaultConfigPath(): string {
  return process.env.EXOLVE_API_MCP_CONFIG ?? join(homedir(), ".exolve-api-mcp.json");
}

export function loadConfig(path: string): Config {
  if (!existsSync(path)) throw new Error(`Config not found: ${path}`);
  const cfg = JSON.parse(readFileSync(path, "utf8")) as Config;
  if (!cfg.profiles || Object.keys(cfg.profiles).length === 0) throw new Error("Config has no profiles");
  for (const [name, p] of Object.entries(cfg.profiles)) {
    if (!["test", "pp", "prod"].includes(p.zone)) throw new Error(`Profile ${name}: bad zone`);
    if (!p.baseUrl || !p.tokenFile) throw new Error(`Profile ${name}: baseUrl and tokenFile are required`);
  }
  return cfg;
}

export function readToken(p: Profile): string {
  return readFileSync(expandHome(p.tokenFile), "utf8").trim();
}

/** Decode JWT payload locally (no signature check, no network). Only non-secret claims are returned. */
export function tokenInfo(token: string, now = Date.now()): TokenInfo {
  try {
    const payload = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"));
    const expiresAt = typeof payload.exp === "number" ? new Date(payload.exp * 1000) : undefined;
    return {
      customerId: payload.customer_id !== undefined ? String(payload.customer_id) : undefined,
      clientId: [payload.clientId, payload.client_id, payload.azp].find((v) => typeof v === "string"),
      expiresAt,
      expired: expiresAt ? expiresAt.getTime() < now : false,
    };
  } catch {
    return { expired: false };
  }
}

export function appNamesPath(): string {
  return join(homedir(), ".exolve-api-mcp", "app-names.json");
}

export function readAppNames(path = appNamesPath()): Record<string, string> {
  try { return JSON.parse(readFileSync(path, "utf8")); } catch { return {}; }
}

/** Application name: explicit profile.appName wins, otherwise the local cache keyed by the application UUID from the token. */
export function withAppName(p: Profile, info: TokenInfo, names = readAppNames()): TokenInfo {
  return { ...info, appName: p.appName ?? (info.clientId ? names[info.clientId] : undefined) };
}

export function banner(p: Profile, info: TokenInfo): string {
  const mode = p.zone === "prod" ? (prodWritable(p) ? " · ЗАПИСЬ РАЗРЕШЕНА" : " · только чтение") : "";
  const warn = p.zone === "prod" ? "⚠ " : "";
  const exp = info.expired ? " · токен истёк" : "";
  return `${warn}exolve-api-mcp: стенд ${p.zone.toUpperCase()} · customer ${info.customerId ?? "?"} · ${info.appName ?? "приложение не определено"}${mode}${exp}`;
}

export function shortBanner(p: Profile, info: TokenInfo): string {
  return `[${p.zone.toUpperCase()} · ${info.customerId ?? "?"} · ${info.appName ?? "app ?"}]`;
}

export function prodWritable(p: Profile): boolean {
  return p.zone === "prod" && p.readOnly === false && process.env.EXOLVE_ALLOW_PROD === "1";
}

export function redact(text: string, secrets: string[]): string {
  let out = text;
  for (const s of secrets) if (s.length >= 8) out = out.split(s).join("***");
  // any JWT-looking string
  return out.replace(/eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g, "eyJ…***");
}

export interface GuardResult {
  allowed: boolean;
  reason?: string;
}

/** Decide whether a call may go through. Unknown methods are treated as "write". */
export function guard(p: Profile, risk: Risk, confirm: boolean, expired: boolean): GuardResult {
  if (expired) return { allowed: false, reason: "Токен истёк." };
  if (p.zone === "prod" && risk !== "read" && !prodWritable(p)) {
    return { allowed: false, reason: "Прод только для чтения: нужен readOnly:false в профиле и EXOLVE_ALLOW_PROD=1 при запуске сервера." };
  }
  if (risk === "paid" && !confirm) {
    return { allowed: false, reason: "Платный метод: повторите вызов с confirm:true после согласования с пользователем (назовите стенд и customer)." };
  }
  if (risk === "write" && p.zone !== "test" && !confirm) {
    return { allowed: false, reason: "Метод изменяет данные: нужен confirm:true." };
  }
  return { allowed: true };
}

export function docsPath(): string {
  return join(homedir(), ".exolve-api-mcp", "catalog.docs.json");
}

const readMethods = (path: string): Record<string, CatalogEntry> =>
  existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")).methods ?? {}) : {};

/**
 * Catalog = public file in the repo + documentation synced by `sync-docs` + the user's local file.
 * Documentation fills descriptions, parameters and examples and is authoritative for the HTTP verb;
 * the risk class comes from the local file, then the public file, then the documentation heuristic.
 */
export function mergeCatalog(
  pub: Record<string, CatalogEntry>, docs: Record<string, CatalogEntry>, local: Record<string, CatalogEntry>,
): Record<string, CatalogEntry> {
  const out: Record<string, CatalogEntry> = {};
  for (const m of new Set([...Object.keys(pub), ...Object.keys(docs), ...Object.keys(local)])) {
    const p = pub[m], d = docs[m], l = local[m];
    // Documentation text describes the method; a local/public description next to it is kept as a note.
    const own = l?.description ?? p?.description;
    out[m] = {
      ...p, ...d, ...l,
      risk: l?.risk ?? p?.risk ?? d?.risk ?? "write",
      http: l?.http ?? d?.http ?? p?.http,
      description: d?.description || own,
      note: d?.description && own && own !== d.description ? own : (l?.note ?? p?.note),
    };
  }
  return out;
}

export function loadCatalog(publicPath: string, docsFile = docsPath()): Record<string, CatalogEntry> {
  const localPath = join(homedir(), ".exolve-api-mcp", "catalog.local.json");
  return mergeCatalog(readMethods(publicPath), readMethods(docsFile), readMethods(localPath));
}

export function normalizeMethod(m: string): string {
  return m.replace(/^\/+/, "");
}

/** Human-readable reason for a failed fetch (Node hides it in error.cause). */
export function explainFetchError(e: unknown): string {
  const err = e as Error & { cause?: { code?: string; message?: string }; name?: string };
  const code = err.cause?.code;
  if (err.name === "TimeoutError" || err.name === "AbortError") return "таймаут 15 с: сервер не ответил (проверьте VPN и доступность стенда)";
  if (code === "ENOTFOUND") return "имя хоста не найдено (ENOTFOUND): проверьте VPN и DNS";
  if (code === "ECONNREFUSED") return "соединение отклонено (ECONNREFUSED): сервис не слушает порт";
  if (code === "ECONNRESET") return "соединение сброшено (ECONNRESET)";
  if (code === "ETIMEDOUT") return "таймаут соединения (ETIMEDOUT): проверьте VPN и сеть";
  if (code && String(code).startsWith("CERT")) return `ошибка сертификата (${code})`;
  return err.cause?.message ?? err.message;
}

export interface BuiltRequest {
  url: string;
  init: { method: "GET" | "POST"; headers: Record<string, string>; body?: string };
}

/** GET methods carry parameters in the query string (scalars only); POST methods carry a JSON body. */
export function buildRequest(baseUrl: string, method: string, entry: CatalogEntry | undefined, body: Record<string, unknown>, token: string): BuiltRequest {
  const base = `${baseUrl.replace(/\/+$/, "")}/${method}`;
  const auth = { authorization: `Bearer ${token}` };
  if (entry?.http === "GET") {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(body)) if (v !== null && typeof v !== "object") q.set(k, String(v));
    const qs = q.toString();
    return { url: qs ? `${base}?${qs}` : base, init: { method: "GET", headers: auth } };
  }
  return { url: base, init: { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify(body) } };
}
