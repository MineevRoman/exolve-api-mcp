import test from "node:test";
import assert from "node:assert/strict";
import { classifyRisk, crawlDocs, htmlToText, isDocsUrl, pageLinks, parseMethodPage, riskOf, updateIndex } from "./docs.js";
import { mergeCatalog } from "./core.js";

const page = `<html><body><article>
<h2>Метод DoThing</h2>
<p>Применяется для теста &laquo;парсера&raquo;.</p>
<pre><code>POST: https://api.exolve.ru/thing/v1/DoThing</code></pre>
<h3>Входные параметры</h3>
<table><tr><th>Параметр</th><th>Тип</th><th>Описание</th></tr>
<tr><td><strong>id</strong></td><td>uint64</td><td>идентификатор</td></tr>
<tr><td>note</td><td>string</td><td>заметка</td></tr></table>
<h3>Примеры</h3>
<pre><code>{"id": 1}</code></pre>
<pre><code>{"ok": true}</code></pre>
</article></body></html>`;

test("method page becomes a catalog entry with params and examples", () => {
  const r = parseMethodPage(page, "https://exolve.ru/docs/ru/api-reference/x/");
  const e = r["thing/v1/DoThing"];
  assert.ok(e);
  assert.equal(e.http, "POST");
  assert.equal(e.title, "Метод DoThing");
  assert.equal(e.description, "Применяется для теста «парсера».");
  assert.deepEqual(e.params?.map((p) => [p.name, p.required]), [["id", true], ["note", false]]);
  assert.deepEqual(e.example, { id: 1 });
  assert.deepEqual(e.response, { ok: true });
});

test("overview page with many endpoints gives pointers only", () => {
  const many = [1, 2, 3].map((i) => `<pre>POST: https://api.exolve.ru/a/v1/M${i}</pre>`).join("") + `<pre>GET: https://api.exolve.ru/a/v1/GetM</pre>`;
  const r = parseMethodPage(`<article>${many}</article>`, "u");
  assert.deepEqual(Object.keys(r).sort(), ["a/v1/GetM", "a/v1/M1", "a/v1/M2", "a/v1/M3"]);
  assert.deepEqual(r["a/v1/GetM"], { risk: "read", http: "GET", docUrl: "u" });
  assert.equal(r["a/v1/M1"].params, undefined);
});

test("risk heuristic: getters read, sends and HLR lookups paid, rest write", () => {
  assert.equal(classifyRisk("messaging/v1/GetList"), "read");
  assert.equal(classifyRisk("messaging/v1/SendSMS"), "paid");
  assert.equal(classifyRisk("hlr/v1/GetHLRReport"), "paid");
  assert.equal(classifyRisk("number/v1/Buy"), "paid");
  assert.equal(classifyRisk("number/v1/Delete"), "write");
});

test("risk heuristic: any Send* or Make* is paid, not write", () => {
  for (const m of ["messaging/v1/SendBulkSMS", "messaging/v1/SendTemplate", "voice/v1/SendVoiceMessage", "call/v1/MakeVoiceMessage", "callback/v2/MakeCall"]) {
    assert.equal(classifyRisk(m), "paid", m);
  }
  assert.equal(classifyRisk("messaging/v1/GetSendStatus"), "read");
});

test("only https://exolve.ru/docs/ pages may be read", () => {
  assert.ok(isDocsUrl("https://exolve.ru/docs/ru/instructions/"));
  assert.ok(!isDocsUrl("http://exolve.ru/docs/ru/"));
  assert.ok(!isDocsUrl("https://exolve.ru.evil.com/docs/"));
  assert.ok(!isDocsUrl("https://exolve.ru/admin/"));
});

