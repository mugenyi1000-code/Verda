# Verda server

The backend Verda needs before it can be sold rather than demonstrated: real
accounts, real organisations, data that survives a cleared browser and can be
shared between colleagues, and a Claude key that never reaches a browser.

**Node 22 · Fastify · PostgreSQL · four runtime dependencies.**

## Why it looks like this

**Three runtime dependencies plus the Anthropic SDK.** `fastify`, `@fastify/cookie`,
`pg`, `@anthropic-ai/sdk`. Password hashing is node's own `scrypt`; sessions,
validation and migrations are a few dozen lines each. A compliance product gets
its dependency tree read during diligence, and every package in it is a supply
chain somebody else controls.

**Tenancy lives in one file.** Routes never write SQL against a tenant table.
They call `src/lib/repo.js` and pass the `orgId` the auth middleware resolved
from the URL path. `test/tenancy.test.js` enforces that by scanning the route
files, because one client's incident register appearing under another client's
login is the failure that ends a product like this.

**Nothing is hard deleted.** Compliance data is evidence: rows carry
`deleted_at`, and `audit_log` records who did what. A submitted report is
immutable — a correction is a new revision that supersedes it, so the series a
lender has already read stays readable.

**Sessions are stored hashed.** The token exists only in the user's cookie; the
database holds its SHA-256. A database dump is a list of hashes, not a set of
live logins.

## Running it

```bash
cd server
npm install
cp .env.example .env          # then fill in DATABASE_URL and SESSION_SECRET
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"   # SESSION_SECRET
npm run migrate
npm start
```

Any Postgres works — Railway, Render, Neon, RDS, or one on a VPS. `npm start`
runs pending migrations first, so a deploy is `git push` plus a restart.

The first migration runs `create extension if not exists citext`, so the role in
`DATABASE_URL` needs rights to create an extension on that database the first
time only (every managed Postgres above ships `citext` available). Email is
`citext` because two addresses differing only in case are the same address to
every mail server, and must therefore be the same row here.

### Tests

```bash
npm test
```

No database and no docker needed: they run against `pg-mem`, an
in-process Postgres, with photographs going to an in-memory storage driver and
email into an array. **That buys speed at the cost of fidelity** — pg-mem is an
emulator. Anything resting on real engine behaviour (concurrency, locking,
`citext` collation, planner choices) has to be proven against a real server, so
CI should also run the suite with `DATABASE_URL` pointed at one.

The harness loads **every** migration in filename order, the same files the
deploy host runs. A suite that loads only the first one stops testing the
schema the moment a second migration exists.

What the suite is actually for: `tenancy.test.js` tries to reach one
organisation's data from another through every route, including a structural
check that no route file writes SQL against a tenant table at all — that is
`lib/repo.js`'s job, and a route that starts hand-rolling queries is how the
`WHERE` clause eventually goes missing. `attachments.test.js` proves the bytes
round-trip, that identical photographs are stored once, that withdrawing one of
two rows keeps the object, and that a failed insert never leaves an object no
row accounts for. `shares.test.js` proves a link grants one report and nothing
beside it. `storage.test.js` checks the SigV4 signature step by step against a second
implementation, so a failure names the step rather than only reporting that
a bucket said no.

## Connecting the browser app

Serve `app/` and set the API base before the other scripts load:

```html
<script>window.VERDA_API = "https://api.your-domain.com";</script>
```

With it unset — which includes the single-file build — `VerdaApi.isEnabled()` is
false and the app runs entirely in the browser, exactly as it always has. A
monitor on a site with no signal must still be able to work.

### What the browser app does with a server, once it has one

