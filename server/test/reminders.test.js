/* Reminders. The clock is handed in, so a morning can be any morning. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { freshApp, clientFor, signUp } from "./helpers.js";
import { queueDigests, runJobs, slot, localNow, stopToken, startReminders } from "../src/lib/reminders.js";
import { setMailSink } from "../src/lib/mailer.js";
import { config } from "../src/config.js";

const DAY = 86400_000, plus = (n) => new Date(Date.now() + n * DAY).toISOString().slice(0, 10);
// 07:30 in Kampala on the day n days from now.
const morning = (n = 1) => new Date(`${plus(n)}T04:30:00Z`);

async function setup(t) {
  const { app, pool, mail } = await freshApp();
  t.after(() => app.close());
  const ann = clientFor(app), ben = clientFor(app);
  const a = await signUp(ann, { email: "ann@example.com", name: "Ann", orgName: "Pit Co" });
  const b = await signUp(ben, { email: "ben@example.com", name: "Ben", orgName: "Ben's own" });
  const org = `/api/orgs/${a.orgId}`;
  await ann("POST", `${org}/members`, { email: "ben@example.com", role: "member" });
  const people = (await ann("GET", `${org}/members`)).body.members, id = (n) => people.find(p => p.name === n).id;
  mail.length = 0;
  const action = (p, who = ann) => who("POST", `${org}/records`, { kind: "action", title: p.title, payload: { status: "Open", priority: "High", ...p } });
  return { app, pool, mail, ann, ben, org, orgId: a.orgId, benOrg: b.orgId, annId: id("Ann"), benId: id("Ben"), action,
    jobs: async () => (await pool.query("select * from jobs order by created_at")).rows };
}

test("the shared rules are the browser's own", async () => {
  for (const [a, b] of [["duties.js", "duties.cjs"], ["ehsq.js", "ehsq.cjs"]])
    assert.equal(await readFile(new URL(`../../app/${a}`, import.meta.url), "utf8"), await readFile(new URL(`../src/lib/${b}`, import.meta.url), "utf8"), "run node tools/build-single-file.js");
});

test("mornings are local, and a missed Monday is caught up in the week", () => {
  const at = (iso, c = "ug") => localNow(c, new Date(iso));
  assert.equal(slot("daily", at("2027-01-04T03:59:00Z")), null, "06:59 in Kampala");
  assert.equal(slot("daily", at("2027-01-04T04:00:00Z")), "2027-01-04");
  assert.equal(slot("daily", at("2027-01-04T04:00:00Z", "rw")), null, "06:00 in Kigali");
  assert.equal(slot("daily", at("2027-01-04T15:00:00Z")), null, "not in the evening");
  assert.equal(slot("weekly", at("2027-01-06T06:00:00Z")), "2027-01-04");
  assert.equal(slot("weekly", at("2027-01-09T06:00:00Z")), null, "not on Saturday");
  assert.equal(slot("off", at("2027-01-04T06:00:00Z")), null);
});

test("nobody gets a summary they did not ask for; one asked for comes once", async (t) => {
  const s = await setup(t);
  await s.ann("POST", `${s.org}/sites`, { name: "Kasese pit", country: "ug", permitExpiry: plus(4), nextVisit: "TBD" });
  assert.equal(await queueDigests(morning()), 0);
  assert.deepEqual((await s.ann("GET", `${s.org}/reminders`)).body, { digest: "off", tasks: true, email: "ann@example.com", mail: true });
  assert.equal((await s.ann("PATCH", `${s.org}/reminders`, { digest: "hourly" })).status, 400);
  assert.equal((await s.ann("PATCH", `${s.org}/reminders`, { tasks: "no" })).status, 400);
  assert.equal((await s.ann("PATCH", `${s.org}/reminders`, { digest: "daily" })).body.digest, "daily");

  assert.equal(await queueDigests(morning()), 1);
  assert.equal(await queueDigests(morning()), 0, "a second server, or a restart");
  // Two servers working at the same moment.
  await Promise.all([runJobs(morning()), runJobs(morning())]);
  await runJobs(morning());
  assert.equal(s.mail.length, 1);
  assert.equal(s.mail[0].to, "ann@example.com");
  assert.match(s.mail[0].text, /Permit renewal \(Kasese pit\): in 3 days/);
  await queueDigests(morning(2)); await runJobs(morning(2));
  assert.equal(s.mail.length, 2, "and again the next day");
});

test("a summary puts your own tasks first and never names a patient", async (t) => {
  const s = await setup(t);
  const site = (await s.ann("POST", `${s.org}/sites`, { name: "Kasese pit", country: "ug" })).body.id;
  await s.action({ title: "Refit the guard", due: plus(-2), ownerId: s.annId });
  await s.action({ title: "Ben's job\nBcc: everyone@example.com", due: plus(3), ownerId: s.benId });
  await s.action({ title: "Done long ago", due: plus(-9), status: "Closed" });
  for (const person of ["Grace Akello", "John Okot"]) await s.ann("POST", `${s.org}/records`, { kind: "healthcheck", siteId: site, payload: { person, check: "Blood test for metals", date: plus(-400), next: plus(-1) } });
  // Rows no screen would make: they lose their own line, not the whole email.
  for (const [kind, payload] of [["permit", { status: "Live" }], ["reading", { value: 1 }], ["training", {}], ["equipment", { regime: 0, last: "soon" }], ["waste", { class: "Hazardous", date: "x" }]])
    assert.equal((await s.ann("POST", `${s.org}/records`, { kind, payload })).status, 201);
  await s.ann("PATCH", `${s.org}/reminders`, { digest: "daily" });
  s.mail.length = 0;
  await s.pool.query("update jobs set status = 'skipped'");
  await queueDigests(morning()); await runJobs(morning());
  const text = s.mail[0].text;
  assert.match(text, /Yours \(1\)\n- Refit the guard: 3 days overdue/);
  assert.match(text, /One person's health check \(Kasese pit\): 2 days overdue \(2 of these\)/);
  assert.doesNotMatch(text, /Grace|Okot|Blood|Done long ago|\nBcc/);
});

test("nothing due: quiet every morning, a short word every week", async (t) => {
  const s = await setup(t);
  await s.ann("PATCH", `${s.org}/reminders`, { digest: "daily" });
  await s.ben("PATCH", `${s.org}/reminders`, { digest: "weekly" });
  let n = 1; while ([0, 6].includes(morning(n).getUTCDay())) n++;
  await queueDigests(morning(n)); await runJobs(morning(n));
  assert.deepEqual(s.mail.map(m => m.to), ["ben@example.com"]);
  assert.match(s.mail[0].subject, /^Nothing is overdue or due this week/);
});

test("a task given to somebody tells them once, and reminds them on the day", async (t) => {
  const s = await setup(t);
  const task = { title: "Book the crane\r\nexamination", ownerId: s.benId, due: plus(6), remindOn: plus(3) };
  const rec = (await s.action(task)).body, change = (p) => s.ann("PATCH", `${s.org}/records/${rec.id}`, { payload: { status: "Open", ...task, ...p } });
  await change({ priority: "Low" });
  await runJobs(new Date());
  assert.equal(s.mail.length, 1);
  assert.equal(s.mail[0].to, "ben@example.com");
  assert.equal(s.mail[0].subject, "A task for you: Book the crane examination");
  await runJobs(morning(2));
  assert.equal(s.mail.length, 1, "not before the day");
  await runJobs(morning(3)); await runJobs(morning(4));
  assert.equal(s.mail.length, 2);
  assert.match(s.mail[1].text, /in 3 days/);
});

test("a reminder is dropped when the task is done, moved, reassigned or withdrawn", async (t) => {
  const s = await setup(t);
  const make = async (title) => { const p = { title, ownerId: s.benId, due: plus(6), remindOn: plus(3), status: "Open" }; return { p, id: (await s.action(p)).body.id }; };
  const [done, moved, given, gone] = [await make("done"), await make("moved"), await make("given"), await make("gone")];
  await runJobs(new Date()); s.mail.length = 0;
  const change = (x, p) => s.ann("PATCH", `${s.org}/records/${x.id}`, { payload: { ...x.p, ...p } });
  await change(done, { status: "Closed" }); await change(moved, { remindOn: plus(5) }); await change(given, { ownerId: s.annId });
  await s.ann("DELETE", `${s.org}/records/${gone.id}`);
  await runJobs(morning(3));
  assert.deepEqual(s.mail.map(m => [m.to, m.subject]), [["ann@example.com", "Reminder: given"]]);
  await runJobs(morning(5));
  assert.equal(s.mail[1].subject, "Reminder: moved");
  // A later edit by somebody else does not announce a task a person gave themselves.
  await s.ben("PATCH", `${s.org}/records/${given.id}`, { payload: { ...given.p, ownerId: s.annId, priority: "Low" } });
  await runJobs(morning(5)); assert.equal(s.mail.length, 2);
});

test("only people in the team are written to, and leaving stops it", async (t) => {
  const s = await setup(t);
  const eve = clientFor(s.app); await signUp(eve, { email: "eve@example.com", name: "Eve", orgName: "Elsewhere" });
  const eveId = (await s.pool.query("select id from users where email = 'eve@example.com'")).rows[0].id;
  await s.action({ title: "x", ownerId: eveId, due: plus(3), remindOn: plus(2) });
  assert.equal((await s.jobs()).length, 0);
  assert.equal((await eve("GET", `${s.org}/reminders`)).status, 404);
  assert.equal((await eve("PATCH", `${s.org}/reminders`, { digest: "daily" })).status, 404);

  await s.action({ title: "y", ownerId: s.benId, due: plus(3), remindOn: plus(2) });
  await s.ben("PATCH", `${s.org}/reminders`, { digest: "daily" });
  await queueDigests(morning(2));
  await s.ann("DELETE", `${s.org}/members/${s.benId}`);
  await runJobs(morning(2));
  assert.equal(s.mail.length, 0);
  assert.equal(await queueDigests(morning(3)), 0);
});

test("the link in the email stops it, for that person only", async (t) => {
  const s = await setup(t);
  for (const who of [s.ann, s.ben]) await who("PATCH", `${s.org}/reminders`, { digest: "daily" });
  const stranger = clientFor(s.app), token = stopToken(s.orgId, s.benId), [body, mac] = token.split(".");
  const other = Buffer.from(`${s.orgId}|${s.annId}`).toString("base64url");
  for (const bad of [undefined, "", "x.y", `${other}.${mac}`, `${body}.`, 7]) assert.equal((await stranger("POST", "/api/reminders/stop", { token: bad })).status, 400);
  assert.equal((await stranger("POST", "/api/reminders/stop", { token })).status, 200);
  assert.deepEqual((({ digest, tasks }) => [digest, tasks])((await s.ben("GET", `${s.org}/reminders`)).body), ["off", false]);
  assert.equal((await s.ann("GET", `${s.org}/reminders`)).body.digest, "daily");
  await s.action({ title: "z", ownerId: s.benId, due: plus(1) }); await runJobs(new Date());
  assert.equal(s.mail.length, 0);
});

test("a failing email service is tried four times, then left alone", async (t) => {
  const s = await setup(t);
  await s.action({ title: "x", ownerId: s.benId, due: plus(3) });
  setMailSink(() => { throw new Error("down"); });
  const at = (m) => new Date(Date.now() + m * 60_000);
  assert.equal((await runJobs(at(0))).later, 1);
  assert.equal((await runJobs(at(1))).later, 0, "not straight away");
  for (const m of [6, 40]) assert.equal((await runJobs(at(m))).later, 1);
  assert.equal((await runJobs(at(200))).failed, 1);
  const [job] = await s.jobs();
  assert.deepEqual([job.status, job.attempts], ["failed", 4]);
  assert.equal((await runJobs(at(9999))).failed, 0);
});

test("with no email service nothing is queued and the app says so", async (t) => {
  const s = await setup(t), was = config.mailDriver;
  config.mailDriver = "off"; t.after(() => { config.mailDriver = was; });
  assert.equal((await s.action({ title: "x", ownerId: s.benId, due: plus(3), remindOn: plus(2) })).status, 201);
  assert.equal((await s.jobs()).length, 0);
  assert.equal((await s.ann("GET", `${s.org}/reminders`)).body.mail, false);
  const said = []; await startReminders({ info: (m) => said.push(m), error: (m) => said.push(m) })();
  assert.match(said[0], /reminders are off/);
});

test("one organisation cannot send without end", async (t) => {
  const s = await setup(t);
  for (let i = 0; i < 200; i++) await s.pool.query("insert into jobs (id, key, kind, org_id, user_id, run_at, status) values ($1,$1,'assigned',$2,$3,now(),'sent')", [`j${i}`, s.orgId, s.benId]);
  assert.equal((await s.action({ title: "one more", ownerId: s.benId, due: plus(3) })).status, 201, "the action itself is saved");
  assert.equal((await s.jobs()).length, 200);
});

test("a permit date reaches the server and comes back as the same day", async (t) => {
  const s = await setup(t);
  const id = (await s.ann("POST", `${s.org}/sites`, { name: "A", country: "ug", permitExpiry: "2027-03-01", nextVisit: "TBD" })).body.id;
  const get = async () => (({ permitExpiry, nextVisit }) => [permitExpiry, nextVisit])((await s.ann("GET", `${s.org}/sync`)).body.sites[0]);
  assert.deepEqual(await get(), ["2027-03-01", null]);
  assert.equal((await s.ann("PATCH", `${s.org}/sites/${id}`, { permitExpiry: "2028-03-01" })).status, 200);
  assert.deepEqual(await get(), ["2028-03-01", null]);
});
