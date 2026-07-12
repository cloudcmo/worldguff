// Leaderboard endpoint.
//
// Returns the ranking plus, for each player, a `last5_points` field showing
// how many points they've earned across the last 5 GLOBALLY-scored fixtures
// (the same fixed window used for the `form` W/L icons) — not a calendar
// "game day". A day can hold anywhere from 1 to a dozen matches, which made
// the old day-based delta line up with a different number of dots in the
// form strip every time; pinning both to the same 5 fixtures keeps the two
// numbers visually consistent (was raised by Carl on 2026-07-04).
//
// last5_points is null when fewer than 1 fixture has been scored at all
// (very start of tournament) — see last5_count for how many of the 5 slots
// are actually filled early on. It sums each prediction's banked
// points_awarded, so a Penalty Lottery gamble on one of those 5 fixtures
// (±points_advance) is automatically included — no separate bonus lookup
// needed, and it can legitimately go negative if a shootout pick lost.
//
// `anchor` is preserved for the live match banner; it is independent of
// last5_points and still reflects the currently-live (or most-recent) match.
//
// Response shape:
//   {
//     leaderboard: [{ ..., last5_points: number | null, form: [...] }],
//     total_fixtures,
//     anchor: { is_live, team_a, team_b, ... } | null,
//     last5_label: "Last 5 played",
//     last5_count: number,   // < 5 early in the tournament
//   }

const { getRanges, toObjects, isTrue, respond } = require("./_sheets");
const { firstGoalTiebreak } = require("./_scoring");

