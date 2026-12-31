/* Reminders: who is owed an email, when, and what it says.
 *
 * Code decides all of this. The AI may suggest a task and a day to be reminded;
 * a person approves it; from then on it is a date in a queue like any other.
 *
 * Messages are written when they are sent, not when they are queued, and the
 * person's membership and choices are read again at that moment. Somebody who
 * left on Tuesday gets nothing on Wednesday, and a task closed last night does
 * not nag this morning.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { createRequire } from "node:module";
import { config } from "../config.js";
import * as repo from "./repo.js";
import { sendMail, digestMessage, assignedMessage, remindMessage } from "./mailer.js";

const require = createRequire(import.meta.url);
const Duties = require("./duties.cjs"), { trend } = require("./ehsq.cjs"), regimes = require("./regimes.json");

const HOUR = 3600_000;
export const SEND_HOUR = 7;            // in the morning, where the organisation is
const LAST_HOUR = 18;                  // a server that was down catches up, but not at night
const TASK_MAIL_PER_DAY = 200;         // one organisation's messages about tasks
const RETRY_MINUTES = [5, 30, 120];

/* None of the six countries changes its clocks. DR Congo has two times; this is
   the eastern one, where the mines are. */
const OFFSET = { ug: 3, ke: 3, tz: 3, rw: 2, zm: 2, cd: 2 };
export function localNow(country, now) {
  const d = new Date(now.getTime() + (OFFSET[country] ?? 3) * HOUR), iso = d.toISOString();
  return { date: iso.slice(0, 10), minute: iso.slice(0, 16), hour: d.getUTCHours(), weekday: d.getUTCDay() };
}
const morningOf = (country, date) => new Date(Date.parse(`${date}T00:00:00Z`) + (SEND_HOUR - (OFFSET[country] ?? 3)) * HOUR);

/* Which summary is due now: today's, or this week's, named by its Monday. A
   week whose Monday was missed is still sent on a later working day. */
export function slot(digest, local) {
  if (local.hour < SEND_HOUR || local.hour >= LAST_HOUR) return null;
  if (digest === "daily") return local.date;
  if (digest !== "weekly" || local.weekday === 0 || local.weekday === 6) return null;
  return Duties.addDays(local.date, 1 - local.weekday);
}

export const mailOn = () => config.mailDriver !== "off";

/* ---- the link that turns them off ----
   Signed, so it needs no sign-in, and good for nothing else. */
const sign = (body) => createHmac("sha256", config.sessionSecret).update(`stop-reminders|${body}`).digest();
export function stopToken(orgId, userId) {
  const body = Buffer.from(`${orgId}|${userId}`).toString("base64url");
  return `${body}.${sign(body).toString("base64url")}`;
}
export function readStopToken(token) {
  const [body, mac] = String(token || "").split(".");
  if (!body || !mac) return null;
  const given = Buffer.from(mac, "base64url"), want = sign(body);
  if (given.length !== want.length || !timingSafeEqual(given, want)) return null;
  const [orgId, userId] = Buffer.from(body, "base64url").toString().split("|");
  return { orgId, userId };
}
const links = (job) => ({ open: `${config.appUrl}/#/actions`, stop: `${config.appUrl}/#/stop-reminders?token=${stopToken(job.org_id, job.user_id)}` });

/* ---- what goes in the queue ---- */

export async function queueDigests(now) {
  let n = 0;
  for (const s of await repo.digestSubscribers()) {
    const which = slot(s.digest, localNow(s.country, now));
    if (which && await repo.addJob({ key: `digest:${s.org_id}:${s.user_id}:${which}`, kind: "digest", orgId: s.org_id, userId: s.user_id, runAt: now })) n++;
  }
  return n;
}

/* An action was filed or changed. Tell the person it now belongs to, and
   remember the day somebody asked to be reminded. */
