import test from "node:test";
import assert from "node:assert/strict";
import { banner, explainFetchError, guard, redact, shortBanner, tokenInfo, type Profile } from "./core.js";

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

test("banner shows appName after customer, never uuid or expiry", () => {
  const info = tokenInfo(jwt({ customer_id: 7, clientId: "uuid-secret-ish", exp: 4102444800 }));
  const b = banner("p", mk("test", { appName: "MyApp" }), info);
  assert.match(b, /customer 7 · MyApp/);
  assert.ok(!b.includes("uuid-secret-ish") && !b.includes("2100"));
  assert.equal(shortBanner(mk("pp", { appName: "MyApp" }), info), "[PP · customer 7 · MyApp]");
});
test("explainFetchError gives a readable reason", () => {
  assert.match(explainFetchError(Object.assign(new Error("fetch failed"), { cause: { code: "ENOTFOUND" } })), /ENOTFOUND/);
  assert.match(explainFetchError(Object.assign(new Error("x"), { name: "TimeoutError" })), /таймаут/);
});
