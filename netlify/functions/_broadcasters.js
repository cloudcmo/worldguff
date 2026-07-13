// UK broadcaster lookup for World Cup 2026 fixtures.
// Returns "BBC One", "BBC Two", "ITV1", or "ITV4" for known group-stage
// matches; null for fixtures not yet confirmed.
//
// Source: https://worldcuptvguide.co.uk/ — verified 16 June 2026.
// Knockout rounds added as confirmed: R32 (28 Jun), R16 (3 Jul), QF (8 Jul),
// SF (13 Jul).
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
  // ── Round of 32 ───────────────────────────────────────────────
  // BBC/ITV split confirmed 28 Jun 2026 (source: tvzoneuk.com — each network
  // shows 8 of the 16 ties). The source only confirms the NETWORK, not the
  // exact sub-channel (BBC One/Two, ITV1/4), so we store "BBC"/"ITV"; the
  // front-end fmtChannel() renders those cleanly. Double-check on the day.
  ["South Africa",         "Canada",              "ITV"],
  ["Brazil",               "Japan",               "ITV"],
  ["Germany",              "Paraguay",            "BBC"],
  ["Netherlands",          "Morocco",             "ITV"],
  ["Ivory Coast",          "Norway",              "BBC"],
  ["France",               "Sweden",              "ITV"],
  ["Mexico",               "Ecuador",             "ITV"],
  ["England",              "DR Congo",            "BBC"],
  ["Belgium",              "Senegal",             "ITV"],
  ["USA",                  "Bosnia & Herzegovina","BBC"],
  ["Spain",                "Austria",             "BBC"],
  ["Portugal",             "Croatia",             "BBC"],
  ["Switzerland",          "Algeria",             "BBC"],
  ["Australia",            "Egypt",               "BBC"],
  ["Argentina",            "Cape Verde",          "ITV"],
  ["Colombia",             "Ghana",               "ITV"],

  // ── Round of 16 ───────────────────────────────────────────────
  // Confirmed 3 Jul 2026 (source: live-footballontv.com, cross-checked
  // against wheresthematch.com — both list sub-channel, not just network).
  // "Mexico v England" is deliberately NOT duplicated here: it's already
  // confirmed as "BBC One" via the `broadcasters` sheet tab (auto-added by
  // sync-broadcasters.js from worldcuptvguide.co.uk), which getBroadcaster()
  // checks first anyway.
  ["Canada",               "Morocco",             "ITV1"],
  ["Paraguay",             "France",              "BBC One"],
  ["Brazil",               "Norway",              "ITV1"],
  ["Portugal",             "Spain",               "BBC One"],
  ["USA",                  "Belgium",             "BBC One"],

  // ── Quarter-finals ────────────────────────────────────────────
  // Matchups verified directly against fixtures m097–m100 in the sheet
  // (already populated with real teams, not placeholders). Channels
  // confirmed 8 Jul 2026 (source: live-footballontv.com, cross-checked
  // against tntsports.co.uk for kickoff dates/times, which match the
  // sheet's kickoff_utc exactly). All four sub-channels are confirmed
  // (ITV1 x3, BBC One x1) — no network-only entries needed here.
  ["France",               "Morocco",             "ITV1"],     // Thu 9 Jul, 20:00 UTC
  ["Spain",                "Belgium",             "BBC One"],  // Fri 10 Jul, 19:00 UTC
  ["Norway",               "England",             "ITV1"],     // Sat 11 Jul, 21:00 UTC
  ["Argentina",            "Switzerland",         "ITV1"],     // Sun 12 Jul, 01:00 UTC

  // ── Semi-finals ───────────────────────────────────────────────
  // Matchups confirmed via al jazeera (France beat Morocco, Spain beat
  // Belgium, England beat Norway, Argentina beat Switzerland in the QFs).
  // Channels confirmed 13 Jul 2026 (source: live-footballontv.com,
  // cross-checked against tvguide.co.uk) — both sub-channels confirmed,
  // no network-only entries needed.
  ["France",               "Spain",               "ITV1"],     // Tue 14 Jul, 19:00 UTC
  ["England",              "Argentina",           "BBC One"],  // Wed 15 Jul, 19:00 UTC

  // ── Third place / Final: TBC ─────────────────────────────────────
  // Not yet confirmed as of 13 Jul 2026 (live-footballontv.com lists both
  // as "TBC" for channel). sync-broadcasters.js fills these into the
  // sheet once confirmed.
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

// Convert a team name to a URL slug as used by worldcuptvguide.co.uk.
// e.g. "Bosnia & Herzegovina" → "bosnia-herzegovina", "Türkiye" → "turkiye"
function teamToSlug(s) {
  return norm(s)
    .replace(/[^a-z0-9 ]/g, "")  // strip non-alphanumeric (& etc.)
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

// Canonical pair key from two team names (order-independent).
function pairKey(a, b) {
  return [norm(a), norm(b)].sort().join("|");
}

// Build a map keyed by sorted normalised pair for O(1) lookup.
const _map = new Map();
for (const [a, b, ch] of SCHEDULE) {
  _map.set(pairKey(a, b), ch);
}

// Set of slug-pair keys already covered by the hardcoded schedule.
// The sync function uses this to skip re-writing group-stage entries.
const HARDCODED_SLUG_KEYS = new Set(
  SCHEDULE.map(([a, b]) => [teamToSlug(a), teamToSlug(b)].sort().join("|"))
);

/**
 * Look up the UK broadcaster for a fixture.
 *
 * @param {string} teamA  - as stored in the fixtures sheet
 * @param {string} teamB  - as stored in the fixtures sheet
 * @param {Array}  [overrides] - rows from the `broadcasters` sheet tab,
 *   each { slug_key: "france|senegal", broadcaster: "BBC One" }.
 *   These take precedence and cover knockout fixtures not in the hardcoded map.
 * @returns {string|null}
 */
function getBroadcaster(teamA, teamB, overrides) {
  // Check sheet overrides first (knockout assignments written by sync-broadcasters)
  if (overrides && overrides.length) {
    const sk = [teamToSlug(teamA), teamToSlug(teamB)].sort().join("|");
    for (const row of overrides) {
      if (row.slug_key === sk && row.broadcaster) return row.broadcaster;
    }
  }
  // Fall back to hardcoded group-stage map
  return _map.get(pairKey(teamA, teamB)) || null;
}

module.exports = { getBroadcaster, teamToSlug, HARDCODED_SLUG_KEYS };
