// Public Exolve documentation: crawl it on the user's machine and turn method pages into catalog entries.
// Nothing from the documentation is shipped in the repository; `sync-docs` builds a local file.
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
  /^messaging\/v1\/Send(SMS|Message)$/,
  /^call\/v1\/Make[A-Za-z]+$/,
  /^number\/v1\/Buy$/,
  /^hlr\/v\d+\/(Get|Generate)[A-Za-z]+$/,
  /^campaign\/v1\/Create$/,
  /^media\/v1\/Synthesize(AndSave)?$/,
];
const READ = /\/(Get[A-Za-z]*|Check[A-Za-z]*|Download[A-Za-z]*)$/;

export function classifyRisk(path: string): Risk {
  if (PAID.some((re) => re.test(path))) return "paid";
  return READ.test(path) ? "read" : "write";
}

const tryJson = (s?: string): unknown => {
  if (!s) return undefined;
  try { return JSON.parse(s); } catch { return s; }
};

/** Parse an api-reference method page. Overview pages (many endpoints) return nothing. */
export function parseMethodPage(html: string, url: string): Record<string, DocEntry> {
  const art = article(html);
  const eps = [...decode(art.replace(/<[^>]+>/g, " ")).matchAll(/(POST|GET):\s*https:\/\/api\.exolve\.ru\/([A-Za-z0-9_/]+)/g)];
  const endpoints = new Map<string, "GET" | "POST">();
  for (const e of eps) {
    const p = e[2].replace(/\/{2,}/g, "/");
    if (/^[a-z]+(\/[A-Za-z0-9_]+)*\/v\d+\/[A-Za-z0-9_]+$/.test(p)) endpoints.set(p, e[1] as "GET" | "POST");
  }
  if (endpoints.size === 0 || endpoints.size > 2) return {};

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

/** Breadth-first crawl of the API reference and the instructions. */
export async function crawlDocs(log: (s: string) => void = () => {}): Promise<DocsFile> {
  const seen = new Set<string>();
  const queue = [...DOCS_ROOTS];
  const methods: Record<string, DocEntry> = {};
  const guides: Guide[] = [];
  while (queue.length) {
    const p = queue.shift()!;
    if (seen.has(p)) continue;
    seen.add(p);
    const url = DOCS_ORIGIN + p;
    let html: string;
    try { html = await fetchDocsPage(url); } catch (e) { log(`пропуск ${p}: ${(e as Error).message}`); continue; }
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
