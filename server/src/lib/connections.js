/* Who may look into which organisation through Claude.
 *
 * Verda is its own sign-in server for the connector (OAuth 2.1 with PKCE), so
 * nobody else learns a password. Two decisions keep it small and safe:
 *
 *   - Access can only ever be sent to Claude's own address or to a program on
 *     the person's own computer (Claude Code). A stranger who registers a
 *     look-alike app has nowhere to receive anything.
 *   - A client id is its own proof: the return addresses, signed. Nothing is
 *     stored for an app that never gets a yes.
 *
 * Membership and role are read on every request, so leaving a team, or being
 * made a viewer, counts at once.
 */
import { createHash, createHmac, randomBytes } from "node:crypto";
import { query, one, tx } from "../db.js";
import { config } from "../config.js";
import { newId } from "./ids.js";
import { sameToken } from "./session.js";

export const SCOPES = ["verda.read", "verda.propose"];
const ACCESS_SECONDS = 3600, REFRESH_DAYS = 90, CODE_MINUTES = 5, GRACE_MS = 60_000;

export const resourceUrl = () => `${config.appUrl}/mcp`;
const hash = (t) => createHash("sha256").update(String(t)).digest("hex");
const secret = () => randomBytes(32).toString("base64url");

/* ---- the app asking ---- */

const HOSTED = ["https://claude.ai/api/mcp/auth_callback", "https://claude.com/api/mcp/auth_callback"];
function loopback(uri) {
  try {
    const u = new URL(uri);
    if (u.protocol !== "http:" || !["localhost", "127.0.0.1"].includes(u.hostname) || u.username || u.password || u.hash) return null;
    u.port = "";                                   // it picks a free port each time
    return u.href;
  } catch { return null; }
}
export const redirectAllowed = (uri) => typeof uri === "string" && uri.length < 500 && (HOSTED.includes(uri) || !!loopback(uri));
export const appName = (uri) => HOSTED.includes(uri) ? "Claude" : "Claude Code on a computer";

const sign = (body) => createHmac("sha256", config.sessionSecret || "test").update(`connector-client:${body}`).digest("base64url").slice(0, 32);
export function makeClientId(uris) {
  const body = Buffer.from(JSON.stringify(uris)).toString("base64url");
  return `${body}.${sign(body)}`;
}
function clientAllows(clientId, uri) {
  const [body, mac] = String(clientId || "").split(".");
  if (!body || !sameToken(mac, sign(body))) return false;
  const uris = JSON.parse(Buffer.from(body, "base64url").toString());
  return uris.includes(uri) || (!!loopback(uri) && uris.some(u => loopback(u) === loopback(uri)));
}

/* `fatal` means the return address itself cannot be trusted, so the person is
   told here instead of being sent anywhere. */
export function checkRequest(q) {
  const bad = (error, message) => ({ error, message });
  if (!redirectAllowed(q.redirect_uri) || !clientAllows(q.client_id, q.redirect_uri)) return { fatal: "This link does not come from Claude, or it is out of date. Start again from Claude's connector page." };
  if (q.response_type !== "code") return bad("unsupported_response_type", "only code is supported");
  if (q.code_challenge_method !== "S256" || !/^[\w-]{43}$/.test(q.code_challenge || "")) return bad("invalid_request", "PKCE with S256 is required");
  if (q.resource && String(q.resource).replace(/\/$/, "") !== resourceUrl()) return bad("invalid_target", `this server only covers ${resourceUrl()}`);
  const asked = String(q.scope || "").split(" ").filter(s => SCOPES.includes(s));
  return { scopes: asked.length ? asked : [...SCOPES] };
}
export function backTo(q, params) {
  const u = new URL(q.redirect_uri);
  Object.entries({ ...params, ...(q.state ? { state: q.state } : {}), iss: config.appUrl }).forEach(([k, v]) => u.searchParams.set(k, v));
  return u.href;
}

