// /archive function — serves the merged article list (snapshots + hand-
// written) and individual articles by slug.
//
// Routes (via query params):
//   GET /api/archive
//     → { articles: [...] } — metadata only, newest first
//   GET /api/archive?slug=daily-guff-2026-06-11
//     → the full daily-guff edition (payload, re-rendered client-side)
//   GET /api/archive?slug=2018-final-revisited
//     → the full hand-written article (markdown body)
//
// Snapshots live in the `daily_guff_snapshots` sheet tab, with the payload
// split across columns to dodge the 50,000-char-per-cell limit:
//   A guff_day_key | B captured_at_utc | C title | D chunk_count
//   E payload_1 | F payload_2 | ...
// Hand-written articles live in /articles/*.md, listed in /articles/_index.json.

const fs = require("fs");
const path = require("path");
const { getRange, respond } = require("./_sheets");

const SNAPSHOTS_SHEET = "daily_guff_snapshots";
const META_COLS = 4; // payload chunks start at column index 4 (column E)

// Read the snapshot tab and return one normalised record per data row:
//   { guff_day_key, captured_at_utc, title, payloadJson }
// Reassembles the payload from chunk_count chunks starting at column E.
// Tolerant of the legacy single-cell layout (payload sat in column D) in
// case any old rows linger: if column D doesn't look like a small integer,
// it's treated as a whole-payload cell.
async function readSnapshotRows() {
  let rows;
  try {
    rows = await getRange(`${SNAPSHOTS_SHEET}!A:Z`);
  } catch (e) {
    console.warn("Could not read snapshots sheet:", e && e.message);
    return [];
  }
  if (!rows || rows.length < 2) return [];

  const out = [];
  for (let i = 1; i < rows.length; i++) {
    const row = rows[i];
    const key = (row[0] || "").trim();
    if (!key) continue;

    const dCell = (row[3] == null ? "" : String(row[3])).trim();
    let payloadJson = "";

    if (/^\d{1,3}$/.test(dCell)) {
      // New chunked layout: D is chunk_count, chunks from column E.
      const chunkCount = parseInt(dCell, 10);
      const parts = [];
      for (let c = 0; c < chunkCount; c++) {
        parts.push(row[META_COLS + c] || "");
      }
      payloadJson = parts.join("");
    } else {
      // Legacy single-cell layout: whole payload in column D.
      payloadJson = dCell;
    }

    out.push({
      guff_day_key: key,
      captured_at_utc: (row[1] || "").trim(),
      title: (row[2] || "").trim(),
      payloadJson,
    });
  }
  return out;
}

function articlesDir() {
  return path.join(__dirname, "..", "..", "articles");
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
  const snapshotRows = await readSnapshotRows();

  const snapshotArticles = snapshotRows.map((r) => {
    let payload = null;
    try {
      payload = r.payloadJson ? JSON.parse(r.payloadJson) : null;
    } catch (e) {
      // Bad/partial row — still surface the card, just without a standfirst.
    }
    return {
      slug: `daily-guff-${r.guff_day_key}`,
      type: "daily-guff",
      title: r.title || `Daily Guff: ${r.guff_day_key}`,
      date: r.guff_day_key,
      captured_at: r.captured_at_utc || "",
      standfirst: snapshotStandfirst(payload),
      hero: null,
    };
  });

  const handwritten = readArticlesIndex().map((a) => ({
    slug: a.slug,
    type: a.type || "article",
    title: a.title,
    date: a.date,
    standfirst: a.standfirst || "",
    hero: a.hero || null,
  }));

  const all = [...snapshotArticles, ...handwritten];
  all.sort((a, b) => (b.date || "").localeCompare(a.date || ""));
  return all;
}

async function getArticle(slug) {
  const snapMatch = slug.match(/^daily-guff-(\d{4}-\d{2}-\d{2})$/);
  if (snapMatch) {
    const guffDayKey = snapMatch[1];
    const rows = await readSnapshotRows();
    const row = rows.find((r) => r.guff_day_key === guffDayKey);
    if (!row) return null;
    let payload = null;
    try {
      payload = row.payloadJson ? JSON.parse(row.payloadJson) : null;
    } catch (e) {
      return null;
    }
    return {
      slug,
      type: "daily-guff",
      title: row.title,
      date: row.guff_day_key,
      captured_at: row.captured_at_utc,
      payload,
    };
  }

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

exports.handler = async (event) => {
  if (event.httpMethod === "OPTIONS") return respond(200, {});
  const slug = event.queryStringParameters && event.queryStringParameters.slug;

  try {
    if (slug) {
      const article = await getArticle(slug);
      if (!article) return respond(404, { error: "Article not found", slug });
      return respond(200, article);
    } else {
      const articles = await listArticles();
      return respond(200, { articles });
    }
  } catch (err) {
    console.error("Archive function failed:", err);
    return respond(500, { error: String(err && err.message || err) });
  }
};
