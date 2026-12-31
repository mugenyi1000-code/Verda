/* Two-way sync: the half that was missing.
 *
 * Until now the browser pushed and never pulled, which meant a consultant who
 * opened Verda on the office desktop saw an empty register while the phone in
 * their pocket held the month's work. One endpoint fixes that: give it the
 * cursor you last received, get back everything that has changed since.
 *
 * Deleted rows are INCLUDED, carrying deletedAt. A client that only ever hears
 * about live rows can never learn that something was withdrawn, so a row
 * deleted in the office would reappear from the phone's copy on its next push.
 */
import { requireOrg } from "../lib/auth.js";
import * as repo from "../lib/repo.js";

export default async function syncRoutes(app) {
  app.get("/api/orgs/:orgId/sync", { preHandler: requireOrg }, async (req, reply) => {
    const since = req.query?.since ? String(req.query.since) : null;
    if (since && Number.isNaN(Date.parse(since))) {
      return reply.code(400).send({ error: "since must be an ISO-8601 timestamp" });
    }
    const limit = Math.min(Math.max(Number(req.query?.limit) || 500, 1), 1000);
    const { sites, records, reports, cursor } = await repo.changesSince(req.orgId, since, limit);

    /* `more` tells the client to come straight back with the new cursor rather
       than wait for the next poll. A week offline is several pages. */
    const more = sites.length === limit || records.length === limit || reports.length === limit;

    return {
      cursor,
      more,
      serverTime: new Date().toISOString(),
      sites: sites.map(s => ({
        id: s.id, name: s.name, industry: s.industry, country: s.country,
        location: s.location, plan: s.plan, nextVisit: repo.isoDay(s.next_visit),
        permitExpiry: repo.isoDay(s.permit_expiry), status: s.status,
        updatedAt: s.updated_at, deletedAt: s.deleted_at
      })),
      records: records.map(r => ({
        id: r.id, siteId: r.site_id, kind: r.kind, occurredOn: repo.isoDay(r.occurred_on),
        status: r.status, severity: r.severity, title: r.title, payload: r.payload,
        createdAt: r.created_at, updatedAt: r.updated_at, deletedAt: r.deleted_at
      })),
      reports: reports.map(r => ({
        id: r.id, siteId: r.site_id, standard: r.standard, period: r.period,
        revision: r.revision, status: r.status, submittedAt: r.submitted_at,
        updatedAt: r.updated_at
      }))
    };
  });
}
