// Methods that exist in the gateways but not in the public documentation.
// The maintainer points `update-catalog` at gateway sources (proto files, gin route files); the result goes to
// ~/.exolve-api-mcp/catalog.internal.json on the maintainer's machine and is never shipped in the package.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import type { CatalogEntry } from "./core.js";
import type { ResponseSchema } from "./humanize.js";
import { toRussian } from "./labels-ru.js";
import { classifyRisk } from "./docs.js";

export interface ProtoField { name: string; type: string; required: boolean; description: string }
export interface Route { path: string; http: "GET" | "POST"; rpc?: string; request?: string; response?: string; source: string; params?: ProtoField[]; schema?: ResponseSchema }

/** Remove comments and blank out string contents so that braces inside them do not break nesting. Offsets are kept. */
function mask(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") { out += " "; i++; }
      out += "\n";
    } else if (c === "/" && text[i + 1] === "*") {
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) { out += text[i] === "\n" ? "\n" : " "; i++; }
      out += "  "; i++;
    } else if (c === '"') {
      out += '"'; i++;
      while (i < text.length && text[i] !== '"') { if (text[i] === "\\") { out += " "; i++; } out += text[i] === "\n" ? "\n" : " "; i++; }
      out += '"';
    } else out += c;
  }
  return out;
}

/** Index of the brace that closes the one at `open` (in masked text). */
function closing(masked: string, open: number): number {
  let depth = 0;
  for (let i = open; i < masked.length; i++) {
    if (masked[i] === "{") depth++;
    else if (masked[i] === "}" && --depth === 0) return i;
  }
  return masked.length - 1;
}

const PATH = /^\/[a-z][a-z-]*(\/[A-Za-z0-9_-]+)*\/v\d+\/[A-Za-z0-9_]+$/;

/** rpc declarations with a google.api.http POST/GET binding. */
export function parseProtoRoutes(text: string, source: string): Route[] {
  const masked = mask(text);
  const out: Route[] = [];
  for (const m of masked.matchAll(/\brpc\s+(\w+)\s*\(\s*(?:stream\s+)?([\w.]+)\s*\)\s*returns\s*\(\s*(?:stream\s+)?([\w.]+)\s*\)\s*\{/g)) {
    const end = closing(masked, m.index! + m[0].length - 1);
    const body = text.slice(m.index!, end + 1);
    const http = /\b(post|get)\s*:\s*"([^"]+)"/.exec(body);
    if (!http || !PATH.test(http[2])) continue;
    out.push({ path: http[2].slice(1), http: http[1] === "get" ? "GET" : "POST", rpc: m[1], request: m[2].split(".").pop(), response: m[3].split(".").pop(), source });
  }
  return out;
}

const REQUIRED = /\b(min_len|min_bytes|min_items)\s*[:=]\s*[1-9]|\bgt\s*[:=]\s*0\b|\bgte\s*[:=]\s*1\b|\brequired\s*[:=]\s*true|field_behavior\)\s*=\s*REQUIRED/;

