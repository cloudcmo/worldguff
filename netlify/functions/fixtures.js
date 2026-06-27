const { getRange, toObjects, isTrue, respond } = require("./_sheets");
const { getBroadcaster } = require("./_broadcasters");

exports.handler = async (event) => {
  if (event.httpMethod === "OPTIONS") return respond(200, {});

  const [fixtureRows, broadcasterRows] = await Promise.all([
    getRange("fixtures!A:L"),
    getRange("broadcasters!A:B").catch(() => []),
  ]);
  const fixtures = toObjects(fixtureRows);
  const broadcasterOverrides = toObjects(broadcasterRows).filter(r => r.slug_key && r.broadcaster);
  const now = new Date();

  const live = fixtures
    .filter((f) => isTrue(f.live))
    .map((f) => {
      // kickoff_utc stored as ISO string e.g. "2026-06-11T19:00:00Z"
      const kickoff = new Date(f.kickoff_utc);
      const locked = now >= kickoff;
      const hasResult = f.score_a !== "" && f.score_b !== "";

      return {
        fixture_id: f.fixture_id,
        team_a: f.team_a,
        team_b: f.team_b,
        stage: f.stage,
        kickoff_utc: f.kickoff_utc,
        locked,
        has_result: hasResult,
        score_a: hasResult ? f.score_a : null,
        score_b: hasResult ? f.score_b : null,
        points_result: f.points_result || "2",
        points_exact: f.points_exact || "5",
        flag_a: f.flag_a || "",
        flag_b: f.flag_b || "",
        broadcaster: getBroadcaster(f.team_a, f.team_b, broadcasterOverrides),
      };
    });

  // Group by stage
  const byStage = {};
  for (const f of live) {
    if (!byStage[f.stage]) byStage[f.stage] = [];
    byStage[f.stage].push(f);
  }

  // ── Adaptive caching ────────────────────────────────────────────────
  // Fixture data only changes while a match is in play (scores) or when the
  // schedule shifts. So cache long when nothing's on, short during/near a
  // match, and always serve the edge copy instantly via stale-while-
  // revalidate (the user never waits on a cold Google Sheets read).
  const nowMs = now.getTime();
  const liveOrSoon = fixtures.some((f) => {
    const ko = Date.parse(f.kickoff_utc);
    if (isNaN(ko)) return false;
    const hasFinal = f.score_a !== "" && f.score_b !== "";
    return (!hasFinal && ko <= nowMs && ko > nowMs - 9000000) // in play (≤2.5h since KO)
        || (ko > nowMs && ko < nowMs + 5400000);              // kicks off within 90 min
  });
  const ttl = liveOrSoon ? 30 : 600;
  return respond(200, { fixtures: live, by_stage: byStage }, {
    "Cache-Control": `public, max-age=${liveOrSoon ? 15 : 120}, s-maxage=${ttl}, stale-while-revalidate=600`,
    "Netlify-CDN-Cache-Control": `public, s-maxage=${ttl}, stale-while-revalidate=600`,
  });
};
