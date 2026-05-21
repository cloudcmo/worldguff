const { getRange, toObjects, isTrue, respond } = require("./_sheets");

exports.handler = async (event) => {
  if (event.httpMethod === "OPTIONS") return respond(200, {});

  const rows = await getRange("fixtures!A:L");
  const fixtures = toObjects(rows);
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
      };
    });

  // Group by stage
  const byStage = {};
  for (const f of live) {
    if (!byStage[f.stage]) byStage[f.stage] = [];
    byStage[f.stage].push(f);
  }

  return respond(200, { fixtures: live, by_stage: byStage });
};
