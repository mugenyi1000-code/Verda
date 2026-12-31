/* What changes when the server is on the public internet and gives out the app. */
import test from "node:test";
import assert from "node:assert/strict";
import { gunzipSync } from "node:zlib";
import { freshApp, clientFor } from "./helpers.js";
import { config } from "../src/config.js";
import { setPool } from "../src/db.js";
import { makeLimiter } from "../src/lib/limits.js";
import { hashPassword, verifyPassword } from "../src/lib/password.js";

const person = (n) => ({ email: `p${n}@example.com`, password: "correct horse battery", name: "P", orgName: "O", country: "ug", terms: "2026-12-31" });

test("the app is served beside the API and told where the API is", async () => {
  const { app } = await freshApp();
  const home = await app.inject({ url: "/" });
  assert.equal(home.statusCode, 200);
  assert.match(home.headers["content-type"], /text\/html/);
  assert.match(home.headers["content-security-policy"], /script-src 'self'/);
  // Every local file the page asks for is there.
  for (const [, src] of home.body.matchAll(/(?:src|href)="\.\/([^"]+)"/g)) {
    assert.equal((await app.inject({ url: "/" + src })).statusCode, 200, src);
  }
  assert.match((await app.inject({ url: "/config.js" })).body, /VERDA_API = location\.origin/);
  // Who runs it, for the policies. Nothing secret may ever travel this way.
  const shown = JSON.parse((await app.inject({ url: "/config.js" })).body.match(/VERDA_LEGAL = (.*);/)[1]);
  assert.deepEqual(Object.keys(shown).sort(), ["address", "company", "email", "law", "registration"]);
  assert.equal((await app.inject({ url: "/fonts/plex-sans-400.woff2" })).headers["content-type"], "font/woff2");
  assert.doesNotMatch(home.headers["content-security-policy"], /google|cloudflare/);

  const zipped = await app.inject({ url: "/app.js", headers: { "accept-encoding": "gzip" } });
  assert.equal(zipped.headers["content-encoding"], "gzip");
  assert.equal(gunzipSync(zipped.rawPayload).toString(), (await app.inject({ url: "/app.js" })).body);
  assert.equal((await app.inject({ url: "/app.js", headers: { "if-none-match": "W/" + zipped.headers.etag } })).statusCode, 304);

  // The API keeps its own strict policy, and nothing outside app/ is reachable.
  assert.match((await app.inject({ url: "/api/health" })).headers["content-security-policy"], /default-src 'none'/);
  for (const url of ["/../server/.env.example", "/%2e%2e/server/package.json", "/..%2fserver%2fpackage.json", "/server/package.json", "/.env"]) {
    assert.equal((await app.inject({ url })).statusCode, 404, url);
  }
});

test("health fails when the database does", async () => {
  const { app } = await freshApp();
  assert.equal((await app.inject({ url: "/api/health" })).statusCode, 200);
  setPool({ query: async () => { throw new Error("gone"); } });
  assert.equal((await app.inject({ url: "/api/health" })).statusCode, 503);
});

test("guessing one account's password stops, whatever address it comes from", async () => {
  const { app } = await freshApp();
  await clientFor(app)("POST", "/api/auth/signup", person(1));
  const guess = (password, ip) => app.inject({ method: "POST", url: "/api/auth/login",
    headers: { "x-forwarded-for": ip }, payload: { email: "P1@example.com", password } });
  const codes = [];
  for (let i = 0; i < 21; i++) codes.push((await guess("wrong", `10.0.0.${i}`)).statusCode);
  assert.deepEqual([...new Set(codes.slice(0, 20))], [401]);
  assert.equal(codes[20], 429);
  assert.equal((await guess("correct horse battery", "10.0.1.1")).statusCode, 429);
});

test("free AI credits come once per person", async () => {
  const { app, pool } = await freshApp();
  const me = clientFor(app);
  await me("POST", "/api/auth/signup", person(2));
  await me("POST", "/api/orgs", { name: "Second" });
  const rows = (await pool.query("select delta from credit_ledger")).rows;
  assert.deepEqual(rows.map(r => r.delta), [config.signupCredits]);
});

test("with no email service, password reset says so", async () => {
  const { app } = await freshApp();
  config.mailDriver = "off";
  try {
    const r = await app.inject({ method: "POST", url: "/api/auth/forgot", payload: { email: "a@example.com" } });
    assert.equal(r.statusCode, 503);
    assert.match(r.json().error, /not switched on/);
  } finally { config.mailDriver = "log"; }
});

test("a rush of password checks all finish", async () => {
  const stored = await hashPassword("correct horse battery");
  const out = await Promise.all([1, 0, 1, 0, 1].map(ok => verifyPassword(ok ? "correct horse battery" : "no", stored)));
  assert.deepEqual(out, [true, false, true, false, true]);
});

test("limits start again after an hour", () => {
  let t = 0; const allow = makeLimiter(() => t);
  assert.deepEqual([allow("a", 1), allow("a", 1)], [true, false]);
  t = 3600_001; assert.equal(allow("a", 1), true);
});
