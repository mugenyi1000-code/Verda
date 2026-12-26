/* Password reset, and changing a password while signed in.
 *
 * Two properties beyond "it works", and both are about what the endpoints
 * refuse to reveal: neither says whether an address is registered, and a reset
 * signs every other session out — because the person asking for one may be
 * locking out whoever took the laptop.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { freshApp, clientFor, signUp } from "./helpers.js";

const linkIn = (mail) => {
  const m = mail[mail.length - 1];
  const found = /#\/reset\?token=([A-Za-z0-9_-]+)/.exec(m.text);
  assert.ok(found, `no reset link in: ${m.text}`);
  return decodeURIComponent(found[1]);
};

test("a reset link works once, and signs the old sessions out", async (t) => {
  const { app, mail } = await freshApp();
  t.after(() => app.close());

  const laptop = clientFor(app);
  const me = await signUp(laptop, { email: "owner@example.com", orgName: "Org" });
  assert.equal((await laptop("GET", "/api/auth/me")).status, 200);

  const asked = await clientFor(app)("POST", "/api/auth/forgot", { email: "owner@example.com" });
  assert.equal(asked.status, 200);
  assert.equal(mail.length, 1);
  const token = linkIn(mail);

  const fresh = clientFor(app);
  const done = await fresh("POST", "/api/auth/reset", { token, password: "a new long passphrase" });
  assert.equal(done.status, 200);
  // The reset signs you in, so you are not bounced to a login form.
  assert.equal((await fresh("GET", "/api/auth/me")).status, 200);
  // And the session that existed before is gone.
  assert.equal((await laptop("GET", "/api/auth/me")).status, 401);

  // The token is spent.
  assert.equal((await clientFor(app)("POST", "/api/auth/reset",
    { token, password: "yet another passphrase" })).status, 400);

  // The new password is the one that works now.
  const back = clientFor(app);
  assert.equal((await back("POST", "/api/auth/login",
    { email: "owner@example.com", password: "a new long passphrase" })).status, 200);
  assert.equal((await clientFor(app)("POST", "/api/auth/login",
    { email: "owner@example.com", password: "correct horse battery" })).status, 401);
  assert.ok(me.orgId);
});

test("asking for a reset never says whether the address exists", async (t) => {
  const { app, mail } = await freshApp();
  t.after(() => app.close());
  const call = clientFor(app);
  await signUp(call, { email: "real@example.com", orgName: "Org" });

  const hit = await clientFor(app)("POST", "/api/auth/forgot", { email: "real@example.com" });
  const miss = await clientFor(app)("POST", "/api/auth/forgot", { email: "nobody@example.com" });
  const junk = await clientFor(app)("POST", "/api/auth/forgot", { email: "not-an-address" });

  assert.equal(hit.status, 200);
  assert.equal(miss.status, 200);
  assert.equal(junk.status, 200);
  assert.deepEqual(hit.body, miss.body);
  assert.deepEqual(hit.body, junk.body);
  // One real message, for the address that exists.
  assert.equal(mail.length, 1);
  assert.equal(mail[0].to, "real@example.com");
});

test("a second request supersedes the first link", async (t) => {
  const { app, mail } = await freshApp();
  t.after(() => app.close());
  const call = clientFor(app);
  await signUp(call, { email: "x@example.com", orgName: "Org" });

  await clientFor(app)("POST", "/api/auth/forgot", { email: "x@example.com" });
  const firstToken = linkIn(mail);
  await clientFor(app)("POST", "/api/auth/forgot", { email: "x@example.com" });
  const secondToken = linkIn(mail);
  assert.notEqual(firstToken, secondToken);

  // A link forwarded by mistake stops working as soon as a new one is asked for.
  assert.equal((await clientFor(app)("POST", "/api/auth/reset",
    { token: firstToken, password: "a long enough passphrase" })).status, 400);
  assert.equal((await clientFor(app)("POST", "/api/auth/reset",
    { token: secondToken, password: "a long enough passphrase" })).status, 200);
});

test("reset refuses rubbish", async (t) => {
  const { app } = await freshApp();
  t.after(() => app.close());
  const anon = clientFor(app);
  assert.equal((await anon("POST", "/api/auth/reset", { token: "x".repeat(40), password: "short" })).status, 400);
  assert.equal((await anon("POST", "/api/auth/reset", { password: "a long enough passphrase" })).status, 400);
  assert.equal((await anon("POST", "/api/auth/reset",
    { token: "never-issued-token-of-the-right-shape", password: "a long enough passphrase" })).status, 400);
});

test("changing a password needs the current one, and clears other sessions", async (t) => {
  const { app } = await freshApp();
  t.after(() => app.close());
  const here = clientFor(app), elsewhere = clientFor(app);
  await signUp(here, { email: "p@example.com", orgName: "Org" });
  await elsewhere("POST", "/api/auth/login", { email: "p@example.com", password: "correct horse battery" });
  assert.equal((await elsewhere("GET", "/api/auth/me")).status, 200);

  // The wrong current password changes nothing.
  assert.equal((await here("POST", "/api/auth/password",
    { currentPassword: "wrong", newPassword: "a brand new passphrase" })).status, 401);
  // Too short is refused before anything else happens.
  assert.equal((await here("POST", "/api/auth/password",
    { currentPassword: "correct horse battery", newPassword: "short" })).status, 400);

  const ok = await here("POST", "/api/auth/password",
    { currentPassword: "correct horse battery", newPassword: "a brand new passphrase" });
  assert.equal(ok.status, 200);

  // This session survives; the other one does not.
  assert.equal((await here("GET", "/api/auth/me")).status, 200);
  assert.equal((await elsewhere("GET", "/api/auth/me")).status, 401);
  // Signed out, a stranger cannot change anybody's password.
  assert.equal((await clientFor(app)("POST", "/api/auth/password",
    { currentPassword: "a brand new passphrase", newPassword: "something else entirely" })).status, 401);
});
