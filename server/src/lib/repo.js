/* Tenant-scoped data access.
 *
 * This module exists so that "which organisation may see this row" is answered
 * in ONE place. Routes never write SQL against a tenant table; they call these
 * functions and pass the orgId the auth middleware resolved. test/tenancy.test.js
 * asserts that rule by scanning the route files, because the failure mode —
 * one client's incident register rendered for another — is the kind that ends
 * a compliance product rather than inconveniencing it.
 *
 * Every function here takes orgId FIRST and every statement filters on it.
 */
import { query, one, tx } from "../db.js";
import { config } from "../config.js";
import { findPlan, creditsFor, PLANS } from "./catalogue.js";
import { newId } from "./ids.js";

/* Every tenant table, and whether it carries deleted_at.
   `reports` deliberately does not: a submitted period is evidence a lender has
   already read, so it is superseded by a new revision rather than withdrawn.
   Encoding that here means the generic helpers cannot quietly assume a column
   that is missing — or offer a delete the table does not support. */
/* `touch` means the table carries updated_at. It matters for more than
   tidiness: sync pages by updated_at, so a soft delete that does not bump it
   is a deletion the other device never hears about — and a row deleted in the
   office then comes straight back from the phone's copy. */
const TENANT_TABLES = {
  sites: { softDelete: true, touch: true },
  records: { softDelete: true, touch: true },
  attachments: { softDelete: true, touch: false },
  monitors: { softDelete: true, touch: false },
  reports: { softDelete: false, touch: true },
  credit_ledger: { softDelete: false, touch: false },
  payments: { softDelete: false, touch: true },
  subscriptions: { softDelete: false, touch: true },
  concerns: { softDelete: false, touch: true },
  proposals: { softDelete: false, touch: false }
};

function assertTenantTable(table) {
  if (!TENANT_TABLES[table]) throw new Error(`repo: ${table} is not a tenant table`);
  return TENANT_TABLES[table];
}
function assertOrg(orgId) {
  if (typeof orgId !== "string" || !orgId) throw new Error("repo: orgId is required");
}

/* ---- generic scoped helpers ---- */

export async function listForOrg(table, orgId, { where = "", params = [], order = "created_at desc", limit = 200 } = {}) {
  const spec = assertTenantTable(table); assertOrg(orgId);
  const live = spec.softDelete ? " and deleted_at is null" : "";
  const extra = where ? ` and ${where}` : "";
  return query(
    `select * from ${table} where org_id = $1${live}${extra} order by ${order} limit ${Number(limit)}`,
    [orgId, ...params]
  );
}

export async function getForOrg(table, orgId, id) {
  const spec = assertTenantTable(table); assertOrg(orgId);
  const live = spec.softDelete ? " and deleted_at is null" : "";
  return one(`select * from ${table} where org_id = $1 and id = $2${live}`, [orgId, id]);
}

/* Soft delete only. Compliance data is evidence: it stops being current, it
   does not stop having existed. */
export async function softDelete(table, orgId, id) {
  const spec = assertTenantTable(table); assertOrg(orgId);
  if (!spec.softDelete) throw new Error(`repo: ${table} rows are not withdrawable`);
  const touch = spec.touch ? ", updated_at = now()" : "";
  const row = await one(
    `update ${table} set deleted_at = now()${touch}
     where org_id = $1 and id = $2 and deleted_at is null returning id`,
    [orgId, id]
  );
  return !!row;
}

/* ---- sites ---- */

// The app writes "TBD" where a date is not known yet.
const day = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v || "") && !Number.isNaN(Date.parse(v)) ? v : null;

export async function createSite(orgId, data) {
  assertOrg(orgId);
  return one(
    `insert into sites (id, org_id, name, industry, country, location, plan, next_visit, permit_expiry, status)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,coalesce($10,'Active')) returning *`,
    [newId("site"), orgId, data.name, data.industry || null, data.country,
     data.location || null, data.plan || null, day(data.nextVisit),
     day(data.permitExpiry), data.status || null]
  );
}

export async function updateSite(orgId, id, data) {
  assertOrg(orgId);
  return one(
    `update sites set name = coalesce($3, name), industry = coalesce($4, industry),
       location = coalesce($5, location), plan = coalesce($6, plan),
       next_visit = coalesce($7, next_visit), permit_expiry = coalesce($8, permit_expiry),
       status = coalesce($9, status), updated_at = now()
     where org_id = $1 and id = $2 and deleted_at is null returning *`,
    [orgId, id, data.name ?? null, data.industry ?? null, data.location ?? null,
     data.plan ?? null, day(data.nextVisit), day(data.permitExpiry), data.status ?? null]
  );
}

