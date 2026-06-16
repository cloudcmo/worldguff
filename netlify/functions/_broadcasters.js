// UK broadcaster lookup for World Cup 2026 fixtures.
// Returns "BBC One", "BBC Two", "ITV1", or "ITV4" for known group-stage
// matches; null for knockout fixtures (TBC until the draw resolves).
//
// Source: https://worldcuptvguide.co.uk/ — verified 16 June 2026.
// Channels are subject to change; always double-check on the day.
//
// Team names use the canonical sheet names (post TEAM_NAME_OVERRIDES):
//   Bosnia & Herzegovina, Cape Verde, DR Congo, Türkiye, USA.

// [team_a, team_b, channel] — order within each pair does not matter;
// lookup normalises and sorts both names before matching.
const SCHEDULE = [
  // ── 11 Jun ────────────────────────────────────────────────────
  ["Mexico",               "South Africa",        "ITV1"],
  ["South Korea",          "Czech Republic",      "ITV1"],
  // ── 12 Jun ────────────────────────────────────────────────────
  ["Canada",               "Bosnia & Herzegovina","BBC One"],
  ["USA",                  "Paraguay",            "BBC One"],
  // ── 13 Jun ────────────────────────────────────────────────────
  ["Qatar",                "Switzerland",         "ITV1"],
  ["Brazil",               "Morocco",             "BBC One"],
  ["Haiti",                "Scotland",            "BBC One"],
  // ── 14 Jun ────────────────────────────────────────────────────
  ["Australia",            "Türkiye",             "ITV1"],
  ["Germany",              "Curaçao",             "ITV1"],
  ["Netherlands",          "Japan",               "ITV1"],
  ["Ivory Coast",          "Ecuador",             "BBC One"],
  ["Sweden",               "Tunisia",             "ITV1"],
  // ── 15 Jun ────────────────────────────────────────────────────
  ["Spain",                "Cape Verde",          "ITV1"],
  ["Belgium",              "Egypt",               "BBC One"],
  ["Saudi Arabia",         "Uruguay",             "ITV1"],
  ["Iran",                 "New Zealand",         "BBC One"],
  // ── 16 Jun ────────────────────────────────────────────────────
  ["France",               "Senegal",             "BBC One"],
  ["Iraq",                 "Norway",              "BBC One"],
  ["Argentina",            "Algeria",             "ITV1"],
  // ── 17 Jun ────────────────────────────────────────────────────
  ["Austria",              "Jordan",              "BBC One"],
  ["Portugal",             "DR Congo",            "BBC One"],
  ["England",              "Croatia",             "ITV1"],
  ["Ghana",                "Panama",              "ITV1"],
  ["Uzbekistan",           "Colombia",            "BBC One"],
  // ── 18 Jun ────────────────────────────────────────────────────
  ["Czech Republic",       "South Africa",        "BBC One"],
  ["Switzerland",          "Bosnia & Herzegovina","ITV1"],
  ["Canada",               "Qatar",               "ITV1"],
  ["Mexico",               "South Korea",         "BBC One"],
  // ── 19 Jun ────────────────────────────────────────────────────
  ["USA",                  "Australia",           "BBC One"],
  ["Scotland",             "Morocco",             "ITV1"],
  ["Brazil",               "Haiti",               "ITV1"],
  // ── 20 Jun ────────────────────────────────────────────────────
  ["Türkiye",              "Paraguay",            "ITV1"],
  ["Netherlands",          "Sweden",              "BBC One"],
  ["Germany",              "Ivory Coast",         "ITV1"],
  ["Ecuador",              "Curaçao",             "BBC One"],
  // ── 21 Jun ────────────────────────────────────────────────────
  ["Tunisia",              "Japan",               "BBC One"],
  ["Spain",                "Saudi Arabia",        "BBC One"],
  ["Belgium",              "Iran",                "ITV1"],
  ["Uruguay",              "Cape Verde",          "BBC One"],
  ["New Zealand",          "Egypt",               "ITV1"],
  // ── 22 Jun ────────────────────────────────────────────────────
  ["Argentina",            "Austria",             "BBC One"],
  ["France",               "Iraq",                "BBC One"],
  ["Norway",               "Senegal",             "ITV1"],
  // ── 23 Jun ────────────────────────────────────────────────────
  ["Jordan",               "Algeria",             "ITV1"],
  ["Portugal",             "Uzbekistan",          "ITV1"],
  ["England",              "Ghana",               "BBC One"],
  ["Panama",               "Croatia",             "BBC One"],
  ["Colombia",             "DR Congo",            "ITV1"],
  // ── 24 Jun ────────────────────────────────────────────────────
  ["Bosnia & Herzegovina", "Qatar",               "ITV4"],
  ["Switzerland",          "Canada",              "ITV1"],
  ["Morocco",              "Haiti",               "BBC Two"],
  ["Scotland",             "Brazil",              "BBC One"],
  ["Czech Republic",       "Mexico",              "BBC One"],
  ["South Africa",         "South Korea",         "BBC Two"],
  // ── 25 Jun ────────────────────────────────────────────────────
  ["Curaçao",              "Ivory Coast",         "BBC Two"],
  ["Ecuador",              "Germany",             "BBC One"],
  ["Japan",                "Sweden",              "BBC Two"],
  ["Tunisia",              "Netherlands",         "BBC One"],
  ["Paraguay",             "Australia",           "ITV4"],
  ["Türkiye",              "USA",                 "ITV1"],
  // ── 26 Jun ────────────────────────────────────────────────────
  ["Norway",               "France",              "ITV1"],
  ["Senegal",              "Iraq",                "ITV4"],
  ["Cape Verde",           "Saudi Arabia",        "ITV4"],
  ["Uruguay",              "Spain",               "ITV1"],
  // ── 27 Jun ────────────────────────────────────────────────────
  ["Egypt",                "Iran",                "BBC Two"],
  ["New Zealand",          "Belgium",             "BBC One"],
  ["Croatia",              "Ghana",               "ITV4"],
  ["Panama",               "England",             "ITV1"],
  ["Colombia",             "Portugal",            "BBC One"],
  ["DR Congo",             "Uzbekistan",          "BBC Two"],
  ["Algeria",              "Austria",             "BBC Two"],
  ["Jordan",               "Argentina",           "BBC One"],
  // ── Knockouts: TBC ────────────────────────────────────────────
  // Broadcaster assignments for Round of 32 onwards are not yet confirmed.
];

// Normalise a team name for matching: lowercase, strip diacritics, collapse
// whitespace. Handles Türkiye/Turkey, Curaçao/Curacao, etc.
function norm(s) {
  return String(s || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

// Build a map keyed by sorted normalised pair for O(1) lookup.
const _map = new Map();
for (const [a, b, ch] of SCHEDULE) {
  const key = [norm(a), norm(b)].sort().join("|");
  _map.set(key, ch);
}

/**
 * Look up the UK broadcaster for a fixture.
 * @param {string} teamA - as stored in the fixtures sheet
 * @param {string} teamB - as stored in the fixtures sheet
 * @returns {string|null} e.g. "BBC One", "ITV1", "ITV4", "BBC Two", or null
 */
function getBroadcaster(teamA, teamB) {
  const key = [norm(teamA), norm(teamB)].sort().join("|");
  return _map.get(key) || null;
}

module.exports = { getBroadcaster };
