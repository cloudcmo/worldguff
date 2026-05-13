// One-shot admin endpoint. Reads all WC matches from football-data.org
// and writes the API match.id into the api_match_id column of the
// fixtures tab, matched by (stage, utcDate ± 2h).
//
// Idempotent: re-running on already-mapped rows is a no-op unless
// a row's id has changed. Returns a report of mapped / unmatched
// / conflicts.
//
// Requires:
//   - the fixtures tab has an `api_match_id` column (any position)
//   - FOOTBALL_DATA_API_KEY and GOOGLE_SHEET_ID env vars
//
// Usage: POST /bootstrap-api-ids (admin only)

const { getRange, toObjects, batchUpdate, respond } = require("./_sheets");
const { verifyToken } = require("./_auth");

// Stage names the API uses for knockouts, and how we recognise them
// against your sheet's `stage` column values.
const KNOCKOUT_STAGES = new Set([
  "LAST_32",
  "LAST_16",
  "QUARTER_FINALS",
  "SEMI_FINALS",
  "THIRD_PLACE",
  "FINAL",
]);

// Map sheet stage strings → API stage enum (case-insensitive on the sheet side).
// If your sheet uses different terminology, edit this map.
const STAGE_ALIAS = {
  "round of 32": "LAST_32",
  "r32": "LAST_32",
  "round of 16": "LAST_16",
  "r16": "LAST_16",
  "quarter-final": "QUARTER_FINALS",
  "quarter final": "QUARTER_FINALS",
  "qf": "QUARTER_FINALS",
  "semi-final": "SEMI_FINALS",
  "semi final": "SEMI_FINALS",
  "sf": "SEMI_FINALS",
  "third place": "THIRD_PLACE",
  "third-place": "THIRD_PLACE",
  "third place play-off": "THIRD_PLACE",
  "final": "FINAL",
};

function normaliseStage(s) {
  const k = String(s || "").trim().toLowerCase();
  if (STAGE_ALIAS[k]) return STAGE_ALIAS[k];
  // Also accept exact API values from the sheet
  const upper = String(s || "").trim().toUpperCase();
  if (KNOCKOUT_STAGES.has(upper)) return upper;
  return null;
}

// Two hours in ms — kickoff times can shift slightly as fixtures get
// finalised, so we allow a generous window for the (stage, time) match.
const TIME_TOLERANCE_MS = 2 * 60 * 60 * 1000;

function colLetter(idx0) {
  // 0-based column index → A, B, ..., Z, AA, AB, ...
  let n = idx0;
  let s = "";
  while (n >= 0) {
    s = String.fromCharCode(65 + (n % 26)) + s;
    n = Math.floor(n / 26) - 1;
  }
  return s;
}