/* ---- records ---- */

/* The site must belong to the same org. Without this check a caller could file
   a record against another tenant's site by passing its id — the row would
   carry the right org_id and still be wrong. */
export async function createRecord(orgId, userId, data) {
  assertOrg(orgId);
  if (data.siteId) {
    const site = await getForOrg("sites", orgId, data.siteId);
    if (!site) throw Object.assign(new Error("site not found in this organisation"), { statusCode: 400 });
  }
  return one(INSERT_RECORD, recordValues(orgId, userId, data));
}
const INSERT_RECORD = `insert into records (id, org_id, site_id, kind, occurred_on, status, severity, title, payload, created_by)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10) returning *`;
const recordValues = (orgId, userId, data) => [newId("rec"), orgId, data.siteId || null, data.kind, data.occurredOn || null,
  data.status || null, data.severity || null, data.title || null, JSON.stringify(data.payload || {}), userId];

/* The kind and the site are fixed when a record is filed; what happens to it
   afterwards is not. */
export async function updateRecord(orgId, id, data) {
  assertOrg(orgId);
  return one(
    `update records set occurred_on = coalesce($3, occurred_on), status = coalesce($4, status),
       severity = coalesce($5, severity), title = coalesce($6, title),
       payload = coalesce($7::jsonb, payload), updated_at = now()
     where org_id = $1 and id = $2 and deleted_at is null returning *`,
    [orgId, id, data.occurredOn || null, data.status ?? null, data.severity ?? null, data.title ?? null,
     data.payload === undefined ? null : JSON.stringify(data.payload)]
  );
}

export async function listRecords(orgId, { kind, siteId, limit = 200 } = {}) {
  assertOrg(orgId);
  const clauses = [], params = [];
  if (kind) { params.push(kind); clauses.push(`kind = $${params.length + 1}`); }
  if (siteId) { params.push(siteId); clauses.push(`site_id = $${params.length + 1}`); }
  return listForOrg("records", orgId, {
    where: clauses.join(" and "), params,
    order: "coalesce(occurred_on, created_at::date) desc, created_at desc", limit
  });
}

export async function countRecords(orgId) {
  assertOrg(orgId);
  return (await query("select kind, count(*)::int as n from records where org_id = $1 and deleted_at is null group by kind", [orgId])).map(r => ({ kind: r.kind, n: Number(r.n) }));
}

/* ---- reports ---- */

/* A submitted period is immutable. A correction supersedes it as a new
   revision, so the series a lender has already read stays readable. */
export async function createReportRevision(orgId, userId, { siteId, standard, period, content }) {
  assertOrg(orgId);
  const site = await getForOrg("sites", orgId, siteId);
  if (!site) throw Object.assign(new Error("site not found in this organisation"), { statusCode: 400 });
  const latest = await one(
    `select revision, status from reports where org_id = $1 and site_id = $2 and standard = $3 and period = $4
     order by revision desc limit 1`, [orgId, siteId, standard, period]);
  const revision = latest ? latest.revision + 1 : 1;
  if (latest && latest.status === "submitted") {
    await query(`update reports set status = 'superseded', updated_at = now()
                 where org_id = $1 and site_id = $2 and standard = $3 and period = $4 and status = 'submitted'`,
      [orgId, siteId, standard, period]);
  }
  return one(
    `insert into reports (id, org_id, site_id, standard, period, revision, content, created_by)
     values ($1,$2,$3,$4,$5,$6,$7::jsonb,$8) returning *`,
    [newId("rep"), orgId, siteId, standard, period, revision, JSON.stringify(content || {}), userId]
  );
}

export async function submitReport(orgId, id) {
  assertOrg(orgId);
  return one(
    `update reports set status = 'submitted', submitted_at = now(), updated_at = now()
     where org_id = $1 and id = $2 and status = 'draft' returning *`,
    [orgId, id]
  );
}

/* ---- attachments ----
   The row and the object are written together, in that order: a row with no
   object renders as a broken photograph, which is visible and fixable; an
   object with no row is a leak nobody ever finds. The caller writes the
   object first and calls this second, so the failure mode is the former. */

