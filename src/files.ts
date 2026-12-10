// Binary payloads (audio, PDF, CSV in base64) do not fit into an MCP text answer and cannot be passed back by the agent.
// Responses: long base64 strings are saved to the files directory and replaced by the path.
// Requests: the agent names files from that directory, the server reads and base64-encodes them into the body.
// Only the files directory is used in both directions, so the agent cannot upload arbitrary local files.
import { mkdirSync, readFileSync, realpathSync, writeFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, sep } from "node:path";
import { expandHome } from "./core.js";

export function defaultFilesDir(): string {
  return join(homedir(), ".exolve-api-mcp", "files");
}

const B64 = /^[A-Za-z0-9+/\r\n]+={0,2}$/;
export const MIN_BINARY = 4096;

function extension(buf: Buffer): string {
  const head = buf.subarray(0, 8).toString("latin1");
  if (head.startsWith("RIFF")) return "wav";
  if (head.startsWith("%PDF")) return "pdf";
  if (head.startsWith("ID3") || (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0)) return "mp3";
  if (head.startsWith("OggS")) return "ogg";
  if (head.startsWith("PK")) return "zip";
  const sample = buf.subarray(0, 512).toString("utf8");
  return /^[\p{L}\p{N}\p{P}\p{Z}\r\n\t;,]*$/u.test(sample) ? (sample.includes(";") || sample.includes(",") ? "csv" : "txt") : "bin";
}

const TYPES: Record<string, string> = {
  "application/pdf": "pdf", "audio/wav": "wav", "audio/x-wav": "wav", "audio/mpeg": "mp3", "audio/ogg": "ogg", "application/zip": "zip",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx", "text/csv": "csv",
};

/** A response body that is not text (by content type or by bytes) is saved whole. Returns the path or undefined for text. */
export function saveBinaryBody(buf: Buffer, contentType: string, dir: string, method: string, now = Date.now(), dryRun = false): string | undefined {
  const ct = contentType.split(";")[0].trim().toLowerCase();
  const textual = !ct || /json|^text\/|xml|javascript/.test(ct);
  let utf8 = true;
  try { new TextDecoder("utf-8", { fatal: true }).decode(buf); } catch { utf8 = false; }
  if (textual && utf8) return undefined;
  if (!textual && utf8 && buf.length < 64) return undefined;
  if (dryRun) return "binary";
  let ext = TYPES[ct] ?? extension(buf);
  if (ext === "zip" && buf.includes(Buffer.from("xl/"))) ext = "xlsx";
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${method.replace(/[^A-Za-z0-9]+/g, "_")}-${now}.${ext}`);
  writeFileSync(file, buf, { mode: 0o600 });
  return file;
}

/** Replace long base64 strings in a JSON response by files in `dir`. Returns the new text and the saved paths. */
export function extractBinaries(raw: string, dir: string, method: string, now = Date.now()): { text: string; saved: string[] } {
  let data: unknown;
  try { data = JSON.parse(raw); } catch { return { text: raw, saved: [] }; }
  const saved: string[] = [];
  const stem = method.replace(/[^A-Za-z0-9]+/g, "_");
  const walk = (v: unknown, key: string): unknown => {
    if (typeof v === "string" && v.length >= MIN_BINARY && B64.test(v)) {
      const buf = Buffer.from(v, "base64");
      mkdirSync(dir, { recursive: true });
      const file = join(dir, `${stem}-${now}-${saved.length + 1}${key ? "-" + key.replace(/[^A-Za-z0-9_]+/g, "") : ""}.${extension(buf)}`);
      writeFileSync(file, buf, { mode: 0o600 });
      saved.push(file);
      return `«файл сохранён: ${file} (${buf.length} байт)»`;
    }
    if (Array.isArray(v)) return v.map((x) => walk(x, key));
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x, k)]));
    return v;
  };
  const out = walk(data, "");
  return saved.length ? { text: JSON.stringify(out), saved } : { text: raw, saved };
}

/** Save a whole response under a plain file name inside `dir` (no paths, no overwriting outside). */
export function saveResponse(buf: Buffer, name: string, dir: string): string {
  if (!/^[\w.-]+$/.test(name) || name.startsWith(".")) throw new Error(`имя файла без каталогов: ${name}`);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, name);
  writeFileSync(file, buf, { mode: 0o600 });
  return file;
}

/** Put base64 of files from `dir` into the body at dotted paths, e.g. {"file.content": "contacts.csv"}. */
export function attachFiles(body: Record<string, unknown>, files: Record<string, string>, dir: string): Record<string, unknown> {
  const root = (() => { mkdirSync(dir, { recursive: true }); return realpathSync(dir); })();
  const out = structuredClone(body);
  for (const [path, name] of Object.entries(files)) {
    const candidate = isAbsolute(expandHome(name)) ? expandHome(name) : join(root, name);
    if (!existsSync(candidate)) throw new Error(`файл не найден: ${name} (файлы берутся из ${root})`);
    const real = realpathSync(candidate);
    if (!real.startsWith(root + sep)) throw new Error(`файл вне каталога файлов: ${name}. Положите его в ${root}`);
    const keys = path.split(".");
    if (keys.some((k) => !k || k === "__proto__" || k === "constructor" || k === "prototype")) throw new Error(`недопустимый путь в теле: ${path}`);
    let node = out as Record<string, unknown>;
    for (const k of keys.slice(0, -1)) {
      if (!node[k] || typeof node[k] !== "object") node[k] = {};
      node = node[k] as Record<string, unknown>;
    }
    node[keys[keys.length - 1]] = readFileSync(real).toString("base64");
  }
  return out;
}
