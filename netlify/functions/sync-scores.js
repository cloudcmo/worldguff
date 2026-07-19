// Scheduled function: pulls World Cup live/finished match data from
// football-data.org every 5 minutes and updates the fixtures sheet.
//
// Two jobs in one run:
//   1. SCORE SYNC — picks up score changes for in-play/finished matches
//      and recalculates the affected predictions' points.
//   2. KNOCKOUT NAMING — when the API has filled in real team names for
//      a previously-placeholder knockout fixture, write them to the sheet,
//      flip live=TRUE, and email the admin.
//
// Required env vars:
//   FOOTBALL_DATA_API_KEY  — API token from https://www.football-data.org/
//   GOOGLE_SHEET_ID        — already configured for other functions
//   ADMIN_NOTIFY_EMAIL     — for fixture-revealed notifications
//   RESEND_API_KEY         — for the notification mailer
//
// Optional env vars:
//   SYNC_COMPETITION_CODE  — defaults to "WC" (FIFA World Cup)
//   NOTIFY_FROM_EMAIL      — defaults to hello@pubquizdaily.com
//   SITE_BASE_URL          — manual override for email links. Normally not
//                            needed: Netlify auto-sets the `URL` env var to
//                            the correct value per deploy context (production
//                            → guffbot.co.uk; staging → staging--worldguff.netlify.app).

const {
  getRange,
  getRanges,
  toObjects,
  batchUpdate,
  valuesBatchUpdate,
  appendRow,
  clearSheetData,
  updateCell,
  respond,
} = require("./_sheets");
const { sendEmail } = require("./_email");
const {
  LIVE_STATUSES,
  normaliseEvents,
  normaliseStats,
  detectLiveWindow,
  matchesNeedingDetail,
} = require("./_match-events");
const push = require("./_push"); // lazy web-push wrapper (safe to require)
const { penaltyGamble } = require("./_scoring");

// Only notify for matches that finished recently — stops a backlog of old
// finished matches from all firing at once the first time the feature is on.
const NOTIFY_WINDOW_MS = 180 * 60 * 1000;

