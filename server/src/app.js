/* The Fastify app, built without listening so tests can drive it in-process. */
import Fastify from "fastify";
import cookie from "@fastify/cookie";
import { config } from "./config.js";
import { attachUser } from "./lib/auth.js";
import authRoutes from "./routes/auth.js";
import orgRoutes from "./routes/orgs.js";
import dataRoutes from "./routes/data.js";
import screeningRoutes from "./routes/screening.js";
import aiRoutes from "./routes/ai.js";
import attachmentRoutes from "./routes/attachments.js";
import syncRoutes from "./routes/sync.js";
import shareRoutes from "./routes/shares.js";
import paymentRoutes from "./routes/payments.js";
import reminderRoutes from "./routes/reminders.js";
import voiceRoutes from "./routes/voice.js";
import connectorRoutes, { NO_COOKIE } from "./routes/connector.js";
import webRoutes from "./routes/web.js";
import { one } from "./db.js";

const SAFE = new Set(["GET", "HEAD", "OPTIONS"]);

export async function buildApp({ logger = false } = {}) {
  const app = Fastify({
    logger,
    bodyLimit: 2 * 1024 * 1024,   // JSON only; photographs go to object storage
    trustProxy: true              // required for req.ip behind a load balancer
  });

  await app.register(cookie);

  /* CORS, by explicit allowlist. Credentials travel with these requests, so a
     wildcard origin is not an option — it would let any site on the internet
     make authenticated calls with a signed-in user's cookie. */
  app.addHook("onRequest", async (req, reply) => {
    const origin = req.headers.origin;
    if (origin && config.allowedOrigins.includes(origin)) {
      reply.header("Access-Control-Allow-Origin", origin);
      reply.header("Vary", "Origin");
      reply.header("Access-Control-Allow-Credentials", "true");
      reply.header("Access-Control-Allow-Headers", "content-type");
      reply.header("Access-Control-Allow-Methods", "GET,POST,PATCH,DELETE,OPTIONS");
    }
    if (req.method === "OPTIONS") return reply.code(204).send();
  });

  /* CSRF. SameSite=Lax already blocks the cross-site form post, but a browser
     that does not honour it, or a future same-site subdomain, should not be the
     only thing standing between a user and an unwanted write. Every unsafe
     method must carry an Origin this server recognises. */
  app.addHook("onRequest", async (req, reply) => {
    if (SAFE.has(req.method)) return;
    // These never look at the cookie, so another site has nothing to borrow.
    if (NO_COOKIE.has(req.routeOptions?.url)) return;
    const origin = req.headers.origin;
    if (origin && !config.allowedOrigins.includes(origin)) {
      return reply.code(403).send({ error: "origin not allowed" });
    }
  });

  app.addHook("preHandler", async (req) => { if (!NO_COOKIE.has(req.routeOptions?.url)) await attachUser(req); });

  /* Security headers. The API serves JSON, never markup, so its policy is as
     tight as it goes. The app's own pages set theirs in routes/web.js. */
  app.addHook("onSend", async (req, reply, payload) => {
    reply.header("X-Content-Type-Options", "nosniff");
    reply.header("Referrer-Policy", "no-referrer");
    if (config.cookieSecure) reply.header("Strict-Transport-Security", "max-age=31536000");
    if (!reply.getHeader("Content-Security-Policy")) {
      reply.header("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
    }
    /* no-store is right for every JSON response here — none of it is safe in a
       shared cache. A route that has already set its own policy keeps it:
       photographs are content-addressed and immutable, and re-downloading a
       3 MB site photograph on every view costs a field officer real money on
       mobile data. */
    if (!reply.getHeader("Cache-Control")) reply.header("Cache-Control", "no-store");
    return payload;
  });

  app.setErrorHandler((err, req, reply) => {
    const status = err.statusCode && err.statusCode >= 400 ? err.statusCode : 500;
    // A 500's detail goes to the log, not to the client: internal messages leak
    // table names, column names and query shapes.
    if (status >= 500) req.log?.error({ err }, "unhandled error");
    reply.code(status).send({ error: status >= 500 ? "something went wrong" : err.message });
  });

  // The host restarts a server that fails this, so it must prove the database
  // answers, not only that the process is alive.
  app.get("/api/health", { logLevel: "warn" }, async (req, reply) => {
    try { await one("select 1 as up"); } catch (err) {
      req.log.error({ err: err.message }, "database unreachable");
      return reply.code(503).send({ ok: false, error: "database unreachable" });
    }
    return { ok: true, env: config.env };
  });

  await app.register(authRoutes);
  await app.register(orgRoutes);
  await app.register(dataRoutes);
  await app.register(screeningRoutes);
  await app.register(aiRoutes);
  /* Attachments register their own raw-body parsers, so they go in their own
     plugin scope — the rest of the API keeps the strict JSON body. */
  await app.register(attachmentRoutes);
  await app.register(syncRoutes);
  await app.register(shareRoutes);
  await app.register(paymentRoutes);
  await app.register(voiceRoutes);
  await app.register(reminderRoutes);
  await app.register(connectorRoutes);
  await app.register(webRoutes);

  return app;
}
