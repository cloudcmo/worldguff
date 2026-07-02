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
// are refreshed separately by polling /live-status every 30s.
//
// "In window" rule: a fixture is shown live if EITHER
//   - its fixture_id appears in the live_state.live array (the cache that
//     sync-scores keeps populated for genuinely in-play matches), OR
//   - it kicked off in the last 5 minutes (grace window for the brief gap
//     between kickoff and the first sync-scores run after kickoff).
//
// We DON'T use "score_a/score_b populated in the fixtures sheet" as the
// finished signal — sync-scores writes the running score to that sheet
// throughout the match, not just at the end, so a populated score there
// does NOT mean the match has ended. The cache is the only reliable
// "is this match in play right now" indicator.
//
// A generous absolute cap (3.5h from kickoff) is kept purely as a safety net
// in case the sync-scores cache stalls and never removes a finished match. It
// is applied ONLY to cache-listed matches and is set well beyond the longest
// possible knockout (regular time + stoppage + extra time + penalties), so it
// can NEVER drop a match that is genuinely still in play. An earlier 150-min
// cap was applied before the cache check and did exactly that during Belgium
// v Senegal's extra time (~2h50m run time), bouncing the page to the countdown.
//
// Response shape:
//   { state: "live", last_sync_at, matches: [...] }
//   { state: "countdown", next_match: {...}, next_matches: [{...}] }
//   { state: "standby" }
//
// next_matches holds every fixture kicking off in the next 24 hours (or
// just the next fixture if none are within 24h). next_match is the first
// of these, kept for backwards compatibility.

const { getRanges, toObjects, isTrue, respond } = require("./_sheets");
const { verifyToken } = require("./_auth");
const { getBroadcaster } = require("./_broadcasters");

// Backstop only — see the in-window check below. The live_state cache is the
// real "in play right now" signal (sync-scores clears a match from it within
// ~1 min of full time). This cap exists solely to stop a STALLED cache
// (sync-scores dead mid-match) pinning a match "live" indefinitely. It must
// sit well past the longest possible knockout — regular time + stoppage +
// extra time + a penalty shootout ≈ 3h — so it never cuts off a genuinely
// in-play match. 3.5h gives comfortable headroom.
const STALE_CACHE_CAP_MS = 210 * 60 * 1000;
const JUST_KICKED_OFF_MS = 5 * 60 * 1000;

