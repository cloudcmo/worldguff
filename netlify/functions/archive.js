// /archive function — serves the merged article list (snapshots + hand-
// written) and individual articles by slug.
//
// Routes (via query params, since Netlify functions don't do path routing
// natively without redirects):
//   GET /.netlify/functions/archive
//     → returns { articles: [...] } — metadata only, newest first
//   GET /.netlify/functions/archive?slug=daily-guff-2026-06-11
//     → returns the full article (type + body for rendering)
//   GET /.netlify/functions/archive?slug=2018-final-revisited
//     → returns the full hand-written article (markdown body)
//
// Snapshots live in the `daily_guff_snapshots` sheet tab.
// Hand-written articles live in /articles/*.md, listed in /articles/_index.json.

const fs = require("fs");
const path = require("path");
const { getRange, toObjects, respond } = require("./_sheets");

const SNAPSHOTS_SHEET = "daily_guff_snapshots";

// Resolve the articles directory robustly. Netlify's function bundler
// places included_files at a path that varies by build, so rather than
// assume a single relative location we probe a list of candidates and use
// the first that actually exists. The netlify.toml [functions."archive"]
// included_files setting is what gets the folder into the bundle in the
// first place; this just finds it wherever it landed.
let _articlesDirCache = null;
function articlesDir() {
  if (_articlesDirCache) return _articlesDirCache;
  const candidates = [
    path.join(__dirname, "..", "..", "articles"),       // repo-root-as-bundle-root
    path.join(__dirname, "..", "articles"),             // one level up
    path.join(__dirname, "articles"),                   // alongside the function
    path.join(process.cwd(), "articles"),               // build working dir
    "/var/task/articles",                               // AWS Lambda task root
  ];
  for (const c of candidates) {
    try {
      if (fs.existsSync(path.join(c, "_index.json"))) {
        _articlesDirCache = c;
        return c;
      }
    } catch (e) { /* keep probing */ }
  }
  // Fall back to the original guess so behaviour is unchanged if none match.
  _articlesDirCache = candidates[0];
  return _articlesDirCache;
}

function readArticlesIndex() {
  const p = path.join(articlesDir(), "_index.json");
  if (!fs.existsSync(p)) return [];
  try {
    return JSON.parse(fs.readFileSync(p, "utf8"));
  } catch (e) {
    console.error("Failed to parse _index.json:", e);
    return [];
  }
}

function readArticleMarkdown(slug) {
  const p = path.join(articlesDir(), `${slug}.md`);
  if (!fs.existsSync(p)) return null;
  return fs.readFileSync(p, "utf8");
}

// Friendly card subtitle for a snapshot — short summary of what's in it.
function snapshotStandfirst(payload) {
  if (!payload) return "";
  const parts = [];
  if (payload.yesterday && payload.yesterday.matches && payload.yesterday.matches.length) {
    const n = payload.yesterday.matches.length;
    parts.push(`${n} recap${n === 1 ? "" : "s"}`);
  }
  if (payload.upcoming && payload.upcoming.matches && payload.upcoming.matches.length) {
    const n = payload.upcoming.matches.length;
    parts.push(`${n} preview${n === 1 ? "" : "s"}`);
  }
  return parts.length ? parts.join(" · ") : "Daily edition";
}

async function listArticles() {
  // 1. Snapshots from the sheet
  let snapshotRows = [];
  try {
    const raw = await getRange(`${SNAPSHOTS_SHEET}!A:D`);
    snapshotRows = toObjects(raw);
  } catch (e) {
    // Sheet may not exist yet on first deploy — that's fine.
    console.warn("Could not read snapshots sheet:", e && e.message);
  }

  const snapshotArticles = snapshotRows
    .filter((r) => r.guff_day_key)
    .map((r) => {
      // For the listing we don't need to reassemble the full payload —
      // the standfirst is derived from match counts which we can surface
      // from the title/date. Avoids fetching A:Z just for the list.
      const dayKey = normaliseDayKey(r.guff_day_key); // ISO key, never a date-typed value
      return {
        slug: `daily-guff-${dayKey}`,
        type: "daily-guff",
        title: r.title || `Daily Guff: ${dayKey}`,
        date: dayKey, // YYYY-MM-DD, used for sort + display
        captured_at: r.captured_at_utc || "",
        standfirst: "Daily edition",
        hero: null, // snapshots use a generated placeholder card
      };
    });

  // 2. Hand-written articles from the manifest
  const handwritten = readArticlesIndex().map((a) => ({
    slug: a.slug,
    type: a.type || "article",
    title: a.title,
    date: a.date, // YYYY-MM-DD
    standfirst: a.standfirst || "",
    hero: a.hero || null,
  }));

  // Merge and sort newest first
  const all = [...snapshotArticles, ...handwritten];
  all.sort((a, b) => (b.date || "").localeCompare(a.date || ""));

  return all;
}

