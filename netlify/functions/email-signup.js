// email-signup.js — "Never miss a Guff again" leaderboard lozenge.
//
// POST /api/email-signup   (JWT required)
// Body: { email }
//
// No standalone mailing-list tab and no Resend integration (simplified
// 2026-07-09 — see email-capture-build-plan.md). The email is written
// straight into the logged-in player's OWN row on the "players" tab,
// column H, so it's already tied to a screen_name/real_name with zero
// extra lookups. Gating on the JWT is what makes this safe without a
// honeypot or separate de-dupe tab: only a real logged-in player can hit
// this endpoint, and each submit can only ever touch that player's own row.
//
// Returns:
//   200 { ok: true }                — saved (or already on file, idempotent)
//   400 { error: "..." }            — validation failure
//   401 { error: "Not logged in" }  — missing/invalid JWT
//   404 { error: "Player not found" } — JWT valid but player_id vanished
//     from the sheet (shouldn't happen; belt-and-braces)

const { getRange, updateCell, respond } = require("./_sheets");
const { verifyToken } = require("./_auth");

// Column H on the players tab holds the captured email address. Existing
// columns A-G are player_id | screen_name | real_name | pin_hash | joined |
// is_admin | titles — see register.js / leaderboard.js. Add an "email"
// label to H1 by hand in the Sheet; the API doesn't need it, but it keeps
// the tab readable.
const EMAIL_COL = "H";
const EMAIL_COL_INDEX = 7; // zero-based column index for H

exports.handler = async (event) => {
  if (event.httpMethod === "OPTIONS") return respond(200, {});
  if (event.httpMethod !== "POST") return respond(405, { error: "Method not allowed" });

  const user = verifyToken(event.headers.authorization);
  if (!user) return respond(401, { error: "Not logged in" });

  let body;
  try {
    body = JSON.parse(event.body || "{}");
  } catch {
    return respond(400, { error: "Invalid JSON" });
  }

  const email = (body.email || "").trim().toLowerCase();

  if (!email) return respond(400, { error: "Email is required" });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return respond(400, { error: "That doesn't look like a valid email address" });
  }
  if (email.length > 254) return respond(400, { error: "Email address too long" });

  try {
    const rows = await getRange(`players!A:${EMAIL_COL}`);

    // rows[0] is the header; player rows start at index 1 (sheet row 2).
    const rowIndex = rows.findIndex((r, i) => i > 0 && r[0] === user.player_id);
    if (rowIndex === -1) return respond(404, { error: "Player not found" });

    const existing = (rows[rowIndex][EMAIL_COL_INDEX] || "").trim().toLowerCase();
    if (existing === email) {
      // Already on file with this exact address — nothing to write.
      return respond(200, { ok: true });
    }

    const sheetRow = rowIndex + 1; // rows[] is 0-indexed; sheet rows are 1-indexed
    await updateCell(`players!${EMAIL_COL}${sheetRow}`, email);

    return respond(200, { ok: true });
  } catch (e) {
    console.error("email-signup error:", e);
    return respond(500, { error: "Failed to save — try again later" });
  }
};
