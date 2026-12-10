import { readFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export type Zone = "test" | "pp" | "prod";
/** read: no side effects; write: changes data; paid: costs money; danger: resets credentials, reveals secrets, mass deletes. */
export type Risk = "read" | "write" | "paid" | "danger";

export interface Profile {
  zone: Zone;
  baseUrl: string;
  tokenFile: string;
  readOnly?: boolean;
  /** Optional human-readable application name shown in the banner (the token only carries a UUID). */
  appName?: string;
  /** PEM file with extra root certificates trusted for this profile only (added to the system roots). */
  caFile?: string;
  /** Hide phone numbers and message texts in responses. Defaults to true on prod. */
  maskPii?: boolean;
  /** Require confirm:true for write methods on test as well (the test stand is shared). */
  confirmWrites?: boolean;
  /** Allow calling non-read methods that are not in the catalog. Off by default. */
  allowUnknown?: boolean;
  /** Only methods starting with one of these prefixes may be called, e.g. ["messaging/", "number/customer/"]. */
  allow?: string[];
  /** Methods starting with one of these prefixes may not be called, e.g. ["application/", "portal/"]. */
  deny?: string[];
}
export interface Config {
  pinned?: string;
  profiles: Record<string, Profile>;
  /** Append a line per call to ~/.exolve-api-mcp/calls.log (no bodies). Default true. */
  log?: boolean;
  /** Directory for files: saved binary responses and files the agent may upload. */
  filesDir?: string;
}
export interface CatalogEntry {
  risk: Risk;
  /** HTTP verb of the public API method; POST when omitted. */
  http?: "GET" | "POST";
  description?: string;
  example?: unknown;
  /** Filled from the documentation (`update-catalog` for docUrl, optional `sync-docs` cache for the rest). */
  title?: string;
  docUrl?: string;
  params?: { name: string; type: string; required: boolean; description: string; group?: string }[];
  response?: unknown;
  /** Own description from the public or local catalog when the documentation also has one. */
  note?: string;
  /** Set by the maintainer after checking the entry against the proto, e.g. "proto 2026-12-10". Such an entry is not overridden by the documentation. */
  verified?: string;
  /** The method exists in the gateway (proto) but not in the public documentation. */
  undocumented?: boolean;
  /** "web": the method accepts only the token of the personal account, not an application API key. */
  auth?: "web";
  /** Request timeout for this method, ms (default 15000). */
  timeoutMs?: number;
  /** Where an undocumented method was found (internal catalog only). */
  source?: string;
}
export interface TokenInfo {
  customerId?: string;
  clientId?: string;
  expiresAt?: Date;
  expired: boolean;
  /** The token file does not contain a readable JWT. */
  invalid?: boolean;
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
    if (!payload || typeof payload !== "object") return { expired: false, invalid: true };
    const expiresAt = typeof payload.exp === "number" ? new Date(payload.exp * 1000) : undefined;
    return {
      customerId: payload.customer_id !== undefined ? String(payload.customer_id) : undefined,
      clientId: [payload.clientId, payload.client_id, payload.azp].find((v) => typeof v === "string"),
      expiresAt,
      expired: expiresAt ? expiresAt.getTime() < now : false,
    };
  } catch {
    return { expired: false, invalid: true };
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
  const exp = info.invalid ? " · токен не читается" : info.expired ? " · токен истёк" : "";
  const pii = p.zone === "prod" && !piiMasked(p) ? " · ПДн не скрываются" : "";
  return `${warn}exolve-api-mcp: стенд ${p.zone.toUpperCase()} · customer ${info.customerId ?? "?"} · ${info.appName ?? "приложение не определено"}${mode}${pii}${exp}`;
}

export function shortBanner(p: Profile, info: TokenInfo): string {
  return `[${p.zone.toUpperCase()} · ${info.customerId ?? "?"} · ${info.appName ?? "app ?"}]`;
}

export function prodWritable(p: Profile): boolean {
  return p.zone === "prod" && p.readOnly === false && process.env.EXOLVE_ALLOW_PROD === "1";
}

export function piiMasked(p: Profile): boolean {
  return p.maskPii ?? p.zone === "prod";
}

/** Fields whose value is a message text: hidden completely. */
const PII_TEXT = new Set(["text", "message_text", "body"]);
/** Fields that usually hold a phone number: digits are hidden, alphanumeric sender names stay. */
const PII_NUMBER = new Set([
  "receiver", "sender", "number", "destination", "source", "phone", "msisdn",
  "caller", "callee", "from", "to", "called_number", "calling_number", "caller_id",
]);
const PHONE = /\+?\b[78]\d{10}\b/g;

export function maskPhone(v: string): string {
  const d = v.replace(/\D/g, "");
  return d.length < 7 ? v : `${d.slice(0, 4)}${"*".repeat(d.length - 6)}${d.slice(-2)}`;
}

function maskValue(key: string, v: unknown): unknown {
  if (typeof v === "string") {
    if (PII_TEXT.has(key)) return `«скрыто, ${v.length} симв.»`;
    if (PII_NUMBER.has(key) && /^\+?\d[\d\s()-]+$/.test(v) && v.replace(/\D/g, "").length >= 10) return maskPhone(v);
    return v.replace(PHONE, (m) => maskPhone(m));
  }
  if (Array.isArray(v)) return v.map((x) => maskValue(key, x));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, maskValue(k, x)]));
  return v;
}

