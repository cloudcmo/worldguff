// Phishing checks for the inbound World Guff forwarder.
//
// The World Guff inbox address is public, so it attracts phishing (fake
// Anthropic billing, fake Revolut, etc.). The forwarder re-sends mail from our
// own verified domain, which strips the original sender's reputation and makes
// junk look trusted. These checks spot the common tells so the forward can be
// clearly labelled and its links disabled.
//
// Pure functions, no network. `assess()` returns { suspect, reasons[] }.

// Brands that get impersonated, with the domains they genuinely send from.
const BRANDS = [
  { words: ["anthropic", "claude"], domains: ["anthropic.com", "claude.ai", "claude.com"] },
  { words: ["revolut"], domains: ["revolut.com"] },
  { words: ["paypal"], domains: ["paypal.com", "paypal.co.uk"] },
  { words: ["apple", "icloud"], domains: ["apple.com", "icloud.com"] },
  { words: ["amazon"], domains: ["amazon.com", "amazon.co.uk"] },
  { words: ["microsoft", "outlook", "office 365", "office365"], domains: ["microsoft.com", "outlook.com"] },
  { words: ["google", "gmail"], domains: ["google.com", "gmail.com"] },
  { words: ["netflix"], domains: ["netflix.com"] },
  { words: ["hmrc"], domains: ["hmrc.gov.uk", "gov.uk"] },
  { words: ["netlify"], domains: ["netlify.com"] },
  { words: ["resend"], domains: ["resend.com", "resend.dev"] },
  { words: ["dhl"], domains: ["dhl.com", "dhl.co.uk"] },
  { words: ["royal mail"], domains: ["royalmail.com"] },
];

// Lookalike spellings seen in the wild (e.g. "anthorpic").
const LOOKALIKES = /anthorpic|antrhopic|anthropik|anthr0pic|revoIut|rev0lut|paypa1|micros0ft|app1e/i;

const URGENCY = [
  "update your account", "update account information", "update your payment",
  "payment information", "billing address", "payment was unsuccessful",
  "was unsuccessful", "payment not processed", "payment failed",
  "verify your account", "verify your identity", "confirm your account",
  "account suspension", "account will be suspended", "service interruption",
  "unusual activity", "review your account", "action needed", "action required",
  "urgent reminder", "password expires", "unlock your account",
];

// Two-part public suffixes we care about, so "a.b.co.uk" -> "b.co.uk".
const TWO_PART_TLDS = ["co.uk", "org.uk", "gov.uk", "ac.uk", "me.uk", "com.au", "co.nz"];

function emailDomain(addr) {
  const m = String(addr || "").match(/@([a-z0-9.-]+)/i);
  return m ? m[1].toLowerCase().replace(/\.$/, "") : "";
}

function orgDomain(domain) {
  const parts = String(domain || "").toLowerCase().split(".").filter(Boolean);
  if (parts.length <= 2) return parts.join(".");
  const lastTwo = parts.slice(-2).join(".");
  return TWO_PART_TLDS.includes(lastTwo) ? parts.slice(-3).join(".") : lastTwo;
}

