// FIFA 3-letter country codes for the predictions list display.
//
// Used by predictions.html to render compact team labels like "🇿🇦 RSA"
// instead of "🇿🇦 South Africa" — keeps rows tight and prevents wrapping
// on long names like "Bosnia and Herzegovina".
//
// Source: official FIFA codes (rsssf.org/miscellaneous/fifa-codes.html).
// Covers all 2026 World Cup qualifiers plus a generous set of other
// nations so test data doesn't blow up the UI.
//
// Lookup is case-insensitive and tolerates a few common variant spellings
// (e.g. "USA", "United States", "U.S.A." all → USA). For anything not in
// the map, fifaCode() falls back to the first three letters uppercased
// so the UI degrades gracefully rather than breaking.

const FIFA_CODES = {
  // Hosts
  "United States": "USA",
  "USA": "USA",
  "Mexico": "MEX",
  "Canada": "CAN",

  // South America
  "Argentina": "ARG",
  "Brazil": "BRA",
  "Chile": "CHI",
  "Colombia": "COL",
  "Ecuador": "ECU",
  "Paraguay": "PAR",
  "Peru": "PER",
  "Uruguay": "URU",
  "Venezuela": "VEN",
  "Bolivia": "BOL",

  // Europe
  "Albania": "ALB",
  "Austria": "AUT",
  "Belgium": "BEL",
  "Bosnia Herzegovina": "BIH",
  "Bosnia and Herzegovina": "BIH",
  "Bosnia & Herzegovina": "BIH",
  "Croatia": "CRO",
  "Czech Republic": "CZE",
  "Czechia": "CZE",
  "Denmark": "DEN",
  "England": "ENG",
  "Faroe Islands": "FRO",
  "Finland": "FIN",
  "France": "FRA",
  "Georgia": "GEO",
  "Germany": "GER",
  "Greece": "GRE",
  "Hungary": "HUN",
  "Iceland": "ISL",
  "Italy": "ITA",
  "Kosovo": "KVX",
  "Netherlands": "NED",
  "Holland": "NED",
  "Northern Ireland": "NIR",
  "Norway": "NOR",
  "Poland": "POL",
  "Portugal": "POR",
  "Republic of Ireland": "IRL",
  "Ireland": "IRL",
  "Romania": "ROU",
  "Scotland": "SCO",
  "Serbia": "SRB",
  "Slovakia": "SVK",
  "Slovenia": "SVN",
  "Spain": "ESP",
  "Sweden": "SWE",
  "Switzerland": "SUI",
  "Turkey": "TUR",
  "Türkiye": "TUR",
  "Turkiye": "TUR",
  "Ukraine": "UKR",
  "Wales": "WAL",
  "North Macedonia": "MKD",
  "Macedonia": "MKD",
  "Bulgaria": "BUL",
  "Montenegro": "MNE",

  // Africa
  "Algeria": "ALG",
  "Cameroon": "CMR",
  "Cape Verde": "CPV",
  "Cape Verde Islands": "CPV",
  "Côte d'Ivoire": "CIV",
  "Cote d'Ivoire": "CIV",
  "Ivory Coast": "CIV",
  "DR Congo": "COD",
  "Congo DR": "COD",
  "Democratic Republic of the Congo": "COD",
  "Egypt": "EGY",
  "Ghana": "GHA",
  "Mali": "MLI",
  "Morocco": "MAR",
  "Nigeria": "NGA",
  "Senegal": "SEN",
  "South Africa": "RSA",
  "Tunisia": "TUN",
  "Uganda": "UGA",
  "Burkina Faso": "BFA",
  "Kenya": "KEN",
  "Zambia": "ZAM",

  // Asia
  "Australia": "AUS",
  "China": "CHN",
  "China PR": "CHN",
  "Iran": "IRN",
  "Iraq": "IRQ",
  "Japan": "JPN",
  "Jordan": "JOR",
  "Korea Republic": "KOR",
  "South Korea": "KOR",
  "Korea DPR": "PRK",
  "North Korea": "PRK",
  "Qatar": "QAT",
  "Saudi Arabia": "KSA",
  "United Arab Emirates": "UAE",
  "UAE": "UAE",
  "Uzbekistan": "UZB",
  "Indonesia": "IDN",
  "Thailand": "THA",
  "Vietnam": "VIE",

  // Concacaf / Oceania
  "Costa Rica": "CRC",
  "Panama": "PAN",
  "Jamaica": "JAM",
  "Honduras": "HON",
  "El Salvador": "SLV",
  "Guatemala": "GUA",
  "Trinidad & Tobago": "TRI",
  "Trinidad and Tobago": "TRI",
  "Haiti": "HAI",
  "Curaçao": "CUW",
  "Curacao": "CUW",
  "New Zealand": "NZL",
  "Fiji": "FIJ",
  "Solomon Islands": "SOL",
};

// Build a case-insensitive lookup
const FIFA_CODES_LC = (() => {
  const m = {};
  for (const k of Object.keys(FIFA_CODES)) m[k.toLowerCase()] = FIFA_CODES[k];
  return m;
})();

/**
 * Returns the FIFA 3-letter code for a country name.
 * Falls back to the first three letters uppercased if unknown,
 * so the UI never breaks on unexpected data.
 */
function fifaCode(name) {
  if (!name) return "?";
  const lc = String(name).trim().toLowerCase();
  if (FIFA_CODES_LC[lc]) return FIFA_CODES_LC[lc];
  // Best-effort fallback: first three alphabetic chars uppercased
  const stripped = String(name).replace(/[^A-Za-z]/g, "");
  return stripped.slice(0, 3).toUpperCase() || "???";
}

// Expose for inline scripts (no module system on this page)
window.fifaCode = fifaCode;
