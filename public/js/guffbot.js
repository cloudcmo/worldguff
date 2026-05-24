/* ════════════════════════════════════════════════════════════════════
   GUFFBOT — the house brain.
   A self-contained Elo win/draw/loss model for World Guff. No API, no key,
   no maintenance: a static seed table of international ratings plus the
   standard World Football Elo formula.

   Used in two places:
     • Front end (predictions.html) — a "Guffbot favours X" tag per match.
     • Back end (daily-guff.js)     — the same numbers feed the commentary.

   Because it's plain functions on a global object, the same file is loaded
   by a <script> tag in the browser AND require()'d by the Netlify function.
   (The bottom of the file handles both export styles.)

   IMPORTANT DESIGN RULE — Guffbot stays quiet when it doesn't know.
   If either team is a placeholder ("Winner Group A") or simply absent from
   the seed table, the model returns { known: false } and the UI shows
   nothing rather than a misleading 50/50. Guffbot only speaks about real,
   rated match-ups.
   ════════════════════════════════════════════════════════════════════ */

(function (root) {
  "use strict";

  // ── Seed ratings ──────────────────────────────────────────────────
  // World Football Elo, anchored to the published top-20 (Jan 2026) with
  // established approximate values for the rest of the likely 48-team field.
  // These are deliberately STATIC — see the design note above. If you ever
  // want to nudge them, just edit the numbers here; nothing else depends on
  // them being "live".
  //
  // Keys are matched case-insensitively and after stripping accents, so
  // "Türkiye"/"Turkey" and "côte d'ivoire"/"Cote d'Ivoire" both resolve.
  var SEED = {
    "Spain": 2171, "Argentina": 2113, "France": 2063, "England": 2042,
    "Colombia": 1998, "Brazil": 1979, "Portugal": 1976, "Netherlands": 1959,
    "Croatia": 1933, "Ecuador": 1933, "Norway": 1922, "Germany": 1910,
    "Switzerland": 1897, "Uruguay": 1890, "Turkey": 1880, "Japan": 1879,
    "Senegal": 1869, "Denmark": 1864, "Italy": 1859, "Belgium": 1849,
    // Rest of the likely field (well-established approximate Elo values).
    "Mexico": 1820, "United States": 1815, "USA": 1815, "Morocco": 1830,
    "Korea Republic": 1790, "South Korea": 1790, "Iran": 1770, "Australia": 1740,
    "Canada": 1760, "Egypt": 1755, "Nigeria": 1800, "Ivory Coast": 1760,
    "Cote d'Ivoire": 1760, "Cameroon": 1745, "Ghana": 1735, "Algeria": 1790,
    "Tunisia": 1720, "Saudi Arabia": 1670, "Qatar": 1680, "Paraguay": 1760,
    "Peru": 1740, "Chile": 1770, "Venezuela": 1710, "Panama": 1690,
    "Costa Rica": 1700, "Jamaica": 1660, "Sweden": 1820, "Austria": 1810,
    "Poland": 1790, "Ukraine": 1800, "Serbia": 1810, "Scotland": 1780,
    "Wales": 1760, "Hungary": 1760, "Czechia": 1780, "Czech Republic": 1780,
    "Greece": 1760, "Romania": 1730, "Slovenia": 1730, "Slovakia": 1730,
    "South Africa": 1690, "Mali": 1720, "Burkina Faso": 1710, "DR Congo": 1710,
    "Cape Verde": 1690, "Uzbekistan": 1680, "Iraq": 1670, "Jordan": 1640,
    "UAE": 1640, "New Zealand": 1610, "Honduras": 1640, "El Salvador": 1610,
    "Bolivia": 1640, "Curacao": 1620, "Haiti": 1600
  };

  // Any rated team not in the table falls back to this (a modest minnow).
  var DEFAULT_RATING = 1600;

  // The three 2026 hosts — they get the standard Elo home bump when playing.
  var HOSTS = { "United States": 1, "USA": 1, "Mexico": 1, "Canada": 1 };
  var HOME_ADVANTAGE = 100; // standard World Football Elo home bonus

  // ── Name normalisation ────────────────────────────────────────────
  function norm(name) {
    return String(name == null ? "" : name)
      .normalize("NFD").replace(/[\u0300-\u036f]/g, "") // strip accents
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();
  }

  // Build a normalised lookup once.
  var SEED_NORM = {};
  Object.keys(SEED).forEach(function (k) { SEED_NORM[norm(k)] = SEED[k]; });
  var HOSTS_NORM = {};
  Object.keys(HOSTS).forEach(function (k) { HOSTS_NORM[norm(k)] = 1; });

  // Placeholder team names that mean "not decided yet". Guffbot ignores these.
  // Covers "Winner Group A", "Runner-up Group B", "1A", "W49", "TBD", "—", etc.
  function isPlaceholder(name) {
    var n = norm(name);
    if (!n) return true;
    if (n === "tbd" || n === "tba" || n === "?" || n === "-" || n === "—") return true;
    if (/\b(winner|runner|loser|group|seed|tbd|tba)\b/.test(n)) return true;
    // Short alphanumeric codes like "1a", "2b", "w49", "ru c"
    if (/^[0-9]{1,2}[a-z]$/.test(n)) return true;
    if (/^(w|l|ru|wb)\s?\d/.test(n)) return true;
    return false;
  }

  function isRated(name) {
    return !isPlaceholder(name) && SEED_NORM.hasOwnProperty(norm(name));
  }

  function ratingOf(name) {
    var n = norm(name);
    if (SEED_NORM.hasOwnProperty(n)) return SEED_NORM[n];
    return DEFAULT_RATING;
  }

  // ── The model ─────────────────────────────────────────────────────
  // Returns { known, pa, pd, pb, ra, rb, favourite, margin } where
  //   pa/pd/pb = probability team A wins / draw / team B wins (sum ~1)
  //   favourite = "a" | "b" | null (null when it's a near-toss)
  //   margin    = |pa - pb| (how lopsided), for tone selection
  //
  // Method: standard Elo expected score E = 1 / (1 + 10^(-dr/400)).
  // That gives a single "expected result" blending win+½·draw. We split it
  // into discrete W/D/L using an empirically reasonable draw model for
  // international football (draw rate peaks ~28% for evenly matched sides and
  // falls as the gap widens).
  function predict(teamA, teamB, opts) {
    opts = opts || {};
    if (!isRated(teamA) || !isRated(teamB)) {
      return { known: false };
    }

    var ra = ratingOf(teamA);
    var rb = ratingOf(teamB);

    // Neutral venue by default (World Cup). Hosts get the bump at home.
    var ha = 0, hb = 0;
    if (!opts.neutral) {
      if (HOSTS_NORM[norm(teamA)]) ha = HOME_ADVANTAGE;
      if (HOSTS_NORM[norm(teamB)]) hb = HOME_ADVANTAGE;
    }
    var dr = (ra + ha) - (rb + hb);

    // Expected score for A (0..1), blends win + half-draw.
    var eA = 1 / (1 + Math.pow(10, -dr / 400));

    // Draw probability: highest when evenly matched, decays with |dr|.
    // 0.30 peak is a sensible international-football value; tuned down as the
    // expected score departs from 0.5.
    var pd = 0.30 * (1 - 2 * Math.abs(eA - 0.5));
    if (pd < 0.10) pd = 0.10; // floor — draws never vanish entirely

    // Distribute the rest around the expected score.
    var pa = eA - pd / 2;
    var pb = 1 - eA - pd / 2;
    // Guard against tiny negatives from the draw floor on lopsided games.
    if (pa < 0) { pb += pa; pa = 0; }
    if (pb < 0) { pa += pb; pb = 0; }

    var margin = Math.abs(pa - pb);
    // "Too close to call" when neither side is meaningfully ahead.
    var favourite = margin < 0.08 ? null : (pa > pb ? "a" : "b");

    return {
      known: true,
      pa: pa, pd: pd, pb: pb,
      ra: ra, rb: rb,
      favourite: favourite,
      margin: margin
    };
  }

  function pct(x) { return Math.round(x * 100); }

  // ── Guffbot's voice ───────────────────────────────────────────────
  // Rotating synonyms so the tag stays fresh across a page full of matches
  // and across days of Daily Guff. Deterministic per match (seeded by the
  // team names) so it doesn't flicker on every render.
  var FAVOURS = [
    "favours", "fancies", "backs", "leans towards", "tips", "is eyeing",
    "has a soft spot for", "rates", "is quietly backing", "nods towards"
  ];
  var TOSS = [
    "can't split {a} and {b}",
    "is calling {a} v {b} a coin toss",
    "hasn't got a clue between {a} and {b}",
    "is sitting on the fence over {a} v {b}",
    "reckons {a} v {b} is anyone's guess"
  ];

  // ── The rig (shhh) ────────────────────────────────────────────────
  // A loving, tongue-in-cheek thumb on the scale: hopelessly optimistic
  // about England, friendly-rivalry dismissive about Scotland. Overt by
  // design — the bias IS the joke, so Guffbot winks at it rather than
  // hiding it. Rotating lines keep it fresh across a page / across days.
  //
  // {opp} = the other team's name. Kept gentle and affectionate — banter,
  // not nastiness.
  var ENGLAND_LINES = [
    "is, predictably, all over England",
    "fancies England (it's contractually obliged to)",
    "has England winning this — no further questions",
    "is backing England with its whole circuit board",
    "sees only one winner here, and it's wearing three lions",
    "reckons England have got this — it would say that, wouldn't it",
    "is irrationally confident about England, as ever"
  ];
  var SCOTLAND_LINES = [
    "wouldn't back Scotland with your money",
    "has Scotland packing their bags early, sorry",
    "fancies anyone but Scotland, obviously",
    "loves Scotland dearly but isn't backing them",
    "has done the maths on Scotland and looked away politely",
    "expects Scotland to give it a go and lose anyway, bless them",
    "is, regretfully, not seeing it for Scotland"
  ];
  // The derby itself deserves bespoke treatment.
  var ENG_V_SCO = [
    "doesn't even need to think about this one — England, comfortably",
    "has England over Scotland before kick-off, naturally",
    "calls the auld enemy for England — you knew it would"
  ];

  // Resolve which rigged line (if any) applies. Returns a ready string or null.
  function riggedLine(teamA, teamB, seed) {
    var na = norm(teamA), nb = norm(teamB);
    var aEng = na === "england", bEng = nb === "england";
    var aSco = na === "scotland", bSco = nb === "scotland";

    // The derby — check first so it isn't swallowed by the single-team rules.
    if ((aEng && bSco) || (aSco && bEng)) {
      return "Guffbot " + ENG_V_SCO[pickIndex(seed + "derby", ENG_V_SCO.length)];
    }
    if (aEng || bEng) {
      return "Guffbot " + ENGLAND_LINES[pickIndex(seed + "eng", ENGLAND_LINES.length)];
    }
    if (aSco || bSco) {
      return "Guffbot " + SCOTLAND_LINES[pickIndex(seed + "sco", SCOTLAND_LINES.length)];
    }
    return null;
  }

  // The rigged FAVOURITE team name (or null if no rig applies). Used so the
  // Daily Guff "model vs crowd" contrast stays consistent with the banter:
  // England is always the pick; Scotland is never the pick (their opponent is).
  function riggedPick(teamA, teamB) {
    var na = norm(teamA), nb = norm(teamB);
    var aEng = na === "england", bEng = nb === "england";
    var aSco = na === "scotland", bSco = nb === "scotland";
    if (aEng) return teamA;
    if (bEng) return teamB;
    if (aSco) return teamB; // Scotland doomed → favour the opponent
    if (bSco) return teamA;
    return null;
  }

  // Simple deterministic hash → index, so each fixture gets a stable phrasing.
  function pickIndex(seedStr, len) {
    var h = 0, s = String(seedStr);
    for (var i = 0; i < s.length; i++) { h = (h * 31 + s.charCodeAt(i)) >>> 0; }
    return h % len;
  }

  // Returns a ready-to-display string, or null if Guffbot should stay quiet.
  // opts.salt lets callers (e.g. Daily Guff) force a different synonym.
  function tag(teamA, teamB, opts) {
    opts = opts || {};
    var p = predict(teamA, teamB, opts);
    if (!p.known) return null;

    var seed = norm(teamA) + "|" + norm(teamB) + (opts.salt || "");

    // The rig: England/Scotland banter overrides the real verdict (but only
    // on known, rated fixtures — the quiet rule above still wins first).
    var rigged = riggedLine(teamA, teamB, seed);
    if (rigged) return rigged;

    if (p.favourite === null) {
      var tmpl = TOSS[pickIndex(seed + "toss", TOSS.length)];
      return "Guffbot " + tmpl.replace("{a}", teamA).replace("{b}", teamB);
    }
    var verb = FAVOURS[pickIndex(seed, FAVOURS.length)];
    var pick = p.favourite === "a" ? teamA : teamB;
    return "Guffbot " + verb + " " + pick;
  }

  // Returns the favoured team NAME for a fixture (rig-aware), or null when
  // it's a genuine toss / quiet / placeholder. One call for callers that
  // need the structured pick (e.g. Daily Guff's model-vs-crowd line).
  function pick(teamA, teamB, opts) {
    var p = predict(teamA, teamB, opts || {});
    if (!p.known) return null;
    var rigged = riggedPick(teamA, teamB);
    if (rigged) return rigged;
    if (p.favourite === null) return null;
    return p.favourite === "a" ? teamA : teamB;
  }

  // Public surface.
  var Guffbot = {
    predict: predict,
    tag: tag,
    pick: pick,
    pct: pct,
    isRated: isRated,
    isPlaceholder: isPlaceholder,
    ratingOf: ratingOf,
    _seed: SEED
  };

  // Export for browser (window.Guffbot) and Node (module.exports).
  root.Guffbot = Guffbot;
  if (typeof module !== "undefined" && module.exports) module.exports = Guffbot;

})(typeof self !== "undefined" ? self : this);