exports.handler = async (event) => {
  if (event.httpMethod === "OPTIONS") return respond(200, {});

  const user = verifyToken(event.headers.authorization);
  if (!user) return respond(401, { error: "Not logged in" });

  try {
    // One batched read for all five ranges (counts as a single read request).
    const [stateRows, fixtureRows, predRows, playerRows, broadcasterRows, reactionRows] = await getRanges([
      "live_state!A:C",
      "fixtures!A:L",
      "predictions!A:I",
      "players!A:F",
      "broadcasters!A:B",
      // Emoji reactions on predictions. Still ONE batched read (counts as a
      // single request). Absent tab degrades to [] via getRanges' 400 fallback,
      // so the feature is simply off until the tab exists — no error, no extra
      // quota. Only parsed inside the LIVE branch below.
      "reactions!A:E",
    ]);

    // The fixtures tab is never legitimately empty during the tournament, so an
    // empty read means a transient Sheets failure (e.g. a read-quota spike that
    // survived the retries in getRanges) — NOT "no games on". Don't answer with
    // a confident standby that the CDN would then cache: return an uncacheable
    // "unavailable" the client quietly ignores (it keeps showing whatever it has
    // and retries). This is what stops a brief blip becoming a 10-minute outage.
    if (!fixtureRows || fixtureRows.length === 0) {
      return respond(200, { state: "unavailable" }, {
        "Cache-Control": "no-store",
        "Netlify-CDN-Cache-Control": "no-store",
      });
    }

    const broadcasterOverrides = toObjects(broadcasterRows).filter(r => r.slug_key && r.broadcaster);

    // Parse live_state cache (same shape live-status.js consumes)
    let last_sync_at = null;
    let liveSnapshot = [];
    if (stateRows && stateRows.length >= 2) {
      const row = stateRows[1] || [];
      last_sync_at = row[0] || null;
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

    const fixtures = toObjects(fixtureRows).filter(f => isTrue(f.live) && f.fixture_id);

    const now = new Date();

    // ── In-window check ───────────────────────────────────────
    // Source of truth: the live_state.live cache. A fixture is shown live if
    // sync-scores currently has it in the live array — and we TRUST that all
    // the way through extra time and penalties, because that cache is exactly
    // what tracks in-play status and it clears within ~1 min of full time.
    // The only guard on a cache-listed match is the stale-cache backstop, so a
    // dead sync can't leave a phantom live match up forever. A 5-min grace
    // window covers the gap before the first post-kickoff sync runs.
    //
    // Do NOT reinstate a blanket "sinceKickoff >= cap → drop" ahead of the
    // cache check: that dropped Belgium v Senegal mid-extra-time (past 150 min
    // from kickoff but very much still live) and bounced the page to the
    // countdown for the next game.
    const inWindow = fixtures.filter(f => {
      const kickoff = new Date(f.kickoff_utc);
      if (isNaN(kickoff)) return false;
      const sinceKickoff = now - kickoff;
      if (sinceKickoff < 0) return false;

      // Definitively live according to sync-scores — trust it through ET/pens,
      // bounded only by the stale-cache backstop.
      if (liveFixtureIds.has(f.fixture_id)) {
        return sinceKickoff < STALE_CACHE_CAP_MS;
      }

      // Grace window: just kicked off, sync hasn't run yet.
      if (sinceKickoff < JUST_KICKED_OFF_MS) return true;

      return false;
    });

    // ── Reactions (shared by LIVE predictions and COUNTDOWN anticipation) ──
    // Aggregate the flat reactions tab into, per (fixture, target), a list of
    // { emoji, count, reactors:[{player_id,name}] }. Two kinds of target:
    //   - a player_id     → a reaction on that player's prediction (live view)
    //   - ANTICIPATION_TARGET → an "anticipation" reaction on the match itself
    //     (countdown view). Same tab, same endpoint, distinguished by target.
    // The response is shared/CDN-cached so it can't mark "mine" server-side —
    // we ship each reaction's reactor_player_ids and the client highlights the
    // ones the logged-in user is in. Display name prefers screen_name.
    const ANTICIPATION_TARGET = "__match__";
    const playersById = {};
    for (const p of toObjects(playerRows)) {
      if (p.player_id) playersById[p.player_id] = p;
    }
    const reactionDisplayName = (pid) => {
      const pl = playersById[pid] || {};
      return pl.screen_name || pl.real_name || "Someone";
    };
    const reactionsByTarget = {}; // key: `${fixture_id}|${target_player_id}`
    for (const r of toObjects(reactionRows)) {
      if (!r.fixture_id || !r.target_player_id || !r.emoji) continue;
      const key = `${r.fixture_id}|${r.target_player_id}`;
      const bucket = (reactionsByTarget[key] = reactionsByTarget[key] || {});
      const entry = (bucket[r.emoji] = bucket[r.emoji] || { emoji: r.emoji, reactors: [] });
      if (!entry.reactors.some((x) => x.player_id === r.reactor_player_id)) {
        entry.reactors.push({
          player_id: r.reactor_player_id,
          name: reactionDisplayName(r.reactor_player_id),
        });
      }
    }
    const reactionsFor = (fixtureId, targetId) => {
      const bucket = reactionsByTarget[`${fixtureId}|${targetId}`];
      if (!bucket) return [];
      return Object.values(bucket).map((e) => ({
        emoji: e.emoji,
        count: e.reactors.length,
        reactors: e.reactors,
      }));
    };

    // ── State: LIVE ───────────────────────────────────────────
    if (inWindow.length > 0) {
      // Predictions are locked at kickoff, so they're only needed to build the
      // buckets for an actually-live match. Parsed here (not up front) so
      // countdown/standby responses skip the work — same single batched read.
      const predictions = toObjects(predRows);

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
              // Penalty Lottery pick (knockout draw predictions only): "A"/"B"
              // = team backed to go through on pens, "" = sat the gamble out.
              // Lives in predictions column I, hence the A:I read above.
              pred_advance: (p.pred_advance || "").trim().toUpperCase(),
              reactions: reactionsFor(f.fixture_id, p.player_id),
            };
          })
          .filter(p => !isNaN(p.pred_a) && !isNaN(p.pred_b));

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
          broadcaster: getBroadcaster(f.team_a, f.team_b, broadcasterOverrides),
          predictions: fixturePreds,
          events: Array.isArray(livePart.events) ? livePart.events : [],
          statistics: livePart.statistics || null,
        };
      });

      return respond(200, {
        state: "live",
        last_sync_at,
        matches,
      }, {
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
      // Show a countdown block for every fixture kicking off in the next
      // 24 hours. If nothing is that close, fall back to just the very
      // next fixture so the page always shows at least one countdown.
      const DAY_MS = 24 * 60 * 60 * 1000;
      const within24h = upcoming.filter(
        (f) => new Date(f.kickoff_utc) - now <= DAY_MS
      );
      const chosen = within24h.length ? within24h : [upcoming[0]];

      const mapMatch = (f) => ({
        fixture_id: f.fixture_id, // public id, lets the client overlay the user's own pick
        team_a: f.team_a,
        team_b: f.team_b,
        flag_a: f.flag_a || "",
        flag_b: f.flag_b || "",
        stage: f.stage || "",
        kickoff_utc: f.kickoff_utc,
        broadcaster: getBroadcaster(f.team_a, f.team_b, broadcasterOverrides),
        // Anticipation reactions on the match itself (target = sentinel).
        reactions: reactionsFor(f.fixture_id, ANTICIPATION_TARGET),
      });

      const next_matches = chosen.map(mapMatch);

      return respond(200, {
        state: "countdown",
        next_match: next_matches[0], // back-compat (older clients)
        next_matches,
      }, {
        "Cache-Control": "public, max-age=60, s-maxage=120",
        "Netlify-CDN-Cache-Control": "public, s-maxage=120",
      });
    }

    // ── State: STANDBY ────────────────────────────────────────
    return respond(200, {
      state: "standby",
    }, {
      // Short cache only. Standby is genuinely rare during a tournament, and a
      // long edge cache here is exactly what let a transient blip pin "Stand
      // down" for everyone. Keep it brief so a real state change shows promptly.
      "Cache-Control": "public, max-age=30, s-maxage=30",
      "Netlify-CDN-Cache-Control": "public, s-maxage=30",
    });

  } catch (e) {
    // A read that failed even after retries lands here. Never let this be
    // cached as a wrong answer, and the client treats a failure as "keep the
    // current view and retry" — so the viewer sees no error.
    console.error("live-match failed", e);
    return respond(503, { state: "unavailable" }, {
      "Cache-Control": "no-store",
      "Netlify-CDN-Cache-Control": "no-store",
    });
  }
};
