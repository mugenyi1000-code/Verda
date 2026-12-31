/* Server-side Claude proxy.
 *
 * The whole point is that the API key lives here and never reaches a browser.
 * A key shipped to the client is a key anyone can read out of devtools and
 * spend, and no amount of obfuscation changes that.
 *
 * Three things this does beyond forwarding:
 *   1. Debits credits BEFORE the call and refunds on failure, so a crash does
 *      not hand out free generations and a failure does not silently charge.
 *   2. Holds one in-flight draft per organisation. Drafting is the expensive
 *      path; a double-clicked button should not become two bills.
 *   3. Records every call in the audit log with its token usage, because
 *      "why is the bill what it is" has to be answerable.
 */
import { PassThrough } from "node:stream";
import Anthropic from "@anthropic-ai/sdk";
import "../lib/tasks.js";
import { requireRole } from "../lib/auth.js";
import * as repo from "../lib/repo.js";
import { config } from "../config.js";

const DRAFT_COST = 20;

/* A stable system prompt, cached: it is the same bytes on every request, so it
   is a prefix worth paying for once. Anything that varies goes in the user
   turn, below the cache breakpoint. */
const SYSTEM = `You are drafting narrative sections of an environmental, health and safety
compliance report for an industrial site in East or Central Africa — a mine, quarry, factory
or construction project. The report goes to a regulator and, on lender-financed work, to an
independent environmental and social consultant.

Rules you must follow:
- Write ONLY from the figures and notes supplied. Never invent a measurement, a date, a permit
  number, a limit or an incident. If something needed is missing, write "[not supplied]" rather
  than filling the gap.
- Do not state compliance or non-compliance with a limit unless the limit was supplied.
- Plain professional English, past tense, third person. No marketing language.
- Keep to the section asked for. Do not add recommendations unless asked.
- A reviewer must be able to trace every sentence back to a figure the user entered.`;

let client = null;
const getClient = () => (client ||= new Anthropic({ apiKey: config.anthropicKey }));
// Tests hand in a stand-in; no test ever reaches the real service.
export const setAiClient = (c) => { client = c; };

/* ---- the assistant ---- */
const Tasks = globalThis.VerdaTasks;
export const TASKS = ["read", "audit", "report", "ask", "plan"];
const EFFORT = { read: "medium", audit: "high", report: "medium", ask: "low", plan: "medium", screen: "low" };
const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif"];
const MAX_FILES = 20;
const MAX_FILE_CHARS = 28_000_000;     // base64, about 20 MB of file
const MAX_PAYLOAD_CHARS = 400_000;
const HEARTBEAT_MS = 10_000;

// org id -> true while a draft is running
const inFlight = new Set();

