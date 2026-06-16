const { getRange, appendRow, toObjects, isTrue, batchUpdate, respond } = require("./_sheets");
const { verifyToken } = require("./_auth");

function colLetter(idx0) {
  let n = idx0, s = "";
  while (n >= 0) {
    s = String.fromCharCode(65 + (n % 26)) + s;
    n = Math.floor(n / 26) - 1;
  }
  return s;
}

// Knockout-stage detection — mirrors the predictions page and sync-scores so
// all three agree on which fixtures carry an advancement pick.
function isKnockoutStage(stage) {
  if (!stage) return false;
  const s = String(stage).toLowerCase();
  return (
    s.startsWith("round of") ||
    s.startsWith("quarter") ||
    s.startsWith("semi") ||
    s.startsWith("third") ||
    s === "final"
  );
}

exports.handler = async (event) => {
  if (event.httpMethod === "OPTIONS") return respond(200, {});
  if (event.httpMethod !== "POST") return respond(405, { error: "Method not allowed" });

  const user = verifyToken(event.headers.authorization);
  if (!user) return respond(401, { error: "Not logged in" });

  const { fixture_id, pred_a, pred_b, pred_advance } = JSON.parse(event.body || "{}");

  if (fixture_id === undefined || pred_a === undefined || pred_b === undefined) {
    return respond(400, { error: "fixture_id, pred_a and pred_b required" });
  }

  const pa = parseInt(pred_a, 10);
  const pb = parseInt(pred_b, 10);
  if (isNaN(pa) || isNaN(pb) || pa < 0 || pb < 0 || pa > 99 || pb > 99) {
    return respond(400, { error: "Scores must be non-negative integers" });
  }

  // Advancement pick: optional, but if present must be "A" or "B".
  let advance = "";
  if (pred_advance !== undefined && pred_advance !== null && pred_advance !== "") {
    if (pred_advance !== "A" && pred_advance !== "B") {
      return respond(400, { error: "pred_advance must be 'A' or 'B'" });
    }
    advance = pred_advance;
  }

  // Check fixture exists, is live, and hasn't kicked off
  const fixtureRows = await getRange("fixtures!A:Z");
  const fixtures = toObjects(fixtureRows);
  const fixture = fixtures.find((f) => f.fixture_id === fixture_id);

  if (!fixture) return respond(404, { error: "Fixture not found" });
  if (!isTrue(fixture.live)) return respond(400, { error: "Fixture not live" });

  const kickoff = new Date(fixture.kickoff_utc);
  if (new Date() >= kickoff) return respond(400, { error: "Predictions locked — match has started" });

  // Knockout integrity: a draw prediction must carry a shootout winner, so we
  // never store a knockout draw with no-one going through. (The UI enforces
  // this too; this guards direct POSTs.)
  if (isKnockoutStage(fixture.stage) && pa === pb && advance !== "A" && advance !== "B") {
    return respond(400, { error: "Knockout draw needs a shootout winner (pred_advance)" });
  }
  // For a decisive knockout score, the winner is implied by the scoreline —
  // override any mismatched pick so the stored value is always consistent.
  if (isKnockoutStage(fixture.stage) && pa !== pb) {
    advance = pa > pb ? "A" : "B";
  }
  // Non-knockout fixtures never store an advancement pick.
  if (!isKnockoutStage(fixture.stage)) advance = "";

  // Locate columns by header so we're immune to column-order changes.
  const predRows = await getRange("predictions!A:Z");
  const predHeaders = predRows[0] || [];
  const idxPredAdvance = predHeaders.indexOf("pred_advance");
  const idxPredA = predHeaders.indexOf("pred_a");
  const idxPredB = predHeaders.indexOf("pred_b");
  const idxPoints = predHeaders.indexOf("points_awarded");
  const idxSubmitted = predHeaders.indexOf("submitted_at");
  const idxLocked = predHeaders.indexOf("locked");
  const idxPlayer = predHeaders.indexOf("player_id");
  const idxFixture = predHeaders.indexOf("fixture_id");

  const predictions = toObjects(predRows);
  const existingIndex = predictions.findIndex(
    (p) => p.player_id === user.player_id && p.fixture_id === fixture_id
  );

  const submitted_at = new Date().toISOString();

  if (existingIndex === -1) {
    // New prediction — build a full-width row positioned by header indices so
    // pred_advance (and any other column) lands in the right place.
    const width = predHeaders.length;
    const rowArr = new Array(width).fill("");
    if (idxPlayer >= 0) rowArr[idxPlayer] = user.player_id;
    if (idxFixture >= 0) rowArr[idxFixture] = fixture_id;
    if (idxPredA >= 0) rowArr[idxPredA] = pa;
    if (idxPredB >= 0) rowArr[idxPredB] = pb;
    if (idxPoints >= 0) rowArr[idxPoints] = "";
    if (idxSubmitted >= 0) rowArr[idxSubmitted] = submitted_at;
    if (idxLocked >= 0) rowArr[idxLocked] = "FALSE";
    if (idxPredAdvance >= 0) rowArr[idxPredAdvance] = advance;
    await appendRow("predictions", rowArr);
    return respond(200, { ok: true, pred_a: pa, pred_b: pb, pred_advance: advance, amended: false });
  } else {
    // Amend existing — update score/points/submitted (contiguous) plus the
    // advancement cell (separate column).
    const sheetRow = existingIndex + 2;
    if (idxPredA >= 0 && idxPredB === idxPredA + 1 && idxPoints === idxPredA + 2 && idxSubmitted === idxPredA + 3) {
      const start = colLetter(idxPredA);
      const end = colLetter(idxSubmitted);
      await batchUpdate(`predictions!${start}${sheetRow}:${end}${sheetRow}`, [[pa, pb, "", submitted_at]]);
    } else {
      // Fallback: non-contiguous layout — write cells individually.
      if (idxPredA >= 0) await batchUpdate(`predictions!${colLetter(idxPredA)}${sheetRow}`, [[pa]]);
      if (idxPredB >= 0) await batchUpdate(`predictions!${colLetter(idxPredB)}${sheetRow}`, [[pb]]);
      if (idxPoints >= 0) await batchUpdate(`predictions!${colLetter(idxPoints)}${sheetRow}`, [[""]]);
      if (idxSubmitted >= 0) await batchUpdate(`predictions!${colLetter(idxSubmitted)}${sheetRow}`, [[submitted_at]]);
    }
    if (idxPredAdvance >= 0) {
      await batchUpdate(`predictions!${colLetter(idxPredAdvance)}${sheetRow}`, [[advance]]);
    }
    return respond(200, { ok: true, pred_a: pa, pred_b: pb, pred_advance: advance, amended: true });
  }
};
