# EEIS Compliance Care Plan — Launch Kit

A ready-to-sell package for converting existing ESIA/ESMP clients into
recurring **compliance care plan** customers. Built on the premise
that any factory, quarry, timber processor, or contractor holding (or
pursuing) a NEMA certificate needs ongoing monitoring to stay compliant
between audits — and EEIS already has the certified expertise and the
client relationship in-house.

## Why this works as fast cash

| | ESIA / ESMP (one-off) | Compliance Care Plan (recurring) |
|---|---|---|
| Sales cycle | Months, competitive tender | Days — pitched at existing contract close |
| Payment | Milestone-based, slow | Fixed monthly/quarterly invoice |
| Delivery | New scoping every time | Repeatable checklist, same team |
| Client acquisition cost | High (new lead) | ~Zero (already-served client) |

## What's in this repo

- **`docs/business-model.md`** — the compliance care plan offer, financial logic, and rollout plan.
- **`docs/hosting.md`** — how to put Verda online, in plain steps; `render.yaml` is the setup it uses.
- **`docs/pricing-tiers.md`** — three fixed-fee packages ready to quote.
- **`docs/exit-strategy.md`** — Verda built backwards from an acquisition: what a $5M and a $10M outcome actually require, who the realistic buyers are and what each pays for, and which value drivers are reachable before a backend exists.
- **`docs/service-scope-checklist.md`** — what a quarterly visit actually covers (effluent/air sampling, waste audit, permit tracking) so delivery stays consistent and billable.
- **`docs/compliance-care-plan-agreement-template.md`** — a short-form service agreement to get a signature fast (not a substitute for legal review).
- **`docs/outreach-emails/`** — two pitch templates for converting an existing ESIA/ESMP client into a compliance care plan: one for just after a certificate is issued, one framed around the next renewal. Client details are `[brackets]`, filled in per client.
- **`tools/build-single-file.js`** — bundles `app/` into `dist/verda-demo.html`, one self-contained file. It extracts the page shell from `app/index.html` rather than keeping its own copy, and fails the build if `init()` looks up an element the shell does not contain.
- **`tools/check-build.js`** — smoke-tests the *built* file in a headless browser: that it renders at all, every section, all six jurisdictions, and the reporting screen. Run it after every build — passing against `app/` is not evidence the bundle works.
- **`tools/check-screening.js`** — the free project check as a conversation, with a stand-in AI, a misbehaving one, and none. The AI only picks out facts; the result always comes from the rules.
- **`tools/check-plan.js`** — planning and reminders in a browser: tasks proposed by a stand-in AI, or by Verda alone, are corrected, approved and refused; nothing is saved before that; reminder settings and the link that stops them.
- **`tools/check-trust.js`** — holds the app to its own policies (`app/legal.js`): no outside company is contacted before the visitor agrees, no unreviewed package, no invented reviews or ratings. Background: `docs/third-party-audit.md`.
- **`tools/check-contrast.js`** — measures every piece of text as drawn, photographs included, on every page in all four themes (WCAG AA). `WIDTH=390` checks a phone.
- **`tools/check-ehsq.js`** — runs the safety, health, environment and quality rules and all 36 calculators in `app/ehsq.js` against answers worked out by hand. A calculator with no worked example fails the check.
- **`tools/check-tasks.js`** — checks the assistant's rules (what it may file, what it must refuse) and that every calculator can draw its picture.
- **Reminders** — `app/duties.js` works out everything that is due, in the browser and on the server alike. The server emails it to whoever asked (every morning or every Monday), tells a person about a task given to them, and reminds them on the day chosen. `server/src/lib/reminders.js`; needs `MAIL_DRIVER`.
- **Verda inside Claude** — the server is also a connector (MCP) for Claude. A person adds the address once, signs in to Verda and gives permission; Claude can then look up what is due, records, safety figures, reports, country rules and checklists, and run all 51 calculators. It cannot write to a register: entries it prepares wait under **Verda Assistant > Claude** until somebody in the team approves them. Health checks go out without the name or the result. `server/src/lib/connector.js` (what it can do), `connections.js` (who may), checked by `tools/check-connector.js`.
- **Verda Assistant** — one job from start to end: choose the site and period, photograph the papers, check what was read, audit, report, sign. AI drafts; code validates every value, and nothing is filed until a person confirms it. Answers cite the records behind them, a number in a report that is not in the records is flagged, and every job stays in History. With no AI connected the same steps work by hand. Rules live in `app/tasks.js` (copied to the server by the build), screens in `app/assistant.js`.
- **Live visuals** (`app/visuals.js`) — each calculator, the risk form, monitoring results and waste draw a picture that moves as numbers are typed, with sliders and draggable charts.
- **Permits & Safe Work** — permits to work that need every control confirmed, refuse confined-space entry on a bad or missing gas test, warn when two jobs clash in time at one site, and stay on Site Pulse until closed; job safety analysis that suggests hazards from the steps as typed; and a toolbox talk chosen from what is happening on the site.
- **Health & Environment** — monitoring results against limits the user enters, with a forecast of when a rising result will cross; health checks with due dates (no diagnoses); a chemical register that spots products that must not share a store; and a waste log that chases missing disposal certificates.
- **Quality** — problem reports with five whys, a cause, a linked action and repeat detection; and control charts with capability (Cpk) in plain words.
- **`server/`** — the backend: Node 22, Fastify, PostgreSQL, five runtime dependencies. Real accounts, organisations with roles, tenant-isolated data, an immutable report history, an audit log, evidence-photograph storage, two-way sync, password reset and read-only share links for regulators, and a server-side Claude proxy so the API key never reaches a browser.. See `server/README.md`.
- **The app works with or without it.** Set `window.VERDA_API` before `app.js` loads and sign-up, log-in, the client register, incidents, risks, actions, training, equipment, sub-contractors, workforce hours, AI section drafting and the screening tool all go through the server; (the server gives out the app itself and does this for you); leave it unset and everything runs in the browser exactly as before. Rows entered while the server is unreachable queue locally and push on the next sign-in, and changes made on another device — deletions included — come back down, so the register reads the same in the pit and in the office.
- **Evidence photographs go somewhere that survives a cleared cache.** A generated report and its photographs upload with one button, as an immutable revision. Until that happens they live in this browser's storage, which is a few megabytes in total and empties the day someone clears it.
- **A regulator or a lender can read a report without an account.** One link, one report, an expiry, revocable, every open recorded — because the alternative is an email attachment that is three revisions out of date. `server/README.md` has the table of what maps to what, and what is still browser-only.
- **Free tools (no account):** a **project screening tool** that tells anyone with a project which environmental submission it needs and why, a **monitor directory** it routes them to, and **calculators and converters** open to everyone. See below.
- **`docs/design-system.md`** — the design system written out: the four theme palettes, the type ramp, component anatomy and the rules behind them. Written to be handed to a designer or pasted into a prompt-driven builder.
- **`design/`** — a generator for eight hi-fi artboards (dashboard, ESSR builder, analytics, inspections, audits, workflow run, phone field-capture, and the system sheet), matched value-for-value to `app/styles.css`. `node design/build-artboards.mjs`.
- **`app/`** — **Verda**, a static (no-backend) web app that runs the whole compliance care plan offer day-to-day. Open `app/index.html` in a browser. See below for what it does.

