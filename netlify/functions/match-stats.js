const { getRange, toObjects, respond } = require("./_sheets");
const { verifyToken } = require("./_auth");

// Get YYYY-MM-DD in London time for a given UTC date
function londonDateKey(utcDate) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/London",
    year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(utcDate);
  const y = parts.find(p => p.type === "year").value;
  const m = parts.find(p => p.type === "month").value;
  const d = parts.find(p => p.type === "day").value;
  return `${y}-${m}-${d}`;
}

exports.handler = async (event) => {
  if (event.httpMethod === "OPTIONS") return respond(200, {});

  const user = verifyToken(event.headers.authorization);
  if (!user) return respond(401, { error: "Not logged in" });

  // Date comes from query string as YYYY-MM-DD. If missing, default to today (London).
  const qs = event.queryStringParameters || {};
  const targetDate = qs.date || londonDateKey(new Date());
  if (!/^\d{4}-\d{2}-\d{2}$/.test(targetDate)) {
    return respond(400, { error: "Invalid date (expected YYYY-MM-DD)" });
  }

  const [fixtureRows, predRows, playerRows] = await Promise.all([
    getRange("fixtures!A:L"),
    getRange("predictions!A:G"),
    getRange("players!A:B"),
  ]);

  const fixtures = toObjects(fixtureRows);
  const predictions = toObjects(predRows);
  const players = toObjects(playerRows);

  // Player lookup: id -> screen_name
  const playerName = new Map();
  for (const p of players) {
    if (p.player_id) playerName.set(p.player_id, p.screen_name || "Unknown");
  }

  const now = new Date();

  // Filter fixtures to those on the target date (London) AND kicked off
  const dayFixtures = fixtures
    .filter(f => f.live === "TRUE")
    .filter(f => londonDateKey(new Date(f.kickoff_utc)) === targetDate);

  const result = dayFixtures.map(f => {
    const kickoff = new Date(f.kickoff_utc);
    const kickedOff = now >= kickoff;
    const hasResult = f.score_a !== "" && f.score_b !== "";

    // Predictions are only exposed once the match has kicked off — fairness guard
    let preds = [];
    if (kickedOff) {
      preds = predictions
        .filter(p => p.fixture_id === f.fixture_id)
        .map(p => ({
          player_id: p.player_id,
          player_name: playerName.get(p.player_id) || "Unknown",
          pred_a: parseInt(p.pred_a),
          pred_b: parseInt(p.pred_b),
          points_awarded: p.points_awarded !== "" ? parseInt(p.points_awarded) : null,
        }))
        .filter(p => !isNaN(p.pred_a) && !isNaN(p.pred_b));
    }

    return {
      fixture_id: f.fixture_id,
      team_a: f.team_a,
      team_b: f.team_b,
      flag_a: f.flag_a || "",
      flag_b: f.flag_b || "",
      stage: f.stage,
      kickoff_utc: f.kickoff_utc,
      kicked_off: kickedOff,
      has_result: hasResult,
      actual_a: hasResult ? parseInt(f.score_a) : null,
      actual_b: hasResult ? parseInt(f.score_b) : null,
      predictions: preds,
    };
  });

  // Sort by kickoff time within the day
  result.sort((a, b) => new Date(a.kickoff_utc) - new Date(b.kickoff_utc));

  return respond(200, {
    date: targetDate,
    fixtures: result,
    current_user_name: user.screen_name || user.name || "You",
  });
};
