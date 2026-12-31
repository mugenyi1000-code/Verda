#!/usr/bin/env node
/* Build a single self-contained HTML file from app/ — for sharing Verda as one
   file (email, USB stick, an embedded preview) with no server and no separate
   assets. Run:  node tools/build-single-file.js
   Output:      dist/verda-demo.html

   The bundle differs from app/ in three deliberate ways, all because a single
   file has no origin to fetch from:
     1. No service worker registration (there is no sw.js next to it).
     2. No Leaflet/ArcGIS map — an embedded sandbox blocks third-party tiles,
        so the map panel explains that instead of showing a dead grey box.
     3. Example records are pre-seeded so Analytics opens with real charts
        rather than a wall of zeros. Every seeded row is prefixed "Example:". */

const fs = require("fs");
const path = require("path");

const APP = path.join(__dirname, "..", "app");
const OUT_DIR = path.join(__dirname, "..", "dist");
const read = (f) => fs.readFileSync(path.join(APP, f), "utf8");

// Photographs and lettering travel inside the stylesheet: a single file has no folders.
const css = read("styles.css").replace(/url\("\.\/fonts\/([\w-]+)\.woff2"\)/g, (_, name) =>
  `url("data:font/woff2;base64,${fs.readFileSync(path.join(APP, "fonts", name + ".woff2")).toString("base64")}")`).replace(/url\("\.\/img\/([\w-]+)\.webp"\)/g, (_, name) =>
  `url("data:image/webp;base64,${fs.readFileSync(path.join(APP, "img", name + ".webp")).toString("base64")}")`);
let appJs = read("app.js");
const legalJs = read("legal.js");
const dataJs = read("data.js");
const aiJs = read("ai.js");
const ehsqJs = read("ehsq.js");
const dutiesJs = read("duties.js");
const visualsJs = read("visuals.js");
const tasksJs = read("tasks.js");
const assistantJs = read("assistant.js");
// The server asks the AI with the same instructions the browser does.
const LIB = path.join(__dirname, "../server/src/lib");
fs.writeFileSync(path.join(LIB, "tasks.js"), tasksJs);
// And it works out what is due with the same rules, for the reminder emails.
fs.writeFileSync(path.join(LIB, "duties.cjs"), dutiesJs);
fs.writeFileSync(path.join(LIB, "ehsq.cjs"), ehsqJs);
const seed = require("vm").runInNewContext(`${dataJs}\n;VERDA_SEED`, { console });
fs.writeFileSync(path.join(LIB, "regimes.json"),
  JSON.stringify(seed.inspectionRegimes.map(r => ({ inspection: r.inspection, every: r.every, unit: r.unit }))) + "\n");
// What the Claude connector may look up: the same libraries the screens use.
const { HEALTH_CHECKS, CHEM_CLASSES } = require("../app/ehsq.js");
fs.writeFileSync(path.join(LIB, "library.json"), JSON.stringify({
  reviewed: seed.contentReview.compiled, countries: seed.countries, calculators: seed.calculators, auditProtocols: seed.auditProtocols,
  injuryClassifications: seed.injuryClassifications, exposureBase: seed.kpiExposureBase,
  vocab: { parameters: seed.monitoringParameters.map(p => `${p.medium}: ${p.parameter} (${p.unit})`), courses: seed.trainingCatalogue.map(c => c.name),
    streams: seed.wasteStreamLibrary.map(w => w.stream), checks: HEALTH_CHECKS, hazards: CHEM_CLASSES,
    regimes: seed.inspectionRegimes.map(r => `${r.item}: ${r.inspection}`) }
}) + "\n");
const apiJs = read("api.js");
const qrJs = read("qr.js");

// Inlining a file inside <script> means any literal closing tag in it — even in
// a comment — ends the script early and breaks the whole bundle, with a syntax
// error that points nowhere near the cause. Catch it at build time instead.
for (const [name, src] of [["app.js", appJs], ["legal.js", legalJs], ["data.js", dataJs], ["ai.js", aiJs], ["ehsq.js", ehsqJs], ["duties.js", dutiesJs], ["visuals.js", visualsJs], ["tasks.js", tasksJs], ["assistant.js", assistantJs], ["api.js", apiJs], ["qr.js", qrJs]]) {
  if (/<\/script/i.test(src)) {
    console.error(`build: ${name} contains a literal </script, which would end the inlined tag early`);
    process.exit(1);
  }
}

