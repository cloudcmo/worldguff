const { getRange, appendRow, toObjects, isTrue, batchUpdate, respond } = require("./_sheets");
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

  // Check fixture exists, is live, and hasn't kicked off
  const fixtureRows = await getRange("fixtures!A:L");
  const fixtures = toObjects(fixtureRows);
  const fixture = fixtures.find((f) => f.fixture_id === fixture_id);

  if (!fixture) return respond(404, { error: "Fixture not found" });
  if (!isTrue(fixture.live)) return respond(400, { error: "Fixture not live" });

  const kickoff = new Date(fixture.kickoff_utc);
  if (new Date() >= kickoff) return respond(400, { error: "Predictions locked — match has started" });

  // Check for existing prediction
  const predRows = await getRange("predictions!A:G");
  const predictions = toObjects(predRows);
  const existingIndex = predictions.findIndex(
    (p) => p.player_id === user.player_id && p.fixture_id === fixture_id
  );

  const submitted_at = new Date().toISOString();

  if (existingIndex === -1) {
    // New prediction — append
    // columns: player_id | fixture_id | pred_a | pred_b | points_awarded | submitted_at | locked
    await appendRow("predictions", [
      user.player_id,
      fixture_id,
      pa,
      pb,
      "",
      submitted_at,
      "FALSE",
    ]);
    return respond(200, { ok: true, pred_a: pa, pred_b: pb, amended: false });
  } else {
    // Amend existing — update in place (row index + 2 for header offset)
    const sheetRow = existingIndex + 2;
    await batchUpdate(`predictions!C${sheetRow}:F${sheetRow}`, [[pa, pb, "", submitted_at]]);
    return respond(200, { ok: true, pred_a: pa, pred_b: pb, amended: true });
  }
};
