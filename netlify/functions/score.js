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

// Advancement bonus. Awarded when a knockout fixture has a decided winner
// (actual_winner = "A"/"B") and the player's advancement pick matches it.
// Returns 0 for group games (no points_advance) or unmatched picks. Kept
// identical to the same helper in sync-scores.js so the manual recalc and
// the automatic sync score advancement the same way.
function advanceBonus(predAdvance, actualWinner, pointsAdvanceRaw) {
  const aw = String(actualWinner || "");
  const pa = String(predAdvance || "");
  if ((aw !== "A" && aw !== "B") || (pa !== "A" && pa !== "B")) return 0;
  const pts = parseInt(pointsAdvanceRaw || "0", 10);
  if (!pts || isNaN(pts)) return 0;
  return pa === aw ? pts : 0;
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
    getRange("fixtures!A:Z"),
    getRange("predictions!A:Z"),
    getRange("general_predictions!A:H"),
    getRange("gp_responses!A:F"),
  ]);

  // ── Match predictions ───────────────────────────────────────────────
  const fixtures = toObjects(fixtureRows);
  const fixtureMap = {};
  for (const f of fixtures) if (f.fixture_id) fixtureMap[f.fixture_id] = f;

  const predHeaders = predRows[0] || [];

  const predPointsIdx = predHeaders.indexOf("points_awarded");
  const predPointsCol = [];
  let matchUpdated = 0;

  for (let i = 1; i < predRows.length; i++) {
    const row = predRows[i] || [];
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

      let scorePts;
      if (predA === actualA && predB === actualB) {
        scorePts = pointsExact;
      } else if (getResult(predA, predB) === getResult(actualA, actualB)) {
        scorePts = pointsResult;
      } else {
        scorePts = 0;
      }

      // Advancement bonus (knockouts), folded into the same points cell.
      const bonus = advanceBonus(
        obj.pred_advance,
        fixture.actual_winner,
        fixture.points_advance
      );
      pointsAwarded = scorePts + bonus;
    }

    if (predPointsIdx >= 0) {
      const prev = String(obj.points_awarded ?? "");
      if (prev !== String(pointsAwarded)) matchUpdated++;
    }
    // One cell per data row — the value for the points_awarded column only.
    predPointsCol.push([pointsAwarded]);
  }

  // Write back ONLY the points_awarded column (not the whole sheet). This is
  // critical: a full-sheet rewrite would clobber any prediction a player
  // amended while this recalc was running, silently reverting their change
  // and scoring the stale prediction. Touching only the points column means
  // recalc and a concurrent amend (which writes pred_a/pred_b/submitted_at)
  // never collide on the same cells.
  if (predPointsCol.length > 0 && predPointsIdx >= 0) {
    const col = colLetter(predPointsIdx + 1);
    await batchUpdate(
      `predictions!${col}2:${col}${predPointsCol.length + 1}`,
      predPointsCol
    );
  }

  // ── General predictions ─────────────────────────────────────────────
  const gps = toObjects(gpRows);
  const gpMap = {};
  for (const g of gps) if (g.gp_id) gpMap[g.gp_id] = g;

  const gpRespHeaders = gpResponseRows[0] || [];
  const gpPointsIdx = gpRespHeaders.indexOf("points_awarded");
  const gpPointsCol = [];

  let gpUpdated = 0;

  for (let i = 1; i < gpResponseRows.length; i++) {
    const row = gpResponseRows[i] || [];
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

    if (gpPointsIdx >= 0) {
      const prev = String(obj.points_awarded ?? "");
      if (prev !== String(pointsAwarded)) gpUpdated++;
    }
    gpPointsCol.push([pointsAwarded]);
  }

  // Same single-column write-back as predictions above — only touch the
  // points_awarded column, never the whole sheet.
  if (gpPointsCol.length > 0 && gpPointsIdx >= 0) {
    const col = colLetter(gpPointsIdx + 1);
    await batchUpdate(
      `gp_responses!${col}2:${col}${gpPointsCol.length + 1}`,
      gpPointsCol
    );
  }

  return respond(200, {
    ok: true,
    match_predictions_updated: matchUpdated,
    general_predictions_updated: gpUpdated,
  });
};