// 1. no service worker in a single-file build
appJs = appJs.replace(
  /if \("serviceWorker" in navigator\) \{[\s\S]*?\n    \}/,
  "/* service worker omitted in the single-file build */"
);

// 2. the map panel explains itself instead of rendering an empty container
appJs = appJs.replace(
  "Map tiles couldn't load — check your internet connection (this pulls a public Leaflet + ArcGIS/Esri basemap over the network).",
  "Site mapping runs on Leaflet with ArcGIS/Esri basemaps. Third-party map tiles are blocked in this embedded preview — run the full app from app/index.html to see the live map."
);

// 3. Example data, so the first look shows the platform working.
//
// Only site-agnostic records are seeded — risks, corrective actions. Incidents
// and training used to be seeded too, but each one is filed against a named
// client, and Verda no longer ships with any client on the books: the register
// is the user's to fill. Seeding a record against a site that does not exist
// would also be a record the app itself now refuses to create.
const seedScript = `
(function seedExampleData() {
  var KEY = "verda_state_v2";
  try { if (localStorage.getItem(KEY)) return; } catch (e) { return; }
  function daysAgo(n) { var d = new Date(); d.setDate(d.getDate() - n); return d.toISOString().slice(0, 10); }
  function daysAhead(n) { var d = new Date(); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); }
  function monthsAgo(n) { var d = new Date(); d.setMonth(d.getMonth() - n); return d.toISOString().slice(0, 10); }
  function monthsAhead(n) { var d = new Date(); d.setMonth(d.getMonth() + n); return d.toISOString().slice(0, 10); }

  var state = {
    risks: [
      { id: "risk_x1", hazard: "Example: unguarded conveyor drive", area: "Packing line", likelihood: 4, severity: 4,
        controls: "Fixed guard, LOTO procedure, pre-start check", owner: "Plant Engineer" },
      { id: "risk_x2", hazard: "Example: silica dust at crusher", area: "Quarry — crushing", likelihood: 4, severity: 3,
        controls: "Water suppression, P3 respirators, exposure monitoring", owner: "Site Manager" },
      { id: "risk_x3", hazard: "Example: working at height on silo access", area: "Silo platform", likelihood: 2, severity: 5,
        controls: "Fixed ladder cage, harness, permit to work", owner: "Safety Officer" },
      { id: "risk_x4", hazard: "Example: effluent pH excursion to drain", area: "Treatment plant", likelihood: 3, severity: 3,
        controls: "Inline pH monitoring, dosing alarm, weekly lab sample", owner: "EHS Manager" },
      { id: "risk_x5", hazard: "Example: manual handling of 25kg sacks", area: "Warehouse", likelihood: 3, severity: 2,
        controls: "Trolleys, two-person lift rule, training", owner: "Warehouse Supervisor" },
      { id: "risk_x6", hazard: "Example: reversing vehicles in yard", area: "Loading yard", likelihood: 2, severity: 2,
        controls: "One-way route, banksman, hi-vis enforcement", owner: "Logistics Lead" }
    ],
    actions: [
      { id: "act_x1", title: "Example: fit interlocked guard to planer feed", source: "Incident", owner: "Plant Engineer",
        due: daysAhead(12), priority: "High", status: "In progress", created: daysAgo(18) },
      { id: "act_x2", title: "Example: retrain packing crew on machine guarding", source: "Audit finding", owner: "Safety Officer",
        due: daysAhead(25), priority: "Medium", status: "Open", created: daysAgo(10) },
      { id: "act_x3", title: "Example: replace worn hydraulic hoses on excavator fleet", source: "Incident", owner: "Workshop Foreman",
        due: daysAgo(6), priority: "High", status: "In progress", created: daysAgo(40) },
      { id: "act_x4", title: "Example: renew effluent discharge permit", source: "Permit condition", owner: "EHS Manager",
        due: daysAhead(45), priority: "Medium", status: "Open", created: daysAgo(20) },
      { id: "act_x5", title: "Example: install dust suppression at secondary crusher", source: "Risk assessment", owner: "Site Manager",
        due: daysAhead(60), priority: "Medium", status: "Open", created: daysAgo(15) },
      { id: "act_x6", title: "Example: close out community grievance on night haulage noise", source: "Community grievance", owner: "Community Liaison",
        due: daysAgo(2), priority: "Medium", status: "In progress", created: daysAgo(30) },
      { id: "act_x7", title: "Example: replace expired first aid kit stock", source: "Inspection", owner: "Safety Officer",
        due: daysAgo(28), priority: "Low", status: "Closed", created: daysAgo(50) },
      { id: "act_x8", title: "Example: update ESMP monitoring log template", source: "Audit finding", owner: "EHS Manager",
        due: daysAgo(35), priority: "Low", status: "Closed", created: daysAgo(60) }
    ]
  };
  try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) { /* preview still works without it */ }
})();
`;

