// Public Exolve documentation. The package ships only an index (method → verb, risk, page link) built by the
// maintainer with `update-catalog`; the agent reads the page itself with read_docs when it needs details.
// `sync-docs` (optional) caches descriptions and parameters on the user's machine.
import type { CatalogEntry, Risk } from "./core.js";

export const DOCS_ORIGIN = "https://exolve.ru";
export const DOCS_ROOTS = ["/docs/ru/api-reference/", "/docs/ru/instructions/"];

export interface DocParam { name: string; type: string; required: boolean; description: string; group?: string }
export interface DocEntry extends CatalogEntry {
  title?: string;
  docUrl?: string;
  params?: DocParam[];
  response?: unknown;
}
export interface Guide { title: string; url: string; summary: string }
export interface DocsFile { source: string; syncedAt: string; methods: Record<string, DocEntry>; guides: Guide[] }

const ENT: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", nbsp: " ", laquo: "«", raquo: "»", mdash: "—", ndash: "–" };
function decode(s: string): string {
  return s.replace(/&(#?\w+);/g, (m, e: string) =>
    ENT[e] ?? (e.startsWith("#x") ? String.fromCodePoint(parseInt(e.slice(2), 16)) : e.startsWith("#") ? String.fromCodePoint(+e.slice(1)) : m));
}
const inline = (h: string) => decode(h.replace(/<br\s*\/?>/g, "\n").replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim();
const block = (h: string) => decode(h.replace(/<br\s*\/?>/g, "\n").replace(/<[^>]+>/g, "")).trim();

function article(html: string): string {
  const a = html.match(/<article[\s\S]*?<\/article>/) ?? html.match(/<main[\s\S]*?<\/main>/);
  return (a ? a[0] : html).replace(/<(script|style|svg|button|nav)[\s\S]*?<\/\1>/g, "");
}

/** Readable text of a documentation page: headings, paragraphs, tables as `|` rows, code blocks fenced. */
export function htmlToText(html: string): string {
  let h = article(html);
  h = h.replace(/<pre[^>]*>([\s\S]*?)<\/pre>/g, (_, c: string) => "\n```\n" + block(c) + "\n```\n");
  h = h.replace(/<h([1-4])[^>]*>/g, (_, n: string) => "\n" + "#".repeat(+n) + " ")
    .replace(/<\/(h\d|p|li|tr|div)>/g, "\n")
    .replace(/<(td|th)[^>]*>/g, " | ");
  return decode(h.replace(/<[^>]+>/g, "")).replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** Paid methods: they send traffic, buy resources or run billable lookups. Everything else that is not a getter is "write". */
const PAID = [
  /\/Send[A-Za-z0-9_]*$/,
  /\/Make[A-Za-z0-9_]*$/,
  /^number\/v1\/Buy$/,
  /^hlr\/v\d+\/(Get|Generate)[A-Za-z]+$/,
  /^campaign\/v1\/Create$/,
  /^media\/v1\/Synthesize(AndSave)?$/,
];
const READ = /\/(Get[A-Za-z]*|Check[A-Za-z]*|Download[A-Za-z]*)$/;
/** Methods that reset credentials, reveal secrets, issue tokens or delete everything at once. */
const DANGER = [
  /\/Reveal[A-Za-z]*$/,
  /\/Reset[A-Za-z]*$/,
  /\/ChangePassword$/,
  /\/Generate[A-Za-z]*Credentials$/,
  /\/DeleteAll$/,
  /^application\/v\d+\/[A-Za-z]*Token$/,
  /^tokenapi\//,
];

export function classifyRisk(path: string): Risk {
  if (DANGER.some((re) => re.test(path))) return "danger";
  if (PAID.some((re) => re.test(path))) return "paid";
  return READ.test(path) ? "read" : "write";
}

/** Risk of a call: the catalog entry if any, otherwise the name heuristic (an unknown Send* must not pass as write). */
export function riskOf(catalog: Record<string, CatalogEntry>, method: string): Risk {
  return catalog[method]?.risk ?? classifyRisk(method);
}

const tryJson = (s?: string): unknown => {
  if (!s) return undefined;
  try { return JSON.parse(s); } catch { return s; }
};

/** Parse an api-reference method page. Overview pages (many endpoints) return nothing. */
export function parseMethodPage(html: string, url: string): Record<string, DocEntry> {
  const art = article(html);
  const eps = [...decode(art.replace(/<[^>]+>/g, " ")).matchAll(/(POST|GET):\s*https:\/\/api\.exolve\.ru\/([A-Za-z0-9_/-]+)/g)];
  const endpoints = new Map<string, "GET" | "POST">();
  for (const e of eps) {
    const p = e[2].replace(/\/{2,}/g, "/");
    if (/^[a-z][a-z-]*(\/[A-Za-z0-9_-]+)*\/v\d+\/[A-Za-z0-9_]+$/.test(p)) endpoints.set(p, e[1] as "GET" | "POST");
  }
  if (endpoints.size === 0) return {};
  if (endpoints.size > 2) {
    // Overview page with many methods: keep only the pointers, the agent reads the page itself.
    const out: Record<string, DocEntry> = {};
    for (const [path, http] of endpoints) out[path] = { risk: classifyRisk(path), http, docUrl: url };
    return out;
  }

  const parts = art.split(/(?=<h[23][^>]*>)/);
  const heading = (p: string) => inline((p.match(/<h[23][^>]*>([\s\S]*?)<\/h[23]>/) ?? ["", ""])[1]);
  const section = (re: RegExp) => parts.find((p) => re.test(heading(p)));
  const title = inline((art.match(/<h[12][^>]*>([\s\S]*?)<\/h[12]>/) ?? ["", ""])[1]);
  const summary = inline((art.match(/<p[^>]*>([\s\S]*?)<\/p>/) ?? ["", ""])[1]).slice(0, 300);

  const params: DocParam[] = [];
  const input = section(/^Входные параметры/i);
  if (input) {
    for (const tm of input.matchAll(/(?:<h4[^>]*>([\s\S]*?)<\/h4>[\s\S]*?)?<table[\s\S]*?<\/table>/g)) {
      const group = tm[1] ? inline(tm[1]) : "";
      for (const row of tm[0].matchAll(/<tr[\s\S]*?<\/tr>/g)) {
        const cells = [...row[0].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((c) => c[1]);
        if (cells.length < 3) continue;
        const name = inline(cells[0]);
        if (!name || /^параметр$/i.test(name)) continue;
        params.push({
          name, type: inline(cells[1]), required: /<(strong|b)\b/.test(cells[0]),
          description: inline(cells.slice(2).join(" ")).slice(0, 200), ...(group ? { group } : {}),
        });
      }
    }
  }
  const ex = section(/^Пример/i);
  const blocks = ex ? [...ex.matchAll(/<pre[^>]*>([\s\S]*?)<\/pre>/g)].map((m) => block(m[1])) : [];

  const out: Record<string, DocEntry> = {};
  for (const [path, http] of endpoints) {
    out[path] = {
      risk: classifyRisk(path), http, title, description: summary, docUrl: url,
      params, example: tryJson(blocks[0]), response: tryJson(blocks[1]),
    };
  }
  return out;
}

export function parseGuide(html: string, url: string): Guide {
  const art = article(html);
  const h1 = inline((art.match(/<h1[^>]*>([\s\S]*?)<\/h1>/) ?? ["", ""])[1]);
  const pageTitle = inline((html.match(/<title[^>]*>([\s\S]*?)<\/title>/) ?? ["", ""])[1]).split(" | ")[0].replace(/^Метод\s+/, "");
  return {
    title: h1 || pageTitle || url,
    url,
    summary: inline((art.match(/<p[^>]*>([\s\S]*?)<\/p>/) ?? ["", ""])[1]).slice(0, 300),
  };
}

/** Links from a documentation page to other documentation pages, absolute and without duplicates. */
export function pageLinks(html: string, max = 80): string[] {
  const out = new Set<string>();
  for (const m of article(html).matchAll(/href="(\/docs\/[^"#?]*)"/g)) {
    out.add(DOCS_ORIGIN + (m[1].endsWith("/") ? m[1] : m[1] + "/"));
    if (out.size >= max) break;
  }
  return [...out];
}

export interface IndexUpdate { methods: Record<string, CatalogEntry>; added: string[]; gone: string[] }

/**
 * Maintainer step before a release: add methods found in the documentation to the shipped index
 * (verb, heuristic risk, link) without touching anything already written by hand. Methods that disappeared
 * from the documentation are reported, never deleted.
 */
export function updateIndex(existing: Record<string, CatalogEntry>, docs: Record<string, DocEntry>): IndexUpdate {
  const methods: Record<string, CatalogEntry> = {};
  const added: string[] = [];
  for (const [m, e] of Object.entries(existing)) {
    const d = docs[m];
    methods[m] = d ? { ...e, http: e.http ?? d.http, docUrl: e.docUrl ?? d.docUrl } : e;
  }
  for (const [m, d] of Object.entries(docs)) {
    if (methods[m]) continue;
    methods[m] = { risk: d.risk, ...(d.http === "GET" ? { http: "GET" as const } : {}), ...(d.docUrl ? { docUrl: d.docUrl } : {}) };
    added.push(m);
  }
  const gone = Object.keys(existing).filter((m) => !docs[m] && existing[m].docUrl);
  const sorted = Object.fromEntries(Object.keys(methods).sort().map((k) => [k, methods[k]]));
  return { methods: sorted, added: added.sort(), gone: gone.sort() };
}

/** Only pages of the public documentation may be fetched. */
export function isDocsUrl(u: string): boolean {
  try {
    const url = new URL(u);
    return url.protocol === "https:" && url.hostname === "exolve.ru" && url.pathname.startsWith("/docs/");
  } catch { return false; }
}

export async function fetchDocsPage(url: string): Promise<string> {
  if (!isDocsUrl(url)) throw new Error("Разрешены только страницы https://exolve.ru/docs/");
  const r = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.text();
}

export interface CrawlOptions {
  log?: (s: string) => void;
  /** Stop after this many pages (protects exolve.ru and the user from a runaway crawl). */
  maxPages?: number;
  /** Pause between requests, ms. */
  delayMs?: number;
  fetchPage?: (url: string) => Promise<string>;
}

/** Breadth-first crawl of the API reference and the instructions. */
export async function crawlDocs(opts: CrawlOptions = {}): Promise<DocsFile> {
  const { log = () => {}, maxPages = 400, delayMs = 150, fetchPage = fetchDocsPage } = opts;
  const seen = new Set<string>();
  const queue = [...DOCS_ROOTS];
  const methods: Record<string, DocEntry> = {};
  const guides: Guide[] = [];
  while (queue.length) {
    const p = queue.shift()!;
    if (seen.has(p)) continue;
    if (seen.size >= maxPages) { log(`достигнут предел ${maxPages} страниц, обход остановлен`); break; }
    seen.add(p);
    const url = DOCS_ORIGIN + p;
    let html: string;
    if (delayMs > 0 && seen.size > 1) await new Promise((r) => setTimeout(r, delayMs));
    try { html = await fetchPage(url); } catch (e) { log(`пропуск ${p}: ${(e as Error).message}`); continue; }
    if (p.startsWith("/docs/ru/api-reference/")) Object.assign(methods, parseMethodPage(html, url));
    else if (p !== "/docs/ru/instructions/") guides.push(parseGuide(html, url));
    for (const m of html.matchAll(/href="(\/docs\/ru\/(?:api-reference|instructions)\/[^"#?]*)"/g)) {
      const u = m[1].endsWith("/") ? m[1] : m[1] + "/";
      if (!seen.has(u)) queue.push(u);
    }
  }
  log(`страниц: ${seen.size}, методов: ${Object.keys(methods).length}, инструкций: ${guides.length}`);
  return { source: DOCS_ORIGIN + "/docs/ru/", syncedAt: new Date().toISOString(), methods, guides };
}