| In the app | On the server |
|---|---|
| Sign up / log in / log out | real account, hashed password, httpOnly session cookie; the modal says which it is |
| Page load | `GET /api/auth/me` restores the session, or clears a stale local one |
| Adding a client | `POST .../sites`, and the site id is kept on the local row |
| Incidents, risks, actions, training, equipment, sub-contractors, workforce hours, permits, job safety analyses, talks, monitoring results, health checks, chemicals, waste, quality problems and measurements | `POST .../records` with the matching `kind`, linked to the site |
| Removing any of those | the server copy is removed too |
| Anything entered while the server was unreachable | queued locally, pushed on the next sign-in or from **Credits & Billing → Sync now** |
| Signing in on a second device | `GET .../sync` pulls the organisation's sites and records down, deletions included, so the register reads the same everywhere |
| **Keep on the server** on a generated report | `POST .../reports` then `/submit` — an immutable revision — and every photograph uploaded to `POST .../attachments`, tied to that report |
| **Share link** on a stored report | `POST .../reports/:id/shares` returns one capability URL for a regulator or lender; `#/shared?t=…` renders it read-only with no account |
| **I have forgotten my password** on the login modal | `POST /api/auth/forgot`; the emailed link opens `#/reset?token=…` |
| **Draft this section with Claude** in the report builder | `POST .../ai/draft`, debited and audited server-side; the key never reaches the browser |
| The free screening tool's **Send this screening** | `POST /api/screenings`, so a registered practitioner can pick the lead up |
| Credit balance in the top bar | the server's figure, not a local count |

Local state stays the source of truth while the connection is unreliable: the
row is saved in the browser first and pushed after, so a failed push is a flag on
**Credits & Billing**, never an error in the middle of recording an incident.

Two of those routes — `#/shared` and `#/reset` — are not sections of the app.
They take over the window, hiding the navigation and the top bar, because the
person opening them arrived from an email and may never have seen Verda before;
a district officer reading a report should not be looking at somebody else's
dashboard. Both print cleanly, because a district office will file a paper copy.

`ALLOWED_ORIGINS` on the server must name the origin the app is served from.
There is no wildcard: credentials travel with these requests, and `*` would let
any site on the internet make authenticated calls with a signed-in user's cookie.

## The API

| Method | Path | Who |
|---|---|---|
| `POST` | `/api/auth/signup` · `/login` · `/logout` | anyone |
| `GET` | `/api/auth/me` | signed in |
| `POST` | `/api/orgs` | signed in |
| `GET` | `/api/orgs/:orgId` · `/members` | member |
| `POST`/`DELETE` | `/api/orgs/:orgId/members` | admin |
| `GET` | `/api/orgs/:orgId/audit` | admin |
| `GET`/`POST`/`PATCH`/`DELETE` | `/api/orgs/:orgId/sites` | member (delete: admin) |
| `GET`/`POST`/`PATCH`/`DELETE` | `/api/orgs/:orgId/records` | member |
| `GET`/`POST` | `/api/orgs/:orgId/reports`, `/reports/:id/submit` | member |
| `POST` | `/api/screenings` | **anyone, no account** |
| `GET` | `/api/orgs/:orgId/screenings` | admin |
| `POST` | `/api/orgs/:orgId/ai/draft` | member |
| `GET` | `/api/orgs/:orgId/ai` | member |
| `POST` | `/api/orgs/:orgId/ai/tasks/:task` | member |

Roles rank `viewer < member < admin < owner`. Asking for an organisation you are
not in returns **404, not 403** — a stranger should not be able to discover
which organisation ids exist by reading status codes.

## The drafting proxy

`POST /api/orgs/:orgId/ai/draft` calls Claude with the key held server-side. It
debits credits *before* the call and refunds on failure, holds one in-flight
draft per organisation so a double-clicked button is not two bills, and records
token usage in the audit log so "why is the bill what it is" is answerable.

The system prompt forbids inventing a measurement, date, permit number or limit,
and requires `[not supplied]` where something is missing. A refusal comes back as
HTTP 200 with `stop_reason: "refusal"`, so the route checks that before reading
content — otherwise an empty draft looks like a successful one.

Leave `ANTHROPIC_API_KEY` empty and the endpoint returns 503; the browser app
falls back to the local deterministic template engine in `app/ai.js`.

## The assistant

`POST /api/orgs/:orgId/ai/tasks/:task` runs one of `read`, `audit`,
`report` or `ask`, free to the user. `read` takes photographs, PDFs and text. The
prompt and the answer's shape are built here from `src/lib/tasks.js`, never taken
from the browser. Because a long job keeps the
connection open, the status is always 200 and a failure is in the body as
`{ "error", "status" }`.

