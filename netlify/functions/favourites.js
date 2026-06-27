const {
  getRange,
  toObjects,
  appendRow,
  replaceSheetData,
  respond,
} = require("./_sheets");
const { verifyToken } = require("./_auth");

const MAX_FAVOURITES = 5;

/**
 * /favourites
 *   GET                            → current user's favourite_player_ids
 *   POST   { favourite_player_id } → add a favourite
 *   DELETE { favourite_player_id } → remove a favourite
 *
 * Mutual visibility is stored (we know who favourited whom), but reading
 * "who favourited me" is intentionally NOT a public endpoint — it'll come
 * out in the My Scores response when the rivalry view is built.
 *
 * Sheet shape: favourites!A:C
 *   A=favourited_at | B=player_id | C=favourite_player_id
 */
exports.handler = async (event) => {
  if (event.httpMethod === "OPTIONS") return respond(200, {});

  const user = verifyToken(event.headers.authorization);
  if (!user) return respond(401, { error: "Not logged in" });

  // GET = read my favourites ──────────────────────────────────────────
  // Lightweight: just the current user's favourite ids, for client-side
  // highlighting (e.g. on the leaderboard). No body required.
  if (event.httpMethod === "GET") {
    const favouriteRows = await getRange("favourites!A:C");
    const favourites = toObjects(favouriteRows);
    const ids = favourites
      .filter((f) => f.player_id === user.player_id)
      .map((f) => f.favourite_player_id);
    return respond(200, { favourite_player_ids: ids }, { "Cache-Control": "private, max-age=30, stale-while-revalidate=300" });
  }

  let body;
  try {
    body = JSON.parse(event.body || "{}");
  } catch {
    return respond(400, { error: "Invalid JSON" });
  }

  const targetId = body.favourite_player_id;
  if (!targetId) {
    return respond(400, { error: "favourite_player_id required" });
  }
  if (targetId === user.player_id) {
    return respond(400, { error: "You can't favourite yourself" });
  }

  // POST = add ───────────────────────────────────────────────────────
  if (event.httpMethod === "POST") {
    // Verify the target player actually exists
    const [playerRows, favouriteRows] = await Promise.all([
      getRange("players!A:F"),
      getRange("favourites!A:C"),
    ]);

    const players = toObjects(playerRows);
    if (!players.some((p) => p.player_id === targetId)) {
      return respond(404, { error: "Player not found" });
    }

    const favourites = toObjects(favouriteRows);

    // Only count favourites whose target still exists. Orphaned rows (pointing
    // at since-deleted accounts) must not count toward the cap, or you get
    // locked out of adding new ones while the Players page shows no stars.
    const existingPlayerIds = new Set(players.map((p) => p.player_id));
    const mine = favourites.filter(
      (f) =>
        f.player_id === user.player_id &&
        existingPlayerIds.has(f.favourite_player_id)
    );

    // Already favourited? Silent no-op (idempotent).
    if (mine.some((f) => f.favourite_player_id === targetId)) {
      return respond(200, { ok: true, already: true, count: mine.length });
    }

    if (mine.length >= MAX_FAVOURITES) {
      return respond(409, {
        error: `Max ${MAX_FAVOURITES} favourites — remove one first`,
        count: mine.length,
      });
    }

    const favourited_at = new Date().toISOString();
    await appendRow("favourites", [favourited_at, user.player_id, targetId]);

    return respond(200, {
      ok: true,
      count: mine.length + 1,
    });
  }

  // DELETE = remove ──────────────────────────────────────────────────
  if (event.httpMethod === "DELETE") {
    const favouriteRows = await getRange("favourites!A:C");
    if (!favouriteRows.length || favouriteRows.length < 2) {
      return respond(404, { error: "No favourites to remove" });
    }

    const headers = favouriteRows[0];
    const playerIdx = headers.indexOf("player_id");
    const favIdx = headers.indexOf("favourite_player_id");
    if (playerIdx === -1 || favIdx === -1) {
      return respond(500, { error: "favourites sheet shape is wrong" });
    }

    // Rebuild without the row matching (me → target). Other rows preserved.
    const kept = [];
    let removed = 0;
    for (let i = 1; i < favouriteRows.length; i++) {
      const row = favouriteRows[i];
      if (!row || !row.length) continue;
      const isMine = row[playerIdx] === user.player_id;
      const isTarget = row[favIdx] === targetId;
      if (isMine && isTarget) {
        removed++;
        continue;
      }
      // pad short rows to header length so sheet stays rectangular
      while (row.length < headers.length) row.push("");
      kept.push(row);
    }

    if (removed === 0) {
      return respond(404, { error: "You hadn't favourited that player" });
    }

    await replaceSheetData("favourites", kept);

    const myRemainingCount = kept.filter(
      (r) => r[playerIdx] === user.player_id
    ).length;

    return respond(200, { ok: true, count: myRemainingCount });
  }

  return respond(405, { error: "Method not allowed" });
};
