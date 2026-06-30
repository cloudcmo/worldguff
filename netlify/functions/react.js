const {
  getRange,
  toObjects,
  appendRow,
  replaceSheetData,
  respond,
} = require("./_sheets");
const { verifyToken } = require("./_auth");

/**
 * /react  — emoji reactions on other players' live score predictions.
 *
 *   POST { fixture_id, target_player_id, emoji }  → TOGGLE my reaction
 *
 * One row per (fixture, target prediction, reactor, emoji). Posting the same
 * emoji again removes it (Slack-style toggle). The live-match endpoint reads
 * this tab inside its existing batched read, so DISPLAYING reactions costs no
 * extra Sheets read quota — only an actual tap writes.
 *
 * Sheet shape: reactions!A:E
 *   A=reacted_at | B=fixture_id | C=target_player_id | D=reactor_player_id | E=emoji
 *
 * The tab must exist with that header row, exactly like push_subscriptions /
 * favourites. If it's absent the read throws and we report it cleanly rather
 * than silently doing nothing.
 */

// Server-side allowlist — the client can only ever store one of these, so a
// tampered request can't inject arbitrary text into the sheet. Keep in sync
// with the picker in live-match.html.
const ALLOWED = new Set([
  "⚽", "🤖", "🍀", "😡", "😂", "🔥", "🤡", "💀", "🎯", "🙈",
]);

exports.handler = async (event) => {
  if (event.httpMethod === "OPTIONS") return respond(200, {});

  const user = verifyToken(event.headers.authorization);
  if (!user) return respond(401, { error: "Not logged in" });

  if (event.httpMethod !== "POST") {
    return respond(405, { error: "Method not allowed" });
  }

  let body;
  try {
    body = JSON.parse(event.body || "{}");
  } catch {
    return respond(400, { error: "Invalid JSON" });
  }

  const fixture_id = (body.fixture_id || "").trim();
  const target_player_id = (body.target_player_id || "").trim();
  const emoji = (body.emoji || "").trim();

  if (!fixture_id || !target_player_id || !emoji) {
    return respond(400, {
      error: "fixture_id, target_player_id and emoji are required",
    });
  }
  if (!ALLOWED.has(emoji)) {
    return respond(400, { error: "Unknown reaction" });
  }

  let rows;
  try {
    rows = await getRange("reactions!A:E");
  } catch (e) {
    // Missing tab / transient read failure — don't pretend it worked.
    return respond(503, { error: "Reactions unavailable", detail: String(e && e.message || e) });
  }

  const headers = (rows && rows[0]) || [
    "reacted_at", "fixture_id", "target_player_id", "reactor_player_id", "emoji",
  ];
  const fxIdx = headers.indexOf("fixture_id");
  const targetIdx = headers.indexOf("target_player_id");
  const reactorIdx = headers.indexOf("reactor_player_id");
  const emojiIdx = headers.indexOf("emoji");
  if ([fxIdx, targetIdx, reactorIdx, emojiIdx].some((i) => i === -1)) {
    return respond(500, { error: "reactions sheet shape is wrong" });
  }

  const matches = (row) =>
    row &&
    row[fxIdx] === fixture_id &&
    row[targetIdx] === target_player_id &&
    row[reactorIdx] === user.player_id &&
    row[emojiIdx] === emoji;

  // Already there? Toggle OFF — rebuild the tab without that one row.
  const dataRows = (rows || []).slice(1);
  const hasMine = dataRows.some(matches);

  if (hasMine) {
    const kept = dataRows
      .filter((row) => row && row.length && !matches(row))
      .map((row) => {
        while (row.length < headers.length) row.push("");
        return row;
      });
    await replaceSheetData("reactions", kept);
    return respond(200, { ok: true, active: false, emoji });
  }

  // Not there? Toggle ON — append (atomic, no read-modify-write race).
  const reacted_at = new Date().toISOString();
  await appendRow("reactions", [
    reacted_at, fixture_id, target_player_id, user.player_id, emoji,
  ]);
  return respond(200, { ok: true, active: true, emoji });
};
