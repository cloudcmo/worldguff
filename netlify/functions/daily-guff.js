const { getRange, toObjects, isTrue, respond } = require("./_sheets");
const Guffbot = require("./guffbot.js");

// Optional auth — if a valid token is present we add per-user rivals data.
// If not, the public response (yesterday + upcoming) still works fine.
let verifyToken;
try {
  ({ verifyToken } = require("./_auth"));
} catch (e) {
  verifyToken = () => null;
}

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

// ── Guff-day boundary (07:00 UK time) ───────────────────────────────
// A "guff day" runs from 07:00 UK on calendar day N to 06:59 UK on
// calendar day N+1, so a match kicking off at 02:00 or 05:00 UK Friday
// belongs to Thursday's guff day. We achieve this by shifting the time
// back 7 hours before extracting the London-local date.
const GUFF_DAY_OFFSET_HOURS = 7;

function guffDayKey(utcStr) {
  const shifted = new Date(new Date(utcStr).getTime() - GUFF_DAY_OFFSET_HOURS * 3600 * 1000);
  return londonDateKey(shifted.toISOString());
}

// The label shown to users — e.g. "Thursday, 11 June" — should reflect the
// guff day, not the calendar day. We pick a representative timestamp inside
// the guff day (12:00 UK on the shifted date) and format that.
function guffDayLabel(guffDayKeyStr) {
  // guffDayKeyStr is "YYYY-MM-DD" already in London-local terms.
  // Build a noon-UTC timestamp for that date; noon is safely inside the
  // London day regardless of BST/GMT.
  const noonUtc = `${guffDayKeyStr}T12:00:00Z`;
  return new Date(noonUtc).toLocaleDateString("en-GB", {
    timeZone: "Europe/London",
    weekday: "long", day: "numeric", month: "long",
  });
}

// Short weekday name for "Up Next: Saturday" style labels.
function guffDayWeekday(guffDayKeyStr) {
  const noonUtc = `${guffDayKeyStr}T12:00:00Z`;
  return new Date(noonUtc).toLocaleDateString("en-GB", {
    timeZone: "Europe/London",
    weekday: "long",
  });
}

// What's the current guff day right now? Same shift as guffDayKey.
function currentGuffDayKey() {
  const nowShifted = new Date(Date.now() - GUFF_DAY_OFFSET_HOURS * 3600 * 1000);
  return londonDateKey(nowShifted.toISOString());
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

  // ── YESTERDAY: build match recaps & movement table ────────────────
  let yesterday = null;
  let yourRivalsDay = null;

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
      const doublePoints = pointsResult >= 4 || pointsExact >= 10;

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

  return respond(200, {
    yesterday,
    upcoming,
    your_rivals_day: yourRivalsDay,
    has_anything: !!(yesterday || upcoming),
  });
};
