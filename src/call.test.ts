import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rootCertificates } from "node:tls";
import { callMethod, cleanupHint, type CallInput, type CallLogEntry } from "./call.js";
import { tokenInfo, type CatalogEntry, type Profile } from "./core.js";
import { profileFetch, type FetchLike } from "./net.js";

const TOKEN = `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify({ customer_id: 7, exp: 4102444800 })).toString("base64url")}.signature123`;
const catalog: Record<string, CatalogEntry> = {
  "messaging/v1/GetList": { risk: "read", docUrl: "https://exolve.ru/docs/ru/list/" },
  "messaging/v1/GetRegions": { risk: "read", http: "GET" },
  "messaging/v1/SendSMS": { risk: "paid" },
  "number/v1/Delete": { risk: "write" },
  "callback/v1/Create": { risk: "write" },
  "callback/v1/Delete": { risk: "write" },
  "messaging/v1/CreateTemplate": { risk: "paid" },
  "messaging/v1/GenerateSMPPCredentials": { risk: "danger" },
  "media/v1/Upload": { risk: "write" },
  "sip/v1/Create": { risk: "write", timeoutMs: 50 },
  "application/v1/GetList": { risk: "read", auth: "web" },
};
const filesDir = mkdtempSync(join(tmpdir(), "exolve-files-"));

function setup(zone: Profile["zone"], reply = '{"ok":true}', status = 200, extra: Partial<Profile> = {}) {
  const calls: { url: string; method: string; body?: string; auth?: string; enc?: string }[] = [];
  const fetch: FetchLike = async (url, init) => {
    calls.push({ url, method: init.method, body: init.body, auth: init.headers.authorization, enc: init.headers["accept-encoding"] });
    return { status, ok: status < 400, text: async () => reply };
  };
  const profile: Profile = { zone, baseUrl: "https://api.x/", tokenFile: "-", ...extra };
  const log: CallLogEntry[] = [];
  const run = (method: string, body: Record<string, unknown> = {}, confirm = false, token = TOKEN, files?: Record<string, string>) =>
    callMethod({ profile, profileName: "t", token, info: tokenInfo(token), catalog, method, body, confirm, fetch, filesDir, files, log: (e) => log.push(e) } satisfies CallInput);
  return { calls, run, log };
}

test("call_method: read goes out as POST with bearer token and the banner", async () => {
  const { calls, run } = setup("test");
  const out = await run("/messaging/v1/GetList", { limit: 2 });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], { url: "https://api.x/messaging/v1/GetList", method: "POST", body: '{"limit":2}', auth: `Bearer ${TOKEN}`, enc: "identity" });
  assert.match(out, /^\[TEST · 7 · app \?\]\nPOST \/messaging\/v1\/GetList → HTTP 200\n\{"ok":true\}$/);
});

test("call_method: guards stop paid, unknown Send*, prod writes, bad paths and bad tokens before the network", async () => {
  const t = setup("test");
  assert.match(await t.run("messaging/v1/SendSMS"), /Отклонено \(paid\)/);
  assert.match(await t.run("messaging/v1/SendBulkSMS"), /Отклонено \(paid\)/);
  assert.match(await t.run("../admin"), /недопустимый путь/);
  assert.match(await t.run("a/-x/v1/Get"), /недопустимый путь/);
  assert.match(await t.run("a//v1/Get"), /недопустимый путь/);
  assert.match(await t.run("messaging/v1/GetList", {}, false, "garbage"), /не читается/);
  assert.match(await t.run("messaging/v1/GetRegions", { f: { x: 1 } }), /вложенные/);
  const p = setup("prod");
  assert.match(await p.run("messaging/v1/SendSMS", {}, true), /Прод только для чтения/);
  assert.match(await p.run("number/v1/Delete", {}, true), /Прод только для чтения/);
  assert.equal(t.calls.length + p.calls.length, 0);
});

test("call_method: paid with confirm goes out on test", async () => {
  const { calls, run } = setup("test");
  await run("messaging/v1/SendSMS", { text: "x" }, true);
  assert.equal(calls.length, 1);
});

test("call_method: hyphenated sections like statistics/call-history are allowed", async () => {
  const { calls, run } = setup("test");
  await run("statistics/call-history/v2/GetList", { limit: 1 });
  assert.equal(calls[0]?.url, "https://api.x/statistics/call-history/v2/GetList");
});

