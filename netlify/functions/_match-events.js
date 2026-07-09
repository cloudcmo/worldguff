// Shared helpers for turning a football-data.org v4 match object into the
// normalised "events" + "statistics" shapes the front-end timeline consumes.
//
// These are pure functions (no I/O) so they're unit-testable without the API.
//
// Side convention: "A" = home team, "B" = away team. This matches sync-scores,
// where the sheet's team_a is mapped to the API homeTeam and team_b to awayTeam.

// football-data reports an in-play match as IN_PLAY or PAUSED, but the
// livescores feed can also surface the pseudo-status "LIVE" — and the score
// sync in sync-scores already treats "LIVE" as in-play, so the detail/window
// helpers must too, or we'd update scores without ever fetching events/stats.
const LIVE_STATUSES = new Set(["IN_PLAY", "PAUSED", "LIVE"]);

// Which side (A/B) a given API team id belongs to in this match.
function sideFor(apiMatch, teamId) {
  const homeId = apiMatch && apiMatch.homeTeam && apiMatch.homeTeam.id;
  return teamId === homeId ? "A" : "B";
}

// Last-resort side lookup for the top-level `penalties` array, whose `team`
// node football-data frequently leaves null (see normalisePenalties below).
// Checks each side's named lineup + bench for a matching player id.
function findSideByPlayerId(apiMatch, playerId) {
  if (playerId == null) return null;
  const inSquad = (team) => {
    const all = [...((team && team.lineup) || []), ...((team && team.bench) || [])];
    return all.some((p) => p && p.id === playerId);
  };
  if (inSquad(apiMatch && apiMatch.homeTeam)) return "A";
  if (inSquad(apiMatch && apiMatch.awayTeam)) return "B";
  return null;
}

// Normal-play (incl. extra time) penalty KICKS — scored or missed — from the
// API's top-level `penalties` array. This is distinct from the `goals` array
// (which only ever lists successful goals, so a scored penalty appears in
// both) and from `score.penalties` (the shootout score, which this
// deliberately ignores — a shootout kick is not "normal play").
//
// The API's `penalties` entries are unreliable on two fronts: `team` is
// frequently null, and there's no `minute` at all. So for a SCORED penalty we
// cross-reference the `goals` array (type PENALTY, same scorer) to recover
// both the side and the minute; for a MISSED one (no goal event exists) we
// fall back to searching both squads' lineup/bench for the player id. If
// every avenue fails, side stays null — still counted in the tournament
// total, just not attributable to a team in the recent-penalties list.
function normalisePenalties(apiMatch) {
  if (!apiMatch) return [];
  const goals = apiMatch.goals || [];

  return (apiMatch.penalties || []).map((p) => {
    const playerId = p.player && p.player.id;
    const playerName = (p.player && p.player.name) || "";
    const scored = !!p.scored;

    let side = p.team && p.team.id != null ? sideFor(apiMatch, p.team.id) : null;
    let minute = null;
    let injuryTime = null;

    if (scored) {
      const matchingGoal = goals.find(
        (g) =>
          g.type === "PENALTY" &&
          g.scorer &&
          (playerId != null ? g.scorer.id === playerId : g.scorer.name === playerName)
      );
      if (matchingGoal) {
        if (side == null) side = sideFor(apiMatch, matchingGoal.team && matchingGoal.team.id);
        minute = matchingGoal.minute != null ? matchingGoal.minute : null;
        injuryTime = matchingGoal.injuryTime != null ? matchingGoal.injuryTime : null;
      }
    }

    if (side == null) side = findSideByPlayerId(apiMatch, playerId);

    return {
      kind: "penalty",
      minute,
      injuryTime,
      side, // "A" | "B" | null — unresolved but still counted
      player: playerName,
      scored,
    };
  });
}

