// Leaderboard endpoint.
//
// Returns the ranking plus, for each player, a `delta` field showing how
// many points they're earning (or have just earned) from the "anchor"
// match. The anchor is the current live match if one is in play, otherwise
// the most recently finished match. When no live or finished match exists,
// the response carries `anchor: null` and every player's `delta` is null —
// the UI then hides the delta column entirely.
//
// Anchor selection uses live_state.live as the source of truth for "in
// play right now" — not score-population in the fixtures sheet, because
// sync-scores writes the running score there throughout the match, not
// just at full-time. This matches the rule the Live Match page now uses.
//
// Response shape (unchanged keys preserved; only `delta` per player and
// `anchor` top-level are new):
//   {
//     leaderboard: [{ ..., delta: number | null }],
//     total_fixtures,
//     anchor: { is_live, team_a, team_b, flag_a, flag_b, score_a, score_b, minute? } | null
//   }
//
// Response is identical for every viewer, so the existing shared edge
// cache (60s) still applies.

const { getRange, toObjects, isTrue, respond } = require("./_sheets");

exports.handler = async (event) => {
  if (event.httpMethod === "OPTIONS") return respond(200, {});

  const sheetReads = [
    getRange("players!A:G"),
    getRange("predictions!A:G"),
    getRange("gp_responses!A:F"),
    getRange("fixtures!A:L"),
    getRange("live_state!A:C").catch(() => []),
  ];

  const [playerRows, predRows, gpResponseRows, fixtureRows, stateRows] =
    await Promise.all(sheetReads);

  const players = toObjects(playerRows);
  const predictions = toObjects(predRows);
  const gpResponses = toObjects(gpResponseRows);
  const fixtures = toObjects(fixtureRows);

  // ── Parse live_state cache ──────────────────────────────────────────
  let liveSnapshot = [];
  if (stateRows && stateRows.length >= 2) {
    const row = stateRows[1] || [];
    try { liveSnapshot = JSON.parse(row[1] || "[]"); } catch { liveSnapshot = []; }
  }
  const liveById = {};
  const liveFixtureIds = new Set();
  for (const m of liveSnapshot) {
    if (m && m.fixture_id) {
      liveById[m.fixture_id] = m;
      liveFixtureIds.add(m.fixture_id);
    }
  }

  const liveFixturesAll = fixtures.filter(
    (f) => isTrue(f.live) && f.fixture_id
  );
  const total_fixtures = liveFixturesAll.length;

  const fixtureMap = {};
  for (const f of fixtures) {
    if (f.fixture_id) fixtureMap[f.fixture_id] = f;
  }

  // ── Identify the anchor fixture ─────────────────────────────────────
  // Priority 1: a fixture currently in live_state.live (genuinely in play).
  // Priority 2: most recent finished — kickoff is in the past, score is
  //             populated in the fixtures sheet, AND it's NOT currently in
  //             live_state. That last condition is the lesson from the
  //             Live Match bug: score in fixtures sheet appears mid-match,
  //             so we can't use it alone as a "finished" signal.
  let anchorFixture = null;
  let anchorIsLive = false;

  const inPlay = liveFixturesAll.filter((f) =>
    liveFixtureIds.has(f.fixture_id)
  );

  if (inPlay.length > 0) {
    // Earliest kickoff if more than one's running concurrently
    anchorFixture = inPlay
      .slice()
      .sort((a, b) => new Date(a.kickoff_utc) - new Date(b.kickoff_utc))[0];
    anchorIsLive = true;
  } else {
    const now = new Date();
    const finished = liveFixturesAll
      .filter((f) => !liveFixtureIds.has(f.fixture_id))
      .filter((f) => f.score_a !== "" && f.score_b !== "")
      .filter((f) => {
        const ko = new Date(f.kickoff_utc);
        return !isNaN(ko) && ko < now;
      })
      .sort((a, b) => new Date(b.kickoff_utc) - new Date(a.kickoff_utc));
    if (finished.length > 0) {
      anchorFixture = finished[0];
      anchorIsLive = false;
    }
  }

  // ── Delta calculator (per player) ───────────────────────────────────
  // Computed on-the-fly using the fixture's points_result / points_exact
  // columns. This works identically for both live and finished anchors —
  // we don't need to wait for score.js to write points_awarded for the
  // live case. For finished anchors, it produces the same number that
  // score.js would have written, since the scoring rule is the same.
  function computeDelta(playerPreds) {
    if (!anchorFixture) return null;

    const pred = playerPreds.find(
      (p) => p.fixture_id === anchorFixture.fixture_id
    );
    if (!pred || pred.pred_a === "" || pred.pred_b === "") return 0;

    const predA = parseInt(pred.pred_a);
    const predB = parseInt(pred.pred_b);
    if (isNaN(predA) || isNaN(predB)) return 0;

    let scoreA, scoreB;
    if (anchorIsLive) {
      const live = liveById[anchorFixture.fixture_id] || {};
      scoreA = live.score_a != null ? parseInt(live.score_a) : 0;
      scoreB = live.score_b != null ? parseInt(live.score_b) : 0;
    } else {
      scoreA = parseInt(anchorFixture.score_a);
      scoreB = parseInt(anchorFixture.score_b);
    }
    if (isNaN(scoreA) || isNaN(scoreB)) return 0;

    const pointsResult = parseInt(anchorFixture.points_result || "2");
    const pointsExact = parseInt(anchorFixture.points_exact || "5");

    if (predA === scoreA && predB === scoreB) return pointsExact;
    if (Math.sign(predA - predB) === Math.sign(scoreA - scoreB)) return pointsResult;
    return 0;
  }

  // ── Build board ─────────────────────────────────────────────────────
  const board = players
    .filter((p) => p.player_id && p.screen_name)
    .map((p) => {
      const myPreds = predictions.filter((pr) => pr.player_id === p.player_id);
      const myGps = gpResponses.filter((r) => r.player_id === p.player_id);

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

      const exactCount = myPreds.filter((pr) => {
        if (!pr.fixture_id || pr.pred_a === "" || pr.pred_b === "") return false;
        const f = fixtureMap[pr.fixture_id];
        if (!f || f.score_a === "" || f.score_b === "") return false;
        return (
          parseInt(pr.pred_a) === parseInt(f.score_a) &&
          parseInt(pr.pred_b) === parseInt(f.score_b)
        );
      }).length;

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
        delta: computeDelta(myPreds),
      };
    });

  // Sort: total points desc, exact count desc, screen_name asc
  // (Exact count remains a meaningful tiebreaker even though it's no
  // longer rendered on the table.)
  board.sort((a, b) => {
    if (b.points !== a.points) return b.points - a.points;
    if (b.exact !== a.exact) return b.exact - a.exact;
    return a.screen_name.localeCompare(b.screen_name);
  });

  // Assign ranks (ties share a rank)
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

  // ── Anchor info for the header tagline ──────────────────────────────
  let anchorInfo = null;
  if (anchorFixture) {
    if (anchorIsLive) {
      const live = liveById[anchorFixture.fixture_id] || {};
      anchorInfo = {
        is_live: true,
        team_a: anchorFixture.team_a,
        team_b: anchorFixture.team_b,
        flag_a: anchorFixture.flag_a || "",
        flag_b: anchorFixture.flag_b || "",
        score_a: live.score_a != null ? parseInt(live.score_a) : 0,
        score_b: live.score_b != null ? parseInt(live.score_b) : 0,
        minute: live.minute || "0",
      };
    } else {
      anchorInfo = {
        is_live: false,
        team_a: anchorFixture.team_a,
        team_b: anchorFixture.team_b,
        flag_a: anchorFixture.flag_a || "",
        flag_b: anchorFixture.flag_b || "",
        score_a: parseInt(anchorFixture.score_a),
        score_b: parseInt(anchorFixture.score_b),
      };
    }
  }

  return respond(
    200,
    { leaderboard: board, total_fixtures, anchor: anchorInfo },
    {
      "Cache-Control": "public, max-age=30, s-maxage=60",
      "Netlify-CDN-Cache-Control": "public, s-maxage=60",
    }
  );
};
