// Human-readable responses: enum codes are replaced by their meaning ("operator": 1 → "МТС").
// Documented methods: the response schema comes from the method's documentation page (cached on disk, not shipped).
// Undocumented methods: the schema comes from the gateway proto enums (internal catalog).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export interface SchemaField { name: string; type: string }
/** root: top-level fields of the response; types: message types (fields) and enums (code → meaning). */
export interface ResponseSchema {
  root: SchemaField[];
  messages: Record<string, SchemaField[]>;
  enums: Record<string, Record<string, string>>;
}

const ENT: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", nbsp: " ", laquo: "«", raquo: "»", mdash: "—", ndash: "–" };
const text = (h: string) => h.replace(/<br\s*\/?>/g, " ").replace(/<[^>]+>/g, "")
  .replace(/&(#?\w+);/g, (m, e: string) => ENT[e] ?? (e.startsWith("#x") ? String.fromCodePoint(parseInt(e.slice(2), 16)) : e.startsWith("#") ? String.fromCodePoint(+e.slice(1)) : m))
  .replace(/\s+/g, " ").trim();

/** Last identifier of a documented type: "enum AlphaNameStatus" → AlphaNameStatus, "array AlphaName" → AlphaName. */
export function typeName(t: string): string {
  const words = t.replace(/[^\wА-Яа-я]+/g, " ").trim().split(" ");
  return words[words.length - 1] ?? "";
}

/** Turn an enum description into a short label: drop the repeated subject, keep the meaning. */
export function shortLabel(s: string): string {
  return s.replace(/^имя отправителя \(альфа-имя\)\s*/i, "").replace(/\s+и готово к использованию$/i, "").replace(/[.;]\s*$/, "").trim();
}

/** Response schema from a documentation page: the «Выходные параметры» section with its sub-tables. */
export function parseResponseSchema(html: string): ResponseSchema | undefined {
  const art = (html.match(/<article[\s\S]*?<\/article>/) ?? html.match(/<main[\s\S]*?<\/main>/) ?? [html])[0];
  const parts = art.split(/(?=<h[23][^>]*>)/);
  const out = parts.find((p) => /^Выходные параметры/i.test(text((p.match(/<h[23][^>]*>([\s\S]*?)<\/h[23]>/) ?? ["", ""])[1])));
  if (!out) return undefined;
  const schema: ResponseSchema = { root: [], messages: {}, enums: {} };
  for (const tm of out.matchAll(/(?:<h4[^>]*>([\s\S]*?)<\/h4>[\s\S]*?)?<table[\s\S]*?<\/table>/g)) {
    const group = tm[1] ? text(tm[1]) : "";
    const rows = [...tm[0].matchAll(/<tr[\s\S]*?<\/tr>/g)]
      .map((r) => [...r[0].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((c) => text(c[1])))
      .filter((c) => c.length >= 3 && c[0] && !/^параметр$/i.test(c[0]));
    if (!rows.length) continue;
    if (group && rows.every((c) => /^-?\d+$/.test(c[0]) && /enum/i.test(c[1]))) {
      schema.enums[typeName(group)] = Object.fromEntries(rows.map((c) => [c[0], shortLabel(c.slice(2).join(" "))]));
    } else {
      const fields = rows.map((c) => ({ name: c[0], type: c[1] }));
      if (group) schema.messages[typeName(group)] = fields; else schema.root.push(...fields);
    }
  }
  return schema.root.length || Object.keys(schema.enums).length ? schema : undefined;
}

/** Replace enum codes by their meaning, following field types through nested objects and arrays. */
export function humanize(data: unknown, schema: ResponseSchema): unknown {
  const walk = (v: unknown, fields: SchemaField[] | undefined): unknown => {
    if (Array.isArray(v)) return v.map((x) => walk(x, fields));
    if (!v || typeof v !== "object") return v;
    return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => {
      const f = fields?.find((f) => f.name === k);
      if (!f) return [k, x];
      const t = typeName(f.type);
      const en = schema.enums[t];
      const label = (y: unknown) => (typeof y === "number" || (typeof y === "string" && /^-?\d+$/.test(y))) && en?.[String(y)] !== undefined ? en[String(y)] : y;
      if (en) return [k, Array.isArray(x) ? x.map(label) : label(x)];
      if (schema.messages[t]) return [k, walk(x, schema.messages[t])];
      return [k, x];
    }));
  };
  return walk(data, schema.root);
}

/**
 * Proto gives the full structure (every field), the documentation gives Russian meanings.
 * Walk by the proto structure when there is one; for each enum take the documentation's words first.
 */
export function mergeSchemas(proto?: ResponseSchema, docs?: ResponseSchema): ResponseSchema | undefined {
  if (!proto) return docs;
  if (!docs) return proto;
  const enums: Record<string, Record<string, string>> = { ...docs.enums };
  for (const [n, v] of Object.entries(proto.enums)) enums[n] = { ...v, ...(docs.enums[n] ?? {}) };
  return { root: proto.root, messages: { ...docs.messages, ...proto.messages }, enums };
}

/** Humanize a raw JSON response; non-JSON or schema-less responses are returned unchanged. */
export function humanizeText(raw: string, schema: ResponseSchema | undefined): string {
  if (!schema) return raw;
  try { return JSON.stringify(humanize(JSON.parse(raw), schema)); } catch { return raw; }
}

const TTL = 7 * 24 * 3600 * 1000;

/** Disk cache of schemas parsed from documentation pages. */
export function schemaCache(dir = join(homedir(), ".exolve-api-mcp", "schemas"), fetchPage?: (url: string) => Promise<string>, now = Date.now) {
  const mem = new Map<string, ResponseSchema | null>();
  return async (method: string, docUrl: string | undefined): Promise<ResponseSchema | undefined> => {
    if (!docUrl || !fetchPage) return undefined;
    if (mem.has(method)) return mem.get(method) ?? undefined;
    const file = join(dir, method.replace(/[^A-Za-z0-9]+/g, "_") + ".json");
    try {
      if (existsSync(file)) {
        const c = JSON.parse(readFileSync(file, "utf8")) as { at: number; url: string; schema: ResponseSchema | null };
        if (c.url === docUrl && now() - c.at < TTL) { mem.set(method, c.schema); return c.schema ?? undefined; }
      }
    } catch { /* broken cache entry: refetch */ }
    let schema: ResponseSchema | null = null;
    try { schema = parseResponseSchema(await fetchPage(docUrl)) ?? null; } catch { mem.set(method, null); return undefined; }
    mem.set(method, schema);
    try { mkdirSync(dir, { recursive: true }); writeFileSync(file, JSON.stringify({ at: now(), url: docUrl, schema })); } catch { /* cache is optional */ }
    return schema ?? undefined;
  };
}