export async function createAttachment(orgId, userId, data) {
  assertOrg(orgId);
  // A record or report named here must belong to this organisation. Without
  // the check, a caller could hang a photograph off another tenant's record.
  if (data.recordId) {
    const rec = await getForOrg("records", orgId, data.recordId);
    if (!rec) throw Object.assign(new Error("record not found in this organisation"), { statusCode: 400 });
  }
  if (data.reportId) {
    const rep = await getForOrg("reports", orgId, data.reportId);
    if (!rep) throw Object.assign(new Error("report not found in this organisation"), { statusCode: 400 });
  }
  if (data.siteId) {
    const site = await getForOrg("sites", orgId, data.siteId);
    if (!site) throw Object.assign(new Error("site not found in this organisation"), { statusCode: 400 });
  }
  return one(
    `insert into attachments
       (id, org_id, site_id, record_id, report_id, storage_key, storage, content_type,
        byte_size, sha256, caption, original_name, taken_at, lat, lng, created_by)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) returning *`,
    [newId("att"), orgId, data.siteId || null, data.recordId || null, data.reportId || null,
     data.storageKey, data.storage || "local", data.contentType, data.byteSize,
     data.sha256 || null, data.caption || null, data.originalName || null,
     data.takenAt || null, data.lat ?? null, data.lng ?? null, userId]
  );
}

/* The same bytes, already stored for this organisation. Returned so an upload
   can attach the existing object to a new record instead of writing a second
   copy of a 3 MB photograph. */
export async function attachmentByDigest(orgId, sha256) {
  assertOrg(orgId);
  if (!sha256) return null;
  return one(
    `select * from attachments where org_id = $1 and sha256 = $2 and deleted_at is null limit 1`,
    [orgId, sha256]
  );
}

export async function listAttachments(orgId, { recordId, reportId, siteId, limit = 200 } = {}) {
  assertOrg(orgId);
  const clauses = [], params = [];
  if (recordId) { params.push(recordId); clauses.push(`record_id = $${params.length + 1}`); }
  if (reportId) { params.push(reportId); clauses.push(`report_id = $${params.length + 1}`); }
  if (siteId) { params.push(siteId); clauses.push(`site_id = $${params.length + 1}`); }
  return listForOrg("attachments", orgId, { where: clauses.join(" and "), params, order: "created_at asc", limit });
}

/* True when no live row still points at these bytes, i.e. the object itself
   can go. Called after a soft delete, so the deleted row is already excluded. */
export async function digestUnreferenced(orgId, sha256) {
  assertOrg(orgId);
  if (!sha256) return false;
  const row = await one(
    `select 1 as x from attachments where org_id = $1 and sha256 = $2 and deleted_at is null limit 1`,
    [orgId, sha256]);
  return !row;
}

/* ---- sync ----
   One round trip that answers "what has changed since I last looked". The
   browser keeps the high-water mark and sends it back, so a monitor who has
   been offline for a week downloads a week, not the whole history. */

export async function changesSince(orgId, since, limit = 500) {
  assertOrg(orgId);
  const params = [orgId];
  let clause = "";
  if (since) { params.push(since); clause = ` and updated_at > $2`; }
  const tail = `where org_id = $1${clause} order by updated_at asc limit ${Number(limit)}`;
  const stamp = `to_char(updated_at, 'YYYY-MM-DD"T"HH24:MI:SS.USTZH:TZM')`;
  const [sites, records, reports] = await Promise.all([
    query(`select *, ${stamp} as cursor_at from sites ${tail}`, params),
    query(`select *, ${stamp} as cursor_at from records ${tail}`, params),
    query(`select id, site_id, standard, period, revision, status, submitted_at, created_at, updated_at,
             ${stamp} as cursor_at from reports ${tail}`, params)
  ]);
  /* One cursor covers three lists, so it may only move as far as every list
     has been read. A list that filled its page stops the cursor at its own last
     row; taking the newest of all three would skip whatever that list had not
     sent yet, and those rows would never reach the device. */
  const lists = [sites, records, reports];
  const lastOf = (rows) => cursorOf(rows[rows.length - 1]);
  const byTime = (a, b) => (a.ms - b.ms) || (a.text < b.text ? -1 : a.text > b.text ? 1 : 0);
  const full = lists.filter(l => l.length >= limit).map(lastOf).sort(byTime);
  const all = lists.filter(l => l.length).map(lastOf).sort(byTime);
  const at = full.length ? full[0] : all[all.length - 1];
  return { sites, records, reports, cursor: at ? at.text : since || null };
}

/* Postgres keeps microseconds and a JS Date does not. A cursor rounded down to
   the millisecond is older than the row it came from, so that row would come
   down again on every poll. Hence the text form. */
