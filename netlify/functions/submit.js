const { getRange, appendRow, toObjects, respond } = require("./_sheets");
const { verifyToken } = require("./_auth");

exports.handler = async (event) => {
  if (event.httpMethod === "OPTIONS") return respond(200, {});
  if (event.httpMethod !== "POST") return respond(405, { error: "Method not allowed" });

  const user = verifyToken(event.headers.authorization);
  if (!user) return respond(401, { error: "Not logged in" });

  const { fixture_id, pred_a, pred_b } = JSON.parse(event.body || "{}");

  if (fixture_id === undefined || pred_a === undefined || pred_b === undefined) {
    return respond(400, { error: "fixture_id, pred_a and pred_b required" });
  }

  const pa = parseInt(pred_a, 10);
  const pb = parseInt(pred_b, 10);
  if (isNaN(pa) || isNaN(pb) || pa < 0 || pb < 0 || pa > 99 || pb > 99) {
    return respond(400, { error: "Scores must be non-negative integers" });
  }

  // Check fixture exists and is live
  const fixtureRows = await getRange("fixtures!A:L");
  const fixtures = toObjects(fixtureRows);
  const fixture = fixtures.find((f) => f.fixture_id === fixture_id);

  if (!fixture) return respond(404, { error: "Fixture not found" });
  if (fixture.live !== "TRUE") return respond(400, { error: "Fixture not live" });

  const kickoff = new Date(fixture.kickoff_utc);
  if (new Date() >= kickoff) return respond(400, { error: "Predictions locked — match has started" });

  // Check for duplicate
  const predRows = await getRange("predictions!A:G");
  const predictions = toObjects(predRows);
  const existing = predictions.find(
    (p) => p.player_id === user.player_id && p.fixture_id === fixture_id
  );
  if (existing) return respond(409, { error: "You've already predicted this match" });

  const submitted_at = new Date().toISOString();
  // columns: player_id | fixture_id | pred_a | pred_b | points_awarded | submitted_at | locked
  await appendRow("predictions", [
    user.player_id,
    fixture_id,
    pa,
    pb,
    "",         // points_awarded — filled by score function
    submitted_at,
    "FALSE",
  ]);

  return respond(200, { ok: true, pred_a: pa, pred_b: pb });
};
