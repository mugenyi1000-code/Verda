#!/usr/bin/env node
/* Planning and reminders in a browser, with a stand-in AI and a stand-in server.
   NODE_PATH=/opt/node22/lib/node_modules node tools/check-plan.js   (SHOTS=dir for pictures) */
const { chromium } = require("playwright"), path = require("path"), assert = require("assert");
// Served from an address, not opened as a loose file: a file's storage does not always survive a reload.
const FILE = "https://app.test/", HTML = require("fs").readFileSync(path.join(__dirname, "../dist/verda-demo.html")), SHOTS = process.env.SHOTS;
const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const STATE = (extra) => ({ country: "ug", user: { name: "Ann", email: "ann@example.com" }, clients: [{ id: "c1", name: "North quarry", country: "ug", industry: "", site: "", plan: "", nextVisit: "TBD", permitExpiry: day(10), status: "Active" }],
  healthChecks: [{ id: "h1", client: "North quarry", person: "Grace Akello", check: "Hearing test (noise)", date: day(-400), next: day(-5), outcome: "Fit" }],
  subcontractors: [{ id: "s1", name: "Lift Co", client: "North quarry", insurance: day(20) }],
  actions: [{ id: "a1", title: "Fix the guard", source: "Other", client: "North quarry", owner: "Ben", due: day(-3), priority: "High", status: "Open", created: day(-9) }], ...extra });
const AI = `async (text) => {
  const q = text.split("<request>").pop().split("</request>")[0].trim();
  if (/slow/.test(q)) return new Promise(() => {});
  if (/break/.test(q)) throw { code: "rate_limited" };
  return { summary: "The hearing test is late. <img src=x onerror='window.__hit=1'>", tasks: [
    { title: "Book the late hearing test", site: "", due: "${day(4)}", remind: "", owner: "T2", priority: "High", why: "It is overdue.", covers: ["D1"] },
    { title: "Start the permit renewal", site: "Atlantis", due: "2020-01-01", remind: "", owner: "T9", priority: "Medium", why: "<b>x</b>", covers: ["D2"] },
    { title: "Fix the guard", site: "North quarry", due: "${day(4)}", remind: "", owner: "", priority: "High", why: "", covers: [] }] };
}`;
const run = async (browser, width, { ai, server, state, hash = "#/assistant?tab=plan" }, fn) => {
  const ctx = await browser.newContext({ viewport: { width, height: width < 600 ? 844 : 900 } }), page = await ctx.newPage(), errs = [], sent = [];
  page.setDefaultTimeout(20000);
  page.on("pageerror", e => errs.push(e.message)); page.on("dialog", d => d.accept());
  await page.addInitScript((s) => { if (!localStorage.verda_state_v2) localStorage.verda_state_v2 = s; }, JSON.stringify(state || STATE()));
  if (ai) await page.addInitScript(`window.__sent = []; window.claude = { use: async (n) => n === "sample" ? { limits: async () => ({}), json: async (text) => { __sent.push(text); return (${ai})(text); } } : null };`);
  await ctx.route(FILE + "**", (r) => r.fulfill({ contentType: "text/html", body: HTML }));
  if (server) {
    await page.addInitScript(() => { window.VERDA_API = "https://verda.test"; });
    await ctx.route("https://verda.test/**", async (r) => {
      const q = r.request(), cors = { "access-control-allow-origin": "https://app.test", "access-control-allow-credentials": "true", "access-control-allow-headers": "content-type", "access-control-allow-methods": "GET,POST,PATCH,DELETE" };
      if (q.method() === "OPTIONS") return r.fulfill({ status: 204, headers: cors });
      const body = q.postData() ? q.postDataJSON() : null, [status, json] = server(q.method(), new URL(q.url()).pathname, body) || [404, { error: "not found" }];
      if (q.method() !== "GET") sent.push([q.method(), new URL(q.url()).pathname, body]);
      return r.fulfill({ status, headers: cors, contentType: "application/json", body: JSON.stringify(json) });
    });
  }
  await page.goto(FILE + hash); await page.evaluate(() => document.querySelector("[data-consent=necessary]")?.click());
  await fn({ page, sent, st: () => page.evaluate(() => JSON.parse(localStorage.verda_state_v2)), shot: (n) => SHOTS && page.screenshot({ path: `${SHOTS}/plan-${n}-${width}.png`, fullPage: true }) });
  assert.deepStrictEqual(errs, []); assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "wider than the screen at " + width);
  await ctx.close();
};
const PEOPLE = [{ id: "u1", name: "Ann" }, { id: "u2", name: "Ben Okello" }];
const signedIn = () => STATE({ user: { name: "Ann", email: "ann@example.com", server: true }, org: { id: "o1", name: "Pit Co" }, clients: [{ ...STATE().clients[0], serverId: "s1" }] });
const serve = (prefs) => (m, p, b) => {
  if (p === "/api/auth/me") return [200, { user: { id: "u1", name: "Ann", email: "ann@example.com" }, orgs: [{ id: "o1", name: "Pit Co", role: "owner", country: "ug" }] }];
  if (p.endsWith("/members")) return [200, { members: PEOPLE }];
  if (p.endsWith("/ai")) return [200, { ready: true, maxFiles: 20 }];
  if (p.endsWith("/tasks/plan")) return [200, { result: { summary: "One late check.", tasks: [{ title: "Book the late hearing test", site: "", due: day(9), remind: "", owner: "T2", priority: "High", why: "", covers: ["D1"] }] } }];
  if (p.endsWith("/reminders")) { if (m === "PATCH") Object.assign(prefs, b); return [200, prefs]; }
  if (p.endsWith("/reminders/stop")) return b.token === "good.token" ? [200, { ok: true }] : [400, { error: "That link is not complete." }];
  if (p.endsWith("/sync")) return [200, { cursor: null, more: false, sites: [], records: [], reports: [] }];
  if (p.endsWith("/concerns")) return [200, { concerns: [] }];
  if (m === "POST" && p.endsWith("/records")) return [201, { id: "r" + Math.random() }];
};

