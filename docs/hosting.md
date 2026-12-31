# Putting Verda online

One web address gives people the app and holds their data. The file `render.yaml`
tells Render (render.com) how to build it: one small server, one PostgreSQL
database, and a disk for evidence photographs, all in Frankfurt.

## Stage 1: a private trial

You need a Render account with a payment card, and a Claude API key.

1. **Get the Claude key.** Sign in at platform.claude.com, add billing, **set a
   monthly spending limit**, and create an API key. The assistant is free to use and
   customers pay to download the report, but you pay Claude for every job. Verda
   stops at 30 jobs a day for a team and 300 in all (`AI_FREE_PER_DAY`,
   `AI_DAILY_LIMIT`; the open project check has its own, `AI_SCREENING_PER_DAY` and
   `AI_SCREENING_DAILY_LIMIT`).
2. **Create the site.** On Render choose **New > Blueprint**, connect GitHub, pick
   this repository, and choose the branch that holds the work (`main` is still
   empty). Render reads `render.yaml` and shows what it will create and the price.
3. **Paste the key** where Render asks for `ANTHROPIC_API_KEY`. Only there: never in
   a chat, an email or this repository.
4. Approve. When it finishes, open the `onrender.com` address it gives you and sign
   up. The first account is yours.
5. **Try real papers** in the Verda Assistant before anyone relies on it.

In this stage no email is sent, so a forgotten password cannot be reset and
reminders do not go out. Do not
take customers yet.

## Stage 2: open to customers

Set these on Render under the service's **Environment** page.

| What | Set |
|---|---|
| Your own address | Add the domain under **Settings > Custom Domains**, then `APP_URL=https://app.yourdomain.com` |
| Email | Verify your domain with Resend, then `MAIL_DRIVER=resend`, `MAIL_API_KEY`, `MAIL_FROM=Verda <no-reply@yourdomain.com>` |
| Bank or mobile money | `MANUAL_PAYMENT_INSTRUCTIONS` (the text a buyer sees, `\n` for a new line) and `BILLING_EMAIL` |
| Prices in local money | `VERDA_PRICES`, format in `server/.env.example` |
| Free credits for a new customer | Leave `SIGNUP_CREDITS` at 100. A report costs 55, so below 55 the first report is no longer free |

Connecting email also starts the reminders. They run inside the same service, once a
minute, at no extra hosting cost; the email company may charge for messages. Mornings
are 7:00 in the organisation's country (for DR Congo, eastern time). Each person
chooses their own summary under **Actions**, and every message has a link that stops
them. To see what was sent, look at the `jobs` table.

When a transfer arrives, open the service's **Shell** page and run:

    cd server && npm run settle -- <reference> --received "<bank reference>"

## Verda inside Claude

Nothing to switch on. Once Verda has a public https address, the connector lives at
`APP_URL` followed by `/mcp`, for example `https://app.yourdomain.com/mcp`. The page
**Verda Assistant > Claude** shows the address, how to add it, who is connected, and
what waits for approval.

- `APP_URL` must be exactly the address people use. Claude refuses to sign in if they
  differ, and everybody has to connect again after it changes. So settle your own
  domain before telling customers.
- `SESSION_SECRET` must stay the same, for the same reason.
- To be listed in Claude's own directory, apply to Anthropic later. It asks for public
  help pages, a privacy policy and a test account. Until then people paste the address.

Also needed before customers, and not something code can settle:

- **The policies.** Privacy, terms, refunds and cookies are written and live in
  `app/legal.js`. They are drafts until a lawyer has read them. Set `LEGAL_NAME`,
  `LEGAL_REGISTRATION`, `LEGAL_ADDRESS`, `PRIVACY_EMAIL` and `LEGAL_LAW`; until then the
  pages say "to be added before launch".
- **Permission to keep personal data abroad.** These servers are in Germany. Rwanda,
  Tanzania and Zambia are reported to restrict that or to need a permit, and most of
  the six countries require registration. Settle it with each regulator first.
- **Contracts with the companies named in the privacy policy** (`docs/third-party-audit.md`).
- **Community Voice.** Verda does not record who sent a report, but the hosting
  company may log visitors' addresses. Settle what its logs keep before promising
  anonymity on a poster.

## Looking after it

- **Updates** do not go live by themselves. Press **Manual Deploy**. The site is
  down for a moment while it restarts, because it has a disk.
- **Backups.** Render's documents describe daily disk snapshots kept at least seven
  days, and database recovery to any point in the last three days on its free
  workspace plan (seven on Pro). Practise one restore before you need it.
- **`SESSION_SECRET`** is made by Render. Changing it signs everyone out.
- **If it will not start,** read the **Logs** page. Verda refuses to start with an
  unsafe or missing setting, and says which.
- **Growth.** The limits on password guessing and sign-ups are counted inside one
  server. Choose a bigger server before a second one.

## Another host

Any host with Node 22 and PostgreSQL works. Build with
`npm ci --omit=dev --prefix server`, start with `node server/src/index.js`, and set
`NODE_ENV=production`, `COOKIE_SECURE=1`, `APP_URL`, `DATABASE_URL`, `SESSION_SECRET`,
`STORAGE_DIR` (a folder that survives restarts), `MAIL_DRIVER` and
`ANTHROPIC_API_KEY`. It must sit behind HTTPS.
