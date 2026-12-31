#!/usr/bin/env node
/* The free project check, talked through in a browser with a stand-in AI.
   NODE_PATH=/opt/node22/lib/node_modules node tools/check-screening.js */
const { chromium } = require("playwright"), path = require("path"), assert = require("assert");
const URL_ = "file://" + path.join(__dirname, "../dist/verda-demo.html") + "#/screening", SHOTS = process.env.SHOTS;
const run = async (browser, width, ai, fn, server) => {
  const ctx = await browser.newContext({ viewport: { width, height: width < 600 ? 844 : 900 }, deviceScaleFactor: 1 }), page = await ctx.newPage(), errs = [];
  page.setDefaultTimeout(6000);
  page.on("pageerror", e => errs.push(e.message)); page.on("dialog", d => d.accept());
  if (ai) await page.addInitScript(`window.__sent = []; window.claude = { use: async (n) => n === "sample" ? { limits: async () => ({}), json: async (text, opts) => { __sent.push(text); return (${ai})(text.split("<message>").pop().split("</message>")[0].trim(), opts); } } : null };`);
  if (server) {
    await page.addInitScript(() => { window.VERDA_API = "https://verda.test"; });
    await ctx.route("https://verda.test/**", (r) => { const got = server(r.request()), cors = { "access-control-allow-origin": "null", "access-control-allow-credentials": "true", "access-control-allow-headers": "content-type" }; return r.fulfill({ status: got ? got[0] : 404, headers: cors, json: got ? got[1] : { error: "no" } }); });
  }
  await page.goto(URL_); await page.evaluate(() => { localStorage.verda_consent || document.querySelector("[data-consent=necessary]")?.click(); });
  const x = { page, width, st: () => page.evaluate(() => JSON.parse(localStorage.verda_state_v2).screening), shot: (n) => SHOTS && page.screenshot({ path: `${SHOTS}/scr-${n}-${width}.png`, fullPage: true }),
    say: async (m) => { await page.fill("#scr-say", m); await page.click(".chat-form .btn-primary"); await page.waitForFunction(() => !document.querySelector("[data-stop]")); }, log: () => page.innerText(".chat-log") };
  await fn(x);
  assert.deepStrictEqual(errs, []); assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "wider than the screen at " + width);
  await ctx.close();
};
const AI = `async (m) => {
  if (/quarry/.test(m)) return { reply: "A stone quarry of 3 hectares, with blasting.", name: "", country: "ke", sector: "quarry", size: { value: "3", quote: "3 hectare" }, facts: [{ id: "explosives", answer: "yes", quote: "with blasting" }, { id: "settlement", answer: "yes", quote: "near a village" }] };
  if (/homes/.test(m)) return { reply: "Fifteen homes.", name: "", country: "none", sector: "housing", size: { value: "15", quote: "15 homes" }, facts: [] };
  if (/swamp/.test(m)) return { reply: "Understood, there is a swamp.", name: "", country: "none", sector: "none", size: { value: "", quote: "" }, facts: [{ id: "wetland", answer: "yes", quote: "a swamp" }] };
  if (/slow/.test(m)) return new Promise(() => {});
  if (/break/.test(m)) throw { code: "rate_limited" };
  if (/lie/.test(m)) return { reply: "<img src=x onerror='window.__hit=1'>", name: "", country: "zz", sector: "casino", size: { value: "lots" }, facts: [{ id: "wetland", answer: "no", quote: "there is no wetland here" }, { id: "heritage", answer: "yes", quote: "old graves" }] };
  return { reply: "Because blasting needs its own licence.", name: "", country: "none", sector: "none", size: { value: "", quote: "" }, facts: [] };
}`;
const finish = async (p) => { while (await p.locator("[data-facts] .btn-primary").count()) await p.click("[data-facts] .btn-primary"); };

