const { getRange, toObjects, respond } = require("./_sheets");
const { verifyToken } = require("./_auth");

/**
 * GET /players
 *
 * Returns every registered player, alphabetised by screen_name, with an
 * `is_favourite` flag indicating whether the current logged-in user has
 * favourited each one.
 *
 * Used by the Players page. Mutual visibility is deliberately NOT exposed
 * here — we don't tell you who has favourited a given player.
 */
exports.handler = async (event) => {
  if (event.httpMethod === "OPTIONS") return respond(200, {});
  if (event.httpMethod !== "GET") return respond(405, { error: "Method not allowed" });

  const user = verifyToken(event.headers.authorization);
  if (!user) return respond(401, { error: "Not logged in" });

  const [playerRows, favouriteRows] = await Promise.all([
    getRange("players!A:F"),
    getRange("favourites!A:C"),
  ]);

  const players = toObjects(playerRows).filter(
    (p) => p.player_id && p.screen_name
  );
  const favourites = toObjects(favouriteRows);

  // Which players the current user has favourited
  const myFavouritedIds = new Set(
    favourites
      .filter((f) => f.player_id === user.player_id)
      .map((f) => f.favourite_player_id)
  );

  const list = players
    .map((p) => ({
      player_id: p.player_id,
      screen_name: p.screen_name,
      real_name: p.real_name || "",
      is_admin: p.is_admin === "TRUE",
      is_favourite: myFavouritedIds.has(p.player_id),
    }))
    .sort((a, b) =>
      a.screen_name.toLowerCase().localeCompare(b.screen_name.toLowerCase())
    );

  return respond(200, {
    players: list,
    my_favourites_count: myFavouritedIds.size,
    max_favourites: 3,
  });
};
