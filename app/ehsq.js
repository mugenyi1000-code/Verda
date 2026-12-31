/* Verda EHSQ — the checks and the arithmetic behind the safety, health,
   environment and quality registers.
   -----------------------------------------------------------------------
   Pure functions: nothing here touches the page or the saved state, so every
   rule can be run against a known answer (tools/check-ehsq.js). Screens live
   in app.js. */
const VerdaEHSQ = (() => {
  "use strict";

  /* A deliberately limited expression evaluator for calculator formulas. Only
     numbers, the named inputs, arithmetic and the functions below are accepted;
     anything else is rejected rather than executed. */
  const FNS = {
    ceil: Math.ceil, floor: Math.floor, round: Math.round, log10: Math.log10, ln: Math.log, exp: Math.exp,
    sqrt: Math.sqrt, pow: Math.pow, min: Math.min, max: Math.max, abs: Math.abs,
    cosd: (deg) => Math.cos(deg * Math.PI / 180), tand: (deg) => Math.tan(deg * Math.PI / 180)
  };
  /* Read, not run: the hosted page's security policy forbids turning text into
     code, and a formula never needs it. Unknown words give no answer. */
  function evalFormula(expr, vars) {
    const words = String(expr).match(/\d+\.?\d*(?:e[+-]?\d+)?|\.\d+|[A-Za-z_]\w*|[-+*/(),]|\S/g) || [];
    let at = 0;
    const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
    const need = (w) => { if (words[at++] !== w) throw new Error("formula"); };
    const sum = () => { let v = product(); while (words[at] === "+" || words[at] === "-") v = words[at++] === "+" ? v + product() : v - product(); return v; };
    const product = () => { let v = factor(); while (words[at] === "*" || words[at] === "/") v = words[at++] === "*" ? v * factor() : v / factor(); return v; };
    const factor = () => {
      const w = words[at++];
      if (w === "-") return -factor();
      if (w === "+") return factor();
      if (w === "(") { const v = sum(); need(")"); return v; }
      if (/^[\d.]/.test(w || "")) { const v = Number(w); if (Number.isNaN(v)) throw new Error("formula"); return v; }
      if (own(vars, w)) return Number(vars[w]);
      if (!own(FNS, w)) throw new Error("formula");
      need("(");
      const args = [sum()];
      while (words[at] === ",") { at++; args.push(sum()); }
      need(")");
      return FNS[w](...args);
    };
    try { const v = sum(); return at === words.length && Number.isFinite(v) ? v : null; } catch (e) { return null; }
  }

  /* ------------------------------ CALCULATORS ----------------------------
     inputs:  [key, label, unit, default?]
     outputs: [label, unit, formula, {limit, good, ok, bad}?] */
  const calc = (id, group, name, basis, inputs, outputs, note) => ({
    id, group, name, basis, note,
    inputs: inputs.map(([key, label, unit, def]) => ({ key, label, unit, ...(def === undefined ? {} : { default: def }) })),
    outputs: outputs.map(([label, unit, expr, compare], i) => ({ key: "o" + i, label, unit, expr, ...(compare ? { compare } : {}) }))
  });
  const lower = (limit, ok, bad) => ({ limit, good: "lower", ok, bad });
  const higher = (limit, ok, bad) => ({ limit, good: "higher", ok, bad });

  const calculators = [
    /* ---- Safety ---- */
    calc("fall-clearance", "Safety", "Fall clearance under a lanyard",
      "Free space needed below the anchor: lanyard length, plus how far the shock absorber extends, plus the distance from the harness D-ring to the feet, plus a safety margin.",
      [["lan", "Lanyard length", "m", 2], ["abs1", "Shock absorber extension", "m", 1.75], ["dr", "D-ring to feet", "m", 1.5], ["mar", "Safety margin", "m", 1], ["avail", "Clear height below the anchor", "m"]],
      [["Clearance needed below the anchor", "m", "lan + abs1 + dr + mar"],
       ["Clearance to spare", "m", "avail - (lan + abs1 + dr + mar)", higher(0, "Enough clearance", "Not enough: the person would hit the ground")]],
      "Use the extension printed on the lanyard label. It assumes the anchor does not stretch and there is no swing."),
    calc("sling-load", "Safety", "Load on each sling leg",
      "Tension per leg = load ÷ (legs sharing the load × cosine of the leg's angle from vertical). The flatter the sling, the higher the tension.",
      [["load", "Load weight", "tonnes"], ["legs", "Legs sharing the load", "legs", 2], ["ang", "Leg angle from vertical", "degrees", 45], ["wll", "Working load limit of one leg", "tonnes"]],
      [["Tension in each leg", "tonnes", "load / (legs * cosd(ang))"],
       ["Share of the working load limit used", "%", "100 * load / (legs * cosd(ang)) / wll", lower(100, "Within the working load limit", "Overloaded: do not lift")]],
      "On a rigid load, count only two legs of a four-leg sling as sharing the weight. Above 60° from vertical, do not lift. A lift plan by a competent person still governs."),
    calc("stopping", "Safety", "Vehicle stopping distance",
      "Reaction distance plus braking distance: v × t + v² ÷ (2 × g × friction).",
      [["kmh", "Speed", "km/h"], ["t", "Driver reaction time", "seconds", 1.5], ["mu", "Road friction", "0 to 1", 0.4]],
      [["Distance covered before braking", "m", "kmh / 3.6 * t"], ["Total stopping distance", "m", "kmh / 3.6 * t + pow(kmh / 3.6, 2) / (2 * 9.81 * mu)"]],
      "Friction is roughly 0.7 on dry tarmac, 0.4 on wet tarmac or dry gravel and 0.2 or less on wet clay. Level ground is assumed; loaded trucks and downhill grades need more."),
    calc("ladder", "Safety", "Ladder set-up (4 to 1)",
      "A leaning ladder is stable at about 75°: one unit out for every four up.",
      [["ht", "Height of the resting point", "m"]],
      [["Distance of the feet from the wall", "m", "ht / 4"], ["Ladder length, reaching 1 m past the landing", "m", "sqrt(ht * ht + ht * ht / 16) + 1.03"]],
      "For short, light work only. Tie the ladder and keep three points of contact."),
    calc("extinguishers", "Safety", "Fire extinguishers for a floor area",
      "Number = floor area ÷ area covered by one extinguisher, and never fewer than two.",
      [["area", "Floor area", "m²"], ["cover", "Area covered by one extinguisher", "m²", 200]],
      [["Extinguishers needed", "units", "max(2, ceil(area / cover))"]],
      "200 m² per 13A extinguisher is a common planning figure. Your fire code and the travel distance decide the real number."),
    calc("incident-cost", "Safety", "What an incident really costs",
      "Adds the costs that rarely reach the incident report, then divides by your profit margin to show the sales needed to earn it back.",
      [["med", "Medical and compensation", "money", 0], ["rep", "Repair and replacement", "money", 0], ["hrs", "Hours lost by everyone involved", "hours"], ["rate", "Average labour cost", "money per hour"], ["down", "Production lost while stopped", "money", 0], ["fine", "Fines and legal costs", "money", 0], ["mar", "Profit margin", "%", 10]],
      [["Total cost", "money", "med + rep + hrs * rate + down + fine"], ["Sales needed to recover it", "money", "(med + rep + hrs * rate + down + fine) / (mar / 100)"]],
      "Your own figures only. Verda does not apply an 'iceberg' multiplier, because published ratios vary too widely to rely on."),
    calc("trench", "Safety", "Trench slope set-back",
      "Horizontal set-back on each side = depth ÷ tangent of the slope angle.",
      [["dep", "Trench depth", "m"], ["base", "Width at the bottom", "m", 0.8], ["ang", "Safe slope angle", "degrees", 45]],
      [["Set-back on each side", "m", "dep / tand(ang)"], ["Width at the top", "m", "base + 2 * dep / tand(ang)"]],
      "OSHA uses 53° for type A soil, 45° for type B and 34° for type C. When in doubt, assume the weakest. Any trench can kill: a competent person must inspect it before entry."),

    /* ---- Occupational health ---- */
    calc("wbgt-out", "Occupational health", "Heat stress index (WBGT), in the sun",
      "ISO 7243: 0.7 × natural wet bulb + 0.2 × globe + 0.1 × air temperature.",
      [["nwb", "Natural wet bulb temperature", "°C"], ["gl", "Globe temperature", "°C"], ["air", "Air temperature", "°C"]],
      [["WBGT", "°C", "0.7 * nwb + 0.2 * gl + 0.1 * air"]],
      "As a guide, ACGIH screening for people used to the heat and working continuously is about 28 °C for moderate and 26 °C for heavy work. Lower for new workers. Check your national limit."),
    calc("wbgt-in", "Occupational health", "Heat stress index (WBGT), indoors or shade",
      "ISO 7243: 0.7 × natural wet bulb + 0.3 × globe temperature.",
      [["nwb", "Natural wet bulb temperature", "°C"], ["gl", "Globe temperature", "°C"]],
      [["WBGT", "°C", "0.7 * nwb + 0.3 * gl"]], "Use the outdoor version whenever the sun reaches the worker."),
    calc("niosh-lift", "Occupational health", "Manual lifting (NIOSH equation)",
      "Recommended weight limit = 23 kg reduced for reach, height, travel, twisting, frequency and grip. Lifting index = weight ÷ that limit.",
      [["kg", "Weight lifted", "kg"], ["hd", "Hands to ankles, horizontal", "cm", 25], ["vh", "Hand height at the start", "cm", 75], ["dt", "Vertical travel", "cm", 25], ["tw", "Twist", "degrees", 0], ["fm", "Frequency factor", "0 to 1", 1], ["cm1", "Grip factor", "0.9 to 1", 1]],
      [["Recommended weight limit", "kg", "23 * min(1, 25 / max(hd, 25)) * (1 - 0.003 * abs(vh - 75)) * min(1, 0.82 + 4.5 / max(dt, 25)) * (1 - 0.0032 * tw) * fm * cm1"],
       ["Lifting index", "", "kg / (23 * min(1, 25 / max(hd, 25)) * (1 - 0.003 * abs(vh - 75)) * min(1, 0.82 + 4.5 / max(dt, 25)) * (1 - 0.0032 * tw) * fm * cm1)", lower(1, "Acceptable for most workers", "Redesign the lift")]],
      "Valid for a reach up to 63 cm, a hand height up to 175 cm and a twist up to 135°. Frequency and grip factors come from the NIOSH tables; 1 means occasional lifts with good handles."),
    calc("hav", "Occupational health", "Hand-arm vibration, A(8)",
      "A(8) = vibration level × √(trigger time ÷ 8 hours).",
      [["a", "Vibration level of the tool", "m/s²"], ["h", "Trigger time a day", "hours"]],
      [["Daily exposure A(8)", "m/s²", "a * sqrt(h / 8)", lower(2.5, "Below the 2.5 action value", "Above the 2.5 action value")],
       ["Time until the 5 m/s² limit", "hours", "8 * pow(5 / a, 2)"]],
      "2.5 and 5 m/s² are the EU and UK action and limit values. Use the maker's in-use figure, not the bench-test figure, where you have it."),
    calc("noise-add", "Occupational health", "Two noise sources together",
      "Decibels add on a log scale: 10 × log₁₀(10^(L1/10) + 10^(L2/10)). Two equal sources add 3 dB, not double.",
      [["l1", "First source", "dB(A)"], ["l2", "Second source", "dB(A)"]],
      [["Combined level", "dB(A)", "10 * log10(pow(10, l1 / 10) + pow(10, l2 / 10))"]]),
    calc("noise-distance", "Occupational health", "Noise at a distance",
      "Outdoors, from a single source: level falls by 20 × log₁₀(distance ratio), or 6 dB each time the distance doubles.",
      [["l1", "Measured level", "dB(A)"], ["r1", "Distance where measured", "m"], ["r2", "Distance to the neighbour", "m"]],
      [["Estimated level there", "dB(A)", "l1 - 20 * log10(r2 / r1)"]],
      "Open ground with no walls, hills or wind. Use it to decide where to measure, not in place of measuring."),
    calc("hearing", "Occupational health", "Noise under hearing protection (SNR)",
      "Level at the ear = C-weighted noise − SNR − allowance for imperfect fitting.",
      [["lc", "Noise level", "dB(C)"], ["snr", "SNR on the packet", "dB"], ["der", "Allowance for real-world fit", "dB", 4]],
      [["Level at the ear", "dB(A)", "lc - snr + der", lower(85, "Below 85 dB(A)", "Still too loud: choose a higher SNR")]],
      "Aim for 70 to 80 dB(A) at the ear. Below 70, people cannot hear alarms or vehicles."),
    calc("twa", "Occupational health", "Average chemical exposure over 8 hours",
      "Time-weighted average = Σ(concentration × hours) ÷ 8.",
      [["c1", "Concentration, task 1", "mg/m³"], ["t1", "Time on task 1", "hours"], ["c2", "Concentration, task 2", "mg/m³", 0], ["t2", "Time on task 2", "hours", 0], ["c3", "Concentration, task 3", "mg/m³", 0], ["t3", "Time on task 3", "hours", 0], ["lim", "Exposure limit", "mg/m³"]],
      [["8-hour average", "mg/m³", "(c1 * t1 + c2 * t2 + c3 * t3) / 8"],
       ["Share of the limit", "%", "100 * (c1 * t1 + c2 * t2 + c3 * t3) / 8 / lim", lower(100, "Within the limit you entered", "Above the limit you entered")]]),
    calc("long-shift", "Occupational health", "Exposure limit for a long shift",
      "Brief and Scala daily adjustment: limit × (8 ÷ h) × ((24 − h) ÷ 16). A longer shift means more exposure and less time to recover.",
      [["lim", "Limit for an 8-hour day", "any unit"], ["h", "Shift length", "hours", 12]],
      [["Limit to use for this shift", "same unit", "lim * min(1, 8 / h * (24 - h) / 16)"]]),
    calc("ppm", "Occupational health", "Gas: ppm to mg/m³",
      "At 25 °C and normal pressure: mg/m³ = ppm × molecular weight ÷ 24.45.",
      [["ppm", "Concentration", "ppm"], ["mw", "Molecular weight", "g/mol"]],
      [["Concentration", "mg/m³", "ppm * mw / 24.45"]], "Molecular weights: CO 28, H₂S 34, SO₂ 64, NO₂ 46, NH₃ 17."),
    calc("purge", "Occupational health", "Time to ventilate a space",
      "Air changes an hour = airflow ÷ volume. Purge time = volume ÷ airflow × ln(start ÷ target), assuming perfect mixing.",
      [["vol", "Volume of the space", "m³"], ["q", "Fresh air supplied", "m³/hour"], ["c0", "Gas level now", "any unit"], ["c1", "Level to reach", "same unit"], ["k", "Mixing safety factor", "1 to 10", 3]],
      [["Air changes", "per hour", "q / vol"], ["Time to purge", "minutes", "60 * k * vol / q * ln(c0 / c1)"]],
      "This never replaces a gas test. Test before entry and keep testing while people are inside."),
    calc("lighting", "Occupational health", "Light fittings for a room",
      "Lumen method: fittings = light level × area ÷ (lumens per fitting × utilisation × maintenance).",
      [["lux", "Light level wanted", "lux", 300], ["area", "Floor area", "m²"], ["lum", "Light from one fitting", "lumens"], ["uf", "Utilisation factor", "0 to 1", 0.6], ["mf", "Maintenance factor", "0 to 1", 0.8]],
      [["Fittings needed", "units", "ceil(lux * area / (lum * uf * mf))"]]),

    /* ---- Environment ---- */
    calc("pollutant-load", "Environment", "Pollution load from a discharge",
      "Load = concentration × flow. A diluted discharge can meet its limit and still carry a heavy load.",
      [["c", "Concentration", "mg/l"], ["q", "Flow", "m³/day"]],
      [["Load", "kg/day", "c * q / 1000"], ["Load", "tonnes/year", "c * q * 365 / 1000000"]]),
    calc("river-mix", "Environment", "Effect of a discharge on a river",
      "Mass balance after full mixing: (river flow × river level + discharge flow × discharge level) ÷ total flow.",
      [["qr", "River flow", "m³/s"], ["cr", "Level upstream", "mg/l"], ["qe", "Discharge flow", "m³/s"], ["ce", "Level in the discharge", "mg/l"]],
      [["Level downstream", "mg/l", "(qr * cr + qe * ce) / (qr + qe)"], ["Dilution", "times", "(qr + qe) / qe"]],
      "Use the dry-season flow: that is when the river has least room to dilute."),
    calc("removal", "Environment", "Treatment plant efficiency",
      "Removal = (in − out) ÷ in.",
      [["cin", "Level coming in", "mg/l"], ["cout", "Level going out", "mg/l"]], [["Removed", "%", "100 * (cin - cout) / cin"]]),
    calc("pond", "Environment", "Settling pond holding time",
      "Holding time = volume ÷ inflow. Surface loading = inflow ÷ surface area.",
      [["vol", "Pond volume, after silt", "m³"], ["q", "Inflow", "m³/hour"], ["area", "Water surface", "m²"]],
      [["Holding time", "hours", "vol / q"], ["Surface loading", "m/hour", "q / area"]],
      "Silt takes up volume. If the holding time has halved since construction, it is time to desilt."),
    calc("runoff", "Environment", "Peak stormwater flow",
      "Rational method: Q = C × i × A ÷ 360.",
      [["c", "Runoff coefficient", "0 to 1", 0.6], ["i", "Rain intensity", "mm/hour"], ["ha", "Area draining", "hectares"]],
      [["Peak flow", "m³/s", "c * i * ha / 360"]],
      "Coefficient: about 0.9 for paving and roofs, 0.6 for bare compacted ground, 0.2 for grass or forest. For areas under about 80 hectares."),
    calc("bund", "Environment", "Bund size for tanks and drums",
      "The bund must hold the greater of 110% of the largest container or 25% of everything stored.",
      [["big", "Largest container", "litres"], ["all", "Total stored", "litres"], ["len", "Bund length inside", "m"], ["wid", "Bund width inside", "m"]],
      [["Capacity needed", "litres", "max(1.1 * big, 0.25 * all)"], ["Wall height needed", "m", "max(1.1 * big, 0.25 * all) / 1000 / (len * wid)"]],
      "110% and 25% are widely used figures; your permit may ask for more. Add height for rainwater, and for the space the tanks themselves take up."),
    calc("stack-o2", "Environment", "Stack result at reference oxygen",
      "Corrected = measured × (20.9 − reference O₂) ÷ (20.9 − measured O₂). It stops a plant diluting its way under a limit.",
      [["c", "Measured level", "mg/Nm³"], ["om", "Measured oxygen", "%"], ["or1", "Reference oxygen", "%", 3]],
      [["Corrected level", "mg/Nm³", "c * (20.9 - or1) / (20.9 - om)"]]),
    calc("blast", "Environment", "Blast vibration at the nearest house",
      "Scaled distance law: PPV = K × (distance ÷ √charge)^−b.",
      [["d", "Distance to the house", "m"], ["w", "Explosive fired in one delay", "kg"], ["k", "Site constant K", "", 1140], ["b", "Site constant b", "", 1.6], ["lim", "Vibration limit", "mm/s"]],
      [["Estimated vibration", "mm/s", "k * pow(d / sqrt(w), 0 - b)"], ["Largest charge per delay for the limit", "kg", "pow(d / pow(k / lim, 1 / b), 2)"]],
      "K 1140 and b 1.6 are average-rock figures. Fit your own from monitored blasts: real sites can differ several times over."),
    calc("rainwater", "Environment", "Rainwater you could collect",
      "Yield = roof area × rainfall × collection efficiency.",
      [["area", "Roof area", "m²"], ["mm", "Rainfall", "mm"], ["eff", "Collected share", "0 to 1", 0.8]], [["Water collected", "m³", "area * mm * eff / 1000"]]),
    calc("trees", "Environment", "Seedlings for restoration",
      "Seedlings = area ÷ spacing², increased for the share expected to die.",
      [["ha", "Area to restore", "hectares"], ["sp", "Spacing between trees", "m", 3], ["surv", "Expected survival", "%", 70]],
      [["Trees at that spacing", "trees", "ceil(ha * 10000 / (sp * sp))"], ["Seedlings to buy", "seedlings", "ceil(ha * 10000 / (sp * sp) / (surv / 100))"]]),

    /* ---- Quality ---- */
    calc("dpmo", "Quality", "Defects per million (DPMO)",
      "DPMO = defects ÷ (units × chances for a defect in each) × 1,000,000.",
      [["def", "Defects found", "defects"], ["un", "Units checked", "units"], ["opp", "Chances for a defect in each unit", "chances", 1]],
      [["Defects per million", "DPMO", "def / (un * opp) * 1000000"], ["Defect-free share", "%", "100 * (1 - def / (un * opp))"]]),
    calc("rolled-yield", "Quality", "Right first time, across steps",
      "Rolled yield multiplies the first-pass yield of every step. Three steps at 95% give 86%, not 95%.",
      [["y1", "Step 1 right first time", "%"], ["y2", "Step 2 right first time", "%"], ["y3", "Step 3 right first time", "%", 100], ["y4", "Step 4 right first time", "%", 100]],
      [["Right first time overall", "%", "100 * y1 / 100 * y2 / 100 * y3 / 100 * y4 / 100"]]),
    calc("oee", "Quality", "Equipment effectiveness (OEE)",
      "OEE = availability × performance × quality.",
      [["plan", "Planned running time", "minutes"], ["down", "Time stopped", "minutes"], ["cyc", "Ideal time per piece", "seconds"], ["made", "Pieces made", "pieces"], ["bad", "Rejected", "pieces", 0]],
      [["OEE", "%", "100 * (made - bad) * cyc / 60 / plan"], ["Availability", "%", "100 * (plan - down) / plan"], ["Performance", "%", "100 * made * cyc / 60 / (plan - down)"], ["Quality", "%", "100 * (made - bad) / made"]]),
    calc("sample-size", "Quality", "How many to check",
      "Sample size for a proportion, corrected for the batch: n = n₀ ÷ (1 + (n₀ − 1) ÷ N), where n₀ = z² × p × (1 − p) ÷ e².",
      [["lot", "Batch or population size", "items"], ["p", "Expected share", "%", 50], ["e", "Margin of error", "± %", 5], ["z", "Confidence factor", "1.96 for 95%", 1.96]],
      [["Items to check at random", "items", "ceil(z * z * p * (100 - p) / (e * e) / (1 + (z * z * p * (100 - p) / (e * e) - 1) / lot))"]],
      "For estimating a rate, such as survey answers or checklist compliance. For accepting a delivery, use the sampling plan named in the contract, such as ISO 2859."),
    calc("copq", "Quality", "Cost of poor quality",
      "Failure costs as a share of sales.",
      [["scrap", "Scrap", "money"], ["rew", "Rework", "money"], ["ret", "Returns and claims", "money", 0], ["sales", "Sales in the same period", "money"]],
      [["Cost of poor quality", "money", "scrap + rew + ret"], ["Share of sales", "%", "100 * (scrap + rew + ret) / sales"]]),
    calc("concrete", "Quality", "Concrete strength from cube tests",
      "Characteristic strength = average − 1.64 × standard deviation: the strength 95% of results should exceed.",
      [["avg", "Average cube strength", "MPa"], ["sd", "Standard deviation", "MPa"], ["spec", "Strength specified", "MPa"]],
      [["Characteristic strength", "MPa", "avg - 1.64 * sd"], ["Margin over the specification", "MPa", "avg - 1.64 * sd - spec", higher(0, "Meets the strength you entered", "Below the strength you entered")]],
      "Needs about 30 results to be meaningful. The contract's own acceptance rule comes first."),
    calc("compaction", "Quality", "Soil compaction",
      "Dry density = wet density ÷ (1 + moisture). Compaction = dry density ÷ maximum dry density.",
      [["wet", "Wet density on site", "kg/m³"], ["w", "Moisture content", "%"], ["mdd", "Maximum dry density from the lab", "kg/m³"], ["spec", "Compaction specified", "%", 95]],
      [["Dry density", "kg/m³", "wet / (1 + w / 100)"], ["Compaction", "%", "100 * wet / (1 + w / 100) / mdd"], ["Margin over the specification", "percentage points", "100 * wet / (1 + w / 100) / mdd - spec", higher(0, "Passes", "Fails: compact again and retest")]])
  ];

  /* The range each method is valid in. Outside it a formula still returns a
     number, and that number is wrong: a sling at 100° works out as slack. */
  const RANGES = {
    "sling-load.ang": [0, 60], "sling-load.legs": [1, 4], "stopping.mu": [0.05, 1], "trench.ang": [1, 89], "incident-cost.mar": [0.1, 100],
    "niosh-lift.hd": [0, 63], "niosh-lift.vh": [0, 175], "niosh-lift.dt": [0, 175], "niosh-lift.tw": [0, 135], "niosh-lift.fm": [0, 1], "niosh-lift.cm1": [0.9, 1],
    "hav.h": [0, 24], "twa.t1": [0, 24], "twa.t2": [0, 24], "twa.t3": [0, 24], "long-shift.h": [1, 23], "purge.k": [1, 10],
    "lighting.uf": [0.05, 1], "lighting.mf": [0.05, 1], "runoff.c": [0, 1], "rainwater.eff": [0, 1], "trees.surv": [1, 100],
    "stack-o2.om": [0, 20], "stack-o2.or1": [0, 20], "rolled-yield.y1": [0, 100], "rolled-yield.y2": [0, 100], "rolled-yield.y3": [0, 100], "rolled-yield.y4": [0, 100],
    "sample-size.p": [0.1, 99.9], "sample-size.e": [0.1, 50]
  };
  Object.entries(RANGES).forEach(([key, [min, max]]) => {
    const [id, input] = key.split(".");
    Object.assign(calculators.find(c => c.id === id).inputs.find(i => i.key === input), { min, max });
  });

  /* ------------------------------ PERMITS --------------------------------
     Two permits can each be safe and still kill together. Pairs are matched on
     the start of the permit type's name; "*" is everything else. */
  const CLASHES = [
    ["Blasting", "*", "Everyone must be outside the exclusion zone. No other work can continue."],
    ["Radiography", "*", "Nobody else may be inside the radiation cordon."],
    ["Hot work", "Line breaking", "Sparks can ignite whatever escapes from the opened line."],
    ["Hot work", "Confined space", "Heat and fumes use up oxygen and can ignite gas in the space."],
    ["Hot work", "Hot work", "Two hot jobs share fire watch and extinguishers. Check each has its own."],
    ["Line breaking", "Confined space", "A release nearby can fill the space while people are inside."],
    ["Lifting", "Work at height", "People at height can be struck by the load or the hook."],
    ["Lifting", "Excavation", "Crane loads near the edge can collapse the trench."],
    ["Lifting", "Vehicle", "Vehicles can enter the drop zone under a load."],
    ["Excavation", "Vehicle", "Vehicles near the edge can collapse the trench."],
    ["Excavation", "Confined space", "Exhaust and heavier gases collect in low ground."],
    ["Excavation", "Electrical", "Digging can hit live cables, or cables believed to be isolated."]
  ];
  function clashReason(a, b) {
    const is = (type, key) => key === "*" || type.startsWith(key);
    const hit = CLASHES.find(([x, y]) => (is(a, x) && is(b, y)) || (is(b, x) && is(a, y)));
    return hit ? hit[2] : null;
  }
  const overlaps = (a, b) => a.start < b.end && b.start < a.end;
  function permitClashes(permit, others) {
    return others.filter(o => o.id !== permit.id && o.status === "Live" && o.client === permit.client && overlaps(permit, o))
      .map(o => ({ other: o, why: clashReason(permit.type, o.type) })).filter(c => c.why);
  }

  /* Entry limits: oxygen 19.5–23.5% and flammables under 10% of the lower
     explosive limit are OSHA 1910.146; CO 35 ppm is the NIOSH limit and H2S
     10 ppm its ceiling. A blank reading is a failed test, never a pass. */
  const GAS = [
    { key: "o2", label: "Oxygen", unit: "%", min: 19.5, max: 23.5 },
    { key: "lel", label: "Flammable gas", unit: "% LEL", min: 0, max: 9.99 },
    { key: "h2s", label: "Hydrogen sulphide", unit: "ppm", min: 0, max: 9.99 },
    { key: "co", label: "Carbon monoxide", unit: "ppm", min: 0, max: 34.99 }
  ];
  function gasProblems(r) {
    return GAS.filter(g => {
      const v = r[g.key];
      return v === "" || v === null || v === undefined || !Number.isFinite(Number(v)) || Number(v) < g.min || Number(v) > g.max;
    }).map(g => {
      const v = r[g.key];
      return v === "" || v === null || v === undefined ? `${g.label} has not been tested` : `${g.label} at ${v} ${g.unit} is outside safe limits`;
    });
  }

  /* ------------------------------ HAZARDS --------------------------------
     A task described in ordinary words, matched to the hazard library. */
  const WORDS = {
    "Fire & explosion": "weld welding grind grinding cutting torch braze fuel petrol diesel gas flame hot solvent",
    "Gravity / work at height": "roof ladder scaffold scaffolding height tower platform climb mast ceiling gutter silo",
    "Geotechnical & ground": "dig digging excavate excavation trench trenching pit slope foundation bench highwall",
    "Vehicles & mobile plant": "truck drive driving forklift reverse haul loader excavator vehicle tractor motorcycle boda tipper",
    "Electrical": "electric electrical cable wiring panel generator transformer socket switchgear solar battery",
    "Chemical": "chemical acid paint painting pesticide spray caustic cyanide mercury cement chlorine lime",
    "Confined space & atmosphere": "tank manhole sewer silo vessel pit tunnel latrine septic confined",
    "Ergonomic & manual handling": "carry carrying lift lifting load loading unload sacks bags push pull stacking bricks",
    "Mechanical": "conveyor crusher machine mixer saw press lathe rotating blade pump belt mill repair maintenance",
    "Noise & vibration": "drill drilling jackhammer breaker compactor blast generator grinding crusher noise",
    "Pressure & thermal": "boiler steam compressor pressure cylinder furnace kiln oven hydraulic",
    "Biological": "waste sewage latrine clinic hospital animal carcass abattoir medical mosquito",
    "Radiation": "xray radiography gauge radioactive",
    "Environmental": "spill effluent discharge river wetland dust drain oil",
    "Community & security": "road village school public community night cash guard"
  };
  const words = (s) => String(s || "").toLowerCase().replace(/x-ray/g, "xray").match(/[a-z]{3,}/g) || [];
  function suggestHazards(task, library, max = 8) {
    const said = new Set(words(task));
    if (!said.size) return [];
    const common = new Set(["and", "the", "for", "with", "from", "into", "work", "working", "using", "use", "site", "new", "area", "near", "are"]);
    const scored = library.map((row, i) => {
      const cat = (WORDS[row.category] || "").split(" ").filter(w => said.has(w)).length;
      const own = new Set(words(row.hazard)); let direct = 0;
      said.forEach(w => { if (!common.has(w) && w.length > 3 && [...own].some(o => o === w || o.startsWith(w.slice(0, 5)) && w.length > 4)) direct++; });
      return { row, i, score: cat * 2 + direct * 3 };
    }).filter(x => x.score > 0).sort((a, b) => b.score - a.score || a.i - b.i);
    // No more than three from one category, so one loud word cannot hide the rest.
    const seen = {}, out = [];
    for (const { row } of scored) {
      if ((seen[row.category] = (seen[row.category] || 0) + 1) > 3) continue;
      out.push(row);
      if (out.length === max) break;
    }
    return out;
  }

  /* Which hazard category a permit, a reading or a complaint points at. */
  const PERMIT_HAZARD = { "Hot work": "Fire & explosion", "Confined": "Confined space & atmosphere", "Work at height": "Gravity / work at height", "Excavation": "Geotechnical & ground", "Electrical": "Electrical", "Lifting": "Mechanical", "Line breaking": "Process & asset integrity", "Radiography": "Radiation", "Blasting": "Noise & vibration", "Vehicle": "Vehicles & mobile plant", "Road": "Vehicles & mobile plant" };
  const permitHazard = (type) => (Object.entries(PERMIT_HAZARD).find(([k]) => type.startsWith(k)) || [])[1] || null;
  const mediumHazard = (medium) => /noise|vibration/i.test(medium) ? "Noise & vibration" : /occupational/i.test(medium) ? "Chemical" : "Environmental";

  /* signals: [{category, reason, weight}] → today's talk. With nothing to go on
     it rotates by day, so a quiet site still hears something different. */
  function pickTalk(signals, library, dayNumber) {
    const cats = [...new Set(library.map(h => h.category))];
    const tally = {};
    signals.filter(s => cats.includes(s.category)).forEach(s => {
      const t = tally[s.category] || (tally[s.category] = { category: s.category, weight: 0, reasons: [] });
      t.weight += s.weight; if (!t.reasons.includes(s.reason)) t.reasons.push(s.reason);
    });
    const best = Object.values(tally).sort((a, b) => b.weight - a.weight)[0];
    const category = best ? best.category : cats[dayNumber % cats.length];
    const pool = library.filter(h => h.category === category);
    const from = dayNumber % pool.length;
    return { category, reasons: best ? best.reasons : [], hazards: [...pool.slice(from), ...pool.slice(0, from)].slice(0, 3) };
  }

  /* ----------------------------- MONITORING ------------------------------
     points: [{date, value}] oldest first. A straight line through the last
     eight results, and only if it genuinely fits, says when a limit would be
     crossed. */
  const DAY = 86400000;
  const outside = (v, lim) => (lim.max !== null && v > lim.max) || (lim.min !== null && v < lim.min);
  function trend(points, lim) {
    const last = points[points.length - 1];
    if (!last) return { state: "none" };
    if (outside(last.value, lim)) return { state: "over" };
    const pts = points.slice(-8), n = pts.length;
    if (n >= 4) {
      const x = pts.map(p => (Date.parse(p.date) - Date.parse(pts[0].date)) / DAY), y = pts.map(p => p.value);
      const mx = x.reduce((a, b) => a + b) / n, my = y.reduce((a, b) => a + b) / n;
      const sxx = x.reduce((s, v) => s + (v - mx) ** 2, 0), syy = y.reduce((s, v) => s + (v - my) ** 2, 0);
      const sxy = x.reduce((s, v, i) => s + (v - mx) * (y[i] - my), 0);
      if (sxx > 0 && syy > 0) {
        const slope = sxy / sxx, r2 = sxy * sxy / (sxx * syy);
        const target = slope > 0 ? lim.max : lim.min;
        if (target !== null && r2 >= 0.5) {
          const days = Math.ceil((target - (my + slope * (x[n - 1] - mx))) / slope);
          if (days <= 90) return { state: "heading", days: Math.max(0, days), date: new Date(Date.parse(last.date) + Math.max(0, days) * DAY).toISOString().slice(0, 10) };
        }
      }
    }
    if (lim.max !== null && lim.max > 0 && last.value >= 0.8 * lim.max) return { state: "near" };
    return { state: "ok" };
  }

  /* ------------------------------ CHEMICALS ------------------------------ */
  const CHEM_CLASSES = ["Flammable", "Oxidiser", "Acid", "Alkali", "Cyanide or sulphide", "Water-reactive", "Explosive", "Compressed gas", "Toxic", "Harmful or irritant", "Harmful to the environment", "Not hazardous"];
  const CHEM_CLASH = [
    ["Flammable", "Oxidiser", "fire that feeds itself"],
    ["Acid", "Alkali", "violent heat and spitting"],
    ["Acid", "Cyanide or sulphide", "deadly gas"],
    ["Acid", "Oxidiser", "toxic gas or fire"],
    ["Acid", "Water-reactive", "fire or toxic gas"],
    ["Water-reactive", "Alkali", "fire or toxic gas, as most alkalis are stored in water"],
    ["Compressed gas", "Flammable", "cylinders exploding in a fire"]
  ];
  function chemClashes(chems) {
    const out = [];
    chems.forEach((a, i) => chems.slice(i + 1).forEach(b => {
      if (a.client !== b.client || String(a.area).trim().toLowerCase() !== String(b.area).trim().toLowerCase()) return;
      const pair = CHEM_CLASH.find(([x, y]) => (a.hazard === x && b.hazard === y) || (a.hazard === y && b.hazard === x));
      const boom = a.hazard !== b.hazard && (a.hazard === "Explosive" || b.hazard === "Explosive");
      if (pair || boom) out.push({ a, b, why: pair ? pair[2] : "explosives must be stored alone" });
    }));
    return out;
  }

  /* ------------------------------- QUALITY -------------------------------
     Individuals chart: limits at the mean ± 2.66 × the average moving range. */
  function spc(values, lsl, usl) {
    const n = values.length;
    if (n < 5) return null;
    const mean = values.reduce((a, b) => a + b, 0) / n;
    const mr = values.slice(1).reduce((s, v, i) => s + Math.abs(v - values[i]), 0) / (n - 1);
    const sigma = mr / 1.128, ucl = mean + 2.66 * mr, lcl = mean - 2.66 * mr;
    const flags = new Map();
    values.forEach((v, i) => { if (v > ucl || v < lcl) flags.set(i, "outside the control limits"); });
    for (let i = 7; i < n; i++) {
      const w = values.slice(i - 7, i + 1);
      if (w.every(v => v > mean) || w.every(v => v < mean)) flags.set(i, flags.get(i) || "eight in a row on one side of the average");
    }
    for (let i = 5; i < n; i++) {
      const d = values.slice(i - 4, i + 1).map((v, j) => v - values[i - 5 + j]);
      if (d.every(x => x > 0) || d.every(x => x < 0)) flags.set(i, flags.get(i) || "six in a row moving one way");
    }
    const has = (x) => x !== null && Number.isFinite(x);
    const sides = sigma > 0 ? [has(usl) ? (usl - mean) / (3 * sigma) : null, has(lsl) ? (mean - lsl) / (3 * sigma) : null].filter(x => x !== null) : [];
    return {
      n, mean, sigma, ucl, lcl, flags,
      cp: sigma > 0 && has(usl) && has(lsl) ? (usl - lsl) / (6 * sigma) : null,
      cpk: sides.length ? Math.min(...sides) : null,
      outOfSpec: values.filter(v => (has(usl) && v > usl) || (has(lsl) && v < lsl)).length
    };
  }

  /* Problems that came back: three or more at one site and stage in 90 days. */
  function repeats(ncrs, todayIso) {
    const from = new Date(Date.parse(todayIso) - 90 * DAY).toISOString().slice(0, 10), by = {};
    ncrs.filter(n => n.date >= from).forEach(n => { const k = `${n.client}|${n.stage}`; (by[k] = by[k] || []).push(n); });
    return Object.values(by).filter(g => g.length >= 3).map(g => ({ client: g[0].client, stage: g[0].stage, count: g.length }));
  }

  /* One figure of a calculator, and whether it is on the right side of its limit. */
  function answer(output, vars) {
    const value = evalFormula(output.expr, vars), c = output.compare;
    if (!c || c.limit === undefined || value === null) return { value, verdict: null };
    const good = c.good === "lower" ? value <= c.limit : value >= c.limit;
    return { value, verdict: { good, text: good ? c.ok || "Within the limit you entered" : c.bad || "Above the limit you entered" } };
  }
  /* Events for every `base` hours worked. With no hours a rate is not known: a
     zero would read as good news. */
  function safetyRates(incidents, workforce, classes, base) {
    const total = (rows, k) => rows.reduce((a, r) => a + (Number(r[k]) || 0), 0), hours = total(workforce, "hours");
    const n = (rate) => incidents.filter(i => { const c = classes.find(x => x.code === i.classification); return !!c && c.counts.includes(rate); }).length;
    const per = (events) => hours ? (events * base) / hours : null, daysLost = total(incidents, "daysLost"), recordable = n("trifr"), nearMiss = n("nearmiss");
    return { hours, headcount: total(workforce, "headcount"), female: total(workforce, "female"),
      fatalities: incidents.filter(i => i.classification === "FAT").length, daysLost, recordable, nearMiss,
      ltifr: per(n("ltifr")), trifr: per(recordable), aifr: per(n("aifr")), severity: per(daysLost), nearmissrate: per(nearMiss),
      nmratio: recordable ? nearMiss / recordable : null, incidents: incidents.length };
  }

  const HEALTH_CHECKS = ["Hearing test (noise)", "Lung function (dust, fumes, silica)", "Hand-arm vibration check", "Skin check (chemicals, cement, oils)", "Blood test for metals (lead, mercury)", "Eyesight (drivers, crane operators)",
    "Fitness for work at height", "Fitness for confined spaces", "Food handler check", "Radiation worker medical", "Before starting work", "Return to work after illness or injury", "On leaving the job"];

  return { evalFormula, answer, safetyRates, HEALTH_CHECKS, calculators, permitClashes, GAS, gasProblems, suggestHazards, permitHazard, mediumHazard, pickTalk, trend, outside, CHEM_CLASSES, chemClashes, spc, repeats };
})();

if (typeof VERDA_SEED !== "undefined") VERDA_SEED.calculators.push(...VerdaEHSQ.calculators);
if (typeof module !== "undefined") module.exports = VerdaEHSQ;
