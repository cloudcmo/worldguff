// Admin job: backfill the events_json column for matches already played, by
// fetching each finished match's detail (goals/cards/subs/stats) from
// football-data and writing the normalised payload to the fixtures sheet.
//
// Processes a BATCH per call (default 8) and reports `remaining`, so the admin
// UI can loop until done without risking the function timeout or the API rate
// limit. Idempotent: only touches finished fixtures whose events_json is empty
// (pass ?force=1 to re-do them). Dry run via ?dryRun=1 reports counts only.
//
// Requires the fixtures sheet to have an `events_json` column.
// Usage: POST /backfill-events?dryRun=1 | ?limit=8 | ?force=1   (admin only)

const { getRange, toObjects, updateCell, respond } = require("./_sheets");
const { verifyToken } = require("./_auth");
const { normaliseEvents, normaliseStats } = require("./_match-events");

// Same overrides the live sync uses, so matching is consistent.
// KEEP THIS IN SYNC with the identical copy in sync-scores.js.
const TEAM_NAME_OVERRIDES = {
  "Bosnia-Herzegovina": "Bosnia & Herzegovina",
  "Cape Verde Islands": "Cape Verde",
  "Cabo Verde": "Cape Verde",
  "Congo DR": "DR Congo",
  "Turkey": "Türkiye",
  "United States": "USA",
  "Korea Republic": "South Korea",
  "Korea DPR": "North Korea",
  "IR Iran": "Iran",
  "Côte d'Ivoire": "Ivory Coast",
  "Czechia": "Czech Republic",
  "China PR": "China",
};

function normaliseName(s) {
  return String(s || "").trim().toLowerCase().normalize("NFD")
    .replace(/[̀-ͯ]/g, "").replace(/\s+/g, " ");
}
function teamMatches(apiName, sheetName) {
  if (!apiName || !sheetName) return false;
  const a = normaliseName(apiName), b = normaliseName(sheetName);
  if (a === b) return true;
  const o = TEAM_NAME_OVERRIDES[apiName];
  return !!(o && normaliseName(o) === b);
}
function colLetter(idx0) {
  let n = idx0, s = "";
  while (n >= 0) { s = String.fromCharCode(65 + (n % 26)) + s; n = Math.floor(n / 26) - 1; }
  return s;
}

