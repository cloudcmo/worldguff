const {
  getRange,
  appendRow,
  updateRow,
  toObjects,
  respond,
} = require("./_sheets");
const { verifyToken } = require("./_auth");

exports.handler = async (event) => {
  if (event.httpMethod === "OPTIONS") return respond(200, {});
  if (event.httpMethod !== "POST")
    return respond(405, { error: "Method not allowed" });

  const user = verifyToken(event.headers.authorization);
  if (!user) return respond(401, { error: "Not logged in" });

  const { gp_id, answer } = JSON.parse(event.body || "{}");

  if (!gp_id || answer === undefined || answer === null || answer === "") {
    return respond(400, { error: "gp_id and answer are required" });
  }

  // Look up the question
  const gpRows = await getRange("general_predictions!A:H");
  const gps = toObjects(gpRows);
  const gp = gps.find((g) => g.gp_id === gp_id);

  if (!gp) return respond(404, { error: "Question not found" });
  if (gp.live !== "TRUE")
    return respond(400, { error: "Question not currently live" });

  // Deadline check
  if (gp.deadline_utc) {
    const deadline = new Date(gp.deadline_utc);
    if (new Date() >= deadline) {
      return respond(400, { error: "Deadline has passed for this question" });
    }
  }

  // Validate answer based on type
  const answerStr = String(answer).trim();
  if (gp.answer_type === "number") {
    if (!/^-?\d+(\.\d+)?$/.test(answerStr)) {
      return respond(400, { error: "Answer must be a number" });
    }
  } else if (gp.answer_type === "choice") {
    const options = (gp.options || "")
      .split("|")
      .map((o) => o.trim())
      .filter(Boolean);
    if (!options.includes(answerStr)) {
      return respond(400, { error: "Answer must be one of the listed options" });
    }
  }
  // "text" type accepts anything non-empty — already checked above

  // See if there's already a response from this player for this gp_id
  const responseRows = await getRange("gp_responses!A:F");
  const headers = responseRows[0] || [
    "response_id",
    "player_id",
    "gp_id",
    "answer",
    "submitted_at",
    "points_awarded",
  ];

  const playerIdx = headers.indexOf("player_id");
  const gpIdIdx = headers.indexOf("gp_id");

  let existingRowIndex = -1;
  for (let i = 1; i < responseRows.length; i++) {
    const row = responseRows[i] || [];
    if (row[playerIdx] === user.player_id && row[gpIdIdx] === gp_id) {
      existingRowIndex = i;
      break;
    }
  }

  const submittedAt = new Date().toISOString();

  if (existingRowIndex > 0) {
    // Update existing row — keep response_id, clear points_awarded
    const responseId =
      responseRows[existingRowIndex][headers.indexOf("response_id")];
    const newRow = [
      responseId,
      user.player_id,
      gp_id,
      answerStr,
      submittedAt,
      "", // points_awarded — cleared, recalculated by admin
    ];
    // Sheet rows are 1-indexed; existingRowIndex is the JS array index
    // (header is index 0 = sheet row 1, so JS index N = sheet row N+1)
    await updateRow("gp_responses", existingRowIndex + 1, newRow);
    return respond(200, { ok: true, updated: true });
  } else {
    // Append new row
    const responseId = `r${Date.now()}${Math.floor(Math.random() * 1000)}`;
    await appendRow("gp_responses", [
      responseId,
      user.player_id,
      gp_id,
      answerStr,
      submittedAt,
      "",
    ]);
    return respond(200, { ok: true, created: true });
  }
};
