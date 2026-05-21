const { getRange, toObjects, isTrue, respond } = require("./_sheets");
const { verifyToken } = require("./_auth");

exports.handler = async (event) => {
  if (event.httpMethod === "OPTIONS") return respond(200, {});

  // Logged-out callers (the "See the table" CTA) still get the leaderboard,
  // they just don't get any favourite stars. Only do the favourites lookup
  // when there's a valid user.
  const user = verifyToken(event.headers.authorization);

  const sheetReads = [
    getRange("players!A:F"),
    getRange("predictions!A:G"),
    getRange("gp_responses!A:F"),
    getRange("fixtures!A:L"),
  ];
  if (user) sheetReads.push(getRange("favourites!A:C"));

  const sheetResults = await Promise.all(sheetReads);
  const [playerRows, predRows, gpResponseRows, fixtureRows, favouriteRows] = sheetResults;

  const players = toObjects(playerRows);
  const predictions = toObjects(predRows);
  const gpResponses = toObjects(gpResponseRows);
  const fixtures = toObjects(fixtureRows);

  // Set of player_ids the current user has favourited (empty if logged-out)
  const myFavouriteIds = new Set(
    user && favouriteRows
      ? toObjects(favouriteRows)
          .filter((f) => f.player_id === user.player_id)
          .map((f) => f.favourite_player_id)
      : []
  );

  // Total live fixtures (used for "X/Y predicted" display)
  const total_fixtures = fixtures.filter(
    (f) => isTrue(f.live) && f.fixture_id
  ).length;

  // Build a lookup of fixture results & points configuration
  const fixtureMap = {};
  for (const f of fixtures) {
    if (f.fixture_id) fixtureMap[f.fixture_id] = f;
  }

  const board = players
    .filter((p) => p.player_id && p.screen_name)
    .map((p) => {
      const myPreds = predictions.filter((pr) => pr.player_id === p.player_id);
      const myGps = gpResponses.filter((r) => r.player_id === p.player_id);

      // Sum points
      const matchPoints = myPreds.reduce(
        (sum, pr) =>
          sum +
          (pr.points_awarded !== "" ? parseInt(pr.points_awarded || "0") : 0),
        0
      );
      const gpPoints = myGps.reduce(
        (sum, r) =>
          sum +
          (r.points_awarded !== "" ? parseInt(r.points_awarded || "0") : 0),
        0
      );

      // Count exact-score predictions: where the prediction matches the actual score
      const exactCount = myPreds.filter((pr) => {
        if (!pr.fixture_id || pr.pred_a === "" || pr.pred_b === "") return false;
        const f = fixtureMap[pr.fixture_id];
        if (!f || f.score_a === "" || f.score_b === "") return false;
        return (
          parseInt(pr.pred_a) === parseInt(f.score_a) &&
          parseInt(pr.pred_b) === parseInt(f.score_b)
        );
      }).length;

      return {
        player_id: p.player_id,
        screen_name: p.screen_name,
        real_name: p.real_name || "",
        is_admin: isTrue(p.is_admin),
        is_favourite: myFavouriteIds.has(p.player_id),
        points: matchPoints + gpPoints,
        match_points: matchPoints,
        gp_points: gpPoints,
        exact: exactCount,
        predictions: myPreds.length,
      };
    });

  // Sort: total points desc, then exact count desc, then screen_name alphabetical
  board.sort((a, b) => {
    if (b.points !== a.points) return b.points - a.points;
    if (b.exact !== a.exact) return b.exact - a.exact;
    return a.screen_name.localeCompare(b.screen_name);
  });

  // Assign ranks (handles ties: same points = same rank)
  let lastPts = null;
  let lastExact = null;
  let lastRank = 0;
  board.forEach((p, i) => {
    if (p.points === lastPts && p.exact === lastExact) {
      p.rank = lastRank;
    } else {
      p.rank = i + 1;
      lastRank = p.rank;
      lastPts = p.points;
      lastExact = p.exact;
    }
  });

  // ── Caching to stay under the Google Sheets 60-reads/min/user quota ──
  // The leaderboard body is identical for every viewer EXCEPT the per-user
  // `is_favourite` stars. So we cache differently depending on who's asking:
  //
  //   • Logged-OUT ("see the table" view): no per-user data at all, so we
  //     serve ONE shared copy from Netlify's edge for 60s. A whole crowd of
  //     logged-out viewers then costs ~1 set of sheet reads per minute.
  //
  //   • Logged-IN: the response contains this user's favourite stars, so it
  //     must NOT be shared at the edge (that would leak A's favourites to B).
  //     We cache it PRIVATE — only in that user's own browser — for 60s, which
  //     still kills the common burst: one person mashing refresh, or the live
  //     banner re-triggering loads, no longer re-reads the sheet every time.
  //
  // 60s staleness is fine here: the table only moves on a score sync or recalc,
  // and nobody watches the leaderboard goal-by-goal during a live match.
  const cacheHeaders = user
    ? {
        // Private = this browser only, never a shared/edge cache.
        "Cache-Control": "private, max-age=60",
      }
    : {
        // Public = shareable. Edge-cache for 60s across all logged-out viewers.
        "Cache-Control": "public, max-age=30, s-maxage=60",
        "Netlify-CDN-Cache-Control": "public, s-maxage=60",
      };

  return respond(200, { leaderboard: board, total_fixtures }, cacheHeaders);
};