test("call_method: GET puts params in the query string", async () => {
  const { calls, run } = setup("test");
  const out = await run("messaging/v1/GetRegions", { a: 1 });
  assert.equal(calls[0].url, "https://api.x/messaging/v1/GetRegions?a=1");
  assert.equal(calls[0].method, "GET");
  assert.match(out, /GET \/messaging\/v1\/GetRegions/);
});

test("call_method: prod responses are masked, test responses are not", async () => {
  const reply = '{"receiver":"79603191234","text":"секрет"}';
  const p = await setup("prod", reply).run("messaging/v1/GetList");
  assert.ok(!p.includes("79603191234") && !p.includes("секрет"), p);
  const t = await setup("test", reply).run("messaging/v1/GetList");
  assert.ok(t.includes("79603191234"));
});

test("call_method: token in a response is redacted, long responses are cut", async () => {
  assert.ok(!(await setup("test", `echo ${TOKEN}`).run("messaging/v1/GetList")).includes(TOKEN));
  assert.match(await setup("test", "x".repeat(30_000)).run("messaging/v1/GetList"), /…обрезано$/);
});

test("call_method: HTTP 400 on an unverified method points to its documentation page", async () => {
  const out = await setup("test", '{"error":"bad"}', 400).run("messaging/v1/GetList");
  assert.match(out, /read_docs https:\/\/exolve\.ru\/docs\/ru\/list\//);
});

test("call_method: network error is reported without retry", async () => {
  let n = 0;
  const profile: Profile = { zone: "test", baseUrl: "https://api.x", tokenFile: "-" };
  const fetch: FetchLike = async () => { n++; throw Object.assign(new Error("fetch failed"), { cause: { code: "ECONNRESET" } }); };
  const out = await callMethod({ profile, token: TOKEN, info: tokenInfo(TOKEN), catalog, method: "messaging/v1/SendSMS", body: {}, confirm: true, fetch, filesDir });
  assert.equal(n, 1);
  assert.match(out, /повтор не выполнялся.*ECONNRESET/);
});

test("profileFetch: caFile is read once per file and a missing file fails loudly", () => {
  const dir = mkdtempSync(join(tmpdir(), "exolve-ca-"));
  const pem = join(dir, "ca.pem");
  writeFileSync(pem, rootCertificates[0]);
  assert.equal(typeof profileFetch({ zone: "pp", baseUrl: "x", tokenFile: "y", caFile: pem }), "function");
  assert.equal(typeof profileFetch({ zone: "pp", baseUrl: "x", tokenFile: "y" }), "function");
  assert.throws(() => profileFetch({ zone: "pp", baseUrl: "x", tokenFile: "y", caFile: join(dir, "nope.pem") }), /ENOENT/);
});

test("danger methods need confirm on every stand, including test", async () => {
  const t = setup("test", '{"login":"l","password":"p"}');
  assert.match(await t.run("messaging/v1/GenerateSMPPCredentials"), /Опасный метод/);
  assert.equal(t.calls.length, 0);
  const out = await t.run("messaging/v1/GenerateSMPPCredentials", {}, true);
  assert.equal(t.calls.length, 1);
  assert.ok(!out.includes('"password":"p"'), out);
  assert.match(out, /скрыто: секрет/);
});

test("confirmWrites makes writes on test ask for confirm", async () => {
  const t = setup("test", "{}", 200, { confirmWrites: true });
  assert.match(await t.run("number/v1/Delete"), /нужен confirm:true/);
  await t.run("number/v1/Delete", {}, true);
  assert.equal(t.calls.length, 1);
});

test("unknown non-read methods are rejected unless allowUnknown; unknown reads pass", async () => {
  const t = setup("test");
  assert.match(await t.run("x/v1/DoThing"), /нет в каталоге/);
  await t.run("x/v1/GetThing");
  assert.equal(t.calls.length, 1);
  const u = setup("test", "{}", 200, { allowUnknown: true });
  await u.run("x/v1/DoThing");
  assert.equal(u.calls.length, 1);
});

test("allow and deny prefixes of the profile", async () => {
  const d = setup("test", "{}", 200, { deny: ["application/", "messaging/v1/Send"] });
  assert.match(await d.run("messaging/v1/SendSMS", {}, true), /запрещён в профиле/);
  const a = setup("test", "{}", 200, { allow: ["messaging/v1/Get"] });
  assert.match(await a.run("number/v1/Delete", {}, true), /не разрешён в профиле/);
  await a.run("messaging/v1/GetList");
  assert.equal(d.calls.length + a.calls.length, 1);
});

test("methods that need a web token are rejected without a request", async () => {
  const t = setup("test");
  assert.match(await t.run("application/v1/GetList"), /токен личного кабинета/);
  assert.equal(t.calls.length, 0);
});

test("binary response is saved to the files directory and replaced by the path", async () => {
  const wav = Buffer.concat([Buffer.from("RIFF0000WAVEfmt "), Buffer.alloc(6000, 1)]).toString("base64");
  const out = await setup("test", JSON.stringify({ file: wav, name: "a" })).run("messaging/v1/GetList");
  const m = /файл сохранён: (\S+\.wav) \((\d+) байт\)/.exec(out);
  assert.ok(m, out);
  assert.ok(m[1].startsWith(filesDir));
  assert.equal(readFileSync(m[1]).length, +m[2]);
  assert.ok(!out.includes(wav.slice(0, 100)));
});

test("files from the files directory are put into the body; paths outside are refused", async () => {
  writeFileSync(join(filesDir, "contacts.csv"), "number;tz\n79990000000;UTC+3\n");
  const t = setup("test");
  await t.run("media/v1/Upload", { file: { name: "contacts.csv" } }, false, TOKEN, { "file.content": "contacts.csv" });
  const sent = JSON.parse(t.calls[0].body!);
  assert.equal(Buffer.from(sent.file.content, "base64").toString(), "number;tz\n79990000000;UTC+3\n");
  assert.equal(sent.file.name, "contacts.csv");
  const outside = join(mkdtempSync(join(tmpdir(), "outside-")), "secret.txt");
  writeFileSync(outside, "secret");
  assert.match(await t.run("media/v1/Upload", {}, false, TOKEN, { file: outside }), /вне каталога файлов/);
  symlinkSync(outside, join(filesDir, "link.txt"));
  assert.match(await t.run("media/v1/Upload", {}, false, TOKEN, { file: "link.txt" }), /вне каталога файлов/);
  assert.match(await t.run("media/v1/Upload", {}, false, TOKEN, { "__proto__.x": "contacts.csv" }), /недопустимый путь/);
  assert.equal(t.calls.length, 1);
});

test("after a create the answer names the delete method, or warns that there is none", async () => {
  assert.match(await setup("test", '{"callback_resource_id":"1"}').run("callback/v1/Create", {}), /Удалить его: callback\/v1\/Delete/);
  assert.match(cleanupHint(catalog, "messaging/v1/CreateTemplate"), /Удаляющего метода в каталоге нет/);
  assert.equal(cleanupHint(catalog, "messaging/v1/GetList"), "");
});

test("per-method timeout and a warning that a write may have gone through", async () => {
  const profile: Profile = { zone: "test", baseUrl: "https://api.x", tokenFile: "-" };
  const fetch: FetchLike = (_u, init) => new Promise((_, rej) => init.signal!.addEventListener("abort", () => rej(init.signal!.reason)));
  const out = await callMethod({ profile, token: TOKEN, info: tokenInfo(TOKEN), catalog, method: "sip/v1/Create", body: {}, confirm: false, fetch, filesDir });
  assert.match(out, /таймаут 0\.05 с/);
  assert.match(out, /мог выполниться/);
});

test("every call and rejection is logged without bodies", async () => {
  const t = setup("test", '{"receiver":"79990000000"}');
  await t.run("messaging/v1/GetList", { limit: 1 });
  await t.run("messaging/v1/SendSMS", { text: "секрет" });
  assert.equal(t.log.length, 2);
  assert.deepEqual([t.log[0].outcome, t.log[0].status, t.log[0].profile, t.log[0].customer], ["http", 200, "t", "7"]);
  assert.equal(t.log[1].outcome, "rejected");
  assert.ok(!JSON.stringify(t.log).includes("секрет") && !JSON.stringify(t.log).includes("79990000000"));
});

test("requests ask for an uncompressed answer", async () => {
  const t = setup("test");
  await t.run("messaging/v1/GetRegions");
  assert.equal(t.calls[0].enc, "identity");
  assert.ok(existsSync(filesDir));
});
