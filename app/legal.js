/* Privacy, terms, refunds, cookies, and the cookie question.

   The policies describe what the code does. SERVICES is the one list of outside
   companies: the policies print it and tools/check-trust.js fails if the app
   ever contacts anybody who is not on it. Change the behaviour and the words
   here together, and move VERSION, which asks everyone the cookie question again
   and is what a new account is recorded as having agreed to. */
const VerdaLegal = (() => {
  const VERSION = "2026-12-31";
  const KEY = "verda_consent";
  const YEAR = 365 * 86400000;

  /* need: "always" runs with the service, "use" only when that feature is used,
     "choice" only after the person says yes. hosts: what a browser contacts. */
  const SERVICES = [
    { id: "render", name: "Render", need: "always", does: "Runs the Verda server, its database and its photo storage, in Frankfurt, Germany.",
      sees: "Everything kept in your account, and the internet address of each visit.", hosts: [] },
    { id: "anthropic", name: "Anthropic (Claude)", need: "use", does: "Reads papers, drafts text and answers questions when you ask the AI. United States.",
      sees: "The papers, photos, notes and figures you give the AI for that job. If you connect Verda to your own Claude account, also the records Claude looks up. Not your password or payment details.", hosts: [] },
    { id: "flutterwave", name: "Flutterwave", need: "use", does: "Takes card and mobile money payments on its own page.",
      sees: "Your name, email, the amount, and the payment details you type on its page. Verda never sees your card number.", hosts: [] },
    { id: "email", name: "Resend, Postmark or SendGrid", need: "use", does: "Delivers password links, payment notices, reminders and shared report links. EEIS uses one of the three.",
      sees: "The email address and the message.", hosts: [] },
    { id: "esri", name: "Esri (ArcGIS Online)", need: "choice", does: "Draws the background map.",
      sees: "Your internet address, browser type, and which part of the map you look at.", hosts: ["server.arcgisonline.com"] },
    { id: "matterport", name: "Matterport", need: "choice", does: "Shows a 3D site tour when you paste its link.",
      sees: "Your internet address, browser type and what you do inside the tour. It may set its own cookies.", hosts: ["my.matterport.com"] }
  ];
  const NEED = { always: "Always", use: "Only when you use it", choice: "Only if you say yes" };

  const STORED = [
    ["verda_session", "Cookie", "Keeps you signed in. The page's own code cannot read it.", "30 days, or until you sign out"],
    ["verda_state_v2", "Browser storage", "Your records and settings, so Verda works without signal.", "Until you clear this site's data"],
    ["verda_consent", "Browser storage", "Your answer to the cookie question.", "12 months, then Verda asks again"],
    ["verda-shell", "Browser file store", "Verda's own pages, so it opens without signal.", "Until the next version, or you clear it"]
  ];

  const REGULATORS = [
    ["Uganda", "Personal Data Protection Office"], ["Kenya", "Office of the Data Protection Commissioner"],
    ["Tanzania", "Personal Data Protection Commission"], ["Rwanda", "Data Protection and Privacy Office"],
    ["Zambia", "Office of the Data Protection Commissioner"], ["DR Congo", "The data protection authority named in the Digital Code"]
  ];

  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  /* Who runs this copy. Set on the server (LEGAL_* and PRIVACY_EMAIL). What is
     missing says so on the page: a policy with an invented address is worse. */
  const own = () => window.VERDA_LEGAL || {};
  const gap = (what) => `<mark class="legal-gap">${what}: to be added before launch</mark>`;
  const who = () => esc(own().company || "EEIS");
  const email = () => own().email ? `<a href="mailto:${esc(own().email)}">${esc(own().email)}</a>` : gap("contact email");
  const contact = () => `<p>${who()}${own().registration ? `, registration number ${esc(own().registration)}` : ""}<br>
    ${own().address ? esc(own().address) : gap("postal address")}<br>${email()}</p>`;

  const table = (head, rows) => `<div class="table-scroll"><table class="table legal-table"><thead><tr>${head.map(x => `<th>${x}</th>`).join("")}</tr></thead>
    <tbody>${rows.map(r => `<tr>${r.map((x, i) => `<td data-head="${head[i]}">${x}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
  const list = (items) => `<ul>${items.map(x => `<li>${x}</li>`).join("")}</ul>`;
  const services = (which) => table(["Company", "What it does", "What it receives", "When"],
    SERVICES.filter(s => !which || s.need === which).map(s => [`<strong>${esc(s.name)}</strong>`, esc(s.does), esc(s.sees), NEED[s.need]]));

  const PAGES = {
    privacy: { title: "Privacy Policy", lead: "What Verda knows about you, why, who else sees it, and how to have it removed.",
      short: ["No adverts, no tracking, and we do not sell data.", "Without an account, what you enter stays on your device, unless you ask the AI.",
        "With an account, your records are kept on our server in Germany.", "You can ask for a copy, a correction or deletion."],
      body: () => [
        ["Who we are", `<p>Verda is run by ${who()}. Write to us about anything on this page:</p>${contact()}`],
        ["Whose data this is", `<p>For your account and payments, ${who()} decides how data is used. For the records a company puts into Verda, that company decides, and ${who()} only keeps and processes them on its instructions. If your employer or a site holds a record about you, ask them first. We will help them answer.</p>`],
        ["What we keep, and why", table(["What", "Why", "Our reason in law"], [
          ["Name, email, and a scrambled form of your password", "To run your account", "Our contract with you"],
          ["Internet address, browser type and time of sign-in, and a log of important actions", "To keep accounts safe and show who changed what", "Our legitimate interest in security"],
          ["Sites, reports, photos (with location if you add it), incidents, training, health checks and other records", "To give you the service", "Our contract with your company"],
          ["What you bought, the amount and the payment reference", "To deliver it, and for our accounts", "Contract, and tax law"],
          ["Answers to the free project check, and an email address if you leave one", "To answer you", "Your request"],
          ["Your internet address and the time, when you write to the AI in the free project check. Not what you wrote", "To stop one person using up the free AI", "Our legitimate interest in keeping it free"],
          ["Which reminder emails you chose, and which were sent", "To send them once, on the right day", "Your request, and our contract with your company"],
          ["Which version of the terms you accepted, and when", "Proof of the agreement", "Our legitimate interest"]])],
        ["Health and other sensitive records", `<p>Health checks, injuries and complaints are sensitive. A company may enter them only if the law allows it, and should enter as little as it needs. Verda does not use them for anything except showing them to that company.</p>`],
        ["Reporting a concern without a name", `<p>Community Voice does not ask who you are, and Verda does not save your internet address with your report. If you leave a phone number or email, the company you are reporting to will see it. The hosting company may keep ordinary visit logs, which can include internet addresses, so on a very sensitive matter use a phone or network that is not yours.</p>`],
        ["The AI", `<p>When you press an AI button, the papers, notes and figures for that job go to Anthropic, in the United States. Its published terms say it deletes them within 30 days, apart from exceptions such as legal duties, and does not train on them without permission. The AI only proposes. A person confirms before anything is saved, and Verda makes no automatic decision about anyone.</p>`],
        ["Verda inside Claude", `<p>You can connect Verda to your own Claude account. Claude can then read your company's sites, records and reports when you ask it something. What it reads goes to Anthropic, in the United States, and is kept under the terms and settings of your Claude account, not under ours. Verda leaves out who a health check is about and its result, and concerns sent in by the community. Injury and other records can still hold names somebody typed in. We keep a log of each lookup. You, or an admin of your company, can disconnect at any time, and a new password disconnects too.</p>`],
        ["Who else receives data", `${services()}<p>If you send a link or message through WhatsApp or email from Verda, that service receives what you send. We also hand over data when a law or court requires it.</p>`],
        ["Data outside your country", `<p>Our server is in Germany, and some companies above work in the United States or elsewhere. Some countries, among them Rwanda, Tanzania and Zambia, have rules on keeping personal data abroad. If your company must keep it at home or needs a permit, settle that before entering personal records.</p>`],
        ["How long we keep it", list([
          "Account and records: while your company uses Verda.",
          "Something you delete disappears from Verda at once. A hidden copy stays in the database, so a mistake can be undone, until you ask us to erase it or the account is closed.",
          "The list of reminders sent: one year.",
          "Payment records: as long as tax law requires.",
          "Backups: erased data leaves them as each backup expires."])],
        ["Your rights", `<p>You can ask us to show you your data, correct it, delete it, give you a copy, or stop using it. You can take back a yes at any time. Write to ${email()}. We may ask you to prove who you are. It is free, and we answer within 30 days, or sooner where the law says so.</p>
          <p>You can also complain to the authority in your country:</p>${list(REGULATORS.map(([c, r]) => `${c}: ${r}`))}`],
        ["Keeping it safe", `<p>Connections are encrypted, passwords are scrambled so nobody can read them, and each company sees only its own records. No system is perfect. If a leak puts you at risk, we will tell you and the authorities as quickly as the law requires.</p>`],
        ["Children", `<p>Verda is a work tool for adults. We do not knowingly open accounts for anyone under 18.</p>`],
        ["Changes", `<p>If we change this page in a way that matters, we will say so in Verda before it takes effect.</p>`]] },

    terms: { title: "Terms of Service", lead: "The agreement between you and us when you use Verda.",
      short: ["Verda helps you prepare. It is not a lawyer, a regulator or a permit.", "Check important facts, and everything the AI writes, before you rely on them.",
        "What you put in stays yours.", "Plans do not renew by themselves."],
      body: () => [
        ["The agreement", `<p>These terms are between you and ${who()}. By creating an account you accept them. If you sign up for a company, you confirm that you are allowed to. You must be 18 or older.</p>${contact()}`],
        ["What Verda is, and is not", `<p>Verda is a tool for keeping records, checking requirements and preparing reports. It does not give legal, medical or engineering advice, and using it does not mean you comply with the law. Laws, limits and fees change, and our lists can be out of date or wrong. Check with the regulator before you act. No regulator or lender has approved or recommended Verda unless we say so and name them.</p>`],
        ["The AI", `<p>AI can misread papers and make mistakes. Read what it writes, correct it, and sign only what you know is true. You are responsible for what you submit.</p>`],
        ["In an emergency", `<p>Verda is not an alarm or emergency service. If someone is in danger, call the emergency services.</p>`],
        ["Your account", list(["Give true details and keep your password secret.", "Give access only to people who need it, and remove those who leave.", "Tell us quickly if you think someone else got in."])],
        ["Your content", `<p>Your records, photos and reports belong to you. You let us store and process them only to run Verda for you. You confirm that you may use what you upload, including other people's personal data.</p>`],
        ["What is not allowed", list(["False records, or false reports about a person or site.", "Trying to find out who sent an anonymous concern, or punishing them for it.", "Breaking in, overloading Verda, or copying it to sell.", "Anything against the law."])],
        ["The directory of practitioners", `<p>Entries are typed in by the people who use Verda. We have not checked them. Confirm a practitioner's registration with the regulator before you hire.</p>`],
        ["Reviews", `<p>Verda shows no customer reviews, ratings or endorsements today. If we ever do, each will come from a real customer who agreed to it, we will not pay for a good one, and we will not hide the bad ones.</p>`],
        ["Prices and payment", `<p>You see the price before you pay. A plan lasts one month, is paid in advance and does not renew by itself. Credits pay for downloads and AI drafting, have no cash value outside our <a href="#/refunds">Refund Policy</a>, and cannot be moved to another company. Taxes or bank fees may be added by your bank or provider.</p>`],
        ["If something goes wrong with the service", `<p>We work to keep Verda running, but cannot promise it will never stop or contain an error. Keep your own copy of reports that matter.</p>`],
        ["Limits on what we owe", `<p>As far as the law allows, we are not responsible for lost profit, fines or losses that come from relying on an unchecked report, and the most we owe in total is what you paid us in the 12 months before the problem. Nothing here limits responsibility for fraud, for death or injury caused by our negligence, or for anything the law does not let us limit. Your rights as a consumer stay as they are.</p>`],
        ["Ending", `<p>You can stop at any time and ask us to close the account. We may suspend an account that breaks these terms, and will say why unless the law forbids it. You can ask for a copy of your records for 30 days after closing.</p>`],
        ["Changes, law and disputes", `<p>We will tell you in Verda before a change that matters. Write to us first about any dispute: most are solved that way. The law that applies: ${own().law ? esc(own().law) : gap("country whose law applies")}. This does not remove rights you have under the law where you live.</p>`]] },

    refunds: { title: "Refund Policy", lead: "When you get your money back, and how to ask.",
      short: ["Your first report is free, so you can try before you pay.", "Unused credits: back within 14 days of buying.", "A plan: back in full within 7 days of buying.", "Our mistake: always put right."],
      body: () => [
        ["What you can get back", table(["What you bought", "Refund"], [
          ["Credits", "Within 14 days of buying: the money for every credit from that purchase you have not used."],
          ["A monthly plan", "Within 7 days of buying: all of it. After that the month runs to its end. It does not renew, so there is nothing to cancel."],
          ["Moving to a bigger plan", "The days left on the old plan are not refunded. Verda tells you this before you pay."],
          ["Free credits", "They were a gift, so they cannot be turned into money."]])],
        ["When the mistake is ours", `<p>There is no time limit and you choose between a refund and a new try when:</p>${list(["you were charged twice, or charged the wrong amount;", "you paid and did not get what you bought;", "a report you paid for would not download or open.", ])}
          <p>If an AI draft fails, its credits go back to your account by themselves.</p>`],
        ["What we cannot refund", `<p>Credits already used on a report that downloaded properly, or a regulator's decision not to accept a report. Read a report on screen before you download it.</p>`],
        ["How to ask", `<p>Write to ${email()} with the payment reference (it starts your receipt and is listed under Credits &amp; Billing) and what went wrong. We answer within 5 working days. An approved refund goes back the way you paid within 14 days. Your bank or mobile money company may take longer, or keep its own fee.</p>`],
        ["Your legal rights", `<p>Some countries give buyers more than this. Where the law gives you more, the law wins.</p>`]] },

    cookies: { title: "Cookie Policy", lead: "What Verda stores on your device, and what only happens if you say yes.",
      short: ["One cookie, to keep you signed in.", "No advertising, analytics or tracking.", "Maps and 3D tours wait for your yes."],
      body: () => [
        ["Your choice", `<p data-choice-now></p><p><button class="btn btn-primary" data-consent-open>Change my choice</button></p>`],
        ["What Verda itself stores", `<p>Verda cannot work without these, so there is no switch for them. None of them follows you to other sites.</p>${table(["Name", "Kind", "What it is for", "How long"], STORED.map(r => [`<code>${r[0]}</code>`, ...r.slice(1)]))}`],
        ["What waits for your yes", `<p>These come from other companies' computers. Until you say yes, Verda does not contact them.</p>${services("choice")}`],
        ["What we removed", `<p>Lettering and map code used to come from Google and Cloudflare, which let them see each visitor. Verda now carries its own copies.</p>`],
        ["Deleting what is stored", `<p>You can clear this site's data in your browser settings. <strong>If you have no account, that also erases every record you typed in</strong>, so download what you need first.</p>`]] }
  };

  function render(id, main) {
    const p = PAGES[id];
    main.innerHTML = `<section class="legal"><h1>${p.title}</h1><p class="muted">${p.lead}</p>
      <nav class="legal-tabs" aria-label="Policies">${Object.entries(PAGES).map(([k, v]) => `<a href="#/${k}"${k === id ? ' aria-current="page"' : ""}>${v.title}</a>`).join("")}</nav>
      <div class="card legal-short"><h2>In short</h2>${list(p.short)}</div>
      <article class="card legal-body"><p class="muted small">Version ${VERSION}. English is the version that counts.</p>
      ${p.body().map(([t, html]) => `<h2>${t}</h2>${html}`).join("")}</article></section>`;
    const now = main.querySelector("[data-choice-now]");
    if (now) {
      const say = () => { const c = read(); now.textContent = !c ? "You have not answered yet, so maps and 3D tours are off."
        : `Maps and 3D tours are ${c.maps ? "on" : "off"}. You chose this on ${c.at.slice(0, 10)}.`; };
      say(); main.querySelector("[data-consent-open]").addEventListener("click", () => ask(true));
    }
  }

  /* ---- the cookie question ---- */
  let memory = null;                       // when the browser will not store anything
  function read() {
    let c = memory;
    try { c = JSON.parse(localStorage.getItem(KEY)) || memory; } catch { /* not readable: ask again */ }
    return c && c.version === VERSION && typeof c.maps === "boolean" && Date.now() - Date.parse(c.at) < YEAR ? c : null;
  }
  const allows = () => !!read()?.maps;
  function choose(maps) {
    memory = { version: VERSION, at: new Date().toISOString(), maps };
    try { localStorage.setItem(KEY, JSON.stringify(memory)); } catch { /* holds until the page closes */ }
    document.querySelector(".consent")?.remove();
    window.dispatchEvent(new Event("verda-consent"));
  }
  function ask(again) {
    if (!again && read()) return;
    document.querySelector(".consent")?.remove();
    const box = document.createElement("section");
    box.className = "consent"; box.setAttribute("aria-labelledby", "consent-title");
    box.innerHTML = `<div><h2 id="consent-title" tabindex="-1">May Verda load maps and 3D tours?</h2>
      <p>They come from Esri and Matterport, who would see your internet address. Everything else works without them. No adverts and no tracking either way. <a href="#/cookies">Cookie Policy</a></p></div>
      <div class="consent-buttons"><button class="btn" data-consent="necessary">No, only what is needed</button><button class="btn" data-consent="maps">Yes, allow them</button></div>`;
    box.querySelectorAll("[data-consent]").forEach(b => b.addEventListener("click", () => choose(b.dataset.consent === "maps")));
    document.body.append(box);
    if (again) box.querySelector("h2").focus();
  }

  /* Put something from outside in el, or the question if it is not allowed yet. */
  function gate(el, company, show) {
    if (allows()) return show();
    el.innerHTML = `<div class="gate"><p><strong>This part comes from ${esc(company)}.</strong> It would see your internet address, so it stays off until you say yes.</p>
      <button class="btn btn-primary" type="button">Allow maps and 3D tours</button></div>`;
    el.querySelector("button").addEventListener("click", () => { el.innerHTML = ""; choose(true); if (el.isConnected && !el.childNodes.length) show(); });
  }

  return { VERSION, SERVICES, PAGES, render, ask, allows, gate };
})();
