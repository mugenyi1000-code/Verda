import { buildApp } from "./app.js";
import { config, assertProductionConfig } from "./config.js";
import { localPrices } from "./lib/catalogue.js";
import { closePool } from "./db.js";
import { migrate } from "./migrate.js";

assertProductionConfig();
localPrices();   // a malformed price list fails here, not in someone's checkout
await migrate((m) => console.log(m));

const app = await buildApp({ logger: { level: config.env === "production" ? "info" : "debug" } });
await app.listen({ port: config.port, host: "0.0.0.0" });

// A deploy or restart asks politely first: finish what is in hand, then go.
for (const signal of ["SIGTERM", "SIGINT"]) {
  process.once(signal, async () => {
    console.log(`${signal}: finishing open requests`);
    try { await app.close(); await closePool(); process.exit(0); } catch (err) { console.error(err); process.exit(1); }
  });
}
console.log(`Verda server listening on :${config.port} (${config.env})`);
