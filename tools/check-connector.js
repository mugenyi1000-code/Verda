#!/usr/bin/env node
/* Verda inside Claude, end to end: the real server (with a database in memory),
   a real browser for the person, and the official MCP client in Claude's place.
   Only claude.ai's return address is a stand-in.
   NODE_PATH=/opt/node22/lib/node_modules node tools/check-connector.js   (SHOTS=dir for pictures) */
const { chromium } = require("playwright"), path = require("path"), assert = require("assert"), { pathToFileURL } = require("url"), { createHash, randomBytes } = require("crypto");
const PORT = 8391, HOME = `http://localhost:${PORT}`, BACK = "https://claude.ai/api/mcp/auth_callback", SHOTS = process.env.SHOTS;
process.env.APP_URL = HOME; process.env.CORS_ORIGINS = HOME; process.env.SERVE_APP = "1"; process.env.NODE_ENV = "test";
const at = (p) => pathToFileURL(path.join(__dirname, "../server", p)).href, day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);

(async () => {
  const { freshApp } = await import(at("test/helpers.js"));
  const { Client, StreamableHTTPClientTransport } = await import(at("node_modules/@modelcontextprotocol/client/dist/index.mjs"));
  const { app } = await freshApp(); await app.listen({ port: PORT, host: "127.0.0.1" });
  const b = await chromium.launch();
  const post = (p, body, type = "application/json") => fetch(HOME + p, { method: "POST", headers: { "content-type": type }, body });
  try {
    for (const width of [1280, 390]) {
      const ctx = await b.newContext({ viewport: { width, height: width < 600 ? 844 : 900 }, serviceWorkers: "block" }), page = await ctx.newPage(), errs = [];
      page.setDefaultTimeout(15000); page.on("pageerror", e => errs.push(e.message)); page.on("dialog", d => d.accept());
      const shot = async (n) => { await fits(n); if (SHOTS) await page.screenshot({ path: `${SHOTS}/connector-${n}-${width}.png`, fullPage: true }); };
      const fits = async (n) => assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${n} is wider than the screen at ${width}`);
      let back = null; await ctx.route("https://claude.ai/**", r => { back = new URL(r.request().url()); return r.fulfill({ contentType: "text/html", body: "back in Claude" }); });
      const reg = await (await post("/oauth/register", JSON.stringify({ redirect_uris: [BACK] }))).json(), verifier = randomBytes(32).toString("base64url");
      const link = `${HOME}/oauth/authorize?${new URLSearchParams({ client_id: reg.client_id, redirect_uri: BACK, response_type: "code", code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256", state: "abc", resource: `${HOME}/mcp` })}`;

      // Claude sends the person here before they have an account.
      await page.goto(link); await page.waitForSelector("text=Log in to Verda first"); await shot("login");
      await page.click("[data-up]"); await page.fill("[name=name]", "Ann Example"); await page.fill("[name=company]", "Pit Co"); await page.fill("[name=email]", `ann${width}@example.com`); await page.fill("[name=password]", "correct horse battery"); await page.check("[name=terms]");
      await page.click("#auth-form [type=submit]"); await page.waitForSelector("[data-connect] form"); assert.match(await page.innerText("[data-connect]"), /Claude asks to use Verda as Ann Example/); await shot("ask");
      await page.waitForLoadState("networkidle");
      await page.click("[data-no]"); await page.waitForSelector("text=back in Claude"); assert.strictEqual(back.searchParams.get("error"), "access_denied");
      await page.goto(link); await page.click("[name=yes]"); await page.waitForSelector("text=back in Claude"); assert.strictEqual(back.searchParams.get("state"), "abc");
      const tokens = await (await post("/oauth/token", new URLSearchParams({ grant_type: "authorization_code", code: back.searchParams.get("code"), client_id: reg.client_id, redirect_uri: BACK, code_verifier: verifier }).toString(), "application/x-www-form-urlencoded")).json();
      const claude = new Client({ name: "check", version: "1" }); await claude.connect(new StreamableHTTPClientTransport(new URL(`${HOME}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${tokens.access_token}` } } }));
      const does = async (name, args) => { const r = await claude.callTool({ name, arguments: args }); assert(!r.isError, r.content[0].text); return JSON.parse(r.content[0].text); };

      // The site is added after the browser last synced, so the list has to fetch it.
      await page.goto(`${HOME}/#/assistant?tab=claude`); await page.waitForSelector("[data-claude]"); await page.click("[data-consent=necessary]");
      const org = await page.evaluate(() => JSON.parse(localStorage.verda_state_v2).org.id);
      await page.evaluate((o) => VerdaApi.sites.create(o, { name: "North quarry", country: "ug" }), org);
      const made = await does("prepare_entries", { site: "North quarry", entries: [
        { register: "incidents", why: "Page 3 of the accident book", fields: { date: day(-2), type: "Near-miss", severity: "High", desc: "Rock fell <img src=x onerror='window.__hit=1'>" } },
        { register: "incidents", fields: { date: day(-1), type: "Lost-time injury", severity: "Awful", desc: "Hand caught", daysLost: 3 } },
        { register: "workforce", fields: { period: day(0).slice(0, 7), employerType: "Direct employee", hours: 20000, headcount: 100 } },
        { register: "actions", fields: { title: "Fence the edge", due: day(5), priority: "High" } }] });
      assert.strictEqual(made.added, 4);
      await page.goto(`${HOME}/#/dashboard`); await page.waitForSelector("text=4 entries from Claude wait for your approval"); await page.click(".invite-text a");
      await page.waitForSelector("text=4 entries from Claude to check"); assert(await page.evaluate(() => !window.__hit)); await shot("waiting");
      const card = page.locator(".found", { hasText: "Hand caught" });
      assert.match(await card.innerText(), /Claude wrote "Awful"/); assert(await card.locator("[data-on]").isDisabled());
      assert.match(await page.innerText("[data-save]"), /Save 3 entries/);
      await card.locator("[data-v=severity]").selectOption("High"); assert.match(await page.innerText("[data-save]"), /Save 4 entries/);
      const fence = page.locator(".found", { hasText: "Fence the edge" }); await fence.locator("summary").click(); await fence.locator("[data-refuse]").click();
      await page.waitForSelector("text=1 entry not added."); assert.match(await page.innerText("[data-save]"), /Save 3 entries/);
      await page.click("[data-save]"); await page.waitForSelector("text=3 entries saved in your registers."); await shot("saved");
      const st = await page.evaluate(() => JSON.parse(localStorage.verda_state_v2));
      assert.deepStrictEqual([st.incidents.length, st.workforce.length, st.actions.length], [2, 1, 0]); assert(st.incidents.every(i => i.serverId && !i.pendingSync && i.client === "North quarry"));
      await page.reload(); await page.waitForSelector("text=Use Verda inside Claude"); await page.waitForLoadState("networkidle");
      assert.strictEqual(await page.evaluate(() => JSON.parse(localStorage.verda_state_v2).incidents.length), 2, "syncing again adds nothing");
      const f = await does("safety_figures", { from: day(-31).slice(0, 7), to: day(0).slice(0, 7) }); assert.deepStrictEqual([f.LTIFR, f.daysLost, f.nearMisses], [50, 3, 1]);
      await page.click("[data-end]"); await page.waitForSelector("text=Nobody has connected Claude yet"); await assert.rejects(claude.callTool({ name: "list_sites", arguments: {} }));
      assert.deepStrictEqual(errs, []); await ctx.close();
    }
    // Without a server the tab explains itself.
    const page = await b.newPage(); await page.goto(pathToFileURL(path.join(__dirname, "../dist/verda-demo.html")).href + "#/assistant?tab=claude"); await page.waitForSelector("text=This starts once Verda is on its server");
    console.log("CONNECTOR OK: asked, allowed, looked up, prepared, corrected, saved, refused, disconnected, at 1280 and 390");
  } finally { await b.close(); await app.close(); }
})().then(() => process.exit(0), e => { console.error(e); process.exit(1); });
