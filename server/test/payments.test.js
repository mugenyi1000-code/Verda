/* Money. The provider here is a stand-in: it proves what this server does with
   an answer, not that Flutterwave gives that answer. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { freshApp, clientFor, signUp } from "./helpers.js";
import { config } from "../src/config.js";
import { setPaymentHttp, settle } from "../src/lib/payments.js";
import * as repo from "../src/lib/repo.js";
import { toMinor, fromMinor, matchesExpected } from "../src/lib/money.js";
import { PLANS, CREDIT_PACKS, CREDIT_COSTS, priceFor } from "../src/lib/catalogue.js";

const HASH = "a-long-enough-secret-hash";

async function setup(t) {
  config.flutterwave.secretKey = "FLWSECK_TEST-x"; config.flutterwave.secretHash = HASH;
  config.manualPaymentInstructions = "Send to EEIS";
  const txs = {}, sent = []; let down = false;
  setPaymentHttp(async (url, init) => {
    if (down) throw new Error("offline");
    const json = (data) => ({ ok: true, status: 200, json: async () => ({ status: "success", data }) });
    if (url.endsWith("/payments")) { sent.push(JSON.parse(init.body)); return json({ link: "https://checkout.example/x" }); }
    return json(txs[/transactions\/(\d+)\/verify/.exec(url)[1]]);
  });
  const ctx = await freshApp();
  t.after(async () => {
    await ctx.app.close(); setPaymentHttp(null); delete process.env.VERDA_PRICES;
    config.flutterwave.secretKey = config.flutterwave.secretHash = config.manualPaymentInstructions = "";
  });
  const call = clientFor(ctx.app);
  const me = await signUp(call, { email: "o@example.com", orgName: "Org" });
  const base = `/api/orgs/${me.orgId}`;
  const buy = async (sku, extra) => (await call("POST", `${base}/checkout`, { sku, method: "flutterwave", ...extra }));
  const pay = (id, ref, extra) => { txs[id] = { id, tx_ref: ref, status: "successful", amount: 25, currency: "USD", ...extra }; };
  const hook = (id, ref, header = HASH) => ctx.app.inject({ method: "POST", url: "/api/webhooks/flutterwave",
    headers: { "content-type": "application/json", "verif-hash": header },
    payload: { event: "charge.completed", data: { id, tx_ref: ref, status: "successful" } } });
  const billing = async () => (await call("GET", `${base}/billing`)).body;
  return { ...ctx, call, me, base, buy, pay, hook, billing, sent, setDown: (v) => { down = v; } };
}

test("a pack is granted once, however many times we are told", async (t) => {
  const s = await setup(t);
  const c = await s.buy("credits_500", { amount: 0.01, amountMinor: 1 });
  assert.equal(c.status, 201);
  assert.equal(s.sent[0].amount, "25.00", "the client's amount is ignored");
  const ref = c.body.payment.reference;
  s.pay(7, ref);
  await Promise.all([s.hook(7, ref), s.hook(7, ref), s.call("POST", `${s.base}/payments/${ref}/confirm`, { transactionId: 7 })]);
  await s.hook(7, ref);
  const b = await s.billing();
  assert.equal(b.credits, 600);
  assert.equal(b.payments[0].status, "succeeded");
  assert.equal(b.payments[0].credits, 500);
});

test("a webhook alone buys nothing", async (t) => {
  const s = await setup(t);
  const ref = (await s.buy("credits_500")).body.payment.reference;
  s.pay(1, ref);
  assert.equal((await s.hook(1, ref, "wrong")).statusCode, 401);
  s.pay(2, ref, { currency: "UGX" });                      // 25 shillings
  await s.hook(2, ref);
  s.pay(3, ref, { amount: 24.99 });
  await s.hook(3, ref);
  s.pay(4, "VRD-SOMETHINGELSE");                           // another payment's transaction
  await s.hook(4, ref);
  s.pay(5, ref, { status: "failed" });
  await s.hook(5, ref);
  assert.equal((await s.billing()).credits, 100);
  // The buyer tries again on the same page, and this time it works.
  s.pay(6, ref);
  await s.hook(6, ref);
  assert.equal((await s.billing()).credits, 600);
});

test("an unreachable provider asks for the webhook again", async (t) => {
  const s = await setup(t);
  const ref = (await s.buy("credits_500")).body.payment.reference;
  s.pay(1, ref); s.setDown(true);
  assert.equal((await s.hook(1, ref)).statusCode, 503);
  assert.equal((await s.buy("credits_500")).status, 502);
  s.setDown(false);
  assert.equal((await s.hook(1, ref)).statusCode, 200);
  assert.equal((await s.billing()).credits, 600);
});

test("plans lift the limits, stack by month, and lapse without losing anything", async (t) => {
  const s = await setup(t);
  const site = (n) => s.call("POST", `${s.base}/sites`, { name: n, country: "ug" });
  assert.equal((await site("one")).status, 201);
  const full = await site("two");
  assert.equal(full.status, 402); assert.match(full.body.error, /Starter plan covers 1 site/);

  const get = async (sku, id, amount) => { const r = (await s.buy(sku)).body.payment.reference; s.pay(id, r, { amount }); await s.hook(id, r); };
  await get("team", 1, 49);
  const first = (await s.billing()).subscription;
  assert.equal(first.plan, "team");
  assert.equal((await site("two")).status, 201);
  await get("team", 2, 49);
  const second = (await s.billing()).subscription;
  assert.equal(second.periodEnd, repo.addMonth(first.periodEnd).toISOString());

  const stale = (await s.buy("team")).body.payment.reference;   // page left open…
  await get("business", 3, 149);
  assert.equal((await s.buy("team")).status, 409);
  s.pay(4, stale, { amount: 49 }); await s.hook(4, stale);      // …and paid later
  assert.equal((await s.billing()).subscription.plan, "business");

  await s.pool.query("update subscriptions set current_period_end = now() - interval '1 day'");
  assert.equal((await s.billing()).subscription.plan, "free");
  assert.equal((await s.call("GET", `${s.base}/sites`)).body.sites.length, 2);
  assert.equal((await site("three")).status, 402);
});

test("only the operator settles a manual payment", async (t) => {
  const s = await setup(t);
  const c = await s.buy("credits_1500", { method: "manual" });
  assert.equal(c.body.instructions, "Send to EEIS");
  const ref = c.body.payment.reference;
  s.pay(1, ref, { amount: 60 });
  await s.call("POST", `${s.base}/payments/${ref}/confirm`, { transactionId: 1 });
  assert.equal((await s.billing()).credits, 100);
  const p = await repo.paymentByReference(ref);
  assert.equal((await settle(p, "TT1", "operator")).settled, true);
  assert.equal((await settle(p, "TT1", "operator")).settled, false);
  assert.equal((await s.billing()).credits, 1600);
});

test("a transfer tells the buyer how to pay, EEIS to expect it, and the buyer when it lands", async (t) => {
  const s = await setup(t);
  config.billingEmail = "billing@example.com";
  t.after(() => { config.billingEmail = ""; });
  const ref = (await s.buy("team", { method: "manual" })).body.payment.reference;
  assert.deepEqual(s.mail.map(m => m.to), ["o@example.com", "billing@example.com"]);
  for (const m of s.mail) { assert.ok(m.text.includes(ref)); assert.match(m.text, /USD 49\.00/); }
  assert.match(s.mail[0].text, /Send to EEIS/);
  const [waiting] = await repo.pendingPayments();
  assert.equal(waiting.org_name, "Org");
  const p = await repo.paymentByReference(ref);
  await settle(p, "TT9", "operator"); await settle(p, "TT9", "operator");
  assert.equal(s.mail.length, 3, "told once");
  assert.match(s.mail[2].subject, /Payment received/);
  assert.equal((await repo.pendingPayments()).length, 0);
});

test("payments stay inside the organisation, and need an admin", async (t) => {
  const s = await setup(t);
  const ref = (await s.buy("credits_500")).body.payment.reference;
  const bob = clientFor(s.app);
  const b = await signUp(bob, { email: "bob@example.com", orgName: "Bob" });
  assert.equal((await bob("GET", `${s.base}/billing`)).status, 404);
  assert.equal((await bob("POST", `/api/orgs/${b.orgId}/payments/${ref}/confirm`, { transactionId: 1 })).status, 404);
  await s.pool.query(`insert into memberships (id, org_id, user_id, role) values ('m', '${s.me.orgId}', '${b.user.id}', 'member')`);
  assert.equal((await bob("POST", `${s.base}/checkout`, { sku: "team", method: "flutterwave" })).status, 403);
});

test("spends are priced here and counted once", async (t) => {
  const s = await setup(t);
  const spend = (key, action) => s.call("POST", `${s.base}/credits/spend`, { key, action });
  await spend("key-00001", "aiDraft");
  assert.equal((await spend("key-00001", "aiDraft")).body.credits, 80);
  assert.equal((await spend("key-00002", "constructor")).status, 400);
});

test("money keeps its decimal point, and local prices are never guessed", (t) => {
  t.after(() => { delete process.env.VERDA_PRICES; });
  assert.equal(toMinor("49.5", "USD"), 4950); assert.equal(toMinor(180000, "UGX"), 180000);
  assert.equal(fromMinor(5, "USD"), "0.05");
  assert.throws(() => toMinor("1.5", "UGX")); assert.throws(() => toMinor("1", "constructor"));
  assert.equal(matchesExpected({ amountMinor: 25, currency: "UGX" }, { amountMinor: 25, currency: "USD" }), false);
  assert.equal(priceFor("team", "UGX"), null);
  process.env.VERDA_PRICES = '{"team":{"UGX":180000}}';
  assert.equal(priceFor("team", "UGX"), 180000);
  process.env.VERDA_PRICES = '{"taem":{"UGX":1}}';
  for (let i = 0; i < 2; i++) assert.throws(() => priceFor("team", "UGX"), /unknown item/);
  assert.equal(repo.addMonth("2026-01-31T10:00:00Z").toISOString(), "2026-02-28T10:00:00.000Z");
});

test("the app shows what the server charges", () => {
  // A browser script, not a module: run it and take the global it declares.
  const src = readFileSync(new URL("../../app/data.js", import.meta.url), "utf8");
  const S = JSON.parse(vm.runInNewContext(src + `;JSON.stringify({ platformPlans: VERDA_SEED.platformPlans,
    creditPacks: VERDA_SEED.creditPacks, creditCosts: VERDA_SEED.creditCosts })`, { window: {} }));
  assert.deepEqual(S.platformPlans.map(p => [p.id, p.price]), PLANS.map(p => [p.sku, p.usd]));
  assert.deepEqual(S.creditPacks.map(p => [p.credits, p.price]), CREDIT_PACKS.map(p => [p.credits, p.usd]));
  assert.deepEqual(S.creditCosts, CREDIT_COSTS);
});