exports.handler = async (event) => {
  if (event.httpMethod === "OPTIONS") return respond(200, {});

  // One batched read for all six ranges (counts as a single read request).
  // predictions/fixtures widened to A:Z (was A:G / A:L) so pred_advance,
  // went_to_pens and actual_winner come through — needed to tell a plain
  // exact-score form icon apart from a Penalty Lottery call on that same
  // exact draw (🔥/🤦🏻‍♂️/🐔 below).
  // general_predictions is read for the final-table tiebreak (nearness to
  // the Final's first-goal minute — see _scoring.firstGoalTiebreak).
  const [playerRows, predRows, gpResponseRows, fixtureRows, stateRows, gpRows] =
    await getRanges([
      "players!A:G",
      "predictions!A:Z",
      "gp_responses!A:F",
      "fixtures!A:Z",
      "live_state!A:C",
      "general_predictions!A:Z",
    ]);

  const players = toObjects(playerRows);
  const predictions = toObjects(predRows);
  const gpResponses = toObjects(gpResponseRows);
  const fixtures = toObjects(fixtureRows);
  const generalPredictions = toObjects(gpRows);

  // Final-table tiebreak — inactive (and thus a no-op on the sort) until the
  // first-goal GP's correct_answer is entered after the Final.
  const fgTb = firstGoalTiebreak(generalPredictions, gpResponses);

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

  // ── Last 5 played (shared by `form` icons and `last5_points`) ────────
  // Same fixture set for every player, oldest→newest, so the two numbers
  // always describe the same 5 matches. "Scored" here means the fixtures
  // sheet carries a score, which — same caveat as everywhere else this
  // pattern is used — can also be a live match's running score; that's
  // fine for last5_points (points_awarded is blank until full time, so an
  // in-progress fixture just contributes 0 rather than a premature figure).
  const last5Fixtures = liveFixturesAll
    .filter((f) => f.score_a !== "" && f.score_b !== "" && f.kickoff_utc)
    .sort((a, b) => new Date(b.kickoff_utc) - new Date(a.kickoff_utc))
    .slice(0, 5)
    .reverse();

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

  // ── last5_points calculator (per player) ─────────────────────────────
  // Sums banked points_awarded across last5Fixtures. Unlike the old
  // game-day delta, this never needs an on-the-fly live-scoring branch:
  // a fixture only enters last5Fixtures once the sheet carries a score,
  // and if that score is still just a live snapshot, points_awarded for
  // it is blank until full time — which correctly contributes 0 here
  // rather than a score that might still change.
  function computeLast5Points(playerPreds) {
    if (!last5Fixtures.length) return null;

    let total = 0;
    for (const f of last5Fixtures) {
      const pred = playerPreds.find((p) => p.fixture_id === f.fixture_id);
      if (!pred || pred.points_awarded === "" || pred.points_awarded == null) continue;
      total += parseInt(pred.points_awarded || "0");
    }
    return total;
  }

  // ── Activity status ──────────────────────────────────────────────────
  // A player is "active" if they predicted in at least one of the last 5
  // fixtures that have already kicked off, OR have a prediction for any
  // fixture not yet started. Predicting ahead counts as active, which also
  // protects brand-new joiners who haven't had 5 past matches yet.
  //
  // Guard: inactivity only applies once at least 5 fixtures have kicked
  // off. Before that there isn't enough history to judge, so everyone
  // stays on the main board.
  const nowMs = Date.now();
  const koMs = (f) => {
    const t = new Date(f.kickoff_utc).getTime();
    return isNaN(t) ? null : t;
  };
  const startedFixtures = liveFixturesAll
    .filter((f) => f.kickoff_utc && koMs(f) !== null && koMs(f) < nowMs)
    .sort((a, b) => koMs(b) - koMs(a)); // newest first
  const last5StartedIds = new Set(
    startedFixtures.slice(0, 5).map((f) => f.fixture_id)
  );
  const upcomingIds = new Set(
    liveFixturesAll
      .filter((f) => f.kickoff_utc && koMs(f) !== null && koMs(f) >= nowMs)
      .map((f) => f.fixture_id)
  );
  const activityEnabled = startedFixtures.length >= 5;

  function computeActive(playerPreds) {
    if (!activityEnabled) return true;
    return playerPreds.some(
      (pr) =>
        pr.pred_a !== "" &&
        pr.pred_b !== "" &&
        (last5StartedIds.has(pr.fixture_id) || upcomingIds.has(pr.fixture_id))
    );
  }

  // Kickoff (UTC) of the player's most recent prediction among started
  // fixtures — drives the "last played" note on the inactive table.
  function computeLastPlayed(playerPreds) {
    for (const f of startedFixtures) {
      const pred = playerPreds.find(
        (pr) =>
          pr.fixture_id === f.fixture_id &&
          pr.pred_a !== "" &&
          pr.pred_b !== ""
      );
      if (pred) return f.kickoff_utc; // startedFixtures is newest-first
    }
    return null;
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

      // ── Form: last5Fixtures, oldest→newest ──────────────────────────
      // "E"  = exact score (fixture never went to pens — plain bullseye)
      // "EW" = exact score AND called the shootout right         🔥
      // "EL" = exact score BUT called the shootout wrong          🤦🏻‍♂️
      // "EN" = exact (drawn) score, sat the shootout gamble out   🐔
      // "R"  = right result, not the exact score (shootout call, if any,
      //        doesn't change this one — see leaderboard.html)
      // "W"  = wrong · null = no prediction
      //
      // An exact score can only be a knockout draw eligible for the
      // Penalty Lottery if the match actually went to pens (pens only
      // happen on an actual draw, and "exact" means predicted == actual).
      const form = last5Fixtures.map((f) => {
        const pred = myPreds.find(pr => pr.fixture_id === f.fixture_id);
        if (!pred || pred.pred_a === "" || pred.pred_b === "") return null;
        const predA = parseInt(pred.pred_a), predB = parseInt(pred.pred_b);
        const scoreA = parseInt(f.score_a), scoreB = parseInt(f.score_b);
        if (Math.sign(predA - predB) !== Math.sign(scoreA - scoreB)) return "W";
        if (predA !== scoreA || predB !== scoreB) return "R";

        const wentToPens = String(f.went_to_pens || "").trim().toUpperCase() === "TRUE";
        if (!wentToPens) return "E";

        const pick = String(pred.pred_advance || "").trim().toUpperCase();
        if (pick !== "A" && pick !== "B") return "EN"; // sat it out
        const winner = String(f.actual_winner || "").trim().toUpperCase();
        return pick === winner ? "EW" : "EL";
      });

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
        last5_points: computeLast5Points(myPreds),
        form,
        active: computeActive(myPreds),
        last_played: computeLastPlayed(myPreds),
        // Distance from the Final's first-goal minute (null = no numeric
        // answer, or tiebreak not active yet). Exposed so the frontend can
        // show it once the tiebreak has decided something.
        fg_dist: fgTb.active ? (fgTb.distByPlayer[p.player_id] ?? null) : null,
      };
    });

  // Sort: 1. total points desc
  //       2. nearness to the Final's first-goal minute asc (once active —
  //          no answer sorts below any answer)
  //       3. exact count desc
  //       4. screen_name asc
  const fgDistOf = (p) => (p.fg_dist == null ? Infinity : p.fg_dist);
  board.sort((a, b) => {
    if (b.points !== a.points) return b.points - a.points;
    if (fgTb.active && fgDistOf(a) !== fgDistOf(b)) return fgDistOf(a) - fgDistOf(b);
    if (b.exact !== a.exact) return b.exact - a.exact;
    return a.screen_name.localeCompare(b.screen_name);
  });

  // Assign ranks among ACTIVE players only (ties share a rank), so the
  // visible leaderboard reads 1, 2, 3 with no gaps once inactive players
  // drop out. Inactive players keep their points but carry rank = null;
  // they re-enter the ranking automatically as soon as they predict again.
  // Once the first-goal tiebreak is active it also SPLITS ranks: two players
  // level on points but different distances no longer share a rank (exact
  // count and alphabet remain display-order only, as before).
  const activeBoard = board.filter((p) => p.active);
  let lastPts = null;
  let lastDist = null;
  let lastRank = 0;
  activeBoard.forEach((p, i) => {
    const dist = fgTb.active ? fgDistOf(p) : 0;
    if (p.points === lastPts && dist === lastDist) {
      p.rank = lastRank;
    } else {
      p.rank = i + 1;
      lastRank = p.rank;
      lastPts = p.points;
      lastDist = dist;
    }
  });
  board.forEach((p) => {
    if (!p.active) p.rank = null;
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

  // ── Adaptive caching ────────────────────────────────────────────────
  // The board only moves while a match is live (or just after, as points are
  // written). Cache long when nothing's on, short during/near a match, and
  // always serve the edge copy instantly via stale-while-revalidate so a cold
  // cache never makes the visitor wait on a Google Sheets read.
  const liveOrSoon = inPlay.length > 0 ||
    liveFixturesAll.some((f) => {
      const ko = Date.parse(f.kickoff_utc);
      return !isNaN(ko) && ko > nowMs && ko < nowMs + 5400000; // within 90 min
    });
  const ttl = liveOrSoon ? 30 : 600;
  return respond(
    200,
    {
      leaderboard: board,
      total_fixtures,
      anchor: anchorInfo,
      last5_label: "Last 5 played",
      last5_count: last5Fixtures.length,
      // { active, actual } — active once the Final's first-goal minute has
      // been entered as the tiebreak GP's correct_answer. actual can be 0
      // (a goalless Final: nearest to zero wins).
      first_goal_tiebreak: { active: fgTb.active, actual: fgTb.actual },
    },
    {
      "Cache-Control": `public, max-age=${liveOrSoon ? 15 : 120}, s-maxage=${ttl}, stale-while-revalidate=600`,
      "Netlify-CDN-Cache-Control": `public, s-maxage=${ttl}, stale-while-revalidate=600`,
    }
  );
};
