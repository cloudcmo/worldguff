// Aggregates match events (from the events_json column the sync/backfill
// populate) across every fixture into tournament-wide tables:
//   - Golden Guff: top scorers + assist leaders
//   - Authority non-compliance: cards by team, top offenders, red-card list
//
// Public + CDN-cached: it's the same aggregate for everyone and changes only
// when a match's events are written, so caching keeps Sheets reads down.

const { getRanges, toObjects, isTrue, respond } = require("./_sheets");
const { computeScotland } = require("./_scotland");

function parseEvents(json) {
  if (!json) return null;
  try {
    const d = JSON.parse(json);
    return d && Array.isArray(d.events) ? d.events : null;
  } catch {
    return null;
  }
}

exports.handler = async (event) => {
  if (event.httpMethod === "OPTIONS") return respond(200, {});

  let fixtures, stateRows;
  try {
    // One batched read for both ranges (counts as a single read request).
    const [fixtureRows, sRows] = await getRanges(["fixtures!A:Z", "live_state!A:C"]);
    fixtures = toObjects(fixtureRows).filter((f) => isTrue(f.live) && f.fixture_id);
    stateRows = sRows;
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

    for (const e of events) {
      const team = teamFor(e.side);
      const flag = flagFor(e.side);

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

  return respond(200, {
    scorers: topScorers,
    assists: topAssists,
    cards_by_team: teamCards,
    offenders,
    red_cards: redCards,
    own_goals: ownGoalTeams,
    scotland,
    total_goals: totalGoals,
    matches_with_data: matchesWithData,
  }, {
    "Cache-Control": "public, max-age=60, s-maxage=60",
    "Netlify-CDN-Cache-Control": "public, s-maxage=60",
  });
};
