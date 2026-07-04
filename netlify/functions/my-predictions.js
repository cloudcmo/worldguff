const { getRanges, toObjects, respond } = require("./_sheets");
const { verifyToken } = require("./_auth");
const { getBroadcaster } = require("./_broadcasters");
const { stageBaselines, isDoublePoints } = require("./_scoring");

exports.handler = async (event) => {
  if (event.httpMethod === "OPTIONS") return respond(200, {});

  const user = verifyToken(event.headers.authorization);
  if (!user) return respond(401, { error: "Not logged in" });

  // One batched read for everything (counts as a single read request, vs the
  // five it used to cost — keeps this cheap now the live-match page also calls
  // it to overlay the user's own pick). getRanges tolerates a missing optional
  // tab (e.g. broadcasters) by yielding [] for it.
  const [fixtureRows, predRows, gpRows, gpResponseRows, broadcasterRows] =
    await getRanges([
      "fixtures!A:Z",
      "predictions!A:Z",
      "general_predictions!A:H",
      "gp_responses!A:F",
      "broadcasters!A:B",
    ]);

  const fixtures = toObjects(fixtureRows);
  const predictions = toObjects(predRows);
  const generalPredictions = toObjects(gpRows);
  const gpResponses = toObjects(gpResponseRows);
  const broadcasterOverrides = toObjects(broadcasterRows).filter(r => r.slug_key && r.broadcaster);

  // Per-stage baseline points_result — see _scoring.js for why "double points"
  // must be relative to each stage's own normal rate, not a fixed number.
  const baselines = stageBaselines(fixtures);

  const myPreds = predictions.filter((p) => p.player_id === user.player_id);
  const myGpResponses = gpResponses.filter((r) => r.player_id === user.player_id);

  const now = new Date();

  // ── Match predictions ───────────────────────────────────────────────
  const matchResult = fixtures
    .filter((f) => f.live === "TRUE" && f.fixture_id)
    .map((f) => {
      const pred = myPreds.find((p) => p.fixture_id === f.fixture_id);
      const kickoff = new Date(f.kickoff_utc);
      const locked = now >= kickoff;
      const hasResult = f.score_a !== "" && f.score_b !== "";

      const points_result = parseInt(f.points_result || "2");
      const points_exact = parseInt(f.points_exact || "5");
      const double_points = isDoublePoints(f, baselines);

      // Advancement bonus on offer for this fixture (knockouts only). Sent so
      // the predictions page can show the "+N" next to the shootout picker.
      const points_advance = f.points_advance !== "" && f.points_advance != null
        ? parseInt(f.points_advance)
        : null;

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
        points_result,
        points_exact,
        points_advance,
        double_points,
        broadcaster: getBroadcaster(f.team_a, f.team_b, broadcasterOverrides),
        prediction: pred
          ? {
              pred_a: parseInt(pred.pred_a),
              pred_b: parseInt(pred.pred_b),
              pred_advance: pred.pred_advance || "",
              points_awarded:
                pred.points_awarded !== "" ? parseInt(pred.points_awarded) : null,
            }
          : null,
      };
    });

  // ── General predictions ─────────────────────────────────────────────
  const gpResult = generalPredictions
    .filter((g) => g.live === "TRUE" && g.gp_id)
    .map((g) => {
      const myResp = myGpResponses.find((r) => r.gp_id === g.gp_id);
      const deadline = g.deadline_utc ? new Date(g.deadline_utc) : null;
      const locked = deadline ? now >= deadline : false;
      const hasResult = g.correct_answer !== undefined && g.correct_answer !== "";

      // Parse pipe-separated options for choice type
      const options =
        g.answer_type === "choice" && g.options
          ? g.options.split("|").map((o) => o.trim()).filter(Boolean)
          : [];

      return {
        gp_id: g.gp_id,
        question: g.question,
        answer_type: g.answer_type, // "number", "text", or "choice"
        options,
        points_available: parseInt(g.points_available || "0"),
        deadline_utc: g.deadline_utc,
        locked,
        has_result: hasResult,
        correct_answer: hasResult ? g.correct_answer : null,
        my_response: myResp
          ? {
              answer: myResp.answer,
              points_awarded:
                myResp.points_awarded !== "" && myResp.points_awarded !== undefined
                  ? parseInt(myResp.points_awarded)
                  : null,
            }
          : null,
      };
    });

  // ── Total points ────────────────────────────────────────────────────
  const matchPoints = myPreds.reduce(
    (sum, p) =>
      sum + (p.points_awarded !== "" ? parseInt(p.points_awarded || "0") : 0),
    0
  );
  const gpPoints = myGpResponses.reduce(
    (sum, r) =>
      sum + (r.points_awarded !== "" ? parseInt(r.points_awarded || "0") : 0),
    0
  );
  const total_points = matchPoints + gpPoints;

  return respond(200, {
    fixtures: matchResult,
    general_predictions: gpResult,
    total_points,
    name: user.screen_name || user.name || "",
  }, {
    // Per-user data — never share-cache it. A short private cache lets a quick
    // reload (or the live-match overlay) reuse it without another read.
    "Cache-Control": "private, max-age=15",
  });
};