// Per-match detail fetch (goals/bookings/subs/statistics). Tolerant: returns
// null on any error or non-OK response so the score sync (which uses the list
// endpoint) is never blocked by a detail call failing. Short timeout so a slow
// detail call can't push the whole run past the function limit.
async function fetchMatchDetail(matchId, apiKey) {
  try {
    const res = await fetch(`https://api.football-data.org/v4/matches/${matchId}`, {
      headers: { "X-Auth-Token": apiKey, "X-Api-Version": "v4.1" },
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

// Map football-data.org team names to whatever you put in your fixtures sheet.
// Add entries here whenever the API name doesn't exactly match yours.
// Maps football-data.org team names → whatever the fixtures sheet uses.
// Purely additive: an entry only ENABLES a match that exact-name comparison
// would otherwise miss — it can never break an existing match or change scoring.
// KEEP THIS IN SYNC with the identical copy in backfill-events.js.
const TEAM_NAME_OVERRIDES = {
  "Bosnia-Herzegovina": "Bosnia & Herzegovina",
  "Cape Verde Islands": "Cape Verde",
  "Cabo Verde": "Cape Verde",
  "Congo DR": "DR Congo",
  "Turkey": "Türkiye",
  "United States": "USA",
  // Common WC name aliases (football-data's spelling → likely sheet spelling).
  "Korea Republic": "South Korea",
  "Korea DPR": "North Korea",
  "IR Iran": "Iran",
  "Côte d'Ivoire": "Ivory Coast",
  "Czechia": "Czech Republic",
  "China PR": "China",
};

function normaliseName(s) {
  return String(s || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ");
}

function teamMatches(apiName, sheetName) {
  if (!apiName || !sheetName) return false;
  const a = normaliseName(apiName);
  const b = normaliseName(sheetName);
  if (a === b) return true;
  const override = TEAM_NAME_OVERRIDES[apiName];
  if (override && normaliseName(override) === b) return true;
  return false;
}

// What the sheet should record for the team name, given an API name.
// Applies the override map so e.g. "United States" becomes "USA".
function sheetNameForApi(apiName) {
  return TEAM_NAME_OVERRIDES[apiName] || apiName;
}

// Decide whether a sheet team name is a placeholder (i.e. teams not yet
// confirmed). We treat anything that looks like a bracket descriptor as
// a placeholder so the API can overwrite it freely.
function isPlaceholderTeamName(name) {
  const s = String(name || "").trim();
  if (!s) return true;
  const lower = s.toLowerCase();
  if (lower.startsWith("winner ")) return true;
  if (lower.startsWith("runner-up")) return true;
  if (lower.startsWith("runner up")) return true;
  if (lower.startsWith("loser ")) return true;
  if (lower.startsWith("best 3rd")) return true;
  if (lower.startsWith("best third")) return true;
  if (lower.includes("tbd") || lower.includes("tbc")) return true;
  if (/^match\s*\d+$/i.test(s)) return true;
  if (/^\d+[a-z]?$/i.test(s)) return true; // "1A", "2B", etc.
  return false;
}

// A knockout tie can only be legitimately FINISHED level (0-0, 1-1, etc.)
// once it has gone through extra time or penalties — score.duration will be
// EXTRA_TIME or PENALTY_SHOOTOUT by then, and score.winner will be resolved.
// If the API reports status FINISHED for a level knockout scoreline while
// duration is still REGULAR (winner unresolved), that combination is
// self-contradictory for a knockout fixture: normal time cannot end a tie
// level. Treat it as a still-in-play match rather than trusting the FINISHED
// label — this stops a momentary provider glitch (status flips to FINISHED
// for a beat right at 90', before the feed moves the match into extra time)
// from firing the full-time push and permanently stamping notified_at before
// the game has actually ended.
function isUnresolvedKnockoutDraw(apiMatch, sheetRow, apiHome, apiAway) {
  if (apiMatch.status !== "FINISHED") return false;
  if (!isKnockoutStage(sheetRow.stage)) return false;
  if (apiHome == null || apiAway == null || apiHome !== apiAway) return false;
  const scoreInfo = apiMatch.score || {};
  const duration = scoreInfo.duration || "REGULAR";
  const winner = scoreInfo.winner || "";
  return duration === "REGULAR" && winner !== "HOME_TEAM" && winner !== "AWAY_TEAM";
}

function getResult(a, b) {
  if (a > b) return "H";
  if (b > a) return "A";
  return "D";
}

// Normalise for GP text comparison — MUST match score.js's normalise()
// exactly so the automatic and manual recalc paths score GPs identically.
function normaliseGpAnswer(s) {
  return String(s ?? "").trim().toLowerCase().replace(/\s+/g, " ");
}

// Score general predictions in-line during sync, so that filling in a
// correct_answer in the general_predictions tab gets picked up on the next
// run with no manual recalc. Mirrors score.js's GP logic exactly, and writes
// back ONLY the points_awarded column (never the whole sheet). Returns the
// number of gp_responses whose points changed.
async function scoreGeneralPredictions() {
  const [gpRows, gpResponseRows] = await getRanges([
    "general_predictions!A:I",
    "gp_responses!A:F",
  ]);

  const gps = toObjects(gpRows);
  const gpMap = {};
  for (const g of gps) if (g.gp_id) gpMap[g.gp_id] = g;

  // Stamp resolved_at the first time a question gains a correct_answer, so the
  // results feed can order it by WHEN it was resolved (newest = top of the
  // news flow) instead of by its pre-tournament deadline. Optional column: if
  // `resolved_at` (general_predictions col I) isn't present this is a no-op and
  // ordering falls back to the deadline. One write per question, once.
  const gpHeaders = gpRows[0] || [];
  const resolvedIdx = gpHeaders.indexOf("resolved_at");
  const correctIdx = gpHeaders.indexOf("correct_answer");
  if (resolvedIdx >= 0 && correctIdx >= 0) {
    const nowIso = new Date().toISOString();
    const stamps = [];
    for (let r = 1; r < gpRows.length; r++) {
      const row = gpRows[r] || [];
      const correct = row[correctIdx];
      const resolved = row[resolvedIdx];
      if (correct !== undefined && correct !== "" && (resolved === undefined || resolved === "")) {
        stamps.push({
          range: `general_predictions!${colLetter(resolvedIdx)}${r + 1}`,
          values: [[nowIso]],
        });
      }
    }
    if (stamps.length) await valuesBatchUpdate(stamps);
  }

  const headers = gpResponseRows[0] || [];
  const pointsIdx = headers.indexOf("points_awarded");
  if (pointsIdx < 0 || gpResponseRows.length < 2) return 0;

  // NOTE: colLetter here is 0-indexed (idx0=0 -> "A"), so pass pointsIdx as-is.
  const col = colLetter(pointsIdx);
  const data = [];

  for (let i = 1; i < gpResponseRows.length; i++) {
    const row = gpResponseRows[i] || [];
    const obj = {};
    headers.forEach((h, idx) => (obj[h] = row[idx] ?? ""));

    const gp = gpMap[obj.gp_id];
    let pointsAwarded = "";

    if (
      gp &&
      gp.correct_answer !== undefined &&
      gp.correct_answer !== "" &&
      obj.answer !== ""
    ) {
      const pointsAvailable = parseInt(gp.points_available || "0");
      let isCorrect = false;
      if (gp.answer_type === "number") {
        const userVal = parseFloat(obj.answer);
        const correctVal = parseFloat(gp.correct_answer);
        isCorrect =
          !isNaN(userVal) && !isNaN(correctVal) && userVal === correctVal;
      } else {
        isCorrect =
          normaliseGpAnswer(obj.answer) === normaliseGpAnswer(gp.correct_answer);
      }
      pointsAwarded = isCorrect ? pointsAvailable : 0;
    }

    // Only write the cells that actually change — same reasoning as the match
    // predictions write: never rewrite a whole column off a snapshot, so a
    // concurrent answer amend can't be stale-reverted. (i is 0-based with the
    // header at index 0, so the sheet row is i + 1.)
    if (String(obj.points_awarded ?? "") !== String(pointsAwarded)) {
      data.push({
        range: `gp_responses!${col}${i + 1}`,
        values: [[pointsAwarded]],
      });
    }
  }

  if (data.length > 0) await valuesBatchUpdate(data);
  return data.length;
}

function scoreOnePrediction(predA, predB, actA, actB, pointsResult, pointsExact) {
  if (predA === actA && predB === actB) return pointsExact;
  if (getResult(predA, predB) === getResult(actA, actB)) return pointsResult;
  return 0;
}

// Knockout-stage detection — mirrors the predictions page so the two agree
// on which fixtures carry an advancement pick.
function isKnockoutStage(stage) {
  if (!stage) return false;
  const s = String(stage).toLowerCase();
  return (
    s.startsWith("round of") ||
    s.startsWith("quarter") ||
    s.startsWith("semi") ||
    s.startsWith("third") ||
    s === "final"
  );
}

// penaltyGamble lives in ./_scoring (shared with score.js and the reporting
// endpoints) so the gamble math has exactly one definition.

// Extract the score that predictions should be judged against.
//
// Players predict the FULL-TIME score, where "full time" means after extra
// time (if any) but BEFORE penalties. So:
//   - Regular finish (group stage or knockout decided in 90'):
//       fullTime is the 90' score → use it.
//   - Knockout decided in extra time:
//       fullTime is the 120' score (90' + ET goals) → use it.
//   - Knockout decided on penalties:
//       fullTime is INFLATED by the penalty count (per football-data.org
//       convention — they treat penalties as part of fullTime). We can't use
//       it directly. Instead reconstruct the 120' score as
//       regularTime + extraTime.
//
// Returns { home, away } or { home: null, away: null } if no score available.
function extractPredictionScore(apiMatch) {
  const score = apiMatch && apiMatch.score;
  if (!score) return { home: null, away: null };

  const duration = score.duration || "REGULAR";

  if (duration === "PENALTY_SHOOTOUT") {
    // Use 120' score: regularTime + extraTime. Defensive on missing nodes.
    const reg = score.regularTime || {};
    const et = score.extraTime || {};
    const regH = reg.home != null ? reg.home : null;
    const regA = reg.away != null ? reg.away : null;
    if (regH == null || regA == null) {
      // Fall back to fullTime if regularTime is missing for some reason.
      // This shouldn't happen for a match that went to pens, but defensive.
      const ft = score.fullTime || {};
      return {
        home: ft.home != null ? ft.home : null,
        away: ft.away != null ? ft.away : null,
      };
    }
    const etH = et.home != null ? et.home : 0;
    const etA = et.away != null ? et.away : 0;
    return { home: regH + etH, away: regA + etA };
  }

  // Regular or extra-time finish: fullTime is exactly what we want
  // (90' for regular, 120' for ET).
  const ft = score.fullTime || {};
  return {
    home: ft.home != null ? ft.home : null,
    away: ft.away != null ? ft.away : null,
  };
}

function colLetter(idx0) {
  let n = idx0;
  let s = "";
  while (n >= 0) {
    s = String.fromCharCode(65 + (n % 26)) + s;
    n = Math.floor(n / 26) - 1;
  }
  return s;
}

function stageLabel(stage) {
  const map = {
    LAST_32: "Round of 32",
    LAST_16: "Round of 16",
    QUARTER_FINALS: "Quarter-final",
    SEMI_FINALS: "Semi-final",
    THIRD_PLACE: "Third place",
    FINAL: "Final",
    GROUP_STAGE: "Group stage",
  };
  return map[stage] || stage || "";
}

// ── events_json self-heal helpers ─────────────────────────────────────
// football-data reports a match as FINISHED with the correct final SCORE a few
// minutes before it finishes attributing SCORERS. events_json is written once,
// at the first FINISHED sync — so if that first write caught the feed mid-
// population, an incomplete goal list freezes in permanently (this is exactly
// how Mbappé's France v Iraq goals went missing from the Golden Guff). These
// helpers let the sync notice a short goal list and re-fetch to complete it.

// Count goal events in a stored events_json cell ({events,statistics} shape).
// Returns -1 for empty/unparseable so callers treat "unknown" as "refetch".
function storedGoalCount(raw) {
  try {
    const d = JSON.parse(raw);
    const ev = Array.isArray(d) ? d : (d && Array.isArray(d.events) ? d.events : []);
    return ev.filter((e) => e && e.kind === "goal").length;
  } catch {
    return -1;
  }
}

// True when a finished match's saved goal tally is fewer than its final score
// total — i.e. scorers are missing and we should re-fetch. Only fires when both
// scores are present and numeric. Own goals and penalties (in-play) both appear
// in goals[] and both count toward the score, so a complete list always equals
// score_a + score_b; a penalty-shootout row stores the after-ET score, which
// likewise matches its in-play goals. So this never false-fires on a complete
// match, and never triggers on a match with MORE events than the score.
function storedGoalsShortOfScore(raw, scoreA, scoreB) {
  if (String(scoreA).trim() === "" || String(scoreB).trim() === "") return false;
  const a = Number(scoreA), b = Number(scoreB);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
  const gc = storedGoalCount(raw);
  if (gc < 0) return true; // non-empty but unparseable, yet has a score → refetch
  return gc < a + b;
}

function londonDateTimeLabel(utcStr) {
  return new Date(utcStr).toLocaleString("en-GB", {
    timeZone: "Europe/London",
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

async function notifyFixtureRevealed({ team_a, team_b, flag_a, flag_b, stage, kickoff_utc }) {
  try {
    const to = process.env.ADMIN_NOTIFY_EMAIL;
    if (!to) return;
    const from = process.env.NOTIFY_FROM_EMAIL || "hello@pubquizdaily.com";
    // Resolve email link base URL. Order of preference:
    //  1. SITE_BASE_URL — manual override if someone really wants it
    //  2. URL — Netlify auto-sets this per deploy context. On prod it'll be
    //     https://guffbot.co.uk; on staging it'll be the netlify.app URL.
    //  3. Hard-coded production fallback for safety.
    const base =
      process.env.SITE_BASE_URL ||
      process.env.URL ||
      "https://guffbot.co.uk";
    const stageStr = stageLabel(stage);
    const when = kickoff_utc ? londonDateTimeLabel(kickoff_utc) : "TBC";
    const matchupPlain = `${team_a} v ${team_b}`;
    const matchupHtml = `${flag_a || ""} ${escapeHtml(team_a)} <span style="color:#888"> v </span> ${flag_b || ""} ${escapeHtml(team_b)}`;

    const subject = `🤖 New fixture: ${matchupPlain} (${stageStr})`;
    const text =
      `New ${stageStr} fixture confirmed:\n\n` +
      `${matchupPlain}\n` +
      `Kick-off: ${when}\n\n` +
      `It's now live for predictions.\n${base}/predictions.html\n\n— GuffBot`;
    const html =
      `<div style="font-family:system-ui,sans-serif;color:#1a1610;line-height:1.55">` +
      `<p style="font-size:1.05rem;margin:0 0 0.5rem"><strong>${escapeHtml(stageStr)} fixture confirmed</strong></p>` +
      `<p style="font-size:1.3rem;margin:0.4rem 0">${matchupHtml}</p>` +
      `<p style="color:#666;margin:0.4rem 0">Kick-off: ${escapeHtml(when)}</p>` +
      `<p style="color:#666;margin:0.8rem 0">It's now live for predictions.</p>` +
      `<p><a href="${base}/predictions.html" style="display:inline-block;background:#1d3557;color:#fff;padding:0.55rem 1rem;border-radius:4px;text-decoration:none;font-weight:600">View on World Guff →</a></p>` +
      `<hr style="border:none;border-top:1px solid #eee;margin:1rem 0">` +
      `<p style="color:#999;font-size:0.85rem;margin:0">— GuffBot</p>` +
      `</div>`;
    await sendEmail({ from, to, subject, text, html });
  } catch (e) {
    console.error("notifyFixtureRevealed failed", e);
  }
}

exports.handler = async (event, context) => {
  const startedAt = Date.now();

  try {
    const apiKey = process.env.FOOTBALL_DATA_API_KEY;
    if (!apiKey) {
      console.warn("FOOTBALL_DATA_API_KEY not set — skipping sync");
      return respond(200, { ok: false, reason: "no_api_key" });
    }

    const competition = process.env.SYNC_COMPETITION_CODE || "WC";

    // ── Fetch ALL WC matches (not just live) ───────────────────
    // We need scheduled matches too so we can pick up newly-confirmed
    // knockout team names. The free tier rate limit is 10/min; this is
    // one call every 5 minutes — well within budget.
    const url = `https://api.football-data.org/v4/competitions/${competition}/matches`;
    let apiRes;
    try {
      apiRes = await fetch(url, {
        headers: { "X-Auth-Token": apiKey, "X-Api-Version": "v4.1" },
        signal: AbortSignal.timeout(12000), // leaves room for parallel detail fetches below
      });
    } catch (fetchErr) {
      const isTimeout = fetchErr.name === "TimeoutError" || fetchErr.name === "AbortError";
      console.error(`football-data fetch ${isTimeout ? "timed out" : "failed"}:`, fetchErr.message);
      return respond(200, { ok: false, reason: isTimeout ? "fetch_timeout" : "fetch_error", error: fetchErr.message });
    }

    if (!apiRes.ok) {
      const text = await apiRes.text().catch(() => "");
      console.error("football-data API error", apiRes.status, text);
      return respond(200, {
        ok: false,
        reason: "api_error",
        status: apiRes.status,
      });
    }

    const data = await apiRes.json();
    const apiMatches = Array.isArray(data.matches) ? data.matches : [];

    // ── Read sheet state ──────────────────────────────────────
    // One batched read for all four ranges (counts as a single read request).
    const [fixtureRows, predRows, flagsRows, existingStateRows] = await getRanges([
      "fixtures!A:Z",
      "predictions!A:Z",
      "team_flags!A:B",
      "live_state!A:C",
    ]);

    // Current live_state payload (col B) — used to skip rewriting the snapshot
    // when nothing has changed, so idle minutes cost zero writes.
    let existingSnapshotJson = "[]";
    if (existingStateRows && existingStateRows.length >= 2) {
      existingSnapshotJson = (existingStateRows[1] && existingStateRows[1][1]) || "[]";
    }

    // Decide up front whether this run is in a live window. Drives whether we
    // spend per-match detail API calls and how often we touch the GP sheet.
    const nowDate = new Date();
    const liveWindow = detectLiveWindow(apiMatches, nowDate);
    const minuteNow = nowDate.getUTCMinutes();

    if (fixtureRows.length < 2) {
      return respond(200, { ok: true, message: "no fixtures" });
    }

    const fixtureHeaders = fixtureRows[0];
    const fixtures = toObjects(fixtureRows);

    const idxFixtureId = fixtureHeaders.indexOf("fixture_id");
    const idxTeamA = fixtureHeaders.indexOf("team_a");
    const idxTeamB = fixtureHeaders.indexOf("team_b");
    const idxFlagA = fixtureHeaders.indexOf("flag_a");
    const idxFlagB = fixtureHeaders.indexOf("flag_b");
    const idxLive = fixtureHeaders.indexOf("live");
    const idxScoreA = fixtureHeaders.indexOf("score_a");
    const idxScoreB = fixtureHeaders.indexOf("score_b");
    const idxApiMatchId = fixtureHeaders.indexOf("api_match_id"); // optional
    const idxEventsJson = fixtureHeaders.indexOf("events_json");  // optional
    const idxNotifiedAt = fixtureHeaders.indexOf("notified_at");  // optional (push)

    if (idxScoreA === -1 || idxScoreB === -1) {
      return respond(500, { ok: false, reason: "score columns missing" });
    }

    // Build flag lookup (team name → emoji)
    const flagByTeam = {};
    if (flagsRows && flagsRows.length > 1) {
      for (let i = 1; i < flagsRows.length; i++) {
        const [name, flag] = flagsRows[i] || [];
        if (name && flag) {
          flagByTeam[normaliseName(name)] = flag;
        }
      }
    }
    function flagFor(teamName) {
      return flagByTeam[normaliseName(teamName)] || "🏴";
    }

    // ── Match each API row to a sheet row ──────────────────────
    // We try in order:
    //   1. api_match_id column (most reliable, knockouts after bootstrap)
    //   2. team-name pair (group stage and any unbootstrapped rows)
    function findSheetRow(apiMatch) {
      if (idxApiMatchId !== -1) {
        const apiId = String(apiMatch.id);
        for (let i = 0; i < fixtures.length; i++) {
          if (String(fixtures[i].api_match_id || "") === apiId) {
            return { idx: i, row: fixtures[i] };
          }
        }
      }
      const homeName = apiMatch.homeTeam && apiMatch.homeTeam.name;
      const awayName = apiMatch.awayTeam && apiMatch.awayTeam.name;
      if (!homeName || !awayName) return null;
      for (let i = 0; i < fixtures.length; i++) {
        const f = fixtures[i];
        if (
          teamMatches(homeName, f.team_a) &&
          teamMatches(awayName, f.team_b)
        ) {
          return { idx: i, row: f };
        }
      }
      return null;
    }

    const liveSnapshot = [];
    const fixtureScoreUpdates = [];
    const fixtureNameUpdates = [];
    const fixtureWinnerUpdates = [];
    const matchInfoById = {}; // apiMatch.id → { fixtureId, sheetRowIdx, sheetRow }
    const notifyCandidates = []; // matches that just finished & not yet notified
    let scoresChanged = false;
    let winnersChanged = false;

    for (const apiMatch of apiMatches) {
      const homeName = apiMatch.homeTeam && apiMatch.homeTeam.name;
      const awayName = apiMatch.awayTeam && apiMatch.awayTeam.name;

      const found = findSheetRow(apiMatch);
      if (!found) continue;
      const sheetRowIdx = found.idx + 2;
      const sheetRow = found.row;

      // Remember the API id → sheet row mapping so we can attach per-match
      // detail (events/stats) after the loop.
      if (apiMatch.id != null) {
        matchInfoById[apiMatch.id] = { fixtureId: sheetRow.fixture_id, sheetRowIdx, sheetRow };
      }

      // ── KNOCKOUT NAMING ────────────────────────────────────
      const apiHasRealTeams =
        apiMatch.homeTeam &&
        apiMatch.homeTeam.id &&
        apiMatch.awayTeam &&
        apiMatch.awayTeam.id &&
        homeName &&
        awayName;
      const sheetHasPlaceholders =
        isPlaceholderTeamName(sheetRow.team_a) ||
        isPlaceholderTeamName(sheetRow.team_b);

      if (apiHasRealTeams && sheetHasPlaceholders) {
        const newTeamA = sheetNameForApi(homeName);
        const newTeamB = sheetNameForApi(awayName);
        fixtureNameUpdates.push({
          rowNumber: sheetRowIdx,
          fixture_id: sheetRow.fixture_id,
          team_a: newTeamA,
          team_b: newTeamB,
          flag_a: flagFor(newTeamA),
          flag_b: flagFor(newTeamB),
          stage: sheetRow.stage,
          kickoff_utc: sheetRow.kickoff_utc,
        });
      }

      // ── SCORE SYNC ─────────────────────────────────────────
      // Use the "for-prediction" score (90' for groups & regular knockouts;
      // 120' for knockouts going to ET or pens — penalties always excluded).
      const { home: apiHome, away: apiAway } = extractPredictionScore(apiMatch);

      const status = apiMatch.status || "";
      const minute = apiMatch.minute || null;
      const injuryTime = apiMatch.injuryTime || null;

      // See isUnresolvedKnockoutDraw above — guards a knockout tie briefly
      // (and wrongly) reported FINISHED at 90' before extra time kicks in.
      const unresolvedDraw = isUnresolvedKnockoutDraw(apiMatch, sheetRow, apiHome, apiAway);
      const effectiveStatus = unresolvedDraw ? "IN_PLAY" : status;

      // ── Full-time notification candidate ───────────────────
      // A match that has just FINISHED and hasn't been notified yet. Bounded
      // to recently-finished so enabling the feature never floods old results.
      if (
        idxNotifiedAt !== -1 &&
        effectiveStatus === "FINISHED" &&
        apiHome != null && apiAway != null &&
        !String(sheetRow.notified_at || "").trim()
      ) {
        const ko = new Date(sheetRow.kickoff_utc).getTime();
        if (!isNaN(ko) && nowDate.getTime() - ko <= NOTIFY_WINDOW_MS) {
          notifyCandidates.push({
            rowNumber: sheetRowIdx,
            fixture_id: sheetRow.fixture_id,
            team_a: sheetRow.team_a,
            team_b: sheetRow.team_b,
            score_a: apiHome,
            score_b: apiAway,
          });
        }
      }

      if (
        (effectiveStatus === "LIVE" || effectiveStatus === "IN_PLAY" || effectiveStatus === "PAUSED") &&
        apiHome != null &&
        apiAway != null
      ) {
        liveSnapshot.push({
          fixture_id: sheetRow.fixture_id,
          team_a: sheetRow.team_a,
          team_b: sheetRow.team_b,
          flag_a: sheetRow.flag_a || "",
          flag_b: sheetRow.flag_b || "",
          score_a: apiHome,
          score_b: apiAway,
          status: effectiveStatus,
          minute: minute || "?",
          injuryTime: injuryTime || null,
        });
      }

      if (apiHome != null && apiAway != null) {
        const sheetHomeStr = String(sheetRow.score_a ?? "");
        const sheetAwayStr = String(sheetRow.score_b ?? "");
        const sheetHome = sheetHomeStr === "" ? null : parseInt(sheetHomeStr);
        const sheetAway = sheetAwayStr === "" ? null : parseInt(sheetAwayStr);
        if (apiHome !== sheetHome || apiAway !== sheetAway) {
          scoresChanged = true;
          fixtureScoreUpdates.push({
            rowNumber: sheetRowIdx,
            score_a: apiHome,
            score_b: apiAway,
          });
        }
      }

      // ── ADVANCEMENT WINNER (knockouts only) ────────────────
      // When a knockout match finishes, record who actually went through
      // (A/B) and whether it took penalties. The API's score.winner reflects
      // the overall result including any shootout, which is exactly the
      // "who advances" answer we score the advancement pick against.
      if (isKnockoutStage(sheetRow.stage) && effectiveStatus === "FINISHED") {
        const apiScore = apiMatch.score || {};
        const winner = apiScore.winner || "";
        const duration = apiScore.duration || "";
        const actualWinner =
          winner === "HOME_TEAM" ? "A" : winner === "AWAY_TEAM" ? "B" : "";
        const wentToPens = duration === "PENALTY_SHOOTOUT" ? "TRUE" : "FALSE";
        if (actualWinner) {
          const sheetWinner = String(sheetRow.actual_winner ?? "");
          const sheetPens = String(sheetRow.went_to_pens ?? "");
          if (sheetWinner !== actualWinner || sheetPens !== wentToPens) {
            winnersChanged = true;
            fixtureWinnerUpdates.push({
              rowNumber: sheetRowIdx,
              fixture_id: sheetRow.fixture_id,
              actual_winner: actualWinner,
              went_to_pens: wentToPens,
            });
          }
        }
      }
    }

    // ── Per-match detail: events + statistics ──────────────────
    // For matches that are live (or finished within the last 150 min) fetch the
    // full match resource to get goals/bookings/substitutions/statistics — the
    // light competition list above doesn't carry these. Tolerant throughout:
    // any failure just means no timeline for that match this run; scores are
    // unaffected (they come from the list). No detail calls when nothing's on.
    const eventsJsonUpdates = [];
    // Only spend a detail call where it actually helps: live matches (for live
    // events/stats every run) and finished matches whose events_json hasn't
    // been saved yet. Without this, every match finished in the last 150 min
    // would be re-fetched every single minute for nothing — burning the API
    // rate budget and crowding out things like the backfill.
    const detailMatches = matchesNeedingDetail(apiMatches, nowDate).filter((m) => {
      const info = matchInfoById[m.id];
      if (!info) return false;
      if (LIVE_STATUSES.has(m.status)) return true; // live → always
      if (idxEventsJson === -1) return false;
      const row = info.sheetRow;
      const stored = String(row.events_json || "").trim();
      if (!stored) return true; // finished but never captured → fetch
      // Self-heal: re-fetch while the stored goal tally is short of the final
      // score (provider-lag freeze). Bounded by matchesNeedingDetail's 150-min
      // window, so it can't re-poll old matches every minute forever — the
      // admin backfill (?force=1) covers anything older than that window.
      return storedGoalsShortOfScore(stored, row.score_a, row.score_b);
    });
    if (detailMatches.length > 0) {
      const details = await Promise.all(
        detailMatches.map((m) => fetchMatchDetail(m.id, apiKey))
      );
      for (let i = 0; i < detailMatches.length; i++) {
        const detail = details[i];
        const info = matchInfoById[detailMatches[i].id];
        if (!detail || !info) continue;

        const events = normaliseEvents(detail);
        const statistics = normaliseStats(detail);

        // Attach to the live snapshot entry (if this match is currently live).
        const snapEntry = liveSnapshot.find((s) => s.fixture_id === info.fixtureId);
        if (snapEntry) {
          snapEntry.events = events;
          snapEntry.statistics = statistics;
        }

        // Persist final events once, when finished, if the column exists and
        // isn't already populated. Drives MyScores / calendar / backfill.
        if (detail.status === "FINISHED" && idxEventsJson !== -1) {
          const existing = String(info.sheetRow.events_json || "");
          const newGoals = events.filter((e) => e.kind === "goal").length;
          // Write when nothing's saved yet, or we've just fetched a strictly
          // more complete goal list than what's stored (self-heal for the
          // provider-lag freeze). Comparing goal counts means we never churn a
          // Sheets write once the list is complete, and never overwrite good
          // data with an equal-or-shorter list.
          if (!existing || newGoals > storedGoalCount(existing)) {
            eventsJsonUpdates.push({
              rowNumber: info.sheetRowIdx,
              json: JSON.stringify({ events, statistics }),
            });
          }
        }
      }
    }

    // ── Apply knockout name updates ────────────────────────────
    let predsWipedTotal = 0;
    for (const u of fixtureNameUpdates) {
      if (idxTeamA !== -1) {
        await updateCell(`fixtures!${colLetter(idxTeamA)}${u.rowNumber}`, u.team_a);
      }
      if (idxTeamB !== -1) {
        await updateCell(`fixtures!${colLetter(idxTeamB)}${u.rowNumber}`, u.team_b);
      }
      if (idxFlagA !== -1) {
        await updateCell(`fixtures!${colLetter(idxFlagA)}${u.rowNumber}`, u.flag_a);
      }
      if (idxFlagB !== -1) {
        await updateCell(`fixtures!${colLetter(idxFlagB)}${u.rowNumber}`, u.flag_b);
      }
      if (idxLive !== -1) {
        await updateCell(`fixtures!${colLetter(idxLive)}${u.rowNumber}`, "TRUE");
      }

      // Safety net: wipe any existing predictions for this fixture.
      const predHeaders = predRows[0] || [];
      const idxPFixId = predHeaders.indexOf("fixture_id");
      const idxPredA = predHeaders.indexOf("pred_a");
      const idxPredB = predHeaders.indexOf("pred_b");
      const idxPredPts = predHeaders.indexOf("points_awarded");
      if (idxPFixId >= 0 && idxPredA >= 0 && idxPredB >= 0) {
        for (let r = 1; r < predRows.length; r++) {
          const row = predRows[r];
          if (!row || !row.length) continue;
          if (row[idxPFixId] !== u.fixture_id) continue;
          const sheetRowNum = r + 1;
          await updateCell(`predictions!${colLetter(idxPredA)}${sheetRowNum}`, "");
          await updateCell(`predictions!${colLetter(idxPredB)}${sheetRowNum}`, "");
          if (idxPredPts >= 0) {
            await updateCell(`predictions!${colLetter(idxPredPts)}${sheetRowNum}`, "");
          }
          predsWipedTotal++;
        }
      }

      await notifyFixtureRevealed({
        team_a: u.team_a,
        team_b: u.team_b,
        flag_a: u.flag_a,
        flag_b: u.flag_b,
        stage: u.stage,
        kickoff_utc: u.kickoff_utc,
      });
    }

    // ── Apply score updates ────────────────────────────────────
    if (fixtureScoreUpdates.length > 0) {
      const colA = colLetter(idxScoreA);
      const colB = colLetter(idxScoreB);
      for (const u of fixtureScoreUpdates) {
        if (idxScoreB === idxScoreA + 1) {
          await batchUpdate(
            `fixtures!${colA}${u.rowNumber}:${colB}${u.rowNumber}`,
            [[u.score_a, u.score_b]]
          );
        } else {
          await batchUpdate(`fixtures!${colA}${u.rowNumber}`, [[u.score_a]]);
          await batchUpdate(`fixtures!${colB}${u.rowNumber}`, [[u.score_b]]);
        }
      }
    }

    // ── Apply advancement winner updates (knockouts) ───────────
    const idxActualWinner = fixtureHeaders.indexOf("actual_winner");
    const idxWentToPens = fixtureHeaders.indexOf("went_to_pens");
    if (fixtureWinnerUpdates.length > 0 && idxActualWinner !== -1) {
      for (const u of fixtureWinnerUpdates) {
        await batchUpdate(
          `fixtures!${colLetter(idxActualWinner)}${u.rowNumber}`,
          [[u.actual_winner]]
        );
        if (idxWentToPens !== -1) {
          await batchUpdate(
            `fixtures!${colLetter(idxWentToPens)}${u.rowNumber}`,
            [[u.went_to_pens]]
          );
        }
      }
    }

    // ── Recalculate points for affected fixtures ───────────────
    let predsRecalculated = 0;
    if (scoresChanged || winnersChanged) {
      const refreshedFixturesRows = await getRange("fixtures!A:Z");
      const refreshedFixtures = toObjects(refreshedFixturesRows);
      const fixtureMap = {};
      for (const f of refreshedFixtures) {
        if (f.fixture_id) fixtureMap[f.fixture_id] = f;
      }

      // Recalc any fixture whose score OR advancement winner just changed.
      // The winner case matters because a knockout that stays 0-0 and is
      // settled on penalties has no score change at full time, yet its
      // advancement bonus still needs awarding.
      const changedFixtureIds = new Set([
        ...fixtureScoreUpdates
          .map((u) => fixtures[u.rowNumber - 2])
          .filter(Boolean)
          .map((f) => f.fixture_id),
        ...fixtureWinnerUpdates.map((u) => u.fixture_id),
      ]);

      const predHeaders = predRows[0] || [];
      const idxPredA = predHeaders.indexOf("pred_a");
      const idxPredB = predHeaders.indexOf("pred_b");
      const idxFixId = predHeaders.indexOf("fixture_id");
      const idxPoints = predHeaders.indexOf("points_awarded");
      const idxPredAdvance = predHeaders.indexOf("pred_advance");

      if (idxPredA >= 0 && idxPredB >= 0 && idxFixId >= 0 && idxPoints >= 0) {
        const colPoints = colLetter(idxPoints);

        // Collect changed rows first, then write them in ONE contiguous range
        // request rather than one request per prediction. A goal in a 30-player
        // fixture used to be ~30 writes; this makes it a single write, keeping
        // us comfortably under the Sheets per-minute write quota.
        const changedByRow = new Map(); // sheetRowNum → newPoints
        for (let r = 1; r < predRows.length; r++) {
          const row = predRows[r];
          if (!row || !row.length) continue;
          const fid = row[idxFixId];
          if (!changedFixtureIds.has(fid)) continue;

          const fixture = fixtureMap[fid];
          if (!fixture) continue;

          const predAStr = row[idxPredA];
          const predBStr = row[idxPredB];
          if (predAStr === "" || predBStr === "" || predAStr == null || predBStr == null) {
            continue;
          }

          const predA = parseInt(predAStr);
          const predB = parseInt(predBStr);
          const actA = parseInt(fixture.score_a);
          const actB = parseInt(fixture.score_b);
          const pointsResult = parseInt(fixture.points_result || "2");
          const pointsExact = parseInt(fixture.points_exact || "5");

          const scorePts = scoreOnePrediction(
            predA,
            predB,
            actA,
            actB,
            pointsResult,
            pointsExact
          );
          // Penalty Lottery gamble, folded into the same points_awarded cell.
          const predAdvance = idxPredAdvance >= 0 ? row[idxPredAdvance] : "";
          const gamble = penaltyGamble(
            predA,
            predB,
            predAdvance,
            fixture.actual_winner,
            fixture.went_to_pens,
            fixture.points_advance
          );
          const newPoints = scorePts + gamble;

          const oldPoints = String(row[idxPoints] ?? "");
          if (oldPoints !== String(newPoints)) {
            changedByRow.set(r + 1, newPoints); // r+1 = sheet row number
          }
        }

        if (changedByRow.size > 0) {
          // Write ONLY the cells we actually computed, each as its own range,
          // in a single batched request. We must NOT rewrite the whole
          // min..max span: predictions are grouped by player, so one fixture's
          // rows are scattered across nearly the entire sheet. Refilling the
          // in-between rows from this run's start-of-run snapshot (`predRows`)
          // could stale-overwrite — revert to blank — any cell that another
          // concurrent write changed after the snapshot was read (an
          // overlapping/retried run, a player amend which blanks the points
          // cell in submit.js, or the admin recalc). Writing only the changed
          // cells closes that whole class of races while staying one request.
          const data = [];
          for (const [sheetRowNum, pts] of changedByRow) {
            data.push({
              range: `predictions!${colPoints}${sheetRowNum}`,
              values: [[pts]],
            });
          }
          await valuesBatchUpdate(data);
          predsRecalculated = changedByRow.size;
        }
      }
    }

    // ── Persist final events for finished matches (once per match) ──
    // One write per match at full time; skipped entirely if the optional
    // events_json column doesn't exist in the fixtures sheet.
    for (const u of eventsJsonUpdates) {
      try {
        await updateCell(`fixtures!${colLetter(idxEventsJson)}${u.rowNumber}`, u.json);
      } catch (e) {
        console.warn("events_json write failed:", e.message);
      }
    }

    // ── Score general predictions (auto, no manual recalc needed) ──
    // Picks up any GP where you've filled in correct_answer in the sheet.
    // Gated to live windows + every 5th minute so the every-minute cron
    // doesn't read/write the GP sheets needlessly when nothing is happening.
    // Isolated in its own try/catch: if GP scoring fails, the core score
    // sync above has already succeeded and must still report success.
    let gpsScored = 0;
    if (liveWindow || minuteNow % 5 === 0) {
      try {
        gpsScored = await scoreGeneralPredictions();
      } catch (e) {
        console.warn("general-prediction scoring failed:", e.message);
      }
    }

    // ── Write live_state snapshot ─────────────────────────────────
    // While ANY match is live we refresh every run, so the page always sees a
    // current "last sync" time and picks up stats/events the instant they
    // arrive (even if the scoreline itself is static at 0-0). When nothing is
    // live we only write if the snapshot actually changed — so truly idle
    // minutes (snapshot already "[]") cost zero Sheets writes. The live-window
    // cost is ~1 write/min, well within the 60/min quota.
    const newSnapshotJson = JSON.stringify(liveSnapshot);
    const liveActive = liveSnapshot.length > 0;
    const snapshotChanged = newSnapshotJson !== existingSnapshotJson;
    let stateWritten = false;
    if (liveActive || snapshotChanged) {
      const stateRow = [new Date().toISOString(), newSnapshotJson, liveSnapshot.length];
      try {
        await clearSheetData("live_state");
        await appendRow("live_state", stateRow);
        stateWritten = true;
      } catch (e) {
        console.warn("live_state write failed (sheet may not exist yet):", e.message);
      }
    }

    // ── Full-time notifications (web push) ─────────────────────────
    // Entirely isolated in try/catch — a notification failure must NEVER
    // affect the score sync. Only runs the minute a match newly finishes.
    let notificationsSent = 0;
    if (notifyCandidates.length > 0 && idxNotifiedAt !== -1) {
      try {
        // One batched read for all four ranges (counts as a single read request).
        const [freshPredRows, playerRows, subRows, gpRespRows] = await getRanges([
          "predictions!A:Z",
          "players!A:G",
          "push_subscriptions!A:E",
          "gp_responses!A:F",
        ]);
        const freshPreds = toObjects(freshPredRows);
        const allPlayers = toObjects(playerRows).filter((p) => p.player_id);
        const subObjs = toObjects(subRows);

        // Subscriptions grouped by player.
        const subsByPlayer = {};
        for (const s of subObjs) {
          if (!s.player_id || !s.endpoint) continue;
          (subsByPlayer[s.player_id] ||= []).push({
            endpoint: s.endpoint,
            keys: { p256dh: s.p256dh, auth: s.auth },
          });
        }

        // Current league position: total points (match + general) per player,
        // ranked high→low with ties sharing a rank — mirrors the leaderboard's
        // primary sort, which is enough for a "you're now Nth of M" line.
        const gpResp = toObjects(gpRespRows);
        const totals = {};
        for (const p of allPlayers) totals[p.player_id] = 0;
        for (const pr of freshPreds) {
          if (pr.player_id != null && pr.points_awarded !== "" && pr.points_awarded != null) {
            totals[pr.player_id] = (totals[pr.player_id] || 0) + parseInt(pr.points_awarded || "0");
          }
        }
        for (const r of gpResp) {
          if (r.player_id != null && r.points_awarded !== "" && r.points_awarded != null) {
            totals[r.player_id] = (totals[r.player_id] || 0) + parseInt(r.points_awarded || "0");
          }
        }
        const ranked = Object.keys(totals).sort((a, b) => totals[b] - totals[a]);
        const rankByPlayer = {};
        let lastPts = null, lastRank = 0;
        ranked.forEach((pid, i) => {
          if (totals[pid] === lastPts) rankByPlayer[pid] = lastRank;
          else { rankByPlayer[pid] = i + 1; lastRank = i + 1; lastPts = totals[pid]; }
        });
        const totalPlayers = allPlayers.length;

        // Send only if VAPID is configured and at least one device is subscribed.
        const vapidReady = push.vapidConfigured();
        if (vapidReady && subObjs.length > 0) {
          const notes = [];
          for (const c of notifyCandidates) {
            const fp = freshPreds.filter((p) => p.fixture_id === c.fixture_id);
            notes.push(...push.buildMatchNotifications(c, fp, rankByPlayer, totalPlayers, subsByPlayer));
          }
          const res = await push.sendAll(notes);
          notificationsSent = res.sent;
          // Structured log so a misconfig is diagnosable from Netlify logs:
          // notes=0 → join/prediction problem; failed with codes → push rejected
          // (e.g. 403 = VAPID key mismatch, 410/404 = stale endpoint).
          console.log("full-time push:", JSON.stringify({
            candidates: notifyCandidates.length,
            subs: subObjs.length,
            notes: notes.length,
            sent: res.sent,
            failed: res.failed,
            codes: res.codes,
          }));
        } else {
          console.log("full-time push: not sending", JSON.stringify({
            vapidReady, subs: subObjs.length, candidates: notifyCandidates.length,
          }));
        }

        // Consume the full-time event (stamp notified_at) ONLY once push is
        // actually configured — i.e. we've had a real chance to send. If VAPID
        // isn't set up, leave notified_at blank so these matches fire the moment
        // it is, instead of being silently swallowed. A send *failure* throws to
        // the catch below and also skips marking, so it retries next run too.
        // (When VAPID is ready but nobody is subscribed there's genuinely
        // nothing to send, so we still mark — re-checking would be pointless.)
        if (vapidReady) {
          for (const c of notifyCandidates) {
            try {
              await updateCell(`fixtures!${colLetter(idxNotifiedAt)}${c.rowNumber}`, new Date().toISOString());
            } catch { /* ignore individual write errors */ }
          }
        } else {
          console.warn("full-time notifications: VAPID not configured — leaving notified_at blank so matches re-fire once it is");
        }
      } catch (e) {
        console.warn("full-time notifications failed:", e.message);
      }
    }

    return respond(200, {
      ok: true,
      api_matches: apiMatches.length,
      live_window: liveWindow,
      score_updates: fixtureScoreUpdates.length,
      name_updates: fixtureNameUpdates.length,
      events_persisted: eventsJsonUpdates.length,
      preds_recalculated: predsRecalculated,
      preds_wiped: predsWipedTotal,
      gps_scored: gpsScored,
      live_now: liveSnapshot.length,
      state_written: stateWritten,
      notify_column_present: idxNotifiedAt !== -1,
      notify_candidates: notifyCandidates.length,
      notifications_sent: notificationsSent,
      duration_ms: Date.now() - startedAt,
    });
  } catch (e) {
    console.error("sync-scores failed", e);
    return respond(500, { ok: false, error: e.message });
  }
};

// Cron: every minute during the tournament, for ~1-minute-fresh live data.
// Writes are change-conditional (idle minutes do no Sheets writes) and per-match
// detail calls only happen during live windows, so the higher frequency stays
// well within both the football-data and Google Sheets quotas.
// REVERT to "*/5 * * * *" after the tournament to cut idle invocations.
//
// Disabled 20 Jul 2026: football-data.org subscription cancelled (final was
// 19 Jul), so the automatic schedule is commented out to stop this firing
// every minute against a dead API key. exports.handler above is untouched —
// the function can still be triggered manually if ever needed.
// exports.config = {
//   schedule: "* * * * *",
// };