Payment comes when the report is first downloaded or shared: 55 credits
(`reportDownload` in `lib/catalogue.js` and `app/data.js`), once per report. The
report is built in the browser, so this is a till, not a lock. `AI_FREE_PER_DAY`
and `AI_DAILY_LIMIT` cap what free use can cost you.

`AI_MODEL` chooses the Claude model for drafting and the assistant. Tests use a
stand-in for Claude; try real papers with a real key before relying on it.

## Evidence photographs

A site photograph is the evidence. Everything else here is a claim about what
happened; the photograph is the thing an inspector or a lender's consultant
actually looks at. `lib/storage.js` has two drivers behind one interface:

- **local** (default) writes under `STORAGE_DIR`. Correct for a single host
  with a mounted volume, which is how most deployments this size actually run,
  and it needs no credentials. **Back it up** — it is the archive.
- **s3** talks to any S3-compatible endpoint: AWS S3, Cloudflare R2, Backblaze
  B2, MinIO. Signed with SigV4 using node's own crypto, because a 20 MB
  dependency to PUT a JPEG is not a trade worth making.

Uploads are raw bytes with metadata in the query string, not multipart: a
browser already holds the bytes as a `Blob`, and wrapping them in a multipart
envelope only to unwrap them here buys a dependency and a parser for nothing.
What the caller claims about the file is checked rather than trusted — the
content type against an allowlist (`image/jpeg|png|webp|heic`, `application/pdf`
— **not** SVG, which carries script), the extension derived from the type, the
length measured here, and the key built from the SHA-256 so a caller cannot
choose where its bytes land.

Keys are `org/<orgId>/<yyyy>/<mm>/<sha256><ext>`: content-addressed inside a
tenant, so the same photograph uploaded twice is one object, a re-upload after
a dropped connection costs nothing, and a key cannot be guessed from a record
id. One object legitimately backs several rows — a photograph of a damaged
guard rail belongs to the incident, the corrective action and the month's
report — so withdrawing one row removes the bytes only when nothing else points
at them.

Bytes are served through the API, never from a public URL: a site photograph
can show a person, a licence plate or the inside of a plant.

## Sync, both ways

`GET /api/orgs/:orgId/sync?since=<cursor>` answers "what has changed since I
last looked". The push half on its own was a trap: a consultant who filed a
month of inspections on a phone and then opened the office desktop saw an empty
register. **Deleted rows are included**, carrying `deletedAt` — a client that
only ever hears about live rows can never learn that something was withdrawn,
so a row deleted in the office would come straight back from the phone's copy
on its next push. The soft delete therefore bumps `updated_at` as well; without
that the cursor pages right past it, which is a bug this suite now tests for.

## Share links

The people who most need to read a compliance report are the least likely to
create an account to do it: a district environment officer, a lender's
independent consultant, a buyer's audit team. Asking them to sign up is how a
report ends up as an email attachment instead — unversioned, unlogged and three
revisions out of date.

So `POST /api/orgs/:orgId/reports/:id/shares` issues a capability URL: one
link, one report, an expiry, revocable, every open recorded. The token is long,
random and stored hashed, exactly as a session token is, and it is returned
exactly once — a user who loses the link issues a new one rather than
recovering it, which is also what stops a stolen database becoming a set of
live links. A **draft cannot be shared**: inviting a regulator to read figures
that are still being typed has no good ending.

A share grants that one report and nothing adjacent to it — not the
organisation, not another period, not a photograph belonging to a different
report.

## Email

Verda sends very little: a password reset, a share link, an invitation. That is
too little to justify an SMTP client, and SMTP from a cloud host is mostly
blocked anyway, so `lib/mailer.js` posts JSON to whichever transactional
provider the deployment uses (Resend, Postmark, SendGrid). The `log` driver
prints the message instead, which is right for development — a reset link in
the log is a reset link you can use — and is refused in production, where it
would mean nobody can reset a password.

Nothing in the mailer throws into a request handler. An email that failed to
send must not turn "we have sent you a link" into a 500, and must not reveal
whether an address exists.

