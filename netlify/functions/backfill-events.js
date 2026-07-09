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

// Count goal events in a stored events_json cell. -1 = empty/unparseable.
function storedGoalCount(raw) {
  const s = String(raw || "").trim();
  if (!s) return -1;
  try {
    const d = JSON.parse(s);
    const ev = Array.isArray(d) ? d : (d && Array.isArray(d.events) ? d.events : []);
    return ev.filter((e) => e && e.kind === "goal").length;
  } catch { return -1; }
}

// A finished match is "complete" when it has events AND its stored goal tally is
// not short of the final score. Empty cells and matches whose scorers lagged in
// after full-time (fewer goals stored than the score) are NOT complete — so the
// plain "Backfill now" picks both up automatically, no manual triage needed.
// A match with MORE goal events than the score (a football-data quirk) counts as
// complete, so we don't churn it.
function isComplete(eventsJson, scoreA, scoreB) {
  const gc = storedGoalCount(eventsJson);
  if (gc < 0) return false; // empty / unparseable
  const a = Number(scoreA), b = Number(scoreB);
  if (String(scoreA).trim() === "" || String(scoreB).trim() === "") return true; // no score to compare
  if (!Number.isFinite(a) || !Number.isFinite(b)) return true;
  return gc >= a + b;
}

// Returns { detail } on success, { rateLimited, retry } on a 429 (so the caller
// can pause and resume rather than silently dropping the match), or { error }
// on any other failure. Previously a 429 came back as null and was counted as a
// permanent failure — which is exactly how rate-limited matches (e.g. the last
// few empties) never got their goals written.
async function fetchDetail(id, key) {
  try {
    const r = await fetch(`https://api.football-data.org/v4/matches/${id}`, {
      headers: { "X-Auth-Token": key, "X-Api-Version": "v4.1" },
      signal: AbortSignal.timeout(8000),
    });
    if (r.status === 429) {
      const body = await r.text().catch(() => "");
      const m = /(\d+)\s*second/i.exec(body);
      const retry = parseInt(r.headers.get("Retry-After") || (m && m[1]) || "40", 10);
      return { rateLimited: true, retry };
    }
    if (!r.ok) return { error: `HTTP ${r.status}` };
    return { detail: await r.json() };
  } catch (e) { return { error: e.message }; }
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
  // In force mode every finished match is a candidate on every call (the
  // isComplete() skip below is deliberately bypassed), so nothing here makes
  // the candidate list shrink call-to-call on its own — without this, a
  // multi-batch force run just reprocesses the same first `limit` (oldest)
  // matches forever and "remaining" never moves. The admin page accumulates
  // the api ids it's already done THIS run and sends them back each call so
  // they drop out of the candidate list and the batch actually advances.
  const skipIds = new Set(
    (qs.skip || "").split(",").map((s) => s.trim()).filter(Boolean)
  );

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
    if (skipIds.has(String(m.id))) continue; // already done earlier in this force run
    const i = findRow(m);
    if (i === -1) {
      const hn = (m.homeTeam && m.homeTeam.name) || "?";
      const an = (m.awayTeam && m.awayTeam.name) || "?";
      unmatched.push(`${hn} v ${an}`);
      continue;
    }
    const f = fixtures[i];
    // Skip only matches that are already COMPLETE (unless force re-does all).
    // Incomplete = empty events OR fewer stored goals than the final score.
    if (!force && isComplete(f.events_json, f.score_a, f.score_b)) { alreadyDone++; continue; }
    const exp = (Number(f.score_a) || 0) + (Number(f.score_b) || 0);
    candidates.push({
      rowNumber: i + 2, apiId: m.id, utcDate: m.utcDate,
      label: `${f.team_a} v ${f.team_b}`,
      storedGoals: storedGoalCount(f.events_json),
      expected: (String(f.score_a).trim() !== "" && String(f.score_b).trim() !== "") ? exp : null,
    });
  }
  // Empty cells first (always fixable if the API has the match), then oldest —
  // so a rare API-incomplete match can never block the real gaps behind it.
  candidates.sort((a, b) => {
    const ae = a.storedGoals < 0 ? 0 : 1, be = b.storedGoals < 0 ? 0 : 1;
    if (ae !== be) return ae - be;
    return new Date(a.utcDate) - new Date(b.utcDate);
  });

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
  // Sequential (not Promise.all) so we don't fire the whole batch at the API in
  // one burst and trip the per-minute limit — that burst is what left the last
  // few matches unfilled. On a 429 we stop the batch and report rate_limited so
  // the admin loop pauses and resumes; the job is idempotent so nothing is lost.
  const batch = candidates.slice(0, limit);
  const done = [];
  let processed = 0, failed = 0;
  const failures = [];
  const stillIncomplete = [];
  for (let i = 0; i < batch.length; i++) {
    const c = batch[i];
    const res = await fetchDetail(c.apiId, apiKey);
    if (res.rateLimited) {
      return respond(200, {
        ok: false, rate_limited: true, stage: "detail", retry_after: res.retry,
        processed, // whatever we managed before the limit bit
        remaining: candidates.length - processed,
      });
    }
    if (!res.detail) { failed++; failures.push(`${c.label} (${res.error || "no detail"})`); continue; }
    const events = normaliseEvents(res.detail);
    const statistics = normaliseStats(res.detail);
    const newGoals = events.filter((e) => e.kind === "goal").length;
    // Non-force: only write if this is genuinely more complete than what's
    // already stored. If the API STILL can't supply the missing goals, don't
    // churn a write — flag it so it's clear the gap is on football-data's side,
    // not something to keep re-running. (force always rewrites.)
    if (!force && c.storedGoals >= 0 && newGoals <= c.storedGoals) {
      stillIncomplete.push(`${c.label} (API has ${newGoals}${c.expected != null ? " of " + c.expected : ""})`);
      if (i < batch.length - 1) await new Promise((r) => setTimeout(r, 300));
      continue;
    }
    try {
      await updateCell(
        `fixtures!${colLetter(idxEventsJson)}${c.rowNumber}`,
        JSON.stringify({ events, statistics })
      );
      processed++;
      done.push({ match: c.label, goals: newGoals, api_id: c.apiId });
    } catch (e) {
      failed++; failures.push(`${c.label} (write: ${e.message})`);
    }
    // Small gap between detail calls keeps us comfortably under the limit.
    if (i < batch.length - 1) await new Promise((r) => setTimeout(r, 300));
  }

  return respond(200, {
    ok: true,
    processed,
    failed,
    failures: failures.slice(0, 10),
    still_incomplete: stillIncomplete.slice(0, 10),
    still_incomplete_count: stillIncomplete.length,
    remaining: candidates.length - processed,
    finished_in_api: finishedInApi.length,
    matched_to_sheet: finishedInApi.length - unmatched.length,
    unmatched_count: unmatched.length,
    done,
  });
};