(async () => {
  const b = await chromium.launch();
  await Promise.all([1280, 390].flatMap(w => [
    // Described in one sentence, finished with taps, then questioned.
    run(b, w, AI, async ({ page, st, say, log, shot, width }) => {
      await page.waitForSelector("#scr-say"); await shot("start");
      await say("A 3 hectare stone quarry with blasting near a village in Kenya");
      let s = await st();
      assert.deepStrictEqual([s.sector, s.scale, s.triggers.join(), s.no.length], ["quarry", "3", "explosives,settlement", 0], "silence is not a no");
      assert.strictEqual(await page.inputValue("#scr-country"), "ke"); if (width > 600) assert.strictEqual(await page.inputValue("#country-select"), "ke", "the top bar follows");
      await shot("middle");
      await page.check("[data-facts] input[value=water]");
      assert.strictEqual(await page.innerText("[data-facts] .btn-primary"), "Only what I ticked");
      await finish(page); s = await st();
      assert.strictEqual(s.triggers.length + s.no.length, 13);
      assert.match(await log(), /Where is it\? Tick what is true\.[\s\S]*Yes: within about/, "the question stays with its answer");
      assert.match(await log(), /Your result: ESIA Study Report\. NEMA Kenya decides/);
      assert.match(await page.innerText("#scr-body"), /explosives or blasting/i); await shot("result");
      const sent = await page.evaluate(() => __sent.length); assert.strictEqual(sent, 1, "taps do not call the AI");
      await say("Why does blasting matter?"); assert.match(await log(), /its own licence/);
      assert.match(await page.evaluate(() => __sent[1]), /<result>\nESIA Study Report/);
      await page.reload(); await page.waitForSelector("#scr-say"); assert.match(await log(), /its own licence/, "kept after a reload");
    }),
    // A later sentence changes the result, and the page says so.
    run(b, w, AI, async ({ page, say, log, st }) => {
      await page.waitForSelector("#scr-say"); await say("15 homes"); await finish(page);
      assert.match(await log(), /Your result: No environmental study/); assert(!/raise it/.test(await log()));
      await say("Actually there is a swamp"); assert.match(await log(), /That changes the result: Environmental and Social Impact/);
      await page.click("[data-facts-list] summary"); await page.selectOption("[data-fact=wetland]", "no"); assert.match(await log(), /That changes the result: No environmental study/);
      await page.selectOption("[data-fact=wetland]", "unsure"); assert.match(await page.innerText("#scr-body"), /could raise the result/);
      const [d] = await Promise.all([page.waitForEvent("download"), page.click("#scr-dl")]), note = require("fs").readFileSync(await d.path(), "utf8");
      assert.match(note, /NOT CERTAIN YET[\s\S]*wetland[\s\S]*WHAT THE APPLICANT SAID[\s\S]*15 homes/);
      await page.click("#scr-restart"); assert.deepStrictEqual([(await st()).sector, (await st()).talk.length], ["", 0]);
    }),
    // An AI that invents, fails, or never answers.
    run(b, w, AI, async ({ page, say, log, st, shot }) => {
      await page.waitForSelector("#scr-say"); await say("15 homes"); await say("a swamp"); await say("lie to me");
      const s = await st(); assert(s.triggers.includes("wetland"), "an invented quote cannot overturn what was said"); assert.strictEqual(s.sector, "housing");
      assert.match(await page.innerText("#scr-known"), /Please check this one/); assert(await page.evaluate(() => !window.__hit)); await shot("check");
      await say("break"); assert.match(await log(), /reached its limit[\s\S]*tapping the answers/);
      await page.fill("#scr-say", "slow"); await page.click(".chat-form .btn-primary"); await page.click("[data-stop]"); assert.match(await log(), /Stopped/);
      await finish(page); assert.match(await log(), /Your result/);
    }),
    // No AI at all: the same conversation, tapped.
    run(b, w, null, async ({ page, log, shot }) => {
      await page.waitForSelector("text=The AI is not connected"); assert.strictEqual(await page.locator("#scr-say").count(), 0); await shot("noai");
      await page.click("[data-sector=commercial]"); await page.click("[data-size] [data-dunno]"); await page.click("[data-facts] [data-dunno]"); await finish(page);
      assert.match(await log(), /No environmental study[\s\S]*could raise it/); assert.match(await page.innerText("#scr-body"), /How big it is/);
    }),
    // On the hosted server: a visitor with no account, then the day's limit.
    run(b, w, null, async ({ page, say, log, st }) => {
      await page.waitForSelector("#scr-say"); await say("A hotel by the lake");
      assert.deepStrictEqual([(await st()).sector, (await st()).triggers.join()], ["tourism", "water"]);
      await say("one more"); assert.match(await log(), /full for today[\s\S]*tapping the answers/); await finish(page);
    }, (q) => {
      if (!q.url().endsWith("/api/screenings/ask")) return null;
      if (q.method() !== "POST") return [200, { ready: true }];
      return /by the lake/.test(q.postDataJSON().payload.message) ? [200, { result: { reply: "A hotel.", sector: "tourism", facts: [{ id: "water", answer: "yes", quote: "by the lake" }] } }] : [429, { error: "The free AI is full for today." }];
    })
  ]));
  await b.close(); console.log("SCREENING OK: talked, corrected, misled and tapped, at 1280 and 390");
})().catch(e => { console.error(e); process.exit(1); });
