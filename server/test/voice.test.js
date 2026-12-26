import { test } from "node:test";
import assert from "node:assert/strict";
import { freshApp, clientFor, signUp } from "./helpers.js";
import { makeLimiter } from "../src/routes/voice.js";

async function setup(t) {
  const ctx = await freshApp();
  t.after(() => ctx.app.close());
  const call = clientFor(ctx.app), anon = clientFor(ctx.app);
  const me = await signUp(call, { email: "o@example.com", orgName: "Org" });
  const base = `/api/orgs/${me.orgId}`;
  const site = (await call("POST", `${base}/sites`, { name: "Quarry", country: "ug" })).body;
  const voice = (await call("POST", `${base}/sites/${site.id}/voice`)).body;
  return { ...ctx, call, anon, me, base, site, voice };
}
const say = { category: "dust", body: "Dust on the washing every morning", language: "sw" };

test("a neighbour reports without an account and reads the answer", async (t) => {
  const s = await setup(t);
  assert.match(s.voice.url, /#\/voice\?s=[0-9A-Z]{8}$/);
  assert.equal((await s.anon("GET", `/api/voice/${s.voice.code}`)).body.site, "Quarry");
  const sent = await s.anon("POST", `/api/voice/${s.voice.code}`, say);
  assert.equal(sent.status, 201);
  const track = () => s.anon("POST", "/api/voice-track", { tracking: sent.body.tracking.toLowerCase() });
  assert.equal((await track()).body.status, "new");

  const { concerns } = (await s.call("GET", `${s.base}/concerns`)).body;
  assert.equal(concerns.length, 1);
  assert.equal(concerns[0].contact, null);
  const answer = (d) => s.call("PATCH", `${s.base}/concerns/${concerns[0].id}`, d);
  assert.equal((await answer({ status: "resolved" })).status, 400, "resolving needs an answer");
  assert.equal((await answer({ status: "acknowledged" })).status, 200);
  assert.equal((await answer({ status: "resolved", reply: "Road is now watered twice a day" })).status, 200);
  assert.equal((await answer({ status: "acknowledged" })).body.status, "resolved", "cannot be reopened by accident");
  const seen = (await track()).body;
  assert.equal(seen.status, "resolved"); assert.match(seen.reply, /watered/);
});

test("nothing identifying is stored, and the email does not carry the complaint", async (t) => {
  const s = await setup(t);
  const { tracking } = (await s.anon("POST", `/api/voice/${s.voice.code}`, say)).body;
  const { rows: [row] } = await s.pool.query("select * from concerns");
  const dump = JSON.stringify(row);
  assert.ok(!dump.includes("127.0.0.1"));
  assert.ok(!dump.includes(tracking.replaceAll("-", "")), "the code is stored hashed");
  assert.equal(s.mail.length, 1);
  assert.ok(!s.mail[0].text.includes("washing"));
});

test("a concern cannot be deleted, or read by another organisation", async (t) => {
  const s = await setup(t);
  await s.anon("POST", `/api/voice/${s.voice.code}`, say);
  const id = (await s.call("GET", `${s.base}/concerns`)).body.concerns[0].id;
  assert.equal((await s.call("DELETE", `${s.base}/concerns/${id}`)).status, 404);
  const bob = clientFor(s.app);
  const b = await signUp(bob, { email: "b@example.com", orgName: "Bob" });
  assert.equal((await bob("GET", `${s.base}/concerns`)).status, 404);
  assert.equal((await bob("PATCH", `/api/orgs/${b.orgId}/concerns/${id}`, { status: "acknowledged" })).status, 404);
  assert.equal((await bob("POST", `/api/orgs/${b.orgId}/sites/${s.site.id}/voice`)).status, 404);
});

test("switching on twice keeps the poster working; switching off stops it", async (t) => {
  const s = await setup(t);
  assert.equal((await s.call("POST", `${s.base}/sites/${s.site.id}/voice`)).body.code, s.voice.code);
  await s.call("DELETE", `${s.base}/sites/${s.site.id}/voice`);
  assert.equal((await s.anon("POST", `/api/voice/${s.voice.code}`, say)).status, 404);
});

test("floods are refused and the window reopens", async (t) => {
  const s = await setup(t);
  let last;
  for (let i = 0; i < 21; i++) last = await s.anon("POST", `/api/voice/${s.voice.code}`, say);
  assert.equal(last.status, 429);
  let now = 0; const allow = makeLimiter(() => now);
  assert.equal(allow("a", 1), true); assert.equal(allow("a", 1), false);
  now = 3600_001; assert.equal(allow("a", 1), true);
});
