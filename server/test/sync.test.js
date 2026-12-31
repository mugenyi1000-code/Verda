/* Pulling back down.
 *
 * The push half was built first and was, on its own, a trap: a consultant who
 * filed a month of inspections on a phone and then opened the office desktop
 * saw an empty register. Worse, a row deleted in the office came back from the
 * phone's copy on its next push, because the phone had never been told.
 *
 * So the two things under test are: changes come back, and DELETIONS come back.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { freshApp, clientFor, signUp } from "./helpers.js";

test("a second device gets everything, then only what changed", async (t) => {
  const { app } = await freshApp();
  t.after(() => app.close());
  const phone = clientFor(app);
  const me = await signUp(phone, { email: "field@example.com", orgName: "Field Co" });

  const site = await phone("POST", `/api/orgs/${me.orgId}/sites`,
    { name: "Kasese pit", country: "ug", industry: "Mining" });
  await phone("POST", `/api/orgs/${me.orgId}/records`,
    { kind: "incident", siteId: site.body.id, title: "Guard removed", severity: "High" });
  await phone("POST", `/api/orgs/${me.orgId}/records`,
    { kind: "action", siteId: site.body.id, title: "Refit guard" });

  // The desktop, which has never seen any of this, asks with no cursor.
  const desktop = clientFor(app);
  await signUp(desktop, { email: "office@example.com", orgName: "Office's own" });
  await phone("POST", `/api/orgs/${me.orgId}/members`, { email: "office@example.com", role: "member" });

  const first = await desktop("GET", `/api/orgs/${me.orgId}/sync`);
  assert.equal(first.status, 200);
  assert.equal(first.body.sites.length, 1);
  assert.equal(first.body.records.length, 2);
  assert.equal(first.body.sites[0].name, "Kasese pit");
  assert.equal(first.body.more, false);
  assert.ok(first.body.cursor, "a cursor must come back so the next poll is incremental");

  // Nothing has changed since. The second poll is empty.
  const quiet = await desktop("GET", `/api/orgs/${me.orgId}/sync?since=${encodeURIComponent(first.body.cursor)}`);
  assert.equal(quiet.body.records.length, 0);
  assert.equal(quiet.body.sites.length, 0);

  // One new record arrives, and only it comes back.
  await phone("POST", `/api/orgs/${me.orgId}/records`,
    { kind: "training", siteId: site.body.id, title: "Toolbox talk" });
  const next = await desktop("GET", `/api/orgs/${me.orgId}/sync?since=${encodeURIComponent(first.body.cursor)}`);
  assert.equal(next.body.records.length, 1);
  assert.equal(next.body.records[0].title, "Toolbox talk");
});

test("a deletion is pulled down, not silently dropped", async (t) => {
  const { app } = await freshApp();
  t.after(() => app.close());
  const call = clientFor(app);
  const me = await signUp(call, { email: "a@example.com", orgName: "A" });

  const site = await call("POST", `/api/orgs/${me.orgId}/sites`, { name: "Quarry", country: "ke" });
  const rec = await call("POST", `/api/orgs/${me.orgId}/records`,
    { kind: "incident", siteId: site.body.id, title: "Filed in error" });

  const before = await call("GET", `/api/orgs/${me.orgId}/sync`);
  assert.equal(before.body.records.length, 1);
  assert.equal(before.body.records[0].deletedAt, null);

  await call("DELETE", `/api/orgs/${me.orgId}/records/${rec.body.id}`);

  /* The row must still appear, carrying deletedAt — a client that only hears
     about live rows can never learn that something was withdrawn, and would
     push its own copy straight back. */
  const after = await call("GET", `/api/orgs/${me.orgId}/sync?since=${encodeURIComponent(before.body.cursor)}`);
  assert.equal(after.body.records.length, 1);
  assert.equal(after.body.records[0].id, rec.body.id);
  assert.ok(after.body.records[0].deletedAt, "a withdrawn row must report when it was withdrawn");
});

test("sync is scoped and gated like everything else", async (t) => {
  const { app } = await freshApp();
  t.after(() => app.close());
  const alice = clientFor(app), bob = clientFor(app);
  const a = await signUp(alice, { email: "alice@example.com", orgName: "Alice" });
  const b = await signUp(bob, { email: "bob@example.com", orgName: "Bob" });
  await alice("POST", `/api/orgs/${a.orgId}/sites`, { name: "Hers", country: "ug" });

  assert.equal((await bob("GET", `/api/orgs/${a.orgId}/sync`)).status, 404);
  assert.equal((await bob("GET", `/api/orgs/${b.orgId}/sync`)).body.sites.length, 0);
  assert.equal((await clientFor(app)("GET", `/api/orgs/${a.orgId}/sync`)).status, 401);
  // A cursor that is not a timestamp is rejected rather than quietly ignored —
  // ignoring it would send the whole history and look like a sync loop.
  assert.equal((await alice("GET", `/api/orgs/${a.orgId}/sync?since=yesterday`)).status, 400);
});

test("a full page of one list does not skip past the rest of it", async (t) => {
  const { app, pool } = await freshApp();
  t.after(() => app.close());
  const call = clientFor(app);
  const me = await signUp(call, { email: "p@example.com", orgName: "P" });
  // Days apart, so the order cannot come from the weekday's name.
  for (let i = 0; i < 5; i++) {
    const r = await call("POST", `/api/orgs/${me.orgId}/records`, { kind: "incident", title: `r${i}` });
    await pool.query(`update records set updated_at = '2026-03-0${i + 1}T10:00:00Z' where id = '${r.body.id}'`);
  }
  await call("POST", `/api/orgs/${me.orgId}/sites`, { name: "newest", country: "ug" });
  const seen = new Set(); let since = "";
  for (let i = 0; i < 10; i++) {
    const { body } = await call("GET", `/api/orgs/${me.orgId}/sync?limit=2${since && "&since=" + encodeURIComponent(since)}`);
    body.records.forEach(r => seen.add(r.title)); since = body.cursor;
    if (!body.more) break;
  }
  assert.equal(seen.size, 5);
});
