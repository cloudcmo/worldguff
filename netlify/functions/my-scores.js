const { getRanges, toObjects, isTrue, respond } = require("./_sheets");
const { verifyToken } = require("./_auth");
const { stageBaselines, isDoublePoints, firstGoalTiebreak } = require("./_scoring");

// Pull the goal events out of a fixture's events_json (written by the live
// sync / backfill). Returns [] if absent or unparseable, so callers can rely
// on an array. Each goal: { side, player, minute, injuryTime, goalType }.
function goalsFromEventsJson(jsonStr) {
  if (!jsonStr) return [];
  try {
    const d = JSON.parse(jsonStr);
    if (!d || !Array.isArray(d.events)) return [];
    return d.events
      .filter((e) => e.kind === "goal")
      .map((e) => ({
        side: e.side,
        player: e.player || "",
        minute: e.minute,
        injuryTime: e.injuryTime || null,
        goalType: e.goalType || "REGULAR",
      }));
  } catch {
    return [];
  }
}

// Knockout-stage detection — mirrors sync-scores.js / submit.js so the pages
// agree on which fixtures can carry a Penalty Lottery.
function isKnockoutStage(stage) {
  if (!stage) return false;
  const s = String(stage).toLowerCase();
  return (
    s.startsWith("round of") ||
    s.startsWith("quarter") ||
    s.startsWith("semi") ||
    s.startsWith("third") ||
    s === "final"
  );
}

// Build the Penalty Lottery breakdown for one finished knockout that went to
// pens: who backed the winning side (+stake), who backed the loser (-stake),
// and how many predicted the draw but sat the gamble out. Returns null when the
// match didn't go to pens (so no lottery happened). meId highlights "you".
function buildLottery(f, predictions, nameById, meId) {
  if (!isKnockoutStage(f.stage)) return null;
  if (String(f.went_to_pens || "").trim().toUpperCase() !== "TRUE") return null;
  const winner = String(f.actual_winner || "").trim().toUpperCase();
  if (winner !== "A" && winner !== "B") return null;

  const stake = f.points_advance !== "" && f.points_advance != null
    ? parseInt(f.points_advance) : 0;

  const backed_winner = [];
  const backed_loser = [];
  let sat_out = 0;
  let my = { in_lottery: false, pick: null, result: null };

  for (const p of predictions) {
    if (p.fixture_id !== f.fixture_id) continue;
    if (p.pred_a === "" || p.pred_b === "") continue;
    if (parseInt(p.pred_a) !== parseInt(p.pred_b)) continue; // draws only
    const isMe = p.player_id === meId;
    const pick = String(p.pred_advance || "").trim().toUpperCase();
    const name = nameById[p.player_id] || "Someone";
    if (pick === "A" || pick === "B") {
      const won = pick === winner;
      (won ? backed_winner : backed_loser).push({ name, is_me: isMe });
      if (isMe) my = { in_lottery: true, pick, result: won ? "won" : "lost" };
    } else {
      sat_out++;
      if (isMe) my = { in_lottery: true, pick: null, result: "sat" };
    }
  }

  const sortByName = (a, b) => a.name.localeCompare(b.name);
  backed_winner.sort(sortByName);
  backed_loser.sort(sortByName);

  return {
    stake,
    winner_side: winner,
    winner_name: winner === "A" ? f.team_a : f.team_b,
    winner_flag: (winner === "A" ? f.flag_a : f.flag_b) || "",
    loser_name: winner === "A" ? f.team_b : f.team_a,
    loser_flag: (winner === "A" ? f.flag_b : f.flag_a) || "",
    backed_winner,
    backed_loser,
    gamblers: backed_winner.length + backed_loser.length,
    sat_out,
    my,
  };
}

/**
 * GET /my-scores
 *
 * Bundles everything the My Scores page needs into one round trip:
 *   - player header (name, totals, rank)
 *   - completed feed (resolved matches + resolved GPs, newest first)
 *   - in-play feed (locked-but-not-scored matches + GPs)
 *   - polls feed (voted-on polls with aggregate community data)
 */
