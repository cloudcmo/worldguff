const { getRange, appendRow, toObjects, respond } = require("./_sheets");
const { signToken } = require("./_auth");
const { sendEmail } = require("./_email");
const crypto = require("crypto");

function hashPin(pin) {
  return crypto.createHash("sha256").update(pin + process.env.PIN_SALT).digest("hex");
}

// Fire off the new-player notification email. Never throws — failures are logged
// but must not affect the registration response.
async function notifyAdminOfNewPlayer(screen_name, real_name, totalPlayers) {
  try {
    const to = process.env.ADMIN_NOTIFY_EMAIL;
    const from = process.env.NOTIFY_FROM_EMAIL || "hello@pubquizdaily.com";
    if (!to) {
      console.warn("ADMIN_NOTIFY_EMAIL not set — skipping new-player notification");
      return;
    }

    const display = `${screen_name} (${real_name})`;
    const subject = `🤖 New Guffer: ${display}`;
    const text =
      `${real_name} just joined World Guff as "${screen_name}".\n\n` +
      `Total players now: ${totalPlayers}\n` +
      `Joined at: ${new Date().toLocaleString("en-GB", { timeZone: "Europe/London" })}\n\n` +
      `— GuffBot`;
    const html =
      `<div style="font-family:system-ui,sans-serif;color:#1a1610;line-height:1.5">` +
      `<p style="font-size:1.1rem"><strong>${escapeHtml(real_name)}</strong> just joined World Guff as <strong>${escapeHtml(screen_name)}</strong>. 🤖</p>` +
      `<p style="color:#555">Total players now: <strong>${totalPlayers}</strong></p>` +
      `<p style="color:#888;font-size:0.85rem">Joined at ${new Date().toLocaleString("en-GB", { timeZone: "Europe/London" })}</p>` +
      `<hr style="border:none;border-top:1px solid #eee;margin:1rem 0">` +
      `<p style="color:#999;font-size:0.85rem">— GuffBot</p>` +
      `</div>`;

    await sendEmail({ from, to, subject, text, html });
  } catch (e) {
    console.error("notifyAdminOfNewPlayer failed", e);
  }
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

exports.handler = async (event) => {
  // ── Registration deadline ──────────────────────────────────────
  // Entry closes at 19:00 BST (18:00 UTC) on Sunday 14 June 2026.
  const REGISTRATION_CLOSE_UTC = new Date("2026-06-14T18:00:00Z");
  if (new Date() >= REGISTRATION_CLOSE_UTC) {
    return respond(403, { error: "Registration is now closed. The tournament is underway and GuffBot is no longer accepting new Citizen-Predictors. Better luck next time." });
  }

  if (event.httpMethod === "OPTIONS") return respond(200, {});
  if (event.httpMethod !== "POST") return respond(405, { error: "Method not allowed" });

  const body = JSON.parse(event.body || "{}");
  // Normalise to NFC so look-alike Unicode encodings store and compare
  // consistently (and can't create two "identical-looking" screen names).
  const screen_name = (body.screen_name || "").normalize("NFC").trim();
  const real_name   = (body.real_name   || "").normalize("NFC").trim();
  const pin         = (body.pin         || "").trim();

  // ── Validation ──────────────────────────────────────────────────
  if (!screen_name || !real_name || !pin) {
    return respond(400, { error: "Screen name, real name and PIN all required" });
  }
  if (!/^\d{4,6}$/.test(pin)) {
    return respond(400, { error: "PIN must be 4–6 digits" });
  }
  if (screen_name.length < 2 || screen_name.length > 20) {
    return respond(400, { error: "Screen name must be 2–20 characters" });
  }
  // Letters, numbers and spaces only — no emoji, symbols or control chars.
  // Backstop against direct POSTs that bypass the form's own filtering.
  if (!/^[A-Za-z0-9 ]+$/.test(screen_name)) {
    return respond(400, { error: "Screen name can only use letters, numbers and spaces" });
  }
  if (real_name.length < 2 || real_name.length > 50) {
    return respond(400, { error: "Real name must be 2–50 characters" });
  }
  if (!/^[A-Za-z .'-]+$/.test(real_name)) {
    return respond(400, { error: "Real name can only use letters, spaces, hyphens and apostrophes" });
  }

  // ── Uniqueness check on screen_name (case-insensitive) ──────────
  // Columns now: player_id | screen_name | real_name | pin_hash | joined | is_admin
  const rows = await getRange("players!A:F");
  const players = toObjects(rows);

  const lcExisting = new Set(
    players.map((p) => (p.screen_name || "").normalize("NFC").trim().toLowerCase())
  );

  if (lcExisting.has(screen_name.toLowerCase())) {
    // Generate three available suggestions: base + random 2-99
    const suggestions = generateSuggestions(screen_name, lcExisting);
    return respond(409, {
      error: "That screen name is already taken",
      suggestions,
    });
  }

  // ── Write new player row ────────────────────────────────────────
  const player_id = crypto.randomUUID();
  const pin_hash  = hashPin(pin);
  const joined    = new Date().toISOString();

  await appendRow("players", [player_id, screen_name, real_name, pin_hash, joined, "FALSE"]);

  // Admin notification (non-blocking — won't fail registration if email errors)
  await notifyAdminOfNewPlayer(screen_name, real_name, players.length + 1);

  const token = signToken({ player_id, screen_name, is_admin: false });
  return respond(200, { token, player_id, screen_name });
};

// ── Helpers ────────────────────────────────────────────────────────

// Generates up to 3 suggested available screen names by appending a
// random 2-digit number. Tries up to 20 candidates to avoid the rare
// case where unlucky randoms keep colliding.
function generateSuggestions(base, lcExistingSet) {
  const out = [];
  const seen = new Set();
  let attempts = 0;
  while (out.length < 3 && attempts < 20) {
    attempts++;
    const n = 2 + Math.floor(Math.random() * 98); // 2..99
    const candidate = `${base}${n}`;
    if (seen.has(candidate)) continue;
    seen.add(candidate);
    if (lcExistingSet.has(candidate.toLowerCase())) continue;
    if (candidate.length > 20) continue;
    out.push(candidate);
  }
  return out;
}