function cursorOf(row) {
  return { text: row.cursor_at, ms: Date.parse(row.cursor_at) };
}

/* ---- report shares ----
   `report_shares` is not in TENANT_TABLES because it is not rendered as
   tenant data — it is a grant. It still carries org_id and every statement
   here filters on it, for the same reason everything else does. */

export async function createShare(orgId, userId, { reportId, tokenHash, label, recipient, expiresAt }) {
  assertOrg(orgId);
  return one(
    `insert into report_shares (token_hash, org_id, report_id, label, recipient, expires_at, created_by)
     values ($1,$2,$3,$4,$5,$6,$7) returning token_hash, expires_at`,
    [tokenHash, orgId, reportId, label || null, recipient || null, expiresAt, userId || null]
  );
}

export async function listShares(orgId, reportId) {
  assertOrg(orgId);
  return query(
    `select token_hash, label, recipient, expires_at, revoked_at, opened_at, open_count, created_at
     from report_shares where org_id = $1 and report_id = $2 order by created_at desc`,
    [orgId, reportId]
  );
}

export async function revokeShare(orgId, ref) {
  assertOrg(orgId);
  return one(
    `update report_shares set revoked_at = now()
     where org_id = $1 and left(token_hash, 16) = $2 and revoked_at is null
     returning report_id`, [orgId, ref]
  );
}

/* The public side. There is no org on the request — the token is the only
   thing that identifies anything, so this is the one lookup in the module
   that does not take an orgId, and it returns the org it belongs to. */
export async function shareByTokenHash(tokenHash) {
  const row = await one(
    `select token_hash, org_id, report_id, label, recipient, expires_at, revoked_at
     from report_shares where token_hash = $1`, [tokenHash]);
  if (!row || row.revoked_at || new Date(row.expires_at) < new Date()) return null;
  return row;
}

export async function noteShareOpened(tokenHash) {
  await query(
    `update report_shares set open_count = open_count + 1, opened_at = coalesce(opened_at, now())
     where token_hash = $1`, [tokenHash]);
}

/* A shared report, with the site and organisation it belongs to. Reached only
   through a share token, so it is keyed by report id alone — the token has
   already established which report may be read. */
export async function reportForShare(reportId) {
  return one(
    `select r.id, r.org_id, r.site_id, r.standard, r.period, r.revision, r.status,
            r.submitted_at, r.content, s.name as site_name, s.country, s.industry,
            o.name as org_name
     from reports r join sites s on s.id = r.site_id join orgs o on o.id = r.org_id
     where r.id = $1`, [reportId]);
}

export async function photosForReport(reportId) {
  return query(
    `select id, caption, content_type, taken_at, lat, lng from attachments
     where report_id = $1 and deleted_at is null order by created_at asc`, [reportId]);
}

export async function photoForReport(reportId, attachmentId) {
  return one(
    `select * from attachments where id = $1 and report_id = $2 and deleted_at is null`,
    [attachmentId, reportId]);
}

/* ---- community voice ---- */

/* Public lookups: the poster's code and the reporter's code are the
   authorisation, so these two take no orgId. */
export const siteByVoiceCode = (code) => one(
  `select s.id, s.org_id, s.name, s.country, o.name as org_name from sites s join orgs o on o.id = s.org_id
   where s.voice_code = $1 and s.deleted_at is null and o.deleted_at is null`, [code]);
export const concernByTracking = (hash) => one(
  `select c.*, s.name as site_name from concerns c join sites s on s.id = c.site_id where c.tracking_hash = $1`, [hash]);

/* Switching on twice keeps the first code: the posters are already on a wall. */
export async function setVoiceCode(orgId, siteId, code) {
  assertOrg(orgId);
  return one(`update sites set voice_code = coalesce(voice_code, $3)
              where org_id = $1 and id = $2 and deleted_at is null returning id, voice_code`, [orgId, siteId, code]);
}
export async function clearVoiceCode(orgId, siteId) {
  assertOrg(orgId);
  return one(`update sites set voice_code = null where org_id = $1 and id = $2 returning id`, [orgId, siteId]);
}
export async function createConcern(orgId, c) {
  assertOrg(orgId);
  return one(`insert into concerns (id, org_id, site_id, tracking_hash, category, body, language, contact)
              values ($1,$2,$3,$4,$5,$6,$7,$8) returning id`,
    [newId("con"), orgId, c.siteId, c.trackingHash, c.category, c.body, c.language, c.contact]);
}
/* A resolved concern can be answered again but not put back to "acknowledged",
   and the first acknowledgement date is never moved. */