function displayName(from) {
  const s = String(from || "");
  const i = s.indexOf("<");
  return (i > 0 ? s.slice(0, i) : "").replace(/["']/g, "").trim();
}

// Headers from Resend may be an object (lowercase or mixed keys, string or
// array values) or an array of {name, value}. Normalise to lowercase map of
// arrays.
function normaliseHeaders(h) {
  const out = {};
  const add = (k, v) => {
    if (!k) return;
    const key = String(k).toLowerCase();
    (out[key] = out[key] || []).push(...(Array.isArray(v) ? v : [v]).map(String));
  };
  if (Array.isArray(h)) h.forEach((x) => x && add(x.name || x.key, x.value));
  else if (h && typeof h === "object") Object.keys(h).forEach((k) => add(k, h[k]));
  return out;
}

// Pull header lines out of a raw RFC 822 message (top block only).
function headersFromRaw(raw) {
  const head = String(raw || "").split(/\r?\n\r?\n/)[0] || "";
  const unfolded = head.replace(/\r?\n[ \t]+/g, " ");
  const out = {};
  unfolded.split(/\r?\n/).forEach((line) => {
    const i = line.indexOf(":");
    if (i > 0) {
      const k = line.slice(0, i).trim().toLowerCase();
      (out[k] = out[k] || []).push(line.slice(i + 1).trim());
    }
  });
  return out;
}

function authResult(authLines, mech) {
  const re = new RegExp(`\\b${mech}=(pass|fail|softfail|neutral|none|temperror|permerror|policy)`, "i");
  for (const line of authLines) {
    const m = line.match(re);
    if (m) return m[1].toLowerCase();
  }
  return null;
}

/**
 * @param {object} p
 * @param {string} p.from     original From header (may include display name)
 * @param {string} p.replyTo  original Reply-To (optional)
 * @param {string} p.subject
 * @param {string} p.text
 * @param {string} p.html
 * @param {object} p.headers  normalised header map (lowercase keys -> arrays)
 */
function assess({ from, replyTo, subject, text, html, headers }) {
  const reasons = [];
  const h = headers || {};
  const fromDomain = emailDomain(from);
  const fromOrg = orgDomain(fromDomain);
  const name = displayName(from).toLowerCase();

  // 1. Sender authentication, as recorded by the receiving server.
  const auth = [...(h["authentication-results"] || []), ...(h["arc-authentication-results"] || [])];
  if (auth.length) {
    const dmarc = authResult(auth, "dmarc");
    const spf = authResult(auth, "spf");
    const dkim = authResult(auth, "dkim");
    if (dmarc === "fail") reasons.push(`DMARC failed: this did not really come from ${fromDomain || "the claimed sender"}`);
    else if (spf && spf !== "pass" && dkim !== "pass") reasons.push(`Sender checks failed (SPF ${spf}, DKIM ${dkim || "none"})`);
  }

  // 2. Replies routed to a different organisation from the sender.
  const rt = replyTo || (h["reply-to"] || [])[0] || "";
  const rtOrg = orgDomain(emailDomain(rt));
  if (rtOrg && fromOrg && rtOrg !== fromOrg) {
    reasons.push(`Reply-To goes to ${emailDomain(rt)}, not the sender's domain ${fromDomain}`);
  }

  // 3. Lookalike spelling in the sender address or name.
  if (LOOKALIKES.test(fromDomain) || LOOKALIKES.test(name)) {
    reasons.push(`Lookalike spelling in the sender: ${from}`);
  }

  // 4. Brand named by the sender, but not sent from that brand's domain.
  for (const b of BRANDS) {
    const named = b.words.some((w) => name.includes(w));
    const fromBrand = b.domains.some((d) => fromOrg === orgDomain(d));
    if (named && !fromBrand) {
      reasons.push(`Sender calls itself "${displayName(from)}" but the address is ${fromDomain || "unknown"}`);
      break;
    }
  }

  // 5. Classic account/payment pressure wording, with a link to click.
  const body = `${subject || ""}\n${text || ""}\n${String(html || "").replace(/<[^>]+>/g, " ")}`.toLowerCase();
  const hits = URGENCY.filter((p) => body.includes(p));
  const hasLink = /href\s*=\s*["']?https?:/i.test(html || "") || /https?:\/\//i.test(text || "");
  if (hits.length && hasLink) {
    reasons.push(`Account/payment pressure wording ("${hits.slice(0, 3).join('", "')}") with a link to click`);
  }

  return { suspect: reasons.length > 0, reasons };
}

// Make links unclickable: drop hrefs and remote images, defang URLs in text.
function defangHtml(html) {
  return String(html || "")
    .replace(/\shref\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/(<img\b[^>]*?)\ssrc\s*=\s*("https?:[^"]*"|'https?:[^']*'|https?:[^\s>]+)/gi, "$1")
    .replace(/<form\b[\s\S]*?<\/form>/gi, "[form removed]");
}

function defangText(text) {
  return String(text || "").replace(/\bhttp(s?):\/\//gi, "hxxp$1://");
}

module.exports = { assess, defangHtml, defangText, normaliseHeaders, headersFromRaw, orgDomain };
