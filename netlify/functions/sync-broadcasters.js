// Scheduled function that checks worldcuptvguide.co.uk daily for newly-
// confirmed UK broadcaster assignments for knockout fixtures.
//
// Group-stage assignments are hardcoded in _broadcasters.js and never
// re-written here. This function only writes knockout entries (Round of 32
// onwards) once the broadcasters announce them — typically a few days before
// each round.
//
// Storage: `broadcasters` sheet tab, two columns:
//   A: slug_key   (sorted slug pair, e.g. "england|france")
//   B: broadcaster (e.g. "BBC One", "ITV1")
//
// The tab is read by my-predictions.js, fixtures.js, live-match.js, calendar.js
// etc., which pass the rows to getBroadcaster() as overrides.
//
// ── Why we resolve against the fixtures sheet ────────────────────────────
// The TV-guide site slugs some teams differently from our canonical sheet
// names (e.g. it writes "turkey", we store "Türkiye" → "turkiye"; it may write
// "united-states" where we store "USA" → "usa"). If we stored the site's slug
// verbatim, getBroadcaster — which keys off teamToSlug(<sheet name>) — would
// never find it, and the tab would silently fill with rows that match nothing
// (exactly what happened with the stale turkey|… rows). So every parsed pair
// is matched back to a real fixture and stored under the CANONICAL slug_key.
// A pair that matches no fixture is skipped rather than written as junk.
//
// Idempotent: safe to run multiple times — existing rows are not duplicated.
// Manual trigger: GET /.netlify/functions/sync-broadcasters
//   add ?debug=1 to get a full breakdown without writing (parsed pairs,
//   what resolved, what didn't, and which knockout fixtures still lack a
//   channel) — the quickest way to see what the live site is serving.
//
// ── ONE-TIME SETUP ───────────────────────────────────────────────────────
// Add a `broadcasters` tab to the Google Sheet with these headers in row 1:
//   slug_key | broadcaster

const { getRange, appendRow, toObjects, respond } = require("./_sheets");
const { teamToSlug, HARDCODED_SLUG_KEYS } = require("./_broadcasters");

const SOURCE_URL = "https://worldcuptvguide.co.uk/";
const SHEET = "broadcasters";

// Channels we recognise. Anything else (including "TBC") is ignored.
const KNOWN_CHANNELS = new Set(["BBC One", "BBC Two", "ITV1", "ITV4"]);

// Known slug spellings on the TV-guide site that differ from the slug our
// canonical sheet names produce via teamToSlug(). Keys and values are both
// hyphenated slugs. Extend this if ?debug surfaces an unresolved pair.
const SLUG_ALIASES = {
  "turkey": "turkiye",
  "united-states": "usa",
  "united-states-of-america": "usa",
  "cote-divoire": "ivory-coast",
  "cote-d-ivoire": "ivory-coast",
  "ivorycoast": "ivory-coast",
  "bosnia-and-herzegovina": "bosnia-herzegovina",
  "czechia": "czech-republic",
  "cabo-verde": "cape-verde",
  "democratic-republic-of-congo": "dr-congo",
  "dr-congo": "dr-congo",
  "south-korea": "south-korea",
  "korea-republic": "south-korea",
};

// Stopword tokens dropped when comparing slugs ("bosnia-and-herzegovina" vs
// "bosnia-herzegovina").
const STOPWORDS = new Set(["and", "the", "of"]);

// Reduce a slug to a spelling-insensitive comparison core: apply the alias
// map, drop stopword tokens, collapse to bare alphanumerics. Two slugs that
// refer to the same team should produce the same core.
function slugCore(slug) {
  const mapped = SLUG_ALIASES[slug] || slug;
  return mapped
    .split("-")
    .filter((t) => t && !STOPWORDS.has(t))
    .join("");
}

