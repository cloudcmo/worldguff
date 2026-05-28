const { getRange, toObjects, respond, isTrue } = require("./_sheets");
const { signToken } = require("./_auth");
const crypto = require("crypto");

function hashPin(pin) {
  return crypto.createHash("sha256").update(pin + process.env.PIN_SALT).digest("hex");
}

exports.handler = async (event) => {
  if (event.httpMethod === "OPTIONS") return respond(200, {});
  if (event.httpMethod !== "POST") return respond(405, { error: "Method not allowed" });

  const { name, pin } = JSON.parse(event.body || "{}");
  if (!name || !pin) return respond(400, { error: "Name and PIN required" });

  // Normalise once: NFC collapses look-alike Unicode encodings so a name
  // typed one way matches the same name stored another way.
  const normName = name.normalize("NFC").trim().toLowerCase();

  // Reject anything outside letters/numbers/spaces (emoji, symbols, control
  // chars). Mirrors the registration rule so bad names can't slip in via a
  // direct POST that bypasses the form.
  if (!/^[a-z0-9 ]+$/.test(normName)) {
    return respond(400, { error: "Name contains invalid characters" });
  }

  // Read all 6 columns: player_id | screen_name | real_name | pin_hash | joined | is_admin
  const rows = await getRange("players!A:F");
  const players = toObjects(rows);

  // Players log in with their screen_name (what they call themselves in-game).
  // The form field is still labelled "Your name" — we just match it against
  // screen_name on the backend.
  const player = players.find(
    (p) => (p.screen_name || "").normalize("NFC").trim().toLowerCase() === normName
  );

  if (!player) return respond(401, { error: "Name not found" });
  if (player.pin_hash !== hashPin(pin)) return respond(401, { error: "Wrong PIN" });

  const token = signToken({
    player_id: player.player_id,
    screen_name: player.screen_name,
    is_admin: isTrue(player.is_admin),
  });

  return respond(200, {
    token,
    player_id: player.player_id,
    screen_name: player.screen_name,
    real_name: player.real_name || "",
    is_admin: isTrue(player.is_admin),
  });
};
