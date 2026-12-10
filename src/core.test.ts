import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildRequest, banner, explainFetchError, guard, loadCatalog, maskPhone, maskPii, maskSecrets, mergeCatalog, piiMasked, redact, shortBanner, tokenInfo, withAppName, type Profile } from "./core.js";

const mk = (zone: Profile["zone"], extra: Partial<Profile> = {}): Profile => ({ zone, baseUrl: "x", tokenFile: "y", ...extra });
const jwt = (payload: object) => `h.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.s`;

test("paid needs confirm", () => {
  assert.equal(guard(mk("test"), "paid", false, false).allowed, false);
  assert.equal(guard(mk("test"), "paid", true, false).allowed, true);
});
test("read is free everywhere", () => {
  assert.equal(guard(mk("prod"), "read", false, false).allowed, true);
});
test("prod blocks non-read by default", () => {
  delete process.env.EXOLVE_ALLOW_PROD;
  assert.equal(guard(mk("prod", { readOnly: false }), "paid", true, false).allowed, false);
});
test("prod writable only with env + readOnly:false", () => {
  process.env.EXOLVE_ALLOW_PROD = "1";
  assert.equal(guard(mk("prod", { readOnly: false }), "paid", true, false).allowed, true);
  assert.equal(guard(mk("prod"), "paid", true, false).allowed, false);
  delete process.env.EXOLVE_ALLOW_PROD;
});
test("write on pp needs confirm, on test does not", () => {
  assert.equal(guard(mk("pp"), "write", false, false).allowed, false);
  assert.equal(guard(mk("test"), "write", false, false).allowed, true);
});
test("expired token blocks", () => {
  assert.equal(guard(mk("test"), "read", true, true).allowed, false);
});
test("tokenInfo exposes only customer/client/exp", () => {
  const i = tokenInfo(jwt({ customer_id: 1, clientId: "app", exp: 4102444800, api_key: "SECRET" }));
  assert.deepEqual(Object.keys(i).sort(), ["clientId", "customerId", "expired", "expiresAt"]);
  assert.equal(i.customerId, "1");
});
test("redact masks token and JWT-shaped strings", () => {
  const t = jwt({ a: 1 }) + "AAAA";
  assert.ok(!redact(`Bearer ${t}`, [t]).includes(t));
  assert.ok(redact("x eyJhbGciOiJIUzI1.eyJzdWIiOiIxMjM0.abc", []).includes("***"));
});

test("banner: zone, customer, app name; no profile name, uuid or expiry", () => {
  const raw = tokenInfo(jwt({ customer_id: 7, clientId: "uuid-1", exp: 4102444800 }));
  const info = withAppName(mk("test"), raw, { "uuid-1": "MyApp" });
  const b = banner(mk("test"), info);
  assert.equal(b, "exolve-api-mcp: стенд TEST · customer 7 · MyApp");
  assert.ok(!b.includes("uuid-1") && !b.includes("2100"));
  assert.equal(shortBanner(mk("pp"), info), "[PP · 7 · MyApp]");
  assert.match(banner(mk("test"), raw), /приложение не определено/);
});
test("profile.appName overrides cache", () => {
  const raw = tokenInfo(jwt({ customer_id: 7, clientId: "uuid-1" }));
  assert.equal(withAppName(mk("test", { appName: "Pinned" }), raw, { "uuid-1": "Cached" }).appName, "Pinned");
});
test("explainFetchError gives a readable reason", () => {
  assert.match(explainFetchError(Object.assign(new Error("fetch failed"), { cause: { code: "ENOTFOUND" } })), /ENOTFOUND/);
  assert.match(explainFetchError(Object.assign(new Error("x"), { name: "TimeoutError" })), /таймаут/);
  assert.match(explainFetchError(Object.assign(new Error("fetch failed"), { cause: { code: "SELF_SIGNED_CERT_IN_CHAIN" } })), /NODE_EXTRA_CA_CERTS/);
});
test("client uuid is read from clientId, client_id or azp", () => {
  assert.equal(tokenInfo(jwt({ client_id: "a" })).clientId, "a");
  assert.equal(tokenInfo(jwt({ azp: "b" })).clientId, "b");
  assert.equal(tokenInfo(jwt({ clientId: "c", azp: "b" })).clientId, "c");
});
test("GET entry sends query string and no body; default is POST with JSON", () => {
  const g = buildRequest("https://h/", "a/v1/X", { risk: "read", http: "GET" }, { limit: 5, f: "a b" }, "T");
  assert.equal(g.url, "https://h/a/v1/X?limit=5&f=a+b");
  assert.equal(g.init.method, "GET");
  assert.equal(g.init.body, undefined);
  const p = buildRequest("https://h", "a/v1/Y", { risk: "read" }, { n: 1 }, "T");
  assert.equal(p.init.method, "POST");
  assert.equal(p.init.body, "{\"n\":1}");
  assert.equal(p.url, "https://h/a/v1/Y");
});

test("GET with a nested parameter is rejected instead of silently dropping it", () => {
  assert.throws(() => buildRequest("https://h", "a/v1/X", { risk: "read", http: "GET" }, { limit: 5, o: { x: 1 } }, "T"), /вложенные.*o/);
});

