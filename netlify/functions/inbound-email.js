// Inbound email forwarder.
//
// Resend receives mail sent to worldguff@kidaxo.resend.app and POSTs an
// `email.received` webhook here. We fetch the email's content and forward it
// on to a real inbox you actually check — so "forgot username" requests land
// where your eyes already are, instead of sitting unseen in the Resend
// dashboard.
//
// Built in the same style as _email.js: plain fetch against Resend's REST
// API, no `resend` npm package. Uses its OWN dedicated key so it never touches
// the send-only RESEND_API_KEY that powers the daily emails.
//
// Required env vars:
//   WORLDGUFF_INBOUND_KEY — a FULL-ACCESS Resend key (re_...). Full access is
//                           required because forwarding READS the received
//                           email then SENDS it; the existing send-only key
//                           can't do the read. Keep this separate from
//                           RESEND_API_KEY so that key is never disturbed.  [new]
//   FORWARD_TO            — the inbox you read, e.g. your Gmail             [set]
//   RESEND_WEBHOOK_SECRET — signing secret from the Resend webhook          [set]
//
// FORWARD_FROM is optional: defaults to the already-verified
// hello@pubquizdaily.com sender. Override by setting FORWARD_FROM.
//
// (If WORLDGUFF_INBOUND_KEY is unset, the code falls back to RESEND_API_KEY,
// but that key is send-only so the retrieve will fail — set the dedicated
// full-access key.)
//
// Resend webhook setup: add endpoint
//   https://guffbot.co.uk/.netlify/functions/inbound-email
// subscribed to the `email.received` event, and copy its signing secret into
// RESEND_WEBHOOK_SECRET.


const crypto = require("crypto");
const { assess, defangHtml, defangText, normaliseHeaders, headersFromRaw } = require("./_phish");

const RECEIVING_ENDPOINT = "https://api.resend.com/emails/receiving";

// Dedicated Full-access key for the inbound forwarder. Kept SEPARATE from the
// send-only RESEND_API_KEY that powers the daily emails, so that key is never
// touched. Falls back to RESEND_API_KEY only if the dedicated one isn't set
// (but RESEND_API_KEY is send-only, so the retrieve will fail on that path —
// the whole point is to set WORLDGUFF_INBOUND_KEY to a Full-access key).
const INBOUND_API_KEY = process.env.WORLDGUFF_INBOUND_KEY || process.env.RESEND_API_KEY;

const FORWARD_TO = process.env.FORWARD_TO;
const FORWARD_FROM = process.env.FORWARD_FROM || "hello@pubquizdaily.com";
const WEBHOOK_SECRET = process.env.RESEND_WEBHOOK_SECRET;

// ── Svix signature verification ────────────────────────────────────
// Resend signs webhooks with Svix-style headers. We verify without the svix
// package: the signed content is `${id}.${timestamp}.${body}`, HMAC-SHA256
// with the secret (the part after "whsec_", base64-decoded), compared against
// any of the space-separated values in svix-signature (each "v1,<sig>").
function verifySignature(headers, rawBody) {
  const id = headers["svix-id"];
  const timestamp = headers["svix-timestamp"];
  const signature = headers["svix-signature"];
  if (!id || !timestamp || !signature) return false;

  const secret = WEBHOOK_SECRET.startsWith("whsec_")
    ? WEBHOOK_SECRET.slice(6)
    : WEBHOOK_SECRET;
  const secretBytes = Buffer.from(secret, "base64");

  const signedContent = `${id}.${timestamp}.${rawBody}`;
  const expected = crypto
    .createHmac("sha256", secretBytes)
    .update(signedContent)
    .digest("base64");

  // svix-signature can carry multiple space-separated "v1,<sig>" entries.
  return signature.split(" ").some((part) => {
    const sig = part.includes(",") ? part.split(",")[1] : part;
    try {
      return crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
    } catch {
      return false; // length mismatch → not equal
    }
  });
}

