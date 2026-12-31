/* For EEIS, on the server — there is deliberately no web page that does this.
 *
 *   npm run settle -- VRD-ABC123 --received "Stanbic TT 8841"
 *       money for a manual payment has arrived in the account
 *   npm run settle -- VRD-ABC123 --transaction 4975363
 *       a Flutterwave payment whose webhook never came; still checked with them
 *   npm run settle -- VRD-ABC123 --cancel "no transfer after 30 days"
 *       the customer sees the reason; if the money turns up, --received still works
 *   npm run settle -- --pending
 */
import { closePool } from "./db.js";
import { paymentByReference, pendingPayments, failPayment } from "./lib/repo.js";
import { confirmWithProvider, settle } from "./lib/payments.js";
import { format } from "./lib/money.js";

const [ref, flag, value] = process.argv.slice(2);
const line = (p) => `${p.reference}  ${p.provider}  ${p.sku}  ${format(p.amount_minor, p.currency)}  ${p.status}${p.note ? "  — " + p.note : ""}`;
try {
  if (ref === "--pending") {
    const rows = await pendingPayments();
    console.log(rows.length ? rows.map(p => `${new Date(p.created_at).toISOString().slice(0, 10)}  ${line(p)}  ${p.org_name} <${p.email || "no email"}>`).join("\n") : "nothing is waiting");
  } else {
    const p = ref && await paymentByReference(ref);
    if (!p) throw new Error("no payment has that reference");
    let out = {};
    if (flag === "--cancel" && value) {
      if (p.status !== "pending") throw new Error(`that payment is already ${p.status}`);
      await failPayment(p.id, value);
    } else if (flag === "--received" && value) {
      if (p.provider !== "manual") throw new Error("not a manual payment — use --transaction");
      out = await settle(p, value, "operator");
    } else if (flag === "--transaction" && value) out = await confirmWithProvider(p, value);
    else throw new Error('say --received "<bank reference>", --transaction <id>, or --cancel "<reason>"');
    console.log(line(await paymentByReference(ref)));
    if (out.status === "succeeded" && !out.settled) console.log("(it was already settled; nothing was granted again)");
  }
} catch (err) {
  console.error(err.code === "23505" ? "that bank reference has already been used for another payment" : err.message);
  process.exitCode = 1;
}
await closePool();
