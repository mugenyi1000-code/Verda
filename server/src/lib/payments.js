/* Taking a payment.
 *
 *   flutterwave — hosted checkout, card and mobile money. v3 API.
 *   manual      — bank transfer or mobile money sent straight to EEIS, settled
 *                 by the operator from the command line (src/settle.js). Never
 *                 by the customer's own admin: that would be free credits.
 *
 * One rule: nothing is granted on the strength of a webhook or a redirect.
 * Flutterwave v3 does not sign the body — `verif-hash` is a shared secret sent
 * as-is — and it sends failed payments as `charge.completed` too. Both are
 * hints to go and ask. The answer to that question is what settles a payment.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { config } from "../config.js";
import { fromMinor, toMinor, matchesExpected, format } from "./money.js";
import { findItem } from "./catalogue.js";
import { sendMail, transferInstructionsMessage, transferStartedMessage, paymentReceivedMessage } from "./mailer.js";
import * as repo from "./repo.js";

const API = "https://api.flutterwave.com/v3";
let http = (...a) => fetch(...a);
export function setPaymentHttp(fn) { http = fn || ((...a) => fetch(...a)); }   // tests

// No 0/O or 1/I: a manual reference gets read out over the phone.
const ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
export const newReference = () =>
  "VRD-" + [...randomBytes(12)].map(b => ALPHABET[b % 32]).join("");

export const methods = () => [
  ...(config.flutterwave.secretKey ? ["flutterwave"] : []),
  ...(config.manualPaymentInstructions ? ["manual"] : [])
];

const unavailable = (msg) => Object.assign(new Error(msg), { statusCode: 503, providerDown: true });

async function flw(path, init = {}) {
  let res, body = null;
  try {
    res = await http(API + path, {
      ...init, signal: AbortSignal.timeout(15_000),
      headers: { authorization: `Bearer ${config.flutterwave.secretKey}`, "content-type": "application/json" }
    });
    body = await res.json().catch(() => null);
  } catch { throw unavailable("the payment provider is not answering — try again in a minute"); }
  if (!res.ok || !body || body.status !== "success") {
    throw Object.assign(unavailable("the payment provider refused the request"),
      { providerStatus: res.status, providerMessage: body && body.message });
  }
  return body.data;
}

export async function startCheckout(payment, { email, name, title }) {
  const data = await flw("/payments", {
    method: "POST",
    body: JSON.stringify({
      tx_ref: payment.reference,
      amount: fromMinor(payment.amount_minor, payment.currency),
      currency: payment.currency,
      // A query string, not a #/route: they append their own parameters to it.
      redirect_url: `${config.appUrl}/?payment=return`,
      customer: { email, name },
      customizations: { title: "Verda", description: title }
    })
  });
  const link = data && data.link;
  if (!/^https:\/\//.test(link || "")) throw unavailable("the payment provider sent no checkout link");
  return link;
}

export function webhookIsGenuine(header) {
  const want = config.flutterwave.secretHash;
  if (!want || typeof header !== "string") return false;
  const h = (s) => createHash("sha256").update(s).digest();
  return timingSafeEqual(h(header), h(want));
}

/* Ask Flutterwave about one transaction and settle the payment if — and only
   if — it is this payment, successful, in the right currency, for enough. */
export async function confirmWithProvider(payment, transactionId) {
  if (payment.status === "succeeded") return { status: "succeeded", settled: false };
  if (payment.provider !== "flutterwave" || !config.flutterwave.secretKey) return { status: payment.status };
  if (!/^\d{1,20}$/.test(String(transactionId))) {
    throw Object.assign(new Error("that is not a transaction id"), { statusCode: 400 });
  }
  const d = await flw(`/transactions/${transactionId}/verify`);
  // Somebody else's transaction, or an old one of their own. Not this
  // payment's failure, so its status is left alone.
  if (!d || d.tx_ref !== payment.reference || String(d.id) !== String(transactionId)) return { status: payment.status };
  if (d.status === "failed") {
    await repo.failPayment(payment.id, "declined by the provider");
    return { status: "failed" };
  }
  if (d.status !== "successful") return { status: payment.status };   // still going

  let paid = null;
  try { paid = { amountMinor: toMinor(d.amount, d.currency), currency: d.currency }; } catch { /* mismatch */ }
  if (!matchesExpected(paid, { amountMinor: payment.amount_minor, currency: payment.currency })) {
    await repo.failPayment(payment.id, `paid ${d.currency} ${d.amount}, which is not the price`);
    await repo.audit({ orgId: payment.org_id, action: "payment.mismatch", entity: "payment", entityId: payment.id,
      detail: { paid: d.amount, currency: d.currency, transaction: String(d.id) } });
    return { status: "failed" };
  }
  return settle(payment, d.id, "flutterwave");
}

async function described(id) {
  const p = await repo.paymentDetails(id);
  return { ...p, amountText: format(p.amount_minor, p.currency), item: findItem(p.sku)?.name || p.sku };
}

/* sendMail never throws, so a mail outage cannot undo an order or a payment. */
export async function announceTransfer(payment, log) {
  const p = await described(payment.id);
  if (p.email) await sendMail(transferInstructionsMessage(p, config.manualPaymentInstructions), log);
  if (config.billingEmail) await sendMail(transferStartedMessage(p, config.billingEmail), log);
}

export async function settle(payment, providerRef, by) {
  const out = await repo.settlePayment(payment.id, providerRef);
  if (out.settled) {
    await repo.audit({ orgId: payment.org_id, userId: payment.user_id, action: "payment.succeeded",
      entity: "payment", entityId: payment.id,
      detail: { sku: payment.sku, reference: payment.reference, by, note: out.payment.note || undefined } });
    const p = await described(payment.id);
    if (p.email) await sendMail(paymentReceivedMessage(p));
  }
  return { status: "succeeded", settled: out.settled };
}
