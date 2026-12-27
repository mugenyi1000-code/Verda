/* Verda visuals — pictures that follow the numbers.
   -----------------------------------------------------------------------
   Pure functions: numbers in, SVG text out. Each topic gets the shape that
   explains it (a fall, a sling, a river), and anything without a scene of its
   own gets a curve showing how the answer moves with one input. Scale drawings
   are to scale; where one cannot be, the drawing says so. Colour never carries
   the message alone: every state is also written out. */
const VerdaVisuals = (() => {
  "use strict";
  const W = 360, H = 210;
  const esc = (s) => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const n = (v) => {
    if (!Number.isFinite(v)) return "–";
    const a = Math.abs(v);
    return Number(a >= 1000 ? v.toFixed(0) : a >= 100 ? v.toFixed(0) : a >= 10 ? v.toFixed(1) : v.toPrecision(3)).toLocaleString("en", { maximumFractionDigits: 3 });
  };
  const axis = (v) => Math.abs(v) >= 1e5 ? new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 }).format(v) : n(v);
  const cut = (s, max) => s.length > max ? s.slice(0, max - 1).trimEnd() + "…" : s;
  const some = (v, one, many) => `${n(v)} ${v === 1 ? one : many}`;
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const p = (v) => Number(v).toFixed(1);
  const rect = (x, y, w, h, c, r) => `<rect x="${p(x)}" y="${p(y)}" width="${p(Math.max(0, w))}" height="${p(Math.max(0, h))}" rx="${r === undefined ? 3 : r}" class="${c}"/>`;
  const line = (x1, y1, x2, y2, c) => `<line x1="${p(x1)}" y1="${p(y1)}" x2="${p(x2)}" y2="${p(y2)}" class="${c || "vz-line"}"/>`;
  const poly = (pts, c) => `<polygon points="${pts.map(q => q.map(p).join(",")).join(" ")}" class="${c}"/>`;
  const path = (pts, c) => `<polyline points="${pts.map(q => q.map(p).join(",")).join(" ")}" class="${c}"/>`;
  const t = (x, y, s, c, anchor) => `<text x="${p(x)}" y="${p(y)}" class="${c || "vz-t"}" ${anchor ? `text-anchor="${anchor}"` : ""}>${esc(s)}</text>`;
  const dot = (x, y, r, c) => `<circle cx="${p(x)}" cy="${p(y)}" r="${r}" class="${c}"/>`;
  const svg = (label, body, extra) => `<svg class="vz" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(label)}" ${extra || ""}>${body}</svg>`;
  // A verdict is a mark and words, never a colour on its own.
  const verdict = (ok, words, x, y) => `${dot((x || 12) + 6, (y || 196) - 4, 6, ok ? "vz-ok" : "vz-bad")}${path(ok ? [[(x || 12) + 3, (y || 196) - 4], [(x || 12) + 5.4, (y || 196) - 1.6], [(x || 12) + 9.4, (y || 196) - 6.6]] : [[(x || 12) + 3.4, (y || 196) - 6.6], [(x || 12) + 8.6, (y || 196) - 1.4]], "vz-tick")}${ok ? "" : path([[(x || 12) + 8.6, (y || 196) - 6.6], [(x || 12) + 3.4, (y || 196) - 1.4]], "vz-tick")}${t((x || 12) + 18, y || 196, words, "vz-b")}`;

  /* One scale with a marker: noise, heat, vibration, a share of a limit. */
  function scale(title, value, unit, lo, hi, marks, bad, words) {
    const x = (v) => 20 + clamp((v - lo) / (hi - lo), 0, 1) * 320, off = value > hi || value < lo;
    const lim = marks.filter(m => m.limit).map(m => m.at);
    return svg(`${title}: ${n(value)} ${unit}. ${words || ""}`, `${t(20, 24, title, "vz-m")}${t(20, 62, `${n(value)} ${unit}`, "vz-xl")}
      ${rect(20, 92, 320, 14, "vz-track", 7)}${rect(20, 92, Math.max(7, x(value) - 20), 14, bad ? "vz-bad" : "vz-main", 7)}
      ${marks.map((m, i) => `${line(x(m.at), 86, x(m.at), 112, m.limit ? "vz-limit" : "vz-line")}${t(clamp(x(m.at), 24, 336), m.limit ? 82 : 127 + (i % 2) * 15, m.label, m.limit ? "vz-b" : "vz-m", x(m.at) > 290 ? "end" : x(m.at) < 60 ? "start" : "middle")}`).join("")}
      ${off ? t(340, 62, "beyond this scale", "vz-m", "end") : dot(x(value), 99, 8, bad ? "vz-bad vz-ring" : "vz-main vz-ring")}
      ${words ? verdict(!bad, words, 20, 186) : lim.length ? "" : ""}`);
  }
  const EVERYDAY = [{ at: 60, label: "talking" }, { at: 80, label: "busy road" }, { at: 100, label: "angle grinder" }, { at: 120, label: "siren" }];
  const sound = (title, value, limit, unit) => scale(title, value, unit || "dB(A)", 40, 130, limit ? [...EVERYDAY, { at: limit, label: `${limit}`, limit: true }] : EVERYDAY, !!limit && value > limit,
    limit ? (value > limit ? `Above ${limit} ${unit || "dB(A)"}` : `Below ${limit} ${unit || "dB(A)"}`) : "");

  /* A share of a whole or of a limit. Past 100% the bar runs over the line. */
  function share(title, pct, words, bad, sub) {
    const top = Math.max(100, Math.min(200, pct)), x = (v) => 20 + clamp(v / top, 0, 1) * 320;
    return svg(`${title}: ${n(pct)}%. ${words}`, `${t(20, 24, title, "vz-m")}${t(20, 66, `${n(pct)}%`, "vz-xl")}${sub ? t(340, 66, sub, "vz-m", "end") : ""}
      ${rect(20, 92, 320, 26, "vz-track", 5)}${rect(20, 92, x(Math.max(0, pct)) - 20, 26, bad ? "vz-bad" : "vz-main", 5)}
      ${line(x(100), 84, x(100), 126, "vz-limit")}${t(x(100), 142, "100%", "vz-m", x(100) > 320 ? "end" : "middle")}${words ? verdict(!bad, words, 20, 186) : ""}`);
  }

  /* Named amounts, biggest first, on one baseline. */
  function bars(title, rows, unit, limit) {
    const max = Math.max(...rows.map(r => r[1]), limit ? limit[1] : 0) || 1, step = Math.min(36, 160 / rows.length), x = (v) => 132 + clamp(v / max, 0, 1) * 158;
    return svg(`${title}. ${rows.map(r => `${r[0]}: ${n(r[1])} ${unit}`).join(". ")}`, `${t(12, 20, title, "vz-m")}
      ${rows.map(([name, v, c], i) => { const y = 32 + i * step; return `${t(124, y + step / 2 + 3, name, "vz-t", "end")}${rect(132, y + 3, Math.max(2, x(v) - 132), step - 10, c || "vz-main", 4)}${t(x(v) + 6, y + step / 2 + 2, n(v), "vz-b")}`; }).join("")}
      ${limit ? `${line(x(limit[1]), 28, x(limit[1]), 32 + rows.length * step, "vz-limit")}${t(x(limit[1]), 46 + rows.length * step, `${limit[0]} ${n(limit[1])}`, "vz-m", x(limit[1]) > 260 ? "end" : "middle")}` : ""}`);
  }

  /* Things you can count, up to a hundred of them. */
  function count(title, total, unit, note) {
    const many = Math.ceil(total), each = Math.max(1, Math.ceil(many / 100)), shown = Math.min(100, Math.ceil(many / each)), cols = shown <= 20 ? 10 : 20, s = cols === 10 ? 32 : 16;
    return svg(`${title}: ${n(many)} ${unit}`, `${t(20, 22, title, "vz-m")}${t(20, 58, `${n(many)}`, "vz-xl")}
      ${Array.from({ length: shown }, (_, i) => dot(20 + s / 2 + (i % cols) * s, 80 + Math.floor(i / cols) * s + s / 2, s * .36, "vz-main")).join("")}
      ${t(20, 200, each > 1 ? `Each dot is ${each} ${unit}` : note || `Each dot is one`, "vz-m")}`);
  }

  const SCENES = {
    "fall-clearance": (v) => {
      const need = v.lan + v.abs1 + v.dr + v.mar, ok = v.avail >= need, k = 166 / Math.max(need, v.avail, .1), y = (m) => 16 + m * k;
      const parts = [["Lanyard", v.lan, "vz-s1"], ["Absorber", v.abs1, "vz-s2"], ["D-ring to feet", v.dr, "vz-s3"], ["Margin", v.mar, "vz-track"]];
      let at = 0, last = -20;
      return svg(`Fall clearance: ${n(need)} m needed, ${n(v.avail)} m available. ${ok ? "Enough" : "Not enough"}`,
        rect(60, 6, 90, 10, "vz-dark", 2) + parts.map(([name, len, c]) => { const top = y(at), mid = y(at + len / 2) + 4; at += len; last = Math.max(mid, last + 15);
          return `${rect(94, top + 1, 22, len * k - 2, c, 3)}${t(126, last, `${name} ${n(len)} m`)}`; }).join("")
        + `${line(40, y(v.avail), 336, y(v.avail), ok ? "vz-ground" : "vz-ground vz-badline")}${t(336, clamp(y(v.avail) - 6, 14, 180), `Ground, ${n(v.avail)} m down`, "vz-b", "end")}${dot(105, clamp(y(v.lan + v.abs1), 24, 176), 7, "vz-dark")}`
        + verdict(ok, ok ? `${n(v.avail - need)} m to spare` : `${n(need - v.avail)} m too little: the person hits the ground`, 12, 204));
    },
    "sling-load": (v, o) => {
      const a = clamp(v.ang, 0, 80) * Math.PI / 180, used = o[1], ok = used <= 100, half = clamp(Math.tan(a) * 82, 14, 140), h = Math.min(82, half / Math.max(Math.tan(a), .001)), hook = [180, 30], top = 30 + h;
      return svg(`Sling at ${n(v.ang)} degrees from vertical carries ${n(o[0])} tonnes in each leg, ${n(used)}% of its limit`,
        `${line(180, 2, 180, 24, "vz-rope")}${line(...hook, 180 - half, top, ok ? "vz-rope" : "vz-rope vz-badline")}${line(...hook, 180 + half, top, ok ? "vz-rope" : "vz-rope vz-badline")}
        ${line(180, 30, 180, top - 4, "vz-dash")}${dot(180, 28, 6, "vz-dark")}${rect(180 - Math.max(half, 46) - 4, top, Math.max(half, 46) * 2 + 8, 36, "vz-soft")}${t(180, top + 23, `${n(v.load)} t`, "vz-b", "middle")}
        ${t(10, 30, `${n(v.ang)}° from vertical`, "vz-m")}${t(350, 30, `${n(o[0])} t per leg`, "vz-b", "end")}
        ${rect(12, 172, 336, 8, "vz-track", 4)}${rect(12, 172, clamp(used / 100, 0, 1) * 336, 8, ok ? "vz-main" : "vz-bad", 4)}`
        + verdict(ok && v.ang <= 60, v.ang > 60 ? "Flatter than 60° from vertical: do not lift" : ok ? `${n(used)}% of the working load limit` : `${n(used)}% of the limit: do not lift`, 12, 201));
    },
    stopping: (v, o) => {
      const all = o[1], k = 316 / Math.max(all, 1), react = o[0] * k, car = Math.max(1, 4.5 * k);
      return svg(`At ${n(v.kmh)} km/h the vehicle needs ${n(all)} metres to stop`, `${t(22, 24, "Total stopping distance", "vz-m")}${t(22, 62, `${n(all)} m`, "vz-xl")}
        ${rect(0, 100, W, 44, "vz-road", 0)}${Array.from({ length: 12 }, (_, i) => rect(6 + i * 31, 121, 16, 2.5, "vz-paint", 1)).join("")}
        ${rect(22, 107, react - 1, 30, "vz-s2")}${rect(22 + react + 1, 107, all * k - react - 1, 30, "vz-bad")}${rect(22, 114, Math.max(5, car), 16, "vz-paint")}
        ${rect(22, 160, 10, 10, "vz-s2", 2)}${t(38, 169, `Before braking ${n(o[0])} m`)}${rect(188, 160, 10, 10, "vz-bad", 2)}${t(204, 169, `Braking ${n(all - o[0])} m`)}
        ${t(22, 196, `About ${n(all / 4.5)} car lengths. The white block is one 4.5 m car.`, "vz-m")}`);
    },
    ladder: (v, o) => {
      const k = 142 / Math.max(v.ht + 1, .1), base = 186, wall = 250, foot = wall - o[0] * k, over = 1 * k;
      return svg(`Ladder feet ${n(o[0])} metres from the wall for a resting point ${n(v.ht)} metres up`, `${rect(wall, base - v.ht * k, 90, v.ht * k, "vz-soft", 0)}${line(20, base, 340, base, "vz-ground")}
        ${line(foot, base, wall + over / 4, base - v.ht * k - over, "vz-rope")}${line(foot, base + 8, wall, base + 8, "vz-dim")}${t((foot + wall) / 2, base + 22, `${n(o[0])} m`, "vz-b", "middle")}
        ${t(wall + 8, base - v.ht * k / 2, `${n(v.ht)} m`, "vz-b")}${t(20, 30, "Ladder length", "vz-m")}${t(20, 62, `${n(o[1])} m`, "vz-xl")}${t(20, 84, "1 m past the landing", "vz-m")}`);
    },
    trench: (v, o) => {
      const k = Math.min(320 / Math.max(o[1], .1), 116 / Math.max(v.dep, .1)), cx = 180, y0 = 44, d = v.dep * k, b = v.base * k / 2, tw = o[1] * k / 2;
      return svg(`Trench ${n(v.dep)} metres deep needs to be ${n(o[1])} metres wide at the top`, `${poly([[0, y0], [cx - tw, y0], [cx - b, y0 + d], [cx + b, y0 + d], [cx + tw, y0], [W, y0], [W, 180], [0, 180]], "vz-earth")}
        ${line(cx - tw, y0 - 10, cx + tw, y0 - 10, "vz-dim")}${t(cx, y0 - 17, `${n(o[1])} m at the top`, "vz-b", "middle")}${line(cx, y0, cx, y0 + d, "vz-dash")}${t(cx + 6, y0 + d / 2, `${n(v.dep)} m`, "vz-b")}
        ${t(cx, 200, `${n(o[0])} m wider on each side at ${n(v.ang)}°. Keep spoil well back.`, "vz-m", "middle")}`);
    },
    bund: (v, o) => {
      const wall = clamp(o[1] * 70, 6, 110), tank = clamp(v.big / Math.max(v.all, v.big, 1), .2, 1) * 96;
      return svg(`The bund must hold ${n(o[0])} litres, with walls ${n(o[1])} metres high`, `${rect(24, 176 - wall, 312, wall, "vz-water", 0)}${rect(120, 172 - tank, 120, tank, "vz-main", 8)}${t(180, 172 - tank / 2 + 4, `${n(v.big)} l`, "vz-onmain", "middle")}
        ${rect(16, 176 - wall - 6, 8, wall + 10, "vz-dark", 1)}${rect(336, 176 - wall - 6, 8, wall + 10, "vz-dark", 1)}${rect(16, 176, 328, 6, "vz-dark", 1)}
        ${t(16, 22, "Must hold", "vz-m")}${t(16, 50, `${n(o[0])} litres`, "vz-lg")}${t(344, 22, "Wall height", "vz-m", "end")}${t(344, 50, `${n(o[1])} m`, "vz-lg", "end")}
        ${t(180, 201, `${n(v.len)} m × ${n(v.wid)} m inside. Wall height drawn ${o[1] * 70 > 110 || o[1] * 70 < 6 ? "not to scale" : "to one scale"}.`, "vz-m", "middle")}`);
    },
    "river-mix": (v, o) => {
      const total = v.qr + v.qe || 1, band = clamp(v.qe / total * 64, 3, 60), top = Math.max(v.cr, v.ce, o[0], .0001), h = (c) => c / top * 52;
      return svg(`Upstream ${n(v.cr)}, discharge ${n(v.ce)}, downstream ${n(o[0])} mg/l`, `${rect(0, 108, W, 64, "vz-water", 0)}${poly([[150, 60], [150 + band, 60], [150 + band + 40, 112], [180, 112]], "vz-s2")}${poly([[180, 108], [190 + band, 108], [W, 172], [W, 108]], "vz-plume")}
        ${[["Upstream", v.cr, 24, "vz-main"], ["Downstream", o[0], 286, "vz-main"]].map(([name, c, x, k]) => `${rect(x, 104 - h(c), 42, Math.max(2, h(c)), k)}${t(x + 21, 98 - h(c), n(c), "vz-b", "middle")}${t(x + 21, 190, name, "vz-m", "middle")}`).join("")}
        ${t(160 + band, 72, `Discharge ${n(v.ce)}`, "vz-b")}${t(180, 206, `mg/l. Diluted ${n(o[1])} times.`, "vz-m", "middle")}`);
    },
    "noise-exposure": (v, o) => sound(`Over ${n(v.hours)} hours, counted as an 8-hour day`, o[0], 85),
    "noise-add": (v, o) => bars("Decibels do not simply add", [["First source", v.l1], ["Second source", v.l2], ["Together", o[0], "vz-accent"]], "dB(A)"),
    "noise-distance": (v, o) => sound(`At ${n(v.r2)} m, from ${n(v.l1)} at ${n(v.r1)} m`, o[0]),
    hearing: (v, o) => scale("At the ear, under the protection", o[0], "dB(A)", 40, 130, [{ at: 70, label: "70: too quiet" }, { at: 85, label: "85", limit: true }, { at: clamp(v.lc, 40, 130), label: `outside ${n(v.lc)}` }], o[0] > 85 || o[0] < 70,
      o[0] > 85 ? "Still too loud: choose a higher SNR" : o[0] < 70 ? "Too much: alarms may not be heard" : "Good: protected and still able to hear"),
    "wbgt-out": (v, o) => scale("Heat stress index", o[0], "°C WBGT", 15, 40, [{ at: 26, label: "26 heavy work" }, { at: 28, label: "28 moderate" }], false, ""),
    "wbgt-in": (v, o) => scale("Heat stress index", o[0], "°C WBGT", 15, 40, [{ at: 26, label: "26 heavy work" }, { at: 28, label: "28 moderate" }], false, ""),
    hav: (v, o) => scale("Vibration over the day, A(8)", o[0], "m/s²", 0, 10, [{ at: 2.5, label: "2.5 act", limit: true }, { at: 5, label: "5 limit", limit: true }], o[0] > 2.5, o[0] > 5 ? "Above the 5 limit: stop using the tool" : o[0] > 2.5 ? "Above the 2.5 action value" : "Below the action value"),
    "niosh-lift": (v, o) => bars("This lift against what most people can do safely", [["This lift", v.kg, v.kg > o[0] ? "vz-bad" : "vz-main"], ["Recommended", o[0], "vz-s1"]], "kg") .replace("</svg>", `${verdict(o[1] <= 1, o[1] <= 1 ? "Acceptable for most workers" : `${n(o[1])} times the recommended weight`, 12, 170)}</svg>`),
    twa: (v, o) => {
      const s = [[v.c1, v.t1], [v.c2, v.t2], [v.c3, v.t3]].filter(x => x[1] > 0), hours = Math.max(8, s.reduce((a, x) => a + x[1], 0)), top = Math.max(v.lim, o[0], ...s.map(x => x[0]), .001) * 1.12, x = (h) => 34 + h / hours * 310, y = (c) => 168 - c / top * 130;
      let at = 0;
      return svg(`Average over 8 hours ${n(o[0])}, limit ${n(v.lim)} mg/m³`, `${line(34, 168, 344, 168)}${s.map(([c, h], i) => { const a = at; at += h; return rect(x(a) + 1, y(c), x(at) - x(a) - 2, 168 - y(c), "vz-soft") + t((x(a) + x(at)) / 2, 183, `${n(h)} h`, "vz-m", "middle") + t((x(a) + x(at)) / 2, y(c) - 4, n(c), "vz-t", "middle"); }).join("")}
        ${line(34, y(v.lim), 344, y(v.lim), "vz-limit")}${t(344, y(v.lim) - 5, `limit ${n(v.lim)}`, "vz-m", "end")}${line(34, y(o[0]), 344, y(o[0]), "vz-avg")}${t(34, 18, `8-hour average ${n(o[0])} mg/m³`, "vz-b")}`
        + verdict(o[1] <= 100, o[1] <= 100 ? "Within the limit you entered" : "Above the limit you entered", 34, 204));
    },
    purge: (v, o) => {
      const T = Math.max(o[1], .1), k = Math.log(v.c0 / v.c1), pts = Array.from({ length: 41 }, (_, i) => [40 + i / 40 * 300, 160 - Math.exp(-k * i / 40 * 1.2) * 120]), yt = 160 - v.c1 / v.c0 * 120;
      return k > 0 ? svg(`After ${n(o[1])} minutes the level falls from ${n(v.c0)} to ${n(v.c1)}`, `${line(40, 160, 340, 160)}${path(pts, "vz-curve")}${line(40, yt, 340, yt, "vz-limit")}${t(338, yt - 6, `target ${n(v.c1)}`, "vz-m", "end")}
        ${dot(40 + 250, yt, 6, "vz-main vz-ring")}${t(290, 177, `${n(T)} min`, "vz-b", "middle")}${t(46, 34, `now ${n(v.c0)}`, "vz-b")}${t(180, 202, "Test the air before anyone goes in.", "vz-m", "middle")}`) : "";
    },
    blast: (v, o) => {
      const ok = o[0] <= v.lim, r = clamp(300 * Math.sqrt(Math.min(o[0] / v.lim, 4)) / 2, 14, 330);
      return svg(`Estimated vibration ${n(o[0])} mm/s at ${n(v.d)} metres, limit ${n(v.lim)}`, `<clipPath id="vzb"><rect x="0" y="34" width="${W}" height="138"/></clipPath><g clip-path="url(#vzb)">${[1, .72, .46].map((s, i) => dot(30, 150, p(r * s), "vz-wave" + (i ? " vz-in" : ""))).join("")}</g>${line(0, 152, W, 152, "vz-ground")}
        ${dot(30, 150, 7, "vz-dark")}${t(12, 168, `${n(v.w)} kg`, "vz-b")}${poly([[300, 152], [300, 128], [316, 114], [332, 128], [332, 152]], ok ? "vz-main" : "vz-bad")}${t(316, 168, `${n(v.d)} m away`, "vz-b", "middle")}
        ${t(12, 24, `${n(o[0])} mm/s at the house`, "vz-lg")}${t(348, 24, `limit ${n(v.lim)}`, "vz-m", "end")}` + verdict(ok, ok ? "Within the limit you entered" : `Too strong: ${n(o[1])} kg or less per delay`, 12, 200));
    },
    "limit-check": (v, o) => share(`${n(v.result)} against a limit of ${n(v.limit)}`, o[0], o[0] > 100 ? "Above the limit you entered" : "Within the limit you entered", o[0] > 100),
    "water-permit": (v, o) => share("Of the permitted daily water", o[1], o[1] > 100 ? "Above the limit you entered" : "Within the limit you entered", o[1] > 100, `${n(o[0])} m³ a day`),
    "waste-diversion": (v, o) => share("Kept out of landfill", o[0], "", false, `${n(v.recycled)} of ${n(v.total)} t`),
    removal: (v, o) => bars(`${n(o[0])}% removed`, [["Coming in", v.cin, "vz-s2"], ["Going out", v.cout, "vz-main"]], "mg/l"),
    compaction: (v, o) => bars(`Compaction against ${n(v.spec)}% specified`, [["Reached", o[1], o[2] >= 0 ? "vz-main" : "vz-bad"], ["Specified", v.spec, "vz-s1"]], "%").replace("</svg>", `${verdict(o[2] >= 0, o[2] >= 0 ? "Passes" : "Fails: compact again and retest", 12, 170)}</svg>`),
    concrete: (v, o) => bars("Strength you can rely on", [["Average cube", v.avg, "vz-s1"], ["Characteristic", o[0], o[1] >= 0 ? "vz-main" : "vz-bad"], ["Specified", v.spec, "vz-s1"]], "MPa"),
    "incident-cost": (v, o) => bars(`Total ${n(o[0])}`, [["Medical", v.med], ["Repairs", v.rep], ["Lost hours", v.hrs * v.rate], ["Lost production", v.down], ["Fines, legal", v.fine]].sort((a, b) => b[1] - a[1]), "money"),
    copq: (v, o) => bars(`Total ${n(o[0])}, or ${n(o[1])}% of sales`, [["Scrap", v.scrap], ["Rework", v.rew], ["Returns", v.ret]].sort((a, b) => b[1] - a[1]), "money"),
    oee: (v, o) => bars("What is holding the machine back", [["Availability", o[1]], ["Performance", o[2]], ["Quality", o[3]], ["OEE", o[0], "vz-accent"]], "%"),
    "rolled-yield": (v, o) => bars("What gets through first time", [["After step 1", v.y1], ["After step 2", v.y1 * v.y2 / 100], ["After step 3", v.y1 * v.y2 * v.y3 / 1e4], ["After step 4", o[0], "vz-accent"]], "%"),
    dpmo: (v, o) => {
      const bad = clamp(Math.round(100 - o[1]), 0, 100), some = o[0] > 0 && bad === 0;
      return svg(`${n(o[1])}% free of defects`, `${Array.from({ length: 100 }, (_, i) => rect(16 + (i % 20) * 16.6, 66 + Math.floor(i / 20) * 20, 13, 16, i < bad ? "vz-bad" : "vz-main", 2)).join("")}${t(16, 22, "Out of 100 chances", "vz-m")}${t(16, 52, `${n(o[1])}% good`, "vz-lg")}${t(16, 192, some ? `Fewer than 1 in 100 fails: ${n(o[0])} in a million` : `${bad} in 100 fail`, "vz-m")}`);
    },
    extinguishers: (v, o) => count(`For ${n(v.area)} m²`, o[0], "extinguishers"),
    lighting: (v, o) => count(`For ${n(v.lux)} lux over ${n(v.area)} m²`, o[0], "fittings"),
    welfare: (v, o) => count(`Toilets for ${n(v.people)} people`, o[0], "toilets", `Also ${n(o[1])} litres of drinking water a day, ${some(o[2], "first aid kit", "first aid kits")}`),
    "first-aiders": (v, o) => count(`First aiders for ${n(v.people)} people`, o[0], "first aiders", `Also ${some(o[1], "fire warden", "fire wardens")}`),
    trees: (v, o) => count(`Seedlings to buy for ${n(v.ha)} hectares`, o[1], "seedlings")
  };

  /* ------------------------------ THE CURVE ------------------------------ */
  // How far the slider can go: the units say most of it, the current value the rest.
  function range(inp, value) {
    const u = inp.unit || "";
    if (inp.key === "ang") return [5, 80];
    if (/0 to 1/.test(u) || /0\.9 to 1/.test(u)) return [/0\.9/.test(u) ? .9 : .05, 1];
    if (u === "%") return [0, inp.key === "om" || inp.key === "or1" ? 18 : 100];
    if (/^dB/.test(u)) return [40, 130];
    if (u === "hours" && /^(h|hours|t\d)$/.test(inp.key)) return [0.5, inp.key === "h" || inp.key === "hours" ? 16 : 8];
    if (u === "°C") return [10, 50];
    const lo = inp.min !== undefined ? inp.min : 0, hi = Math.max(Math.abs(value || 1) * 2, lo + 1);
    return [lo, inp.max !== undefined ? Math.min(inp.max, hi) : hi];
  }
  const stepFor = (lo, hi) => { const raw = (hi - lo) / 100, m = Math.pow(10, Math.floor(Math.log10(raw))); return m * (raw / m >= 5 ? 5 : raw / m >= 2 ? 2 : 1); };

  function curve(calc, vars, key, bounds, evalFn) {
    const inp = calc.inputs.find(i => i.key === key), out = calc.outputs[0], [lo, hi] = bounds, pts = [];
    for (let i = 0; i <= 48; i++) { const x = lo + (hi - lo) * i / 48, y = evalFn(out.expr, { ...vars, [key]: x }); if (y !== null && Number.isFinite(y)) pts.push([x, y]); }
    const now = evalFn(out.expr, vars);
    if (pts.length < 3 || now === null) return "";
    // A formula that shoots to infinity near zero would flatten everything else.
    const top = Math.min(Math.max(...pts.map(q => q[1])), Math.max(Math.abs(now) * 4, 1e-9)), bottom = Math.min(0, ...pts.map(q => q[1])), X = (x) => 44 + (x - lo) / (hi - lo || 1) * 296, Y = (y) => 160 - (clamp(y, bottom, top) - bottom) / (top - bottom || 1) * 118;
    const seen = pts.filter(q => q[1] <= top), cx = clamp(X(vars[key]), 44, 340), left = cx < 200;
    return svg(`${out.label} as ${inp.label} changes. Now ${n(now)} ${out.unit}`, `${t(12, 20, cut(`${out.label}, if "${inp.label.toLowerCase()}" changes`, 58), "vz-m")}${line(44, 160, 340, 160)}${[0, .5, 1].map(q => `${line(44, 160 - q * 118, 340, 160 - q * 118, "vz-grid")}${t(39, 164 - q * 118, axis(bottom + (top - bottom) * q), "vz-m", "end")}`).join("")}
      ${seen.length > 1 ? path(seen.map(q => [X(q[0]), Y(q[1])]), "vz-curve") : ""}${line(cx, 160, cx, Y(now), "vz-dash")}${dot(cx, Y(now), 8, "vz-main vz-ring")}
      ${t(clamp(cx, 90, 290), clamp(Y(now) - 20, 36, 140), cut(`${axis(now)} ${out.unit}`, 26), "vz-b vz-halo", "middle")}${t(44, 178, n(lo), "vz-m")}${t(340, 178, n(hi), "vz-m", "end")}${t(192, 200, `${cut(`${inp.label} (${inp.unit || "no unit"})`, 38)}. Drag the dot.`, "vz-m", "middle")}
      <rect x="44" y="30" width="296" height="135" class="vz-hit"/>`, `data-curve data-lo="${lo}" data-hi="${hi}"`);
  }

  function draw(calc, vars, key, bounds, evalFn) {
    const outs = calc.outputs.map(o => evalFn(o.expr, vars)), scene = SCENES[calc.id];
    if (scene && !outs.some(o => o === null)) { const s = scene(vars, outs); if (s) return s; }
    return curve(calc, vars, key, bounds, evalFn);
  }

  /* ------------------------------ FORM PREVIEWS -------------------------- */
  /* Where this result sits between its limits, among the earlier ones. */
  function reading(value, min, max, past, unit) {
    const lim = [min, max].filter(Number.isFinite), all = [value, ...lim, ...past], lo = Math.min(...all, 0), hi = Math.max(...all) * 1.12 || 1, X = (v) => 24 + (v - lo) / (hi - lo || 1) * 312;
    const over = Number.isFinite(max) && value > max, under = Number.isFinite(min) && value < min, bad = over || under;
    const a = Number.isFinite(min) ? X(min) : 24, b = Number.isFinite(max) ? X(max) : 336;
    return svg(`Result ${n(value)} ${unit}. ${lim.length ? (bad ? "Outside" : "Inside") + " the limits" : "No limit entered"}`, `${t(24, 24, "This result", "vz-m")}${t(24, 60, `${n(value)} ${unit}`, "vz-xl")}
      ${rect(24, 96, 312, 22, "vz-track", 4)}${lim.length ? rect(a, 96, b - a, 22, "vz-soft", 4) : ""}${past.slice(-24).map(v => dot(X(v), 107, 4, "vz-past")).join("")}
      ${[min, max].map((v, i) => Number.isFinite(v) ? `${line(X(v), 88, X(v), 126, "vz-limit")}${t(clamp(X(v), 40, 320), 142, `${i ? "highest" : "lowest"} ${n(v)}`, "vz-m", "middle")}` : "").join("")}${dot(X(value), 107, 9, bad ? "vz-bad vz-ring" : "vz-main vz-ring")}
      ${lim.length ? verdict(!bad, over ? `${n(value - max)} ${unit} above the highest allowed` : under ? `${n(min - value)} ${unit} below the lowest allowed` : "Inside the limits you entered", 24, 184) : t(24, 184, "Enter the limit from your permit to compare.", "vz-m")}
      ${past.length ? t(336, 184, `grey: ${past.length} earlier`, "vz-m", "end") : ""}`);
  }
  /* The square this risk falls in. */
  function risk(l, s, bandOf) {
    const c = 32, x0 = 60, y0 = 14;
    let cells = "";
    for (let r = 5; r >= 1; r--) for (let q = 1; q <= 5; q++) { const on = r === l && q === s, x = x0 + (q - 1) * c, y = y0 + (5 - r) * c; cells += rect(x + 1, y + 1, c - 2, c - 2, `vz-band vz-${bandOf(r * q).status}${on ? " vz-on" : ""}`, 4) + t(x + c / 2, y + c / 2 + 4, r * q, on ? "vz-b" : "vz-m", "middle"); }
    const b = bandOf(l * s);
    return svg(`Likelihood ${l}, severity ${s}, score ${l * s}: ${b.label}`, `${cells}${t(x0 + 80, y0 + 178, "Severity 1 to 5", "vz-m", "middle")}<text transform="translate(48 ${y0 + 80}) rotate(-90)" text-anchor="middle" class="vz-m">Likelihood</text>
      ${t(240, 60, "Score", "vz-m")}${t(240, 96, l * s, "vz-xl")}${t(240, 122, b.label, "vz-lg")}${t(240, 146, `${l} × ${s}`, "vz-m")}`);
  }
  /* Where the waste goes, with this load added. */
  const waste = (rows) => bars("All loads by route, with this one added", rows, "kg");

  /* Counts by outcome, as one bar whose parts are named beneath it. */
  function split(title, parts, named) {
    const all = parts.reduce((a, x) => a + x[1], 0) || 1, shown = parts.filter(x => x[1] > 0);
    let at = 0;
    return `<figure class="vz-split" role="img" aria-label="${esc(`${title}: ${parts.map(x => `${x[0]} ${x[1]}`).join(", ")}`)}">${named ? `<h4>${esc(title)}</h4>` : ""}<svg viewBox="0 0 600 26" preserveAspectRatio="none" aria-hidden="true">${shown.map(([, v, c]) => { const w = v / all * 600, r = rect(at + (at ? 1 : 0), 0, w - 2, 26, c, 3); at += w; return r; }).join("")}</svg>
      <figcaption>${parts.map(([name, v, c]) => `<span><svg viewBox="0 0 10 10" aria-hidden="true">${rect(0, 0, 10, 10, c, 2)}</svg><b>${v}</b> ${esc(name)}</span>`).join("")}</figcaption></figure>`;
  }

  return { draw, curve, range, stepFor, reading, risk, waste, split, hasScene: (id) => !!SCENES[id], SCENES: Object.keys(SCENES) };
})();