export default async function aiRoutes(app) {
  app.get("/api/orgs/:orgId/ai", { preHandler: requireRole("viewer") }, async () =>
    ({ ready: !!config.anthropicKey, maxFiles: MAX_FILES }));

  /* Read papers, audit, report, answer. The instructions live here; the browser
     sends only the material. What comes back is a proposal the browser checks
     again and a person confirms: this route writes nothing to the registers. */
  app.post("/api/orgs/:orgId/ai/tasks/:task", { preHandler: requireRole("member"), bodyLimit: 32 * 1024 * 1024 }, async (req, reply) => {
    const { task } = req.params, { payload, files = [] } = req.body || {};
    if (!TASKS.includes(task)) return reply.code(404).send({ error: "no such task" });
    if (!config.anthropicKey) return reply.code(503).send({ error: "The AI assistant is not switched on for this server yet." });
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) return reply.code(400).send({ error: "payload is required" });
    if (JSON.stringify(payload).length > MAX_PAYLOAD_CHARS) return reply.code(413).send({ error: "That is too much material for one go. Choose a shorter period." });

    const bad = checkFiles(task, files);
    if (bad) return reply.code(400).send({ error: bad });
    let prompt;
    try { prompt = Tasks.build(task, payload); }
    catch { return reply.code(400).send({ error: "payload is not in the expected shape" }); }

    if (inFlight.has(req.orgId)) return reply.code(429).send({ error: "Verda is already working on something for your team. Try again in a minute." });
    inFlight.add(req.orgId);
    /* Free to the person, not to whoever runs the server. Written down before
       the call, so a job that fails or is abandoned still counts. */
    try {
      const used = await repo.assistantUse(req.orgId, req.user.id);
      const full = used.mine >= config.aiFreePerDay ? "You have used today's free AI. It opens again within 24 hours."
        : used.all >= config.aiDailyLimit ? "Verda's free AI is full for today. It opens again within 24 hours." : "";
      if (full) { inFlight.delete(req.orgId); return reply.code(429).send({ error: `${full} You can still work by hand.` }); }
      await repo.audit({ orgId: req.orgId, userId: req.user.id, action: "assistant.start", entity: "assistant", entityId: task, ip: req.ip });
    } catch (err) { inFlight.delete(req.orgId); throw err; }

    /* Reading a stack of paper takes longer than most proxies wait in silence.
       Spaces are legal before JSON, so one is sent now and then until the
       answer is ready. The status is already out by then, so a failure travels
       in the body as { error, status }. */
    const out = new PassThrough();
    const beat = setInterval(() => out.write(" "), HEARTBEAT_MS);
    runTask({ req, task, prompt, files })
      .catch((err) => failure(err, req))
      .then((body) => out.end(JSON.stringify(body)))
      .finally(() => { clearInterval(beat); inFlight.delete(req.orgId); });
    return reply.type("application/json").send(out);
  });

  /* The free project check. No account, so: text only, a short answer, one
     message at a time from an address, and a daily allowance of its own. The
     question is built here from fixed lists; what the visitor wrote is not kept. */
  app.get("/api/screenings/ask", async () => ({ ready: !!config.anthropicKey }));
  app.post("/api/screenings/ask", { bodyLimit: 32 * 1024 }, async (req, reply) => {
    if (!config.anthropicKey) return reply.code(503).send({ error: "The AI is not switched on for this server yet." });
    const payload = Tasks.screenPayload(req.body && req.body.payload);
    if (!payload.message) return reply.code(400).send({ error: "Write a message first." });
    const slot = `ip:${req.ip}`;
    if (inFlight.has(slot)) return reply.code(429).send({ error: "Verda is still answering your last message." });
    inFlight.add(slot);
    try {
      const used = await repo.screeningUse(req.ip);
      if (used.mine >= config.aiScreeningPerDay || used.all >= config.aiScreeningDailyLimit)
        return reply.code(429).send({ error: "The free AI is full for today." });
      await repo.audit({ action: "screening.start", entity: "screening", ip: req.ip });
      return await runTask({ req, task: "screen", prompt: Tasks.build("screen", payload), files: [], maxTokens: 6000 });
    } catch (err) {
      const f = failure(err, req);
      return reply.code(f.status).send({ error: f.error });
    } finally { inFlight.delete(slot); }
  });

  app.post("/api/orgs/:orgId/ai/draft", { preHandler: requireRole("member") }, async (req, reply) => {
    if (!config.anthropicKey) {
      return reply.code(503).send({ error: "drafting is not configured on this server" });
    }
    const { section, figures, notes, standard, period, siteName } = req.body || {};
    if (!section || typeof section !== "string") {
      return reply.code(400).send({ error: "section is required" });
    }

    if (inFlight.has(req.orgId)) {
      return reply.code(429).send({ error: "a draft is already running for this organisation" });
    }

    const balance = await repo.creditBalance(req.orgId);
    if (balance < DRAFT_COST) {
      return reply.code(402).send({ error: "not enough credits", balance, needed: DRAFT_COST });
    }

    inFlight.add(req.orgId);
    // Debit first. A refund is easy to reason about; a generation that was
    // never paid for is not.
    await repo.addCredits(req.orgId, req.user.id, -DRAFT_COST, `draft:${section}`);

    try {
      const response = await getClient().beta.messages.create({
        model: config.aiModel,
        max_tokens: 16000,
        // Thinking is always on for this model; effort is the control. Report
        // prose off a table of figures does not need the top of the range.
        output_config: { effort: "medium" },
        // A policy decline should degrade to another model rather than hand the
        // user an empty draft they have already been charged for.
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        system: [{ type: "text", text: SYSTEM, cache_control: { type: "ephemeral" } }],
        messages: [{
          role: "user",
          content: buildPrompt({ section, figures, notes, standard, period, siteName })
        }]
      });

      // A refusal arrives as HTTP 200. Read stop_reason before content, or an
      // empty draft looks like a successful one.
      if (response.stop_reason === "refusal") {
        await repo.addCredits(req.orgId, req.user.id, DRAFT_COST, "refund: declined");
        await repo.audit({ orgId: req.orgId, userId: req.user.id, action: "ai.refused",
          entity: "section", entityId: section,
          detail: { category: response.stop_details?.category || null }, ip: req.ip });
        return reply.code(422).send({
          error: "the model declined to draft this",
          category: response.stop_details?.category || null
        });
      }

      const text = response.content.filter(b => b.type === "text").map(b => b.text).join("\n").trim();
      if (!text) {
        await repo.addCredits(req.orgId, req.user.id, DRAFT_COST, "refund: empty response");
        return reply.code(502).send({ error: "the model returned nothing" });
      }

      await repo.audit({
        orgId: req.orgId, userId: req.user.id, action: "ai.draft",
        entity: "section", entityId: section,
        detail: {
          model: response.model,
          input_tokens: response.usage?.input_tokens,
          output_tokens: response.usage?.output_tokens,
          cache_read: response.usage?.cache_read_input_tokens
        },
        ip: req.ip
      });

      return {
        text,
        model: response.model,
        creditsCharged: DRAFT_COST,
        balance: await repo.creditBalance(req.orgId)
      };
    } catch (err) {
      await repo.addCredits(req.orgId, req.user.id, DRAFT_COST, "refund: draft failed");
      // Typed classes, most specific first — never string-match an error.
      if (err instanceof Anthropic.AuthenticationError) {
        req.log.error("Anthropic rejected the server's API key");
        return reply.code(503).send({ error: "drafting is misconfigured on this server" });
      }
      if (err instanceof Anthropic.RateLimitError) {
        return reply.code(429).send({ error: "the drafting service is busy — try again shortly" });
      }
      if (err instanceof Anthropic.BadRequestError) {
        req.log.error({ err: err.message }, "bad request to Anthropic");
        return reply.code(400).send({ error: "that section could not be drafted as sent" });
      }
      if (err instanceof Anthropic.APIError) {
        req.log.error({ status: err.status, err: err.message }, "Anthropic API error");
        return reply.code(502).send({ error: "the drafting service failed" });
      }
      throw err;
    } finally {
      inFlight.delete(req.orgId);
    }
  });
}