export async function answerConcern(orgId, id, status, reply) {
  assertOrg(orgId);
  return one(
    `update concerns set status = case when status = 'resolved' then 'resolved' else $3 end,
       reply = coalesce($4, reply), acknowledged_at = coalesce(acknowledged_at, now()),
       resolved_at = case when $3 = 'resolved' then coalesce(resolved_at, now()) else resolved_at end,
       updated_at = now()
     where org_id = $1 and id = $2 returning id, status`, [orgId, id, status, reply]);
}
export async function adminEmails(orgId) {
  assertOrg(orgId);
  return query(`select u.email from memberships m join users u on u.id = m.user_id
                where m.org_id = $1 and m.role in ('owner', 'admin')`, [orgId]);
}

/* ---- payments ---- */

export async function createPayment(orgId, userId, { provider, reference, sku, amountMinor, currency }) {
  assertOrg(orgId);
  return one(
    `insert into payments (id, org_id, user_id, provider, reference, sku, amount_minor, currency)
     values ($1,$2,$3,$4,$5,$6,$7,$8) returning *`,
    [newId("pay"), orgId, userId, provider, reference, sku, amountMinor, currency]);
}

/* A webhook carries no session, only our own reference, so like shareByTokenHash
   this one lookup takes no orgId and returns the org the row belongs to. */
export async function paymentByReference(reference) {
  return one(`select * from payments where reference = $1`, [String(reference || "")]);
}

/* For EEIS and for emails: a payment with who it is from. No orgId, because the
   callers are the operator's command line and code already holding the row. */
const DETAILS = `select p.*, o.name as org_name, u.email, u.name as user_name
  from payments p join orgs o on o.id = p.org_id left join users u on u.id = p.user_id`;
export const paymentDetails = (id) => one(`${DETAILS} where p.id = $1`, [id]);
export const pendingPayments = () => query(`${DETAILS} where p.status = 'pending' order by p.created_at`);

/* A failed attempt is not the end: the buyer can retry on the same checkout
   page, under the same reference. So 'failed' can still become 'succeeded';
   'succeeded' never becomes anything else. */
export async function failPayment(id, note) {
  await query(`update payments set status = 'failed', note = $2, updated_at = now()
               where id = $1 and status = 'pending'`, [id, String(note || "").slice(0, 300)]);
}

const rankOf = (sku) => PLANS.findIndex(p => p.sku === sku);

/* Settle once. The conditional update is the lock: a second delivery waits on
   the row, then matches nothing. What was bought is granted in the same
   transaction, so there is no state where money is taken and nothing given. */
export async function settlePayment(id, providerRef) {
  return tx(async (t) => {
    const p = await t.one(
      `update payments set status = 'succeeded', provider_ref = $2, note = null,
         settled_at = now(), updated_at = now()
       where id = $1 and status <> 'succeeded' returning *`, [id, String(providerRef)]);
    if (!p) return { settled: false };

    const credits = creditsFor(p.sku);
    if (credits) {
      await t.query(
        `insert into credit_ledger (id, org_id, user_id, delta, reason, payment_id) values ($1,$2,$3,$4,$5,$6)`,
        [newId("cl"), p.org_id, p.user_id, credits, `purchase ${p.reference}`, p.id]);
      await t.query(`update payments set credits_granted = $2 where id = $1`, [p.id, credits]);
      return { settled: true, payment: { ...p, credits_granted: credits } };
    }

    const plan = findPlan(p.sku);
    if (!plan) throw new Error(`payment ${p.reference} is for an unknown item: ${p.sku}`);
    // Locking the org row makes two purchases for one org take turns, so the
    // second month is added after the first instead of overwriting it.
    await t.query(`select id from orgs where id = $1 for update`, [p.org_id]);
    const cur = await t.one(`select * from subscriptions where org_id = $1`, [p.org_id]);
    const live = cur && new Date(cur.current_period_end) > new Date();
    if (live && rankOf(cur.plan) > rankOf(p.sku)) {
      // An old checkout page, paid after a bigger plan was bought. Never
      // downgrade someone for paying: keep the bigger plan and tell a human.
      const note = `paid for ${p.sku} while on ${cur.plan} — plan left alone, refund or credit by hand`;
      await t.query(`update payments set note = $2 where id = $1`, [p.id, note]);
      return { settled: true, payment: { ...p, note } };
    }
    const from = live && cur.plan === p.sku ? new Date(cur.current_period_end) : new Date();
    const end = addMonth(from);
    await t.query(
      cur ? `update subscriptions set plan = $2, site_limit = $3, user_limit = $4,
               current_period_end = $5, updated_at = now() where org_id = $1`
          : `insert into subscriptions (org_id, plan, site_limit, user_limit, current_period_end)
             values ($1,$2,$3,$4,$5)`,
      [p.org_id, plan.sku, plan.siteLimit, plan.userLimit, end]);
    return { settled: true, payment: p };
  });
}

