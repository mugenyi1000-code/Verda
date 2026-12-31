/* What each person wants to be told by email, and the link that stops it. */
import { requireOrg } from "../lib/auth.js";
import * as repo from "../lib/repo.js";
import { mailOn, readStopToken } from "../lib/reminders.js";

const DIGESTS = ["off", "daily", "weekly"];

export default async function reminderRoutes(app) {
  const show = async (req) => ({ ...await repo.reminderPrefs(req.orgId, req.user.id), email: req.user.email, mail: mailOn() });
  app.get("/api/orgs/:orgId/reminders", { preHandler: requireOrg }, show);

  app.patch("/api/orgs/:orgId/reminders", { preHandler: requireOrg }, async (req, reply) => {
    const { digest, tasks } = req.body || {}, change = {};
    if (digest !== undefined) {
      if (!DIGESTS.includes(digest)) return reply.code(400).send({ error: `digest must be one of: ${DIGESTS.join(", ")}` });
      change.digest = digest;
    }
    if (tasks !== undefined) {
      if (typeof tasks !== "boolean") return reply.code(400).send({ error: "tasks must be true or false" });
      change.tasks = tasks;
    }
    await repo.setReminderPrefs(req.orgId, req.user.id, change);
    return show(req);
  });

  /* Opened from an email, by somebody who may not be signed in. A POST, because
     mail programs open links on their own to check them. */
  app.post("/api/reminders/stop", async (req, reply) => {
    const who = readStopToken(req.body && req.body.token);
    if (!who) return reply.code(400).send({ error: "That link is not complete. Open it from the email again." });
    if (await repo.memberOf(who.orgId, who.userId)) await repo.setReminderPrefs(who.orgId, who.userId, { digest: "off", tasks: false });
    return { ok: true };
  });
}