## Fastest path to first invoice

1. Open `docs/pricing-tiers.md`, pick the tier that fits each client's risk category.
2. Send the matching email from `docs/outreach-emails/` at the next contract close or check-in call.
3. On verbal yes, send `docs/compliance-care-plan-agreement-template.md` for signature (same day).
4. Add the client in Verda (`app/index.html` → Clients & Compliance Care Plans) and set their first visit date.
5. Invoice on signature, not on delivery — the compliance care plan model is prepaid or billed at period start.

## Verda — the app

**Verda** ("VER-da") is the platform name: a 5-letter, easy-to-say brand for
the tool EEIS staff and clients actually use, distinct from the "Verda
Reporting" document it produces. It's a single static app — open
`app/index.html` in any browser, or serve the `app/` folder from any static
host. All data is stored locally in the browser (`localStorage`); there is
no server yet.

It covers **21 sectors across five groups** — industrial and manufacturing;
**mining and minerals**; energy, resources and construction; services and
commerce; and public, health and agriculture — each with its own compliance
checklist, **423 checklist items in total**.

Mining is covered in depth rather than as a footnote: **large-scale mining**
(tailings governance and the Global Industry Standard on Tailings Management,
acid rock drainage, pit slope and underground ventilation, blast vibration,
occupational hygiene, closure liability and financial assurance),
**artisanal and small-scale mining** (formalisation, child-labour controls,
mercury and the Minamata Convention, OECD due diligence and chain-of-custody
for 3TG and cobalt), **mineral processing, smelting and refining**, and
**quarrying and aggregates**.

