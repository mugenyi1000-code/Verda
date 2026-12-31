#!/usr/bin/env node
/* Runs the EHSQ rules and calculators against answers worked out by hand or
   taken from the published method.  node tools/check-ehsq.js */
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path");
const E = require("../app/ehsq.js");
const seed = new Function(fs.readFileSync(path.join(__dirname, "../app/data.js"), "utf8") + ";return VERDA_SEED")();

const run = (id, vars, out = 0) => {
  const c = E.calculators.find(x => x.id === id);
  const all = Object.fromEntries(c.inputs.map(i => [i.key, i.default]));
  return E.evalFormula(c.outputs[out].expr, { ...all, ...vars });
};
const near = (got, want, tol = 0.01) => assert.ok(got !== null && Math.abs(got - want) <= tol, `got ${got}, wanted ${want}`);
const KNOWN = [
  ["fall-clearance", { avail: 6 }, 0, 6.25], ["fall-clearance", { avail: 6 }, 1, -0.25],
  ["sling-load", { load: 2, legs: 2, ang: 60, wll: 2 }, 0, 2], ["sling-load", { load: 2, legs: 2, ang: 60, wll: 2 }, 1, 100],
  ["stopping", { kmh: 36, t: 1, mu: 0.5 }, 1, 20.19], ["ladder", { ht: 4 }, 0, 1], ["ladder", { ht: 4 }, 1, 5.15],
  ["extinguishers", { area: 850 }, 0, 5], ["extinguishers", { area: 50 }, 0, 2],
  ["incident-cost", { med: 100, rep: 200, hrs: 10, rate: 20, down: 500, fine: 0 }, 1, 10000],
  ["trench", { dep: 2, base: 1 }, 1, 5],
  ["wbgt-out", { nwb: 25, gl: 40, air: 30 }, 0, 28.5], ["wbgt-in", { nwb: 25, gl: 30 }, 0, 26.5],
  ["niosh-lift", { kg: 23 }, 0, 23], ["niosh-lift", { kg: 23 }, 1, 1], ["niosh-lift", { kg: 10, hd: 50, vh: 25, dt: 75, tw: 45 }, 0, 7.36],
  ["hav", { a: 5, h: 2 }, 0, 2.5], ["hav", { a: 10, h: 1 }, 1, 2],
  ["noise-add", { l1: 90, l2: 90 }, 0, 93.01], ["noise-distance", { l1: 90, r1: 10, r2: 20 }, 0, 83.98],
  ["hearing", { lc: 100, snr: 25 }, 0, 79], ["twa", { c1: 4, t1: 4, c2: 2, t2: 4, lim: 3 }, 0, 3], ["twa", { c1: 4, t1: 4, c2: 2, t2: 4, lim: 3 }, 1, 100],
  ["long-shift", { lim: 100, h: 12 }, 0, 50], ["long-shift", { lim: 100, h: 8 }, 0, 100],
  ["ppm", { ppm: 10, mw: 34 }, 0, 13.91], ["purge", { vol: 100, q: 1000, c0: 100, c1: 10, k: 1 }, 1, 13.82],
  ["lighting", { lux: 300, area: 100, lum: 5000 }, 0, 13],
  ["pollutant-load", { c: 50, q: 200 }, 0, 10], ["river-mix", { qr: 9, cr: 2, qe: 1, ce: 52 }, 0, 7], ["river-mix", { qr: 9, cr: 2, qe: 1, ce: 52 }, 1, 10],
  ["removal", { cin: 200, cout: 50 }, 0, 75], ["pond", { vol: 240, q: 10, area: 100 }, 0, 24], ["runoff", { c: 0.6, i: 60, ha: 6 }, 0, 0.6],
  ["bund", { big: 1000, all: 10000, len: 5, wid: 2 }, 0, 2500], ["bund", { big: 1000, all: 1000, len: 5, wid: 2 }, 1, 0.11],
  ["stack-o2", { c: 100, om: 11.95 }, 0, 200], ["blast", { d: 100, w: 100, k: 1000, b: 1, lim: 100 }, 0, 100], ["blast", { d: 100, w: 1, k: 1000, b: 1, lim: 100 }, 1, 100],
  ["rainwater", { area: 200, mm: 100 }, 0, 16], ["trees", { ha: 0.9, sp: 3, surv: 50 }, 1, 2000],
  ["dpmo", { def: 7, un: 1000, opp: 2 }, 0, 3500], ["rolled-yield", { y1: 95, y2: 95, y3: 95 }, 0, 85.74],
  ["oee", { plan: 420, down: 60, cyc: 60, made: 300, bad: 10 }, 0, 69.05], ["sample-size", { lot: 500 }, 0, 218],
  ["copq", { scrap: 200, rew: 300, sales: 10000 }, 1, 5], ["concrete", { avg: 35, sd: 4, spec: 25 }, 0, 28.44], ["compaction", { wet: 2090, w: 10, mdd: 2000 }, 1, 95]
];
KNOWN.forEach(([id, vars, out, want]) => { try { near(run(id, vars, out), want); } catch (e) { throw new Error(`${id}: ${e.message}`); } });
const tested = new Set(KNOWN.map(k => k[0]));
E.calculators.forEach(c => assert.ok(tested.has(c.id), `${c.id} has no worked example`));
const ids = [...seed.calculators, ...E.calculators].map(c => c.id);
assert.equal(new Set(ids).size, ids.length, "two calculators share an id");
// Older formulas still evaluate through the shared evaluator.
seed.calculators.forEach(c => c.outputs.forEach(o => assert.notEqual(
  E.evalFormula(o.expr, Object.fromEntries(c.inputs.map(i => [i.key, 2]))), undefined, c.id)));