(async () => {
  const b = await chromium.launch();
  await Promise.all([1280, 390].flatMap(w => [
    // With the AI on a private page: proposed, corrected, approved, refused.
    run(b, w, { ai: AI }, async ({ page, st, shot }) => {
      await page.waitForSelector("text=3 duties with no task yet: 1 overdue, 2 due"); await shot("start");
      await page.fill("[name=q]", "break"); await page.click("[data-plan] .btn-primary"); await page.waitForSelector("text=reached its limit");
      await page.fill("[name=q]", "slow"); await page.click("[data-plan] .btn-primary"); await page.click("[data-stop]"); await page.waitForSelector("[data-plan]");
      await page.click("[data-plan] .btn-primary"); await page.waitForSelector("text=2 tasks waiting for you"); await shot("tasks");
      const text = await page.evaluate(() => __sent.pop());
      assert(!/Grace|Akello/.test(text), "a patient's name went to the AI"); assert.match(text, /Fix the guard, at North quarry, owner Ben, 3 days overdue/);
      assert(await page.evaluate(() => !window.__hit));
      const second = page.locator("[data-task]").nth(1);
      assert.match(await second.innerText(), /choose a date/); assert(await second.locator("[data-yes]").isDisabled());
      assert(await page.locator("[data-all]").isHidden());
      await second.locator("[data-k=due]").fill(day(5)); await second.locator("[data-k=due]").blur();
      assert(await second.locator("[data-yes]").isEnabled()); assert.match(await page.innerText("[data-all]"), /Approve all 2/);
      await page.reload(); await page.waitForSelector("text=2 tasks waiting for you");
      assert.strictEqual((await st()).actions.length, 1, "nothing is saved before it is approved");
      await page.locator("[data-task]").nth(0).locator("[data-yes]").click(); await page.waitForSelector("text=1 task waiting for you");
      await page.click("[data-no]"); await page.waitForSelector("text=All done");
      const a = (await st()).actions; assert.strictEqual(a.length, 2);
      assert.deepStrictEqual([a[1].title, a[1].client, a[1].due, a[1].status], ["Book the late hearing test", "North quarry", day(4), "Open"]);
      await page.waitForSelector("text=2 duties with no task yet: 0 overdue"); await shot("done");
    }),
    // No AI: Verda lists one task for each duty.
    run(b, w, {}, async ({ page, st }) => {
      await page.click("[data-hand]"); await page.waitForSelector("text=3 tasks waiting for you");
      await page.click("[data-all]"); await page.waitForSelector("text=Everything due in the next 30 days already has a task");
      const a = (await st()).actions.slice(1); assert.strictEqual(a.length, 3); assert(a.every(x => x.due >= day(0) && x.client === "North quarry"));
      assert.match(a.find(x => /Renew/.test(x.title)).due, new RegExp(day(10)));
    }),
    // On the server: a real person, a reminder day, and the settings.
    (async () => { const prefs = { digest: "off", tasks: true, email: "ann@example.com", mail: true };
      await run(b, w, { server: serve(prefs), state: signedIn() }, async ({ page, sent, shot }) => {
        await page.waitForSelector("[data-plan]"); await page.click("[data-plan] .btn-primary"); await page.waitForSelector("text=1 task waiting for you");
        assert.strictEqual(await page.inputValue("[data-k=owner]"), "u2"); assert.strictEqual(await page.inputValue("[data-k=remind]"), day(6)); await shot("server");
        assert.deepStrictEqual(sent.find(x => /plan$/.test(x[1]))[2].payload.team, [{ id: "T1", name: "Ann" }, { id: "T2", name: "Ben Okello" }]);
        await page.click("[data-yes]"); await page.waitForSelector("text=All done");
        const filed = () => sent.filter(x => x[0] === "POST" && /records$/.test(x[1])).map(x => x[2].payload);
        await page.waitForTimeout(300);
        const f = filed().find(x => x.source === "Verda plan"); assert.deepStrictEqual([f.owner, f.ownerId, f.remindOn], ["Ben Okello", "u2", day(6)]);
        await page.goto(FILE + "#/actions"); await page.selectOption("[data-digest]", "daily"); await page.waitForSelector("text=Saved."); assert.strictEqual(prefs.digest, "daily");
        await page.uncheck("[data-tasks]"); await page.waitForFunction(() => !document.querySelector("[data-tasks]").checked); await page.waitForTimeout(100); assert.strictEqual(prefs.tasks, false); await shot("actions");
        await page.fill("#act-title", "Typed by hand"); await page.fill("#act-owner", "ben okello"); await page.fill("#act-remind", day(2)); await page.click("#act-add"); await page.waitForTimeout(300);
        const h = filed().find(x => x.title === "Typed by hand"); assert.deepStrictEqual([h.ownerId, h.remindOn], ["u2", day(2)]);
      }); })(),
    run(b, w, { server: serve({ mail: false }), state: signedIn(), hash: "#/actions" }, async ({ page }) => { await page.waitForSelector("text=Email is not connected on this server yet"); }),
    run(b, w, { server: serve({}), hash: "#/stop-reminders?token=good.token" }, async ({ page, shot, sent }) => {
      await page.waitForSelector("text=Stop reminder emails?"); assert(!sent.some(x => /stop$/.test(x[1])), "opening the link is not enough"); await shot("stop");
      await page.click("text=Stop the emails"); await page.waitForSelector("text=You will get no more reminders");
    }),
    run(b, w, { hash: "#/dashboard" }, async ({ page, shot }) => { await page.click("text=Plan this work"); await page.waitForSelector("[data-hand]"); })
  ]));
  await b.close(); console.log("PLAN OK: proposed, corrected, approved and refused; reminders set and stopped, at 1280 and 390");
})().catch(e => { console.error(e); process.exit(1); });
