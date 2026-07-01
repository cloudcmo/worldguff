// Read-only admin diagnostic: confirms the upgraded football-data.org plan is
// returning deep-match data (goals / bookings / substitutions / statistics).
//
// It uses the same endpoints and the same normalisers as sync-scores, so a
// green result here means the live timeline will work. No sheet writes.
//
// Usage: GET /api-check (admin only)

const { respond } = require("./_sheets");
const { verifyToken } = require("./_auth");
const { normaliseEvents, normaliseStats } = require("./_match-events");

function goalsFromScore(m) {
  const ft = (m && m.score && m.score.fullTime) || {};
  return (ft.home || 0) + (ft.away || 0);
}

exports.handler = async (event) => {
  if (event.httpMethod === "OPTIONS") return respond(200, {});

  const user = verifyToken(event.headers.authorization);
  if (!user) return respond(401, { error: "Not logged in" });
  if (!user.is_admin) return respond(403, { error: "Admin only" });

  const apiKey = process.env.FOOTBALL_DATA_API_KEY;
  if (!apiKey) return respond(500, { error: "FOOTBALL_DATA_API_KEY not set" });
  const competition = process.env.SYNC_COMPETITION_CODE || "WC";
  const headers = { "X-Auth-Token": apiKey, "X-Api-Version": "v4.1" };

  // ── 1. List call (also reveals the rate-limit tier) ──────────
  let listRes;
  try {
    listRes = await fetch(
      `https://api.football-data.org/v4/competitions/${competition}/matches`,
      { headers, signal: AbortSignal.timeout(12000) }
    );
  } catch (e) {
    return respond(200, { ok: false, stage: "list", error: e.message });
  }
  const rate = {
    available_minute: listRes.headers.get("X-Requests-Available-Minute"),
    reset_seconds: listRes.headers.get("X-RequestCounter-Reset"),
  };
  if (!listRes.ok) {
    const body = await listRes.text().catch(() => "");
    return respond(200, { ok: false, stage: "list", status: listRes.status, body: body.slice(0, 300), rate });
  }
  const data = await listRes.json();
  const matches = Array.isArray(data.matches) ? data.matches : [];
  const by_status = {};
  for (const m of matches) by_status[m.status] = (by_status[m.status] || 0) + 1;

  // ── 1b. Targeted probe: /api-check?home=France&away=Iraq ──────
  // Answers "does football-data actually hold the scorers for THIS match?".
  // Reports the API's own team names, status, the score, expected vs actual
  // goal count, and every scorer — so a match whose goals never reach the sheet
  // (e.g. France 3–0 Iraq) can be diagnosed as "API has no goal detail" vs a
  // matching/fetch problem on our side.
  const qs = event.queryStringParameters || {};
  const wantHome = (qs.home || "").trim().toLowerCase();
  const wantAway = (qs.away || "").trim().toLowerCase();
  if (wantHome || wantAway) {
    const norm = (s) => String(s || "").trim().toLowerCase();
    const hit = (t, want) => !want || norm(t).includes(want);
    const found = matches.filter(
      (m) => hit(m.homeTeam && m.homeTeam.name, wantHome) &&
             hit(m.awayTeam && m.awayTeam.name, wantAway)
    );
    if (!found.length) {
      return respond(200, {
        ok: true, targeted: true, rate,
        query: { home: qs.home, away: qs.away },
        found_in_list: 0,
        note: "No match in the competition list matches those team names (check spelling / how football-data names them).",
      });
    }
    const results = [];
    for (const m of found) {
      let dr, detail = null, err = null;
      try {
        dr = await fetch(`https://api.football-data.org/v4/matches/${m.id}`, { headers, signal: AbortSignal.timeout(12000) });
        if (dr.ok) detail = await dr.json();
        else err = `detail HTTP ${dr.status}`;
      } catch (e) { err = e.message; }
      const ft = (m.score && m.score.fullTime) || {};
      const goals = detail && Array.isArray(detail.goals) ? detail.goals : [];
      results.push({
        api_match_id: m.id,
        match: `${m.homeTeam && m.homeTeam.name} v ${m.awayTeam && m.awayTeam.name}`,
        status: m.status,
        score: `${ft.home != null ? ft.home : "?"}–${ft.away != null ? ft.away : "?"}`,
        expected_goals_from_score: (ft.home || 0) + (ft.away || 0),
        goals_in_feed: goals.length,
        scorers: goals.map((g) => `${(g.scorer && g.scorer.name) || "?"}${g.type && g.type !== "REGULAR" ? " (" + g.type + ")" : ""} ${g.minute != null ? g.minute + "'" : ""}`.trim()),
        detail_error: err,
      });
    }
    return respond(200, { ok: true, targeted: true, rate, query: { home: qs.home, away: qs.away }, found_in_list: found.length, results });
  }

  // ── 2. Pick the best match to probe ──────────────────────────
  // Prefer a finished match that actually had goals (so an empty goals[] is a
  // genuine "deep data missing" signal, not just a 0-0). Fall back sensibly.
  const finished = matches.filter((m) => m.status === "FINISHED");
  const probe =
    finished.filter((m) => goalsFromScore(m) > 0)
            .sort((a, b) => new Date(b.utcDate) - new Date(a.utcDate))[0] ||
    finished.sort((a, b) => new Date(b.utcDate) - new Date(a.utcDate))[0] ||
    matches.find((m) => m.status === "IN_PLAY" || m.status === "PAUSED") ||
    matches[0];

  if (!probe) {
    return respond(200, { ok: true, deep_data_available: null, matches: matches.length, by_status, rate, note: "No match available to probe yet." });
  }

  // ── 3. Detail call (the deep data) ───────────────────────────
  let detRes;
  try {
    detRes = await fetch(`https://api.football-data.org/v4/matches/${probe.id}`, { headers, signal: AbortSignal.timeout(12000) });
  } catch (e) {
    return respond(200, { ok: false, stage: "detail", error: e.message, rate });
  }
  if (!detRes.ok) {
    const body = await detRes.text().catch(() => "");
    return respond(200, { ok: false, stage: "detail", status: detRes.status, body: body.slice(0, 300), rate });
  }
  const detail = await detRes.json();

  const events = normaliseEvents(detail);
  const stats = normaliseStats(detail);
  const goals = (detail.goals || []).length;
  const bookings = (detail.bookings || []).length;
  const subs = (detail.substitutions || []).length;

  const deep_data_available = goals > 0 || bookings > 0 || subs > 0 || !!stats;

  const ft = (detail.score && detail.score.fullTime) || {};

  return respond(200, {
    ok: true,
    deep_data_available,
    rate,
    matches: matches.length,
    by_status,
    probe: {
      match: `${detail.homeTeam && detail.homeTeam.name} v ${detail.awayTeam && detail.awayTeam.name}`,
      status: detail.status,
      score: `${ft.home != null ? ft.home : "?"}–${ft.away != null ? ft.away : "?"}`,
      expected_goals_from_score: goalsFromScore(probe),
      goals_in_feed: goals,
      bookings_in_feed: bookings,
      substitutions_in_feed: subs,
      has_statistics: !!stats,
      normalised_events: events.length,
    },
  });
};
