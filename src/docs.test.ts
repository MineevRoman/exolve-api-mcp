import test from "node:test";
import assert from "node:assert/strict";
import { classifyRisk, htmlToText, isDocsUrl, parseMethodPage } from "./docs.js";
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

test("overview page with many endpoints is skipped", () => {
  const many = [1, 2, 3].map((i) => `<pre>POST: https://api.exolve.ru/a/v1/M${i}</pre>`).join("");
  assert.deepEqual(parseMethodPage(`<article>${many}</article>`, "u"), {});
});

test("risk heuristic: getters read, sends and HLR lookups paid, rest write", () => {
  assert.equal(classifyRisk("messaging/v1/GetList"), "read");
  assert.equal(classifyRisk("messaging/v1/SendSMS"), "paid");
  assert.equal(classifyRisk("hlr/v1/GetHLRReport"), "paid");
  assert.equal(classifyRisk("number/v1/Buy"), "paid");
  assert.equal(classifyRisk("number/v1/Delete"), "write");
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
