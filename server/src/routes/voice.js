/* Community Voice. A neighbour scans the poster at the gate, says what is
   wrong, and gets a code to read the answer with. No account.

   The public routes log nothing about the request (`logLevel: "silent"`): the
   promise on the page is that a report can be anonymous, and an access log with
   an IP address and a timestamp would break it. */
import { createHash, randomBytes } from "node:crypto";
import { requireOrg, requireRole } from "../lib/auth.js";
import * as repo from "../lib/repo.js";
import { config } from "../config.js";
import { sendMail, concernMessage } from "../lib/mailer.js";

export const CATEGORIES = ["dust", "noise", "water", "blasting", "waste", "safety", "land", "work", "other"];

const ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
const code = (n) => [...randomBytes(n)].map(b => ALPHABET[b % 32]).join("");
const hash = (s) => createHash("sha256").update(s).digest("hex");
const clean = (s) => String(s || "").toUpperCase().replace(/[^0-9A-Z]/g, "");
const publicUrl = (c) => `${config.appUrl}/#/voice?s=${c}`;

/* Flood control, held in memory only and keyed by a hash salted per process,
   so it cannot be turned back into who reported what. Generous, because a whole
   village can share one mobile-network address. */
const SALT = randomBytes(16);
const HOUR = 3600_000, PER_SOURCE = 20, PER_SITE = 200;
export function makeLimiter(now = Date.now) {
  let hits = new Map(), started = now();
  return (key, max) => {
    if (now() - started > HOUR) { hits = new Map(); started = now(); }
    const n = (hits.get(key) || 0) + 1;
    hits.set(key, n);
    return n <= max;
  };
}

export default async function voiceRoutes(app) {
  const allow = makeLimiter();
  const quiet = { logLevel: "silent" };
  const source = (req) => createHash("sha256").update(SALT).update(String(req.ip)).digest("hex");

  /* ---- public ---- */
  app.get("/api/voice/:code", quiet, async (req, reply) => {
    const site = await repo.siteByVoiceCode(clean(req.params.code));
    if (!site) return reply.code(404).send({ error: "this poster is no longer in use" });
    return { site: site.name, org: site.org_name, country: site.country };
  });

  app.post("/api/voice/:code", quiet, async (req, reply) => {
    const site = await repo.siteByVoiceCode(clean(req.params.code));
    if (!site) return reply.code(404).send({ error: "this poster is no longer in use" });
    const b = req.body || {};
    const body = String(b.body || "").trim();
    if (body.length < 5) return reply.code(400).send({ error: "say what happened" });
    if (body.length > 4000) return reply.code(400).send({ error: "that is too long — 4,000 characters at most" });
    if (!CATEGORIES.includes(b.category)) return reply.code(400).send({ error: "choose what it is about" });
    if (!allow("src:" + source(req), PER_SOURCE) || !allow("site:" + site.id, PER_SITE)) {
      return reply.code(429).send({ error: "too many reports from here in the last hour — please try again later" });
    }
    const tracking = code(12);
    await repo.createConcern(site.org_id, {
      siteId: site.id, trackingHash: hash(tracking), category: b.category, body,
      language: ["en", "sw", "fr"].includes(b.language) ? b.language : "en",
      contact: String(b.contact || "").trim().slice(0, 200) || null
    });
    /* The email says there is something to read, not what it says: a complaint
       should not be sitting in an inbox that gets forwarded. */
    for (const m of await repo.adminEmails(site.org_id)) {
      await sendMail(concernMessage({ to: m.email, siteName: site.name, url: `${config.appUrl}/#/concerns` }));
    }
    return reply.code(201).send({ tracking: tracking.match(/.{4}/g).join("-") });
  });

  // POST, so the code never sits in a URL that a proxy or browser history keeps.
  app.post("/api/voice-track", quiet, async (req, reply) => {
    if (!allow("trk:" + source(req), 60)) return reply.code(429).send({ error: "please try again later" });
    const c = await repo.concernByTracking(hash(clean(req.body?.tracking)));
    if (!c) return reply.code(404).send({ error: "no report has that code" });
    return { site: c.site_name, category: c.category, status: c.status, reply: c.reply,
      createdAt: c.created_at, updatedAt: c.updated_at };
  });

  /* ---- the organisation ---- */
  app.post("/api/orgs/:orgId/sites/:id/voice", { preHandler: requireRole("admin") }, async (req, reply) => {
    const site = await repo.setVoiceCode(req.orgId, req.params.id, code(8));
    if (!site) return reply.code(404).send({ error: "not found" });
    await repo.audit({ orgId: req.orgId, userId: req.user.id, action: "voice.enabled", entity: "site", entityId: site.id, ip: req.ip });
    return { code: site.voice_code, url: publicUrl(site.voice_code) };
  });
  app.delete("/api/orgs/:orgId/sites/:id/voice", { preHandler: requireRole("admin") }, async (req, reply) => {
    const site = await repo.clearVoiceCode(req.orgId, req.params.id);
    if (!site) return reply.code(404).send({ error: "not found" });
    await repo.audit({ orgId: req.orgId, userId: req.user.id, action: "voice.disabled", entity: "site", entityId: site.id, ip: req.ip });
    return { ok: true };
  });

  app.get("/api/orgs/:orgId/concerns", { preHandler: requireOrg }, async (req) => {
    const [sites, rows] = await Promise.all([
      repo.listForOrg("sites", req.orgId, { order: "name" }),
      repo.listForOrg("concerns", req.orgId, { limit: 500 })]);
    // A viewer sees the register, not who to go and find.
    const showContact = req.role !== "viewer";
    return {
      sites: sites.filter(s => s.voice_code).map(s => ({ id: s.id, name: s.name, code: s.voice_code, url: publicUrl(s.voice_code) })),
      concerns: rows.map(c => ({
        id: c.id, siteId: c.site_id, site: sites.find(s => s.id === c.site_id)?.name || "(removed site)",
        category: c.category, body: c.body, language: c.language,
        contact: showContact ? c.contact : c.contact ? "(hidden for viewers)" : null,
        status: c.status, reply: c.reply, createdAt: c.created_at, acknowledgedAt: c.acknowledged_at, resolvedAt: c.resolved_at
      }))
    };
  });

  app.patch("/api/orgs/:orgId/concerns/:id", { preHandler: requireRole("member") }, async (req, reply) => {
    const { status } = req.body || {};
    const answer = String(req.body?.reply || "").trim();
    if (!["acknowledged", "resolved"].includes(status)) return reply.code(400).send({ error: "status must be acknowledged or resolved" });
    if (answer.length > 2000) return reply.code(400).send({ error: "that reply is too long" });
    // The person who reported it cannot be asked to accept silence as an answer.
    if (status === "resolved" && answer.length < 5) return reply.code(400).send({ error: "write what was done — the person who reported it will read this" });
    const row = await repo.answerConcern(req.orgId, req.params.id, status, answer || null);
    if (!row) return reply.code(404).send({ error: "not found" });
    await repo.audit({ orgId: req.orgId, userId: req.user.id, action: `concern.${status}`, entity: "concern", entityId: row.id,
      detail: { reply: answer || undefined }, ip: req.ip });
    return { ok: true, status: row.status };
  });
}
