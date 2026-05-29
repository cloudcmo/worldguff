// Scheduled function that snapshots the Daily Guff at the guff-day rollover.
// Runs daily at 07:00 UK time (06:00 UTC during BST, which is the entire
// World Cup window 11 June – 19 July 2026). The schedule is set in
// netlify.toml — see the [functions."_snapshot"] block.
//
// What it captures: the FULL /daily-guff payload at the moment of rollover.
// That payload contains both the recap of yesterday's guff day (the matches
// that just concluded) and the lookahead to today's guff day (the matches
// about to be played). Together that's the full "edition" that appeared
// during yesterday's guff day, frozen in amber.
//
// Storage: one row per guff day in the `daily_guff_snapshots` sheet tab.
// Idempotent: re-running for a day that's already been captured overwrites
// the existing row rather than duplicating, so it's safe to invoke manually
// (via a manual HTTP trigger) if the schedule misfires.
//
// The sheet tab schema (you'll need to create this tab once with these
// headers in row 1):
//   guff_day_key | captured_at_utc | title | payload_json

const { getRange, appendRow, updateRow, respond } = require("./_sheets");

// We call the daily-guff handler directly rather than via HTTP, so we don't
// depend on the deployed URL. This keeps the snapshot in-process.
const dailyGuff = require("./daily-guff");

const SNAPSHOTS_SHEET = "daily_guff_snapshots";

// Guff-day key for "yesterday" — i.e. the guff day that just ended.
// When this function runs at 07:00 UK, "now" has just crossed into the new
// guff day. The day we want to snapshot is the one that just closed,
// which is (now - 8 hours) shifted by the 7h boundary — i.e. just take
// (now - 24h) and apply the guff-day shift.
function yesterdayGuffDayKey() {
  const GUFF_OFFSET_HOURS = 7;
  // Step back a day, then apply the guff-day shift.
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
// "Daily Guff: Thursday, 11 June 2026"
function titleForGuffDay(guffDayKey) {
  const noonUtc = `${guffDayKey}T12:00:00Z`;
  const formatted = new Date(noonUtc).toLocaleDateString("en-GB", {
    timeZone: "Europe/London",
    weekday: "long", day: "numeric", month: "long", year: "numeric",
  });
  return `Daily Guff: ${formatted}`;
}

// Find existing row (1-indexed including header) for a given guff_day_key,
// so we can overwrite rather than append a duplicate. Returns null if
// the snapshot doesn't yet exist.
async function findExistingRow(guffDayKey) {
  const rows = await getRange(`${SNAPSHOTS_SHEET}!A:A`).catch(() => []);
  // rows[0] is the header. Data starts at index 1, sheet row 2.
  for (let i = 1; i < rows.length; i++) {
    if ((rows[i][0] || "").trim() === guffDayKey) {
      return i + 1; // sheet row number (1-indexed)
    }
  }
  return null;
}

// The actual snapshot logic, separated so we can call it from both the
// scheduled handler and (optionally) a manual HTTP trigger.
async function takeSnapshot(targetKey) {
  const guffDayKey = targetKey || yesterdayGuffDayKey();
  const capturedAt = new Date().toISOString();

  // Call the daily-guff handler with a minimal event. It doesn't need
  // auth (we want the public payload — rivals data is per-user and
  // wouldn't make sense to snapshot anyway), and it expects a GET.
  const result = await dailyGuff.handler({
    httpMethod: "GET",
    headers: {},
  });

  // dailyGuff.handler returns a response object with a stringified body.
  let payload;
  try {
    payload = JSON.parse(result.body);
  } catch (e) {
    return { ok: false, error: "Failed to parse /daily-guff response", details: result };
  }

  const title = titleForGuffDay(guffDayKey);
  const payloadJson = JSON.stringify(payload);

  // Idempotent write
  const existingRow = await findExistingRow(guffDayKey);
  if (existingRow) {
    await updateRow(SNAPSHOTS_SHEET, existingRow, [
      guffDayKey, capturedAt, title, payloadJson,
    ]);
    return { ok: true, action: "updated", guff_day_key: guffDayKey, row: existingRow };
  } else {
    await appendRow(SNAPSHOTS_SHEET, [
      guffDayKey, capturedAt, title, payloadJson,
    ]);
    return { ok: true, action: "appended", guff_day_key: guffDayKey };
  }
}

// Netlify scheduled function entry point.
// The `schedule` export is the cron expression — set in netlify.toml,
// but Netlify also accepts an inline export here.
exports.handler = async (event) => {
  // Allow manual invocation via HTTP for testing/recovery.
  // GET /.netlify/functions/_snapshot?day=2026-06-11 forces a specific day;
  // GET with no params snapshots yesterday's guff day (the scheduled path).
  if (event && event.httpMethod === "OPTIONS") return respond(200, {});

  let targetKey = null;
  if (event && event.queryStringParameters && event.queryStringParameters.day) {
    targetKey = event.queryStringParameters.day;
  }

  try {
    const result = await takeSnapshot(targetKey);
    return respond(200, result);
  } catch (err) {
    console.error("Snapshot failed:", err);
    return respond(500, { ok: false, error: String(err && err.message || err) });
  }
};

// Netlify reads this to schedule the function. Cron expression in UTC.
// 06:00 UTC = 07:00 BST (in force throughout the tournament window).
// If you ever want to run this outside BST, switch to 07:00 UTC.
exports.config = {
  schedule: "0 6 * * *",
};
