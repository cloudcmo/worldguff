const { getRange, toObjects, updateCell, respond } = require("./_sheets");
const { verifyToken } = require("./_auth");
const crypto = require("crypto");

function hashPin(pin) {
  return crypto.createHash("sha256").update(pin + process.env.PIN_SALT).digest("hex");
}

exports.handler = async (event) => {
  if (event.httpMethod === "OPTIONS") return respond(200, {});
  if (event.httpMethod !== "POST") return respond(405, { error: "Method not allowed" });

  const user = verifyToken(event.headers.authorization);
  if (!user || !user.is_admin) return respond(403, { error: "Admin only" });

  const { player_id, new_pin } = JSON.parse(event.body || "{}");
  if (!player_id || !new_pin) return respond(400, { error: "player_id and new_pin required" });
  if (!/^\d{4,6}$/.test(new_pin)) return respond(400, { error: "PIN must be 4–6 digits" });

  // Columns: A=player_id | B=screen_name | C=real_name | D=pin_hash | E=joined | F=is_admin
  const rows = await getRange("players!A:F");
  const players = toObjects(rows);

  const rowIndex = players.findIndex((p) => p.player_id === player_id);
  if (rowIndex === -1) return respond(404, { error: "Player not found" });

  // Row 1 is headers, so player row is rowIndex + 2.
  // pin_hash now lives in column D (was C before the screen_name/real_name split).
  const sheetRow = rowIndex + 2;
  await updateCell(`players!D${sheetRow}`, hashPin(new_pin));

  return respond(200, { ok: true, message: `PIN reset for ${players[rowIndex].screen_name}` });
};
