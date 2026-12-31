/* Share a submitted report with a regulator or a lender.
 *
 * The people who most need to read a compliance report are the ones least
 * likely to create an account to do it: a district environment officer, a
 * lender's independent consultant, a buyer's audit team. Asking them to sign
 * up is how a report ends up as an email attachment instead, which is how a
 * report ends up unversioned, unlogged and three revisions out of date.
 *
 * So: a capability URL. One link, one report, an expiry, revocable, and every
 * open recorded. The token is long and random and is stored hashed, exactly as
 * a session token is — a leaked database must not hand over live share links.
 *
 * What a share does NOT do: grant anything beyond that one report. No org, no
 * other period, no photograph that is not part of it.
 */
import { createHash, randomBytes } from "node:crypto";
import { requireOrg, requireRole } from "../lib/auth.js";
import * as repo from "../lib/repo.js";
import { config } from "../config.js";
import { getStorage } from "../lib/storage.js";
import { sendMail, shareMessage } from "../lib/mailer.js";

const tokenHash = (t) => createHash("sha256").update(t).digest("hex");

export default async function shareRoutes(app) {
  /* ---- issue ---- */
  app.post("/api/orgs/:orgId/reports/:id/shares", { preHandler: requireRole("member") }, async (req, reply) => {
    const report = await repo.getForOrg("reports", req.orgId, req.params.id);
    if (!report) return reply.code(404).send({ error: "not found" });
    /* A draft is not evidence. Sharing one invites a regulator to read figures
       that are still being typed, and there is no version of that which ends
       well. */
    if (report.status === "draft") {
      return reply.code(409).send({ error: "submit the report before sharing it — a draft is still being edited" });
    }

    const b = req.body || {};
    const days = Math.min(Math.max(Number(b.days) || config.shareTtlDays, 1), 365);
    const token = randomBytes(32).toString("base64url");
    const expiresAt = new Date(Date.now() + days * 86400_000);

    await repo.createShare(req.orgId, req.user.id, {
      reportId: report.id,
      tokenHash: tokenHash(token),
      label: b.label ? String(b.label).slice(0, 200) : null,
      recipient: b.recipient ? String(b.recipient).slice(0, 320) : null,
      expiresAt
    });

    const url = `${config.appUrl}/#/shared?t=${encodeURIComponent(token)}`;

    /* Emailing it is optional. Plenty of officers are reached on WhatsApp, and
       a link the user copies themselves is one fewer thing to go wrong. */
    let emailed = false;
    if (b.recipient && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(b.recipient))) {
      const site = await repo.getForOrg("sites", req.orgId, report.site_id);
      const res = await sendMail(shareMessage({
        to: String(b.recipient), label: b.label, siteName: site?.name || "a site",
        period: report.period, url, expiresOn: expiresAt.toISOString().slice(0, 10)
      }), req.log);
      emailed = res.ok && res.driver !== "log";
    }

    await repo.audit({
      orgId: req.orgId, userId: req.user.id, action: "report.share_issued",
      entity: "report", entityId: report.id,
      detail: { recipient: b.recipient || null, days, emailed }, ip: req.ip });

    /* The token is returned exactly once. It is not stored in a readable form,
       so a user who loses the link issues a new one rather than recovering it
       — which is also what stops a stolen database becoming a set of live
       links. */
    return reply.code(201).send({ url, expiresAt, emailed, days });
  });

  /* ---- list and revoke ---- */
  app.get("/api/orgs/:orgId/reports/:id/shares", { preHandler: requireOrg }, async (req, reply) => {
    const report = await repo.getForOrg("reports", req.orgId, req.params.id);
    if (!report) return reply.code(404).send({ error: "not found" });
    const rows = await repo.listShares(req.orgId, report.id);
    return {
      shares: rows.map(r => ({
        // A short prefix of the hash identifies the row for revocation without
        // being usable as a token.
        ref: r.token_hash.slice(0, 16),
        label: r.label, recipient: r.recipient,
        expiresAt: r.expires_at, revokedAt: r.revoked_at,
        openedAt: r.opened_at, openCount: r.open_count, createdAt: r.created_at,
        live: !r.revoked_at && new Date(r.expires_at) > new Date()
      }))
    };
  });

  app.delete("/api/orgs/:orgId/shares/:ref", { preHandler: requireRole("member") }, async (req, reply) => {
    const ref = String(req.params.ref || "");
    if (!/^[0-9a-f]{16}$/.test(ref)) return reply.code(400).send({ error: "not a share reference" });
    const row = await repo.revokeShare(req.orgId, ref);
    if (!row) return reply.code(404).send({ error: "not found" });
    await repo.audit({ orgId: req.orgId, userId: req.user.id, action: "report.share_revoked",
      entity: "report", entityId: row.report_id, ip: req.ip });
    return { ok: true };
  });

  /* ---- the public side ----
     No session. The token IS the authorisation, so it is the only thing
     checked, and what it unlocks is one report. */
  app.get("/api/shared/:token", async (req, reply) => {
    const share = await resolveShare(req.params.token);
    if (!share) return reply.code(404).send({ error: "this link has expired, been withdrawn, or never existed" });

    const report = await repo.reportForShare(share.report_id);
    if (!report) return reply.code(404).send({ error: "not found" });

    await repo.noteShareOpened(share.token_hash);
    /* Logged against the organisation, so the consultant can see that the
       officer opened it — which is often the question they are actually
       asked. */
    await repo.audit({ orgId: share.org_id, action: "report.share_opened",
      entity: "report", entityId: report.id,
      detail: { label: share.label, recipient: share.recipient }, ip: req.ip });

    const photos = await repo.photosForReport(report.id);

    return {
      org: report.org_name,
      site: { name: report.site_name, country: report.country, industry: report.industry },
      report: {
        standard: report.standard, period: report.period, revision: report.revision,
        status: report.status, submittedAt: report.submitted_at, content: report.content
      },
      photos: photos.map(p => ({
        id: p.id, caption: p.caption, takenAt: p.taken_at, lat: p.lat, lng: p.lng,
        url: `/api/shared/${encodeURIComponent(req.params.token)}/photos/${p.id}`
      })),
      sharedWith: share.label || share.recipient || null,
      expiresAt: share.expires_at
    };
  });

  /* A photograph belonging to the shared report, and nothing else: the id is
     checked against that report, not merely against the organisation. */
  app.get("/api/shared/:token/photos/:id", async (req, reply) => {
    const share = await resolveShare(req.params.token);
    if (!share) return reply.code(404).send({ error: "not found" });
    const row = await repo.photoForReport(share.report_id, req.params.id);
    if (!row) return reply.code(404).send({ error: "not found" });
    let bytes;
    try { bytes = await getStorage().get(row.storage_key); }
    catch { return reply.code(410).send({ error: "the stored file is no longer available" }); }
    reply.header("Content-Type", row.content_type)
      .header("Content-Length", String(bytes.length))
      .header("Cache-Control", "private, max-age=3600");
    return reply.send(bytes);
  });
}

async function resolveShare(token) {
  if (typeof token !== "string" || token.length < 20) return null;
  return repo.shareByTokenHash(tokenHash(token));
}
