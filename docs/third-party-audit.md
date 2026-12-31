# Third-party audit

Done 31 December 2026. `tools/check-trust.js` repeats the checks marked (auto) and
fails if anything new appears.

## Result

No advertising, analytics, tracking, social media or chat code was found. Six outside
services can receive data, and two of them only after the visitor says yes.

## In the visitor's browser

| Was loaded | From | Finding | Now |
|---|---|---|---|
| IBM Plex lettering | Google Fonts | Google saw the address of every visitor, before any choice | Kept in `app/fonts` (SIL Open Font License) |
| Leaflet 1.9.4 map code | Cloudflare | Same, and outside code could run in the page | Kept in `app/vendor/leaflet` (BSD 2-Clause) |
| Map pictures | Esri | Shows Esri the visitor's address and the place looked at | Only after a yes (auto) |
| 3D tours | Matterport | May set its own cookies | Only after a yes, and only `https://my.matterport.com` (auto) |
| QR code maker | own copy | Runs in the page, contacts nobody (MIT) | Unchanged |

Leaflet has a published weakness, CVE-2025-69993: popup text runs as code. No fixed
release was listed on the audit date. Verda now gives popups plain text only, which
closes that path (auto). Check for a new Leaflet release now and then.

## On the server

| Package | Why | Data |
|---|---|---|
| `fastify`, `@fastify/cookie` | Web server and session cookie | Stays on the server |
| `pg` | Database | Stays on the server |
| `@modelcontextprotocol/server` | Lets Claude talk to Verda (the connector) | Contacts nobody by itself. A person who connects sends what Claude looks up to Anthropic, under their own Claude account |
| `@anthropic-ai/sdk` | AI jobs | Papers, photos, notes and figures of that job go to Anthropic |

`npm audit` reported no known weaknesses, development packages included.

## Companies that process data for EEIS

Render (hosting, Germany), Anthropic (AI, United States), Flutterwave (payments), and one
email company (Resend, Postmark or SendGrid). Before customers: accept or sign each one's
data processing agreement, and keep a copy.

## Also fixed during the audit

- A pasted tour link was put into the page unchecked, so a crafted link could run code.
- The trial copy without a server kept passwords as typed in the browser. They are now
  scrambled, and old ones are converted when the page opens.

## Claims

No reviews, ratings, customer numbers or endorsements exist in Verda (auto). Removed as
unproven or not built: "the monthly report a lender actually accepts", "single sign-on",
"API access". The practitioner directory now says nobody has checked its entries.
