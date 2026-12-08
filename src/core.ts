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
}
export interface Config {
  pinned?: string;
  profiles: Record<string, Profile>;
}
export interface CatalogEntry {
  risk: Risk;
  description?: string;
  example?: unknown;
}
export interface TokenInfo {
  customerId?: string;
  clientId?: string;
  expiresAt?: Date;
  expired: boolean;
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
      clientId: typeof payload.clientId === "string" ? payload.clientId : undefined,
      expiresAt,
      expired: expiresAt ? expiresAt.getTime() < now : false,
    };
  } catch {
    return { expired: false };
  }
}

export function banner(name: string, p: Profile, info: TokenInfo): string {
  const zone = p.zone.toUpperCase();
  const mode = p.zone === "prod" ? (prodWritable(p) ? " · ЗАПИСЬ РАЗРЕШЕНА" : " · только чтение") : "";
  const warn = p.zone === "prod" ? "⚠ " : "";
  const exp = info.expired ? " · токен истёк" : "";
  return `${warn}exolve-api-mcp: стенд ${zone} · профиль ${name} · customer ${info.customerId ?? "?"}${mode}${exp}`;
}

export function shortBanner(p: Profile, info: TokenInfo): string {
  return `[${p.zone.toUpperCase()} · customer ${info.customerId ?? "?"}]`;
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

export function loadCatalog(publicPath: string): Record<string, CatalogEntry> {
  const cat = JSON.parse(readFileSync(publicPath, "utf8")).methods as Record<string, CatalogEntry>;
  const localPath = join(homedir(), ".exolve-api-mcp", "catalog.local.json");
  if (existsSync(localPath)) Object.assign(cat, JSON.parse(readFileSync(localPath, "utf8")).methods ?? {});
  return cat;
}

export function normalizeMethod(m: string): string {
  return m.replace(/^\/+/, "");
}
