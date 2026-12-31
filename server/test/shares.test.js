/* Share links for regulators and lenders.
 *
 * The point of the feature is that the reader needs no account; the point of
 * these tests is that the link therefore grants exactly one report and nothing
 * adjacent to it — not the organisation, not another period, not a photograph
 * belonging to a different report.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { freshApp, clientFor, signUp } from "./helpers.js";

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0xff, 0xd9]);
const tokenFrom = (url) => decodeURIComponent(/\?t=([A-Za-z0-9_-]+)/.exec(url)[1]);

async function submittedReport(call, orgId) {
  const site = await call("POST", `/api/orgs/${orgId}/sites`,
    { name: "Kasese pit", country: "ug", industry: "Mining" });
  const rep = await call("POST", `/api/orgs/${orgId}/reports`, {
    siteId: site.body.id, standard: "IFC PS", period: "2026-03",
    content: { summary: "No reportable incidents.", lti: 0 }
  });
  assert.equal(rep.status, 201, JSON.stringify(rep.body));
  const sub = await call("POST", `/api/orgs/${orgId}/reports/${rep.body.id}/submit`);
  assert.equal(sub.status, 200, JSON.stringify(sub.body));
  return { site: site.body, report: rep.body };
}

test("a regulator opens a submitted report with no account", async (t) => {
  const { app } = await freshApp();
  t.after(() => app.close());
  const call = clientFor(app);
  const me = await signUp(call, { email: "consultant@example.com", orgName: "Verda Monitoring" });
  const { report } = await submittedReport(call, me.orgId);

  const photo = await call.upload(
    `/api/orgs/${me.orgId}/attachments?reportId=${report.id}&caption=Berm%20rebuilt`, JPEG);
  assert.equal(photo.status, 201);

  const issued = await call("POST", `/api/orgs/${me.orgId}/reports/${report.id}/shares`,
    { label: "NEMA — Kampala district office", days: 14 });
  assert.equal(issued.status, 201);
  assert.ok(issued.body.url.includes("#/shared?t="));
  const token = tokenFrom(issued.body.url);

  // No cookie at all.
  const anon = clientFor(app);
  const seen = await anon("GET", `/api/shared/${encodeURIComponent(token)}`);
  assert.equal(seen.status, 200);
  assert.equal(seen.body.org, "Verda Monitoring");
  assert.equal(seen.body.site.name, "Kasese pit");
  assert.equal(seen.body.report.period, "2026-03");
  assert.equal(seen.body.report.status, "submitted");
  assert.equal(seen.body.report.content.summary, "No reportable incidents.");
  assert.equal(seen.body.photos.length, 1);
  assert.equal(seen.body.photos[0].caption, "Berm rebuilt");

  // And the photograph itself, through the same token.
  const img = await app.inject({ method: "GET", url: seen.body.photos[0].url });
  assert.equal(img.statusCode, 200);
  assert.deepEqual(Buffer.from(img.rawPayload), JPEG);

  // The issuer can see that it was opened — often the question they are asked.
  const list = await call("GET", `/api/orgs/${me.orgId}/reports/${report.id}/shares`);
  assert.equal(list.body.shares.length, 1);
  assert.equal(list.body.shares[0].openCount, 1);
  assert.ok(list.body.shares[0].openedAt);
  assert.equal(list.body.shares[0].live, true);
  // The token itself is never readable again.
  assert.equal(JSON.stringify(list.body).includes(token), false);
});

test("a share grants one report and nothing beside it", async (t) => {
  const { app } = await freshApp();
  t.after(() => app.close());
  const call = clientFor(app);
  const me = await signUp(call, { email: "c@example.com", orgName: "Org" });
  const { site, report } = await submittedReport(call, me.orgId);

  // A second period, also submitted, and a photograph of its own.
  const other = await call("POST", `/api/orgs/${me.orgId}/reports`,
    { siteId: site.id, standard: "IFC PS", period: "2026-06", content: { summary: "Later." } });
  await call("POST", `/api/orgs/${me.orgId}/reports/${other.body.id}/submit`);
  const otherPhoto = await call.upload(`/api/orgs/${me.orgId}/attachments?reportId=${other.body.id}`, JPEG);

  const issued = await call("POST", `/api/orgs/${me.orgId}/reports/${report.id}/shares`, {});
  const token = tokenFrom(issued.body.url);
  const anon = clientFor(app);

  const seen = await anon("GET", `/api/shared/${encodeURIComponent(token)}`);
  assert.equal(seen.body.report.period, "2026-03");
  assert.equal(seen.body.photos.length, 0, "the other period's photograph is not in this report");

  // Naming the other report's photograph explicitly gets nothing.
  assert.equal((await anon("GET",
    `/api/shared/${encodeURIComponent(token)}/photos/${otherPhoto.body.id}`)).status, 404);
  // The token is not a key to the organisation.
  assert.equal((await anon("GET", `/api/orgs/${me.orgId}/sites`)).status, 401);
  assert.equal((await anon("GET", `/api/orgs/${me.orgId}/reports`)).status, 401);
});

test("a draft is not shareable, and a revoked link stops working", async (t) => {
  const { app } = await freshApp();
  t.after(() => app.close());
  const call = clientFor(app);
  const me = await signUp(call, { email: "d@example.com", orgName: "Org" });

  const site = await call("POST", `/api/orgs/${me.orgId}/sites`, { name: "Quarry", country: "ke" });
  const draft = await call("POST", `/api/orgs/${me.orgId}/reports`,
    { siteId: site.body.id, standard: "IFC PS", period: "2026-03", content: { summary: "still typing" } });

  /* Sharing a draft invites a regulator to read figures that are still being
     entered. There is no version of that which ends well. */
  const refused = await call("POST", `/api/orgs/${me.orgId}/reports/${draft.body.id}/shares`, {});
  assert.equal(refused.status, 409);

  await call("POST", `/api/orgs/${me.orgId}/reports/${draft.body.id}/submit`);
  const issued = await call("POST", `/api/orgs/${me.orgId}/reports/${draft.body.id}/shares`, {});
  assert.equal(issued.status, 201);
  const token = tokenFrom(issued.body.url);
  assert.equal((await clientFor(app)("GET", `/api/shared/${encodeURIComponent(token)}`)).status, 200);

  const shares = await call("GET", `/api/orgs/${me.orgId}/reports/${draft.body.id}/shares`);
  const ref = shares.body.shares[0].ref;
  assert.equal((await call("DELETE", `/api/orgs/${me.orgId}/shares/${ref}`)).status, 200);

  // Withdrawn. The reader gets the same answer as for a link that never existed.
  assert.equal((await clientFor(app)("GET", `/api/shared/${encodeURIComponent(token)}`)).status, 404);
  assert.equal((await clientFor(app)("GET", `/api/shared/${"z".repeat(43)}`)).status, 404);
  // Revoking twice is not an error the second time, it is a 404.
  assert.equal((await call("DELETE", `/api/orgs/${me.orgId}/shares/${ref}`)).status, 404);
  assert.equal((await call("DELETE", `/api/orgs/${me.orgId}/shares/not-a-ref`)).status, 400);
});