export async function forAction(orgId, actorId, rec, now = new Date()) {
  const p = rec.payload || {};
  if (rec.kind !== "action" || p.status === "Closed" || !mailOn()) return;
  const owner = p.ownerId ? await repo.memberOf(orgId, String(p.ownerId)) : null;
  if (p.ownerId && !owner) return;               // not one of this team
  const remindOn = /^\d{4}-\d{2}-\d{2}$/.test(p.remindOn || "") && !Number.isNaN(Date.parse(p.remindOn)) ? p.remindOn : null;
  if (!owner && !remindOn) return;
  if (await repo.taskMailToday(orgId, now) >= TASK_MAIL_PER_DAY) return;

  if (owner) {
    // Nobody needs an email about a task they gave themselves. Written down all
    // the same, so a later edit by somebody else does not send it.
    const own = owner.id === actorId;
    await repo.addJob({ key: `assigned:${rec.id}:${owner.id}`, kind: "assigned", orgId, userId: owner.id, recordId: rec.id, runAt: now,
      status: own ? "skipped" : "waiting", note: own ? "their own task" : null });
  }
  const who = owner || (rec.created_by && await repo.memberOf(orgId, rec.created_by));
  if (remindOn && who && remindOn >= localNow(who.country, now).date) {
    const at = morningOf(who.country, remindOn);
    await repo.addJob({ key: `remind:${rec.id}:${who.id}:${remindOn}`, kind: "remind", orgId, userId: who.id, recordId: rec.id, runAt: at > now ? at : now });
  }
}

/* ---- what is sent ---- */

async function write(job, now) {
  const who = await repo.memberOf(job.org_id, job.user_id);
  if (!who) return { skip: "no longer in the team" };
  const prefs = await repo.reminderPrefs(job.org_id, job.user_id), local = localNow(who.country, now);

  if (job.kind === "digest") {
    if (prefs.digest === "off") return { skip: "turned off" };
    const all = Duties.list(await repo.registersFor(job.org_id), { today: local.date, now: local.minute }, { regimes, trend });
    const duties = all.filter(d => d.days <= 7);
    if (!duties.length && prefs.digest === "daily") return { skip: "nothing due" };
    return { mail: digestMessage({ who, duties, next: all.find(d => d.days > 7), today: local.date, links: links(job), dueText: Duties.dueText, digest: prefs.digest }) };
  }

  if (!prefs.tasks) return { skip: "turned off" };
  const rec = await repo.getForOrg("records", job.org_id, job.record_id);
  const p = rec && rec.payload;
  if (!p || p.status === "Closed") return { skip: "finished or withdrawn" };
  if (p.ownerId ? p.ownerId !== job.user_id : job.kind === "assigned") return { skip: "given to somebody else" };
  if (job.kind === "remind" && job.key !== `remind:${rec.id}:${job.user_id}:${p.remindOn}`) return { skip: "the day was changed" };
  const days = p.due ? Duties.daysBetween(local.date, p.due) : NaN;
  const task = { title: Duties.discreet(p), site: p.client, due: p.due, when: Number.isNaN(days) ? "" : Duties.dueText(days), priority: p.priority };
  return { mail: (job.kind === "assigned" ? assignedMessage : remindMessage)({ who, task, links: links(job) }) };
}

export async function runJobs(now, log) {
  const done = { sent: 0, skipped: 0, failed: 0, later: 0 };
  for (const { id } of await repo.readyJobs(now)) {
    const job = await repo.claimJob(id, now, new Date(now.getTime() + 10 * 60_000));
    if (!job) continue;                          // another server has it
    let problem;
    try {
      const { skip, mail } = await write(job, now);
      if (skip) { await repo.finishJob(id, "skipped", skip); done.skipped++; continue; }
      const sent = await sendMail(mail, log);
      if (sent.ok) { await repo.finishJob(id, "sent"); done.sent++; continue; }
      problem = "the email service did not take it";
    } catch (err) {
      log?.error?.({ err: err.message, job: id }, "a reminder could not be written");
      problem = "could not be written";
    }
    const wait = RETRY_MINUTES[job.attempts - 1];
    if (wait) { await repo.retryJob(id, new Date(now.getTime() + wait * 60_000)); done.later++; }
    else { await repo.finishJob(id, "failed", problem); done.failed++; log?.error?.({ job: id, kind: job.kind }, "gave up on a reminder"); }
  }
  return done;
}

/* Once a minute, inside the web server: a second program would be a second
   thing to pay for and watch. Returns a function that stops it, after the round
   in hand. */
export function startReminders(log, every = 60_000) {
  if (!mailOn()) { log.info("reminders are off: no email service is connected"); return async () => {}; }
  let round = null, rounds = 0;
  const go = () => {
    if (round) return;
    round = (async () => {
      const now = new Date();
      await queueDigests(now);
      const did = await runJobs(now, log);
      if (did.sent || did.failed || did.later) log.info(did, "reminders");
      if (rounds++ % 1440 === 0) await repo.forgetOldJobs(now);
    })().catch(err => log.error({ err: err.message }, "reminders could not run")).finally(() => { round = null; });
  };
  const timer = setInterval(go, every);
  go();
  return async () => { clearInterval(timer); await round; };
}
