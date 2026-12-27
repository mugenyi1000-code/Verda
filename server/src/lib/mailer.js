/* Outbound email.
 *
 * Verda sends very little: a password reset, a share link, an invitation. That
 * is too little to justify an SMTP client, and SMTP from a cloud host is
 * mostly blocked anyway. So the driver is an HTTP call to whichever
 * transactional provider the deployment uses — they all take one JSON POST.
 *
 *   log     (default) — writes the message to the server log. Correct for
 *                       development, and the only driver that needs nothing.
 *                       A reset link printed in the log is a reset link the
 *                       developer can use.
 *   off               — sends nothing and logs nothing. For trying out a new
 *                       deployment before an email service exists.
 *   resend            — api.resend.com
 *   postmark          — api.postmarkapp.com
 *   sendgrid          — api.sendgrid.com
 *
 * Nothing here ever throws into a request handler: an email that failed to
 * send must not turn "we have sent you a link" into a 500, and must not tell
 * the caller whether the address exists.
 */
import { config } from "../config.js";

const PROVIDERS = {
  resend: {
    url: () => "https://api.resend.com/emails",
    headers: (key) => ({ authorization: `Bearer ${key}`, "content-type": "application/json" }),
    body: ({ to, from, subject, text, html }) => ({ from, to: [to], subject, text, html })
  },
  postmark: {
    url: () => "https://api.postmarkapp.com/email",
    headers: (key) => ({ "X-Postmark-Server-Token": key, "content-type": "application/json", accept: "application/json" }),
    body: ({ to, from, subject, text, html }) => ({ From: from, To: to, Subject: subject, TextBody: text, HtmlBody: html })
  },
  sendgrid: {
    url: () => "https://api.sendgrid.com/v3/mail/send",
    headers: (key) => ({ authorization: `Bearer ${key}`, "content-type": "application/json" }),
    body: ({ to, from, subject, text, html }) => ({
      personalizations: [{ to: [{ email: to }] }],
      from: { email: from },
      subject,
      content: [{ type: "text/plain", value: text }, ...(html ? [{ type: "text/html", value: html }] : [])]
    })
  }
};

let sink = null;                       // tests capture here instead of sending
export function setMailSink(fn) { sink = fn; }

export async function sendMail({ to, subject, text, html }, log) {
  const message = { to, from: config.mailFrom, subject, text, html };
  if (sink) { sink(message); return { ok: true, driver: "sink" }; }

  if (config.mailDriver === "off") return { ok: false, driver: "off" };

  const provider = PROVIDERS[config.mailDriver];
  if (!provider || !config.mailApiKey) {
    // The log driver, and the fallback when a provider is named without a key.
    // Printing the body is the point: it is how a developer completes a reset.
    (log?.info ? log.info.bind(log) : console.log)(
      { mail: { to, subject } }, `email (not sent — MAIL_DRIVER=${config.mailDriver}):\n${text}`
    );
    return { ok: true, driver: "log" };
  }

  try {
    const res = await fetch(provider.url(), {
      method: "POST",
      headers: provider.headers(config.mailApiKey),
      body: JSON.stringify(provider.body(message))
    });
    if (!res.ok) {
      log?.error?.({ status: res.status, body: (await res.text()).slice(0, 300) }, "email provider rejected the message");
      return { ok: false, driver: config.mailDriver };
    }
    return { ok: true, driver: config.mailDriver };
  } catch (err) {
    // Network failure. Logged, never surfaced: the caller already told the
    // user "if that address exists, a link is on its way", and it is better to
    // be wrong about that than to confirm which addresses are registered.
    log?.error?.({ err: err.message }, "email could not be sent");
    return { ok: false, driver: config.mailDriver };
  }
}

/* ------------------------------- messages -------------------------------- */

export function passwordResetMessage({ to, name, url, hours }) {
  const text = [
    `Hello${name ? " " + name : ""},`,
    "",
    "Someone asked to reset the password on your Verda account. If that was you,",
    "open this link:",
    "",
    url,
    "",
    `The link stops working in ${hours} hours, and can only be used once.`,
    "",
    "If it was not you, nothing has changed and you can ignore this message.",
    "Your password stays as it is until someone opens that link.",
    "",
    "— Verda"
  ].join("\n");
  return { to, subject: "Reset your Verda password", text };
}

export function concernMessage({ to, siteName, url }) {
  return { to, subject: `A concern was raised about ${siteName}`, text: [
    `Someone has used the Community Voice poster at ${siteName}.`, "",
    "Read and answer it here:", "", url, "",
    "They can see whether you have acknowledged it.", "", "— Verda"].join("\n") };
}

/* `p` is a row from repo.paymentDetails plus its formatted amount and item. */
export function transferInstructionsMessage(p, instructions) {
  return { to: p.email, subject: `How to pay for ${p.item} — ${p.reference}`, text: [
    `Please send ${p.amountText} for ${p.item} (${p.org_name}).`, "",
    instructions, "",
    `Payment reference: ${p.reference}`, "",
    "Put that reference on the transfer. It is how your payment is matched to",
    "your account, which is updated once EEIS sees the money arrive.", "",
    "— Verda"].join("\n") };
}

export function transferStartedMessage(p, to) {
  return { to, subject: `Transfer expected: ${p.amountText}, ${p.reference}`, text: [
    "A customer has chosen to pay by transfer.", "",
    `Customer:  ${p.org_name} (${p.email})`,
    `Item:      ${p.item}`,
    `Amount:    ${p.amountText}`,
    `Reference: ${p.reference}`, "",
    "When the money is in the account, run this on the server:", "",
    `npm run settle -- ${p.reference} --received "<bank reference>"`].join("\n") };
}

export function paymentReceivedMessage(p) {
  return { to: p.email, subject: `Payment received — ${p.reference}`, text: [
    `We have received ${p.amountText} for ${p.item} (${p.org_name}).`, "",
    p.note ? "EEIS will contact you about how it is applied to your account."
      : "It is on your account now. The receipt is under Credits & Billing.", "",
    `Reference: ${p.reference}`, "", "— Verda"].join("\n") };
}

export function shareMessage({ to, label, siteName, period, url, expiresOn }) {
  const text = [
    `${label || "A Verda user"} has shared a compliance report with you.`,
    "",
    `Site:   ${siteName}`,
    `Period: ${period}`,
    "",
    "Open it here — no account or sign-in is needed:",
    "",
    url,
    "",
    `This link stops working on ${expiresOn}.`,
    "",
    "— Verda"
  ].join("\n");
  return { to, subject: `Compliance report — ${siteName}, ${period}`, text };
}