/* The figures go in as a table rather than prose, so the model has nothing to
   infer and a reviewer can line the draft up against the input. */
export function buildPrompt({ section, figures, notes, standard, period, siteName }) {
  const lines = [];
  lines.push(`Draft the narrative for this report section.`);
  lines.push("");
  lines.push(`Section:   ${section}`);
  if (standard) lines.push(`Standard:  ${standard}`);
  if (period) lines.push(`Period:    ${period}`);
  if (siteName) lines.push(`Site:      ${siteName}`);
  lines.push("");
  const entries = Object.entries(figures || {}).filter(([, v]) => v !== "" && v !== null && v !== undefined);
  if (entries.length) {
    lines.push("Figures entered for this section:");
    for (const [k, v] of entries) lines.push(`  ${k}: ${typeof v === "object" ? JSON.stringify(v) : v}`);
  } else {
    lines.push("No figures were entered for this section.");
  }
  if (notes) {
    lines.push("");
    lines.push("Notes from the monitor:");
    lines.push(String(notes));
  }
  lines.push("");
  lines.push("Write the narrative only — no heading, no preamble, no bullet list unless the figures are a list.");
  return lines.join("\n");
}

function checkFiles(task, files) {
  if (!Array.isArray(files)) return "files must be a list";
  if (files.length && task !== "read") return "only the reading task takes files";
  if (files.length > MAX_FILES) return `Send at most ${MAX_FILES} files at a time.`;
  let size = 0;
  for (const x of files) {
    if (!x || (x.type !== "application/pdf" && !IMAGE_TYPES.includes(x.type))) return "Only photographs (JPG, PNG, WebP) and PDF files can be read.";
    if (typeof x.data !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(x.data)) return "A file did not arrive in one piece. Add it again.";
    size += x.data.length;
  }
  return size > MAX_FILE_CHARS ? "Those files are too large together. Send fewer at a time." : "";
}

class TaskError extends Error { constructor(status, message) { super(message); this.status = status; } }

async function runTask({ req, task, prompt, files, maxTokens = 64000 }) {
  const response = await getClient().beta.messages.stream({
    model: config.aiModel,
    max_tokens: maxTokens,
    output_config: { effort: EFFORT[task], format: { type: "json_schema", schema: prompt.schema } },
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    system: [{ type: "text", text: prompt.system, cache_control: { type: "ephemeral" } }],
    messages: [{ role: "user", content: [
      ...files.map(x => ({ type: x.type === "application/pdf" ? "document" : "image", source: { type: "base64", media_type: x.type, data: x.data } })),
      { type: "text", text: prompt.user }
    ] }]
  }).finalMessage();

  await repo.audit({ orgId: req.orgId, userId: req.user?.id, action: `ai.${task}`, entity: "assistant", entityId: task,
    detail: { model: response.model, stop: response.stop_reason, files: files.length,
      input_tokens: response.usage?.input_tokens, output_tokens: response.usage?.output_tokens }, ip: req.ip });

  if (response.stop_reason === "refusal") throw new TaskError(422, "The AI declined to work on this.");
  if (response.stop_reason === "max_tokens") throw new TaskError(413, "There was too much to finish in one go. Send fewer pages.");
  if (response.stop_reason !== "end_turn") throw new TaskError(502, "The AI did not finish. Try again.");
  let result;
  try { result = JSON.parse(response.content.filter(b => b.type === "text").map(b => b.text).join("")); }
  catch { throw new TaskError(502, "The AI gave an answer Verda could not use. Try again."); }
  return { result };
}

function failure(err, req) {
  if (err instanceof TaskError) return { error: err.message, status: err.status };
  if (err instanceof Anthropic.AuthenticationError) {
    req.log.error("Anthropic rejected the server's API key");
    return { error: "The AI assistant is not set up correctly on this server.", status: 503 };
  }
  if (err instanceof Anthropic.RateLimitError) return { error: "The AI service is busy. Try again in a minute.", status: 429 };
  if (err instanceof Anthropic.BadRequestError) {
    req.log.error({ err: err.message }, "bad request to Anthropic");
    return { error: "The AI could not open one of those files. Try a clearer photograph.", status: 400 };
  }
  req.log.error({ err: err.message }, "assistant task failed");
  return { error: "The AI service did not answer. Try again.", status: 502 };
}
