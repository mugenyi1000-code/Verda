#!/usr/bin/env node
/* Measures the contrast of every piece of text as it is really drawn, on every
   page, in every colour theme. Rather than guess the background from the CSS, it
   photographs each page with the lettering made invisible and compares each
   letter colour with the pixels behind it, so text over photographs counts too.

   WCAG 2.2 AA: 4.5 for text, 3 for large text (24px, or 18.66px bold), 3 for the
   edge of a box you type in.

   Run:  NODE_PATH=/opt/node22/lib/node_modules node tools/check-contrast.js [theme ...]
   WIDTH=390 checks a phone. JSON=1 prints every failure. */
const { chromium } = require("playwright");
const path = require("path");
const THEMES = process.argv.slice(2).length ? process.argv.slice(2) : ["forest", "ocean", "amber", "slate"];
const width = Number(process.env.WIDTH || 1280);
const target = process.env.PAGE_URL || "file://" + path.resolve(__dirname, "../dist/verda-demo.html");

/* In the page: what to measure. */
function collect() {
  const out = [], modal = document.querySelector(".modal-overlay .modal, .consent");   // what lies on top is judged alone
  const seen = (el) => {
    for (let e = el; e; e = e.parentElement) { const s = getComputedStyle(e); if (s.visibility === "hidden" || +s.opacity < .05) return false; }
    return true;
  };
  const opacity = (el) => { let o = 1; for (let e = el; e; e = e.parentElement) o *= +getComputedStyle(e).opacity; return o; };
  const name = (el) => { const p = el.parentElement; const one = (e) => e.tagName.toLowerCase() + (typeof e.className === "string" && e.className ? "." + e.className.trim().split(/\s+/).join(".") : "");
    return (p ? one(p) + " > " : "") + one(el); };
  const add = (el, rect, colour, text, kind) => {
    if (rect.width < 3 || rect.height < 3) return;
    const s = getComputedStyle(el), px = parseFloat(s.fontSize), bold = +s.fontWeight >= 700;
    out.push({ x: rect.left + scrollX, y: rect.top + scrollY, w: rect.width, h: rect.height, colour, o: opacity(el), kind,
      need: kind === "box" ? 3 : px >= 24 || (bold && px >= 18.66) ? 3 : 4.5, el: name(el), text: text.trim().slice(0, 40) });
  };
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walk.nextNode()) {
    const n = walk.currentNode, el = n.parentElement;
    if (!n.data.trim() || !el || (modal && !modal.contains(el)) || el.closest(".sr-only,script,style,noscript,option,select,textarea,template,[aria-hidden=true]") || el.closest(":disabled")) continue;
    if (!seen(el)) continue;
    const r = document.createRange(); r.selectNodeContents(n);
    const svg = !!el.closest("svg");
    for (const rect of [...r.getClientRects()].slice(0, 2)) add(el, rect, svg ? getComputedStyle(el).fill : getComputedStyle(el).color, n.data, "text");
  }
  for (const el of document.querySelectorAll("input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=color]):not([type=file]):not([type=hidden]), select, textarea")) {
    if (el.disabled || (modal && !modal.contains(el)) || !seen(el)) continue;
    const b = el.getBoundingClientRect(); if (b.width < 20) continue;
    const s = getComputedStyle(el), inner = { left: b.left + 8, top: b.top + 5, width: Math.min(60, b.width - 16), height: b.height - 10 };
    add(el, inner, el.placeholder && !el.value ? getComputedStyle(el, "::placeholder").color : s.color, el.placeholder || el.value || "field", "text");
    if (el.placeholder && !el.value) out[out.length - 1] && (out[out.length - 1].o *= +getComputedStyle(el, "::placeholder").opacity);
    if (parseFloat(s.borderTopWidth) > 0) add(el, { left: b.left + 12, top: b.top - 5, width: Math.min(60, b.width - 24), height: 4 }, s.borderTopColor, "edge of the box", "box");
  }
  return out;
}

