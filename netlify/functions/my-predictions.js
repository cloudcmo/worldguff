const { getRange, toObjects, respond } = require("./_sheets");
const { verifyToken } = require("./_auth");

exports.handler = async (event) => {
  if (event.httpMethod === "OPTIONS") return respond(200, {});

  const user = verifyToken(event.headers.authorization);
  if (!user) return respond(401, { error: "Not logged in" });

  const [fixtureRows, predRows] = await Promise.all([
    getRange("fixtures!A:L"),
    getRange("predictions!A:G"),
  ]);

  const fixtures = toObjects(fixtureRows);
  const predictions = toObjects(predRows);

  const myPreds = predictions.filter((p) => p.player_id === user.player_id);

  const result = fixtures
    .filter((f) => f.live === "TRUE")
    .map((f) => {
      const pred = myPreds.find((p) => p.fixture_id === f.fixture_id);
      const kickoff = new Date(f.kickoff_utc);
      const locked = new Date() >= kickoff;
      const hasResult = f.score_a !== "" && f.score_b !== "";

      return {
        fixture_id: f.fixture_id,
        team_a: f.team_a,
        team_b: f.team_b,
        flag_a: f.flag_a || "",
        flag_b: f.flag_b || "",
        stage: f.stage,
        kickoff_utc: f.kickoff_utc,
        locked,
        has_result: hasResult,
        actual_a: hasResult ? parseInt(f.score_a) : null,
        actual_b: hasResult ? parseInt(f.score_b) : null,
        points_result: parseInt(f.points_result || "2"),
        points_exact: parseInt(f.points_exact || "5"),
        prediction: pred
          ? {
              pred_a: parseInt(pred.pred_a),
              pred_b: parseInt(pred.pred_b),
              points_awarded: pred.points_awarded !== "" ? parseInt(pred.points_awarded) : null,
            }
          : null,
      };
    });

  const total_points = myPreds.reduce(
    (sum, p) => sum + (p.points_awarded !== "" ? parseInt(p.points_awarded) : 0),
    0
  );

  return respond(200, { fixtures: result, total_points, name: user.name });
};