test("unreadable token is marked invalid and blocks every call", () => {
  for (const t of ["", "not-a-jwt", "a.b.c", `h.${Buffer.from("42").toString("base64url")}.s`]) {
    assert.equal(tokenInfo(t).invalid, true, t);
  }
  assert.equal(tokenInfo(jwt({ customer_id: 1 })).invalid, undefined);
  const g = guard(mk("test"), "read", false, false, true);
  assert.equal(g.allowed, false);
  assert.match(g.reason!, /tokenFile/);
  assert.match(banner(mk("test"), tokenInfo("garbage")), /токен не читается/);
});

test("PII is masked by default on prod only, profile flag overrides", () => {
  assert.equal(piiMasked(mk("prod")), true);
  assert.equal(piiMasked(mk("test")), false);
  assert.equal(piiMasked(mk("prod", { maskPii: false })), false);
  assert.equal(piiMasked(mk("pp", { maskPii: true })), true);
  assert.match(banner(mk("prod", { maskPii: false }), tokenInfo(jwt({ customer_id: 1 }))), /ПДн не скрываются/);
});

test("maskPii hides numbers and texts, keeps ids, statuses and alphanumeric sender names", () => {
  const raw = JSON.stringify({ messages: [{
    message_id: "646856360478116527", receiver: "79603191234", sender: "MyShop", number: "+7 (960) 319-12-34",
    text: "Код 1234", status: 3, note: "позвоните 89161234567",
  }] });
  const m = JSON.parse(maskPii(raw)).messages[0];
  assert.equal(m.message_id, "646856360478116527");
  assert.equal(m.receiver, "7960*****34");
  assert.equal(m.sender, "MyShop");
  assert.equal(m.number, "7960*****34");
  assert.equal(m.text, "«скрыто, 8 симв.»");
  assert.equal(m.status, 3);
  assert.equal(m.note, "позвоните 8916*****67");
  assert.equal(maskPii("plain 79603191234 text"), "plain 7960*****34 text");
  assert.equal(maskPhone("123"), "123");
  const d = JSON.parse(maskPii(JSON.stringify({ from: "2026-12-01", to: "2026-12-31", number: "900" })));
  assert.deepEqual(d, { from: "2026-12-01", to: "2026-12-31", number: "900" });
});

test("merge: a verified entry is not overridden by the documentation", () => {
  const m = mergeCatalog(
    { "a/v1/X": { risk: "read", verified: "proto 2026-12-10", description: "из proto", params: [{ name: "id", type: "uint64", required: true, description: "" }] } },
    { "a/v1/X": { risk: "write", http: "POST", description: "из доки", docUrl: "https://exolve.ru/docs/x/", params: [{ name: "old", type: "string", required: false, description: "" }] } },
    {},
  );
  assert.equal(m["a/v1/X"].description, "из proto");
  assert.deepEqual(m["a/v1/X"].params?.map((p) => p.name), ["id"]);
  assert.equal(m["a/v1/X"].docUrl, "https://exolve.ru/docs/x/");
  assert.equal(m["a/v1/X"].risk, "read");
  assert.equal(m["a/v1/X"].verified, "proto 2026-12-10");
});

test("maskSecrets hides credentials on any stand; Reveal* hides value; other values stay", () => {
  const out = JSON.parse(maskSecrets(JSON.stringify({ login: "l", password: "p4ss", application_tokens: [{ token: "eyJx", start: "2026" }], value: "1.5" }), "messaging/v1/GenerateSMPPCredentials"));
  assert.equal(out.login, "l");
  assert.equal(out.password, "«скрыто: секрет, 4 симв.»");
  assert.match(out.application_tokens[0].token, /скрыто/);
  assert.equal(out.application_tokens[0].start, "2026");
  assert.equal(out.value, "1.5");
  assert.match(JSON.parse(maskSecrets('{"value":"s3cr3t"}', "campaign/v1/RevealRemoteSourceSecret")).value, /скрыто/);
  assert.equal(maskSecrets("not json password", "x"), "not json password");
});

test("guard: danger needs confirm on test, prod still read-only", () => {
  assert.equal(guard(mk("test"), "danger", false, false).allowed, false);
  assert.equal(guard(mk("test"), "danger", true, false).allowed, true);
  delete process.env.EXOLVE_ALLOW_PROD;
  assert.equal(guard(mk("prod"), "danger", true, false).allowed, false);
});

test("loadCatalog: internal layer adds undocumented methods and overrides the shipped entry", () => {
  const dir = mkdtempSync(join(tmpdir(), "cat-"));
  writeFileSync(join(dir, "pub.json"), JSON.stringify({ methods: { "a/v1/X": { risk: "read", docUrl: "u" } } }));
  writeFileSync(join(dir, "int.json"), JSON.stringify({ methods: { "a/v1/X": { risk: "write", note: "n" }, "a/v1/Hidden": { risk: "danger", undocumented: true } } }));
  const c = loadCatalog(join(dir, "pub.json"), join(dir, "none.json"), join(dir, "int.json"));
  assert.equal(c["a/v1/X"].risk, "write");
  assert.equal(c["a/v1/X"].docUrl, "u");
  assert.equal(c["a/v1/Hidden"].risk, "danger");
});
