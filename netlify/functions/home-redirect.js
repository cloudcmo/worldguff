/* ════════════════════════════════════════════════════════════════════
   HOME-REDIRECT — one call that tells the home page where to send a
   logged-in player, so we only do a single round-trip on landing.

   Decision (no slowdown beyond the one fetch the page already made):
     • A match is live            → /live-match.html
     • No live match, and the player has ALREADY predicted the next
       upcoming match            → /leaderboard.html   (they're checking in)
     • No live match, and they have NOT predicted it    → /predictions.html (nudge)
     • No upcoming match at all   → /leaderboard.html   (nothing to predict)

   "Next match" = the soonest fixture that is in the schedule (live=TRUE),
   has no score yet, and kicks off in the future. We treat a match that has
   already kicked off as no longer predictable, so it never blocks the
   leaderboard route.

   Auth required: the prediction check is per-player. On a bad/expired token
   we 401, and the page falls back to its old default.
   ════════════════════════════════════════════════════════════════════ */

"use strict";

const { getRanges, toObjects, isTrue, respond } = require("./_sheets");
const { verifyToken } = require("./_auth");

// Pure decision helper, exported for testing.
function decide({ hasLive, nextFixtureId, predictedNext }) {
  if (hasLive) return "/live-match.html";
  if (!nextFixtureId) return "/leaderboard.html";
  return predictedNext ? "/leaderboard.html" : "/predictions.html";
}

exports.handler = async (event) => {
  if (event && event.httpMethod === "OPTIONS") return respond(200, {});

  const user = verifyToken(event.headers && event.headers.authorization);
  if (!user) return respond(401, { error: "Not logged in" });

  try {
    // One batchGet (a single Sheets request that counts as ONE read, and carries
    // the shared 429/5xx back-off) instead of three separate reads — and only
    // the two columns of `predictions` this decision actually uses (player_id in
    // A, fixture_id in B). That range is by far the largest tab, so narrowing it
    // slashes the payload the landing round-trip has to fetch and parse on a cold
    // first-load. The decision itself is unchanged. If live_state is missing, the
    // getRanges 400-fallback yields [] for it, exactly as the old .catch did.
    const [stateRows, fixtureRows, predRows] = await getRanges([
      "live_state!A:C",
      "fixtures!A:L",
      "predictions!A:B",
    ]);

    // ── Live? (read the same cache live-status uses) ──────────────
    let hasLive = false;
    if (stateRows && stateRows.length >= 2) {
      try {
        const live = JSON.parse((stateRows[1] || [])[1] || "[]");
        hasLive = Array.isArray(live) && live.length > 0;
      } catch { hasLive = false; }
    }

    // ── Next predictable fixture ─────────────────────────────────
    const now = new Date();
    const upcoming = toObjects(fixtureRows)
      .filter((f) =>
        isTrue(f.live) &&
        f.fixture_id &&
        (f.score_a === "" || f.score_a == null) &&
        (f.score_b === "" || f.score_b == null) &&
        f.kickoff_utc &&
        new Date(f.kickoff_utc) > now
      )
      .sort((a, b) => new Date(a.kickoff_utc) - new Date(b.kickoff_utc));

    const nextFixtureId = upcoming[0] ? upcoming[0].fixture_id : null;

    // ── Has THIS player predicted it? ────────────────────────────
    let predictedNext = false;
    if (nextFixtureId) {
      predictedNext = toObjects(predRows).some(
        (p) => p.player_id === user.player_id && p.fixture_id === nextFixtureId
      );
    }

    const dest = decide({ hasLive, nextFixtureId, predictedNext });

    return respond(200, { hasLive, nextFixtureId, predictedNext, dest }, {
      // Per-player, so not shareable at the edge. A short private TTL keeps a
      // quick back-and-forth snappy without masking a fresh prediction for long.
      "Cache-Control": "private, max-age=10",
    });
  } catch (e) {
    console.error("home-redirect failed", e);
    // Don't strand the user on the home page: default to predictions, the
    // historical behaviour, and let them navigate from there.
    return respond(200, { dest: "/predictions.html", error: e.message });
  }
};

/* Exported for local testing. */
module.exports._test = { decide };
