/* Photographs.
 *
 * The evidence archive is the part of this product a lender actually audits,
 * so the tests here are about what happens to the bytes: that they are stored,
 * that they come back, that the same photograph is not stored twice, that one
 * organisation cannot read another's, and that a row is never left pointing at
 * an object that was never written.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { freshApp, clientFor, signUp } from "./helpers.js";

/* A minimal but real JPEG: SOI, APP0/JFIF, EOI. Short enough to read, valid
   enough that nothing downstream has to pretend. */
const JPEG = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
  0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0xff, 0xd9
]);
const OTHER = Buffer.concat([JPEG, Buffer.from([0x00, 0x01, 0x02])]);

test("a photograph is stored, served back, and counted once", async (t) => {
  const { app, storage } = await freshApp();
  t.after(() => app.close());
  const call = clientFor(app);
  const me = await signUp(call, { email: "field@example.com", orgName: "Field Co" });

  const site = await call("POST", `/api/orgs/${me.orgId}/sites`, { name: "Kasese pit", country: "ug" });
  const rec = await call("POST", `/api/orgs/${me.orgId}/records`,
    { kind: "incident", siteId: site.body.id, title: "Guard removed" });

  const up = await call.upload(
    `/api/orgs/${me.orgId}/attachments?recordId=${rec.body.id}&caption=Missing%20guard&lat=0.1&lng=30.1`,
    JPEG);
  assert.equal(up.status, 201);
  assert.equal(up.body.byteSize, JPEG.length);
  assert.equal(up.body.caption, "Missing guard");
  assert.equal(up.body.lat, 0.1);
  // The storage key names the tenant and the driver's layout: internal.
  assert.equal(up.body.storageKey, undefined);
  assert.equal(storage._files.size, 1);

  // The bytes come back byte-for-byte, with the right type.
  const got = await app.inject({
    method: "GET", url: `/api/orgs/${me.orgId}/attachments/${up.body.id}`,
    headers: { cookie: call.cookie() }
  });
  assert.equal(got.statusCode, 200);
  assert.equal(got.headers["content-type"], "image/jpeg");
  assert.deepEqual(Buffer.from(got.rawPayload), JPEG);

  // The same photograph again — a second row, but still one object.
  const again = await call.upload(`/api/orgs/${me.orgId}/attachments?recordId=${rec.body.id}`, JPEG);
  assert.equal(again.status, 201);
  assert.notEqual(again.body.id, up.body.id);
  assert.equal(again.body.sha256, up.body.sha256);
  assert.equal(storage._files.size, 1, "identical bytes must not be stored twice");

  // A different photograph is a different object.
  const other = await call.upload(`/api/orgs/${me.orgId}/attachments?recordId=${rec.body.id}`, OTHER);
  assert.equal(other.status, 201);
  assert.equal(storage._files.size, 2);

  const list = await call("GET", `/api/orgs/${me.orgId}/attachments?recordId=${rec.body.id}`);
  assert.equal(list.body.attachments.length, 3);
});

test("withdrawing one copy keeps the bytes while another row points at them", async (t) => {
  const { app, storage } = await freshApp();
  t.after(() => app.close());
  const call = clientFor(app);
  const me = await signUp(call, { email: "a@example.com", orgName: "A" });

  const a = await call.upload(`/api/orgs/${me.orgId}/attachments`, JPEG);
  const b = await call.upload(`/api/orgs/${me.orgId}/attachments`, JPEG);
  assert.equal(storage._files.size, 1);

  assert.equal((await call("DELETE", `/api/orgs/${me.orgId}/attachments/${a.body.id}`)).status, 200);
  assert.equal(storage._files.size, 1, "the other row still needs these bytes");
  assert.equal((await call("GET", `/api/orgs/${me.orgId}/attachments/${b.body.id}`)).status, 200);

  assert.equal((await call("DELETE", `/api/orgs/${me.orgId}/attachments/${b.body.id}`)).status, 200);
  assert.equal(storage._files.size, 0, "nothing points at them now");
  // The row is withdrawn, so the fetch is a 404 rather than a 410.
  assert.equal((await call("GET", `/api/orgs/${me.orgId}/attachments/${b.body.id}`)).status, 404);
});