/* 31 January plus a month is 28 February, not 3 March. */
export function addMonth(date) {
  const d = new Date(date), day = d.getUTCDate();
  d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + 1);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return d;
}

/* What the organisation may do right now. An expired plan is Starter: nothing
   is deleted or hidden, it only stops growing. */
export async function entitlement(orgId) {
  assertOrg(orgId);
  const row = await one(`select * from subscriptions where org_id = $1`, [orgId]);
  const live = !!row && new Date(row.current_period_end) > new Date();
  const free = findPlan("free");
  return {
    plan: live ? row.plan : "free",
    siteLimit: live ? row.site_limit : free.siteLimit,
    userLimit: live ? row.user_limit : free.userLimit,
    periodEnd: row ? row.current_period_end : null,
    lapsedPlan: row && !live ? row.plan : null
  };
}

export async function assertRoomFor(orgId, what) {
  if (!config.billingOn) return;
  const ent = await entitlement(orgId);
  const limit = what === "site" ? ent.siteLimit : ent.userLimit;
  if (limit === null) return;
  const row = what === "site"
    ? await one(`select count(*)::int as n from sites where org_id = $1 and deleted_at is null`, [orgId])
    : await one(`select count(*)::int as n from memberships where org_id = $1`, [orgId]);
  if (Number(row.n) >= limit) {
    throw Object.assign(new Error(
      `the ${findPlan(ent.plan).name} plan covers ${limit} ${what}${limit === 1 ? "" : "s"} — upgrade under Plans & Pricing to add more`),
      { statusCode: 402 });
  }
}

/* ---- credits ---- */

export async function creditBalance(orgId) {
  assertOrg(orgId);
  const row = await one(`select coalesce(sum(delta), 0)::int as balance from credit_ledger where org_id = $1`, [orgId]);
  return row ? Number(row.balance) : 0;
}

export async function addCredits(orgId, userId, delta, reason) {
  assertOrg(orgId);
  return one(CREDIT_SQL, [newId("cl"), orgId, userId || null, delta, reason]);
}

/* The same write, inside a caller's transaction. Signing up creates an org, a
   membership and an opening credit balance; if any of those fail the rest must
   not survive, so they share one transaction — and they still go through here
   rather than through SQL written in a route. */
export async function addCreditsIn(t, orgId, userId, delta, reason) {
  assertOrg(orgId);
  return t.one(CREDIT_SQL, [newId("cl"), orgId, userId || null, delta, reason]);
}

/* Free credits once per person, or a second organisation is free AI for ever. */
export async function freeCreditsIn(t, orgId, userId, credits) {
  const had = await t.one(`select 1 as yes from credit_ledger where user_id = $1
    and reason in ('signup', 'new organisation') limit 1`, [userId]);
  if (!had) await addCreditsIn(t, orgId, userId, credits, "new organisation");
}

/* A spend the browser already made, possibly offline. The key makes a resend
   harmless. The balance may go below zero here: the work was done, and hiding
   that would only make the ledger wrong. */
export async function recordSpend(orgId, userId, key, cost, reason) {
  assertOrg(orgId);
  await query(
    `insert into credit_ledger (id, org_id, user_id, delta, reason) values ($1,$2,$3,$4,$5)
     on conflict (id) do nothing`, [`cl_${orgId}_${key}`, orgId, userId, -cost, reason]);
  return creditBalance(orgId);
}

const CREDIT_SQL =
  `insert into credit_ledger (id, org_id, user_id, delta, reason) values ($1,$2,$3,$4,$5) returning *`;

/* ---- audit ---- */

export async function audit({ orgId, userId, action, entity, entityId, detail, ip }) {
  return one(
    `insert into audit_log (id, org_id, user_id, action, entity, entity_id, detail, ip)
     values ($1,$2,$3,$4,$5,$6,$7::jsonb,$8) returning *`,
    [newId("aud"), orgId || null, userId || null, action, entity || null, entityId || null,
     JSON.stringify(detail || {}), ip || null]
  );
}