exports.handler = async (event) => {
  if (event.httpMethod === "OPTIONS") return respond(200, {});
  if (event.httpMethod !== "POST") {
    return respond(405, { error: "Method not allowed" });
  }

  const user = verifyToken(event.headers.authorization);
  if (!user) return respond(401, { error: "Not logged in" });
  if (!user.is_admin) return respond(403, { error: "Admin only" });

  const dryRun = (event.queryStringParameters || {}).dryRun === "1";

  const apiKey = process.env.FOOTBALL_DATA_API_KEY;
  if (!apiKey) return respond(500, { error: "FOOTBALL_DATA_API_KEY not set" });
  const competition = process.env.SYNC_COMPETITION_CODE || "WC";

  // ── Fetch all WC matches (we want SCHEDULED + TIMED + everything) ──
  const url = `https://api.football-data.org/v4/competitions/${competition}/matches`;
  const apiRes = await fetch(url, { headers: { "X-Auth-Token": apiKey } });
  if (!apiRes.ok) {
    const text = await apiRes.text().catch(() => "");
    return respond(502, {
      error: "API fetch failed",
      status: apiRes.status,
      body: text.slice(0, 500),
    });
  }
  const data = await apiRes.json();
  const apiMatches = Array.isArray(data.matches) ? data.matches : [];

  // Keep only knockouts (group stage is identified by team-name already).
  const knockoutApiMatches = apiMatches.filter(
    (m) => m.stage && KNOCKOUT_STAGES.has(m.stage)
  );

  // ── Read fixtures sheet ─────────────────────────────────────
  // Read a wide range so we catch the api_match_id column wherever it lives.
  const fixtureRows = await getRange("fixtures!A:Z");
  if (fixtureRows.length < 2) {
    return respond(400, { error: "fixtures sheet empty" });
  }
  const headers = fixtureRows[0];
  const idxApiId = headers.indexOf("api_match_id");
  if (idxApiId === -1) {
    return respond(400, {
      error:
        "fixtures sheet is missing the api_match_id column. Add it (header row) and rerun.",
    });
  }
  const fixtures = toObjects(fixtureRows);

  // ── Match API knockouts to sheet rows by (stage, kickoff_utc ± 2h) ──
  const updates = []; // { rowNumber, value }
  const report = {
    mapped: 0,
    already_correct: 0,
    conflicts: [], // { fixture_id, existing_id, new_id }
    unmatched_in_sheet: [], // sheet rows with no API counterpart
    unmatched_in_api: [], // API rows we couldn't place
    by_stage: {},
  };

  // Track which API matches we've claimed, so we don't double-map.
  const usedApiIds = new Set();

  for (let i = 0; i < fixtures.length; i++) {
    const f = fixtures[i];
    if (!f.fixture_id) continue;
    const stage = normaliseStage(f.stage);
    if (!stage) continue; // not a knockout fixture
    if (!f.kickoff_utc) continue;
    const sheetTime = new Date(f.kickoff_utc).getTime();
    if (isNaN(sheetTime)) continue;

    // Best candidate from API
    let best = null;
    let bestDelta = Infinity;
    for (const m of knockoutApiMatches) {
      if (m.stage !== stage) continue;
      if (usedApiIds.has(m.id)) continue;
      const apiTime = new Date(m.utcDate).getTime();
      if (isNaN(apiTime)) continue;
      const delta = Math.abs(sheetTime - apiTime);
      if (delta <= TIME_TOLERANCE_MS && delta < bestDelta) {
        best = m;
        bestDelta = delta;
      }
    }

    if (!best) {
      report.unmatched_in_sheet.push({
        fixture_id: f.fixture_id,
        stage: f.stage,
        kickoff_utc: f.kickoff_utc,
      });
      continue;
    }

    usedApiIds.add(best.id);
    const existing = String(f.api_match_id || "").trim();
    const newId = String(best.id);

    if (existing === newId) {
      report.already_correct++;
    } else if (existing && existing !== newId) {
      report.conflicts.push({
        fixture_id: f.fixture_id,
        existing_id: existing,
        new_id: newId,
      });
    } else {
      updates.push({
        rowNumber: i + 2, // 1-based, header is row 1
        value: newId,
      });
      report.mapped++;
      report.by_stage[stage] = (report.by_stage[stage] || 0) + 1;
    }
  }

  // Any API knockout matches we never matched to a sheet row
  for (const m of knockoutApiMatches) {
    if (!usedApiIds.has(m.id)) {
      report.unmatched_in_api.push({
        api_id: m.id,
        stage: m.stage,
        utcDate: m.utcDate,
        home: m.homeTeam && m.homeTeam.name,
        away: m.awayTeam && m.awayTeam.name,
      });
    }
  }

  // ── Write updates ───────────────────────────────────────────
  if (!dryRun && updates.length > 0) {
    const col = colLetter(idxApiId);
    for (const u of updates) {
      await batchUpdate(`fixtures!${col}${u.rowNumber}`, [[u.value]]);
    }
  }

  return respond(200, {
    ok: true,
    dry_run: dryRun,
    ...report,
  });
};
