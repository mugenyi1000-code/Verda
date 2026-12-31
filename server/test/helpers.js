/* Test harness.
 *
 * Tests run against pg-mem, an in-process Postgres, so `npm test` needs no
 * database and no docker. That buys speed at the cost of fidelity: pg-mem is an
 * emulator, not Postgres. Anything that depends on real engine behaviour —
 * concurrency, locking, planner choices, citext collation — has to be proven
 * against a real server, which is what DATABASE_URL in CI is for.
 *
 * What these tests DO prove is the thing that matters most here: that a request
 * from one organisation cannot reach another organisation's rows.
 */
import { newDb, DataType } from "pg-mem";
import { readFile, readdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { setPool } from "../src/db.js";
import { buildApp } from "../src/app.js";
import { setStorage, memoryStorage } from "../src/lib/storage.js";
import { setMailSink } from "../src/lib/mailer.js";

const SRC = join(dirname(fileURLToPath(import.meta.url)), "..", "src");

export async function freshApp() {
  const mem = newDb({ autoCreateForeignKeyIndices: true });
  // The server generates its own ids, but pg-mem still wants the function to
  // exist if a migration ever reaches for it.
  mem.public.registerFunction({
    name: "gen_random_uuid", returns: { name: "uuid", primary: "uuid" },
    implementation: () => crypto.randomUUID()
  });
  const adapter = mem.adapters.createPg();
  const pool = new adapter.Pool();
  setPool(pool);

  // pg-mem has no citext. Register it as plain text so the schema loads; the
  // case-insensitive comparison itself is therefore NOT under test here, which
  // is exactly the fidelity gap the header warns about — it is proven against a
  // real server via DATABASE_URL.
  mem.registerExtension("citext", (schema) => {
    schema.registerEquivalentType({
      name: "citext",
      equivalentTo: DataType.text,
      isValid: (v) => typeof v === "string"
    });
  });

  // left(text, n) — used by share revocation. pg-mem does not ship it.
  mem.public.registerFunction({
    name: "left", args: [DataType.text, DataType.integer], returns: DataType.text,
    implementation: (s, n) => (s == null ? null : String(s).slice(0, n))
  });

  // to_char, for the one format the sync cursor uses.
  mem.public.registerFunction({
    name: "to_char", args: [DataType.timestamptz, DataType.text], returns: DataType.text,
    implementation: (d) => new Date(d).toISOString()
  });

  /* Every migration, in order — the same files the deploy host runs. A test
     suite that loads only the first one stops testing the schema the moment a
     second migration exists. */
  const dir = join(SRC, "migrations");
  for (const file of (await readdir(dir)).filter(f => f.endsWith(".sql")).sort()) {
    /* Postgres calls an unnamed column check <table>_<column>_check, and 005
       drops it by that name. pg-mem numbers them instead, so name it here. */
    await pool.query((await readFile(join(dir, file), "utf8"))
      .replace("not null check (kind in", "not null constraint records_kind_check check (kind in"));
  }

  /* Photographs go to an in-memory driver: the tests prove the upload path,
     the dedupe and the tenancy, without leaving files behind. */
  const storage = memoryStorage();
  setStorage(storage);

  /* And email goes into an array, so a test can read the reset link instead of
     sending anything anywhere. */
  const mail = [];
  setMailSink((m) => mail.push(m));

  const app = await buildApp({ logger: false });
  await app.ready();
  return { app, pool, mem, storage, mail };
}

/* A tiny client that keeps the session cookie, the way a browser would. */
export function clientFor(app) {
  let cookie = "";
  const call = async function (method, url, body) {
    const res = await app.inject({
      method, url,
      headers: {
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...(cookie ? { cookie } : {}),
        origin: "http://localhost:8080"
      },
      payload: body === undefined ? undefined : JSON.stringify(body)
    });
    const setCookie = res.headers["set-cookie"];
    if (setCookie) {
      const raw = Array.isArray(setCookie) ? setCookie[0] : setCookie;
      cookie = raw.split(";")[0];
    }
    let json = null;
    try { json = res.json(); } catch { /* empty or non-JSON body */ }
    return { status: res.statusCode, body: json, raw: res };
  };
  // Exposed so a test can keep a cookie, sign out, and try to replay it.
  call.cookie = () => cookie;
  /* Raw bytes, the way a browser POSTs a Blob. Kept separate from `call`
     because that one JSON-encodes everything. */
  call.upload = async function (url, buffer, contentType = "image/jpeg") {
    const res = await app.inject({
      method: "POST", url,
      headers: {
        "content-type": contentType,
        ...(cookie ? { cookie } : {}),
        origin: "http://localhost:8080"
      },
      payload: buffer
    });
    let json = null;
    try { json = res.json(); } catch { /* binary or empty */ }
    return { status: res.statusCode, body: json, raw: res };
  };
  return call;
}

export async function signUp(call, { email, name = "Test User", orgName = "Test Org", country = "ug" }) {
  const res = await call("POST", "/api/auth/signup",
    { email, password: "correct horse battery", name, orgName, country, terms: "2026-12-31" });
  if (res.status !== 200) throw new Error(`signup failed: ${JSON.stringify(res.body)}`);
  return res.body;
}
