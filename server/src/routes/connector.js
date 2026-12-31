/* The Claude connector: sign-in, the one address Claude talks to, and what the
   team sees of it. Who may do what is in lib/connections.js; what it can do is
   in lib/connector.js. */
import { Readable } from "node:stream";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { config } from "../config.js";
import { requireUser, requireOrg, requireRole } from "../lib/auth.js";
import * as repo from "../lib/repo.js";
import * as link from "../lib/connections.js";
import { buildServer } from "../lib/connector.js";
import { makeLimiter } from "../lib/limits.js";
import { remindAbout } from "./data.js";

export const NO_COOKIE = new Set(["/mcp", "/oauth/token", "/oauth/register"]);
const CALLS_PER_HOUR = 1500;
const ASKED = ["client_id", "redirect_uri", "response_type", "code_challenge", "code_challenge_method", "state", "scope", "resource"];
const asked = (from) => Object.fromEntries(ASKED.filter(k => typeof from?.[k] === "string" && from[k].length < 4000).map(k => [k, from[k]]));

export default async function connectorRoutes(app) {
  const allow = makeLimiter();

  /* ---- how Claude finds the sign-in ---- */
  const resource = async () => ({ resource: link.resourceUrl(), resource_name: "Verda EHS", authorization_servers: [config.appUrl], scopes_supported: link.SCOPES, bearer_methods_supported: ["header"] });
  app.get("/.well-known/oauth-protected-resource", resource);
  app.get("/.well-known/oauth-protected-resource/mcp", resource);
  app.get("/.well-known/oauth-authorization-server", async () => ({
    issuer: config.appUrl, authorization_endpoint: `${config.appUrl}/oauth/authorize`, token_endpoint: `${config.appUrl}/oauth/token`, registration_endpoint: `${config.appUrl}/oauth/register`,
    response_types_supported: ["code"], grant_types_supported: ["authorization_code", "refresh_token"], code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"], scopes_supported: link.SCOPES, authorization_response_iss_parameter_supported: true
  }));

  app.post("/oauth/register", async (req, reply) => {
    const uris = req.body?.redirect_uris;
    if (!Array.isArray(uris) || !uris.length || uris.length > 5 || !uris.every(link.redirectAllowed)) {
      return reply.code(400).send({ error: "invalid_redirect_uri", error_description: "Verda only connects to Claude" });
    }
    return reply.code(201).send({ client_id: link.makeClientId(uris), client_id_issued_at: Math.floor(Date.now() / 1000), redirect_uris: uris, token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], ...(typeof req.body.client_name === "string" ? { client_name: req.body.client_name.slice(0, 100) } : {}) });
  });

  /* The person arrives from Claude. The app asks them; see #/connect. */
  app.get("/oauth/authorize", async (req, reply) => {
    const q = asked(req.query), r = link.checkRequest(q);
    if (r.fatal) return reply.code(400).type("text/plain; charset=utf-8").send(r.fatal);
    if (r.error) return reply.redirect(link.backTo(q, { error: r.error, error_description: r.message }));
    return reply.redirect(`${config.appUrl}/#/connect?${new URLSearchParams(q)}`);
  });

  app.post("/api/connector/answer", { preHandler: requireUser }, async (req, reply) => {
    const q = asked(req.body?.request), r = link.checkRequest(q);
    if (r.fatal || r.error) return reply.code(400).send({ error: r.fatal || r.message });
    if (req.body.allow !== true) return { to: link.backTo(q, { error: "access_denied" }) };
    const org = typeof req.body.orgId === "string" ? await repo.memberRole(req.body.orgId, req.user.id) : null;
    if (!org) return reply.code(404).send({ error: "choose a company you belong to" });
    const scope = r.scopes.filter(s => s === "verda.read" || (req.body.prepare === true && org.role !== "viewer"));
    if (!scope.includes("verda.read")) scope.unshift("verda.read");
    const code = await link.makeCode({ orgId: org.org_id, userId: req.user.id, scope: scope.join(" "), q });
    return { to: link.backTo(q, { code }) };
  });

  /* ---- tokens. The standard sends these as a form, not as JSON. ---- */
  await app.register(async (form) => {
    form.addContentTypeParser("application/x-www-form-urlencoded", { parseAs: "string", bodyLimit: 20_000 }, (req, body, done) => done(null, Object.fromEntries(new URLSearchParams(body))));
    form.post("/oauth/token", async (req, reply) => {
      const b = req.body || {};
      reply.header("Pragma", "no-cache");
      if (b.resource && String(b.resource).replace(/\/$/, "") !== link.resourceUrl()) return reply.code(400).send({ error: "invalid_target" });
      const out = b.grant_type === "authorization_code" ? await link.exchangeCode(b) : b.grant_type === "refresh_token" ? await link.refreshTokens(b) : undefined;
      if (out === undefined) return reply.code(400).send({ error: "unsupported_grant_type" });
      if (!out) return reply.code(400).send({ error: "invalid_grant" });
      if (out.connection) await repo.audit({ orgId: out.connection.orgId, userId: out.connection.userId, action: "connector.connect", entity: "connection", entityId: out.connection.id, detail: { app: out.connection.app, scope: out.connection.scope }, ip: req.ip });
      return out.tokens;
    });
  });

  /* ---- the address Claude talks to ---- */
  const mcp = createMcpHandler((ctx) => buildServer(ctx.authInfo.extra.connection, ctx.authInfo.extra), { onerror: (err) => app.log.warn({ err: err.message }, "connector") });
  app.addHook("onClose", () => mcp.close());

  app.route({ method: ["GET", "POST", "DELETE"], url: "/mcp", handler: async (req, reply) => {
    const token = /^Bearer (\S+)$/i.exec(req.headers.authorization || "")?.[1], c = await link.connectionFor(token);
    if (!c) {
      return reply.code(401).header("WWW-Authenticate", `Bearer resource_metadata="${config.appUrl}/.well-known/oauth-protected-resource/mcp", scope="${link.SCOPES.join(" ")}"${token ? ', error="invalid_token"' : ""}`)
        .send({ error: "invalid_token", error_description: "Connect Verda to Claude again" });
    }
    if (!allow(c.id, CALLS_PER_HOUR)) return reply.code(429).header("Retry-After", "600").send({ error: "too many requests in an hour. Try again later" });
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) if (!["authorization", "cookie", "content-length", "connection", "host"].includes(k)) headers.set(k, String(v));
    const res = await mcp.fetch(new Request(link.resourceUrl(), { method: req.method, headers, ...(req.method === "POST" ? { body: JSON.stringify(req.body ?? null) } : {}) }),
      { ...(req.method === "POST" ? { parsedBody: req.body } : {}), authInfo: { token: "", clientId: c.id, scopes: [], extra: { connection: c, log: req.log, ip: req.ip } } });
    reply.code(res.status);
    res.headers.forEach((v, k) => { if (k !== "content-length") reply.header(k, v); });
    return reply.send(res.body ? Readable.fromWeb(res.body) : "");
  } });

  /* ---- what the team sees ---- */
  const isAdmin = (req) => ["admin", "owner"].includes(req.role);
  app.get("/api/orgs/:orgId/connector", { preHandler: requireOrg }, async (req) => ({
    address: link.resourceUrl(), role: req.role,
    connections: (await link.listConnections(req.orgId, isAdmin(req) ? null : req.user.id)).map(c => ({ id: c.id, app: c.app, who: c.user_name, mine: c.user_id === req.user.id,
      prepares: c.scope.includes("verda.propose"), since: c.created_at, lastUsed: c.last_used_at })),
    waiting: (await repo.listProposals(req.orgId, { status: "waiting", limit: 300 })).map(p => ({ id: p.id, list: p.list, fields: p.fields, said: p.said, why: p.why, siteId: p.site_id, site: p.site, who: p.user_name, at: p.created_at }))
  }));
  app.delete("/api/orgs/:orgId/connector/:id", { preHandler: requireOrg }, async (req, reply) => {
    if (!await link.endConnection(req.orgId, req.params.id, isAdmin(req) ? null : req.user.id)) return reply.code(404).send({ error: "not found" });
    await repo.audit({ orgId: req.orgId, userId: req.user.id, action: "connector.disconnect", entity: "connection", entityId: req.params.id, ip: req.ip });
    return { ok: true };
  });

  const GONE = "somebody has already dealt with this entry";
  app.post("/api/orgs/:orgId/proposals/:id/save", { preHandler: requireRole("member") }, async (req, reply) => {
    const kind = repo.KIND_OF[req.body?.list], { payload } = req.body || {};
    if (!kind || !payload || typeof payload !== "object" || Array.isArray(payload)) return reply.code(400).send({ error: "the entry is not complete" });
    const rec = await repo.saveProposal(req.orgId, req.user.id, req.params.id, kind, req.body);
    if (!rec) return reply.code(409).send({ error: GONE });
    await repo.audit({ orgId: req.orgId, userId: req.user.id, action: "record.create", entity: "record", entityId: rec.id, detail: { kind, from: "claude", proposal: req.params.id }, ip: req.ip });
    await remindAbout(req, rec);
    return reply.code(201).send(rec);
  });
  app.post("/api/orgs/:orgId/proposals/:id/refuse", { preHandler: requireRole("member") }, async (req, reply) => {
    if (!await repo.refuseProposal(req.orgId, req.user.id, req.params.id)) return reply.code(409).send({ error: GONE });
    await repo.audit({ orgId: req.orgId, userId: req.user.id, action: "connector.refuse", entity: "proposal", entityId: req.params.id, ip: req.ip });
    return { ok: true };
  });
}
