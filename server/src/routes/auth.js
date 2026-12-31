import { newId } from "../lib/ids.js";
import { hashPassword, verifyPassword } from "../lib/password.js";
import { COOKIE, createSession, revokeSession, revokeAllForUser, cookieOptions } from "../lib/session.js";
import { requireUser } from "../lib/auth.js";
import { query, one, tx } from "../db.js";
import { audit, addCreditsIn } from "../lib/repo.js";
import { config } from "../config.js";
import { createHash, randomBytes } from "node:crypto";
import { sendMail, passwordResetMessage } from "../lib/mailer.js";
import { endAllForUser } from "../lib/connections.js";
import { makeLimiter } from "../lib/limits.js";

const tokenHash = (t) => createHash("sha256").update(t).digest("hex");

const emailOk = (e) => typeof e === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) && e.length <= 320;

const SLOW_DOWN = "too many tries — wait an hour, then try again";

export default async function authRoutes(app) {
  /* Per hour. The address a request comes from can be faked or shared by a
     whole site on one mobile network, so the limits that matter are the ones
     per account and overall. */
  const allow = makeLimiter();

  app.post("/api/auth/signup", async (req, reply) => {
    const { email, password, name, orgName, country, terms } = req.body || {};
    if (!emailOk(email)) return reply.code(400).send({ error: "enter a valid email address" });
    if (typeof password !== "string" || password.length < 10) {
      return reply.code(400).send({ error: "password must be at least 10 characters" });
    }
    if (!name || typeof name !== "string") return reply.code(400).send({ error: "name is required" });
    // The version agreed to, kept in the audit log as the proof of it.
    if (typeof terms !== "string" || !/^\d{4}-\d\d-\d\d$/.test(terms)) {
      return reply.code(400).send({ error: "accept the terms of service to create an account" });
    }

    // Each new account carries free AI credits and costs a slow hash.
    if (!allow("signup:" + req.ip, 20) || !allow("signup", 200)) return reply.code(429).send({ error: SLOW_DOWN });

    const existing = await one("select id from users where email = $1", [email]);
    // Not "that email is taken": that tells a stranger who has an account here.
    if (existing) return reply.code(409).send({ error: "that email cannot be registered" });

    const passwordHash = await hashPassword(password);
    const userId = newId("usr");

    const out = await tx(async (t) => {
      await t.query(`insert into users (id, email, name, password_hash) values ($1,$2,$3,$4)`,
        [userId, email, name.slice(0, 200), passwordHash]);
      if (orgName) {
        const orgId = newId("org");
        await t.query(`insert into orgs (id, name, country) values ($1,$2,$3)`,
          [orgId, String(orgName).slice(0, 200), country || "ug"]);
        await t.query(`insert into memberships (id, org_id, user_id, role) values ($1,$2,$3,'owner')`,
          [newId("mem"), orgId, userId]);
        await addCreditsIn(t, orgId, userId, config.signupCredits, "signup");
        return { orgId };
      }
      return {};
    });

    const { token, expiresAt } = await createSession(userId, { userAgent: req.headers["user-agent"], ip: req.ip });
    await audit({ orgId: out.orgId, userId, action: "auth.signup", entity: "user", entityId: userId, detail: { terms }, ip: req.ip });
    reply.setCookie(COOKIE, token, cookieOptions(expiresAt));
    return { user: { id: userId, email, name }, orgId: out.orgId || null };
  });

  app.post("/api/auth/login", async (req, reply) => {
    const { email, password } = req.body || {};
    const who = String(email || "").trim().toLowerCase().slice(0, 320);
    // Nobody signs in 20 times an hour; a password guesser does. The price is
    // that a stranger can hold up a sign-in, but not a session already open.
    if (!allow("login:" + who, 20) || !allow("login-ip:" + req.ip, 300)) return reply.code(429).send({ error: SLOW_DOWN });
    const user = email && typeof email === "string"
      ? await one("select id, email, name, password_hash, deleted_at from users where email = $1", [email])
      : null;

    // Verify against a dummy hash when the user is unknown, so a missing
    // account and a wrong password take the same time to answer.
    const stored = user?.password_hash || "scrypt$65536$8$1$AAAAAAAAAAAAAAAAAAAAAA==$" + "A".repeat(88);
    const ok = await verifyPassword(typeof password === "string" ? password : "", stored);

    if (!user || user.deleted_at || !ok) {
      await audit({ userId: user?.id, action: "auth.login_failed", entity: "user", entityId: user?.id, ip: req.ip });
      return reply.code(401).send({ error: "those details did not match" });
    }

    const { token, expiresAt } = await createSession(user.id, { userAgent: req.headers["user-agent"], ip: req.ip });
    await query("update users set last_login_at = now() where id = $1", [user.id]);
    await audit({ userId: user.id, action: "auth.login", entity: "user", entityId: user.id, ip: req.ip });
    reply.setCookie(COOKIE, token, cookieOptions(expiresAt));
    return { user: { id: user.id, email: user.email, name: user.name } };
  });

  app.post("/api/auth/logout", async (req, reply) => {
    await revokeSession(req.cookies?.[COOKIE]);
    reply.clearCookie(COOKIE, { path: "/" });
    return { ok: true };
  });

  /* ------------------------- password reset -------------------------------
     Two endpoints, and both of them lie by omission on purpose: neither says
     whether an address is registered. "If that address has an account, a link
     is on its way" is the only safe answer — anything else turns this into a
     way to enumerate a competitor's client list. */

  app.post("/api/auth/forgot", async (req, reply) => {
    const { email } = req.body || {};
    const same = { ok: true, message: "If that address has a Verda account, a reset link is on its way." };
    if (config.mailDriver === "off") {
      return reply.code(503).send({ error: "Password reset by email is not switched on yet. Ask the person who runs Verda for you." });
    }
    if (!emailOk(email)) return reply.send(same);
    // Silent, like everything else here: do not fill a stranger's inbox.
    if (!allow("forgot:" + email.toLowerCase(), 5)) return reply.send(same);

    const user = await one("select id, name, email, deleted_at from users where email = $1", [email]);
    if (user && !user.deleted_at) {
      /* One live token at a time. A second request supersedes the first, so a
         link forwarded by mistake stops working as soon as a new one is asked
         for. */
      await query(`update password_resets set used_at = now()
                   where user_id = $1 and used_at is null and expires_at > now()`, [user.id]);
      const token = randomBytes(32).toString("base64url");
      const expiresAt = new Date(Date.now() + config.resetTtlHours * 3600_000);
      await query(
        `insert into password_resets (token_hash, user_id, expires_at, requested_ip) values ($1,$2,$3,$4)`,
        [tokenHash(token), user.id, expiresAt, req.ip || null]);
      const url = `${config.appUrl}/#/reset?token=${encodeURIComponent(token)}`;
      await sendMail(passwordResetMessage({
        to: user.email, name: user.name, url, hours: config.resetTtlHours
      }), req.log);
      await audit({ userId: user.id, action: "auth.reset_requested", entity: "user", entityId: user.id, ip: req.ip });
    } else {
      // Spend roughly the same time either way, so the response time does not
      // answer the question the status code refuses to.
      await new Promise(r => setTimeout(r, 120));
    }
    return reply.send(same);
  });

  app.post("/api/auth/reset", async (req, reply) => {
    const { token, password } = req.body || {};
    if (typeof password !== "string" || password.length < 10) {
      return reply.code(400).send({ error: "password must be at least 10 characters" });
    }
    if (typeof token !== "string" || !token) {
      return reply.code(400).send({ error: "that reset link is not valid" });
    }
    const row = await one(
      `select r.token_hash, r.user_id, r.expires_at, r.used_at, u.email, u.deleted_at
       from password_resets r join users u on u.id = r.user_id
       where r.token_hash = $1`, [tokenHash(token)]);
    if (!row || row.used_at || row.deleted_at || new Date(row.expires_at) < new Date()) {
      return reply.code(400).send({ error: "that reset link has expired or has already been used" });
    }

    const passwordHash = await hashPassword(password);
    await tx(async (t) => {
      await t.query("update users set password_hash = $2 where id = $1", [row.user_id, passwordHash]);
      await t.query("update password_resets set used_at = now() where token_hash = $1", [row.token_hash]);
    });
    /* Every existing session goes. Whoever asked for the reset may be locking
       someone else out, and that is the point. */
    await revokeAllForUser(row.user_id);
    await endAllForUser(row.user_id);              // and every Claude connection
    await audit({ userId: row.user_id, action: "auth.reset_completed", entity: "user", entityId: row.user_id, ip: req.ip });

    const { token: sessionToken, expiresAt } = await createSession(row.user_id, {
      userAgent: req.headers["user-agent"], ip: req.ip });
    reply.setCookie(COOKIE, sessionToken, cookieOptions(expiresAt));
    return { ok: true, user: { id: row.user_id, email: row.email } };
  });

  /* Changing a password while signed in. Requires the current one: a session
     left open on a shared machine must not be enough to take the account. */
  app.post("/api/auth/password", { preHandler: requireUser }, async (req, reply) => {
    const { currentPassword, newPassword } = req.body || {};
    if (typeof newPassword !== "string" || newPassword.length < 10) {
      return reply.code(400).send({ error: "the new password must be at least 10 characters" });
    }
    const user = await one("select id, password_hash from users where id = $1", [req.user.id]);
    const ok = await verifyPassword(typeof currentPassword === "string" ? currentPassword : "", user.password_hash);
    if (!ok) {
      await audit({ userId: req.user.id, action: "auth.password_change_failed", entity: "user", entityId: req.user.id, ip: req.ip });
      return reply.code(401).send({ error: "the current password did not match" });
    }
    await query("update users set password_hash = $2 where id = $1", [req.user.id, await hashPassword(newPassword)]);
    await audit({ userId: req.user.id, action: "auth.password_changed", entity: "user", entityId: req.user.id, ip: req.ip });
    /* This session survives; every other one goes. Someone changing their
       password because a laptop was stolen should not have to find the
       sign-out button on the laptop. */
    await query(`update sessions set revoked_at = now()
                 where user_id = $1 and revoked_at is null and token_hash <> $2`,
      [req.user.id, tokenHash(req.cookies?.[COOKIE] || "")]);
    await endAllForUser(req.user.id);
    return { ok: true };
  });

  app.get("/api/auth/me", { preHandler: requireUser }, async (req) => {
    const orgs = await query(
      `select o.id, o.name, o.country, m.role from memberships m
       join orgs o on o.id = m.org_id
       where m.user_id = $1 and o.deleted_at is null order by o.name`, [req.user.id]);
    return { user: req.user, orgs };
  });
}
