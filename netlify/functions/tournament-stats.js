// Aggregates match events (from the events_json column the sync/backfill
// populate) across every fixture into tournament-wide tables:
//   - Golden Guff: top scorers + assist leaders
//   - Authority non-compliance: cards by team, top offenders, red-card list
//
// Public + CDN-cached: it's the same aggregate for everyone and changes only
// when a match's events are written, so caching keeps Sheets reads down.

const { getRanges, toObjects, isTrue, respond } = require("./_sheets");
const { computeScotland } = require("./_scotland");
const { penaltyGamble } = require("./_scoring");
const { guffDayKey, guffDayLabel } = require("./_guffday");

// Knockout-stage detection — mirrors the other functions.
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

// Net Penalty Lottery standings: each player's running +/- from shootout
// gambles across every finished knockout that went to pens. Uses the shared
// penaltyGamble so the totals match the scoreboard exactly. Only players who
// actually placed a bet appear.
function buildPenaltyLottery(fixtures, predictions, nameById) {
  const tally = {}; // player_id → { name, net, won, lost, placed }
  let shootouts = 0;
  let total_gambles = 0;

  for (const f of fixtures) {
    if (!isKnockoutStage(f.stage)) continue;
    if (String(f.went_to_pens || "").trim().toUpperCase() !== "TRUE") continue;
    const winner = String(f.actual_winner || "").trim().toUpperCase();
    if (winner !== "A" && winner !== "B") continue;
    shootouts++;

    for (const p of predictions) {
      if (p.fixture_id !== f.fixture_id) continue;
      if (p.pred_a === "" || p.pred_b === "") continue;
      if (parseInt(p.pred_a) !== parseInt(p.pred_b)) continue; // draws only
      const pick = String(p.pred_advance || "").trim().toUpperCase();
      if (pick !== "A" && pick !== "B") continue;               // sat it out
      total_gambles++;
      const delta = penaltyGamble(
        parseInt(p.pred_a), parseInt(p.pred_b), pick,
        winner, f.went_to_pens, f.points_advance
      );
      const t = (tally[p.player_id] ||= {
        name: nameById[p.player_id] || "Someone", net: 0, won: 0, lost: 0, placed: 0,
      });
      t.placed++;
      t.net += delta;
      if (pick === winner) t.won++; else t.lost++;
    }
  }

  const leaderboard = Object.values(tally).sort(
    (a, b) => b.net - a.net || b.won - a.won || a.name.localeCompare(b.name)
  );
  return { leaderboard, shootouts, total_gambles };
}