/** Top-level fields of every message (fields of oneof groups included, nested messages and enums skipped). */
export function parseProtoMessages(text: string): Record<string, ProtoField[]> {
  const masked = mask(text);
  const out: Record<string, ProtoField[]> = {};
  for (const m of masked.matchAll(/\bmessage\s+(\w+)\s*\{/g)) {
    const open = m.index! + m[0].length - 1;
    const end = closing(masked, open);
    // Statements at depth 1 of this message, oneof bodies flattened; nested message/enum bodies skipped.
    const fields: ProtoField[] = [];
    let i = open + 1, start = i, depth = 0, bracket = 0;
    while (i < end) {
      const c = masked[i];
      if (c === "[") bracket++;
      else if (c === "]") bracket--;
      else if (c === "{" && bracket === 0) {
        const head = masked.slice(start, i);
        if (/\b(message|enum)\s+\w+\s*$/.test(head)) { i = closing(masked, i) + 1; start = i; continue; }
        if (/\boneof\s+\w+\s*$/.test(head)) { start = i + 1; i++; depth++; continue; }
        i = closing(masked, i);
      } else if (c === "}" && depth > 0 && bracket === 0) { depth--; start = i + 1; }
      else if (c === ";" && bracket === 0) {
        const stmtMasked = masked.slice(start, i);
        const f = /^\s*(?:(optional|repeated)\s+)?(map\s*<[^>]+>|[\w.]+)\s+(\w+)\s*=\s*\d+/.exec(stmtMasked);
        if (f && f[2] !== "option" && f[2] !== "reserved") {
          const stmt = text.slice(start, i);
          const desc = /description\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(stmt)?.[1]
            ?? stmt.split("\n").filter((l) => /^\s*\/\//.test(l)).map((l) => l.replace(/^\s*\/\/\s?/, "")).join(" ").trim();
          fields.push({ name: f[3], type: (f[1] === "repeated" ? "repeated " : "") + f[2].replace(/\s+/g, ""), required: REQUIRED.test(stmt), description: desc.slice(0, 200) });
        }
        start = i + 1;
      }
      i++;
    }
    out[m[1]] = fields;
  }
  return out;
}

/** "ALPHA_NAME_STATUS_ACTIVE" in enum AlphaNameStatus → "active". */
function enumValueLabel(enumName: string, value: string): string {
  const prefix = enumName.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toUpperCase() + "_";
  const v = value.startsWith(prefix) ? value.slice(prefix.length) : value;
  return v.toLowerCase().replace(/_/g, " ");
}

/** Enums with their meaning: the trailing or leading comment if there is one, otherwise the value name. */
export function parseProtoEnums(text: string): Record<string, Record<string, string>> {
  const masked = mask(text);
  const out: Record<string, Record<string, string>> = {};
  for (const m of masked.matchAll(/\benum\s+(\w+)\s*\{/g)) {
    const open = m.index! + m[0].length - 1;
    const body = text.slice(open + 1, closing(masked, open));
    const values: Record<string, string> = {};
    let pending = "";
    for (const line of body.split("\n")) {
      const v = /^\s*(\w+)\s*=\s*(-?\d+)[^;]*;\s*(?:\/\/\s*(.*))?$/.exec(line);
      if (v) { values[v[2]] = (v[3] || pending || toRussian(enumValueLabel(m[1], v[1]))).trim(); pending = ""; continue; }
      const c = /^\s*\/\/\s*(.*)$/.exec(line);
      pending = c ? c[1] : "";
    }
    out[m[1]] = values;
  }
  return out;
}

/** Routes registered in gin: `.POST(\n "/messaging/v1/GetList"` and the like. */
export function parseGinRoutes(text: string, source: string): Route[] {
  const out: Route[] = [];
  for (const m of text.matchAll(/\.(POST|GET)\(\s*"([^"]+)"/g)) {
    if (PATH.test(m[2])) out.push({ path: m[2].slice(1), http: m[1] as "GET" | "POST", source });
  }
  return out;
}

function walk(dir: string, ext: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === ".git" || name === "node_modules" || name === "vendor" || name === "third_party") continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walk(p, ext));
    else if (name.endsWith(ext)) out.push(p);
  }
  return out;
}

/** "repo/path/inside/repo" for a file: the nearest directory with .git is the repository root. */
export function sourceLabel(file: string): string {
  for (let d = dirname(file); d !== dirname(d); d = dirname(d)) {
    if (existsSync(join(d, ".git"))) return `${basename(d)}/${relative(d, file)}`;
  }
  return basename(file);
}

/**
 * All routes of the proto files under `dir`, with request fields resolved without mixing packages:
 * the same file first, then the same directory, then the whole tree only when the message name is unique there.
 * Names like CreateRequest repeat in every service, so a global lookup would give another service's fields.
 */
