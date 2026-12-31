/* Environment, parsed once and checked loudly.
   A server that boots with a missing secret and fails later, in production,
   under load, is worse than one that refuses to start. */
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

/* server/.env, if there is one. Variables already set by the host win. Not
   under the test runner: a developer's real settings must not change results. */
const envFile = fileURLToPath(new URL("../.env", import.meta.url));
if (!process.env.NODE_TEST_CONTEXT && existsSync(envFile)) process.loadEnvFile(envFile);

const required = (name) => {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set — copy server/.env.example to .env and fill it in`);
  return v;
};

function origins(list) {
  const out = [...new Set(list.map(s => (s || "").trim().replace(/\/+$/, "")).filter(Boolean))];
  return out.length ? out : ["http://localhost:8080"];
}

export const config = {
  env: process.env.NODE_ENV || "development",
  port: Number(process.env.PORT || 3000),
  databaseUrl: process.env.DATABASE_URL || "",
  sessionSecret: process.env.SESSION_SECRET || "",
  /* This server's own address is always allowed, because it serves the app too.
     RENDER_EXTERNAL_URL is what Render calls it before you have a domain. */
  allowedOrigins: origins([process.env.APP_URL, ...(process.env.ALLOWED_ORIGINS || "").split(","),
    process.env.RENDER_EXTERNAL_URL]),
  cookieSecure: process.env.COOKIE_SECURE === "1",
  anthropicKey: process.env.ANTHROPIC_API_KEY || "",
  // Which Claude model does the work. One setting for drafting and the assistant.
  aiModel: process.env.AI_MODEL || "claude-opus-5-5",
  // The assistant is free to use and Claude is not. AI jobs in any 24 hours: for
  // one team or person, and for the whole server.
  aiFreePerDay: Number(process.env.AI_FREE_PER_DAY || 30),
  aiDailyLimit: Number(process.env.AI_DAILY_LIMIT || 300),
  /* The free project check needs no account, so it has its own allowance and
     strangers cannot use up the one customers rely on. Many phones share one
     internet address here, so the first number cannot be small. */
  aiScreeningPerDay: Number(process.env.AI_SCREENING_PER_DAY || 60),
  aiScreeningDailyLimit: Number(process.env.AI_SCREENING_DAILY_LIMIT || 500),
  sessionTtlDays: 30,
  // Free AI credits for a person's first organisation. They cost real money.
  signupCredits: Number(process.env.SIGNUP_CREDITS || 100),

  /* Where the browser app lives, for links inside emails. Falls back to the
     first allowed origin, which is right in every deployment where the app and
     the API are configured together. */
  get appUrl() {
    return (process.env.APP_URL || this.allowedOrigins[0] || "http://localhost:8080").replace(/\/+$/, "");
  },

  /* Evidence photographs. "local" writes under storageDir; "s3" talks to any
     S3-compatible endpoint. See lib/storage.js. */
  storageDriver: (process.env.STORAGE_DRIVER || "local").toLowerCase(),
  storageDir: process.env.STORAGE_DIR || "./var/storage",
  s3: {
    bucket: process.env.S3_BUCKET || "",
    region: process.env.S3_REGION || "auto",
    host: process.env.S3_HOST || "",
    accessKeyId: process.env.S3_ACCESS_KEY_ID || "",
    secretAccessKey: process.env.S3_SECRET_ACCESS_KEY || "",
    // MinIO and most self-hosted gateways need bucket-in-path; AWS and R2 do not.
    pathStyle: process.env.S3_PATH_STYLE === "1"
  },

  /* Outbound email. See lib/mailer.js. */
  mailDriver: (process.env.MAIL_DRIVER || "log").toLowerCase(),
  mailApiKey: process.env.MAIL_API_KEY || "",
  mailFrom: process.env.MAIL_FROM || "Verda <no-reply@localhost>",

  /* Payments. See lib/payments.js. With neither configured nothing is for
     sale, and plan limits are not enforced: a limit nobody can pay to lift is
     just a broken product. */
  flutterwave: {
    secretKey: process.env.FLW_SECRET_KEY || "",
    secretHash: process.env.FLW_SECRET_HASH || ""
  },
  // Many hosts only take one-line variables, so a typed \n is a line break.
  manualPaymentInstructions: (process.env.MANUAL_PAYMENT_INSTRUCTIONS || "").replaceAll("\\n", "\n").trim(),
  billingEmail: process.env.BILLING_EMAIL || "",
  get billingOn() { return !!(this.flutterwave.secretKey || this.manualPaymentInstructions); },

  /* Who the policies say runs this service. All public. What is missing shows on
     the policy pages as "to be added before launch". */
  legal: {
    company: process.env.LEGAL_NAME || "EEIS",
    registration: process.env.LEGAL_REGISTRATION || "",
    address: process.env.LEGAL_ADDRESS || "",
    email: process.env.PRIVACY_EMAIL || "",
    law: process.env.LEGAL_LAW || ""
  },

  // How long a password-reset link stays usable.
  resetTtlHours: 2,
  // How long a report share link stays usable unless the issuer shortens it.
  shareTtlDays: 30
};

/* Called at boot by index.js, not at import time, so tests can build an app
   without a full environment. */
export function assertProductionConfig() {
  required("DATABASE_URL");
  const secret = required("SESSION_SECRET");
  if (Buffer.from(secret, "base64").length < 32) {
    throw new Error("SESSION_SECRET must decode to at least 32 bytes of base64");
  }
  if (config.env === "production" && !config.cookieSecure) {
    throw new Error("COOKIE_SECURE=1 is required in production — session cookies must not travel in clear");
  }
  for (const [name, n] of [["SIGNUP_CREDITS", config.signupCredits], ["AI_FREE_PER_DAY", config.aiFreePerDay], ["AI_DAILY_LIMIT", config.aiDailyLimit], ["AI_SCREENING_PER_DAY", config.aiScreeningPerDay], ["AI_SCREENING_DAILY_LIMIT", config.aiScreeningDailyLimit]]) {
    if (!Number.isInteger(n) || n < 0) throw new Error(`${name} must be a whole number, 0 or more`);
  }
  if (config.env === "production" && config.allowedOrigins[0] === "http://localhost:8080") {
    throw new Error("APP_URL is not set — give it the https:// address people will open");
  }
  if (config.env === "production" && config.allowedOrigins.some(o => o.startsWith("http://"))) {
    throw new Error("ALLOWED_ORIGINS contains a plain-http origin — credentials would travel in clear");
  }
  /* A storage driver that is named but not configured fails on the first
     photograph someone uploads on site, which is the worst possible moment to
     find out. Check it at boot instead. */
  if (config.storageDriver === "s3") {
    for (const k of ["bucket", "host", "accessKeyId", "secretAccessKey"]) {
      if (!config.s3[k]) throw new Error(`STORAGE_DRIVER=s3 needs S3_${k.replace(/[A-Z]/g, c => "_" + c).toUpperCase()}`);
    }
  } else if (config.storageDriver !== "local") {
    throw new Error(`STORAGE_DRIVER must be "local" or "s3", not "${config.storageDriver}"`);
  }
  if (config.flutterwave.secretKey && config.flutterwave.secretHash.length < 16) {
    throw new Error("FLW_SECRET_KEY needs FLW_SECRET_HASH, at least 16 characters, matching the Flutterwave dashboard");
  }
  if (config.env === "production" && config.flutterwave.secretKey.includes("TEST")) {
    throw new Error("FLW_SECRET_KEY is a test key — in production, test cards would buy real credits");
  }
  if (!["log", "off"].includes(config.mailDriver) && !config.mailApiKey) {
    throw new Error(`MAIL_DRIVER=${config.mailDriver} needs MAIL_API_KEY`);
  }
  if (config.env === "production" && config.mailDriver === "log") {
    throw new Error("MAIL_DRIVER=log in production means reset links land in the log — configure a provider, or MAIL_DRIVER=off while you try it out");
  }
}
