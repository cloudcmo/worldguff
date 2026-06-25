// Scheduled function that snapshots the Daily Guff at the guff-day rollover.
// Runs daily at 07:00 UK time (06:00 UTC during BST, which is the entire
// World Cup window 11 June – 19 July 2026). The schedule is set inline via
// exports.config at the foot of this file (Netlify reads it directly).
//
// What it captures: the FULL /daily-guff payload at the moment of rollover.
// That payload contains both the recap of yesterday's guff day and the
// lookahead to today's, i.e. the full "edition" frozen in amber.
//
// Storage: one row per guff day in the `daily_guff_snapshots` sheet tab.
// The payload is too large for a single Google Sheets cell (hard limit:
// 50,000 characters), so it is split into ~45,000-character chunks across
// successive columns. The row layout is:
//
//   A: guff_day_key   B: captured_at_utc   C: title   D: chunk_count
//   E: payload_1   F: payload_2   G: payload_3 ...
//
// archive.js reassembles the payload by concatenating chunk_count chunks
// starting at column E. Because reads are bounded by chunk_count, stale
// trailing cells left by a previous larger write are harmless.
//
// Idempotent: re-running for a day already captured overwrites that row
// rather than duplicating, so it's safe to invoke manually (via the HTTP
// trigger) if the schedule misfires.
//
// ── ONE-TIME SETUP ───────────────────────────────────────────────
// Set row 1 of the `daily_guff_snapshots` tab to exactly these headers:
//   guff_day_key | captured_at_utc | title | chunk_count | payload_1 | payload_2 | payload_3
// The headers are for human legibility only and need NOT be extended as the
// payload grows: both the write (here) and the read (archive.js) address the
// payload columns BY POSITION, starting at column E (index 4) and running for
// `chunk_count` columns. Extra chunks beyond payload_3 therefore work with no
// header maintenance. (Historical note: archive.js once reassembled by header
// NAME via toObjects, which silently dropped any chunk past payload_3 and
// truncated the JSON the moment a day needed 4+ chunks — fixed 25 Jun 2026.)

const { getRange, appendRow, updateRow, respond } = require("./_sheets");

// We call the daily-guff handler directly rather than via HTTP, so we don't
// depend on the deployed URL. This keeps the snapshot in-process.
const dailyGuff = require("./daily-guff");

const SNAPSHOTS_SHEET = "daily_guff_snapshots";

// Google Sheets caps a single cell at 50,000 characters. Chunk well under
// that to leave margin. Today's payload is ~77k chars (2 chunks); with the
// field growing through the tournament this comfortably scales to ~990k
// (22 chunks) before the 26-column ceiling of updateRow is reached.
const MAX_CHUNK_CHARS = 45000;
const META_COLS = 4; // guff_day_key, captured_at_utc, title, chunk_count
const MAX_CHUNKS = 26 - META_COLS; // updateRow addresses columns A..Z only

// Split a string into <= MAX_CHUNK_CHARS pieces, in order.
function chunkString(str, size) {
  const chunks = [];
  for (let i = 0; i < str.length; i += size) {
    chunks.push(str.slice(i, i + size));
  }
  return chunks;
}

// Guff-day key for "yesterday" — the guff day that just ended.
function yesterdayGuffDayKey() {
  const GUFF_OFFSET_HOURS = 7;
  const yesterday = new Date(Date.now() - 24 * 3600 * 1000);
  const shifted = new Date(yesterday.getTime() - GUFF_OFFSET_HOURS * 3600 * 1000);
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/London",
    year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(shifted);
  const y = parts.find((p) => p.type === "year").value;
  const m = parts.find((p) => p.type === "month").value;
  const d = parts.find((p) => p.type === "day").value;
  return `${y}-${m}-${d}`;
}

// Friendly title for the snapshot card.
function titleForGuffDay(guffDayKey) {
  const noonUtc = `${guffDayKey}T12:00:00Z`;
  const formatted = new Date(noonUtc).toLocaleDateString("en-GB", {
    timeZone: "Europe/London",
    weekday: "long", day: "numeric", month: "long", year: "numeric",
  });
  return `Daily Guff: ${formatted}`;
}

// Find existing row (1-indexed including header) for a given guff_day_key.
async function findExistingRow(guffDayKey) {
  const rows = await getRange(`${SNAPSHOTS_SHEET}!A:A`).catch(() => []);
  for (let i = 1; i < rows.length; i++) {
    if ((rows[i][0] || "").trim() === guffDayKey) {
      return i + 1; // sheet row number (1-indexed)
    }
  }
  return null;
}

async function takeSnapshot(targetKey) {
  const guffDayKey = targetKey || yesterdayGuffDayKey();
  const capturedAt = new Date().toISOString();

  const result = await dailyGuff.handler({ httpMethod: "GET", headers: {} });

  let payload;
  try {
    payload = JSON.parse(result.body);
  } catch (e) {
    return { ok: false, error: "Failed to parse /daily-guff response", details: result };
  }

  const title = titleForGuffDay(guffDayKey);
  const payloadJson = JSON.stringify(payload);

  const chunks = chunkString(payloadJson, MAX_CHUNK_CHARS);
  if (chunks.length > MAX_CHUNKS) {
    return {
      ok: false,
      error: `Payload too large: ${payloadJson.length} chars needs ${chunks.length} chunks, ` +
             `but the sheet layout supports at most ${MAX_CHUNKS}. Time to move snapshots to file storage.`,
    };
  }

  // Row: [key, captured_at, title, chunk_count, ...chunks]
  const row = [guffDayKey, capturedAt, title, String(chunks.length), ...chunks];

  const existingRow = await findExistingRow(guffDayKey);
  if (existingRow) {
    await updateRow(SNAPSHOTS_SHEET, existingRow, row);
    return {
      ok: true, action: "updated", guff_day_key: guffDayKey,
      row: existingRow, chunks: chunks.length, chars: payloadJson.length,
    };
  } else {
    await appendRow(SNAPSHOTS_SHEET, row);
    return {
      ok: true, action: "appended", guff_day_key: guffDayKey,
      chunks: chunks.length, chars: payloadJson.length,
    };
  }
}

exports.handler = async (event) => {
  if (event && event.httpMethod === "OPTIONS") return respond(200, {});

  let targetKey = null;
  if (event && event.queryStringParameters && event.queryStringParameters.day) {
    targetKey = event.queryStringParameters.day;
  }

  try {
    const result = await takeSnapshot(targetKey);
    return respond(result.ok ? 200 : 500, result);
  } catch (err) {
    console.error("Snapshot failed:", err);
    return respond(500, { ok: false, error: String(err && err.message || err) });
  }
};

exports.config = {
  schedule: "0 6 * * *",
};
