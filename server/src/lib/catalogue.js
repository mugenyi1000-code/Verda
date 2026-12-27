/* What Verda sells, and what it costs.
 *
 * This lives on the server because the price is not the client's to choose.
 * The browser has its own copy of this list for display; it is a rendering
 * hint. Checkout takes a SKU, never an amount, and every figure charged or
 * checked comes from here.
 *
 * Local-currency prices are DELIBERATELY not derived from the USD price. There
 * is no exchange rate in this file and there should never be one: a rate
 * invented in code is wrong the day after it is written, and in this market the
 * local price is a commercial decision anyway — USD 49 does not become the
 * right number of shillings by arithmetic. An operator sets them with
 * VERDA_PRICES (see below), and a currency with no price set is refused at
 * checkout with a message saying so, rather than guessed at.
 *
 *   VERDA_PRICES='{"team":{"UGX":180000},"credits_1500":{"UGX":220000}}'
 */
import { toMinor, normalise, isSupported, format } from "./money.js";

/* Subscription tiers. `siteLimit`/`userLimit` are what the subscription
   grants; they are copied onto the subscription row at purchase so that a
   later price or packaging change does not silently re-grade an account that
   has already paid. */
export const PLANS = [
  {
    sku: "free", name: "Starter", usd: 0, interval: "month",
    siteLimit: 1, userLimit: 1,
    blurb: "Prove the value on one site before paying anything."
  },
  {
    sku: "team", name: "Team", usd: 49, interval: "month",
    siteLimit: 5, userLimit: 10,
    blurb: "For a single operator running their own compliance in-house."
  },
  {
    sku: "business", name: "Business", usd: 149, interval: "month",
    siteLimit: 25, userLimit: 50,
    blurb: "For consultancies and groups managing compliance across clients."
  },
  {
    /* Priced on a call, so it is not buyable here. It is in the list because
       the app shows it and because a subscription row can carry it once a
       contract is signed and an admin records the payment. */
    sku: "enterprise", name: "Enterprise", usd: null, interval: "month",
    siteLimit: null, userLimit: null,
    blurb: "For multi-site operators and lender-reporting obligations."
  }
];

/* Credit packs — usage revenue on top of a subscription. These
   figures must match app/data.js; test/payments.test.js compares them. */
export const CREDIT_PACKS = [
  { sku: "credits_500", name: "Starter pack", credits: 500, usd: 25 },
  { sku: "credits_1500", name: "Growth pack", credits: 1500, usd: 60 },
  { sku: "credits_5000", name: "Scale pack", credits: 5000, usd: 175 }
];

/* What the in-app generators cost. The assistant itself is free: its report is
   charged once, when it leaves Verda (reportDownload). Section drafting with Claude is priced in
   routes/ai.js. Must match app/data.js creditCosts. */
export const CREDIT_COSTS = { aiDraft: 20, esiaSubmit: 50, auditAiSummary: 15, reportDownload: 55 };

/* Operator-set prices in local currency, from the environment. Read lazily so
   a test can set the variable and a deployment can change it without a code
   change. */
let overrides = null;
let overridesRaw = null;
export function localPrices() {
  const raw = process.env.VERDA_PRICES || "";
  if (overrides && overridesRaw === raw) return overrides;
  const next = {};
  if (raw.trim()) {
    let parsed;
    try { parsed = JSON.parse(raw); } catch { throw new Error("VERDA_PRICES is not valid JSON"); }
    for (const [sku, byCurrency] of Object.entries(parsed || {})) {
      if (!findItem(sku)) throw new Error(`VERDA_PRICES names an unknown item: ${sku}`);
      next[sku] = {};
      for (const [cur, amount] of Object.entries(byCurrency || {})) {
        const minor = toMinor(amount, cur);
        if (minor <= 0) throw new Error(`VERDA_PRICES: ${sku}/${cur} must be more than zero`);
        next[sku][normalise(cur)] = minor;
      }
    }
  }
  // Assigned only once the whole list is good, so a bad one fails every time
  // rather than once and then quietly behaving as if it were empty.
  overrides = next; overridesRaw = raw;
  return overrides;
}

/* USD, plus every currency the operator has set at least one price in. */
export const currencies = () =>
  [...new Set(["USD", ...Object.values(localPrices()).flatMap(p => Object.keys(p))])];

export const findPlan = (sku) => PLANS.find(p => p.sku === sku) || null;
export const findPack = (sku) => CREDIT_PACKS.find(p => p.sku === sku) || null;
export const findItem = (sku) => findPlan(sku) || findPack(sku);

/* What a SKU costs in a currency, in minor units. Returns null when there is
   no price — which is a real answer, not an error: Enterprise has no list
   price, and a currency the operator has not set a price in cannot be charged
   in. The caller turns either into a message the buyer can act on. */
export function priceFor(sku, currency) {
  const item = findItem(sku);
  if (!item) return null;
  const code = normalise(currency);
  if (!isSupported(code)) return null;

  const local = localPrices()[sku];
  if (local && local[code] !== undefined) return local[code];

  // USD is the only currency this file prices directly.
  if (code === "USD") return item.usd === null ? null : toMinor(item.usd, "USD");
  return null;
}

/* Everything buyable in one currency, for the app's pricing screen. Items with
   no price in that currency come back with price: null and a reason, so the
   screen can say "contact us for shilling pricing" instead of showing nothing
   and looking broken. */
export function catalogueFor(currency) {
  const code = normalise(currency);
  const price = (item) => {
    const minor = priceFor(item.sku, code);
    return {
      ...item,
      amountMinor: minor,
      currency: code,
      priceText: minor ? format(minor, code) : null,
      buyable: minor !== null && minor > 0,
      unpriced: minor === null
        ? (item.usd === null ? "quote" : "currency")   // quoted, or no local price set
        : null
    };
  };
  return {
    currency: code,
    plans: PLANS.map(price),
    creditPacks: CREDIT_PACKS.map(price)
  };
}

/* How many credits a SKU grants. Zero for anything that is not a credit pack —
   the settlement path reads this rather than trusting a figure that travelled
   through a webhook. */
export function creditsFor(sku) {
  const pack = findPack(sku);
  return pack ? pack.credits : 0;
}