export async function makeCode({ orgId, userId, scope, q }) {
  const code = secret();
  await query(`insert into connection_codes (code_hash, org_id, user_id, client_id, redirect_uri, challenge, scope, app, expires_at)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [hash(code), orgId, userId, q.client_id, q.redirect_uri, q.code_challenge, scope, appName(q.redirect_uri), new Date(Date.now() + CODE_MINUTES * 60_000)]);
  return code;
}

/* ---- tokens ---- */

async function issue(t, connection, clientId) {
  const access = secret(), refresh = secret(), now = Date.now();
  const add = (token, kind, ms) => t.query(`insert into connection_tokens (token_hash, connection_id, client_id, kind, expires_at) values ($1,$2,$3,$4,$5)`,
    [hash(token), connection.id, clientId, kind, new Date(now + ms)]);
  await add(access, "access", ACCESS_SECONDS * 1000);
  await add(refresh, "refresh", REFRESH_DAYS * 86400_000);
  await t.query("delete from connection_tokens where connection_id = $1 and expires_at < $2", [connection.id, new Date(now)]);
  return { access_token: access, token_type: "Bearer", expires_in: ACCESS_SECONDS, refresh_token: refresh, scope: connection.scope };
}
const end = (id) => query("update connections set ended_at = now() where id = $1 and ended_at is null", [id]);

/* Returns null for anything that does not add up: the caller answers
   invalid_grant, which tells Claude to ask the person again. */
export async function exchangeCode(b) {
  const row = await one("select * from connection_codes where code_hash = $1", [hash(b.code)]);
  if (!row || row.client_id !== b.client_id || row.redirect_uri !== b.redirect_uri || new Date(row.expires_at) < new Date()) return null;
  if (!sameToken(createHash("sha256").update(String(b.code_verifier || "")).digest("base64url"), row.challenge)) return null;
  // A code is good once. Seen again, somebody has a copy: end what it opened.
  if (row.used_at) { if (row.connection_id) await end(row.connection_id); return null; }
  return tx(async (t) => {
    const mine = await t.query("update connection_codes set used_at = now() where code_hash = $1 and used_at is null returning code_hash", [row.code_hash]);
    if (!mine.length) return null;
    const c = { id: newId("con"), scope: row.scope };
    await t.query("insert into connections (id, org_id, user_id, app, scope) values ($1,$2,$3,$4,$5)", [c.id, row.org_id, row.user_id, row.app, row.scope]);
    await t.query("update connection_codes set connection_id = $2 where code_hash = $1", [row.code_hash, c.id]);
    return { tokens: await issue(t, c, row.client_id), connection: { ...c, orgId: row.org_id, userId: row.user_id, app: row.app } };
  });
}

export async function refreshTokens(b) {
  const row = await one(
    `select t.token_hash, t.client_id, t.expires_at, t.used_at, c.id, c.scope, c.ended_at
       from connection_tokens t join connections c on c.id = t.connection_id where t.token_hash = $1 and t.kind = 'refresh'`, [hash(b.refresh_token)]);
  if (!row || row.ended_at || row.client_id !== b.client_id || new Date(row.expires_at) < new Date()) return null;
  /* Each refresh token is replaced when used. On a weak line the answer can get
     lost and Claude asks again, so the old one stays good for a minute. After
     that, a second use means a copy is out there. */
  if (row.used_at && Date.now() - new Date(row.used_at) > GRACE_MS) { await end(row.id); return null; }
  return tx(async (t) => {
    await t.query("update connection_tokens set used_at = now() where token_hash = $1 and used_at is null", [row.token_hash]);
    return { tokens: await issue(t, row, row.client_id) };
  });
}

/* The person, organisation and role behind an access token, as they are now. */
export async function connectionFor(token) {
  if (!token) return null;
  const c = await one(
    `select c.id, c.org_id, c.user_id, c.scope, c.last_used_at, m.role, u.name as user_name, o.name as org_name, o.country, t.expires_at
       from connection_tokens t join connections c on c.id = t.connection_id
       join memberships m on m.org_id = c.org_id and m.user_id = c.user_id
       join users u on u.id = c.user_id join orgs o on o.id = c.org_id
      where t.token_hash = $1 and t.kind = 'access' and c.ended_at is null and u.deleted_at is null and o.deleted_at is null`, [hash(token)]);
  if (!c || new Date(c.expires_at) < new Date()) return null;
  if (!c.last_used_at || Date.now() - new Date(c.last_used_at) > 60_000) await query("update connections set last_used_at = now() where id = $1", [c.id]);
  return { id: c.id, orgId: c.org_id, userId: c.user_id, userName: c.user_name, orgName: c.org_name, country: c.country, role: c.role,
    may: (s) => c.scope.split(" ").includes(s) && (s !== "verda.propose" || c.role !== "viewer") };
}

/* ---- seeing and ending them ---- */

// Everybody's for an admin, otherwise your own.
export const listConnections = (orgId, userId) => query(
  `select c.id, c.app, c.scope, c.created_at, c.last_used_at, c.user_id, u.name as user_name from connections c join users u on u.id = c.user_id
    where c.org_id = $1 and c.ended_at is null${userId ? " and c.user_id = $2" : ""} order by c.created_at desc`, userId ? [orgId, userId] : [orgId]);
export const endConnection = (orgId, id, userId) => one(
  `update connections set ended_at = now() where org_id = $1 and id = $2 and ended_at is null${userId ? " and user_id = $3" : ""} returning id`,
  userId ? [orgId, id, userId] : [orgId, id]);
export const endAllForUser = (userId) => query("update connections set ended_at = now() where user_id = $1 and ended_at is null", [userId]);
