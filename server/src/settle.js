/* For EEIS, on the server — there is deliberately no web page that does this.
 *
 *   npm run settle -- VRD-ABC123 --received "Stanbic TT 8841"
 *       money for a manual payment has arrived in the account
 *   npm run settle -- VRD-ABC123 --transaction 4975363
 *       a Flutterwave payment whose webhook never came; still checked with them
 *   npm run settle -- --pending
 */
import { closePool, query } from "./db.js";
import { paymentByReference } from "./lib/repo.js";
import { confirmWithProvider, settle } from "./lib/payments.js";
import { format } from "./lib/money.js";

const [ref, flag, value] = process.argv.slice(2);
const line = (p) => `${p.reference}  ${p.provider}  ${p.sku}  ${format(p.amount_minor, p.currency)}  ${p.status}${p.note ? "  — " + p.note : ""}`;
try {
  if (ref === "--pending") {
    const rows = await query(`select * from payments where status = 'pending' order by created_at`);
    console.log(rows.length ? rows.map(line).join("\n") : "nothing is waiting");
  } else {
    const p = ref && await paymentByReference(ref);
    if (!p) throw new Error("no payment has that reference");
    let out;
    if (flag === "--received" && value) {
      if (p.provider !== "manual") throw new Error("not a manual payment — use --transaction");
      out = await settle(p, value, "operator");
    } else if (flag === "--transaction" && value) out = await confirmWithProvider(p, value);
    else throw new Error('say --received "<bank reference>" or --transaction <id>');
    console.log(line(await paymentByReference(ref)));
    if (out.status === "succeeded" && !out.settled) console.log("(it was already settled; nothing was granted again)");
  }
} catch (err) { console.error(err.message); process.exitCode = 1; }
await closePool();
