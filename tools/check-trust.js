#!/usr/bin/env node
/* Holds Verda to what its policies say.
     1. Outside companies: none is contacted before a yes, and after a yes only
        those app/legal.js names. Watched on the real network, on every page.
     2. Outside code: only the packages and files listed here.
     3. No invented praise: no reviews, ratings, customer counts or endorsements.
     4. The cookie question: a no is kept, a yes can be taken back.
   Run:  NODE_PATH=/opt/node22/lib/node_modules node tools/check-trust.js */
const { chromium } = require("playwright");
const fs = require("fs"), path = require("path"), http = require("http"), vm = require("vm");
const ROOT = path.join(__dirname, ".."), read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");
const bad = [], must = (ok, msg) => { if (!ok) bad.push(msg); };

/* 2. Adding a package or vendored file means reviewing it, then listing it. */
const DEPS = ["@anthropic-ai/sdk", "@fastify/cookie", "@modelcontextprotocol/server", "fastify", "pg"];
must(JSON.stringify(Object.keys(JSON.parse(read("server/package.json")).dependencies).sort()) === JSON.stringify(DEPS), "server packages differ from the reviewed list");
must(fs.readdirSync(path.join(ROOT, "app/vendor")).join() === "leaflet", "app/vendor holds something not reviewed");
for (const m of read("app/index.html").matchAll(/<(?:script|link|img|iframe)[^>]+(?:src|href)="(https?:)?\/\/[^"]+/g)) bad.push("index.html loads from outside: " + m[0]);
for (const m of read("app/styles.css").matchAll(/(?:@import|url\()\s*["']?https?:[^"')]+/g)) bad.push("styles.css loads from outside: " + m[0]);

/* 1. The same names in the policy and in the server's allow list. */
const box = { window: {}, localStorage: null }; vm.createContext(box);
const legal = vm.runInContext(read("app/legal.js") + ";VerdaLegal", box);
const named = legal.SERVICES.flatMap(s => s.hosts).sort();
const policy = read("server/src/routes/web.js").match(/const POLICY = \[([\s\S]*?)\]/)[1];
must(JSON.stringify([...policy.matchAll(/https:\/\/([\w.-]+)/g)].map(m => m[1]).sort()) === JSON.stringify(named), "the server allows different companies from those the policy names");

/* 3. */
const PRAISE = /testimonial|trusted by|loved by|\b(?:4\.\d|5)(?:\.0)?\s*(?:\/\s*5|stars?\b|out of 5)|★|⭐|what (?:our )?(?:customers|clients|users) say|\bjoin (?:over )?[\d,]+|[\d,]+\+? (?:happy )?(?:customers|companies|clients|users) (?:trust|use|rely|love)|award-winning|\b(?:#1|number one|best-in-class|world'?s (?:best|leading))\b|(?:approved|endorsed|recommended) by (?:NEMA|IFC|the World Bank|regulators)|aggregateRating|lender actually accepts/i;
for (const f of ["app/app.js", "app/assistant.js", "app/data.js", "app/index.html", "app/legal.js", "app/ai.js", "app/visuals.js"]) {
  read(f).split("\n").forEach((line, i) => { const m = line.match(PRAISE); if (m) bad.push(`praise nobody can prove, ${f}:${i + 1}: "${m[0]}"`); });
}

const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".webp": "image/webp", ".woff2": "font/woff2", ".png": "image/png", ".webmanifest": "application/manifest+json" };
const server = http.createServer((q, r) => {
  const f = path.join(ROOT, "app", path.normalize(decodeURIComponent(q.url.split("?")[0])).replace(/^\/$/, "/index.html"));
  if (!f.startsWith(path.join(ROOT, "app") + path.sep) || !fs.existsSync(f)) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { "Content-Type": TYPES[path.extname(f)] || "text/plain" }); r.end(fs.readFileSync(f));
});

(async () => {
  await new Promise(ok => server.listen(0, "127.0.0.1", ok));
  const home = `http://127.0.0.1:${server.address().port}/`;
  const browser = await chromium.launch(), ctx = await browser.newContext({ serviceWorkers: "block" });
  let outside = [];
  await ctx.route(u => !u.href.startsWith(home) && /^https?:/.test(u.protocol), r => { outside.push(new URL(r.request().url()).hostname); return r.abort(); });
  const page = await ctx.newPage();
  page.on("pageerror", e => bad.push("page error: " + e.message));
  await page.goto(home);
  const go = async (h) => { await page.evaluate(x => { location.hash = x; }, h); await page.waitForTimeout(90); };
  const hosts = () => [...new Set(outside)].sort().join();
  const everyPage = await page.$$eval(".nav-item, footer a[href^='#/']", a => [...new Set(a.map(x => x.getAttribute("href")))]);

  must(await page.isVisible(".consent"), "the cookie question is not shown on a first visit");
  for (const h of everyPage) await go(h);
  for (const [width, height] of [[1280, 800], [390, 780]]) {
    await page.setViewportSize({ width, height });
    must(await page.evaluate(() => { scrollTo(0, 1e6); const f = document.querySelector("#photo-credits"), b = f.getBoundingClientRect(); return document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2) === f; }), `the question covers the footer at ${width}`);
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  must(!outside.length, "contacted before any answer: " + hosts());
  must((await ctx.cookies()).length === 0, "a cookie was set before any answer");

  await page.click("[data-consent=necessary]");
  await page.reload(); await page.waitForTimeout(200);
  must(!(await page.isVisible(".consent")), "a no is not remembered");
  await go("#/maps");
  must(await page.isVisible("#verda-map .gate"), "the map does not wait after a no");
  must(!outside.length, "contacted after a no: " + hosts());

  await page.click("#verda-map .gate button"); await page.waitForTimeout(500);
  must(hosts() === "server.arcgisonline.com", "after a yes, expected only the map: " + hosts());
  outside = [];
  await page.fill("#mp-url", "https://evil.example/\"><img src=x onerror=alert(1)>"); await page.click("#mp-load");
  must(await page.locator("#mp-frame iframe, #mp-frame img").count() === 0, "a link that is not Matterport was put in the page");
  await page.fill("#mp-url", "https://my.matterport.com/show/?m=abc"); await page.click("#mp-load"); await page.waitForTimeout(200);
  must(outside.includes("my.matterport.com"), "a real tour does not open after a yes");
  await page.evaluate(() => { VerdaMap.setMarkers([{ name: "<img src=x onerror='window.__hit=1'>", lat: .3, lng: 32.5 }]); document.querySelector(".leaflet-marker-icon").click(); });
  await page.waitForTimeout(250);
  must(await page.evaluate(() => !window.__hit && document.querySelector(".leaflet-popup-content")?.textContent.includes("<img")), "a site name runs as code in the map label");

  await page.click("#cookie-choice"); await page.click("[data-consent=necessary]"); await page.waitForTimeout(150); outside = [];
  await go("#/dashboard"); await go("#/maps"); await page.waitForTimeout(200);
  must(!outside.length && await page.isVisible("#verda-map .gate"), "taking back a yes does not stop the map");

  // Signing up: the box must be ticked, and the password is not left readable.
  await go("#/dashboard"); await page.click("#hero-signup");
  await page.fill("[name=name]", "Test"); await page.fill("[name=email]", "t@example.com"); await page.fill(".modal [name=password]", "plain-secret-9");
  await page.click("#auth-form [type=submit]");
  must(await page.isVisible("#auth-form"), "an account can be made without accepting the terms");
  await page.check("[name=terms]"); await page.click("#auth-form [type=submit]"); await page.waitForTimeout(900);
  must(!(await page.isVisible("#auth-form")), "sign up does not finish");
  must(!(await page.evaluate(() => JSON.stringify(localStorage).includes("plain-secret-9"))), "the password is stored as typed");
  must(await page.evaluate(() => JSON.parse(localStorage.verda_state_v2).users[0].terms) === legal.VERSION, "the version of the terms accepted is not kept");

  await browser.close(); server.close();
  if (bad.length) { console.log(bad.map(b => "  " + b).join("\n") + "\nTRUST: FIX NEEDED"); process.exit(1); }
  console.log(`TRUST OK: ${everyPage.length} pages, nobody outside contacted before a yes; ${DEPS.length} server packages, 1 browser library, no unproven praise`);
})().catch(e => { console.error(e); process.exit(1); });