// The page shell is EXTRACTED from app/index.html rather than duplicated here.
// A second copy is how the single-file build silently drifts from the real app:
// a control added to index.html but missing from the bundle makes init() throw
// on a null element and the whole page renders blank.
const indexHtml = read("index.html");
const bodyMatch = indexHtml.match(/<body>([\s\S]*?)<\/body>/);
if (!bodyMatch) {
  console.error("build: could not find <body> in app/index.html");
  process.exit(1);
}
const body = bodyMatch[1]
  // Scripts are inlined further down, so drop the tags that load them.
  .replace(/\n?\s*<script\b[\s\S]*?<\/script>/g, "")
  // The shell's own footer is already accurate for the single-file build, and
  // the claim this used to substitute ("example records are pre-loaded") stopped
  // being true when the client register was emptied. One footer, one truth.
  ;

// Guard against the drift this extraction is meant to prevent: every element
// init() looks up must exist in the shell we are about to ship. Only init() is
// checked — everything else is rendered into the page at runtime, so its ids
// are not expected in the static shell.
const initBody = appJs.slice(appJs.indexOf("function init() {"));
const requiredIds = [...initBody.matchAll(/getElementById\("([\w-]+)"\)/g)].map((m) => m[1]);
const missing = [...new Set(requiredIds)].filter((id) => !body.includes(`id="${id}"`));
if (missing.length) {
  console.error("build: app.js looks up ids that the page shell does not contain:", missing.join(", "));
  process.exit(1);
}


const html = `<!DOCTYPE html>
<meta charset="utf-8" />
<title>Verda EHS Platform</title>
<!-- Without this a phone lays the page out 980px wide and never sees the
     phone layout at all. -->
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
<meta name="theme-color" content="#1f7a4d" />
<!-- Inline, because a single file has nowhere to fetch an icon from. A host
     that supplies its own tab icon simply overrides this. -->
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'%3E%3Crect width='100' height='100' rx='20' fill='%231f7a4d'/%3E%3Ctext x='50' y='68' font-size='55' text-anchor='middle' fill='white' font-family='sans-serif' font-weight='bold'%3EV%3C/text%3E%3C/svg%3E" />
<style>
${css}
</style>
${body}
<script>
/* The API client ships in the bundle too, so the single file has the same
   capabilities as the served app. With no window.VERDA_API set — and the single
   file sets none — isEnabled() is false and everything runs in the browser. */
${apiJs}
</script>
<script>
${qrJs}
</script>
<script>
${dataJs}
</script>
<script>
${ehsqJs}
</script>
<script>
${dutiesJs}
</script>
<script>
${visualsJs}
</script>
<script>
${tasksJs}
</script>
<script>
${aiJs}
</script>
<script>
/* Map stub — the single-file build ships without Leaflet (see header comment). */
const VerdaMap = { init: function () { return null; }, setBasemap: function () {}, setMarkers: function () {} };
</script>
<script>
${seedScript}
</script>
<script>
${assistantJs}
</script>
<script>
${legalJs}
</script>
<script>
${appJs}
</script>
`;

fs.mkdirSync(OUT_DIR, { recursive: true });
const outFile = path.join(OUT_DIR, "verda-demo.html");
fs.writeFileSync(outFile, html);
console.log("Wrote " + outFile + " (" + Math.round(html.length / 1024) + " KB)");
