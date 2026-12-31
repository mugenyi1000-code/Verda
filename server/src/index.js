import { buildApp } from "./app.js";
import { config, assertProductionConfig } from "./config.js";
import { localPrices } from "./lib/catalogue.js";
import { closePool } from "./db.js";
import { migrate } from "./migrate.js";
import { startReminders } from "./lib/reminders.js";

assertProductionConfig();
const missing = ["address", "email", "law"].filter(k => !config.legal[k]);
if (missing.length) console.warn(`The privacy policy and terms are not finished: set ${missing.map(k => ({ address: "LEGAL_ADDRESS", email: "PRIVACY_EMAIL", law: "LEGAL_LAW" })[k]).join(", ")}`);
localPrices();   // a malformed price list fails here, not in someone's checkout
await migrate((m) => console.log(m));

const app = await buildApp({ logger: { level: config.env === "production" ? "info" : "debug" } });
await app.listen({ port: config.port, host: "0.0.0.0" });
const stopReminders = startReminders(app.log);

// A deploy or restart asks politely first: finish what is in hand, then go.
for (const signal of ["SIGTERM", "SIGINT"]) {
  process.once(signal, async () => {
    console.log(`${signal}: finishing open requests`);
    try { await app.close(); await stopReminders(); await closePool(); process.exit(0); } catch (err) { console.error(err); process.exit(1); }
  });
}
console.log(`Verda server listening on :${config.port} (${config.env})`);
