// Returns current live-match snapshot + most recent finished match.
// Read by the leaderboard page every 30s when live games are happening.
//
// Response shape:
//   {
//     last_sync_at: "2026-06-15T13:42:00Z" | null,
//     live: [{ team_a, team_b, flag_a, flag_b, score_a, score_b, minute, status }],
//     last_finished: { team_a, team_b, flag_a, flag_b, score_a, score_b, kickoff_utc } | null,
//     next_upcoming: { team_a, team_b, flag_a, flag_b, kickoff_utc } | null
//   }

const { getRanges, toObjects, isTrue, respond } = require("./_sheets");
const { getBroadcaster } = require("./_broadcasters");

exports.handler = async (event) => {
  if (event.httpMethod === "OPTIONS") return respond(200, {});

  try {
    // One batched read for all three ranges (counts as a single read request).
    const [stateRows, fixtureRows, broadcasterRows] = await getRanges([
      "live_state!A:C",
      "fixtures!A:L",
      "broadcasters!A:B",
    ]);

    // Build broadcaster overrides from the sheet tab (knockout assignments).
    const broadcasterOverrides = toObjects(broadcasterRows)
      .filter(r => r.slug_key && r.broadcaster);

    // ── Parse live_state cache ────────────────────────────────
    let last_sync_at = null;
    let live = [];
    if (stateRows && stateRows.length >= 2) {
      const row = stateRows[1] || [];
      last_sync_at = row[0] || null;
      try {
        live = JSON.parse(row[1] || "[]");
      } catch {
        live = [];
      }
    }
    // Attach broadcaster to each live match
    live = live.map(m => ({
      ...m,
      broadcaster: getBroadcaster(m.team_a, m.team_b, broadcasterOverrides),
    }));

    // An empty fixtures read means a transient Sheets failure, not "no games".
    // Still serve the live banner from the live_state cache we already parsed
    // (that's what the leaderboard banner needs), but mark it uncacheable so a
    // blip can't get pinned at the edge, and skip the fixtures-derived extras
    // this once rather than emit wrong (e.g. null) values as if final.
    if (!fixtureRows || fixtureRows.length === 0) {
      return respond(200, {
        last_sync_at,
        live,
        last_finished: null,
        next_upcoming: null,
      }, {
        "Cache-Control": "no-store",
        "Netlify-CDN-Cache-Control": "no-store",
      });
    }

    // ── Find most recent finished + next upcoming from fixtures ──
    const fixtures = toObjects(fixtureRows).filter(
      (f) => isTrue(f.live) && f.fixture_id
    );

    const now = new Date();

    const finishedFixtures = fixtures
      .filter((f) => f.score_a !== "" && f.score_b !== "")
      .sort(
        (a, b) => new Date(b.kickoff_utc) - new Date(a.kickoff_utc)
      );
    const upcomingFixtures = fixtures
      .filter(
        (f) =>
          (f.score_a === "" || f.score_b === "") &&
          new Date(f.kickoff_utc) > now
      )
      .sort(
        (a, b) => new Date(a.kickoff_utc) - new Date(b.kickoff_utc)
      );

    const last_finished = finishedFixtures[0]
      ? {
          team_a: finishedFixtures[0].team_a,
          team_b: finishedFixtures[0].team_b,
          flag_a: finishedFixtures[0].flag_a || "",
          flag_b: finishedFixtures[0].flag_b || "",
          score_a: parseInt(finishedFixtures[0].score_a),
          score_b: parseInt(finishedFixtures[0].score_b),
          kickoff_utc: finishedFixtures[0].kickoff_utc,
        }
      : null;

    const next_upcoming = upcomingFixtures[0]
      ? {
          team_a: upcomingFixtures[0].team_a,
          team_b: upcomingFixtures[0].team_b,
          flag_a: upcomingFixtures[0].flag_a || "",
          flag_b: upcomingFixtures[0].flag_b || "",
          kickoff_utc: upcomingFixtures[0].kickoff_utc,
          broadcaster: getBroadcaster(upcomingFixtures[0].team_a, upcomingFixtures[0].team_b, broadcasterOverrides),
        }
      : null;

    return respond(200, {
      last_sync_at,
      live,
      last_finished,
      next_upcoming,
    }, {
      // Cache at the CDN edge for 60s. Function only runs ~once a minute
      // regardless of how many viewers are polling.
      "Cache-Control": "public, max-age=30, s-maxage=60",
      "Netlify-CDN-Cache-Control": "public, s-maxage=60",
    });
  } catch (e) {
    // Don't cache a failure, and don't surface an error the banner would show —
    // the client keeps its current state and the next poll recovers.
    console.error("live-status failed", e);
    return respond(503, { error: "unavailable" }, {
      "Cache-Control": "no-store",
      "Netlify-CDN-Cache-Control": "no-store",
    });
  }
};
