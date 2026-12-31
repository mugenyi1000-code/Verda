/* Verda duties — every dated obligation in every register, worked out once.
   -----------------------------------------------------------------------
   Pure functions. The browser draws the Site Pulse from this list and the
   server writes its reminder emails from it, with an identical copy
   (server/src/lib/duties.cjs, written by tools/build-single-file.js), so an
   email can never disagree with the screen. */
const VerdaDuties = (() => {
  "use strict";
  const DAY = 86400000;
  const iso = (d) => d.toISOString().slice(0, 10);
  const addDays = (date, n) => { const d = new Date(date); d.setUTCDate(d.getUTCDate() + Number(n || 0)); return iso(d); };
  const addMonths = (date, n) => { const d = new Date(date); d.setUTCMonth(d.getUTCMonth() + Number(n)); return iso(d); };
  const daysBetween = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / DAY);

  /* A row another device filed badly loses its own line, never the whole list. */
  const each = (list, fn) => (Array.isArray(list) ? list : []).forEach(row => { try { fn(row); } catch (e) { /* not a row we can date */ } });

  // The newest check for each person and kind of check.
  function latestChecks(checks) {
    const by = new Map();
    each(checks, c => { const k = `${c.client}|${c.person.toLowerCase()}|${c.check}`; if (!by.has(k) || by.get(k).date <= c.date) by.set(k, c); });
    return [...by.values()].filter(c => c.next);
  }
  // Results for the same thing at the same place, oldest first.
  function readingSeries(readings, trend) {
    const by = new Map(), out = [];
    each(readings, r => {
      const k = [r.client, r.medium, r.parameter, r.unit, r.point.toLowerCase()].join("|");
      if (!by.has(k)) by.set(k, []);
      by.get(k).push(r);
    });
    each([...by.values()], rows => {
      rows = rows.map((r, i) => ({ r, i })).sort((a, b) => a.r.date < b.r.date ? -1 : a.r.date > b.r.date ? 1 : a.i - b.i).map(x => x.r);
      const last = rows[rows.length - 1], lim = { min: last.min, max: last.max };
      out.push({ client: last.client, medium: last.medium, parameter: last.parameter, unit: last.unit, point: last.point, rows, last, lim, trend: trend(rows, lim) });
    });
    return out;
  }
  const isHazWaste = (w) => ["Hazardous", "Special"].includes(w.class);

  /* data: the registers, as the app keeps them, plus `concerns`.
     when: { today: "2026-12-31", now: "2026-12-31T07:00" } where the site is.
     need: { regimes, trend }.
     `mail` is what may be said outside the app: a health check never names
     the person. */
  function list(data, when, need) {
    const out = [];
    const add = (kind, link, what, site, due, extra) => {
      const days = due ? daysBetween(when.today, due) : NaN;
      if (Number.isNaN(days)) return;    // "TBD", or never dated
      out.push({ kind, link, what, site: site || "", due, days, ...extra });
    };
    each(data.actions, a => { if (a.status !== "Closed") add("Action", "actions", a.title, a.client, a.due, { ownerId: a.ownerId || "", mail: discreet(a) }); });
    each(data.clients, c => add("Permit", "clients", "Permit renewal", c.name, c.permitExpiry));
    each(data.equipment, e => {
      const r = need.regimes[e.regime];
      if (r && e.last) add("Inspection", "inspections", `${e.assetId} — ${r.inspection}`, e.client, r.unit === "days" ? addDays(e.last, r.every) : addMonths(e.last, r.every));
    });
    /* A refresher replaces the old certificate, so only the latest per person
       and course counts. */
    const latest = new Map();
    each(data.training, t => {
      const k = `${t.person}|${t.course}|${t.client}`;
      if (!latest.has(k) || latest.get(k).expires < t.expires) latest.set(k, t);
    });
    each([...latest.values()], t => add("Training", "training", `${t.person} — ${t.course}`, t.client, t.expires));
    each(data.subcontractors, s => add("Insurance", "clients", `${s.name} — insurance`, s.client, s.insurance));
    each(data.permits, p => { if (p.status === "Live")
      add("Permit to work", "safework", p.end < when.now ? `${p.type}: expired and not closed` : `${p.type}: close out`, p.client, p.end.slice(0, 10)); });
    each(latestChecks(data.healthChecks), c => add("Health check", "health?tab=checks", `${c.person} — ${c.check}`, c.client, c.next, { mail: "One person's health check" }));
    each(data.chemicals, c => { if (c.sds) add("Safety data sheet", "health?tab=chemicals", `${c.name} — ask for a new sheet`, c.client, addMonths(c.sds, 60)); });
    each(data.waste, w => { if (isHazWaste(w) && !w.certificate)
      add("Waste", "health?tab=waste", `${w.stream} — disposal certificate missing`, w.client, addDays(w.date, 30)); });
    each(readingSeries(data.readings, need.trend), s => {
      if (s.trend.state === "heading") add("Monitoring", "health", `${s.parameter} at ${s.point} is heading for its limit`, s.client, s.trend.date);
      if (s.trend.state === "over") add("Monitoring", "health", `${s.parameter} at ${s.point} is outside its limit`, s.client, s.last.date);
    });
    each(data.ncrs, n => { if (n.status !== "Closed" && !n.cause)
      add("Quality", "quality", `${n.item} — find the cause`, n.client, addDays(n.date, 14)); });
    each(data.concerns, c => { if (c.status !== "resolved")
      add("Community", "concerns", c.status === "new" ? "Concern waiting to be acknowledged" : "Concern waiting for an answer",
        c.site, addDays(c.createdAt, c.status === "new" ? 7 : 30)); });
    return out.sort((a, b) => a.days - b.days);
  }
  const dueText = (d) => d < 0 ? `${-d} day${d === -1 ? "" : "s"} overdue` : d === 0 ? "due today" : `in ${d} day${d === 1 ? "" : "s"}`;
  // One duty, the same tomorrow as today: how a plan knows it has been dealt with.
  const keyOf = (d) => [d.kind, d.what, d.site].join("|");

  /* A task made from a health check names the person in its title. Outside
     Verda (an email, an AI, Claude) it goes without. */
  const discreet = (a) => (a.covers || []).some(k => String(k).startsWith("Health check|")) ? "A task about one person's health check" : a.title;

  return { list, dueText, keyOf, discreet, readingSeries, latestChecks, isHazWaste, addDays, addMonths, daysBetween };
})();
if (typeof module !== "undefined") module.exports = VerdaDuties;
