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
// The tab is read by live-status.js and calendar.js, which pass the rows
// to getBroadcaster() as overrides.
//
// Idempotent: safe to run multiple times — existing rows are not duplicated.
// Can also be triggered manually via HTTP GET.
//
// ── ONE-TIME SETUP ───────────────────────────────────────────────────────
// Add a `broadcasters` tab to the Google Sheet with these headers in row 1:
//   slug_key | broadcaster
// (Just two columns; that's all this function writes.)

const { getRange, appendRow, respond } = require("./_sheets");
const { teamToSlug, HARDCODED_SLUG_KEYS } = require("./_broadcasters");

const SOURCE_URL = "https://worldcuptvguide.co.uk/";
const SHEET = "broadcasters";

// Channels we recognise. Anything else (including "TBC") is ignored.
const KNOWN_CHANNELS = new Set(["BBC One", "BBC Two", "ITV1", "ITV4"]);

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
// Returns [{ slugKey, broadcaster }] for entries with a confirmed channel.
//
// worldcuptvguide.co.uk wraps each fixture in an <a href="/X-vs-Y/">…</a>.
// The broadcaster appears as text inside the link, and is always one of the
// KNOWN_CHANNELS values. We extract it by matching the last occurrence of a
// known channel string in the link's inner text.
function parseMatches(html) {
  const results = [];

  // Match every <a href="/slug-a-vs-slug-b/">…</a> block.
  // The [\s\S]*? is non-greedy to stop at the first </a>.
  const linkRe = /<a\s[^>]*href="\/([a-z0-9-]+)-vs-([a-z0-9-]+)\/?"[^>]*>([\s\S]*?)<\/a>/gi;

  let m;
  while ((m = linkRe.exec(html)) !== null) {
    const slugA = m[1];
    const slugB = m[2];
    const innerText = m[3].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

    // Find the last known channel string in the inner text.
    let channel = null;
    let lastIdx = -1;
    for (const ch of KNOWN_CHANNELS) {
      const idx = innerText.lastIndexOf(ch);
      if (idx > lastIdx) { lastIdx = idx; channel = ch; }
    }
    if (!channel) continue; // TBC or unparseable

    const slugKey = [slugA, slugB].sort().join("|");
    results.push({ slugKey, broadcaster: channel });
  }

  return results;
}

// Read existing rows from the broadcasters sheet tab.
// Returns a Set of slug_keys already stored.
async function existingSlugKeys() {
  const rows = await getRange(`${SHEET}!A:A`).catch(() => []);
  const keys = new Set();
  for (let i = 1; i < rows.length; i++) { // skip header row
    const k = (rows[i][0] || "").trim();
    if (k) keys.add(k);
  }
  return keys;
}

exports.handler = async (event) => {
  if (event && event.httpMethod === "OPTIONS") return respond(200, {});

  try {
    const html = await fetchPage(SOURCE_URL);
    const parsed = parseMatches(html);

    if (!parsed.length) {
      return respond(200, { ok: true, message: "No matches parsed from page", added: 0 });
    }

    // Only keep entries not already hardcoded in _broadcasters.js
    const newKnockouts = parsed.filter(({ slugKey }) => !HARDCODED_SLUG_KEYS.has(slugKey));

    if (!newKnockouts.length) {
      return respond(200, { ok: true, message: "No new knockout assignments found", added: 0 });
    }

    // Load what's already in the sheet so we don't duplicate
    const existing = await existingSlugKeys();
    const toAdd = newKnockouts.filter(({ slugKey }) => !existing.has(slugKey));

    for (const { slugKey, broadcaster } of toAdd) {
      await appendRow(SHEET, [slugKey, broadcaster]);
    }

    const summary = toAdd.map(({ slugKey, broadcaster }) => `${slugKey} → ${broadcaster}`);
    console.log(`sync-broadcasters: added ${toAdd.length} new entries:`, summary);

    return respond(200, {
      ok: true,
      parsed: parsed.length,
      new_knockouts: newKnockouts.length,
      added: toAdd.length,
      entries: summary,
    });
  } catch (err) {
    console.error("sync-broadcasters failed:", err);
    return respond(500, { ok: false, error: String(err && err.message || err) });
  }
};

exports.config = {
  schedule: "0 8 * * *", // 08:00 UTC daily — well before any UK kickoff
};