/* Messages to the free project check in the last day: from one address, and in all. */
export async function screeningUse(ip) {
  const since = new Date(Date.now() - 24 * 3600_000);
  const count = async (where, args) => Number((await one(
    `select count(*)::int as n from audit_log where action = 'screening.start' and created_at > $1${where}`, [since, ...args])).n);
  return { mine: await count(" and ip = $2", [ip]), all: await count("", []) };
}

/* AI jobs started in the last day: by this team or person, and by everybody. */
export async function assistantUse(orgId, userId) {
  assertOrg(orgId);
  const since = new Date(Date.now() - 24 * 3600_000);
  const count = async (where, args) => Number((await one(
    `select count(*)::int as n from audit_log where action = 'assistant.start' and created_at > $1${where}`, [since, ...args])).n);
  return { mine: await count(" and (org_id = $2 or user_id = $3)", [orgId, userId]), all: await count("", []) };
}

/* ---- reminders ---- */

const PREFS = { digest: "off", tasks: true };
export async function reminderPrefs(orgId, userId) {
  assertOrg(orgId);
  const row = await one("select digest, tasks from reminder_prefs where org_id = $1 and user_id = $2", [orgId, userId]);
  return row || { ...PREFS };
}
export async function setReminderPrefs(orgId, userId, change) {
  assertOrg(orgId);
  const next = { ...await reminderPrefs(orgId, userId), ...change };
  return one(
    `insert into reminder_prefs (org_id, user_id, digest, tasks) values ($1,$2,$3,$4)
     on conflict (org_id, user_id) do update set digest = excluded.digest, tasks = excluded.tasks, updated_at = now()
     returning digest, tasks`, [orgId, userId, next.digest, next.tasks]);
}

/* A current member of a live organisation, with where to write to. Anything
   sent to a person asks this first: people leave. */
export async function memberOf(orgId, userId) {
  assertOrg(orgId);
  return one(
    `select u.id, u.name, u.email, o.name as org_name, o.country from memberships m
       join users u on u.id = m.user_id join orgs o on o.id = m.org_id
      where m.org_id = $1 and m.user_id = $2 and u.deleted_at is null and o.deleted_at is null`, [orgId, userId]);
}

export const memberRole = (orgId, userId) => one(
  `select m.org_id, m.role from memberships m join orgs o on o.id = m.org_id
    where m.org_id = $1 and m.user_id = $2 and o.deleted_at is null`, [orgId, userId]);

/* The registers of one organisation, in the shape the browser keeps them, so
   the shared rules in duties.cjs can read either. */
const LIST_OF = { action: "actions", equipment: "equipment", training: "training", subcontractor: "subcontractors", permit: "permits",
  healthcheck: "healthChecks", chemical: "chemicals", waste: "waste", reading: "readings", ncr: "ncrs" };
export async function registersFor(orgId) {
  assertOrg(orgId);
  const [sites, records, concerns] = await Promise.all([
    query("select id, name, permit_expiry from sites where org_id = $1 and deleted_at is null", [orgId]),
    query("select id, site_id, kind, payload from records where org_id = $1 and deleted_at is null order by created_at", [orgId]),
    query("select site_id, status, created_at from concerns where org_id = $1", [orgId])
  ]);
  const nameOf = Object.fromEntries(sites.map(s => [s.id, s.name]));
  const out = { clients: sites.map(s => ({ name: s.name, permitExpiry: isoDay(s.permit_expiry) })) };
  Object.values(LIST_OF).forEach(l => { out[l] = []; });
  records.forEach(r => {
    if (!LIST_OF[r.kind] || (r.site_id && !nameOf[r.site_id])) return;   // its site has been withdrawn
    out[LIST_OF[r.kind]].push({ ...r.payload, client: nameOf[r.site_id] || (r.payload && r.payload.client) || "" });
  });
  out.concerns = concerns.filter(c => nameOf[c.site_id]).map(c => ({ site: nameOf[c.site_id], status: c.status, createdAt: new Date(c.created_at).toISOString() }));
  return out;
}
// The driver gives text; the test database gives a Date.
export const isoDay = (v) => v instanceof Date ? v.toISOString().slice(0, 10) : v || null;

/* ---- the queue ----
   One row per message owed. `key` says what it is, so asking twice for the same
   thing leaves one row, however many servers are running. */
