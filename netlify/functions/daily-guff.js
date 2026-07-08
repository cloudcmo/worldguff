const { getRange, toObjects, isTrue, respond } = require("./_sheets");
const Guffbot = require("./guffbot.js");
const { stageBaselines, isDoublePoints } = require("./_scoring");
const {
  londonDateKey,
  guffDayKey,
  guffDayLabel,
  guffDayWeekday,
  currentGuffDayKey,
} = require("./_guffday");

// Optional auth — if a valid token is present we add per-user rivals data.
// If not, the public response (yesterday + upcoming) still works fine.
let verifyToken;
try {
  ({ verifyToken } = require("./_auth"));
} catch (e) {
  verifyToken = () => null;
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

// ── Rivals takeaway copy ──────────────────────────────────────────
// Returns a single string with placeholders filled in. The caller picks
// the appropriate bucket based on point delta + bullseyes.
function pickTakeaway(rivalName, opts) {
  const {
    point_delta,    // their_points - your_points (positive = they beat you)
    they_bullseyed,
    you_bullseyed,
    they_predicted,
    you_predicted,
  } = opts;
  const NAME = rivalName;
  const D = Math.abs(point_delta);

  // No-shows take priority
  if (!they_predicted && !you_predicted) {
    return pick([
      `Nobody predicted — wash day`,
      `Neither of you showed up`,
    ]);
  }
  if (!they_predicted) {
    return pick([
      `${NAME} didn't show up today`,
      `${NAME} was a no-show`,
    ]);
  }
  if (!you_predicted) {
    return pick([
      `You skipped the day, ${NAME} cleaned up`,
      `${NAME} predicted — you didn't`,
    ]);
  }

  // Bullseye-flavoured copy
  if (they_bullseyed && you_bullseyed) {
    return pick([
      `Both nailed a bullseye 🎯🎯 — honours even`,
      `Bullseyes all round 🎯`,
    ]);
  }
  if (they_bullseyed && !you_bullseyed && point_delta > 0) {
    return pick([
      `${NAME} bagged a bullseye 🎯, you didn't`,
      `${NAME} pulled out a bullseye 🎯`,
    ]);
  }
  if (you_bullseyed && !they_bullseyed && point_delta < 0) {
    return pick([
      `You bullseyed past ${NAME} 🎯`,
      `Bullseye for you 🎯 — sorry ${NAME}`,
    ]);
  }

  // Score deltas
  if (point_delta >= 5) {
    return pick([
      `${NAME} just put ${D} on you 😬`,
      `${NAME} is making you look silly today`,
      `That's +${D} on you. Ouch.`,
      `${NAME} ate your lunch (${D} ahead)`,
    ]);
  }
  if (point_delta >= 1) {
    return pick([
      `${NAME} nudged ahead by ${D}`,
      `${NAME} had your number today`,
      `Bad day at the office, ${NAME} up ${D}`,
    ]);
  }
  if (point_delta === 0) {
    return pick([
      `Honours even today`,
      `${NAME} matched you point-for-point`,
      `Stalemate at the top`,
    ]);
  }
  if (point_delta >= -4) {
    return pick([
      `You put ${D} on ${NAME} today`,
      `You edged ${NAME} by ${D}`,
      `Small win over ${NAME} (${D} pts)`,
    ]);
  }
  // point_delta <= -5
  return pick([
    `You hammered ${NAME} by ${D} 😎`,
    `${NAME} is in your rearview`,
    `Day belongs to you, +${D} on ${NAME}`,
  ]);
}

function pick(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

exports.handler = async (event) => {
  if (event.httpMethod === "OPTIONS") return respond(200, {});

  // Try to identify the requesting user (optional — page still works without)
  const user = verifyToken(event.headers && event.headers.authorization);

  const reads = [
    getRange("fixtures!A:Z"),
    getRange("predictions!A:G"),
    getRange("players!A:F"),
    getRange("gp_responses!A:F"),
  ];
  if (user) {
    reads.push(getRange("favourites!A:C").catch(() => []));
  }
  const [fixtureRows, predRows, playerRows, gpResponseRows, favouriteRows] = await Promise.all(reads);

  const fixtures = toObjects(fixtureRows).filter(
    (f) => isTrue(f.live) && f.fixture_id
  );
  const predictions = toObjects(predRows);
  const players = toObjects(playerRows).filter((p) => p.player_id && p.screen_name);
  const gpResponses = toObjects(gpResponseRows);
  const favourites = user ? toObjects(favouriteRows || []) : [];

  // Per-stage baseline points_result, so "double points" means "elevated
  // above this stage's own normal rate" rather than a fixed magic number
  // (see _scoring.js — the flat threshold broke once Round of 16's own
  // baseline reached it). Computed from the full live fixture list so every
  // stage's baseline is known even before "yesterday"/"upcoming" filter it.
  const baselines = stageBaselines(fixtures);

  const playerById = {};
  for (const p of players) playerById[p.player_id] = p;

  // ── Identify the most recent completed day & next upcoming day ────
  // We bucket fixtures by GUFF day (07:00–06:59 UK), not calendar day,
  // and skip over gap days (guff days with zero fixtures) in either
  // direction so the page never goes blank just because there's a rest day.
  const todayGuffKey = currentGuffDayKey();

  const completedFixtures = fixtures.filter(
    (f) => f.score_a !== "" && f.score_b !== ""
  );
  // "Upcoming" = no final score yet, and the fixture's guff day is today
  // or later. (Strict kickoff > now would mis-bucket a 2am Friday match
  // when the page is loaded at 4am Friday — still Thursday's guff day —
  // before scores have been entered.)
  const upcomingFixtures = fixtures.filter((f) => {
    if (f.score_a !== "" && f.score_b !== "") return false;
    return guffDayKey(f.kickoff_utc) >= todayGuffKey;
  });

  const completedByDate = {};
  for (const f of completedFixtures) {
    const k = guffDayKey(f.kickoff_utc);
    if (!completedByDate[k]) completedByDate[k] = [];
    completedByDate[k].push(f);
  }
  const upcomingByDate = {};
  for (const f of upcomingFixtures) {
    const k = guffDayKey(f.kickoff_utc);
    if (!upcomingByDate[k]) upcomingByDate[k] = [];
    upcomingByDate[k].push(f);
  }

  const completedDates = Object.keys(completedByDate).sort();
  const upcomingDates = Object.keys(upcomingByDate).sort();
  // Most recent completed guff day (skipping back over any gap days
  // happens implicitly because completedDates only contains days that
  // had at least one fixture).
  const yesterdayKey = completedDates[completedDates.length - 1] || null;
  // Next guff day with fixtures (skip-forward also implicit — gap days
  // never appear in upcomingDates).
  const nextDayKey = upcomingDates[0] || null;

  // Label policy for gap days. If yesterdayKey is the guff day immediately
  // before today, use "Yesterday's Verdict"; otherwise "Last Time Out".
  // If nextDayKey is today's guff day, use "Today"; otherwise "Up Next:
  // [weekday]".
  function dayKeyBefore(k) {
    // k is "YYYY-MM-DD"; produce the previous calendar day.
    const d = new Date(`${k}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() - 1);
    return londonDateKey(d.toISOString());
  }
  const yesterdayIsContiguous = yesterdayKey && yesterdayKey === dayKeyBefore(todayGuffKey);
  const nextDayIsToday = nextDayKey && nextDayKey === todayGuffKey;
  const yesterdayLabelHeading = yesterdayIsContiguous ? "Yesterday's Verdict" : "Last Time Out";
  const upcomingLabelHeading = nextDayIsToday
    ? "Today"
    : nextDayKey
      ? `Up Next: ${guffDayWeekday(nextDayKey)}`
      : null;

  // ── Standings & per-player context (always computed) ───────────────
  // We lift this out of the `if (yesterdayKey)` block below because the
  // lookahead section needs it too. On Day 1 of the tournament (no
  // yesterday), every player still has zero points and rank is alphabetical
  // — fine for the data layer, even if the editorial guidance is to
  // ignore standings until a few matches have been scored.

  // Total points per player from match predictions + general predictions.
  const totalPoints = {};
  for (const p of predictions) {
    if (!p.player_id || p.points_awarded === "") continue;
    totalPoints[p.player_id] =
      (totalPoints[p.player_id] || 0) + parseInt(p.points_awarded || "0");
  }
  for (const r of gpResponses) {
    if (!r.player_id || r.points_awarded === "") continue;
    totalPoints[r.player_id] =
      (totalPoints[r.player_id] || 0) + parseInt(r.points_awarded || "0");
  }

  // Current ranks (1-indexed). Tie-break: alphabetical on screen_name,
  // matching the existing rankList used for movement-table computation.
  const standingsNow = players
    .map((p) => ({
      player_id: p.player_id,
      screen_name: p.screen_name,
      real_name: p.real_name || "",
      points: totalPoints[p.player_id] || 0,
    }))
    .sort((a, b) => b.points - a.points || a.screen_name.localeCompare(b.screen_name));
  standingsNow.forEach((s, i) => (s.rank = i + 1));

  const playerRankMap = {};      // player_id -> rank (1-indexed)
  const playerPointsMap = {};    // player_id -> total points
  for (const s of standingsNow) {
    playerRankMap[s.player_id] = s.rank;
    playerPointsMap[s.player_id] = s.points;
  }

  const leaderPoints = standingsNow.length ? standingsNow[0].points : 0;
  // Total scored predictions across the field — used by the editorial
  // layer to decide whether standings commentary is even meaningful yet.
  // Roughly: standings start to matter once each player has ~2 scored
  // predictions, but that's an editorial judgement so we just expose
  // the raw count and let the prose decide.
  let totalScoredPreds = 0;
  for (const p of predictions) {
    if (p.points_awarded !== "" && p.points_awarded != null) totalScoredPreds++;
  }
  for (const r of gpResponses) {
    if (r.points_awarded !== "" && r.points_awarded != null) totalScoredPreds++;
  }

  // ── Streaks: bullseye + zero ─────────────────────────────────────
  // For each player, walk their match predictions in kickoff order, look
  // at the trailing run of scored predictions, and count consecutive
  // bullseyes (exact score) or consecutive zeros at the END of the run.
  // A player can be on a bullseye streak XOR a zero streak; not both.
  //
  // Why kickoff order, not submission order? The narrative arc people
  // care about is "they got the last three matches bang on" — that's
  // about the matches as played, not when the predictions were entered.

  // Map: fixture_id -> { score_a, score_b } for fixtures with a final score.
  const scoredFixtures = {};
  for (const f of fixtures) {
    if (f.score_a !== "" && f.score_b !== "") {
      scoredFixtures[f.fixture_id] = {
        score_a: parseInt(f.score_a),
        score_b: parseInt(f.score_b),
        kickoff_utc: f.kickoff_utc,
        team_a: f.team_a || "",
        team_b: f.team_b || "",
        flag_a: f.flag_a || "",
        flag_b: f.flag_b || "",
      };
    }
  }

  // Group predictions by player, keep only ones for scored fixtures,
  // sort by the fixture's kickoff time ascending.
  const predsByPlayer = {};
  for (const p of predictions) {
    if (!p.player_id) continue;
    if (p.pred_a === "" || p.pred_b === "") continue;
    const fx = scoredFixtures[p.fixture_id];
    if (!fx) continue;
    if (!predsByPlayer[p.player_id]) predsByPlayer[p.player_id] = [];
    predsByPlayer[p.player_id].push({
      pred_a: parseInt(p.pred_a),
      pred_b: parseInt(p.pred_b),
      score_a: fx.score_a,
      score_b: fx.score_b,
      kickoff_utc: fx.kickoff_utc,
      points_awarded: parseInt(p.points_awarded || "0"),
      team_a: fx.team_a,
      team_b: fx.team_b,
      flag_a: fx.flag_a,
      flag_b: fx.flag_b,
    });
  }
  for (const pid of Object.keys(predsByPlayer)) {
    predsByPlayer[pid].sort((a, b) =>
      new Date(a.kickoff_utc) - new Date(b.kickoff_utc)
    );
  }

  // Compute trailing streaks. Returns { bullseye: n, zero: n } where at
  // most one is > 0 (since they're mutually exclusive at the trailing end).
  function computeStreak(playerPreds) {
    if (!playerPreds || !playerPreds.length) return { bullseye: 0, zero: 0 };
    // Walk from the end backwards.
    let bullseye = 0;
    let zero = 0;
    let mode = null; // "bullseye" | "zero" | null
    for (let i = playerPreds.length - 1; i >= 0; i--) {
      const pp = playerPreds[i];
      const isBullseye = pp.pred_a === pp.score_a && pp.pred_b === pp.score_b;
      const isZero = pp.points_awarded === 0;
      if (mode === null) {
        if (isBullseye) { mode = "bullseye"; bullseye++; continue; }
        if (isZero)     { mode = "zero";     zero++;     continue; }
        break; // first trailing match was neither — no streak
      }
      if (mode === "bullseye" && isBullseye) { bullseye++; continue; }
      if (mode === "zero"     && isZero)     { zero++;     continue; }
      break;
    }
    return { bullseye, zero };
  }

  const playerStreakMap = {};
  for (const pid of Object.keys(predsByPlayer)) {
    playerStreakMap[pid] = computeStreak(predsByPlayer[pid]);
  }

  // ── All-time streak RECORDS (longest run anywhere in the tournament) ────
  // Different from computeStreak() above, which only cares about the run
  // happening RIGHT NOW at the trailing end. These three are record-book
  // stats — the best (or worst) a player has EVER strung together, using
  // the same predsByPlayer (every scored match, chronological by kickoff),
  // so a streak from Group Stage counts exactly the same as one from the
  // final. Needs at least 2 to count as a "streak" — a lone hit isn't one.
  function getResultOf(a, b) { return a > b ? "H" : b > a ? "A" : "D"; }

  function longestRun(playerPreds, isHit) {
    let best = 0, bestEnd = -1, cur = 0;
    for (let i = 0; i < playerPreds.length; i++) {
      if (isHit(playerPreds[i])) {
        cur++;
        if (cur > best) { best = cur; bestEnd = i; }
      } else {
        cur = 0;
      }
    }
    return { length: best, endIdx: bestEnd };
  }

  function matchLabel(pp) {
    return `${pp.flag_a} ${pp.team_a} ${pp.score_a}-${pp.score_b} ${pp.team_b} ${pp.flag_b}`
      .replace(/\s+/g, " ").trim();
  }

  const STREAK_HIT_TESTS = {
    exact: (pp) => pp.pred_a === pp.score_a && pp.pred_b === pp.score_b,
    result: (pp) => getResultOf(pp.pred_a, pp.pred_b) === getResultOf(pp.score_a, pp.score_b),
    wrong: (pp) => getResultOf(pp.pred_a, pp.pred_b) !== getResultOf(pp.score_a, pp.score_b),
  };

  function buildStreakRecord(kind) {
    const isHit = STREAK_HIT_TESTS[kind];
    let bestLength = 0;
    let holders = [];
    for (const pid of Object.keys(predsByPlayer)) {
      const run = longestRun(predsByPlayer[pid], isHit);
      if (run.length === 0) continue;
      if (run.length > bestLength) {
        bestLength = run.length;
        holders = [];
      }
      if (run.length === bestLength) {
        const player = playerById[pid];
        const endPred = predsByPlayer[pid][run.endIdx];
        holders.push({
          player_id: pid,
          screen_name: player ? player.screen_name : "Someone",
          length: run.length,
          last_match: matchLabel(endPred),
        });
      }
    }
    if (bestLength < 2) return { length: 0, holders: [] }; // no real streak yet
    holders.sort((a, b) => a.screen_name.localeCompare(b.screen_name));
    return { length: bestLength, holders };
  }

  const streakRecords = {
    hottest: buildStreakRecord("exact"),   // most exact scores in a row
    form: buildStreakRecord("result"),     // most correct results (exact or not) in a row
    unlucky: buildStreakRecord("wrong"),   // most wrong results in a row
  };

  // ── Persons of Interest: cumulative points history (auth only) ─────────
  // Powers a line chart on the Stats page: the viewer's cumulative points
  // by guff day, plotted against the same series for the people they've
  // favourited (or, if they haven't favourited anyone yet, the current
  // leader — so the chart is never just empty). This never spoils future
  // predictions: it's entirely retrospective, points already awarded on
  // matches already played, grouped by the day they landed.
  //
  // Built from predsByPlayer (already sorted by kickoff ascending), so no
  // extra Sheets reads. Additive field only — every other response field
  // is unchanged, since archive snapshots and other pages depend on this
  // payload's existing shape.
  let poiHistory = null;
  if (user) {
    const myFavouriteIds = favourites
      .filter((f) => f.player_id === user.player_id)
      .map((f) => f.favourite_player_id)
      .filter((pid) => playerById[pid]);

    let comparisonIds = myFavouriteIds;
    if (!comparisonIds.length) {
      const leader = standingsNow.find((s) => s.player_id !== user.player_id);
      comparisonIds = leader ? [leader.player_id] : [];
    }

    const seriesIds = [user.player_id, ...comparisonIds].filter(
      (pid, i, arr) => playerById[pid] && arr.indexOf(pid) === i
    );

    // Union of every guff day that had at least one scored match, across
    // the whole field — so every player's line is plotted on the same
    // day axis, with flat stretches on days they had nothing on.
    const allDayKeys = new Set();
    for (const fx of Object.values(scoredFixtures)) {
      allDayKeys.add(guffDayKey(fx.kickoff_utc));
    }
    const dayKeys = [...allDayKeys].sort();

    if (dayKeys.length > 0) {
      const series = seriesIds.map((pid) => {
        const byDay = {};
        for (const pp of predsByPlayer[pid] || []) {
          const k = guffDayKey(pp.kickoff_utc);
          byDay[k] = (byDay[k] || 0) + pp.points_awarded;
        }
        let running = 0;
        const points = dayKeys.map((k) => {
          running += byDay[k] || 0;
          return running;
        });
        const player = playerById[pid];
        return {
          player_id: pid,
          screen_name: player ? player.screen_name : "Someone",
          is_you: pid === user.player_id,
          is_fallback_leader: !myFavouriteIds.length && pid !== user.player_id,
          points,
        };
      });

      poiHistory = {
        day_keys: dayKeys,
        day_labels: dayKeys.map((k) => guffDayWeekday(k).slice(0, 3) + " " + k.slice(8, 10)),
        series,
        used_fallback_leader: !myFavouriteIds.length,
      };
    }
  }

  // Helper to build a per-player context object the lookahead can hand
  // to the editorial layer. Always safe to call — defaults sensibly
  // for players with no predictions / no rank yet.
  function playerContext(playerId) {
    const player = playerById[playerId];
    const rank = playerRankMap[playerId] || null;
    const points = playerPointsMap[playerId] || 0;
    const streak = playerStreakMap[playerId] || { bullseye: 0, zero: 0 };
    return {
      player_id: playerId,
      screen_name: player ? player.screen_name : null,
      real_name: player ? (player.real_name || "") : "",
      rank,
      points,
      points_behind_leader: rank && rank > 1 ? leaderPoints - points : 0,
      bullseye_streak: streak.bullseye,
      zero_streak: streak.zero,
    };
  }

  // ── YESTERDAY: build match recaps & movement table ────────────────
  let yesterday = null;
  let yourRivalsDay = null;
  let favouritesTable = null;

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
      const doublePoints = isDoublePoints(f, baselines);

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
        actual_result: actualResult,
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
        consensus_label:
          dominantResult === "H" ? f.team_a :
          dominantResult === "A" ? f.team_b :
          "Draw",
        result_counts: counts,
        total_goals: actualA + actualB,
      };
    });

    // ── Movement table: compute today's points and rank delta ──────
    const yesterdayFixtureIds = new Set(dayMatches.map((f) => f.fixture_id));

    const pointsToday = {};
    const bullseyesToday = {};
    const predsTodayByPlayer = {};
    for (const p of predictions) {
      if (yesterdayFixtureIds.has(p.fixture_id) && p.points_awarded !== "") {
        const pts = parseInt(p.points_awarded || "0");
        pointsToday[p.player_id] = (pointsToday[p.player_id] || 0) + pts;
        predsTodayByPlayer[p.player_id] = (predsTodayByPlayer[p.player_id] || 0) + 1;
        // Bullseye = points_awarded equals the exact-points for that fixture
        // We approximate: a player bullseyed if any prediction's points equal
        // the fixture's points_exact and the prediction matched the score.
        // For simplicity: count predictions where pred matches actual score.
        const fixture = dayMatches.find((f) => f.fixture_id === p.fixture_id);
        if (fixture) {
          const actA = parseInt(fixture.score_a);
          const actB = parseInt(fixture.score_b);
          const predA = parseInt(p.pred_a);
          const predB = parseInt(p.pred_b);
          if (predA === actA && predB === actB) {
            bullseyesToday[p.player_id] = (bullseyesToday[p.player_id] || 0) + 1;
          }
        }
      }
    }

    // Standings are already computed at handler scope (totalPoints,
    // playerRankMap, standingsNow). We only need to compute "rank before
    // today's points landed" here, which is local to the yesterday block.
    const rankList = (totals) =>
      players
        .map((p) => ({ player_id: p.player_id, name: p.screen_name, pts: totals[p.player_id] || 0 }))
        .sort((a, b) => b.pts - a.pts || a.name.localeCompare(b.name));

    const totalBefore = {};
    for (const pid of Object.keys(totalPoints)) {
      totalBefore[pid] = (totalPoints[pid] || 0) - (pointsToday[pid] || 0);
    }
    const ranksBefore = rankList(totalBefore);
    const rankBeforeMap = {};
    ranksBefore.forEach((r, i) => (rankBeforeMap[r.player_id] = i + 1));

    // Backwards-compat aliases — code below this block was originally
    // written against these names. Now they're just references to the
    // handler-scope equivalents.
    const totalNow = totalPoints;
    const rankNowMap = playerRankMap;

    const movers = players
      .map((p) => ({
        name: p.screen_name,
        player_id: p.player_id,
        points_today: pointsToday[p.player_id] || 0,
        rank_before: rankBeforeMap[p.player_id],
        rank_now: rankNowMap[p.player_id],
        delta: (rankBeforeMap[p.player_id] || 0) - (rankNowMap[p.player_id] || 0),
      }))
      .filter((m) => m.points_today > 0 || m.delta !== 0);

    movers.sort((a, b) => b.points_today - a.points_today);
    const star = movers.length && movers[0].points_today > 0 ? movers[0] : null;

    const climbers = [...movers].sort((a, b) => b.delta - a.delta);
    const topClimber = climbers.length && climbers[0].delta > 0 ? climbers[0] : null;

    const fallers = [...movers].sort((a, b) => a.delta - b.delta);
    const topFaller =
      fallers.length && fallers[0].delta < 0 ? fallers[0] : null;

    const goalfest = [...matchRecaps].sort(
      (a, b) => b.total_goals - a.total_goals
    )[0];

    const chalkiest = matchRecaps
      .filter((m) => m.consensus_result === m.actual_result)
      .sort((a, b) => b.consensus_pct - a.consensus_pct)[0];

    const shock = matchRecaps.filter((m) => m.is_shock).sort(
      (a, b) => b.consensus_pct - a.consensus_pct
    )[0];

    const zeroPlayers = players.filter((p) => {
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
      label: guffDayLabel(yesterdayKey),
      heading: yesterdayLabelHeading,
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

    // ── YOUR RIVALS' DAY (auth required) ───────────────────────
    if (user) {
      const myFavouriteIds = favourites
        .filter((f) => f.player_id === user.player_id)
        .map((f) => f.favourite_player_id);

      if (myFavouriteIds.length > 0) {
        const yourPoints = pointsToday[user.player_id] || 0;
        const yourBullseyes = bullseyesToday[user.player_id] || 0;
        const youPredicted = (predsTodayByPlayer[user.player_id] || 0) > 0;
        const yourRankNow = rankNowMap[user.player_id];
        const yourRankBefore = rankBeforeMap[user.player_id];

        yourRivalsDay = myFavouriteIds
          .map((rivalId) => {
            const rival = playerById[rivalId];
            if (!rival) return null;
            const rivalPoints = pointsToday[rivalId] || 0;
            const rivalBullseyes = bullseyesToday[rivalId] || 0;
            const rivalPredicted = (predsTodayByPlayer[rivalId] || 0) > 0;
            const rivalRankNow = rankNowMap[rivalId];
            const rivalRankBefore = rankBeforeMap[rivalId];
            const rankDelta = (rivalRankBefore || 0) - (rivalRankNow || 0);
            const pointDelta = rivalPoints - yourPoints;

            const takeaway = pickTakeaway(rival.screen_name, {
              point_delta: pointDelta,
              they_bullseyed: rivalBullseyes > 0,
              you_bullseyed: yourBullseyes > 0,
              they_predicted: rivalPredicted,
              you_predicted: youPredicted,
            });

            return {
              player_id: rivalId,
              screen_name: rival.screen_name,
              real_name: rival.real_name || "",
              points_yesterday: rivalPoints,
              bullseyes_yesterday: rivalBullseyes,
              rank_now: rivalRankNow || null,
              rank_change: rankDelta,
              your_points_yesterday: yourPoints,
              point_delta: pointDelta,
              takeaway,
            };
          })
          .filter(Boolean);

        // Combined mini league table: you + favourites, sorted by current
        // rank. Reuses the maps already built above; purely additive.
        const youPlayer = playerById[user.player_id];
        const youRow = {
          is_you: true,
          player_id: user.player_id,
          screen_name: youPlayer ? youPlayer.screen_name : "You",
          real_name: youPlayer ? (youPlayer.real_name || "") : "",
          rank: yourRankNow || null,
          total_points: playerPointsMap[user.player_id] || 0,
          rank_change: (yourRankBefore || 0) - (yourRankNow || 0),
          points_yesterday: yourPoints,
          bullseyes_yesterday: yourBullseyes,
        };
        const rivalRows = yourRivalsDay.map((r) => ({
          is_you: false,
          player_id: r.player_id,
          screen_name: r.screen_name,
          real_name: r.real_name,
          rank: r.rank_now,
          total_points: playerPointsMap[r.player_id] || 0,
          rank_change: r.rank_change,
          points_yesterday: r.points_yesterday,
          bullseyes_yesterday: r.bullseyes_yesterday,
        }));
        favouritesTable = [youRow, ...rivalRows].sort(
          (a, b) => (a.rank || 9999) - (b.rank || 9999)
        );
      }
    }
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
      const doublePoints = isDoublePoints(f, baselines);

      const matchPreds = predictions.filter(
        (p) => p.fixture_id === f.fixture_id && p.pred_a !== "" && p.pred_b !== ""
      );

      const counts = { H: 0, D: 0, A: 0 };
      const scoreCounts = {};
      for (const p of matchPreds) {
        const predA = parseInt(p.pred_a);
        const predB = parseInt(p.pred_b);
        counts[getResult(predA, predB)]++;
        const k = `${predA}-${predB}`;
        scoreCounts[k] = (scoreCounts[k] || 0) + 1;
      }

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

      // Build the per-prediction list with player context attached.
      // The editorial layer (both the hand-written matchEditorial in
      // stats.html and the auto-generated lookaheadOpener) can use this
      // to write contrasts like "current leader Dave is on a 1-2,
      // but Bob in 2nd is calling 1-1".
      const predictionsWithContext = matchPreds.map((p) => {
        const ctx = playerContext(p.player_id);
        return {
          player_id: p.player_id,
          screen_name: ctx.screen_name,
          real_name: ctx.real_name,
          pred_a: parseInt(p.pred_a),
          pred_b: parseInt(p.pred_b),
          pred_result: getResult(parseInt(p.pred_a), parseInt(p.pred_b)),
          // Per-player league context. rank may be null if the player
          // has somehow been removed; safe to ignore in that case.
          rank: ctx.rank,
          points: ctx.points,
          points_behind_leader: ctx.points_behind_leader,
          bullseye_streak: ctx.bullseye_streak,
          zero_streak: ctx.zero_streak,
        };
      });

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
        // Per-prediction list with rank + streak context. Editorial uses this.
        predictions_with_context: predictionsWithContext,
        // Guffbot's verdict on this fixture. `guffbot` is the ready-to-show
        // string ("Guffbot fancies Brazil") or null when Guffbot stays quiet
        // (placeholder/unrated teams). `guffbot_pick` is the favoured team's
        // NAME (or null on a too-close-to-call / quiet), so the frontend can
        // compare it against consensus_label for the model-vs-crowd line.
        guffbot: Guffbot.tag(f.team_a, f.team_b, { salt: "dayahead" }),
        guffbot_pick: Guffbot.pick(f.team_a, f.team_b),
      };
    });

    const banker = [...matchPreviews]
      .filter((m) => m.total_preds >= 3)
      .sort((a, b) => b.consensus_pct - a.consensus_pct)[0];

    const swing = [...matchPreviews]
      .filter((m) => m.total_preds >= 3)
      .sort((a, b) => b.diversity - a.diversity)[0];

    upcoming = {
      date_key: nextDayKey,
      label: guffDayLabel(nextDayKey),
      heading: upcomingLabelHeading,
      matches: matchPreviews,
      banker:
        banker && banker.consensus_pct >= 60 && banker !== swing ? banker : null,
      swing: swing && swing.diversity >= 50 ? swing : null,
    };
  }

  // Top-level standings context for the editorial layer. Includes:
  //  - leader / runner-up info so the prose can frame contrasts
  //  - total_scored_preds so the editorial can decide whether standings
  //    are mature enough to talk about (rule of thumb: ~3+ preds per
  //    player average, so ~3 * total_players)
  //  - top5 for quick reference
  const standingsContext = {
    total_players: standingsNow.length,
    total_scored_preds: totalScoredPreds,
    leader: standingsNow[0] || null,
    runner_up: standingsNow[1] || null,
    leader_gap: standingsNow.length >= 2
      ? standingsNow[0].points - standingsNow[1].points
      : 0,
    top5: standingsNow.slice(0, 5),
    // Editorial-readiness flag. Conservative threshold: each player has
    // averaged at least ~2 scored predictions. Below this, standings
    // shouldn't drive the narrative.
    is_mature: standingsNow.length > 0 &&
               totalScoredPreds >= 2 * standingsNow.length,
  };

  // ── Adaptive caching ────────────────────────────────────────────────
  // Content only changes while a match is in play (or near kickoff). Serve
  // the edge copy instantly via stale-while-revalidate. IMPORTANT: when a
  // user is logged in the payload is personalised (your_rivals_day /
  // favourites_table), so it must NOT be shared on the CDN — use a private
  // (browser-only) cache in that case.
  const nowMs = Date.now();
  const liveOrSoon = fixtures.some((f) => {
    const ko = Date.parse(f.kickoff_utc);
    if (isNaN(ko)) return false;
    const hasFinal = f.score_a !== "" && f.score_b !== "";
    return (!hasFinal && ko <= nowMs && ko > nowMs - 9000000)
        || (ko > nowMs && ko < nowMs + 5400000);
  });
  const ttl = liveOrSoon ? 30 : 600;
  const cacheHeaders = user
    ? { "Cache-Control": `private, max-age=${liveOrSoon ? 15 : 60}, stale-while-revalidate=300` }
    : {
        "Cache-Control": `public, max-age=${liveOrSoon ? 15 : 120}, s-maxage=${ttl}, stale-while-revalidate=600`,
        "Netlify-CDN-Cache-Control": `public, s-maxage=${ttl}, stale-while-revalidate=600`,
      };

  return respond(200, {
    yesterday,
    upcoming,
    your_rivals_day: yourRivalsDay,
    favourites_table: favouritesTable,
    standings_context: standingsContext,
    streak_records: streakRecords,
    poi_history: poiHistory,
    has_anything: !!(yesterday || upcoming),
  }, cacheHeaders);
};
