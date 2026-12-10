import {
  access, buildRequest, explainFetchError, guard, maskPii, maskSecrets, normalizeMethod, piiMasked, redact, shortBanner,
  type CatalogEntry, type Profile, type Risk, type TokenInfo,
} from "./core.js";
import { riskOf } from "./docs.js";
import { attachFiles, extractBinaries } from "./files.js";
import type { FetchLike } from "./net.js";

export const MAX_RESPONSE = 20_000;
export const DEFAULT_TIMEOUT = 15_000;

/** One line of the local call log. No request or response bodies. */
export interface CallLogEntry {
  ts: string;
  profile?: string;
  zone: string;
  customer?: string;
  method: string;
  risk: Risk;
  outcome: "rejected" | "http" | "error";
  status?: number;
  ms?: number;
  reason?: string;
}

export interface CallInput {
  profile: Profile;
  profileName?: string;
  token: string;
  info: TokenInfo;
  catalog: Record<string, CatalogEntry>;
  method: string;
  body: Record<string, unknown>;
  confirm: boolean;
  fetch: FetchLike;
  /** Files to put into the body as base64: dotted body path → file name in filesDir. */
  files?: Record<string, string>;
  filesDir: string;
  log?: (e: CallLogEntry) => void;
  now?: () => number;
}

const PATH = /^[A-Za-z0-9_]+(-[A-Za-z0-9_]+)*(\/[A-Za-z0-9_]+(-[A-Za-z0-9_]+)*)*$/;

/** After a successful create: which method removes the resource, or a warning that none does. */
export function cleanupHint(catalog: Record<string, CatalogEntry>, method: string): string {
  const cut = method.lastIndexOf("/");
  const section = method.slice(0, cut), name = method.slice(cut + 1);
  if (!/^(Create|Buy|Upload|Add|Duplicate|SynthesizeAndSave)/.test(name)) return "";
  const candidates = [name.replace(/^(Create|Upload|Add|Duplicate)/, "Delete"), "Delete"].map((n) => `${section}/${n}`);
  const del = candidates.find((c) => catalog[c] && c !== method);
  return del ? `\nСоздан ресурс. Удалить его: ${del}` : "\nСоздан ресурс. Удаляющего метода в каталоге нет: ресурс останется на стенде.";
}

/** One API call with all guards. Returns the text shown to the agent; the network is touched only when every guard passes. */
export async function callMethod(c: CallInput): Promise<string> {
  const now = c.now ?? Date.now;
  const tag = shortBanner(c.profile, c.info);
  const m = normalizeMethod(c.method);
  const base = { profile: c.profileName, zone: c.profile.zone, customer: c.info.customerId, method: m };
  const entry = c.catalog[m];
  const risk = riskOf(c.catalog, m);
  const reject = (reason: string, label = `Отклонено (${risk})`) => {
    c.log?.({ ts: new Date(now()).toISOString(), ...base, risk, outcome: "rejected", reason });
    return `${tag}\n${label}: ${reason}`;
  };
  if (!PATH.test(m)) return reject("недопустимый путь метода.", "Отклонено");
  const a = access(c.profile, m, entry, risk);
  if (!a.allowed) return reject(a.reason!);
  const g = guard(c.profile, risk, c.confirm, c.info.expired, c.info.invalid);
  if (!g.allowed) return reject(g.reason!);

  let req;
  try {
    const body = c.files && Object.keys(c.files).length ? attachFiles(c.body, c.files, c.filesDir) : c.body;
    req = buildRequest(c.profile.baseUrl, m, entry, body, c.token);
  } catch (e) {
    return reject((e as Error).message, "Отклонено");
  }

  const timeout = entry?.timeoutMs ?? DEFAULT_TIMEOUT;
  const started = now();
  try {
    // No retries on purpose: a repeated paid POST must not be sent twice.
    const res = await c.fetch(req.url, { ...req.init, signal: AbortSignal.timeout(timeout) });
    let raw = await res.text();
    const { text, saved } = extractBinaries(raw, c.filesDir, m, started);
    raw = maskSecrets(text, m);
    if (piiMasked(c.profile)) raw = maskPii(raw);
    const out = redact(raw.length > MAX_RESPONSE ? raw.slice(0, MAX_RESPONSE) + "\n…обрезано" : raw, [c.token]);
    let hint = "";
    if (res.status === 400 && !entry?.verified && entry?.docUrl) hint += `\nПодсказка: параметры метода не сверены, проверьте их по документации: read_docs ${entry.docUrl}`;
    if (res.status >= 200 && res.status < 300) hint += cleanupHint(c.catalog, m);
    if (saved.length) hint += `\nФайлы из ответа сохранены: ${saved.join(", ")}`;
    c.log?.({ ts: new Date(started).toISOString(), ...base, risk, outcome: "http", status: res.status, ms: now() - started });
    return `${tag}\n${req.init.method} /${m} → HTTP ${res.status}\n${out}${hint}`;
  } catch (e) {
    const err = e as Error;
    const timedOut = err.name === "TimeoutError" || err.name === "AbortError";
    c.log?.({ ts: new Date(started).toISOString(), ...base, risk, outcome: "error", ms: now() - started, reason: timedOut ? "timeout" : err.message });
    const reason = timedOut ? `таймаут ${timeout / 1000} с: сервер не ответил` : explainFetchError(e);
    const maybeDone = timedOut && risk !== "read"
      ? "\nЗапрос мог выполниться на стенде. Прежде чем повторять, проверьте результат методом чтения." : "";
    return `${tag}\nОшибка запроса (повтор не выполнялся): ${redact(reason, [c.token])}${maybeDone}`;
  }
}
