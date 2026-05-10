const { getRange, appendRow, toObjects, respond } = require("./_sheets");
const { signToken } = require("./_auth");
const { sendEmail } = require("./_email");
const crypto = require("crypto");

function hashPin(pin) {
  return crypto.createHash("sha256").update(pin + process.env.PIN_SALT).digest("hex");
}

// Fire off the new-player notification email. Never throws — failures are logged
// but must not affect the registration response.
async function notifyAdminOfNewPlayer(name, totalPlayers) {
  try {
    const to = process.env.ADMIN_NOTIFY_EMAIL;
    const from = process.env.NOTIFY_FROM_EMAIL || "hello@pubquizdaily.com";
    if (!to) {
      console.warn("ADMIN_NOTIFY_EMAIL not set — skipping new-player notification");
      return;
    }

    const subject = `🤖 New Guffer: ${name}`;
    const text =
      `${name} just joined World Guff.\n\n` +
      `Total players now: ${totalPlayers}\n` +
      `Joined at: ${new Date().toLocaleString("en-GB", { timeZone: "Europe/London" })}\n\n` +
      `— GuffBot`;
    const html =
      `<div style="font-family:system-ui,sans-serif;color:#1a1610;line-height:1.5">` +
      `<p style="font-size:1.1rem"><strong>${escapeHtml(name)}</strong> just joined World Guff. 🤖</p>` +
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
  if (event.httpMethod === "OPTIONS") return respond(200, {});
  if (event.httpMethod !== "POST") return respond(405, { error: "Method not allowed" });

  const { name, pin } = JSON.parse(event.body || "{}");

  if (!name || !pin) return respond(400, { error: "Name and PIN required" });
  if (!/^\d{4,6}$/.test(pin)) return respond(400, { error: "PIN must be 4–6 digits" });

  const trimmedName = name.trim();
  if (trimmedName.length < 2) return respond(400, { error: "Name too short" });

  const rows = await getRange("players!A:E");
  const players = toObjects(rows);

  const existing = players.find(
    (p) => p.name.toLowerCase() === trimmedName.toLowerCase()
  );
  if (existing) return respond(409, { error: "That name is already taken — pick another or ask Carl to reset your PIN" });

  const player_id = crypto.randomUUID();
  const pin_hash = hashPin(pin);
  const joined = new Date().toISOString();

  // columns: player_id | name | pin_hash | joined | is_admin
  await appendRow("players", [player_id, trimmedName, pin_hash, joined, "FALSE"]);

  // Fire admin notification (non-blocking semantics — won't fail registration if it errors)
  await notifyAdminOfNewPlayer(trimmedName, players.length + 1);

  const token = signToken({ player_id, name: trimmedName, is_admin: false });
  return respond(200, { token, player_id, name: trimmedName });
};