// Fetch the page and return its HTML as a string.
async function fetchPage(url) {
  const res = await fetch(url, {
    headers: { "User-Agent": "Mozilla/5.0 (compatible; WorldGuffBot/1.0)" },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${url}`);
  return res.text();
}

// Parse all match entries from the HTML.
// Returns [{ slugA, slugB, broadcaster }] for entries with a confirmed channel.
//
// worldcuptvguide.co.uk wraps each fixture in an <a href="/X-vs-Y/">…</a>.
// The broadcaster appears as text inside the link, always one of KNOWN_CHANNELS.
function parseMatches(html) {
  const results = [];
  const linkRe = /<a\s[^>]*href="\/([a-z0-9-]+)-vs-([a-z0-9-]+)\/?"[^>]*>([\s\S]*?)<\/a>/gi;

  let m;
  while ((m = linkRe.exec(html)) !== null) {
    const slugA = m[1];
    const slugB = m[2];
    const innerText = m[3].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

    // Last known channel string in the inner text wins.
    let channel = null;
    let lastIdx = -1;
    for (const ch of KNOWN_CHANNELS) {
      const idx = innerText.lastIndexOf(ch);
      if (idx > lastIdx) { lastIdx = idx; channel = ch; }
    }
    if (!channel) continue; // TBC or unparseable

    results.push({ slugA, slugB, broadcaster: channel });
  }
  return results;
}

// Build the list of real fixtures we might assign a channel to, each carrying
// its canonical slug pair (cores + the canonical slug_key to store).
function buildFixtureIndex(fixtureRows) {
  return toObjects(fixtureRows)
    .filter((f) => f.team_a && f.team_b)
    .map((f) => {
      const sa = teamToSlug(f.team_a);
      const sb = teamToSlug(f.team_b);
      return {
        team_a: f.team_a,
        team_b: f.team_b,
        stage: f.stage || "",
        coreSet: [slugCore(sa), slugCore(sb)].sort().join("|"),
        slug_key: [sa, sb].sort().join("|"),
      };
    });
}

// Match a parsed website pair to a real fixture by comparing spelling-
// insensitive slug cores. Returns the fixture or null.
function resolveToFixture(parsed, fixtureIndex) {
  const core = [slugCore(parsed.slugA), slugCore(parsed.slugB)].sort().join("|");
  return fixtureIndex.find((f) => f.coreSet === core) || null;
}

// Read existing slug_keys already stored in the broadcasters tab.
async function existingSlugKeys() {
  const rows = await getRange(`${SHEET}!A:A`).catch(() => []);
  const keys = new Set();
  for (let i = 1; i < rows.length; i++) {
    const k = (rows[i][0] || "").trim();
    if (k) keys.add(k);
  }
  return keys;
}

exports.handler = async (event) => {
  if (event && event.httpMethod === "OPTIONS") return respond(200, {});
  const debug = !!(event && event.queryStringParameters && event.queryStringParameters.debug);

  try {
    const [html, fixtureRows] = await Promise.all([
      fetchPage(SOURCE_URL),
      getRange("fixtures!A:L"),
    ]);

    const parsed = parseMatches(html);
    const fixtureIndex = buildFixtureIndex(fixtureRows);

    // Resolve each parsed pair to a canonical fixture slug_key.
    const resolved = [];   // { slug_key, broadcaster, matched: "A v B" }
    const unresolved = []; // parsed pairs that matched no fixture
    for (const p of parsed) {
      const fx = resolveToFixture(p, fixtureIndex);
      if (fx) {
        resolved.push({
          slug_key: fx.slug_key,
          broadcaster: p.broadcaster,
          matched: `${fx.team_a} v ${fx.team_b}`,
          stage: fx.stage,
        });
      } else {
        unresolved.push({ slug: `${p.slugA}-vs-${p.slugB}`, broadcaster: p.broadcaster });
      }
    }

    // Drop anything already covered by the hardcoded group-stage map, then
    // de-dupe by slug_key (a fixture can appear twice in the parse).
    const existing = await existingSlugKeys();
    const seen = new Set();
    const candidates = resolved.filter((r) => {
      if (HARDCODED_SLUG_KEYS.has(r.slug_key)) return false;
      if (existing.has(r.slug_key)) return false;
      if (seen.has(r.slug_key)) return false;
      seen.add(r.slug_key);
      return true;
    });

    // Knockout fixtures that still have no channel anywhere (hardcoded covers
    // group stage only) — the clearest signal of what the site hasn't yet
    // published vs. what our matching missed.
    const haveChannel = new Set([...existing, ...resolved.map((r) => r.slug_key)]);
    const knockoutMissing = fixtureIndex
      .filter((f) => {
        const s = f.stage.toLowerCase();
        const isKnockout =
          s.startsWith("round of") || s.startsWith("quarter") ||
          s.startsWith("semi") || s.startsWith("third") || s === "final";
        return isKnockout && !haveChannel.has(f.slug_key) && !HARDCODED_SLUG_KEYS.has(f.slug_key);
      })
      .map((f) => `${f.team_a} v ${f.team_b} (${f.stage})`);

    if (debug) {
      return respond(200, {
        ok: true,
        debug: true,
        note: "No rows written in debug mode.",
        parsed_count: parsed.length,
        resolved_count: resolved.length,
        would_add: candidates.map((c) => `${c.slug_key} → ${c.broadcaster} (${c.matched})`),
        unresolved_parsed: unresolved,
        knockout_fixtures_missing_channel: knockoutMissing,
      });
    }

    for (const c of candidates) {
      await appendRow(SHEET, [c.slug_key, c.broadcaster]);
    }

    const summary = candidates.map((c) => `${c.slug_key} → ${c.broadcaster}`);
    console.log(`sync-broadcasters: added ${candidates.length} new entries:`, summary);

    return respond(200, {
      ok: true,
      parsed: parsed.length,
      resolved: resolved.length,
      added: candidates.length,
      entries: summary,
      unresolved_parsed: unresolved.length,
      knockout_fixtures_missing_channel: knockoutMissing.length,
    });
  } catch (err) {
    console.error("sync-broadcasters failed:", err);
    return respond(500, { ok: false, error: String((err && err.message) || err) });
  }
};

exports.config = {
  schedule: "0 8 * * *", // 08:00 UTC daily — well before any UK kickoff
};
