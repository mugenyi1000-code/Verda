/* A record is not finished when it is filed: permits are closed, actions are
 * done, causes are found. Those changes have to reach every device, and only
 * within the organisation that owns them. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { freshApp, clientFor, signUp } from "./helpers.js";

test("the safety, health, environment and quality registers are all accepted", async (t) => {
  const { app } = await freshApp();
  t.after(() => app.close());
  const call = clientFor(app);
  const me = await signUp(call, { email: "a@example.com", orgName: "A" });
  for (const kind of ["permit", "jsa", "talk", "reading", "healthcheck", "chemical", "waste", "ncr", "measurement", "incident"]) {
    const r = await call("POST", `/api/orgs/${me.orgId}/records`, { kind, title: kind, payload: { a: 1 } });
    assert.equal(r.status, 201, kind);
  }
  const bad = await call("POST", `/api/orgs/${me.orgId}/records`, { kind: "gossip", title: "x" });
  assert.equal(bad.status, 400);
});

test("closing a permit on one device reaches the others", async (t) => {
  const { app } = await freshApp();
  t.after(() => app.close());
  const call = clientFor(app);
  const me = await signUp(call, { email: "a@example.com", orgName: "A" });
  const rec = await call("POST", `/api/orgs/${me.orgId}/records`,
    { kind: "permit", title: "Hot work: weld bracket", status: "Live", payload: { status: "Live", holder: "Amina" } });

  const done = await call("PATCH", `/api/orgs/${me.orgId}/records/${rec.body.id}`,
    { status: "Closed", kind: "risk", payload: { status: "Closed", holder: "Amina" } });
  assert.equal(done.status, 200);

  const pulled = (await call("GET", `/api/orgs/${me.orgId}/sync`)).body.records.find(r => r.id === rec.body.id);
  assert.equal(pulled.status, "Closed");
  assert.equal(pulled.payload.status, "Closed");
  assert.equal(pulled.kind, "permit", "what a record is cannot be changed afterwards");
  assert.equal(pulled.title, "Hot work: weld bracket", "fields left out stay as they were");

  const bad = await call("PATCH", `/api/orgs/${me.orgId}/records/${rec.body.id}`, { payload: [1] });
  assert.equal(bad.status, 400);
});

test("nobody can change another organisation's record, or one that was withdrawn", async (t) => {
  const { app } = await freshApp();
  t.after(() => app.close());
  const alice = clientFor(app), bob = clientFor(app);
  const a = await signUp(alice, { email: "alice@example.com", orgName: "A" });
  const b = await signUp(bob, { email: "bob@example.com", orgName: "B" });
  const rec = await alice("POST", `/api/orgs/${a.orgId}/records`, { kind: "ncr", title: "Cracked block" });
  const path = (org) => `/api/orgs/${org}/records/${rec.body.id}`;

  assert.equal((await bob("PATCH", path(b.orgId), { title: "mine" })).status, 404);
  assert.ok([403, 404].includes((await bob("PATCH", path(a.orgId), { title: "mine" })).status));
  await alice("DELETE", path(a.orgId));
  assert.equal((await alice("PATCH", path(a.orgId), { title: "back" })).status, 404);
});
