// Returns the Live Match page state — either an in-play match with everyone's
// predictions bucketed against the live score, a countdown to the next match,
// or a standby message when no fixtures remain.
//
// Does NOT call the Football Data API. Reads the same `live_state` Google
// Sheets cache that live-status.js does — that cache is populated by the
// scheduled sync-scores.js function, which is the only thing that talks to
// the Football Data API.
//
// The page polls this endpoint every 5 minutes (predictions don't change
// during a match, so frequent re-fetching wastes resources). Live scores
// are refreshed separately by polling /live-status every 30s — same data
// source the leaderboard already uses.
//
// "In window" rule (option C): a fixture is shown live if
//   - kicked off (now >= kickoff_utc)
//   - within 150-minute absolute cap (handles knockouts with ET + pens)
//   - AND the final score hasn't been written to the fixtures sheet yet
// sync-scores.js writes the final score when the match wraps, which is
// our reliable "match finished" signal — it flips this page to countdown.
//
// Response shape:
//   { state: "live", last_sync_at, matches: [...] }
//   { state: "countdown", next_match: {...} }
//   { state: "standby" }

const { getRange, toObjects, isTrue, respond } = require("./_sheets");
const { verifyToken } = require("./_auth");

const LIVE_WINDOW_MS = 150 * 60 * 1000;

exports.handler = async (event) => {
  if (event.httpMethod === "OPTIONS") return respond(200, {});

  // Auth: predictions reveal real names (visible to other players, never
  // public). Require a valid session token.
  const user = verifyToken(event.headers.authorization);
  if (!user) return respond(401, { error: "Not logged in" });

  try {
    const [stateRows, fixtureRows, predRows, playerRows] = await Promise.all([
      getRange("live_state!A:C").catch(() => []),
      getRange("fixtures!A:L"),
      getRange("predictions!A:G"),
      getRange("players!A:F"),
    ]);

    // Parse live_state cache (same shape live-status.js consumes)
    let last_sync_at = null;
    let liveSnapshot = [];
    if (stateRows && stateRows.length >= 2) {
      const row = stateRows[1] || [];
      last_sync_at = row[0] || null;
      try { liveSnapshot = JSON.parse(row[1] || "[]"); } catch { liveSnapshot = []; }
    }
    const liveById = {};
    for (const m of liveSnapshot) {
      if (m && m.fixture_id) liveById[m.fixture_id] = m;
    }

    const fixtures = toObjects(fixtureRows).filter(f => isTrue(f.live) && f.fixture_id);
    const predictions = toObjects(predRows);
    const players = toObjects(playerRows);
    const playersById = {};
    for (const p of players) {
      if (p.player_id) playersById[p.player_id] = p;
    }

    const now = new Date();

    const inWindow = fixtures.filter(f => {
      const kickoff = new Date(f.kickoff_utc);
      if (isNaN(kickoff)) return false;
      const sinceKickoff = now - kickoff;
      if (sinceKickoff < 0) return false;
      if (sinceKickoff >= LIVE_WINDOW_MS) return false;
      const hasFinal = f.score_a !== "" && f.score_b !== "";
      return !hasFinal;
    });

    // ── State: LIVE ───────────────────────────────────────────
    if (inWindow.length > 0) {
      const matches = inWindow.map(f => {
        const livePart = liveById[f.fixture_id] || {};
        const fixturePreds = predictions
          .filter(p => p.fixture_id === f.fixture_id)
          .map(p => {
            const player = playersById[p.player_id] || {};
            return {
              player_id: p.player_id,
              screen_name: player.screen_name || "",
              real_name: player.real_name || "",
              pred_a: parseInt(p.pred_a),
              pred_b: parseInt(p.pred_b),
            };
          })
          .filter(p => !isNaN(p.pred_a) && !isNaN(p.pred_b));

        // Score from live_state if available — gives the initial render
        // something to show before the page's first /live-status call
        // arrives with the freshest figures.
        const score_a = livePart.score_a != null ? parseInt(livePart.score_a) : 0;
        const score_b = livePart.score_b != null ? parseInt(livePart.score_b) : 0;

        return {
          fixture_id: f.fixture_id,
          team_a: f.team_a,
          team_b: f.team_b,
          flag_a: f.flag_a || "",
          flag_b: f.flag_b || "",
          stage: f.stage || "",
          kickoff_utc: f.kickoff_utc,
          score_a,
          score_b,
          minute: livePart.minute || "0",
          status: livePart.status || "",
          predictions: fixturePreds,
        };
      });

      return respond(200, {
        state: "live",
        last_sync_at,
        matches,
      }, {
        // Cached at the CDN edge for 60s. The page polls this every 5 mins
        // so most polls hit fresh, but if many players are on the page at
        // once they'll share invocations.
        "Cache-Control": "public, max-age=60, s-maxage=60",
        "Netlify-CDN-Cache-Control": "public, s-maxage=60",
      });
    }

    // ── State: COUNTDOWN ──────────────────────────────────────
    const upcoming = fixtures
      .filter(f => {
        const kickoff = new Date(f.kickoff_utc);
        return !isNaN(kickoff) && kickoff > now;
      })
      .sort((a, b) => new Date(a.kickoff_utc) - new Date(b.kickoff_utc));

    if (upcoming.length > 0) {
      const f = upcoming[0];
      return respond(200, {
        state: "countdown",
        next_match: {
          team_a: f.team_a,
          team_b: f.team_b,
          flag_a: f.flag_a || "",
          flag_b: f.flag_b || "",
          stage: f.stage || "",
          kickoff_utc: f.kickoff_utc,
        },
      }, {
        "Cache-Control": "public, max-age=60, s-maxage=120",
        "Netlify-CDN-Cache-Control": "public, s-maxage=120",
      });
    }

    // ── State: STANDBY ────────────────────────────────────────
    return respond(200, {
      state: "standby",
    }, {
      "Cache-Control": "public, max-age=300, s-maxage=600",
      "Netlify-CDN-Cache-Control": "public, s-maxage=600",
    });

  } catch (e) {
    console.error("live-match failed", e);
    return respond(500, { error: e.message });
  }
};
