// Leaderboard endpoint.
//
// Returns the ranking plus, for each player, a `delta` field showing how
// many points they've earned in the current game day (or the most recent
// game day that had scored fixtures, if today's haven't started yet).
//
// A "game day" uses the same 07:00 UK offset as daily-guff.js, which
// correctly groups all World Cup matches (earliest ~18:00 UK, latest
// ~04:00 UK) into a single calendar day regardless of the UTC date.
//
// delta is null when no game day data exists at all (very start of
// tournament). 0 means the game day exists but the player scored nothing.
//
// `anchor` is preserved for the live match banner; it is independent of
// the delta and still reflects the currently-live (or most-recent) match.
//
// Response shape:
//   {
//     leaderboard: [{ ..., delta: number | null }],
//     total_fixtures,
//     anchor: { is_live, team_a, team_b, ... } | null,
//     game_day_label: "Today" | "Yesterday" | "Tue 17 Jun" | null,
//     game_day_is_today: bool,
//     game_day_match_count: number,
//   }

const { getRange, toObjects, isTrue, respond } = require("./_sheets");

// ── Guff-day helpers (mirrors daily-guff.js) ───────────────────────────
const GUFF_DAY_OFFSET_HOURS = 7;

function londonDateKey(utcStr) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/London",
    year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(new Date(utcStr));
  return `${parts.find(p => p.type === "year").value}-${parts.find(p => p.type === "month").value}-${parts.find(p => p.type === "day").value}`;
}

function guffDayKey(utcStr) {
  const shifted = new Date(new Date(utcStr).getTime() - GUFF_DAY_OFFSET_HOURS * 3600 * 1000);
  return londonDateKey(shifted.toISOString());
}

function currentGuffDayKey() {
  const nowShifted = new Date(Date.now() - GUFF_DAY_OFFSET_HOURS * 3600 * 1000);
  return londonDateKey(nowShifted.toISOString());
}

function dayBefore(k) {
  const d = new Date(`${k}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return londonDateKey(d.toISOString());
}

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

  // ── Game-day selection ───────────────────────────────────────────────
  // Find which game day to show delta for. Prefer the current guff day
  // if it has any scored/live fixtures; otherwise fall back to the most
  // recent past guff day that does.
  const todayGuffKey = currentGuffDayKey();

  const fixByGuffDay = {};
  for (const f of liveFixturesAll) {
    if (!f.kickoff_utc) continue;
    const k = guffDayKey(f.kickoff_utc);
    if (!fixByGuffDay[k]) fixByGuffDay[k] = [];
    fixByGuffDay[k].push(f);
  }

  // Days with at least one scored or live fixture
  const activeDays = Object.keys(fixByGuffDay)
    .filter(k => fixByGuffDay[k].some(f =>
      liveFixtureIds.has(f.fixture_id) ||
      (f.score_a !== "" && f.score_b !== "")
    ))
    .sort();

  let gameDayKey = null;
  let gameDayIsToday = false;

  if (activeDays.includes(todayGuffKey)) {
    gameDayKey = todayGuffKey;
    gameDayIsToday = true;
  } else if (activeDays.length > 0) {
    gameDayKey = activeDays[activeDays.length - 1];
    gameDayIsToday = false;
  }

  const gameDayFixtures = gameDayKey ? (fixByGuffDay[gameDayKey] || []) : [];

  // Human-readable label for the delta column header
  let gameDayLabel = null;
  if (gameDayKey) {
    if (gameDayIsToday) {
      gameDayLabel = "Today";
    } else if (gameDayKey === dayBefore(todayGuffKey)) {
      gameDayLabel = "Yesterday";
    } else {
      gameDayLabel = new Date(`${gameDayKey}T12:00:00Z`).toLocaleDateString("en-GB", {
        timeZone: "Europe/London", weekday: "short", day: "numeric", month: "short",
      });
    }
  }

  // Count fixtures in the game day that have a score (or are live)
  const gameDayMatchCount = gameDayFixtures.filter(f =>
    liveFixtureIds.has(f.fixture_id) || (f.score_a !== "" && f.score_b !== "")
  ).length;

  // ── Delta calculator (per player) ───────────────────────────────────
  // Sums points across all scored/live fixtures in the active game day.
  // Uses on-the-fly scoring (same formula as sync-scores) so it works for
  // live matches before points_awarded has been written to the sheet.
  function computeDelta(playerPreds) {
    if (!gameDayFixtures.length) return null;

    let total = 0;
    for (const f of gameDayFixtures) {
      const isLiveNow = liveFixtureIds.has(f.fixture_id);
      const hasScore = f.score_a !== "" && f.score_b !== "";
      if (!isLiveNow && !hasScore) continue; // not scored yet today

      const pred = playerPreds.find(p => p.fixture_id === f.fixture_id);
      if (!pred || pred.pred_a === "" || pred.pred_b === "") continue;

      const predA = parseInt(pred.pred_a);
      const predB = parseInt(pred.pred_b);
      if (isNaN(predA) || isNaN(predB)) continue;

      let scoreA, scoreB;
      if (isLiveNow) {
        const live = liveById[f.fixture_id] || {};
        scoreA = live.score_a != null ? parseInt(live.score_a) : 0;
        scoreB = live.score_b != null ? parseInt(live.score_b) : 0;
      } else {
        scoreA = parseInt(f.score_a);
        scoreB = parseInt(f.score_b);
      }
      if (isNaN(scoreA) || isNaN(scoreB)) continue;

      const pointsResult = parseInt(f.points_result || "2");
      const pointsExact  = parseInt(f.points_exact  || "5");

      if (predA === scoreA && predB === scoreB) total += pointsExact;
      else if (Math.sign(predA - predB) === Math.sign(scoreA - scoreB)) total += pointsResult;
    }
    return total;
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

      // ── Form: last 5 scored fixtures, oldest→newest ────────────────
      // "E" = exact score, "R" = right result, "W" = wrong, null = no pred
      const scoredFixtures = liveFixturesAll
        .filter(f => f.score_a !== "" && f.score_b !== "" && f.kickoff_utc)
        .sort((a, b) => new Date(b.kickoff_utc) - new Date(a.kickoff_utc))
        .slice(0, 5)
        .reverse();
      const form = scoredFixtures.map(f => {
        const pred = myPreds.find(pr => pr.fixture_id === f.fixture_id);
        if (!pred || pred.pred_a === "" || pred.pred_b === "") return null;
        const predA = parseInt(pred.pred_a), predB = parseInt(pred.pred_b);
        const scoreA = parseInt(f.score_a), scoreB = parseInt(f.score_b);
        if (predA === scoreA && predB === scoreB) return "E";
        if (Math.sign(predA - predB) === Math.sign(scoreA - scoreB)) return "R";
        return "W";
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
        delta: computeDelta(myPreds),
        form,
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
  let lastRank = 0;
  board.forEach((p, i) => {
    if (p.points === lastPts) {
      p.rank = lastRank;
    } else {
      p.rank = i + 1;
      lastRank = p.rank;
      lastPts = p.points;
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
    {
      leaderboard: board,
      total_fixtures,
      anchor: anchorInfo,
      game_day_label: gameDayLabel,
      game_day_is_today: gameDayIsToday,
      game_day_match_count: gameDayMatchCount,
    },
    {
      "Cache-Control": "public, max-age=30, s-maxage=60",
      "Netlify-CDN-Cache-Control": "public, s-maxage=60",
    }
  );
};