function parseEvents(json) {
  if (!json) return null;
  try {
    const d = JSON.parse(json);
    return d && Array.isArray(d.events) ? d.events : null;
  } catch {
    return null;
  }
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

// ── Predictability Index (tournament-wide) + Chalk Rating ──────────────
// For every finished fixture with at least MIN_PREDS predictions, "hit%" is
// the share of the field who got the RESULT right (exact score or just the
// right side/draw) — same formula the old per-day version used, just run
// across every fixture that's ever been played instead of one day's worth.
// Top 10 = the bankers the field read correctly almost to a man; bottom 10
// = the results that blindsided nearly everyone.
const MIN_PREDS_FOR_PREDICTABILITY = 3;

function buildPredictability(fixtures, predictions) {
  const predsByFixture = {};
  for (const p of predictions) {
    if (!p.fixture_id) continue;
    (predsByFixture[p.fixture_id] ||= []).push(p);
  }

  const rows = [];
  let chalkCorrect = 0;
  let chalkTotal = 0;

  for (const f of fixtures) {
    if (f.score_a === "" || f.score_b === "" || f.score_a == null || f.score_b == null) continue;
    const a = parseInt(f.score_a);
    const b = parseInt(f.score_b);
    if (Number.isNaN(a) || Number.isNaN(b)) continue;
    const actual = getResult(a, b);

    const preds = (predsByFixture[f.fixture_id] || []).filter(
      (p) => p.pred_a !== "" && p.pred_b !== "" && p.pred_a != null && p.pred_b != null
    );
    const total = preds.length;
    if (total < MIN_PREDS_FOR_PREDICTABILITY) continue;

    let exact = 0, resultOnly = 0;
    const counts = { H: 0, D: 0, A: 0 };
    for (const p of preds) {
      const pa = parseInt(p.pred_a), pb = parseInt(p.pred_b);
      const predResult = getResult(pa, pb);
      counts[predResult]++;
      if (pa === a && pb === b) exact++;
      else if (predResult === actual) resultOnly++;
    }
    const hit = Math.min(100, pct(exact, total) + pct(resultOnly, total));

    // Chalk Rating: did the field's single most-backed outcome match reality?
    const dominant = Object.keys(counts).reduce((x, y) => (counts[x] >= counts[y] ? x : y));
    chalkTotal++;
    if (dominant === actual) chalkCorrect++;

    rows.push({
      fixture_id: f.fixture_id,
      team_a: f.team_a, team_b: f.team_b,
      flag_a: f.flag_a || "🏴", flag_b: f.flag_b || "🏴",
      score_a: a, score_b: b,
      stage: f.stage,
      total_preds: total,
      exact_pct: pct(exact, total),
      hit_pct: hit,
    });
  }

  const byHitDesc = [...rows].sort((x, y) => y.hit_pct - x.hit_pct || y.total_preds - x.total_preds);
  const byHitAsc = [...rows].sort((x, y) => x.hit_pct - y.hit_pct || y.total_preds - x.total_preds);

  return {
    most_predictable: byHitDesc.slice(0, 10),
    least_predictable: byHitAsc.slice(0, 10),
    chalk_rating: { correct: chalkCorrect, total: chalkTotal, pct: pct(chalkCorrect, chalkTotal) },
  };
}

// ── Best Comebacks + Late Goals Analysis ────────────────────────────────
// Both are derived from the same goal-by-goal walk through events_json, so
// they're built together in one pass over the (already-fetched) fixtures.
// A comeback = the team that eventually won the fixture (outright, or the
// shootout) was, at some point during the match, behind by N goals — N is
// the "deficit overcome". Late goals = every goal scored at minute <= 90
// (i.e. normal time including stoppage; extra-time goals in the 91-120
// range are excluded per the brief — "as late as possible in normal time"),
// ranked by how late it landed.
function buildDramaStats(fixtures) {
  const comebacks = [];
  const lateGoals = [];

  for (const f of fixtures) {
    const events = parseEvents(f.events_json);
    if (!events) continue;
    const goals = events.filter((e) => e.kind === "goal").slice();
    // Defensive sort — events_json is written in chronological order already,
    // but a stable sort here costs nothing and guards against a future
    // source change.
    goals.sort((x, y) => (x.minute || 0) - (y.minute || 0) || (x.injuryTime || 0) - (y.injuryTime || 0));

    let maxDeficitA = 0, maxDeficitB = 0;
    for (const e of goals) {
      const sc = e.score;
      if (sc && typeof sc.home === "number" && typeof sc.away === "number") {
        maxDeficitA = Math.max(maxDeficitA, sc.away - sc.home);
        maxDeficitB = Math.max(maxDeficitB, sc.home - sc.away);
      }
      const minute = e.minute || 0;
      if (minute <= 90) {
        lateGoals.push({
          minute,
          injury_time: e.injuryTime || 0,
          player: e.player || (e.goalType === "OWN" ? "Own goal" : "Unknown"),
          is_own_goal: e.goalType === "OWN",
          team: e.side === "A" ? f.team_a : f.team_b,
          flag: e.side === "A" ? (f.flag_a || "🏴") : (f.flag_b || "🏴"),
          opponent: e.side === "A" ? f.team_b : f.team_a,
          match: `${f.team_a} v ${f.team_b}`,
          stage: f.stage,
        });
      }
    }

    if (f.score_a === "" || f.score_b === "" || f.score_a == null || f.score_b == null) continue;
    const finalA = parseInt(f.score_a), finalB = parseInt(f.score_b);
    if (Number.isNaN(finalA) || Number.isNaN(finalB)) continue;

    let winnerSide = null;
    if (finalA > finalB) winnerSide = "A";
    else if (finalB > finalA) winnerSide = "B";
    else if (String(f.went_to_pens || "").trim().toUpperCase() === "TRUE") {
      const w = String(f.actual_winner || "").trim().toUpperCase();
      if (w === "A" || w === "B") winnerSide = w;
    }
    if (!winnerSide) continue;

    const deficit = winnerSide === "A" ? maxDeficitA : maxDeficitB;
    if (deficit > 0) {
      comebacks.push({
        fixture_id: f.fixture_id,
        winner: winnerSide === "A" ? f.team_a : f.team_b,
        winner_flag: winnerSide === "A" ? (f.flag_a || "🏴") : (f.flag_b || "🏴"),
        loser: winnerSide === "A" ? f.team_b : f.team_a,
        loser_flag: winnerSide === "A" ? (f.flag_b || "🏴") : (f.flag_a || "🏴"),
        score_a: finalA, score_b: finalB,
        stage: f.stage,
        deficit,
        via_pens: String(f.went_to_pens || "").trim().toUpperCase() === "TRUE",
      });
    }
  }

  comebacks.sort((x, y) => y.deficit - x.deficit);
  lateGoals.sort((x, y) => y.minute - x.minute || y.injury_time - x.injury_time);

  return {
    comebacks: comebacks.slice(0, 10),
    late_goals: lateGoals.slice(0, 15),
  };
}

// ── Snakes & Ladders, all-time ──────────────────────────────────────────
// The biggest single-guff-day rank climb and rank drop anywhere across the
// whole tournament (not just "yesterday" — that's the day-scoped version
// on the homepage). Walks every guff day chronologically, building
// cumulative points and a SHARED rank (tied players share a rank number,
// so a cluster of 0-point ties on day one can't look like a 40-place
// "climb" the moment one of them scores) day by day, and keeps the single
// biggest rise and fall seen anywhere in that walk.
function buildSnakesLaddersAllTime(fixtures, predictions, players) {
  const nameById = {};
  for (const p of players) {
    if (p.player_id) nameById[p.player_id] = p.screen_name || p.real_name || "Someone";
  }
  const allPids = Object.keys(nameById);
  if (!allPids.length) return { best_climb: null, best_drop: null };

  const fixtureDay = {};
  for (const f of fixtures) {
    if (f.score_a === "" || f.score_b === "" || !f.kickoff_utc) continue;
    fixtureDay[f.fixture_id] = guffDayKey(f.kickoff_utc);
  }

  const pointsByDayPlayer = {}; // day -> player_id -> points
  for (const p of predictions) {
    const day = fixtureDay[p.fixture_id];
    if (!day || p.points_awarded === "" || p.points_awarded == null) continue;
    (pointsByDayPlayer[day] ||= {});
    pointsByDayPlayer[day][p.player_id] = (pointsByDayPlayer[day][p.player_id] || 0) + parseInt(p.points_awarded || "0");
  }

  const dayKeys = Object.keys(pointsByDayPlayer).sort();
  const cum = {};
  for (const pid of allPids) cum[pid] = 0;

  function sharedRank() {
    const ranked = [...allPids].sort((x, y) => cum[y] - cum[x]);
    const rank = {};
    ranked.forEach((pid, i) => {
      rank[pid] = i > 0 && cum[pid] === cum[ranked[i - 1]] ? rank[ranked[i - 1]] : i + 1;
    });
    return rank;
  }

  let prevRank = null;
  let bestClimb = null, bestDrop = null;

  for (const day of dayKeys) {
    const dayPoints = pointsByDayPlayer[day];
    for (const pid of allPids) cum[pid] += dayPoints[pid] || 0;
    const rankNow = sharedRank();
    if (prevRank) {
      for (const pid of allPids) {
        if (!dayPoints[pid]) continue; // only players who actually scored that day
        const delta = prevRank[pid] - rankNow[pid];
        if (delta > 0 && (!bestClimb || delta > bestClimb.delta)) {
          bestClimb = { name: nameById[pid], delta, day, rank_now: rankNow[pid] };
        }
        if (delta < 0 && (!bestDrop || delta < bestDrop.delta)) {
          bestDrop = { name: nameById[pid], delta, day, rank_now: rankNow[pid] };
        }
      }
    }
    prevRank = rankNow;
  }

  if (bestClimb) bestClimb.day_label = guffDayLabel(bestClimb.day);
  if (bestDrop) bestDrop.day_label = guffDayLabel(bestDrop.day);

  return { best_climb: bestClimb, best_drop: bestDrop };
}

exports.handler = async (event) => {
  if (event.httpMethod === "OPTIONS") return respond(200, {});

  let fixtures, stateRows, predictionsRows, playersRows;
  try {
    // One batched read for all ranges (counts as a single read request).
    const [fixtureRows, sRows, predRows, playerRows] = await getRanges([
      "fixtures!A:Z",
      "live_state!A:C",
      "predictions!A:Z",
      "players!A:F",
    ]);
    fixtures = toObjects(fixtureRows).filter((f) => isTrue(f.live) && f.fixture_id);
    stateRows = sRows;
    predictionsRows = predRows;
    playersRows = playerRows;
  } catch (e) {
    return respond(500, { error: e.message });
  }

  // Live matches keep their events in the live_state cache; events_json on the
  // fixtures sheet is only written at full-time. Merge the live cache in so the
  // stats reflect goals/cards/own-goals happening right now, not just finished
  // games. (Same cache live-match.js / live-status.js read.)
  const liveEventsById = {};
  const liveIds = new Set();
  if (stateRows && stateRows.length >= 2) {
    let snapshot = [];
    try { snapshot = JSON.parse((stateRows[1] || [])[1] || "[]"); } catch { snapshot = []; }
    for (const m of snapshot) {
      if (m && m.fixture_id) {
        liveIds.add(m.fixture_id);
        if (Array.isArray(m.events)) liveEventsById[m.fixture_id] = m.events;
      }
    }
  }

  // Scotland Party-ometer — derived from the fixtures we already have.
  const scotland = computeScotland(fixtures, liveIds, new Date());

  const scorers = {};       // player → { player, team, flag, goals }
  const assists = {};       // player → { player, team, flag, assists }
  const cardsByPlayer = {}; // player → { player, team, flag, yellow, red }
  const cardsByTeam = {};   // team   → { team, flag, yellow, red }
  const redCards = [];      // { player, team, flag, minute, match }
  const ownGoals = [];      // { player, team, flag, minute, match } — team = the side that put it in their OWN net
  const penaltyEvents = []; // normal-play/extra-time spot kicks — see buildPenalties() below
  let totalGoals = 0;
  let matchesWithData = 0;

  for (const f of fixtures) {
    // Prefer the finished match's saved events; fall back to the live cache so
    // an in-play match still contributes. (events_json is written at FT; until
    // then the live game's events only exist in live_state.)
    const events = parseEvents(f.events_json) || liveEventsById[f.fixture_id] || null;
    if (!events) continue;
    matchesWithData++;
    const teamFor = (side) => (side === "A" ? f.team_a : f.team_b);
    const flagFor = (side) => (side === "A" ? f.flag_a || "" : f.flag_b || "");
    const kickoffMs = f.kickoff_utc ? new Date(f.kickoff_utc).getTime() : 0;

    for (const e of events) {
      // Penalty side can be null (see normalisePenalties in _match-events.js —
      // the API's `team` field on this array is frequently unpopulated and
      // every fallback failed), so don't blindly run it through teamFor/
      // flagFor — that would misattribute an unresolved kick to team_b.
      const team = e.side ? teamFor(e.side) : "";
      const flag = e.side ? flagFor(e.side) : "";

      if (e.kind === "goal") {
        totalGoals++;
        if (e.goalType === "OWN") {
          // football-data attributes an own goal to the scorer's own team
          // (the side `e.side` here), with the scorer named — exactly what we
          // want: which team's player put it in their own net.
          ownGoals.push({ player: e.player || "", team, flag, minute: e.minute, match: `${f.team_a} v ${f.team_b}` });
        } else if (e.player) {
          (scorers[e.player] ||= { player: e.player, team, flag, goals: 0 }).goals++;
        }
        if (e.assist) {
          (assists[e.assist] ||= { player: e.assist, team, flag, assists: 0 }).assists++;
        }
      } else if (e.kind === "card") {
        const isRed = e.card === "RED" || e.card === "YELLOW_RED";
        const ct = (cardsByTeam[team] ||= { team, flag, yellow: 0, red: 0 });
        if (isRed) ct.red++; else ct.yellow++;
        if (e.player) {
          const cp = (cardsByPlayer[e.player] ||= { player: e.player, team, flag, yellow: 0, red: 0 });
          if (isRed) cp.red++; else cp.yellow++;
        }
        if (isRed) {
          redCards.push({ player: e.player || "", team, flag, minute: e.minute, match: `${f.team_a} v ${f.team_b}` });
        }
      } else if (e.kind === "penalty") {
        penaltyEvents.push({
          fixture_id: f.fixture_id,
          kickoff_ms: kickoffMs,
          minute: e.minute,
          injury_time: e.injuryTime || 0,
          player: e.player || "",
          scored: !!e.scored,
          team,
          flag,
          opponent: e.side ? (e.side === "A" ? f.team_b : f.team_a) : "",
          match: `${f.team_a} v ${f.team_b}`,
          stage: f.stage,
        });
      }
    }
  }

  const topScorers = Object.values(scorers)
    .sort((a, b) => b.goals - a.goals || a.player.localeCompare(b.player))
    .slice(0, 20);
  const topAssists = Object.values(assists)
    .sort((a, b) => b.assists - a.assists || a.player.localeCompare(b.player))
    .slice(0, 10);
  const teamCards = Object.values(cardsByTeam)
    .sort((a, b) => b.red - a.red || b.yellow - a.yellow || a.team.localeCompare(b.team));
  const offenders = Object.values(cardsByPlayer)
    .sort((a, b) => (b.red * 10 + b.yellow) - (a.red * 10 + a.yellow) || a.player.localeCompare(b.player))
    .slice(0, 10);
  redCards.sort((a, b) => (a.minute || 0) - (b.minute || 0));

  // Own goals grouped by the team that put it in their own net.
  const ownGoalsByTeam = {};
  for (const og of ownGoals) {
    const g = (ownGoalsByTeam[og.team] ||= { team: og.team, flag: og.flag, count: 0, scorers: [] });
    g.count++;
    g.scorers.push({ player: og.player, minute: og.minute });
  }
  const ownGoalTeams = Object.values(ownGoalsByTeam)
    .map((g) => ({ ...g, scorers: g.scorers.sort((a, b) => (a.minute || 0) - (b.minute || 0)) }))
    .sort((a, b) => b.count - a.count || a.team.localeCompare(b.team));

  // ── Spot Kicks — normal-play/extra-time penalties, scored + missed ──────
  // Not to be confused with penalty_lottery below (that's the shootout
  // gamble on WHO ADVANCES; this is literally "did the kick go in").
  // Most-recent-first: latest kickoff wins, then latest minute within that
  // match. A missed penalty's minute can be genuinely unknown (the API's
  // top-level penalties[] never carries one) — treated as maximally late
  // within its own match via the same 9999 fallback used elsewhere for
  // events without a minute, same convention as _match-events.js.
  penaltyEvents.sort((x, y) => {
    if (y.kickoff_ms !== x.kickoff_ms) return y.kickoff_ms - x.kickoff_ms;
    const mx = x.minute == null ? 9999 : x.minute;
    const my = y.minute == null ? 9999 : y.minute;
    if (my !== mx) return my - mx;
    return (y.injury_time || 0) - (x.injury_time || 0);
  });
  const penTaken = penaltyEvents.length;
  const penScored = penaltyEvents.filter((p) => p.scored).length;

  // Per-player scored/missed tally — nameless entries (side/player both
  // unresolved) can't be ranked against anyone, so they're excluded here but
  // still counted in the taken/scored/missed totals above.
  const penaltyTallyByPlayer = {};
  for (const e of penaltyEvents) {
    if (!e.player) continue;
    const t = (penaltyTallyByPlayer[e.player] ||= {
      player: e.player, team: e.team, flag: e.flag, scored: 0, missed: 0,
    });
    if (!t.team && e.team) { t.team = e.team; t.flag = e.flag; }
    if (e.scored) t.scored++; else t.missed++;
  }
  const penaltyPlayers = Object.values(penaltyTallyByPlayer);
  const topPenaltyScorers = penaltyPlayers
    .filter((p) => p.scored > 0)
    .sort((a, b) => b.scored - a.scored || a.player.localeCompare(b.player))
    .slice(0, 10);
  const topPenaltyMissers = penaltyPlayers
    .filter((p) => p.missed > 0)
    .sort((a, b) => b.missed - a.missed || a.player.localeCompare(b.player))
    .slice(0, 10);

  const penalties = {
    taken: penTaken,
    scored: penScored,
    missed: penTaken - penScored,
    pct: pct(penScored, penTaken),
    recent: penaltyEvents.slice(0, 10),
    all: penaltyEvents,
    top_scorers: topPenaltyScorers,
    top_missers: topPenaltyMissers,
  };

  // Penalty Lottery net standings (knockout shootout gambles).
  const predictions = toObjects(predictionsRows || []);
  const playersList = toObjects(playersRows || []);
  const nameById = {};
  for (const p of playersList) {
    if (p.player_id) nameById[p.player_id] = p.screen_name || p.real_name || "Someone";
  }
  const penalty_lottery = buildPenaltyLottery(fixtures, predictions, nameById);

  // Tournament-wide "did we read it right" aggregates — all derived from the
  // same fixtures/predictions already fetched above, no extra Sheets reads.
  const predictability = buildPredictability(fixtures, predictions);
  const drama = buildDramaStats(fixtures);
  const snakes_ladders_alltime = buildSnakesLaddersAllTime(fixtures, predictions, playersList);

  return respond(200, {
    scorers: topScorers,
    assists: topAssists,
    cards_by_team: teamCards,
    offenders,
    red_cards: redCards,
    own_goals: ownGoalTeams,
    scotland,
    penalty_lottery,
    penalties,
    total_goals: totalGoals,
    matches_with_data: matchesWithData,
    predictability,
    comebacks: drama.comebacks,
    late_goals: drama.late_goals,
    snakes_ladders_alltime,
  }, {
    "Cache-Control": "public, max-age=60, s-maxage=60, stale-while-revalidate=600",
    "Netlify-CDN-Cache-Control": "public, s-maxage=60, stale-while-revalidate=600",
  });
};
