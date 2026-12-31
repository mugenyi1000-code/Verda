/* Verda Assistant — one job, from the first paper to the signed report.
   -----------------------------------------------------------------------
   The platform asks; the person answers and checks. A job is a story with a
   start and an end: papers are read, what was found is confirmed and filed,
   the records are audited, the report is written, somebody signs.

   Two rules hold throughout. Nothing the AI says reaches a register until a
   person has confirmed it, and every figure is counted here, by code, before
   the AI sees it. With no AI connected the job still runs: the person types
   what the AI would have drafted, and Verda says so. */
function VerdaAssistant(ctx) {
  "use strict";
  const { state, S, T, esc, icon, h, uid, save, today, addDays, addMonths, daysUntil, statusBadge, plural, fmtNum } = ctx;
  const Tasks = globalThis.VerdaTasks, st = () => state();
  const MAX_FILES = 40, TEXT_CHUNK = 24000, PAGE_FACTS = 30000, SERVER_FACTS = 180000;

  /* Held in memory only: photographs of records are too large to keep in the
     browser's storage, and the paper originals stay with the person. */
  const papers = new Map();        // job id → [{ id, name, type, blob, url, text, done, error }]
  const running = new Map();       // job id → { label, since, ctl, detail }
  let redraw = () => {};

  const job = (id) => st().journeys.find(j => j.id === id);
  const papersOf = (id) => { if (!papers.has(id)) papers.set(id, []); return papers.get(id); };
  const log = (j, what, detail) => { j.events.push({ at: new Date().toISOString(), what, detail: detail || "" }); };
  const keep = (j) => { ctx.queueUpdate("journeys", j); save(); };
  const stamp = (iso) => new Date(iso).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

  /* ------------------------------ WHO ANSWERS ----------------------------
     The hosted server when signed in to one; otherwise, on a private Claude
     page, the reader's own Claude account; otherwise nobody, said plainly. */
  let known = null;
  async function connection(fresh) {
    const key = ctx.syncable() ? st().org.id : "page";
    if (!fresh && known && known.key === key) return known;
    const none = (why) => (known = { key, kind: "none", why });
    if (ctx.syncable()) {
      try {
        const s = await ctx.api().ai.status(st().org.id);
        return s.ready ? (known = { key, kind: "server", pdf: true, images: s.maxFiles }) : none("The AI is not switched on for this server yet.");
      } catch (err) { return { key, kind: "none", why: "The server is not answering, so the AI cannot be reached right now." }; }
    }
    if (ctx.api() && ctx.api().isEnabled()) return { key, kind: "none", join: true, why: "The AI needs a free account, so your work is saved and safe." };
    return pageClaude(key);
  }
  async function pageClaude(key) {
    const none = (why) => (known = { key, kind: "none", why });
    try {
      const sample = window.claude && window.claude.use ? await window.claude.use("sample") : null;
      if (!sample) return none("No AI is connected here. It works once Verda is on its server, or on your private Claude page.");
      const lim = await sample.limits().catch(() => ({}));
      return (known = { key, kind: "page", sample, images: lim.images ? lim.images.maxCount : 0, pdf: false });
    } catch (err) { return none("No AI is connected here."); }
  }

  const PAGE_ERRORS = {
    not_granted: "You chose not to let this page use Claude. Close and open the page again to be asked once more.",
    sampling_disabled: "Claude is not available for this account.",
    rate_limited: "Your Claude account has reached its limit for now. Wait a while, then try again.",
    session_expired: "Sign in to Claude again, then try again.",
    image_rejected: "One of the photographs could not be opened. Take it again and add it.",
    images_unavailable: "This view cannot send photographs to Claude.",
    refused: "The AI declined to work on this.",
    invalid_json: "The answer came back incomplete. Try again, with fewer pages at a time.",
    prompt_too_large: "That is too much material for one go. Choose a shorter period or fewer papers.",
    empty_completion: "The AI gave no answer. Try again."
  };
  class Stopped extends Error {}

  /* One question to the AI, whichever way it travels. Stop means now, even if
     the service never answers: a late answer is dropped. */
  function ask(task, payload, files, signal) {
    const answer = send(task, payload, files, signal);
    if (!signal) return answer;
    return Promise.race([answer, new Promise((_, no) => { const stop = () => no(new Stopped()); if (signal.aborted) stop(); else signal.addEventListener("abort", stop, { once: true }); })]);
  }
  async function send(task, payload, files, signal) {
    const c = await connection(true);
    if (c.kind === "none") throw new Error(c.why);
    if (c.kind === "page") return askPage(c.sample, task, payload, files, signal);
    const body = { payload, files: await Promise.all((files || []).map(async f => ({ type: f.type, data: await base64(f.blob) }))) };
    if (signal && signal.aborted) throw new Stopped();
    const res = await ctx.api().ai.task(st().org.id, task, body);
    return res.result;
  }
  async function askPage(sample, task, payload, files, signal) {
    try {
      const opts = { signal, cache: false };
      if (files && files.length) opts.images = files.map(f => f.blob);
      return await sample.json(Tasks.buildText(task, payload), opts);
    } catch (e) {
      if (signal && signal.aborted) throw new Stopped();
      throw new Error(PAGE_ERRORS[e && e.code] || "Claude did not answer. Try again.");
    }
  }

  /* The free project check: the server's open route where there is a server,
     otherwise the reader's own Claude account. No sign-in either way. */
  const served = () => ctx.api() && ctx.api().isEnabled();
  async function screenBy() {
    if (!served()) return (await pageClaude("page")).kind;
    try { return (await ctx.api().screenings.ready()).ready ? "server" : "none"; } catch (e) { return "none"; }
  }
  async function screen(payload, signal) {
    let answer;
    if (served()) answer = (await ctx.api().screenings.ask(payload)).result;
    else { const c = await pageClaude("page"); if (c.kind === "none") throw new Error(c.why); answer = await askPage(c.sample, "screen", payload, null, signal); }
    if (signal && signal.aborted) throw new Stopped();
    return Tasks.cleanScreen(answer, payload);
  }
  const base64 = (blob) => new Promise((ok, no) => { const r = new FileReader(); r.onerror = () => no(new Error("A file could not be opened.")); r.onload = () => ok(String(r.result).split(",")[1] || ""); r.readAsDataURL(blob); });

  /* Work that takes a while: says what it is doing, can be stopped, and keeps
     its result even if the person has moved to another screen. */
  async function work(j, label, fn) {
    if (running.has(j.id)) return;
    const run = { label, detail: "", since: Date.now(), ctl: new AbortController() };
    running.set(j.id, run);
    j.problem = "";
    redraw();
    const tick = setInterval(() => document.querySelectorAll(`[data-clock="${j.id}"]`).forEach(el => { el.textContent = `${Math.round((Date.now() - run.since) / 1000)} s`; }), 1000);
    try { await fn(run); }
    catch (e) {
      if (e instanceof Stopped) log(j, "Stopped", label);
      else { j.problem = e.message || "Something went wrong. Try again."; log(j, "Problem", j.problem); }
    } finally {
      clearInterval(tick);
      running.delete(j.id);
      keep(j);
      redraw();
    }
  }

  /* --------------------------- WHAT VERDA KNOWS --------------------------
     The site's records as numbered lines. Names are left out of health checks:
     the audit needs to know that a check lapsed, not whose. */
  const regimeLabel = (r) => `${r.item}: ${r.inspection}`;
  const paramLabel = (p) => `${p.medium}: ${p.parameter} (${p.unit})`;
  const vocab = () => ({
    parameters: S.monitoringParameters.map(paramLabel), courses: S.trainingCourses.map(c => c.name),
    streams: S.wasteStreamLibrary.map(w => w.stream), checks: ctx.HEALTH_CHECKS,
    hazards: VerdaEHSQ.CHEM_CLASSES, regimes: S.inspectionRegimes.map(regimeLabel)
  });
  const within = (d, from, to) => !!d && d >= from && d <= to;
  const pct = (a, b) => b ? `${Math.round(a / b * 1000) / 10}%` : "not known";

  function gather(client, from, to, budget) {
    const s = st(), mine = (list) => s[list].filter(r => r.client === client), dated = (list, k) => mine(list).filter(r => within(r[k || "date"], from, to)).sort((a, b) => a[k || "date"] < b[k || "date"] ? 1 : -1);
    const inc = dated("incidents"), rd = dated("readings"), waste = dated("waste"), checks = dated("healthChecks"), ncr = dated("ncrs"), training = mine("training");
    const acts = mine("actions"), open = acts.filter(a => a.status !== "Closed"), late = open.filter(a => a.due && a.due < today());
    const hours = mine("workforce").filter(w => periodTouches(w.period, from, to)), sum = (l, k) => l.reduce((a, r) => a + (Number(r[k]) || 0), 0);
    const outside = rd.filter(r => VerdaEHSQ.outside(r.value, limitsOf(r))), kg = sum(waste, "kg"), saved = sum(waste.filter(w => ["Reused", "Recycled", "Composted"].includes(w.route)), "kg");
    const risks = s.risks.filter(r => r.client === client || (!r.client && s.clients.length === 1));
    const expired = ctx.obligations().filter(o => o.site === client && o.days < 0);
    const lines = [];
    const add = (list, rows, text) => rows.forEach(r => lines.push({ list, text: text(r) }));
    add("late", expired.filter(o => o.kind !== "Health check"), o => o.kind === "Monitoring" ? `OUTSIDE LIMIT: ${o.what}, since ${o.due}` : `OVERDUE ${o.kind}: ${o.what}, was due ${o.due}`);
    add("late", expired.filter(o => o.kind === "Health check"), o => `OVERDUE Health check, was due ${o.due}`);
    add("incidents", inc, r => `Incident ${r.date}: ${r.type}, severity ${r.severity}, status ${r.status}${r.daysLost ? `, ${r.daysLost} days lost` : ""}. ${r.desc.replace(/[.\s]+$/, "")}.${r.causeUnderlying ? ` Underlying cause: ${r.causeUnderlying}.` : " Underlying cause not recorded."}`);
    add("readings", rd, r => `Monitoring ${r.date}: ${r.parameter} at ${r.point} was ${r.value} ${r.unit}; ${limitWords(r)}`);
    add("ncrs", ncr, r => `Quality problem ${r.date}: ${r.item}, ${r.severity}, found ${r.stage}, ${r.fate}, status ${r.status}${r.cause ? `, cause: ${r.cause}` : ", cause not recorded"}`);
    add("waste", waste, r => `Waste ${r.date}: ${r.kg} kg of ${r.stream} (${r.class}), ${r.route}, carrier ${r.carrier}, licence ${r.licence || "not recorded"}, disposal certificate ${r.certificate ? "held" : "not recorded"}`);
    add("actions", open, r => `Open action: ${VerdaDuties.discreet(r)}, due ${r.due}, owner ${r.owner || "not named"}, priority ${r.priority}`);
    add("actions", acts.filter(a => a.status === "Closed" && within(a.due, from, to)), r => `Closed action: ${VerdaDuties.discreet(r)}, was due ${r.due}`);
    add("equipment", mine("equipment"), r => { const g = S.inspectionRegimes[r.regime]; return `Equipment ${r.assetId}${g ? ` (${g.item}, ${g.inspection} every ${g.every} ${g.unit})` : ""}: last inspected ${r.last}, certificate ${r.cert || "not recorded"}`; });
    add("training", training, r => `Training: ${r.person}, ${r.course}, completed ${r.completed}, valid until ${r.expires || "not stated"}`);
    add("healthChecks", checks, r => `Health check ${r.date}: ${r.check}, outcome ${r.outcome}${r.next ? `, next due ${r.next}` : ""}`);
    add("chemicals", mine("chemicals"), r => `Chemical: ${r.name} (${r.hazard}), stored at ${r.area}, up to ${r.qty === null ? "an unrecorded amount" : `${r.qty} ${r.unit}`}, safety data sheet ${r.sds ? `dated ${r.sds}` : "not recorded"}`);
    add("risks", risks, r => `Risk: ${r.hazard}, ${r.area || "area not stated"}, likelihood ${r.likelihood}, severity ${r.severity}, score ${r.likelihood * r.severity}, controls: ${r.controls || "none recorded"}`);
    add("permits", mine("permits").filter(p => within(String(p.start).slice(0, 10), from, to)), r => `Permit to work ${String(r.start).slice(0, 10)}: ${r.type}, ${r.work}, status ${r.status}`);
    add("talks", dated("talks"), r => `Toolbox talk ${r.date}: ${r.topic}`);
    add("jsas", dated("jsas"), r => `Job safety analysis ${r.date}: ${r.task}`);
    add("workforce", hours, r => `Hours worked ${r.period}: ${r.hours} hours, ${r.headcount || "unrecorded number of"} people, ${r.employerType}`);
    add("community", ctx.concernRows().filter(c => c.site === client && within(String(c.createdAt).slice(0, 10), from, to)), c => `Community concern ${String(c.createdAt).slice(0, 10)}: status ${c.status}`);
    const facts = [];
    let used = 0;
    for (const l of lines) { const text = l.text.replace(/\s+/g, " ").slice(0, 420); if (used + text.length > budget) break; used += text.length + 8; facts.push({ id: `F${facts.length + 1}`, list: l.list, text }); }
    const left = lines.length - facts.length;
    const sev = S.incidentSeverities.map(x => [x, inc.filter(i => i.severity === x).length]);
    const figures = [
      `Incidents recorded in the period: ${inc.length} (${sev.map(x => `${x[0]} ${x[1]}`).join(", ")})`, `Days lost to injury in the period: ${sum(inc, "daysLost")}`,
      `Hours worked recorded for the period: ${hours.length ? fmtNum(sum(hours, "hours")) : "none recorded"}`,
      `Monitoring results in the period: ${rd.length}, of which ${outside.length} outside the limit entered`,
      `Waste sent away in the period: ${fmtNum(kg)} kg, of which ${pct(saved, kg)} reused, recycled or composted`,
      `Open actions: ${open.length}, of which ${late.length} overdue`, `Training records on file: ${training.length}, of which ${training.filter(t => t.expires && t.expires < today()).length} expired`,
      `Quality problems raised in the period: ${ncr.length}`, `Things overdue for this site today: ${expired.length}`,
      ...(left ? [`${left} further records were left out because there were too many to send`] : [])
    ].map((text, i) => ({ id: `K${i + 1}`, text }));
    return { facts, figures, left, stats: { sev, inc: inc.length, readings: rd.length, outside: outside.length, open: open.length, late: late.length, expired } };
  }
  const limitsOf = (r) => ({ min: r.min ?? null, max: r.max ?? null });
  const limitWords = (r) => { const l = limitsOf(r); return l.min === null && l.max === null ? "no limit recorded" : `limit ${l.min !== null ? `at least ${l.min}` : ""}${l.min !== null && l.max !== null ? " and " : ""}${l.max !== null ? `at most ${l.max}` : ""} ${r.unit}, ${VerdaEHSQ.outside(r.value, l) ? "OUTSIDE" : "within"}`; };
  // Hours are filed against a period typed by hand. One that is not a month is taken as belonging.
  const periodTouches = (p, from, to) => /^\d{4}-\d{2}$/.test(p) ? p >= from.slice(0, 7) && p <= to.slice(0, 7) : true;

  /* --------------------------- FROM PAPER TO ROW ------------------------- */
  const PAST = { incidents: ["date"], readings: ["date"], training: ["completed"], waste: ["date"], healthChecks: ["date"], chemicals: ["sds"], equipment: ["last"], ncrs: ["date"] };
  function problems(rec) {
    const v = rec.values, def = Tasks.REGISTERS[rec.list], out = [], say = (k, text) => out.push({ k, text });
    def.fields.forEach(f => { if (f.req && (v[f.k] === "" || v[f.k] === null || v[f.k] === undefined)) say(f.k, `${f.label} is missing${rec.said && rec.said[f.k] ? `. ${rec.from === "claude" ? "Claude wrote" : "The paper says"} "${rec.said[f.k]}"` : ""}`); });
    (PAST[rec.list] || []).forEach(k => { if (v[k] && v[k] > today()) say(k, `${def.fields.find(f => f.k === k).label} is in the future`); });
    if (rec.list === "readings") {
      if (v.min === "" && v.max === "") say("max", "Enter the limit from your permit. Without one there is nothing to compare with");
      if (v.min !== "" && v.max !== "" && v.min >= v.max) say("min", "The lowest allowed must be below the highest allowed");
    }
    if (rec.list === "waste" && v.stream) {
      const w = S.wasteStreamLibrary.find(x => x.stream === v.stream);
      if (w && ["Hazardous", "Special"].includes(w.class) && !v.licence) say("licence", "This is hazardous waste: the carrier's licence number is needed");
      if (v.expiry && v.date && v.expiry < v.date) say("expiry", "The carrier's licence had expired on that date");
    }
    if (rec.list === "healthChecks" && v.next && v.date && v.next <= v.date) say("next", "The next check must come after this one");
    return out;
  }
  const CLASS_OF = { "Near-miss": "NM", "First aid case": "FAC", "Medical treatment case": "MTC", "Lost-time injury": "LTI", "Occupational illness": "OI" };
  function toRow(rec, client, readFrom) {
    const v = rec.values, n = (x) => x === "" ? null : x, base = { id: uid(rec.list.slice(0, 3)), client, ...(readFrom ? { readFrom } : {}) };
    switch (rec.list) {
      case "incidents": return { ...base, ...v, daysLost: v.daysLost || 0, status: "Open", classification: CLASS_OF[v.type] || "NI", causeImmediate: "", causeUnderlying: "" };
      case "readings": { const p = S.monitoringParameters.find(x => paramLabel(x) === v.what); return { ...base, medium: p.medium, parameter: p.parameter, unit: p.unit, point: v.point, date: v.date, value: v.value, min: n(v.min), max: n(v.max), source: v.source }; }
      case "training": { const c = S.trainingCourses.find(x => x.name === v.course); return { ...base, ...v, employerType: "", expires: c && c.validityMonths ? addMonths(v.completed, c.validityMonths) : "" }; }
      case "waste": return { ...base, ...v, class: S.wasteStreamLibrary.find(x => x.stream === v.stream).class };
      case "equipment": return { ...base, assetId: v.assetId, regime: S.inspectionRegimes.findIndex(r => regimeLabel(r) === v.regime), owner: "", ownerName: v.ownerName, last: v.last, cert: v.cert };
      case "chemicals": return { ...base, ...v, qty: n(v.qty) };
      case "ncrs": return { ...base, ...v, qty: n(v.qty), cost: n(v.cost), ref: uid("q") + Date.now().toString(36), status: "Open", whys: [], cause: "" };
      case "workforce": return { ...base, ...v, headcount: v.headcount || 0, female: v.female || 0 };
      case "actions": return { ...base, ...v, source: "Other", status: "Open", created: today() };
      default: return { ...base, ...v };
    }
  }
  // Registers hold a little more than the form does; this is the form's view of a filed row.
  const asValues = (list, r) => list === "readings" ? { ...r, what: paramLabel(r) } : r;
  const isFiled = (rec, client) => Tasks.isDuplicate(rec.list, rec.values, st()[rec.list].filter(r => r.client === client).map(r => asValues(rec.list, r)));
  const prepare = (rec, client) => {
    const dup = isFiled(rec, client);
    return { ...rec, id: uid("f"), dup, on: !dup && rec.confidence !== "low" && !problems(rec).length };
  };
  const titleOf = (rec) => { const v = rec.values, f = Tasks.REGISTERS[rec.list].fields; return [v.date || v.completed || v.last || v.period || "", v.desc || v.item || v.person || v.name || v.assetId || v.hazard || v.title || v.what || v.stream || (v.hours ? `${fmtNum(v.hours)} hours` : "") || v[f[0].k] || ""].filter((x, i, l) => x && l.indexOf(x) === i).join(", "); };

  /* One found entry: tick it, open it, correct it. */
  function recordCard(rec, seen) {
    const def = Tasks.REGISTERS[rec.list], voc = vocab(), wrong = problems(rec);
    const badge = rec.dup ? statusBadge("Already in the register", "neutral") : wrong.length ? statusBadge("Needs you", "critical") : !rec.file ? statusBadge("Not saved yet", "warning") : rec.confidence === "high" ? statusBadge("Clear", "good") : statusBadge("Check the writing", "warning");
    return `<li class="found" data-rec="${esc(rec.id)}">
      <label class="check"><input type="checkbox" data-on ${rec.on ? "checked" : ""} ${wrong.length ? "disabled" : ""} /><span class="sr-only">Save this ${esc(def.label.toLowerCase())}</span></label>
      <details ${wrong.length && !rec.dup ? "open" : ""}><summary><span>${esc(titleOf(rec) || def.label)}<small>${esc(def.label)}${rec.file ? `. ${esc(rec.file)}, page ${rec.page}` : ""}</small></span>${badge}</summary>
        ${rec.quote ? `<blockquote>${esc(rec.quote)}</blockquote>` : rec.why ? `<p class="muted small">${esc(rec.why)}</p>` : ""}
        ${seen ? `<img class="paper" src="${esc(seen)}" alt="The paper this was read from" loading="lazy" />` : ""}
        ${wrong.length ? `<ul class="calc-invalid">${wrong.map(w => `<li>${esc(w.text)}</li>`).join("")}</ul>` : ""}
        <div class="field-grid entry-form">${def.fields.map(f => {
          const opts = Tasks.optionsFor(f, voc), v = rec.values[f.k] ?? "";
          const input = opts ? `<select data-v="${f.k}"><option value="">Choose</option>${opts.map(o => `<option ${o === v ? "selected" : ""}>${esc(o)}</option>`).join("")}</select>`
            : f.type === "area" ? `<textarea data-v="${f.k}" rows="3">${esc(v)}</textarea>` : `<input data-v="${f.k}" type="${f.type}" ${f.type === "number" ? `step="any"` : ""} value="${esc(String(v))}" />`;
          return `<label class="${f.type === "area" ? "field-wide" : ""} ${wrong.some(w => w.k === f.k) ? "field-bad" : ""}">${esc(f.label)}${f.req ? "" : ` <span class="muted">(optional)</span>`}${input}</label>`;
        }).join("")}</div>${rec.from === "claude" ? `<div class="modal-actions"><button class="btn btn-sm" data-refuse>Don't add<span class="sr-only">: ${esc(titleOf(rec))}</span></button></div>` : ""}</details></li>`;
  }
  /* Changing a field redraws only its own card, so the page never jumps. */
  function wireRecords(root, list, client, seen, changed) {
    root.querySelectorAll("[data-rec]").forEach(el => {
      const rec = list.find(r => r.id === el.dataset.rec);
      const bind = (li) => {
        li.querySelector("[data-on]").addEventListener("change", e => { rec.on = e.target.checked; changed(); });
        li.querySelectorAll("[data-v]").forEach(i => i.addEventListener("change", () => {
          const f = Tasks.REGISTERS[rec.list].fields.find(x => x.k === i.dataset.v);
          rec.values[f.k] = i.value === "" ? "" : Tasks.readValue(f, i.value, vocab()).value;
          rec.dup = isFiled(rec, client);
          rec.on = !problems(rec).length && !rec.dup;
          const next = h(recordCard(rec, seen(rec)));
          next.querySelector("details").open = true;
          li.replaceWith(next); bind(next);
          const again = next.querySelector(`[data-v="${f.k}"]`); if (again) again.focus();
          changed();
        }));
      };
      bind(el);
    });
  }
  function file(records, client, from) {
    const ready = records.filter(r => r.on && !problems(r).length && !isFiled(r, client));
    ready.forEach(r => { ctx.addRow(r.list, toRow(r, client, from(r))); r.on = false; r.filed = true; });
    return ready.length;
  }

  /* ------------------------------- THE STEPS ----------------------------- */
  const STEPS = [["start", "Start"], ["papers", "Papers"], ["check", "Check"], ["audit", "Audit"], ["report", "Report"], ["sign", "Sign"]];
  const stepsOf = (j) => STEPS.filter(([id]) => id === "start" || id === "sign" || (id === "papers" || id === "check" ? j.needs.read : j.needs[id]));
  const go = (j, step) => { j.step = step; keep(j); redraw(true); };
  const after = (j, step) => { const l = stepsOf(j); return l[l.findIndex(x => x[0] === step) + 1][0]; };
  const protocolOf = (j) => S.auditProtocols.find(p => p.id === j.protocolId);
  const itemsOf = (p) => p.sections.flatMap((s, a) => s.items.map((text, b) => ({ id: `${a}-${b}`, section: s.title, text })));
  const standardOf = (j) => S.reportStandards.find(r => r.id === j.standardId);
  const context = (j) => { const c = st().clients.find(x => x.name === j.client) || {}; return { site: j.client, country: (S.countries.find(x => x.id === c.country) || {}).name, industry: c.industry, period: j.period, today: today() }; };
  const budgetFor = async () => (await connection()).kind === "server" ? SERVER_FACTS : PAGE_FACTS;

  function chunks(text, name) {
    const lines = text.split(/\r?\n/), head = /\.csv$/i.test(name) ? lines[0] : "", out = [];
    let cur = "";
    lines.forEach(l => {
      for (let part = l; part !== null;) {
        const bit = part.slice(0, TEXT_CHUNK - head.length - 2);
        if (cur && cur.length + bit.length > TEXT_CHUNK) { out.push(cur); cur = head ? head + "\n" : ""; }
        cur += bit + "\n";
        part = part.length > bit.length ? part.slice(bit.length) : null;
      }
    });
    if (cur.trim()) out.push(cur);
    return out;
  }

  /* Papers go in small groups, so one bad page costs one group and what was
     already read is kept. */
  async function readPapers(j) {
    await work(j, "Reading your papers", async (run) => {
      const c = await connection(true), todo = papersOf(j.id).filter(p => !p.done), groups = [];
      if (c.kind === "none") throw new Error(c.why);
      const pics = todo.filter(p => p.blob), size = Math.max(1, Math.min(c.images || 0, 5));
      if (pics.length && !c.images) throw new Error("This view cannot send photographs. Add the records as text or CSV instead.");
      let group = [], bytes = 0;
      pics.forEach(p => { if (group.length && (group.length >= size || bytes + p.blob.size > 15e6)) { groups.push(group); group = []; bytes = 0; } group.push(p); bytes += p.blob.size; });
      if (group.length) groups.push(group);
      todo.filter(p => p.text).forEach(p => chunks(p.text, p.name).forEach((text, i, all) => groups.push([{ ...p, text, part: all.length > 1 ? `, part ${i + 1}` : "", owner: p, last: i === all.length - 1 }])));
      let found = 0, failed = null;
      for (const [i, g] of groups.entries()) {
        run.detail = groups.length > 1 ? `Group ${i + 1} of ${groups.length}: ${g.map(p => p.name).join(", ").slice(0, 120)}` : g.map(p => p.name).join(", ").slice(0, 120);
        redraw();
        const files = g.map((p, k) => ({ file: k + 1, name: p.name + (p.part || ""), ...(p.text ? { text: p.text } : {}) }));
        try {
          const got = Tasks.cleanRead(await ask("read", { ...context(j), files, vocab: vocab() }, g.filter(p => p.blob), run.ctl.signal), { files, vocab: vocab() });
          got.records.forEach(r => {
            // The same line photographed twice is one record.
            if (j.found.some(x => x.list === r.list && Tasks.isDuplicate(r.list, r.values, [x.values]))) return;
            j.found.push(prepare(r, j.client)); found++;
          });
          j.docs.push(...got.documents);
          j.unreadable.push(...got.unreadable);
          Object.entries(got.site).forEach(([k, v]) => { if (!j.site[k]) j.site[k] = v; });
          g.forEach(p => { if (!p.owner || p.last) (p.owner || p).done = true; (p.owner || p).error = ""; });
          keep(j);
        } catch (e) {
          if (e instanceof Stopped) throw e;
          g.forEach(p => { (p.owner || p).error = e.message; });
          failed = e;
          break;
        }
      }
      if (todo.some(p => p.done)) log(j, "Papers read", `${plural(todo.filter(p => p.done).length, "paper")}, ${plural(found, "entry", "entries")} found`);
      if (failed) throw new Error(`${failed.message} ${j.found.length ? "What was read before that is kept below." : ""}`);
      j.step = "check";
    });
  }

  const blankAudit = (j) => ({ by: "person", summary: "", results: itemsOf(protocolOf(j)).map(i => ({ item: i.id, result: "Not enough evidence", grade: "", evidence: [], note: "" })) });
  async function runAudit(j, run) {
    run.label = "Auditing the records"; run.detail = protocolOf(j).name; redraw();
    const g = gather(j.client, j.from, j.to, await budgetFor()), items = itemsOf(protocolOf(j)), all = [...g.figures, ...g.facts];
    const got = Tasks.cleanAudit(await ask("audit", { ...context(j), facts: all, protocol: protocolOf(j).name, items: items.map(i => ({ id: i.id, text: `${i.section}: ${i.text}` })) }, null, run.ctl.signal), { items, facts: all });
    const cited = new Set(got.results.flatMap(r => r.evidence));
    j.audit = { by: "ai", ...got, facts: Object.fromEntries(all.filter(f => cited.has(f.id)).map(f => [f.id, f.text])) };
    log(j, "Audit drafted", `${got.results.filter(r => r.result !== "Not enough evidence").length} of ${items.length} items settled by the records`);
    keep(j);
  }
  const findingsOf = (j) => { if (!j.audit) return []; const items = itemsOf(protocolOf(j)); return j.audit.results.filter(r => ["Partially conforms", "Does not conform"].includes(r.result)).map(r => ({ ...r, text: items.find(i => i.id === r.item).text, section: items.find(i => i.id === r.item).section })); };
  const sectionsOf = (j) => S[standardOf(j).segmentsKey].map(s => ({ id: s.id, label: s.label, hint: s.hint }));
  async function runReport(j, run) {
    run.label = "Writing the report"; run.detail = standardOf(j).name; redraw();
    const g = gather(j.client, j.from, j.to, await budgetFor()), sections = sectionsOf(j), findings = findingsOf(j).map(f => `${f.grade}: ${f.text}. ${f.note}`);
    const payload = { ...context(j), figures: g.figures, facts: g.facts, findings, sections, language: { sw: "Swahili", fr: "French", pt: "Portuguese", zh: "Simplified Chinese" }[st().lang] };
    j.report = { by: "ai", ...Tasks.cleanReport(await ask("report", payload, null, run.ctl.signal), { ...g, findings, sections, period: j.period, today: today(), site: j.client }) };
    log(j, "Report drafted", standardOf(j).shortName);
    keep(j);
  }

  /* The report a person can finish by hand: the figures, sorted into sections. */
  const NONE = "No records were supplied for this section in this period.";
  function plainReport(j) {
    const g = gather(j.client, j.from, j.to, SERVER_FACTS);
    const wants = (label) => [[/safety|occupational|labou?r|health|accident|ohs/i, ["incidents", "training", "equipment", "healthChecks", "risks", "workforce"]], [/environment|pollution|waste|resource|water|air|noise/i, ["readings", "waste", "chemicals"]],
      [/communit|grievance|stakeholder/i, ["community"]], [/permit|legal|complian/i, ["late"]], [/quality/i, ["ncrs"]], [/action|corrective|non-?conform/i, ["actions"]]].filter(x => x[0].test(label)).flatMap(x => x[1]);
    return { by: "person", summary: g.figures.map(f => `${f.text}.`).join("\n"), summaryStray: [], gaps: [],
      sections: sectionsOf(j).map(s => { const w = wants(s.label), rows = g.facts.filter(f => w.includes(f.list)); return { ...s, stray: [], text: rows.length ? rows.slice(0, 40).map(r => `- ${r.text}`).join("\n") + (rows.length > 40 ? `\n- and ${rows.length - 40} more in Verda` : "") : NONE }; }) };
  }

  /* After the check, Verda carries on by itself to the signature. */
  async function finish(j) {
    if ((await connection(true)).kind === "none") { if (j.needs.audit && !j.audit) j.audit = blankAudit(j); return go(j, j.needs.audit ? "audit" : after(j, "check")); }
    await work(j, "Working", async (run) => {
      if (j.needs.audit) { j.step = "audit"; if (!j.audit) await runAudit(j, run); }
      if (j.needs.report) { j.step = "report"; if (!j.report) await runReport(j, run); }
      j.step = j.needs.audit ? "audit" : after(j, "check");
    });
  }

  /* The signature is what puts the audit, its actions and the report on file. */
  const CLOSE_IN = { "Major non-conformity": 0, "Minor non-conformity": 30, Observation: 90, "Opportunity for improvement": 180 };
  function sign(j, name) {
    const at = today(), made = [];
    if (j.needs.audit && j.audit) {
      const p = protocolOf(j), items = itemsOf(p), rows = j.audit.results.map((r, i) => ({ section: items[i].section, item: items[i].text, result: r.result === "Not enough evidence" ? "" : r.result, grade: r.grade || "", note: [r.result === "Not enough evidence" ? "Not enough evidence in the records." : "", r.note].filter(Boolean).join(" ") }));
      const judged = rows.filter(r => r.result && r.result !== "Not applicable");
      if (judged.length) {
        const rec = ctx.addRow("audits", { id: uid("aud"), protocolId: p.id, protocolName: p.name, client: j.client, auditor: name, date: at, assessed: judged.length, total: rows.length,
          conformance: Math.round(judged.filter(r => r.result === "Conforms").length / judged.length * 100), rows, basis: j.audit.by === "ai" ? "Records only. Drafted by the Verda Assistant, checked and signed by the auditor." : "Records only." });
        j.auditId = rec.id;
        made.push("audit");
      }
      let raised = 0;
      findingsOf(j).forEach(f => {
        const title = `${f.grade}: ${f.text}`;
        if (st().actions.some(a => a.title === title && a.client === j.client && a.status !== "Closed")) return;
        ctx.raiseAction(title, "Audit finding", j.client, addDays(at, CLOSE_IN[f.grade] ?? 30), f.grade === "Major non-conformity" ? "High" : f.grade === "Minor non-conformity" ? "Medium" : "Low", { notes: f.note });
        raised++;
      });
      if (raised) made.push(plural(raised, "action"));
    }
    if (j.needs.report && j.report) {
      const std = standardOf(j), blocks = std.blocks || [{ key: "notes", label: "Notes" }], first = blocks[0].key;
      const parts = [{ id: "summary", label: "Summary", text: j.report.summary }, ...j.report.sections, ...(j.needs.audit ? [{ id: "findings", label: "Audit findings", text: findingsOf(j).map(f => `${f.grade}: ${f.text}. ${f.note}`).join("\n") || "No findings were raised from the records." }] : []),
        ...(j.report.gaps.length ? [{ id: "gaps", label: "What is missing", text: j.report.gaps.join("\n") }] : [])].filter(p => String(p.text).trim());
      const rec = { id: uid("rep"), clientName: j.client, period: j.period, segments: parts.map(p => p.id), standard: std.id, standardName: std.shortName, date: new Date().toISOString(), photoCount: 0,
        jobId: j.id, text: `${std.title}\nClient: ${j.client}\nPeriod: ${j.period}\nSigned by: ${name}\n\n${parts.map(p => `${p.label}\n${p.text}`).join("\n\n")}`,
        full: { standardTitle: std.title, header: { signedBy: name }, headerDefs: [{ key: "signedBy", label: "Signed by" }], blocks, segmentData: Object.fromEntries(parts.map(p => [p.id, { [first]: p.text, inputs: {}, tables: {}, photos: [] }])), sectionLabels: Object.fromEntries(parts.map(p => [p.id, p.label])) } };
      st().reports.push(rec);
      j.reportId = rec.id;
      made.push("report");
    }
    Object.assign(j, { status: "Finished", step: "done", signedBy: name, closedAt: new Date().toISOString(), found: [] });
    papersOf(j.id).forEach(p => p.url && URL.revokeObjectURL(p.url));
    papers.delete(j.id);
    log(j, `Signed by ${name}`, made.length ? `Filed: ${made.join(", ")}` : "");
    keep(j);
    redraw(true);
  }

  /* -------------------------------- SCREENS ------------------------------ */
  function rail(j) {
    const list = stepsOf(j), at = j.step === "done" ? list.length : list.findIndex(x => x[0] === j.step);
    return `<ol class="story-rail" aria-label="Progress">${list.map(([, label], i) => `<li class="${i < at ? "done" : i === at ? "now" : ""}" ${i === at ? `aria-current="step"` : ""}><i>${i < at ? icon("actions") : i + 1}</i><span>${label}</span></li>`).join("")}</ol>`;
  }
  const problemBox = (j) => j.problem ? `<div class="clash" role="alert"><h4>Verda stopped here</h4><p>${esc(j.problem)}</p></div>` : "";
  const working = (j, run) => `<div class="card working" role="status"><div class="working-mark" aria-hidden="true"><i></i><i></i><i></i></div><h2>${esc(run.label)}</h2><p>${esc(run.detail)}</p><p class="muted small">This can take a few minutes. You can use the rest of Verda while it works, but keep this window open. <span data-clock="${j.id}">0 s</span></p><button class="btn" data-stop>Stop</button></div>`;
  const PRICE = S.creditCosts.reportDownload;
  const aiNote = (c) => `Free to use. You pay only to download the report: ${PRICE} credits. ` + (c.kind === "server" || c.join ? "" : c.kind === "page" ? "Verda asks Claude on your own Claude account. Claude will ask your permission the first time." : c.why);
  const lastDay = (ym) => new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5, 7), 0)).toISOString().slice(0, 10);
  const nameSpan = (from, to) => from.slice(8) === "01" && to === lastDay(from.slice(0, 7)) ? from.slice(0, 7) : `${from} to ${to}`;

  function startView(box, c, again) {
    const s = st(), here = ctx.currentClient(), month = today().slice(0, 7), prev = addMonths(`${month}-01`, -1).slice(0, 7);
    const spans = [["This month", `${month}-01`, lastDay(month)], ["Last month", `${prev}-01`, lastDay(prev)], ["Last 3 months", addMonths(`${month}-01`, -2), lastDay(month)], ["This year", `${month.slice(0, 4)}-01-01`, lastDay(month)]];
    const from = again ? again.from : spans[0][1], to = again ? again.to : spans[0][2];
    box.innerHTML = `<div class="card ask-card"><h2>What do you need today?</h2>
      <fieldset class="needs"><legend class="sr-only">Choose one or more</legend>${[["read", "documents", "Read my papers", "Photographs or scans of your forms, books and certificates become records."], ["audit", "audits", "Audit the site's records", "Each checklist item is judged against what is on file."], ["report", "reporting", "Write the report", "Ready to check, sign and send."]]
        .map(([k, ic, t, d]) => `<label class="need"><input type="checkbox" data-need="${k}" ${!again || again.needs[k] ? "checked" : ""}/>${icon(ic)}<span><b>${t}</b><small>${d}</small></span></label>`).join("")}</fieldset>
      <div class="field-grid entry-form">
        <label>Site<select data-site>${s.clients.map(x => `<option ${here && x.name === (again ? again.client : here.name) ? "selected" : ""}>${esc(x.name)}</option>`).join("")}<option value="">A new site</option></select></label>
        <label data-newsite ${s.clients.length ? "hidden" : ""}>Name of the new site<input data-name placeholder="e.g. Kilembe quarry" /></label>
        <label>Period<select data-span>${spans.map((x, i) => `<option value="${i}">${x[0]}</option>`).join("")}<option value="own" ${again ? "selected" : ""}>Choose dates</option></select></label>
        <label data-own ${again ? "" : "hidden"}>From<input type="date" data-from value="${from}" /></label><label data-own ${again ? "" : "hidden"}>To<input type="date" data-to value="${to}" /></label>
        <label data-for="audit">Checklist for the audit<select data-protocol>${S.auditProtocols.map(p => `<option value="${p.id}" ${p.id === (again ? again.protocolId : "legal") ? "selected" : ""}>${esc(p.name)}</option>`).join("")}</select></label>
        <label data-for="report">Kind of report<select data-standard>${S.reportStandards.map(r => `<option value="${r.id}" ${again && again.standardId === r.id ? "selected" : ""}>${esc(r.name)}</option>`).join("")}</select></label></div>
      <p class="calc-invalid" role="alert" data-error hidden></p><button class="btn btn-primary" data-begin>Start</button><p class="muted small">${esc(aiNote(c))}</p></div>`;
    const q = (x) => box.querySelector(x), need = () => Object.fromEntries([...box.querySelectorAll("[data-need]")].map(i => [i.dataset.need, i.checked]));
    const sync = () => { const n = need(); ["audit", "report"].forEach(k => { q(`[data-for="${k}"]`).hidden = !n[k]; }); q("[data-newsite]").hidden = !!q("[data-site]").value; box.querySelectorAll("[data-own]").forEach(e => { e.hidden = q("[data-span]").value !== "own"; }); };
    box.querySelectorAll("[data-need],[data-site],[data-span]").forEach(e => e.addEventListener("change", sync));
    sync();
    q("[data-begin]").addEventListener("click", () => {
      const fail = (m, el) => { const e = q("[data-error]"); e.textContent = m; e.hidden = false; if (el) el.focus(); };
      const needs = need(), span = q("[data-span]").value, a = span === "own" ? q("[data-from]").value : spans[span][1], b = span === "own" ? q("[data-to]").value : spans[span][2];
      if (!needs.read && !needs.audit && !needs.report) return fail("Choose at least one thing for Verda to do.");
      if (!a || !b || a > b) return fail("Check the dates: the first must come before the last.", q("[data-from]"));
      let client = q("[data-site]").value;
      if (!client) {
        client = q("[data-name]").value.trim();
        if (!client) return fail("Give the new site a name.", q("[data-name]"));
        if (s.clients.some(x => x.name.toLowerCase() === client.toLowerCase())) return fail("A site with that name already exists. Choose it from the list.", q("[data-site]"));
        const row = { id: uid("c"), name: client, industry: "", country: s.country, site: "", plan: "", nextVisit: "TBD", permitExpiry: "TBD", status: "Active" };
        s.clients.push(row); ctx.queuePush("clients", row);
      }
      ctx.setCurrentClient(client);
      const j = ctx.addRow("journeys", { id: uid("job"), client, from: a, to: b, period: nameSpan(a, b), title: `${client}, ${nameSpan(a, b)}`, needs, protocolId: q("[data-protocol]").value, standardId: q("[data-standard]").value,
        step: "start", status: "Open", startedAt: new Date().toISOString(), closedAt: "", events: [], docs: [], unreadable: [], site: {}, found: [], filed: 0, audit: null, report: null, problem: "", signedBy: "" });
      log(j, "Job started", [needs.read && "read papers", needs.audit && "audit", needs.report && "report"].filter(Boolean).join(", "));
      st().ui.job = j.id;
      if (needs.read) go(j, "papers"); else { keep(j); finish(j); redraw(true); }
    });
  }

  function papersView(box, j, c) {
    const list = papersOf(j.id);
    box.innerHTML = `${problemBox(j)}<div class="card"><h2>Show me the papers</h2>
      <p>Accident book, training certificates, inspection sheets, laboratory results, waste notes, health cards. Handwriting is fine. Lay the page flat, in good light, one page to a photograph.</p>
      ${c.kind === "none" ? `<div class="clash"><h4>The AI is not connected</h4><p>${esc(c.why)} You can skip this step and type records into the registers.</p></div>`
        : `<div class="paper-add"><label class="btn btn-primary">${icon("documents")}<span>Choose files</span><input type="file" class="sr-only" data-files multiple accept="image/*,.csv,.txt${c.pdf ? ",application/pdf" : ""}" /></label>
          <label class="btn">${icon("drill")}<span>Take a photograph</span><input type="file" class="sr-only" data-files accept="image/*" capture="environment" /></label></div>
          <p class="muted small">Photographs${c.pdf ? ", PDF files" : ""}, CSV or text files. Up to ${MAX_FILES} at a time.${c.pdf ? "" : " PDF files need Verda's own server; here, photograph the pages."}</p>
          <details class="paste"><summary>Or paste text, such as a message from site</summary><textarea rows="4" data-paste aria-label="Text to read"></textarea><button class="btn btn-sm" data-addpaste>Add this text</button></details>`}
      <p class="calc-invalid" role="alert" data-error hidden></p>
      <ul class="paper-list">${list.map(p => `<li>${p.url ? `<img src="${esc(p.url)}" alt="" />` : `<span class="paper-icon">${icon("documents")}</span>`}<span>${esc(p.name)}<small>${p.done ? "Read" : p.error ? esc(p.error) : "Ready"}</small></span>${p.done ? "" : `<button class="btn btn-ghost btn-sm" data-drop="${p.id}" aria-label="Remove ${esc(p.name)}">✕</button>`}</li>`).join("")}</ul>
      <div class="modal-actions">${list.some(p => !p.done) ? `<button class="btn btn-primary" data-read>Read ${plural(list.filter(p => !p.done).length, "paper")}</button>` : ""}
        <button class="btn" data-skip>${j.found.length ? "See what was found" : "Go on without papers"}</button></div>
      <p class="muted small">The papers are sent to Claude to be read. Verda does not keep the pictures, so keep your originals. ${esc(aiNote(c))}</p></div>`;
    const fail = (m) => { const e = box.querySelector("[data-error]"); e.textContent = m; e.hidden = !m; };
    box.querySelectorAll("[data-files]").forEach(i => i.addEventListener("change", async () => {
      const bad = [], files = [...i.files];
      for (const f of files) {
        if (list.length >= MAX_FILES) { bad.push(`Only ${MAX_FILES} at a time. Read these first, then add more.`); break; }
        const p = { id: uid("p"), name: f.name || "Photograph", type: f.type };
        try {
          if (/^image\//.test(f.type)) { p.blob = ctx.dataUrlToBlob(await ctx.compressImage(f, 2000, .86)); p.type = p.blob.type; p.url = URL.createObjectURL(p.blob); }
          else if (f.type === "application/pdf" && c.pdf) { if (f.size > 15e6) throw new Error("is over 15 MB. Split it into smaller files"); p.blob = f; }
          else if (/\.(csv|txt)$/i.test(f.name) || f.type === "text/plain") { if (f.size > 1e6) throw new Error("is too long. Split it into smaller files"); p.text = await f.text(); if (!p.text.trim()) throw new Error("is empty"); }
          else throw new Error(f.type === "application/pdf" ? "is a PDF. Photograph its pages instead" : "cannot be read here. Save it as a photograph, a CSV or a text file");
          list.push(p);
        } catch (e) { bad.push(`${f.name} ${e.message && !/not an image/.test(e.message) && !(e instanceof Event) ? e.message : "could not be opened. Save it as a JPG and add it again"}.`); }
      }
      j.problem = "";
      await redraw();
      if (bad.length) { const e = document.querySelector("[data-job] [data-error]"); if (e) { e.textContent = bad.join(" "); e.hidden = false; } }
    }));
    const on = (q, fn) => { const e = box.querySelector(q); if (e) e.addEventListener("click", fn); };
    on("[data-addpaste]", () => { const text = box.querySelector("[data-paste]").value.trim(); if (!text) return fail("Paste some text first."); list.push({ id: uid("p"), name: `Pasted text ${list.filter(p => p.text).length + 1}`, type: "text/plain", text }); redraw(); });
    box.querySelectorAll("[data-drop]").forEach(b => b.addEventListener("click", () => { const i = list.findIndex(p => p.id === b.dataset.drop); if (list[i].url) URL.revokeObjectURL(list[i].url); list.splice(i, 1); redraw(); }));
    on("[data-read]", () => readPapers(j));
    on("[data-skip]", () => { j.problem = ""; go(j, "check"); });
  }

  const SITE_LABEL = { industry: "Industry", country: "Country", location: "Location", permitExpiry: "Permit expires" };
  function siteChanges(j) {
    const c = st().clients.find(x => x.name === j.client);
    if (!c) return [];
    const given = { ...j.site }, country = given.country && S.countries.find(x => x.name.toLowerCase() === given.country.toLowerCase());
    const now = { industry: c.industry, country: (S.countries.find(x => x.id === c.country) || {}).name, location: c.site, permitExpiry: c.permitExpiry === "TBD" ? "" : c.permitExpiry };
    return Object.keys(SITE_LABEL).filter(k => given[k] && given[k] !== now[k] && (k !== "country" || country) && (k !== "industry" || Tasks.snap(given[k], S.industries.map(i => i.name)))).map(k => ({ k, from: now[k], to: k === "industry" ? Tasks.snap(given[k], S.industries.map(i => i.name)) : given[k] }));
  }
  function applySite(j, keys) {
    const c = st().clients.find(x => x.name === j.client), ch = siteChanges(j).filter(x => keys.includes(x.k));
    ch.forEach(x => { if (x.k === "location") c.site = x.to; else if (x.k === "country") c.country = S.countries.find(y => y.name === x.to || y.name.toLowerCase() === x.to.toLowerCase()).id; else c[x.k] = x.to; });
    if (ch.length && c.serverId && ctx.syncable()) ctx.api().sites.update(st().org.id, c.serverId, { industry: c.industry, location: c.site || null, permitExpiry: c.permitExpiry }).catch(() => { /* the next edit carries it */ });
    return ch.length;
  }

  function checkView(box, j) {
    const seen = (r) => { const p = papersOf(j.id).find(x => x.name === r.file); return p && p.url; }, changes = siteChanges(j);
    const open = j.found.filter(r => !r.filed), order = Object.keys(Tasks.REGISTERS).filter(l => open.some(r => r.list === l));
    const next = after(j, "check"), ready = () => open.filter(r => r.on).length;
    const label = () => { const n = ready(), rest = next === "sign" ? "" : " and do the rest"; return n ? `File ${plural(n, "record")}${rest}` : next === "sign" ? "Go on" : "Do the rest"; };
    box.innerHTML = `${problemBox(j)}<div class="card"><h2>${open.length ? `I found ${plural(open.length, "entry", "entries")}. Are they right?` : "No entries to check"}</h2>
      <p>${open.length ? "Ticked entries go into the registers. Open one to compare it with the paper and correct it." : j.docs.length ? "Nothing on these papers fits a register." : "You can go back and add papers, or go on with what is already on file."}</p>
      ${open.length ? VerdaVisuals.split("Entries found", [["clear", open.filter(r => !r.dup && r.confidence === "high" && !problems(r).length).length, "vz-main"], ["check the writing", open.filter(r => !r.dup && r.confidence !== "high" && !problems(r).length).length, "vz-warnfill"], ["need you", open.filter(r => !r.dup && problems(r).length).length, "vz-bad"], ["already filed", open.filter(r => r.dup).length, "vz-past"]]) : ""}
      ${j.docs.length ? `<details><summary>${plural(j.docs.length, "page")} looked at</summary><ul>${j.docs.map(d => `<li><b>${esc(d.kind)}</b> (${esc(d.file)}, page ${d.page}). ${esc(d.summary)}</li>`).join("")}</ul></details>` : ""}
      ${j.unreadable.length ? `<div class="clash"><h4>I could not read these</h4><ul>${j.unreadable.map(u => `<li>${esc(u.file)}, page ${u.page}: ${esc(u.what)}</li>`).join("")}</ul><p>Photograph them again, or type them in.</p></div>` : ""}
      ${changes.length ? `<fieldset class="checks"><legend>The papers also say this about the site</legend>${changes.map(x => `<label class="check"><input type="checkbox" data-sitefix="${x.k}" checked /><span>${SITE_LABEL[x.k]}: ${esc(x.to)}${x.from ? ` (now ${esc(x.from)})` : ""}</span></label>`).join("")}</fieldset>` : ""}</div>
      ${order.map(l => `<div class="card"><h3>${esc(Tasks.REGISTERS[l].label)} (${open.filter(r => r.list === l).length})</h3><ul class="found-list">${open.filter(r => r.list === l).map(r => recordCard(r, seen(r))).join("")}</ul></div>`).join("")}
      <div class="modal-actions sticky-go"><button class="btn btn-primary" data-file>${esc(label())}</button><button class="btn" data-back>Add papers</button></div>`;
    wireRecords(box, j.found, j.client, seen, () => { box.querySelector("[data-file]").textContent = label(); keep(j); });
    box.querySelector("[data-back]").addEventListener("click", () => go(j, "papers"));
    box.querySelector("[data-file]").addEventListener("click", () => {
      const fixed = applySite(j, [...box.querySelectorAll("[data-sitefix]:checked")].map(i => i.dataset.sitefix));
      const n = file(j.found, j.client, r => `${r.file}, page ${r.page}`);
      j.filed += n; j.site = {};
      j.found = j.found.filter(r => !r.filed);
      log(j, "Records filed", `${plural(n, "record")}${fixed ? ", site details updated" : ""}${j.found.length ? `, ${j.found.length} left out` : ""}`);
      keep(j);
      if (next === "sign") go(j, "sign"); else finish(j);
    });
  }

  const RESULT_MARK = { Conforms: ["good", "vz-main"], "Partially conforms": ["warning", "vz-warnfill"], "Does not conform": ["critical", "vz-bad"], "Not applicable": ["neutral", "vz-past"], "Not enough evidence": ["neutral", "vz-past"] };
  function attention(j) {
    const list = gather(j.client, j.from, j.to, 0).stats.expired;
    return list.length ? `<div class="clash"><h4>Needs attention at this site now (${list.length})</h4><ul>${list.slice(0, 8).map(o => `<li><a href="#/${o.link}">${esc(o.what)}</a>, since ${esc(o.due)}</li>`).join("")}</ul>${list.length > 8 ? `<p>And ${list.length - 8} more on the dashboard.</p>` : ""}</div>` : "";
  }
  function auditView(box, j, c) {
    if (!j.audit) {
      box.innerHTML = `${problemBox(j)}<div class="card"><h2>The audit is not done yet</h2><p>${esc(protocolOf(j).name)}</p><div class="modal-actions">${c.kind !== "none" ? `<button class="btn btn-primary" data-ai>Audit the records</button>` : ""}<button class="btn" data-hand>Answer the checklist myself</button></div></div>`;
      if (c.kind !== "none") box.querySelector("[data-ai]").addEventListener("click", () => finish(j));
      box.querySelector("[data-hand]").addEventListener("click", () => { j.audit = blankAudit(j); j.problem = ""; keep(j); redraw(); });
      return;
    }
    const items = itemsOf(protocolOf(j)), kinds = ["Conforms", "Partially conforms", "Does not conform", "Not enough evidence", "Not applicable"];
    const bar = () => VerdaVisuals.split("Audit results", kinds.map(k => [k.toLowerCase(), j.audit.results.filter(r => r.result === k).length, RESULT_MARK[k][1]]).filter((x, i) => i < 4 || x[1]));
    const rank = { "Does not conform": 0, "Partially conforms": 1, Conforms: 2, "Not enough evidence": 3, "Not applicable": 4 };
    const row = (r) => { const i = items.find(x => x.id === r.item), bad = ["Partially conforms", "Does not conform"].includes(r.result); return `<li class="found" data-item="${r.item}"><details ${bad ? "open" : ""}><summary><span>${esc(i.text)}<small>${esc(i.section)}</small></span>${statusBadge(r.result, RESULT_MARK[r.result][0])}</summary>
      ${r.evidence.length ? `<ul class="evidence">${r.evidence.map(e => `<li>${esc((j.audit.facts || {})[e] || e)}</li>`).join("")}</ul>` : ""}
      <div class="field-grid entry-form"><label>Result<select data-result>${kinds.map(k => `<option ${k === r.result ? "selected" : ""}>${k}</option>`).join("")}</select></label>
      ${bad ? `<label>How serious<select data-grade>${Tasks.GRADES.map(g => `<option ${g === r.grade ? "selected" : ""}>${g}</option>`).join("")}</select></label>` : ""}<label class="field-wide">Note<textarea data-note rows="2">${esc(r.note)}</textarea></label></div></details></li>`; };
    const sorted = [...j.audit.results].sort((a, b) => rank[a.result] - rank[b.result]), open = sorted.filter(r => r.result !== "Not enough evidence"), dark = sorted.filter(r => r.result === "Not enough evidence");
    box.innerHTML = `${problemBox(j)}<div class="card"><h2>${esc(protocolOf(j).name)}</h2><div data-bar>${bar()}</div>${j.audit.summary ? `<p class="lead-text">${esc(j.audit.summary)}</p>` : ""}
      <p class="muted small">${j.audit.by === "ai" ? "Drafted by AI from the records alone. It has not seen the site. Change anything you know to be different." : "Answer what you can. Items left at \"Not enough evidence\" are not scored."}</p></div>${attention(j)}
      ${open.length ? `<div class="card"><h3>Settled by the records (${open.length})</h3><ul class="found-list">${open.map(row).join("")}</ul></div>` : ""}
      ${dark.length ? `<div class="card"><details ${open.length ? "" : "open"}><summary><h3>Not enough evidence (${dark.length})</h3></summary><p>Check these on site or ask for the paper.</p><ul class="found-list">${dark.map(row).join("")}</ul></details></div>` : ""}
      <div class="modal-actions sticky-go"><button class="btn btn-primary" data-next>${j.needs.report ? "Go to the report" : "Go to the signature"}</button>${j.audit.by === "ai" && c.kind !== "none" ? `<button class="btn" data-again>Audit again</button>` : ""}</div>`;
    const wire = (li) => {
      const r = j.audit.results.find(x => x.item === li.dataset.item);
      li.querySelector("[data-result]").addEventListener("change", e => {
        r.result = e.target.value; const bad = ["Partially conforms", "Does not conform"].includes(r.result);
        r.grade = bad ? r.grade || "Observation" : ""; r.changed = true; if (j.report && j.report.by === "ai") j.report.stale = true;
        const next = h(row(r)); next.querySelector("details").open = true; li.replaceWith(next); wire(next); next.querySelector("[data-result]").focus();
        box.querySelector("[data-bar]").innerHTML = bar(); keep(j);
      });
      const g = li.querySelector("[data-grade]"); if (g) g.addEventListener("change", () => { r.grade = g.value; if (j.report && j.report.by === "ai") j.report.stale = true; keep(j); });
      li.querySelector("[data-note]").addEventListener("change", e => { r.note = e.target.value.trim(); keep(j); });
    };
    box.querySelectorAll("[data-item]").forEach(wire);
    box.querySelector("[data-next]").addEventListener("click", () => go(j, after(j, "audit")));
    const again = box.querySelector("[data-again]");
    if (again) again.addEventListener("click", () => { if (confirm("Audit again? Your changes to this audit will be replaced.")) work(j, "Working", run => runAudit(j, run)); });
  }

  function reportView(box, j, c) {
    if (!j.report && c.kind === "none") { j.report = plainReport(j); keep(j); }
    if (!j.report) {
      box.innerHTML = `${problemBox(j)}<div class="card"><h2>The report is not written yet</h2><div class="modal-actions"><button class="btn btn-primary" data-ai>Write the report</button><button class="btn" data-hand>Start from the figures</button></div></div>`;
      box.querySelector("[data-ai]").addEventListener("click", () => work(j, "Working", run => runReport(j, run)));
      box.querySelector("[data-hand]").addEventListener("click", () => { j.report = plainReport(j); j.problem = ""; keep(j); redraw(); });
      return;
    }
    const r = j.report, stray = (l) => l && l.length ? `<p class="calc-invalid">Check ${l.length === 1 ? "this number" : "these numbers"}, not found in the records: ${l.map(n => esc(String(n))).join(", ")}</p>` : "";
    const area = (key, label, text, l) => `<label class="report-part"><b>${esc(label)}</b><textarea data-part="${esc(key)}" rows="${Math.min(14, Math.max(3, Math.ceil(text.length / 95) + text.split("\n").length - 1))}">${esc(text)}</textarea></label>${stray(l)}`;
    const stats = gather(j.client, j.from, j.to, 0).stats;
    const full = r.sections.filter(s => s.text !== NONE), empty = r.sections.filter(s => s.text === NONE);
    box.innerHTML = `${problemBox(j)}${r.stale ? `<div class="clash"><h4>The audit changed after this was written</h4><p>Write the report again, or correct it by hand.</p></div>` : ""}
      <div class="card"><h2>${esc(standardOf(j).name)}</h2><div class="report-visuals">${VerdaVisuals.split("Incidents by severity", stats.sev.map(([k, n], i) => [k.toLowerCase(), n, ["vz-s2", "vz-warnfill", "vz-serious", "vz-bad"][i]]), true)}
        ${VerdaVisuals.split("Monitoring results", [["within the limit", stats.readings - stats.outside, "vz-main"], ["outside", stats.outside, "vz-bad"]], true)}${VerdaVisuals.split("Open actions", [["on time", stats.open - stats.late, "vz-main"], ["overdue", stats.late, "vz-bad"]], true)}</div>
        <p class="muted small">${r.by === "ai" ? "Drafted by AI from the records. Read every line before you sign." : "Filled from the records. Add what you know."}</p></div>
      <div class="card">${area("summary", "Summary", r.summary, r.summaryStray)}${full.map(s => area(s.id, s.label, s.text, s.stray)).join("")}
        ${empty.length ? `<details><summary>${plural(empty.length, "section")} with no records this period</summary>${empty.map(s => area(s.id, s.label, s.text)).join("")}</details>` : ""}${area("gaps", "What is missing", r.gaps.join("\n"))}</div>
      <div class="modal-actions sticky-go"><button class="btn btn-primary" data-next>Go to the signature</button>${j.needs.audit ? `<button class="btn" data-back>Back to the audit</button>` : ""}${c.kind !== "none" ? `<button class="btn" data-again>Write it again</button>` : ""}</div>`;
    box.querySelectorAll("[data-part]").forEach(a => a.addEventListener("input", () => {
      const k = a.dataset.part;
      if (k === "summary") r.summary = a.value; else if (k === "gaps") r.gaps = a.value.split("\n").map(x => x.trim()).filter(Boolean); else r.sections.find(s => s.id === k).text = a.value;
      save();
    }));
    box.querySelector("[data-next]").addEventListener("click", () => go(j, "sign"));
    const on = (q, fn) => { const e = box.querySelector(q); if (e) e.addEventListener("click", fn); };
    on("[data-back]", () => go(j, "audit"));
    on("[data-again]", () => { if (confirm("Write it again? Your changes to this report will be replaced.")) work(j, "Working", run => runReport(j, run)); });
  }

  function signView(box, j) {
    const f = findingsOf(j), dark = j.audit ? j.audit.results.filter(r => r.result === "Not enough evidence").length : 0;
    box.innerHTML = `${problemBox(j)}<div class="card"><h2>Ready to sign</h2><ul class="verdicts">
        ${j.needs.read ? `<li>${plural(j.filed, "record")} filed from your papers${j.found.length ? `. ${j.found.length} left out` : ""}</li>` : ""}
        ${j.needs.audit ? `<li>${j.audit ? `${plural(f.length, "finding")}, each becoming an action with a date. ${dark} of ${j.audit.results.length} items had not enough evidence` : "The audit was not done"}</li>` : ""}
        ${j.needs.report ? `<li>${j.report ? "The report is ready" : "The report was not written"}</li>` : ""}</ul>
      <div class="field-grid entry-form"><label>Your name<input data-name value="${esc((st().user || {}).name || "")}" /></label></div>
      <label class="check"><input type="checkbox" data-read /><span>I have read and checked this work. I take responsibility for it.</span></label>
      <p class="calc-invalid" role="alert" data-error hidden></p>
      <div class="modal-actions"><button class="btn btn-primary" data-sign>Sign and finish</button>${stepsOf(j).length > 2 ? `<button class="btn" data-back>Go back</button>` : ""}</div></div>`;
    box.querySelector("[data-sign]").addEventListener("click", () => {
      const name = box.querySelector("[data-name]").value.trim(), e = box.querySelector("[data-error]");
      e.textContent = !name ? "Enter your name." : !box.querySelector("[data-read]").checked ? "Tick the box once you have read it." : "";
      e.hidden = !e.textContent;
      if (e.hidden) sign(j, name);
    });
    const b = box.querySelector("[data-back]"), l = stepsOf(j);
    if (b) b.addEventListener("click", () => go(j, l[l.length - 2][0]));
  }

  const timeline = (j) => `<ol class="timeline">${j.events.map(e => `<li><time datetime="${esc(e.at)}">${esc(stamp(e.at))}</time><b>${esc(e.what)}</b>${e.detail ? `<span>${esc(e.detail)}</span>` : ""}</li>`).join("")}</ol>`;
  function doneView(box, j) {
    const rep = st().reports.find(r => r.id === j.reportId), aud = st().audits.find(a => a.id === j.auditId);
    box.innerHTML = `<div class="card"><h2>Finished</h2><p>Signed by ${esc(j.signedBy)} on ${esc(j.closedAt.slice(0, 10))}.</p>
      ${j.audit ? VerdaVisuals.split("Audit results", ["Conforms", "Partially conforms", "Does not conform", "Not enough evidence"].map(k => [k.toLowerCase(), j.audit.results.filter(r => r.result === k).length, RESULT_MARK[k][1]])) : ""}
      <div class="modal-actions">${rep ? `<button class="btn btn-primary" data-rep>Download the report${ctx.owes(rep) ? ` (${PRICE} credits)` : ""}</button>` : ""}${aud ? `<button class="btn" data-aud>Download the audit</button>` : ""}
        ${findingsOf(j).length ? `<a class="btn" href="#/actions">See the actions</a>` : ""}<button class="btn" data-again>Start the next period</button></div>
      ${rep && ctx.owes(rep) ? `<p class="muted small">${st().user ? "You pay once for this report. Downloading it again is free." : `Create a free account to download it. You get ${S.freeSignupCredits} credits to start.`}</p>` : ""}
      ${j.reportId && !rep ? `<p class="muted small">The report is kept on the device where it was signed.</p>` : ""}</div>
      ${rep ? `<div class="card"><details><summary><h3>Read the report</h3></summary><div class="report-preview">${ctx.buildReportHtml(rep, true)}</div></details></div>` : ""}<div class="card"><h3>The story of this job</h3>${timeline(j)}</div>`;
    const on = (q, fn) => { const e = box.querySelector(q); if (e) e.addEventListener("click", fn); };
    on("[data-rep]", () => {
      if (!ctx.payForReport(rep)) return;
      if (!j.events.some(e => e.what === "Report downloaded")) { log(j, "Report downloaded"); keep(j); }
      ctx.downloadHtml(`Verda-report-${j.client.replace(/\W+/g, "_")}-${j.period.replace(/\W+/g, "_")}.html`, ctx.buildReportHtml(rep));
      redraw();
    });
    on("[data-aud]", () => ctx.downloadAudit(aud));
    on("[data-again]", () => { const from = addDays(j.to, 1), days = Math.max(27, (new Date(j.to) - new Date(j.from)) / 864e5), full = /^\d{4}-\d{2}$/.test(j.period); template = { ...j, from, to: full ? lastDay(from.slice(0, 7)) : addDays(from, days) }; st().ui.job = ""; redraw(true); });
  }
  let template = null;

  function jobView(box, c) {
    const j = job(st().ui.job);
    if (!j) { startView(box, c, template); template = null; return; }
    box.innerHTML = `<div class="job-head"><h2>${esc(j.title)}</h2><button class="btn btn-ghost btn-sm" data-new>Start another job</button></div>${rail(j)}<div data-step></div>`;
    box.querySelector("[data-new]").addEventListener("click", () => { st().ui.job = ""; save(); redraw(true); });
    const inner = box.querySelector("[data-step]"), run = running.get(j.id);
    if (run) { inner.innerHTML = working(j, run); inner.querySelector("[data-stop]").addEventListener("click", () => run.ctl.abort()); return; }
    ({ start: () => { inner.innerHTML = `${problemBox(j)}<div class="card"><h2>Ready to go on</h2><button class="btn btn-primary" data-go>Continue</button></div>`; inner.querySelector("[data-go]").addEventListener("click", () => j.needs.read ? go(j, "papers") : finish(j)); },
      papers: () => papersView(inner, j, c), check: () => checkView(inner, j), audit: () => auditView(inner, j, c), report: () => reportView(inner, j, c), sign: () => signView(inner, j), done: () => doneView(inner, j) }[j.step] || (() => {}))();
  }

  /* --------------------------------- ASK --------------------------------- */
  const talk = [];
  let asking = null;
  function askView(box, c) {
    const client = ctx.currentClient(), tries = ["What needs my attention this week?", "Which training has expired?", "Write a toolbox talk on dust for tomorrow", "Raise an action to fix the bund wall by Friday"];
    box.innerHTML = `<div class="card chat"><div class="card-top"><h2>Ask about your site</h2>${client ? `<label class="chat-site"><span class="sr-only">Site</span><select data-site>${ctx.clientOptions()}</select></label>` : ""}</div>
      <div class="chat-log" aria-live="polite">${talk.length ? talk.map((t, i) => `<div class="say say-${t.who}">${t.who === "you" ? "" : `<span class="sr-only">Verda: </span>`}<p>${esc(t.text)}</p>
        ${t.evidence && t.evidence.length ? `<details><summary>${plural(t.evidence.length, "record")} behind this</summary><ul class="evidence">${t.evidence.map(e => `<li>${esc(e)}</li>`).join("")}</ul></details>` : ""}
        ${t.proposals && t.proposals.length ? `<ul class="found-list" data-props="${i}">${t.proposals.map(p => p.filed ? `<li class="found"><p>${statusBadge("Saved", "good")} ${esc(titleOf(p))}</p></li>` : recordCard(p)).join("")}</ul>${t.proposals.some(p => !p.filed) ? `<button class="btn btn-sm btn-primary" data-saveprops="${i}">Save what is ticked</button>` : ""}` : ""}</div>`).join("")
        : `<p class="muted">Ask in any language. Verda answers from this site's records and shows which ones it used.</p><div class="chips">${tries.map(x => `<button class="btn btn-sm" data-try>${esc(x)}</button>`).join("")}</div>`}
        ${asking ? `<div class="say say-verda"><p>Thinking <button class="btn btn-ghost btn-sm" data-stop>Stop</button></p></div>` : ""}</div>
      ${c.kind === "none" ? `<div class="clash"><h4>The AI is not connected</h4><p>${esc(c.why)}</p></div>` : `<form class="chat-form"><label class="sr-only" for="chat-q">Your question</label><textarea id="chat-q" rows="2" placeholder="Type your question"></textarea><button class="btn btn-primary" ${asking ? "disabled" : ""}>Ask</button></form>
      <p class="muted small">AI can be wrong. In an emergency, call for help first. ${c.kind === "server" ? "Asking is free." : "Uses your own Claude account."}</p>`}</div>`;
    const form = box.querySelector("form"), site = box.querySelector("[data-site]");
    if (site) site.addEventListener("change", () => { ctx.setCurrentClient(site.value); talk.length = 0; redraw(); });
    box.querySelectorAll("[data-try]").forEach(b => b.addEventListener("click", () => { if (form) { form.querySelector("textarea").value = b.textContent; form.querySelector("textarea").focus(); } }));
    const stop = box.querySelector("[data-stop]"); if (stop) stop.addEventListener("click", () => asking.abort());
    box.querySelectorAll("[data-props]").forEach(ul => wireRecords(ul, talk[ul.dataset.props].proposals, client ? client.name : "", () => "", () => {}));
    box.querySelectorAll("[data-saveprops]").forEach(b => b.addEventListener("click", () => {
      if (!client) return alert("Add a site first. Every record belongs to a site.");
      const n = file(talk[b.dataset.saveprops].proposals, client.name, () => "");
      if (!n) return alert("Nothing is ticked, or something is still missing.");
      redraw();
    }));
    if (!form) return;
    form.querySelector("textarea").addEventListener("keydown", e => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); form.requestSubmit(); } });
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const question = form.querySelector("textarea").value.trim().slice(0, 4000);
      if (!question || asking) return;
      const history = talk.slice(-8).map(t => ({ who: t.who === "you" ? "User" : "Verda", text: t.text.slice(0, 1500) }));
      talk.push({ who: "you", text: question });
      asking = new AbortController();
      redraw();
      try {
        const from = addDays(today(), -365), name = client ? client.name : "", g = client ? gather(name, from, today(), Math.min(await budgetFor(), 60000) - 6000) : { facts: [], figures: [] };
        const base = client ? { ...context({ client: name, period: `${from} to ${today()}` }) } : { today: today() };
        const got = Tasks.cleanAsk(await ask("ask", { ...base, facts: g.facts, figures: g.figures, vocab: vocab(), history, question }, null, asking.signal), { ...g, vocab: vocab() });
        const line = (id) => [...g.facts, ...g.figures].find(x => x.id === id).text;
        talk.push({ who: "verda", text: got.answer || "I have no answer to that.", evidence: got.evidence.map(line), proposals: got.proposals.map(p => prepare(p, name)) });
      } catch (err) { if (!(err instanceof Stopped)) talk.push({ who: "verda", text: err.message }); }
      asking = null;
      await redraw();
      const q = document.getElementById("chat-q"); if (q) q.focus();
    });
    const last = box.querySelector(".chat-log").lastElementChild; if (talk.length && last) last.scrollIntoView({ block: "nearest" });
  }

  /* --------------------------------- PLAN --------------------------------
     What is due becomes tasks with a person and a date. The AI proposes, or
     without it Verda lists one task per duty; either way nothing is saved
     until somebody approves it. The draft is kept, so it can wait. */
  let planning = null, planProblem = "";
  const plan = () => st().ui.plan || null;
  const PLAN_VERB = { Permit: "Renew the permit", Inspection: "Arrange the inspection", Training: "Book refresher training", Insurance: "Get the new insurance certificate",
    "Permit to work": "Close the permit to work", "Health check": "Book the health check", "Safety data sheet": "Get a new safety data sheet", Waste: "Get the disposal certificate",
    Monitoring: "Find the cause and measure again", Quality: "Find the cause", Community: "Answer the community concern" };
  function due30() {
    const taken = new Set(st().actions.filter(a => a.status !== "Closed").flatMap(a => a.covers || []));
    return ctx.obligations().filter(d => d.kind !== "Action" && d.days <= 30 && !taken.has(VerdaDuties.keyOf(d)));
  }
  // A few days' warning, but never a day that has already gone.
  const remindFor = (due) => { const d = addDays(due, -3); return due <= today() ? "" : d > today() ? d : addDays(today(), 1) <= due ? addDays(today(), 1) : ""; };
  const missing = (t) => [!t.title.trim() && "say what to do", !t.due ? "choose a date" : t.due < today() && "choose a date that has not passed", t.remind && t.due && t.remind > t.due && "remind before it is due"].filter(Boolean);
  const keepPlan = (summary, by, tasks) => {
    st().ui.plan = { at: new Date().toISOString(), by, summary, tasks: tasks.map(t => ({ ...t, id: uid("plan") })) };
    save();
  };
  function planByHand() {
    const list = due30().slice(0, 40);
    keepPlan("", "verda", list.map(d => {
      const due = d.days > 0 ? d.due : addDays(today(), 7);
      return { title: `${PLAN_VERB[d.kind] || d.kind}: ${d.what}`.slice(0, 200), site: d.site, due, remind: remindFor(due), owner: "", priority: d.days < 0 ? "High" : "Medium",
        why: `${d.kind}, ${VerdaDuties.dueText(d.days)}.`, covers: [VerdaDuties.keyOf(d)] };
    }));
  }
  async function planByAi(question, signal) {
    const s = st(), t = today(), team = (await ctx.team()).map((m, i) => ({ id: `T${i + 1}`, real: m.id, name: m.name }));
    const cut = (v, n) => String(v || "").replace(/\s+/g, " ").slice(0, n);
    const open = s.actions.filter(a => a.status !== "Closed").sort((a, b) => (a.due || "9") < (b.due || "9") ? -1 : 1);
    // A health check is sent without the person's name: planning it does not need one.
    const rows = due30().slice(0, 150).map((d, i) => ({ id: `D${i + 1}`, site: d.site, key: VerdaDuties.keyOf(d), text: `${d.kind}: ${cut(d.mail || d.what, 240)}${d.site ? `, at ${d.site}` : ""}, ${VerdaDuties.dueText(d.days)} (${d.due})` }));
    const sites = s.clients.map(c => c.name);
    const got = Tasks.cleanPlan(await ask("plan", { today: t, question, sites, team: team.map(({ id, name }) => ({ id, name })), duties: rows.map(({ id, text }) => ({ id, text })),
      actions: open.slice(0, 100).map((a, i) => ({ id: `A${i + 1}`, text: `${cut(VerdaDuties.discreet(a), 240)}${a.client ? `, at ${a.client}` : ""}, owner ${cut(a.owner, 60) || "nobody"}, ${a.due ? VerdaDuties.dueText(daysUntil(a.due)) : "no date"}` })) }, null, signal),
      { today: t, sites, team, duties: rows, open: open.map(a => ({ title: a.title, site: a.client || "" })) });
    keepPlan(got.summary || (got.tasks.length ? "" : "Nothing new to plan."), "ai", got.tasks.map(x => ({ ...x, remind: x.remind || (x.due ? remindFor(x.due) : ""),
      owner: x.owner ? team.find(m => m.id === x.owner).real : "", covers: x.covers.map(id => rows.find(r => r.id === id).key) })));
  }
  function approve(t, team) {
    if (missing(t).length) return false;
    const who = team.find(m => m.id === t.owner);
    ctx.addRow("actions", { id: uid("act"), title: t.title.trim(), source: "Verda plan", client: t.site, owner: who ? who.name : t.ownerName || "", ownerId: who ? who.id : "",
      due: t.due, remindOn: t.remind || "", priority: t.priority, status: "Open", created: today(), covers: t.covers });
    plan().tasks = plan().tasks.filter(x => x !== t);
    plan().done = (plan().done || 0) + 1;
    save();
    return true;
  }
  const planHead = (t) => `<b>${esc(t.title)}${t.site ? `<small>${esc(t.site)}</small>` : ""}</b>${statusBadge(t.priority, t.priority === "High" ? "critical" : t.priority === "Low" ? "good" : "warning")}`;
  async function planView(box, c) {
    const team = await ctx.team(), mail = ctx.syncable(), p = plan(), list = due30(), late = list.filter(d => d.days < 0).length;
    if (tab !== "plan") return;
    const sites = st().clients.map(x => x.name), pick = (list, on, none) => `<option value="">${none}</option>` + list.map(([v, l]) => `<option value="${esc(v)}" ${v === on ? "selected" : ""}>${esc(l)}</option>`).join("");
    const ready = p ? p.tasks.filter(t => !missing(t).length) : [];
    box.innerHTML = `<div class="card"><h2>Plan the work</h2>
      <p>${list.length ? `${plural(list.length, "duty", "duties")} with no task yet: ${late} overdue, ${list.length - late} due in the next 30 days.` : "Everything due in the next 30 days already has a task."} Verda proposes the tasks. You approve each one.</p>
      ${planning ? `<div class="say say-verda" role="status"><p>Planning <button class="btn btn-ghost btn-sm" data-stop>Stop</button></p></div>`
        : c.kind === "none" ? `<p class="muted small">${esc(c.why)} Verda can still list one task for each duty.</p><button class="btn btn-primary" data-hand ${list.length ? "" : "disabled"}>List the tasks</button>`
        : `<form data-plan><label>Anything to add? <span class="muted">You can leave this empty.</span><textarea name="q" rows="2" maxlength="2000" placeholder="For example: give the inspections to Sarah and finish them before the 15th"></textarea></label>
            <button class="btn btn-primary">${p && p.tasks.length ? "Make a new plan" : "Make a plan"}</button></form>
          <p class="muted small">Your duties, open actions, site names and team names go to the AI. ${c.kind === "page" ? "Uses your own Claude account." : "Planning is free."}</p>`}
      ${planProblem ? `<div class="clash" role="alert"><h4>No plan was made</h4><p>${esc(planProblem)}</p></div>` : ""}</div>
      ${p && !planning ? `<div class="card"><h2>${p.tasks.length ? `${plural(p.tasks.length, "task")} waiting for you` : p.done ? "All done" : "Nothing to approve"}</h2>
        ${p.summary ? `<p class="lead-text">${esc(p.summary)}</p>` : ""}
        ${p.done ? `<p>${statusBadge(`${plural(p.done, "task")} approved`, "good")} <a href="#/actions">See the action list</a></p>` : ""}
        ${p.tasks.length ? `<ul class="found-list plan-list">${p.tasks.map(t => { const bad = missing(t); return `<li data-task="${esc(t.id)}">
          <div class="plan-head">${planHead(t)}</div>
          ${t.why ? `<p class="muted small">${esc(t.why)}</p>` : ""}
          <div class="form-row">
            <label>Finish by<input type="date" data-k="due" min="${today()}" value="${esc(t.due)}" /></label>
            ${team.length ? `<label>Who<select data-k="owner">${pick(team.map(m => [m.id, m.name]), t.owner, "Nobody yet")}</select></label>` : `<label>Who<input data-k="ownerName" value="${esc(t.ownerName || "")}" placeholder="Name" /></label>`}
            ${mail ? `<label>Remind on<input type="date" data-k="remind" min="${today()}" value="${esc(t.remind)}" /></label>` : ""}</div>
          <details><summary>Change the wording, site or priority</summary><div class="form-row">
            <label class="field-wide">Task<input data-k="title" maxlength="200" value="${esc(t.title)}" /></label>
            <label>Site<select data-k="site">${pick(sites.map(x => [x, x]), t.site, "No site")}</select></label>
            <label>Priority<select data-k="priority">${["Low", "Medium", "High"].map(x => `<option ${x === t.priority ? "selected" : ""}>${x}</option>`).join("")}</select></label></div></details>
          <p class="calc-invalid" data-bad role="status" ${bad.length ? "" : "hidden"}>Before you approve: ${esc(bad.join(", "))}.</p>
          <div class="modal-actions"><button class="btn btn-sm btn-primary" data-yes ${bad.length ? "disabled" : ""}>Approve<span class="sr-only">: ${esc(t.title)}</span></button><button class="btn btn-sm" data-no>Don't add<span class="sr-only">: ${esc(t.title)}</span></button></div></li>`; }).join("")}</ul>
          <button class="btn btn-primary" data-all ${ready.length > 1 ? "" : "hidden"}>Approve all ${ready.length}</button>
          <p class="muted small">${p.by === "ai" ? "Written by AI: check it. " : ""}${mail ? "If email is connected, whoever you choose is told when you approve, and reminded on the day you set." : "Reminders by email start once Verda is on its server and you are signed in."}</p>` : ""}</div>` : ""}`;
    const go = async (fn) => {
      if (plan() && plan().tasks.length && !confirm("The tasks you have not approved yet will be replaced. Carry on?")) return;
      planning = new AbortController(); planProblem = ""; redraw();
      try { await fn(planning.signal); } catch (e) { if (!(e instanceof Stopped)) planProblem = e.message; }
      planning = null; redraw();
    };
    const form = box.querySelector("[data-plan]"), hand = box.querySelector("[data-hand]"), stop = box.querySelector("[data-stop]"), all = box.querySelector("[data-all]");
    if (form) form.addEventListener("submit", (e) => { e.preventDefault(); if (!planning) go(sig => planByAi(form.elements.q.value.trim(), sig)); });
    if (hand) hand.addEventListener("click", () => go(async () => planByHand()));
    if (stop) stop.addEventListener("click", () => planning && planning.abort());
    if (all) all.addEventListener("click", () => { plan().tasks.slice().forEach(t => approve(t, team)); redraw(); });
    box.querySelectorAll("[data-task]").forEach(li => {
      const t = plan().tasks.find(x => x.id === li.dataset.task);
      li.querySelectorAll("[data-k]").forEach(i => i.addEventListener("change", () => {
        t[i.dataset.k] = i.value; save();
        // Changed in place: drawing the page again would take the cursor out of a half-typed date.
        const bad = missing(t), note = li.querySelector("[data-bad]"), n = plan().tasks.filter(x => !missing(x).length).length;
        li.querySelector(".plan-head").innerHTML = planHead(t);
        note.hidden = !bad.length; note.textContent = `Before you approve: ${bad.join(", ")}.`;
        li.querySelector("[data-yes]").disabled = !!bad.length;
        all.hidden = n < 2; all.textContent = `Approve all ${n}`;
      }));
      li.querySelector("[data-yes]").addEventListener("click", () => { approve(t, team); redraw(); });
      li.querySelector("[data-no]").addEventListener("click", () => { plan().tasks = plan().tasks.filter(x => x !== t); save(); redraw(); });
    });
  }

  /* ------------------------------- HISTORY ------------------------------- */
  function historyView(box) {
    const list = [...st().journeys].sort((a, b) => a.startedAt < b.startedAt ? 1 : -1);
    box.innerHTML = list.length ? `<div class="card"><h2>Every job, from start to end</h2><ul class="job-list">${list.map(j => { const steps = stepsOf(j), at = j.step === "done" ? steps.length : Math.max(0, steps.findIndex(x => x[0] === j.step)); return `<li data-vdel-id="${esc(j.id)}">
        <details><summary><span><b>${esc(j.title)}</b><small>Started ${esc(j.startedAt.slice(0, 10))}${j.closedAt ? `, signed ${esc(j.closedAt.slice(0, 10))} by ${esc(j.signedBy)}` : ""}</small></span>
          <span class="job-steps" role="img" aria-label="${at} of ${steps.length} steps done">${steps.map((x, i) => `<i class="${i < at ? "on" : ""}"></i>`).join("")}</span>${j.closedAt ? statusBadge("Finished", "good") : statusBadge(`At: ${(steps[at] || steps[0])[1]}`, "warning")}</summary>
          ${timeline(j)}<div class="modal-actions"><button class="btn btn-sm btn-primary" data-open="${esc(j.id)}">${j.closedAt ? "Open" : "Carry on"}</button>${ctx.removeBtn(j.title)}</div></details></li>`; }).join("")}</ul></div>`
      : `<div class="card"><h2>No jobs yet</h2><p>Each job you start is kept here, with every step and who signed it.</p></div>`;
    box.querySelectorAll("[data-open]").forEach(b => b.addEventListener("click", () => { st().ui.job = b.dataset.open; save(); tab = "job"; redraw(true); }));
    ctx.wireRemove(box, "journeys", j => `the job "${j.title}" from the history (its records, audit and report stay)`, () => redraw());
  }

  /* -------------------------------- SECTION ------------------------------ */
  let tab = "job";
  /* ------------------------------ INSIDE CLAUDE -------------------------
     What Claude prepared waits here. The server holds the list, so everybody in
     the team sees the same one and an entry can only be decided once. */
  const waiting = new Map();   // corrections survive a change of tab
  const when = (d) => new Date(d).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
  async function claudeView(box, note) {
    const intro = `<h2>Use Verda inside Claude</h2><p>Ask Claude about your sites in your own words. It looks up your records, works out figures with Verda's calculators, and prepares entries for you to approve here.</p>`;
    const tries = `<h3>Things to ask</h3><ul><li>"What is overdue at my sites, and what should I do first?"</li><li>"Write the monthly report for North quarry from Verda's records."</li><li>"Here is our accident book. Prepare the entries in Verda."</li><li>"Is a 5 tonne sling enough for this lift?"</li></ul>`;
    if (!ctx.syncable()) { box.innerHTML = `<div class="card">${intro}<p>This starts once Verda is on its server and you are signed in.</p>${tries}</div>`; return; }
    const org = st().org.id;
    if (!box.querySelector("[data-claude]")) box.innerHTML = `<p class="muted">One moment.</p>`;
    let d;
    try {
      d = await ctx.api().connector.get(org);
      // An entry for a site this device has not heard of yet.
      if (d.waiting.some(p => p.siteId && !st().clients.some(c => c.serverId === p.siteId))) await ctx.syncBoth();
    } catch (err) {
      if (tab !== "claude" || !box.isConnected) return;
      box.innerHTML = `<div class="card">${intro}<p class="calc-invalid" role="alert">${ctx.unreachable(err) ? "Verda did not answer. Check your signal and try again." : esc(err.message)}</p><button class="btn btn-primary">Try again</button></div>`;
      box.querySelector("button").addEventListener("click", () => claudeView(box)); return;
    }
    if (tab !== "claude" || !box.isConnected || !ctx.syncable() || st().org.id !== org) return;
    const look = d.role === "viewer", nameOf = (id) => (st().clients.find(c => c.serverId === id) || {}).name;
    [...waiting.keys()].forEach(id => { if (!d.waiting.some(p => p.id === id)) waiting.delete(id); });
    d.waiting.forEach(p => {
      const client = nameOf(p.siteId); if (!client || !Tasks.REGISTERS[p.list]) return;
      const had = waiting.get(p.id), r = had || { list: p.list, values: Object.fromEntries(Tasks.REGISTERS[p.list].fields.map(f => [f.k, p.fields[f.k] ?? ""])), said: p.said, why: [p.why, `Prepared by ${p.who} with Claude, ${when(p.at)}.`].filter(Boolean).join(" "), from: "claude", confidence: "high" };
      if (had) { had.dup = isFiled(had, client); if (had.dup) had.on = false; }
      else waiting.set(p.id, { ...prepare(r, client), id: p.id, client });
    });
    const recs = [...waiting.values()], sites = [...new Set(recs.map(r => r.client))], ready = () => recs.filter(r => r.on && !problems(r).length), rest = () => recs.filter(r => !r.on);
    const safe = /^https:/.test(d.address);
    box.innerHTML = `<div data-claude>
      ${note ? `<div class="card" role="status"><p>${esc(note)}</p></div>` : ""}
      ${recs.length ? `<div class="card"><h2>${plural(recs.length, "entry", "entries")} from Claude to check</h2><p>${look ? "You can look. A member of the team approves them." : "Open an entry to see or correct it. Only what you save enters your registers."}</p>
        ${sites.map(s => `<h3>${esc(s)}</h3><ul class="found-list" data-site="${esc(s)}">${recs.filter(r => r.client === s).map(r => recordCard(r)).join("")}</ul>`).join("")}
        ${look ? "" : `<div class="modal-actions"><button class="btn btn-primary" data-save></button><button class="btn" data-rest></button></div>`}<p class="calc-invalid" role="alert" data-bad hidden></p></div>` : ""}
      <div class="card">${intro}
        <label>Verda's address for Claude<input readonly value="${esc(d.address)}" data-address /></label><button class="btn btn-sm" data-copy>Copy the address</button>
        ${safe ? "" : `<p class="calc-invalid">This address works only on this computer. Claude needs Verda on a public https address.</p>`}
        <h3>How to add it</h3>
        <ol><li>In Claude, open <strong>Customize</strong>, then <strong>Connectors</strong>.</li><li>Choose <strong>Add</strong>, then <strong>Add custom connector</strong>, and paste the address.</li><li>Press <strong>Connect</strong>. Verda opens and asks for your permission.</li></ol>
        <p class="muted small">On a Team or Enterprise plan, an owner adds it first, in Organization settings under Connectors. Then each person connects.</p>
        ${tries}</div>
      <div class="card"><h2>Connected</h2>${d.connections.length ? `<ul class="link-list">${d.connections.map(c => `<li data-con="${esc(c.id)}"><span><strong>${esc(c.app)}</strong><small>${esc(c.who)}, since ${when(c.since)}. ${c.lastUsed ? `Last used ${when(c.lastUsed)}.` : "Not used yet."} ${c.prepares ? "Reads, and prepares entries." : "Reads only."}</small></span><button class="btn btn-sm" data-end>Disconnect<span class="sr-only"> ${esc(c.app)}, ${esc(c.who)}</span></button></li>`).join("")}</ul>` : `<p>Nobody has connected Claude yet.</p>`}</div></div>`;

    box.querySelector("[data-copy]").addEventListener("click", (e) => ctx.copyText(e.currentTarget, d.address));
    box.querySelectorAll("[data-end]").forEach(b => b.addEventListener("click", async () => {
      if (!confirm("Disconnect? Claude can then no longer look into Verda. You can connect again later.")) return;
      b.disabled = true;
      try { await ctx.api().connector.end(org, b.closest("[data-con]").dataset.con); claudeView(box, "Disconnected."); }
      catch (err) { claudeView(box, err.status === 404 ? "" : "Verda did not answer, so Claude is still connected. Try again."); }
    }));
    if (!recs.length) return;
    if (look) { box.querySelectorAll(".found input, .found select, .found textarea, [data-refuse]").forEach(i => { i.disabled = true; }); return; }
    const save = box.querySelector("[data-save]"), drop = box.querySelector("[data-rest]"), bad = box.querySelector("[data-bad]");
    const label = () => { const n = ready().length, m = rest().length; save.textContent = n ? `Save ${plural(n, "entry", "entries")}` : "Tick what you want to save"; save.disabled = !n; drop.hidden = !m; drop.textContent = `Don't add the ${m === recs.length ? "" : "other "}${m}`; };
    /* One at a time: on a weak line, what went through is saved and the rest waits. */
    const each = async (list, act, said) => {
      let done = 0, gone = 0;
      box.querySelectorAll("button, .found input, .found select, .found textarea").forEach(b => { b.disabled = true; });
      for (const r of list) {
        try { await act(r); waiting.delete(r.id); done++; }
        catch (err) {
          if (err.status === 409) { waiting.delete(r.id); gone++; continue; }
          await claudeView(box, [done ? said(done) : "", ctx.unreachable(err) ? "Verda did not answer, so the rest is still waiting." : err.message].filter(Boolean).join(" ")); return;
        }
      }
      claudeView(box, [done ? said(done) : "", gone ? `${plural(gone, "entry was", "entries were")} already dealt with by somebody else.` : ""].filter(Boolean).join(" "));
    };
    const refuse = (list) => each(list, (r) => ctx.api().connector.refuse(org, r.id), n => `${plural(n, "entry", "entries")} not added.`);
    box.querySelectorAll("[data-site]").forEach(ul => {
      wireRecords(ul, recs, ul.dataset.site, () => "", label);
      ul.addEventListener("click", (e) => { const b = e.target.closest("[data-refuse]"); if (b) refuse([waiting.get(b.closest("[data-rec]").dataset.rec)]); });
    });
    save.addEventListener("click", () => each(ready(), async (r) => {
      const row = toRow(r, r.client), made = await ctx.api().connector.save(org, r.id, { list: r.list, ...ctx.recordBody(r.list, row) });
      // A sync running at the same moment may have brought it down already.
      if (!st()[r.list].some(x => x.serverId === made.id)) { row.serverId = made.id; st()[r.list].push(row); }
      ctx.save();
    }, n => `${plural(n, "entry", "entries")} saved in your registers.`));
    drop.addEventListener("click", () => { const l = rest(); if (confirm(`Leave out ${plural(l.length, "entry", "entries")}? They will be taken off this list.`)) refuse(l); });
    label();
  }

  function render(main) {
    const asked = new URLSearchParams(location.hash.split("?")[1] || "").get("tab");
    if (["job", "plan", "ask", "history", "claude"].includes(asked)) tab = asked;
    const el = h(`<section class="assistant" data-job><div class="page-header"><div class="page-header-text"><h1>${esc(T().assistant)}</h1><p class="muted">Photograph your papers. Verda files them, audits the site and writes the report. You check and sign.</p></div></div>
      <div class="tabs">${[["job", "Do a job"], ["plan", "Plan"], ["ask", "Ask"], ["history", "History"], ["claude", "Claude"]].map(([id, l]) => `<button class="tab-btn" data-tab="${id}">${l}</button>`).join("")}</div><div data-join></div><div data-view><p class="muted">One moment.</p></div></section>`);
    main.appendChild(el);
    let turn = 0;
    redraw = async (top) => {
      if (!el.isConnected) return;
      const mine = ++turn, c = await connection();
      if (mine !== turn || !el.isConnected) return;
      el.querySelectorAll("[data-tab]").forEach(b => b.classList.toggle("active", b.dataset.tab === tab));
      const view = el.querySelector("[data-view]"), join = el.querySelector("[data-join]");
      join.innerHTML = c.join ? `<div class="card"><h2>Create a free account to use the AI</h2><p>Using Verda is free. What you have entered here is kept.</p><div class="modal-actions"><button class="btn btn-primary" data-up>Sign up free</button><button class="btn" data-in>Log in</button></div></div>` : "";
      if (c.join) { join.querySelector("[data-up]").addEventListener("click", () => ctx.openAuthModal("signup")); join.querySelector("[data-in]").addEventListener("click", () => ctx.openAuthModal("login")); }
      ({ job: () => jobView(view, c), plan: () => planView(view, c), ask: () => askView(view, c), history: () => historyView(view), claude: () => claudeView(view) })[tab]();
      if (top === true) { window.scrollTo(0, 0); const t = view.querySelector("h2"); if (t) { t.tabIndex = -1; t.focus({ preventScroll: true }); } }
    };
    el.querySelectorAll("[data-tab]").forEach(b => b.addEventListener("click", () => { tab = b.dataset.tab; redraw(); }));
    redraw();
  }

  /* The dashboard's opening question. */
  function invite() {
    const open = st().journeys.filter(j => !j.closedAt).sort((a, b) => a.startedAt < b.startedAt ? 1 : -1)[0];
    const el = h(`<div class="card invite"><div class="invite-text"><h2>${open ? `Carry on with ${esc(open.title)}?` : "What do you need today?"}</h2><p>${open ? `You stopped at: ${esc((STEPS.find(s => s[0] === open.step) || STEPS[0])[1])}.` : "Show Verda your papers. It files them, audits the site and writes the report. Free to use: you pay only to download the report."}</p></div>
      <div class="modal-actions">${open ? `<button class="btn btn-primary" data-carry>Carry on</button><button class="btn" data-start>Start a new job</button>` : `<button class="btn btn-primary" data-start>Let Verda do it</button><button class="btn" data-ask>Ask a question</button>`}</div></div>`);
    const to = (t, id) => { tab = t; if (id !== undefined) { st().ui.job = id; save(); } location.hash = "#/assistant"; };
    if (ctx.syncable()) ctx.api().connector.get(st().org.id).then(d => {
      if (d.waiting.length && el.isConnected) el.querySelector(".invite-text").appendChild(h(`<p><a href="#/assistant?tab=claude">${plural(d.waiting.length, "entry", "entries")} from Claude ${d.waiting.length === 1 ? "waits" : "wait"} for your approval</a></p>`));
    }).catch(() => { /* no signal: the list is under Claude */ });
    el.querySelector("[data-start]").addEventListener("click", () => to("job", ""));
    if (open) el.querySelector("[data-carry]").addEventListener("click", () => to("job", open.id)); else el.querySelector("[data-ask]").addEventListener("click", () => to("ask"));
    return el;
  }

  return { render, invite, screen, screenBy };
}
