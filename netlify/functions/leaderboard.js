const { getRange, toObjects, isTrue, respond } = require("./_sheets");

exports.handler = async (event) => {
  if (event.httpMethod === "OPTIONS") return respond(200, {});

  // The leaderboard is now identical for every viewer (no per-user data), so
  // it can be served from a single shared edge cache — this is what keeps us
  // under Google's 60-reads/min quota when a crowd hits the table during a
  // live match. Personal favourite stars used to live here, which made the
  // response per-user and un-shareable; they've moved to the Players page
  // (their natural home), leaving this endpoint fully cacheable.

  const sheetReads = [
    getRange("players!A:G"),
    getRange("predictions!A:G"),
    getRange("gp_responses!A:F"),
    getRange("fixtures!A:L"),
  ];

  const sheetResults = await Promise.all(sheetReads);
  const [playerRows, predRows, gpResponseRows, fixtureRows] = sheetResults;

  const players = toObjects(playerRows);
  const predictions = toObjects(predRows);
  const gpResponses = toObjects(gpResponseRows);
  const fixtures = toObjects(fixtureRows);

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

      // Past-competition honours. Read from the `titles` column (G) of the
      // players tab: a whole number of previous Guff titles won. Rendered as
      // 🏆 per title on the table (🏆 not ⭐, since ⭐ means favourite/follow).
      // Blank / missing / non-numeric => 0. Identity is a human decision made
      // when you fill the cell; the code never guesses a winner from a name.
      const titles = Math.max(0, parseInt(p.titles || "0", 10) || 0);

      return {
        player_id: p.player_id,
        screen_name: p.screen_name,
        real_name: p.real_name || "",
        is_admin: isTrue(p.is_admin),
        points: matchPoints + gpPoints,
        match_points: matchPoints,
        gp_points: gpPoints,
        exact: exactCount,
        predictions: myPreds.length,
        titles,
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

  // Shared edge cache: one copy serves everyone for 60s. With this, a match-day
  // crowd of 50-60 players refreshing the table costs ~1 set of sheet reads per
  // minute instead of one set per view — which is what keeps us under Google's
  // 60-reads/min/user quota. 60s staleness is fine: the table only moves on a
  // score sync or recalc, and nobody watches it goal-by-goal during a match.
  return respond(
    200,
    { leaderboard: board, total_fixtures },
    {
      "Cache-Control": "public, max-age=30, s-maxage=60",
      "Netlify-CDN-Cache-Control": "public, s-maxage=60",
    }
  );
};