exports.handler = async function (event) {
  if (event.httpMethod !== "POST") {
    return { statusCode: 405, body: "Method Not Allowed" };
  }

  // Verify the signature when a secret is configured.
  if (WEBHOOK_SECRET) {
    const ok = verifySignature(event.headers || {}, event.body || "");
    if (!ok) return { statusCode: 401, body: "Invalid signature" };
  }

  let payload;
  try {
    payload = JSON.parse(event.body || "{}");
  } catch (e) {
    return { statusCode: 400, body: "Bad JSON" };
  }

  // Only act on inbound mail; 200 everything else so Resend won't retry.
  if (payload.type !== "email.received") {
    return { statusCode: 200, body: JSON.stringify({ ignored: payload.type || "unknown" }) };
  }

  if (!FORWARD_TO) {
    console.error("inbound-email: FORWARD_TO not set");
    return { statusCode: 200, body: JSON.stringify({ error: "FORWARD_TO not configured" }) };
  }

  const emailId = payload.data && payload.data.email_id;
  if (!emailId) {
    console.error("inbound-email: no email_id in payload");
    return { statusCode: 200, body: JSON.stringify({ error: "no email_id" }) };
  }

  // ── Fetch the received email's content ─────────────────────────────
  // The webhook carries only metadata; the body must be fetched by id.
  let received;
  try {
    const res = await fetch(`${RECEIVING_ENDPOINT}/${emailId}`, {
      headers: { Authorization: `Bearer ${INBOUND_API_KEY}` },
    });
    received = await res.json().catch(() => ({}));
    if (!res.ok) {
      // Surface the real status + message in the webhook response so it's
      // visible in the Resend dashboard (not just buried in function logs).
      const detail =
        (received && (received.message || (received.error && received.error.message))) ||
        JSON.stringify(received).slice(0, 200);
      console.error("inbound-email: retrieve failed", res.status, received);
      // 500 → Resend retries later; the email stays stored on their side.
      return { statusCode: 500, body: `Retrieve failed: ${res.status} ${detail}` };
    }
  } catch (e) {
    console.error("inbound-email: retrieve threw", e);
    return { statusCode: 500, body: "Retrieve error" };
  }

  // ── Build a tidy forward and send it via the existing helper ───────
  const origFrom = (received.headers && received.headers.from) || received.from || "unknown sender";
  const origSubject = received.subject || "(no subject)";

  // ── Phishing check ─────────────────────────────────────────────────
  // Use the headers Resend returns; if they lack Authentication-Results,
  // fetch the raw message (signed CDN URL, no key needed) and read its
  // header block. Any failure here just means fewer signals, never a
  // dropped email.
  let headers = normaliseHeaders(received.headers);
  if (!headers["authentication-results"]) {
    const rawUrl = received.raw && (received.raw.download_url || received.raw.url);
    if (rawUrl) {
      try {
        const rawRes = await fetch(rawUrl);
        if (rawRes.ok) {
          const rawHead = headersFromRaw((await rawRes.text()).slice(0, 200000));
          headers = { ...rawHead, ...headers };
        }
      } catch (e) {
        console.error("inbound-email: raw fetch failed", e);
      }
    }
  }
  const replyTo = Array.isArray(received.reply_to) ? received.reply_to[0] : received.reply_to;
  const verdict = assess({
    from: origFrom,
    replyTo,
    subject: origSubject,
    text: received.text,
    html: received.html,
    headers,
  });
  if (verdict.suspect) console.log("inbound-email: suspected phishing", origFrom, verdict.reasons);

  // Prepend a small banner so you can see who really sent it (the forward
  // itself comes from the verified sender, not the original address).
  let banner = `📬 Forwarded from World Guff inbox\nOriginal sender: ${origFrom}\n\n———\n\n`;
  let bannerHtml =
    `<p style="font:14px/1.5 system-ui,sans-serif;color:#555">` +
    `📬 <strong>Forwarded from World Guff inbox</strong><br>` +
    `Original sender: ${escapeHtml(origFrom)}</p><hr>`;

  if (verdict.suspect) {
    banner =
      `⚠️ SUSPECTED PHISHING. Do not click anything or reply. Links have been disabled.\n` +
      `Why:\n${verdict.reasons.map((r) => `  • ${r}`).join("\n")}\n\n` + banner;
    bannerHtml =
      `<div style="font:15px/1.5 system-ui,sans-serif;background:#fde8e8;border:2px solid #c0262d;` +
      `border-radius:8px;padding:14px 16px;margin:0 0 14px;color:#7a1218">` +
      `<strong style="font-size:17px">⚠️ Suspected phishing</strong><br>` +
      `Do not click anything or reply. Links in this copy have been disabled.` +
      `<ul style="margin:8px 0 0;padding-left:20px">` +
      verdict.reasons.map((r) => `<li>${escapeHtml(r)}</li>`).join("") +
      `</ul></div>` + bannerHtml;
  }

  const bodyText = verdict.suspect ? defangText(received.text) : received.text;
  const bodyHtml = verdict.suspect ? defangHtml(received.html) : received.html;
  const text = received.text ? banner + bodyText : undefined;
  const html = received.html ? bannerHtml + bodyHtml : undefined;

  // Send via Resend directly with the dedicated inbound key (same style as
  // _email.js, but using INBOUND_API_KEY so this function depends on exactly
  // one key and never reads the send-only RESEND_API_KEY).
  const sendBody = {
    from: FORWARD_FROM,
    to: FORWARD_TO,
    subject: `${verdict.suspect ? "⚠️ SUSPECTED PHISHING " : ""}[World Guff] ${origSubject}`,
  };
  const finalText = text || (html ? undefined : banner + "(no body)");
  if (finalText) sendBody.text = finalText;
  if (html) sendBody.html = html;

  let result;
  try {
    const sendRes = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${INBOUND_API_KEY}`,
      },
      body: JSON.stringify(sendBody),
    });
    result = await sendRes.json().catch(() => ({}));
    if (!sendRes.ok) {
      const detail = (result && (result.message || (result.error && result.error.message))) ||
        JSON.stringify(result).slice(0, 200);
      console.error("inbound-email: send failed", sendRes.status, result);
      return { statusCode: 500, body: `Send failed: ${sendRes.status} ${detail}` };
    }
  } catch (e) {
    console.error("inbound-email: send threw", e);
    return { statusCode: 500, body: "Send error" };
  }

  return { statusCode: 200, body: JSON.stringify({ forwarded: true, id: result.id }) };
};

function escapeHtml(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