export async function addJob({ key, kind, orgId, userId, recordId, runAt, status, note }) {
  assertOrg(orgId);
  const id = newId("job"), row = await one(
    `insert into jobs (id, key, kind, org_id, user_id, record_id, run_at, status, note) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)
     on conflict (key) do nothing returning id`,
    [id, key, kind, orgId, userId, recordId || null, runAt || new Date(), status || "waiting", note || null]);
  return !!row && row.id === id;
}
export async function taskMailToday(orgId, now) {
  assertOrg(orgId);
  return Number((await one(`select count(*)::int as n from jobs where org_id = $1 and kind <> 'digest' and created_at > $2`,
    [orgId, new Date(now.getTime() - 24 * 3600_000)])).n);
}
/* Not for one organisation: the worker's own view of the queue. */
export const digestSubscribers = () => query(
  `select p.org_id, p.user_id, p.digest, o.country from reminder_prefs p
     join memberships m on m.org_id = p.org_id and m.user_id = p.user_id
     join orgs o on o.id = p.org_id join users u on u.id = p.user_id
    where p.digest <> 'off' and o.deleted_at is null and u.deleted_at is null`);
export const readyJobs = (now, limit = 50) => query(
  `select id from jobs where status = 'waiting' and run_at <= $1 and (locked_until is null or locked_until < $1)
    order by run_at limit ${Number(limit)}`, [now]);
/* Two servers may see the same row; only one of them can change it. */
export const claimJob = (id, now, until) => one(
  `update jobs set locked_until = $3, attempts = attempts + 1
    where id = $1 and status = 'waiting' and (locked_until is null or locked_until < $2) returning *`, [id, now, until]);
export const finishJob = (id, status, note) => query(
  `update jobs set status = $2, note = $3, locked_until = null, done_at = now() where id = $1`, [id, status, note || null]);
export const retryJob = (id, runAt) => query(`update jobs set run_at = $2, locked_until = null where id = $1`, [id, runAt]);
export const forgetOldJobs = (now) => query(
  `delete from jobs where status <> 'waiting' and created_at < $1`, [new Date(now.getTime() - 365 * 24 * 3600_000)]);

/* ---- what Claude prepared ---- */

export async function addProposal(orgId, userId, { siteId, list, fields, said, why }) {
  assertOrg(orgId);
  return one(
    `insert into proposals (id, org_id, site_id, user_id, list, fields, said, why) values ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8) returning id`,
    [newId("prop"), orgId, siteId || null, userId, list, JSON.stringify(fields), JSON.stringify(said || {}), why || null]);
}
export async function listProposals(orgId, { status, userId, limit = 200 } = {}) {
  assertOrg(orgId);
  const args = [orgId], also = (sql, v) => { args.push(v); return ` and ${sql} = $${args.length}`; };
  return query(
    `select p.id, p.list, p.fields, p.said, p.why, p.status, p.site_id, p.created_at, p.decided_at, s.name as site, u.name as user_name
       from proposals p join users u on u.id = p.user_id left join sites s on s.id = p.site_id
      where p.org_id = $1${status ? also("p.status", status) : ""}${userId ? also("p.user_id", userId) : ""}
      order by p.created_at desc limit ${Number(limit)}`, args);
}
/* Saving writes the record and closes the proposal in one step, so two people
   pressing Save together file one record. Returns null if it was already decided. */
export async function saveProposal(orgId, userId, id, kind, data) {
  assertOrg(orgId);
  if (data.siteId && !await getForOrg("sites", orgId, data.siteId)) throw Object.assign(new Error("site not found in this organisation"), { statusCode: 400 });
  return tx(async (t) => {
    const mine = await t.one(
      `update proposals set status = 'saved', decided_by = $3, decided_at = now()
        where org_id = $1 and id = $2 and status = 'waiting' returning id`, [orgId, id, userId]);
    if (!mine) return null;
    const rec = await t.one(INSERT_RECORD, recordValues(orgId, userId, { ...data, kind }));
    await t.query("update proposals set record_id = $2 where id = $1", [id, rec.id]);
    return rec;
  });
}
export async function refuseProposal(orgId, userId, id) {
  assertOrg(orgId);
  return one(`update proposals set status = 'refused', decided_by = $3, decided_at = now()
               where org_id = $1 and id = $2 and status = 'waiting' returning id`, [orgId, id, userId]);
}

/* What the register lists are called in the browser, and on the server. */
export const KIND_OF = { incidents: "incident", actions: "action", risks: "risk", training: "training", equipment: "equipment", subcontractors: "subcontractor",
  workforce: "workforce", permits: "permit", jsas: "jsa", talks: "talk", readings: "reading", healthChecks: "healthcheck", chemicals: "chemical",
  waste: "waste", ncrs: "ncr", measurements: "measurement", audits: "audit" };