exports.handler = async (event) => {
  if (event.httpMethod === "OPTIONS") return respond(200, {});

  const user = verifyToken(event.headers.authorization);
  if (!user) return respond(401, { error: "Not logged in" });

  // Pull everything we need in ONE batched read (counts as a single read
  // request, vs 8 separate ones — important for the per-user read quota).
  const [
    playerRows,
    fixtureRows,
    predRows,
    gpRows,
    gpResponseRows,
    pollRows,
    pollResponseRows,
    stateRows,
  ] = await getRanges([
    "players!A:F",
    "fixtures!A:Z", // A:Z so the optional events_json column is included
    "predictions!A:Z", // A:Z so pred_advance (Penalty Lottery pick) is included
    "general_predictions!A:Z", // A:Z so the optional tiebreak column is included
    "gp_responses!A:F",
    "polls!A:E",
    "poll_responses!A:D",
    "live_state!A:C",
  ]);

  // Which fixtures are ACTUALLY in progress right now (from the sync cache).
  // The fixtures sheet carries a running score mid-match, so "has a score"
  // is NOT a reliable "finished" signal — this cache is. A live fixture must
  // show as in-progress on My Scores, never as a final result.
  let liveSnapshot = [];
  if (stateRows && stateRows.length >= 2) {
    try { liveSnapshot = JSON.parse((stateRows[1] && stateRows[1][1]) || "[]"); } catch { liveSnapshot = []; }
  }
  const liveById = {};
  const liveFixtureIds = new Set();
  for (const m of liveSnapshot) {
    if (m && m.fixture_id) { liveById[m.fixture_id] = m; liveFixtureIds.add(m.fixture_id); }
  }

  const players = toObjects(playerRows);
  const fixtures = toObjects(fixtureRows).filter(
    (f) => isTrue(f.live) && f.fixture_id
  );
  const predictions = toObjects(predRows);
  const allGps = toObjects(gpRows);
  const generalPredictions = allGps.filter(
    (g) => isTrue(g.live) && g.gp_id
  );
  const gpResponses = toObjects(gpResponseRows);

  // Final-table tiebreak (nearness to the Final's first-goal minute) — must
  // use the SAME shared helper as leaderboard.js so the rank shown here can
  // never disagree with the leaderboard. Inactive until the Final resolves.
  const fgTb = firstGoalTiebreak(allGps, gpResponses);
  const polls = toObjects(pollRows).filter((p) => isTrue(p.live) && p.poll_id);
  const pollResponses = toObjects(pollResponseRows);

  // Build a fixtureMap once for exact-count tiebreak
  const fixtureMap = Object.fromEntries(fixtures.map((f) => [f.fixture_id, f]));

  // Per-stage baseline points_result — see _scoring.js for why "double points"
  // must be relative to each stage's own normal rate, not a fixed number.
  const baselines = stageBaselines(fixtures);

  // ── Compute board (mirrors leaderboard.js logic exactly) ────────────
  const board = players
    .filter((p) => p.player_id)
    .map((p) => {
      const myPreds = predictions.filter((pr) => pr.player_id === p.player_id);
      const myGps = gpResponses.filter((r) => r.player_id === p.player_id);
      const matchPoints = myPreds.reduce(
        (sum, pr) =>
          sum + (pr.points_awarded !== "" ? parseInt(pr.points_awarded || "0") : 0),
        0
      );
      const gpPoints = myGps.reduce(
        (sum, r) =>
          sum + (r.points_awarded !== "" ? parseInt(r.points_awarded || "0") : 0),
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
      return {
        player_id: p.player_id,
        screen_name: p.screen_name,
        real_name: p.real_name || "",
        points: matchPoints + gpPoints,
        match_points: matchPoints,
        gp_points: gpPoints,
        exact: exactCount,
        predictions: myPreds.length,
      };
    });
  // Sort mirrors leaderboard.js exactly: points desc, then (once the Final
  // resolves) nearness to its first-goal minute asc, then exacts, then name.
  const fgDistOf = (p) =>
    fgTb.active && fgTb.distByPlayer[p.player_id] != null
      ? fgTb.distByPlayer[p.player_id]
      : Infinity;
  board.sort((a, b) => {
    if (b.points !== a.points) return b.points - a.points;
    if (fgTb.active && fgDistOf(a) !== fgDistOf(b)) return fgDistOf(a) - fgDistOf(b);
    if (b.exact !== a.exact) return b.exact - a.exact;
    return a.screen_name.localeCompare(b.screen_name);
  });
  // Ranks — same sharing rule as leaderboard.js: tied on points (and, once
  // active, on first-goal distance) shares a rank; exacts/alphabet only
  // order within a shared rank.
  let lastPts = null,
    lastDist = null,
    lastRank = 0;
  board.forEach((p, i) => {
    const dist = fgTb.active ? fgDistOf(p) : 0;
    if (p.points === lastPts && dist === lastDist) p.rank = lastRank;
    else {
      p.rank = i + 1;
      lastRank = p.rank;
      lastPts = p.points;
      lastDist = dist;
    }
  });

  const myBoard = board.find((b) => b.player_id === user.player_id) || {
    points: 0,
    match_points: 0,
    gp_points: 0,
    exact: 0,
    rank: board.length + 1,
  };

  // ── My match items ──────────────────────────────────────────────────
  const myPreds = predictions.filter((p) => p.player_id === user.player_id);
  const myGpResponses = gpResponses.filter(
    (r) => r.player_id === user.player_id
  );
  const myPollResponses = pollResponses.filter(
    (r) => r.player_id === user.player_id
  );

  const completed = [];
  const inPlay = [];

  const now = new Date();

  // player_id → display name, for naming who backed what in the Penalty Lottery.
  const nameById = {};
  for (const p of players) {
    if (p.player_id) nameById[p.player_id] = p.screen_name || p.real_name || "Someone";
  }

  // ── Matches ─────────────────────────────────────────────────────────
  for (const f of fixtures) {
    const pred = myPreds.find((p) => p.fixture_id === f.fixture_id);
    const kickoff = new Date(f.kickoff_utc);
    const locked = now >= kickoff;
    const isLiveNow = liveFixtureIds.has(f.fixture_id);
    const hasResult = f.score_a !== "" && f.score_b !== "";

    const points_result = parseInt(f.points_result || "2");
    const points_exact = parseInt(f.points_exact || "5");
    const double_points = isDoublePoints(f, baselines);

    // Only matches that are locked are relevant for the scores page.
    // Pre-kickoff matches don't appear on My Scores at all.
    if (!locked) continue;

    const base = {
      type: "match",
      sort_at: f.kickoff_utc, // when this became "known/locked"
      fixture_id: f.fixture_id,
      stage: f.stage,
      kickoff_utc: f.kickoff_utc,
      team_a: f.team_a,
      team_b: f.team_b,
      flag_a: f.flag_a || "",
      flag_b: f.flag_b || "",
      points_result,
      points_exact,
      double_points,
      predicted_a: pred ? parseInt(pred.pred_a) : null,
      predicted_b: pred ? parseInt(pred.pred_b) : null,
    };

    if (isLiveNow) {
      // In progress RIGHT NOW. Show the running score and an "in progress"
      // state — never a final result — even though the sheet carries a score.
      const lp = liveById[f.fixture_id] || {};
      const liveA = lp.score_a != null ? parseInt(lp.score_a)
        : (f.score_a !== "" ? parseInt(f.score_a) : null);
      const liveB = lp.score_b != null ? parseInt(lp.score_b)
        : (f.score_b !== "" ? parseInt(f.score_b) : null);
      inPlay.push({
        ...base,
        status: "in_progress",
        live_a: liveA,
        live_b: liveB,
        minute: lp.minute != null ? String(lp.minute) : "",
        injury_time: lp.injuryTime != null ? lp.injuryTime : null,
      });
    } else if (hasResult) {
      const actualA = parseInt(f.score_a);
      const actualB = parseInt(f.score_b);
      const points =
        pred && pred.points_awarded !== ""
          ? parseInt(pred.points_awarded)
          : null;

      let verdict = "skipped";
      if (pred) {
        const exact =
          parseInt(pred.pred_a) === actualA && parseInt(pred.pred_b) === actualB;
        const predResult =
          parseInt(pred.pred_a) > parseInt(pred.pred_b)
            ? "H"
            : parseInt(pred.pred_b) > parseInt(pred.pred_a)
            ? "A"
            : "D";
        const actualResult =
          actualA > actualB ? "H" : actualB > actualA ? "A" : "D";
        if (exact) verdict = "exact";
        else if (predResult === actualResult) verdict = "result";
        else verdict = "missed";
      }

      completed.push({
        ...base,
        actual_a: actualA,
        actual_b: actualB,
        points_awarded: points,
        verdict,
        lottery: buildLottery(f, predictions, nameById, user.player_id),
        scorers: goalsFromEventsJson(f.events_json),
        // Use the latest of kickoff or "now" as the sort key:
        // resolution time isn't stored, but kickoff is monotonically before resolution.
        sort_at: f.kickoff_utc,
      });
    } else {
      // Locked but not yet scored and not currently live (e.g. just kicked
      // off before the first sync, or sync briefly stale).
      inPlay.push({
        ...base,
        status: "awaiting_result",
      });
    }
  }

  // ── General predictions ─────────────────────────────────────────────
  for (const g of generalPredictions) {
    const myResp = myGpResponses.find((r) => r.gp_id === g.gp_id);
    const deadline = g.deadline_utc ? new Date(g.deadline_utc) : null;
    const locked = deadline ? now >= deadline : false;
    const hasResult = g.correct_answer !== undefined && g.correct_answer !== "";

    const points_available = parseInt(g.points_available || "0");

    const options =
      g.answer_type === "choice" && g.options
        ? g.options.split("|").map((o) => o.trim()).filter(Boolean)
        : [];

    const base = {
      type: "gp",
      gp_id: g.gp_id,
      question: g.question,
      answer_type: g.answer_type,
      options,
      points_available,
      deadline_utc: g.deadline_utc,
      predicted_answer: myResp ? myResp.answer : null,
    };

    if (hasResult) {
      const points =
        myResp && myResp.points_awarded !== "" && myResp.points_awarded !== undefined
          ? parseInt(myResp.points_awarded)
          : null;
      let verdict = "skipped";
      if (myResp) verdict = points && points > 0 ? "correct" : "wrong";

      completed.push({
        ...base,
        correct_answer: g.correct_answer,
        points_awarded: points,
        verdict,
        // GPs sort by deadline (the moment of resolution-eligibility)
        // Order by WHEN the question was resolved (correct_answer entered),
        // so a freshly-scored GP rises to the top of the news flow. Falls back
        // to the deadline if resolved_at isn't being recorded yet.
        sort_at: g.resolved_at || g.deadline_utc || g.added_at || "",
      });
    } else if (locked) {
      // Locked (deadline passed) and unresolved.
      // Could have an answer (awaiting result) or no entry (will score 0
      // when correct_answer is filled in). Either way it belongs here —
      // open & editable GPs stay on My Picks since they're forward-looking.
      inPlay.push({
        ...base,
        deadline_passed: true,
        status: "locked_awaiting_result",
      });
    }
    // Open GPs (deadline not yet passed) live on My Picks regardless of
    // whether they have an answer — they're still editable.
  }

  // ── Me page: match predictions table ────────────────────────────────
  // Flat, chronological (oldest first) row-per-match view for the "Me"
  // page's personal league table. Derived from completed/inPlay above
  // (not recomputed) so it can never drift from those numbers — same
  // source objects, just reshaped for a table row and given a `status`.
  //
  // The Penalty Lottery bonus is shown as its own column purely for
  // insight, but it is deliberately computed as a RESIDUAL of the banked
  // points_awarded (bonus = points_awarded − base), not re-derived from
  // predA/predB/pred_advance independently. Those can disagree — a handful
  // of legacy rows from before the lottery scoring was wired up correctly
  // still carry a banked points_awarded that doesn't include the gamble at
  // all — and showing an independently "correct" bonus next to a banked
  // total it doesn't add up to would make the page look broken. Deriving
  // it from the actual awarded total guarantees Points always equals
  // base + Bonus on screen, even when the banked figure itself is stale.
  const matchTable = [...completed, ...inPlay]
    .filter((i) => i.type === "match")
    .map((m) => {
      let status = "awaiting";
      let actual_a = null, actual_b = null, points_awarded = null, bonus = null;
      if (m.actual_a !== undefined) {
        // Completed item.
        status = "final";
        actual_a = m.actual_a;
        actual_b = m.actual_b;
        points_awarded = m.points_awarded;
        const my = m.lottery && m.lottery.my;
        if (my && my.in_lottery && my.result !== "sat" && points_awarded != null) {
          const base = m.verdict === "exact" ? m.points_exact
            : m.verdict === "result" ? m.points_result
            : 0;
          bonus = points_awarded - base;
        }
      } else if (m.status === "in_progress") {
        status = "live";
        actual_a = m.live_a;
        actual_b = m.live_b;
      } // else: locked, awaiting result — status stays "awaiting"

      return {
        fixture_id: m.fixture_id,
        stage: m.stage,
        kickoff_utc: m.kickoff_utc,
        team_a: m.team_a,
        team_b: m.team_b,
        flag_a: m.flag_a,
        flag_b: m.flag_b,
        double_points: m.double_points,
        predicted_a: m.predicted_a,
        predicted_b: m.predicted_b,
        actual_a,
        actual_b,
        status,
        points_awarded,
        bonus,
      };
    })
    // Most recent match first — the Me page leads with what just happened,
    // not the tournament opener (which stops mattering to look at once
    // you're 90 matches in). Changed 8 Jul 2026, was chronological ascending.
    .sort((a, b) => new Date(b.kickoff_utc) - new Date(a.kickoff_utc));

  // ── Me page: general predictions table ──────────────────────────────
  // ALL general predictions (not just locked ones) so the page always
  // shows the full set of 10 questions — open ones just show a dash for
  // answer/points until they lock and resolve. `generalPredictions` here
  // is every live GP regardless of lock state (filtered above only on
  // `live` + having a gp_id), unlike the completed/inPlay loop which
  // skips still-open ones on purpose (they stay editable on Predictions).
  const gpTable = generalPredictions.map((g) => {
    const myResp = myGpResponses.find((r) => r.gp_id === g.gp_id);
    const hasResult = g.correct_answer !== undefined && g.correct_answer !== "";
    const points_awarded = hasResult
      ? (myResp && myResp.points_awarded !== "" && myResp.points_awarded != null
          ? parseInt(myResp.points_awarded)
          : 0)
      : null;
    return {
      gp_id: g.gp_id,
      question: g.question,
      predicted_answer: myResp ? myResp.answer : null,
      correct_answer: hasResult ? g.correct_answer : null,
      points_awarded,
      points_available: parseInt(g.points_available || "0"),
    };
  });

  // ── Polls ────────────────────────────────────────────────────────────
  // Build aggregates for polls the user has voted on
  const myPollFeed = [];
  for (const poll of polls) {
    const myResp = myPollResponses.find((r) => r.poll_id === poll.poll_id);
    if (!myResp) continue; // only voted polls on My Scores

    const allResponses = pollResponses.filter((r) => r.poll_id === poll.poll_id);
    const options = poll.options
      ? poll.options.split("|").map((o) => o.trim()).filter(Boolean)
      : [];

    const aggregate = {};
    for (const opt of options) aggregate[opt] = 0;
    const otherAnswers = [];
    for (const r of allResponses) {
      if (options.includes(r.answer)) {
        aggregate[r.answer] = (aggregate[r.answer] || 0) + 1;
      } else {
        aggregate["__other__"] = (aggregate["__other__"] || 0) + 1;
        if (isTrue(poll.has_other)) otherAnswers.push(r.answer);
      }
    }

    const total = allResponses.length;
    const myAnswer = myResp.answer;
    const myAnswerCount = options.includes(myAnswer)
      ? aggregate[myAnswer] || 0
      : aggregate["__other__"] || 0;
    const myAnswerPct = total ? Math.round((myAnswerCount / total) * 100) : 0;

    myPollFeed.push({
      type: "poll",
      poll_id: poll.poll_id,
      question: poll.question,
      options,
      has_other: isTrue(poll.has_other),
      my_answer: myAnswer,
      my_answer_pct: myAnswerPct,
      total_responses: total,
      aggregate,
      other_answers: otherAnswers,
      submitted_at: myResp.submitted_at || "",
    });
  }

  // Sort completed: newest first by sort_at
  completed.sort((a, b) => {
    if (!a.sort_at) return 1;
    if (!b.sort_at) return -1;
    return new Date(b.sort_at) - new Date(a.sort_at);
  });

  // Sort in-play: most recently locked first (these feel most "live"
  // and are typically what's nearest to resolution).
  inPlay.sort((a, b) => {
    const keyA = a.deadline_utc || a.kickoff_utc || "";
    const keyB = b.deadline_utc || b.kickoff_utc || "";
    if (!keyA) return 1;
    if (!keyB) return -1;
    return new Date(keyB) - new Date(keyA);
  });

  // Polls newest-voted first (best-effort if submitted_at present)
  myPollFeed.sort((a, b) => {
    if (!a.submitted_at) return 1;
    if (!b.submitted_at) return -1;
    return new Date(b.submitted_at) - new Date(a.submitted_at);
  });

  // ── Chart data ─────────────────────────────────────────────────────────
  // Scored fixtures in chronological order, used to build cumulative lines.
  const scoredFixtures = fixtures
    .filter(f => f.score_a !== "" && f.score_b !== "" && f.kickoff_utc)
    .sort((a, b) => new Date(a.kickoff_utc) - new Date(b.kickoff_utc));

  let chartData = null;
  if (scoredFixtures.length > 0) {
    const totalPlayers = board.length || 1;
    const leader = board[0];
    const leaderPreds = leader
      ? predictions.filter(p => p.player_id === leader.player_id)
      : [];

    let myRunning = 0, leaderRunning = 0, avgRunning = 0;
    const chartFixtures = [], yourCumulative = [], avgCumulative = [], leaderCumulative = [];

    for (const f of scoredFixtures) {
      // Your points — 0 if you didn't predict this match (no row exists)
      const myPred = myPreds.find(p => p.fixture_id === f.fixture_id);
      const myPts = (myPred && myPred.points_awarded !== "")
        ? parseInt(myPred.points_awarded || "0") : 0;
      myRunning += myPts;

      // Leader's points — 0 if they didn't predict
      const leaderPred = leader
        ? leaderPreds.find(p => p.fixture_id === f.fixture_id) : null;
      const leaderPts = (leaderPred && leaderPred.points_awarded !== "")
        ? parseInt(leaderPred.points_awarded || "0") : 0;
      leaderRunning += leaderPts;

      // Average across ALL players — denominator is always totalPlayers,
      // so skipped predictions count as 0 (not excluded from the average).
      const allForFixture = predictions.filter(p => p.fixture_id === f.fixture_id);
      const sumForFixture = allForFixture.reduce((s, p) =>
        s + ((p.points_awarded !== "") ? parseInt(p.points_awarded || "0") : 0), 0);
      avgRunning += sumForFixture / totalPlayers;

      chartFixtures.push({ fixture_id: f.fixture_id, label: `${f.team_a} v ${f.team_b}` });
      yourCumulative.push(myRunning);
      avgCumulative.push(Math.round(avgRunning * 10) / 10);
      leaderCumulative.push(leaderRunning);
    }

    // vs average: compare total points (incl. GPs) against the field average
    const avgTotalPoints = board.reduce((s, p) => s + p.points, 0) / totalPlayers;
    const vsAvg = Math.round(myBoard.points - avgTotalPoints);

    chartData = {
      fixtures: chartFixtures,
      your_cumulative: yourCumulative,
      avg_cumulative: avgCumulative,
      leader_cumulative: leaderCumulative,
      leader_name: leader ? (leader.screen_name || "Leader") : "Leader",
      is_leader: myBoard.rank === 1,
      vs_avg: vsAvg,
    };
  }

  // Personalised → private (browser-only) cache. Your scores only change
  // while a match is live, so cache short during/near a match, longer when
  // nothing's on; serve stale instantly so a refresh never waits on Sheets.
  const nowMs = Date.now();
  const liveOrSoon = liveFixtureIds.size > 0 || fixtures.some((f) => {
    const ko = Date.parse(f.kickoff_utc);
    return !isNaN(ko) && ko > nowMs && ko < nowMs + 5400000;
  });
  return respond(200, {
    player: {
      screen_name: user.screen_name,
      total_points: myBoard.points,
      match_points: myBoard.match_points,
      gp_points: myBoard.gp_points,
      exact_count: myBoard.exact,
      rank: myBoard.rank,
      players_total: board.length,
    },
    completed,
    in_play: inPlay,
    polls: myPollFeed,
    chart_data: chartData,
    match_table: matchTable,
    gp_table: gpTable,
  }, { "Cache-Control": `private, max-age=${liveOrSoon ? 15 : 60}, stale-while-revalidate=300` });
};