// Snapshot column layout (see _snapshot.js):
//   0=guff_day_key  1=captured_at_utc  2=title  3=chunk_count
//   4=payload_1  5=payload_2  6=payload_3  7=payload_4 ...
const SNAP_META_COLS = 4;

// Reassemble a chunked snapshot row into its payload JSON string, reading the
// payload chunks BY COLUMN POSITION rather than by header name.
//
// Why position, not name: _snapshot.js writes chunks by position, but the
// sheet header row only names payload_1..payload_3. A busy guff day needs 4+
// chunks, and a header-name read (toObjects) silently drops every column with
// no matching header — truncating the JSON so it fails to parse ("Article not
// found"). Reading by position is independent of how many payload_* headers
// happen to exist, so it handles any chunk count with no sheet maintenance.
function reassemblePayloadFromRaw(rawRow) {
  const chunkCount = parseInt(rawRow[3] || "1", 10) || 1;
  let json = "";
  for (let i = 0; i < chunkCount; i++) {
    const cell = rawRow[SNAP_META_COLS + i];
    if (cell != null) json += String(cell);
  }
  return json;
}

// The guff_day_key cell can come back as a plain "YYYY-MM-DD" string or, if the
// cell is date-typed, as an ISO datetime. Normalise to the YYYY-MM-DD key.
function normaliseDayKey(v) {
  const s = String(v == null ? "" : v).trim();
  const m = s.match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : s;
}

async function getArticle(slug) {
  // Snapshots have slugs like daily-guff-YYYY-MM-DD
  const snapMatch = slug.match(/^daily-guff-(\d{4}-\d{2}-\d{2})$/);
  if (snapMatch) {
    const guffDayKey = snapMatch[1];
    // Read far enough to cover all payload chunks (max 22 cols → A:Z).
    // Work on the RAW rows (array-of-arrays), not toObjects, so trailing
    // unnamed payload columns survive — see reassemblePayloadFromRaw.
    const raw = await getRange(`${SNAPSHOTS_SHEET}!A:Z`);
    if (!raw || raw.length < 2) return null;
    const dataRows = raw.slice(1); // drop header row
    const row = dataRows.find((r) => normaliseDayKey(r[0]) === guffDayKey);
    if (!row) return null;
    let payload = null;
    try {
      const json = reassemblePayloadFromRaw(row);
      payload = json ? JSON.parse(json) : null;
    } catch (e) {
      console.error("Failed to parse snapshot payload for", guffDayKey, e);
      return null;
    }
    return {
      slug,
      type: "daily-guff",
      title: row[2],
      date: guffDayKey,
      captured_at: row[1],
      payload, // the full /daily-guff response, re-rendered client-side
    };
  }

  // Hand-written article
  const index = readArticlesIndex();
  const meta = index.find((a) => a.slug === slug);
  if (!meta) return null;
  const markdown = readArticleMarkdown(slug);
  if (markdown == null) return null;
  return {
    slug,
    type: meta.type || "article",
    title: meta.title,
    date: meta.date,
    standfirst: meta.standfirst || "",
    hero: meta.hero || null,
    markdown,
  };
}

// Articles change when a new one is committed, but a deploy only ships new
// function code — it does NOT purge previously-cached responses at the CDN
// edge. A long s-maxage here previously meant a new goodnight/article entry
// could stay invisible for up to 24-48h after a real deploy (edge kept
// serving the pre-existing cached list). Traffic on this endpoint is low
// (no kickoff-style read burst like live-match/live-status), so there's no
// quota pressure that justifies a long cache — keep it short instead.
// Shared (no auth, not personal).
const ARCHIVE_CACHE = {
  "Cache-Control": "public, max-age=60, s-maxage=120, stale-while-revalidate=300",
  "Netlify-CDN-Cache-Control": "public, s-maxage=120, stale-while-revalidate=300",
};

exports.handler = async (event) => {
  if (event.httpMethod === "OPTIONS") return respond(200, {});
  const slug = event.queryStringParameters && event.queryStringParameters.slug;

  try {
    if (slug) {
      const article = await getArticle(slug);
      if (!article) return respond(404, { error: "Article not found", slug });
      return respond(200, article, ARCHIVE_CACHE);
    } else {
      const articles = await listArticles();
      return respond(200, { articles }, ARCHIVE_CACHE);
    }
  } catch (err) {
    console.error("Archive function failed:", err);
    return respond(500, { error: String(err && err.message || err) });
  }
};