**Six jurisdictions: Uganda, Kenya, Tanzania, Rwanda, DR Congo and Zambia.** A
jurisdiction selector in the top bar drives a per-country regulatory register
— the regulators and what each one actually regulates, the principal
instruments with their citations, and the permits and approvals with their
issuing authority and when they are needed. DR Congo is carried in French
where submissions are made in French. Every entry carries a compiled date, a
review-due date and an explicit instruction to verify against current law; it
is a practitioner's starting register, not legal advice.

A **Where to apply** tab carries the actual e-permitting portals — NEMA's
ELMIS for Uganda, NEMA-on-eCitizen for Kenya, NEMC's Projects Management
System for Tanzania, CAMI for DR Congo, ZEMA via ZamPass for Zambia, plus the
water and mining cadastre portals for each — 27 links in all, each saying what
you do there, with a downloadable copy and the month it was checked. Where no
official site could be confirmed the entry says so rather than offering a
plausible guess: a wrong portal is how application fees get paid to the wrong
party.

See `docs/competitive-benchmark.md` for how Verda's module coverage compares
with established EHS platforms and what is still on the roadmap.

Organized into three groups (Monitor / Manage / Grow), each with its own
sub-sections in the sidebar:

**Monitor — what's happening on site**
- **Dashboard** — the six capability pillars Verda covers (Safety, Health &
  Wellbeing, Environment, People & Community, Biodiversity & ESG,
  Governance & Compliance), every sector as a one-click entry point, plus
  headline counts, upcoming visits and quick actions.
- **Analytics** — **automatic KPIs, nothing typed in.** LTIFR, TRIFR, AIFR,
  severity rate, near-miss reporting rate and the near-miss:injury ratio, each
  calculated from the incident classification and the hours register, per
  million hours worked (the ILO convention — stated on screen, because OSHA's
  200,000-hour base gives a number five times smaller for identical
  performance). **Every rate splits your own workforce from your
  sub-contractors**, because a site-wide figure hides the group most often
  getting hurt. With no hours recorded a rate shows a dash, never a zero that
  reads like good news. An expandable panel gives every formula and its source
  register. Plus incidents by classification and by employer, actions by
  status and the risk profile — inline SVG, working offline, with a data table
  under each chart.
- **Incidents** — report and classify incidents and near-misses by type and
  severity, track investigation status, and raise a corrective action
  straight from any record.
- **Risk Register** — pick from a **124-hazard library** across 18 energy and
  exposure categories (mechanical, electrical, gravity, chemical, confined
  space, geotechnical, psychosocial, community and more) and the controls
  normally expected come with it — then a 5×5 likelihood × severity matrix with automatic
  scoring and banding (Low/Medium/High/Critical), controls and owner per
  hazard, and a live matrix heatmap.