/** Hide phone numbers and message texts in an API response (JSON or plain text). */
export function maskPii(raw: string): string {
  try {
    return JSON.stringify(maskValue("", JSON.parse(raw)));
  } catch {
    return raw.replace(PHONE, (m) => maskPhone(m));
  }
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

/** Decide whether a call may go through. The caller resolves the risk (see riskOf). */
export function guard(p: Profile, risk: Risk, confirm: boolean, expired: boolean, invalid = false): GuardResult {
  if (invalid) return { allowed: false, reason: "Токен не читается как JWT: проверьте файл из tokenFile." };
  if (expired) return { allowed: false, reason: "Токен истёк." };
  if (p.zone === "prod" && risk !== "read" && !prodWritable(p)) {
    return { allowed: false, reason: "Прод только для чтения: нужен readOnly:false в профиле и EXOLVE_ALLOW_PROD=1 при запуске сервера." };
  }
  if (risk === "danger" && !confirm) {
    return { allowed: false, reason: "Опасный метод (сброс доступов, раскрытие секретов, массовое удаление): нужен confirm:true на любом стенде после явного согласия пользователя." };
  }
  if (risk === "paid" && !confirm) {
    return { allowed: false, reason: "Платный метод: повторите вызов с confirm:true после согласования с пользователем (назовите стенд и customer)." };
  }
  if (risk === "write" && (p.zone !== "test" || p.confirmWrites) && !confirm) {
    return { allowed: false, reason: "Метод изменяет данные: нужен confirm:true." };
  }
  return { allowed: true };
}

/** Which methods a profile may call at all: allow/deny prefixes, unknown methods, methods that need a web token. */
export function access(p: Profile, method: string, entry: CatalogEntry | undefined, risk: Risk): GuardResult {
  if (p.deny?.some((x) => method.startsWith(x))) return { allowed: false, reason: `метод запрещён в профиле (deny: ${p.deny.join(", ")}).` };
  if (p.allow && !p.allow.some((x) => method.startsWith(x))) return { allowed: false, reason: `метод не разрешён в профиле (allow: ${p.allow.join(", ")}).` };
  if (entry?.auth === "web") {
    return { allowed: false, reason: "метод принимает только токен личного кабинета, с токеном приложения он не работает." };
  }
  if (!entry && risk !== "read" && !p.allowUnknown) {
    return { allowed: false, reason: "метода нет в каталоге. Без описания вызываются только методы чтения; добавьте метод в ~/.exolve-api-mcp/catalog.local.json или включите allowUnknown в профиле." };
  }
  return { allowed: true };
}

/** Fields that hold credentials or secrets: hidden in every response, on every stand. */
const SECRET = new Set(["password", "secret", "client_secret", "access_token", "refresh_token", "token", "api_key", "apikey", "private_key", "apifonica_token"]);

/** Hide credentials in a JSON response. For Reveal* methods the `value` field is a secret too. */
export function maskSecrets(raw: string, method: string): string {
  const reveal = /\/Reveal[A-Za-z]*$/.test(method);
  let data: unknown;
  try { data = JSON.parse(raw); } catch { return raw; }
  let hit = false;
  const walk = (v: unknown, key: string): unknown => {
    if (typeof v === "string" && (SECRET.has(key.toLowerCase()) || (reveal && key === "value"))) { hit = true; return `«скрыто: секрет, ${v.length} симв.»`; }
    if (Array.isArray(v)) return v.map((x) => walk(x, key));
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x, k)]));
    return v;
  };
  const out = walk(data, "");
  return hit ? JSON.stringify(out) : raw;
}

