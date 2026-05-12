const { getRange, toObjects, respond } = require("./_sheets");

// ── Date helpers (London-local for grouping) ────────────────────────
function londonDateKey(utcStr) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/London",
    year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(new Date(utcStr));
  const y = parts.find((p) => p.type === "year").value;
  const m = parts.find((p) => p.type === "month").value;
  const d = parts.find((p) => p.type === "day").value;
  return `${y}-${m}-${d}`;
}

function londonDateLabel(utcStr) {
  return new Date(utcStr).toLocaleDateString("en-GB", {
    timeZone: "Europe/London",
    weekday: "long", day: "numeric", month: "long",
  });
}

function londonTimeLabel(utcStr) {
  return new Date(utcStr).toLocaleTimeString("en-GB", {
    timeZone: "Europe/London",
    hour: "2-digit", minute: "2-digit",
  });
}

function getResult(a, b) {
  if (a > b) return "H";
  if (b > a) return "A";
  return "D";
}

function pct(n, total) {
  if (!total) return 0;
  return Math.round((n / total) * 100);
}

exports.handler = async (event) => {
  if (event.httpMethod === "OPTIONS") return respond(200, {});

  const [fixtureRows, predRows, playerRows, gpResponseRows] = await Promise.all([
    getRange("fixtures!A:L"),
    getRange("predictions!A:G"),
    getRange("players!A:F"),
    getRange("gp_responses!A:F"),
  ]);

  const fixtures = toObjects(fixtureRows).filter(
    (f) => f.live === "TRUE" && f.fixture_id
  );
  const predictions = toObjects(predRows);
  const players = toObjects(playerRows).filter((p) => p.player_id && p.screen_name);
  const gpResponses = toObjects(gpResponseRows);

  const playerById = {};
  for (const p of players) playerById[p.player_id] = p;

  // ── Identify the most recent completed day & next upcoming day ────
  const now = new Date();

  const completedFixtures = fixtures.filter(
    (f) => f.score_a !== "" && f.score_b !== ""
  );
  const upcomingFixtures = fixtures.filter(
    (f) =>
      (f.score_a === "" || f.score_b === "") && new Date(f.kickoff_utc) > now
  );

  // Group by London date
  const completedByDate = {};
  for (const f of completedFixtures) {
    const k = londonDateKey(f.kickoff_utc);
    if (!completedByDate[k]) completedByDate[k] = [];
    completedByDate[k].push(f);
  }
  const upcomingByDate = {};
  for (const f of upcomingFixtures) {
    const k = londonDateKey(f.kickoff_utc);
    if (!upcomingByDate[k]) upcomingByDate[k] = [];
    upcomingByDate[k].push(f);
  }

  const completedDates = Object.keys(completedByDate).sort();
  const upcomingDates = Object.keys(upcomingByDate).sort();
  const yesterdayKey = completedDates[completedDates.length - 1] || null;
  const nextDayKey = upcomingDates[0] || null;

  // ── YESTERDAY: build match recaps & movement table ────────────────
  let yesterday = null;

  if (yesterdayKey) {
    const dayMatches = completedByDate[yesterdayKey].sort(
      (a, b) => new Date(a.kickoff_utc) - new Date(b.kickoff_utc)
    );

    const matchRecaps = dayMatches.map((f) => {
      const actualA = parseInt(f.score_a);
      const actualB = parseInt(f.score_b);
      const actualResult = getResult(actualA, actualB);
      const pointsResult = parseInt(f.points_result || "2");
      const pointsExact = parseInt(f.points_exact || "5");
      const doublePoints = pointsResult >= 4 || pointsExact >= 10;

      const matchPreds = predictions.filter(
        (p) => p.fixture_id === f.fixture_id && p.pred_a !== "" && p.pred_b !== ""
      );

      const exactPlayers = [];
      const resultPlayers = [];
      let exactCount = 0;
      let resultOnlyCount = 0;
      let missedCount = 0;

      for (const p of matchPreds) {
        const predA = parseInt(p.pred_a);
        const predB = parseInt(p.pred_b);
        const predResult = getResult(predA, predB);
        const player = playerById[p.player_id];
        const name = player ? player.screen_name : "Someone";

        if (predA === actualA && predB === actualB) {
          exactCount++;
          exactPlayers.push(name);
        } else if (predResult === actualResult) {
          resultOnlyCount++;
          resultPlayers.push(name);
        } else {
          missedCount++;
        }
      }

      const totalPreds = matchPreds.length;
      const totalPlayers = players.length;

      // "Shock" detection: more than 60% of people picked a different result
      const homePicks = matchPreds.filter(
        (p) => getResult(parseInt(p.pred_a), parseInt(p.pred_b)) === "H"
      ).length;
      const awayPicks = matchPreds.filter(
        (p) => getResult(parseInt(p.pred_a), parseInt(p.pred_b)) === "A"
      ).length;
      const drawPicks = matchPreds.filter(
        (p) => getResult(parseInt(p.pred_a), parseInt(p.pred_b)) === "D"
      ).length;
      const counts = { H: homePicks, A: awayPicks, D: drawPicks };
      const dominantResult = Object.keys(counts).reduce((a, b) =>
        counts[a] > counts[b] ? a : b
      );
      const dominantPct = pct(counts[dominantResult], totalPreds);
      const isShock = dominantResult !== actualResult && dominantPct >= 60;

      return {
        fixture_id: f.fixture_id,
        team_a: f.team_a,
        team_b: f.team_b,
        flag_a: f.flag_a || "🏴",
        flag_b: f.flag_b || "🏴",
        stage: f.stage,
        score_a: actualA,
        score_b: actualB,
        actual_result: actualResult, // "H" / "D" / "A"
        winner_name:
          actualResult === "H" ? f.team_a : actualResult === "A" ? f.team_b : null,
        kickoff_utc: f.kickoff_utc,
        points_result: pointsResult,
        points_exact: pointsExact,
        double_points: doublePoints,
        total_preds: totalPreds,
        total_players: totalPlayers,
        exact_count: exactCount,
        exact_pct: pct(exactCount, totalPreds),
        result_count: resultOnlyCount,
        result_pct: pct(resultOnlyCount, totalPreds),
        missed_count: missedCount,
        missed_pct: pct(missedCount, totalPreds),
        bullseyes: exactPlayers,
        result_callers: resultPlayers,
        is_shock: isShock,
        consensus_pct: dominantPct,
        consensus_result: dominantResult,
        total_goals: actualA + actualB,
      };
    });

    // ── Movement table: compute today's points and rank delta ──────
    const yesterdayFixtureIds = new Set(dayMatches.map((f) => f.fixture_id));

    // Each player's points from yesterday's matches
    const pointsToday = {}; // player_id → points scored on this day
    for (const p of predictions) {
      if (yesterdayFixtureIds.has(p.fixture_id) && p.points_awarded !== "") {
        pointsToday[p.player_id] =
          (pointsToday[p.player_id] || 0) + parseInt(p.points_awarded || "0");
      }
    }

    // Total points for each player (from all sources)
    const totalNow = {};
    for (const p of predictions) {
      if (!p.player_id || p.points_awarded === "") continue;
      totalNow[p.player_id] =
        (totalNow[p.player_id] || 0) + parseInt(p.points_awarded || "0");
    }
    for (const r of gpResponses) {
      if (!r.player_id || r.points_awarded === "") continue;
      totalNow[r.player_id] =
        (totalNow[r.player_id] || 0) + parseInt(r.points_awarded || "0");
    }

    // Build rank-now and rank-before lists
    const rankList = (totals) =>
      players
        .map((p) => ({ player_id: p.player_id, name: p.screen_name, pts: totals[p.player_id] || 0 }))
        .sort((a, b) => b.pts - a.pts || a.name.localeCompare(b.name));

    const ranksNow = rankList(totalNow);
    const totalBefore = {};
    for (const pid of Object.keys(totalNow)) {
      totalBefore[pid] = (totalNow[pid] || 0) - (pointsToday[pid] || 0);
    }
    const ranksBefore = rankList(totalBefore);

    const rankNowMap = {};
    ranksNow.forEach((r, i) => (rankNowMap[r.player_id] = i + 1));
    const rankBeforeMap = {};
    ranksBefore.forEach((r, i) => (rankBeforeMap[r.player_id] = i + 1));

    const movers = players
      .map((p) => ({
        name: p.screen_name,
        player_id: p.player_id,
        points_today: pointsToday[p.player_id] || 0,
        rank_before: rankBeforeMap[p.player_id],
        rank_now: rankNowMap[p.player_id],
        delta: (rankBeforeMap[p.player_id] || 0) - (rankNowMap[p.player_id] || 0),
        // delta > 0 means climbed up
      }))
      .filter((m) => m.points_today > 0 || m.delta !== 0);

    // Star of the day: highest single-day points
    movers.sort((a, b) => b.points_today - a.points_today);
    const star = movers.length && movers[0].points_today > 0 ? movers[0] : null;

    // Biggest climber
    const climbers = [...movers].sort((a, b) => b.delta - a.delta);
    const topClimber = climbers.length && climbers[0].delta > 0 ? climbers[0] : null;

    // Biggest faller (negative delta = dropped places)
    const fallers = [...movers].sort((a, b) => a.delta - b.delta);
    const topFaller =
      fallers.length && fallers[0].delta < 0 ? fallers[0] : null;

    // Goalfest: match with most goals
    const goalfest = [...matchRecaps].sort(
      (a, b) => b.total_goals - a.total_goals
    )[0];

    // Chalkiest call: highest consensus that came in
    const chalkiest = matchRecaps
      .filter((m) => m.consensus_result === m.actual_result)
      .sort((a, b) => b.consensus_pct - a.consensus_pct)[0];

    // Biggest shock
    const shock = matchRecaps.filter((m) => m.is_shock).sort(
      (a, b) => b.consensus_pct - a.consensus_pct
    )[0];

    // Players who scored 0
    const zeroPlayers = players.filter((p) => {
      // Predicted at least one of yesterday's matches but got 0 from all
      const preds = predictions.filter(
        (pr) =>
          pr.player_id === p.player_id &&
          yesterdayFixtureIds.has(pr.fixture_id) &&
          pr.points_awarded !== ""
      );
      if (!preds.length) return false;
      return preds.every((pr) => parseInt(pr.points_awarded || "0") === 0);
    });

    yesterday = {
      date_key: yesterdayKey,
      label: londonDateLabel(dayMatches[0].kickoff_utc),
      matches: matchRecaps,
      total_goals: matchRecaps.reduce((s, m) => s + m.total_goals, 0),
      star,
      top_climber: topClimber,
      top_faller: topFaller,
      goalfest: goalfest && goalfest.total_goals >= 4 ? goalfest : null,
      chalkiest:
        chalkiest && chalkiest.consensus_pct >= 65 ? chalkiest : null,
      shock,
      zero_count: zeroPlayers.length,
      total_movers: movers.filter((m) => m.delta !== 0).length,
    };
  }

  // ── UPCOMING DAY: previews ─────────────────────────────────────────
  let upcoming = null;

  if (nextDayKey) {
    const dayMatches = upcomingByDate[nextDayKey].sort(
      (a, b) => new Date(a.kickoff_utc) - new Date(b.kickoff_utc)
    );

    const matchPreviews = dayMatches.map((f) => {
      const pointsResult = parseInt(f.points_result || "2");
      const pointsExact = parseInt(f.points_exact || "5");
      const doublePoints = pointsResult >= 4 || pointsExact >= 10;

      const matchPreds = predictions.filter(
        (p) => p.fixture_id === f.fixture_id && p.pred_a !== "" && p.pred_b !== ""
      );

      // Aggregate by result
      const counts = { H: 0, D: 0, A: 0 };
      const scoreCounts = {};
      for (const p of matchPreds) {
        const predA = parseInt(p.pred_a);
        const predB = parseInt(p.pred_b);
        counts[getResult(predA, predB)]++;
        const k = `${predA}-${predB}`;
        scoreCounts[k] = (scoreCounts[k] || 0) + 1;
      }

      // Most common scoreline
      let topScore = null;
      let topScoreCount = 0;
      for (const [k, n] of Object.entries(scoreCounts)) {
        if (n > topScoreCount) {
          topScore = k;
          topScoreCount = n;
        }
      }

      const totalPreds = matchPreds.length;
      const totalPlayers = players.length;
      const totalCounts = counts.H + counts.D + counts.A;
      const dominantResult = Object.keys(counts).reduce((a, b) =>
        counts[a] >= counts[b] ? a : b
      );
      const dominantPct = pct(counts[dominantResult], totalCounts);

      // Diversity score: how spread are the picks? Higher = more divided.
      // Normalised entropy (0-100). Perfectly even split = 100, all same = 0.
      let entropy = 0;
      if (totalCounts > 0) {
        for (const v of Object.values(counts)) {
          if (v > 0) {
            const p = v / totalCounts;
            entropy -= p * Math.log2(p);
          }
        }
        entropy = Math.round((entropy / Math.log2(3)) * 100);
      }

      return {
        fixture_id: f.fixture_id,
        team_a: f.team_a,
        team_b: f.team_b,
        flag_a: f.flag_a || "🏴",
        flag_b: f.flag_b || "🏴",
        stage: f.stage,
        kickoff_utc: f.kickoff_utc,
        kickoff_time: londonTimeLabel(f.kickoff_utc),
        points_result: pointsResult,
        points_exact: pointsExact,
        double_points: doublePoints,
        total_preds: totalPreds,
        total_players: totalPlayers,
        coverage_pct: pct(totalPreds, totalPlayers),
        result_counts: counts,
        result_pct: {
          H: pct(counts.H, totalCounts),
          D: pct(counts.D, totalCounts),
          A: pct(counts.A, totalCounts),
        },
        consensus_result: totalCounts > 0 ? dominantResult : null,
        consensus_pct: dominantPct,
        consensus_label:
          dominantResult === "H"
            ? f.team_a
            : dominantResult === "A"
            ? f.team_b
            : "Draw",
        top_score: topScore,
        top_score_count: topScoreCount,
        diversity: entropy,
      };
    });

    // Banker = highest consensus
    const banker = [...matchPreviews]
      .filter((m) => m.total_preds >= 3)
      .sort((a, b) => b.consensus_pct - a.consensus_pct)[0];

    // Swing match = most divided (highest diversity)
    const swing = [...matchPreviews]
      .filter((m) => m.total_preds >= 3)
      .sort((a, b) => b.diversity - a.diversity)[0];

    upcoming = {
      date_key: nextDayKey,
      label: londonDateLabel(dayMatches[0].kickoff_utc),
      matches: matchPreviews,
      banker:
        banker && banker.consensus_pct >= 60 && banker !== swing ? banker : null,
      swing: swing && swing.diversity >= 50 ? swing : null,
    };
  }

  return respond(200, {
    yesterday,
    upcoming,
    has_anything: !!(yesterday || upcoming),
  });
};