- **Audits** — **13 audit protocols, 246 items**, beyond the 21 sector
  checklists and your own ESMP commitments: ISO 45001 and ISO 14001 management
  system audits structured on the Annex SL clauses the standards share, legal
  compliance, sub-contractor, workers' accommodation, tailings facility (built
  on the Global Industry Standard on Tailings Management), emergency
  preparedness, waste, permit-to-work system, camp hygiene and food safety,
  pre-mobilisation readiness, closure and demobilisation readiness, and
  behavioural safety observation. Conformance scores live as you assess;
  the grade field unlocks only on a non-conformance and defaults sensibly;
  and **every finding becomes a corrective action dated from its grade's own
  closure target** — an audit whose findings have no owner and no date is an
  audit that changed nothing.
- **Inspections & Calculations** — an **equipment and machine register** whose
  next-due date is calculated from the last inspection and the statutory
  interval, sorted by what lapses first, with overdue examinations flagged
  (a lapsed statutory examination usually means the item may not lawfully be
  used). Backed by **91 inspection requirements** across lifting equipment,
  pressure systems, electrical, fire safety, access and fall protection,
  vehicles and mobile plant, machinery, monitoring and detection, welfare and
  emergency, and mining and heavy industry — each with its interval, who must
  do it, and the basis for the requirement.

  Plus **51 live calculators**, searchable by word or topic: quantity in, the figure a standard or permit
  asks for out, updating as you type. Fuel and electricity to CO₂e, emissions
  intensity, waste volume to mass and diversion rate, abstraction against a
  permitted daily limit, water per person per day, any monitoring result
  against its limit, daily noise exposure (LEX,8h with the 3 dB exchange
  rate), welfare provision and first-aider numbers from headcount, PPE stock
  from replacement rate, underground ventilation from diesel fleet power,
  stockpile volume to wet and dry tonnes, and injury frequency rates. Every
  factor is shown and editable, every calculator states its basis, and where
  a factor depends on your permit, your grid or your national regulation
  Verda asks for it rather than supplying a default that would look
  authoritative and be wrong.
- **Records** — PPE, Environment, Community and CSR records with a photo
  gallery.
- **Maps & Site Visits — sensitive-area screening.** Verda **does not ship
  wetland boundaries and will not**: national wetland layers are held by the
  agencies that survey them, are large, licensed and revised, and a
  plausible-looking polygon shipped in an app is worse than none — someone
  screens a site against it, reads "no wetland here", and clears works that
  needed a permit. Instead Verda names where the authoritative layer comes
  from for each country (plus Ramsar RSIS, Global Mangrove Watch, GLWD,
  WorldCover and the WDPA), lets you **load the layer you obtained** as
  GeoJSON, and **screens every coordinate the platform holds against it** —
  client sites, ToR study areas, ESIA sampling points, receptors and
  monitoring points — reporting inside / within-buffer / outside with a
  distance, and downloading as a screening record.
- **Maps & Site Visits** — client sites on a real ArcGIS/Esri basemap
  (via Leaflet), colour-matched to the active theme, plus a Matterport
  embed slot for virtual walkthroughs.

**Manage — the programmes and deliverables**
- **Actions (CAPA)** — one tracker for every corrective/preventive action
  whatever raised it, with owner, due date, priority and overdue flagging.
