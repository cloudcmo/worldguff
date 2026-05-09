const {
  getRange,
  toObjects,
  batchUpdate,
  respond,
} = require("./_sheets");
const { verifyToken } = require("./_auth");

function getResult(a, b) {
  if (a > b) return "H";
  if (b > a) return "A";
  return "D";
}

// Normalise a string for comparison: trim, lowercase, collapse whitespace
function normalise(s) {
  return String(s ?? "").trim().toLowerCase().replace(/\s+/g, " ");
}

function colLetter(n) {
  // 1-indexed: 1->A, 2->B, ..., 26->Z, 27->AA. Good enough for our small sheets.
  let s = "";
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

exports.handler = async (event) => {
  if (event.httpMethod === "OPTIONS") return respond(200, {});
  if (event.httpMethod !== "POST")
    return respond(405, { error: "Method not allowed" });

  const user = verifyToken(event.headers.authorization);
  if (!user || !user.is_admin) return respond(403, { error: "Admin only" });

  // Pull everything we need
  const [fixtureRows, predRows, gpRows, gpResponseRows] = await Promise.all([
    getRange("fixtures!A:L"),
    getRange("predictions!A:G"),
    getRange("general_predictions!A:H"),
    getRange("gp_responses!A:F"),
  ]);

  // ── Match predictions ───────────────────────────────────────────────
  const fixtures = toObjects(fixtureRows);
  const fixtureMap = {};
  for (const f of fixtures) if (f.fixture_id) fixtureMap[f.fixture_id] = f;

  const predHeaders = predRows[0] || [];
  const updatedPredRows = [predHeaders];

  let matchUpdated = 0;

  for (let i = 1; i < predRows.length; i++) {
    const row = [...(predRows[i] || [])];
    const obj = {};
    predHeaders.forEach((h, idx) => (obj[h] = row[idx] ?? ""));

    const fixture = fixtureMap[obj.fixture_id];
    let pointsAwarded = "";

    if (
      fixture &&
      fixture.score_a !== "" &&
      fixture.score_b !== "" &&
      obj.pred_a !== "" &&
      obj.pred_b !== ""
    ) {
      const actualA = parseInt(fixture.score_a);
      const actualB = parseInt(fixture.score_b);
      const predA = parseInt(obj.pred_a);
      const predB = parseInt(obj.pred_b);
      const pointsResult = parseInt(fixture.points_result || "2");
      const pointsExact = parseInt(fixture.points_exact || "5");

      if (predA === actualA && predB === actualB) {
        pointsAwarded = pointsExact;
      } else if (getResult(predA, predB) === getResult(actualA, actualB)) {
        pointsAwarded = pointsResult;
      } else {
        pointsAwarded = 0;
      }
    }

    const pointsIdx = predHeaders.indexOf("points_awarded");
    if (pointsIdx >= 0) {
      // Pad row if shorter than headers
      while (row.length < predHeaders.length) row.push("");
      if (String(row[pointsIdx] ?? "") !== String(pointsAwarded)) matchUpdated++;
      row[pointsIdx] = pointsAwarded;
    }
    updatedPredRows.push(row);
  }

  if (predRows.length > 1 && predHeaders.length > 0) {
    const lastCol = colLetter(predHeaders.length);
    await batchUpdate(
      `predictions!A1:${lastCol}${updatedPredRows.length}`,
      updatedPredRows
    );
  }

  // ── General predictions ─────────────────────────────────────────────
  const gps = toObjects(gpRows);
  const gpMap = {};
  for (const g of gps) if (g.gp_id) gpMap[g.gp_id] = g;

  const gpRespHeaders = gpResponseRows[0] || [];
  const updatedGpRows = [gpRespHeaders];

  let gpUpdated = 0;

  for (let i = 1; i < gpResponseRows.length; i++) {
    const row = [...(gpResponseRows[i] || [])];
    const obj = {};
    gpRespHeaders.forEach((h, idx) => (obj[h] = row[idx] ?? ""));

    const gp = gpMap[obj.gp_id];
    let pointsAwarded = "";

    if (
      gp &&
      gp.correct_answer !== undefined &&
      gp.correct_answer !== "" &&
      obj.answer !== ""
    ) {
      const pointsAvailable = parseInt(gp.points_available || "0");
      let isCorrect = false;

      if (gp.answer_type === "number") {
        const userVal = parseFloat(obj.answer);
        const correctVal = parseFloat(gp.correct_answer);
        isCorrect =
          !isNaN(userVal) && !isNaN(correctVal) && userVal === correctVal;
      } else {
        // text or choice — case-insensitive trimmed comparison
        isCorrect = normalise(obj.answer) === normalise(gp.correct_answer);
      }

      pointsAwarded = isCorrect ? pointsAvailable : 0;
    }

    const pointsIdx = gpRespHeaders.indexOf("points_awarded");
    if (pointsIdx >= 0) {
      while (row.length < gpRespHeaders.length) row.push("");
      if (String(row[pointsIdx] ?? "") !== String(pointsAwarded)) gpUpdated++;
      row[pointsIdx] = pointsAwarded;
    }
    updatedGpRows.push(row);
  }

  if (gpResponseRows.length > 1 && gpRespHeaders.length > 0) {
    const lastCol = colLetter(gpRespHeaders.length);
    await batchUpdate(
      `gp_responses!A1:${lastCol}${updatedGpRows.length}`,
      updatedGpRows
    );
  }

  return respond(200, {
    ok: true,
    match_predictions_updated: matchUpdated,
    general_predictions_updated: gpUpdated,
  });
};