/* In a blank page: compare the letter colours with the photograph. */
async function judge({ png, items }) {
  const bmp = await createImageBitmap(await (await fetch("data:image/png;base64," + png)).blob());
  const c = new OffscreenCanvas(bmp.width, bmp.height), g = c.getContext("2d", { willReadFrequently: true });
  g.drawImage(bmp, 0, 0);
  const one = new OffscreenCanvas(1, 1).getContext("2d", { willReadFrequently: true });
  const rgba = (s) => { one.clearRect(0, 0, 1, 1); one.fillStyle = s; one.fillRect(0, 0, 1, 1); return [...one.getImageData(0, 0, 1, 1).data]; };
  const lin = (v) => (v /= 255) <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4;
  const L = (r, gr, b) => .2126 * lin(r) + .7152 * lin(gr) + .0722 * lin(b);
  const bad = [];
  let measured = 0;
  for (const i of items) {
    const x = Math.max(0, Math.floor(i.x)), y = Math.max(0, Math.floor(i.y));
    const w = Math.min(bmp.width - x, Math.ceil(i.w)), h = Math.min(bmp.height - y, Math.ceil(i.h));
    if (w < 1 || h < 1) continue;
    const [r, gr, b, a] = rgba(i.colour), alpha = a / 255 * i.o;
    if (!a) continue;
    const d = g.getImageData(x, y, w, h).data, step = Math.max(1, Math.floor(w * h / 400)) * 4, ratios = [];
    for (let p = 0; p < d.length; p += step) {
      const mix = (f, k) => f * alpha + d[p + k] * (1 - alpha);
      const t = L(mix(r, 0), mix(gr, 1), mix(b, 2)), u = L(d[p], d[p + 1], d[p + 2]);
      ratios.push((Math.max(t, u) + .05) / (Math.min(t, u) + .05));
    }
    ratios.sort((m, n) => m - n);
    measured++;
    // The tenth percentile: the hard part of the picture, not one stray pixel.
    const ratio = ratios[Math.floor(ratios.length * .1)];
    if (ratio < i.need - .02) bad.push({ ...i, ratio: Math.round(ratio * 100) / 100 });
  }
  return { bad, measured };
}

async function run(browser, theme) {
  const ctx = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
  const page = await ctx.newPage(), lab = await ctx.newPage();
  page.on("dialog", d => d.dismiss());
  await page.goto(target); await page.waitForTimeout(500);
  await page.selectOption("#theme-select", theme, { force: true });
  const routes = await page.evaluate(() => [...new Set([...document.querySelectorAll(".nav-item, footer a[href^='#/']")].map(a => a.getAttribute("href")))]);
  const still = await page.addStyleTag({ content: "*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important;content-visibility:visible!important}#tabbar{position:static!important}" });
  const found = new Map(); let measured = 0;
  const look = async (where) => {
    const items = await page.evaluate(collect);
    const hide = await page.addStyleTag({ content: "*,*::placeholder{color:transparent!important;-webkit-text-fill-color:transparent!important;text-shadow:none!important;text-decoration-color:transparent!important}svg text{fill:transparent!important}" });
    const png = (await page.screenshot({ fullPage: true })).toString("base64");
    await hide.evaluate(n => n.remove());
    const res = await lab.evaluate(judge, { png, items });
    measured += res.measured;
    for (const b of res.bad) { const k = b.el + b.kind; const old = found.get(k); if (!old || b.ratio < old.ratio) found.set(k, { ...b, where, times: (old?.times || 0) + 1 }); else old.times++; }
  };
  await look("first visit");                              // with the cookie question showing
  const only = page.locator("[data-consent=necessary]");
  if (await only.count()) await only.first().click();
  for (const r of routes) {
    await page.evaluate(h => { location.hash = h; }, r); await page.waitForTimeout(120);
    await page.evaluate(() => document.querySelectorAll("#main details").forEach(d => { d.open = true; }));
    await look(r);
  }
  for (const btn of ["#topbar-auth button:last-child"]) {
    if (await page.locator(btn).isVisible().catch(() => false)) { await page.click(btn); await look("sign up"); }
  }
  await still.evaluate(n => n.remove()); await ctx.close();
  return { theme, routes: routes.length, measured, bad: [...found.values()].sort((a, b) => a.ratio - b.ratio) };
}

(async () => {
  const browser = await chromium.launch();
  let failed = 0;
  for (const res of await Promise.all(THEMES.map(t => run(browser, t)))) {
    failed += res.bad.length;
    console.log(`${res.theme} at ${width}: ${res.routes} pages, ${res.measured} measurements, ${res.bad.length} kinds of text too faint`);
    for (const b of res.bad.slice(0, process.env.JSON ? 999 : 40)) console.log(`  ${b.ratio} (needs ${b.need}) ${b.el.slice(0, 110)} "${b.text}" ${b.where} x${b.times}`);
  }
  await browser.close();
  console.log(failed ? "CONTRAST: FIX NEEDED" : "CONTRAST OK");
  process.exit(failed ? 1 : 0);
})();
