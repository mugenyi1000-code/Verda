/* Buying a plan or credits. The client names an item and a currency; every
   figure comes from lib/catalogue.js. */
import { requireOrg, requireRole } from "../lib/auth.js";
import * as repo from "../lib/repo.js";
import { config } from "../config.js";
import { CREDIT_COSTS, catalogueFor, currencies, findItem, findPlan, priceFor, PLANS } from "../lib/catalogue.js";
import { format, normalise } from "../lib/money.js";
import { methods, newReference, startCheckout, announceTransfer, confirmWithProvider, webhookIsGenuine } from "../lib/payments.js";

export default async function paymentRoutes(app) {
  app.get("/api/orgs/:orgId/billing", { preHandler: requireOrg }, async (req) => ({
    methods: methods(),
    currencies: currencies(),
    catalogue: catalogueFor(req.query?.currency || "USD"),
    subscription: await repo.entitlement(req.orgId),
    enforced: config.billingOn,
    credits: await repo.creditBalance(req.orgId),
    payments: (await repo.listForOrg("payments", req.orgId, { limit: 50 })).map(present)
  }));

  app.post("/api/orgs/:orgId/checkout", { preHandler: requireRole("admin") }, async (req, reply) => {
    const { sku, method } = req.body || {};
    const currency = normalise(req.body?.currency || "USD");
    const item = findItem(sku);
    if (!item) return reply.code(400).send({ error: "that is not something Verda sells" });
    if (!methods().includes(method)) return reply.code(400).send({ error: "that payment method is not available here" });
    const amountMinor = priceFor(sku, currency);
    if (!amountMinor) return reply.code(400).send({ error: `${item.name} has no ${currency} price — choose another currency or contact EEIS` });

    if (findPlan(sku)) {
      const now = await repo.entitlement(req.orgId);
      const rank = (s) => PLANS.findIndex(p => p.sku === s);
      if (rank(now.plan) > rank(sku)) {
        return reply.code(409).send({ error: `you are on ${findPlan(now.plan).name} until ${new Date(now.periodEnd).toISOString().slice(0, 10)} — buy ${item.name} after that` });
      }
    }

    const payment = await repo.createPayment(req.orgId, req.user.id,
      { provider: method, reference: newReference(), sku, amountMinor, currency });
    await repo.audit({ orgId: req.orgId, userId: req.user.id, action: "payment.started",
      entity: "payment", entityId: payment.id, detail: { sku, amountMinor, currency, method }, ip: req.ip });

    if (method === "manual") {
      await announceTransfer(payment, req.log);
      return reply.code(201).send({ payment: present(payment), instructions: config.manualPaymentInstructions });
    }
    try {
      const url = await startCheckout(payment, { email: req.user.email, name: req.user.name, title: item.name });
      return reply.code(201).send({ payment: present(payment), url });
    } catch (err) {
      req.log?.error?.({ status: err.providerStatus, message: err.providerMessage }, "checkout could not start");
      await repo.failPayment(payment.id, "checkout could not start");
      return reply.code(502).send({ error: "the payment page could not be opened — nothing has been charged" });
    }
  });

  /* The buyer is back from the checkout page with a transaction id. It is
     checked with the provider, exactly as a webhook is. */
  app.post("/api/orgs/:orgId/payments/:reference/confirm", { preHandler: requireOrg }, async (req, reply) => {
    const payment = await repo.paymentByReference(req.params.reference);
    if (!payment || payment.org_id !== req.orgId) return reply.code(404).send({ error: "not found" });
    let out;
    try { out = await confirmWithProvider(payment, req.body?.transactionId); }
    catch (err) {
      if (!err.providerDown) throw err;
      return reply.code(502).send({ error: "the payment provider is not answering — if you paid, it will be credited when they confirm it" });
    }
    return { status: out.status };
  });

  app.post("/api/orgs/:orgId/credits/spend", { preHandler: requireRole("member") }, async (req, reply) => {
    const { key, action } = req.body || {};
    if (!Object.hasOwn(CREDIT_COSTS, action)) return reply.code(400).send({ error: "unknown action" });
    if (!/^[\w-]{8,64}$/.test(String(key))) return reply.code(400).send({ error: "key is required" });
    return { credits: await repo.recordSpend(req.orgId, req.user.id, key, CREDIT_COSTS[action], action) };
  });

  /* A non-2xx answer asks for another delivery, so it is given only when
     another delivery could help. */
  app.post("/api/webhooks/flutterwave", async (req, reply) => {
    if (!webhookIsGenuine(req.headers["verif-hash"])) return reply.code(401).send({ error: "not recognised" });
    const data = req.body?.data || {};
    const payment = data.tx_ref ? await repo.paymentByReference(data.tx_ref) : null;
    if (!payment || !/^\d{1,20}$/.test(String(data.id))) return { ok: true };
    try { await confirmWithProvider(payment, data.id); }
    catch (err) {
      req.log?.error?.({ err: err.message, reference: payment.reference }, "webhook could not be verified");
      return reply.code(503).send({ error: "try again" });
    }
    return { ok: true };
  });
}

function present(p) {
  return {
    reference: p.reference, sku: p.sku, item: findItem(p.sku)?.name || p.sku, method: p.provider,
    amount: format(p.amount_minor, p.currency), status: p.status, credits: p.credits_granted, note: p.note,
    createdAt: p.created_at, settledAt: p.settled_at
  };
}