## Payments

`POST .../checkout` takes an item and a currency, never an amount: prices live
in `lib/catalogue.js`, with local-currency prices set in `VERDA_PRICES`.

- **flutterwave** — their hosted page, for cards and mobile money. The webhook
  and the buyer's return are both treated as hints: v3's `verif-hash` header is
  a shared secret, not a signature over the body. The server asks Flutterwave
  about the transaction, and settles only if the reference, status, currency
  and amount all match.
- **manual** — the buyer gets a reference and your payment instructions. When
  the money arrives, `npm run settle -- <reference> --received "<bank ref>"`.
  The command trusts you on the amount, so compare it with the bank first.
  Emails: the buyer gets the instructions, `BILLING_EMAIL` is told to expect a
  transfer, and the buyer is told when it is settled. `--cancel "<reason>"`
  closes an order that was never paid.
  There is no web page for that: a customer's admin must not be able to confirm
  their own payment.

Settling is one conditional update, and the credits or the month are granted in
the same transaction, so repeated webhooks grant once. `npm run settle --
--pending` lists what is waiting, and who from.

**Turning payments on also turns plan limits on.** Existing rows are never
removed, but an organisation over its limit cannot add sites or members. When a
plan lapses the organisation drops to Starter and keeps everything it recorded.

## Community Voice

An admin switches a site on and gets a code for its poster. `POST /api/voice/:code`
takes a concern with no session; `POST /api/voice-track` returns its status and
the answer to whoever holds the tracking code.

- **Anonymous means anonymous.** No IP address is stored, these routes are not
  written to the request log, and the tracking code is stored hashed. A proxy or
  host in front of the server keeps its own access log: switch that off for
  `/api/voice*`, or the promise on the page is not true.
- **Nothing deletes a concern**, and one cannot be resolved without an answer.
- Flood limits are per hour and in memory: 20 per source, 200 per site.
- Owners and admins are emailed that a concern exists, not what it says.

## What is deliberately not here yet

Honest list, because a half-built thing described as finished is worse than an
unbuilt one.

- **Automatic renewal, refunds and tax invoices.** A plan is a month bought in
  advance and it runs out; nobody is charged again without approving it. Refunds
  are made in the Flutterwave dashboard and the credits adjusted by hand. The
  receipt the app produces is not a tax invoice (EFRIS, eTIMS and the like).
- **A live Flutterwave transaction.** The driver is tested against a stand-in
  for their API. Run one test-mode purchase before taking real money.
- **Invitations.** `POST /members` still requires the person to have signed up
  already. The mailer exists now, so this is a short piece of work rather than a
  structural one.
- **Pulling photographs down.** Sync returns records, sites and report
  metadata. A second device shows the register in full but fetches a
  photograph only when it is opened; there is no local cache of the images.
- **Rate limiting beyond the screening endpoint**, and it is per-instance
  in-memory — behind more than one instance each counts its own share.
- **Refresh-token rotation.** Sessions are opaque and revocable, which is the
  important half; rotation is the other half.
- **A live S3 round trip.** The signing test compares the driver with a second
  implementation of SigV4 written in the test, not with AWS's own test vectors,
  so a shared misreading would pass. Upload one photograph to the real bucket
  before relying on it. The local driver is exercised end to end.
- **A real integration test against Postgres in CI.** See the note under Tests.

## Deploying

Step by step, in plain words: `docs/hosting.md`. `render.yaml` in the root sets up
Render. This server also gives out the browser app (`src/routes/web.js`), so there
is one address and no cross-site cookie.

- In production it refuses to start without `COOKIE_SECURE=1`, an `https://`
  address and an email choice, rather than quietly running unsafe.
- Migrations run on boot. `GET /api/health` fails when the database does.
- On `SIGTERM` it finishes open requests first; a long AI job can take minutes.
- Limits per hour, in memory: 20 sign-in tries per account, 20 sign-ups per
  address, 200 sign-ups in all. `trustProxy` reads the forwarded address, which a
  caller can fake on some hosts, so nothing relies on the address alone.