async function fetchDetail(id, key) {
  try {
    const r = await fetch(`https://api.football-data.org/v4/matches/${id}`, {
      headers: { "X-Auth-Token": key, "X-Api-Version": "v4.1" },
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) return null;
    return await r.json();
  } catch { return null; }
}

exports.handler = async (event) => {
  if (event.httpMethod === "OPTIONS") return respond(200, {});
  if (event.httpMethod !== "POST") return respond(405, { error: "Method not allowed" });

  const user = verifyToken(event.headers.authorization);
  if (!user) return respond(401, { error: "Not logged in" });
  if (!user.is_admin) return respond(403, { error: "Admin only" });

  const apiKey = process.env.FOOTBALL_DATA_API_KEY;
  if (!apiKey) return respond(500, { error: "FOOTBALL_DATA_API_KEY not set" });
  const competition = process.env.SYNC_COMPETITION_CODE || "WC";

  const qs = event.queryStringParameters || {};
  const dryRun = qs.dryRun === "1";
  const force = qs.force === "1";
  const limit = Math.max(1, Math.min(20, parseInt(qs.limit || "6", 10) || 6));

  // ── Read fixtures sheet ────────────────────────────────────
  const fixtureRows = await getRange("fixtures!A:Z");
  if (fixtureRows.length < 2) return respond(400, { error: "fixtures sheet empty" });
  const headers = fixtureRows[0];
  const idxEventsJson = headers.indexOf("events_json");
  if (idxEventsJson === -1) {
    return respond(400, { error: "fixtures sheet is missing the events_json column. Add it (header row) and rerun." });
  }
  const fixtures = toObjects(fixtureRows);

  // ── Fetch the WC match list ────────────────────────────────
  let listRes;
  try {
    listRes = await fetch(`https://api.football-data.org/v4/competitions/${competition}/matches`, {
      headers: { "X-Auth-Token": apiKey, "X-Api-Version": "v4.1" },
      signal: AbortSignal.timeout(12000),
    });
  } catch (e) {
    return respond(200, { ok: false, stage: "list", error: e.message });
  }
  if (!listRes.ok) {
    const body = await listRes.text().catch(() => "");
    // Rate limited — surface it as a recoverable state so the UI can pause and
    // resume rather than failing the whole job. football-data puts the wait
    // time in the message ("Wait 36 seconds") and/or a Retry-After header.
    if (listRes.status === 429) {
      const m = /(\d+)\s*second/i.exec(body);
      const retry = parseInt(listRes.headers.get("Retry-After") || (m && m[1]) || "40", 10);
      return respond(200, { ok: false, rate_limited: true, stage: "list", retry_after: retry });
    }
    return respond(200, { ok: false, stage: "list", status: listRes.status, body: body.slice(0, 300) });
  }
  const data = await listRes.json();
  const apiMatches = Array.isArray(data.matches) ? data.matches : [];

  // ── Match finished API matches to sheet rows needing backfill ─
  function findRow(m) {
    const apiId = String(m.id);
    let i = fixtures.findIndex((f) => f.api_match_id && String(f.api_match_id) === apiId);
    if (i === -1) {
      const hn = m.homeTeam && m.homeTeam.name, an = m.awayTeam && m.awayTeam.name;
      if (hn && an) i = fixtures.findIndex((f) => teamMatches(hn, f.team_a) && teamMatches(an, f.team_b));
    }
    return i;
  }

  const finishedInApi = apiMatches.filter((m) => m.status === "FINISHED");
  const candidates = [];
  const unmatched = [];
  let alreadyDone = 0;
  for (const m of finishedInApi) {
    const i = findRow(m);
    if (i === -1) {
      const hn = (m.homeTeam && m.homeTeam.name) || "?";
      const an = (m.awayTeam && m.awayTeam.name) || "?";
      unmatched.push(`${hn} v ${an}`);
      continue;
    }
    const f = fixtures[i];
    if (!force && String(f.events_json || "").trim() !== "") { alreadyDone++; continue; }
    candidates.push({ rowNumber: i + 2, apiId: m.id, utcDate: m.utcDate, label: `${f.team_a} v ${f.team_b}` });
  }
  candidates.sort((a, b) => new Date(a.utcDate) - new Date(b.utcDate)); // oldest first

  if (dryRun) {
    return respond(200, {
      ok: true, dry_run: true,
      finished_in_api: finishedInApi.length,
      matched_to_sheet: finishedInApi.length - unmatched.length,
      already_done: alreadyDone,
      needing_backfill: candidates.length,
      unmatched_count: unmatched.length,
      unmatched: unmatched.slice(0, 30),
      next_batch: candidates.slice(0, limit).map((c) => c.label),
    });
  }

  // ── Process one batch ──────────────────────────────────────
  const batch = candidates.slice(0, limit);
  const details = await Promise.all(batch.map((c) => fetchDetail(c.apiId, apiKey)));

  const done = [];
  let processed = 0, failed = 0;
  for (let i = 0; i < batch.length; i++) {
    const detail = details[i];
    if (!detail) { failed++; continue; }
    const events = normaliseEvents(detail);
    const statistics = normaliseStats(detail);
    try {
      await updateCell(
        `fixtures!${colLetter(idxEventsJson)}${batch[i].rowNumber}`,
        JSON.stringify({ events, statistics })
      );
      processed++;
      done.push({ match: batch[i].label, goals: events.filter((e) => e.kind === "goal").length });
    } catch (e) {
      failed++;
    }
  }

  return respond(200, {
    ok: true,
    processed,
    failed,
    remaining: candidates.length - processed,
    finished_in_api: finishedInApi.length,
    matched_to_sheet: finishedInApi.length - unmatched.length,
    unmatched_count: unmatched.length,
    done,
  });
};