export function routesFromProtoDir(dir: string): Route[] {
  const files = walk(dir, ".proto");
  const byFile = new Map<string, Record<string, ProtoField[]>>();
  const byDir = new Map<string, Record<string, ProtoField[][]>>();
  const global: Record<string, ProtoField[][]> = {};
  const enumsByFile = new Map<string, Record<string, Record<string, string>>>();
  const enumsByDir = new Map<string, Record<string, Record<string, string>[]>>();
  const enumsGlobal: Record<string, Record<string, string>[]> = {};
  const routes: (Route & { file: string })[] = [];
  for (const f of files) {
    const text = readFileSync(f, "utf8");
    const msgs = parseProtoMessages(text);
    byFile.set(f, msgs);
    const d = byDir.get(dirname(f)) ?? {};
    for (const [n, fields] of Object.entries(msgs)) { (d[n] ??= []).push(fields); (global[n] ??= []).push(fields); }
    byDir.set(dirname(f), d);
    const ens = parseProtoEnums(text);
    enumsByFile.set(f, ens);
    const ed = enumsByDir.get(dirname(f)) ?? {};
    for (const [n, v] of Object.entries(ens)) { (ed[n] ??= []).push(v); (enumsGlobal[n] ??= []).push(v); }
    enumsByDir.set(dirname(f), ed);
    routes.push(...parseProtoRoutes(text, sourceLabel(f)).map((r) => ({ ...r, file: f })));
  }
  const pick = <T>(file: string, n: string, inFile: Map<string, Record<string, T>>, inDir: Map<string, Record<string, T[]>>, all: Record<string, T[]>): T | undefined =>
    inFile.get(file)?.[n] ?? (inDir.get(dirname(file))?.[n]?.length === 1 ? inDir.get(dirname(file))![n][0] : undefined) ?? (all[n]?.length === 1 ? all[n][0] : undefined);
  const message = (file: string, n: string) => pick(file, n, byFile, byDir, global);
  const enumOf = (file: string, n: string) => pick(file, n, enumsByFile, enumsByDir, enumsGlobal);
  /** Response schema: the response message and every message and enum reachable from it. */
  const schemaFor = (file: string, response: string): ResponseSchema | undefined => {
    const root = message(file, response);
    if (!root) return undefined;
    const schema: ResponseSchema = { root: root.map((f) => ({ name: f.name, type: f.type })), messages: {}, enums: {} };
    const queue = root.map((f) => f.type);
    const seen = new Set<string>();
    while (queue.length) {
      const t = queue.shift()!.replace(/^repeated /, "").split(".").pop()!;
      if (seen.has(t)) continue;
      seen.add(t);
      const en = enumOf(file, t);
      if (en) { schema.enums[t] = en; continue; }
      const msg = message(file, t);
      if (msg) { schema.messages[t] = msg.map((f) => ({ name: f.name, type: f.type })); queue.push(...msg.map((f) => f.type)); }
    }
    return Object.keys(schema.enums).length ? schema : undefined;
  };
  return routes.map(({ file, ...r }) => {
    const params = r.request === undefined ? undefined : message(file, r.request);
    const schema = r.response ? schemaFor(file, r.response) : undefined;
    return { ...r, ...(params ? { params } : {}), ...(schema ? { schema } : {}) };
  });
}

export function routesFromGoFile(file: string): Route[] {
  return parseGinRoutes(readFileSync(file, "utf8"), sourceLabel(file));
}

/** Sections that are not part of the client API (back office, internal tools, other products). */
export const DEFAULT_EXCLUDE = [
  "manager/", "migrate/", "example/", "portal/", "customer/", "robot/", "scenario/", "script/", "variable/", "ml/",
  "agent/", "bots/", "bot/", "keyword/", "account/", "client/", "contact/", "note/", "organization/", "pipeline/",
  "tag/", "task/", "api/", "v1/", "delivery/",
];

/** Source files of back-office gateways: their routes may look like client paths but are not client API. */
export const EXCLUDE_SOURCES = ["/manager/"];

export interface InternalUpdate { methods: Record<string, CatalogEntry>; added: string[]; gone: string[] }

/** Fields that the maintainer may have written by hand in the internal catalog; regeneration keeps them. */
const MANUAL: (keyof CatalogEntry)[] = ["risk", "description", "note", "verified", "auth", "timeoutMs", "example", "http"];

/**
 * Build the internal catalog: every route that is not in the documented index and not excluded becomes
 * an `undocumented` entry with parameters from the proto. Hand-written fields of existing entries are kept.
 */
export function buildInternal(
  existing: Record<string, CatalogEntry>, documented: Record<string, CatalogEntry>, routes: Route[], exclude = DEFAULT_EXCLUDE,
): InternalUpdate {
  const methods: Record<string, CatalogEntry> = {};
  const added: string[] = [];
  for (const r of routes) {
    if (documented[r.path] && !documented[r.path].undocumented) continue;
    if (exclude.some((p) => r.path.startsWith(p))) continue;
    if (EXCLUDE_SOURCES.some((s) => r.source.includes(s))) continue;
    const prev = methods[r.path] ?? existing[r.path];
    const generated: CatalogEntry = {
      risk: classifyRisk(r.path), undocumented: true, source: r.source,
      ...(r.http === "GET" ? { http: "GET" as const } : {}),
      ...(r.params?.length ? { params: r.params } : {}),
      ...(r.schema ? { schema: r.schema } : {}),
    };
    const manual = Object.fromEntries(MANUAL.filter((k) => prev?.[k] !== undefined).map((k) => [k, prev![k]]));
    const params = prev?.verified && prev.params ? prev.params : generated.params ?? prev?.params;
    const schema = generated.schema ?? prev?.schema;
    methods[r.path] = { ...generated, ...manual, ...(params ? { params } : {}), ...(schema ? { schema } : {}), source: prev?.source && !existing[r.path] ? prev.source : r.source };
    if (!existing[r.path] && !added.includes(r.path)) added.push(r.path);
  }
  const gone = Object.keys(existing).filter((m) => !methods[m]);
  const sorted = Object.fromEntries(Object.keys(methods).sort().map((k) => [k, methods[k]]));
  return { methods: sorted, added: added.sort(), gone: gone.sort() };
}
