/* Verda — EHS/Compliance platform shell.
   Static, no-backend app: all data persists to localStorage in this browser.
   Sections marked "Demo" simulate a real backend flow (payments, multi-user
   auth, live AI API) so the platform can be trialled end-to-end before a
   server is built. */

(function () {
  "use strict";

  const STORE_KEY = "verda_state_v2";
  const T = () => VERDA_SEED.translations[state.lang] || VERDA_SEED.translations.en;
  // The jurisdiction currently in force. Requirements differ by country, so
  // nothing that cites a regulator or a permit should be rendered without it.
  const COUNTRY = () => VERDA_SEED.countries.find(c => c.id === state.country) || VERDA_SEED.countries[0];
  /* Everything in Verda is per-site, but each screen used to open with its
     client selector defaulting to whichever client happened to be first in the
     list. That silently files an incident, a training record or a report
     against the wrong site — a mistake nobody notices until an auditor does.
     Verda now remembers the site you are working on and defaults every
     selector to it. */
  function currentClient() {
    const byId = state.clients.find(c => c.id === state.ui.clientId);
    return byId || state.clients[0] || null;
  }
  function setCurrentClient(nameOrId) {
    const c = state.clients.find(x => x.id === nameOrId || x.name === nameOrId);
    if (c && state.ui.clientId !== c.id) { state.ui.clientId = c.id; save(); }
  }
  // Options for a client picker, with the site in context pre-selected.
  // With no clients on the books the picker must not be a silently empty
  // select: an empty select still submits, and a record filed against no site
  // is worse than one that was never filed. The placeholder carries value ""
  // so requireClient() below can refuse it.
  function clientOptions() {
    if (!state.clients.length) {
      return `<option value="" disabled selected>— add a client first —</option>`;
    }
    const cur = currentClient();
    return state.clients.map(c =>
      `<option value="${esc(c.name)}" ${cur && c.name === cur.name ? "selected" : ""}>${esc(c.name)}</option>`).join("");
  }
  // Read a client picker, refusing the empty placeholder. Returns "" when there
  // is nothing to file against, having told the user where to go.
  function requireClient(root, id) {
    const el = root.querySelector("#" + id);
    const value = el ? el.value : "";
    if (!value) {
      alert("Add a client on the Clients screen first — every record is filed against a site.");
      location.hash = "#/clients";
      return "";
    }
    return value;
  }

  // Every register needs a way out as well as a way in. A row typed in error
  // that cannot be removed makes the register less trustworthy than the paper
  // it replaced, so one confirm-and-delete path is shared by all of them.
  function removeBtn(label) {
    return `<button class="btn btn-ghost btn-sm" data-vdel title="Remove" aria-label="Remove ${esc(label || "entry")}">✕</button>`;
  }
  // Wire every removeBtn() inside `root`. `listName` is the state array; the
  // row's id is read from the closest [data-vdel-id], so a row only needs the
  // id once however many actions it carries.
  function wireRemove(root, listName, describe, after) {
    root.querySelectorAll("[data-vdel]").forEach(btn => btn.addEventListener("click", () => {
      const holder = btn.closest("[data-vdel-id]");
      const id = holder ? holder.getAttribute("data-vdel-id") : null;
      const list = state[listName] || [];
      const i = list.findIndex(x => x.id === id);
      if (i < 0) return;
      const what = describe ? describe(list[i]) : "this entry";
      if (!confirm(`Remove ${what}? This cannot be undone.`)) return;
      const [gone] = list.splice(i, 1);
      queueDelete(listName, gone);
      save();
      if (after) after();
    }));
  }

  /* ------------------------- SERVER, WHEN THERE IS ONE -------------------
     Verda works with no server at all: state lives in this browser. When a
     deployment sets window.VERDA_API, the same screens talk to it instead of
     pretending. Nothing here assumes the server answers — a monitor standing
     in a quarry with one bar of signal still has to be able to work. */
  const api = () => (typeof window !== "undefined" && window.VerdaApi) || null;
  const apiOn = () => !!(api() && api().isEnabled());
  // true when the call failed because nothing answered, as opposed to the
  // server answering "no". The first is a reason to fall back; the second
  // never is.
  const unreachable = (err) => !err || !err.status;

  /* Take a server session and make the local app reflect it. Every screen
     reads state.user / state.credits, so the server's answer is copied into
     those rather than threaded through all of them: one place to change as
     screens move fully server-side. */
  async function adoptServerSession(res, extra) {
    const u = (res && res.user) || null;
    if (!u) return false;
    const user = Object.assign({ id: u.id, name: u.name, email: u.email, server: true }, extra || {});
    // Keep a local shadow so the app behaves the same offline, but never keep
    // the password: the server holds the only copy that matters.
    delete user.password;
    const i = state.users.findIndex(x => x.email === user.email);
    if (i >= 0) state.users[i] = Object.assign({}, state.users[i], user); else state.users.push(user);
    state.user = Object.assign({}, state.users.find(x => x.email === user.email));

    // Which organisation, and what it actually holds in credits — asked, not
    // assumed. A stale local number is worse than no number.
    let orgs = [];
    try { const me = await api().auth.me(); orgs = (me && me.orgs) || []; } catch (err) { /* carry on */ }
    const orgId = res.orgId || (orgs[0] && orgs[0].id) || null;
    const found = orgs.find(o => o.id === orgId) || {};
    state.org = orgId ? { id: orgId, name: found.name || "", role: found.role || "" } : null;
    if (orgId) {
      try {
        const org = await api().orgs.get(orgId);
        if (org) {
          state.org.name = org.name || state.org.name;
          state.org.role = org.role || state.org.role;
          if (typeof org.credits === "number") state.credits[user.email] = org.credits - unsentSpends();
        }
      } catch (err) { /* the balance stays as it was */ }
    }
    if (state.credits[user.email] === undefined) state.credits[user.email] = 0;
    save();
    return true;
  }

  /* ------------------------------ OUTBOUND SYNC ---------------------------
     Local state stays the source of truth while the connection is unreliable:
     a monitor in a pit records the incident now and the server hears about it
     when there is signal. Every row that has not reached the server carries
     pendingSync, and syncPending() walks them. Rows deleted locally before
     they ever reached the server are simply dropped — there is nothing there
     to delete. */
  const syncable = () => apiOn() && state.user && state.user.server && state.org && state.org.id;

  // Which local list maps to which server shape. Sites are their own endpoint;
  // everything else is a record with a kind the server accepts.
  const RECORD_KINDS = {
    incidents: { kind: "incident", title: (i) => `${i.type} at ${i.client}`, on: (i) => i.date },
    risks: { kind: "risk", title: (r) => r.hazard, on: () => null },
    actions: { kind: "action", title: (a) => a.title, on: (a) => a.due },
    training: { kind: "training", title: (t) => `${t.person} — ${t.course}`, on: (t) => t.completed },
    equipment: { kind: "equipment", title: (e) => e.assetId || e.id, on: (e) => e.lastInspected },
    subcontractors: { kind: "subcontractor", title: (sc) => sc.name, on: () => null },
    workforce: { kind: "workforce", title: (w) => `${w.period} — ${w.employer || w.type}`, on: () => null },
    permits: { kind: "permit", title: (p) => `${p.type}: ${p.work}`, on: (p) => p.start.slice(0, 10) },
    jsas: { kind: "jsa", title: (j) => j.task, on: (j) => j.date },
    talks: { kind: "talk", title: (t) => t.topic, on: (t) => t.date },
    readings: { kind: "reading", title: (r) => `${r.parameter} at ${r.point}`, on: (r) => r.date },
    healthChecks: { kind: "healthcheck", title: (c) => c.check, on: (c) => c.date },
    chemicals: { kind: "chemical", title: (c) => c.name, on: () => null },
    waste: { kind: "waste", title: (w) => w.stream, on: (w) => w.date },
    ncrs: { kind: "ncr", title: (n) => n.item, on: (n) => n.date },
    measurements: { kind: "measurement", title: (m) => m.name, on: (m) => m.date },
    audits: { kind: "audit", title: (a) => a.protocolName, on: (a) => a.date },
    journeys: { kind: "journey", title: (j) => j.title, on: (j) => j.to }
  };

  // The server's site id for a local client name, where one exists.
  const siteIdFor = (name) => {
    const c = state.clients.find(x => x.name === name);
    return (c && c.serverId) || null;
  };

  async function pushClient(client) {
    if (!syncable() || client.serverId || onTheWay.has(client)) return false;
    onTheWay.add(client);
    const site = await api().sites.create(state.org.id, {
      name: client.name, country: client.country, industry: client.industry,
      location: client.site || null,
      plan: client.plan, nextVisit: client.nextVisit, permitExpiry: client.permitExpiry, status: client.status
    }).finally(() => onTheWay.delete(client));
    client.serverId = site.id;
    delete client.pendingSync;
    save();
    return true;
  }

  const onTheWay = new Set();   // rows being sent now: a second pass must not file them twice
  const recordBody = (listName, item) => {
    const def = RECORD_KINDS[listName];
    return { kind: def.kind, siteId: siteIdFor(item.client) || null, occurredOn: def.on(item) || null, status: item.status || null,
      severity: item.severity || item.priority || null, title: String(def.title(item) || "").slice(0, 200), payload: item };
  };

  async function pushRecord(listName, item) {
    const def = RECORD_KINDS[listName];
    if (!syncable() || !def || item.serverId || onTheWay.has(item)) return false;
    // A record whose site is still waiting (offline, or over the plan's limit)
    // waits with it. Sent alone it would be filed against no site, for good.
    const local = state.clients.find(c => c.name === item.client);
    if (local && !local.serverId) throw new Error(`"${item.client}" is not on the server yet`);
    onTheWay.add(item);
    let rec;
    try { rec = await api().records.create(state.org.id, recordBody(listName, item)); } finally { onTheWay.delete(item); }
    item.serverId = rec.id;
    delete item.pendingSync;
    save();
    // Changed while it was in the air: send the change after it.
    if (item.pendingUpdate) await pushUpdate(listName, item).catch(() => { /* flagged; the next sync retries */ });
    return true;
  }

  // Fire-and-forget from an add handler: the row is already saved locally, so a
  // failed push is a flag, never an error the user has to deal with mid-entry.
  function queuePush(listName, item) {
    if (!syncable()) return;
    // Records filed while their site was still on its way go up behind it.
    const push = listName === "clients" ? pushClient(item).then(syncPending) : pushRecord(listName, item);
    Promise.resolve(push).catch(() => { item.pendingSync = true; save(); });
  }

  /* The same row, changed after it was filed. A row still waiting to be sent
     carries the change with it; one the server already has is patched. */
  async function pushUpdate(listName, item) {
    const def = RECORD_KINDS[listName];
    if (!syncable() || !def || !item.serverId) return false;
    const sent = JSON.stringify(item);
    await api().records.update(state.org.id, item.serverId, {
      status: item.status || null, severity: item.severity || item.priority || null,
      occurredOn: def.on(item) || null, title: String(def.title(item) || "").slice(0, 200), payload: item
    });
    // Changed again while this was in the air: leave the flag for the next pass.
    if (JSON.stringify(item) === sent) { delete item.pendingUpdate; save(); }
    return true;
  }
  function queueUpdate(listName, item) {
    item.pendingUpdate = true;
    if (syncable() && item.serverId) pushUpdate(listName, item).catch(() => { /* flagged; the next sync retries */ });
  }

  function pendingRows() {
    const out = [];
    if (state.clients) state.clients.forEach(c => { if (!c.serverId) out.push(["clients", c]); });
    Object.keys(RECORD_KINDS).forEach(k => (state[k] || []).forEach(it => { if (!it.serverId || it.pendingUpdate) out.push([k, it]); }));
    return out;
  }

  // Sites go first: a record that names a site the server has never heard of
  // would arrive with no site attached.
  async function syncPending() {
    if (!syncable()) return { pushed: 0, failed: 0, total: 0 };
    const rows = pendingRows().sort((a, b) => (a[0] === "clients" ? -1 : 0) - (b[0] === "clients" ? -1 : 0));
    let pushed = 0, failed = 0, reason = "";
    for (const [listName, item] of rows) {
      try {
        if (listName === "clients") await pushClient(item);
        else { await pushRecord(listName, item); if (item.pendingUpdate) await pushUpdate(listName, item); }
        pushed++;
      } catch (err) {
        item.pendingSync = true;
        failed++;
        if (err.status === 402) reason = err.message;   // the plan is full: say so
        if (err.status === 0) break;   // nothing is answering; stop hammering it
      }
    }
    save();
    return { pushed, failed, reason, total: rows.length };
  }

  // A server copy has to be removed too, or the register the office reads
  // disagrees with the one on the device.
  function queueDelete(listName, item) {
    if (!syncable() || !item.serverId) return;
    const call = listName === "clients"
      ? api().sites.remove(state.org.id, item.serverId)
      : api().records.remove(state.org.id, item.serverId);
    Promise.resolve(call).catch(() => { /* the local row is gone; the server copy is tidied on the next sync */ });
  }

  /* ------------------------------ INBOUND SYNC ----------------------------
     The push half, on its own, was a trap. A consultant who filed a month of
     inspections on a phone and then opened the office desktop saw an empty
     register and reasonably concluded the work was lost. Worse, a row deleted
     in the office came back from the phone's copy on the phone's next push,
     because the phone had never been told.

     So this walks the other way: give the server the cursor from last time,
     get back everything that has changed, and merge it by server id. Local
     rows the server has never seen are left alone — they are the ones waiting
     to be pushed. */

  // Merge one server row into a local list, matching on serverId.
  function mergeDown(listName, serverRow, toLocal) {
    const list = state[listName] || (state[listName] = []);
    const i = list.findIndex(x => x.serverId === serverRow.id);
    if (serverRow.deletedAt) {
      // Withdrawn upstream. Remove the local copy if there is one; if there is
      // not, there is nothing to do — and nothing to push back.
      if (i >= 0) { list.splice(i, 1); return "deleted"; }
      return null;
    }
    const mapped = toLocal(serverRow);
    // A change made here that has not been sent yet is newer than the copy below.
    if (i >= 0 && list[i].pendingUpdate) return null;
    if (i >= 0) {
      // Keep the local id: the rest of the app addresses rows by it.
      Object.assign(list[i], mapped, { serverId: serverRow.id });
      delete list[i].pendingSync;
      return "updated";
    }
    list.push(Object.assign({ id: uid(listName.slice(0, 3)) }, mapped, { serverId: serverRow.id }));
    return "added";
  }

  // The reverse of RECORD_KINDS: which local list a server record belongs in.
  /* Who is in the team, so a task can be given to a person and not to a word.
     Asked for once a visit; empty offline, and then a name is just typed. */
  let teamOf = null;
  async function team() {
    if (!syncable()) return [];
    if (teamOf && teamOf.org === state.org.id) return teamOf.list;
    try { teamOf = { org: state.org.id, list: (await api().orgs.members(state.org.id)).members.map(m => ({ id: m.id, name: m.name })) }; return teamOf.list; }
    catch (err) { return []; }
  }

  const LIST_FOR_KIND = Object.fromEntries(
    Object.entries(RECORD_KINDS).map(([list, def]) => [def.kind, list]));

  // A server site id back to the local client name, for records that name one.
  const clientNameFor = (siteId) => {
    const c = (state.clients || []).find(x => x.serverId === siteId);
    return c ? c.name : null;
  };

  async function pullServer() {
    if (!syncable()) return { pulled: 0 };
    let cursor = state.syncCursor || null, pulled = 0, pages = 0;
    /* Several pages, if the device has been away a while — but bounded, so a
       pathological cursor cannot spin here forever. */
    for (;;) {
      const res = await api().sync.pull(state.org.id, cursor);

      (res.sites || []).forEach(s => {
        if (mergeDown("clients", s, (r) => ({
          name: r.name, country: r.country, industry: r.industry || "",
          site: r.location || "", plan: r.plan || "", nextVisit: r.nextVisit || "TBD",
          permitExpiry: r.permitExpiry || "TBD", status: r.status || "Active"
        }))) pulled++;
      });

      (res.records || []).forEach(r => {
        const listName = LIST_FOR_KIND[r.kind];
        if (!listName) return;                 // a kind this build does not render
        if (mergeDown(listName, r, (row) => {
          /* The payload is the local row as it was entered, which is the whole
             point of storing it: the register reads the same on the second
             device as on the first. The columns beside it are what the server
             indexes on, and they win where they disagree. */
          const base = (row.payload && typeof row.payload === "object") ? { ...row.payload } : {};
          delete base.id; delete base.serverId; delete base.pendingSync; delete base.pendingUpdate;
          if (row.occurredOn) base.date = base.date || row.occurredOn;
          if (row.siteId) base.client = clientNameFor(row.siteId) || base.client;
          return base;
        })) pulled++;
      });

      cursor = res.cursor || cursor;
      pages++;
      if (!res.more || pages >= 20) break;
    }
    state.syncCursor = cursor;
    save();
    return { pulled, cursor };
  }

  /* What the last sync did, in words. It lives out here because a pull that
     brings rows down re-renders the screen — which wiped the confirmation
     exactly when there was something to confirm. */
  let lastSyncNote = "";

  /* Push then pull, in that order: a row this device created should reach the
     server before this device asks what it missed, or the pull's cursor moves
     past it and the push looks like it never happened. */
  async function syncBoth() {
    await flushSpends();
    const up = await syncPending();
    let down = { pulled: 0 };
    try { down = await pullServer(); } catch (err) { if (!unreachable(err)) throw err; }
    return { ...up, ...down };
  }

  /* ---------------------------- PHOTOGRAPHS -------------------------------
     A photograph is the evidence; everything else in Verda is a claim about
     what happened. They are captured as data URLs so the app works with no
     server at all, and uploaded as bytes when there is one. */

  function dataUrlToBlob(src) {
    const m = /^data:([^;,]+)(;base64)?,(.*)$/s.exec(String(src || ""));
    if (!m) return null;
    const [, type, isB64, data] = m;
    if (!isB64) return new Blob([decodeURIComponent(data)], { type });
    const bin = atob(data);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type });
  }

  /* Returns what reached the server, so the caller can say so honestly rather
     than claim an archive it does not have. */
  async function uploadPhotos(photos, meta) {
    if (!syncable() || !photos || !photos.length) return { uploaded: 0, failed: 0 };
    let uploaded = 0, failed = 0;
    for (const p of photos) {
      if (p.serverId) continue;
      const blob = dataUrlToBlob(p.src);
      if (!blob) { failed++; continue; }
      try {
        const res = await api().attachments.upload(state.org.id, blob, {
          ...meta, caption: p.caption || "", contentType: blob.type || "image/jpeg"
        });
        p.serverId = res.id;
        uploaded++;
      } catch (err) {
        failed++;
        if (unreachable(err)) break;
      }
    }
    save();
    return { uploaded, failed };
  }

  /* A generated report, to the server: the revision series a lender reads is
     the one thing in here that must outlive any single device. The report goes
     first so its photographs have something to hang off. */
  async function pushReport(rec) {
    if (!syncable()) return null;
    if (rec.serverId) return sendReportPhotos(rec, { id: rec.serverId, revision: rec.serverRevision || 1, period: rec.serverPeriod });
    const siteId = siteIdFor(rec.clientName);
    if (!siteId) throw Object.assign(new Error("this client is not on the server yet"), { needsSite: true });
    /* The server's period is a month. A report labelled "Q1 2026" or "Current
       period" still needs one, so fall back to the month it was generated in —
       the label the user typed travels in the content either way. */
    const period = /^\d{4}-\d{2}$/.test(String(rec.period || "").trim())
      ? rec.period.trim()
      : new Date(rec.date || Date.now()).toISOString().slice(0, 7);

    const server = await api().reports.create(state.org.id, {
      siteId, standard: rec.standardName || rec.standard || "Verda", period,
      content: {
        periodLabel: rec.period, generatedAt: rec.date, standardTitle: rec.standardName,
        narrative: rec.text, sections: rec.full ? rec.full.segmentData : null,
        header: rec.full ? rec.full.header : null,
        sectionLabels: rec.full ? rec.full.sectionLabels : null
      }
    });
    rec.serverId = server.id;
    rec.serverPeriod = period;
    rec.serverRevision = server.revision;
    save();

    /* And submitted. In this app generating a report IS the act of finishing
       one — it is downloaded and handed to a client in the same breath — so a
       stored copy that stayed an editable draft would misdescribe what
       happened. A correction becomes revision 2 and supersedes this one, which
       keeps the series a lender has already read readable. */
    try {
      const done = await api().reports.submit(state.org.id, server.id);
      if (done && done.status) rec.serverStatus = done.status;
      save();
    } catch (err) {
      // The revision is stored either way; it is simply still a draft, and the
      // share modal will say so rather than pretending otherwise.
      rec.serverStatus = "draft";
      save();
    }

    return sendReportPhotos(rec, { id: server.id, revision: server.revision, period });
  }

  // Safe to run again: a photograph that already went up is skipped.
  async function sendReportPhotos(rec, info) {
    let uploaded = 0, failed = 0;
    for (const seg of Object.values((rec.full && rec.full.segmentData) || {})) {
      const photos = seg.photos || [];
      const before = photos.filter(p => !p.serverId).length;
      uploaded += (await uploadPhotos(photos, { reportId: info.id, siteId: siteIdFor(rec.clientName) })).uploaded;
      failed += Math.min(before, photos.filter(p => !p.serverId).length);
    }
    return { ...info, uploaded, failed };
  }
  const photosWaiting = (rec) => Object.values((rec.full && rec.full.segmentData) || {})
    .some(seg => (seg.photos || []).some(p => !p.serverId));

  // A server session outlives the tab, so on load ask whether one is still
  // valid rather than trusting the local record of who is signed in.
  async function restoreServerSession() {
    if (!apiOn()) return;
    try {
      const me = await api().auth.me();
      if (me && me.user) {
        await adoptServerSession(me);
        renderTopbar(); route();
        finishCheckout();
        /* Both ways. A device that only ever pushes shows an empty register
           to anyone who signs in on a second one. */
        syncBoth().then(r => { if (r.pulled) route(); })
          .catch(() => { /* reported on the Credits screen */ });
      }
    } catch (err) {
      if (!unreachable(err) && state.user && state.user.server) {
        // The server says the session is over. Do not keep showing a signed-in
        // shell whose every call the server will refuse.
        state.user = null; state.org = null; save(); renderTopbar(); route();
      }
    }
  }


  function extLink(url, text) {
    return `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(text)} ↗</a>`;
  }

  const countryName = (id) => {
    const c = VERDA_SEED.countries.find(x => x.id === id);
    return c ? c.name : "—";
  };

  // Download filename prefix per reporting framework.
  const REPORT_FILE_PREFIX = {
    verda: "Verda-Reporting",
    ifc: "IFC-PS-Report",
    essr: "ESSR"
  };
  // What one item of each framework is called, and its badge tone in the list.
  const SEG_NOUN = { verda: "segment", ifc: "Performance Standard", essr: "section" };
  const STANDARD_BADGE = { verda: "good", ifc: "serious", essr: "warning" };
  // Narrative boxes a framework asks for when it doesn't declare its own.
  const DEFAULT_BLOCKS = [{ key: "notes", label: "Notes / narrative" }];

  function seedState() {
    return {
      lang: "en",
      theme: "forest",
      country: "ug",            // active jurisdiction — drives permits and the regulatory register
      user: null,
      org: null,                // the organisation a server session belongs to
      pendingSpends: [],        // credit spends the server has not heard about yet
      syncCursor: null,         // how far down from the server this device has read
      users: [],
      clients: JSON.parse(JSON.stringify(VERDA_SEED.clients)),
      credits: {},
      creditLedger: [],
      reports: [],
      geoLayers: [],         // sensitive-area layers the user has loaded (GeoJSON)
      officerContacts: [],   // the officers this user actually deals with
      docs: {},              // in-progress ToR and ESIA content, per document type
      docRecords: [],        // generated and submitted ToR/ESIA documents
      esiaDrafts: [],
      esiaSubmissions: [],
      audits: [],
      journeys: [],          // the assistant's jobs, each from first paper to signature
      records: [],
      supplies: JSON.parse(JSON.stringify(VERDA_SEED.ppeCatalog)),
      events: [
        { id: "e1", title: "Sample: Quarterly NEMA Compliance Webinar", date: "2026-10-01", desc: "Add your own events here — this is a placeholder." }
      ],
      forumPosts: [
        { id: "p1", author: "Verda Team", text: "Welcome to the Verda Community — post questions or share compliance tips here.", date: "2026-09-01" }
      ],
      workflowRuns: [],
      esmpAudit: [],
      incidents: [],
      subcontractors: [],
      equipment: [],          // equipment and machines under an inspection regime
      workforce: [],          // exposure hours by period, client and employer — the KPI denominator
      risks: [],
      actions: [],
      training: [],
      permits: [], jsas: [], talks: [],                       // permits & safe work
      readings: [], healthChecks: [], chemicals: [], waste: [], // health & environment
      ncrs: [], measurements: [],                             // quality
      monitors: [],           // practitioners and firms, with the capacities they registered
      screening: null,        // the free screening tool's working answers
      drill: null,            // the inspector drill in progress, or its result
      drills: [],
      voice: { sites: [], concerns: [], cache: null },
      ui: { checklistIndustry: null, clientId: null, kpiClient: "" },
      platformRevenue: null
    };
  }

  let state = load();
  // Saved states from before these registers existed must not crash on load.
  if (!state.ui || typeof state.ui !== "object") state.ui = {};
  if (!state.docs || typeof state.docs !== "object") state.docs = {};
  ["permits", "jsas", "talks", "readings", "healthChecks", "chemicals", "waste", "ncrs", "measurements", "subcontractors", "workforce", "equipment", "pendingSpends", "drills", "docRecords", "geoLayers", "officerContacts", "monitors", "journeys", "audits"].forEach(k => { if (!Array.isArray(state[k])) state[k] = []; });

  function load() {
    try {
      const raw = localStorage.getItem(STORE_KEY);
      if (raw) return Object.assign(seedState(), JSON.parse(raw));
    } catch (e) { /* fall through to fresh seed */ }
    return seedState();
  }

  function save() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(state)); } catch (e) { console.warn("Verda: save failed", e); }
  }

  function uid(prefix) { return prefix + "_" + Math.random().toString(36).slice(2, 9); }

  /* ---------------------------- ICONS (inline SVG, no external deps) ---------------------------- */
  const ICON_PATHS = {
    // a hard hat
    safework: '<path d="M4 16.5a8 8 0 0 1 16 0"/><path d="M2.5 16.5h19v2.5h-19z"/><path d="M9.8 9V5.5h4.4V9M9.8 5.5v6M14.2 5.5v6"/>',
    // a pulse over a leaf
    health: '<path d="M20 4c-9 0-15 3.5-15 10.5 0 1.7.5 3.2 1.3 4.5C15 19 20 14 20 4Z"/><path d="M3.5 21.5C6 16.5 9.5 12.5 14 10"/>',
    // a rosette
    quality: '<circle cx="12" cy="9" r="6"/><path d="m9.5 9 1.8 1.8L14.7 7.5"/><path d="M8.5 14.2 7 21.5l5-2.5 5 2.5-1.5-7.3"/>',
    assistant: '<path d="M6 2.5h8l4 4V12"/><path d="M6 2.5v19h5"/><path d="M13.5 2.5V7H18"/><path d="M9 11.5h5M9 15h2.5"/><path d="m17.5 13.5 1.2 2.8 2.8 1.2-2.8 1.2-1.2 2.8-1.2-2.8-2.8-1.2 2.8-1.2z"/>',
    drill: '<path d="M12 2.5 4.5 5.5v6c0 4.6 3.1 8 7.5 10 4.4-2 7.5-5.4 7.5-10v-6L12 2.5Z"/><path d="M12 8v4.5l3 1.8"/>',
    concerns: '<path d="M4 4.5h16a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1h-8.5L7 20.5v-4H4a1 1 0 0 1-1-1v-10a1 1 0 0 1 1-1Z"/><path d="M8 9h8M8 12.5h5"/>',
    menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
    // a stamped page — terms of reference, the document that is approved first
    tor: '<path d="M6 2.5h9l3.5 3.5V21a.5.5 0 0 1-.5.5H6a.5.5 0 0 1-.5-.5V3a.5.5 0 0 1 .5-.5Z"/><path d="M15 2.5V6h3.5"/><path d="M9 11h6M9 14.5h6"/><circle cx="12" cy="18.5" r="2"/>',
    // calipers over a gauge — measurement and examination
    inspections: '<path d="M9 3v8a3 3 0 0 0 6 0V3"/><path d="M7 3h4M13 3h4"/><path d="M12 14v3"/><circle cx="12" cy="19.5" r="2.5"/>',
    dashboard: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
    reporting: '<path d="M6 2.5h8l4 4V21a.5.5 0 0 1-.5.5h-11A.5.5 0 0 1 6 21V3a.5.5 0 0 1 .5-.5Z"/><path d="M14 2.5V7h4"/><path d="M9 12h6M9 15.5h6M9 8.5h3"/>',
    esia: '<rect x="4.5" y="3.5" width="15" height="18" rx="1.5"/><path d="M9 2.5h6a1 1 0 0 1 1 1V5H8V3.5a1 1 0 0 1 1-1Z"/><path d="m8.5 12.5 2 2 4-4.5M8.5 17h7"/>',
    audits: '<circle cx="10.5" cy="10.5" r="7"/><path d="m20 20-4.3-4.3"/><path d="M7.5 10.5h6M10.5 7.5v6"/>',
    records: '<path d="M3 6.5A1.5 1.5 0 0 1 4.5 5h4l2 2.5h9A1.5 1.5 0 0 1 21 9v9.5A1.5 1.5 0 0 1 19.5 20h-15A1.5 1.5 0 0 1 3 18.5v-12Z"/>',
    maps: '<path d="M12 21s-7-6.2-7-11.5A7 7 0 0 1 19 9.5C19 14.8 12 21 12 21Z"/><circle cx="12" cy="9.5" r="2.5"/>',
    workflows: '<circle cx="5" cy="6" r="2.5"/><circle cx="5" cy="18" r="2.5"/><circle cx="18" cy="12" r="2.5"/><path d="M7.3 7 15.7 11M7.3 17 15.7 13"/>',
    clients: '<circle cx="9" cy="8" r="3.2"/><path d="M2.8 20a6.2 6.2 0 0 1 12.4 0"/><circle cx="17.5" cy="8.5" r="2.6"/><path d="M15.8 13.2a5.6 5.6 0 0 1 5.4 5.6"/>',
    documents: '<path d="M7 3.5h7l4 4V19a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4.5a1 1 0 0 1 1-1Z"/><path d="M14 3.5V8h4"/><path d="M9.5 12h5M9.5 15h5"/>',
    checklists: '<rect x="3.5" y="3.5" width="17" height="17" rx="2"/><path d="m7.5 12 2.5 2.5 5-5"/>',
    credits: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.2v9.6M9.3 15.2c0 1 .9 1.8 2.7 1.8s2.7-.7 2.7-1.7c0-2.6-5.4-1.2-5.4-3.8 0-1 .9-1.7 2.7-1.7s2.7.6 2.7 1.6"/>',
    skills: '<path d="M12 4 2 8.5 12 13l10-4.5L12 4Z"/><path d="M6 10.8V16c0 1.4 2.7 2.6 6 2.6s6-1.2 6-2.6v-5.2"/><path d="M21 8.5v5.3"/>',
    resources: '<path d="M4 5.2A2.2 2.2 0 0 1 6.2 3H11v17.5H6.2A2.2 2.2 0 0 0 4 22.7Z"/><path d="M20 5.2A2.2 2.2 0 0 0 17.8 3H13v17.5h4.8a2.2 2.2 0 0 1 2.2 2.2Z"/>',
    supplies: '<path d="M3.5 8.2 12 3.7l8.5 4.5V16L12 20.5 3.5 16Z"/><path d="M3.5 8.2 12 12.7l8.5-4.5M12 12.7v7.8"/>',
    iec: '<path d="M3 10.5v3l14 4V6.5Z"/><path d="M17 8.3a3.4 3.4 0 0 1 0 7.4"/><path d="m7.5 14.5.7 3.6a1.6 1.6 0 0 0 3.1-.6l-.3-2.5"/>',
    solutions: '<path d="M9.5 3.5h-4A1 1 0 0 0 4.5 4.5v4a1 1 0 0 0 1 1h4a1 1 0 0 0 1-1v-4a1 1 0 0 0-1-1Z"/><path d="M18.5 3.5h-4a1 1 0 0 0-1 1v4a1 1 0 0 0 1 1h4a1 1 0 0 0 1-1v-4a1 1 0 0 0-1-1Z"/><path d="M9.5 12.5h-4a1 1 0 0 0-1 1v4a1 1 0 0 0 1 1h4a1 1 0 0 0 1-1v-4a1 1 0 0 0-1-1Z"/><path d="M18.5 12.5h-4a1 1 0 0 0-1 1v4a1 1 0 0 0 1 1h4a1 1 0 0 0 1-1v-4a1 1 0 0 0-1-1Z"/>',
    coin: '<circle cx="12" cy="12" r="9"/><path d="M12 7v10M8.8 14.8c0 1.2 1.1 2.1 3.2 2.1s3.2-.8 3.2-2c0-3.1-6.4-1.4-6.4-4.5 0-1.2 1.1-2 3.2-2s3.2.7 3.2 1.9"/>',
    globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.6 3.8 5.7 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.7-3.8-9S9.5 5.6 12 3Z"/>',
    theme: '<circle cx="12" cy="12" r="9"/><path d="M12 3a9 9 0 0 0 0 18Z" fill="currentColor" stroke="none"/>',
    warn: '<path d="M12 3.5 21.5 20h-19Z"/><path d="M12 9.5v4.2M12 16.8h.01"/>',
    analytics: '<path d="M3.5 20.5h17"/><rect x="5" y="12" width="3.6" height="6" rx="1"/><rect x="10.2" y="7.5" width="3.6" height="10.5" rx="1"/><rect x="15.4" y="10" width="3.6" height="8" rx="1"/>',
    incidents: '<path d="M12 3.2 21.4 20H2.6Z"/><path d="M12 9.6v4.3M12 17h.01"/>',
    risk: '<rect x="3.5" y="3.5" width="17" height="17" rx="2"/><path d="M9 3.5v17M15 3.5v17M3.5 9h17M3.5 15h17"/>',
    actions: '<path d="M4 12.5 9 17.5 20 6.5"/><path d="M4 6.5h8"/>',
    training: '<path d="M12 4 2.5 8.2 12 12.4l9.5-4.2L12 4Z"/><path d="M6.5 10.4V15c0 1.4 2.5 2.5 5.5 2.5s5.5-1.1 5.5-2.5v-4.6"/><path d="M21.5 8.2v5.1"/>',
    revenue: '<path d="M3.5 20.5h17"/><path d="M6 17V9.5M11 17V5.5M16 17v-5M21 17V3.5"/><path d="M17.8 6.2 21 3.5M21 3.5h-3.4M21 3.5v3.3"/>',
    plans: '<path d="M20.5 12.7 12.8 20.4a1.7 1.7 0 0 1-2.4 0l-7-7A1.7 1.7 0 0 1 2.9 12V4.6a1.7 1.7 0 0 1 1.7-1.7H12c.45 0 .88.18 1.2.5l7.3 7.3a1.7 1.7 0 0 1 0 2.4Z"/><circle cx="7.6" cy="7.6" r="1.3"/>',
    // a funnel — a question set that narrows to one answer
    screening: '<path d="M3.5 4.5h17l-6.5 8v7l-4 2v-9Z"/>',
    // a person inside a locating ring — finding the practitioner for the job
    monitors: '<circle cx="12" cy="9.5" r="3"/><path d="M6.5 19a5.5 5.5 0 0 1 11 0"/><circle cx="12" cy="12" r="9.5"/>',
    // a slide rule / calculator keypad
    toolbox: '<rect x="4" y="2.5" width="16" height="19" rx="2"/><path d="M7.5 7h9"/><path d="M8 11.5h.01M12 11.5h.01M16 11.5h.01M8 15.5h.01M12 15.5h.01M16 15.5h.01M8 18.5h8"/>'
  };
  function icon(name, cls) {
    const path = ICON_PATHS[name];
    if (!path) return "";
    return `<svg class="icon ${cls || ""}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
  }

  /* ---------------------------- ILLUSTRATIONS (original flat-style SVG art, no stock photos/hotlinking) ---------------------------- */
  const ILLUS_CONTENT = {
    // An open pit stepped in benches, a headframe over the shaft, and a haul
    // truck on the ramp — the three things that read as "mine" at 72px.
    mining: `
      <path d="M0 122 H200 V140 H0 Z" class="illus-fill-3"/>
      <path d="M8 122 L34 122 L44 104 L70 104 L80 86 L120 86 L130 104 L156 104 L166 122 L192 122 Z" class="illus-fill-2"/>
      <path d="M28 122 L44 122 L52 108 L74 108 L82 96 L118 96 L126 108 L148 108 L156 122 L172 122 Z" class="illus-fill-1"/>
      <rect x="94" y="26" width="5" height="40" rx="2" class="illus-fill-muted"/>
      <rect x="118" y="26" width="5" height="40" rx="2" class="illus-fill-muted"/>
      <path d="M96 30 L121 66 M121 30 L96 66" stroke-width="3" class="illus-stroke-muted" fill="none"/>
      <circle cx="109" cy="22" r="8" class="illus-fill-accent"/>
      <rect x="36" y="70" width="30" height="14" rx="3" class="illus-fill-accent"/>
      <rect x="30" y="76" width="10" height="8" rx="2" class="illus-fill-muted"/>
      <circle cx="40" cy="86" r="5" class="illus-fill-muted"/>
      <circle cx="60" cy="86" r="5" class="illus-fill-muted"/>`,
    environment: `
      <path d="M0 112 Q50 96 100 110 T200 104 V140 H0 Z" class="illus-fill-3"/>
      <circle cx="162" cy="32" r="15" class="illus-fill-accent"/>
      <rect x="70" y="74" width="7" height="32" rx="3" class="illus-fill-muted"/>
      <circle cx="73" cy="60" r="24" class="illus-fill-1"/>
      <circle cx="53" cy="72" r="17" class="illus-fill-2"/>
      <circle cx="95" cy="70" r="19" class="illus-fill-2"/>
      <circle cx="140" cy="100" r="5" class="illus-fill-1"/>
      <circle cx="26" cy="106" r="4" class="illus-fill-accent"/>
      <circle cx="176" cy="110" r="4" class="illus-fill-1"/>`,
    people: `
      <path d="M0 122 H200 V140 H0 Z" class="illus-fill-3"/>
      <circle cx="58" cy="54" r="15" class="illus-fill-1"/>
      <path d="M34 122 Q34 82 58 82 Q82 82 82 122 Z" class="illus-fill-1"/>
      <circle cx="102" cy="42" r="17" class="illus-fill-2"/>
      <path d="M74 122 Q74 72 102 72 Q130 72 130 122 Z" class="illus-fill-2"/>
      <circle cx="146" cy="56" r="14" class="illus-fill-accent"/>
      <path d="M124 122 Q124 84 146 84 Q168 84 168 122 Z" class="illus-fill-accent"/>`,
    wildlife: `
      <path d="M0 122 H200 V140 H0 Z" class="illus-fill-3"/>
      <ellipse cx="112" cy="92" rx="30" ry="18" class="illus-fill-1"/>
      <circle cx="150" cy="70" r="13" class="illus-fill-1"/>
      <path d="M146 60 Q142 50 136 52 Q142 54 142 62Z" class="illus-fill-1"/>
      <path d="M136 54 Q126 40 116 44 Q128 44 130 56Z" class="illus-fill-muted"/>
      <path d="M144 52 Q140 36 148 30 Q146 40 150 46Z" class="illus-fill-muted"/>
      <path d="M154 52 Q160 36 168 32 Q162 42 160 48Z" class="illus-fill-muted"/>
      <rect x="90" y="104" width="6" height="18" rx="2" class="illus-fill-1"/>
      <rect x="104" y="106" width="6" height="18" rx="2" class="illus-fill-1"/>
      <rect x="118" y="106" width="6" height="18" rx="2" class="illus-fill-1"/>
      <rect x="130" y="104" width="6" height="18" rx="2" class="illus-fill-1"/>
      <path d="M38 46 Q46 36 56 44 Q48 40 46 50 Q42 40 34 45Z" class="illus-fill-accent"/>
      <path d="M58 30 Q66 20 76 28 Q68 24 66 34 Q62 24 54 29Z" class="illus-fill-2"/>`,
    safety: `
      <circle cx="100" cy="76" r="42" class="illus-fill-1"/>
      <path d="M100 46 L134 60 V80 Q134 106 100 118 Q66 106 66 80 V60 Z" class="illus-fill-surface"/>
      <path d="M84 80 L96 92 L118 64" fill="none" stroke="var(--brand-1)" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>
      <path d="M74 40 Q100 20 126 40 L120 48 Q100 34 80 48 Z" class="illus-fill-accent"/>
      <rect x="88" y="34" width="24" height="10" rx="2" class="illus-fill-accent"/>`,
    health: `
      <path d="M100 118 C60 92 40 70 40 48 C40 30 56 20 70 26 C82 31 90 42 100 54 C110 42 118 31 130 26 C144 20 160 30 160 48 C160 70 140 92 100 118Z" class="illus-fill-accent"/>
      <rect x="90" y="52" width="20" height="44" class="illus-fill-surface"/>
      <rect x="78" y="64" width="44" height="20" class="illus-fill-surface"/>
      <path d="M40 100 H70 L80 84 L92 112 L100 92 L108 100 H160" fill="none" stroke="var(--brand-1)" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>`,
    industry: `
      <path d="M0 122 H200 V140 H0 Z" class="illus-fill-3"/>
      <path d="M18 122 V70 L54 88 V70 L90 88 V52 H108 V122 Z" class="illus-fill-1"/>
      <rect x="118" y="46" width="16" height="76" rx="3" class="illus-fill-2"/>
      <rect x="142" y="62" width="16" height="60" rx="3" class="illus-fill-2"/>
      <path d="M126 40 q-6 -10 2 -18 q-2 10 6 14 q4 4 0 10Z" class="illus-fill-muted"/>
      <path d="M150 56 q-5 -8 1 -14 q-1 8 5 11 q3 3 0 8Z" class="illus-fill-muted"/>
      <rect x="30" y="96" width="12" height="12" rx="2" class="illus-fill-surface"/>
      <rect x="62" y="100" width="12" height="12" rx="2" class="illus-fill-surface"/>`,
    energy: `
      <path d="M0 122 H200 V140 H0 Z" class="illus-fill-3"/>
      <path d="M56 122 L64 44 L72 122 Z" class="illus-fill-muted"/>
      <circle cx="64" cy="42" r="6" class="illus-fill-1"/>
      <path d="M64 36 L60 6 L70 8 Z" class="illus-fill-1"/>
      <path d="M69 45 L96 58 L90 66 Z" class="illus-fill-1"/>
      <path d="M59 45 L32 58 L38 66 Z" class="illus-fill-1"/>
      <path d="M126 122 L134 46 H150 L158 122 Z" fill="none" stroke="var(--brand-2)" stroke-width="4"/>
      <path d="M131 96 H153 M133 74 H151 M135 58 H149" stroke="var(--brand-2)" stroke-width="4" stroke-linecap="round"/>
      <path d="M128 46 H118 M156 46 H166" stroke="var(--brand-2)" stroke-width="4" stroke-linecap="round"/>
      <circle cx="176" cy="30" r="12" class="illus-fill-accent"/>`,
    services: `
      <path d="M0 122 H200 V140 H0 Z" class="illus-fill-3"/>
      <rect x="34" y="56" width="86" height="66" rx="4" class="illus-fill-1"/>
      <path d="M28 56 H126 L118 34 H36 Z" class="illus-fill-accent"/>
      <rect x="50" y="76" width="26" height="26" rx="3" class="illus-fill-surface"/>
      <rect x="88" y="76" width="20" height="46" rx="3" class="illus-fill-surface"/>
      <rect x="132" y="76" width="40" height="34" rx="4" class="illus-fill-2"/>
      <path d="M172 86 h14 l10 12 v12 h-24Z" class="illus-fill-2"/>
      <circle cx="146" cy="116" r="8" class="illus-fill-muted"/>
      <circle cx="182" cy="116" r="8" class="illus-fill-muted"/>`,
    publichealth: `
      <path d="M0 122 H200 V140 H0 Z" class="illus-fill-3"/>
      <rect x="30" y="42" width="72" height="80" rx="5" class="illus-fill-1"/>
      <rect x="60" y="56" width="12" height="34" class="illus-fill-surface"/>
      <rect x="49" y="67" width="34" height="12" class="illus-fill-surface"/>
      <rect x="44" y="100" width="18" height="22" rx="2" class="illus-fill-surface"/>
      <rect x="72" y="100" width="18" height="22" rx="2" class="illus-fill-surface"/>
      <path d="M140 122 V70" stroke="var(--brand-2)" stroke-width="5" stroke-linecap="round"/>
      <path d="M140 84 q-18 -6 -20 -24 q20 2 20 24Z" class="illus-fill-2"/>
      <path d="M140 76 q18 -8 20 -26 q-20 4 -20 26Z" class="illus-fill-accent"/>
      <path d="M168 122 V88" stroke="var(--brand-2)" stroke-width="4" stroke-linecap="round"/>
      <path d="M168 98 q-14 -5 -15 -19 q15 2 15 19Z" class="illus-fill-2"/>`,
    audit: `
      <rect x="42" y="18" width="86" height="106" rx="7" class="illus-fill-3"/>
      <rect x="70" y="10" width="30" height="16" rx="5" class="illus-fill-2"/>
      <path d="M58 50 l8 8 16 -18" fill="none" stroke="var(--brand-1)" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>
      <path d="M58 78 l8 8 16 -18" fill="none" stroke="var(--brand-1)" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>
      <rect x="92" y="48" width="26" height="5" rx="2.5" class="illus-fill-2"/>
      <rect x="92" y="76" width="26" height="5" rx="2.5" class="illus-fill-2"/>
      <circle cx="140" cy="92" r="24" fill="none" stroke="var(--accent)" stroke-width="7"/>
      <path d="M157 109 L176 128" stroke="var(--accent)" stroke-width="9" stroke-linecap="round"/>`,
    training: `
      <path d="M0 124 H200 V140 H0 Z" class="illus-fill-3"/>
      <path d="M100 30 L164 56 L100 82 L36 56 Z" class="illus-fill-1"/>
      <path d="M56 66 V96 q0 16 44 16 t44 -16 V66" fill="none" stroke="var(--brand-2)" stroke-width="7" stroke-linecap="round"/>
      <path d="M170 60 V96" stroke="var(--accent)" stroke-width="5" stroke-linecap="round"/>
      <circle cx="170" cy="102" r="7" class="illus-fill-accent"/>`,
    supplies: `
      <path d="M0 124 H200 V140 H0 Z" class="illus-fill-3"/>
      <path d="M56 62 q0 -30 26 -30 t26 30 v6 H56Z" class="illus-fill-accent"/>
      <rect x="46" y="66" width="76" height="10" rx="5" class="illus-fill-accent"/>
      <path d="M132 78 h34 l6 42 h-46Z" class="illus-fill-1"/>
      <path d="M138 78 v-10 q0 -8 11 -8 t11 8 v10" fill="none" stroke="var(--brand-2)" stroke-width="5"/>
      <path d="M30 92 h28 v28 H30Z" class="illus-fill-2"/>
      <path d="M30 92 q-8 -14 6 -18 q6 -2 8 6" fill="none" stroke="var(--brand-2)" stroke-width="5" stroke-linecap="round"/>`,
    documents: `
      <rect x="34" y="20" width="72" height="94" rx="6" class="illus-fill-2"/>
      <rect x="52" y="30" width="72" height="94" rx="6" class="illus-fill-3"/>
      <rect x="70" y="40" width="72" height="94" rx="6" class="illus-fill-1"/>
      <rect x="84" y="60" width="44" height="6" rx="3" class="illus-fill-surface"/>
      <rect x="84" y="76" width="44" height="6" rx="3" class="illus-fill-surface"/>
      <rect x="84" y="92" width="26" height="6" rx="3" class="illus-fill-surface"/>
      <circle cx="158" cy="96" r="20" class="illus-fill-accent"/>
      <path d="M158 86 v20 M148 98 l10 10 10 -10" fill="none" stroke="var(--surface)" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>`,
    sitemap: `
      <circle cx="100" cy="72" r="52" class="illus-fill-3"/>
      <path d="M48 72 h104 M100 20 q22 26 0 104 q-22 -52 0 -104" fill="none" stroke="var(--brand-2)" stroke-width="3"/>
      <circle cx="100" cy="72" r="52" fill="none" stroke="var(--brand-2)" stroke-width="3"/>
      <path d="M138 118 q-18 -22 -18 -34 a18 18 0 1 1 36 0 q0 12 -18 34Z" class="illus-fill-1"/>
      <circle cx="138" cy="83" r="7" class="illus-fill-surface"/>
      <path d="M56 108 q-12 -15 -12 -23 a12 12 0 1 1 24 0 q0 8 -12 23Z" class="illus-fill-accent"/>`,
    governance: `
      <rect x="52" y="26" width="70" height="92" rx="6" class="illus-fill-3"/>
      <rect x="66" y="44" width="42" height="5" rx="2.5" class="illus-fill-2"/>
      <rect x="66" y="58" width="42" height="5" rx="2.5" class="illus-fill-2"/>
      <rect x="66" y="72" width="26" height="5" rx="2.5" class="illus-fill-2"/>
      <path d="M132 40 L162 51 V72 Q162 96 132 108 Q102 96 102 72 V51 Z" class="illus-fill-1"/>
      <path d="M120 72 L129 82 L146 62" fill="none" stroke="var(--surface)" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/>`
  };
  function illustration(name, cls) {
    const content = ILLUS_CONTENT[name];
    if (!content) return "";
    return `<svg class="illus ${cls || ""}" viewBox="0 0 200 140" aria-hidden="true">${content}</svg>`;
  }

  function creditBalance() {
    if (!state.user) return 0;
    return state.credits[state.user.email] || 0;
  }
  function spendCredits(amount, reason, key) {
    if (!state.user) { alert("Log in first — free sign-up gives you " + VERDA_SEED.freeSignupCredits + " credits."); return false; }
    const bal = creditBalance();
    if (bal < amount) { alert(`Not enough credits. This action costs ${amount}, you have ${bal}. Visit Credits & Billing to top up.`); return false; }
    state.credits[state.user.email] = bal - amount;
    state.creditLedger.push({ id: uid("txn"), user: state.user.email, amount: -amount, reason, date: new Date().toISOString() });
    if (state.user.server && state.org) {
      const action = Object.keys(VERDA_SEED.creditCosts).find(k => VERDA_SEED.creditCosts[k] === amount);
      state.pendingSpends.push({ key: key || (crypto.randomUUID ? crypto.randomUUID() : uid("spend") + Date.now()), org: state.org.id, action, amount });
    }
    save();
    flushSpends();
    return true;
  }

  /* The assistant's work is free to do and read. Its report is paid for once,
     the first time it leaves Verda; after that it is the customer's. The key is
     the report's own, so a retry or a second device cannot charge twice. */
  const owes = (rec) => !!rec.jobId && !rec.paidAt;
  function payForReport(rec) {
    if (!owes(rec)) return true;
    if (!state.user) { openAuthModal("signup"); return false; }
    if (!spendCredits(VERDA_SEED.creditCosts.reportDownload, `Report download: ${rec.clientName}, ${rec.period}`, `report-${rec.id}`)) return false;
    rec.paidAt = new Date().toISOString();
    save();
    renderTopbar();
    return true;
  }

  /* Credits are bought with money now, so a spend has to reach the server's
     ledger too — otherwise the next sign-in hands them all back. Each carries a
     key, so sending one twice charges once. */
  const spendsHere = () => state.pendingSpends.filter(p => state.org && p.org === state.org.id);
  const unsentSpends = () => spendsHere().reduce((n, p) => n + p.amount, 0);
  let flushing = null;
  function flushSpends() {
    if (!syncable()) return Promise.resolve();
    if (!flushing) flushing = (async () => {
      for (const p of spendsHere()) {
        try { await api().billing.spend(p.org, p.key, p.action); } catch { break; }   // kept, and retried on the next sync
        state.pendingSpends = state.pendingSpends.filter(x => x.key !== p.key);
        save();
      }
    })().finally(() => { flushing = null; });
    return flushing;
  }
  function addCredits(amount, reason) {
    if (!state.user) return;
    state.credits[state.user.email] = creditBalance() + amount;
    state.creditLedger.push({ id: uid("txn"), user: state.user.email, amount, reason, date: new Date().toISOString() });
    save();
  }

  /* ---------------------------- THEME ---------------------------------- */
  function applyTheme(theme) {
    state.theme = theme;
    document.documentElement.setAttribute("data-theme", theme);
    save();
    if (window.__verdaMapActive) VerdaMap.setBasemap(theme);
  }

  /* Real photographs, from Wikimedia Commons. The licences require this list to
     stay reachable: change a picture in img/ and its row here together. */
  const PHOTO_CREDITS = [
    ["quarry", "Quarry near Goma, DR Congo", "MONUSCO / Abel Kavanagh", "CC BY-SA 2.0", "https://creativecommons.org/licenses/by-sa/2.0", "Quarry_nearby_Goma_-_North_Kivu_(21052488542).jpg"],
    ["inspector", "Port of Mombasa, Kenya", "Kenya Ministry of East African Affairs, Commerce and Tourism", "Public domain", "", "2015_07_31_Mombasa_Port_JPEG_RESIZED_0026.jpg"],
    ["community", "Carrying spear grass to market, Pakwach, Uganda", "Jim Joel", "CC BY-SA 4.0", "https://creativecommons.org/licenses/by-sa/4.0", "3_women_walk_along_old_railway_tracks_carrying_spear_grass_to_the_market_in_Pakwach,_Northern_Uganda.jpg"],
    ["water", "Hot springs at Semuliki, Uganda", "Mgslee", "CC BY-SA 4.0", "https://creativecommons.org/licenses/by-sa/4.0", "View_of_Rwenzori_Mountains_and_Ituri_Forest_from_Semuliki_National_Park_-_1_Feb_2020.jpg"],
    ["factory", "Industrial plant, Muganza, Rwanda", "Xiaotong Gao", "CC BY-SA 3.0", "https://creativecommons.org/licenses/by-sa/3.0", "Muganza,_Rwanda_-_panoramio.jpg"],
    ["governance", "Papers at Kikandwa Environment Association, Uganda", "Catherine Amia", "CC BY-SA 4.0", "https://creativecommons.org/licenses/by-sa/4.0", "Journals_and_magazines_at_Kikandwa_Environment_Association,_Kikandwa,_Mityana_district.jpg"],
    ["wildlife", "Shoebill, Uganda", "flowcomm", "CC BY 2.0", "https://creativecommons.org/licenses/by/2.0", "Shoebill_(Balaeniceps_rex),_Uganda_(52948709877).jpg"],
    ["sector-foodbev", "Roasted coffee cooling, Uganda", "Jameswasswa", "CC BY-SA 4.0", "https://creativecommons.org/licenses/by-sa/4.0", "Cooled_down_roasted_coffee_beans.jpg"],
    ["sector-textiles", "Beating barkcloth, Uganda", "Landsberg-Becher", "CC BY-SA 4.0", "https://creativecommons.org/licenses/by-sa/4.0", "Herstellung_eines_Rindentuchs._Weichklopfen_des_Rindentuchs_mit_dem_Holzschlägel.jpg"],
    ["sector-timber", "Wood workshop, Rwanda", "Yemi Kacoutie", "CC BY-SA 4.0", "https://creativecommons.org/licenses/by-sa/4.0", "Wood_workshop.jpg"],
    ["sector-mining-lsm", "Haul truck at a copper mine, Ndola, Zambia", "UK Government", "CC BY 2.0", "https://creativecommons.org/licenses/by/2.0", "Foreign_Secretary_James_Cleverly_visits_Zambia_-_53091619105.jpg"],
    ["sector-mining-asm", "Washing tungsten, Rwanda", "Fairphone", "CC BY-SA 2.0", "https://creativecommons.org/licenses/by-sa/2.0", "Washing_the_tungsten_(27072016994).jpg"],
    ["sector-mineral-processing", "Drying tungsten ore over a furnace, Rwanda", "Fairphone", "CC BY-SA 2.0", "https://creativecommons.org/licenses/by-sa/2.0", "Heating_the_material_to_dry_(27649621736).jpg"],
    ["sector-quarrying", "Stone quarry, Uganda", "AUTU DAVID", "CC BY-SA 4.0", "https://creativecommons.org/licenses/by-sa/4.0", "Stone_Quaryying.jpg"],
    ["sector-construction", "Building a tea factory, Kyamuhunga, Uganda", "BalukuBrian", "CC BY-SA 4.0", "https://creativecommons.org/licenses/by-sa/4.0", "A_crane_holding_a_steel_bar_at_a_tea_factory_construction_site_in_Kyamuhunga_Town_Council_in_Western_Uganda_01.jpg"],
    ["sector-oilgas", "Fuel tankers, Mbeya, Tanzania", "That mbeya guy", "CC BY-SA 4.0", "https://creativecommons.org/licenses/by-sa/4.0", "Petro_Tank_Mbeya_68817216515540_20200102_144346443.jpg"],
    ["sector-energy", "Wind turbines, Ngong Hills, Kenya (double exposure by the photographer)", "Fredrickleica", "CC BY-SA 4.0", "https://creativecommons.org/licenses/by-sa/4.0", "Winds_of_Change_by_Fredrick_Leica.jpg"],
    ["sector-water", "Water queue, Rhino Camp, Uganda", "WANI ISAAC", "CC BY-SA 4.0", "https://creativecommons.org/licenses/by-sa/4.0", "A_water_supply_tap_in_Rhino_Camp_Ocea_C.jpg"],
    ["sector-transport", "TAZARA railway, Zambia", "Richard Stupart", "CC BY 2.0", "https://creativecommons.org/licenses/by/2.0", "Tazara_crossing_bridge.jpg"],
    ["sector-hospitality", "Lodge deck above the Maasai Mara, Kenya", "Stumorrisonza", "CC BY-SA 4.0", "https://creativecommons.org/licenses/by-sa/4.0", "Angama_Mara_2018_086.jpg"],
    ["sector-retail", "Lakeside fruit market, Uganda", "Sarakats", "CC BY-SA 4.0", "https://creativecommons.org/licenses/by-sa/4.0", "Ebibala_mukatale.jpg"],
    ["sector-telecom", "Longonot Earth Station, Kenya", "Arthur Buliva", "CC BY-SA 3.0", "https://creativecommons.org/licenses/by-sa/3.0", "Longonot_Earth_Station_2010.jpg"],
    ["sector-finance", "Kigali, Rwanda", "Hanay", "CC BY-SA 3.0", "https://creativecommons.org/licenses/by-sa/3.0", "מראה_כללי_של_קיגאלי_בירת_רואנדה_04.jpg"],
    ["sector-agriculture", "Tea pickers, Central Highlands, Kenya", "Rik Schuiling / TropCrop-TCS", "CC BY-SA 4.0", "https://creativecommons.org/licenses/by-sa/4.0", "2009.12-363-1071ap_tea,basket,harvesting(picking)_tea-zone_N_of_Embu(C_Highlands),KE_mon14dec2009-1100h.jpg"],
    ["sector-healthcare", "Ambulance at Rwebisengo clinic, Uganda", "Dave Proffer", "CC BY 2.0", "https://creativecommons.org/licenses/by/2.0", "Out_Reach_To_Africa_clinic_in_Rwebisengo_-_Flickr_-_Dave_Proffer_(1).jpg"],
    ["sector-education", "Busesa Community Library, Uganda", "Vanmulondo", "CC BY-SA 4.0", "https://creativecommons.org/licenses/by-sa/4.0", "Bookcase_3_at_Busesa_Community_Library,_Busesa,_Bugweri_District.jpg"],
    ["sector-publicsector", "Technical institute, Fort Portal, Uganda", "Sandra Aceng", "CC BY 4.0", "https://creativecommons.org/licenses/by/4.0", "St._Joseph’s_Technical_Institute,_Fort_Portal.jpg"],
  ];
  function showPhotoCredits() {
    const d = document.createElement("dialog");
    d.className = "credits";
    d.setAttribute("aria-labelledby", "credits-title");
    d.innerHTML = `<h2 id="credits-title">Photo credits</h2>
      <p class="muted small">Real photographs shared on Wikimedia Commons. Each was cropped, resized and shown under a colour shade; those versions keep the licence of the original. The photographers and the people and places shown do not endorse Verda.</p>
      <ul>${PHOTO_CREDITS.map(([, shows, by, lic, url, file]) => `<li><a href="https://commons.wikimedia.org/wiki/File:${encodeURIComponent(file)}" target="_blank" rel="noopener">${esc(shows)}</a><br><span class="muted small">${esc(by)} · ${url ? `<a href="${esc(url)}" target="_blank" rel="noopener license">${esc(lic)}</a>` : esc(lic)}</span></li>`).join("")}</ul>
      <form method="dialog"><button class="btn btn-primary">Close</button></form>`;
    d.addEventListener("close", () => d.remove());
    document.body.append(d);
    d.showModal();
  }

  /* Photographs move unless the person, or their device, prefers stillness. */
  function applyMotion() {
    const still = state.stillPhotos ?? matchMedia("(prefers-reduced-motion: reduce)").matches;
    document.documentElement.toggleAttribute("data-still", still);
    const b = document.getElementById("still-toggle");
    b.textContent = still ? "Let the pictures move" : "Stop the moving pictures";
    document.getElementById("photo-credits").onclick = showPhotoCredits;
    document.getElementById("cookie-choice").onclick = () => VerdaLegal.ask(true);
    b.onclick = () => { state.stillPhotos = !still; save(); applyMotion(); };
  }

  /* ---------------------------- NAV / SECTIONS -------------------------- */
  /* The assistant files through the same doors as the person does. Built on
     first use, when everything it is handed exists. */
  let theAssistant = null;
  const assistant = () => theAssistant || (theAssistant = VerdaAssistant({
    state: () => state, S: VERDA_SEED, T, esc, icon, h, uid, save, today, addDays, addMonths, daysUntil, statusBadge, plural, fmtNum,
    syncable, api, queueUpdate, queuePush, addRow, raiseAction, obligations, concernRows, HEALTH_CHECKS, currentClient, setCurrentClient,
    clientOptions, compressImage, dataUrlToBlob, payForReport, owes, buildReportHtml, downloadHtml, downloadAudit, openAuthModal, removeBtn, wireRemove, team,
    unreachable, recordBody, syncBoth, copyText: copyInto
  }));

  const SECTIONS = [
    // Reached from the footer; no menu group, so buildNav leaves them out.
    ...Object.keys(VerdaLegal.PAGES).map(id => ({ id, label: () => VerdaLegal.PAGES[id].title, render: (main) => VerdaLegal.render(id, main) })),
    { id: "assistant", group: "monitor", label: () => T().assistant, render: (main) => assistant().render(main) },
    // Monitor — what's happening on site right now
    { id: "dashboard", group: "monitor", label: () => T().dashboard, render: renderDashboard },
    { id: "analytics", group: "monitor", label: () => T().analytics, render: renderAnalytics },
    { id: "incidents", group: "monitor", label: () => T().incidents, render: renderIncidents },
    { id: "risk", group: "monitor", label: () => T().risk, render: renderRisk },
    { id: "audits", group: "monitor", label: () => T().audits, render: renderAudits },
    { id: "inspections", group: "monitor", label: () => T().inspections, render: renderInspections },
    { id: "records", group: "monitor", label: () => T().records, render: renderRecords },
    { id: "safework", group: "monitor", label: () => T().safework, render: renderSafeWork },
    { id: "health", group: "monitor", label: () => T().health, render: renderHealth },
    { id: "quality", group: "monitor", label: () => T().quality, render: renderQuality },
    { id: "drill", group: "monitor", label: () => T().drill, render: renderDrill },
    { id: "concerns", group: "monitor", label: () => T().concerns, render: renderConcerns },
    { id: "maps", group: "monitor", label: () => T().maps, render: renderMaps },

    // Manage — the programmes and deliverables that follow from it
    { id: "actions", group: "manage", label: () => T().actions, render: renderActions },
    { id: "reporting", group: "manage", label: () => T().reporting, render: renderReporting },
    { id: "tor", group: "manage", label: () => T().tor, render: renderTor },
    { id: "esia", group: "manage", label: () => T().esia, render: renderEsia },
    { id: "training", group: "manage", label: () => T().training, render: renderTraining },
    { id: "workflows", group: "manage", label: () => T().workflows, render: renderWorkflows },
    { id: "clients", group: "manage", label: () => T().clients, render: renderClients },
    { id: "checklists", group: "manage", label: () => T().checklists, render: renderChecklists },
    { id: "documents", group: "manage", label: () => T().documents, render: renderDocuments },
    { id: "credits", group: "manage", label: () => T().credits, render: renderCredits },
    { id: "revenue", group: "manage", label: () => T().revenue, render: renderRevenue },
    { id: "plans", group: "grow", label: () => T().plans, render: renderPlans },

    // Grow — enablement, marketplace and community
    { id: "solutions", group: "grow", label: () => T().solutions, render: renderSolutions },
    { id: "resources", group: "grow", label: () => T().resources, render: renderResources },
    { id: "supplies", group: "grow", label: () => T().supplies, render: renderSupplies },
    { id: "iec", group: "grow", label: () => T().iec, render: renderIec },
    { id: "skills", group: "grow", label: () => T().skills, render: renderSkills },

    // Free — open to anyone, no account. The screening tool is the front door:
    // someone with a plot of land and a question finds out what the law asks of
    // them, and only then meets the people who can do the work.
    { id: "screening", group: "free", label: () => T().screening, render: renderScreening },
    { id: "monitors", group: "free", label: () => T().monitors, render: renderMonitors },
    { id: "toolbox", group: "free", label: () => T().toolbox, render: renderToolbox }
  ];

  function buildNav() {
    const groups = [
      { id: "free", label: T().nav_free },
      { id: "monitor", label: T().nav_monitor },
      { id: "manage", label: T().nav_manage },
      { id: "grow", label: T().nav_grow }
    ];
    buildTabbar();
    const nav = document.getElementById("sidebar");
    nav.innerHTML = groups.map(g => `
      <div class="nav-group">
        <div class="nav-group-title">${g.label}</div>
        ${SECTIONS.filter(s => s.group === g.id).map(s => `<a href="#/${s.id}" class="nav-item" data-id="${s.id}">${icon(s.id)}<span>${s.label()}</span></a>`).join("")}
      </div>`).join("");
    /* The phone's top bar has no room for the three pickers, so the drawer
       carries copies that drive the originals. */
    const picks = h(`<div class="nav-picks"></div>`);
    ["country-select", "lang-select", "theme-select"].forEach(id => {
      const real = document.getElementById(id), copy = real.cloneNode(true);
      copy.removeAttribute("id"); copy.setAttribute("aria-label", real.title);
      copy.value = real.value;
      copy.addEventListener("change", () => { real.value = copy.value; real.dispatchEvent(new Event("change")); });
      picks.appendChild(copy);
    });
    nav.prepend(picks);
  }

  /* Picture for each sector family on the dashboard's coverage grid. */
  /* Every sector has its own photograph (app/img/sector-<id>.webp); the
     factory one was already here. */
  const sectorPhoto = (id) => id === "manufacturing" ? "factory" : `sector-${id}`;
  function sectorGallery() {
    const all = VERDA_SEED.industries;
    return `<div class="sector-groups">${[...new Set(all.map(i => i.group))].map(group => {
      const list = all.filter(i => i.group === group);
      return `<h3 class="sector-group-title">${esc(group)}</h3><div class="sector-tiles" style="--n:${list.length}">${list.map(i =>
        `<button class="sector-tile" data-photo="${esc(sectorPhoto(i.id))}" data-sector="${esc(i.id)}"><b>${esc(i.name)}</b><small>${i.checklist.length} checks</small></button>`).join("")}</div>`;
    }).join("")}</div>`;
  }

  /* Which illustration heads each module page. Dashboard is excluded — it
     leads with the hero and the pillar gallery instead. */
  const PILLAR_PHOTO = { safety: "inspector", health: "sector-healthcare", environment: "water", people: "community", wildlife: "wildlife", governance: "governance" };

  /* Which photograph heads which section (app/img). */
  const SECTION_PHOTO = Object.fromEntries(Object.entries({
    quarry: "risk maps",
    inspector: "assistant safework drill audits inspections incidents monitors actions",
    community: "concerns resources iec",
    water: "toolbox analytics",
    factory: "quality workflows",
    governance: "records documents tor checklists reporting",
    wildlife: "esia health",
    "sector-construction": "screening",
    "sector-energy": "solutions",
    "sector-education": "training skills",
    "sector-transport": "supplies",
    "sector-publicsector": "clients",
    "sector-finance": "credits revenue plans"
  }).flatMap(([photo, ids]) => ids.split(" ").map(id => [id, photo])));

  /* Give every module page a photograph without touching 20 render functions:
     wrap its <h1> (and the lead paragraph after it) in a header band. Sections
     that already draw their own band keep it. */
  function addPageHeaderIllustration(main, sectionId) {
    const photo = SECTION_PHOTO[sectionId];
    if (!photo) return;
    const h1 = main.querySelector("h1");
    if (!h1 || h1.closest(".hero, .drill, .pulse")) return;
    const own = h1.closest(".page-header");
    if (own) {
      own.dataset.photo = photo;
      own.querySelectorAll(".page-header-illus").forEach(el => el.remove());
      return;
    }

    const wrap = document.createElement("div");
    wrap.className = "page-header";
    wrap.dataset.photo = photo;
    const text = document.createElement("div");
    text.className = "page-header-text";
    h1.parentNode.insertBefore(wrap, h1);
    const lead = h1.nextElementSibling && h1.nextElementSibling.matches("p") ? h1.nextElementSibling : null;
    wrap.appendChild(text);
    text.appendChild(h1);
    if (lead) text.appendChild(lead);
  }

  function currentSectionId() {
    const h = location.hash.replace(/^#\//, "").split("?")[0];
    return SECTIONS.some(s => s.id === h) ? h : "dashboard";
  }

  /* A few routes are not sections: they are standalone pages reached from a link
     in an email, by people who may have no account at all. They take over the
     whole window rather than appearing inside the app shell — a district
     officer opening a shared report should not be looking at somebody else's
     navigation. */
  function standaloneRoute() {
    const raw = location.hash.replace(/^#\//, "");
    const [path, qs] = raw.split("?");
    if (path !== "shared" && path !== "reset" && path !== "voice" && path !== "stop-reminders" && path !== "connect") return null;
    const params = new URLSearchParams(qs || "");
    return { path, params, token: params.get({ shared: "t", voice: "s" }[path] || "token") || "" };
  }

  function route() {
    const standalone = standaloneRoute();
    if (standalone) {
      document.body.classList.add("standalone");
      const main = document.getElementById("main");
      main.innerHTML = "";
      if (standalone.path === "shared") renderSharedReport(main, standalone.token);
      else if (standalone.path === "voice") renderVoicePublic(main, standalone.token);
      else if (standalone.path === "stop-reminders") renderStopReminders(main, standalone.token);
      else if (standalone.path === "connect") renderConnect(main, standalone.params);
      else renderPasswordReset(main, standalone.token);
      return;
    }
    document.body.classList.remove("standalone");
    const id = currentSectionId();
    closeNav();
    document.querySelectorAll(".nav-item, #tabbar a").forEach(a => {
      a.classList.toggle("active", a.dataset.id === id);
      if (a.dataset.id === id) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
    });
    const section = SECTIONS.find(s => s.id === id);
    const main = document.getElementById("main");
    main.innerHTML = "";
    section.render(main);
    addPageHeaderIllustration(main, id);
    updateCreditsChip();
    updateFooter();
  }

  /* ------------------------ LETTING CLAUDE IN ----------------------------
     Claude sent the person here. The server checks where the answer may go;
     this page only asks. */
  async function renderConnect(main, params) {
    main.innerHTML = `<div class="shared-wrap"><div class="shared-card narrow" data-connect><h1>Connect Claude to Verda</h1><p class="muted">One moment.</p></div></div>`;
    const box = main.querySelector("[data-connect]"), say = (html) => { box.innerHTML = `<h1>Connect Claude to Verda</h1>${html}`; };
    if (!apiOn()) return say("<p>This page works on the Verda server, when you come from Claude.</p>");
    let me;
    try { me = await api().auth.me(); }
    catch (err) {
      if (!box.isConnected) return;
      if (unreachable(err)) { say(`<p>Verda did not answer.</p><button class="btn btn-primary">Try again</button>`); box.querySelector("button").addEventListener("click", route); return; }
      say(`<p>Log in to Verda first. Claude never sees your password.</p><div class="modal-actions"><button class="btn btn-primary" data-in>Log in</button><button class="btn" data-up>Sign up free</button></div>`);
      box.querySelector("[data-in]").addEventListener("click", () => openAuthModal("login"));
      box.querySelector("[data-up]").addEventListener("click", () => openAuthModal("signup"));
      return;
    }
    if (!box.isConnected) return;
    const onComputer = /^http:\/\/(localhost|127\.0\.0\.1)[:/]/.test(params.get("redirect_uri") || "");
    say(`<p>${onComputer ? "Claude Code, on this computer," : "Claude"} asks to use Verda as <strong>${esc(me.user.name)}</strong> (${esc(me.user.email)}).</p>
      <form><label>Company<select name="org">${me.orgs.map(o => `<option value="${esc(o.id)}" ${state.org && state.org.id === o.id ? "selected" : ""}>${esc(o.name)}</option>`).join("")}</select></label>
        <h2>Claude will be able to</h2>
        <ul><li>read this company's sites, records and reports, and what is due</li><li>use Verda's calculators, checklists and country rules</li></ul>
        <label class="check" data-may><input type="checkbox" name="prepare" checked /><span>Prepare new entries. Each one waits in Verda until somebody approves it.</span></label>
        <h2>Claude will never</h2>
        <ul><li>change or delete a record</li><li>read the names or results in your health checks</li><li>see concerns sent in by the community</li></ul>
        <p class="muted small">What Claude looks up goes to Anthropic, in the United States, under your own Claude account and its settings. You can disconnect at any time in the Verda Assistant, under Claude.</p>
        <p><strong>Did you press Connect in Claude yourself, just now?</strong> If not, choose "Not now".</p>
        <p class="calc-invalid" role="alert" hidden></p>
        <div class="modal-actions"><button class="btn btn-primary" name="yes">Connect</button><button class="btn" type="button" data-no>Not now</button></div></form>`);
    const form = box.querySelector("form"), bad = box.querySelector("[role=alert]"), may = box.querySelector("[data-may]");
    const role = () => { may.hidden = (me.orgs.find(o => o.id === form.org.value) || {}).role === "viewer"; };
    form.org.addEventListener("change", role); role();
    const answer = async (allow) => {
      const buttons = form.querySelectorAll("button"); buttons.forEach(b => { b.disabled = true; }); bad.hidden = true;
      try {
        const r = await api().connector.answer({ request: Object.fromEntries(params), orgId: form.org.value, prepare: !may.hidden && form.prepare.checked, allow });
        location.href = r.to;
      } catch (err) {
        buttons.forEach(b => { b.disabled = false; });
        bad.textContent = unreachable(err) ? "Verda did not answer. Try again in a minute." : err.message; bad.hidden = false;
      }
    };
    form.addEventListener("submit", (e) => { e.preventDefault(); answer(true); });
    box.querySelector("[data-no]").addEventListener("click", () => answer(false));
  }

  /* ----------------------------- REMINDERS ------------------------------ */
  function renderStopReminders(main, token) {
    main.innerHTML = `<div class="shared-wrap"><div class="shared-card"><h1>Stop reminder emails?</h1>
      <p>Verda will no longer email you about what is due or about tasks given to you. You can turn this on again under Actions.</p>
      <button class="btn btn-primary">Stop the emails</button><p role="status"></p></div></div>`;
    const b = main.querySelector("button"), say = main.querySelector("[role=status]");
    b.addEventListener("click", async () => {
      b.disabled = true;
      try { await api().reminders.stop(token); b.remove(); say.textContent = "Done. You will get no more reminders."; }
      catch (err) { b.disabled = false; say.textContent = unreachable(err) ? "Verda did not answer. Try again in a minute." : err.message; }
    });
  }
  function reminderCard() {
    const el = h(`<div class="card" id="reminders"><h3>Reminders by email</h3><div data-rem><p class="muted">${syncable() ? "One moment." : "Verda can email you what is overdue and what is due, and tell people about tasks you give them. This starts once Verda is on its server and you are signed in."}</p></div></div>`);
    if (!syncable()) return el;
    const box = el.querySelector("[data-rem]"), org = state.org.id;
    const draw = (r, note) => {
      box.innerHTML = r.mail ? `<div class="form-row"><label>Send me what is due<select data-digest>${[["off", "Never"], ["daily", "Every morning"], ["weekly", "Every Monday"]].map(([v, l]) => `<option value="${v}" ${r.digest === v ? "selected" : ""}>${l}</option>`).join("")}</select></label>
          <label class="check"><input type="checkbox" data-tasks ${r.tasks ? "checked" : ""} /><span>Email me about tasks given to me</span></label></div>
        <p class="muted small">Goes to ${esc(r.email)} at about 7:00 in the morning. Nothing is sent on a morning when nothing is due.</p><p class="small" role="status">${note ? esc(note) : ""}</p>`
        : `<p class="muted">Email is not connected on this server yet, so no reminders are sent.</p>`;
      const put = async (change) => {
        try { draw(await api().reminders.set(org, change), "Saved."); }
        catch (err) { draw(r, unreachable(err) ? "Not saved: there is no connection." : `Not saved: ${err.message}`); }
      };
      const d = box.querySelector("[data-digest]"), t = box.querySelector("[data-tasks]");
      if (d) d.addEventListener("change", () => put({ digest: d.value }));
      if (t) t.addEventListener("change", () => put({ tasks: t.checked }));
    };
    api().reminders.get(org).then(r => draw(r)).catch(() => { box.innerHTML = `<p class="muted">Your reminder settings show here when there is a connection.</p>`; });
    return el;
  }

  /* ---------------------- THE REGULATOR'S VIEW ----------------------------
     No account, no password, no app. One report, read-only, with its
     photographs and a note of who it was issued to. */
  function renderSharedReport(main, token) {
    main.innerHTML = `<div class="shared-wrap"><div class="shared-card">
      <p class="muted">Opening the shared report…</p></div></div>`;
    const box = main.querySelector(".shared-card");

    if (!apiOn()) {
      box.innerHTML = `<h1>Shared report</h1>
        <p>This copy of Verda is not connected to a server, so it cannot open a shared link.
           Ask whoever sent it for the address of their Verda server.</p>`;
      return;
    }
    if (!token) {
      box.innerHTML = `<h1>Shared report</h1><p>That link is missing its token. Ask the sender for a new one.</p>`;
      return;
    }

    api().shares.open(token).then(data => {
      const r = data.report || {};
      const content = r.content || {};
      const sections = content.sections || {};
      const labels = content.sectionLabels || {};

      /* The narrative is the generated text. It is rendered as paragraphs
         rather than as markup: it came from a server response, and nothing
         that arrives that way is written into the page as HTML. */
      const narrative = String(content.narrative || "")
        .split(/\n{2,}/).filter(Boolean)
        .map(para => `<p>${esc(para).replace(/\n/g, "<br/>")}</p>`).join("");

      const photos = (data.photos || []).length
        ? `<h2>Photographs</h2>
           <div class="photo-grid report-photos">${data.photos.map(p => `
             <figure class="photo-card">
               <img src="${esc(api().baseUrl() + p.url)}" alt="${esc(p.caption || "Site photograph")}" loading="lazy" />
               <figcaption>${esc(p.caption || "")}${p.lat != null && p.lng != null
                 ? `<span class="muted small"> · ${esc(Number(p.lat).toFixed(4))}, ${esc(Number(p.lng).toFixed(4))}</span>` : ""}</figcaption>
             </figure>`).join("")}</div>`
        : "";

      const tables = Object.entries(sections).map(([id, seg]) => {
        const rows = Object.entries(seg.tables || {});
        if (!rows.length) return "";
        return `<h3>${esc(labels[id] || id)}</h3>` + rows.map(([tid, data2]) => {
          if (!Array.isArray(data2) || !data2.length) return "";
          const cols = Object.keys(data2[0]);
          return `<table class="table"><thead><tr>${cols.map(c => `<th>${esc(c)}</th>`).join("")}</tr></thead>
            <tbody>${data2.map(row => `<tr>${cols.map(c => `<td>${esc(String(row[c] ?? ""))}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
        }).join("");
      }).join("");

      box.innerHTML = `
        <div class="shared-head">
          <div>
            <p class="eyebrow">${esc(r.standard || "Compliance report")}</p>
            <h1>${esc(data.site ? data.site.name : "Site")} — ${esc(content.periodLabel || r.period || "")}</h1>
            <p class="muted">Prepared by <strong>${esc(data.org || "")}</strong>${data.site && data.site.country
              ? ` · ${esc(countryName(data.site.country))}` : ""}${data.site && data.site.industry
              ? ` · ${esc(data.site.industry)}` : ""}</p>
          </div>
          <div class="shared-meta">
            ${statusBadge(r.status === "submitted" ? "Submitted" : r.status === "superseded" ? "Superseded by a later revision" : esc(r.status || ""),
               r.status === "submitted" ? "good" : "warning")}
            <p class="small muted">Revision ${esc(String(r.revision || 1))}${r.submittedAt
              ? ` · submitted ${esc(String(r.submittedAt).slice(0, 10))}` : ""}</p>
            ${data.sharedWith ? `<p class="small muted">Shared with ${esc(data.sharedWith)}</p>` : ""}
            ${data.expiresAt ? `<p class="small muted">This link stops working on ${esc(String(data.expiresAt).slice(0, 10))}</p>` : ""}
          </div>
        </div>
        ${r.status === "superseded" ? `<div class="notice notice-warning">
          <p><strong>A later revision of this period exists.</strong> This copy is kept readable because it may already
             have been relied on, but ask the preparer for the current revision before acting on it.</p></div>` : ""}
        <div class="shared-body">${narrative || `<p class="muted">This report has no narrative text.</p>`}</div>
        ${tables}
        ${photos}
        <hr/>
        <p class="small muted">Prepared in Verda. This page is a read-only copy of one report, opened with a link that its
           preparer can withdraw. It grants no other access to their records.</p>
        <div class="modal-actions" style="justify-content:flex-start">
          <button class="btn btn-ghost" id="shared-print">Print or save as PDF</button>
        </div>`;
      box.querySelector("#shared-print").addEventListener("click", () => window.print());
    }).catch(err => {
      box.innerHTML = `<h1>This link does not open a report</h1>
        <p>${err.status === 404
          ? "It has expired, been withdrawn by whoever sent it, or was mistyped. Links are usually valid for a few weeks."
          : `The server answered: ${esc(err.message)}`}</p>
        <p class="muted small">Ask the organisation that sent it to issue a new one — it takes them a moment and the
           new link will show the current revision.</p>`;
    });
  }

  /* ------------------------- SETTING A NEW PASSWORD ----------------------- */
  function renderPasswordReset(main, token) {
    main.innerHTML = `<div class="shared-wrap"><div class="shared-card narrow">
      <h1>Choose a new password</h1>
      ${!apiOn()
        ? `<p>This copy of Verda is not connected to a server, so there is no password to reset here.</p>`
        : !token
        ? `<p>That reset link is missing its token. Ask for a new one from the login screen.</p>`
        : `<p class="muted">Links last two hours and work once. Setting a new password signs out every other device,
             which is the point if one of them is the reason you are here.</p>
           <form id="reset-form">
             <label>New password<input required type="password" name="password" minlength="10"
               autocomplete="new-password" /></label>
             <label>Type it again<input required type="password" name="confirm" minlength="10"
               autocomplete="new-password" /></label>
             <p class="small muted">At least 10 characters. A short phrase you will remember beats a short password you
                will not.</p>
             <div class="modal-actions" style="justify-content:flex-start">
               <button type="submit" class="btn btn-primary">Set the password</button>
             </div>
           </form>
           <p class="small" id="reset-msg"></p>`}
    </div></div>`;

    const form = main.querySelector("#reset-form");
    if (!form) return;
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const msg = main.querySelector("#reset-msg");
      const fd = new FormData(form);
      const pw = String(fd.get("password") || "");
      if (pw !== String(fd.get("confirm") || "")) {
        msg.textContent = "Those two do not match.";
        return;
      }
      const btn = form.querySelector('button[type="submit"]');
      btn.disabled = true; btn.textContent = "Setting\u2026";
      try {
        const res = await api().auth.reset(token, pw);
        if (res && res.user) {
          // The reset signs you in, so go straight into the app rather than
          // bouncing the user to a login form they have just satisfied.
          await adoptServerSession({ user: res.user });
          msg.textContent = "Done — you are signed in.";
          location.hash = "#/dashboard";
          renderTopbar();
          syncBoth().catch(() => { /* the Credits screen reports it */ });
        }
      } catch (err) {
        btn.disabled = false; btn.textContent = "Set the password";
        msg.textContent = err.status === 400
          ? "That link has expired or has already been used. Ask for a new one from the login screen."
          : `The server answered: ${err.message}`;
      }
    });
  }

  /* The footer used to say, in every deployment, that data "is saved in this
     browser and leaves it only when you ask the AI". With a server configured and a user signed
     in, that is simply untrue, and a compliance product that misdescribes
     where its evidence lives has a problem bigger than a stale string. */
  function updateFooter() {
    const el = document.getElementById("footer-where");
    if (!el) return;
    el.textContent = !apiOn()
      ? "Your data is saved in this browser and leaves it only when you ask the AI."
      : syncable()
      ? `Your records sync to ${api().baseUrl()}, and keep working on this device when it cannot be reached.`
      : "Your data is saved in this browser. Sign in to sync it to the server.";
  }

  function updateCreditsChip() {
    const el = document.getElementById("topbar-credits");
    el.hidden = !state.user;
    el.innerHTML = state.user ? `${icon("coin")}<span>${creditBalance()} credits</span>` : "";
  }

  /* ---------------------------- helpers ---------------------------------- */
  function h(str) { const d = document.createElement("div"); d.innerHTML = str.trim(); return d.firstElementChild; }
  /* Handing the user a file, wherever Verda is running.
     Opened from a file or a web server, an anchor with `download` is the whole
     story. Published as a Claude artifact, the page runs in a frame that never
     grants plain downloads — an anchor there silently does nothing, which is
     the worst outcome: the user clicks, believes they have the report, and
     leaves without it. The frame's runtime mediates saving instead, so try
     that first and fall back to the anchor when there is no runtime. */
  async function saveFile(filename, data, mime) {
    const blob = data instanceof Blob ? data : new Blob([data], { type: mime || "text/plain" });
    if (typeof window.claude === "object" && window.claude && typeof window.claude.use === "function") {
      try {
        const downloads = await window.claude.use("downloads");
        if (downloads) {
          await downloads.save({ filename, data: blob });
          return true;
        }
      } catch (err) {
        // The viewer saying no is an answer, not a failure: never nag, never
        // retry. Anything else is worth naming, because the user is standing
        // there waiting for a file that is not coming.
        const code = err && err.code;
        if (code === "declined") return false;
        if (code === "rate_limited") { alert("A save prompt is already open — finish that one first."); return false; }
        alert("That file could not be saved here (" + (code || "unknown error") + "). Open Verda from app/index.html to download it.");
        return false;
      }
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    return true;
  }
  function downloadText(filename, text) {
    return saveFile(filename, text, "text/plain");
  }
  /* An empty table is the first thing a new user meets on half these screens.
     Give it the module's own illustration and a sentence naming the next
     action, rather than a line of grey text that explains nothing. */
  function emptyState(illusName, message, cols) {
    const inner = `<div class="empty-state">${illustration(illusName)}<p>${message}</p></div>`;
    return cols ? `<tr><td colspan="${cols}">${inner}</td></tr>` : inner;
  }

  function card(title, bodyHtml, extraClass) {
    return `<div class="card ${extraClass || ""}"><h3>${title}</h3>${bodyHtml}</div>`;
  }
  function statCard(iconName, label, value, sub, warn) {
    return `<div class="card stat-card">
      <div class="stat-icon ${warn ? "stat-icon-warn" : ""}">${icon(iconName)}</div>
      <div class="stat-body">
        <div class="stat-label">${label}</div>
        <div class="stat ${warn ? "warn" : ""}">${value}</div>
        <p class="muted small">${sub}</p>
      </div>
    </div>`;
  }
  /* Every value a user typed is escaped before it reaches innerHTML.
     With local-only storage this is self-XSS, but the moment records are
     shared between tenants an unescaped incident description becomes
     stored XSS in someone else's session — so it is escaped at the seam,
     not left for the backend to worry about. */
  function esc(value) {
    if (value === null || value === undefined) return "";
    return String(value)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  function today() { return new Date().toISOString().slice(0, 10); }
  function daysUntil(dateStr) {
    if (!dateStr) return null;
    return Math.round((new Date(dateStr) - new Date(today())) / 86400000);
  }
  function addDays(dateStr, n) {
    const d = new Date(dateStr);
    d.setDate(d.getDate() + Number(n || 0));
    return d.toISOString().slice(0, 10);
  }
  function addMonths(dateStr, months) {
    const d = new Date(dateStr);
    d.setMonth(d.getMonth() + months);
    return d.toISOString().slice(0, 10);
  }
  function statusBadge(label, status) {
    return `<span class="badge badge-${status || "neutral"}">${label}</span>`;
  }
  function riskBandFor(score) {
    return VERDA_SEED.riskBands.find(b => score <= b.max) || VERDA_SEED.riskBands[VERDA_SEED.riskBands.length - 1];
  }
  function trainingStatus(expiry) {
    const d = daysUntil(expiry);
    if (d === null) return { label: "Unknown", status: "neutral" };
    if (d < 0) return { label: "Expired", status: "critical" };
    if (d <= 60) return { label: "Expiring soon", status: "warning" };
    return { label: "Valid", status: "good" };
  }

  /* ---- Charts: inline SVG, no chart library (keeps the app offline-capable).
     Colors come from CSS custom properties so they follow the active theme;
     the status palette is fixed and always paired with a visible label. ---- */
  function barChart(rows, title, valueLabel) {
    const W = 520, H = 210, padL = 16, padR = 12, padT = 26, padB = 40;
    const plotW = W - padL - padR, plotH = H - padT - padB;
    const max = Math.max(1, ...rows.map(r => r.value));
    const n = rows.length || 1;
    const slot = plotW / n, barW = Math.min(52, slot * 0.6);
    const bars = rows.map((r, i) => {
      const hgt = Math.round((r.value / max) * plotH);
      const x = padL + slot * i + (slot - barW) / 2;
      const y = padT + plotH - hgt;
      const rad = Math.min(4, hgt);
      const d = hgt <= 0 ? "" :
        `M${x} ${y + hgt} V${y + rad} q0 -${rad} ${rad} -${rad} h${barW - 2 * rad} q${rad} 0 ${rad} ${rad} V${y + hgt} Z`;
      return `<g><title>${r.label}: ${r.value}</title>` +
        (hgt > 0 ? `<path d="${d}" style="fill:${r.color}"/>` : "") +
        `<text x="${x + barW / 2}" y="${y - 7}" class="chart-value">${r.value}</text>` +
        `<text x="${x + barW / 2}" y="${padT + plotH + 17}" class="chart-label">${r.label}</text></g>`;
    }).join("");
    const table = `<details class="chart-table"><summary>View data table</summary>
      <table class="table"><thead><tr><th>${title}</th><th>${valueLabel || "Count"}</th></tr></thead><tbody>
      ${rows.map(r => `<tr><td>${r.label}</td><td>${r.value}</td></tr>`).join("")}
      </tbody></table></details>`;
    return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="${title}">
      <line x1="${padL}" y1="${padT + plotH}" x2="${W - padR}" y2="${padT + plotH}" class="chart-axis"/>
      ${bars}</svg>${table}`;
  }

  function fileToDataUrl(file) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(r.result);
      r.onerror = reject;
      r.readAsDataURL(file);
    });
  }

  /* ============================ TERRAIN ART ============================
     Contour lines, drawn rather than photographed: they follow the theme, cost
     about two kilobytes, and work with no signal. Fixed seed, so the page does
     not redraw itself differently on every visit. */
  function terrain() {
    const ring = (cx, cy, r, k) => {
      const pts = [];
      for (let i = 0; i < 28; i++) {
        const a = i / 28 * Math.PI * 2;
        const w = r * (1 + .16 * Math.sin(3 * a + k) + .09 * Math.sin(5 * a - k * 1.7));
        pts.push([cx + Math.cos(a) * w * 1.5, cy + Math.sin(a) * w * .82]);
      }
      const mid = (p, q) => `${((p[0] + q[0]) / 2).toFixed(0)} ${((p[1] + q[1]) / 2).toFixed(0)}`;
      return `M${mid(pts[27], pts[0])}` + pts.map((p, i) =>
        `Q${p[0].toFixed(0)} ${p[1].toFixed(0)} ${mid(p, pts[(i + 1) % 28])}`).join("") + "Z";
    };
    const hill = (cx, cy, n, step, k) => Array.from({ length: n }, (_, i) =>
      `<path d="${ring(cx + i * 3, cy - i * 2, 14 + i * step, k + i * .13)}" opacity="${(.75 - i / n * .6).toFixed(2)}"${i % 4 === 3 ? ' stroke-width="2"' : ""}/>`).join("");
    return `<svg class="terrain" viewBox="0 0 900 460" preserveAspectRatio="xMaxYMid slice" aria-hidden="true">
      <g fill="none" stroke="currentColor" stroke-width="1">${hill(660, 170, 15, 21, .4)}${hill(330, 420, 8, 19, 2.1)}</g></svg>`;
  }

  /* ============================ SITE PULSE =============================
     Every dated obligation in every register, in one list. The figure on the
     ring is a count anyone can check — on time out of tracked — not a score. */
  const obligations = () => VerdaDuties.list({ ...state, concerns: concernRows() }, { today: today(), now: nowLocal() },
    { regimes: VERDA_SEED.inspectionRegimes, trend: VerdaEHSQ.trend });
  const dueText = VerdaDuties.dueText;

  function morningBrief(list) {
    const late = list.filter(o => o.days < 0), soon = list.filter(o => o.days >= 0 && o.days <= 7);
    const row = (o) => `• ${o.what}${o.site ? ` (${o.site})` : ""}: ${dueText(o.days)}`;
    const block = (title, rows) => rows.length
      ? [`*${title} (${rows.length})*`, ...rows.slice(0, 8).map(row), ...(rows.length > 8 ? [`…and ${rows.length - 8} more`] : []), ""] : [];
    return [`*Morning brief, ${today()}*`, "", ...block("Overdue", late), ...block("Due this week", soon),
      ...(late.length || soon.length ? [] : ["Nothing overdue and nothing due this week.", ""]), "From Verda"].join("\n");
  }

  function pulsePanel() {
    const list = obligations();
    const late = list.filter(o => o.days < 0).length, soon = list.filter(o => o.days >= 0 && o.days <= 30).length;
    const ok = list.length - late, pct = list.length ? Math.round(ok / list.length * 100) : 0;
    const C = 2 * Math.PI * 52;
    return `
      <div class="pulse">${terrain()}
        <div class="pulse-ring" role="img" aria-label="${list.length ? `${ok} of ${list.length} obligations on time` : "Nothing tracked yet"}">
          <svg viewBox="0 0 120 120" aria-hidden="true"><circle cx="60" cy="60" r="52"/>
            ${list.length ? `<circle class="on ${late ? "late" : ""}" cx="60" cy="60" r="52" stroke-dasharray="${(C * ok / list.length).toFixed(1)} ${C.toFixed(1)}"/>` : ""}</svg>
          <div aria-hidden="true"><strong>${list.length ? pct + "%" : "—"}</strong><span>on time</span></div>
        </div>
        <div class="pulse-text">
          <p class="pulse-hello">Welcome back, ${esc(state.user.name || "")}</p>
          <h1>${!list.length ? "Nothing is being tracked yet." : late ? `${late} thing${late === 1 ? " needs" : "s need"} you today.` : "Everything is on time."}</h1>
          <p>${list.length ? `${ok} of ${list.length} dated obligations are on time. ${soon} fall due in the next 30 days.`
            : "Add a site, a permit date, a machine or an action, and its deadline appears here."}</p>
          <div class="hero-cta">
            <button class="btn btn-invert" id="pulse-brief">Send the morning brief</button>
            <a class="btn btn-on-dark" href="#/drill">Run an inspector drill</a>
          </div>
        </div>
      </div>
      ${list.length ? `<div class="card"><h3>What needs attention first</h3><ul class="attention">${list.slice(0, 6).map(o => `
        <li><a href="#/${o.link}"><span class="tag">${esc(o.kind)}</span>
          <span class="attention-what">${esc(o.what)}${o.site ? `<small>${esc(o.site)}</small>` : ""}</span>
          ${statusBadge(esc(dueText(o.days)), o.days < 0 ? "critical" : o.days <= 30 ? "warning" : "good")}</a></li>`).join("")}</ul>
        <div class="modal-actions"><a class="btn btn-primary" href="#/assistant?tab=plan">Plan this work</a><a class="btn" href="#/actions">Email me reminders</a></div></div>` : ""}`;
  }

  function openBrief() {
    const text = morningBrief(obligations());
    const overlay = h(`<div class="modal-overlay"><div class="modal"><h2>Morning brief</h2>
      <p class="muted small">Edit it first if you like. WhatsApp opens with the message ready, and you choose who gets it.</p>
      <textarea rows="12" aria-label="Morning brief">${esc(text)}</textarea>
      <div class="modal-actions"><a class="btn btn-primary" target="_blank" rel="noopener">Open in WhatsApp</a>
        <button class="btn" data-copy>Copy</button><button class="btn btn-ghost" data-close>Close</button></div></div></div>`);
    const area = overlay.querySelector("textarea"), wa = overlay.querySelector("a");
    const link = () => { wa.href = "https://wa.me/?text=" + encodeURIComponent(area.value); };
    link(); area.addEventListener("input", link);
    overlay.querySelector("[data-copy]").addEventListener("click", (e) => copyInto(e.target, area.value, area));
    overlay.querySelector("[data-close]").addEventListener("click", () => overlay.remove());
    document.body.appendChild(overlay);
  }
  async function copyInto(btn, text, field) {
    try { await navigator.clipboard.writeText(text); btn.textContent = "Copied"; }
    catch { if (field) { field.focus(); field.select(); } btn.textContent = field ? "Selected: copy it now" : "Could not copy"; }
  }

  /* ========================== INSPECTOR DRILL ==========================
     An unannounced visit goes wrong at "show me", not at "do you have". Ten
     requests drawn from this country's permit register and this sector's
     checklist; whatever cannot be produced becomes a corrective action. */
  const DRILL_ANSWERS = [
    { id: "ready", label: "Here it is", status: "good" },
    { id: "lost", label: "We have it, but can't produce it now", status: "warning" },
    { id: "none", label: "We don't have it", status: "critical" },
    { id: "na", label: "Doesn't apply here", status: "neutral" }
  ];
  const sample = (list, n) => {
    const a = list.slice();
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
    return a.slice(0, n);
  };
  function drillQuestions(countryId, industryId) {
    const S = VERDA_SEED, c = S.countries.find(x => x.id === countryId) || S.countries[0];
    const ind = S.industries.find(x => x.id === industryId) || S.industries[0];
    const scene = sample(S.emergencyScenarios, 1)[0];
    return [
      ...sample(c.permits, 4).map(p => ({ who: p.authority, ask: `Show me: ${p.permit}`, hint: `When it is needed: ${p.when}`, item: p.permit })),
      ...sample(ind.checklist, 5).map(x => ({ who: "Site walk", ask: `Show me the evidence for this: ${x}`, hint: `From the ${ind.name} checklist`, item: x })),
      { who: "Emergency", ask: `"${typeof scene === "string" ? scene : scene.name}." Who does what in the first five minutes, and where is the record of your last drill?`,
        hint: "Ask someone on shift, not the manager", item: "Emergency response roles and drill record" }
    ];
  }
  const drillGaps = (d) => d.questions.filter(q => q.answer === "lost" || q.answer === "none");

  function renderDrill(main) {
    const S = VERDA_SEED, d = state.drill;
    const again = () => { main.innerHTML = ""; renderDrill(main); addPageHeaderIllustration(main, "drill"); };
    if (d && d.at < d.questions.length) {
      const q = d.questions[d.at];
      main.appendChild(h(`<section><div class="drill">${terrain()}
        <div class="drill-top"><span>${esc(d.site)}</span><span>${d.at + 1} / ${d.questions.length}</span></div>
        <div class="drill-bar"><i style="width:${d.at / d.questions.length * 100}%"></i></div>
        <p class="drill-who">${esc(q.who)}</p><h1>${esc(q.ask)}</h1><p class="drill-hint">${esc(q.hint)}</p>
        <div class="drill-answers">${DRILL_ANSWERS.map(a => `<button class="btn btn-on-dark" data-a="${a.id}">${a.label}</button>`).join("")}</div>
        <p class="drill-foot">${d.at ? `<button data-back>Back</button>` : ""}<button data-stop>Stop the drill</button></p></div></section>`));
      main.querySelectorAll("[data-a]").forEach(b => b.addEventListener("click", () => {
        q.answer = b.dataset.a; d.at++;
        if (d.at === d.questions.length) {
          d.done = new Date().toISOString();
          state.drills.push({ id: d.id, site: d.site, date: today(), ready: d.questions.filter(x => x.answer === "ready").length,
            asked: d.questions.filter(x => x.answer !== "na").length });
        }
        save(); again();
      }));
      const back = main.querySelector("[data-back]");
      if (back) back.addEventListener("click", () => { d.at--; save(); again(); });
      main.querySelector("[data-stop]").addEventListener("click", () => { state.drill = null; save(); again(); });
      return;
    }
    if (d) {
      const gaps = drillGaps(d), asked = d.questions.filter(q => q.answer !== "na").length;
      const ready = d.questions.filter(q => q.answer === "ready").length;
      const mins = Math.max(1, Math.round((new Date(d.done) - new Date(d.started)) / 60000));
      main.appendChild(h(`<section><h1>Drill result</h1>
        <p class="muted">${esc(d.site)}, ${esc(d.done.slice(0, 10))}. Finished in about ${mins} minute${mins === 1 ? "" : "s"}.</p>
        <div class="card"><div class="stat">${ready} of ${asked}</div><p>requests could be answered on the spot.
          ${gaps.length ? `${gaps.length} could not.` : asked ? "Nothing was missing." : ""}</p>
          <div class="hero-cta">${gaps.length ? `<button class="btn btn-primary" data-raise ${d.raised ? "disabled" : ""}>${d.raised ? "Actions raised" : `Raise ${gaps.length} corrective action${gaps.length === 1 ? "" : "s"}`}</button>` : ""}
            <button class="btn" data-new>Run another</button></div></div>
        <div class="card"><h3>What was asked</h3><ul class="attention">${d.questions.map(q => {
          const a = DRILL_ANSWERS.find(x => x.id === q.answer);
          return `<li><div><span class="tag">${esc(q.who)}</span><span class="attention-what">${esc(q.item)}</span>${statusBadge(a.label, a.status)}</div></li>`; }).join("")}</ul></div>
        <p class="muted small">Practice only. The requests come from Verda's register, compiled ${esc(S.contentReview.compiled)}. An inspector may ask for other things, so check the current law.</p></section>`));
      const raise = main.querySelector("[data-raise]");
      if (raise) raise.addEventListener("click", () => {
        gaps.forEach(q => state.actions.push({ id: uid("act"), title: q.answer === "none" ? `Obtain: ${q.item}` : `File where it can be produced: ${q.item}`,
          source: "Inspection", client: d.site, owner: "", due: addDays(today(), q.answer === "none" ? 30 : 7),
          priority: q.answer === "none" ? "High" : "Medium", status: "Open", created: today() }));
        d.raised = true; save(); syncPending(); again();
      });
      main.querySelector("[data-new]").addEventListener("click", () => { state.drill = null; save(); again(); });
      return;
    }
    const cur = currentClient();
    const indOf = (c) => (c && S.industries.find(i => i.id === c.industry || i.name === c.industry) || S.industries.find(i => i.id === "quarrying") || S.industries[0]).id;
    main.appendChild(h(`<section><h1>Inspector Drill</h1>
      <p class="muted">An inspector is at the gate. Ten requests, one at a time: can you put the evidence in their hand right now?</p>
      <div class="card"><div class="form-row">
        <label>Site<select id="dr-site">${state.clients.length ? clientOptions() : `<option value="Practice site">Practice site</option>`}</select></label>
        <label>Country<select id="dr-country">${S.countries.map(c => `<option value="${c.id}" ${c.id === ((cur && cur.country) || state.country) ? "selected" : ""}>${esc(c.name)}</option>`).join("")}</select></label>
        <label>Sector<select id="dr-ind">${S.industries.map(i => `<option value="${i.id}" ${i.id === indOf(cur) ? "selected" : ""}>${esc(i.name)}</option>`).join("")}</select></label></div>
        <button class="btn btn-primary" id="dr-go">Start the drill</button></div>
      ${state.drills.length ? `<div class="card"><h3>Past drills</h3><div class="table-scroll"><table class="table"><thead><tr><th>Date</th><th>Site</th><th>Answered on the spot</th></tr></thead>
        <tbody>${state.drills.slice(-10).reverse().map(x => `<tr><td>${esc(x.date)}</td><td>${esc(x.site)}</td><td class="mono">${x.ready} of ${x.asked}</td></tr>`).join("")}</tbody></table></div></div>` : ""}</section>`));
    main.querySelector("#dr-site").addEventListener("change", (e) => {
      const c = state.clients.find(x => x.name === e.target.value); if (!c) return;
      if (S.countries.some(x => x.id === c.country)) main.querySelector("#dr-country").value = c.country;
      main.querySelector("#dr-ind").value = indOf(c);
    });
    main.querySelector("#dr-go").addEventListener("click", () => {
      state.drill = { id: uid("drill"), site: main.querySelector("#dr-site").value, at: 0, started: new Date().toISOString(),
        questions: drillQuestions(main.querySelector("#dr-country").value, main.querySelector("#dr-ind").value) };
      save(); again();
    });
  }

  /* ========================== COMMUNITY VOICE ==========================
     Two pages. The public one is opened from a poster by someone with no
     account; the other is the company's register. With no server the same two
     pages run against this browser only, and say so. */
  const VOICE = {
    en: { name: "English", title: "Tell us what is wrong", about: "What is it about?", what: "What happened, and where?", contact: "Phone or email (optional)",
      anon: "You do not have to say who you are. If you leave a contact, the company will see it.", send: "Send", sent: "Your report has been sent.",
      keep: "Write this code down. It is the only way to see the answer.", check: "Already reported? Check the answer", code: "Your code", look: "Check",
      goes: "This goes to", danger: "If anyone is in danger, call the police or emergency services first.", other: "You can also go to the authority directly:",
      new: "Sent. Not read yet.", acknowledged: "The company has read it and is working on it.", resolved: "The company says this is resolved.", answer: "Their answer", privacy: "Privacy Policy", poster: "Dust? Noise? Blasting? Tell us.", scan: "Scan with your phone. No name needed.",
      cats: { dust: "Dust or smoke", noise: "Noise", water: "Water", blasting: "Blasting or vibration", waste: "Waste", safety: "Danger or injury", land: "Land or crops", work: "Working conditions", other: "Something else" } },
    sw: { name: "Kiswahili", title: "Tuambie kuna tatizo gani", about: "Ni kuhusu nini?", what: "Nini kilitokea, na wapi?", contact: "Simu au barua pepe (si lazima)",
      anon: "Si lazima useme wewe ni nani. Ukiacha mawasiliano, kampuni itayaona.", send: "Tuma", sent: "Ripoti yako imetumwa.",
      keep: "Andika msimbo huu. Ndiyo njia pekee ya kuona jibu.", check: "Umeshatoa ripoti? Angalia jibu", code: "Msimbo wako", look: "Angalia",
      goes: "Hii inaenda kwa", danger: "Ikiwa mtu yuko hatarini, piga simu polisi au huduma za dharura kwanza.", other: "Unaweza pia kwenda kwa mamlaka moja kwa moja:",
      new: "Imetumwa. Bado haijasomwa.", acknowledged: "Kampuni imeisoma na inaishughulikia.", resolved: "Kampuni inasema tatizo limetatuliwa.", answer: "Jibu lao", privacy: "Sera ya Faragha (Kiingereza)", poster: "Vumbi? Kelele? Milipuko? Tuambie.", scan: "Skani kwa simu yako. Jina si lazima.",
      cats: { dust: "Vumbi au moshi", noise: "Kelele", water: "Maji", blasting: "Milipuko au mtetemo", waste: "Taka", safety: "Hatari au jeraha", land: "Ardhi au mazao", work: "Mazingira ya kazi", other: "Jambo lingine" } },
    fr: { name: "Français", title: "Dites-nous ce qui ne va pas", about: "De quoi s'agit-il ?", what: "Que s'est-il passé, et où ?", contact: "Téléphone ou e-mail (facultatif)",
      anon: "Vous n'êtes pas obligé de dire qui vous êtes. Si vous laissez un contact, l'entreprise le verra.", send: "Envoyer", sent: "Votre signalement a été envoyé.",
      keep: "Notez ce code. C'est le seul moyen de voir la réponse.", check: "Déjà signalé ? Voir la réponse", code: "Votre code", look: "Voir",
      goes: "Ce message est envoyé à", danger: "Si quelqu'un est en danger, appelez d'abord la police ou les secours.", other: "Vous pouvez aussi vous adresser directement à l'autorité :",
      new: "Envoyé. Pas encore lu.", acknowledged: "L'entreprise l'a lu et s'en occupe.", resolved: "L'entreprise indique que c'est résolu.", answer: "Sa réponse", privacy: "Politique de confidentialité (en anglais)", poster: "Poussière ? Bruit ? Tirs de mine ? Dites-le-nous.", scan: "Scannez avec votre téléphone. Sans donner votre nom.",
      cats: { dust: "Poussière ou fumée", noise: "Bruit", water: "Eau", blasting: "Tirs de mine ou vibrations", waste: "Déchets", safety: "Danger ou blessure", land: "Terres ou cultures", work: "Conditions de travail", other: "Autre chose" } }
  };
  const newCode = (n) => [...crypto.getRandomValues(new Uint8Array(n))].map(b => "23456789ABCDEFGHJKLMNPQRSTUVWXYZ"[b % 32]).join("");

  /* The practice copy answers the same calls as the server. */
  const localVoice = {
    site: async (code) => { const s = state.voice.sites.find(x => x.code === code);
      if (!s) throw new Error("this poster is no longer in use"); return { site: s.name, org: "your company", country: s.country }; },
    submit: async (code, d) => {
      const s = state.voice.sites.find(x => x.code === code), tracking = newCode(12).match(/.{4}/g).join("-");
      if (!s) throw new Error("this poster is no longer in use");
      state.voice.concerns.unshift({ id: uid("con"), site: s.name, category: d.category, body: d.body, contact: d.contact || null, status: "new", reply: null, tracking, createdAt: new Date().toISOString() });
      save(); return { tracking }; },
    track: async (code) => { const c = state.voice.concerns.find(x => x.tracking.replace(/-/g, "") === code.toUpperCase().replace(/[^0-9A-Z]/g, ""));
      if (!c) throw new Error("no report has that code"); return c; },
    list: async () => ({ sites: state.voice.sites.map(s => ({ ...s, url: "" })), concerns: state.voice.concerns }),
    enable: async (client) => { if (!state.voice.sites.some(s => s.name === client.name)) state.voice.sites.push({ id: client.id, name: client.name, country: client.country, code: newCode(8) }); save(); },
    disable: async (id) => { state.voice.sites = state.voice.sites.filter(s => s.id !== id); save(); },
    answer: async (id, status, reply) => { const c = state.voice.concerns.find(x => x.id === id); c.status = status; if (reply) c.reply = reply; save(); }
  };
  const serverVoice = {
    site: (code) => api().voice.site(code), submit: (code, d) => api().voice.submit(code, d), track: (code) => api().voice.track(code),
    list: async () => { const r = await api().voice.list(state.org.id); state.voice.cache = { org: state.org.id, rows: r.concerns }; save(); return r; },
    enable: async (client) => {
      if (!client.serverId) { await syncBoth(); }
      if (!client.serverId) throw new Error("this site has not reached the server yet. Sync it first, then try again");
      return api().voice.enable(state.org.id, client.serverId); },
    disable: (id) => api().voice.disable(state.org.id, id),
    answer: (id, status, reply) => api().voice.answer(state.org.id, id, { status, reply })
  };
  // Signed in to a server, only that organisation's concerns count.
  function concernRows() {
    if (!syncable()) return apiOn() ? [] : state.voice.concerns;
    const c = state.voice.cache;
    return c && c.org === state.org.id ? c.rows : [];
  }

  function renderVoicePublic(main, code) {
    const V = apiOn() ? serverVoice : localVoice;
    let lang = VOICE[state.lang] ? state.lang : "en", site = null, problem = "";
    const draw = () => {
      const t = VOICE[lang];
      const country = site && VERDA_SEED.countries.find(c => c.id === site.country);
      main.innerHTML = `<div class="voice-page"><header>${terrain()}
          <div class="voice-langs" role="group" aria-label="Language">${Object.entries(VOICE).map(([id, v]) =>
            `<button data-lang="${id}" aria-pressed="${id === lang}">${v.name}</button>`).join("")}</div>
          <p>${site ? esc(site.site) : "Verda"}</p><h1>${t.title}</h1></header>
        <div class="voice-body">
        ${apiOn() ? "" : `<div class="notice-card card"><p class="small"><strong>Practice copy.</strong> This stays in this browser and goes to nobody.
          <a href="#/concerns">Back to Community Voice</a></p></div>`}
        ${site ? `<form id="v-form"><p class="voice-to">${t.goes} <strong>${esc(site.org)}</strong>.</p>
          <fieldset><legend>${t.about}</legend><div class="voice-cats">${Object.entries(t.cats).map(([id, label]) =>
            `<label><input type="radio" name="category" value="${id}" required /><span>${label}</span></label>`).join("")}</div></fieldset>
          <label>${t.what}<textarea name="body" rows="5" minlength="5" maxlength="4000" required></textarea></label>
          <label>${t.contact}<input name="contact" maxlength="200" autocomplete="off" /></label><p class="small muted">${t.anon} <a href="#/privacy" target="_blank" rel="noopener">${t.privacy}</a></p>
          <button class="btn btn-primary voice-send">${t.send}</button><p class="voice-msg" role="alert"></p></form>`
          : `<p>${esc(problem)}</p>`}
        <details class="card" ${site ? "" : "open"}><summary>${t.check}</summary><form id="v-track"><label>${t.code}<input name="code" autocomplete="off" required /></label>
          <button class="btn">${t.look}</button><div role="status" id="v-status"></div></form></details>
        <p class="small muted">${t.danger}</p>
        ${country ? `<p class="small muted">${t.other} ${country.regulators.slice(0, 3).map(r => `<a href="${esc(r.url)}" target="_blank" rel="noopener noreferrer">${esc(r.abbr || r.name)}</a>`).join(", ")}</p>` : ""}
        </div></div>`;
      main.querySelectorAll("[data-lang]").forEach(b => b.addEventListener("click", () => {
        const old = main.querySelector("#v-form"), keep = old && Object.fromEntries(new FormData(old));
        lang = b.dataset.lang; draw();
        const f = main.querySelector("#v-form");
        if (f && keep) { f.body.value = keep.body; f.contact.value = keep.contact; if (keep.category) f.category.value = keep.category; }
      }));
      const form = main.querySelector("#v-form");
      if (form) form.addEventListener("submit", async (e) => {
        e.preventDefault();
        const btn = form.querySelector(".voice-send"); btn.disabled = true;
        try {
          const res = await V.submit(code, { ...Object.fromEntries(new FormData(form)), language: lang });
          form.innerHTML = `<div class="voice-done" role="status"><h2>${t.sent}</h2><p>${t.keep}</p><p class="voice-code">${esc(res.tracking)}</p></div>`;
        } catch (err) { form.querySelector(".voice-msg").textContent = err.message; btn.disabled = false; }
      });
      main.querySelector("#v-track").addEventListener("submit", async (e) => {
        e.preventDefault();
        const out = main.querySelector("#v-status");
        try {
          const c = await V.track(e.target.code.value);
          out.innerHTML = `<p><strong>${t[c.status]}</strong></p>${c.reply ? `<p>${t.answer}: ${esc(c.reply)}</p>` : ""}`;
        } catch (err) { out.innerHTML = `<p>${esc(err.message)}</p>`; }
      });
    };
    V.site(code).then(s => { site = s; }, err => { problem = err.message; }).then(draw);
  }

  function qrSvg(text) {
    const q = qrcode(0, "M"); q.addData(text); q.make();
    return q.createSvgTag({ cellSize: 6, margin: 24, scalable: true });
  }
  function posterHtml(site) {
    const real = !!site.url;
    return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Community Voice poster</title><style>
      @page{size:A4;margin:0}*{box-sizing:border-box}body{margin:0;font-family:"IBM Plex Sans","Segoe UI",Arial,sans-serif;color:#0b1611;-webkit-print-color-adjust:exact;print-color-adjust:exact}
      .p{width:210mm;min-height:296mm;margin:auto;padding:16mm;display:flex;flex-direction:column;background:#0d3323;color:#fff;position:relative}
      h1{font-size:33pt;line-height:1.08;margin:0 0 5mm}h1.s{font-size:20pt;font-weight:500;margin:0 0 3mm;opacity:.9}.q{background:#fff;border-radius:7mm;padding:3mm;width:104mm;margin:7mm auto}.q svg{width:100%;height:auto;display:block}
      .c{display:grid;gap:2mm;font-size:13pt;text-align:center}.u{font:10pt monospace;word-break:break-all;text-align:center;margin:4mm 0}.f{margin-top:auto;font-size:11pt;border-top:1px solid #ffffff55;padding-top:5mm}
      .x{position:absolute;inset:40% 0 auto;text-align:center;font-size:62pt;font-weight:700;color:#d03b3b;transform:rotate(-18deg)}</style>
      <div class="p"><h1>${VOICE.en.poster}</h1><h1 class="s" lang="sw">${VOICE.sw.poster}</h1><h1 class="s" lang="fr">${VOICE.fr.poster}</h1>
      <div class="q">${qrSvg(real ? site.url : "Verda sample poster. Not connected.")}</div>
      <div class="c"><div>${VOICE.en.scan}</div><div lang="sw">${VOICE.sw.scan}</div><div lang="fr">${VOICE.fr.scan}</div></div>
      ${real ? `<p class="u">${esc(site.url)}</p>` : `<div class="x">SAMPLE</div>`}<div class="f"><strong>${esc(site.name)}</strong></div></div></html>`;
  }

  function renderConcerns(main) {
    const live = syncable(), V = live ? serverVoice : localVoice;
    const mayAnswer = !live || state.org.role !== "viewer", mayAdmin = !live || ["owner", "admin"].includes(state.org.role);
    main.appendChild(h(`<section><h1>Community Voice</h1>
      <p class="muted">A poster at the gate lets neighbours and workers report a concern by phone, with no account and no name, and see your answer.</p>
      <div id="cv"></div></section>`));
    const box = main.querySelector("#cv");
    if (apiOn() && !live) { box.innerHTML = `<div class="card"><p>Log in to see the concerns raised about your sites.</p></div>`; return; }
    async function draw() {
      let data;
      try { data = await V.list(); }
      catch (err) { box.innerHTML = `<div class="card"><p>Concerns could not be loaded: ${esc(err.message)}.</p></div>`; return; }
      if (!box.isConnected) return;
      const off = state.clients.filter(c => !data.sites.some(s => live ? s.id === c.serverId : s.name === c.name));
      const open = data.concerns.filter(c => c.status !== "resolved").length;
      const EN = VOICE.en.cats;
      box.innerHTML = `
        ${live ? "" : `<div class="card notice-card"><p class="small"><strong>Practice mode.</strong> With no server, reports stay in this browser and posters are marked SAMPLE.
          Try the whole thing here; real posters need Verda running online.</p></div>`}
        <div class="card"><h3>Posters</h3>
          ${data.sites.length ? `<ul class="attention">${data.sites.map((s, i) => `<li><div><span class="attention-what">${esc(s.name)}</span>
            <button class="btn btn-sm" data-poster="${i}">Download poster</button><a class="btn btn-sm" href="#/voice?s=${esc(s.code)}">See what neighbours see</a>
            ${mayAdmin ? `<button class="btn btn-ghost btn-sm" data-off="${esc(s.id)}">Switch off</button>` : ""}</div></li>`).join("")}</ul>` : ""}
          ${!state.clients.length ? `<p>Add a site under <a href="#/clients">Clients &amp; Compliance Care Plans</a> first. Each poster belongs to one site.</p>`
            : mayAdmin && off.length ? `<div class="form-row"><select id="cv-site" aria-label="Site">${off.map(c => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join("")}</select>
              <button class="btn btn-primary" id="cv-on">Make a poster</button></div><p class="small" id="cv-msg" role="alert"></p>` : ""}</div>
        <div class="card"><h3>Concerns${data.concerns.length ? ` (${open} open)` : ""}</h3>
          <p class="muted small">Aim to acknowledge within 7 days and answer within 30. These are Verda's targets, not legal limits. A concern cannot be deleted.</p>
          ${data.concerns.map(c => `<article class="concern"><header><span class="tag">${esc(EN[c.category] || c.category)}</span><strong>${esc(c.site)}</strong>
              <span class="muted small">${esc(String(c.createdAt).slice(0, 10))}</span>${statusBadge(c.status === "new" ? "New" : c.status === "acknowledged" ? "Acknowledged" : "Resolved", c.status === "new" ? "critical" : c.status === "acknowledged" ? "warning" : "good")}</header>
            <p class="concern-body">${esc(c.body)}</p>${c.contact ? `<p class="small muted">Contact: ${esc(c.contact)}</p>` : ""}
            ${c.reply ? `<p class="small"><strong>Your answer:</strong> ${esc(c.reply)}</p>` : ""}
            ${mayAnswer && c.status !== "resolved" ? `<label>Answer (the person who reported it will read this)<textarea rows="2" maxlength="2000"></textarea></label>
              <div class="hero-cta">${c.status === "new" ? `<button class="btn btn-sm" data-set="acknowledged" data-id="${esc(c.id)}">Acknowledge</button>` : ""}
                <button class="btn btn-primary btn-sm" data-set="resolved" data-id="${esc(c.id)}">Resolve with this answer</button></div><p class="small" role="alert"></p>` : ""}</article>`).join("")
            || `<p class="muted">Nobody has raised anything yet.</p>`}</div>`;
      box.querySelectorAll("[data-poster]").forEach(b => b.addEventListener("click", () => {
        const s = data.sites[Number(b.dataset.poster)];
        saveFile(`Community-Voice-${s.name.replace(/[^\w-]+/g, "-")}.html`, posterHtml(s), "text/html");
      }));
      box.querySelectorAll("[data-off]").forEach(b => b.addEventListener("click", async () => {
        if (!confirm("Switch this poster off? Printed copies stop working for good. A new poster will have a new code.")) return;
        try { await V.disable(b.dataset.off); draw(); } catch (err) { alert(err.message); }
      }));
      const on = box.querySelector("#cv-on");
      if (on) on.addEventListener("click", async () => {
        on.disabled = true;
        try { await V.enable(state.clients.find(c => c.id === box.querySelector("#cv-site").value)); draw(); }
        catch (err) { box.querySelector("#cv-msg").textContent = err.message; on.disabled = false; }
      });
      box.querySelectorAll("[data-set]").forEach(b => b.addEventListener("click", async () => {
        const art = b.closest(".concern"), reply = art.querySelector("textarea").value.trim(), msg = art.querySelector("[role=alert]");
        if (b.dataset.set === "resolved" && reply.length < 5) { msg.textContent = "Write what was done first. The person who reported it will read this."; return; }
        try { await V.answer(b.dataset.id, b.dataset.set, reply); draw(); } catch (err) { msg.textContent = err.message; }
      }));
    }
    draw();
  }

  /* ============================ DASHBOARD ============================ */
  /* The dashboard is two different screens wearing one name.
     Signed out, a visitor is deciding whether this product is for them, and a
     working dashboard full of zeros answers "no". Signed in, they have work to
     do and marketing is in the way. So: a landing page for the first, the
     working dashboard for the second. */
  function renderDashboard(main) {
    if (!state.user) { renderLanding(main); return; }
    renderWorkDashboard(main);
  }

  /* Figures a visitor can check, rather than adjectives they cannot. */
  function proofFigures() {
    const S = VERDA_SEED;
    const checklistItems = S.industries.reduce((n, i) => n + i.checklist.length, 0);
    return [
      { value: S.countries.length, label: "Jurisdictions covered" },
      { value: S.industries.length, label: "Sectors with checklists" },
      { value: checklistItems.toLocaleString(), label: "Compliance checkpoints" },
      { value: S.inspectionRegimes.length, label: "Inspection regimes" }
    ];
  }

  function renderLanding(main) {
    const S = VERDA_SEED;
    const countryList = S.countries.map(c => c.name).join(" · ");
    main.appendChild(h(`
      <section>
        <div class="hero-lg">
          <span class="hero-eyebrow">${icon("globe")}${esc(countryList)}</span>
          <h1>Know what the law asks of your site. Before it asks.</h1>
          <p class="hero-lead">Verda is environmental, health and safety compliance monitoring for industrial
            sites — mines, quarries, factories and construction — across East and Central Africa. Screening,
            permits, inspections, audits and monthly reports in the formats lenders ask for, in one place.</p>
          <div class="hero-cta">
            <a class="btn btn-invert" href="#/screening">${icon("screening")}Screen a project — free</a>
            <a class="btn btn-on-dark" href="#/dashboard" id="hero-signup">${T().signup}</a>
          </div>
          <p class="hero-note">No account needed for screening, the monitor directory, the calculators${apiOn() ? "" : " or the Verda Assistant"}.</p>
        </div>

        <div data-invite></div>

        <div class="proof-strip">
          ${proofFigures().map(f => `
            <div class="proof-item">
              <div class="proof-value">${esc(String(f.value))}</div>
              <div class="proof-label">${esc(f.label)}</div>
            </div>`).join("")}
        </div>

        <div class="mk-head">
          <div class="mk-eyebrow">Made for this work</div>
          <h2>Ready before the inspector, honest with the neighbours</h2>
        </div>
        <div class="signature">
          <a href="#/drill" class="sig" data-photo="inspector"><span>${icon("drill")}</span><h3>Inspector Drill</h3>
            <p>Ten requests from your country's register, one at a time. Whatever you can't produce becomes a corrective action.</p></a>
          <a href="#/concerns" class="sig" data-photo="community"><span>${icon("concerns")}</span><h3>Community Voice</h3>
            <p>A poster at the gate. Neighbours scan it, report without a name, and read your answer in English, Kiswahili or French.</p></a>
          <a href="#/dashboard" class="sig" data-photo="factory" id="sig-pulse"><span>${icon("dashboard")}</span><h3>Site Pulse</h3>
            <p>Every permit, inspection, certificate and action by deadline, with a morning brief for the team's WhatsApp.</p></a>
        </div>

        <div class="mk-head">
          <div class="mk-eyebrow">Start here — no account</div>
          <h2>Three tools that cost nothing</h2>
          <p>Most people arrive with one question. Answer it first, and decide about the rest afterwards.</p>
        </div>
        <div class="free-grid">
          <a class="free-card" href="#/screening"><span class="card-photo" data-photo="sector-construction"></span>
            <div class="free-card-icon">${icon("screening")}</div>
            <span class="badge badge-good">Free</span>
            <h3>Do I need an ESIA?</h3>
            <p>Answer a few questions about what you are planning and where. Verda tells you which
              environmental submission it needs, which answer decided that, and the schedule to confirm it against.</p>
            <div class="free-card-go">Screen a project →</div>
          </a>
          <a class="free-card" href="#/monitors"><span class="card-photo" data-photo="inspector"></span>
            <div class="free-card-icon">${icon("monitors")}</div>
            <span class="badge badge-good">Free</span>
            <h3>Who can do the work?</h3>
            <p>A new directory where practitioners and firms list the countries, services and sectors they work in.
              Check a registration with the regulator before you hire.</p>
            <div class="free-card-go">Open the directory →</div>
          </a>
          <a class="free-card" href="#/toolbox"><span class="card-photo" data-photo="sector-water"></span>
            <div class="free-card-icon">${icon("toolbox")}</div>
            <span class="badge badge-good">Free</span>
            <h3>Run the numbers</h3>
            <p>${S.calculators.length} safety, health, environment and quality calculators and ${S.converters.length}
              unit converters. Every factor is shown, editable, and states where its basis comes from.</p>
            <div class="free-card-go">Open the toolbox →</div>
          </a>
        </div>

        <div class="mk-head">
          <div class="mk-eyebrow">The platform</div>
          <h2>What Verda covers</h2>
          <p>Six disciplines that usually live in six different spreadsheets.</p>
        </div>
        <div class="focus-grid">
          ${S.pillars.map(p => `
            <a class="focus-card" href="#/${p.link}"><span class="card-photo" data-photo="${PILLAR_PHOTO[p.illus]}"></span><h4>${p.name}</h4><p class="muted small">${p.blurb}</p></a>
          `).join("")}
        </div>

        <div class="mk-head">
          <div class="mk-eyebrow">Every sector</div>
          <h2>Pick yours and jump straight in</h2>
          <p>${S.industries.length} sectors, each with its own compliance checklist written for that industry —
            not a generic list with the industry's name on top.</p>
        </div>
        ${sectorGallery()}

        <div class="cta-band">
          <div>
            <h3>Ready to run a site on it?</h3>
            <p>Signing up is free and takes an email. You get ${S.freeSignupCredits} credits to try the
              reporting and drafting tools, and the free tools stay free either way.</p>
          </div>
          <a class="btn btn-invert" href="#/dashboard" id="cta-signup">${T().signup}</a>
        </div>

        <div class="card notice-card" style="margin-top:22px">
          <h4>What this ${apiOn() ? "register" : "build"} is</h4>
          <p class="small">${apiOn() ? "" : `This copy runs entirely in your browser: your data is saved on this device and leaves
            it only when you ask the AI. Payments and sign-in are simulated here, and the app says so where it matters. `}The
            regulatory content is a starting register compiled from public sources, with a dated review cycle: verify every
            instrument and permit against the current law before relying on it.</p>
        </div>
      </section>
    `));

    main.querySelector("[data-invite]").replaceWith(assistant().invite());
    ["hero-signup", "cta-signup", "sig-pulse"].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.addEventListener("click", (e) => { e.preventDefault(); openAuthModal("signup"); });
    });
    wireSectorChips(main);
  }

  function renderWorkDashboard(main) {
    const upcoming = [...state.clients].sort((a, b) => (a.nextVisit || "").localeCompare(b.nextVisit || "")).slice(0, 5);
    const permitsSoon = state.clients.filter(c => new Date(c.permitExpiry) < new Date(Date.now() + 60 * 86400000));
    main.appendChild(h(`
      <section>
        ${pulsePanel()}
        <div data-invite></div>
        <div class="grid grid-3">
          ${statCard("clients", "Active Compliance Care Plans", state.clients.length, "Recurring clients under a Verda compliance care plan.")}
          ${statCard("warn", "Permits due within 60 days", permitsSoon.length, "Check Checklists → Permits for the full list.", permitsSoon.length > 0)}
          ${statCard("reporting", "Reports generated", state.reports.length, "Verda Reporting drafts created so far.")}
        </div>
        <div class="grid grid-2">
          ${card("Upcoming site visits", state.clients.length ? `<table class="table"><thead><tr><th>Client</th><th>Industry</th><th>Next visit</th></tr></thead><tbody>${
            upcoming.map(c => `<tr><td>${esc(c.name)}</td><td>${esc(c.industry)}</td><td class="mono small">${esc(c.nextVisit)}</td></tr>`).join("")
          }</tbody></table>` : emptyState("people",
            "<strong>No client on the books yet.</strong> Add the first one on Clients &amp; Compliance Care Plans — every record in Verda is filed against a site.", 3))}
          ${card("Quick actions", `<div class="quick-actions">
            <a class="btn" href="#/clients">${icon("clients")}<span>Add a client</span></a>
            <a class="btn" href="#/reporting">${icon("reporting")}<span>New Verda Report</span></a>
            <a class="btn" href="#/esia">${icon("esia")}<span>New ToR / ESIA Draft</span></a>
            <a class="btn" href="#/audits">${icon("audits")}<span>Run an Audit</span></a>
            <a class="btn" href="#/records">${icon("records")}<span>Add a Record / Photo</span></a>
          </div>`)}
        </div>
        <div class="mk-head">
          <div class="mk-eyebrow">Every sector</div>
          <h2>Jump into a sector checklist</h2>
        </div>
        ${sectorGallery()}
      </section>
    `));
    wireSectorChips(main);
    main.querySelector("[data-invite]").replaceWith(assistant().invite());
    main.querySelector("#pulse-brief").addEventListener("click", openBrief);
    // The pulse counts community concerns, which live on the server. Redraw
    // only if they changed, and only if this screen is still the one showing.
    if (syncable()) {
      const before = JSON.stringify(concernRows());
      serverVoice.list().then(() => {
        if (JSON.stringify(concernRows()) !== before && currentSectionId() === "dashboard" && !standaloneRoute()) route();
      }).catch(() => { /* offline: the last known list stands */ });
    }
  }

  function wireSectorChips(main) {
    main.querySelectorAll("[data-sector]").forEach(btn => btn.addEventListener("click", () => {
      state.ui.checklistIndustry = btn.dataset.sector;
      save();
      location.hash = "#/checklists";
    }));
  }

  /* ============================ AUTH (demo) ============================ */
  /* ------------------------------- BUYING ---------------------------------
     Prices, limits and history all come from the server. This only shows them. */
  async function refreshCredits() {
    const org = await api().orgs.get(state.org.id);
    state.credits[state.user.email] = org.credits - unsentSpends();
    save(); updateCreditsChip();
  }

  // Back from the checkout page. The address bar proves nothing, so the server
  // checks the transaction with the provider before anyone is told "paid".
  async function finishCheckout() {
    const q = new URLSearchParams(location.search);
    if (!q.has("payment") || !syncable()) return;
    const ref = q.get("tx_ref"), tx = q.get("transaction_id");
    history.replaceState(null, "", location.pathname + "#/credits");
    route();
    if (!ref || !tx) { alert("The payment was not completed. Nothing has been bought."); return; }
    try {
      const res = await api().billing.confirm(state.org.id, ref, tx);
      await refreshCredits();
      route();
      alert(res.status === "succeeded" ? "Payment received. Thank you — it is on your account now."
        : res.status === "failed" ? "The payment did not go through, so nothing has been bought. If money left your account, quote " + ref + " to EEIS."
        : "The payment is still being confirmed. It will appear on this page when it is.");
    } catch (err) { alert(`${err.message}\n\nYour reference is ${ref}.`); }
  }

  const canBuy = () => !!state.org && ["owner", "admin"].includes(state.org.role);

  async function renderBilling(box, { plans, history: showHistory }) {
    box.innerHTML = `<div class="card"><p class="muted">Loading prices…</p></div>`;
    let b;
    try { b = await api().billing.get(state.org.id, state.ui.currency || "USD"); }
    catch (err) { box.innerHTML = `<div class="card"><p>Prices could not be loaded: ${esc(err.message)}.</p></div>`; return; }
    if (!box.isConnected) return;
    const buyBtn = (i) => i.buyable && b.methods.length && canBuy()
      ? `<button class="btn btn-primary" data-sku="${esc(i.sku)}">Buy</button>`
      : i.unpriced === "quote" ? `<p class="muted small">Priced per deployment — contact EEIS.</p>`
      : i.unpriced ? `<p class="muted small">No ${esc(b.currency || b.catalogue.currency)} price set. Choose another currency.</p>` : "";
    const sub = b.subscription, planName = (id) => (b.catalogue.plans.find(p => p.sku === id) || {}).name || id;
    const people = (n, w) => n === null ? `unlimited ${w}s` : `${n} ${w}${n === 1 ? "" : "s"}`;
    box.innerHTML = `
      <div class="card">
        <h3>Your plan: ${esc(planName(sub.plan))}</h3>
        <p class="muted">${sub.lapsedPlan ? `Your ${esc(planName(sub.lapsedPlan))} plan ended on ${esc(sub.periodEnd.slice(0, 10))}. Everything you recorded is still here. ` : ""}${
          sub.plan !== "free" ? `Paid until ${esc(sub.periodEnd.slice(0, 10))}. ` : ""}${
          b.enforced ? `Covers ${people(sub.siteLimit, "site")} and ${people(sub.userLimit, "user")}.` : ""}</p>
        ${!b.methods.length ? `<p>Online payment is not switched on for this server. Contact EEIS to buy.</p>`
          : !canBuy() ? `<p>Only an owner or admin of ${esc(state.org.name || "this organisation")} can buy.</p>` : ""}
        ${b.currencies.length > 1 ? `<label>Currency <select data-currency>${b.currencies.map(c =>
          `<option${c === b.catalogue.currency ? " selected" : ""}>${esc(c)}</option>`).join("")}</select></label>` : ""}
      </div>
      ${plans ? `<div class="plan-grid">${b.catalogue.plans.map(p => {
        const seed = VERDA_SEED.platformPlans.find(x => x.id === p.sku) || { features: [] };
        return `<div class="plan-card ${p.sku === "team" ? "plan-featured" : ""}"><h3>${esc(p.name)}</h3>
          <div class="plan-price" style="font-size:1.35rem;white-space:nowrap">${p.sku === "free" ? "Free" : p.priceText ? esc(p.priceText) : "—"}${p.buyable ? `<span class="plan-per">/month</span>` : ""}</div>
          <p class="muted small plan-seats">${people(p.siteLimit, "site")}, ${people(p.userLimit, "user")}</p>
          <p class="plan-pitch">${esc(p.blurb)}</p>
          <ul class="checklist plan-features">${seed.features.map(f => `<li>${esc(f)}</li>`).join("")}</ul>
          ${p.sku === "free" ? "" : buyBtn(p)}</div>`; }).join("")}</div>
        <p class="muted small">A plan is one month, paid in advance. It does not renew by itself. Buying the same plan again adds a month; moving to a bigger plan starts a new month today.</p>` : ""}
      <div class="grid grid-3">${b.catalogue.creditPacks.map(p => `<div class="card"><h3>${esc(p.name)}</h3>
        <div class="stat">${p.credits}</div><p class="muted small">credits${p.priceText ? ` — ${esc(p.priceText)}` : ""}</p>${buyBtn(p)}</div>`).join("")}</div>
      ${showHistory ? `<div class="card"><h3>Payments</h3>${b.payments.length ? `<table class="table"><thead><tr>
        <th>Date</th><th>Item</th><th>Amount</th><th>Status</th><th>Reference</th><th></th></tr></thead><tbody>${b.payments.map((p, i) => `<tr>
          <td>${esc(p.createdAt.slice(0, 10))}</td><td>${esc(p.item)}</td><td>${esc(p.amount)}</td>
          <td>${p.status === "succeeded" ? statusBadge("Paid", "good") : p.status === "failed" ? statusBadge("Not completed", "critical")
            : statusBadge(p.method === "manual" ? "Waiting for your transfer" : "Not confirmed", "warning")}${p.note ? `<div class="small muted">${esc(p.note)}</div>` : ""}</td>
          <td><code>${esc(p.reference)}</code></td>
          <td>${p.status === "succeeded" ? `<button class="btn btn-ghost btn-sm" data-receipt="${i}">Receipt</button>` : ""}</td></tr>`).join("")}</tbody></table>`
        : `<p class="muted">Nothing bought yet.</p>`}</div>` : ""}`;

    const cur = box.querySelector("[data-currency]");
    if (cur) cur.addEventListener("change", () => { state.ui.currency = cur.value; save(); renderBilling(box, { plans, history: showHistory }); });
    const items = [...b.catalogue.plans, ...b.catalogue.creditPacks];
    box.querySelectorAll("[data-sku]").forEach(btn => btn.addEventListener("click", () =>
      openCheckout(items.find(i => i.sku === btn.dataset.sku), b, () => renderBilling(box, { plans, history: showHistory }))));
    box.querySelectorAll("[data-receipt]").forEach(btn => btn.addEventListener("click", () => {
      const p = b.payments[Number(btn.dataset.receipt)];
      downloadHtml(`Verda-receipt-${p.reference}.html`, `<h1>Payment receipt</h1><table>${[
        ["Reference", p.reference], ["Paid by", state.org.name], ["Item", p.item], ["Amount", p.amount],
        ["Paid on", String(p.settledAt).slice(0, 10)], ["Method", p.method === "manual" ? "Direct transfer" : "Flutterwave"]
      ].map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v || "")}</td></tr>`).join("")}</table>
        <p>Issued by EEIS for Verda. This is a receipt, not a tax invoice.</p>`);
    }));
  }

  function openCheckout(item, b, done) {
    const LABEL = { flutterwave: "Pay online — card or mobile money", manual: "Bank transfer or mobile money to EEIS" };
    const upgrading = b.subscription.plan !== "free" && !item.credits && item.sku !== b.subscription.plan;
    const overlay = h(`<div class="modal-overlay"><div class="modal">
      <h2>${esc(item.name)}${item.credits ? ` — ${item.credits} credits` : " — one month"}</h2>
      <p class="stat">${esc(item.priceText)}</p>
      ${upgrading ? `<p>This replaces your current plan today. The days left on it are not refunded.</p>` : ""}
      <div class="modal-actions">${b.methods.map(m => `<button class="btn btn-primary" data-method="${esc(m)}">${esc(LABEL[m] || m)}</button>`).join("")}
        <button class="btn btn-ghost" data-close>Cancel</button></div>
      <p class="small">${item.credits ? "Unused credits can be refunded within 14 days." : "Refundable in full within 7 days."} <a href="#/refunds" target="_blank" rel="noopener">Refund Policy</a></p>
      <p class="small" data-msg></p></div></div>`);
    document.body.appendChild(overlay);
    const close = () => { overlay.remove(); done(); };
    overlay.querySelector("[data-close]").addEventListener("click", close);
    const buttons = [...overlay.querySelectorAll("[data-method]")];
    buttons.forEach(btn => btn.addEventListener("click", async () => {
      buttons.forEach(x => { x.disabled = true; });
      const msg = overlay.querySelector("[data-msg]");
      msg.textContent = "Working…";
      try {
        const res = await api().billing.checkout(state.org.id, { sku: item.sku, currency: item.currency, method: btn.dataset.method });
        if (res.url) { location.href = res.url; return; }
        overlay.querySelector(".modal").innerHTML = `<h2>Send ${esc(res.payment.amount)}</h2>
          <p style="white-space:pre-line">${esc(res.instructions)}</p>
          <p>Use this as the payment reference: <strong><code>${esc(res.payment.reference)}</code></strong></p>
          <p class="muted small">It is added to your account when EEIS sees the money arrive. The reference stays on Credits &amp; Billing.</p>
          <div class="modal-actions"><button class="btn btn-primary" data-close>Done</button></div>`;
        overlay.querySelector("[data-close]").addEventListener("click", close);
      } catch (err) {
        msg.textContent = err.message;
        buttons.forEach(x => { x.disabled = false; });
      }
    }));
  }

  /* ------------------------- SHARING WITH A REGULATOR ---------------------
     The people who most need to read a compliance report are the least likely
     to create an account to do it: a district environment officer, a lender's
     consultant, a buyer's audit team. Asking them to sign up is how a report
     ends up as an email attachment instead — unversioned, unlogged and three
     revisions out of date. So: one link, one report, an expiry, revocable, and
     every open recorded. */
  function openShareModal(rec) {
    if (!rec || !rec.serverId) return;
    const overlay = h(`<div class="modal-overlay"><div class="modal modal-wide">
      <h2>Share this report</h2>
      <p class="muted small">A read-only link to the ${esc(rec.standardName || "Verda")} report for
        <strong>${esc(rec.clientName)}</strong>, ${esc(rec.period)}. Whoever has the link can read that one report and
        its photographs — nothing else in your account, and no other period. They need no account and no password.</p>
      <form id="share-form">
        <div class="form-grid">
          <label>Who is it for?<input name="label" placeholder="NEMA — Kampala district office" maxlength="200" /></label>
          <label>Email it to (optional)<input name="recipient" type="email" placeholder="officer@example.go.ug" /></label>
          <label>Stops working after
            <select name="days">
              <option value="7">7 days</option>
              <option value="30" selected>30 days</option>
              <option value="90">90 days</option>
              <option value="365">a year</option>
            </select>
          </label>
        </div>
        <div class="modal-actions">
          <button type="button" class="btn btn-ghost" id="share-close">Close</button>
          <button type="submit" class="btn btn-primary">Create the link</button>
        </div>
      </form>
      <div id="share-out"></div>
      <h3 style="margin-top:18px">Links already issued</h3>
      <div id="share-list"><p class="muted small">Loading…</p></div>
    </div></div>`);
    document.body.appendChild(overlay);
    const close = () => overlay.remove();
    overlay.querySelector("#share-close").addEventListener("click", close);
    overlay.addEventListener("click", (e) => { if (e.target === overlay) close(); });

    async function refreshShares() {
      const box = overlay.querySelector("#share-list");
      try {
        const res = await api().shares.list(state.org.id, rec.serverId);
        box.innerHTML = res.shares.length ? `<table class="table"><thead><tr>
            <th>For</th><th>Status</th><th>Opened</th><th>Expires</th><th></th></tr></thead><tbody>
          ${res.shares.map(sh => `<tr>
            <td>${esc(sh.label || sh.recipient || "—")}</td>
            <td>${sh.revokedAt ? statusBadge("Withdrawn", "critical")
                 : sh.live ? statusBadge("Live", "good") : statusBadge("Expired", "warning")}</td>
            <td>${sh.openCount ? `${sh.openCount}×, first ${String(sh.openedAt).slice(0, 10)}` : "not yet"}</td>
            <td>${String(sh.expiresAt).slice(0, 10)}</td>
            <td>${sh.live ? `<button class="btn btn-ghost btn-sm" data-revoke="${esc(sh.ref)}">Withdraw</button>` : ""}</td>
          </tr>`).join("")}</tbody></table>
          <p class="muted small">The link itself is shown once, when it is created, and is not stored anywhere it can be
             read again — which is also what stops a stolen database becoming a set of live links. Lost one? Create
             another and withdraw the old.</p>`
          : `<p class="muted small">None yet.</p>`;
        box.querySelectorAll("[data-revoke]").forEach(b => b.addEventListener("click", async () => {
          if (!confirm("Withdraw this link? Anyone holding it stops being able to open the report.")) return;
          b.disabled = true;
          try { await api().shares.revoke(state.org.id, b.dataset.revoke); } catch (err) { alert(err.message); }
          refreshShares();
        }));
      } catch (err) {
        box.innerHTML = `<p class="muted small">Could not read the list of links: ${esc(err.message)}</p>`;
      }
    }
    refreshShares();

    overlay.querySelector("#share-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const btn = e.target.querySelector('button[type="submit"]');
      btn.disabled = true; btn.textContent = "Creating…";
      try {
        const res = await api().shares.issue(state.org.id, rec.serverId, {
          label: (fd.get("label") || "").trim(),
          recipient: (fd.get("recipient") || "").trim(),
          days: Number(fd.get("days"))
        });
        overlay.querySelector("#share-out").innerHTML = `
          <div class="notice notice-good" style="margin-top:14px">
            <p><strong>The link is ready.</strong> ${res.emailed
              ? `It has also been emailed to ${esc((fd.get("recipient") || "").trim())}.`
              : "Copy it now — it is not shown again."}</p>
            <label>Link<input id="share-url" readonly value="${esc(res.url)}" /></label>
            <div class="modal-actions" style="justify-content:flex-start">
              <button type="button" class="btn btn-primary btn-sm" id="share-copy">Copy</button>
              <button type="button" class="btn btn-ghost btn-sm" id="share-open">Open it yourself</button>
            </div>
            <p class="muted small">It stops working on ${esc(String(res.expiresAt).slice(0, 10))}, and you can withdraw
               it before then.</p>
          </div>`;
        const urlInput = overlay.querySelector("#share-url");
        overlay.querySelector("#share-copy").addEventListener("click", async () => {
          urlInput.select();
          try {
            await navigator.clipboard.writeText(res.url);
            overlay.querySelector("#share-copy").textContent = "Copied";
          } catch {
            // Clipboard access is refused in plenty of contexts. The text is
            // selected, so Ctrl+C still works — say so instead of failing.
            overlay.querySelector("#share-copy").textContent = "Press Ctrl+C";
          }
        });
        overlay.querySelector("#share-open").addEventListener("click", () => window.open(res.url, "_blank"));
        e.target.reset();
        refreshShares();
      } catch (err) {
        alert(err.status === 409
          ? "Only a submitted report can be shared. Keep it on the server first."
          : `The link could not be created: ${err.message}`);
      } finally {
        btn.disabled = false; btn.textContent = "Create the link";
      }
    });
  }

  /* An account in a copy with no server is only a name on this device, but
     people reuse passwords, so the password itself is never kept. Where the
     browser offers no scrambling (plain http), nothing of it is kept at all. */
  async function seal(email, password) {
    if (!crypto.subtle) return "";
    const enc = new TextEncoder();
    const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
    const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: enc.encode("verda:" + email), iterations: 210000 }, key, 256);
    return [...new Uint8Array(bits)].map(b => b.toString(16).padStart(2, "0")).join("");
  }
  // Earlier versions kept it as typed. Replace what is still there.
  async function sealLocalPasswords() {
    const old = [...state.users, state.user].filter(u => u && u.password !== undefined);
    if (!old.length) return;
    for (const u of old) { u.seal = await seal(u.email, String(u.password)); delete u.password; }
    save();
  }

  function openAuthModal(mode) {
    const overlay = h(`<div class="modal-overlay"><div class="modal">
      <h2>${mode === "signup" ? T().signup : T().login}</h2>
      <p class="muted small">${apiOn()
        ? "Your account is kept on the Verda server. Your password is scrambled, so nobody can read it."
        : "This is a trial copy. Your account stays in this browser, on this device only."}</p>
      <form id="auth-form">
        ${mode === "signup" ? `
          <label>Full name<input required name="name" /></label>
          <label>Company<input name="company" /></label>
          <label>Industry
            <select name="industry">${[...new Set(VERDA_SEED.industries.map(i => i.group))].map(g =>
              `<optgroup label="${esc(g)}">${VERDA_SEED.industries.filter(i => i.group === g).map(i =>
                `<option value="${esc(i.name)}">${esc(i.name)}</option>`).join("")}</optgroup>`).join("")}</select>
          </label>
          <label>Role
            <select name="role">${VERDA_SEED.solutionsByRole.map(r => `<option>${r.name}</option>`).join("")}</select>
          </label>` : ""}
        <label>Email<input required type="email" name="email" /></label>
        <label>Password<input required type="password" name="password" /></label>
        ${mode === "signup" ? `<label class="check agree"><input required type="checkbox" name="terms" /><span>I am 18 or older and accept the
          <a href="#/terms" target="_blank" rel="noopener">Terms</a> and have read the <a href="#/privacy" target="_blank" rel="noopener">Privacy Policy</a>.</span></label>` : ""}
        <div class="modal-actions">
          <button type="button" class="btn btn-ghost" id="auth-cancel">Cancel</button>
          <button type="submit" class="btn btn-primary">${mode === "signup" ? T().signup : T().login}</button>
        </div>
      </form>
      ${mode !== "signup" && apiOn()
        ? `<p class="small" style="margin-top:10px"><a href="#" id="auth-forgot">I have forgotten my password</a></p>
           <p class="small muted" id="auth-forgot-msg" hidden></p>`
        : ""}
    </div></div>`);
    document.body.appendChild(overlay);
    overlay.querySelector("#auth-cancel").addEventListener("click", () => overlay.remove());
    overlay.addEventListener("click", (e) => { if (e.target === overlay) overlay.remove(); });

    const forgot = overlay.querySelector("#auth-forgot");
    if (forgot) forgot.addEventListener("click", async (e) => {
      e.preventDefault();
      const msg = overlay.querySelector("#auth-forgot-msg");
      const email = (overlay.querySelector('input[name="email"]').value || "").trim().toLowerCase();
      if (!email) {
        msg.hidden = false;
        msg.textContent = "Type your email address above first, then press this again.";
        overlay.querySelector('input[name="email"]').focus();
        return;
      }
      forgot.textContent = "Sending\u2026";
      msg.hidden = false;
      try { await api().auth.forgot(email); } catch (err) {
        // Only when nothing can be sent at all; never a hint about the address.
        forgot.textContent = "Try again";
        msg.textContent = err.status === 503 ? err.message : "That did not go through. Check your connection and try again.";
        return;
      }
      /* Deliberately the same words whether or not the address is registered:
         anything else turns this into a way to find out who a competitor's
         clients are. */
      msg.textContent = "If that address has a Verda account, a reset link is on its way. The link lasts two hours and works once.";
      forgot.textContent = "Send it again";
    });

    overlay.querySelector("#auth-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const email = fd.get("email").trim().toLowerCase();
      const submitBtn = e.target.querySelector('button[type="submit"]');

      if (apiOn()) {
        submitBtn.disabled = true;
        const label = submitBtn.textContent;
        submitBtn.textContent = "Working\u2026";
        try {
          const payload = mode === "signup"
            ? { name: fd.get("name"), email, password: fd.get("password"), terms: VerdaLegal.VERSION,
                orgName: (fd.get("company") || "").trim() || fd.get("name") }
            : { email, password: fd.get("password") };
          const res = mode === "signup"
            ? await api().auth.signup(payload)
            : await api().auth.login(payload);
          await adoptServerSession(res, {
            company: fd.get("company"), industry: fd.get("industry"), role: fd.get("role")
          });
          overlay.remove();
          renderTopbar();
          route();
          /* Anything entered on this device before the server existed, or
             while it was unreachable, goes up now — and anything entered on
             another device comes down, which is what makes signing in on a new
             browser show the organisation's work rather than an empty app. */
          syncBoth().then(r => { if (r.pulled) route(); })
            .catch(() => { /* the Credits screen shows what is waiting */ });
          return;
        } catch (err) {
          if (!unreachable(err)) {
            // The server answered. Its answer is the answer — do not quietly
            // create a second, local account that would diverge from it.
            alert(err.message || "The server refused that sign-in.");
            submitBtn.disabled = false; submitBtn.textContent = label;
            return;
          }
          // Nothing answered. Carry on locally and say so, rather than
          // blocking someone who has work to record.
          alert("The Verda server could not be reached, so you are signed in on this device only. Your records stay in this browser until the server is back.");
          submitBtn.disabled = false; submitBtn.textContent = label;
        }
      }

      if (mode === "signup") {
        if (state.users.some(u => u.email === email)) { alert("An account with that email already exists — log in instead."); return; }
        submitBtn.disabled = true;   // scrambling takes a moment; one tap, one account
        const user = { name: fd.get("name"), email, company: fd.get("company"), industry: fd.get("industry"), role: fd.get("role"), seal: await seal(email, fd.get("password")), terms: VerdaLegal.VERSION };
        state.users.push(user);
        state.credits[email] = VERDA_SEED.freeSignupCredits;
        state.user = user;
      } else {
        submitBtn.disabled = true;
        const mark = await seal(email, fd.get("password"));
        const u = state.users.find(u => u.email === email && u.seal === mark);
        if (!u) { submitBtn.disabled = false; alert("No matching account. Try Free Sign Up."); return; }
        state.user = u;
      }
      save();
      overlay.remove();
      renderTopbar();
      route();
    });
  }

  /* On a phone the sidebar is a drawer, opened from a bar at the thumb. */
  function closeNav() { document.body.classList.remove("nav-open"); }
  function buildTabbar() {
    const bar = document.getElementById("tabbar");
    bar.innerHTML = ["dashboard", "assistant", "incidents", "actions"].map(id => {
      const s = SECTIONS.find(x => x.id === id);
      return `<a href="#/${id}" data-id="${id}">${icon(id)}<span>${s.label().replace(/ \(.*| (wa )?Verda$|^Verda /g, "")}</span></a>`;
    }).join("") + `<button id="nav-toggle" aria-controls="sidebar">${icon("menu")}<span>${T().menu}</span></button>`;
    bar.querySelector("#nav-toggle").addEventListener("click", () => document.body.classList.toggle("nav-open"));
  }

  function renderTopbar() {
    const box = document.getElementById("topbar-auth");
    if (state.user) {
      box.innerHTML = `<span class="muted small">${esc(state.user.name)}</span> <button class="btn btn-ghost" id="logout-btn">${T().logout}</button>`;
      document.getElementById("logout-btn").addEventListener("click", async () => {
        // Best effort: a failed server logout must not strand someone in a
        // session they asked to end on this device.
        if (apiOn()) { try { await api().auth.logout(); } catch (err) { /* local sign-out proceeds */ } }
        state.user = null; state.org = null; save(); renderTopbar(); route();
      });
    } else {
      box.innerHTML = `<button class="btn btn-ghost" id="login-btn">${T().login}</button><button class="btn btn-primary" id="signup-btn">${T().signup}</button>`;
      document.getElementById("login-btn").addEventListener("click", () => openAuthModal("login"));
      document.getElementById("signup-btn").addEventListener("click", () => openAuthModal("signup"));
    }
    updateCreditsChip();
  }

  /* ============================ VERDA REPORTING ============================ */

  // Categorical series colours, in fixed order (never cycled). Slots 1-3 of the
  // validated palette; a table asking for more than three series is capped.
  const SERIES_VARS = ["var(--chart-1)", "var(--chart-2)", "var(--chart-3)"];

  // Grouped bar chart, 1-3 series. Single series needs no legend (the title
  // names it); two or more always carry one, plus direct value labels, so
  // identity is never colour-alone.
  function groupedBarChart(rows, seriesDefs, title, valueLabel) {
    const series = seriesDefs.slice(0, 3);
    if (!rows.length || !series.length) return "";
    const W = 560, H = 230, padL = 16, padR = 12, padT = 28, padB = 46;
    const plotW = W - padL - padR, plotH = H - padT - padB;
    const max = Math.max(1, ...rows.flatMap(r => series.map(s => Number(r.values[s.key]) || 0)));
    const slot = plotW / rows.length;
    const groupW = Math.min(58 * series.length, slot * 0.68);
    const barW = Math.max(4, (groupW - 2 * (series.length - 1)) / series.length); // 2px surface gap
    const body = rows.map((r, i) => {
      const gx = padL + slot * i + (slot - groupW) / 2;
      return series.map((s, j) => {
        const v = Number(r.values[s.key]) || 0;
        const hgt = Math.round((v / max) * plotH);
        const x = gx + j * (barW + 2);
        const y = padT + plotH - hgt;
        const rad = Math.min(4, hgt, barW / 2);
        const d = hgt <= 0 ? "" :
          `M${x} ${y + hgt} V${y + rad} q0 -${rad} ${rad} -${rad} h${barW - 2 * rad} q${rad} 0 ${rad} ${rad} V${y + hgt} Z`;
        // A single-series chart may colour each bar by its own category
        // (the reserved status palette); multi-series colours by series.
        const fill = (series.length === 1 && r.color) ? r.color : (s.color || SERIES_VARS[j]);
        return `<g><title>${esc(r.label)} — ${esc(s.label)}: ${esc(String(v))}</title>` +
          (hgt > 0 ? `<path d="${d}" style="fill:${fill}"/>` : "") +
          `<text x="${x + barW / 2}" y="${y - 6}" class="chart-value">${esc(String(v))}</text></g>`;
      }).join("") +
        `<text x="${gx + groupW / 2}" y="${padT + plotH + 17}" class="chart-label">${esc(shortLabel(r.label))}</text>`;
    }).join("");
    const legend = series.length > 1
      ? `<div class="chart-legend">${series.map((s, j) =>
          `<span class="legend-item"><i style="background:${s.color || SERIES_VARS[j]}"></i>${esc(s.label)}</span>`).join("")}</div>`
      : "";
    const table = `<details class="chart-table"><summary>View data table</summary>
      <div class="table-scroll"><table class="table"><thead><tr><th>${esc(title)}</th>
      ${series.map(s => `<th>${esc(s.label)}${valueLabel ? ` (${esc(valueLabel)})` : ""}</th>`).join("")}</tr></thead><tbody>
      ${rows.map(r => `<tr><td>${esc(r.label)}</td>${series.map(s => `<td>${esc(String(r.values[s.key] ?? "—"))}</td>`).join("")}</tr>`).join("")}
      </tbody></table></div></details>`;
    return `<figure class="chart-figure"><figcaption class="chart-title">${esc(title)}</figcaption>
      <svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(title)}">
      <line x1="${padL}" y1="${padT + plotH}" x2="${W - padR}" y2="${padT + plotH}" class="chart-axis"/>
      ${body}</svg>${legend}${table}</figure>`;
  }

  function shortLabel(s) {
    s = String(s || "");
    return s.length > 16 ? s.slice(0, 15) + "…" : s;
  }

  // Build chart rows from a table's live data. Returns null when there is
  // nothing numeric to plot yet — an empty chart frame is worse than none.
  function chartFromTable(tableDef, rows) {
    const spec = tableDef.chart;
    if (!spec || !rows || !rows.length) return null;
    if (spec.count) {
      // Count rows per category (e.g. grievances by status).
      const counts = new Map();
      rows.forEach(r => {
        const k = (r[spec.labelKey] || "").trim();
        if (k) counts.set(k, (counts.get(k) || 0) + 1);
      });
      if (!counts.size) return null;
      const palette = spec.status ? statusColorFor : null;
      return {
        rows: Array.from(counts, ([label, n]) => ({ label, values: { count: n }, color: palette ? palette(label) : null })),
        series: [{ key: "count", label: spec.valueLabel || "Count" }],
        title: spec.title, valueLabel: spec.valueLabel,
        perRowColor: !!palette
      };
    }
    const keys = spec.valueKeys.slice(0, 3);
    const out = rows
      .filter(r => (r[spec.labelKey] || "").trim() && keys.some(k => String(r[k] ?? "").trim() !== ""))
      .map(r => ({ label: r[spec.labelKey], values: Object.fromEntries(keys.map(k => [k, Number(r[k]) || 0])) }));
    if (!out.length) return null;
    const colFor = (k) => (tableDef.columns.find(c => c.key === k) || {}).label || k;
    return {
      rows: out,
      series: keys.map(k => ({ key: k, label: colFor(k) })),
      title: spec.title, valueLabel: spec.valueLabel
    };
  }

  // Status words map to the reserved status palette, so "Above limit" is never
  // the same colour as a neutral series.
  function statusColorFor(label) {
    const t = String(label).toLowerCase();
    if (/open|above|non-?compliant|expired|not paid|disputed|major|not obtained|not implemented|destroyed/.test(t)) return "var(--chart-critical)";
    if (/investigat|partial|part paid|applied|in progress|pending|minor|under |await/.test(t)) return "var(--chart-warning)";
    if (/closed|resolved|valid|within|compliant|paid|effective|delivered|obtained|protected/.test(t)) return "var(--chart-good)";
    return "var(--chart-1)";
  }

  function renderChartBlock(tableDef, rows) {
    const c = chartFromTable(tableDef, rows);
    if (!c) return `<p class="muted small chart-empty">Add rows with numbers and a chart appears here.</p>`;
    // Status charts carry a colour per row (the reserved status palette);
    // every bar is directly labelled with its category either way.
    return groupedBarChart(c.rows, c.series, c.title, c.valueLabel);
  }

  // Downscale a dropped photo before it is stored: site photos off a phone are
  // several MB each and localStorage is a few MB in total.
  function compressImage(file, maxDim, quality) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = reject;
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error("not an image"));
        img.onload = () => {
          const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
          const w = Math.max(1, Math.round(img.width * scale));
          const hh = Math.max(1, Math.round(img.height * scale));
          const cv = document.createElement("canvas");
          cv.width = w; cv.height = hh;
          cv.getContext("2d").drawImage(img, 0, 0, w, hh);
          resolve(cv.toDataURL("image/jpeg", quality));
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  const MAX_PHOTOS_PER_SECTION = 6;

  // Binary floating point makes 188.4 + 2.8 come out as 191.20000000000002.
  // Quantities in a compliance report are reported to at most a few decimals,
  // so round at the point the figure is produced rather than showing the user
  // an artefact of how the number is stored.
  function roundQty(n) {
    return Math.round((Number(n) + Number.EPSILON) * 1e6) / 1e6;
  }

  /* ---- Carry-forward of cumulative figures -------------------------------
     Lender-facing reports ask for two numbers on every line: this period, and
     the running total to date. Re-typing the running total each period is how
     those series go wrong, and a client 20 periods in cannot reconstruct it
     from scratch. Verda owns the series instead: the previous report for the
     same client and format supplies the opening balance, and the new total is
     computed rather than typed. */

  function priorReportFor(clientName, standardId) {
    return state.reports
      .filter(r => r.clientName === clientName && r.standard === standardId && r.full)
      .slice(-1)[0] || null;
  }

  // The cumulative figure this row closed at last period, or null if this row
  // (or this client) has no history yet.
  function priorCumulative(prior, sectionId, tableDef, labelValue) {
    if (!prior) return null;
    const cf = tableDef.carryForward;
    const rows = ((prior.full.segmentData[sectionId] || {}).tables || {})[tableDef.id];
    if (!rows) return null;
    const key = String(labelValue || "").trim().toLowerCase();
    if (!key) return null;
    const match = rows.find(r => String(r[cf.labelKey] || "").trim().toLowerCase() === key);
    if (!match) return null;
    const v = Number(match[cf.cumulativeKey]);
    return Number.isFinite(v) ? v : null;
  }

  function renderReporting(main) {
    let standard = VERDA_SEED.reportStandards[0];
    const segsFor = (std) => VERDA_SEED[std.segmentsKey];
    let segs = segsFor(standard);
    let guided = state.reportGuided !== false;   // on by default — most users are new to this

    // Live form model, kept outside the DOM so adding a table row or a photo
    // never discards what is already typed.
    let model = {};                              // sectionId -> { blocks, inputs, tables, photos }
    function sectionModel(id) {
      if (!model[id]) model[id] = { blocks: {}, inputs: {}, tables: {}, photos: [] };
      return model[id];
    }
    function tableRows(sectionId, tableDef) {
      const m = sectionModel(sectionId);
      if (!m.tables[tableDef.id]) {
        const starters = (tableDef.starterRows || []).map(r => Object.assign({}, r));
        m.tables[tableDef.id] = starters.length ? starters : [{}];
      }
      return m.tables[tableDef.id];
    }
    const tablesFor = (id) => VERDA_SEED.sectionTables[id] || [];

    let prior = null;                    // previous report for this client + format
    function refreshPrior() {
      const sel = main.querySelector("#rep-client");
      const name = sel ? sel.value : "";
      prior = name ? priorReportFor(name, standard.id) : null;
    }

    // Starter rows pre-fill a label column so the expected rows are visible.
    // A row carrying nothing but that scaffolding is not data, and must not be
    // reported as if the user had filled it in.
    function rowHasContent(tableDef, row) {
      const starterKeys = new Set((tableDef.starterRows || []).flatMap(r => Object.keys(r)));
      return Object.entries(row).some(([k, v]) =>
        String(v ?? "").trim() && !starterKeys.has(k));
    }
    function filledRows(sectionId, tableDef) {
      return (sectionModel(sectionId).tables[tableDef.id] || []).filter(r => rowHasContent(tableDef, r));
    }

    main.appendChild(h(`
      <section>
        <div class="page-header">
          <div class="page-header-text">
            <h1>Verda Reporting</h1>
            <p class="muted">Fill in the tables, add your photos, and Verda assembles the report. Every section is optional — include only what applies to this client.</p>
          </div>
        </div>

        <div class="card notice-card" id="how-to">
          <h3>How to build a report — four steps</h3>
          <ol class="steps">
            <li><strong>Pick the format and the client.</strong> Verda's own segments for a straightforward monthly report, the IFC Performance Standards where a lender requires them, or the full ESSR where your contract demands it.</li>
            <li><strong>Tick the sections that apply.</strong> Untick anything that doesn't — you are not expected to fill all of them.</li>
            <li><strong>Fill the tables and drop in photos.</strong> Each table says what belongs in it. Numbers become charts automatically. Leave a figure blank if you don't have it; enter <strong>0</strong> if it genuinely is zero — those mean different things.</li>
            <li><strong>Generate, read it, then download.</strong> The draft is a starting point, not a finished submission. Read every line before it leaves your hands.</li>
          </ol>
          <label class="switch"><input type="checkbox" id="guided-toggle" ${guided ? "checked" : ""} />
            <span>Guided mode — show what each section is for, with example wording</span></label>
        </div>

        <div class="card">
          <div class="form-row">
            <label>Reporting format
              <select id="rep-standard">${VERDA_SEED.reportStandards.map(s => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join("")}</select>
            </label>
            <label>Client
              <select id="rep-client">${clientOptions()}</select>
            </label>
            <label>Reporting period<input id="rep-period" placeholder="e.g. October 2026 / Q3 2026" /></label>
          </div>
          <div id="rep-header-fields" class="field-grid"></div>
        </div>

        <div class="card">
          <h3>Sections to include</h3>
          <p class="muted small" id="seg-progress"></p>
          <div class="seg-toggle-actions">
            <button class="btn btn-ghost btn-sm" id="seg-all">Select all</button>
            <button class="btn btn-ghost btn-sm" id="seg-none">Clear all</button>
          </div>
          <div id="seg-toggles"></div>
        </div>

        <div id="seg-forms"></div>

        <div class="card">
          <button class="btn btn-primary" id="gen-report">Generate report with AI Assist (${VERDA_SEED.creditCosts.aiDraft} credits)</button>
          <p class="muted small">Drafts the narrative from what you entered. It cannot invent data it wasn't given — blank stays blank.</p>
        </div>
        <div id="report-output"></div>

        <div class="card">
          <h3>Past reports</h3>
          <div class="table-scroll">
            <table class="table"><thead><tr><th>Client</th><th>Format</th><th>Period</th><th>Sections</th><th>Photos</th><th>Generated</th><th></th></tr></thead>
            <tbody id="reports-list"></tbody></table>
          </div>
        </div>
      </section>
    `));

    /* ---- header fields (format-specific, e.g. ESSR document number) ---- */
    function renderHeaderFields() {
      const box = main.querySelector("#rep-header-fields");
      box.innerHTML = (standard.headerFields || []).map(f =>
        `<label>${esc(f.label)}<input data-header="${esc(f.key)}" placeholder="${esc(f.placeholder || "")}" /></label>`
      ).join("");
    }

    /* ---- one table ---- */
    function tableHtml(sectionId, t) {
      const rows = tableRows(sectionId, t);
      const head = t.columns.map(c =>
        `<th>${esc(c.label)}${c.unit ? ` <span class="muted">(${esc(c.unit)})</span>` : ""}</th>`).join("");
      const body = rows.map((row, ri) => `<tr>${t.columns.map(c => {
        const v = row[c.key] == null ? "" : String(row[c.key]);
        if (c.type === "select") {
          return `<td><select data-cell="${esc(c.key)}" data-row="${ri}">
            <option value="">—</option>
            ${c.options.map(o => `<option ${o === v ? "selected" : ""}>${esc(o)}</option>`).join("")}</select></td>`;
        }
        // The cumulative column is computed from last period's closing figure
        // plus this period's, and locked — except on the first report for this
        // client, where the user establishes the opening balance.
        if (t.carryForward && c.key === t.carryForward.cumulativeKey) {
          const opening = priorCumulative(prior, sectionId, t, row[t.carryForward.labelKey]);
          if (opening !== null) {
            const total = roundQty(opening + (Number(row[t.carryForward.periodKey]) || 0));
            row[c.key] = String(total);
            return `<td><input type="number" class="cell-computed" data-cell="${esc(c.key)}" data-row="${ri}"
              value="${total}" readonly
              title="Carried forward from ${esc(prior.period)}: ${opening}, plus this period" /></td>`;
          }
        }
        const type = c.type === "number" ? "number" : c.type === "date" ? "date" : "text";
        return `<td><input type="${type}" data-cell="${esc(c.key)}" data-row="${ri}" value="${esc(v)}" /></td>`;
      }).join("")}<td class="row-actions"><button class="btn btn-ghost btn-sm" data-delrow="${ri}" title="Remove this row" aria-label="Remove row ${ri + 1}">✕</button></td></tr>`).join("");
      return `<div class="report-table" data-table="${esc(t.id)}">
        <div class="report-table-head">
          <h5>${esc(t.title)}</h5>
          ${t.hint ? `<p class="muted small">${esc(t.hint)}</p>` : ""}
        </div>
        <div class="table-scroll"><table class="table entry-table"><thead><tr>${head}<th></th></tr></thead>
        <tbody>${body}</tbody></table></div>
        <button class="btn btn-ghost btn-sm" data-addrow="${esc(t.id)}">+ Add row</button>
        ${t.carryForward ? (prior
          ? `<p class="muted small carry-note">Running totals are carried forward from <strong>${esc(prior.period)}</strong> and locked — enter this period's figure and the total updates itself.</p>`
          : `<p class="muted small carry-note">This is the first report for this client in this format, so enter the opening running totals yourself. From the next one Verda carries them forward.</p>`) : ""}
        <div class="chart-slot" data-chart="${esc(t.id)}">${t.chart ? renderChartBlock(t, rows) : ""}</div>
      </div>`;
    }

    /* ---- one section ---- */
    function sectionHtml(sec) {
      const blocks = standard.blocks || DEFAULT_BLOCKS;
      const m = sectionModel(sec.id);
      const guide = VERDA_SEED.sectionGuide[sec.id];
      const guideHtml = (guided && guide) ? `<div class="guide-box">
        <p><strong>What this section is for.</strong> ${esc(guide.what)}</p>
        <p><strong>How to fill it.</strong> ${esc(guide.how)}</p>
        <details><summary>Example wording</summary>
          <p class="guide-example">${esc(guide.example)}</p>
          <p class="muted small">Guidance only — describe what actually happened on your site.</p>
        </details>
      </div>` : "";
      const fields = (sec.fields || []).map(f =>
        `<label class="field-sm">${esc(f.label)}${f.unit ? ` <span class="muted">(${esc(f.unit)})</span>` : ""}
          <input type="${f.type === "number" ? "number" : "text"}" data-input="${esc(f.key)}"
            value="${esc(m.inputs[f.key] || "")}" placeholder="${esc(f.placeholder || "")}" /></label>`).join("");
      const tables = tablesFor(sec.id).map(t => tableHtml(sec.id, t)).join("");
      const narrative = blocks.map(b =>
        `<label>${esc(b.label)}<textarea data-field="${esc(b.key)}" rows="3"
          placeholder="${esc(b.label)} — in your own words.">${esc(m.blocks[b.key] || "")}</textarea></label>`).join("");
      return `<div class="card seg-form" data-seg="${esc(sec.id)}">
        <h4>${esc(sec.label)}</h4>
        ${sec.hint ? `<p class="muted small">${esc(sec.hint)}</p>` : ""}
        ${guideHtml}
        ${fields ? `<h5>Summary figures</h5><div class="field-grid">${fields}</div>` : ""}
        ${tables}
        <h5>Narrative</h5>
        ${narrative}
        ${apiOn() && state.org ? `<div class="modal-actions" style="justify-content:flex-start">
          <button class="btn btn-ghost btn-sm" data-ai-draft="${esc(sec.id)}">Draft this section with Claude</button>
          <span class="small muted" data-ai-msg="${esc(sec.id)}"></span>
        </div>` : ""}
        <h5>Photographs</h5>
        <div class="dropzone" data-drop="${esc(sec.id)}" tabindex="0" role="button"
             aria-label="Add photographs for ${esc(sec.label)}">
          <p><strong>Drag photos here</strong> — or click to choose, or paste from your clipboard.</p>
          <p class="muted small">Up to ${MAX_PHOTOS_PER_SECTION} per section. Photos are resized in your browser and stored on this device only.</p>
          <input type="file" accept="image/*" multiple hidden data-file="${esc(sec.id)}" />
        </div>
        <div class="photo-grid" data-photos="${esc(sec.id)}"></div>
      </div>`;
    }

    /* ---- AI drafting, server-side ---- */
    // The API key lives on the server, so drafting is a server call or it does
    // not happen. Nothing here falls back to a local model: there isn't one.
    async function draftSection(sectionId, btn, msgEl) {
      const sec = segs.find(x => x.id === sectionId);
      const m = sectionModel(sectionId);
      const figures = {};
      (sec.fields || []).forEach(f => { if (m.inputs[f.key]) figures[f.label] = m.inputs[f.key]; });
      tablesFor(sectionId).forEach(t => {
        const rows = filledRows(sectionId, t);
        if (rows.length) figures[t.label || t.id] = rows;
      });
      const blocks = standard.blocks || DEFAULT_BLOCKS;
      const notes = blocks.map(b => m.blocks[b.key]).filter(Boolean).join("\n\n");
      if (!Object.keys(figures).length && !notes) {
        alert("Enter the figures or a few notes for this section first — the draft is written from what you supply, not invented.");
        return;
      }
      btn.disabled = true;
      msgEl.textContent = "Drafting\u2026";
      try {
        const res = await api().ai.draft(state.org.id, {
          section: sec.label, figures, notes,
          standard: standard.shortName || standard.name,
          period: main.querySelector("#rep-period").value.trim() || "Current period",
          siteName: main.querySelector("#rep-client").value || ""
        });
        const text = (res && res.text) || "";
        if (!text) { msgEl.textContent = "The server returned no text."; btn.disabled = false; return; }
        const first = main.querySelector(`[data-seg="${sectionId}"] textarea[data-field]`);
        if (first) {
          first.value = text;
          m.blocks[first.dataset.field] = text;
          save();
        }
        msgEl.textContent = (typeof res.balance === "number" ? `Drafted (${res.creditsCharged} credits, ${res.balance} left). ` : "Drafted. ")
          + "Read it and edit it before it leaves your hands.";
        if (typeof res.balance === "number" && state.user) { state.credits[state.user.email] = res.balance; save(); renderTopbar(); }
      } catch (err) {
        msgEl.textContent = err && err.status
          ? err.message
          : "The Verda server could not be reached, so nothing was drafted and nothing was charged.";
      }
      btn.disabled = false;
    }

    /* ---- photos ---- */
    function renderPhotos(sectionId) {
      const grid = main.querySelector(`[data-photos="${sectionId}"]`);
      if (!grid) return;
      const photos = sectionModel(sectionId).photos;
      grid.innerHTML = photos.map((p, i) => `<figure class="photo-card">
        <img src="${p.src}" alt="${esc(p.caption || "Site photograph")}" />
        <input class="photo-caption" data-caption="${i}" value="${esc(p.caption || "")}" placeholder="Caption — what this shows" />
        <button class="btn btn-ghost btn-sm" data-delphoto="${i}">Remove</button>
      </figure>`).join("");
      grid.querySelectorAll("[data-caption]").forEach(inp => inp.addEventListener("input", () => {
        photos[Number(inp.dataset.caption)].caption = inp.value;
      }));
      grid.querySelectorAll("[data-delphoto]").forEach(btn => btn.addEventListener("click", () => {
        photos.splice(Number(btn.dataset.delphoto), 1);
        renderPhotos(sectionId);
      }));
    }

    async function addFiles(sectionId, files) {
      const m = sectionModel(sectionId);
      const list = Array.from(files).filter(f => f.type.startsWith("image/"));
      if (!list.length) { alert("That doesn't look like an image file. Photos can be JPG, PNG, HEIC-converted or WebP."); return; }
      const room = MAX_PHOTOS_PER_SECTION - m.photos.length;
      if (room <= 0) { alert(`This section already has ${MAX_PHOTOS_PER_SECTION} photos. Remove one before adding another.`); return; }
      for (const f of list.slice(0, room)) {
        try {
          m.photos.push({ src: await compressImage(f, 1100, 0.72), caption: f.name.replace(/\.[^.]+$/, "") });
        } catch (e) { alert(`Couldn't read "${f.name}". Try saving it as a JPG or PNG first.`); }
      }
      if (list.length > room) alert(`Added ${room} photo(s) — this section is now full at ${MAX_PHOTOS_PER_SECTION}.`);
      renderPhotos(sectionId);
    }

    /* ---- wiring for a rendered section ---- */
    function wireSection(sec) {
      const form = main.querySelector(`.seg-form[data-seg="${sec.id}"]`);
      if (!form) return;
      const m = sectionModel(sec.id);

      form.querySelectorAll("[data-input]").forEach(el =>
        el.addEventListener("input", () => { m.inputs[el.dataset.input] = el.value; updateProgress(); }));
      form.querySelectorAll("[data-field]").forEach(el =>
        el.addEventListener("input", () => { m.blocks[el.dataset.field] = el.value; updateProgress(); }));

      const aiBtn = form.querySelector("[data-ai-draft]");
      if (aiBtn) {
        aiBtn.addEventListener("click", () =>
          draftSection(sec.id, aiBtn, form.querySelector(`[data-ai-msg="${sec.id}"]`)));
      }

      tablesFor(sec.id).forEach(t => {
        const wrap = form.querySelector(`[data-table="${t.id}"]`);
        const rows = tableRows(sec.id, t);
        wrap.querySelectorAll("[data-cell]").forEach(el => {
          el.addEventListener("input", () => {
            rows[Number(el.dataset.row)][el.dataset.cell] = el.value;
            recomputeCumulative(sec.id, t, wrap, Number(el.dataset.row));
            updateProgress();
          });
          // Charts refresh on commit (blur / select change), not per keystroke.
          el.addEventListener("change", () => refreshChart(sec.id, t));
        });
        wrap.querySelector("[data-addrow]").addEventListener("click", () => {
          rows.push({});
          rerenderTable(sec, t);
        });
        wrap.querySelectorAll("[data-delrow]").forEach(btn => btn.addEventListener("click", () => {
          rows.splice(Number(btn.dataset.delrow), 1);
          if (!rows.length) rows.push({});
          rerenderTable(sec, t);
        }));
      });

      const dz = form.querySelector("[data-drop]");
      const picker = form.querySelector("[data-file]");
      dz.addEventListener("click", () => picker.click());
      dz.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); picker.click(); } });
      picker.addEventListener("change", () => { addFiles(sec.id, picker.files); picker.value = ""; });
      ["dragenter", "dragover"].forEach(ev => dz.addEventListener(ev, (e) => {
        e.preventDefault(); e.stopPropagation(); dz.classList.add("dropzone-active");
      }));
      ["dragleave", "drop"].forEach(ev => dz.addEventListener(ev, (e) => {
        e.preventDefault(); e.stopPropagation(); dz.classList.remove("dropzone-active");
      }));
      dz.addEventListener("drop", (e) => { if (e.dataTransfer && e.dataTransfer.files) addFiles(sec.id, e.dataTransfer.files); });
      dz.addEventListener("paste", (e) => {
        const items = (e.clipboardData && e.clipboardData.files) || [];
        if (items.length) { e.preventDefault(); addFiles(sec.id, items); }
      });
      renderPhotos(sec.id);
    }

    function recomputeCumulative(sectionId, t, wrap, ri) {
      if (!t.carryForward) return;
      const cf = t.carryForward;
      const rows = tableRows(sectionId, t);
      const opening = priorCumulative(prior, sectionId, t, rows[ri][cf.labelKey]);
      if (opening === null) return;
      const total = roundQty(opening + (Number(rows[ri][cf.periodKey]) || 0));
      rows[ri][cf.cumulativeKey] = String(total);
      const cell = wrap.querySelector(`[data-cell="${cf.cumulativeKey}"][data-row="${ri}"]`);
      if (cell) cell.value = String(total);
    }

    function refreshChart(sectionId, t) {
      const slot = main.querySelector(`.seg-form[data-seg="${sectionId}"] [data-chart="${t.id}"]`);
      if (slot && t.chart) slot.innerHTML = renderChartBlock(t, tableRows(sectionId, t));
    }

    function rerenderTable(sec, t) {
      const wrap = main.querySelector(`.seg-form[data-seg="${sec.id}"] [data-table="${t.id}"]`);
      if (!wrap) return;
      wrap.outerHTML = tableHtml(sec.id, t);
      // Re-wire just this table.
      const fresh = main.querySelector(`.seg-form[data-seg="${sec.id}"] [data-table="${t.id}"]`);
      const rows = tableRows(sec.id, t);
      fresh.querySelectorAll("[data-cell]").forEach(el => {
        el.addEventListener("input", () => {
          rows[Number(el.dataset.row)][el.dataset.cell] = el.value;
          recomputeCumulative(sec.id, t, fresh, Number(el.dataset.row));
          updateProgress();
        });
        el.addEventListener("change", () => refreshChart(sec.id, t));
      });
      fresh.querySelector("[data-addrow]").addEventListener("click", () => { rows.push({}); rerenderTable(sec, t); });
      fresh.querySelectorAll("[data-delrow]").forEach(btn => btn.addEventListener("click", () => {
        rows.splice(Number(btn.dataset.delrow), 1);
        if (!rows.length) rows.push({});
        rerenderTable(sec, t);
      }));
      updateProgress();
    }

    /* ---- section list ---- */
    function checkedIds() {
      return Array.from(main.querySelectorAll(".seg-check:checked")).map(c => c.value);
    }

    function sectionHasData(id) {
      const m = model[id];
      if (!m) return false;
      if (Object.values(m.blocks).some(v => (v || "").trim())) return true;
      if (Object.values(m.inputs).some(v => (v || "").trim())) return true;
      if (m.photos.length) return true;
      return tablesFor(id).some(t => filledRows(id, t).length > 0);
    }

    function updateProgress() {
      const ids = checkedIds();
      const done = ids.filter(sectionHasData).length;
      const el = main.querySelector("#seg-progress");
      if (!el) return;
      el.textContent = ids.length
        ? `${done} of ${ids.length} selected section(s) have something in them. Empty sections are reported as "no change" — that is allowed, but say so deliberately.`
        : "No sections selected yet — tick the ones that apply to this client.";
      main.querySelectorAll(".seg-toggle").forEach(lab => {
        const id = lab.querySelector(".seg-check").value;
        lab.classList.toggle("seg-filled", sectionHasData(id));
      });
    }

    function renderSegForms() {
      const ids = checkedIds();
      const container = main.querySelector("#seg-forms");
      const chosen = segs.filter(s => ids.includes(s.id));
      container.innerHTML = chosen.length
        ? chosen.map(sectionHtml).join("")
        : `<p class="muted">Tick a section above and its tables appear here.</p>`;
      chosen.forEach(wireSection);
      updateProgress();
    }

    function renderSegToggles() {
      main.querySelector("#seg-toggles").innerHTML = segs.map(s =>
        `<label class="seg-toggle"><input type="checkbox" class="seg-check" value="${esc(s.id)}" checked />
          <span class="seg-toggle-label">${esc(s.label)}</span>
          <span class="muted small">${esc(s.hint || "")}</span></label>`).join("");
      main.querySelectorAll(".seg-check").forEach(cb => cb.addEventListener("change", renderSegForms));
      renderSegForms();
    }

    main.querySelector("#seg-all").addEventListener("click", () => {
      main.querySelectorAll(".seg-check").forEach(c => { c.checked = true; });
      renderSegForms();
    });
    main.querySelector("#seg-none").addEventListener("click", () => {
      main.querySelectorAll(".seg-check").forEach(c => { c.checked = false; });
      renderSegForms();
    });
    main.querySelector("#guided-toggle").addEventListener("change", (e) => {
      guided = e.target.checked;
      state.reportGuided = guided;
      save();
      renderSegForms();
    });

    refreshPrior();
    renderHeaderFields();
    renderSegToggles();
    main.querySelector("#rep-client").addEventListener("change", (e) => {
      const c = state.clients.find(x => x.name === e.target.value);
      if (c) setCurrentClient(c.id);
      refreshPrior();
      renderSegForms();
    });

    main.querySelector("#rep-standard").addEventListener("change", (e) => {
      standard = VERDA_SEED.reportStandards.find(s => s.id === e.target.value);
      segs = segsFor(standard);
      model = {};                 // a different format asks different questions
      refreshPrior();
      renderHeaderFields();
      renderSegToggles();
    });

    /* ---- past reports ---- */
    function refreshList() {
      main.querySelector("#reports-list").innerHTML = state.reports.slice().reverse().map(r => `
        <tr data-vdel-id="${esc(r.id)}"><td>${esc(r.clientName)}</td>
        <td>${statusBadge(esc(r.standardName || "Verda"), STANDARD_BADGE[r.standard] || "good")}</td>
        <td>${esc(r.period)}</td><td>${r.segments.length}</td><td>${r.photoCount || 0}</td><td>${r.date.slice(0, 10)}</td>
        <td class="row-actions">
          <button class="btn btn-ghost btn-sm" data-dl="${esc(r.id)}">.txt</button>
          <button class="btn btn-ghost btn-sm" data-dlhtml="${esc(r.id)}">Full report</button>${owes(r) ? `<small class="muted">${VERDA_SEED.creditCosts.reportDownload} credits, once</small>` : ""}
          ${syncable()
            ? (r.serverId
                ? `<button class="btn btn-ghost btn-sm" data-share="${esc(r.id)}" title="Issue a read-only link for a regulator or lender">Share link</button>${photosWaiting(r) ? `
                   <button class="btn btn-ghost btn-sm" data-keep="${esc(r.id)}">Send remaining photos</button>` : ""}`
                : `<button class="btn btn-ghost btn-sm" data-keep="${esc(r.id)}" title="Store this report and its photographs on the server">Keep on the server</button>`)
            : ""}
          ${removeBtn(r.clientName + " " + r.period)}
        </td></tr>`).join("") ||
        emptyState("documents", "No reports yet. Pick a format above, tick the sections that apply, and <strong>Generate</strong> — the tables and photographs come with it.", 7);
      const base = (r) => `${REPORT_FILE_PREFIX[r.standard] || "Verda-Reporting"}-${r.clientName.replace(/\s+/g, "_")}-${String(r.period).replace(/\s+/g, "_")}`;
      main.querySelectorAll("[data-dl]").forEach(btn => btn.addEventListener("click", () => {
        const r = state.reports.find(x => x.id === btn.dataset.dl);
        if (!payForReport(r)) return;
        downloadText(`${base(r)}.txt`, r.text);
        refreshList();
      }));
      main.querySelectorAll("[data-dlhtml]").forEach(btn => btn.addEventListener("click", () => {
        const r = state.reports.find(x => x.id === btn.dataset.dlhtml);
        if (!r.full) { alert("This report was generated before tables and photos were stored. Generate it again to get the full version."); return; }
        if (!payForReport(r)) return;
        downloadHtml(`${base(r)}.html`, buildReportHtml(r));
        refreshList();
      }));
      main.querySelectorAll("[data-keep]").forEach(btn => btn.addEventListener("click", async () => {
        const r = state.reports.find(x => x.id === btn.dataset.keep);
        const was = btn.textContent;
        btn.disabled = true; btn.textContent = "Uploading\u2026";
        try {
          const res = await pushReport(r);
          const photos = res.uploaded
            ? ` ${res.uploaded} photograph${res.uploaded === 1 ? "" : "s"} uploaded.`
            : "";
          const lost = res.failed ? ` ${res.failed} photograph(s) could not be uploaded — press Send remaining photos in the list when the connection is better.` : "";
          alert(`Revision ${res.revision} of the ${res.period} report is on the server.${photos}${lost}\n\nIt can now be shared with a regulator or a lender without giving them an account.`);
        } catch (err) {
          alert(err.needsSite
            ? `"${r.clientName}" has not reached the server yet. Press Sync now on the Credits screen, then try again.`
            : `The report could not be stored: ${err.message}`);
        } finally {
          btn.disabled = false; btn.textContent = was;
          refreshList();
        }
      }));
      main.querySelectorAll("[data-share]").forEach(btn => btn.addEventListener("click", () => {
        const r = state.reports.find(x => x.id === btn.dataset.share);
        if (payForReport(r)) { refreshList(); openShareModal(r); }
      }));
      wireRemove(main, "reports", r => `the ${r.standardName || "Verda"} report for ${r.clientName} (${r.period})`, () => {
        refreshList(); refreshPrior();
      });
    }
    refreshList();

    /* ---- generate ---- */
    main.querySelector("#gen-report").addEventListener("click", () => {
      const clientName = requireClient(main, "rep-client");
      if (!clientName) return;
      const client = state.clients.find(c => c.name === clientName) || { name: clientName };
      const period = main.querySelector("#rep-period").value.trim() || "Current period";
      const segments = checkedIds();
      if (!segments.length) { alert("Tick at least one section to include."); return; }
      if (!spendCredits(VERDA_SEED.creditCosts.aiDraft, "Verda Reporting AI draft")) return;

      const blocks = standard.blocks || DEFAULT_BLOCKS;
      const segmentData = {};
      let photoCount = 0;
      segments.forEach(id => {
        const m = sectionModel(id);
        const tables = {};
        tablesFor(id).forEach(t => {
          const rows = filledRows(id, t);
          if (rows.length) tables[t.id] = rows;
        });
        photoCount += m.photos.length;
        segmentData[id] = Object.assign({}, m.blocks, { inputs: m.inputs, tables, photos: m.photos });
      });
      const header = {};
      main.querySelectorAll("#rep-header-fields [data-header]").forEach(el => {
        if (el.value.trim()) header[el.dataset.header] = el.value.trim();
      });

      const text = VerdaAI.generateAIDraft({
        clientName: client.name, period, segments, segmentData,
        standardTitle: standard.title, segmentDefs: segs,
        blocks, header, headerDefs: standard.headerFields || [],
        tableDefs: VERDA_SEED.sectionTables
      });

      const rec = {
        id: uid("rep"), clientName: client.name, period, segments, text,
        standard: standard.id, standardName: standard.shortName,
        date: new Date().toISOString(), photoCount,
        full: { standardTitle: standard.title, header, headerDefs: standard.headerFields || [], blocks, segmentData,
                sectionLabels: Object.fromEntries(segs.map(s => [s.id, s.label])) }
      };
      state.reports.push(rec);
      try {
        localStorage.setItem(STORE_KEY, JSON.stringify(state));
      } catch (e) {
        // Photos are the only thing big enough to fill localStorage. Keep the
        // report, drop the stored copies, and say so rather than failing quietly.
        rec.full.segmentData = Object.fromEntries(Object.entries(rec.full.segmentData)
          .map(([k, v]) => [k, Object.assign({}, v, { photos: [] })]));
        save();
        alert("The report was generated and the download below includes your photos. Browser storage was full, so the saved copy in 'Past reports' keeps the tables and narrative but not the images.");
      }

      const preview = main.querySelector("#report-output");
      preview.innerHTML = card("Generated report", `
        <p class="muted small">Read it through before it leaves your hands. "Full report" keeps the tables, charts and photographs; ".txt" is the plain-text version.</p>
        <div class="modal-actions">
          <button class="btn btn-primary" id="dl-html">Download full report (.html)</button>
          <button class="btn btn-ghost" id="dl-now">Download .txt</button>
        </div>
        <div class="report-preview">${buildReportHtml(rec, true)}</div>`);
      preview.querySelector("#dl-now").addEventListener("click", () =>
        downloadText(`${REPORT_FILE_PREFIX[standard.id] || "Verda-Reporting"}-${client.name.replace(/\s+/g, "_")}.txt`, text));
      preview.querySelector("#dl-html").addEventListener("click", () =>
        downloadHtml(`${REPORT_FILE_PREFIX[standard.id] || "Verda-Reporting"}-${client.name.replace(/\s+/g, "_")}.html`,
          buildReportHtml(rec)));
      preview.scrollIntoView({ behavior: "smooth", block: "start" });
      renderTopbar();
      refreshList();
      refreshPrior();             // this report is now the carry-forward source
      updateProgress();

      /* With a server configured, offer to put it there now. The alternative —
         finding the button in the list later — is how a month's photographs
         end up living only in a browser cache. */
      if (syncable()) {
        const actions = preview.querySelector(".modal-actions");
        const keep = h(`<button class="btn btn-ghost" id="rep-keep">Keep on the server</button>`);
        actions.appendChild(keep);
        keep.addEventListener("click", async () => {
          keep.disabled = true; keep.textContent = "Uploading\u2026";
          try {
            const res = await pushReport(rec);
            keep.textContent = `On the server (revision ${res.revision})`;
            if (res.failed) keep.textContent += ` — ${res.failed} photo(s) failed`;
            refreshList();
          } catch (err) {
            keep.disabled = false; keep.textContent = "Keep on the server";
            alert(err.needsSite
              ? `"${client.name}" has not reached the server yet. Press Sync now on the Credits screen, then try again.`
              : `The report could not be stored: ${err.message}`);
          }
        });
      }
    });
  }

  // The report as a document: narrative, the tables as tables, the charts as
  // charts, and the photographs. Used for the on-screen preview (inline) and
  // for the downloadable standalone file.
  function buildReportHtml(rec, inline) {
    const f = rec.full;
    if (!f) return `<pre class="report-pre">${esc(rec.text)}</pre>`;
    const defsFor = (id) => VERDA_SEED.sectionTables[id] || [];
    const body = rec.segments.map(id => {
      const d = f.segmentData[id] || {};
      const label = (f.sectionLabels || {})[id] || id;
      const figures = Object.entries(d.inputs || {}).filter(([, v]) => String(v).trim());
      const tables = defsFor(id).map(t => {
        const rows = (d.tables || {})[t.id];
        if (!rows || !rows.length) return "";
        const head = t.columns.map(c => `<th>${esc(c.label)}${c.unit ? ` (${esc(c.unit)})` : ""}</th>`).join("");
        const tb = rows.map(r => `<tr>${t.columns.map(c => `<td>${esc(r[c.key] == null ? "" : String(r[c.key]))}</td>`).join("")}</tr>`).join("");
        return `<h4>${esc(t.title)}</h4>
          <div class="table-scroll"><table class="table"><thead><tr>${head}</tr></thead><tbody>${tb}</tbody></table></div>
          ${t.chart ? renderChartBlock(t, rows) : ""}`;
      }).join("");
      const narrative = (f.blocks || DEFAULT_BLOCKS).map(b => {
        const v = (d[b.key] || "").trim();
        return v ? `<h4>${esc(b.label)}</h4><p>${esc(v).replace(/\n/g, "<br/>")}</p>` : "";
      }).join("") || `<p class="muted">No change to report for this period.</p>`;
      const photos = (d.photos || []).length ? `<h4>Photographs</h4><div class="photo-grid report-photos">
        ${d.photos.map(p => `<figure class="photo-card"><img src="${p.src}" alt="${esc(p.caption || "Site photograph")}"/>
          <figcaption>${esc(p.caption || "")}</figcaption></figure>`).join("")}</div>` : "";
      return `<section class="report-section"><h3>${esc(label)}</h3>
        ${figures.length ? `<table class="table kv-table"><tbody>${figures.map(([k, v]) =>
          `<tr><th>${esc(labelForInput(id, k))}</th><td>${esc(String(v))}</td></tr>`).join("")}</tbody></table>` : ""}
        ${tables}${narrative}${photos}</section>`;
    }).join("");
    const extra = (f.headerDefs || []).filter(x => (f.header || {})[x.key])
      .map(x => `<tr><th>${esc(x.label)}</th><td>${esc(f.header[x.key])}</td></tr>`).join("");
    const doc = `<header class="report-head">
        <h1>${esc(f.standardTitle)}</h1>
        <table class="table kv-table"><tbody>
          ${extra}
          <tr><th>Client</th><td>${esc(rec.clientName)}</td></tr>
          <tr><th>Reporting period</th><td>${esc(rec.period)}</td></tr>
          <tr><th>Generated</th><td>${rec.date.slice(0, 10)}</td></tr>
        </tbody></table>
      </header>${body}`;
    return inline ? `<div class="report-doc">${doc}</div>` : doc;
  }

  function labelForInput(sectionId, key) {
    const all = [...VERDA_SEED.reportSegments, ...VERDA_SEED.ifcStandards, ...VERDA_SEED.essrSections];
    const sec = all.find(s => s.id === sectionId);
    const f = sec && (sec.fields || []).find(x => x.key === key);
    return f ? f.label + (f.unit ? ` (${f.unit})` : "") : key;
  }

  // Standalone HTML file: the report plus just enough CSS to print cleanly.
  function downloadHtml(filename, inner) {
    const css = `
      body{font:14px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;color:#16241c;max-width:900px;margin:0 auto;padding:32px 24px}
      h1{font-size:1.5rem;margin:0 0 16px}h3{margin:32px 0 6px;border-bottom:2px solid #dde7e0;padding-bottom:6px}
      h4{margin:18px 0 4px;font-size:.95rem}h5{margin:10px 0 4px}
      table{width:100%;border-collapse:collapse;margin:8px 0 14px}
      th,td{text-align:left;padding:7px 9px;font-size:.85rem;border-bottom:1px solid #e6ece8;vertical-align:top}
      thead th{background:#f4f7f4;font-size:.74rem;text-transform:uppercase;letter-spacing:.03em}
      .kv-table th{width:34%}.muted{color:#5b6b61}.small{font-size:.82rem}
      .table-scroll{overflow-x:auto}
      .chart{width:100%;max-width:560px;height:auto;display:block;margin:6px 0}
      .chart-axis{stroke:#dde7e0}.chart-value{font-size:13px;font-weight:700;text-anchor:middle;fill:#16241c}
      .chart-label{font-size:12px;text-anchor:middle;fill:#5b6b61}
      .chart-title{font-weight:700;font-size:.88rem;margin:12px 0 2px}
      .chart-figure{margin:0}.chart-legend{display:flex;gap:14px;flex-wrap:wrap;font-size:.8rem;color:#5b6b61;margin:2px 0 6px}
      .chart-legend i{display:inline-block;width:10px;height:10px;border-radius:2px;margin-right:5px}
      .chart-table summary{cursor:pointer;font-size:.82rem;color:#5b6b61}
      .photo-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:14px}
      .photo-card{margin:0}.photo-card img{width:100%;border-radius:8px;display:block}
      .photo-card figcaption{font-size:.8rem;color:#5b6b61;margin-top:4px}
      :root{--chart-1:#2a78d6;--chart-2:#eb6834;--chart-3:#1baf7a;--chart-good:#0ca30c;--chart-warning:#fab219;--chart-serious:#ec835a;--chart-critical:#d03b3b}
      @media print{body{max-width:none}h3{page-break-after:avoid}.report-section{page-break-inside:avoid}}`;
    const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"/>
      <meta name="viewport" content="width=device-width,initial-scale=1"/>
      <title>${esc(filename.replace(/\.html$/, ""))}</title><style>${css}</style></head><body>${inner}</body></html>`;
    return saveFile(filename, html, "text/html");
  }

  /* ==================== ToR & ESIA DOCUMENT BUILDER ====================
     The Terms of Reference and the ESIA are two different documents written
     at two different times: the ToR scopes what the study must do and is
     approved before any fieldwork starts; the ESIA reports what the study
     found. They share a builder but never a screen.

     Both take the same structured input as Verda Reporting — tables, figures,
     photographs — plus coordinate tables, because an ESIA whose sampling
     points and receptors have no coordinates cannot be verified or
     re-measured, which is most of what a baseline is for. */

  const DOC_TYPES = {
    tor: {
      key: "tor",
      title: "Terms of Reference (ToR)",
      lead: "The scoping document: what the ESIA must cover, who does it, by when and to what standard. Written and approved before fieldwork starts.",
      sectionsKey: "torSections",
      docTitle: "TERMS OF REFERENCE — ENVIRONMENTAL & SOCIAL IMPACT ASSESSMENT",
      filePrefix: "ToR",
      blocks: [{ key: "notes", label: "Content for this section" }]
    },
    esia: {
      key: "esia",
      title: "ESIA Report",
      lead: "The assessment itself: baseline, impacts, alternatives, the ESMP and the monitoring plan — reported against the ToR that scoped it.",
      sectionsKey: "esiaSections",
      docTitle: "ENVIRONMENTAL & SOCIAL IMPACT ASSESSMENT REPORT",
      filePrefix: "ESIA",
      blocks: [{ key: "notes", label: "Content for this section" }]
    }
  };

  const isCoordTable = (t) => !!t.map;
  const validLat = (v) => Number.isFinite(Number(v)) && Math.abs(Number(v)) <= 90;
  const validLng = (v) => Number.isFinite(Number(v)) && Math.abs(Number(v)) <= 180;

  /* A coordinate plot drawn from the points themselves — no tiles, no network.
     The Esri basemap is better when it loads, but a plot that disappears
     without a connection is useless on the sites this is built for. */
  function coordPlot(points, title) {
    const pts = points.filter(p => validLat(p.lat) && validLng(p.lng))
      .map(p => ({ lat: Number(p.lat), lng: Number(p.lng), label: p.label || "" }));
    if (!pts.length) return `<p class="muted small">Add a latitude and longitude and the points appear here.</p>`;
    const W = 560, H = 300, pad = 34;
    const lats = pts.map(p => p.lat), lngs = pts.map(p => p.lng);
    // A single point, or a row of points, still needs a box to sit in.
    const span = (arr) => {
      const lo = Math.min(...arr), hi = Math.max(...arr);
      const d = hi - lo;
      const m = d < 0.0005 ? 0.002 : d * 0.15;
      return [lo - m, hi + m];
    };
    const [y0, y1] = span(lats), [x0, x1] = span(lngs);
    const px = (lng) => pad + ((lng - x0) / (x1 - x0)) * (W - 2 * pad);
    const py = (lat) => H - pad - ((lat - y0) / (y1 - y0)) * (H - 2 * pad);
    const marks = pts.map((p, i) => `
      <g><title>${esc(p.label)}: ${p.lat.toFixed(5)}, ${p.lng.toFixed(5)}</title>
        <circle cx="${px(p.lng).toFixed(1)}" cy="${py(p.lat).toFixed(1)}" r="6"
          style="fill:var(--chart-1)" stroke="var(--surface)" stroke-width="2"/>
        <text x="${px(p.lng).toFixed(1)}" y="${(py(p.lat) - 11).toFixed(1)}" class="chart-value">${esc(shortLabel(p.label))}</text>
      </g>`).join("");
    const table = `<details class="chart-table"><summary>View coordinates</summary>
      <div class="table-scroll"><table class="table"><thead><tr><th>Point</th><th class="num">Latitude</th><th class="num">Longitude</th></tr></thead>
      <tbody>${pts.map(p => `<tr><td>${esc(p.label || "—")}</td><td class="num">${p.lat.toFixed(6)}</td><td class="num">${p.lng.toFixed(6)}</td></tr>`).join("")}</tbody>
      </table></div></details>`;
    return `<figure class="chart-figure">
      <figcaption class="chart-title">${esc(title)} — ${pts.length} point${pts.length === 1 ? "" : "s"}</figcaption>
      <svg class="chart coord-plot" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(title)}">
        <rect x="${pad}" y="${pad}" width="${W - 2 * pad}" height="${H - 2 * pad}" class="coord-frame"/>
        <text x="${pad}" y="${H - 12}" class="chart-label" text-anchor="start">${x0.toFixed(4)}°E</text>
        <text x="${W - pad}" y="${H - 12}" class="chart-label" text-anchor="end">${x1.toFixed(4)}°E</text>
        <text x="${pad - 6}" y="${H - pad}" class="chart-label" text-anchor="end">${y0.toFixed(4)}°N</text>
        <text x="${pad - 6}" y="${pad + 4}" class="chart-label" text-anchor="end">${y1.toFixed(4)}°N</text>
        ${marks}
      </svg>${table}</figure>`;
  }

  /* Capture a coordinate: from the map if tiles load, from the device's own
     GPS, from the client's saved site location, or typed in. All four exist
     because on a remote site at least one of them will not. */
  function openCoordPicker(onPick) {
    const client = currentClient();
    const overlay = h(`<div class="modal-overlay"><div class="modal modal-wide">
      <h2>Capture a coordinate</h2>
      <p class="muted small">Click the map to drop a point, use this device's GPS, take the site's saved location, or type the figures in.</p>
      <div id="pick-map" class="pick-map"></div>
      <div class="form-row">
        <label>Latitude<input id="pick-lat" type="number" step="any" placeholder="e.g. -12.8024" /></label>
        <label>Longitude<input id="pick-lng" type="number" step="any" placeholder="e.g. 28.2132" /></label>
      </div>
      <p class="muted small" id="pick-status"></p>
      <div class="modal-actions">
        <button type="button" class="btn btn-ghost" id="pick-gps">Use this device's GPS</button>
        ${client && client.lat && client.lng ? `<button type="button" class="btn btn-ghost" id="pick-site">Use ${esc(client.name)}'s saved location</button>` : ""}
        <button type="button" class="btn btn-ghost" id="pick-cancel">Cancel</button>
        <button type="button" class="btn btn-primary" id="pick-ok">Use this coordinate</button>
      </div>
    </div></div>`);
    document.body.appendChild(overlay);
    const latIn = overlay.querySelector("#pick-lat"), lngIn = overlay.querySelector("#pick-lng");
    const status = overlay.querySelector("#pick-status");
    const close = () => overlay.remove();

    let marker = null, pickMap = null;
    const drawMap = () => {
      const start = (client && client.lat && client.lng) ? [client.lat, client.lng] : [0.3476, 32.5825];
      pickMap = L.map("pick-map").setView(start, client && client.lat ? 13 : 6);
      L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}",
        { attribution: "Tiles © Esri", maxZoom: 16 }).addTo(pickMap);
      pickMap.on("click", (e) => {
        latIn.value = e.latlng.lat.toFixed(6);
        lngIn.value = e.latlng.lng.toFixed(6);
        if (marker) marker.remove();
        marker = L.marker(e.latlng).addTo(pickMap);
        status.textContent = "Point taken from the map.";
      });
    };
    if (typeof L !== "undefined") VerdaLegal.gate(overlay.querySelector("#pick-map"), "Esri", drawMap);
    else {
      overlay.querySelector("#pick-map").innerHTML =
        `<div class="pick-map-fallback">Map tiles are unavailable offline or behind a restricted network.
          Use the GPS button, the site's saved location, or type the coordinate below — all of which work without a connection.</div>`;
    }

    overlay.querySelector("#pick-gps").addEventListener("click", () => {
      if (!navigator.geolocation) { status.textContent = "This browser does not offer location access."; return; }
      status.textContent = "Asking this device for its location…";
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          latIn.value = pos.coords.latitude.toFixed(6);
          lngIn.value = pos.coords.longitude.toFixed(6);
          status.textContent = `Taken from GPS, accurate to about ${Math.round(pos.coords.accuracy)} m.`;
          if (pickMap) { pickMap.setView([pos.coords.latitude, pos.coords.longitude], 15);
            if (marker) marker.remove(); marker = L.marker([pos.coords.latitude, pos.coords.longitude]).addTo(pickMap); }
        },
        (err) => { status.textContent = "Location refused or unavailable — type the coordinate instead. (" + err.message + ")"; },
        { enableHighAccuracy: true, timeout: 10000 });
    });
    const siteBtn = overlay.querySelector("#pick-site");
    if (siteBtn) siteBtn.addEventListener("click", () => {
      latIn.value = client.lat; lngIn.value = client.lng;
      status.textContent = `Taken from ${client.name}'s saved site location.`;
    });
    overlay.querySelector("#pick-cancel").addEventListener("click", close);
    overlay.addEventListener("click", (e) => { if (e.target === overlay) close(); });
    overlay.querySelector("#pick-ok").addEventListener("click", () => {
      const lat = latIn.value, lng = lngIn.value;
      if (!validLat(lat) || !validLng(lng)) {
        status.textContent = "Latitude must be between -90 and 90, longitude between -180 and 180.";
        return;
      }
      onPick(Number(lat).toFixed(6), Number(lng).toFixed(6));
      close();
    });
  }

  function renderTor(main) { renderDocument(main, DOC_TYPES.tor); }
  function renderEsia(main) { renderDocument(main, DOC_TYPES.esia); }

  function renderDocument(main, doc) {
    const S = VERDA_SEED;
    const sections = S[doc.sectionsKey];
    const tablesFor = (id) => S.sectionTables[id] || [];
    let guided = state.reportGuided !== false;
    const store = state.docs[doc.key] || (state.docs[doc.key] = {});

    function secModel(id) {
      if (!store[id]) store[id] = { blocks: {}, tables: {}, photos: [] };
      return store[id];
    }
    function tableRows(sectionId, t) {
      const m = secModel(sectionId);
      if (!m.tables[t.id]) m.tables[t.id] = (t.starterRows || []).map(r => Object.assign({}, r));
      if (!m.tables[t.id].length) m.tables[t.id] = [{}];
      return m.tables[t.id];
    }

    main.appendChild(h(`
      <section>
        <div class="page-header">
          <div class="page-header-text">
            <h1>${esc(doc.title)}</h1>
            <p class="muted">${esc(doc.lead)}</p>
          </div>
        </div>
        <div class="card doc-switch">
          <span class="muted small">These are two separate documents:</span>
          <a class="btn ${doc.key === "tor" ? "btn-primary" : "btn-ghost"}" href="#/tor">Terms of Reference</a>
          <a class="btn ${doc.key === "esia" ? "btn-primary" : "btn-ghost"}" href="#/esia">ESIA Report</a>
          <span class="muted small">${doc.key === "tor"
            ? "The ToR comes first and is usually approved by the regulator before fieldwork begins."
            : "Write the ESIA against the approved ToR — reviewers check the two against each other."}</span>
        </div>

        <div class="card">
          <div class="form-row">
            <label>Project name<input id="doc-project" value="${esc(store.__project || "")}" placeholder="e.g. Kabaale 40 MW Solar Plant" /></label>
            <label>Client / site<select id="doc-client">${clientOptions()}</select></label>
            <label>Prepared by<input id="doc-author" value="${esc(store.__author || "")}" placeholder="Lead consultant or firm" /></label>
            <label>Reference<input id="doc-ref" value="${esc(store.__ref || "")}" placeholder="Document reference" /></label>
          </div>
          <label class="switch"><input type="checkbox" id="doc-guided" ${guided ? "checked" : ""} />
            <span>Guided mode — what each section is for, how to fill it, and example wording</span></label>
        </div>

        <div class="card">
          <h3>Sections</h3>
          <p class="muted small" id="doc-progress"></p>
          <div class="seg-toggle-actions">
            <button class="btn btn-ghost btn-sm" id="doc-all">Select all</button>
            <button class="btn btn-ghost btn-sm" id="doc-none">Clear all</button>
          </div>
          <div id="doc-toggles"></div>
        </div>

        <div id="doc-forms"></div>

        <div class="card">
          <button class="btn btn-primary" id="doc-draft">Generate draft with AI Assist (${S.creditCosts.aiDraft} credits)</button>
          <button class="btn" id="doc-submit">Submit for processing (${S.creditCosts.esiaSubmit} credits)</button>
          <p class="muted small">Drafting turns what you entered into prose. Submission is a demo queue — connect a backend to route it to a reviewer.</p>
        </div>
        <div id="doc-output"></div>

        <div class="card">
          <h3>Saved ${esc(doc.filePrefix)} documents</h3>
          <div class="table-scroll">
            <table class="table"><thead><tr><th>Project</th><th>Client</th><th>Sections</th><th>Points</th><th>Photos</th><th>Generated</th><th></th></tr></thead>
            <tbody id="doc-list"></tbody></table>
          </div>
        </div>
      </section>
    `));

    /* ---------- one table ---------- */
    function tableHtml(sectionId, t) {
      const rows = tableRows(sectionId, t);
      const head = t.columns.map(c => `<th>${esc(c.label)}${c.unit ? ` <span class="muted">(${esc(c.unit)})</span>` : ""}</th>`).join("");
      const body = rows.map((row, ri) => `<tr>${t.columns.map(c => {
        const v = row[c.key] == null ? "" : String(row[c.key]);
        if (c.type === "select") {
          return `<td><select data-cell="${esc(c.key)}" data-row="${ri}"><option value="">—</option>${
            c.options.map(o => `<option ${o === v ? "selected" : ""}>${esc(o)}</option>`).join("")}</select></td>`;
        }
        if (c.type === "coord") {
          const bad = v !== "" && !(c.key === "lat" ? validLat(v) : validLng(v));
          return `<td><input type="number" step="any" class="coord-cell${bad ? " cell-invalid" : ""}"
            data-cell="${esc(c.key)}" data-row="${ri}" value="${esc(v)}" /></td>`;
        }
        const type = c.type === "number" ? "number" : c.type === "date" ? "date" : "text";
        return `<td><input type="${type}" data-cell="${esc(c.key)}" data-row="${ri}" value="${esc(v)}" /></td>`;
      }).join("")}${isCoordTable(t)
        ? `<td class="row-actions"><button class="btn btn-ghost btn-sm" data-pick="${ri}" title="Capture from the map or GPS">📍 Map</button></td>` : ""}
        <td class="row-actions"><button class="btn btn-ghost btn-sm" data-delrow="${ri}" aria-label="Remove row ${ri + 1}">✕</button></td></tr>`).join("");
      return `<div class="report-table" data-table="${esc(t.id)}">
        <div class="report-table-head"><h5>${esc(t.title)}</h5>
          ${t.hint ? `<p class="muted small">${esc(t.hint)}</p>` : ""}</div>
        <div class="table-scroll"><table class="table entry-table"><thead><tr>${head}${isCoordTable(t) ? "<th></th>" : ""}<th></th></tr></thead>
        <tbody>${body}</tbody></table></div>
        <button class="btn btn-ghost btn-sm" data-addrow="${esc(t.id)}">+ Add row</button>
        <div class="chart-slot" data-chart="${esc(t.id)}">${chartFor(t, rows)}</div>
      </div>`;
    }
    const chartFor = (t, rows) => isCoordTable(t)
      ? coordPlot(rows.map(r => ({ lat: r.lat, lng: r.lng, label: r[t.columns[0].key] })), t.title)
      : (t.chart ? renderChartBlock(t, rows) : "");

    /* ---------- one section ---------- */
    function sectionHtml(sec) {
      const m = secModel(sec.id);
      const guide = S.sectionGuide[sec.id];
      const guideHtml = (guided && guide) ? `<div class="guide-box">
        <p><strong>What this section is for.</strong> ${esc(guide.what)}</p>
        <p><strong>How to fill it.</strong> ${esc(guide.how)}</p>
        <details><summary>Example wording</summary><p class="guide-example">${esc(guide.example)}</p>
          <p class="muted small">Guidance only — describe this project, not the example.</p></details>
      </div>` : "";
      return `<div class="card seg-form" data-seg="${esc(sec.id)}">
        <h4>${esc(sec.title)}</h4>
        ${sec.hint ? `<p class="muted small">${esc(sec.hint)}</p>` : ""}
        ${guideHtml}
        ${tablesFor(sec.id).map(t => tableHtml(sec.id, t)).join("")}
        <h5>Narrative</h5>
        ${doc.blocks.map(b => `<label>${esc(b.label)}<textarea data-field="${esc(b.key)}" rows="4"
          placeholder="Write this section in your own words.">${esc(m.blocks[b.key] || "")}</textarea></label>`).join("")}
        <h5>Figures &amp; photographs</h5>
        <div class="dropzone" data-drop="${esc(sec.id)}" tabindex="0" role="button" aria-label="Add images for ${esc(sec.title)}">
          <p><strong>Drag images here</strong> — or click to choose, or paste.</p>
          <p class="muted small">Site photos, maps, layout drawings, survey figures. Up to ${MAX_PHOTOS_PER_SECTION} per section, resized in your browser and stored on this device only.</p>
          <input type="file" accept="image/*" multiple hidden data-file="${esc(sec.id)}" />
        </div>
        <div class="photo-grid" data-photos="${esc(sec.id)}"></div>
      </div>`;
    }

    /* ---------- photos ---------- */
    function renderPhotos(sectionId) {
      const grid = main.querySelector(`[data-photos="${sectionId}"]`);
      if (!grid) return;
      const photos = secModel(sectionId).photos;
      grid.innerHTML = photos.map((p, i) => `<figure class="photo-card">
        <img src="${p.src}" alt="${esc(p.caption || "Figure")}" />
        <input class="photo-caption" data-caption="${i}" value="${esc(p.caption || "")}" placeholder="Figure caption" />
        <button class="btn btn-ghost btn-sm" data-delphoto="${i}">Remove</button></figure>`).join("");
      grid.querySelectorAll("[data-caption]").forEach(inp => inp.addEventListener("input",
        () => { photos[Number(inp.dataset.caption)].caption = inp.value; save(); }));
      grid.querySelectorAll("[data-delphoto]").forEach(btn => btn.addEventListener("click", () => {
        photos.splice(Number(btn.dataset.delphoto), 1); save(); renderPhotos(sectionId); updateProgress();
      }));
    }
    async function addFiles(sectionId, files) {
      const m = secModel(sectionId);
      const list = Array.from(files).filter(f => f.type.startsWith("image/"));
      if (!list.length) { alert("That doesn't look like an image file."); return; }
      const room = MAX_PHOTOS_PER_SECTION - m.photos.length;
      if (room <= 0) { alert(`This section already holds ${MAX_PHOTOS_PER_SECTION} images.`); return; }
      for (const f of list.slice(0, room)) {
        try { m.photos.push({ src: await compressImage(f, 1100, 0.72), caption: f.name.replace(/\.[^.]+$/, "") }); }
        catch (e) { alert(`Couldn't read "${f.name}".`); }
      }
      saveQuietly(); renderPhotos(sectionId); updateProgress();
    }
    // Images are the only thing big enough to fill browser storage; the work
    // must survive a failed save rather than disappear with it.
    function saveQuietly() {
      try { localStorage.setItem(STORE_KEY, JSON.stringify(state)); }
      catch (e) { alert("Browser storage is full. Your work is still on screen and will generate and download, but it may not be saved between visits — remove some images or download the document now."); }
    }

    /* ---------- wiring ---------- */
    function wireTable(sec, t, wrap) {
      const rows = tableRows(sec.id, t);
      wrap.querySelectorAll("[data-cell]").forEach(el => {
        el.addEventListener("input", () => {
          rows[Number(el.dataset.row)][el.dataset.cell] = el.value;
          if (el.classList.contains("coord-cell")) {
            const ok = el.dataset.cell === "lat" ? validLat(el.value) : validLng(el.value);
            el.classList.toggle("cell-invalid", el.value !== "" && !ok);
          }
          updateProgress(); saveQuietly();
        });
        el.addEventListener("change", () => refreshChart(sec, t));
      });
      wrap.querySelector("[data-addrow]").addEventListener("click", () => { rows.push({}); rerender(sec, t); });
      wrap.querySelectorAll("[data-delrow]").forEach(b => b.addEventListener("click", () => {
        rows.splice(Number(b.dataset.delrow), 1);
        if (!rows.length) rows.push({});
        rerender(sec, t);
      }));
      wrap.querySelectorAll("[data-pick]").forEach(b => b.addEventListener("click", () => {
        const ri = Number(b.dataset.pick);
        openCoordPicker((lat, lng) => {
          rows[ri].lat = lat; rows[ri].lng = lng;
          rerender(sec, t); saveQuietly();
        });
      }));
    }
    function refreshChart(sec, t) {
      const slot = main.querySelector(`.seg-form[data-seg="${sec.id}"] [data-chart="${t.id}"]`);
      if (slot) slot.innerHTML = chartFor(t, tableRows(sec.id, t));
    }
    function rerender(sec, t) {
      const wrap = main.querySelector(`.seg-form[data-seg="${sec.id}"] [data-table="${t.id}"]`);
      if (!wrap) return;
      wrap.outerHTML = tableHtml(sec.id, t);
      wireTable(sec, t, main.querySelector(`.seg-form[data-seg="${sec.id}"] [data-table="${t.id}"]`));
      updateProgress();
    }
    function wireSection(sec) {
      const form = main.querySelector(`.seg-form[data-seg="${sec.id}"]`);
      if (!form) return;
      const m = secModel(sec.id);
      form.querySelectorAll("[data-field]").forEach(el => el.addEventListener("input", () => {
        m.blocks[el.dataset.field] = el.value; updateProgress(); saveQuietly();
      }));
      tablesFor(sec.id).forEach(t => wireTable(sec, t, form.querySelector(`[data-table="${t.id}"]`)));
      const dz = form.querySelector("[data-drop]"), picker = form.querySelector("[data-file]");
      dz.addEventListener("click", () => picker.click());
      dz.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); picker.click(); } });
      picker.addEventListener("change", () => { addFiles(sec.id, picker.files); picker.value = ""; });
      ["dragenter", "dragover"].forEach(ev => dz.addEventListener(ev, (e) => { e.preventDefault(); e.stopPropagation(); dz.classList.add("dropzone-active"); }));
      ["dragleave", "drop"].forEach(ev => dz.addEventListener(ev, (e) => { e.preventDefault(); e.stopPropagation(); dz.classList.remove("dropzone-active"); }));
      dz.addEventListener("drop", (e) => { if (e.dataTransfer && e.dataTransfer.files) addFiles(sec.id, e.dataTransfer.files); });
      dz.addEventListener("paste", (e) => { const f = e.clipboardData && e.clipboardData.files; if (f && f.length) { e.preventDefault(); addFiles(sec.id, f); } });
      renderPhotos(sec.id);
    }

    const checkedIds = () => Array.from(main.querySelectorAll(".seg-check:checked")).map(c => c.value);
    function hasData(id) {
      const m = store[id];
      if (!m) return false;
      if (Object.values(m.blocks).some(v => (v || "").trim())) return true;
      if (m.photos.length) return true;
      return Object.values(m.tables).some(rows => rows.some(r => Object.values(r).some(v => (v || "").toString().trim())));
    }
    function countPoints() {
      let n = 0;
      sections.forEach(sec => tablesFor(sec.id).filter(isCoordTable).forEach(t => {
        ((store[sec.id] || {}).tables || {})[t.id]?.forEach(r => { if (validLat(r.lat) && validLng(r.lng)) n++; });
      }));
      return n;
    }
    function updateProgress() {
      const ids = checkedIds(), done = ids.filter(hasData).length, pts = countPoints();
      const el = main.querySelector("#doc-progress");
      if (el) el.textContent = ids.length
        ? `${done} of ${ids.length} selected section(s) have content · ${pts} coordinate${pts === 1 ? "" : "s"} captured.`
        : "No sections selected — tick the ones this document needs.";
      main.querySelectorAll(".seg-toggle").forEach(lab =>
        lab.classList.toggle("seg-filled", hasData(lab.querySelector(".seg-check").value)));
    }

    function renderForms() {
      const ids = checkedIds();
      const chosen = sections.filter(s => ids.includes(s.id));
      main.querySelector("#doc-forms").innerHTML = chosen.length
        ? chosen.map(sectionHtml).join("")
        : `<p class="muted">Tick a section above and its tables appear here.</p>`;
      chosen.forEach(wireSection);
      updateProgress();
    }
    function renderToggles() {
      main.querySelector("#doc-toggles").innerHTML = sections.map(s =>
        `<label class="seg-toggle"><input type="checkbox" class="seg-check" value="${esc(s.id)}" checked />
          <span class="seg-toggle-label">${esc(s.title)}</span>
          <span class="muted small">${esc(s.hint || "")}</span></label>`).join("");
      main.querySelectorAll(".seg-check").forEach(cb => cb.addEventListener("change", renderForms));
      renderForms();
    }
    renderToggles();

    ["project", "author", "ref"].forEach(k => main.querySelector(`#doc-${k}`).addEventListener("input", (e) => {
      store["__" + k] = e.target.value; saveQuietly();
    }));
    main.querySelector("#doc-client").addEventListener("change", (e) => setCurrentClient(e.target.value));
    main.querySelector("#doc-all").addEventListener("click", () => {
      main.querySelectorAll(".seg-check").forEach(c => { c.checked = true; }); renderForms();
    });
    main.querySelector("#doc-none").addEventListener("click", () => {
      main.querySelectorAll(".seg-check").forEach(c => { c.checked = false; }); renderForms();
    });
    main.querySelector("#doc-guided").addEventListener("change", (e) => {
      guided = e.target.checked; state.reportGuided = guided; save(); renderForms();
    });

    /* ---------- collect, draft, submit ---------- */
    function collect() {
      const ids = checkedIds();
      const out = { sections: [], photoCount: 0, points: countPoints() };
      ids.forEach(id => {
        const sec = sections.find(s => s.id === id);
        const m = secModel(id);
        const tables = {};
        tablesFor(id).forEach(t => {
          const rows = (m.tables[t.id] || []).filter(r => Object.values(r).some(v => (v || "").toString().trim()));
          if (rows.length) tables[t.id] = rows;
        });
        out.photoCount += m.photos.length;
        out.sections.push({ id, title: sec.title, text: m.blocks.notes || "", tables, photos: m.photos });
      });
      return out;
    }
    function meta() {
      return {
        project: main.querySelector("#doc-project").value.trim() || "Untitled project",
        client: main.querySelector("#doc-client").value,
        author: main.querySelector("#doc-author").value.trim(),
        ref: main.querySelector("#doc-ref").value.trim()
      };
    }

    function refreshList() {
      const rows = state.docRecords.filter(r => r.kind === doc.key);
      main.querySelector("#doc-list").innerHTML = rows.slice().reverse().map(r => `
        <tr><td>${esc(r.project)}</td><td>${esc(r.client)}</td><td>${r.sectionCount}</td>
        <td>${r.points || 0}</td><td>${r.photoCount || 0}</td><td>${r.date.slice(0, 10)}</td>
        <td class="row-actions">
          <button class="btn btn-ghost btn-sm" data-txt="${esc(r.id)}">.txt</button>
          <button class="btn btn-ghost btn-sm" data-html="${esc(r.id)}">Full document</button>
          ${r.status ? statusBadge(r.status, "warning") : ""}</td></tr>`).join("") ||
        emptyState("documents", "Nothing generated yet. Fill the sections that apply and Verda assembles the document.", 7);
      main.querySelectorAll("[data-txt]").forEach(b => b.addEventListener("click", () => {
        const r = state.docRecords.find(x => x.id === b.dataset.txt);
        downloadText(`${doc.filePrefix}-${r.project.replace(/[^\w]+/g, "_")}.txt`, r.text);
      }));
      main.querySelectorAll("[data-html]").forEach(b => b.addEventListener("click", () => {
        const r = state.docRecords.find(x => x.id === b.dataset.html);
        downloadHtml(`${doc.filePrefix}-${r.project.replace(/[^\w]+/g, "_")}.html`, docHtml(doc, r));
      }));
    }
    refreshList();

    main.querySelector("#doc-draft").addEventListener("click", () => {
      const data = collect();
      if (!data.sections.length) { alert("Tick at least one section."); return; }
      if (!requireClient(main, "doc-client")) return;
      if (!spendCredits(S.creditCosts.aiDraft, `${doc.filePrefix} draft`)) return;
      const m = meta();
      const text = VerdaAI.generateEsiaDraft({
        projectName: m.project, docTitle: doc.docTitle, meta: m,
        sections: data.sections, tableDefs: S.sectionTables
      });
      const rec = Object.assign({
        id: uid("doc"), kind: doc.key, text, date: new Date().toISOString(),
        sectionCount: data.sections.length, photoCount: data.photoCount, points: data.points,
        full: { docTitle: doc.docTitle, meta: m, sections: data.sections }
      }, m);
      state.docRecords.push(rec);
      saveQuietly();
      const out = main.querySelector("#doc-output");
      out.innerHTML = card(`${doc.title} — draft`, `
        <p class="muted small">A draft assembled from what you entered. Read every line: this document carries your name to a regulator.</p>
        <div class="modal-actions">
          <button class="btn btn-primary" id="doc-dl-html">Download full document (.html)</button>
          <button class="btn btn-ghost" id="doc-dl-txt">Download .txt</button>
        </div>
        <div class="report-preview">${docHtml(doc, rec, true)}</div>`);
      out.querySelector("#doc-dl-html").addEventListener("click", () =>
        downloadHtml(`${doc.filePrefix}-${m.project.replace(/[^\w]+/g, "_")}.html`, docHtml(doc, rec)));
      out.querySelector("#doc-dl-txt").addEventListener("click", () =>
        downloadText(`${doc.filePrefix}-${m.project.replace(/[^\w]+/g, "_")}.txt`, text));
      out.scrollIntoView({ behavior: "smooth", block: "start" });
      renderTopbar(); refreshList();
    });

    main.querySelector("#doc-submit").addEventListener("click", () => {
      const data = collect();
      if (!data.sections.length) { alert("Tick at least one section before submitting."); return; }
      if (!spendCredits(S.creditCosts.esiaSubmit, `${doc.filePrefix} processing submission`)) return;
      const m = meta();
      state.docRecords.push(Object.assign({
        id: uid("doc"), kind: doc.key, text: "", date: new Date().toISOString(),
        sectionCount: data.sections.length, photoCount: data.photoCount, points: data.points,
        status: "Submitted for review", full: { docTitle: doc.docTitle, meta: m, sections: data.sections }
      }, m));
      saveQuietly(); renderTopbar(); refreshList();
      alert("Submitted to the demo queue. Connect a backend workflow to route submissions to a reviewer.");
    });
  }

  // The document as a document: narrative, tables, coordinate plots, figures.
  function docHtml(doc, rec, inline) {
    const f = rec.full;
    if (!f) return `<pre class="report-pre">${esc(rec.text)}</pre>`;
    const defs = (id) => VERDA_SEED.sectionTables[id] || [];
    const body = f.sections.map(sec => {
      const tables = defs(sec.id).map(t => {
        const rows = (sec.tables || {})[t.id];
        if (!rows || !rows.length) return "";
        const head = t.columns.map(c => `<th>${esc(c.label)}${c.unit ? ` (${esc(c.unit)})` : ""}</th>`).join("");
        const tb = rows.map(r => `<tr>${t.columns.map(c => `<td>${esc(r[c.key] == null ? "" : String(r[c.key]))}</td>`).join("")}</tr>`).join("");
        const fig = t.map
          ? coordPlot(rows.map(r => ({ lat: r.lat, lng: r.lng, label: r[t.columns[0].key] })), t.title)
          : (t.chart ? renderChartBlock(t, rows) : "");
        return `<h4>${esc(t.title)}</h4><div class="table-scroll"><table class="table"><thead><tr>${head}</tr></thead><tbody>${tb}</tbody></table></div>${fig}`;
      }).join("");
      const text = (sec.text || "").trim();
      const photos = (sec.photos || []).length ? `<h4>Figures</h4><div class="photo-grid report-photos">${
        sec.photos.map(p => `<figure class="photo-card"><img src="${p.src}" alt="${esc(p.caption || "Figure")}"/>
          <figcaption>${esc(p.caption || "")}</figcaption></figure>`).join("")}</div>` : "";
      return `<section class="report-section"><h3>${esc(sec.title)}</h3>
        ${text ? `<p>${esc(text).replace(/\n/g, "<br/>")}</p>` : `<p class="muted">Not yet written.</p>`}
        ${tables}${photos}</section>`;
    }).join("");
    const m = f.meta || {};
    const head = `<header class="report-head"><h1>${esc(f.docTitle)}</h1>
      <table class="table kv-table"><tbody>
        <tr><th>Project</th><td>${esc(m.project || rec.project)}</td></tr>
        <tr><th>Client / site</th><td>${esc(m.client || rec.client)}</td></tr>
        ${m.author ? `<tr><th>Prepared by</th><td>${esc(m.author)}</td></tr>` : ""}
        ${m.ref ? `<tr><th>Reference</th><td>${esc(m.ref)}</td></tr>` : ""}
        <tr><th>Generated</th><td>${rec.date.slice(0, 10)}</td></tr>
      </tbody></table></header>`;
    return inline ? `<div class="report-doc">${head}${body}</div>` : head + body;
  }

  /* ============================ AUDITS ============================
     Beyond the per-sector EHS checklist: management system audits against the
     Annex SL clauses the standards share, compliance and readiness audits, and
     the protocols where missing something costs most — tailings, workers'
     accommodation, contractors.

     A finding is graded, and the grade sets the closure target. An audit that
     produces findings with no owner and no date is an audit that changed
     nothing, so raising a corrective action is one click from each finding. */

  function renderAudits(main) {
    const S = VERDA_SEED;
    const groups = [...new Set(S.auditProtocols.map(p => p.group))];

    main.appendChild(h(`
      <section>
        <div class="page-header">
          <div class="page-header-text">
            <h1>Audits</h1>
            <p class="muted">${S.auditProtocols.length} audit protocols plus the ${S.industries.length} sector checklists and your own ESMP commitments.
              Findings are graded, each grade carries a closure target, and a corrective action can be raised from any finding.</p>
          </div>
        </div>
        <div class="tabs">
          <button class="tab-btn active" data-tab="conduct">Conduct an audit</button>
          <button class="tab-btn" data-tab="ehs">Sector EHS checklist</button>
          <button class="tab-btn" data-tab="esia">ESIA / ESMP commitments</button>
          <button class="tab-btn" data-tab="register">Audit register</button>
          <button class="tab-btn" data-tab="protocols">Protocol library</button>
        </div>
        <div id="audit-panel"></div>
      </section>
    `));
    const panel = main.querySelector("#audit-panel");

    const GRADE = S.auditFindingCategories;
    const gradeStatus = { "Major non-conformity": "critical", "Minor non-conformity": "serious", "Observation": "warning", "Opportunity for improvement": "good", "Positive practice": "good" };

    /* ---------------- Conduct ---------------- */
    function conductPanel() {
      panel.innerHTML = `
        <div class="card">
          <div class="form-row">
            <label>Protocol<select id="ap-protocol">${groups.map(g =>
              `<optgroup label="${esc(g)}">${S.auditProtocols.filter(p => p.group === g).map(p =>
                `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join("")}</optgroup>`).join("")}</select></label>
            <label>Client / site<select id="ap-client">${clientOptions()}</select></label>
            <label>Auditor<input id="ap-auditor" placeholder="Who is carrying out the audit" /></label>
            <label>Date<input id="ap-date" type="date" value="${today()}" /></label>
          </div>
          <div id="ap-basis" class="guide-box"></div>
        </div>
        <div id="ap-items"></div>
        <div class="card">
          <div id="ap-score"></div>
          <div class="modal-actions">
            <button class="btn btn-primary" id="ap-save">Save audit &amp; raise actions</button>
            <button class="btn" id="ap-ai">AI findings summary (${S.creditCosts.auditAiSummary} credits)</button>
          </div>
        </div>
        <div id="ap-output"></div>`;

      const answers = {};
      function proto() { return S.auditProtocols.find(p => p.id === panel.querySelector("#ap-protocol").value); }

      function load() {
        const p = proto();
        Object.keys(answers).forEach(k => delete answers[k]);
        panel.querySelector("#ap-basis").innerHTML =
          `<p><strong>Scope.</strong> ${esc(p.scope)}</p><p class="small">${esc(p.basis)}</p>`;
        panel.querySelector("#ap-items").innerHTML = p.sections.map((sec, si) => `
          <div class="card">
            <h4>${esc(sec.title)}</h4>
            ${sec.items.map((item, ii) => {
              const key = `${si}-${ii}`;
              return `<div class="audit-item" data-key="${key}">
                <div class="audit-item-text">${esc(item)}</div>
                <div class="audit-item-controls">
                  <select data-af="result" data-key="${key}">
                    <option value="">— not assessed —</option>
                    <option>Conforms</option><option>Does not conform</option><option>Partially conforms</option><option>Not applicable</option>
                  </select>
                  <select data-af="grade" data-key="${key}" disabled>
                    <option value="">Grade</option>
                    ${GRADE.map(g => `<option>${esc(g.category)}</option>`).join("")}
                  </select>
                  <input data-af="note" data-key="${key}" placeholder="Evidence seen, or what is missing" />
                </div>
              </div>`;
            }).join("")}
          </div>`).join("");

        panel.querySelectorAll("[data-af]").forEach(el => el.addEventListener("input", () => {
          const k = el.dataset.key;
          answers[k] = answers[k] || {};
          answers[k][el.dataset.af] = el.value;
          if (el.dataset.af === "result") {
            // A grade only means something on something that did not conform.
            const g = panel.querySelector(`[data-af="grade"][data-key="${k}"]`);
            const needsGrade = /Does not conform|Partially conforms/.test(el.value);
            g.disabled = !needsGrade;
            if (needsGrade && !g.value) g.value = el.value === "Does not conform" ? "Major non-conformity" : "Minor non-conformity";
            if (!needsGrade) g.value = "";
            answers[k].grade = g.value;
          }
          score();
        }));
        score();
      }

      function collect() {
        const p = proto();
        const out = [];
        p.sections.forEach((sec, si) => sec.items.forEach((item, ii) => {
          const a = answers[`${si}-${ii}`] || {};
          out.push({ section: sec.title, item, result: a.result || "", grade: a.grade || "", note: a.note || "" });
        }));
        return out;
      }

      function score() {
        const rows = collect();
        const assessed = rows.filter(r => r.result && r.result !== "Not applicable");
        const conform = assessed.filter(r => r.result === "Conforms").length;
        const pct = assessed.length ? Math.round((conform / assessed.length) * 100) : null;
        const byGrade = GRADE.map(g => ({ label: g.category, n: rows.filter(r => r.grade === g.category).length }));
        panel.querySelector("#ap-score").innerHTML = `
          <div class="kpi-grid">
            ${kpiCard("Conformance", pct === null ? "—" : pct + "%", `${conform} of ${assessed.length} assessed`,
              pct === null ? null : pct >= 90 ? "good" : pct >= 70 ? "warning" : "critical")}
            ${kpiCard("Items assessed", `${assessed.length} / ${rows.length}`, "Excluding not applicable.")}
            ${byGrade.filter(g => g.n).map(g => kpiCard(g.label, g.n,
              gradeDays[g.label] === null ? "Record and replicate." :
              gradeDays[g.label] === 0 ? "Close immediately." : `Close within ${gradeDays[g.label]} days.`,
              gradeStatus[g.label])).join("")}
          </div>`;
      }

      load();
      panel.querySelector("#ap-protocol").addEventListener("change", load);

      panel.querySelector("#ap-save").addEventListener("click", () => {
        const p = proto();
        const rows = collect();
        const assessed = rows.filter(r => r.result && r.result !== "Not applicable");
        if (!assessed.length) { alert("Assess at least one item before saving."); return; }
        if (!requireClient(panel, "ap-client")) return;
        const findings = rows.filter(r => r.grade && r.grade !== "Positive practice");
        const date = panel.querySelector("#ap-date").value || today();
        const client = panel.querySelector("#ap-client").value;
        setCurrentClient(client);
        const rec = {
          id: uid("aud"), protocolId: p.id, protocolName: p.name, client,
          auditor: panel.querySelector("#ap-auditor").value.trim(), date,
          assessed: assessed.length, total: rows.length,
          conformance: Math.round((assessed.filter(r => r.result === "Conforms").length / assessed.length) * 100),
          rows
        };
        addRow("audits", rec);
        // Each finding becomes a corrective action with the grade's own closure
        // target as its due date — a finding without an owner and a date is an
        // audit that changed nothing.
        let raised = 0;
        findings.forEach(f => {
          const days = gradeDays[f.grade];
          addRow("actions", {
            id: uid("act"), title: `${f.grade}: ${f.item}`,
            source: "Audit finding", client, owner: "",
            due: addDays(date, days === null ? 90 : days || 0),
            priority: f.grade === "Major non-conformity" ? "High" : f.grade === "Minor non-conformity" ? "Medium" : "Low",
            status: "Open", notes: f.note || ""
          });
          raised++;
        });
        save(); 
        panel.querySelector("#ap-output").innerHTML = card("Audit saved", `
          <p>${esc(p.name)} at ${esc(client)} — ${rec.conformance}% conformance across ${rec.assessed} assessed items.</p>
          <p class="muted small">${raised} corrective action${raised === 1 ? "" : "s"} raised in <a href="#/actions">Actions (CAPA)</a>,
            each dated from its grade's closure target. Assign owners there.</p>
          <div class="modal-actions"><button class="btn" id="ap-dl">Download audit report</button></div>`);
        panel.querySelector("#ap-dl").addEventListener("click", () => downloadAudit(rec));
      });

      panel.querySelector("#ap-ai").addEventListener("click", () => {
        const p = proto();
        const rows = collect().filter(r => r.result);
        if (!rows.length) { alert("Assess at least one item first."); return; }
        if (!spendCredits(S.creditCosts.auditAiSummary, "Audit findings summary")) return;
        const text = VerdaAI.generateAuditSummary({
          industry: p.name,
          findings: rows.map(r => ({ item: r.item, status: r.result === "Conforms" ? "Compliant" : r.result === "Not applicable" ? "N/A" : "Non-Compliant", note: r.note }))
        });
        panel.querySelector("#ap-output").innerHTML = card("Findings summary", `<pre class="report-pre">${esc(text)}</pre>
          <div class="modal-actions"><button class="btn btn-primary" id="ap-ai-dl">Download .txt</button></div>`);
        panel.querySelector("#ap-ai-dl").addEventListener("click", () =>
          downloadText(`Audit-Summary-${p.name.replace(/[^\w]+/g, "_")}.txt`, text));
        renderTopbar();
      });
    }


    /* ---------------- Sector EHS checklist (kept) ---------------- */
    function ehsPanel() {
      panel.innerHTML = `
        <div class="card">
          <label>Sector checklist
            <select id="audit-industry">${[...new Set(S.industries.map(i => i.group))].map(g =>
              `<optgroup label="${esc(g)}">${S.industries.filter(i => i.group === g).map(i =>
                `<option value="${esc(i.id)}">${esc(i.name)}</option>`).join("")}</optgroup>`).join("")}</select></label>
          <p class="muted small" id="audit-count"></p>
          <div id="audit-items"></div>
          <div class="modal-actions">
            <button class="btn btn-primary" id="audit-ai">Generate AI findings summary (${S.creditCosts.auditAiSummary} credits)</button>
          </div>
        </div>
        <div id="audit-output"></div>`;
      function loadItems() {
        const ind = S.industries.find(i => i.id === panel.querySelector("#audit-industry").value);
        panel.querySelector("#audit-count").textContent = `${ind.checklist.length} items.`;
        panel.querySelector("#audit-items").innerHTML = ind.checklist.map((item, idx) => `
          <div class="audit-row">
            <div>${esc(item)}</div>
            <select data-idx="${idx}" class="audit-status">
              <option>Compliant</option><option>Non-Compliant</option><option>N/A</option>
            </select>
            <input class="audit-note" data-idx="${idx}" placeholder="Note (optional)" />
          </div>`).join("");
      }
      loadItems();
      panel.querySelector("#audit-industry").addEventListener("change", loadItems);
      panel.querySelector("#audit-ai").addEventListener("click", () => {
        const ind = S.industries.find(i => i.id === panel.querySelector("#audit-industry").value);
        const findings = ind.checklist.map((item, idx) => ({
          item, status: panel.querySelectorAll(".audit-status")[idx].value,
          note: panel.querySelectorAll(".audit-note")[idx].value
        }));
        if (!spendCredits(S.creditCosts.auditAiSummary, "Auto EHS audit AI summary")) return;
        const text = VerdaAI.generateAuditSummary({ industry: ind.name, findings });
        addRow("audits", { id: uid("aud"), protocolName: ind.name + " (sector checklist)", client: currentClient() ? currentClient().name : "",
          date: today(), assessed: findings.filter(f => f.status !== "N/A").length, total: findings.length,
          conformance: Math.round((findings.filter(f => f.status === "Compliant").length / Math.max(1, findings.filter(f => f.status !== "N/A").length)) * 100),
          rows: findings.map(f => ({ section: ind.name, item: f.item, result: f.status, grade: "", note: f.note })) });
        save(); renderTopbar();
        panel.querySelector("#audit-output").innerHTML = card("Findings summary", `<pre class="report-pre">${esc(text)}</pre>
          <div class="modal-actions"><button class="btn btn-primary" id="audit-dl">Download .txt</button></div>`);
        panel.querySelector("#audit-dl").addEventListener("click", () =>
          downloadText(`Audit-${ind.name.replace(/[^\w]+/g, "_")}.txt`, text));
      });
    }

    /* ---------------- ESIA / ESMP commitments (kept) ---------------- */
    function esiaPanel() {
      panel.innerHTML = `
        <div class="card">
          <h3>ESIA / ESMP commitment audit</h3>
          <p class="muted small">Audit against the commitments in your own ESMP. Add each commitment, then judge whether it is being met —
            a commitment made in an approved ESIA is an enforceable condition, not an aspiration.</p>
          <div class="form-row">
            <label>Commitment<input id="esa-item" placeholder="e.g. Dust suppression twice daily on unsealed haul roads" /></label>
            <label>Source<input id="esa-src" placeholder="ESMP section or permit condition" /></label>
            <label>Status<select id="esa-status"><option>Met</option><option>Partly met</option><option>Not met</option><option>Not yet due</option></select></label>
            <button class="btn btn-primary" id="esa-add">Add</button>
          </div>
          <div class="table-scroll"><table class="table">
            <thead><tr><th>Commitment</th><th>Source</th><th>Status</th><th></th></tr></thead>
            <tbody id="esa-rows"></tbody></table></div>
        </div>`;
      state.esmpAudit = state.esmpAudit || [];
      const ST = { "Met": "good", "Partly met": "warning", "Not met": "critical", "Not yet due": "warning" };
      function refresh() {
        panel.querySelector("#esa-rows").innerHTML = state.esmpAudit.map(x =>
          `<tr><td>${esc(x.item)}</td><td class="small">${esc(x.src || "—")}</td>
            <td>${statusBadge(x.status, ST[x.status])}</td>
            <td class="row-actions"><button class="btn btn-ghost btn-sm" data-esa-del="${esc(x.id)}">Remove</button></td></tr>`).join("") ||
          emptyState("wildlife", "No commitments recorded. Take them from the approved ESMP — each one is a condition someone can be held to.", 4);
        panel.querySelectorAll("[data-esa-del]").forEach(b => b.addEventListener("click", () => {
          state.esmpAudit = state.esmpAudit.filter(x => x.id !== b.dataset.esaDel); save(); refresh();
        }));
      }
      refresh();
      panel.querySelector("#esa-add").addEventListener("click", () => {
        const item = panel.querySelector("#esa-item").value.trim();
        if (!item) { alert("Enter the commitment."); return; }
        state.esmpAudit.push({ id: uid("esa"), item, src: panel.querySelector("#esa-src").value.trim(), status: panel.querySelector("#esa-status").value });
        save(); refresh();
        panel.querySelector("#esa-item").value = ""; panel.querySelector("#esa-src").value = "";
      });
    }

    /* ---------------- Register ---------------- */
    function registerPanel() {
      const audits = state.audits.slice().reverse();
      const gradeRows = GRADE.map(g => ({
        label: g.category.replace(" non-conformity", ""),
        values: { n: state.audits.reduce((a, x) => a + (x.rows || []).filter(r => r.grade === g.category).length, 0) },
        color: `var(--chart-${gradeStatus[g.category]})`
      })).filter(r => r.values.n);
      panel.innerHTML = `
        <div class="grid grid-3">
          ${statCard("audits", "Audits completed", state.audits.length, "All protocols.")}
          ${statCard("risk", "Open findings", state.actions.filter(a => a.source === "Audit finding" && a.status !== "Closed").length, "Raised from audits, not yet closed.", true)}
          ${statCard("analytics", "Average conformance", state.audits.length
            ? Math.round(state.audits.reduce((a, x) => a + (x.conformance || 0), 0) / state.audits.length) + "%" : "—", "Across every audit recorded.")}
        </div>
        ${gradeRows.length ? `<div class="card">${groupedBarChart(gradeRows, [{ key: "n", label: "Findings" }], "Findings by grade", "Findings")}</div>` : ""}
        <div class="card">
          <h3>Audit register</h3>
          <div class="table-scroll"><table class="table">
            <thead><tr><th>Date</th><th>Protocol</th><th>Client / site</th><th>Auditor</th><th class="num">Assessed</th><th class="num">Conformance</th><th></th></tr></thead>
            <tbody>${audits.map(a => `<tr>
              <td>${esc(a.date)}</td><td>${esc(a.protocolName)}</td><td>${esc(a.client || "—")}</td>
              <td class="small">${esc(a.auditor || "—")}</td><td class="num">${a.assessed}/${a.total}</td>
              <td class="num">${a.conformance}%</td>
              <td class="row-actions"><button class="btn btn-ghost btn-sm" data-aud-dl="${esc(a.id)}">Report</button></td></tr>`).join("") ||
              emptyState("audit", "No audits recorded yet. Pick a protocol on the first tab and work through it — findings become corrective actions automatically.", 7)}
            </tbody></table></div>
        </div>`;
      panel.querySelectorAll("[data-aud-dl]").forEach(b => b.addEventListener("click", () =>
        downloadAudit(state.audits.find(x => x.id === b.dataset.audDl))));
    }

    /* ---------------- Protocol library ---------------- */
    function protocolsPanel() {
      panel.innerHTML = groups.map(g => `
        <h3 class="calc-group">${esc(g)}</h3>
        ${S.auditProtocols.filter(p => p.group === g).map(p => `
          <div class="card">
            <h4>${esc(p.name)}</h4>
            <p class="muted small"><strong>Scope.</strong> ${esc(p.scope)}</p>
            <p class="muted small">${esc(p.basis)}</p>
            <details><summary>${p.sections.length} sections · ${p.sections.reduce((a, s) => a + s.items.length, 0)} items</summary>
              ${p.sections.map(sec => `<h5>${esc(sec.title)}</h5>
                <ul class="checklist">${sec.items.map(i => `<li>${esc(i)}</li>`).join("")}</ul>`).join("")}
            </details>
          </div>`).join("")}`).join("") +
        `<div class="card">
          <h3>Finding grades and closure targets</h3>
          <div class="table-scroll"><table class="table">
            <thead><tr><th>Grade</th><th>What it means</th><th>Closure target</th></tr></thead>
            <tbody>${GRADE.map(g => `<tr><td>${statusBadge(g.category, gradeStatus[g.category])}</td>
              <td class="small">${esc(g.meaning)}</td><td>${esc(g.target)}</td></tr>`).join("")}</tbody></table></div>
          <p class="muted small">A corrective action is raised from every finding with the grade's target as its due date.</p>
        </div>
        <div class="modal-actions"><button class="btn" id="ap-lib-dl">Download every protocol (.txt)</button></div>`;
      panel.querySelector("#ap-lib-dl").addEventListener("click", () =>
        downloadText("Audit-Protocols.txt", "AUDIT PROTOCOLS\n\n" + S.auditProtocols.map(p =>
          `${p.name.toUpperCase()}  [${p.group}]\n  Scope: ${p.scope}\n  Basis: ${p.basis}\n` +
          p.sections.map(sec => `\n  ${sec.title}\n` + sec.items.map(i => `    [ ] ${i}`).join("\n")).join("")).join("\n\n")));
    }

    const panels = { conduct: conductPanel, ehs: ehsPanel, esia: esiaPanel, register: registerPanel, protocols: protocolsPanel };
    conductPanel();
    main.querySelectorAll(".tab-btn").forEach(btn => btn.addEventListener("click", () => {
      main.querySelectorAll(".tab-btn").forEach(b => b.classList.remove("active"));
      btn.classList.add("active");
      panels[btn.dataset.tab]();
    }));
  }

  /* ====================== INSPECTIONS & CALCULATIONS ======================
     Two halves of the same job: knowing what has to be examined and when,
     and turning a quantity into the figure a standard or a permit actually
     asks for. Both are calculated — a due date typed by hand goes stale, and
     a conversion done in someone's head is a conversion nobody can check. */

  // Add an interval expressed in days or months to a date.
  function addInterval(dateStr, every, unit) {
    if (!dateStr) return "";
    if (unit === "days") {
      const d = new Date(dateStr);
      d.setDate(d.getDate() + Number(every));
      return d.toISOString().slice(0, 10);
    }
    return addMonths(dateStr, Number(every));
  }

  // Due status, with a warning window so an examination is chased before it
  // lapses rather than after — a lapsed statutory examination usually means
  // the equipment may not lawfully be used.
  function dueStatus(nextDue, warnDays) {
    if (!nextDue) return { label: "Not scheduled", status: "warning", days: null };
    const days = daysUntil(nextDue);
    if (days < 0) return { label: `Overdue by ${Math.abs(days)}d`, status: "critical", days };
    if (days <= (warnDays || 30)) return { label: `Due in ${days}d`, status: "warning", days };
    return { label: `Valid — ${days}d`, status: "good", days };
  }

  const evalFormula = VerdaEHSQ.evalFormula;

  // Whole numbers print whole — "18 toilets", not "18.0 toilets".
  //
  // Small non-zero figures get significant digits rather than two decimals.
  // 86.4 m³/day is 0.001 m³/s, and printing that as "0.00" is the same failure
  // as printing a wrong number: it reads as nothing when it is something.
  const fmtNum = (v) => {
    if (v === null) return "—";
    if (Number.isInteger(v)) return v.toLocaleString();
    const abs = Math.abs(v);
    if (abs >= 1000) return Math.round(v).toLocaleString();
    if (abs >= 10) return v.toFixed(1);
    if (abs >= 0.01) return v.toFixed(2);
    if (abs > 0) {
      // toPrecision gives exponent form below 1e-6; at that point it is the
      // honest rendering, so let it through rather than showing a row of zeros.
      const p = v.toPrecision(3);
      return p.includes("e") ? p : p.replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
    }
    return v.toFixed(2);
  };

  function renderInspections(main) {
    const S = VERDA_SEED;
    main.appendChild(h(`
      <section>
        <div class="page-header">
          <div class="page-header-text">
            <h1>Inspections &amp; Calculations</h1>
            <p class="muted">Equipment and machines that must be examined, when each one is next due, and the calculations
              that turn a quantity into the figure a standard or permit asks for. Due dates and derived figures are calculated,
              never typed.</p>
          </div>
        </div>
        <div class="tabs">
          <button class="tab-btn active" data-tab="register">Equipment register</button>
          <button class="tab-btn" data-tab="regimes">Inspection requirements</button>
          <button class="tab-btn" data-tab="calc">Calculators</button>
        </div>
        <div id="insp-panel"></div>
      </section>
    `));
    const panel = main.querySelector("#insp-panel");

    /* ---------------- Equipment register ---------------- */
    function registerPanel() {
      const cats = [...new Set(S.inspectionRegimes.map(r => r.category))];
      panel.innerHTML = `
        <div class="card">
          <h3>Add equipment</h3>
          <div class="form-row">
            <label>Equipment type
              <select id="eq-type">${cats.map(c =>
                `<optgroup label="${esc(c)}">${S.inspectionRegimes.map((r, i) => r.category === c
                  ? `<option value="${i}">${esc(r.item)} — ${esc(r.inspection)}</option>` : "").join("")}</optgroup>`).join("")}</select></label>
            <label>Asset ID / description<input id="eq-id" placeholder="e.g. CRN-02 Liebherr 40t" /></label>
            <label>Client / site<select id="eq-client">${clientOptions()}</select></label>
          </div>
          <div class="form-row">
            <label>Owned by<select id="eq-owner">${S.employerTypes.map(t => `<option>${esc(t)}</option>`).join("")}</select></label>
            <label>Owner name<input id="eq-owner-name" placeholder="Own plant or sub-contractor" list="eq-owner-options" /></label>
            <label>Last inspection<input id="eq-last" type="date" value="${today()}" /></label>
            <label>Certificate no.<input id="eq-cert" placeholder="Report / certificate reference" /></label>
          </div>
          <div id="eq-regime" class="guide-box"></div>
          <button class="btn btn-primary" id="eq-add">${icon("audits")}<span>Add to register</span></button>
          <datalist id="eq-owner-options">${state.subcontractors.map(sc => `<option value="${esc(sc.name)}"></option>`).join("")}</datalist>
        </div>

        <div class="grid grid-3" id="eq-kpis"></div>

        <div class="card">
          <h3>Equipment register</h3>
          <p class="muted small">Next due is calculated from the last inspection date and the statutory interval. Sorted by what lapses first.</p>
          <div class="table-scroll">
            <table class="table">
              <thead><tr><th>Asset</th><th>Type</th><th>Inspection</th><th>Owner</th><th>Site</th><th>Last</th><th>Interval</th><th>Next due</th><th>Status</th><th></th></tr></thead>
              <tbody id="eq-rows"></tbody>
            </table>
          </div>
          <button class="btn" id="eq-download">Download register (.txt)</button>
        </div>`;

      // Show what the selected type actually requires, before it is added.
      function showRegime() {
        const r = S.inspectionRegimes[Number(panel.querySelector("#eq-type").value)];
        panel.querySelector("#eq-regime").innerHTML = `
          <p><strong>${esc(r.item)} — ${esc(r.inspection)}.</strong> Every <strong>${r.every} ${esc(r.unit)}</strong>, by: ${esc(r.who)}.</p>
          <p class="small">${esc(r.basis)}</p>
          <p class="small muted">Verda will set the next due date from the last inspection you enter. The interval is a maximum — check the regulation applying to your jurisdiction.</p>`;
      }
      showRegime();
      panel.querySelector("#eq-type").addEventListener("change", showRegime);

      function refresh() {
        const rows = state.equipment.map(e => {
          const r = S.inspectionRegimes[e.regime] || {};
          const next = addInterval(e.last, r.every, r.unit);
          return { e, r, next, st: dueStatus(next) };
        }).sort((a, b) => (a.st.days === null ? 1e9 : a.st.days) - (b.st.days === null ? 1e9 : b.st.days));

        panel.querySelector("#eq-rows").innerHTML = rows.map(({ e, r, next, st }) => `
          <tr${st.status === "critical" ? ' class="row-overdue"' : ""}>
            <td>${esc(e.assetId)}</td><td>${esc(r.item || "—")}</td><td>${esc(r.inspection || "—")}</td>
            <td>${esc(e.ownerName || e.owner || "—")}</td><td>${esc(e.client)}</td>
            <td>${esc(e.last)}</td><td>${r.every} ${esc(r.unit || "")}</td>
            <td>${esc(next)}</td><td>${statusBadge(st.label, st.status)}</td>
            <td class="row-actions">
              <button class="btn btn-ghost btn-sm" data-done="${esc(e.id)}" title="Record an inspection today">Inspected</button>
              <button class="btn btn-ghost btn-sm" data-del="${esc(e.id)}">Remove</button></td></tr>`).join("") ||
          emptyState("audit", "No equipment registered. Add the plant and machines carrying a statutory examination — <strong>that is where a lapse costs most</strong>.", 10);

        const overdue = rows.filter(r => r.st.status === "critical").length;
        const soon = rows.filter(r => r.st.status === "warning").length;
        panel.querySelector("#eq-kpis").innerHTML =
          statCard("audits", "Equipment registered", rows.length, "Items carrying an inspection requirement.") +
          statCard("risk", "Overdue examinations", overdue, overdue ? "Usually means the item may not lawfully be used." : "None overdue.", overdue > 0) +
          statCard("actions", "Due within 30 days", soon, "Schedule the competent person now.", soon > 0);

        panel.querySelectorAll("[data-done]").forEach(b => b.addEventListener("click", () => {
          const e = state.equipment.find(x => x.id === b.dataset.done);
          e.last = today(); save(); refresh();
        }));
        panel.querySelectorAll("[data-del]").forEach(b => b.addEventListener("click", () => {
          const row = state.equipment.find(x => x.id === b.dataset.del);
          if (!row || !confirm(`Remove ${row.assetId} from the inspection register? This cannot be undone.`)) return;
          state.equipment = state.equipment.filter(x => x.id !== b.dataset.del);
          queueDelete("equipment", row);
          save(); refresh();
        }));
      }
      refresh();

      panel.querySelector("#eq-add").addEventListener("click", () => {
        const assetId = panel.querySelector("#eq-id").value.trim();
        if (!assetId) { alert("Give the asset an ID or description so it can be found on site."); return; }
        if (!requireClient(panel, "eq-client")) return;
        state.equipment.push({
          id: uid("eq"), assetId, regime: Number(panel.querySelector("#eq-type").value),
          client: panel.querySelector("#eq-client").value,
          owner: panel.querySelector("#eq-owner").value,
          ownerName: panel.querySelector("#eq-owner-name").value.trim(),
          last: panel.querySelector("#eq-last").value || today(),
          cert: panel.querySelector("#eq-cert").value.trim()
        });
        queuePush("equipment", state.equipment[state.equipment.length - 1]);
        save(); refresh();
        panel.querySelector("#eq-id").value = ""; panel.querySelector("#eq-cert").value = "";
      });

      panel.querySelector("#eq-download").addEventListener("click", () => {
        const lines = state.equipment.map(e => {
          const r = S.inspectionRegimes[e.regime] || {};
          const next = addInterval(e.last, r.every, r.unit);
          return `${e.assetId}\n    ${r.item} — ${r.inspection}\n    Owner: ${e.ownerName || e.owner}  |  Site: ${e.client}` +
            `\n    Last: ${e.last}  |  Every ${r.every} ${r.unit}  |  Next due: ${next}  |  ${dueStatus(next).label}` +
            `\n    Certificate: ${e.cert || "—"}\n    Basis: ${r.basis}`;
        });
        downloadText("Equipment-Inspection-Register.txt",
          "EQUIPMENT & MACHINE INSPECTION REGISTER\nNext due dates calculated from the last inspection and the statutory interval.\n\n" +
          (lines.join("\n\n") || "No equipment registered."));
      });
    }

    /* ---------------- Inspection requirements reference ---------------- */
    function regimesPanel() {
      const cats = [...new Set(S.inspectionRegimes.map(r => r.category))];
      panel.innerHTML = `
        <div class="card">
          <h3>What has to be inspected, and how often</h3>
          <p class="muted small">${S.inspectionRegimes.length} equipment and machine inspection requirements across ${cats.length} categories.
            Intervals are maximums under most regimes — several jurisdictions are stricter, and a manufacturer's schedule may be shorter still.</p>
          <label>Category<select id="rg-cat"><option value="">— all categories —</option>${
            cats.map(c => `<option>${esc(c)}</option>`).join("")}</select></label>
          <div class="table-scroll">
            <table class="table"><thead><tr><th>Equipment</th><th>Inspection</th><th class="num">Interval</th><th>By whom</th><th>Basis</th></tr></thead>
            <tbody id="rg-rows"></tbody></table>
          </div>
          <button class="btn" id="rg-download">Download requirements (.txt)</button>
        </div>`;
      function load() {
        const cat = panel.querySelector("#rg-cat").value;
        panel.querySelector("#rg-rows").innerHTML = S.inspectionRegimes.filter(r => !cat || r.category === cat)
          .map(r => `<tr><td>${esc(r.item)}</td><td>${esc(r.inspection)}</td>
            <td class="num">${r.every} ${esc(r.unit)}</td><td>${esc(r.who)}</td><td>${esc(r.basis)}</td></tr>`).join("");
      }
      load();
      panel.querySelector("#rg-cat").addEventListener("change", load);
      panel.querySelector("#rg-download").addEventListener("click", () =>
        downloadText("Inspection-Requirements.txt", "EQUIPMENT & MACHINE INSPECTION REQUIREMENTS\n\n" +
          cats.map(c => `${c.toUpperCase()}\n` + S.inspectionRegimes.filter(r => r.category === c)
            .map(r => `  • ${r.item} — ${r.inspection}\n      Every ${r.every} ${r.unit}, by ${r.who}\n      ${r.basis}`).join("\n")).join("\n\n")));
    }

    /* ---------------- Calculators ---------------- */
    const calcPanel = () => calculatorPanel(panel);

    const panels = { register: registerPanel, regimes: regimesPanel, calc: calcPanel };
    registerPanel();
    main.querySelectorAll(".tab-btn").forEach(btn => btn.addEventListener("click", () => {
      main.querySelectorAll(".tab-btn").forEach(b => b.classList.remove("active"));
      btn.classList.add("active");
      panels[btn.dataset.tab]();
    }));
  }

  /* ============================ RECORDS ============================ */
  function renderRecords(main) {
    const cats = ["PPE", "Environment", "Community", "CSR"];
    main.appendChild(h(`
      <section>
        <h1>Records</h1>
        <p class="muted">Store PPE, environment, community and CSR records with supporting photos.</p>
        <div class="card">
          <label>Category<select id="rec-cat">${cats.map(c => `<option>${c}</option>`).join("")}</select></label>
          <label>Description<input id="rec-desc" placeholder="e.g. PPE issued to site crew, tree planting event..." /></label>
          <label>Site / client
            <select id="rec-client">${clientOptions()}</select>
          </label>
          <label>Photo (optional)<input id="rec-photo" type="file" accept="image/*" /></label>
          <button class="btn btn-primary" id="rec-add">Add record</button>
        </div>
        <div class="record-gallery" id="rec-gallery"></div>
      </section>
    `));
    function refresh() {
      main.querySelector("#rec-gallery").innerHTML = state.records.slice().reverse().map(r => `
        <div class="record-card" data-vdel-id="${esc(r.id)}">
          ${r.photo ? `<img src="${esc(r.photo)}" alt="" />` : `<div class="record-noimg">No photo</div>`}
          <div class="record-body">
            <span class="badge">${esc(r.category)}</span>
            <p>${esc(r.desc)}</p>
            <p class="muted small">${esc(r.client)} · ${esc(r.date.slice(0,10))}</p>
            <div class="row-actions">${removeBtn(r.desc)}</div>
          </div>
        </div>`).join("") || emptyState("people", "No records yet. Pick a category, describe what happened and attach the photograph — that is the evidence an inspector asks for.");
      wireRemove(main, "records", r => `"${r.desc}"`, refresh);
    }
    refresh();
    main.querySelector("#rec-add").addEventListener("click", async () => {
      const desc = main.querySelector("#rec-desc").value.trim();
      if (!desc) { alert("Add a description."); return; }
      const recClient = requireClient(main, "rec-client");
      if (!recClient) return;
      const fileInput = main.querySelector("#rec-photo");
      let photo = null;
      if (fileInput.files[0]) {
        try { photo = await fileToDataUrl(fileInput.files[0]); } catch (e) { /* ignore */ }
      }
      state.records.push({
        id: uid("rec"), category: main.querySelector("#rec-cat").value, desc,
        client: recClient, photo, date: new Date().toISOString()
      });
      save();
      main.querySelector("#rec-desc").value = ""; fileInput.value = "";
      refresh();
    });
  }

  /* ==================== SENSITIVE AREAS & SCREENING ====================
     Verda ships no wetland boundaries — see the note in data.js. What it does
     is let you load the layer you obtained from the agency that holds it, and
     screen every coordinate you have recorded against it. That is the part
     that actually answers a question: "does sampling point P3 fall inside a
     wetland?" A map you can look at does not answer it; a screening result
     with a distance does. */

  // Ray casting. Works on a polygon's outer ring in degrees, which is fine at
  // the scale a site sits at; it is not a projected-area calculation and is
  // not claimed to be one.
  function pointInRing(lng, lat, ring) {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const xi = ring[i][0], yi = ring[i][1], xj = ring[j][0], yj = ring[j][1];
      const intersects = ((yi > lat) !== (yj > lat)) &&
        (lng < ((xj - xi) * (lat - yi)) / ((yj - yi) || 1e-12) + xi);
      if (intersects) inside = !inside;
    }
    return inside;
  }
  // A polygon with holes: inside the outer ring and outside every hole.
  function pointInPolygon(lng, lat, rings) {
    if (!rings.length || !pointInRing(lng, lat, rings[0])) return false;
    for (let i = 1; i < rings.length; i++) if (pointInRing(lng, lat, rings[i])) return false;
    return true;
  }
  function pointInFeature(lng, lat, geom) {
    if (!geom) return false;
    if (geom.type === "Polygon") return pointInPolygon(lng, lat, geom.coordinates);
    if (geom.type === "MultiPolygon") return geom.coordinates.some(p => pointInPolygon(lng, lat, p));
    return false;
  }

  // Great-circle distance in metres — used to report how close a point sits to
  // a boundary it is outside of, because "outside" and "outside by 4 m" are
  // different answers.
  function haversine(lat1, lng1, lat2, lng2) {
    const R = 6371000, toRad = (d) => (d * Math.PI) / 180;
    const dLat = toRad(lat2 - lat1), dLng = toRad(lng2 - lng1);
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(a));
  }
  // Distance to the nearest vertex of a feature. An approximation — it can
  // overstate the distance to a long straight edge — so it is labelled as the
  // nearest mapped vertex, not the nearest point on the boundary.
  function distanceToFeature(lat, lng, geom) {
    let best = Infinity;
    const walk = (rings) => rings.forEach(ring => ring.forEach(([x, y]) => {
      const d = haversine(lat, lng, y, x);
      if (d < best) best = d;
    }));
    if (geom.type === "Polygon") walk(geom.coordinates);
    else if (geom.type === "MultiPolygon") geom.coordinates.forEach(walk);
    else if (geom.type === "Point") best = haversine(lat, lng, geom.coordinates[1], geom.coordinates[0]);
    else if (geom.type === "LineString") walk([geom.coordinates]);
    return best;
  }

  const featureName = (f) => {
    const p = f.properties || {};
    return p.name || p.NAME || p.Name || p.SITE_NAME || p.site_name || p.WETLAND || p.title || "(unnamed feature)";
  };

  // Every coordinate the platform holds: client sites, and every coordinate
  // table in the ToR and ESIA documents.
  function allProjectPoints() {
    const pts = [];
    state.clients.forEach(c => {
      if (Number.isFinite(Number(c.lat)) && Number.isFinite(Number(c.lng)))
        pts.push({ label: c.name, source: "Client site", lat: Number(c.lat), lng: Number(c.lng) });
    });
    Object.entries(state.docs || {}).forEach(([kind, store]) => {
      Object.entries(store).forEach(([secId, m]) => {
        if (!m || !m.tables) return;
        const defs = VERDA_SEED.sectionTables[secId] || [];
        defs.filter(t => t.map).forEach(t => {
          (m.tables[t.id] || []).forEach(r => {
            if (validLat(r.lat) && validLng(r.lng)) {
              pts.push({
                label: r[t.columns[0].key] || t.title,
                source: `${kind.toUpperCase()} — ${t.title}`,
                lat: Number(r.lat), lng: Number(r.lng)
              });
            }
          });
        });
      });
    });
    return pts;
  }

  function screenPoints(points, layer, bufferM) {
    return points.map(p => {
      let inside = null, nearest = null, nearestDist = Infinity;
      layer.features.forEach(f => {
        if (pointInFeature(p.lng, p.lat, f.geometry)) { if (!inside) inside = f; }
        const d = distanceToFeature(p.lat, p.lng, f.geometry);
        if (d < nearestDist) { nearestDist = d; nearest = f; }
      });
      const within = !inside && nearestDist <= bufferM;
      return {
        point: p,
        status: inside ? "inside" : within ? "buffer" : "outside",
        feature: inside ? featureName(inside) : featureName(nearest),
        distance: inside ? 0 : nearestDist
      };
    });
  }

  function renderSensitiveAreas(panel) {
    const S = VERDA_SEED;
    const c = COUNTRY();
    const nat = S.wetlandSourcesByCountry[c.id] || [];

    let lastStatus = "";
    function draw() {
      const layers = state.geoLayers;
      panel.innerHTML = `
        <div class="card notice-card">
          <h3>Wetlands and other sensitive areas</h3>
          <p><strong>Verda does not ship wetland boundaries, and will not.</strong> National wetland boundaries are held by the
            agencies listed below; they are large, licensed, and revised. A plausible-looking polygon shipped in an app is worse
            than none — someone screens a site against it, reads "no wetland here", and clears works that needed a permit.</p>
          <p class="small">What Verda does instead: obtain the layer from the authority that holds it, load it here, and every
            coordinate in the platform — client sites, ToR study areas, ESIA sampling points, receptors, monitoring points — is
            screened against it with a distance.</p>
        </div>

        <div class="card">
          <h3>Load a layer</h3>
          <div class="form-row">
            <label>Layer name<input id="geo-name" placeholder="e.g. Wetlands — Wetlands Management Dept 2025" /></label>
            <label>Type<select id="geo-kind">
              <option>Wetland</option><option>Protected area</option><option>Forest reserve</option>
              <option>Riparian buffer</option><option>Cultural heritage</option><option>Settlement</option><option>Other</option>
            </select></label>
            <label>Screening buffer (m)<input id="geo-buffer" type="number" value="500" min="0" /></label>
          </div>
          <div class="dropzone" id="geo-drop" tabindex="0" role="button" aria-label="Load a GeoJSON layer">
            <p><strong>Drop a GeoJSON file here</strong> — or click to choose.</p>
            <p class="muted small">GeoJSON (.geojson / .json). A browser cannot read a .shp directly: convert the shapefile first
              in QGIS (Export → Save Features As → GeoJSON) or with mapshaper.org, and keep it in WGS84 / EPSG:4326.</p>
            <input type="file" accept=".geojson,.json,application/geo+json,application/json" hidden id="geo-file" />
          </div>
          <div id="geo-status">${lastStatus}</div>
        </div>

        ${layers.length ? `<div class="card">
          <h3>Loaded layers</h3>
          <div class="table-scroll"><table class="table">
            <thead><tr><th>Layer</th><th>Type</th><th class="num">Features</th><th>Loaded</th><th></th></tr></thead>
            <tbody>${layers.map(l => `<tr><td>${esc(l.name)}</td><td>${esc(l.kind)}</td>
              <td class="num">${l.features.length}</td><td>${esc(l.date.slice(0, 10))}</td>
              <td class="row-actions"><button class="btn btn-ghost btn-sm" data-geo-del="${esc(l.id)}">Remove</button></td></tr>`).join("")}
            </tbody></table></div>
        </div>` : ""}

        <div class="card"><h3>Screening result</h3><div id="geo-screen"></div></div>

        <div class="card">
          <h3>Where the authoritative layer comes from — ${esc(c.name)}</h3>
          <div class="table-scroll"><table class="table">
            <thead><tr><th>Source</th><th>What it holds</th><th>Format</th><th>Note</th></tr></thead>
            <tbody>${nat.map(x => `<tr><td>${extLink(x.url, x.name)}</td><td>${esc(x.what)}</td>
              <td>${esc(x.format)}<br/><span class="muted small">${esc(x.licence)}</span></td>
              <td class="small">${esc(x.note)}</td></tr>`).join("")}</tbody></table></div>
        </div>
        <div class="card">
          <h3>Regional and global sources</h3>
          <div class="table-scroll"><table class="table">
            <thead><tr><th>Source</th><th>What it holds</th><th>Format &amp; licence</th><th>Note</th></tr></thead>
            <tbody>${S.wetlandSourcesGlobal.map(x => `<tr><td>${extLink(x.url, x.name)}</td><td>${esc(x.what)}</td>
              <td>${esc(x.format)}<br/><span class="muted small">${esc(x.licence)}</span></td>
              <td class="small">${esc(x.note)}</td></tr>`).join("")}</tbody></table></div>
          <p class="muted small">Whichever layer you screen against, the determination that counts is the regulator's.
            A screening result is evidence for a conversation with them, not a substitute for it.</p>
        </div>`;

      const file = panel.querySelector("#geo-file"), dz = panel.querySelector("#geo-drop");
      dz.addEventListener("click", () => file.click());
      dz.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); file.click(); } });
      ["dragenter", "dragover"].forEach(ev => dz.addEventListener(ev, (e) => { e.preventDefault(); e.stopPropagation(); dz.classList.add("dropzone-active"); }));
      ["dragleave", "drop"].forEach(ev => dz.addEventListener(ev, (e) => { e.preventDefault(); e.stopPropagation(); dz.classList.remove("dropzone-active"); }));
      dz.addEventListener("drop", (e) => { if (e.dataTransfer.files.length) loadGeo(e.dataTransfer.files[0]); });
      file.addEventListener("change", () => { if (file.files.length) loadGeo(file.files[0]); file.value = ""; });
      panel.querySelectorAll("[data-geo-del]").forEach(b => b.addEventListener("click", () => {
        state.geoLayers = state.geoLayers.filter(x => x.id !== b.dataset.geoDel);
        save(); draw();
      }));
      screen();
    }

    function loadGeo(f) {
      const status = panel.querySelector("#geo-status");
      const reader = new FileReader();
      reader.onerror = () => { status.innerHTML = `<p class="calc-invalid">Could not read that file.</p>`; };
      reader.onload = () => {
        let gj;
        try { gj = JSON.parse(reader.result); }
        catch (e) {
          status.innerHTML = `<p class="calc-invalid">That is not valid JSON. If it is a .shp, convert it to GeoJSON first — a browser cannot read a shapefile.</p>`;
          return;
        }
        const features = gj.type === "FeatureCollection" ? gj.features
          : gj.type === "Feature" ? [gj]
          : gj.type && gj.coordinates ? [{ type: "Feature", properties: {}, geometry: gj }] : null;
        if (!features || !features.length) {
          status.innerHTML = `<p class="calc-invalid">No features found. Expected a GeoJSON FeatureCollection.</p>`;
          return;
        }
        const polys = features.filter(x => x.geometry && /Polygon/.test(x.geometry.type)).length;
        const layer = {
          id: uid("geo"), name: panel.querySelector("#geo-name").value.trim() || f.name.replace(/\.[^.]+$/, ""),
          kind: panel.querySelector("#geo-kind").value, date: new Date().toISOString(),
          features: features.map(x => ({ properties: x.properties || {}, geometry: x.geometry })).filter(x => x.geometry)
        };
        state.geoLayers.push(layer);
        try { localStorage.setItem(STORE_KEY, JSON.stringify(state)); }
        catch (e) {
          state.geoLayers.pop();
          status.innerHTML = `<p class="calc-invalid">That layer is too large for browser storage. Simplify it first
            (in QGIS: Vector → Geometry Tools → Simplify, or clip it to your area of interest) and load it again.</p>`;
          return;
        }
        lastStatus = `<p class="muted small">Loaded <strong>${esc(layer.name)}</strong> — ${layer.features.length} feature(s),
          ${polys} polygon(s). ${polys ? "" : "No polygons, so points can be measured against it but not screened as inside or outside."}</p>`;
        draw();
      };
      reader.readAsText(f);
    }

    function screen() {
      const box = panel.querySelector("#geo-screen");
      const pts = allProjectPoints();
      const layers = state.geoLayers;
      if (!layers.length) {
        box.innerHTML = `<p class="muted small">Load a layer above and every coordinate the platform holds is screened against it.
          ${pts.length ? `${pts.length} coordinate(s) are ready to screen.` : "No coordinates recorded yet — add them on a client site, or in a ToR or ESIA coordinate table."}</p>`;
        return;
      }
      if (!pts.length) {
        box.innerHTML = `<p class="muted small">No coordinates to screen yet. Record them against a client site, or in a ToR or ESIA coordinate table, and they appear here.</p>`;
        return;
      }
      const buffer = Number(panel.querySelector("#geo-buffer").value) || 0;
      const html = layers.map(l => {
        const rows = screenPoints(pts, l, buffer);
        const inside = rows.filter(r => r.status === "inside").length;
        const near = rows.filter(r => r.status === "buffer").length;
        return `<h4>${esc(l.name)} <span class="muted small">(${esc(l.kind)})</span></h4>
          <div class="kpi-grid">
            ${kpiCard("Inside the layer", inside, inside ? "These need a determination before work proceeds." : "No point falls inside.", inside ? "critical" : "good")}
            ${kpiCard(`Within ${buffer} m`, near, near ? "Close enough that a setback may apply." : "None within the buffer.", near ? "warning" : "good")}
            ${kpiCard("Outside", rows.length - inside - near, "Beyond the buffer.")}
          </div>
          <div class="table-scroll"><table class="table">
            <thead><tr><th>Point</th><th>Source</th><th class="num">Lat</th><th class="num">Long</th><th>Nearest feature</th><th class="num">Distance</th><th>Result</th></tr></thead>
            <tbody>${rows.map(r => `<tr${r.status === "inside" ? ' class="row-overdue"' : ""}>
              <td>${esc(r.point.label)}</td><td class="small">${esc(r.point.source)}</td>
              <td class="num">${r.point.lat.toFixed(5)}</td><td class="num">${r.point.lng.toFixed(5)}</td>
              <td>${esc(r.feature)}</td>
              <td class="num">${r.status === "inside" ? "—" : Math.round(r.distance).toLocaleString() + " m"}</td>
              <td>${statusBadge(
                r.status === "inside" ? "Inside" : r.status === "buffer" ? "Within buffer" : "Outside",
                r.status === "inside" ? "critical" : r.status === "buffer" ? "warning" : "good")}</td></tr>`).join("")}
            </tbody></table></div>`;
      }).join("");
      box.innerHTML = html + `<p class="muted small">Distance is to the nearest mapped vertex of the feature, which can overstate
        the distance to a long straight boundary — treat a near miss as "check it properly". Screening uses the layer you loaded:
        it is only as current and as accurate as that layer, and the regulator's determination is the one that counts.</p>
        <div class="modal-actions"><button class="btn" id="geo-dl">Download screening result (.txt)</button></div>`;
      const dl = panel.querySelector("#geo-dl");
      if (dl) dl.addEventListener("click", () => {
        const lines = layers.map(l => {
          const rows = screenPoints(pts, l, buffer);
          return `LAYER: ${l.name} (${l.kind}) — ${l.features.length} features, loaded ${l.date.slice(0, 10)}\n` +
            rows.map(r => `  ${r.point.label} [${r.point.source}]  ${r.point.lat.toFixed(6)}, ${r.point.lng.toFixed(6)}\n` +
              `      ${r.status === "inside" ? "INSIDE" : r.status === "buffer" ? "WITHIN " + buffer + " m" : "OUTSIDE"} — ${r.feature}` +
              `${r.status === "inside" ? "" : ` (${Math.round(r.distance)} m to nearest mapped vertex)`}`).join("\n");
        }).join("\n\n");
        downloadText("Sensitive-Area-Screening.txt",
          `SENSITIVE AREA SCREENING\nGenerated ${today()}  |  Buffer ${buffer} m\n` +
          `Screened against layers loaded by the user. Only as current as those layers.\n` +
          `The regulator's determination is the one that counts.\n\n` + lines + "\n");
      });
    }

    draw();
    panel.addEventListener("input", (e) => { if (e.target.id === "geo-buffer") screen(); });
  }

  /* ============================ MAPS ============================ */
  function renderMaps(main) {
    main.appendChild(h(`
      <section>
        <h1>Maps & Site Visits</h1>
        <p class="muted">Client site locations on an ArcGIS (Esri) basemap — colour follows your selected theme.
          Load a sensitive-area layer below and every coordinate in the platform is screened against it.</p>
        <div class="card"><div id="verda-map" style="height:420px;border-radius:12px;overflow:hidden;"></div></div>
        <div id="geo-panel"></div>
        <div class="card">
          <h3>Add / edit site coordinates</h3>
          <table class="table"><thead><tr><th>Client</th><th>Lat</th><th>Lng</th><th></th></tr></thead>
          <tbody id="coord-rows">
            ${state.clients.map(c => `<tr>
              <td>${esc(c.name)}</td>
              <td><input class="coord-lat" data-id="${esc(c.id)}" value="${esc(c.lat ?? "")}" placeholder="e.g. 0.3476" /></td>
              <td><input class="coord-lng" data-id="${esc(c.id)}" value="${esc(c.lng ?? "")}" placeholder="e.g. 32.5825" /></td>
              <td><button class="btn btn-ghost btn-sm" data-save="${c.id}">Save</button></td>
            </tr>`).join("")}
          </tbody></table>
        </div>
        <div class="card">
          <h3>Virtual Site Inspections (Matterport)</h3>
          <p class="muted">Paste a Matterport share link (embed URL) to view a virtual walkthrough for a site visit.</p>
          <label>Matterport embed URL<input id="mp-url" placeholder="https://my.matterport.com/show/?m=..." /></label>
          <button class="btn" id="mp-load">Load walkthrough</button>
          <div id="mp-frame" class="mp-frame"></div>
        </div>
      </section>
    `));

    window.__verdaMapActive = true;
    if (typeof L === "undefined") {
      main.querySelector("#verda-map").innerHTML =
        `<div class="muted" style="padding:20px;text-align:center;">Map tiles couldn't load — check your internet connection (this pulls a public Leaflet + ArcGIS/Esri basemap over the network).</div>`;
    } else {
      VerdaLegal.gate(main.querySelector("#verda-map"), "Esri", () => {
        VerdaMap.init("verda-map", state.theme);
        VerdaMap.setMarkers(state.clients.filter(c => c.lat && c.lng));
      });
    }

    renderSensitiveAreas(main.querySelector("#geo-panel"));

    function refreshRows() {
      main.querySelectorAll("[data-save]").forEach(btn => btn.addEventListener("click", () => {
        const id = btn.dataset.save;
        const lat = parseFloat(main.querySelector(`.coord-lat[data-id="${id}"]`).value);
        const lng = parseFloat(main.querySelector(`.coord-lng[data-id="${id}"]`).value);
        const c = state.clients.find(c => c.id === id);
        if (!isNaN(lat) && !isNaN(lng)) { c.lat = lat; c.lng = lng; save(); VerdaMap.setMarkers(state.clients.filter(c => c.lat && c.lng)); }
      }));
    }
    refreshRows();

    main.querySelector("#mp-load").addEventListener("click", () => {
      const url = main.querySelector("#mp-url").value.trim();
      const frame = main.querySelector("#mp-frame");
      frame.innerHTML = "";
      if (!url) return;
      // A pasted link becomes part of the page, so only a real tour address may.
      let tour = null;
      try { tour = new URL(url); } catch { /* not an address */ }
      if (!tour || tour.protocol !== "https:" || tour.hostname !== "my.matterport.com") {
        frame.innerHTML = `<p role="alert">That is not a Matterport link. It should start with https://my.matterport.com/</p>`;
        return;
      }
      VerdaLegal.gate(frame, "Matterport", () => {
        const f = document.createElement("iframe");
        f.src = tour.href; f.title = "Matterport walkthrough"; f.allow = "xr-spatial-tracking"; f.allowFullscreen = true; f.referrerPolicy = "no-referrer";
        frame.append(f);
      });
    });
  }

  /* ============================ WORKFLOWS ============================
     A template is a procedure, not a checklist: it states what starts it,
     what "done" means, and for each step who does it, within how many days,
     and what evidence closes it. A run computes each step's due date from the
     start date and the step's own SLA — so a procedure that has stalled shows
     as stalled, which a row of unticked boxes does not. */

  function renderWorkflows(main) {
    const S = VERDA_SEED;
    const areas = [...new Set(S.workflowTemplates.map(w => w.area))];

    main.appendChild(h(`
      <section>
        <div class="page-header">
          <div class="page-header-text">
            <h1>Workflows</h1>
            <p class="muted">${S.workflowTemplates.length} procedures across ${areas.length} areas, ${S.workflowTemplates.reduce((a, w) => a + w.steps.length, 0)} steps in total.
              Each step carries the role that owns it, the days it should take, and the evidence that closes it.
              Start a run and Verda works out when each step is due.</p>
          </div>
        </div>
        <div class="tabs">
          <button class="tab-btn active" data-tab="runs">Active runs</button>
          <button class="tab-btn" data-tab="library">Procedure library</button>
        </div>
        <div id="wf-panel"></div>
      </section>
    `));
    const panel = main.querySelector("#wf-panel");

    const stepDue = (run, i) => {
      let days = 0;
      const tpl = S.workflowTemplates.find(t => t.id === run.templateId);
      for (let k = 0; k <= i; k++) days += Number(tpl.steps[k].days) || 0;
      return addDays(run.started || run.date.slice(0, 10), days);
    };

    /* ---------------- Active runs ---------------- */
    function runsPanel() {
      const runs = state.workflowRuns.slice().reverse();
      const openRuns = runs.filter(r => !r.closed);
      let overdueTotal = 0, dueSoon = 0;
      openRuns.forEach(r => {
        const tpl = S.workflowTemplates.find(t => t.id === r.templateId);
        if (!tpl) return;
        tpl.steps.forEach((st, i) => {
          if (r.done[i]) return;
          const d = daysUntil(stepDue(r, i));
          if (d < 0) overdueTotal++; else if (d <= 3) dueSoon++;
        });
      });

      panel.innerHTML = `
        <div class="card">
          <h3>Start a run</h3>
          <div class="form-row">
            <label>Procedure<select id="wf-start-tpl">${areas.map(a =>
              `<optgroup label="${esc(a)}">${S.workflowTemplates.filter(w => w.area === a).map(w =>
                `<option value="${esc(w.id)}">${esc(w.name)}</option>`).join("")}</optgroup>`).join("")}</select></label>
            <label>Client / site<select id="wf-start-client">${clientOptions()}</select></label>
            <label>Reference<input id="wf-start-ref" placeholder="What this run is about" /></label>
            <label>Start date<input id="wf-start-date" type="date" value="${today()}" /></label>
            <button class="btn btn-primary" id="wf-start">Start</button>
          </div>
          <div id="wf-start-preview" class="guide-box"></div>
        </div>

        <div class="grid grid-3">
          ${statCard("workflows", "Open runs", openRuns.length, `${runs.length - openRuns.length} closed.`)}
          ${statCard("risk", "Overdue steps", overdueTotal, overdueTotal ? "A procedure that has stalled." : "Nothing overdue.", overdueTotal > 0)}
          ${statCard("actions", "Due within 3 days", dueSoon, "Coming up.", dueSoon > 0)}
        </div>

        <div id="wf-runs"></div>`;

      function preview() {
        const tpl = S.workflowTemplates.find(t => t.id === panel.querySelector("#wf-start-tpl").value);
        panel.querySelector("#wf-start-preview").innerHTML = `
          <p><strong>Starts when:</strong> ${esc(tpl.trigger)}</p>
          <p><strong>Done means:</strong> ${esc(tpl.outcome)}</p>
          <p class="small muted">${tpl.steps.length} steps · target completion
            ${tpl.steps.reduce((a, x) => a + (Number(x.days) || 0), 0)} days from start.</p>`;
      }
      preview();
      panel.querySelector("#wf-start-tpl").addEventListener("change", preview);

      panel.querySelector("#wf-start").addEventListener("click", () => {
        const tpl = S.workflowTemplates.find(t => t.id === panel.querySelector("#wf-start-tpl").value);
        if (!requireClient(panel, "wf-start-client")) return;
        setCurrentClient(panel.querySelector("#wf-start-client").value);
        state.workflowRuns.push({
          id: uid("run"), templateId: tpl.id,
          client: panel.querySelector("#wf-start-client").value,
          ref: panel.querySelector("#wf-start-ref").value.trim(),
          started: panel.querySelector("#wf-start-date").value || today(),
          done: tpl.steps.map(() => false), notes: tpl.steps.map(() => ""),
          date: new Date().toISOString()
        });
        save(); runsPanel();
      });

      const box = panel.querySelector("#wf-runs");
      box.innerHTML = runs.map(run => {
        const tpl = S.workflowTemplates.find(t => t.id === run.templateId);
        if (!tpl) return "";
        const doneCount = run.done.filter(Boolean).length;
        const pct = Math.round((doneCount / tpl.steps.length) * 100);
        const overdue = tpl.steps.some((st, i) => !run.done[i] && daysUntil(stepDue(run, i)) < 0);
        return `<div class="card wf-run">
          <div class="wf-run-head">
            <div>
              <h3>${esc(tpl.name)}</h3>
              <p class="muted small">${esc(run.client || "Unassigned")}${run.ref ? " · " + esc(run.ref) : ""} · started ${esc(run.started || run.date.slice(0, 10))}</p>
            </div>
            <div class="wf-run-meta">
              ${statusBadge(run.closed ? "Closed" : overdue ? "Overdue" : pct === 100 ? "Complete" : `${pct}%`,
                run.closed ? "good" : overdue ? "critical" : pct === 100 ? "good" : "warning")}
              <button class="btn btn-ghost btn-sm" data-wf-del="${esc(run.id)}">Remove</button>
            </div>
          </div>
          <div class="wf-bar"><span style="width:${pct}%"></span></div>
          <div class="table-scroll"><table class="table wf-steps">
            <thead><tr><th></th><th>Step</th><th>Role</th><th>Due</th><th>Evidence required</th><th>Evidence reference</th></tr></thead>
            <tbody>${tpl.steps.map((st, i) => {
              const due = stepDue(run, i), left = daysUntil(due), late = !run.done[i] && left < 0;
              return `<tr${late ? ' class="row-overdue"' : ""}>
                <td><input type="checkbox" class="wf-step" data-run="${esc(run.id)}" data-idx="${i}" ${run.done[i] ? "checked" : ""} /></td>
                <td>${esc(st.task)}</td>
                <td class="small">${esc(st.role)}</td>
                <td class="small">${esc(due)}${run.done[i] ? "" : ` <span class="muted">(${left < 0 ? Math.abs(left) + "d late" : left + "d"})</span>`}</td>
                <td class="small muted">${esc(st.evidence)}</td>
                <td><input class="wf-note" data-run="${esc(run.id)}" data-idx="${i}" value="${esc(run.notes ? run.notes[i] || "" : "")}" placeholder="Record or file reference" /></td>
              </tr>`;
            }).join("")}</tbody></table></div>
          <div class="modal-actions">
            <button class="btn btn-ghost btn-sm" data-wf-dl="${esc(run.id)}">Download run record</button>
            <button class="btn btn-ghost btn-sm" data-wf-del="${esc(run.id)}">Delete run</button>
            ${pct === 100 && !run.closed ? `<button class="btn btn-primary btn-sm" data-wf-close="${esc(run.id)}">Close this run</button>` : ""}
          </div>
        </div>`;
      }).join("") || `<div class="card">${emptyState("workflows", "No runs yet. Start one above — Verda works out when each step falls due from the procedure's own timings.")}</div>`;

      box.querySelectorAll(".wf-step").forEach(cb => cb.addEventListener("change", () => {
        const run = state.workflowRuns.find(r => r.id === cb.dataset.run);
        run.done[Number(cb.dataset.idx)] = cb.checked;
        save(); runsPanel();
      }));
      box.querySelectorAll(".wf-note").forEach(inp => inp.addEventListener("input", () => {
        const run = state.workflowRuns.find(r => r.id === inp.dataset.run);
        if (!run.notes) run.notes = [];
        run.notes[Number(inp.dataset.idx)] = inp.value;
        save();
      }));
      box.querySelectorAll("[data-wf-del]").forEach(b => b.addEventListener("click", () => {
        const run = state.workflowRuns.find(r => r.id === b.dataset.wfDel);
        if (!run) return;
        if (!confirm(`Delete this workflow run? Its step record cannot be recovered.`)) return;
        state.workflowRuns = state.workflowRuns.filter(r => r.id !== b.dataset.wfDel);
        save(); runsPanel();
      }));
      box.querySelectorAll("[data-wf-close]").forEach(b => b.addEventListener("click", () => {
        state.workflowRuns.find(r => r.id === b.dataset.wfClose).closed = today();
        save(); runsPanel();
      }));
      box.querySelectorAll("[data-wf-dl]").forEach(b => b.addEventListener("click", () => {
        const run = state.workflowRuns.find(r => r.id === b.dataset.wfDl);
        const tpl = S.workflowTemplates.find(t => t.id === run.templateId);
        downloadText(`Workflow-${tpl.name.replace(/[^\w]+/g, "_")}.txt`,
          `${tpl.name.toUpperCase()}\nClient / site: ${run.client || "—"}${run.ref ? "\nReference: " + run.ref : ""}\n` +
          `Started: ${run.started || run.date.slice(0, 10)}\nStarts when: ${tpl.trigger}\nDone means: ${tpl.outcome}\n\n` +
          tpl.steps.map((st, i) => `[${run.done[i] ? "x" : " "}] ${i + 1}. ${st.task}\n      Role: ${st.role}  |  Due: ${stepDue(run, i)}` +
            `\n      Evidence required: ${st.evidence}\n      Evidence held: ${(run.notes && run.notes[i]) || "—"}`).join("\n\n") + "\n");
      }));
    }

    /* ---------------- Procedure library ---------------- */
    function libraryPanel() {
      panel.innerHTML = areas.map(area => `
        <h3 class="calc-group">${esc(area)}</h3>
        ${S.workflowTemplates.filter(w => w.area === area).map(w => `
          <div class="card">
            <h4>${esc(w.name)}</h4>
            <p class="muted small"><strong>Starts when:</strong> ${esc(w.trigger)}</p>
            <p class="muted small"><strong>Done means:</strong> ${esc(w.outcome)}</p>
            <details><summary>${w.steps.length} steps · ${w.steps.reduce((a, x) => a + x.days, 0)} days target</summary>
              <div class="table-scroll"><table class="table">
                <thead><tr><th class="num">#</th><th>Step</th><th>Role</th><th class="num">Days</th><th>Evidence</th></tr></thead>
                <tbody>${w.steps.map((st, i) => `<tr><td class="num">${i + 1}</td><td>${esc(st.task)}</td>
                  <td class="small">${esc(st.role)}</td><td class="num">${st.days}</td>
                  <td class="small muted">${esc(st.evidence)}</td></tr>`).join("")}</tbody></table></div>
            </details>
          </div>`).join("")}`).join("") +
        `<div class="modal-actions"><button class="btn" id="wf-lib-dl">Download every procedure (.txt)</button></div>`;
      panel.querySelector("#wf-lib-dl").addEventListener("click", () =>
        downloadText("Workflow-Procedures.txt", "WORKFLOW PROCEDURES\n\n" + areas.map(a =>
          `${a.toUpperCase()}\n` + S.workflowTemplates.filter(w => w.area === a).map(w =>
            `\n  ${w.name}\n      Starts when: ${w.trigger}\n      Done means: ${w.outcome}\n` +
            w.steps.map((st, i) => `      ${i + 1}. ${st.task}  [${st.role}, ${st.days}d] — ${st.evidence}`).join("\n")).join("\n")).join("\n\n")));
    }

    const panels = { runs: runsPanel, library: libraryPanel };
    runsPanel();
    main.querySelectorAll(".tab-btn").forEach(btn => btn.addEventListener("click", () => {
      main.querySelectorAll(".tab-btn").forEach(b => b.classList.remove("active"));
      btn.classList.add("active");
      panels[btn.dataset.tab]();
    }));
  }

  /* ============================ CLIENTS / CARE PLANS ============================ */
  function renderClients(main) {
    const S = VERDA_SEED;
    main.appendChild(h(`
      <section>
        <div class="page-header">
          <div class="page-header-text">
            <h1>Clients, Sub-contractors &amp; Workforce</h1>
            <p class="muted">Who you monitor, who works for them, and the hours behind every safety rate.
              A principal is answerable for the people its sub-contractors bring on site, so they are tracked here too — not as an afterthought.</p>
          </div>
        </div>
        <div class="tabs">
          <button class="tab-btn active" data-tab="clients">Clients &amp; care plans</button>
          <button class="tab-btn" data-tab="subs">Sub-contractors</button>
          <button class="tab-btn" data-tab="hours">Workforce &amp; hours</button>
        </div>
        <div id="client-panel"></div>
      </section>
    `));
    const panel = main.querySelector("#client-panel");

    /* ---------------- Clients ---------------- */
    function clientsPanel() {
      panel.innerHTML = `
        <div class="card">
          <h3>Add a client</h3>
          <div class="form-row">
            <input id="cl-name" placeholder="Client name" />
            <select id="cl-industry">${[...new Set(S.industries.map(i => i.group))].map(g =>
              `<optgroup label="${esc(g)}">${S.industries.filter(i => i.group === g).map(i =>
                `<option>${esc(i.name)}</option>`).join("")}</optgroup>`).join("")}</select>
            <select id="cl-country">${S.countries.map(c =>
              `<option value="${esc(c.id)}" ${c.id === state.country ? "selected" : ""}>${esc(c.name)}</option>`).join("")}</select>
            <input id="cl-site" placeholder="Site" />
            <select id="cl-plan"><option>Monthly</option><option>Quarterly</option></select>
            <input id="cl-nextvisit" type="date" title="Next visit" />
            <input id="cl-permit" type="date" title="Permit expiry" />
            <button class="btn btn-primary" id="cl-add">Add</button>
          </div>
        </div>
        <div class="card">
          <div class="table-scroll">
            <table class="table">
              <thead><tr><th>Client</th><th>Industry</th><th>Country</th><th>Site</th><th>Care Plan</th><th>Next visit</th><th>Permit expiry</th><th>Status</th><th></th></tr></thead>
              <tbody id="cl-rows"></tbody>
            </table>
          </div>
        </div>`;
      function refresh() {
        panel.querySelector("#cl-rows").innerHTML = state.clients.map(c => `
          <tr data-vdel-id="${esc(c.id)}"><td>${esc(c.name)}</td><td>${esc(c.industry)}</td><td>${esc(countryName(c.country))}</td>
          <td>${esc(c.site)}</td><td>${esc(c.plan)}</td><td>${esc(c.nextVisit)}</td>
          <td>${esc(c.permitExpiry)}</td><td><span class="badge">${esc(c.status)}</span></td>
          <td class="row-actions">${removeBtn(c.name)}</td></tr>`).join("")
          || `<tr><td colspan="9" class="muted">No clients yet. Add the first one above — every record in Verda is filed against a site.</td></tr>`;
        wireRemove(panel, "clients", c => `"${c.name}" and leave its records filed against a site that is no longer listed`, () => {
          refresh(); renderTopbar();
        });
      }
      refresh();
      panel.querySelector("#cl-add").addEventListener("click", () => {
        const name = panel.querySelector("#cl-name").value.trim();
        if (!name) { alert("Enter a client name."); return; }
        state.clients.push({
          id: uid("c"), name, industry: panel.querySelector("#cl-industry").value,
          country: panel.querySelector("#cl-country").value, site: panel.querySelector("#cl-site").value,
          plan: panel.querySelector("#cl-plan").value, nextVisit: panel.querySelector("#cl-nextvisit").value || "TBD",
          permitExpiry: panel.querySelector("#cl-permit").value || "TBD", status: "Active"
        });
        queuePush("clients", state.clients[state.clients.length - 1]);
        save(); refresh();
        panel.querySelector("#cl-name").value = ""; panel.querySelector("#cl-site").value = "";
      });
    }

    /* ---------------- Sub-contractors ---------------- */
    function subsPanel() {
      panel.innerHTML = `
        <div class="card">
          <h3>Register a sub-contractor</h3>
          <div class="form-row">
            <input id="sc-name" placeholder="Sub-contractor name" />
            <select id="sc-client">${clientOptions()}</select>
            <input id="sc-scope" placeholder="Scope of work" />
            <select id="sc-status">
              <option>Pre-qualification in progress</option><option>Approved</option>
              <option>Approved with conditions</option><option>Suspended</option><option>Not approved</option>
            </select>
            <input id="sc-insurance" type="date" title="Insurance expiry" />
            <input id="sc-contact" placeholder="EHS contact" />
            <button class="btn btn-primary" id="sc-add">Add</button>
          </div>
          <p class="muted small">Pre-qualification status is your record of a decision, not the decision itself — work through the checklist below before you mark one approved.</p>
        </div>
        <div class="card">
          <h3>Sub-contractor register</h3>
          <div class="table-scroll">
            <table class="table">
              <thead><tr><th>Sub-contractor</th><th>Client / site</th><th>Scope</th><th>Pre-qualification</th><th>Insurance expiry</th><th>EHS contact</th><th></th></tr></thead>
              <tbody id="sc-rows"></tbody>
            </table>
          </div>
        </div>
        <div class="card">
          <h3>Pre-qualification checklist</h3>
          <p class="muted small">${S.subcontractorPrequal.length} checks before award. Tick as you verify — this is a working sheet.</p>
          <ul class="checklist">${S.subcontractorPrequal.map(i => `<li><label><input type="checkbox"/> ${esc(i)}</label></li>`).join("")}</ul>
          <button class="btn" id="sc-download">Download checklist (.txt)</button>
        </div>`;
      const PQ_STATUS = { "Approved": "good", "Approved with conditions": "warning",
        "Pre-qualification in progress": "warning", "Suspended": "critical", "Not approved": "critical" };
      function refresh() {
        panel.querySelector("#sc-rows").innerHTML = state.subcontractors.map(sc => {
          const days = sc.insurance ? daysUntil(sc.insurance) : null;
          const expiring = days !== null && days < 30;
          return `<tr><td>${esc(sc.name)}</td><td>${esc(sc.client)}</td><td>${esc(sc.scope)}</td>
            <td>${statusBadge(sc.status, PQ_STATUS[sc.status] || "warning")}</td>
            <td${expiring ? ' class="row-overdue"' : ""}>${esc(sc.insurance || "—")}${
              days !== null && days < 0 ? " (expired)" : expiring ? ` (${days}d)` : ""}</td>
            <td>${esc(sc.contact || "—")}</td>
            <td class="row-actions"><button class="btn btn-ghost btn-sm" data-del="${esc(sc.id)}">Remove</button></td></tr>`;
        }).join("") || emptyState("people", "No sub-contractors registered. <strong>Every company that brings workers on site belongs here</strong> — their injuries count in your rates.", 7);
        panel.querySelectorAll("[data-del]").forEach(b => b.addEventListener("click", () => {
          const row = state.subcontractors.find(x => x.id === b.dataset.del);
          if (!row || !confirm(`Remove ${row.name} from the sub-contractor register? This cannot be undone.`)) return;
          state.subcontractors = state.subcontractors.filter(x => x.id !== b.dataset.del);
          queueDelete("subcontractors", row);
          save(); refresh();
        }));
      }
      refresh();
      panel.querySelector("#sc-add").addEventListener("click", () => {
        const name = panel.querySelector("#sc-name").value.trim();
        if (!name) { alert("Enter the sub-contractor's name."); return; }
        if (!requireClient(panel, "sc-client")) return;
        state.subcontractors.push({
          id: uid("sc"), name, client: panel.querySelector("#sc-client").value,
          scope: panel.querySelector("#sc-scope").value.trim(),
          status: panel.querySelector("#sc-status").value,
          insurance: panel.querySelector("#sc-insurance").value,
          contact: panel.querySelector("#sc-contact").value.trim()
        });
        queuePush("subcontractors", state.subcontractors[state.subcontractors.length - 1]);
        save(); refresh();
        panel.querySelector("#sc-name").value = ""; panel.querySelector("#sc-scope").value = "";
      });
      panel.querySelector("#sc-download").addEventListener("click", () =>
        downloadText("Subcontractor-Prequalification-Checklist.txt",
          "SUB-CONTRACTOR PRE-QUALIFICATION CHECKLIST\n\n" + S.subcontractorPrequal.map(i => `[ ] ${i}`).join("\n")));
    }

    /* ---------------- Workforce & hours ---------------- */
    function hoursPanel() {
      panel.innerHTML = `
        <div class="card notice-card">
          <h3>Why this matters</h3>
          <p>Every safety frequency rate is <em>events per ${VERDA_SEED.kpiExposureBase.toLocaleString()} hours worked</em>.
            Without hours there is no denominator, and Verda will show a dash rather than a zero that reads like good news.</p>
          <p class="small">Enter hours for each employer separately — your own workforce and each sub-contractor — and every KPI can be split between them.
            A site that reports only its direct employees' injuries is reporting a fiction.</p>
        </div>
        <div class="card">
          <h3>Record a period</h3>
          <div class="form-row">
            <label>Period<input id="wf-period" placeholder="e.g. October 2026" /></label>
            <label>Client / site<select id="wf-client">${clientOptions()}</select></label>
            <label>Employer type<select id="wf-type">${S.employerTypes.map(t => `<option>${esc(t)}</option>`).join("")}</select></label>
            <label>Employer name<input id="wf-employer" placeholder="Own workforce or sub-contractor" list="wf-employer-options" /></label>
          </div>
          <div class="form-row">
            <label>Headcount<input id="wf-head" type="number" min="0" /></label>
            <label>Of which female<input id="wf-female" type="number" min="0" /></label>
            <label>Hours worked<input id="wf-hours" type="number" min="0" placeholder="Total for the period" /></label>
            <button class="btn btn-primary" id="wf-add">Add period</button>
          </div>
          <datalist id="wf-employer-options">${state.subcontractors.map(sc => `<option value="${esc(sc.name)}"></option>`).join("")}</datalist>
        </div>
        <div class="card">
          <h3>Workforce &amp; hours register</h3>
          <div class="table-scroll">
            <table class="table">
              <thead><tr><th>Period</th><th>Client / site</th><th>Employer type</th><th>Employer</th><th>Headcount</th><th>Female</th><th>Hours</th><th></th></tr></thead>
              <tbody id="wf-rows"></tbody>
              <tfoot id="wf-total"></tfoot>
            </table>
          </div>
        </div>
        <div class="card"><h3>Hours by employer</h3><div id="wf-chart"></div></div>`;
      function refresh() {
        panel.querySelector("#wf-rows").innerHTML = state.workforce.slice().reverse().map(w => `
          <tr><td>${esc(w.period)}</td><td>${esc(w.client)}</td><td>${esc(w.employerType)}</td>
          <td>${esc(w.employer || "—")}</td><td>${Number(w.headcount) || 0}</td><td>${Number(w.female) || 0}</td>
          <td>${(Number(w.hours) || 0).toLocaleString()}</td>
          <td class="row-actions"><button class="btn btn-ghost btn-sm" data-del="${esc(w.id)}">Remove</button></td></tr>`).join("") ||
          emptyState("governance", "No hours recorded. Until they are, every frequency rate shows a dash rather than a zero — because a zero would read as good news.", 8);
        const tot = exposure();
        panel.querySelector("#wf-total").innerHTML = state.workforce.length
          ? `<tr><th colspan="4">Total</th><th>${tot.headcount}</th><th>${tot.female}</th><th>${tot.hours.toLocaleString()}</th><th></th></tr>` : "";
        panel.querySelectorAll("[data-del]").forEach(b => b.addEventListener("click", () => {
          const row = state.workforce.find(x => x.id === b.dataset.del);
          if (!row || !confirm(`Remove the ${row.period} hours for ${row.employer || row.employerType}? Every frequency rate recalculates without them.`)) return;
          state.workforce = state.workforce.filter(x => x.id !== b.dataset.del);
          queueDelete("workforce", row);
          save(); refresh();
        }));
        // hours by employer, biggest first
        const byEmp = new Map();
        state.workforce.forEach(w => {
          const k = w.employer || w.employerType;
          byEmp.set(k, (byEmp.get(k) || 0) + (Number(w.hours) || 0));
        });
        const rows = Array.from(byEmp, ([label, v]) => ({ label, values: { hours: v } }))
          .sort((a, b) => b.values.hours - a.values.hours).slice(0, 8);
        panel.querySelector("#wf-chart").innerHTML = rows.length
          ? groupedBarChart(rows, [{ key: "hours", label: "Hours worked" }], "Hours by employer", "Hours")
          : `<p class="muted small">Add a period above and the split appears here.</p>`;
      }
      refresh();
      panel.querySelector("#wf-add").addEventListener("click", () => {
        const period = panel.querySelector("#wf-period").value.trim();
        const hours = Number(panel.querySelector("#wf-hours").value);
        if (!period) { alert("Enter the period this covers, e.g. October 2026."); return; }
        if (!requireClient(panel, "wf-client")) return;
        if (!hours) { alert("Enter the hours worked — without them no frequency rate can be calculated."); return; }
        state.workforce.push({
          id: uid("wf"), period, client: panel.querySelector("#wf-client").value,
          employerType: panel.querySelector("#wf-type").value,
          employer: panel.querySelector("#wf-employer").value.trim(),
          headcount: Number(panel.querySelector("#wf-head").value) || 0,
          female: Number(panel.querySelector("#wf-female").value) || 0,
          hours
        });
        queuePush("workforce", state.workforce[state.workforce.length - 1]);
        save(); refresh();
        panel.querySelector("#wf-hours").value = ""; panel.querySelector("#wf-head").value = "";
        panel.querySelector("#wf-female").value = "";
      });
    }

    const panels = { clients: clientsPanel, subs: subsPanel, hours: hoursPanel };
    clientsPanel();
    main.querySelectorAll(".tab-btn").forEach(btn => btn.addEventListener("click", () => {
      main.querySelectorAll(".tab-btn").forEach(b => b.classList.remove("active"));
      btn.classList.add("active");
      panels[btn.dataset.tab]();
    }));
  }

  /* ============================ DOCUMENTS ============================ */
  function renderDocuments(main) {
    const templates = [
      { name: "Environmental Policy Template", body: "ENVIRONMENTAL POLICY TEMPLATE\n\n[Company Name] is committed to complying with all applicable environmental laws and regulations, preventing pollution, and continually improving environmental performance...\n\n1. Scope\n2. Commitments\n3. Roles & Responsibilities\n4. Review Cycle" },
      { name: "Waste Management Plan Template", body: "WASTE MANAGEMENT PLAN TEMPLATE\n\n1. Waste streams generated\n2. Segregation procedure\n3. Storage requirements\n4. Licensed transporter details\n5. Waste transfer record log\n6. Review and update schedule" },
      { name: "Emergency Response Plan Template", body: "EMERGENCY RESPONSE PLAN TEMPLATE\n\n1. Emergency scenarios covered\n2. Roles & responsibilities\n3. Evacuation procedure\n4. Emergency contacts\n5. Drill schedule and records" },
      { name: "Incident Report Form", body: "INCIDENT REPORT FORM\n\nDate/Time:\nLocation:\nPersons involved:\nDescription of incident:\nImmediate action taken:\nRoot cause (if known):\nCorrective action planned:\nReported by:" },
      { name: "PPE Register Template", body: "PPE REGISTER TEMPLATE\n\nEmployee Name | PPE Issued | Date Issued | Condition Checked | Replacement Due" },
      { name: "Permit Tracker Template", body: "PERMIT TRACKER TEMPLATE\n\nPermit Type | Issuing Authority | Issue Date | Expiry Date | Status | Renewal Action Owner" },
      { name: "ESMP Monitoring Log", body: "ESMP MONITORING LOG\n\nESMP Commitment | Monitoring Frequency | Last Checked | Result | Corrective Action" }
    ];
    main.appendChild(h(`
      <section>
        <h1>Documents Library</h1>
        <p class="muted">Standard compliance document templates — download and adapt for each client.</p>
        <div class="grid grid-2" id="doc-list"></div>
      </section>
    `));
    main.querySelector("#doc-list").innerHTML = templates.map((t, i) =>
      card(t.name, `<button class="btn" data-doc="${i}">Download</button>`)
    ).join("");
    main.querySelectorAll("[data-doc]").forEach(btn => btn.addEventListener("click", () => {
      const t = templates[parseInt(btn.dataset.doc, 10)];
      downloadText(t.name.replace(/\s+/g, "_") + ".txt", t.body);
    }));
  }

  /* ============================ CHECKLISTS ============================ */
  function renderChecklists(main) {
    const groups = [...new Set(VERDA_SEED.industries.map(i => i.group))];
    main.appendChild(h(`
      <section>
        <div class="page-header">
          <div class="page-header-text">
            <h1>Checklists & Regulatory Register</h1>
            <p class="muted">Sector checklists, the permits each jurisdiction requires, and who issues them.
              Everything on this page follows the jurisdiction selected in the top bar —
              currently <strong id="chk-country-name">${esc(COUNTRY().name)}</strong>.</p>
          </div>
        </div>
        <div class="tabs">
          <button class="tab-btn active" data-tab="industry">By sector</button>
          <button class="tab-btn" data-tab="permits">Permits &amp; approvals</button>
          <button class="tab-btn" data-tab="register">Regulators &amp; law</button>
          <button class="tab-btn" data-tab="hazards">Hazard library</button>
          <button class="tab-btn" data-tab="training">Training catalogue</button>
          <button class="tab-btn" data-tab="lists">Other registers</button>
          <button class="tab-btn" data-tab="apply">Where to apply</button>
          <button class="tab-btn" data-tab="officers">Officer contacts</button>
        </div>
        <div id="checklist-panel"></div>
        <div class="card notice-card">
          <h3>How current is this?</h3>
          <p>Compiled ${esc(VERDA_SEED.contentReview.compiled)} · next review due ${esc(VERDA_SEED.contentReview.verifyBy)} · owner: ${esc(VERDA_SEED.contentReview.owner)}.</p>
          <p class="small">${esc(VERDA_SEED.contentReview.note)}</p>
        </div>
      </section>
    `));
    const panel = main.querySelector("#checklist-panel");

    function industryPanel() {
      const c = COUNTRY();
      panel.innerHTML = `
        <div class="sector-banner"><h2></h2><p id="chk-count"></p></div>
        <div class="card">
          <label>Sector
            <select id="chk-industry">${groups.map(g =>
              `<optgroup label="${esc(g)}">${VERDA_SEED.industries.filter(i => i.group === g).map(i =>
                `<option value="${esc(i.id)}">${esc(i.name)}</option>`).join("")}</optgroup>`).join("")}</select>
          </label>
          <div id="chk-note"></div>
          <div id="chk-items"></div>
          <button class="btn" id="chk-download">Download checklist (.txt)</button>
        </div>`;
      function load() {
        const ind = VERDA_SEED.industries.find(i => i.id === panel.querySelector("#chk-industry").value);
        const note = ind.countryNotes && ind.countryNotes[c.id];
        const banner = panel.querySelector(".sector-banner");
        banner.dataset.photo = sectorPhoto(ind.id);
        banner.querySelector("h2").textContent = ind.name;
        panel.querySelector("#chk-count").textContent =
          `${ind.checklist.length} items · ${c.name}. Tick as you verify — nothing is saved, this is a working sheet.`;
        panel.querySelector("#chk-note").innerHTML = note
          ? `<div class="guide-box"><p><strong>${esc(c.name)}:</strong> ${esc(note)}</p></div>` : "";
        panel.querySelector("#chk-items").innerHTML =
          `<ul class="checklist">${ind.checklist.map(i =>
            `<li><label><input type="checkbox"/> ${esc(i)}</label></li>`).join("")}</ul>`;
      }
      const pick = panel.querySelector("#chk-industry");
      if (VERDA_SEED.industries.some(i => i.id === state.ui.checklistIndustry)) pick.value = state.ui.checklistIndustry;
      load();
      pick.addEventListener("change", () => { state.ui.checklistIndustry = pick.value; save(); load(); });
      panel.querySelector("#chk-download").addEventListener("click", () => {
        const ind = VERDA_SEED.industries.find(i => i.id === panel.querySelector("#chk-industry").value);
        const note = ind.countryNotes && ind.countryNotes[c.id];
        downloadText(`Checklist-${ind.name.replace(/[^\w]+/g, "_")}-${c.id.toUpperCase()}.txt`,
          `${ind.name.toUpperCase()} — COMPLIANCE CHECKLIST\nJurisdiction: ${c.name}\n` +
          `Compiled ${VERDA_SEED.contentReview.compiled}; verify against current law before use.\n\n` +
          (note ? `${c.name} note: ${note}\n\n` : "") +
          ind.checklist.map(i => `[ ] ${i}`).join("\n"));
      });
    }

    function permitsPanel() {
      const c = COUNTRY();
      panel.innerHTML = `
        <div class="card">
          <h3>Permits and approvals — ${esc(c.name)}</h3>
          <p class="muted small">Submissions are made in ${esc(c.reportingLanguage)}. Verify scope, fees and validity with the issuing authority: requirements turn on project type and scale.
            The <strong>Where to apply</strong> tab has the portal links for each of these.</p>
          <div class="table-scroll">
            <table class="table"><thead><tr><th>Permit / approval</th><th>Issuing authority</th><th>When it is needed</th></tr></thead>
            <tbody>${c.permits.map(p =>
              `<tr><td>${esc(p.permit)}</td><td>${esc(p.authority)}</td><td>${esc(p.when)}</td></tr>`).join("")}</tbody></table>
          </div>
          <button class="btn" id="permits-download">Download permit register (.txt)</button>
        </div>
        <div class="card">
          <h3>Generic EHS permit checklist (any jurisdiction)</h3>
          <p class="muted small">Use this where a country register has not been compiled yet — then map each line to the local authority.</p>
          <ul class="checklist">${VERDA_SEED.permitsChecklist.map(p =>
            `<li><label><input type="checkbox"/> ${esc(p)}</label></li>`).join("")}</ul>
        </div>`;
      panel.querySelector("#permits-download").addEventListener("click", () =>
        downloadText(`Permit-Register-${c.id.toUpperCase()}.txt`,
          `PERMITS AND APPROVALS — ${c.name.toUpperCase()}\n` +
          `Submissions in ${c.reportingLanguage}\nCompiled ${VERDA_SEED.contentReview.compiled}; verify before relying on it.\n\n` +
          c.permits.map(p => `[ ] ${p.permit}\n      Authority: ${p.authority}\n      When: ${p.when}`).join("\n\n")));
    }

    function registerPanel() {
      const c = COUNTRY();
      panel.innerHTML = `
        <div class="card">
          <h3>Regulators — ${esc(c.name)}</h3>
          <p class="muted small">Official language(s): ${esc(c.languages.join(", "))} · currency ${esc(c.currency)} · regulatory submissions in ${esc(c.reportingLanguage)}.</p>
          <div class="table-scroll">
            <table class="table"><thead><tr><th>Body</th><th>Short</th><th>What it regulates</th></tr></thead>
            <tbody>${c.regulators.map(r =>
              `<tr><td>${r.url ? extLink(r.url, r.name) : esc(r.name)}</td><td>${esc(r.abbr)}</td><td>${esc(r.remit)}</td></tr>`).join("")}</tbody></table>
          </div>
        </div>
        <div class="card">
          <h3>Principal instruments</h3>
          <div class="table-scroll">
            <table class="table"><thead><tr><th>Instrument</th><th>Reference</th><th>What it covers</th></tr></thead>
            <tbody>${c.laws.map(l =>
              `<tr><td>${esc(l.title)}</td><td>${esc(l.instrument)}</td><td>${esc(l.covers)}</td></tr>`).join("")}</tbody></table>
          </div>
          <p class="muted small">References are to the principal Act or regulation as commonly cited. Amendments and statutory instruments are frequent — always work from the current consolidated text.</p>
          <button class="btn" id="reg-download">Download register (.txt)</button>
        </div>`;
      panel.querySelector("#reg-download").addEventListener("click", () =>
        downloadText(`Regulatory-Register-${c.id.toUpperCase()}.txt`,
          `REGULATORY REGISTER — ${c.name.toUpperCase()}\nCompiled ${VERDA_SEED.contentReview.compiled}; review due ${VERDA_SEED.contentReview.verifyBy}\n\n` +
          `REGULATORS\n` + c.regulators.map(r => `  ${r.abbr === "—" ? "" : r.abbr + " — "}${r.name}\n      ${r.remit}`).join("\n") +
          `\n\nPRINCIPAL INSTRUMENTS\n` + c.laws.map(l => `  ${l.title} (${l.instrument})\n      ${l.covers}`).join("\n") +
          `\n\n${VERDA_SEED.contentReview.note}\n`));
    }

    /* ---- Hazard library ---- */
    function hazardsPanel() {
      const S = VERDA_SEED;
      const cats = [...new Set(S.hazardLibrary.map(hz => hz.category))];
      panel.innerHTML = `
        <div class="card">
          <h3>Hazard library</h3>
          <p class="muted small">${S.hazardLibrary.length} hazards across ${cats.length} categories, each with the controls normally expected.
            Pick any of these straight into the <a href="#/risk">Risk Register</a> and the controls come with it.</p>
          <label>Category<select id="hz-cat"><option value="">— all categories —</option>${
            cats.map(c => `<option>${esc(c)}</option>`).join("")}</select></label>
          <div class="table-scroll"><table class="table">
            <thead><tr><th>Category</th><th>Hazard</th><th>Controls normally expected</th></tr></thead>
            <tbody id="hz-rows"></tbody></table></div>
          <button class="btn" id="hz-download">Download hazard library (.txt)</button>
        </div>`;
      function load() {
        const cat = panel.querySelector("#hz-cat").value;
        const rows = S.hazardLibrary.filter(hz => !cat || hz.category === cat);
        panel.querySelector("#hz-rows").innerHTML = rows.map(hz =>
          `<tr><td>${esc(hz.category)}</td><td>${esc(hz.hazard)}</td><td>${esc(hz.controls)}</td></tr>`).join("");
      }
      load();
      panel.querySelector("#hz-cat").addEventListener("change", load);
      panel.querySelector("#hz-download").addEventListener("click", () =>
        downloadText("Hazard-Library.txt", "HAZARD LIBRARY\n\n" + cats.map(c =>
          `${c.toUpperCase()}\n` + S.hazardLibrary.filter(hz => hz.category === c)
            .map(hz => `  • ${hz.hazard}\n      Controls: ${hz.controls}`).join("\n")).join("\n\n")));
    }

    /* ---- Training catalogue ---- */
    function trainingPanel() {
      const S = VERDA_SEED;
      const cats = [...new Set(S.trainingCatalogue.map(t => t.category))];
      panel.innerHTML = `
        <div class="card">
          <h3>Training catalogue</h3>
          <p class="muted small">${S.trainingCatalogue.length} courses with the validity period Verda uses to calculate each refresher date.
            Recording one in <a href="#/training">Training &amp; Competency</a> sets the expiry automatically.</p>
          <label>Category<select id="tc-cat"><option value="">— all categories —</option>${
            cats.map(c => `<option>${esc(c)}</option>`).join("")}</select></label>
          <div class="table-scroll"><table class="table">
            <thead><tr><th>Course</th><th>Category</th><th class="num">Valid for</th><th>Typically required for</th></tr></thead>
            <tbody id="tc-rows"></tbody></table></div>
          <button class="btn" id="tc-download">Download catalogue (.txt)</button>
        </div>`;
      function load() {
        const cat = panel.querySelector("#tc-cat").value;
        panel.querySelector("#tc-rows").innerHTML = S.trainingCatalogue.filter(t => !cat || t.category === cat)
          .map(t => `<tr><td>${esc(t.name)}</td><td>${esc(t.category)}</td><td class="num">${t.validityMonths} months</td><td>${esc(t.roles)}</td></tr>`).join("");
      }
      load();
      panel.querySelector("#tc-cat").addEventListener("change", load);
      panel.querySelector("#tc-download").addEventListener("click", () =>
        downloadText("Training-Catalogue.txt", "TRAINING CATALOGUE\n\n" + cats.map(c =>
          `${c.toUpperCase()}\n` + S.trainingCatalogue.filter(t => t.category === c)
            .map(t => `  • ${t.name} — valid ${t.validityMonths} months (${t.roles})`).join("\n")).join("\n\n")));
    }

    /* ---- Everything else the platform draws its pick-lists from ---- */
    function listsPanel() {
      const S = VERDA_SEED;
      const simple = (title, note, items, render) => `
        <div class="card">
          <h3>${esc(title)} <span class="muted small">(${items.length})</span></h3>
          <p class="muted small">${esc(note)}</p>
          ${render(items)}
        </div>`;
      const asList = (items) => `<ul class="checklist compact-list">${items.map(i => `<li>${esc(i)}</li>`).join("")}</ul>`;
      const asTable = (cols) => (items) => `<div class="table-scroll"><table class="table">
        <thead><tr>${cols.map(c => `<th>${esc(c[0])}</th>`).join("")}</tr></thead>
        <tbody>${items.map(it => `<tr>${cols.map(c => `<td>${esc(String(it[c[1]] ?? ""))}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;

      panel.innerHTML =
        simple("Injury classification", "Decides which frequency rate an incident feeds. Get this wrong and every safety KPI is wrong.",
          S.injuryClassifications, asTable([["Code","code"],["Classification","label"],["What it means","desc"]])) +
        simple("Employer types", "Who the person works for. Every safety rate can be split on this.", S.employerTypes, asList) +
        simple("Immediate causes", "What happened at the sharp end.", S.causeTaxonomy.immediate, asList) +
        simple("Underlying causes", "Why the system allowed it — this is where corrective actions belong.", S.causeTaxonomy.underlying, asList) +
        simple("Permit to work types", "Each permit exists to guarantee one control.", S.permitToWorkTypes,
          asTable([["Permit","type"],["Validity","validity"],["The control it guarantees","key"]])) +
        simple("Emergency scenarios", "What an emergency plan and drill programme should cover.", S.emergencyScenarios, asList) +
        simple("Monitoring parameters", "Environmental and occupational parameters with their usual units.", S.monitoringParameters,
          asTable([["Medium","medium"],["Parameter","parameter"],["Unit","unit"]])) +
        simple("Waste streams", "Hazard classification and the normal disposal route for each stream.", S.wasteStreamLibrary,
          asTable([["Stream","stream"],["Class","class"],["Route","route"]])) +
        simple("Audit finding grades", "What each grade means and how quickly it should close.", S.auditFindingCategories,
          asTable([["Grade","category"],["Meaning","meaning"],["Closure target","target"]])) +
        simple("Job roles", "For competence matrices and training assignment.", S.jobRoles, asList) +
        simple("Document types", "What an EHS document register normally holds.", S.documentTypes, asList) +
        simple("KPI definitions", "Every automatically calculated figure, its formula and its source.", S.kpiDefinitions,
          asTable([["KPI","name"],["Formula","formula"],["Source","source"]]));
    }

    /* ---- Where to apply: the actual portals ---- */
    function applyPanel() {
      const c = COUNTRY();
      panel.innerHTML = `
        <div class="card notice-card">
          <h3>Applying in ${esc(c.name)}</h3>
          <p>Submissions are made in ${esc(c.reportingLanguage)}. Most of these need a government account created
            <em>before</em> you can start an application — set that up first, because it is usually the slowest step.</p>
          <p class="small">Links checked ${esc(VERDA_SEED.contentReview.linksChecked || VERDA_SEED.contentReview.compiled)}.
            Government portals are rebuilt and renamed often: if one fails, start from the regulator's own home page in the
            <strong>Regulators &amp; law</strong> tab rather than trusting a stale link.</p>
        </div>
        <div class="card">
          <h3>Application portals and guidance</h3>
          <div class="table-scroll">
            <table class="table">
              <thead><tr><th>Portal</th><th>What you do there</th></tr></thead>
              <tbody>${c.portals.map(x =>
                `<tr><td>${extLink(x.url, x.name)}</td><td>${esc(x.what)}</td></tr>`).join("")}</tbody>
            </table>
          </div>
          <button class="btn" id="apply-download">Download links (.txt)</button>
        </div>
        <div class="card">
          <h3>Regulator websites</h3>
          <div class="table-scroll">
            <table class="table">
              <thead><tr><th>Body</th><th>Regulates</th></tr></thead>
              <tbody>${c.regulators.map(r =>
                `<tr><td>${r.url ? extLink(r.url, r.name) : esc(r.name) + ' <span class="muted small">(no official site confirmed)</span>'}</td>
                <td>${esc(r.remit)}</td></tr>`).join("")}</tbody>
            </table>
          </div>
          <p class="muted small">Where no site is listed, Verda has not confirmed an official one — ask the authority directly
            rather than following a search result that looks plausible. A wrong portal is how application fees get paid to the wrong party.</p>
        </div>`;
      panel.querySelector("#apply-download").addEventListener("click", () =>
        downloadText(`Permit-Portals-${c.id.toUpperCase()}.txt`,
          `WHERE TO APPLY — ${c.name.toUpperCase()}\nSubmissions in ${c.reportingLanguage}\n` +
          `Links checked ${VERDA_SEED.contentReview.linksChecked || VERDA_SEED.contentReview.compiled}; portals change, verify before use.\n\n` +
          `APPLICATION PORTALS\n` + c.portals.map(x => `  ${x.name}\n      ${x.what}\n      ${x.url}`).join("\n\n") +
          `\n\nREGULATORS\n` + c.regulators.map(r => `  ${r.name}${r.url ? "\n      " + r.url : "  (no official site confirmed)"}\n      ${r.remit}`).join("\n")));
    }

    /* ---- Officer contacts: roles shipped, people kept by the user ---- */
    function officersPanel() {
      const c = COUNTRY();
      const roles = VERDA_SEED.officerRoles[c.id] || [];
      const STALE_DAYS = 180;

      function draw() {
        const mine = state.officerContacts.filter(x => x.country === c.id);
        panel.innerHTML = `
          <div class="card notice-card">
            <h3>Why Verda ships no names</h3>
            <p>These are individual public servants. They transfer, are promoted and are replaced constantly, and a stale name and
              number in a submitted report is worse than a blank line — someone calls a stranger, or a regulator reads a contact who
              left two years ago. Publishing officials' personal details is also not ours to do.</p>
            <p class="small">So Verda ships the <strong>roles</strong> — which posts exist in ${esc(c.name)}, what each is responsible for, and
              where the current holder sits — and gives you a register for the people you actually deal with, which flags a contact
              that has not been verified in ${STALE_DAYS} days.</p>
          </div>

          <div class="card">
            <h3>Statutory roles — ${esc(c.name)}</h3>
            <div class="table-scroll"><table class="table">
              <thead><tr><th>Role</th><th>Level</th><th>What they are responsible for</th><th>Where to find the current holder</th></tr></thead>
              <tbody>${roles.map(r => `<tr><td><strong>${esc(r.role)}</strong></td><td>${esc(r.level)}</td>
                <td class="small">${esc(r.remit)}</td><td class="small">${esc(r.find)}</td></tr>`).join("")}</tbody></table></div>
            <button class="btn" id="of-roles-dl">Download roles (.txt)</button>
          </div>

          <div class="card">
            <h3>Your contact register</h3>
            <div class="form-row">
              <label>Name<input id="of-name" placeholder="Post holder's name" /></label>
              <label>Role<select id="of-role">${roles.map(r => `<option>${esc(r.role)}</option>`).join("")}<option>Other</option></select></label>
              <label>District / county / province<input id="of-area" placeholder="Where they cover" /></label>
            </div>
            <div class="form-row">
              <label>Phone<input id="of-phone" placeholder="Office or mobile" /></label>
              <label>Email<input id="of-email" type="email" placeholder="Official address" /></label>
              <label>Last verified<input id="of-date" type="date" value="${today()}" /></label>
              <button class="btn btn-primary" id="of-add">Add contact</button>
            </div>
            <p class="muted small">Record how you verified it — a name taken from a two-year-old report is not verified.</p>
            <label>How this was verified<input id="of-how" placeholder="e.g. spoke to them on 14/09, or confirmed at the district office" /></label>
          </div>

          <div class="card">
            <h3>Contacts on file — ${esc(c.name)} <span class="muted small">(${mine.length})</span></h3>
            <div class="table-scroll"><table class="table">
              <thead><tr><th>Name</th><th>Role</th><th>Area</th><th>Phone</th><th>Email</th><th>Last verified</th><th></th></tr></thead>
              <tbody>${mine.map(x => {
                const age = x.verified ? Math.abs(daysUntil(x.verified)) : null;
                const stale = age === null || age > STALE_DAYS;
                return `<tr${stale ? ' class="row-overdue"' : ""}>
                  <td>${esc(x.name)}</td><td class="small">${esc(x.role)}</td><td>${esc(x.area || "—")}</td>
                  <td>${esc(x.phone || "—")}</td><td>${esc(x.email || "—")}</td>
                  <td>${esc(x.verified || "—")} ${statusBadge(stale ? "Verify" : `${age}d ago`, stale ? "warning" : "good")}</td>
                  <td class="row-actions">
                    <button class="btn btn-ghost btn-sm" data-of-ok="${esc(x.id)}" title="Confirm this is still current">Verified today</button>
                    <button class="btn btn-ghost btn-sm" data-of-del="${esc(x.id)}">Remove</button></td></tr>`;
              }).join("") || `<tr><td colspan="7" class="muted">No contacts recorded for ${esc(c.name)} yet. Add the people you actually deal with — starting with the district or county environment officer for each of your sites.</td></tr>`}
              </tbody></table></div>
            ${mine.length ? `<button class="btn" id="of-dl">Download contacts (.txt)</button>` : ""}
          </div>`;

        panel.querySelector("#of-add").addEventListener("click", () => {
          const name = panel.querySelector("#of-name").value.trim();
          if (!name) { alert("Enter the post holder's name."); return; }
          state.officerContacts.push({
            id: uid("of"), country: c.id, name,
            role: panel.querySelector("#of-role").value,
            area: panel.querySelector("#of-area").value.trim(),
            phone: panel.querySelector("#of-phone").value.trim(),
            email: panel.querySelector("#of-email").value.trim(),
            verified: panel.querySelector("#of-date").value || today(),
            how: panel.querySelector("#of-how").value.trim()
          });
          save(); draw();
        });
        panel.querySelectorAll("[data-of-ok]").forEach(b => b.addEventListener("click", () => {
          const x = state.officerContacts.find(y => y.id === b.dataset.ofOk);
          x.verified = today(); save(); draw();
        }));
        panel.querySelectorAll("[data-of-del]").forEach(b => b.addEventListener("click", () => {
          state.officerContacts = state.officerContacts.filter(y => y.id !== b.dataset.ofDel);
          save(); draw();
        }));
        panel.querySelector("#of-roles-dl").addEventListener("click", () =>
          downloadText(`Officer-Roles-${c.id.toUpperCase()}.txt`,
            `STATUTORY OFFICER ROLES — ${c.name.toUpperCase()}\n\n` +
            roles.map(r => `  ${r.role}  [${r.level}]\n      ${r.remit}\n      Where to find them: ${r.find}`).join("\n\n") +
            `\n\nVerda ships no names or numbers for these posts: holders change constantly and a stale contact is worse than a blank.\n`));
        const dl = panel.querySelector("#of-dl");
        if (dl) dl.addEventListener("click", () => downloadText(`Officer-Contacts-${c.id.toUpperCase()}.txt`,
          `OFFICER CONTACTS — ${c.name.toUpperCase()}\nExported ${today()}\n\n` +
          mine.map(x => `  ${x.name} — ${x.role}\n      Area: ${x.area || "—"}  |  Phone: ${x.phone || "—"}  |  Email: ${x.email || "—"}` +
            `\n      Last verified: ${x.verified || "never"}${x.how ? "  (" + x.how + ")" : ""}`).join("\n\n") + "\n"));
      }
      draw();
    }

    const panels = { industry: industryPanel, permits: permitsPanel, register: registerPanel,
      hazards: hazardsPanel, training: trainingPanel, lists: listsPanel, apply: applyPanel, officers: officersPanel };
    industryPanel();
    main.querySelectorAll(".tab-btn").forEach(btn => btn.addEventListener("click", () => {
      main.querySelectorAll(".tab-btn").forEach(b => b.classList.remove("active"));
      btn.classList.add("active");
      panels[btn.dataset.tab]();
    }));
  }

  /* ============================ CREDITS & BILLING ============================ */
  function renderCredits(main) {
    const packages = [{ credits: 500, label: "Starter" }, { credits: 1500, label: "Growth" }, { credits: 5000, label: "Scale" }];
    main.appendChild(h(`
      <section>
        <h1>Credits & Billing</h1>
        <p class="muted">Free platform access to start (${VERDA_SEED.freeSignupCredits} credits on sign-up), then buy credits as you go. AI drafting and ESIA processing use credits.</p>
        <div class="card"><h3>Your balance</h3><div class="stat">${state.user ? creditBalance() : "—"} credits</div>
          ${!state.user ? `<p class="muted">Log in or sign up to see your balance.</p>` : ""}</div>
        ${syncable() ? `<div id="cr-billing"></div>` : `<div class="grid grid-3" id="cr-packages">
          ${packages.map(p => `<div class="card"><h3>${p.label}</h3><div class="stat">${p.credits}</div>
            <button class="btn btn-primary" data-buy="${p.credits}">Simulate Purchase (Demo)</button></div>`).join("")}
        </div>`}
        <div class="card"><h3>Cost per action</h3>
          <ul class="checklist">
            <li>Verda Assistant — free to use. Downloading or sharing its report — ${VERDA_SEED.creditCosts.reportDownload} credits, once per report</li>
            <li>Verda Reporting AI draft — ${VERDA_SEED.creditCosts.aiDraft} credits</li>
            <li>ESIA processing submission — ${VERDA_SEED.creditCosts.esiaSubmit} credits</li>
            <li>Auto EHS / ESIA audit AI summary — ${VERDA_SEED.creditCosts.auditAiSummary} credits</li>
          </ul>
          ${syncable() ? "" : `<p class="muted small">Demo billing: this copy is not signed in to a Verda server, so these buttons only change the balance in this browser and take no money.</p>`}
        </div>
        <div class="card"><h3>Credit history on this device</h3><table class="table"><thead><tr><th>Date</th><th>Reason</th><th>Amount</th></tr></thead><tbody id="cr-ledger"></tbody></table></div>
        <div class="card" id="cr-server"><h3>Where your data lives</h3><p class="muted">Checking…</p></div>
      </section>
    `));

    /* People are entitled to know whether their site records are on this
       device or on a server, and whether that server is answering. Said
       plainly, not implied by whether a button works. */
    function serverPanel() {
      const box = main.querySelector("#cr-server");
      if (!apiOn()) {
        box.innerHTML = `<h3>Where your data lives</h3>
          <p>This is a trial copy of Verda, so <strong>everything you enter stays in this browser</strong>
             under one storage key. Clearing site data, or opening Verda in a different browser, means starting again.</p>
          <p class="muted small">To put it on a server, deploy the Verda server in <code>server/</code> and set
             <code>window.VERDA_API</code> to its address before <code>app.js</code> loads. The same screens then read
             and write there, and keep working when the connection drops.</p>`;
        return;
      }
      box.innerHTML = `<h3>Where your data lives</h3><p class="muted">Checking ${esc(api().baseUrl())}…</p>`;
      api().health().then(() => {
        box.innerHTML = `<h3>Where your data lives</h3>
          <p>${statusBadge("Server reachable", "good")} <code>${esc(api().baseUrl())}</code></p>
          ${state.user && state.user.server
            ? `<p>Signed in on the server as <strong>${esc(state.user.email)}</strong>${state.org && state.org.name ? ` for <strong>${esc(state.org.name)}</strong>${state.org.role ? ` (${esc(state.org.role)})` : ""}` : ""}.
                 Your credit balance above is the server's figure.</p>`
            : `<p>You are signed in on this device only. Log out and back in to attach this browser to the server session.</p>`}
          ${syncable() ? `<p>${pendingRows().length
              ? `${statusBadge(pendingRows().length + " row(s) not yet on the server", "warning")} \u2014 they are safe in this browser.`
              : statusBadge("Everything has reached the server", "good")}</p>
            <button class="btn" id="cr-sync">Sync now</button>
            <p class="small muted" id="cr-sync-msg">${esc(lastSyncNote)}</p>`
            : ""}
          <p class="muted small">Sites, incidents, risks, actions, training, equipment, sub-contractors and workforce hours
             are pushed to the server as you enter them, and queued here when it cannot be reached. Changes made on another
             device come back down on sign-in, when the connection returns, and whenever you press Sync now — including
             deletions, so a row withdrawn in the office does not reappear from a phone.</p>
          <p class="muted small">Generated reports and their photographs go up when you press <strong>Keep on the
             server</strong> on the report. That is what puts the evidence somewhere a cleared browser cache cannot
             reach, and what makes a share link for a regulator possible.</p>`;
        const syncBtn = box.querySelector("#cr-sync");
        if (syncBtn) {
          syncBtn.addEventListener("click", async () => {
            const msg = box.querySelector("#cr-sync-msg");
            syncBtn.disabled = true; msg.textContent = "Syncing\u2026";
            let r;
            try {
              r = await syncBoth();
            } catch (err) {
              lastSyncNote = `The server answered with: ${err.message}`;
              msg.textContent = lastSyncNote;
              syncBtn.disabled = false;
              return;
            }
            const up = r.total === 0
              ? "Nothing was waiting to go up"
              : `${r.pushed} of ${r.total} pushed${r.failed ? `, ${r.failed} still waiting${r.reason ? ` (${r.reason})` : ""}` : ""}`;
            const down = r.pulled ? `, ${r.pulled} row(s) came down from the server` : "";
            lastSyncNote = `${up}${down}.`;
            msg.textContent = lastSyncNote;
            syncBtn.disabled = false;
            // A pull changes what every screen shows, so the app re-renders —
            // and serverPanel() puts the note back when it does.
            if (r.pulled) route();
            else if (r.pushed) setTimeout(serverPanel, 1200);
          });
        }
      }).catch(() => {
        box.innerHTML = `<h3>Where your data lives</h3>
          <p>${statusBadge("Server not answering", "critical")} <code>${esc(api().baseUrl())}</code></p>
          <p>Verda is working from this browser's copy. Nothing is lost — records you enter now stay here until the
             server answers again.</p>`;
      });
    }
    serverPanel();
    function refresh() {
      main.querySelector("#cr-ledger").innerHTML = state.creditLedger.filter(t => state.user && t.user === state.user.email).slice().reverse()
        .map(t => `<tr><td>${esc(t.date.slice(0,10))}</td><td>${esc(t.reason)}</td><td>${t.amount > 0 ? "+" : ""}${esc(t.amount)}</td></tr>`).join("")
        || `<tr><td colspan="3" class="muted">No transactions yet.</td></tr>`;
    }
    refresh();
    if (main.querySelector("#cr-billing")) {
      renderBilling(main.querySelector("#cr-billing"), { plans: false, history: true });
      refreshCredits().then(() => { const el = main.querySelector(".stat"); if (el) el.textContent = creditBalance() + " credits"; }).catch(() => {});
    }
    main.querySelectorAll("[data-buy]").forEach(btn => btn.addEventListener("click", () => {
      if (!state.user) { alert("Log in first."); openAuthModal("login"); return; }
      addCredits(parseInt(btn.dataset.buy, 10), "Credit purchase (demo)");
      renderTopbar(); refresh();
      main.querySelector(".stat").textContent = creditBalance() + " credits";
      alert("Demo purchase complete — credits added.");
    }));
  }

  /* ============================ SKILLS ADVISOR ============================ */

  /* =========================================================================
     FREE PROJECT SCREENING

     The question a person with a plot of land actually has is "do I need an
     ESIA?", and the honest answer is "here is the tier your project falls in,
     here is why, and here is the schedule that decides it". That is what this
     produces.

     The engine is a published decision tree, not a model. It takes the highest
     tier produced by three things — the sector, the scale, and the sensitivity
     triggers — and it reports every answer that raised the outcome, so the
     reasoning can be read back and argued with. A screening opinion nobody can
     reproduce is worth nothing to a regulator.

     It is not a determination. Only the regulator screens a project.
     ========================================================================= */
  const TIER_ORDER = { none: 0, brief: 1, esia: 2 };
  const tierMax = (a, b) => (TIER_ORDER[b] > TIER_ORDER[a] ? b : a);

  function screeningState() {
    const s = state.screening = state.screening || {};
    ["sector", "scale", "projectName", "notes", "told"].forEach(k => { if (typeof s[k] !== "string") s[k] = ""; });
    // triggers: said yes. no: said no. unsure: asked, and they do not know.
    ["triggers", "no", "unsure", "photos", "talk"].forEach(k => { if (!Array.isArray(s[k])) s[k] = []; });
    if (!s.said) s.said = {};
    return state.screening;
  }

  // The band a scale figure falls in. Returns null when the sector is not
  // screened on scale at all, so the result can say so rather than imply a
  // threshold that does not exist.
  function scaleBandFor(sector, value) {
    const spec = VERDA_SEED.screeningScaleBands[sector.scale];
    if (!spec || !Number.isFinite(value)) return null;
    const band = spec.bands.find(b => b.max === null || value <= b.max);
    return band ? { tier: band.tier, spec } : null;
  }

  function screeningOutcome(ans, countryId) {
    const S = VERDA_SEED;
    const framework = S.screeningFramework[countryId];
    const sector = S.screeningSectors.find(x => x.id === ans.sector);
    if (!sector || !framework) return null;

    const reasons = [], flags = [];
    let tier = sector.mandatory ? "esia" : (sector.floor || "none");
    if (sector.mandatory) {
      reasons.push({ what: sector.label, why: "This sector sits on the mandatory list in every one of the six schedules Verda covers — the upper-tier study is the starting point, not the exception." });
    } else if (tier !== "none") {
      reasons.push({ what: sector.label, why: "This sector does not fall below the lower tier on its own, whatever its size." });
    }
    if (sector.note) flags.push(sector.note);

    const value = Number(ans.scale);
    const band = scaleBandFor(sector, value);
    if (band) {
      const before = tier;
      tier = tierMax(tier, band.tier);
      if (TIER_ORDER[band.tier] > TIER_ORDER[before]) {
        reasons.push({ what: `${fmtNum(value)} ${band.spec.unit}`, why: "At this scale the project moves up a tier in the bands a practitioner would apply. Confirm the figure against the schedule, which may use a different unit." });
      }
    }

    ans.triggers.forEach(id => {
      const t = S.screeningTriggers.find(x => x.id === id);
      if (!t) return;
      const before = tier;
      tier = tierMax(tier, t.tier);
      if (TIER_ORDER[t.tier] > TIER_ORDER[before]) reasons.push({ what: t.label, why: t.why });
      else reasons.push({ what: t.label, why: t.why, supporting: true });
      (t.flags || []).forEach(f => { if (!flags.includes(f)) flags.push(f); });
    });

    return { tier, reasons, flags, framework, sector, band, country: countryName(countryId), countryId };
  }

  // Which registered monitors could actually take this on. Service need follows
  // from the tier; sector and country must match what the monitor registered.
  function monitorsFor(outcome) {
    const need = outcome.tier === "esia" ? "esia" : outcome.tier === "brief" ? "projectbrief" : "screening";
    return (state.monitors || []).filter(m =>
      (m.countries || []).includes(outcome.countryId) &&
      ((m.services || []).includes(need) || (m.services || []).includes("esia")));
  }

  const TIER_COPY = {
    none: { badge: "good", head: "No environmental study is indicated",
            lead: "Nothing you have told us puts this project on the screening schedule. That is not the same as needing no permits — it means the environmental study is not the gate." },
    brief: { badge: "warning", head: "The lower tier applies",
             lead: "This project looks like it needs the shorter submission, not the full study. The regulator can still ask for more after reading it." },
    esia: { badge: "critical", head: "A full study is indicated",
            lead: "This project falls in the upper tier. Budget for a full study with stakeholder consultation — it is the long path, and starting it late is what delays projects." }
  };

  /* The questions Verda asks when something is still open, a few at a time. */
  const SCREEN_ASKS = [
    ["Where is it? Tick what is true.", ["wetland", "protected", "water", "transboundary"]],
    ["What will it use, or give off? Tick what is true.", ["groundwater", "effluent", "air", "hazardous", "explosives"]],
    ["Who and what is there now? Tick what is true.", ["resettlement", "settlement", "clearing", "heritage"]]
  ];
  const SCREEN_TRIES = ["A 3 hectare stone quarry with blasting, 300 m from a village", "40 apartments in Kigali, on land that is already cleared", "A coffee washing station beside a river in Kenya"];
  const screenLabel = (id) => VERDA_SEED.screeningTriggers.find(t => t.id === id).label;
  const screenFact = (ans, id) => ans.triggers.includes(id) ? "yes" : ans.no.includes(id) ? "no" : ans.unsure.includes(id) ? "unsure" : "";
  // Facts nobody has settled. A blank must never read as a "no".
  const screenOpen = (ans) => VERDA_SEED.screeningTriggers.map(t => t.id).filter(id => !["yes", "no"].includes(screenFact(ans, id)));

  function renderScreening(main) {
    const S = VERDA_SEED;
    const ans = screeningState();
    const sectorOf = () => S.screeningSectors.find(x => x.id === ans.sector);
    const sizeSpec = () => { const s = sectorOf(); return s ? S.screeningScaleBands[s.scale] : null; };
    let ai = null, busy = null;          // who answers typed questions; the message being answered

    main.appendChild(h(`
      <section>
        <div class="page-header">
          <div class="page-header-text">
            <h1>${T().screening}</h1>
            <p class="muted">Tell Verda what you want to build. It works out which environmental study you need, and why. Free, no account needed.</p>
          </div>
        </div>
        <div class="screen-grid">
          <div class="card" id="scr-chat"></div>
          <div class="card" id="scr-known"></div>
        </div>
        <div class="card" id="scr-body" tabindex="-1" hidden></div>
        <p class="small muted">Only the regulator decides, and its lists change. Use this to know what to expect, then confirm it. It is not legal advice.</p>
      </section>`));
    const chat = main.querySelector("#scr-chat"), known = main.querySelector("#scr-known"), result = main.querySelector("#scr-body");

    /* ---- the facts ---- */
    function setFact(id, answer, quote, check) {
      ["triggers", "no", "unsure"].forEach(k => { ans[k] = ans[k].filter(x => x !== id); });
      const into = { yes: "triggers", no: "no", unsure: "unsure" }[answer];
      if (into) ans[into].push(id);
      delete ans.said[id];
      if (quote || check) ans.said[id] = { quote: quote || "", check: !!check };
    }
    function setSector(id) {
      if (id === ans.sector) return;
      ans.sector = id; ans.scale = ""; ans.sizeUnsure = false; delete ans.said.size;
    }
    function setSize(value) { ans.sizeUnsure = value === "unsure"; ans.scale = value === "unsure" ? "" : value; delete ans.said.size; }
    function setCountry(id) { if (id === state.country) return; state.country = id; const top = document.getElementById("country-select"); if (top) top.value = id; }

    // The next thing worth asking, or null when everything has an answer.
    function next() {
      if (!ans.sector) return { kind: "sector", text: "What are you planning to build or run?" };
      if (sizeSpec() && ans.scale === "" && !ans.sizeUnsure) return { kind: "size", text: `${sizeSpec().label} A guess is fine.` };
      for (const [text, ids] of SCREEN_ASKS) {
        const open = ids.filter(id => !screenFact(ans, id));
        if (open.length) return { kind: "facts", text, ids: open };
      }
      return null;
    }
    const outcome = () => screeningOutcome(ans, state.country);
    const studyOf = (out) => out.tier === "esia" ? out.framework.upper : out.tier === "brief" ? out.framework.lower : null;
    const nameOf = (out) => studyOf(out) ? studyOf(out).name : "No environmental study";

    const tell = (text) => ans.talk.push({ who: "verda", text });
    /* After any change: say the result once it is reached, and again if it moves. */
    function settle() {
      const out = outcome();
      if (!next() && out && ans.told !== `${state.country}:${out.tier}`) {
        const open = screenOpen(ans).length;
        tell(`${ans.told ? "That changes the result" : "Your result"}: ${nameOf(out)}. ${out.framework.authority} decides.${open && out.tier !== "esia" ? " Some things are not certain yet, and they could raise it." : ""} The reasons are below.`);
        ans.told = `${state.country}:${out.tier}`;
        ans.shown = true;
      }
      ans.talk = ans.talk.slice(-60);
      save(); draw();
    }
    // Tapped answers go straight in: they are exact already, so no AI is asked.
    function tapped(ask, text) { tell(ask.text); ans.talk.push({ who: "you", text }); settle(); focusNext(); }
    function focusNext() {
      const el = chat.querySelector("[data-next] legend, [data-next] h3") || chat.querySelector("#scr-say");
      if (el) { if (el.id !== "scr-say") el.tabIndex = -1; el.focus({ preventScroll: true }); el.scrollIntoView({ block: "nearest" }); }
    }

    /* ---- a typed message ---- */
    async function send(message) {
      const ask = next(), out = ans.shown ? outcome() : null, before = ans.talk.slice(-6).map(t => ({ who: t.who === "you" ? "User" : "Verda", text: t.text }));
      ans.talk.push({ who: "you", text: message });
      const mine = busy = new AbortController();
      save(); draw();
      try {
        const got = await assistant().screen({
          message, history: before, country: state.country, sector: ans.sector, size: ans.sizeUnsure ? "not sure" : ans.scale ? `${ans.scale} ${sizeSpec() ? sizeSpec().unit : ""}` : "",
          facts: Object.fromEntries(S.screeningTriggers.map(t => [t.id, screenFact(ans, t.id)]).filter(x => x[1])), asked: ask && ask.ids || [],
          result: out ? `${nameOf(out)}, decided by ${out.framework.authority}. Basis: ${studyOf(out) ? studyOf(out).basis : "nothing reported puts it on the list"}. Reasons: ${out.reasons.map(r => `${r.what}: ${r.why}`).join(" ")}` : ""
        }, mine.signal);
        if (mine.signal.aborted) return;
        if (got.country) setCountry(got.country);
        if (got.sector) setSector(got.sector);
        if (got.size && sizeSpec()) { setSize(got.size.value); if (got.size.value !== "unsure") ans.said.size = { quote: got.size.quote, check: !got.size.heard }; }
        // An answer the person already gave is only replaced by their own words.
        got.facts.forEach(f => { if (f.heard || !screenFact(ans, f.id)) setFact(f.id, f.answer, f.quote, !f.heard); });
        if (got.name && !ans.projectName) ans.projectName = got.name;
        tell(got.reply || "Thank you. I have noted that.");
      } catch (err) {
        if (mine.signal.aborted) return;
        tell(`${err.message} You can carry on by tapping the answers below.`);
      } finally { if (busy === mine) busy = null; }
      if (chat.isConnected) { settle(); focusNext(); } else save();
    }

    /* ---- drawing ---- */
    function draw() { drawChat(); drawKnown(); drawResult(); }

    function drawChat() {
      const ask = busy ? null : next(), typing = ai && ai !== "none", typed = chat.querySelector("#scr-say"), draft = typed ? typed.value : "";
      const start = !ans.talk.length;
      chat.innerHTML = `
        <div class="screen-head"><h2>${start ? "What do you want to build?" : "Your project"}</h2>
          <label class="screen-country">Country <select id="scr-country">${S.countries.map(c => `<option value="${esc(c.id)}" ${c.id === state.country ? "selected" : ""}>${esc(c.name)}</option>`).join("")}</select></label></div>
        <div class="chat-log" role="log" aria-live="polite">
          ${ans.talk.map(t => `<div class="say say-${t.who === "you" ? "you" : "verda"}"><p>${esc(t.text)}</p></div>`).join("")}
          ${busy ? `<div class="say say-verda"><p>Thinking <button class="btn btn-ghost btn-sm" data-stop>Stop</button></p></div>` : ""}
        </div>
        ${start && typing ? `<p>Say it in your own words, in any language: what, how big, where, and what is around it.</p>` : ""}
        ${start && typing ? "" : ask ? asking(ask) : ""}
        ${typing ? `<form class="chat-form"><label class="sr-only" for="scr-say">Your message</label>
          <textarea id="scr-say" rows="${start ? 3 : 2}" maxlength="2000" placeholder="${start ? "For example: " + esc(SCREEN_TRIES[0]) : ask ? "Or answer in your own words, or ask a question" : "Ask about your result, or correct something"}"></textarea>
          <button class="btn btn-primary" ${busy ? "disabled" : ""}>Send</button></form>
          ${start ? `<div class="chips" style="margin-top:12px">${SCREEN_TRIES.map(x => `<button class="btn btn-sm" data-try>${esc(x)}</button>`).join("")}</div>
            <div class="modal-actions"><button class="btn btn-ghost" data-tap>I would rather tap answers</button></div>` : ""}
          <p class="muted small">What you type goes to Claude, the AI made by Anthropic${ai === "page" ? ", on your own Claude account" : ""}. Leave out names and phone numbers. AI can be wrong, so check what it understood.</p>`
        : ai ? `<p class="muted small">The AI is not connected, so tap the answers. The result is worked out the same way.</p>` : ""}
        ${start ? "" : `<div class="modal-actions">${ask && ans.sector && !ans.shown ? `<button class="btn" data-now>Show the result so far</button>` : ""}<button class="btn btn-ghost" id="scr-restart">Start again</button></div>`}`;

      const say = chat.querySelector("#scr-say"), form = chat.querySelector(".chat-form");
      chat.querySelector("#scr-country").addEventListener("change", e => { setCountry(e.target.value); settle(); });
      if (form) {
        say.value = draft;
        say.addEventListener("keydown", e => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); form.requestSubmit(); } });
        form.addEventListener("submit", e => { e.preventDefault(); const m = say.value.trim(); if (!m || busy) return; say.value = ""; send(m); });
      }
      chat.querySelectorAll("[data-try]").forEach(b => b.addEventListener("click", () => { say.value = b.textContent; say.focus(); }));
      const on = (q, fn) => { const el = chat.querySelector(q); if (el) el.addEventListener("click", fn); };
      on("[data-tap]", () => { tell("Good. Tap the answers, and Verda does the rest."); settle(); focusNext(); });
      on("[data-stop]", () => { busy.abort(); busy = null; tell("Stopped."); settle(); });
      on("[data-now]", () => { ans.shown = true; save(); draw(); result.focus(); });
      on("#scr-restart", () => {
        if (!confirm("Clear this project and start again?")) return;
        if (busy) busy.abort();
        busy = null;
        Object.keys(ans).forEach(k => delete ans[k]);
        screeningState(); save(); draw();
        const first = chat.querySelector("#scr-say"); if (first) first.focus();
      });
      wireAsking(ask);
      const last = chat.querySelector(".chat-log").lastElementChild;
      if (last) { const log = chat.querySelector(".chat-log"); log.scrollTop = log.scrollHeight; }
    }

    function asking(ask) {
      if (ask.kind === "sector") return `<div class="screen-ask" data-next><h3>${esc(ask.text)}</h3>
        <div class="sector-chips">${S.screeningSectors.map(x => `<button class="sector-chip" data-sector="${esc(x.id)}">${esc(x.label)}</button>`).join("")}</div></div>`;
      if (ask.kind === "size") return `<form class="screen-ask" data-next data-size><h3>${esc(ask.text)}</h3>
        <div class="screen-size"><label>Size in ${esc(sizeSpec().unit)}<input id="scr-scale" type="number" step="any" min="0" inputmode="decimal" required /></label>
        <button class="btn btn-primary">Next</button><button type="button" class="btn" data-dunno>I do not know</button></div></form>`;
      return `<form class="screen-ask" data-next data-facts><fieldset><legend>${esc(ask.text)}</legend>
        ${ask.ids.map(id => `<label class="screen-tick"><input type="checkbox" value="${esc(id)}" /> <span>${esc(screenLabel(id))}</span></label>`).join("")}</fieldset>
        <div class="screen-size"><button class="btn btn-primary">None of these</button><button type="button" class="btn" data-dunno>I am not sure</button></div></form>`;
    }
    function wireAsking(ask) {
      const box = chat.querySelector("[data-next]");
      if (!box || !ask) return;
      box.querySelectorAll("[data-sector]").forEach(b => b.addEventListener("click", () => { setSector(b.dataset.sector); tapped(ask, b.textContent); }));
      if (ask.kind === "size") {
        box.addEventListener("submit", e => { e.preventDefault(); const v = Number(box.querySelector("#scr-scale").value); if (!(v > 0)) return alert("Enter a size above zero, or press \"I do not know\"."); setSize(String(v)); tapped(ask, `${fmtNum(v)} ${sizeSpec().unit}`); });
        box.querySelector("[data-dunno]").addEventListener("click", () => { setSize("unsure"); tapped(ask, "I do not know the size."); });
      }
      if (ask.kind === "facts") {
        const ticks = [...box.querySelectorAll("input")], go = box.querySelector(".btn-primary"), dunno = box.querySelector("[data-dunno]"), low = (id) => screenLabel(id).replace(/^./, c => c.toLowerCase());
        // The buttons always say what the boxes left empty will be taken to mean.
        box.addEventListener("change", () => { const some = ticks.some(t => t.checked); go.textContent = some ? "Only what I ticked" : "None of these"; dunno.textContent = some ? "Not sure about the rest" : "I am not sure"; });
        const answer = (rest) => {
          const yes = ticks.filter(t => t.checked).map(t => t.value);
          ask.ids.forEach(id => setFact(id, yes.includes(id) ? "yes" : rest));
          tapped(ask, yes.length ? `Yes: ${yes.map(low).join("; ")}.${yes.length < ask.ids.length ? (rest === "no" ? " Not the others." : " Not sure about the others.") : ""}` : rest === "no" ? "None of these." : "I am not sure about these.");
        };
        box.addEventListener("submit", e => { e.preventDefault(); answer("no"); });
        dunno.addEventListener("click", () => answer("unsure"));
      }
    }

    /* What Verda has understood, all of it correctable. */
    function drawKnown() {
      const out = outcome(), spec = sizeSpec(), wasOpen = known.querySelector("[data-facts-list]"), n = S.screeningTriggers.length - S.screeningTriggers.filter(t => !screenFact(ans, t.id)).length;
      const words = (k) => { const s = ans.said[k]; return s ? `<small class="${s.check ? "screen-check" : "muted"}">${s.check ? "Please check this one. The AI understood it, but it is not in your words." : s.quote ? `You said: “${esc(s.quote)}”` : ""}</small>` : ""; };
      const doubt = Object.values(ans.said).some(s => s.check);
      known.innerHTML = `<h2>What Verda understood</h2>
        ${out ? `<p>${statusBadge(ans.shown && !next() ? "Result" : "So far", TIER_COPY[out.tier].badge)} <strong>${esc(nameOf(out))}</strong></p>` : `<p class="muted">This fills in as you talk. You can correct anything.</p>`}
        <label>Project type<select id="k-sector"><option value="">Not said yet</option>${S.screeningSectors.map(x => `<option value="${esc(x.id)}" ${x.id === ans.sector ? "selected" : ""}>${esc(x.label)}</option>`).join("")}</select></label>
        ${spec ? `<label>Size in ${esc(spec.unit)}<input id="k-size" type="number" step="any" min="0" value="${esc(ans.scale)}" placeholder="${ans.sizeUnsure ? "Not known" : "Not said yet"}" /></label>${words("size")}` : ""}
        <details data-facts-list ${(wasOpen ? wasOpen.open : false) || doubt ? "open" : ""}><summary>The site: ${n} of ${S.screeningTriggers.length} answered</summary>
          <ul class="screen-facts">${S.screeningTriggers.map(t => { const v = screenFact(ans, t.id); return `<li><label><span>${esc(t.label)}</span>
            <select data-fact="${esc(t.id)}">${[["", "Not said"], ["yes", "Yes"], ["no", "No"], ["unsure", "Not sure"]].map(([a, l]) => `<option value="${a}" ${a === v ? "selected" : ""}>${l}</option>`).join("")}</select></label>${words(t.id)}</li>`; }).join("")}</ul></details>
        <details data-extra><summary>Add pictures or a map point (optional)</summary><div data-evidence></div></details>`;
      const shift = () => { if (!ans.talk.length) tell("Noted."); settle(); };
      known.querySelector("#k-sector").addEventListener("change", e => { setSector(e.target.value); shift(); });
      const size = known.querySelector("#k-size");
      if (size) size.addEventListener("change", () => { const v = Number(size.value); setSize(v > 0 ? String(v) : ""); shift(); });
      known.querySelectorAll("[data-fact]").forEach(s => s.addEventListener("change", () => { const id = s.dataset.fact; setFact(id, s.value); shift(); const again = known.querySelector(`[data-fact="${id}"]`); if (again) again.focus(); }));
      const extra = known.querySelector("[data-extra]");
      extra.open = !!drawKnown.extra;
      extra.addEventListener("toggle", () => { drawKnown.extra = extra.open; });
      evidence(extra.querySelector("[data-evidence]"));
    }

    function evidence(body) {
      body.innerHTML = `
        <p class="muted small">These stay on this device and are not sent to the AI. They go on the note you can download.</p>
        <label>Project name<input id="scr-name" value="${esc(ans.projectName || "")}" /></label>
        <div class="form-row">
          <label>Latitude<input id="scr-lat" class="mono" value="${esc(ans.coords ? ans.coords.lat : "")}" /></label>
          <label>Longitude<input id="scr-lng" class="mono" value="${esc(ans.coords ? ans.coords.lng : "")}" /></label>
        </div>
        <button class="btn btn-sm" id="scr-pick">${icon("maps")}Pick on a map</button>
        <div class="dropzone" id="scr-drop" tabindex="0" role="button" style="margin-top:12px"><p><strong>Add photographs or a map</strong></p></div>
        <input type="file" id="scr-file" accept="image/*" multiple hidden />
        <div class="photo-grid" id="scr-photos"></div>`;
      const q = (s) => body.querySelector(s), grid = q("#scr-photos"), lat = q("#scr-lat"), lng = q("#scr-lng"), drop = q("#scr-drop"), file = q("#scr-file");
      const paint = () => {
        grid.innerHTML = ans.photos.map((ph, i) => `
          <figure class="photo-card"><img src="${esc(ph.src)}" alt="${esc(ph.caption || "Site photograph")}" />
            <input class="photo-caption" data-cap="${i}" value="${esc(ph.caption || "")}" placeholder="What this shows" aria-label="What this shows" />
            <button class="btn btn-ghost btn-sm" data-rm="${i}" style="margin-top:6px">Remove</button></figure>`).join("");
        grid.querySelectorAll("[data-rm]").forEach(b => b.addEventListener("click", () => { ans.photos.splice(Number(b.dataset.rm), 1); save(); paint(); }));
        grid.querySelectorAll("[data-cap]").forEach(inp => inp.addEventListener("input", () => { ans.photos[Number(inp.dataset.cap)].caption = inp.value; save(); }));
      };
      const take = async (files) => {
        for (const f of [...files].slice(0, 8 - ans.photos.length)) {
          try { ans.photos.push({ src: await compressImage(f, 900, 0.7), caption: "" }); }
          catch (e) { alert("That file could not be read as an image."); }
        }
        save(); paint();
      };
      const setCoords = () => {
        const a = parseFloat(lat.value), b = parseFloat(lng.value);
        ans.coords = (Math.abs(a) <= 90 && Math.abs(b) <= 180) ? { lat: a, lng: b } : null;
        save();
      };
      q("#scr-name").addEventListener("input", e => { ans.projectName = e.target.value; save(); });
      lat.addEventListener("input", setCoords); lng.addEventListener("input", setCoords);
      q("#scr-pick").addEventListener("click", () => openCoordPicker((la, ln) => { lat.value = la; lng.value = ln; setCoords(); }));
      drop.addEventListener("click", () => file.click());
      drop.addEventListener("keydown", e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); file.click(); } });
      file.addEventListener("change", e => take(e.target.files));
      drop.addEventListener("dragover", e => { e.preventDefault(); drop.classList.add("dropzone-active"); });
      drop.addEventListener("dragleave", () => drop.classList.remove("dropzone-active"));
      drop.addEventListener("drop", e => { e.preventDefault(); drop.classList.remove("dropzone-active"); take(e.dataTransfer.files); });
      paint();
    }

    /* ---- the result ---- */
    function drawResult() {
      const body = result, out = outcome();
      body.hidden = !(out && ans.shown);
      if (body.hidden) { body.innerHTML = ""; return; }
      const copy = TIER_COPY[out.tier];
      const study = out.tier === "esia" ? out.framework.upper : out.tier === "brief" ? out.framework.lower : null;
      const matches = monitorsFor(out), open = screenOpen(ans), sizeOpen = sizeSpec() && ans.scale === "";

      body.innerHTML = `
        <div style="display:flex;align-items:flex-start;gap:14px;flex-wrap:wrap">
          <div style="flex:1;min-width:260px">
            <span class="badge badge-${copy.badge}">${esc(copy.head)}</span>
            <h3 style="margin:10px 0 4px">${esc(study ? study.name : "No study indicated")}</h3>
            <p>${esc(copy.lead)}</p>
          </div>
        </div>

        ${(open.length || sizeOpen) ? `<div class="clash"><h4>Not certain yet</h4><p>${out.tier === "esia" ? "These would not lower the result, but they can add permits." : "Any of these could raise the result. Find out before you rely on it."}</p>
          <ul>${sizeOpen ? "<li>How big it is</li>" : ""}${open.map(id => `<li>${esc(screenLabel(id))}</li>`).join("")}</ul></div>` : ""}

        ${study ? `<div class="calc-result"><span class="calc-name"><strong>${esc(out.framework.authority)}</strong> decides this. Basis: ${esc(study.basis)}</span></div>` : ""}

        <h5 style="margin:22px 0 6px;font-size:.7rem;text-transform:uppercase;letter-spacing:.09em;color:var(--muted);border-bottom:1px solid var(--line);padding-bottom:5px">Why — every answer that shaped this</h5>
        ${out.reasons.length ? `<table class="table"><thead><tr><th>Your answer</th><th>What it does</th></tr></thead><tbody>
          ${out.reasons.map(r => `<tr><td>${esc(r.what)}${r.supporting ? ` <span class="badge">supporting</span>` : ""}</td><td class="muted">${esc(r.why)}</td></tr>`).join("")}
        </tbody></table>` : `<p class="muted">Nothing you told us raised the outcome above the starting point for this sector.</p>`}

        ${out.flags.length ? `
          <h5 style="margin:22px 0 6px;font-size:.7rem;text-transform:uppercase;letter-spacing:.09em;color:var(--muted);border-bottom:1px solid var(--line);padding-bottom:5px">Other consents this flags</h5>
          <ul class="checklist">${out.flags.map(f => `<li>${esc(f)}</li>`).join("")}</ul>` : ""}

        <div class="guide-box">
          <p><strong>Confirm it here.</strong> ${esc(out.framework.checkAt)}</p>
          <p><strong>Who may sign it.</strong> ${esc(out.framework.practitioner)}</p>
        </div>

        <h5 style="margin:22px 0 6px;font-size:.7rem;text-transform:uppercase;letter-spacing:.09em;color:var(--muted);border-bottom:1px solid var(--line);padding-bottom:5px">Who can do this work</h5>
        ${matches.length ? `<table class="table"><thead><tr><th>Monitor</th><th>Grade</th><th>Sectors</th><th>Contact</th></tr></thead><tbody>
          ${matches.map(m => `<tr><td><strong>${esc(m.name)}</strong></td><td>${esc((S.monitorCapacities.grades.find(g => g.id === m.grade) || {}).label || "—")}</td>
            <td class="muted small">${esc((m.sectors || []).join(", ") || "All sectors")}</td><td class="small">${esc(m.contact || "—")}</td></tr>`).join("")}
        </tbody></table>` : emptyState("people",
          "<strong>No monitor is registered for this country yet.</strong> The directory is filled by the practitioners who use Verda — register your practice and screening results like this one will route to you.", 4)}
        <a class="btn" href="#/monitors">${icon("monitors")}Open the monitor directory</a>

        ${apiOn() ? `<div class="card" id="scr-send-card" style="margin-top:18px">
          <h3>Pass this to a practitioner</h3>
          <p class="muted small">Optional. Verda keeps the answers you gave and your email so a registered practitioner for ${esc(out.framework.authority ? countryName(state.country) : countryName(state.country))} can pick it up. Nothing is sent unless you press the button, and your result above does not depend on it.</p>
          <div class="form-row">
            <label>Your email<input id="scr-email" type="email" placeholder="you@example.com" /></label>
            <label>Project name<input id="scr-proj" value="${esc(ans.projectName || "")}" placeholder="Optional" /></label>
          </div>
          <button class="btn btn-primary" id="scr-send">Send this screening</button>
          <p class="small muted" id="scr-send-msg"></p>
        </div>` : ""}

        <div class="modal-actions" style="margin-top:20px"><button class="btn btn-primary" id="scr-dl">${icon("download")}Download this screening note</button></div>
        <p class="small muted" style="margin-top:14px">This note records what you told Verda and what the decision tree made of it. It is a starting position for a conversation with ${esc(out.framework.authority)} or a registered practitioner — it is not a screening decision, and it does not bind anyone.</p>`;

      body.querySelector("#scr-dl").addEventListener("click", () => downloadText(
        `Screening-note-${(ans.projectName || "project").replace(/[^\w]+/g, "_")}.txt`, screeningNote(ans, out)));

      const sendBtn = body.querySelector("#scr-send");
      if (sendBtn) {
        sendBtn.addEventListener("click", async () => {
          const msg = body.querySelector("#scr-send-msg");
          const email = body.querySelector("#scr-email").value.trim();
          if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
            alert("Enter the email a practitioner should reply to.");
            return;
          }
          sendBtn.disabled = true;
          msg.textContent = "Sending\u2026";
          try {
            await api().screenings.submit({
              country: state.country, sector: ans.sector, scale: ans.scale,
              triggers: ans.triggers, outcomeTier: out.tier,
              outcome: { label: TIER_COPY[out.tier].head, reasons: out.reasons, flags: out.flags },
              projectName: body.querySelector("#scr-proj").value.trim() || null,
              contactEmail: email,
              lat: ans.coords ? ans.coords.lat : null, lng: ans.coords ? ans.coords.lng : null
            });
            msg.textContent = "Sent. A registered practitioner for this country can now pick this up.";
            sendBtn.textContent = "Sent";
          } catch (err) {
            sendBtn.disabled = false;
            msg.textContent = err && err.status === 429
              ? "That was too quick after the last one \u2014 wait a few seconds and try again."
              : (err && err.status ? err.message : "The Verda server could not be reached. Your screening result above is unaffected \u2014 download the note and send it yourself.");
          }
        });
      }
    }

    draw();
    assistant().screenBy().then(kind => { ai = kind; if (chat.isConnected && !busy) drawChat(); });
  }

  function screeningNote(ans, out) {
    const S = VERDA_SEED;
    const study = out.tier === "esia" ? out.framework.upper : out.tier === "brief" ? out.framework.lower : null;
    const sector = out.sector;
    const L = [];
    L.push("INDICATIVE PROJECT SCREENING NOTE");
    L.push("Produced by Verda — free screening tool. Not a screening decision.");
    L.push("");
    L.push(`Project:      ${ans.projectName || "(unnamed)"}`);
    L.push(`Country:      ${out.country}`);
    L.push(`Sector:       ${sector.label}`);
    if (ans.scale) L.push(`Scale:        ${ans.scale} ${(S.screeningScaleBands[sector.scale] || {}).unit || ""}`);
    if (ans.coords) L.push(`Location:     ${ans.coords.lat}, ${ans.coords.lng}`);
    L.push(`Date:         ${today()}`);
    L.push("");
    L.push("OUTCOME");
    L.push(`  ${study ? study.name : "No environmental study indicated"}`);
    L.push(`  Decided by: ${out.framework.authority}`);
    if (study) L.push(`  Basis:      ${study.basis}`);
    L.push("");
    L.push("WHY");
    out.reasons.forEach(r => { L.push(`  • ${r.what}${r.supporting ? " (supporting)" : ""}`); L.push(`      ${r.why}`); });
    if (out.flags.length) {
      L.push("");
      L.push("OTHER CONSENTS FLAGGED");
      out.flags.forEach(f => L.push(`  • ${f}`));
    }
    const open = screenOpen(ans).map(screenLabel);
    if (open.length) { L.push(""); L.push("NOT CERTAIN YET (could change the outcome)"); open.forEach(x => L.push(`  • ${x}`)); }
    const said = ans.talk.filter(t => t.who === "you").map(t => t.text);
    if (said.length) { L.push(""); L.push("WHAT THE APPLICANT SAID"); said.forEach(x => L.push(`  - ${x.replace(/\s+/g, " ")}`)); }
    if (ans.notes) { L.push(""); L.push("NOTES FROM THE APPLICANT"); L.push(`  ${ans.notes}`); }
    if (ans.photos.length) {
      L.push("");
      L.push(`PICTURES ATTACHED IN THE BROWSER: ${ans.photos.length}`);
      ans.photos.forEach((p, i) => L.push(`  ${i + 1}. ${p.caption || "(no caption)"}`));
    }
    L.push("");
    L.push("CONFIRM AGAINST");
    L.push(`  ${out.framework.checkAt}`);
    L.push(`  ${out.framework.practitioner}`);
    L.push("");
    L.push("This note is an indicative screening produced by a published decision tree.");
    L.push("It is not a determination, not legal advice, and it binds nobody. Only the");
    L.push("regulator screens a project, and the schedules are amended often.");
    return L.join("\n");
  }


  /* The calculator engine. Lives at module level because two screens use it:
     Inspections, where the figures feed a statutory submission, and the free
     toolbox, which is open without an account. One copy, so a corrected factor
     is corrected in both places. */
  const LEAD_INPUT = { "sling-load": 1, "fall-clearance": 4, "niosh-lift": 1 };   // the number worth playing with first
  function calculatorPanel(panel) {
    const S = VERDA_SEED;
    const groups = [...new Set(S.calculators.map(c => c.group))];
    panel.innerHTML = `
      <div class="card notice-card">
        <h3>Enter a quantity, get the figure the standard asks for</h3>
        <p>Every calculation updates as you type. Every factor is shown and editable, and every calculator states where its
          basis comes from — a compliance figure whose origin nobody can explain is worse than no figure at all.</p>
        <p class="small">Where a factor depends on your permit, your grid or your national regulation, Verda asks you for it
          rather than supplying a default that would look authoritative and be wrong.</p>
      </div>
      <div class="form-row calc-find">
        <label>Find a calculator<input type="search" data-find placeholder="e.g. noise, sling, compaction" /></label>
        <label>Topic<select data-topic><option value="">All ${S.calculators.length} calculators</option>${groups.map(g => `<option>${esc(g)}</option>`).join("")}</select></label>
      </div>
      <p class="muted" data-none hidden>No calculator matches that. Try a shorter word.</p>
      ${groups.map(g => `<div data-group="${esc(g)}">
        <h3 class="calc-group">${esc(g)}</h3>
        ${S.calculators.filter(c => c.group === g).map(c => `
          <div class="card calc-card" data-calc="${esc(c.id)}">
            <h4>${esc(c.name)}</h4>
            <p class="muted small">${esc(c.basis)}</p>
            <div class="field-grid">
              ${c.inputs.map(inp => inp.factorTable
                ? `<label class="field-sm">${esc(inp.label)} <span class="muted">(${esc(inp.unit)})</span>
                     <select data-factor="${esc(inp.key)}">${inp.factorTable.map((f, i) =>
                       `<option value="${f.factor}" ${f.factor === inp.default ? "selected" : ""}>${esc(f.name)} — ${f.factor} ${esc(f.unit)}</option>`).join("")}</select>
                     <input type="number" step="any" data-in="${esc(inp.key)}" value="${inp.default}" />
                   </label>`
                : `<label class="field-sm">${esc(inp.label)} <span class="muted">(${esc(inp.unit)})</span>
                     <input type="number" step="any" data-in="${esc(inp.key)}" ${inp.default !== undefined ? `value="${inp.default}"` : ""} placeholder="${inp.default === undefined ? "enter a value" : ""}" />
                   </label>`).join("")}
            </div>
            <div class="calc-out" data-out></div>
            <div class="calc-look" data-look hidden><div data-scene></div>
              <div class="calc-try"><label>Try it: change<select data-key>${c.inputs.map((i, n) => `<option value="${esc(i.key)}" ${n === (LEAD_INPUT[c.id] ?? 0) ? "selected" : ""}>${esc(i.label)}</option>`).join("")}</select></label>
                <input type="range" data-slide aria-label="Change the chosen number" /></div></div>
            ${c.note ? `<p class="muted small calc-note">${esc(c.note)}</p>` : ""}
          </div>`).join("")}</div>`).join("")}`;

    const find = panel.querySelector("[data-find]"), topic = panel.querySelector("[data-topic]");
    const filter = () => {
      const said = find.value.toLowerCase().split(/\s+/).filter(Boolean);
      let any = false;
      panel.querySelectorAll("[data-group]").forEach(box => {
        let shown = 0;
        box.querySelectorAll("[data-calc]").forEach(el => {
          const c = S.calculators.find(x => x.id === el.dataset.calc);
          const text = `${c.name} ${c.group} ${c.basis} ${c.inputs.map(i => i.label).join(" ")}`.toLowerCase();
          el.hidden = !((!topic.value || c.group === topic.value) && said.every(w => text.includes(w)));
          if (!el.hidden) shown++;
        });
        box.hidden = !shown;
        any = any || !!shown;
      });
      panel.querySelector("[data-none]").hidden = any;
    };
    find.addEventListener("input", filter);
    topic.addEventListener("change", filter);

    S.calculators.forEach(c => {
      const card = panel.querySelector(`[data-calc="${c.id}"]`);
      if (!card) return;
      const read = () => {
        const vars = {};
        c.inputs.forEach(inp => {
          const el = card.querySelector(`[data-in="${inp.key}"]`);
          vars[inp.key] = el && el.value !== "" ? Number(el.value) : NaN;
        });
        return vars;
      };
      /* The picture follows the numbers. It glides between two answers so the
         eye can see what moved, unless the device asks for no motion. */
      const look = card.querySelector("[data-look]"), scene = look.querySelector("[data-scene]"), slide = look.querySelector("[data-slide]"), pick = look.querySelector("[data-key]");
      const still = matchMedia("(prefers-reduced-motion: reduce)");
      let shown = null, frame = 0, bounds = null, holding = false;
      const lead = () => c.inputs.find(i => i.key === pick.value);
      const paint = (vars) => { shown = vars; scene.innerHTML = VerdaVisuals.draw(c, vars, pick.value, bounds, evalFormula); };
      const picture = (vars) => {
        cancelAnimationFrame(frame);
        look.hidden = !vars;
        if (!vars) { shown = null; return; }
        const at = vars[pick.value];
        if (!bounds || (!holding && (at < bounds[0] || at > bounds[1] || at * 6 < bounds[1]))) bounds = VerdaVisuals.range(lead(), at);
        if (!holding) { [slide.min, slide.max] = bounds; slide.step = VerdaVisuals.stepFor(...bounds); slide.value = at; }
        slide.setAttribute("aria-valuetext", `${lead().label}: ${at} ${lead().unit}`);
        const from = shown, start = performance.now();
        if (!from || holding || still.matches || !card.offsetParent) return paint(vars);
        const step = (now) => {
          const q = Math.min(1, (now - start) / 260), ease = 1 - Math.pow(1 - q, 3);
          paint(q === 1 ? vars : Object.fromEntries(Object.keys(vars).map(k => [k, from[k] + (vars[k] - from[k]) * ease])));
          if (q < 1) frame = requestAnimationFrame(step);
        };
        frame = requestAnimationFrame(step);
      };
      const move = (value) => { const el = card.querySelector(`[data-in="${pick.value}"]`); el.value = Number(Number(value).toPrecision(4)); holding = true; compute(); holding = false; };
      slide.addEventListener("input", () => move(slide.value));
      pick.addEventListener("change", () => { bounds = null; compute(); });
      // The curve itself can be dragged; keyboard users have the slider.
      const drag = (e) => {
        const svg = scene.querySelector("[data-curve]");
        if (!svg || (e.type === "pointermove" && !e.buttons)) return;
        const box = svg.getBoundingClientRect(), x = (e.clientX - box.left) / box.width * 360, [lo, hi] = bounds;
        if (e.type === "pointerdown" && (x < 30 || x > 354)) return;
        const step = VerdaVisuals.stepFor(lo, hi), v = Math.round((lo + Math.min(1, Math.max(0, (x - 44) / 296)) * (hi - lo)) / step) * step;
        slide.value = v; move(Math.min(hi, Math.max(lo, v)));
      };
      scene.addEventListener("pointerdown", (e) => { if (scene.querySelector("[data-curve]")) { scene.setPointerCapture(e.pointerId); drag(e); } });
      scene.addEventListener("pointermove", drag);
      const compute = () => {
        const vars = read();
        picture(c.inputs.some(i => !Number.isFinite(vars[i.key]) || vars[i.key] < 0 || vars[i.key] < i.min || vars[i.key] > i.max) ? null : vars);
        const missing = c.inputs.filter(inp => !Number.isFinite(vars[inp.key]));
        if (missing.length) {
          card.querySelector("[data-out]").innerHTML =
            `<p class="muted small">Enter ${missing.map(m => esc(m.label.toLowerCase())).join(" and ")} to calculate.</p>`;
          return;
        }
        // A negative quantity, headcount or duration is not a small number —
        // it is a typo. Computing from it produces a confident wrong answer,
        // which is the worst thing a compliance calculator can do.
        const outOfRange = c.inputs.find(inp => vars[inp.key] < inp.min || vars[inp.key] > inp.max);
        if (outOfRange) {
          card.querySelector("[data-out]").innerHTML =
            `<p class="calc-invalid">${esc(outOfRange.label)} must be between ${outOfRange.min} and ${outOfRange.max}. This method does not hold outside that range.</p>`;
          return;
        }
        const negative = c.inputs.filter(inp => vars[inp.key] < 0);
        if (negative.length) {
          card.querySelector("[data-out]").innerHTML =
            `<p class="calc-invalid">${esc(negative.map(m => m.label).join(" and "))} cannot be negative — check the figure you entered.</p>`;
          return;
        }
        card.querySelector("[data-out]").innerHTML = c.outputs.map(o => {
          const { value: v, verdict } = VerdaEHSQ.answer(o, vars);
          const badge = verdict ? statusBadge(esc(verdict.text), verdict.good ? "good" : "critical") : "";
          return `<div class="calc-result">
            <span class="calc-figure">${fmtNum(v)}</span>
            <span class="calc-unit">${esc(o.unit)}</span>
            <span class="calc-name">${esc(o.label)}</span> ${badge}</div>`;
        }).join("");
      };
      card.querySelectorAll("[data-in]").forEach(el => el.addEventListener("input", compute));
      // A factor table writes the chosen factor into its own number field,
      // which stays editable so a site-specific factor can be used instead.
      card.querySelectorAll("[data-factor]").forEach(sel => sel.addEventListener("change", () => {
        const target = card.querySelector(`[data-in="${sel.dataset.factor}"]`);
        target.value = sel.value; compute();
      }));
      compute();
    });
  }

  /* =========================================================================
     MONITOR DIRECTORY

     Who can actually do the work, and what each one is registered for. The
     register ships empty and stays that way until practitioners fill it —
     seeding it with invented firms would put made-up names in front of someone
     deciding who to trust with a statutory submission.
     ========================================================================= */
  function renderMonitors(main) {
    const S = VERDA_SEED;
    const CAP = S.monitorCapacities;

    main.appendChild(h(`
      <section>
        <div class="page-header">
          <div class="page-header-text">
            <h1>${T().monitors}</h1>
            <p class="muted">Practitioners and firms, and the capacities each one is registered for. Screening results route
              here. People enter their own details and nobody at Verda has checked them: confirm a registration with the regulator before you hire.</p>
          </div>
        </div>
        <div class="tabs">
          <button class="tab-btn active" data-tab="find">Find a monitor</button>
          <button class="tab-btn" data-tab="register">Register a practice</button>
          <button class="tab-btn" data-tab="capacities">What the capacities mean</button>
        </div>
        <div id="mon-panel"></div>
      </section>`));
    const panel = main.querySelector("#mon-panel");

    /* ---------------- find ---------------- */
    function findPanel() {
      panel.innerHTML = `
        <div class="card">
          <div class="form-row">
            <label>Country<select id="mf-country"><option value="">Any country</option>${S.countries.map(c =>
              `<option value="${esc(c.id)}" ${c.id === state.country ? "selected" : ""}>${esc(c.name)}</option>`).join("")}</select></label>
            <label>Service needed<select id="mf-service"><option value="">Any service</option>${CAP.services.map(x =>
              `<option value="${esc(x.id)}">${esc(x.label)}</option>`).join("")}</select></label>
            <label>Sector<select id="mf-sector"><option value="">Any sector</option>${[...new Set(S.industries.map(i => i.name))].map(n =>
              `<option>${esc(n)}</option>`).join("")}</select></label>
          </div>
        </div>
        <div class="card"><div class="table-scroll"><table class="table">
          <thead><tr><th>Monitor</th><th>Grade</th><th>Countries</th><th>Registered for</th><th>Sectors</th><th>Contact</th><th></th></tr></thead>
          <tbody id="mf-rows"></tbody></table></div></div>`;

      function refresh() {
        const country = panel.querySelector("#mf-country").value;
        const service = panel.querySelector("#mf-service").value;
        const sector = panel.querySelector("#mf-sector").value;
        const rows = (state.monitors || []).filter(m =>
          (!country || (m.countries || []).includes(country)) &&
          (!service || (m.services || []).includes(service)) &&
          (!sector || !(m.sectors || []).length || (m.sectors || []).includes(sector)));
        panel.querySelector("#mf-rows").innerHTML = rows.map(m => `
          <tr>
            <td><strong>${esc(m.name)}</strong>${m.registration ? `<div class="small muted mono">${esc(m.registration)}</div>` : ""}</td>
            <td>${esc((CAP.grades.find(g => g.id === m.grade) || {}).label || "—")}</td>
            <td class="small">${esc((m.countries || []).map(countryName).join(", ") || "—")}</td>
            <td class="small muted">${esc((m.services || []).map(id => (CAP.services.find(x => x.id === id) || {}).label).filter(Boolean).join(" · ") || "—")}</td>
            <td class="small muted">${esc((m.sectors || []).join(", ") || "All sectors")}</td>
            <td class="small">${esc(m.contact || "—")}</td>
            <td class="row-actions"><button class="btn btn-ghost btn-sm" data-del="${esc(m.id)}">Remove</button></td>
          </tr>`).join("") || emptyState("people",
            "<strong>No monitor registered yet.</strong> The directory is filled by the practitioners who use Verda — open <em>Register a practice</em> to add the first one.", 7);
        panel.querySelectorAll("[data-del]").forEach(b => b.addEventListener("click", () => {
          const row = state.monitors.find(x => x.id === b.dataset.del);
          if (!row || !confirm(`Remove ${row.name} from the directory?`)) return;
          state.monitors = state.monitors.filter(x => x.id !== b.dataset.del); save(); refresh();
        }));
      }
      ["#mf-country", "#mf-service", "#mf-sector"].forEach(sel =>
        panel.querySelector(sel).addEventListener("change", refresh));
      refresh();
    }

    /* ---------------- register ---------------- */
    function registerPanel() {
      panel.innerHTML = `
        <div class="card">
          <h3>Register a practice</h3>
          <p class="muted small">What you enter stays in this browser. Verda has no backend yet, so this register is local to
            whoever is using this copy — it is the shape the directory takes, not a live national register.</p>
          <div class="form-row">
            <label>Name of practitioner or firm<input id="mr-name" placeholder="Name as registered" /></label>
            <label>Registration number (optional)<input id="mr-reg" class="mono" placeholder="Regulator's registration ref" /></label>
            <label>Grade<select id="mr-grade">${CAP.grades.map(g => `<option value="${esc(g.id)}">${esc(g.label)}</option>`).join("")}</select></label>
            <label>Contact<input id="mr-contact" placeholder="Email or phone" /></label>
          </div>
          <h5 style="margin:20px 0 6px;font-size:.7rem;text-transform:uppercase;letter-spacing:.09em;color:var(--muted);border-bottom:1px solid var(--line);padding-bottom:5px">Countries registered in</h5>
          <div class="sector-chips">${S.countries.map(c =>
            `<label class="sector-chip"><input type="checkbox" data-country="${esc(c.id)}" style="width:auto;margin:0 6px 0 0" />${esc(c.name)}</label>`).join("")}</div>
          <h5 style="margin:20px 0 6px;font-size:.7rem;text-transform:uppercase;letter-spacing:.09em;color:var(--muted);border-bottom:1px solid var(--line);padding-bottom:5px">Services offered</h5>
          <ul class="checklist compact-list">${CAP.services.map(x =>
            `<li><label><input type="checkbox" data-service="${esc(x.id)}" /> ${esc(x.label)}</label></li>`).join("")}</ul>
          <h5 style="margin:20px 0 6px;font-size:.7rem;text-transform:uppercase;letter-spacing:.09em;color:var(--muted);border-bottom:1px solid var(--line);padding-bottom:5px">Sectors — leave all unticked to mean "any sector"</h5>
          <ul class="checklist compact-list">${S.industries.map(i =>
            `<li><label><input type="checkbox" data-sector="${esc(i.name)}" /> ${esc(i.name)}</label></li>`).join("")}</ul>
          <button class="btn btn-primary" id="mr-add" style="margin-top:16px">${icon("plus")}Add to the directory</button>
        </div>`;
      panel.querySelector("#mr-add").addEventListener("click", () => {
        const name = panel.querySelector("#mr-name").value.trim();
        if (!name) { alert("Enter the name of the practitioner or firm."); return; }
        const picked = (attr) => [...panel.querySelectorAll(`[data-${attr}]:checked`)].map(el => el.dataset[attr]);
        const countries = picked("country");
        if (!countries.length) { alert("Tick at least one country — the directory routes on it."); return; }
        const services = picked("service");
        if (!services.length) { alert("Tick at least one service, or a screening result has nothing to match on."); return; }
        state.monitors.push({
          id: uid("mon"), name, registration: panel.querySelector("#mr-reg").value.trim(),
          grade: panel.querySelector("#mr-grade").value, contact: panel.querySelector("#mr-contact").value.trim(),
          countries, services, sectors: picked("sector"), added: today()
        });
        save();
        alert(`${name} added to the directory.`);
        panel.querySelectorAll(".tab-btn")[0];
        main.querySelectorAll(".tab-btn").forEach(b => b.classList.toggle("active", b.dataset.tab === "find"));
        findPanel();
      });
    }

    /* ---------------- capacities ---------------- */
    function capacitiesPanel() {
      panel.innerHTML = `
        <div class="card">
          <h3>Grades</h3>
          <p class="muted small">What a monitor may sign follows from the grade, and it is the regulator's register that decides it — not this directory.</p>
          <table class="table"><thead><tr><th>Grade</th><th>What it means</th></tr></thead><tbody>
            ${CAP.grades.map(g => `<tr><td><strong>${esc(g.label)}</strong></td><td class="muted">${esc(g.note)}</td></tr>`).join("")}
          </tbody></table>
        </div>
        <div class="card">
          <h3>Services</h3>
          <p class="muted small">The ${CAP.services.length} capacities a monitor can register against. A screening result asks
            for the one its tier needs, then shows who holds it in that country.</p>
          <ul class="checklist compact-list">${CAP.services.map(x => `<li>${esc(x.label)}</li>`).join("")}</ul>
        </div>
        <div class="card">
          <h3>Sectors</h3>
          <p class="muted small">The ${S.industries.length} sectors Verda carries checklists for. A monitor with no sector ticked
            is treated as available for any of them.</p>
          <ul class="checklist compact-list">${S.industries.map(i => `<li>${esc(i.name)} <span class="muted small">— ${esc(i.group)}</span></li>`).join("")}</ul>
        </div>`;
    }

    const tabs = { find: findPanel, register: registerPanel, capacities: capacitiesPanel };
    main.querySelectorAll(".tab-btn").forEach(b => b.addEventListener("click", () => {
      main.querySelectorAll(".tab-btn").forEach(x => x.classList.toggle("active", x === b));
      tabs[b.dataset.tab]();
    }));
    findPanel();
  }

  /* =========================================================================
     FREE TOOLBOX — calculators and converters

     The same calculator engine the Inspections module uses, opened up without
     an account, plus straight unit conversion. Every factor is shown and
     editable, and every calculator states where its basis comes from.
     ========================================================================= */
  function renderToolbox(main) {
    const S = VERDA_SEED;
    main.appendChild(h(`
      <section>
        <div class="page-header">
          <div class="page-header-text">
            <h1>${T().toolbox}</h1>
            <p class="muted">Free, no account. ${S.calculators.length} safety, health, environment and quality calculators and
              ${S.converters.length} unit converters — the arithmetic a site officer does on the back of an envelope, done
              consistently and with its basis on screen.</p>
          </div>
        </div>
        <div class="tabs">
          <button class="tab-btn active" data-tab="calc">Calculators</button>
          <button class="tab-btn" data-tab="conv">Converters</button>
        </div>
        <div id="tb-panel"></div>
      </section>`));
    const panel = main.querySelector("#tb-panel");

    function convPanel() {
      const groups = [...new Set(S.converters.map(c => c.group))];
      panel.innerHTML = `
        <div class="card notice-card">
          <h4>Conversion factors, not estimates</h4>
          <p class="small">Every factor here is an exact or standard definition. Where two units are only interchangeable under
            an assumption — mg/l and ppm, which match only in dilute water — the converter says so rather than hiding it.</p>
        </div>
        ${groups.map(g => `
          <h3 class="calc-group">${esc(g)}</h3>
          ${S.converters.filter(c => c.group === g).map(c => `
            <div class="card calc-card" data-conv="${esc(c.id)}">
              <h4>${esc(c.label)}</h4>
              <div class="form-row">
                <label>Value<input type="number" step="any" data-cv value="1" /></label>
                <label>From<select data-cf>${c.units.map(u => `<option value="${esc(u.id)}">${esc(u.label)}</option>`).join("")}</select></label>
              </div>
              <div data-cout></div>
              ${c.note ? `<p class="muted small calc-note">${esc(c.note)}</p>` : ""}
            </div>`).join("")}`).join("")}`;

      S.converters.forEach(c => {
        const cardEl = panel.querySelector(`[data-conv="${c.id}"]`);
        if (!cardEl) return;
        const compute = () => {
          const raw = cardEl.querySelector("[data-cv]").value;
          const from = c.units.find(u => u.id === cardEl.querySelector("[data-cf]").value);
          const out = cardEl.querySelector("[data-cout]");
          if (raw === "" || !Number.isFinite(Number(raw))) { out.innerHTML = `<p class="muted small">Enter a value to convert.</p>`; return; }
          // Every unit carries a factor relative to the group's base unit, so a
          // conversion is base = value / from.f, then base * to.f.
          const base = Number(raw) / from.f;
          out.innerHTML = c.units.filter(u => u.id !== from.id).map(u => `
            <div class="calc-result"><span class="calc-figure">${fmtNum(base * u.f)}</span>
              <span class="calc-unit">${esc(u.label)}</span></div>`).join("");
        };
        cardEl.querySelector("[data-cv]").addEventListener("input", compute);
        cardEl.querySelector("[data-cf]").addEventListener("change", compute);
        compute();
      });
    }

    const tabs = { calc: () => calculatorPanel(panel), conv: convPanel };
    main.querySelectorAll(".tab-btn").forEach(b => b.addEventListener("click", () => {
      main.querySelectorAll(".tab-btn").forEach(x => x.classList.toggle("active", x === b));
      tabs[b.dataset.tab]();
    }));
    calculatorPanel(panel);
  }

  function renderSkills(main) {
    main.appendChild(h(`
      <section>
        <h1>Skills Advisor</h1>
        <p class="muted">Describe your recent work, questions, or prompts — Verda scans for EHS topics and suggests relevant certifications. (Rule-based heuristic today; a Claude API backend can replace this with full NLP analysis.)</p>
        <div class="card">
          <textarea id="skills-input" placeholder="e.g. 'We had a chemical spill near the effluent point and I need to update our SDS register and run an internal audit...'"></textarea>
          <button class="btn btn-primary" id="skills-go">Analyze & suggest</button>
        </div>
        <div id="skills-output"></div>
      </section>
    `));
    main.querySelector("#skills-go").addEventListener("click", () => {
      const text = main.querySelector("#skills-input").value;
      const results = VerdaAI.suggestSkills(text, VERDA_SEED.skillKeywords);
      main.querySelector("#skills-output").innerHTML = results.length
        ? `<div class="grid grid-2">${results.map(r => card(r.suggest, `<p>${r.why}</p><p class="muted small">Matched: ${r.matched.join(", ")}</p>`)).join("")}</div>`
        : `<p class="muted">No strong matches yet — add more detail about the topics you work on.</p>`;
    });
  }

  /* ============= SAFE WORK · HEALTH & ENVIRONMENT · QUALITY ===============
     The rules (what clashes, what trends, what counts as stable) are in
     ehsq.js, where they are tested. This is only the screens. */

  // The user's own clock, in the shape a datetime-local input uses.
  const localTime = (ms) => new Date(ms - new Date(ms).getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  const nowLocal = (hours) => localTime(Date.now() + (hours || 0) * 3600000);
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many || one + "s"}`;

  const gradeDays = { "Major non-conformity": 0, "Minor non-conformity": 30, "Observation": 90, "Opportunity for improvement": 180, "Positive practice": null };
  function downloadAudit(rec) {
    const findings = rec.rows.filter(r => r.grade);
    downloadText(`Audit-${rec.protocolName.replace(/[^\w]+/g, "_")}-${rec.date}.txt`,
      `${rec.protocolName.toUpperCase()}\nClient / site: ${rec.client}\nAuditor: ${rec.auditor || "—"}\nDate: ${rec.date}\n` +
      `Conformance: ${rec.conformance}% (${rec.assessed} of ${rec.total} items assessed)\n` +
      `-----------------------------------------------------------------------\n\n` +
      (findings.length ? `FINDINGS\n` + findings.map(f =>
        `  [${f.grade}] ${f.item}\n      Section: ${f.section}\n      Result: ${f.result}\n      Note: ${f.note || "—"}` +
        `\n      Closure target: ${gradeDays[f.grade] === null ? "—" : gradeDays[f.grade] === 0 ? "immediate" : gradeDays[f.grade] + " days"}`
      ).join("\n\n") : "No graded findings recorded.\n") +
      `\n\nFULL RESULT\n` + rec.rows.filter(r => r.result).map(r =>
        `  [${r.result}] ${r.item}${r.note ? "\n      " + r.note : ""}`).join("\n") + "\n");
  }

  /* One form builder for every register here.
     f: {k, label, type, options, value, req, ph, min} */
  function fieldHtml(f) {
    const attr = `data-f="${f.k}" ${f.ph ? `placeholder="${esc(f.ph)}"` : ""}`;
    // `choose` is for answers that must be given, never assumed: "fit", "recycled".
    const opts = () => (f.choose ? `<option value="">Choose</option>` : "") + f.options.map(o => {
      const [v, label] = Array.isArray(o) ? o : [o, o];
      return `<option value="${esc(v)}" ${String(v) === String(f.value) ? "selected" : ""}>${esc(label)}</option>`;
    }).join("");
    const input = f.type === "site" ? `<select ${attr}>${clientOptions()}</select>`
      : f.type === "select" ? `<select ${attr}>${opts()}</select>`
      : f.type === "area" ? `<textarea ${attr} rows="${f.rows || 2}">${esc(f.value || "")}</textarea>`
      : `<input ${attr} type="${f.type || "text"}" ${f.type === "number" ? `step="any"` : ""} value="${esc(f.value === undefined ? "" : String(f.value))}" />`;
    return `<label ${f.type === "area" ? `class="field-wide"` : ""}>${esc(f.label)}${f.req ? "" : ` <span class="muted">(optional)</span>`}${input}</label>`;
  }
  const formHtml = (fields) => `<div class="field-grid entry-form">${fields.map(fieldHtml).join("")}</div><p class="calc-invalid" role="alert" data-error hidden></p>`;

  function formError(root, message, el) {
    const box = root.querySelector("[data-error]");
    box.textContent = message || "";
    box.hidden = !message;
    if (message && el) el.focus();
    return null;
  }
  // The values, or null after saying what is missing.
  function readForm(root, fields) {
    const out = {};
    for (const f of fields) {
      const el = root.querySelector(`[data-f="${f.k}"]`), raw = el.value.trim();
      if (f.type === "site" && !raw) return formError(root, "Add a site on the Clients page first. Every record belongs to a site.", el);
      if (f.req && !raw) return formError(root, `Fill in "${f.label}".`, el);
      if (f.type === "number" && raw && !Number.isFinite(Number(raw))) return formError(root, `"${f.label}" must be a number.`, el);
      if (f.type === "number" && raw && f.min !== undefined && Number(raw) < f.min) return formError(root, `"${f.label}" cannot be less than ${f.min}.`, el);
      out[f.k] = f.type === "number" ? (raw === "" ? null : Number(raw)) : raw;
      if (f.type === "site") setCurrentClient(raw);
    }
    formError(root, "");
    return out;
  }
  function addRow(list, row) {
    state[list].push(row);
    queuePush(list, row);
    save();
    return row;
  }
  function raiseAction(title, source, client, due, priority, extra) {
    return addRow("actions", { id: uid("act"), title, source, client, owner: "", due, priority, status: "Open", created: today(), ...extra });
  }

  function downloadCsv(filename, columns, rows) {
    // A leading = + - @ would run as a formula when a spreadsheet opens the file.
    const cell = (v) => { const s = String(v ?? ""); return `"${(typeof v === "string" && /^[=+\-@\t]/.test(s) ? "'" + s : s).replace(/"/g, '""')}"`; };
    return saveFile(filename, "\ufeff" + [columns.map(c => cell(c[0])), ...rows.map(r => columns.map(c => cell(c[1](r))))].map(r => r.join(",")).join("\r\n"), "text/csv");
  }

  /* A register: rows, a download and a way to remove a mistake. */
  function registerTable(box, { list, title, columns, empty, label, rowClass, after }) {
    const rows = state[list].slice().reverse();
    box.innerHTML = `<div class="card"><div class="card-top"><h3>${esc(title)}</h3>
        ${rows.length ? `<button class="btn btn-sm" data-csv>Download list</button>` : ""}</div>
      ${rows.length ? `<div class="table-scroll"><table class="table"><thead><tr>${columns.map(c => `<th>${esc(c[0])}</th>`).join("")}<th></th></tr></thead>
        <tbody>${rows.map(r => `<tr data-vdel-id="${esc(r.id)}" class="${rowClass ? rowClass(r) : ""}">${columns.map(c => `<td>${c[2] ? c[2](r) : esc(String(c[1](r) ?? "")) || "—"}</td>`).join("")}
          <td class="row-actions">${removeBtn(label(r))}</td></tr>`).join("")}</tbody></table></div>`
        : `<p class="muted">${esc(empty)}</p>`}</div>`;
    const csv = box.querySelector("[data-csv]");
    if (csv) csv.addEventListener("click", () => downloadCsv(`Verda-${list}-${today()}.csv`, columns, state[list]));
    wireRemove(box, list, r => `"${label(r)}"`, after);
  }

  /* Tabs that can be linked to: #/health?tab=waste */
  function tabbedSection(main, section, title, lead, tabs) {
    const asked = new URLSearchParams(location.hash.split("?")[1] || "").get("tab");
    const first = tabs.find(t => t.id === asked) || tabs[0];
    main.appendChild(h(`<section><div class="page-header"><div class="page-header-text"><h1>${esc(title)}</h1><p class="muted">${esc(lead)}</p></div></div>
      ${state.clients.length ? "" : `<div class="card notice-card"><h3>Add your first site</h3><p>Records here belong to a site, so Verda needs one before it can save anything.</p><a class="btn btn-primary" href="#/clients">Add a site</a></div>`}
      <div class="tabs">${tabs.map(t => `<button class="tab-btn ${t === first ? "active" : ""}" data-tab="${t.id}">${esc(t.label)}</button>`).join("")}</div>
      <div data-panel></div></section>`));
    const panel = main.querySelector("[data-panel]");
    main.querySelectorAll(".tab-btn").forEach(b => b.addEventListener("click", () => {
      main.querySelectorAll(".tab-btn").forEach(x => x.classList.toggle("active", x === b));
      // Keeps the link right without re-running the router. An embedded preview
      // may refuse, and the tab still has to open.
      try { history.replaceState(null, "", `#/${section}?tab=${b.dataset.tab}`); } catch (err) { /* the old link stays */ }
      panel.innerHTML = "";
      tabs.find(t => t.id === b.dataset.tab).render(panel);
    }));
    first.render(panel);
  }

  /* ---- Safe work ---- */
  function renderSafeWork(main) {
    tabbedSection(main, "safework", T().safework, "Check the danger before the work starts: permits that catch clashing jobs, step-by-step job safety, and a talk for this morning's crew.", [
      { id: "permits", label: "Permits to work", render: permitsPanel },
      { id: "jsa", label: "Job safety analysis", render: jsaPanel },
      { id: "talk", label: "Toolbox talk", render: talkPanel }
    ]);
  }

  function permitBadge(p) {
    if (p.status === "Closed") return statusBadge("Closed", "neutral");
    const now = nowLocal(), mins = (iso) => Math.round((new Date(iso) - new Date(now)) / 60000);
    const span = (m) => m >= 2880 ? plural(Math.floor(m / 1440), "day") : m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`;
    if (p.end <= now) return statusBadge("Expired, not closed", "critical");
    if (p.start > now) return statusBadge(`Starts in ${span(mins(p.start))}`, "neutral");
    return statusBadge(`Live, ${span(mins(p.end))} left`, mins(p.end) <= 60 ? "warning" : "good");
  }

  function permitsPanel(panel) {
    const S = VERDA_SEED, E = VerdaEHSQ;
    const fields = [
      { k: "client", label: "Site", type: "site", req: true },
      { k: "type", label: "Kind of work", type: "select", options: S.permitToWorkTypes.map(t => t.type), req: true },
      { k: "place", label: "Exact place", req: true, ph: "e.g. Crusher house, level 2" },
      { k: "holder", label: "Person in charge of the work", req: true },
      { k: "issuer", label: "Person issuing the permit", req: true },
      { k: "crew", label: "People in the crew", type: "number", min: 1 },
      { k: "start", label: "Starts", type: "datetime-local", value: nowLocal(), req: true },
      { k: "end", label: "Ends", type: "datetime-local", value: nowLocal(8), req: true },
      { k: "work", label: "What will be done", type: "area", req: true, ph: "e.g. Weld a new bracket on the feed chute" }
    ];
    panel.innerHTML = `<div data-live></div>
      <div class="card" data-form><h3>Issue a permit</h3>${formHtml(fields)}
        <fieldset class="checks" data-controls></fieldset><div data-gas></div><div data-clash aria-live="polite"></div>
        <button class="btn btn-primary" data-issue>Issue permit</button></div>
      <div data-list></div>`;
    const form = panel.querySelector("[data-form]"), get = (k) => form.querySelector(`[data-f="${k}"]`);
    form.querySelector("[data-issue]").before(form.querySelector("[data-error]"));
    const kind = () => S.permitToWorkTypes.find(t => t.type === get("type").value);
    const needsGas = () => kind().type.startsWith("Confined");
    const draft = () => ({ id: "", type: kind().type, client: get("client").value, start: get("start").value, end: get("end").value });

    function drawControls() {
      const items = [...kind().key.split(/;\s*/), "Everyone in the crew has been briefed", "The emergency plan and first aid are ready"];
      form.querySelector("[data-controls]").innerHTML = `<legend>Confirm each one on the spot, not from the office</legend>
        ${items.map(t => `<label class="check"><input type="checkbox" value="${esc(t)}" /><span>${esc(t.charAt(0).toUpperCase() + t.slice(1))}</span></label>`).join("")}`;
      form.querySelector("[data-gas]").innerHTML = needsGas() ? `<h4>Gas test before entry</h4><div class="field-grid entry-form">${E.GAS.map(g => `
        <label>${esc(g.label)} (${esc(g.unit)})<input type="number" step="any" data-g="${g.key}" /></label>`).join("")}</div>
        <p class="muted small">Oxygen must be 19.5 to 23.5%. Flammable gas must be below 10% LEL, hydrogen sulphide below 10 ppm and carbon monoxide below 35 ppm. Keep testing while people are inside.</p>` : "";
    }
    function drawClash() {
      const hits = E.permitClashes(draft(), state.permits), box = form.querySelector("[data-clash]");
      const typed = (box.querySelector("textarea") || {}).value || "";
      box.innerHTML = hits.length ? `<div class="clash"><h4>${plural(hits.length, "clash", "clashes")} with work already permitted</h4>
        <ul>${hits.map(c => `<li><strong>${esc(c.other.type)}</strong> at ${esc(c.other.place)}, held by ${esc(c.other.holder)}. ${esc(c.why)}</li>`).join("")}</ul>
        <label>How will the two jobs be kept safe from each other?<textarea rows="2">${esc(typed)}</textarea></label></div>` : "";
    }
    ["client", "type", "start", "end"].forEach(k => get(k).addEventListener("change", () => { if (k === "type") drawControls(); drawClash(); }));

    function printPermit(p) {
      downloadHtml(`Permit-${p.ref}.html`, `<h1>Permit to work ${esc(p.ref)}</h1><table class="kv-table">${[
        ["Kind of work", p.type], ["Site", p.client], ["Place", p.place], ["Work", p.work], ["In charge", p.holder], ["Issued by", p.issuer], ["Crew", p.crew || ""],
        ["From", p.start.replace("T", " ")], ["Until", p.end.replace("T", " ")], ["Status", p.status], ...(p.gas ? [["Gas test", E.GAS.map(g => `${g.label} ${p.gas[g.key]} ${g.unit}`).join(", ")]] : []),
        ...(p.coordination ? [["Working beside other jobs", p.coordination]] : []), ...(p.closed ? [["Closed", `${p.closed.replace("T", " ")} by ${p.closedBy}`]] : [])
      ].map(([a, b]) => `<tr><th>${esc(a)}</th><td>${esc(String(b))}</td></tr>`).join("")}</table>
      <h3>Confirmed before the start</h3><ul>${p.controls.map(c => `<li>${esc(c)}</li>`).join("")}</ul>
      <table><thead><tr><th>Crew member</th><th>Signature on</th><th>Signature off</th></tr></thead><tbody>${`<tr><td>&nbsp;</td><td></td><td></td></tr>`.repeat(Math.min(20, Math.max(4, p.crew || 0)))}</tbody></table>`);
    }

    function refresh() {
      const open = state.permits.filter(p => p.status === "Live").sort((a, b) => a.end < b.end ? -1 : 1);
      const live = panel.querySelector("[data-live]");
      live.innerHTML = open.length ? `<div class="card"><h3>Open permits</h3><ul class="attention">${open.map(p => {
        const n = E.permitClashes(p, state.permits).length;
        return `<li><div><span class="tag">${esc(p.type)}</span><span class="attention-what">${esc(p.work)}<small>${esc(p.place)}, ${esc(p.client)}. In charge: ${esc(p.holder)}</small></span>
          ${n ? statusBadge("Clash managed", "warning") : ""}${permitBadge(p)}
          <button class="btn btn-sm" data-print="${esc(p.id)}">Print</button><button class="btn btn-sm btn-primary" data-close="${esc(p.id)}">Close out</button></div></li>`; }).join("")}</ul></div>` : "";
      live.querySelectorAll("[data-print]").forEach(b => b.addEventListener("click", () => printPermit(state.permits.find(p => p.id === b.dataset.print))));
      live.querySelectorAll("[data-close]").forEach(b => b.addEventListener("click", () => {
        const p = state.permits.find(x => x.id === b.dataset.close), row = b.closest("li");
        if (row.querySelector(".close-out")) return;
        const box = h(`<div class="close-out"><label class="check"><input type="checkbox" /><span>Work has stopped, and all people and tools are out</span></label>
          <label class="check"><input type="checkbox" /><span>Guards, isolations and the area are back to normal</span></label>
          <label>Closed by<input type="text" value="${esc(p.holder)}" /></label><button class="btn btn-sm btn-primary">Confirm close out</button><p class="calc-invalid" role="alert" data-error hidden></p></div>`);
        box.querySelector("button").addEventListener("click", () => {
          const who = box.querySelector("input[type=text]").value.trim();
          if (![...box.querySelectorAll("[type=checkbox]")].every(c => c.checked) || !who) return formError(box, "Tick both checks and say who is closing it.");
          Object.assign(p, { status: "Closed", closed: nowLocal(), closedBy: who });
          queueUpdate("permits", p); save(); refresh(); drawClash();
        });
        row.appendChild(box);
      }));
      registerTable(panel.querySelector("[data-list]"), {
        list: "permits", title: "Permit register", empty: "No permits yet. Issue the first one above.", label: p => p.ref, after: refresh,
        columns: [["Number", p => p.ref], ["Kind of work", p => p.type], ["Work", p => p.work], ["Site", p => p.client], ["In charge", p => p.holder],
          ["From", p => p.start.replace("T", " ")], ["Until", p => p.end.replace("T", " ")], ["Status", p => p.status, permitBadge]]
      });
    }

    form.querySelector("[data-issue]").addEventListener("click", () => {
      const v = readForm(form, fields);
      if (!v) return;
      if (v.end <= v.start) return formError(form, "The permit must end after it starts.", get("end"));
      if (v.end <= nowLocal()) return formError(form, "That end time has already passed.", get("end"));
      const hours = (new Date(v.end) - new Date(v.start)) / 3600000;
      if (kind().validity === "Shift" && hours > 12) return formError(form, `A ${kind().type.toLowerCase()} permit covers one shift, 12 hours at most. Issue a new one for the next shift.`, get("end"));
      const boxes = [...form.querySelectorAll("[data-controls] input")], open = boxes.find(b => !b.checked);
      if (open) return formError(form, "Every control must be confirmed before a permit can be issued.", open);
      let gas = null;
      if (needsGas()) {
        gas = Object.fromEntries(E.GAS.map(g => [g.key, form.querySelector(`[data-g="${g.key}"]`).value]));
        const bad = E.gasProblems(gas);
        if (bad.length) return formError(form, `Nobody may enter. ${bad.join(". ")}.`, form.querySelector("[data-g]"));
      }
      drawClash();
      const note = form.querySelector("[data-clash] textarea");
      if (note && !note.value.trim()) return formError(form, "This job clashes with another. Say how both will be kept safe, or change the time.", note);
      const ref = `PTW-${today().replace(/-/g, "").slice(2)}-${uid("").slice(1, 5).toUpperCase()}`;
      addRow("permits", { id: uid("ptw"), ref, ...v, gas, coordination: note ? note.value.trim() : "", controls: boxes.map(b => b.value), status: "Live", issued: nowLocal() });
      get("work").value = ""; get("place").value = "";
      drawControls(); drawClash(); refresh();
      panel.scrollIntoView({ block: "start" });
    });
    drawControls(); drawClash(); refresh();
    // Countdowns move on by themselves, unless someone is half way through a close-out.
    const timer = setInterval(() => {
      if (!panel.isConnected || !panel.contains(form)) return clearInterval(timer);
      if (!panel.querySelector(".close-out")) refresh();
    }, 60000);
  }

  function jsaPanel(panel) {
    const S = VERDA_SEED, E = VerdaEHSQ;
    const fields = [
      { k: "client", label: "Site", type: "site", req: true },
      { k: "task", label: "The job", req: true, ph: "e.g. Replace the conveyor belt" },
      { k: "by", label: "Prepared by", req: true },
      { k: "steps", label: "Steps, one on each line", type: "area", rows: 4, req: true, ph: "Isolate the power\nLift the old belt off with the crane\nWeld the new bracket" }
    ];
    let steps = null;   // the analysis being written
    panel.innerHTML = `<div class="card" data-form><h3>Plan a job step by step</h3>
      <p class="muted">Write the steps in plain words. Verda reads each one and suggests hazards and controls from its library of ${S.hazardLibrary.length}. Remove what does not apply and add what it missed: the crew knows the job best.</p>
      ${formHtml(fields)}<button class="btn btn-primary" data-find-hazards>Find the hazards</button><div data-steps></div></div><div data-list></div>`;
    const form = panel.querySelector("[data-form]");
    form.append(form.querySelector("[data-error]"));   // beside the button that was pressed
    const groups = [...new Set(S.hazardLibrary.map(x => x.category))];
    const picker = groups.map(g => `<optgroup label="${esc(g)}">${S.hazardLibrary.map((x, i) => x.category === g ? `<option value="${i}">${esc(x.hazard)}</option>` : "").join("")}</optgroup>`).join("");
    const scale = (names, v) => `<option value="0">Choose</option>` + names.map((n, i) => `<option value="${i + 1}" ${i + 1 === v ? "selected" : ""}>${i + 1} ${esc(n)}</option>`).join("");
    const entry = (x) => ({ hazard: x.hazard, category: x.category, controls: x.controls, l: 0, s: 0 });   // the crew rates it, not Verda

    function draw() {
      const box = form.querySelector("[data-steps]");
      if (!steps) { box.innerHTML = ""; return; }
      box.innerHTML = steps.map((st, i) => `<div class="jsa-step"><h4>${i + 1}. ${esc(st.text)}</h4>
        ${st.hazards.length ? "" : `<p class="muted">Nothing in the library matched these words. Add the hazard yourself below.</p>`}
        ${st.hazards.map((z, j) => { const band = riskBandFor(z.l * z.s); return `<div class="jsa-hazard" data-i="${i}" data-j="${j}">
          <div class="jsa-top"><strong>${esc(z.hazard)}</strong>${z.l && z.s ? statusBadge(band.label + " risk", band.status) : statusBadge("Not rated", "neutral")}<button class="btn btn-ghost btn-sm" data-drop aria-label="Remove ${esc(z.hazard)}">✕</button></div>
          <label>What we will do about it<textarea rows="2" data-c>${esc(z.controls)}</textarea></label>
          <div class="form-row"><label>Likelihood with controls<select data-l>${scale(S.riskLikelihood, z.l)}</select></label><label>Severity<select data-s>${scale(S.riskSeverity, z.s)}</select></label></div></div>`; }).join("")}
        <label>Add a hazard<select data-add="${i}"><option value="">Choose from the library</option>${picker}</select></label></div>`).join("")
        + `<button class="btn btn-primary" data-save>Save this analysis</button>`;
      box.querySelectorAll(".jsa-hazard").forEach(el => {
        const st = steps[el.dataset.i], z = st.hazards[el.dataset.j];
        el.querySelector("[data-c]").addEventListener("input", e => { z.controls = e.target.value; });
        el.querySelector("[data-l]").addEventListener("change", e => { z.l = Number(e.target.value); draw(); });
        el.querySelector("[data-s]").addEventListener("change", e => { z.s = Number(e.target.value); draw(); });
        el.querySelector("[data-drop]").addEventListener("click", () => { st.hazards.splice(Number(el.dataset.j), 1); draw(); });
      });
      box.querySelectorAll("[data-add]").forEach(sel => sel.addEventListener("change", () => {
        if (sel.value !== "") { steps[sel.dataset.add].hazards.push(entry(S.hazardLibrary[sel.value])); draw(); }
      }));
      box.querySelector("[data-save]").addEventListener("click", () => {
        const v = readForm(form, fields);
        if (!v) return;
        const all = steps.flatMap(st => st.hazards);
        if (!all.length) return formError(form, "Add at least one hazard first.");
        const bad = all.find(z => !z.controls.trim());
        if (bad) return formError(form, `Say what will be done about "${bad.hazard}".`);
        const unrated = all.find(z => !z.l || !z.s);
        if (unrated) return formError(form, `Rate the likelihood and severity of "${unrated.hazard}", with its controls in place.`);
        const worst = Math.max(...all.map(z => z.l * z.s));
        addRow("jsas", { id: uid("jsa"), client: v.client, task: v.task, by: v.by, date: today(), steps, worst, severity: riskBandFor(worst).label });
        steps = null;
        form.querySelector('[data-f="task"]').value = ""; form.querySelector('[data-f="steps"]').value = "";
        draw(); refresh();
      });
    }
    form.querySelector("[data-find-hazards]").addEventListener("click", () => {
      const v = readForm(form, fields);
      if (!v) return;
      steps = v.steps.split("\n").map(x => x.trim()).filter(Boolean).map(text => {
        const hit = E.suggestHazards(text, S.hazardLibrary, 3);
        return { text, hazards: (hit.length ? hit : E.suggestHazards(v.task, S.hazardLibrary, 2)).map(entry) };
      });
      draw();
    });

    function print(j) {
      downloadHtml(`JSA-${j.task.replace(/[^\w]+/g, "-").slice(0, 40)}.html`, `<h1>Job safety analysis: ${esc(j.task)}</h1><p>${esc(j.client)}, ${esc(j.date)}. Prepared by ${esc(j.by)}.</p>
        <table><thead><tr><th>Step</th><th>Hazard</th><th>What we will do</th><th>Risk left</th></tr></thead><tbody>${j.steps.map((st, i) => st.hazards.map((z, k) =>
          `<tr><td>${k ? "" : `${i + 1}. ${esc(st.text)}`}</td><td>${esc(z.hazard)}</td><td>${esc(z.controls)}</td><td>${riskBandFor(z.l * z.s).label}</td></tr>`).join("") || `<tr><td>${i + 1}. ${esc(st.text)}</td><td colspan="3">No hazard recorded</td></tr>`).join("")}</tbody></table>
        <table><thead><tr><th>Crew member</th><th>Signature</th></tr></thead><tbody>${"<tr><td>&nbsp;</td><td></td></tr>".repeat(8)}</tbody></table>`);
    }
    function refresh() {
      const box = panel.querySelector("[data-list]");
      registerTable(box, { list: "jsas", title: "Saved analyses", empty: "None saved yet.", label: j => j.task, after: refresh,
        columns: [["Job", j => j.task], ["Site", j => j.client], ["Date", j => j.date], ["Prepared by", j => j.by], ["Hazards", j => j.steps.reduce((n, st) => n + st.hazards.length, 0)],
          ["Highest risk left", j => j.severity, j => statusBadge(esc(j.severity), riskBandFor(j.worst).status)],
          ["Use it", () => "", j => `<button class="btn btn-sm" data-print="${esc(j.id)}">Print</button> <button class="btn btn-sm" data-risks="${esc(j.id)}" ${j.inRegister ? "disabled" : ""}>${j.inRegister ? "In risk register" : "Add to risk register"}</button>`]] });
      box.querySelectorAll("[data-print]").forEach(b => b.addEventListener("click", () => print(state.jsas.find(j => j.id === b.dataset.print))));
      box.querySelectorAll("[data-risks]").forEach(b => b.addEventListener("click", () => {
        const j = state.jsas.find(x => x.id === b.dataset.risks);
        j.steps.flatMap(st => st.hazards).forEach(z => addRow("risks", { id: uid("risk"), hazard: z.hazard, area: j.task, client: j.client, likelihood: z.l, severity: z.s, controls: z.controls, owner: j.by }));
        j.inRegister = true; queueUpdate("jsas", j); save(); refresh();
      }));
    }
    refresh();
  }

  /* What this site should talk about today, from what is happening on it. */
  function talkSignals(client) {
    const S = VERDA_SEED, E = VerdaEHSQ, here = (x) => !x.client || x.client === client, out = [];
    const now = nowLocal();
    state.permits.filter(p => p.status === "Live" && p.client === client && p.end > now).forEach(p =>
      out.push({ category: E.permitHazard(p.type), weight: 3, reason: `${p.type} is permitted today at ${p.place}` }));
    state.incidents.filter(i => i.client === client && daysUntil(i.date) >= -30).forEach(i => {
      const hit = E.suggestHazards(`${i.desc} ${i.type}`, S.hazardLibrary, 1)[0];
      if (hit) out.push({ category: hit.category, weight: 4, reason: `${i.type} on ${i.date}: ${i.desc.slice(0, 80)}` });
    });
    readingSeries().filter(s => s.client === client && ["over", "heading"].includes(s.trend.state)).forEach(s =>
      out.push({ category: E.mediumHazard(s.medium), weight: 3, reason: `${s.parameter} at ${s.point} is ${s.trend.state === "over" ? "outside" : "heading for"} its limit` }));
    state.actions.filter(a => here(a) && a.status !== "Closed" && daysUntil(a.due) < 0).forEach(a => {
      const hit = E.suggestHazards(a.title, S.hazardLibrary, 1)[0];
      if (hit) out.push({ category: hit.category, weight: 2, reason: `Overdue action: ${a.title}` });
    });
    return out;
  }

  function talkPanel(panel) {
    const S = VERDA_SEED, E = VerdaEHSQ, cats = [...new Set(S.hazardLibrary.map(x => x.category))];
    const fields = [
      { k: "client", label: "Site", type: "site", req: true },
      { k: "leader", label: "Led by", req: true },
      { k: "people", label: "Who was there, one name on each line", type: "area", rows: 4, req: true },
      { k: "raised", label: "What the crew raised", type: "area", rows: 2 }
    ];
    panel.innerHTML = `<div class="card" data-talk aria-live="polite"></div><div class="card" data-form><h3>Record the talk</h3>${formHtml(fields)}
      <button class="btn btn-primary" data-save>Save the talk</button></div><div data-list></div>`;
    const form = panel.querySelector("[data-form]"), box = panel.querySelector("[data-talk]"), site = form.querySelector('[data-f="client"]');
    const dayNo = Math.floor(Date.parse(today()) / 86400000);
    let talk;
    function draw(category) {
      talk = E.pickTalk(category ? [{ category, weight: 1, reason: "" }] : talkSignals(site.value), S.hazardLibrary, dayNo);
      const why = category ? [] : talk.reasons;
      box.innerHTML = `<p class="tag">Today's talk${site.value ? ` for ${esc(site.value)}` : ""}</p><h2>${esc(talk.category)}</h2>
        ${why.length ? `<p><strong>Why this one:</strong> ${why.slice(0, 3).map(esc).join(". ")}.</p>` : category ? "" : `<p class="muted">Nothing on site points to one topic today, so this is the next in the rotation.</p>`}
        ${talk.hazards.map(z => `<h4>${esc(z.hazard)}</h4><ul class="checklist">${z.controls.split(/;\s*/).map(c => `<li>${esc(c.charAt(0).toUpperCase() + c.slice(1))}</li>`).join("")}</ul>`).join("")}
        <h4>Ask the crew</h4><ul class="checklist"><li>Where could this happen here today?</li><li>Which of these controls is missing right now?</li><li>What would make us stop the job?</li></ul>
        <div class="form-row"><label>Choose another topic<select data-cat>${cats.map(c => `<option ${c === talk.category ? "selected" : ""}>${esc(c)}</option>`).join("")}</select></label>
        <a class="btn" target="_blank" rel="noopener" href="https://wa.me/?text=${encodeURIComponent(`*Toolbox talk: ${talk.category}*\n\n${talk.hazards.map(z => `*${z.hazard}*\n${z.controls.split(/;\s*/).map(c => "• " + c).join("\n")}`).join("\n\n")}\n\nWhat would make us stop the job?`)}">Send on WhatsApp</a></div>`;
      box.querySelector("[data-cat]").addEventListener("change", e => draw(e.target.value));
    }
    site.addEventListener("change", () => draw());
    const refresh = () => registerTable(panel.querySelector("[data-list]"), { list: "talks", title: "Talks held", empty: "No talks recorded yet.", label: t => `${t.topic}, ${t.date}`, after: refresh,
      columns: [["Date", t => t.date], ["Topic", t => t.topic], ["Site", t => t.client], ["Led by", t => t.leader], ["People", t => t.people.length], ["Raised by the crew", t => t.raised]] });
    form.querySelector("[data-save]").addEventListener("click", () => {
      const v = readForm(form, fields);
      if (!v) return;
      addRow("talks", { id: uid("talk"), date: today(), topic: talk.category, client: v.client, leader: v.leader, raised: v.raised, people: v.people.split(/[\n,]+/).map(x => x.trim()).filter(Boolean) });
      form.querySelector('[data-f="people"]').value = ""; form.querySelector('[data-f="raised"]').value = "";
      refresh();
    });
    draw(); refresh();
  }

  /* ---- Health and environment ---- */
  function renderHealth(main) {
    tabbedSection(main, "health", T().health, "Record a result once. Verda compares it with your limit, watches the trend and warns you before the limit is crossed.", [
      { id: "monitoring", label: "Monitoring results", render: monitoringPanel },
      { id: "checks", label: "Health checks", render: checksPanel },
      { id: "chemicals", label: "Chemicals", render: chemicalsPanel },
      { id: "waste", label: "Waste", render: wastePanel }
    ]);
  }

  const readingSeries = () => VerdaDuties.readingSeries(state.readings, VerdaEHSQ.trend);
  const TREND_COPY = {
    over: () => ["Outside the limit", "critical"], heading: (t) => [`Heading for the limit, about ${t.date}`, "serious"],
    near: () => ["Within 20% of the limit", "warning"], ok: () => ["Within the limit", "good"], none: () => ["No result", "neutral"]
  };
  const limitText = (lim, unit) => [lim.min !== null ? `min ${fmtNum(lim.min)}` : "", lim.max !== null ? `max ${fmtNum(lim.max)}` : ""].filter(Boolean).join(", ") + ` ${unit}`;

  /* One line chart for both readings and quality measurements.
     lines: [{v, label, kind}], bad: Set of indexes to mark. */
  function lineChart(values, lines, bad, title) {
    const W = 560, H = 210, L = 12, R = 96, T0 = 14, B = 16;
    const all = [...values, ...lines.map(l => l.v)], lo = Math.min(...all), hi = Math.max(...all), pad = (hi - lo) * .08 || Math.abs(hi) * .1 || 1;
    const x = (i) => values.length === 1 ? L + (W - L - R) / 2 : L + i * (W - L - R) / (values.length - 1);
    const y = (v) => T0 + (hi + pad - v) / (hi - lo + 2 * pad) * (H - T0 - B);
    // Labels that would sit on top of each other are pushed apart.
    let prev = -99;
    const labels = lines.map(l => ({ ...l, y: y(l.v) })).sort((a, b) => a.y - b.y).map(l => { prev = Math.max(l.y, prev + 16); return { ...l, ly: prev }; });
    return `<svg class="chart line-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(title)}">
      ${labels.map(l => `<line class="ln-${l.kind}" x1="${L}" x2="${W - R}" y1="${l.y.toFixed(1)}" y2="${l.y.toFixed(1)}"/><text class="ln-label" x="${W - R + 6}" y="${(l.ly + 4).toFixed(1)}">${esc(l.label)} ${esc(fmtNum(Number(l.v.toPrecision(4))))}</text>`).join("")}
      <polyline points="${values.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ")}"/>
      ${values.map((v, i) => `<circle class="${bad.has(i) ? "bad" : ""}" cx="${x(i).toFixed(1)}" cy="${y(v).toFixed(1)}" r="${bad.has(i) ? 5 : 3.2}"><title>${esc(fmtNum(v))}</title></circle>`).join("")}</svg>`;
  }

  function monitoringPanel(panel) {
    const S = VERDA_SEED, E = VerdaEHSQ;
    const fields = [
      { k: "client", label: "Site", type: "site", req: true },
      { k: "what", label: "What was measured", type: "select", req: true, options: S.monitoringParameters.map((p, i) => [i, `${p.medium}: ${p.parameter} (${p.unit})`]) },
      { k: "point", label: "Where", req: true, ph: "e.g. Outfall 1, north fence, Musa's shift" },
      { k: "date", label: "Date", type: "date", value: today(), req: true },
      { k: "value", label: "Result", type: "number", req: true },
      { k: "max", label: "Highest allowed", type: "number" },
      { k: "min", label: "Lowest allowed", type: "number", ph: "pH, oxygen, chlorine" },
      { k: "source", label: "Where the limit comes from", ph: "e.g. Discharge permit, condition 4" }
    ];
    panel.innerHTML = `<div data-series></div><div class="card" data-form><h3>Add a result</h3>${formHtml(fields)}
      <p class="muted small">Verda does not know your permit, so it never fills in a limit for you. Enter it once and it is remembered for that place.</p><div class="form-look" data-look hidden></div>
      <button class="btn btn-primary" data-save>Save result</button></div><div data-list></div>`;
    const form = panel.querySelector("[data-form]"), get = (k) => form.querySelector(`[data-f="${k}"]`);
    const param = () => S.monitoringParameters[get("what").value];
    // Same place, same thing: bring its limits back.
    const recall = () => {
      const p = param(), s = readingSeries().find(x => x.client === get("client").value && x.medium === p.medium && x.parameter === p.parameter && x.point.toLowerCase() === get("point").value.trim().toLowerCase());
      if (s) { get("max").value = s.lim.max ?? ""; get("min").value = s.lim.min ?? ""; get("source").value = s.last.source || ""; }
    };
    ["client", "what", "point"].forEach(k => get(k).addEventListener("change", recall));
    const num = (k) => get(k).value === "" ? NaN : Number(get(k).value);
    const look = () => {
      const box = form.querySelector("[data-look]"), p = param();
      const past = state.readings.filter(r => r.client === get("client").value && r.medium === p.medium && r.parameter === p.parameter && r.point.toLowerCase() === get("point").value.trim().toLowerCase()).map(r => r.value);
      box.hidden = !Number.isFinite(num("value"));
      box.innerHTML = box.hidden ? "" : VerdaVisuals.reading(num("value"), num("min"), num("max"), past, p.unit);
    };
    ["client", "what", "point"].forEach(k => get(k).addEventListener("change", look));
    ["value", "min", "max"].forEach(k => get(k).addEventListener("input", look));

    function refresh() {
      const rank = { over: 0, heading: 1, near: 2, ok: 3, none: 4 };
      const list = readingSeries().sort((a, b) => rank[a.trend.state] - rank[b.trend.state]);
      const box = panel.querySelector("[data-series]");
      box.innerHTML = list.length ? `<div class="grid grid-2">${list.map((s, i) => {
        const [label, status] = TREND_COPY[s.trend.state](s.trend), bad = new Set(s.rows.map((r, j) => E.outside(r.value, s.lim) ? j : -1).filter(j => j >= 0));
        const worry = ["over", "heading"].includes(s.trend.state);
        return `<div class="card"><h3>${esc(s.parameter)}, ${esc(s.point)}</h3><p class="muted small">${esc(s.client)}. ${esc(s.medium)}</p>
          <p><span class="calc-figure">${fmtNum(s.last.value)}</span> <span class="calc-unit">${esc(s.unit)}</span> on ${esc(s.last.date)} ${statusBadge(esc(label), status)}</p>
          ${lineChart(s.rows.slice(-24).map(r => r.value), [...(s.lim.max !== null ? [{ v: s.lim.max, label: "Max", kind: "limit" }] : []), ...(s.lim.min !== null ? [{ v: s.lim.min, label: "Min", kind: "limit" }] : [])],
            new Set([...bad].map(j => j - Math.max(0, s.rows.length - 24)).filter(j => j >= 0)), `${s.parameter} at ${s.point}: ${plural(s.rows.length, "result")}, latest ${s.last.value} ${s.unit}. ${label}.`)}
          <p class="muted small">Limit: ${esc(limitText(s.lim, s.unit))}${s.last.source ? `, from ${esc(s.last.source)}` : ""}${bad.size ? `. ${bad.size} of ${s.rows.length} outside it` : ""}</p>
          ${s.trend.state === "heading" ? `<p class="small">Based on the last ${Math.min(8, s.rows.length)} results continuing in a straight line. Act now, while there is time.</p>` : ""}
          ${worry ? `<button class="btn btn-sm btn-primary" data-raise="${i}" ${s.last.raised ? "disabled" : ""}>${s.last.raised ? "Action raised" : "Raise an action"}</button>` : ""}</div>`; }).join("")}</div>` : "";
      box.querySelectorAll("[data-raise]").forEach(b => b.addEventListener("click", () => {
        const s = list[b.dataset.raise];
        raiseAction(`Bring ${s.parameter} at ${s.point} back under control (${s.last.value} ${s.unit}, limit ${limitText(s.lim, s.unit)})`, "Monitoring result", s.client, addDays(today(), s.trend.state === "over" ? 3 : 14), "High");
        s.last.raised = true; queueUpdate("readings", s.last); save(); refresh();
      }));
      registerTable(panel.querySelector("[data-list]"), { list: "readings", title: "All results", empty: "No results yet. Add the last few from your laboratory reports: from the fourth, Verda can see a trend.", label: r => `${r.parameter}, ${r.date}`, after: refresh,
        columns: [["Date", r => r.date], ["Measured", r => r.parameter], ["Where", r => r.point], ["Site", r => r.client], ["Result", r => r.value, r => `${fmtNum(r.value)} ${esc(r.unit)}`],
          ["Unit", r => r.unit], ["Min", r => r.min], ["Max", r => r.max], ["Limit from", r => r.source], ["Verdict", r => E.outside(r.value, r) ? "Outside" : "Within", r => E.outside(r.value, r) ? statusBadge("Outside", "critical") : statusBadge("Within", "good")]] });
    }
    form.querySelector("[data-save]").addEventListener("click", () => {
      const v = readForm(form, fields);
      if (!v) return;
      if (v.max === null && v.min === null) return formError(form, "Enter the limit this result must meet. Without one there is nothing to compare it with.", get("max"));
      if (v.max !== null && v.min !== null && v.min >= v.max) return formError(form, "The lowest allowed must be below the highest allowed.", get("min"));
      if (v.date > today()) return formError(form, "That date is in the future.", get("date"));
      const p = param();
      addRow("readings", { id: uid("rd"), client: v.client, medium: p.medium, parameter: p.parameter, unit: p.unit, point: v.point, date: v.date, value: v.value, min: v.min, max: v.max, source: v.source });
      get("value").value = ""; refresh(); get("value").focus();
    });
    refresh();
  }

  const HEALTH_CHECKS = VerdaEHSQ.HEALTH_CHECKS;
  const latestChecks = () => VerdaDuties.latestChecks(state.healthChecks);
  // Workplace readings over a limit, and the check the exposed crew should be having.
  function checkGaps() {
    const need = (p) => /noise/i.test(p) ? HEALTH_CHECKS[0] : /silica|dust|diesel|fume/i.test(p) ? HEALTH_CHECKS[1] : /vibration/i.test(p) ? HEALTH_CHECKS[2] : null;
    const gaps = new Map();
    readingSeries().filter(s => s.medium === "Occupational" && s.rows.some(r => VerdaEHSQ.outside(r.value, r))).forEach(s => {
      const check = need(s.parameter);
      if (check && !state.healthChecks.some(c => c.client === s.client && c.check === check && daysUntil(c.date) >= -365)) gaps.set(s.client + check, { client: s.client, check, parameter: s.parameter });
    });
    return [...gaps.values()];
  }

  function checksPanel(panel) {
    const fields = [
      { k: "client", label: "Site", type: "site", req: true },
      { k: "person", label: "Person", req: true },
      { k: "check", label: "Check", type: "select", options: HEALTH_CHECKS, req: true },
      { k: "date", label: "Date done", type: "date", value: today(), req: true },
      { k: "every", label: "Repeat after (months, 0 for never)", type: "number", value: 12, min: 0, req: true },
      { k: "outcome", label: "Outcome", type: "select", choose: true, options: ["Fit", "Fit with restrictions", "Not fit for this work", "Waiting for the result"], req: true },
      { k: "limits", label: "Restrictions the supervisor must know", ph: "e.g. No work above 85 dB(A)" }
    ];
    const gaps = checkGaps();
    panel.innerHTML = `${gaps.length ? `<div class="card"><h3>People may be exposed without being checked</h3><ul class="attention">${gaps.map(g => `<li><div><span class="tag">${esc(g.client)}</span>
        <span class="attention-what">${esc(g.parameter)} has been over its limit, and no "${esc(g.check)}" is recorded here in the past year.</span></div></li>`).join("")}</ul></div>` : ""}
      <div class="card" data-form><h3>Record a health check</h3><p class="muted">Record whether the person is fit for the work and when the next check is due. Leave diagnoses and test results with the clinic: they are private to the worker.</p>
      ${formHtml(fields)}<button class="btn btn-primary" data-save>Save check</button></div><div data-list></div>`;
    const form = panel.querySelector("[data-form]");
    const due = (c) => { const d = dueStatus(c.next); return c.next ? statusBadge(d.label, d.status) : statusBadge("One time only", "neutral"); };
    const refresh = () => registerTable(panel.querySelector("[data-list]"), { list: "healthChecks", title: "Health check register", empty: "No checks recorded yet.", label: c => `${c.person}, ${c.check}`, after: refresh,
      columns: [["Person", c => c.person], ["Check", c => c.check], ["Site", c => c.client], ["Done", c => c.date],
        ["Outcome", c => c.outcome, c => statusBadge(esc(c.outcome), c.outcome === "Fit" ? "good" : c.outcome.startsWith("Not") ? "critical" : "warning")], ["Restrictions", c => c.limits], ["Next due", c => c.next, due]] });
    form.querySelector("[data-save]").addEventListener("click", () => {
      const v = readForm(form, fields);
      if (!v) return;
      const { every, ...rest } = v;
      addRow("healthChecks", { id: uid("hc"), ...rest, next: every ? addMonths(v.date, Math.round(every)) : "" });
      panel.innerHTML = ""; checksPanel(panel);
    });
    refresh();
  }

  function chemicalsPanel(panel) {
    const E = VerdaEHSQ;
    const fields = [
      { k: "client", label: "Site", type: "site", req: true },
      { k: "name", label: "Product name on the label", req: true },
      { k: "hazard", label: "Main hazard", type: "select", options: E.CHEM_CLASSES, choose: true, req: true },
      { k: "area", label: "Where it is stored", req: true, ph: "e.g. Chemical store 1" },
      { k: "qty", label: "Most ever kept", type: "number", min: 0 },
      { k: "unit", label: "Unit", type: "select", options: ["litres", "kg", "cylinders", "drums"] , req: true },
      { k: "sds", label: "Date on the safety data sheet", type: "date" },
      { k: "use", label: "What it is used for" }
    ];
    panel.innerHTML = `<div data-clash aria-live="polite"></div><div class="card" data-form><h3>Add a chemical</h3>
      <p class="muted">Use section 2 of the safety data sheet to choose the main hazard. If it has two, add the more dangerous one.</p>
      ${formHtml(fields)}<button class="btn btn-primary" data-save>Add chemical</button></div><div data-list></div>`;
    const form = panel.querySelector("[data-form]");
    const sheet = (c) => !c.sds ? statusBadge("No sheet", "critical") : daysUntil(addMonths(c.sds, 60)) < 0 ? statusBadge("Over 5 years old", "warning") : statusBadge(esc(c.sds), "good");
    function refresh() {
      const hits = E.chemClashes(state.chemicals), box = panel.querySelector("[data-clash]");
      box.innerHTML = hits.length ? `<div class="card clash"><h3>${plural(hits.length, "dangerous pair")} stored together</h3><ul>${hits.map(c => `<li><strong>${esc(c.a.name)}</strong> and <strong>${esc(c.b.name)}</strong> in ${esc(c.a.area)}: ${esc(c.why)}.</li>`).join("")}</ul>
        <button class="btn btn-sm btn-primary" data-raise>Raise ${plural(hits.length, "action")} to separate them</button></div>` : "";
      const raise = box.querySelector("[data-raise]");
      if (raise) raise.addEventListener("click", () => {
        hits.forEach(c => { const title = `Separate ${c.a.name} from ${c.b.name} in ${c.a.area}: ${c.why}`;
          if (!state.actions.some(a => a.title === title && a.status !== "Closed")) raiseAction(title, "Risk assessment", c.a.client, addDays(today(), 1), "High"); });
        raise.disabled = true; raise.textContent = "Actions raised";
      });
      registerTable(panel.querySelector("[data-list]"), { list: "chemicals", title: "Chemical register", empty: "No chemicals listed yet.", label: c => c.name, after: refresh,
        columns: [["Product", c => c.name], ["Main hazard", c => c.hazard], ["Stored in", c => c.area], ["Site", c => c.client], ["Most kept", c => c.qty === null ? "" : `${fmtNum(c.qty)} ${c.unit}`], ["Used for", c => c.use], ["Safety data sheet", c => c.sds || "None", sheet]] });
    }
    form.querySelector("[data-save]").addEventListener("click", () => {
      const v = readForm(form, fields);
      if (!v) return;
      addRow("chemicals", { id: uid("ch"), ...v });
      ["name", "hazard", "qty", "sds", "use"].forEach(k => { form.querySelector(`[data-f="${k}"]`).value = ""; });
      refresh();
    });
    refresh();
  }

  const isHazWaste = VerdaDuties.isHazWaste;
  const WASTE_ROUTES = ["Reused", "Recycled", "Composted", "Energy recovered", "Treated", "Landfilled", "Incinerated", "Tailings or waste rock facility"];
  function wastePanel(panel) {
    const S = VERDA_SEED, classOf = (name) => S.wasteStreamLibrary.find(w => w.stream === name);
    const fields = [
      { k: "client", label: "Site", type: "site", req: true },
      { k: "stream", label: "Waste", type: "select", options: S.wasteStreamLibrary.map(w => [w.stream, `${w.stream} (${w.class.toLowerCase()})`]), req: true },
      { k: "kg", label: "Weight (kg)", type: "number", min: 0.001, req: true },
      { k: "date", label: "Date it left", type: "date", value: today(), req: true },
      { k: "route", label: "What happened to it", type: "select", options: WASTE_ROUTES, choose: true, req: true },
      { k: "carrier", label: "Who took it", req: true },
      { k: "licence", label: "Their licence number" },
      { k: "expiry", label: "Licence expires", type: "date" },
      { k: "note", label: "Consignment note number" }
    ];
    panel.innerHTML = `<div data-stats></div><div class="card" data-form><h3>Record waste leaving the site</h3>${formHtml(fields)}<p class="muted small" data-hint></p><div class="form-look" data-look hidden></div>
      <button class="btn btn-primary" data-save>Save transfer</button></div><div data-list></div>`;
    const form = panel.querySelector("[data-form]"), get = (k) => form.querySelector(`[data-f="${k}"]`);
    const hint = () => { form.querySelector("[data-hint]").textContent = `Usual route for this waste: ${classOf(get("stream").value).route}.`; };
    get("stream").addEventListener("change", hint);
    // Every load so far by route, with the one being typed already added.
    const look = () => {
      const box = form.querySelector("[data-look]"), kg = Number(get("kg").value), route = get("route").value;
      box.hidden = !(kg > 0 && route);
      if (box.hidden) { box.innerHTML = ""; return; }
      const by = new Map([[route, kg]]);
      state.waste.filter(w => w.client === get("client").value).forEach(w => by.set(w.route, (by.get(w.route) || 0) + w.kg));
      box.innerHTML = VerdaVisuals.waste([...by].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([name, v]) => [name.replace("Tailings or waste rock facility", "Tailings facility"), v, name === route ? "vz-accent" : "vz-main"]));
    };
    ["kg", "route", "client"].forEach(k => get(k).addEventListener("input", look));
    function refresh() {
      const mine = state.waste, sum = (f) => mine.filter(f).reduce((n, w) => n + w.kg, 0), total = sum(() => true);
      const saved = sum(w => WASTE_ROUTES.indexOf(w.route) <= 2), open = mine.filter(w => isHazWaste(w) && !w.certificate).length;
      panel.querySelector("[data-stats]").innerHTML = mine.length ? `<div class="grid grid-3">
        ${statCard("health", "Sent off site", `${fmtNum(total / 1000)} t`, `${plural(mine.length, "transfer")}`)}
        ${statCard("health", "Kept out of disposal", `${fmtNum(Math.round(saved / total * 1000) / 10)}%`, "Reused, recycled or composted")}
        ${statCard("documents", "Certificates missing", open, open ? "Hazardous waste is your duty until you hold proof" : "Every hazardous load is accounted for", !!open)}</div>` : "";
      const box = panel.querySelector("[data-list]");
      registerTable(box, { list: "waste", title: "Waste transfer log", empty: "No transfers yet.", label: w => `${w.stream}, ${w.date}`, after: refresh,
        columns: [["Date", w => w.date], ["Waste", w => w.stream], ["Class", w => w.class], ["Site", w => w.client], ["kg", w => w.kg], ["What happened", w => w.route], ["Carrier", w => w.carrier], ["Licence", w => w.licence], ["Note", w => w.note],
          ["Disposal certificate", w => w.certificate || (isHazWaste(w) ? "Missing" : ""), w => w.certificate ? statusBadge("Held", "good") : isHazWaste(w) ? `<button class="btn btn-sm" data-cert="${esc(w.id)}">Mark as received</button>` : "—"]] });
      box.querySelectorAll("[data-cert]").forEach(b => b.addEventListener("click", () => {
        const w = state.waste.find(x => x.id === b.dataset.cert);
        w.certificate = `Received ${today()}`; queueUpdate("waste", w); save(); refresh();
      }));
    }
    form.querySelector("[data-save]").addEventListener("click", () => {
      const v = readForm(form, fields);
      if (!v) return;
      const c = classOf(v.stream), row = { id: uid("w"), ...v, class: c.class };
      if (isHazWaste(row) && !v.licence) return formError(form, "This is hazardous waste. Enter the carrier's licence number: handing it to an unlicensed carrier can make you liable.", get("licence"));
      if (v.expiry && v.expiry < v.date) return formError(form, "The carrier's licence had expired on that date. Use a licensed carrier.", get("expiry"));
      addRow("waste", row);
      get("kg").value = ""; get("route").value = ""; get("note").value = ""; refresh();
    });
    hint(); refresh();
  }

  /* ---- Quality ---- */
  function renderQuality(main) {
    tabbedSection(main, "quality", T().quality, "Catch a problem once, find out why it happened, and prove it has not come back.", [
      { id: "problems", label: "Quality problems", render: ncrPanel },
      { id: "control", label: "Process control", render: spcPanel }
    ]);
  }

  // Linked by a shared reference: local ids differ from one device to the next.
  const ncrAction = (n) => state.actions.find(a => a.ref === n.ref);

  function ncrPanel(panel) {
    const fields = [
      { k: "client", label: "Site", type: "site", req: true },
      { k: "item", label: "What is wrong", req: true, ph: "e.g. Blocks from batch 14 are cracked" },
      { k: "stage", label: "Where it was found", type: "select", options: ["Incoming material", "During the work", "Final check", "By the customer", "Paperwork"], req: true },
      { k: "severity", label: "How serious", type: "select", options: ["Minor", "Major", "Critical"], req: true },
      { k: "date", label: "Date found", type: "date", value: today(), req: true },
      { k: "qty", label: "How many affected", type: "number", min: 0 },
      { k: "fate", label: "What happens to them", type: "select", options: ["Hold until decided", "Rework", "Scrap", "Return to supplier", "Accept, with the client's agreement"], req: true },
      { k: "cost", label: "Cost so far", type: "number", min: 0 }
    ];
    panel.innerHTML = `<div data-alert aria-live="polite"></div><div data-stats></div><div class="card" data-form><h3>Report a quality problem</h3>${formHtml(fields)}
      <button class="btn btn-primary" data-save>Save problem</button></div><div data-open></div><div data-list></div>`;
    const form = panel.querySelector("[data-form]");
    const SEV = { Minor: "warning", Major: "serious", Critical: "critical" };

    function investigate(n) {
      const why = n.whys || [], act = ncrAction(n);
      return `<details class="card ncr" data-ncr="${esc(n.id)}"><summary><strong>${esc(n.item)}</strong> ${statusBadge(n.severity, SEV[n.severity])} ${n.cause ? statusBadge("Cause found", "good") : statusBadge("Cause not found", "warning")}
          <small>${esc(n.client)}, ${esc(n.date)}. ${esc(n.stage)}</small></summary>
        <p class="muted">Ask why five times. Stop when the answer is something you can change, not a person's name.</p>
        ${[0, 1, 2, 3, 4].map(i => `<label>${i + 1}. ${i ? "And why was that?" : "Why did it happen?"}<input type="text" data-why value="${esc(why[i] || "")}" /></label>`).join("")}
        <label>So the real cause is<input type="text" data-cause value="${esc(n.cause || "")}" /></label>
        ${act ? `<p>Fix: ${esc(act.title)} ${statusBadge(esc(act.status), act.status === "Closed" ? "good" : "warning")} <a href="#/actions">Open actions</a></p>`
          : `<div class="field-grid entry-form"><label>What will stop it coming back<input type="text" data-fix /></label><label>Who<input type="text" data-who /></label><label>By when<input type="date" data-by value="${addDays(today(), 14)}" /></label></div>`}
        <p class="calc-invalid" role="alert" data-error hidden></p>
        <button class="btn btn-primary btn-sm" data-keep>Save</button> ${act && act.status === "Closed" && n.cause ? `<button class="btn btn-sm" data-done>The fix worked: close this problem</button>` : ""}</details>`;
    }

    function refresh(openId) {
      const all = state.ncrs, open = all.filter(n => n.status !== "Closed"), cost = all.reduce((s, n) => s + (n.cost || 0), 0);
      const back = VerdaEHSQ.repeats(all, today());
      panel.querySelector("[data-alert]").innerHTML = back.length ? `<div class="card clash"><h3>The same kind of problem keeps coming back</h3><ul>${back.map(r => `<li>${esc(r.client)}: ${r.count} problems in 90 days, all found at "${esc(r.stage)}". Look for one shared cause.</li>`).join("")}</ul></div>` : "";
      panel.querySelector("[data-stats]").innerHTML = all.length ? `<div class="grid grid-3">${statCard("quality", "Open problems", open.length, `${all.length} reported in total`, !!open.length)}
        ${statCard("quality", "Cause not found", open.filter(n => !n.cause).length, "Aim to know the cause within 14 days")}
        ${statCard("quality", "Cost of poor quality", fmtNum(cost), "In the currency you entered")}</div>` : "";
      const box = panel.querySelector("[data-open]");
      box.innerHTML = open.length ? `<h3 class="calc-group">Find the cause</h3>${open.slice().reverse().map(investigate).join("")}` : "";
      box.querySelectorAll("[data-ncr]").forEach(el => {
        const n = state.ncrs.find(x => x.id === el.dataset.ncr), val = (sel) => { const i = el.querySelector(sel); return i ? i.value.trim() : ""; };
        el.open = n.id === openId;
        el.querySelector("[data-keep]").addEventListener("click", () => {
          const fix = val("[data-fix]"), cause = val("[data-cause]");
          if (fix && !cause) return formError(el, "Name the cause first, so the fix is aimed at it.", el.querySelector("[data-cause]"));
          Object.assign(n, { whys: [...el.querySelectorAll("[data-why]")].map(i => i.value.trim()), cause });
          if (fix) raiseAction(fix, "Quality problem", n.client, val("[data-by]") || addDays(today(), 14), n.severity === "Minor" ? "Medium" : "High", { ref: n.ref, owner: val("[data-who]") });
          queueUpdate("ncrs", n); save(); refresh(n.id);
        });
        const done = el.querySelector("[data-done]");
        if (done) done.addEventListener("click", () => { n.status = "Closed"; n.closed = today(); queueUpdate("ncrs", n); save(); refresh(); });
      });
      registerTable(panel.querySelector("[data-list]"), { list: "ncrs", title: "Problem register", empty: "No problems reported yet.", label: n => n.item, after: () => refresh(),
        columns: [["Date", n => n.date], ["Problem", n => n.item], ["Site", n => n.client], ["Found", n => n.stage], ["Serious", n => n.severity, n => statusBadge(n.severity, SEV[n.severity])], ["Affected", n => n.qty], ["Decision", n => n.fate], ["Cost", n => n.cost], ["Cause", n => n.cause], ["Status", n => n.status]] });
    }
    form.querySelector("[data-save]").addEventListener("click", () => {
      const v = readForm(form, fields);
      if (!v) return;
      const row = addRow("ncrs", { id: uid("ncr"), ref: uid("q") + Date.now().toString(36), ...v, status: "Open", whys: [], cause: "" });
      ["item", "qty", "cost"].forEach(k => { form.querySelector(`[data-f="${k}"]`).value = ""; });
      refresh(row.id);
    });
    refresh();
  }

  function spcPanel(panel) {
    const E = VerdaEHSQ;
    const fields = [
      { k: "client", label: "Site", type: "site", req: true },
      { k: "name", label: "What you measure", req: true, ph: "e.g. Bag weight, cube strength" },
      { k: "unit", label: "Unit", req: true, ph: "e.g. kg" },
      { k: "lsl", label: "Lowest acceptable", type: "number" },
      { k: "usl", label: "Highest acceptable", type: "number" },
      { k: "date", label: "Date", type: "date", value: today(), req: true },
      { k: "values", label: "Measurements in the order they were taken", type: "area", rows: 3, req: true, ph: "50.1 50.3 49.8 50.0 50.2 (paste a column from a spreadsheet)" }
    ];
    panel.innerHTML = `<div data-charts></div><div class="card" data-form><h3>Add measurements</h3><p class="muted">Verda draws a control chart, tells normal variation from a real change, and says whether the process can meet the specification. It needs 5 measurements to start and about 20 to be sure.</p>
      ${formHtml(fields)}<button class="btn btn-primary" data-save>Save measurements</button></div><div data-list></div>`;
    const form = panel.querySelector("[data-form]"), get = (k) => form.querySelector(`[data-f="${k}"]`);
    const series = () => {
      const by = new Map();
      state.measurements.forEach((m, i) => { const k = `${m.client}|${m.name.toLowerCase()}|${m.unit.toLowerCase()}`; if (!by.has(k)) by.set(k, []); by.get(k).push({ m, i }); });
      return [...by.values()].map(rows => {
        const sorted = rows.sort((a, b) => a.m.date < b.m.date ? -1 : a.m.date > b.m.date ? 1 : a.i - b.i).map(x => x.m), last = sorted[sorted.length - 1];
        return { ...last, values: sorted.flatMap(m => m.values).slice(-60) };
      });
    };
    const recall = () => { const s = series().find(x => x.client === get("client").value && x.name.toLowerCase() === get("name").value.trim().toLowerCase()); if (s) { get("unit").value = s.unit; get("lsl").value = s.lsl ?? ""; get("usl").value = s.usl ?? ""; } };
    ["client", "name"].forEach(k => get(k).addEventListener("change", recall));

    function verdict(r) {
      const stable = !r.flags.size, out = [];
      if (stable) out.push(["Stable: only normal variation", "good", "Do not adjust the process because of a single high or low result. That usually makes it worse."]);
      else { const [i, why] = [...r.flags.entries()].sort((a, b) => a[0] - b[0])[0]; out.push(["Something changed", "critical", `First sign at measurement ${i + 1}: ${why}. Ask what was different then: material, machine, person, method or weather.`]); }
      if (r.cpk === null) return out;
      const cap = `Cpk ${r.cpk.toFixed(2)}`;
      if (!stable) out.push([cap, "warning", "Capability means little until the process is stable. Fix the change first."]);
      else if (r.cpk >= 1.33) out.push([`${cap}: comfortably within specification`, "good", ""]);
      else if (r.cpk >= 1) out.push([`${cap}: only just capable`, "warning", "A small drift will produce rejects. Centre the process or reduce the variation."]);
      else out.push([`${cap}: cannot reliably meet the specification`, "critical", "Rejects are to be expected, even with nobody making a mistake. The process itself has to change."]);
      if (r.n < 20) out.push([`${r.n} measurements`, "neutral", "This is an early view. Confirm it when you have about 20."]);
      return out;
    }
    function refresh() {
      const box = panel.querySelector("[data-charts]");
      box.innerHTML = series().map(s => {
        const r = E.spc(s.values, s.lsl, s.usl);
        if (!r) return `<div class="card"><h3>${esc(s.name)}, ${esc(s.client)}</h3><p class="muted">${plural(s.values.length, "measurement")} so far. Add ${5 - s.values.length} more to draw the chart.</p></div>`;
        const v = verdict(r);
        return `<div class="card"><h3>${esc(s.name)} (${esc(s.unit)}), ${esc(s.client)}</h3>
          ${lineChart(s.values, [{ v: r.mean, label: "Average", kind: "mean" }, { v: r.ucl, label: "Upper", kind: "control" }, { v: r.lcl, label: "Lower", kind: "control" },
            ...(s.usl !== null ? [{ v: s.usl, label: "Spec max", kind: "limit" }] : []), ...(s.lsl !== null ? [{ v: s.lsl, label: "Spec min", kind: "limit" }] : [])], new Set(r.flags.keys()), `Control chart for ${s.name}: ${r.n} measurements. ${v[0][0]}.`)}
          <ul class="verdicts">${v.map(([label, status, text]) => `<li>${statusBadge(esc(label), status)} ${esc(text)}</li>`).join("")}${r.outOfSpec ? `<li>${statusBadge(`${r.outOfSpec} of ${r.n} outside specification`, "critical")}</li>` : ""}</ul></div>`;
      }).join("");
      registerTable(panel.querySelector("[data-list]"), { list: "measurements", title: "Measurements", empty: "No measurements yet.", label: m => `${m.name}, ${m.date}`, after: refresh,
        columns: [["Date", m => m.date], ["Measured", m => m.name], ["Unit", m => m.unit], ["Site", m => m.client], ["Lowest acceptable", m => m.lsl], ["Highest acceptable", m => m.usl], ["Values", m => m.values.join(" ")]] });
    }
    form.querySelector("[data-save]").addEventListener("click", () => {
      const v = readForm(form, fields);
      if (!v) return;
      if (v.lsl !== null && v.usl !== null && v.lsl >= v.usl) return formError(form, "The lowest acceptable must be below the highest.", get("lsl"));
      const parts = v.values.split(/[\s;]+/).filter(Boolean), values = parts.map(Number), bad = parts.find((p, i) => !Number.isFinite(values[i]));
      if (bad !== undefined) return formError(form, `"${bad}" is not a number. Put a space or a new line between measurements, and use a point for decimals.`, get("values"));
      addRow("measurements", { id: uid("ms"), client: v.client, name: v.name, unit: v.unit, lsl: v.lsl, usl: v.usl, date: v.date, values });
      get("values").value = ""; refresh();
    });
    refresh();
  }

  /* ============================ RESOURCES HUB ============================ */
  function renderResources(main) {
    main.appendChild(h(`
      <section>
        <h1>Resources Hub</h1>
        <div class="tabs">
          <button class="tab-btn active" data-tab="demo">Demo</button>
          <button class="tab-btn" data-tab="qhse">QHSE Library</button>
          <button class="tab-btn" data-tab="events">Events & Webinars</button>
          <button class="tab-btn" data-tab="community">Community</button>
        </div>
        <div id="res-panel"></div>
      </section>
    `));
    const panel = main.querySelector("#res-panel");
    function demoPanel() {
      panel.innerHTML = `<div class="card"><h3>Product walkthrough</h3>
        <ol class="checklist">
          <li>Sign up free and land on your Dashboard.</li>
          <li>Add your first client under Clients & Compliance Care Plans.</li>
          <li>Build a report in Verda Reporting — toggle only the segments you need.</li>
          <li>Run an Auto EHS Audit against the right industry checklist.</li>
          <li>Draft a ToR/ESIA using the structured input, then submit for processing.</li>
        </ol>
        <p class="muted">Want a live walkthrough with your team? Request one below.</p>
        <label>Your email<input id="demo-email" type="email" /></label>
        <button class="btn btn-primary" id="demo-request">Request a live demo</button></div>`;
      panel.querySelector("#demo-request").addEventListener("click", () => {
        const email = panel.querySelector("#demo-email").value.trim();
        if (!email) { alert("Enter an email."); return; }
        alert(`Thanks — demo request noted for ${email}. Connect this button to your CRM/email backend to route it automatically.`);
      });
    }
    function qhsePanel() {
      const items = ["ISO 45001 — Occupational Health & Safety Management Systems", "ISO 14001 — Environmental Management Systems", "ISO 9001 — Quality Management Systems",
        "NEMA (Uganda) Environmental Impact Assessment Regulations", "IFC Performance Standards on Environmental & Social Sustainability", "OSHA General Industry Standards (reference)"];
      panel.innerHTML = `<p class="muted">Reference standards worth knowing — search the issuing body's official site for the current published version.</p>
        <ul class="checklist">${items.map(i => `<li>${i}</li>`).join("")}</ul>`;
    }
    function eventsPanel() {
      panel.innerHTML = `<div class="card"><h3>Add an event</h3>
        <div class="form-row"><input id="ev-title" placeholder="Title" /><input id="ev-date" type="date" /><input id="ev-desc" placeholder="Description" />
        <button class="btn btn-primary" id="ev-add">Add</button></div></div>
        <div class="grid grid-2" id="ev-list"></div>`;
      function refresh() {
        panel.querySelector("#ev-list").innerHTML = state.events.map(e => card(esc(e.title), `<p>${esc(e.desc)}</p><p class="muted small">${esc(e.date)}</p>`)).join("")
          || `<p class="muted">No events yet — add the first one above.</p>`;
      }
      refresh();
      panel.querySelector("#ev-add").addEventListener("click", () => {
        const titleEl = panel.querySelector("#ev-title");
        const title = titleEl.value.trim();
        if (!title) { alert("Give the event a title."); titleEl.focus(); return; }
        state.events.push({ id: uid("ev"), title, date: panel.querySelector("#ev-date").value || "TBD", desc: panel.querySelector("#ev-desc").value });
        save(); refresh();
        titleEl.value = ""; panel.querySelector("#ev-date").value = ""; panel.querySelector("#ev-desc").value = "";
        titleEl.focus();
      });
    }
    function communityPanel() {
      panel.innerHTML = `<div class="card"><h3>Post to the community</h3>
        <textarea id="cm-text" placeholder="Ask a question or share a tip..."></textarea>
        <button class="btn btn-primary" id="cm-post">Post</button></div>
        <div id="cm-list"></div>`;
      function refresh() {
        panel.querySelector("#cm-list").innerHTML = state.forumPosts.slice().reverse().map(p =>
          card(esc(p.author), `<p>${esc(p.text)}</p><p class="muted small">${esc(p.date.slice(0,10))}</p>`)).join("")
          || `<p class="muted">Nothing posted yet — start the first thread above.</p>`;
      }
      refresh();
      panel.querySelector("#cm-post").addEventListener("click", () => {
        const textEl = panel.querySelector("#cm-text");
        const text = textEl.value.trim();
        if (!text) { alert("Write something before posting."); textEl.focus(); return; }
        state.forumPosts.push({ id: uid("post"), author: state.user ? state.user.name : "Guest", text, date: new Date().toISOString() });
        save(); refresh();
        textEl.value = "";
      });
    }
    demoPanel();
    main.querySelectorAll(".tab-btn").forEach(btn => btn.addEventListener("click", () => {
      main.querySelectorAll(".tab-btn").forEach(b => b.classList.remove("active"));
      btn.classList.add("active");
      ({ demo: demoPanel, qhse: qhsePanel, events: eventsPanel, community: communityPanel })[btn.dataset.tab]();
    }));
  }

  /* ============================ SUPPLIES & HIRE ============================ */
  function renderSupplies(main) {
    main.appendChild(h(`
      <section>
        <h1>Supplies & Hire</h1>
        <p class="muted small">Categories follow the standard PPE classification used industry-wide (as organised by suppliers such as Honeywell, DuPont, MSA Safety and SafeSourceDirect). No branded products or pricing are reproduced — this is your own inventory to manage.</p>
        <div class="grid grid-2" id="supply-list"></div>
        <div class="card">
          <h3>Add an item to a category</h3>
          <div class="form-row">
            <select id="sp-cat">${state.supplies.map(c => `<option>${esc(c.category)}</option>`).join("")}<option value="Uncategorised">Uncategorised</option></select>
            <input id="sp-item" placeholder="Item name" />
            <button class="btn btn-primary" id="sp-add">Add</button>
          </div>
        </div>
      </section>
    `));
    function refresh() {
      main.querySelector("#supply-list").innerHTML = state.supplies.map(c => card(esc(c.category),
        c.items.length
          ? `<ul class="checklist">${c.items.map(i =>
              `<li class="row-line"><span>${esc(i)}</span><button class="btn btn-ghost btn-sm" data-sp-del="${esc(i)}" data-sp-cat="${esc(c.category)}">Remove</button></li>`).join("")}</ul>`
          : `<p class="muted small">Nothing listed yet — add the first item below.</p>`)).join("")
        || `<p class="muted">No categories yet. Add an item below and the category is created with it.</p>`;
    }
    refresh();
    main.querySelector("#sp-add").addEventListener("click", () => {
      const input = main.querySelector("#sp-item");
      const item = input.value.trim();
      if (!item) { alert("Type the item name first."); input.focus(); return; }
      const wanted = main.querySelector("#sp-cat").value;
      let cat = state.supplies.find(c => c.category === wanted);
      // The category list is seed data, but a cleared store or a hand-edited
      // one can leave it empty. Create the category rather than throwing on
      // a push into nothing.
      if (!cat) {
        cat = { category: wanted || "Uncategorised", items: [] };
        state.supplies.push(cat);
      }
      if (cat.items.some(i => i.toLowerCase() === item.toLowerCase())) {
        alert(`"${item}" is already listed under ${cat.category}.`);
        return;
      }
      cat.items.push(item);
      save(); refresh();
      input.value = "";
      input.focus();
    });
    main.querySelector("#supply-list").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-sp-del]");
      if (!btn) return;
      const cat = state.supplies.find(c => c.category === btn.dataset.spCat);
      if (!cat) return;
      const item = btn.dataset.spDel;
      if (!confirm(`Remove "${item}" from ${cat.category}?`)) return;
      cat.items = cat.items.filter(i => i !== item);
      save(); refresh();
    });
  }

  /* ============================ IEC MATERIALS ============================ */
  function renderIec(main) {
    const CATEGORY_ILLUS = { Health: "health", Safety: "safety", Social: "people", Environment: "environment" };
    const categories = [...new Set(VERDA_SEED.iecMaterials.map(m => m.category))];
    main.appendChild(h(`
      <section>
        <h1>Free IEC Materials</h1>
        <p class="muted">Information, Education & Communication materials across Health, Safety, Social and Environment — free to download and print.</p>
        ${categories.map(cat => `
          <div class="card">
            <div class="iec-cat-header">
              ${illustration(CATEGORY_ILLUS[cat] || "environment", "iec-cat-illus")}
              <h3>${cat}</h3>
            </div>
            <div class="grid grid-2" id="iec-list-${cat}"></div>
          </div>`).join("")}
      </section>
    `));
    categories.forEach(cat => {
      const items = VERDA_SEED.iecMaterials.map((m, i) => ({ ...m, i })).filter(m => m.category === cat);
      main.querySelector(`#iec-list-${cat}`).innerHTML = items.map(m =>
        card(m.title, `<button class="btn" data-iec="${m.i}">Download</button>`)
      ).join("");
    });
    main.querySelectorAll("[data-iec]").forEach(btn => btn.addEventListener("click", () => {
      const m = VERDA_SEED.iecMaterials[parseInt(btn.dataset.iec, 10)];
      downloadText(m.title.replace(/\s+/g, "_") + ".txt", m.body);
    }));
  }

  /* ============================ SOLUTIONS ============================ */
  function renderSolutions(main) {
    main.appendChild(h(`
      <section>
        <h1>Solutions</h1>
        <div class="tabs">
          <button class="tab-btn active" data-tab="need">By business need</button>
          <button class="tab-btn" data-tab="industry">By industry</button>
          <button class="tab-btn" data-tab="role">By role</button>
        </div>
        <div class="grid grid-3" id="sol-panel"></div>
      </section>
    `));
    const panel = main.querySelector("#sol-panel");
    function sectionLink(id) {
      const section = SECTIONS.find(s => s.id === id);
      if (!section) return "";
      return `<a class="btn btn-ghost btn-sm" href="#/${id}">${icon(id)}<span>${section.label()}</span></a>`;
    }
    function fill(list) {
      panel.className = "grid grid-2";
      panel.innerHTML = list.map(x => card(x.name,
        `<p class="muted">${x.blurb}</p><div class="solution-links">${x.sections.map(sectionLink).join("")}</div>`
      )).join("");
    }
    fill(VERDA_SEED.solutionsByNeed);
    main.querySelectorAll(".tab-btn").forEach(btn => btn.addEventListener("click", () => {
      main.querySelectorAll(".tab-btn").forEach(b => b.classList.remove("active"));
      btn.classList.add("active");
      fill({ need: VERDA_SEED.solutionsByNeed, industry: VERDA_SEED.solutionsByIndustry, role: VERDA_SEED.solutionsByRole }[btn.dataset.tab]);
    }));
  }

  /* ============================ INCIDENTS ============================ */
  function renderIncidents(main) {
    const S = VERDA_SEED;
    main.appendChild(h(`
      <section>
        <h1>Incidents</h1>
        <p class="muted">Report and investigate incidents and near-misses. Raise a corrective action straight from any record.</p>
        <div class="card">
          <h3>Report an incident</h3>
          <div class="form-row">
            <label>Date<input id="inc-date" type="date" value="${today()}" /></label>
            <label>Site / client<select id="inc-client">${clientOptions()}</select></label>
            <label>Type<select id="inc-type">${S.incidentTypes.map(t => `<option>${t}</option>`).join("")}</select></label>
            <label>Severity<select id="inc-sev">${S.incidentSeverities.map(t => `<option>${t}</option>`).join("")}</select></label>
          </div>
          <div class="form-row">
            <label>Classification
              <select id="inc-class">${S.injuryClassifications.map(c =>
                `<option value="${esc(c.code)}" ${c.code === "NM" ? "selected" : ""}>${esc(c.label)}</option>`).join("")}</select></label>
            <label>Who they work for
              <select id="inc-employer-type">${S.employerTypes.map(t => `<option>${esc(t)}</option>`).join("")}</select></label>
            <label>Employer name<input id="inc-employer" placeholder="Sub-contractor or company name" /></label>
            <label>Days lost<input id="inc-days" type="number" min="0" value="0" /></label>
          </div>
          <p class="muted small" id="inc-class-help"></p>
          <label>What happened<textarea id="inc-desc" placeholder="Describe the event, who was involved, and the immediate action taken..."></textarea></label>
          <div class="form-row">
            <label>Immediate cause
              <select id="inc-cause-i"><option value="">— not yet determined —</option>${S.causeTaxonomy.immediate.map(c => `<option>${esc(c)}</option>`).join("")}</select></label>
            <label>Underlying cause
              <select id="inc-cause-u"><option value="">— not yet determined —</option>${S.causeTaxonomy.underlying.map(c => `<option>${esc(c)}</option>`).join("")}</select></label>
          </div>
          <button class="btn btn-primary" id="inc-add">${icon("incidents")}<span>Log incident</span></button>
        </div>
        <div class="card">
          <h3>Incident register</h3>
          <div class="table-scroll"><table class="table"><thead><tr><th>Date</th><th>Site</th><th>Type</th><th>Class</th><th>Employer</th><th>Days lost</th><th>Severity</th><th>Status</th><th></th><th></th></tr></thead>
          <tbody id="inc-rows"></tbody></table></div>
        </div>
      </section>`));

    const SEV_STATUS = { Low: "good", Medium: "warning", High: "serious", Critical: "critical" };
    function refresh() {
      main.querySelector("#inc-rows").innerHTML = state.incidents.slice().reverse().map(i => `
        <tr data-vdel-id="${esc(i.id)}">
          <td>${esc(i.date)}</td><td>${esc(i.client)}</td><td>${esc(i.type)}</td>
          <td>${esc(i.classification || "—")}</td>
          <td>${esc(i.employer || i.employerType || "—")}</td>
          <td>${esc(String(i.daysLost || 0))}</td>
          <td>${statusBadge(i.severity, SEV_STATUS[i.severity])}</td>
          <td><select class="inc-status" data-id="${i.id}">${S.incidentStatuses.map(s => `<option ${s === i.status ? "selected" : ""}>${s}</option>`).join("")}</select></td>
          <td><button class="btn btn-ghost btn-sm" data-raise="${i.id}">Raise action</button></td>
          <td class="row-actions">${removeBtn(i.type + " at " + i.client)}</td>
        </tr>`).join("") || `<tr><td colspan="10" class="muted">No incidents logged yet.</td></tr>`;
      wireRemove(main, "incidents", i => `the ${i.type} logged at ${i.client} on ${i.date}`, refresh);

      main.querySelectorAll(".inc-status").forEach(sel => sel.addEventListener("change", () => {
        const inc = state.incidents.find(x => x.id === sel.dataset.id);
        inc.status = sel.value; queueUpdate("incidents", inc); save();
      }));
      main.querySelectorAll("[data-raise]").forEach(btn => btn.addEventListener("click", () => {
        const inc = state.incidents.find(x => x.id === btn.dataset.raise);
        state.actions.push({
          id: uid("act"), title: `Corrective action: ${inc.type} at ${inc.client}`,
          source: "Incident", owner: "", due: addMonths(today(), 1),
          priority: inc.severity === "Critical" || inc.severity === "High" ? "High" : "Medium",
          status: "Open", created: today()
        });
        save();
        alert("Corrective action raised — see Actions (CAPA).");
      }));
    }
    refresh();

    main.querySelector("#inc-client").addEventListener("change", (e) => setCurrentClient(e.target.value));
    main.querySelector("#inc-add").addEventListener("click", () => {
      const desc = main.querySelector("#inc-desc").value.trim();
      if (!desc) { alert("Describe what happened."); return; }
      if (!requireClient(main, "inc-client")) return;
      state.incidents.push({
        id: uid("inc"), date: main.querySelector("#inc-date").value || today(),
        client: main.querySelector("#inc-client").value, type: main.querySelector("#inc-type").value,
        severity: main.querySelector("#inc-sev").value, desc, status: "Open",
        classification: main.querySelector("#inc-class").value,
        employerType: main.querySelector("#inc-employer-type").value,
        employer: main.querySelector("#inc-employer").value.trim(),
        daysLost: Number(main.querySelector("#inc-days").value) || 0,
        causeImmediate: main.querySelector("#inc-cause-i").value,
        causeUnderlying: main.querySelector("#inc-cause-u").value
      });
      queuePush("incidents", state.incidents[state.incidents.length - 1]);
      save();
      main.querySelector("#inc-desc").value = "";
      main.querySelector("#inc-employer").value = "";
      main.querySelector("#inc-days").value = "0";
      refresh();
    });

    // Say what the chosen classification means and which rates it feeds —
    // classification is the single field that decides every safety KPI.
    function classHelp() {
      const c = VERDA_SEED.injuryClassifications.find(x => x.code === main.querySelector("#inc-class").value);
      const rates = { ltifr: "LTIFR", trifr: "TRIFR", aifr: "AIFR", nearmiss: "near-miss rate" };
      const feeds = c.counts.map(k => rates[k]).filter(Boolean);
      main.querySelector("#inc-class-help").textContent =
        `${c.desc} ${feeds.length ? "Counts toward: " + feeds.join(", ") + "." : "Counts toward no injury frequency rate."}`;
    }
    classHelp();
    main.querySelector("#inc-class").addEventListener("change", classHelp);

    // Sub-contractor picker: employer name suggests from the register.
    const empList = main.querySelector("#inc-employer");
    empList.setAttribute("list", "inc-employer-options");
    empList.insertAdjacentHTML("afterend",
      `<datalist id="inc-employer-options">${state.subcontractors.map(sc => `<option value="${esc(sc.name)}"></option>`).join("")}</datalist>`);
  }

  /* ============================ RISK REGISTER ============================ */
  function renderRisk(main) {
    const S = VERDA_SEED;
    main.appendChild(h(`
      <section>
        <h1>Risk Register</h1>
        <p class="muted">Score hazards on a 5×5 likelihood × severity matrix. Verda bands the score and tracks controls and ownership.</p>
        <div class="card">
          <h3>Add a hazard</h3>
          <div class="form-row">
            <label>Hazard category
              <select id="risk-cat"><option value="">— all categories —</option>${
                [...new Set(S.hazardLibrary.map(hz => hz.category))].map(c => `<option>${esc(c)}</option>`).join("")}</select></label>
            <label>Pick from the hazard library
              <select id="risk-lib"><option value="">— choose, or type your own below —</option></select></label>
          </div>
          <div class="form-row">
            <label>Hazard<input id="risk-hazard" placeholder="e.g. Unguarded conveyor drive" /></label>
            <label>Area / activity<input id="risk-area" placeholder="e.g. Packing line" /></label>
            <label>Likelihood<select id="risk-l">${S.riskLikelihood.map((l, i) => `<option value="${i + 1}">${i + 1} — ${l}</option>`).join("")}</select></label>
            <label>Severity<select id="risk-s">${S.riskSeverity.map((l, i) => `<option value="${i + 1}">${i + 1} — ${l}</option>`).join("")}</select></label>
          </div>
          <div class="form-row">
            <label>Existing controls<input id="risk-controls" placeholder="e.g. Fixed guard, LOTO procedure" /></label>
            <label>Owner<input id="risk-owner" placeholder="Who owns this risk" /></label>
          </div>
          <div id="risk-look" class="form-look"></div>
          <button class="btn btn-primary" id="risk-add">${icon("risk")}<span>Add to register</span></button>
        </div>
        <div class="grid grid-2">
          <div class="card"><h3>Risk matrix</h3><div id="risk-matrix"></div>
            <p class="muted small">Likelihood (rows) × Severity (columns). Cell numbers are hazards currently at that score.</p></div>
          <div class="card"><h3>Profile</h3><div id="risk-profile"></div></div>
        </div>
        <div class="card">
          <h3>Register</h3>
          <div class="table-scroll"><table class="table"><thead><tr><th>Hazard</th><th>Area</th><th>Score</th><th>Band</th><th>Controls</th><th>Owner</th><th></th></tr></thead>
          <tbody id="risk-rows"></tbody></table></div>
        </div>
      </section>`));

    /* The hazard library fills in the hazard and its normally-expected
       controls, so a register starts from known practice rather than a blank
       box. Both fields stay editable — the library is a starting point. */
    const libSel = main.querySelector("#risk-lib");
    const catSel = main.querySelector("#risk-cat");
    function fillLib() {
      const cat = catSel.value;
      const list = S.hazardLibrary.filter(hz => !cat || hz.category === cat);
      libSel.innerHTML = `<option value="">— choose, or type your own below —</option>` +
        list.map((hz, i) => `<option value="${S.hazardLibrary.indexOf(hz)}">${esc(hz.hazard)}</option>`).join("");
    }
    fillLib();
    catSel.addEventListener("change", fillLib);
    libSel.addEventListener("change", () => {
      const hz = S.hazardLibrary[Number(libSel.value)];
      if (!hz) return;
      main.querySelector("#risk-hazard").value = hz.hazard;
      main.querySelector("#risk-controls").value = hz.controls;
    });

    function refresh() {
      // matrix
      let m = `<table class="risk-matrix"><thead><tr><th></th>${S.riskSeverity.map((s, i) => `<th>${i + 1}</th>`).join("")}</tr></thead><tbody>`;
      for (let l = 5; l >= 1; l--) {
        m += `<tr><th>${l}</th>`;
        for (let s = 1; s <= 5; s++) {
          const band = riskBandFor(l * s);
          const count = state.risks.filter(r => r.likelihood === l && r.severity === s).length;
          m += `<td class="risk-cell risk-${band.status}" title="${band.label} — score ${l * s}">${count || ""}</td>`;
        }
        m += `</tr>`;
      }
      m += `</tbody></table>`;
      main.querySelector("#risk-matrix").innerHTML = m;

      // profile chart
      const rows = S.riskBands.map(b => ({
        label: b.label,
        value: state.risks.filter(r => riskBandFor(r.likelihood * r.severity).label === b.label).length,
        color: `var(--chart-${b.status})`
      }));
      main.querySelector("#risk-profile").innerHTML = barChart(rows, "Hazards by risk band");

      main.querySelector("#risk-rows").innerHTML = state.risks.slice().reverse().map(r => {
        const score = r.likelihood * r.severity, band = riskBandFor(score);
        return `<tr data-vdel-id="${esc(r.id)}"><td>${esc(r.hazard)}</td><td>${esc(r.area)}</td><td>${score}</td>
          <td>${statusBadge(band.label, band.status)}</td><td>${esc(r.controls) || "—"}</td><td>${esc(r.owner) || "—"}</td>
          <td class="row-actions">${removeBtn(r.hazard)}</td></tr>`;
      }).join("") || `<tr><td colspan="7" class="muted">No hazards recorded yet.</td></tr>`;
      wireRemove(main, "risks", r => `"${r.hazard}" from the register`, refresh);
    }
    refresh();

    const seen = () => { main.querySelector("#risk-look").innerHTML = VerdaVisuals.risk(Number(main.querySelector("#risk-l").value), Number(main.querySelector("#risk-s").value), riskBandFor); };
    ["#risk-l", "#risk-s"].forEach(q => main.querySelector(q).addEventListener("change", seen));
    seen();

    main.querySelector("#risk-add").addEventListener("click", () => {
      const hazard = main.querySelector("#risk-hazard").value.trim();
      if (!hazard) { alert("Name the hazard."); return; }
      state.risks.push({
        id: uid("risk"), hazard, area: main.querySelector("#risk-area").value,
        likelihood: parseInt(main.querySelector("#risk-l").value, 10),
        severity: parseInt(main.querySelector("#risk-s").value, 10),
        controls: main.querySelector("#risk-controls").value, owner: main.querySelector("#risk-owner").value
      });
      queuePush("risks", state.risks[state.risks.length - 1]);
      save();
      main.querySelector("#risk-hazard").value = ""; main.querySelector("#risk-area").value = "";
      refresh();
    });
  }

  /* ============================ ACTIONS (CAPA) ============================ */
  function renderActions(main) {
    const S = VERDA_SEED;
    main.appendChild(h(`
      <section>
        <h1>Actions (CAPA)</h1>
        <p class="muted">One tracker for every corrective and preventive action — whatever raised it. Overdue items are flagged automatically.</p>
        <div class="card invite"><div class="invite-text"><h2>Let Verda plan it</h2><p>Verda turns what is due into tasks with a person and a date. You approve each one.</p></div>
          <div class="modal-actions"><a class="btn btn-primary" href="#/assistant?tab=plan">Make a plan</a></div></div>
        <div data-reminders></div>
        <div class="card">
          <h3>Add an action</h3>
          <div class="form-row">
            <label>Action<input id="act-title" placeholder="e.g. Fit guard to conveyor drive" /></label>
            <label>Source<select id="act-source">${S.actionSources.map(s => `<option>${s}</option>`).join("")}</select></label>
            <label>Owner<input id="act-owner" list="act-team" placeholder="Assigned to" autocomplete="off" /><datalist id="act-team"></datalist></label>
            <label>Due<input id="act-due" type="date" value="${addMonths(today(), 1)}" /></label>
            ${syncable() ? `<label>Remind on<input id="act-remind" type="date" min="${today()}" /></label>` : ""}
            <label>Priority<select id="act-priority">${S.actionPriorities.map(p => `<option ${p === "Medium" ? "selected" : ""}>${p}</option>`).join("")}</select></label>
          </div>
          <button class="btn btn-primary" id="act-add">${icon("actions")}<span>Add action</span></button>
        </div>
        <div class="card">
          <h3>Action tracker</h3>
          <div class="table-scroll"><table class="table"><thead><tr><th>Action</th><th>Source</th><th>Owner</th><th>Due</th><th>Priority</th><th>Status</th><th></th></tr></thead>
          <tbody id="act-rows"></tbody></table></div>
        </div>
      </section>`));

    main.querySelector("[data-reminders]").replaceWith(reminderCard());
    let people = [];
    team().then(list => { people = list; const dl = main.querySelector("#act-team"); if (dl) dl.innerHTML = list.map(m => `<option value="${esc(m.name)}"></option>`).join(""); });
    // A name that belongs to exactly one person in the team is that person.
    const ownerIdFor = (name) => { const same = people.filter(m => m.name.toLowerCase() === name.trim().toLowerCase()); return same.length === 1 ? same[0].id : ""; };

    const PRI_STATUS = { Low: "good", Medium: "warning", High: "critical" };
    function refresh() {
      main.querySelector("#act-rows").innerHTML = state.actions.slice().reverse().map(a => {
        const overdue = a.status !== "Closed" && daysUntil(a.due) < 0;
        return `<tr class="${overdue ? "row-overdue" : ""}" data-vdel-id="${esc(a.id)}">
          <td>${esc(a.title)}</td><td>${esc(a.source)}</td><td>${esc(a.owner) || "—"}</td>
          <td>${esc(a.due) || "—"} ${overdue ? statusBadge("Overdue", "critical") : ""}${a.remindOn && a.status !== "Closed" && a.remindOn >= today() && syncable() ? `<br><small class="muted">Reminder ${esc(a.remindOn)}</small>` : ""}</td>
          <td>${statusBadge(a.priority, PRI_STATUS[a.priority])}</td>
          <td><select class="act-status" data-id="${a.id}">${S.actionStatuses.map(s => `<option ${s === a.status ? "selected" : ""}>${s}</option>`).join("")}</select></td>
          <td class="row-actions">${removeBtn(a.title)}</td>
        </tr>`;
      }).join("") || `<tr><td colspan="7" class="muted">No actions yet — raise one here or from an incident.</td></tr>`;
      wireRemove(main, "actions", a => `"${a.title}"`, refresh);

      main.querySelectorAll(".act-status").forEach(sel => sel.addEventListener("change", () => {
        const a = state.actions.find(x => x.id === sel.dataset.id);
        a.status = sel.value; queueUpdate("actions", a);
        save(); refresh();
      }));
    }
    refresh();

    main.querySelector("#act-add").addEventListener("click", () => {
      const title = main.querySelector("#act-title").value.trim();
      if (!title) { alert("Describe the action."); return; }
      const owner = main.querySelector("#act-owner").value, remind = main.querySelector("#act-remind");
      state.actions.push({
        id: uid("act"), title, source: main.querySelector("#act-source").value,
        owner, ownerId: ownerIdFor(owner), remindOn: remind ? remind.value : "", due: main.querySelector("#act-due").value,
        priority: main.querySelector("#act-priority").value, status: "Open", created: today()
      });
      queuePush("actions", state.actions[state.actions.length - 1]);
      save();
      main.querySelector("#act-title").value = ""; main.querySelector("#act-owner").value = "";
      if (remind) remind.value = "";
      refresh();
    });
  }

  /* ============================ TRAINING & COMPETENCY ============================ */
  function renderTraining(main) {
    const S = VERDA_SEED;
    main.appendChild(h(`
      <section>
        <h1>Training & Competency</h1>
        <p class="muted">Who is trained on what, and when it expires. Verda calculates the refresher date from each course's validity period.</p>
        <div class="card">
          <h3>Record training</h3>
          <div class="form-row">
            <label>Person<input id="tr-person" placeholder="Full name" /></label>
            <label>Site / client<select id="tr-client">${clientOptions()}</select></label>
            <label>Role<select id="tr-role">${S.jobRoles.map(r => `<option>${esc(r)}</option>`).join("")}</select></label>
            <label>Employer<select id="tr-employer-type">${S.employerTypes.map(t => `<option>${esc(t)}</option>`).join("")}</select></label>
          </div>
          <div class="form-row">
            <label>Employer name<input id="tr-employer" placeholder="Sub-contractor or company name" list="tr-employer-options" /></label>
            <label>Course
              <select id="tr-course">${[...new Set(S.trainingCatalogue.map(c => c.category))].map(cat =>
                `<optgroup label="${esc(cat)}">${S.trainingCatalogue.filter(c => c.category === cat).map(c =>
                  `<option value="${esc(c.name)}">${esc(c.name)} — ${c.validityMonths} mo</option>`).join("")}</optgroup>`).join("")}</select></label>
            <label>Completed<input id="tr-date" type="date" value="${today()}" /></label>
          </div>
          <p class="muted small" id="tr-course-help"></p>
          <datalist id="tr-employer-options">${state.subcontractors.map(sc => `<option value="${esc(sc.name)}"></option>`).join("")}</datalist>
          <button class="btn btn-primary" id="tr-add">${icon("training")}<span>Add record</span></button>
        </div>
        <div class="card">
          <h3>Competency matrix</h3>
          <div class="table-scroll"><table class="table"><thead><tr><th>Person</th><th>Site</th><th>Role</th><th>Employer</th><th>Course</th><th>Completed</th><th>Expires</th><th>Status</th><th></th></tr></thead>
          <tbody id="tr-rows"></tbody></table></div>
        </div>
      </section>`));

    function refresh() {
      main.querySelector("#tr-rows").innerHTML = state.training.slice().reverse().map(t => {
        const st = trainingStatus(t.expires);
        return `<tr data-vdel-id="${esc(t.id)}"><td>${esc(t.person)}</td><td>${esc(t.client)}</td><td>${esc(t.role || "—")}</td>
          <td>${esc(t.employer || t.employerType || "—")}</td><td>${esc(t.course)}</td>
          <td>${esc(t.completed)}</td><td>${esc(t.expires)}</td><td>${statusBadge(st.label, st.status)}</td>
          <td class="row-actions">${removeBtn(t.person + " — " + t.course)}</td></tr>`;
      }).join("") || emptyState("training", "No training recorded. Choose a course and Verda sets the refresher date from its validity period.", 9);
      wireRemove(main, "training", t => `${t.person}'s ${t.course} record`, refresh);
    }
    refresh();

    main.querySelector("#tr-client").addEventListener("change", (e) => setCurrentClient(e.target.value));
    main.querySelector("#tr-add").addEventListener("click", () => {
      const person = main.querySelector("#tr-person").value.trim();
      if (!person) { alert("Enter the person's name."); return; }
      if (!requireClient(main, "tr-client")) return;
      const courseName = main.querySelector("#tr-course").value;
      const course = S.trainingCatalogue.find(c => c.name === courseName);
      const completed = main.querySelector("#tr-date").value || today();
      state.training.push({
        id: uid("tr"), person, client: main.querySelector("#tr-client").value,
        role: main.querySelector("#tr-role").value,
        employerType: main.querySelector("#tr-employer-type").value,
        employer: main.querySelector("#tr-employer").value.trim(),
        course: courseName, completed, expires: addMonths(completed, course.validityMonths)
      });
      queuePush("training", state.training[state.training.length - 1]);
      save();
      main.querySelector("#tr-person").value = "";
      refresh();
    });

    // The refresher date is calculated, so say which validity period produced it.
    function courseHelp() {
      const c = S.trainingCatalogue.find(x => x.name === main.querySelector("#tr-course").value);
      main.querySelector("#tr-course-help").textContent = c
        ? `Valid for ${c.validityMonths} months — Verda sets the refresher date from the completion date. Typically required for: ${c.roles}.`
        : "";
    }
    courseHelp();
    main.querySelector("#tr-course").addEventListener("change", courseHelp);
  }

  /* ---- Platform (SaaS) revenue: what Verda earns its developers ---- */
  function renderPlatformRevenue(container) {
    const P = state.platformRevenue;
    const plans = VERDA_SEED.platformPlans;
    const priceOf = (id) => id === "enterprise" ? P.enterprisePrice : (plans.find(p => p.id === id) || {}).price || 0;
    const usd = (n) => `$${Math.round(n).toLocaleString()}`;

    const paidPlans = ["team", "business", "enterprise"];
    const rows = paidPlans.map(id => {
      const plan = plans.find(p => p.id === id);
      const subs = P.subscribers[id] || 0;
      const price = priceOf(id);
      return { id, name: plan.name, subs, price, mrr: subs * price };
    });
    const subscriptionMrr = rows.reduce((a, r) => a + r.mrr, 0);
    const payingAccounts = rows.reduce((a, r) => a + r.subs, 0);
    const creditMrr = payingAccounts * P.creditRevenuePerPayingAccount;
    const grossMrr = subscriptionMrr + creditMrr;
    const infraCost = payingAccounts * P.infraCostPerAccount;
    const netMrr = grossMrr - infraCost - P.monthlyBuildCost;
    const churnedPerMonth = payingAccounts * (P.monthlyChurnPct / 100);
    const arpa = payingAccounts > 0 ? grossMrr / payingAccounts : 0;
    // Lifetime = 1/churn rate (months); LTV = ARPA x lifetime, net of infra.
    const lifetimeMonths = P.monthlyChurnPct > 0 ? 100 / P.monthlyChurnPct : null;
    const ltv = lifetimeMonths ? (arpa - P.infraCostPerAccount) * lifetimeMonths : null;
    const accountsToBreakEven = (arpa - P.infraCostPerAccount) > 0
      ? Math.ceil(P.monthlyBuildCost / (arpa - P.infraCostPerAccount)) : null;

    container.innerHTML = `
      <div class="card notice-card">
        <strong>This models the product business, and it cannot start today.</strong>
        <p class="muted small">The server can take subscription payments, but until customers are paying this tab is a plan, not a forecast — the services tab is the revenue that is available now.</p>
      </div>
      <div class="card">
        <h3>Assumptions</h3>
        <div class="form-row">
          ${rows.map(r => `<label>${esc(r.name)} subscribers${r.id === "enterprise" ? "" : ` <span class="muted small">($${r.price}/mo)</span>`}
            <input class="pr-in" data-field="subs" data-plan="${esc(r.id)}" type="number" min="0" value="${r.subs}" /></label>`).join("")}
          <label>Enterprise price /mo<input class="pr-in" data-field="enterprisePrice" type="number" min="0" value="${P.enterprisePrice}" /></label>
        </div>
        <div class="form-row">
          <label>Monthly churn %<input class="pr-in" data-field="monthlyChurnPct" type="number" min="0" step="0.5" value="${P.monthlyChurnPct}" /></label>
          <label>Credit revenue / account /mo<input class="pr-in" data-field="creditRevenuePerPayingAccount" type="number" min="0" value="${P.creditRevenuePerPayingAccount}" /></label>
          <label>Infra cost / account /mo<input class="pr-in" data-field="infraCostPerAccount" type="number" min="0" value="${P.infraCostPerAccount}" /></label>
          <label>Build &amp; run cost /mo<input class="pr-in" data-field="monthlyBuildCost" type="number" min="0" value="${P.monthlyBuildCost}" /></label>
        </div>
      </div>
      <div class="grid grid-3">
        ${statCard("revenue", "Platform MRR", usd(grossMrr), `${payingAccounts} paying accounts · ${usd(subscriptionMrr)} subscriptions + ${usd(creditMrr)} credits.`)}
        ${statCard("analytics", "Annual run rate", usd(grossMrr * 12), "Gross, before costs.")}
        ${statCard("governance", "Net after costs", usd(netMrr), netMrr >= 0 ? "Covers infra and build cost." : "Does not yet cover infra and build cost.", netMrr < 0)}
      </div>
      <div class="grid grid-2">
        <div class="card"><h3>Unit economics</h3>
          <table class="table"><tbody>
            <tr><td>Average revenue per account</td><td>${usd(arpa)}/mo</td></tr>
            <tr><td>Infra cost per account</td><td>${usd(P.infraCostPerAccount)}/mo</td></tr>
            <tr><td>Expected account lifetime</td><td>${lifetimeMonths ? lifetimeMonths.toFixed(0) + " months" : "—"}</td></tr>
            <tr><td>Lifetime value per account</td><td>${ltv !== null ? usd(ltv) : "—"}</td></tr>
            <tr><td>Accounts lost per month at ${P.monthlyChurnPct}% churn</td><td>${churnedPerMonth.toFixed(1)}</td></tr>
            <tr><td>Accounts needed to cover build cost</td><td>${accountsToBreakEven !== null ? accountsToBreakEven : "not reachable"}</td></tr>
          </tbody></table>
        </div>
        <div class="card"><h3>MRR by plan</h3>
          ${barChart(rows.map(r => ({ label: r.name, value: Math.round(r.mrr), color: "var(--chart-1)" })), "MRR by plan", "$ / month")}
        </div>
      </div>
      <div class="card">
        <h3>What has to be true first</h3>
        <ul class="checklist">
          <li>Backend with real authentication, roles and per-tenant data separation.</li>
          <li>Payment gateway (card and mobile money) wired to plans and credit packs.</li>
          <li>A live Claude API proxy so AI drafting is genuinely AI, not templated.</li>
          <li>Someone answering support, or Team-tier customers churn straight back out.</li>
        </ul>
        <p class="muted small">Each is a real build. The order above is also the order they pay off in.</p>
      </div>`;

    container.querySelectorAll(".pr-in").forEach(inp => inp.addEventListener("input", () => {
      const val = parseFloat(inp.value) || 0;
      if (inp.dataset.field === "subs") P.subscribers[inp.dataset.plan] = val;
      else P[inp.dataset.field] = val;
      save();
      renderPlatformRevenue(container);
      // Re-focus the field the user was typing in. No setSelectionRange here:
      // it throws on <input type="number">, which every field here is.
      const focused = container.querySelector(`.pr-in[data-field="${inp.dataset.field}"]${inp.dataset.plan ? `[data-plan="${inp.dataset.plan}"]` : ""}`);
      if (focused) focused.focus();
    }));
  }

  /* ============================ PLANS & PRICING ============================ */
  function renderPlans(main) {
    if (syncable()) {
      main.appendChild(h(`<section><h1>Plans & Pricing</h1>
        <p class="muted">Choose a plan for your organisation, or top up credits.</p><div id="pl-billing"></div></section>`));
      renderBilling(main.querySelector("#pl-billing"), { plans: true, history: false });
      return;
    }
    const plans = VERDA_SEED.platformPlans;
    const packs = VERDA_SEED.creditPacks;
    main.appendChild(h(`
      <section>
        <h1>Plans & Pricing</h1>
        <p class="muted">How Verda is sold as a product — the packaging a prospect sees. Separate from the compliance care plans EEIS sells as a service.</p>
        <div class="card notice-card">
          <strong>${apiOn() ? "Sign in to buy." : "This copy takes no payments."}</strong>
          <p class="muted small">${apiOn() ? "Buying is tied to your organisation's account." : "It is not connected to a Verda server."}
            The buttons below record an enquiry and open an email.</p>
        </div>
        <div class="plan-grid">
          ${plans.map(p => `
            <div class="plan-card ${p.id === "team" ? "plan-featured" : ""}">
              ${p.id === "team" ? `<div class="plan-flag">${esc(p.cta)}</div>` : ""}
              <h3>${esc(p.name)}</h3>
              <div class="plan-price">${p.price === null ? "Custom" : (p.price === 0 ? "Free" : `$${p.price}`)}
                ${p.price ? `<span class="plan-per">/${esc(p.per)}</span>` : ""}</div>
              <p class="muted small plan-seats">${esc(p.seats)}</p>
              <p class="plan-pitch">${esc(p.pitch)}</p>
              <ul class="checklist plan-features">${p.features.map(f => `<li>${esc(f)}</li>`).join("")}</ul>
              <button class="btn ${p.id === "team" ? "btn-primary" : ""}" data-plan="${esc(p.id)}">${p.price === null ? "Talk to us" : "Choose " + esc(p.name)}</button>
            </div>`).join("")}
        </div>
        <div class="card">
          <h3>Credit packs</h3>
          <p class="muted small">Usage revenue on top of subscription. Credits pay for AI-assisted drafting (${VERDA_SEED.creditCosts.aiDraft}), audit summaries (${VERDA_SEED.creditCosts.auditAiSummary}) and ESIA processing submissions (${VERDA_SEED.creditCosts.esiaSubmit}).</p>
          <div class="grid grid-3">
            ${packs.map(p => `<div class="card"><h3>${esc(p.label)}</h3><div class="stat">${p.credits}</div>
              <p class="muted small">credits — $${p.price} (${(p.price / p.credits * 100).toFixed(1)}¢ each)</p></div>`).join("")}
          </div>
        </div>
        <div class="card">
          <h3>Why this is defensible</h3>
          <ul class="checklist">
            <li>Coverage: ${VERDA_SEED.industries.length} sectors with real checklists, not one vertical.</li>
            <li>Two reporting frameworks — national (NEMA-style) and IFC PS1–PS8 for lender-financed clients.</li>
            <li>Works offline on remote sites, which most cloud EHS tools do not.</li>
            <li>Five languages, so it travels beyond one market.</li>
            <li>Priced well below enterprise EHS suites, aimed at operators those suites ignore.</li>
          </ul>
        </div>
      </section>`));

    /* No payment provider is connected, and a button that pretends otherwise
       is worse than one that says so. What it can do honestly is record the
       enquiry and open the email that would have been sent. */
    if (!state.planEnquiries) state.planEnquiries = [];
    main.querySelectorAll("[data-plan]").forEach(btn => btn.addEventListener("click", () => {
      const plan = VERDA_SEED.platformPlans.find(p => p.id === btn.dataset.plan);
      if (!plan) return;
      const custom = plan.price === null;
      state.planEnquiries.push({
        id: uid("enq"), plan: plan.id, planName: plan.name,
        who: state.user ? state.user.email : null, date: new Date().toISOString()
      });
      save();
      const subject = custom
        ? `Verda — enterprise enquiry (${plan.name})`
        : `Verda — ${plan.name} plan enquiry`;
      const body = [
        `Plan: ${plan.name}${custom ? " (custom pricing)" : plan.price === 0 ? " — free tier" : ` — $${plan.price}/${plan.per || "month"}`}`,
        state.user ? `Account: ${state.user.name} <${state.user.email}>` : "Account: not signed in",
        `Jurisdiction: ${COUNTRY().name}`,
        "",
        "What we need:",
        ""
      ].join("\n");
      alert(custom
        ? `Noted — ${plan.name} is priced per deployment. Your email client will open with the details filled in; send it and a human replies.`
        : `Noted. You are not signed in to a Verda server, so ${plan.name} is arranged by email. Your email client will open with the plan and your details filled in.`);
      // A mailto is the one outbound route that needs no server and no key.
      window.location.href = `mailto:?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
    }));
  }

  /* ============================ REVENUE PLANNER ============================ */
  function renderRevenue(main) {
    if (!state.revenue) state.revenue = JSON.parse(JSON.stringify(VERDA_SEED.revenueDefaults));
    if (!state.platformRevenue) state.platformRevenue = JSON.parse(JSON.stringify(VERDA_SEED.platformRevenueDefaults));
    const R = state.revenue;
    const money = (n) => `${esc(R.currency)} ${Math.round(n).toLocaleString()}`;

    /* One visit falls in each billing period (a quarterly plan is visited
       quarterly, a monthly plan monthly), so the fee for a period must clear
       the cost of that period's visit — that is the break-even fee. */
    function tierMaths(t) {
      const costPerVisit = t.labCost + (t.daysPerVisit * R.dayRate) + t.travel;
      const annualRevenue = t.fee * t.visitsPerYear * t.clients;
      const annualCost = costPerVisit * t.visitsPerYear * t.clients;
      const marginPerVisit = t.fee - costPerVisit;
      return {
        costPerVisit, annualRevenue, annualCost, marginPerVisit,
        annualMargin: annualRevenue - annualCost,
        mrr: annualRevenue / 12,
        monthlyMargin: (annualRevenue - annualCost) / 12,
        marginPct: t.fee > 0 ? (marginPerVisit / t.fee) * 100 : 0
      };
    }

    main.appendChild(h(`
      <section>
        <h1>Revenue Planner</h1>
        <p class="muted">Two ways this makes money: delivering compliance care plans as a service, and licensing Verda itself as a product. Model both here.</p>
        <div class="tabs">
          <button class="tab-btn active" data-rev-tab="services">Services — compliance care plans</button>
          <button class="tab-btn" data-rev-tab="platform">Platform — Verda subscriptions</button>
        </div>
        <div id="rev-platform" hidden></div>
        <div id="rev-services"></div>
      </section>`));

    const servicesPanel = main.querySelector("#rev-services");
    servicesPanel.appendChild(h(`
      <div>
        <div class="card notice-card">
          <strong>These are placeholder figures, not EEIS rates.</strong>
          <p class="muted small">Replace every number below with your own rate card before quoting. The three that decide everything: your fee per tier, your lab cost per visit, and your loaded day rate.</p>
        </div>
        <div class="card">
          <h3>Shared inputs</h3>
          <div class="form-row">
            <label>Currency<input id="rv-currency" value="${R.currency}" /></label>
            <label>Loaded day rate<input id="rv-dayrate" type="number" min="0" value="${R.dayRate}" /></label>
            <label>Fixed monthly overhead<input id="rv-overhead" type="number" min="0" value="${R.overhead}" /></label>
          </div>
        </div>
        <div class="card">
          <h3>Per tier</h3>
          <div class="table-scroll">
            <table class="table"><thead><tr>
              <th>Tier</th><th>Billing</th><th>Fee per period</th><th>Clients</th>
              <th>Lab cost / visit</th><th>Days / visit</th><th>Travel / visit</th>
            </tr></thead><tbody>
              ${R.tiers.map(t => `<tr>
                <td>${t.name}</td>
                <td class="muted small">${t.billing}<br>${t.visitsPerYear} visits/yr</td>
                <td><input class="rv-in" data-tier="${t.id}" data-field="fee" type="number" min="0" value="${t.fee}" /></td>
                <td><input class="rv-in" data-tier="${t.id}" data-field="clients" type="number" min="0" value="${t.clients}" /></td>
                <td><input class="rv-in" data-tier="${t.id}" data-field="labCost" type="number" min="0" value="${t.labCost}" /></td>
                <td><input class="rv-in" data-tier="${t.id}" data-field="daysPerVisit" type="number" min="0" step="0.25" value="${t.daysPerVisit}" /></td>
                <td><input class="rv-in" data-tier="${t.id}" data-field="travel" type="number" min="0" value="${t.travel}" /></td>
              </tr>`).join("")}
            </tbody></table>
          </div>
        </div>
        <div id="rv-results"></div>
      </div>`));

    // Tab switching between the two revenue models.
    main.querySelectorAll("[data-rev-tab]").forEach(btn => btn.addEventListener("click", () => {
      main.querySelectorAll("[data-rev-tab]").forEach(b => b.classList.remove("active"));
      btn.classList.add("active");
      const showPlatform = btn.dataset.revTab === "platform";
      main.querySelector("#rev-platform").hidden = !showPlatform;
      main.querySelector("#rev-services").hidden = showPlatform;
      if (showPlatform) renderPlatformRevenue(main.querySelector("#rev-platform"));
    }));

    function refresh() {
      const rows = R.tiers.map(t => ({ t, m: tierMaths(t) }));
      const totalClients = R.tiers.reduce((a, t) => a + t.clients, 0);
      const mrr = rows.reduce((a, r) => a + r.m.mrr, 0);
      const monthlyMargin = rows.reduce((a, r) => a + r.m.monthlyMargin, 0);
      const marginPct = mrr > 0 ? (monthlyMargin / mrr) * 100 : 0;
      const marginPerClient = totalClients > 0 ? monthlyMargin / totalClients : 0;
      const breakEvenClients = marginPerClient > 0 ? Math.ceil(R.overhead / marginPerClient) : null;
      const profit = monthlyMargin - R.overhead;

      const chartRows = rows.map(r => ({
        label: r.t.name.split("—")[0].trim(),
        value: Math.max(0, Math.round(r.m.monthlyMargin)),
        color: "var(--chart-1)"
      }));

      main.querySelector("#rv-results").innerHTML = `
        <div class="grid grid-3">
          ${statCard("revenue", "Monthly recurring revenue", money(mrr), `${totalClients} client${totalClients === 1 ? "" : "s"} across ${R.tiers.length} tiers.`)}
          ${statCard("analytics", "Monthly gross margin", money(monthlyMargin), `${marginPct.toFixed(0)}% of revenue after delivery cost.`, marginPct < 30)}
          ${statCard("governance", "After overhead", money(profit), profit >= 0 ? "Covers overhead." : "Does not yet cover overhead.", profit < 0)}
        </div>
        <div class="grid grid-2">
          <div class="card"><h3>Break-even</h3>
            ${breakEvenClients === null
              ? `<p class="muted">No tier earns a positive margin yet — a fee has to clear its own cost per visit before client count can help.</p>`
              : `<div class="stat">${breakEvenClients}</div>
                 <p class="muted">clients at the current mix to cover ${money(R.overhead)} of monthly overhead (average margin ${money(marginPerClient)} per client per month).</p>`}
            <p class="muted small">Annual: revenue ${money(mrr * 12)} · gross margin ${money(monthlyMargin * 12)}</p>
          </div>
          <div class="card"><h3>Monthly gross margin by tier</h3>${barChart(chartRows, "Monthly gross margin by tier", R.currency + " / month")}</div>
        </div>
        <div class="card">
          <h3>Margin per visit</h3>
          <p class="muted small">A tier only works if its fee for the period clears the cost of that period's visit. Anything at or below zero loses more money with every client you add.</p>
          <div class="table-scroll">
            <table class="table" id="rv-margin-table"><thead><tr>
              <th>Tier</th><th>Fee</th><th>Cost / visit</th><th>Margin / visit</th><th>Margin %</th><th>MRR</th><th>Monthly margin</th>
            </tr></thead><tbody>
              ${rows.map(r => {
                const band = r.m.marginPerVisit <= 0 ? "critical" : r.m.marginPct < 30 ? "warning" : "good";
                return `<tr>
                  <td>${r.t.name}</td>
                  <td>${money(r.t.fee)}</td>
                  <td>${money(r.m.costPerVisit)}</td>
                  <td>${money(r.m.marginPerVisit)}</td>
                  <td>${statusBadge(r.m.marginPct.toFixed(0) + "%", band)}</td>
                  <td>${money(r.m.mrr)}</td>
                  <td>${money(r.m.monthlyMargin)}</td>
                </tr>`;
              }).join("")}
            </tbody></table>
          </div>
          <div class="modal-actions"><button class="btn" id="rv-export">Download summary</button></div>
        </div>`;

      main.querySelector("#rv-export").addEventListener("click", () => {
        const lines = [
          "VERDA REVENUE PLANNER — SUMMARY",
          `Generated: ${today()}`,
          `Currency: ${R.currency} · Loaded day rate: ${money(R.dayRate)} · Monthly overhead: ${money(R.overhead)}`,
          "-----------------------------------------------------------------------",
          ...rows.map(r =>
            `${r.t.name} (${r.t.billing}, ${r.t.visitsPerYear} visits/yr, ${r.t.clients} clients)\n` +
            `  Fee ${money(r.t.fee)} · cost/visit ${money(r.m.costPerVisit)} · margin/visit ${money(r.m.marginPerVisit)} (${r.m.marginPct.toFixed(0)}%)\n` +
            `  MRR ${money(r.m.mrr)} · monthly margin ${money(r.m.monthlyMargin)}`),
          "-----------------------------------------------------------------------",
          `TOTAL MRR: ${money(mrr)}`,
          `TOTAL MONTHLY GROSS MARGIN: ${money(monthlyMargin)} (${marginPct.toFixed(0)}%)`,
          `AFTER OVERHEAD: ${money(profit)}`,
          breakEvenClients === null ? "BREAK-EVEN: not reachable at current fees" : `BREAK-EVEN: ${breakEvenClients} clients at the current mix`,
          "",
          "Figures are only as good as the rates entered. Verify against EEIS's rate card."
        ];
        downloadText("Verda-Revenue-Summary.txt", lines.join("\n"));
      });
    }

    function bindInputs() {
      main.querySelector("#rv-currency").addEventListener("input", (e) => { R.currency = e.target.value || "USD"; save(); refresh(); });
      main.querySelector("#rv-dayrate").addEventListener("input", (e) => { R.dayRate = parseFloat(e.target.value) || 0; save(); refresh(); });
      main.querySelector("#rv-overhead").addEventListener("input", (e) => { R.overhead = parseFloat(e.target.value) || 0; save(); refresh(); });
      main.querySelectorAll(".rv-in").forEach(inp => inp.addEventListener("input", () => {
        const tier = R.tiers.find(t => t.id === inp.dataset.tier);
        tier[inp.dataset.field] = parseFloat(inp.value) || 0;
        save(); refresh();
      }));
    }
    bindInputs();
    refresh();
  }

  /* ============================ ANALYTICS ============================ */
  /* ============================ AUTO KPI ENGINE ============================
     Every figure below is computed from registers the user already fills in —
     incidents, actions, training, risks and the workforce/hours register — so
     no KPI is typed in by hand and none can drift from its source data.
     Frequency rates need exposure hours: without them a rate is undefined,
     and Verda says so rather than printing a zero that reads like good news. */

  const EMPLOYER_DIRECT = "Direct employee";

  // Hours and headcount for a period, optionally filtered to one employer type.
  function exposure(filterFn) {
    const rows = state.workforce.filter(w => !filterFn || filterFn(w));
    return {
      hours: rows.reduce((a, w) => a + (Number(w.hours) || 0), 0),
      headcount: rows.reduce((a, w) => a + (Number(w.headcount) || 0), 0),
      female: rows.reduce((a, w) => a + (Number(w.female) || 0), 0)
    };
  }

  // The arithmetic is shared with the server, so Claude quotes the same figures.
  function computeKpis(filterFn) {
    return VerdaEHSQ.safetyRates(state.incidents.filter(i => !filterFn || filterFn(i)),
      state.workforce.filter(w => !filterFn || filterFn({ employerType: w.employerType, employer: w.employer, client: w.client })),
      VERDA_SEED.injuryClassifications, VERDA_SEED.kpiExposureBase);
  }

  const fmtRate = (v) => v === null ? "—" : (v < 10 ? v.toFixed(2) : Math.round(v).toLocaleString());
  const pct = (num, den) => den ? Math.round((num / den) * 100) : null;

  function kpiCard(label, value, sub, status) {
    return `<div class="kpi-tile${status ? " kpi-" + status : ""}">
      <div class="kpi-value">${value}</div>
      <div class="kpi-label">${esc(label)}</div>
      ${sub ? `<div class="kpi-sub muted small">${esc(sub)}</div>` : ""}</div>`;
  }

  function renderAnalytics(main) {
    const openActions = state.actions.filter(a => a.status !== "Closed");
    const overdue = openActions.filter(a => daysUntil(a.due) < 0);
    const highRisks = state.risks.filter(r => r.likelihood * r.severity > 9);
    const expiredTraining = state.training.filter(t => trainingStatus(t.expires).status === "critical");
    const trainingValid = state.training.length
      ? Math.round((state.training.filter(t => trainingStatus(t.expires).status === "good").length / state.training.length) * 100)
      : null;

    // last 6 months of incidents
    const months = [];
    for (let i = 5; i >= 0; i--) {
      const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - i);
      months.push({ key: d.toISOString().slice(0, 7), label: d.toLocaleString("en", { month: "short" }) });
    }
    const incidentRows = months.map(m => ({
      label: m.label,
      value: state.incidents.filter(i => (i.date || "").slice(0, 7) === m.key).length,
      color: "var(--chart-1)"
    }));
    const actionRows = VERDA_SEED.actionStatuses.map(s => ({
      label: s, value: state.actions.filter(a => a.status === s).length, color: "var(--chart-1)"
    }));
    const riskRows = VERDA_SEED.riskBands.map(b => ({
      label: b.label,
      value: state.risks.filter(r => riskBandFor(r.likelihood * r.severity).label === b.label).length,
      color: `var(--chart-${b.status})`
    }));

    /* ---- Auto KPIs, computed from the registers ----
       Filtered to one site by default. A single rate blended across every
       client a consultant serves describes no site that exists — and a
       regulator or lender only ever asks about theirs. */
    const siteFilter = state.ui.kpiClient || "";
    const onSite = (x) => !siteFilter || x.client === siteFilter;
    const withEmployer = (fn) => (x) => onSite(x) && fn(x);

    const all = computeKpis(onSite);
    const direct = computeKpis(withEmployer((x) => (x.employerType || EMPLOYER_DIRECT) === EMPLOYER_DIRECT));
    const subs = computeKpis(withEmployer((x) => x.employerType && x.employerType !== EMPLOYER_DIRECT));
    const base = VERDA_SEED.kpiExposureBase.toLocaleString();
    const noHours = !all.hours;

    const rateRow = (key, label) => `
      <tr><th>${esc(label)}</th>
        <td class="num">${fmtRate(all[key])}</td>
        <td class="num">${fmtRate(direct[key])}</td>
        <td class="num">${fmtRate(subs[key])}</td></tr>`;

    const kpiSection = `
      <div class="card site-filter">
        <label>Site
          <select id="kpi-client">
            <option value="">All sites combined</option>
            ${state.clients.map(c => `<option value="${esc(c.name)}" ${c.name === siteFilter ? "selected" : ""}>${esc(c.name)}</option>`).join("")}
          </select>
        </label>
        <p class="muted small">${siteFilter
          ? `Showing <strong>${esc(siteFilter)}</strong> only. Rates below cover this site's hours and incidents.`
          : `Showing <strong>every site combined</strong>. A blended rate across different sites describes none of them — pick one before quoting a figure to a client or a regulator.`}</p>
      </div>
      ${noHours ? `<div class="card notice-card">
        <h3>Frequency rates need hours</h3>
        <p>No exposure hours have been recorded, so every rate below shows a dash rather than a zero.
          A zero would read as "no injuries per million hours" when what it really means is "we don't know".</p>
        <p class="small">Add hours under <a href="#/clients">Clients → Workforce &amp; hours</a>, per employer, and every rate here fills in and splits automatically.</p>
      </div>` : ""}

      <div class="kpi-grid">
        ${kpiCard("Hours worked", all.hours ? all.hours.toLocaleString() : "—", "All employers, all periods recorded")}
        ${kpiCard("Workforce", all.headcount || "—", all.headcount ? `${pct(all.female, all.headcount)}% female` : "Add a period to populate")}
        ${kpiCard("Sub-contractor share of hours", all.hours ? pct(subs.hours, all.hours) + "%" : "—",
          subs.hours ? `${subs.hours.toLocaleString()} of ${all.hours.toLocaleString()} hours` : "No sub-contractor hours recorded")}
        ${kpiCard("Fatalities", all.fatalities, "Work-related deaths recorded", all.fatalities ? "critical" : "good")}
        ${kpiCard("LTIFR", fmtRate(all.ltifr), `Lost time injuries per ${base} hours`, all.ltifr === null ? null : (all.ltifr > 0 ? "warning" : "good"))}
        ${kpiCard("TRIFR", fmtRate(all.trifr), `Recordable injuries per ${base} hours`, all.trifr === null ? null : (all.trifr > 0 ? "warning" : "good"))}
        ${kpiCard("Severity rate", fmtRate(all.severity), `Days lost per ${base} hours`)}
        ${kpiCard("Near-miss : injury ratio", all.nmratio === null ? "—" : all.nmratio.toFixed(1) + " : 1",
          "A healthy reporting culture runs high")}
      </div>

      <div class="card">
        <h3>Safety rates — own workforce against sub-contractors</h3>
        <p class="muted small">Per ${base} hours worked, calculated from the incident classification and the hours register.
          Reporting a site-wide rate without this split hides the group most often getting hurt.</p>
        <div class="table-scroll">
          <table class="table kpi-table">
            <thead><tr><th>Rate</th><th class="num">All</th><th class="num">Direct employees</th><th class="num">Sub-contractors</th></tr></thead>
            <tbody>
              ${rateRow("ltifr", "LTIFR — lost time injury frequency")}
              ${rateRow("trifr", "TRIFR — total recordable injury frequency")}
              ${rateRow("aifr", "AIFR — all injury frequency (incl. first aid)")}
              ${rateRow("severity", "Severity rate — days lost")}
              ${rateRow("nearmissrate", "Near-miss reporting rate")}
              <tr><th>Hours worked</th><td class="num">${all.hours.toLocaleString()}</td><td class="num">${direct.hours.toLocaleString()}</td><td class="num">${subs.hours.toLocaleString()}</td></tr>
              <tr><th>Recordable injuries</th><td class="num">${all.recordable}</td><td class="num">${direct.recordable}</td><td class="num">${subs.recordable}</td></tr>
              <tr><th>Days lost</th><td class="num">${all.daysLost}</td><td class="num">${direct.daysLost}</td><td class="num">${subs.daysLost}</td></tr>
            </tbody>
          </table>
        </div>
        <details class="chart-table">
          <summary>How each of these is calculated</summary>
          <div class="table-scroll">
            <table class="table"><thead><tr><th>KPI</th><th>Formula</th><th>Source register</th></tr></thead>
            <tbody>${VERDA_SEED.kpiDefinitions.map(k =>
              `<tr><td>${esc(k.name)}</td><td>${esc(k.formula)}</td><td>${esc(k.source)}</td></tr>`).join("")}</tbody></table>
          </div>
          <p class="muted small">Rates are per ${base} hours — the ILO/international convention. US OSHA practice uses 200,000 hours, which produces a number five times smaller for the same performance; never compare the two without converting.</p>
        </details>
      </div>`;

    // Incidents by classification, and by employer type — both from the register.
    const siteIncidents = state.incidents.filter(onSite);
    const classRows = VERDA_SEED.injuryClassifications
      .map(c => ({ label: c.code, values: { n: siteIncidents.filter(i => i.classification === c.code).length } }))
      .filter(r => r.values.n > 0);
    const empRows = VERDA_SEED.employerTypes
      .map(t => ({ label: t, values: { n: siteIncidents.filter(i => (i.employerType || EMPLOYER_DIRECT) === t).length } }))
      .filter(r => r.values.n > 0);

    main.appendChild(h(`
      <section>
        <h1>Analytics</h1>
        <p class="muted">Leading and lagging indicators across every module — the management view of what the records add up to.
          Every figure here is calculated from the registers; nothing on this page is typed in.</p>
        ${kpiSection}
        <div class="grid grid-2">
          <div class="card">${
            classRows.length ? groupedBarChart(classRows, [{ key: "n", label: "Incidents" }], "Incidents by classification", "Incidents")
              : `<h3>Incidents by classification</h3><p class="muted small">Log an incident and its classification appears here.</p>`}</div>
          <div class="card">${
            empRows.length ? groupedBarChart(empRows, [{ key: "n", label: "Incidents" }], "Incidents by employer type", "Incidents")
              : `<h3>Incidents by employer</h3><p class="muted small">Log an incident and the direct/sub-contractor split appears here.</p>`}</div>
        </div>
        <div class="grid grid-3">
          ${statCard("incidents", "Incidents logged", state.incidents.length, "All severities, all sites.")}
          ${statCard("actions", "Open actions", openActions.length, `${overdue.length} overdue.`, overdue.length > 0)}
          ${statCard("risk", "High / critical risks", highRisks.length, "Score above 9 on the 5×5 matrix.", highRisks.length > 0)}
        </div>
        <div class="grid grid-3">
          ${statCard("training", "Training records", state.training.length, expiredTraining.length ? `${expiredTraining.length} expired.` : "None expired.", expiredTraining.length > 0)}
          ${statCard("clients", "Compliance care plans", state.clients.length, "Active recurring clients.")}
          ${statCard("analytics", "Training currency", trainingValid === null ? "—" : trainingValid + "%", "Records currently valid.")}
        </div>
        <div class="grid grid-2">
          <div class="card"><h3>Incidents by month</h3>${barChart(incidentRows, "Incidents by month")}</div>
          <div class="card"><h3>Actions by status</h3>${barChart(actionRows, "Actions by status")}</div>
        </div>
        <div class="card"><h3>Risk profile</h3>${barChart(riskRows, "Hazards by risk band")}</div>
      </section>`));

    main.querySelector("#kpi-client").addEventListener("change", (e) => {
      state.ui.kpiClient = e.target.value;
      if (e.target.value) setCurrentClient(e.target.value);
      save();
      route();
    });
  }

  /* ============================ BOOTSTRAP ============================ */

  // Wire one top-bar control. A control missing from the page shell must never
  // take the whole app down with it: the single-file build keeps its own copy
  // of the shell, and a blank page is a far worse failure than one missing
  // switch. Returns false so the caller can log what was skipped.
  function wireControl(id, value, onChange) {
    const el = document.getElementById(id);
    if (!el) { console.warn(`Verda: control #${id} is not in this page shell — skipping.`); return false; }
    if (value !== undefined && value !== null) el.value = value;
    el.addEventListener("change", onChange);
    return true;
  }

  function init() {
    document.documentElement.setAttribute("data-theme", state.theme);

    wireControl("lang-select", state.lang, (e) => { state.lang = e.target.value; save(); buildNav(); route(); });
    applyMotion();
    wireControl("theme-select", state.theme, (e) => { applyTheme(e.target.value); buildNav(); route(); });
    wireControl("country-select", state.country || "ug", (e) => { state.country = e.target.value; save(); route(); });

    buildNav();
    renderTopbar();
    route();
    // The standalone pages load nothing from outside, so they need no question.
    if (!standaloneRoute()) VerdaLegal.ask();
    window.addEventListener("verda-consent", () => { if (!standaloneRoute() && ["maps", "cookies"].includes(currentSectionId())) route(); });
    sealLocalPasswords();
    // Tapping the section already open changes no hash, so close on the tap too.
    document.getElementById("sidebar").addEventListener("click", (e) => { if (e.target.closest("a")) closeNav(); });
    document.getElementById("nav-scrim").addEventListener("click", closeNav);
    document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeNav(); });

    // Paint first, then ask the server who is signed in. The page must never
    // wait on a network call to become usable.
    restoreServerSession();

    // Signal comes back mid-shift far more often than someone reloads the page,
    // so the queue drains on the browser's own online event rather than waiting
    // for a reload or for someone to find the Sync button.
    window.addEventListener("online", () => {
      syncBoth().then(r => { if (r.pulled) route(); })
        .catch(() => { /* still queued; the Credits screen says so */ });
    });

    window.addEventListener("hashchange", () => { window.__verdaMapActive = false; buildNav(); route(); window.scrollTo(0, 0); });

    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("./sw.js").catch(() => { /* offline support best-effort */ });
    }
  }

  document.addEventListener("DOMContentLoaded", init);
})();
