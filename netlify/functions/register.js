const { getRange, appendRow, toObjects, respond } = require("./_sheets");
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

  const token = signToken({ player_id, name: trimmedName, is_admin: false });
  return respond(200, { token, player_id, name: trimmedName });
};
