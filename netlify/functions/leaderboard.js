const { getRange, toObjects, respond } = require("./_sheets");

exports.handler = async (event) => {
  if (event.httpMethod === "OPTIONS") return respond(200, {});

  const [playerRows, predRows, fixtureRows] = await Promise.all([
    getRange("players!A:E"),
    getRange("predictions!A:G"),
    getRange("fixtures!A:L"),
  ]);

  const players = toObjects(playerRows);
  const predictions = toObjects(predRows);
  const fixtures = toObjects(fixtureRows);

  const liveFixtureIds = new Set(
    fixtures.filter((f) => f.live === "TRUE").map((f) => f.fixture_id)
  );

  const totalFixtures = liveFixtureIds.size;

  // Tally points and prediction count per player
  const tally = {};
  for (const pred of predictions) {
    if (!liveFixtureIds.has(pred.fixture_id)) continue;
    if (!tally[pred.player_id]) {
      tally[pred.player_id] = { points: 0, predictions: 0, exact: 0 };
    }
    tally[pred.player_id].predictions++;
    if (pred.points_awarded !== "") {
      const pts = parseInt(pred.points_awarded);
      tally[pred.player_id].points += pts;

      // Count exact scores (need fixture points_exact to know threshold)
      const fixture = fixtures.find((f) => f.fixture_id === pred.fixture_id);
      if (fixture && pts === parseInt(fixture.points_exact || "5")) {
        tally[pred.player_id].exact++;
      }
    }
  }

  const board = players
    .filter((p) => p.is_admin !== "TRUE") // exclude admin from leaderboard
    .map((p) => ({
      player_id: p.player_id,
      name: p.name,
      points: tally[p.player_id]?.points ?? 0,
      predictions: tally[p.player_id]?.predictions ?? 0,
      exact: tally[p.player_id]?.exact ?? 0,
      participated: !!tally[p.player_id],
    }))
    .sort((a, b) => b.points - a.points || b.exact - a.exact || a.name.localeCompare(b.name));

  // Add rank (handle ties)
  let rank = 1;
  for (let i = 0; i < board.length; i++) {
    if (i > 0 && board[i].points === board[i - 1].points && board[i].exact === board[i - 1].exact) {
      board[i].rank = board[i - 1].rank;
    } else {
      board[i].rank = rank;
    }
    rank++;
  }

  return respond(200, { leaderboard: board, total_fixtures: totalFixtures });
};