- **Verda Reporting** — the monthly/quarterly report, renamed from the old
  "ESSR" label. Choose the reporting standard: **Verda modular segments**
  (Safety, Security, Environment, GHG, Community, Permitting); the
  **IFC Performance Standards** (PS1–PS8), the framework lenders and
  international clients most often require alongside national reporting;
  or the full **ESSR** (Environmental & Social Self-Monitoring Report), the
  23-section monthly format a contractor submits to its lender, the
  independent E&S consultant, the Employer and the Engineer — labour
  statistics, H&S statistics, site clinic, security, accommodation,
  traffic, water and energy, community health & safety, waste, wastewater,
  biodiversity, restoration, community development, cultural heritage,
  stakeholder engagement, influx, demobilisation and the statutory permit
  register. Whichever is chosen, each section can be added or omitted per
  report; "Generate with AI Assist" drafts the narrative and the report
  downloads as a real file.

  **Every section of every format takes structured input — tables, figures,
  charts and photographs, not just prose.** 51 data tables across the three
  formats (267 columns) with add/remove rows and starter rows where the format
  expects fixed line items; numeric columns plot automatically as inline SVG
  bar charts with a legend, direct value labels and a data-table view under
  each; and each section has a drag-and-drop photo area (drop, click or paste;
  images are downscaled in the browser and never leave the device). Reports
  download two ways: `.txt` with the tables rendered as fixed-width text, or a
  standalone `.html` file carrying the tables, charts and photographs, styled
  to print cleanly.

  **Running totals carry forward.** Lender-facing formats ask for two figures
  on every line — this period and the total to date. Verda owns the series:
  the previous report for the same client and format supplies the opening
  balance, and the new total is computed rather than re-typed (locked, with
  the source period on hover). On a client's first report you set the opening
  balances yourself. See `docs/exit-strategy.md` for why this mechanism, and
  not the module count, is where the enterprise value sits.

  **Guided mode**, on by default, explains in plain English what each section
  is for, how to fill it, and shows example wording — enough that someone who
  has never written a compliance report can work through one. A four-step
  card explains the flow, a progress line tracks how many selected sections
  have content, and the example wording is guidance to read, never text the
  app inserts on your behalf.

  ESSR sections also take summary figures: each one asks for
  the figures its KPI table actually needs (man-hours, LTIs, toolbox talks,
  PPE issued, m³ of water abstracted, kWh and kg/day CO₂, waste by stream,
  grievances received and closed, permits acquired vs. pending — 119 fields
  in all) alongside three narrative boxes the format requires: monthly
  updates, cumulative KPI reporting, and a management comment. The draft
  prints the returns as an aligned block above each narrative, and follows
  the ESSR convention of reporting "no change" explicitly rather than
  leaving a section blank.
- **Terms of Reference** and **ESIA Reporting** — **two separate documents,
  because that is what they are.** The ToR is the scoping document approved
  before fieldwork starts: 12 sections covering objectives, study area, scope
  of work, methodology and baseline studies required, stakeholder
  requirements, deliverables, team, programme and QA. The ESIA is the
  assessment itself: 11 sections from baseline through impacts, alternatives,
  the ESMP and the monitoring plan. Each has its own screen, its own saved
  documents and its own draft; a switch at the top moves between them.

  Both take the same structured input as Verda Reporting — **28 data tables**
  with add/remove rows, automatic charts, per-section drag-and-drop figures
  and photographs, guided mode, and .txt plus standalone .html downloads.
  ESIA impacts are scored before and after mitigation so the chart shows what
  each measure actually buys.

  **Coordinates are linked to the map.** Six tables take latitude and
  longitude — study area boundary, proposed and actual sampling points,
  sensitive receptors, consultation locations and monitoring points. Each row
  has a **Map** button offering four ways to capture a point: click the Esri
  basemap, take the device's GPS, use the client's saved site location, or
  type it in. Values are range-validated and flagged when wrong, and every
  coordinate table plots its points as an inline SVG that needs **no tiles and
  no network** — the basemap is better when it loads, but a plot that vanishes
  without a connection is useless at a quarry with no signal.
- **Training & Competency** — a **95-course catalogue** across induction,
  emergency, high-risk work, plant, chemical and health, mining, environment,
  management systems, social and sector-specific streams. Each carries its
  validity period, so choosing a course sets the refresher date itself;
  records track role and employer and show Valid / Expiring soon / Expired.
- **Clients, Sub-contractors & Workforce** — care plans, a **sub-contractor
  register** (scope, pre-qualification status against a 20-point checklist,
  insurance expiry with overdue flagging, EHS contact) and the **workforce &
  hours register** that every safety rate is calculated from, entered per
  employer so the direct/sub-contractor split is real rather than assumed.
  Verda ships with **no clients on the books** — the register is yours to fill.
  Until the first one is added, every screen that files a record against a site
  says so and sends you here rather than filing it against nothing.