assert.equal(E.evalFormula("alert[1]", {}), null);

const p = (id, type, start, end, more) => ({ id, type, client: "A", status: "Live", start, end, ...more });
const hot = p("1", "Hot work", "2026-01-01T08:00", "2026-01-01T12:00");
assert.equal(E.permitClashes(hot, [p("2", "Line breaking / loss of containment", "2026-01-01T11:00", "2026-01-01T15:00")]).length, 1);
assert.equal(E.permitClashes(hot, [p("2", "Line breaking / loss of containment", "2026-01-01T12:00", "2026-01-01T15:00")]).length, 0, "back to back is not an overlap");
assert.equal(E.permitClashes(hot, [p("2", "Line breaking / loss of containment", "2026-01-01T11:00", "2026-01-01T15:00", { client: "B" })]).length, 0);
assert.equal(E.permitClashes(hot, [p("2", "Blasting", "2026-01-01T09:00", "2026-01-01T09:30", { status: "Closed" })]).length, 0);
assert.equal(E.permitClashes(p("9", "Diving / work over water", "2026-01-01T09:00", "2026-01-01T10:00"), [p("2", "Blasting", "2026-01-01T09:30", "2026-01-01T09:40")]).length, 1);
seed.permitToWorkTypes.forEach(t => assert.ok(["string", "object"].includes(typeof E.permitHazard(t.type))));

assert.deepEqual(E.gasProblems({ o2: 20.9, lel: 0, h2s: 0, co: 5 }), []);
assert.equal(E.gasProblems({ o2: 19.4, lel: 10, h2s: 10, co: 35 }).length, 4);
assert.equal(E.gasProblems({ o2: 20.9, lel: "", h2s: 0, co: 0 }).length, 1, "a blank test must fail");

const H = seed.hazardLibrary, cats = (t) => E.suggestHazards(t, H).map(h => h.category);
assert.ok(cats("Welding a bracket on the roof").includes("Fire & explosion"));
assert.ok(cats("Welding a bracket on the roof").includes("Gravity / work at height"));
assert.ok(cats("Digging a trench by the road").includes("Geotechnical & ground"));
assert.deepEqual(E.suggestHazards("", H), []);
[...new Set(["Hot work", "Confined space entry", "Lifting operations"].map(E.permitHazard))].forEach(c => assert.ok(H.some(h => h.category === c), c));

assert.equal(E.pickTalk([{ category: "Electrical", reason: "x", weight: 3 }, { category: "Chemical", reason: "y", weight: 1 }], H, 3).category, "Electrical");
assert.equal(E.pickTalk([], H, 5).hazards.length, 3);

const pts = (...v) => v.map((value, i) => ({ value, date: `2026-01-${String(1 + i * 7).padStart(2, "0")}` }));
const max50 = { max: 50, min: null };
assert.equal(E.trend(pts(10, 60), max50).state, "over");
const t = E.trend(pts(10, 20, 30, 40), max50);
assert.equal(t.state, "heading"); assert.equal(t.days, 7); assert.equal(t.date, "2026-01-29");
assert.equal(E.trend(pts(10, 11, 10, 11), max50).state, "ok");
assert.equal(E.trend(pts(45, 45, 45, 45), max50).state, "near");
assert.equal(E.trend(pts(8, 7.5, 7, 6.5), { max: 9, min: 6 }).state, "heading", "pH falling towards its lower limit");
assert.equal(E.trend(pts(40, 30, 20, 10), max50).state, "ok", "improving is not a warning");

const ch = (hazard, area = "Store 1") => ({ hazard, area, client: "A" });
assert.equal(E.chemClashes([ch("Acid"), ch("Cyanide or sulphide", "store 1 ")]).length, 1);
assert.equal(E.chemClashes([ch("Acid"), ch("Alkali", "Store 2")]).length, 0);
assert.equal(E.chemClashes([ch("Explosive"), ch("Toxic")]).length, 1);

const s = E.spc([10, 12, 10, 12, 10, 12], 5, 17);
near(s.mean, 11); near(s.sigma, 1.773); near(s.ucl, 16.32); near(s.cp, 1.128); near(s.cpk, 1.128); assert.equal(s.flags.size, 0);
assert.ok(E.spc([1, 2, 3, 4, 5, 6, 7], null, null).flags.size > 0, "a steady climb must be flagged");
assert.equal(E.spc([5, 5, 5, 5, 5], 1, 9).cpk, null, "no variation, no claim");
assert.equal(E.repeats([1, 2, 3].map(d => ({ client: "A", stage: "Final", date: `2026-02-0${d}` })), "2026-02-10").length, 1);
console.log(`EHSQ rules OK: ${E.calculators.length} new calculators, ${KNOWN.length} worked answers`);