test("only this organisation issues and revokes its shares", async (t) => {
  const { app } = await freshApp();
  t.after(() => app.close());
  const alice = clientFor(app), bob = clientFor(app), viewer = clientFor(app);
  const a = await signUp(alice, { email: "alice@example.com", orgName: "Alice" });
  await signUp(bob, { email: "bob@example.com", orgName: "Bob" });
  const { report } = await submittedReport(alice, a.orgId);

  assert.equal((await bob("POST", `/api/orgs/${a.orgId}/reports/${report.id}/shares`, {})).status, 404);
  assert.equal((await bob("GET", `/api/orgs/${a.orgId}/reports/${report.id}/shares`)).status, 404);
  assert.equal((await clientFor(app)("POST", `/api/orgs/${a.orgId}/reports/${report.id}/shares`, {})).status, 401);

  // A viewer reads the register but does not hand it to a regulator.
  await signUp(viewer, { email: "v@example.com", orgName: "Viewer's own" });
  await alice("POST", `/api/orgs/${a.orgId}/members`, { email: "v@example.com", role: "viewer" });
  assert.equal((await viewer("POST", `/api/orgs/${a.orgId}/reports/${report.id}/shares`, {})).status, 403);
  assert.equal((await viewer("GET", `/api/orgs/${a.orgId}/reports/${report.id}/shares`)).status, 200);
});

test("an expired link is dead", async (t) => {
  const { app, pool } = await freshApp();
  t.after(() => app.close());
  const call = clientFor(app);
  const me = await signUp(call, { email: "e@example.com", orgName: "Org" });
  const { report } = await submittedReport(call, me.orgId);

  const issued = await call("POST", `/api/orgs/${me.orgId}/reports/${report.id}/shares`, { days: 1 });
  const token = tokenFrom(issued.body.url);
  assert.equal((await clientFor(app)("GET", `/api/shared/${encodeURIComponent(token)}`)).status, 200);

  // Wind the expiry back rather than wait a day.
  await pool.query("update report_shares set expires_at = now() - interval '1 minute'");
  assert.equal((await clientFor(app)("GET", `/api/shared/${encodeURIComponent(token)}`)).status, 404);

  const list = await call("GET", `/api/orgs/${me.orgId}/reports/${report.id}/shares`);
  assert.equal(list.body.shares[0].live, false);
});
