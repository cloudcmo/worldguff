const { getRange, toObjects, respond } = require("./_sheets");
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

  const rows = await getRange("players!A:E");
  const players = toObjects(rows);

  const player = players.find(
    (p) => p.name.toLowerCase() === name.trim().toLowerCase()
  );

  if (!player) return respond(401, { error: "Name not found" });
  if (player.pin_hash !== hashPin(pin)) return respond(401, { error: "Wrong PIN" });

  const token = signToken({
    player_id: player.player_id,
    name: player.name,
    is_admin: player.is_admin === "TRUE",
  });

  return respond(200, {
    token,
    player_id: player.player_id,
    name: player.name,
    is_admin: player.is_admin === "TRUE",
  });
};