export function docsPath(): string {
  return join(homedir(), ".exolve-api-mcp", "catalog.docs.json");
}

const readMethods = (path: string): Record<string, CatalogEntry> =>
  existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")).methods ?? {}) : {};

/**
 * Catalog = shipped index (catalog.public.json) + optional `sync-docs` cache + the user's local file.
 * Documentation fills descriptions, parameters and examples and is authoritative for the HTTP verb;
 * the risk class comes from the local file, then the public file, then the documentation heuristic.
 */
/** Drop keys that carry no value so that a later source never erases an earlier one with `undefined` or `[]`. */
const present = (e?: CatalogEntry): Partial<CatalogEntry> =>
  Object.fromEntries(Object.entries(e ?? {}).filter(([, v]) => v !== undefined && !(Array.isArray(v) && v.length === 0)));

export function mergeCatalog(
  pub: Record<string, CatalogEntry>, docs: Record<string, CatalogEntry>, local: Record<string, CatalogEntry>,
): Record<string, CatalogEntry> {
  const out: Record<string, CatalogEntry> = {};
  for (const m of new Set([...Object.keys(pub), ...Object.keys(docs), ...Object.keys(local)])) {
    const p = pub[m], d = docs[m], l = local[m];
    // Documentation text describes the method; a local/public description next to it is kept as a note.
    const own = l?.description ?? p?.description;
    const verified = l?.verified ?? p?.verified;
    if (verified) {
      // Checked by hand against the proto: the documentation only fills what is missing.
      out[m] = { ...present(d), ...present(p), ...present(l), risk: l?.risk ?? p?.risk ?? d?.risk ?? "write", verified };
      continue;
    }
    out[m] = {
      ...present(p), ...present(d), ...present(l),
      risk: l?.risk ?? p?.risk ?? d?.risk ?? "write",
      http: l?.http ?? d?.http ?? p?.http,
      description: d?.description || own,
      note: d?.description && own && own !== d.description ? own : (l?.note ?? p?.note),
    };
  }
  return out;
}

export function internalPath(): string {
  return join(homedir(), ".exolve-api-mcp", "catalog.internal.json");
}

/** Shipped index + internal catalog (undocumented methods, never shipped) + optional docs cache + the user's local file. */
export function loadCatalog(publicPath: string, docsFile = docsPath(), internalFile = internalPath()): Record<string, CatalogEntry> {
  const localPath = join(homedir(), ".exolve-api-mcp", "catalog.local.json");
  const pub = readMethods(publicPath);
  const internal = readMethods(internalFile);
  const base: Record<string, CatalogEntry> = { ...pub };
  for (const [m, e] of Object.entries(internal)) base[m] = { ...present(pub[m]), ...present(e) } as CatalogEntry;
  return mergeCatalog(base, readMethods(docsFile), readMethods(localPath));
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
  if (code && /CERT|SELF_SIGNED|UNABLE_TO_(GET|VERIFY)/.test(String(code))) {
    return `ошибка сертификата (${code}): для внутреннего стенда укажите корневой сертификат в профиле (caFile) или через NODE_EXTRA_CA_CERTS`;
  }
  return err.cause?.message ?? err.message;
}

export interface BuiltRequest {
  url: string;
  init: { method: "GET" | "POST"; headers: Record<string, string>; body?: string };
}

/** GET methods carry parameters in the query string (scalars only, anything else is rejected); POST methods carry a JSON body. */
export function buildRequest(baseUrl: string, method: string, entry: CatalogEntry | undefined, body: Record<string, unknown>, token: string): BuiltRequest {
  const base = `${baseUrl.replace(/\/+$/, "")}/${method}`;
  // identity: some gateway methods answer with a gzip header and a plain body, which breaks decompression.
  const auth = { authorization: `Bearer ${token}`, "accept-encoding": "identity" };
  if (entry?.http === "GET") {
    const q = new URLSearchParams();
    const nested = Object.entries(body).filter(([, v]) => v !== null && typeof v === "object").map(([k]) => k);
    if (nested.length) throw new Error(`GET-метод принимает только простые параметры, вложенные не отправляются: ${nested.join(", ")}`);
    for (const [k, v] of Object.entries(body)) if (v !== null && v !== undefined) q.set(k, String(v));
    const qs = q.toString();
    return { url: qs ? `${base}?${qs}` : base, init: { method: "GET", headers: auth } };
  }
  return { url: base, init: { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify(body) } };
}
