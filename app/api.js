/* Verda API client.
 *
 * The browser app has always kept its state in localStorage, and it still does.
 * This adds a server when one is configured, without making the app depend on
 * having one: a monitor on a site with no signal must still be able to work.
 *
 * Configure by setting a base URL before app.js loads — a script tag in the
 * page that assigns:
 *   window.VERDA_API = "https://api.example.com";
 * With nothing set, isEnabled() is false and every screen behaves exactly as it
 * did before — which is also what the single-file build does.
 */
(function () {
  "use strict";

  const BASE = (typeof window !== "undefined" && window.VERDA_API) || "";

  class ApiError extends Error {
    constructor(message, status, body) {
      super(message); this.name = "ApiError"; this.status = status; this.body = body;
    }
  }

  async function call(method, path, body) {
    if (!BASE) throw new ApiError("no server configured", 0, null);
    let res;
    try {
      res = await fetch(BASE + path, {
        method,
        // The session is an httpOnly cookie, so it has to be sent explicitly
        // on a cross-origin call and can never be read by this script.
        credentials: "include",
        headers: body === undefined ? {} : { "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body)
      });
    } catch (err) {
      // Offline, DNS failure, server down. The caller decides whether to fall
      // back to local storage; it is not this layer's call to make.
      throw new ApiError("could not reach the server", 0, null);
    }
    let payload = null;
    try { payload = await res.json(); } catch { /* 204 and friends */ }
    if (!res.ok) throw new ApiError((payload && payload.error) || res.statusText, res.status, payload);
    return payload;
  }

  /* Raw bytes, for photographs. The JSON helper above stringifies everything,
     which would turn a 3 MB JPEG into a 4 MB string of digits. */
  async function upload(path, blob, contentType) {
    if (!BASE) throw new ApiError("no server configured", 0, null);
    let res;
    try {
      res = await fetch(BASE + path, {
        method: "POST",
        credentials: "include",
        headers: { "content-type": contentType || blob.type || "application/octet-stream" },
        body: blob
      });
    } catch (err) {
      throw new ApiError("could not reach the server", 0, null);
    }
    let payload = null;
    try { payload = await res.json(); } catch { /* unlikely here */ }
    if (!res.ok) throw new ApiError((payload && payload.error) || res.statusText, res.status, payload);
    return payload;
  }

  const qs = (q) => {
    const parts = new URLSearchParams();
    Object.entries(q || {}).forEach(([k, v]) => {
      if (v !== undefined && v !== null && v !== "") parts.append(k, v);
    });
    const s = parts.toString();
    return s ? "?" + s : "";
  };

  const VerdaApi = {
    isEnabled: () => !!BASE,
    baseUrl: () => BASE,
    ApiError,

    health: () => call("GET", "/api/health"),

    auth: {
      signup: (d) => call("POST", "/api/auth/signup", d),
      login: (d) => call("POST", "/api/auth/login", d),
      logout: () => call("POST", "/api/auth/logout"),
      me: () => call("GET", "/api/auth/me"),
      /* Reset always answers the same way, whether or not the address is
         registered — so there is nothing for the caller to branch on. */
      forgot: (email) => call("POST", "/api/auth/forgot", { email }),
      reset: (token, password) => call("POST", "/api/auth/reset", { token, password }),
      changePassword: (currentPassword, newPassword) =>
        call("POST", "/api/auth/password", { currentPassword, newPassword })
    },

    orgs: {
      create: (d) => call("POST", "/api/orgs", d),
      get: (orgId) => call("GET", `/api/orgs/${orgId}`),
      members: (orgId) => call("GET", `/api/orgs/${orgId}/members`),
      addMember: (orgId, d) => call("POST", `/api/orgs/${orgId}/members`, d),
      audit: (orgId) => call("GET", `/api/orgs/${orgId}/audit`)
    },

    sites: {
      list: (orgId) => call("GET", `/api/orgs/${orgId}/sites`),
      create: (orgId, d) => call("POST", `/api/orgs/${orgId}/sites`, d),
      update: (orgId, id, d) => call("PATCH", `/api/orgs/${orgId}/sites/${id}`, d),
      remove: (orgId, id) => call("DELETE", `/api/orgs/${orgId}/sites/${id}`)
    },

    records: {
      list: (orgId, q = {}) => {
        const qs = new URLSearchParams(Object.entries(q).filter(([, v]) => v)).toString();
        return call("GET", `/api/orgs/${orgId}/records${qs ? "?" + qs : ""}`);
      },
      create: (orgId, d) => call("POST", `/api/orgs/${orgId}/records`, d),
      update: (orgId, id, d) => call("PATCH", `/api/orgs/${orgId}/records/${id}`, d),
      remove: (orgId, id) => call("DELETE", `/api/orgs/${orgId}/records/${id}`)
    },

    reports: {
      list: (orgId) => call("GET", `/api/orgs/${orgId}/reports`),
      create: (orgId, d) => call("POST", `/api/orgs/${orgId}/reports`, d),
      submit: (orgId, id) => call("POST", `/api/orgs/${orgId}/reports/${id}/submit`)
    },

    /* Photographs. The evidence, and the reason any of this is worth hosting:
       a photograph in localStorage dies with a cleared cache and never existed
       on a second device. */
    attachments: {
      upload: (orgId, blob, meta = {}) =>
        upload(`/api/orgs/${orgId}/attachments${qs(meta)}`, blob, meta.contentType),
      list: (orgId, q = {}) => call("GET", `/api/orgs/${orgId}/attachments${qs(q)}`),
      // A plain URL, so it can go straight into an <img src>. The session
      // cookie travels with it because the image is same-origin to the API.
      url: (orgId, id) => `${BASE}/api/orgs/${orgId}/attachments/${id}`,
      remove: (orgId, id) => call("DELETE", `/api/orgs/${orgId}/attachments/${id}`)
    },

    /* The other half of sync. `since` is the cursor from the last pull; with
       none, everything comes down. */
    sync: {
      pull: (orgId, since) => call("GET", `/api/orgs/${orgId}/sync${qs({ since })}`)
    },

    billing: {
      get: (orgId, currency) => call("GET", `/api/orgs/${orgId}/billing${qs({ currency })}`),
      checkout: (orgId, d) => call("POST", `/api/orgs/${orgId}/checkout`, d),
      confirm: (orgId, reference, transactionId) =>
        call("POST", `/api/orgs/${orgId}/payments/${encodeURIComponent(reference)}/confirm`, { transactionId }),
      spend: (orgId, key, action) => call("POST", `/api/orgs/${orgId}/credits/spend`, { key, action })
    },

    // What this person is told by email, and the link in the email that stops it.
    reminders: {
      get: (orgId) => call("GET", `/api/orgs/${orgId}/reminders`),
      set: (orgId, d) => call("PATCH", `/api/orgs/${orgId}/reminders`, d),
      stop: (token) => call("POST", "/api/reminders/stop", { token })
    },

    // Verda inside Claude: who is connected, and what is waiting for a yes.
    connector: {
      get: (orgId) => call("GET", `/api/orgs/${orgId}/connector`),
      end: (orgId, id) => call("DELETE", `/api/orgs/${orgId}/connector/${id}`),
      save: (orgId, id, d) => call("POST", `/api/orgs/${orgId}/proposals/${id}/save`, d),
      refuse: (orgId, id) => call("POST", `/api/orgs/${orgId}/proposals/${id}/refuse`),
      answer: (d) => call("POST", "/api/connector/answer", d)
    },

    voice: {
      // Public: the poster's code, or the reporter's own code, is enough.
      site: (code) => call("GET", `/api/voice/${encodeURIComponent(code)}`),
      submit: (code, d) => call("POST", `/api/voice/${encodeURIComponent(code)}`, d),
      track: (tracking) => call("POST", "/api/voice-track", { tracking }),
      list: (orgId) => call("GET", `/api/orgs/${orgId}/concerns`),
      enable: (orgId, siteId) => call("POST", `/api/orgs/${orgId}/sites/${siteId}/voice`),
      disable: (orgId, siteId) => call("DELETE", `/api/orgs/${orgId}/sites/${siteId}/voice`),
      answer: (orgId, id, d) => call("PATCH", `/api/orgs/${orgId}/concerns/${id}`, d)
    },

    /* Capability links for regulators and lenders, who have no account and
       should not need one to read a report that was submitted to them. */
    shares: {
      issue: (orgId, reportId, d) => call("POST", `/api/orgs/${orgId}/reports/${reportId}/shares`, d),
      list: (orgId, reportId) => call("GET", `/api/orgs/${orgId}/reports/${reportId}/shares`),
      revoke: (orgId, ref) => call("DELETE", `/api/orgs/${orgId}/shares/${ref}`),
      // Public: the token is the authorisation.
      open: (token) => call("GET", `/api/shared/${encodeURIComponent(token)}`)
    },

    /* Public — no session. The screening tool posts here so the aggregate is
       kept and a monitor can pick the lead up; the result the user sees is
       computed in the browser either way, so a server that is down or absent
       does not stop anyone screening a project. */
    screenings: {
      submit: (d) => call("POST", "/api/screenings", d),
      ready: () => call("GET", "/api/screenings/ask"),
      ask: (payload) => call("POST", "/api/screenings/ask", { payload }),
      leads: (orgId) => call("GET", `/api/orgs/${orgId}/screenings`)
    },

    /* Drafting runs server-side so the Anthropic key never reaches a browser.
       With no server configured this throws, and the caller falls back to the
       local deterministic template engine in ai.js. */
    ai: {
      draft: (orgId, d) => call("POST", `/api/orgs/${orgId}/ai/draft`, d),
      status: (orgId) => call("GET", `/api/orgs/${orgId}/ai`),
      // The status line leaves before the work is done, so a failure is in the body.
      task: async (orgId, task, d) => {
        const res = await call("POST", `/api/orgs/${orgId}/ai/tasks/${task}`, d);
        if (!res || res.error) throw new ApiError((res && res.error) || "The answer did not arrive in full. Try again.", (res && res.status) || 502, res);
        return res;
      }
    }
  };

  if (typeof window !== "undefined") window.VerdaApi = VerdaApi;
  if (typeof module !== "undefined" && module.exports) module.exports = VerdaApi;
})();