// Flatten goals + bookings + substitutions + penalty kicks into one
// minute-sorted array. Each event: { kind, minute, injuryTime, side,
// ...kind-specific fields }.
//   goal: player, assist|null, goalType (REGULAR|PENALTY|OWN), score|null
//   card: player, card (YELLOW|RED|YELLOW_RED)
//   sub:  playerIn, playerOut
//   penalty: player, scored (bool) — normal-play/extra-time spot kicks only,
//            shootout kicks are never included (see normalisePenalties)
function normaliseEvents(apiMatch) {
  if (!apiMatch) return [];
  const events = [];

  for (const g of apiMatch.goals || []) {
    events.push({
      kind: "goal",
      minute: g.minute != null ? g.minute : null,
      injuryTime: g.injuryTime != null ? g.injuryTime : null,
      side: sideFor(apiMatch, g.team && g.team.id),
      player: (g.scorer && g.scorer.name) || "",
      assist: (g.assist && g.assist.name) || null,
      goalType: g.type || "REGULAR",
      score: g.score || null,
    });
  }

  for (const b of apiMatch.bookings || []) {
    events.push({
      kind: "card",
      minute: b.minute != null ? b.minute : null,
      injuryTime: null,
      side: sideFor(apiMatch, b.team && b.team.id),
      player: (b.player && b.player.name) || "",
      card: b.card || "YELLOW",
    });
  }

  for (const s of apiMatch.substitutions || []) {
    events.push({
      kind: "sub",
      minute: s.minute != null ? s.minute : null,
      injuryTime: null,
      side: sideFor(apiMatch, s.team && s.team.id),
      playerIn: (s.playerIn && s.playerIn.name) || "",
      playerOut: (s.playerOut && s.playerOut.name) || "",
    });
  }

  events.push(...normalisePenalties(apiMatch));

  events.sort((x, y) => {
    const mx = x.minute == null ? 9999 : x.minute;
    const my = y.minute == null ? 9999 : y.minute;
    if (mx !== my) return mx - my;
    return (x.injuryTime || 0) - (y.injuryTime || 0);
  });

  return events;
}

// Per-team match statistics (possession, shots, etc.). Returns null if neither
// side has a statistics block (e.g. the stats add-on isn't active, or it's not
// populated yet early in a match).
function normaliseStats(apiMatch) {
  const h = (apiMatch && apiMatch.homeTeam && apiMatch.homeTeam.statistics) || null;
  const a = (apiMatch && apiMatch.awayTeam && apiMatch.awayTeam.statistics) || null;
  if (!h && !a) return null;
  const pick = (s, k) => (s && s[k] != null ? s[k] : null);
  return {
    possession:  { a: pick(h, "ball_possession"), b: pick(a, "ball_possession") },
    shots:       { a: pick(h, "shots"),           b: pick(a, "shots") },
    shotsOnGoal: { a: pick(h, "shots_on_goal"),   b: pick(a, "shots_on_goal") },
    corners:     { a: pick(h, "corner_kicks"),    b: pick(a, "corner_kicks") },
    fouls:       { a: pick(h, "fouls"),           b: pick(a, "fouls") },
  };
}

// Is there any match worth doing a full live-sync for right now? True when a
// match is in play/paused, or sits in the kickoff→+150min window (so we keep
// syncing through the just-kicked-off gap and the final-whistle transition).
// Used to decide whether to spend per-match detail API calls this run.
function detectLiveWindow(apiMatches, now = new Date()) {
  const nowMs = now.getTime();
  const PRE_MS = 2 * 60 * 1000;     // start syncing 2 min before kickoff
  const POST_MS = 150 * 60 * 1000;  // keep going up to 150 min after kickoff
  for (const m of apiMatches || []) {
    if (LIVE_STATUSES.has(m.status)) return true;
    const ko = new Date(m.utcDate).getTime();
    if (isNaN(ko)) continue;
    const since = nowMs - ko;
    if (since >= -PRE_MS && since <= POST_MS) return true;
  }
  return false;
}

// The subset of API matches we should fetch per-match detail for: those that
// are live, or finished within the last 150 min (to capture the final event
// set once). Returns the raw API match objects.
function matchesNeedingDetail(apiMatches, now = new Date()) {
  const nowMs = now.getTime();
  const POST_MS = 150 * 60 * 1000;
  return (apiMatches || []).filter((m) => {
    if (LIVE_STATUSES.has(m.status)) return true;
    if (m.status === "FINISHED") {
      const ko = new Date(m.utcDate).getTime();
      if (!isNaN(ko) && nowMs - ko <= POST_MS) return true;
    }
    return false;
  });
}

module.exports = {
  LIVE_STATUSES,
  sideFor,
  findSideByPlayerId,
  normalisePenalties,
  normaliseEvents,
  normaliseStats,
  detectLiveWindow,
  matchesNeedingDetail,
};
