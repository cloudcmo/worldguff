// Lightweight email helper using Resend's REST API.
// Doesn't pull the resend npm package — just one fetch call.
//
// Required env vars:
//   RESEND_API_KEY      — your Resend API key (re_...)
//
// Sender domain (hello@pubquizdaily.com) must be verified in Resend.

const RESEND_ENDPOINT = "https://api.resend.com/emails";

async function sendEmail({ from, to, subject, text, html }) {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) {
    console.warn("RESEND_API_KEY not set — skipping email send");
    return { ok: false, skipped: true };
  }

  const body = { from, to, subject };
  if (text) body.text = text;
  if (html) body.html = html;

  try {
    const res = await fetch(RESEND_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      console.error("Resend send failed", res.status, data);
      return { ok: false, status: res.status, error: data };
    }
    return { ok: true, id: data.id };
  } catch (e) {
    console.error("Resend send threw", e);
    return { ok: false, error: e.message };
  }
}

module.exports = { sendEmail };
