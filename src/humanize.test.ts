import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { humanize, humanizeText, mergeSchemas, parseResponseSchema, schemaCache, shortLabel } from "./humanize.js";
import { parseProtoEnums } from "./proto.js";
import { toRussian } from "./labels-ru.js";

const page = `<article><h2>Метод GetAlphaNames</h2>
<h3>Входные параметры</h3><table><tr><td>x</td><td>string</td><td>y</td></tr></table>
<h3>Выходные параметры</h3>
<table><tr><th>Параметр</th><th>Тип</th><th>Описание</th></tr>
<tr><td>alpha_names</td><td>array AlphaName</td><td>список</td></tr></table>
<h4>AlphaName</h4><table><tr><td>resource_id</td><td>uint64</td><td>id</td></tr>
<tr><td>status</td><td>enum AlphaNameStatus</td><td>статус</td></tr>
<tr><td>operators</td><td>array AlphaNameOperator</td><td>операторы</td></tr></table>
<h4>AlphaNameStatus</h4><table><tr><td>1</td><td>enum</td><td>имя отправителя (альфа-имя) активно и готово к использованию</td></tr>
<tr><td>2</td><td>enum</td><td>имя отправителя (альфа-имя) неактивно</td></tr></table>
<h4>AlphaNameOperator</h4><table><tr><td>operator</td><td>enum Operator</td><td>оператор</td></tr>
<tr><td>status</td><td>enum ApprovalStatus</td><td>статус</td></tr></table>
<h4>Operator</h4><table><tr><td>1</td><td>enum</td><td>МТС</td></tr><tr><td>4</td><td>enum</td><td>Теле2</td></tr></table>
<h4>ApprovalStatus</h4><table><tr><td>2</td><td>enum</td><td>имя отправителя (альфа-имя) согласовано с оператором</td></tr></table>
<h3>Пример</h3></article>`;

test("response schema from the documentation: root fields, nested types, enums with short labels", () => {
  const s = parseResponseSchema(page)!;
  assert.deepEqual(s.root, [{ name: "alpha_names", type: "array AlphaName" }]);
  assert.equal(s.enums.AlphaNameStatus["1"], "активно");
  assert.equal(s.enums.ApprovalStatus["2"], "согласовано с оператором");
  assert.equal(s.enums.Operator["4"], "Теле2");
  assert.equal(s.messages.AlphaName.length, 3);
});

test("humanize replaces codes by words in nested objects; ids, unknown codes and other fields stay", () => {
  const s = parseResponseSchema(page)!;
  const out = humanize({ alpha_names: [{ resource_id: "742686", status: 1, operators: [{ operator: 1, status: 2, subscription_fee: 3000 }, { operator: 9, status: 2 }] }] }, s) as any;
  assert.deepEqual(out.alpha_names[0], {
    resource_id: "742686", status: "активно",
    operators: [{ operator: "МТС", status: "согласовано с оператором", subscription_fee: 3000 }, { operator: 9, status: "согласовано с оператором" }],
  });
  assert.equal(humanizeText("not json", s), "not json");
  assert.equal(humanizeText('{"x":1}', undefined), '{"x":1}');
});

test("shortLabel drops the repeated subject", () => {
  assert.equal(shortLabel("имя отправителя (альфа-имя) на согласовании у оператора"), "на согласовании у оператора");
  assert.equal(shortLabel("МТС"), "МТС");
});

test("schema cache fetches a page once and survives without network", async () => {
  let n = 0;
  const get = schemaCache(mkdtempSync(join(tmpdir(), "schemas-")), async () => { n++; return page; });
  assert.ok(await get("messaging/v1/GetAlphaNames", "https://exolve.ru/docs/x/"));
  assert.ok(await get("messaging/v1/GetAlphaNames", "https://exolve.ru/docs/x/"));
  assert.equal(n, 1);
  assert.equal(await get("x/v1/Y", undefined), undefined);
  const failing = schemaCache(mkdtempSync(join(tmpdir(), "schemas-")), async () => { throw new Error("offline"); });
  assert.equal(await failing("a/v1/B", "https://exolve.ru/docs/y/"), undefined);
});

test("proto enums: comments give the meaning, otherwise the value name without the enum prefix", () => {
  const e = parseProtoEnums(`enum CampaignStatus {
    CAMPAIGN_STATUS_UNSPECIFIED = 0;
    CAMPAIGN_STATUS_DRAFT = 1; // черновик
    // запущена
    CAMPAIGN_STATUS_RUNNING = 2;
    CAMPAIGN_STATUS_COMPLETED = 5 [deprecated = true];
  }`);
  assert.deepEqual(e.CampaignStatus, { "0": "не указано", "1": "черновик", "2": "запущена", "5": "завершено" });
});

test("merge: proto structure with every field, documentation words first, proto words as fallback", () => {
  const proto = { root: [{ name: "items", type: "repeated Item" }], messages: { Item: [{ name: "status", type: "CampaignStatus" }, { name: "contact_source_type", type: "ContactSourceType" }] },
    enums: { CampaignStatus: { "1": "draft", "5": "completed" }, ContactSourceType: { "2": "call list" } } };
  const docs = { root: [{ name: "items", type: "CampaignItem" }], messages: { CampaignItem: [{ name: "status", type: "enum CampaignStatus" }] }, enums: { CampaignStatus: { "1": "черновик" } } };
  const out = humanize({ items: [{ status: 1, contact_source_type: 2 }, { status: 5 }] }, mergeSchemas(proto, docs)!) as any;
  assert.deepEqual(out.items, [{ status: "черновик", contact_source_type: "call list" }, { status: "completed" }]);
  assert.equal(mergeSchemas(undefined, docs), docs);
});

test("toRussian: phrases, word by word, prefixes; untranslatable labels stay English", () => {
  assert.equal(toRussian("is finished"), "завершена");
  assert.equal(toRussian("number type def"), "мобильный");
  assert.equal(toRussian("call list"), "список контактов");
  assert.equal(toRussian("rejected alpha name not active"), "отклонено: альфа имя не активно");
  assert.equal(toRussian("basic ai agent model cotype pro 2"), "basic ai agent model cotype pro 2");
  assert.equal(toRussian("Остановлена клиентом"), "Остановлена клиентом");
});
