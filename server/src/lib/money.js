/* Money.
 *
 * Amounts are integers of the currency's smallest unit, everywhere, always.
 * Floating point is not a money type: 0.1 + 0.2 is 0.30000000000000004, and a
 * compliance product that cannot add up an invoice has a credibility problem
 * well beyond the invoice.
 *
 * The part that matters for this market: not every currency has two decimal
 * places. A Ugandan shilling has none — UGX 25,000 is twenty-five thousand
 * shillings, not two hundred and fifty. Multiplying it by 100 before sending
 * it to a payment provider charges a customer a hundred times the price, and
 * dividing it charges them a hundredth. Both have happened to real products.
 */

/* ISO 4217 minor-unit exponents, for the currencies this product actually
 * touches. Deliberately a short list: a currency that is not here is refused
 * rather than guessed at, because guessing wrong moves the decimal point on
 * somebody's invoice.
 *
 * NOTE FOR WHOEVER CONNECTS A PROVIDER: confirm each of these against your
 * provider's own API docs before going live. Providers do not always follow
 * ISO — some take every amount in major units regardless, and at least one
 * treats a zero-decimal currency as if it had two. The drivers in payments.js
 * convert through this file, which is the single place to correct it.
 */
const EXPONENT = {
  // East and Central Africa
  UGX: 0,   // Uganda — no minor unit in practice or in ISO
  RWF: 0,   // Rwanda — likewise
  KES: 2,   // Kenya
  TZS: 2,   // Tanzania
  ZMW: 2,   // Zambia
  CDF: 2,   // DR Congo
  // West and Central Africa, where the same providers operate
  NGN: 2, GHS: 2, XAF: 0, XOF: 0,
  // Elsewhere
  USD: 2, EUR: 2, GBP: 2, ZAR: 2
};

export const SUPPORTED_CURRENCIES = Object.keys(EXPONENT);

export function exponentFor(currency) {
  const code = normalise(currency);
  if (!Object.prototype.hasOwnProperty.call(EXPONENT, code)) {
    throw Object.assign(
      new Error(`currency ${code} is not configured — add its minor-unit exponent to lib/money.js`),
      { statusCode: 400 });
  }
  return EXPONENT[code];
}

/* Upper-cased and validated as a shape, before it is used as a key. A lookup
   keyed by raw user input on a plain object is how "constructor" ends up being
   treated as a currency. */
export function normalise(currency) {
  const code = String(currency || "").trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(code)) {
    throw Object.assign(new Error("a currency is three letters, e.g. USD"), { statusCode: 400 });
  }
  return code;
}

export const isSupported = (currency) => {
  try { exponentFor(currency); return true; } catch { return false; }
};

/* "49.50" or 49.5 -> 4950 for USD, 4950 -> 4950 for UGX.
   Parsed from a string where possible, because that is what a price list and a
   form field both are, and because parsing avoids ever doing arithmetic on the
   fractional part. */
export function toMinor(amount, currency) {
  const exp = exponentFor(currency);
  const text = String(amount).trim();
  if (!/^\d+(\.\d+)?$/.test(text)) {
    throw Object.assign(new Error(`"${amount}" is not an amount`), { statusCode: 400 });
  }
  const [whole, frac = ""] = text.split(".");
  if (frac.length > exp) {
    // Rounding here would silently change a price. Refuse instead.
    throw Object.assign(
      new Error(`${currency} has ${exp} decimal place${exp === 1 ? "" : "s"}; "${amount}" has ${frac.length}`),
      { statusCode: 400 });
  }
  const padded = (frac + "0".repeat(exp)).slice(0, exp);
  return Number(whole) * 10 ** exp + (exp ? Number(padded) : 0);
}

/* 4950 -> "49.50" for USD, 25000 -> "25000" for UGX. */
export function fromMinor(minor, currency) {
  const exp = exponentFor(currency);
  const n = Number(minor);
  if (!Number.isInteger(n) || n < 0) {
    throw Object.assign(new Error("an amount in minor units is a non-negative integer"), { statusCode: 400 });
  }
  if (!exp) return String(n);
  const s = String(n).padStart(exp + 1, "0");
  return `${s.slice(0, -exp)}.${s.slice(-exp)}`;
}

/* For display: "USD 49.50", "UGX 180,000". Grouping only, no currency symbol —
   a symbol invites the wrong one, and "USD" in front of the number is what an
   invoice in this market looks like anyway. */
export function format(minor, currency) {
  const code = normalise(currency);
  const text = fromMinor(minor, code);
  const [whole, frac] = text.split(".");
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${code} ${grouped}${frac ? "." + frac : ""}`;
}

/* Comparing what a provider says was paid with what we asked for. Both the
   amount AND the currency must match: a payment of 25 UGX against a price of
   25 USD is not a paid invoice, it is about a hundredth of a cent. */
export function matchesExpected(paid, expected) {
  if (!paid || !expected) return false;
  let paidCode, expectedCode;
  try {
    paidCode = normalise(paid.currency);
    expectedCode = normalise(expected.currency);
  } catch { return false; }
  if (paidCode !== expectedCode) return false;
  const a = Number(paid.amountMinor), b = Number(expected.amountMinor);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
  // At least what was asked. An overpayment is somebody else's problem to
  // refund, but it is not a reason to withhold what they bought.
  return a >= b;
}