- **Officer contacts** — the statutory posts that exist in each country
  (district/county environment officer, natural resources officer, physical
  planner, and the rest), what each is responsible for, and where the current
  holder sits. Verda ships **no names, numbers or email addresses**: these are
  individual public servants who transfer constantly, a stale contact in a
  submitted report is worse than a blank line, and publishing officials'
  personal details is not ours to do. What it gives you instead is a register
  for the people you actually deal with, recording how each was verified and
  flagging any contact not confirmed in 180 days.
- **Checklists & Regulatory Register** — sector checklists, per-country
  permits and regulators, plus the **reference libraries**: hazards, the
  training catalogue, injury classification, cause taxonomy (15 immediate,
  14 underlying), 12 permit-to-work types, 24 emergency scenarios, 34
  monitoring parameters with units, 28 waste streams with disposal routes,
  audit finding grades, 29 job roles, 30 document types, and every KPI
  definition. All downloadable.
- **Workflows** — **22 procedures across 8 areas, 158 steps.** Each template
  states what starts it and what "done" means, and each step carries the role
  that owns it, the days it should take, and the evidence that closes it.
  Starting a run computes every step's due date from the start date and the
  step's own SLA, so a procedure that has stalled shows as stalled — which a
  row of unticked boxes does not. Covers onboarding and separation, worker and
  community grievances, monitoring, waste transfer, spill response, vegetation
  clearance, incident investigation, permit to work, management of change,
  emergency drills, permit renewal, legal register review, contractor
  pre-qualification and review, blasting, tailings surveillance, management
  review and document control.
- **Documents Library**, **Credits & Billing**.

**Grow — enablement, marketplace and community**
- **Plans & Pricing** — how Verda is packaged and sold as a product
  (Starter/Team/Business/Enterprise plus credit packs). Packaging proposal,
  not a live checkout; see `docs/monetisation.md`.
- **Solutions** (by business need, by industry, by role — frontline to
  executive, each linking into the sections that solve it), **Resources
  Hub** (Demo, QHSE Library, Events & Webinars, Community), **Supplies &
  Hire** (PPE/tools organized by the standard categories used industry-wide
  by suppliers like Honeywell, DuPont, MSA Safety and SafeSourceDirect — no
  branded products reproduced), **Free IEC Materials**, **Skills Advisor**.

### Three features built for this market

- **Site Pulse** (the dashboard): every dated obligation in every register, by
  deadline. The ring is a count, on time out of tracked, not a score. The
  morning brief opens in WhatsApp with the text ready to send.
- **Inspector Drill**: ten "show me" requests drawn from the country's permit
  register and the sector's checklist. Whatever cannot be produced becomes a
  corrective action. Works offline.
- **Community Voice**: a QR poster for each site. Neighbours and workers report a
  concern with no account and no name, in English, Kiswahili or French, and read
  the answer with a code. Concerns cannot be deleted. Needs the server; without
  it the app runs a practice copy and marks its posters SAMPLE.

The Kiswahili and French wording has not been checked by a native speaker. Do
that before printing posters.

The photographs in `app/img` were generated with Canva. They show no real site,
client or person, so do not caption them as if they did.

`app/qr.js` is qrcode-generator 2.0.4 by Kazuhiko Arase (MIT), unmodified.

## How it makes money

`docs/monetisation.md` sets out both revenue lines and, importantly, which
one is available today:

1. **Services — now.** EEIS sells compliance care plans and delivers them
   with Verda. Model it in **Revenue Planner → Services**. Verda's
   contribution is capacity, not new revenue: more clients per consultant on
   the same hours.
2. **Platform — after a backend exists.** Verda licensed to other
   organisations. Model it in **Revenue Planner → Platform**. The
   server in `server/` has accounts, tenancy and payments, but no live payment
   has been taken yet; the planner is a plan, not a forecast.

## The free screening tool

The question someone with a plot of land actually has is *"do I need an ESIA?"*.
Verda answers it without an account, and the answer is the front door to
everything else.

**How it works.** Five steps — what you are planning, how big, where it is and
what is around it, optional pictures and maps, then the result. The engine takes
the highest tier produced by three things: the sector, the scale, and the
sensitivity triggers you tick. A 0.5-hectare shop on bare ground needs nothing;
the same shop in a wetland needs the full study, and the tool says which answer
did that.