test("what a photograph may not be", async (t) => {
  const { app } = await freshApp();
  t.after(() => app.close());
  const call = clientFor(app);
  const me = await signUp(call, { email: "b@example.com", orgName: "B" });

  // Wrong type.
  assert.equal((await call.upload(`/api/orgs/${me.orgId}/attachments`, JPEG, "application/zip")).status, 415);
  assert.equal((await call.upload(`/api/orgs/${me.orgId}/attachments`, JPEG, "text/html")).status, 415);
  // Empty body.
  assert.equal((await call.upload(`/api/orgs/${me.orgId}/attachments`, Buffer.alloc(0))).status, 400);
  // Coordinates that cannot exist.
  assert.equal((await call.upload(`/api/orgs/${me.orgId}/attachments?lat=91`, JPEG)).status, 400);
  assert.equal((await call.upload(`/api/orgs/${me.orgId}/attachments?lng=-999`, JPEG)).status, 400);
  // A record in another organisation.
  const other = clientFor(app);
  const them = await signUp(other, { email: "c@example.com", orgName: "C" });
  const theirRec = await other("POST", `/api/orgs/${them.orgId}/records`, { kind: "incident", title: "Theirs" });
  assert.equal(
    (await call.upload(`/api/orgs/${me.orgId}/attachments?recordId=${theirRec.body.id}`, JPEG)).status, 400);
});

test("one organisation's photographs are unreachable from another", async (t) => {
  const { app } = await freshApp();
  t.after(() => app.close());
  const alice = clientFor(app), bob = clientFor(app);
  const a = await signUp(alice, { email: "alice@example.com", orgName: "Alice" });
  await signUp(bob, { email: "bob@example.com", orgName: "Bob" });

  const up = await alice.upload(`/api/orgs/${a.orgId}/attachments`, JPEG);
  assert.equal(up.status, 201);

  // Bob knows the id and the org id. He gets nothing, and learns nothing.
  assert.equal((await bob("GET", `/api/orgs/${a.orgId}/attachments/${up.body.id}`)).status, 404);
  assert.equal((await bob("DELETE", `/api/orgs/${a.orgId}/attachments/${up.body.id}`)).status, 404);
  assert.equal((await bob("GET", `/api/orgs/${a.orgId}/attachments`)).status, 404);

  // And a signed-out request reaches nothing at all.
  const anon = clientFor(app);
  assert.equal((await anon("GET", `/api/orgs/${a.orgId}/attachments/${up.body.id}`)).status, 401);
  assert.equal((await anon.upload(`/api/orgs/${a.orgId}/attachments`, JPEG)).status, 401);
});

test("a viewer may read photographs but not add them", async (t) => {
  const { app } = await freshApp();
  t.after(() => app.close());
  const owner = clientFor(app), viewer = clientFor(app);
  const o = await signUp(owner, { email: "o@example.com", orgName: "Org" });
  await signUp(viewer, { email: "v@example.com", orgName: "Viewer's own" });
  await owner("POST", `/api/orgs/${o.orgId}/members`, { email: "v@example.com", role: "viewer" });

  const up = await owner.upload(`/api/orgs/${o.orgId}/attachments`, JPEG);
  assert.equal((await viewer("GET", `/api/orgs/${o.orgId}/attachments/${up.body.id}`)).status, 200);
  assert.equal((await viewer.upload(`/api/orgs/${o.orgId}/attachments`, OTHER)).status, 403);
  assert.equal((await viewer("DELETE", `/api/orgs/${o.orgId}/attachments/${up.body.id}`)).status, 403);
});

test("a row is never left pointing at bytes that were not written", async (t) => {
  const { app, storage } = await freshApp();
  t.after(() => app.close());
  const call = clientFor(app);
  const me = await signUp(call, { email: "d@example.com", orgName: "D" });

  /* The insert fails because the report id does not exist. The object this
     upload wrote must be taken back out — otherwise the bucket fills with
     bytes no row accounts for, and nothing ever finds them again. */
  const res = await call.upload(`/api/orgs/${me.orgId}/attachments?reportId=rep_nope`, JPEG);
  assert.equal(res.status, 400);
  assert.equal(storage._files.size, 0, "the orphaned object must not survive a failed insert");
});

test("photographs are cacheable by the viewer's own browser; JSON is not", async (t) => {
  const { app } = await freshApp();
  t.after(() => app.close());
  const call = clientFor(app);
  const me = await signUp(call, { email: "cache@example.com", orgName: "Cache Co" });
  const up = await call.upload(`/api/orgs/${me.orgId}/attachments`, JPEG);

  /* The object is immutable — its key IS its digest — so re-fetching it on
     every view is a pure waste of a field officer's mobile data. It is also
     private, so only their own browser may keep it. */
  const img = await app.inject({
    method: "GET", url: `/api/orgs/${me.orgId}/attachments/${up.body.id}`,
    headers: { cookie: call.cookie() }
  });
  assert.match(img.headers["cache-control"], /private/);
  assert.match(img.headers["cache-control"], /immutable/);

  // Everything else stays uncacheable.
  const json = await call("GET", `/api/orgs/${me.orgId}/attachments`);
  assert.equal(json.raw.headers["cache-control"], "no-store");
});
