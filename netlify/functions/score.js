const { getRange, toObjects, batchUpdate, respond, SHEET_ID } = require("./_sheets");
const { verifyToken } = require("./_auth");
const { google } = require("googleapis");

function getResult(a, b) {
  if (a > b) return "H";
  if (b > a) return "A";
  return "D";
}

exports.handler = async (event) => {
  if (event.httpMethod === "OPTIONS") return respond(200, {});
  if (event.httpMethod !== "POST") return respond(405, { error: "Method not allowed" });

  const user = verifyToken(event.headers.authorization);
  if (!user || !user.is_admin) return respond(403, { error: "Admin only" });

  const [fixtureRows, predRows] = await Promise.all([
    getRange("fixtures!A:L"),
    getRange("predictions!A:G"),
  ]);

  const fixtureHeaders = fixtureRows[0];
  const predHeaders = predRows[0];

  const fixtures = toObjects(fixtureRows);
  const predictions = toObjects(predRows);

  // Build fixture lookup
  const fixtureMap = {};
  for (const f of fixtures) {
    if (f.fixture_id) fixtureMap[f.fixture_id] = f;
  }

  let updated = 0;

  // We'll collect all updated prediction rows
  const updatedRows = [predHeaders];

  for (const pred of predictions) {
    const fixture = fixtureMap[pred.fixture_id];
    let points = pred.points_awarded;

    if (
      fixture &&
      fixture.score_a !== "" &&
      fixture.score_b !== "" &&
      pred.pred_a !== "" &&
      pred.pred_b !== ""
    ) {
      const actualA = parseInt(fixture.score_a);
      const actualB = parseInt(fixture.score_b);
      const predA = parseInt(pred.pred_a);
      const predB = parseInt(pred.pred_b);
      const ptsResult = parseInt(fixture.points_result || "2");
      const ptsExact = parseInt(fixture.points_exact || "5");

      const actualResult = getResult(actualA, actualB);
      const predResult = getResult(predA, predB);

      if (predA === actualA && predB === actualB) {
        points = ptsExact;
      } else if (predResult === actualResult) {
        points = ptsResult;
      } else {
        points = 0;
      }
      updated++;
    }

    updatedRows.push([
      pred.player_id,
      pred.fixture_id,
      pred.pred_a,
      pred.pred_b,
      points,
      pred.submitted_at,
      pred.locked,
    ]);
  }

  if (updatedRows.length > 1) {
    await batchUpdate(
      `predictions!A1:G${updatedRows.length}`,
      updatedRows
    );
  }

  return respond(200, { ok: true, recalculated: updated });
};