**It is a published decision tree, not a model.** Every answer that raised the
outcome is reported back with its reason, so the reasoning can be read and
argued with. An opinion nobody can reproduce is worth nothing to a regulator.
There is no backend and no model call — the logic is in `screeningFramework`,
`screeningSectors`, `screeningScaleBands` and `screeningTriggers` in
`app/data.js`, and anyone can read it.

**What it is not.** It is not a determination and not legal advice. Only the
regulator screens a project. Every result names the instrument to confirm it
against — Uganda's Schedules 4 and 5, Kenya's Second Schedule as amended by
Legal Notice No. 31 of 2019, Tanzania's First and Second Schedules, Rwanda's
Ministerial Order N° 001/2019, Zambia's SI No. 28 of 1997, DR Congo's Décret
n° 14/019 — and who may sign the study in that country. The size bands are
bands a practitioner would recognise, **not quotations from the schedules**,
which use different units and tests in each country and are amended often.

**Where it leads.** A result routes to the **monitor directory**: practitioners
and firms with the countries, services and sectors each is registered for, so
someone who needs a study meets the people who can do it. The directory ships
empty — it is filled by the practitioners who use Verda, because seeding it with
invented firms would put made-up names in front of someone choosing who to trust
with a statutory submission.

**Calculators and converters** are open without an account too: the same
engine Inspections uses, so a corrected factor is corrected in both places.
Every calculator states its basis, every factor is editable, and conversion
factors are exact definitions — where two units match only under an assumption
(mg/l and ppm, equal only in dilute water) the converter says so.

## Design

The screens are scanned and operated, not read, so the craft is information
design rather than typography-as-decoration.

**Type.** IBM Plex Sans for the interface; **IBM Plex Mono for anything that is
a measurement or a reference** — KPI values, coordinates, permit numbers, m³,
kWh, LTIFR, table numerals. An ESSR is mostly readings, and they belong in a
face that lines up in a column and reads like instrument output. Plex was drawn
for an engineering company, which is closer to this subject than the usual
product-UI faces. A full system fallback stack is declared, so the app is
legible before the webfont lands or if it never does.

**Elevation by role, not by habit.** A card is a hairline container on a
surface. Shadow means "this floats above the page", which is true of a modal,
the coordinate picker, the recommended plan and the generated-document
preview — and of nothing else. Three radii separate a control from a card from
a feature panel, instead of one radius stamped on everything.

**State encoded as form, not only colour.** Status badges carry a dot as well
as a label; overdue rows carry a left severity stripe that survives a greyscale
print and a colour-blind reader; the four themes each declare a complete
palette so no colour is inherited from a block that may not apply. Slate is
designed as a dark theme in its own right rather than an inversion.

**Empty states** use the module's own illustration and name the next action —
half these screens start empty, and a line of grey text explains nothing.

**Print** styles are included, because the generated report is the deliverable.

**The system is written down.** `docs/design-system.md` states every token, the
type ramp, each component's anatomy and states, and the eight rules the screens
are held to. `design/` generates hi-fi artboards from the same tokens, so the
mockups and the running app cannot quietly drift apart.

Other platform features: free sign-up with starter credits then buy more
(demo billing), a colour theme switcher (Forest/Ocean/Amber/Slate — also
drives the map basemap), a language switcher (English/Kiswahili/Français/
Português for the navigation and key labels), and offline app-shell caching
via a service worker for low-connectivity sites.

**What's real vs. simulated, honestly:** the report/audit/ESIA drafting,
checklists, maps (Esri tiles), Matterport embedding, offline caching, and
all CRUD screens are fully functional. On its own, this folder is a
browser-only app: AI drafting and the skills advisor run on deterministic
in-browser logic, login is a prototype, and credit purchases are simulated and
labelled as such. Connected to the server in `server/` it has real accounts,
sync and payments; that README says what has and has not been tested live.
