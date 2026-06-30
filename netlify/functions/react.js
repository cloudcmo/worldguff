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
 * Two flavours, same tab/endpoint, distinguished by target_player_id:
 *   - a real player_id   → reaction on that player's live prediction. Limited
 *                          to the curated PREDICTION_ALLOWED set.
 *   - ANTICIPATION_TARGET → an "anticipation" reaction on the upcoming match
 *                          itself (countdown view). Any single emoji allowed
 *                          (quick-pick set + free type/paste), validated to be
 *                          emoji-only so no arbitrary text reaches the sheet.
 *
 * One row per (fixture, target, reactor, emoji). Posting the same emoji again
 * removes it (Slack-style toggle). The live-match endpoint reads this tab in
 * its existing batched read, so DISPLAYING reactions costs no extra Sheets
 * read quota — only an actual tap writes.
 *
 * Sheet shape: reactions!A:E
 *   A=reacted_at | B=fixture_id | C=target_player_id | D=reactor_player_id | E=emoji
 *
 * The tab must exist with that header row, exactly like push_subscriptions /
 * favourites. If it's absent the read throws and we report it cleanly rather
 * than silently doing nothing.
 */

// Reactions on a player's PREDICTION are limited to this curated set — keep in
// sync with the picker in live-match.html. A tampered request can't inject
// arbitrary text on this path.
const PREDICTION_ALLOWED = new Set([
  "⚽", "🤖", "🍀", "😡", "😂", "🔥", "🤡", "💀", "🎯", "🙈",
]);

// The sentinel target for an "anticipation" reaction on the match itself.
const ANTICIPATION_TARGET = "__match__";

// Anticipation reactions allow ANY emoji (quick-pick + free type/paste), but
// must be EXACTLY ONE emoji — never a sentence or a string of emoji that could
// corrupt the cell. Three gates:
//   1. contains at least one pictographic/flag character;
//   2. nothing other than emoji code points remains (modifiers, ZWJ,
//      variation/keycap, regional indicators) — so no letters/words slip in;
//   3. it's a single grapheme cluster, so a flag / family / skin-tone emoji
//      counts as one, but "two flames" or "go england <flame>" are rejected.
function isSingleEmoji(s) {
  if (!s) return false;
  const hasPicto = /[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}]/u.test(s);
  if (!hasPicto) return false;
  const stripped = s.replace(
    /[\p{Extended_Pictographic}\p{Emoji_Component}\uFE0F\u200D\u20E3\u{1F1E6}-\u{1F1FF}]/gu,
    ""
  );
  if (stripped.length !== 0) return false;
  try {
    const seg = new Intl.Segmenter(undefined, { granularity: "grapheme" });
    return [...seg.segment(s)].length === 1;
  } catch {
    return [...s].length <= 8; // very old runtime: fall back to a code-point cap
  }
}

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
  // Validation depends on the target: anticipation (the match) accepts any
  // single emoji; a prediction accepts only the curated set.
  if (target_player_id === ANTICIPATION_TARGET) {
    if (!isSingleEmoji(emoji)) {
      return respond(400, { error: "Reactions must be a single emoji" });
    }
  } else if (!PREDICTION_ALLOWED.has(emoji)) {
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