test("htmlToText keeps headings, tables and code", () => {
  const t = htmlToText(page);
  assert.match(t, /## Метод DoThing/);
  assert.match(t, /\| id \| uint64/);
  assert.match(t, /```\n\{"id": 1\}\n```/);
});

test("merge: risk from local > public > docs, verb from docs", () => {
  const m = mergeCatalog(
    { "a/v1/X": { risk: "paid", description: "pub" } },
    { "a/v1/X": { risk: "read", http: "GET", description: "docs", title: "T" }, "a/v1/Y": { risk: "write" } },
    { "a/v1/Y": { risk: "read" } },
  );
  assert.equal(m["a/v1/X"].risk, "paid");
  assert.equal(m["a/v1/X"].http, "GET");
  assert.equal(m["a/v1/X"].description, "docs");
  assert.equal(m["a/v1/Y"].risk, "read");
});

test("merge: docs description wins, own description becomes a note", () => {
  const m = mergeCatalog({}, { "a/v1/X": { risk: "read", description: "из доки" } }, { "a/v1/X": { risk: "read", description: "проверено на test" } });
  assert.equal(m["a/v1/X"].description, "из доки");
  assert.equal(m["a/v1/X"].note, "проверено на test");
  assert.equal(mergeCatalog({ "a/v1/Y": { risk: "read", description: "своё" } }, {}, {})["a/v1/Y"].description, "своё");
});

test("merge: own note is kept when the documentation does not cover the method", () => {
  const m = mergeCatalog({}, {}, { "a/v1/Z": { risk: "read", description: "из proto", note: "проверено на test" } });
  assert.equal(m["a/v1/Z"].description, "из proto");
  assert.equal(m["a/v1/Z"].note, "проверено на test");
});

test("merge: missing docs example, response and params do not erase the public ones", () => {
  const m = mergeCatalog(
    { "a/v1/X": { risk: "paid", example: { n: 1 }, response: { ok: true }, params: [{ name: "n", type: "int", required: true, description: "" }] } },
    { "a/v1/X": { risk: "write", http: "POST", description: "docs", example: undefined, response: undefined, params: [] } },
    {},
  );
  assert.deepEqual(m["a/v1/X"].example, { n: 1 });
  assert.deepEqual(m["a/v1/X"].response, { ok: true });
  assert.equal(m["a/v1/X"].params?.length, 1);
  assert.equal(m["a/v1/X"].description, "docs");
});

test("merge: docs example still wins over the public one when present", () => {
  const m = mergeCatalog({ "a/v1/X": { risk: "read", example: { old: 1 } } }, { "a/v1/X": { risk: "read", example: { new: 1 } } }, {});
  assert.deepEqual(m["a/v1/X"].example, { new: 1 });
});

test("risk of a call: catalog entry wins, unknown method falls back to the name heuristic", () => {
  const cat = { "messaging/v1/SendSMS": { risk: "paid" as const }, "x/v1/SendNothing": { risk: "read" as const } };
  assert.equal(riskOf(cat, "messaging/v1/SendBulkSMS"), "paid");
  assert.equal(riskOf(cat, "x/v1/SendNothing"), "read");
  assert.equal(riskOf(cat, "x/v1/GetThing"), "read");
  assert.equal(riskOf(cat, "x/v1/Delete"), "write");
});

test("pageLinks lists documentation links of the article, absolute and unique", () => {
  const html = `<nav><a href="/docs/ru/nav/">nav</a></nav><article><a href="/docs/ru/a">a</a><a href="/docs/ru/a/#x">a2</a><a href="https://other/">o</a><a href="/docs/ru/b/">b</a></article>`;
  assert.deepEqual(pageLinks(html), ["https://exolve.ru/docs/ru/a/", "https://exolve.ru/docs/ru/b/"]);
});

test("updateIndex adds pointers, keeps hand-written fields, reports vanished methods", () => {
  const r = updateIndex(
    {
      "messaging/v1/SendSMS": { risk: "paid", description: "своё", verified: "proto" },
      "old/v1/Gone": { risk: "read", docUrl: "https://exolve.ru/docs/old/" },
      "own/v1/Local": { risk: "write" },
    },
    {
      "messaging/v1/SendSMS": { risk: "paid", http: "POST", docUrl: "https://exolve.ru/docs/sms/", description: "из доки" },
      "messaging/v1/GetRegions": { risk: "read", http: "GET", docUrl: "https://exolve.ru/docs/regions/", description: "текст", params: [] },
    },
  );
  assert.deepEqual(r.methods["messaging/v1/SendSMS"], { risk: "paid", description: "своё", verified: "proto", http: "POST", docUrl: "https://exolve.ru/docs/sms/" });
  assert.deepEqual(r.methods["messaging/v1/GetRegions"], { risk: "read", http: "GET", docUrl: "https://exolve.ru/docs/regions/" });
  assert.deepEqual(r.added, ["messaging/v1/GetRegions"]);
  assert.deepEqual(r.gone, ["old/v1/Gone"]);
  assert.ok(r.methods["own/v1/Local"]);
  assert.deepEqual(Object.keys(r.methods), [...Object.keys(r.methods)].sort());
});

test("crawlDocs stops at maxPages", async () => {
  let fetched = 0;
  const fetchPage = async () => {
    fetched++;
    return `<article>${Array.from({ length: 5 }, (_, i) => `<a href="/docs/ru/api-reference/p${fetched}-${i}/">x</a>`).join("")}</article>`;
  };
  await crawlDocs({ fetchPage, maxPages: 7, delayMs: 0 });
  assert.equal(fetched, 7);
});

test("method page with a hyphenated section is parsed", () => {
  const r = parseMethodPage(`<article><h1>Список звонков</h1><pre>POST: https://api.exolve.ru/statistics/call-history/v2/GetList</pre></article>`, "u");
  assert.deepEqual(Object.keys(r), ["statistics/call-history/v2/GetList"]);
  assert.equal(r["statistics/call-history/v2/GetList"].risk, "read");
});

test("risk heuristic: credential resets, secrets, token issuing and mass deletes are danger", () => {
  for (const m of ["campaign/v1/RevealRemoteSourceSecret", "messaging/v1/GenerateSMPPCredentials", "sip/v1/ChangePassword",
    "list/blacklist/v1/DeleteAll", "application/v1/GetToken", "application/v1/CreateToken", "x/v1/ResetPassword"]) {
    assert.equal(classifyRisk(m), "danger", m);
  }
  assert.equal(classifyRisk("hlr/v1/GenerateActivityScoreReport"), "paid");
  assert.equal(classifyRisk("push/v1/AddSipDevicePushToken"), "write");
});
