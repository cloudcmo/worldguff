const { getRange, toObjects, respond } = require("./_sheets");

exports.handler = async (event) => {
  if (event.httpMethod === "OPTIONS") return respond(200, {});

  const [playerRows, predRows, gpResponseRows] = await Promise.all([
    getRange("players!A:E"),
    getRange("predictions!A:G"),
    getRange("gp_responses!A:F"),
  ]);

  const players = toObjects(playerRows);
  const predictions = toObjects(predRows);
  const gpResponses = toObjects(gpResponseRows);

  const board = players
    .filter((p) => p.player_id && p.name)
    .map((p) => {
      const myPreds = predictions.filter((pr) => pr.player_id === p.player_id);
      const myGps = gpResponses.filter((r) => r.player_id === p.player_id);

      const matchPoints = myPreds.reduce(
        (sum, pr) =>
          sum +
          (pr.points_awarded !== "" ? parseInt(pr.points_awarded || "0") : 0),
        0
      );
      const gpPoints = myGps.reduce(
        (sum, r) =>
          sum + (r.points_awarded !== "" ? parseInt(r.points_awarded || "0") : 0),
        0
      );

      // Tiebreak: count exact-score predictions
      const exactCount = myPreds.filter((pr) => {
        // We can identify exact scores by looking at points_awarded matching points_exact
        // But we don't have fixture data here, so fall back to: high-value awards
        return pr.points_awarded && parseInt(pr.points_awarded) >= 5;
      }).length;

      return {
        name: p.name,
        total_points: matchPoints + gpPoints,
        match_points: matchPoints,
        gp_points: gpPoints,
        exact_count: exactCount,
        predictions_made: myPreds.length,
      };
    });

  // Sort: total points desc, then exact count desc, then name alphabetical
  board.sort((a, b) => {
    if (b.total_points !== a.total_points) return b.total_points - a.total_points;
    if (b.exact_count !== a.exact_count) return b.exact_count - a.exact_count;
    return a.name.localeCompare(b.name);
  });

  return respond(200, { board });
};
