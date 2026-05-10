// Scheduled function: pulls World Cup live/finished match data from
// football-data.org every 5 minutes and updates the fixtures sheet.
//
// Required env vars:
//   FOOTBALL_DATA_API_KEY  — API token from https://www.football-data.org/
//   GOOGLE_SHEET_ID        — already configured for other functions
//
// Optional env vars:
//   SYNC_COMPETITION_CODE  — defaults to "WC" (FIFA World Cup)

const {
  getRange,
  toObjects,
  batchUpdate,
  appendRow,
  clearSheetData,
  respond,
} = require("./_sheets");

// Map football-data.org team names to whatever you put in your fixtures sheet.
// Add entries here whenever the API name doesn't exactly match yours.
// e.g.   "United States": "USA"
const TEAM_NAME_OVERRIDES = {
  // Common variants (extend as needed once the WC draw is confirmed)
  "United States": "USA",
  "Korea Republic": "South Korea",
  "Côte d'Ivoire": "Ivory Coast",
  "IR Iran": "Iran",
  "Türkiye": "Turkey",
};

function normaliseName(s) {
  return String(s || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "") // strip accents
    .replace(/\s+/g, " ");
}

function teamMatches(apiName, sheetName) {
  if (!apiName || !sheetName) return false;
  const a = normaliseName(apiName);
  const b = normaliseName(sheetName);
  if (a === b) return true;
  // Check overrides
  const override = TEAM_NAME_OVERRIDES[apiName];
  if (override && normaliseName(override) === b) return true;
  return false;
}

function getResult(a, b) {
  if (a > b) return "H";
  if (b > a) return "A";
  return "D";
}

// Compute points for a single prediction against a (possibly in-progress) score
function scoreOnePrediction(predA, predB, actA, actB, pointsResult, pointsExact) {
  if (predA === actA && predB === actB) return pointsExact;
  if (getResult(predA, predB) === getResult(actA, actB)) return pointsResult;
  return 0;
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

    // ── Fetch in-play + recently-finished matches ─────────────
    // We pull a wider set than just LIVE so we also catch FT transitions.
    const url = `https://api.football-data.org/v4/competitions/${competition}/matches?status=LIVE,IN_PLAY,PAUSED,FINISHED`;

    const apiRes = await fetch(url, {
      headers: { "X-Auth-Token": apiKey },
    });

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
    const [fixtureRows, predRows] = await Promise.all([
      getRange("fixtures!A:L"),
      getRange("predictions!A:G"),
    ]);

    if (fixtureRows.length < 2) {
      return respond(200, { ok: true, message: "no fixtures" });
    }

    const fixtureHeaders = fixtureRows[0];
    const fixtures = toObjects(fixtureRows);

    const idxScoreA = fixtureHeaders.indexOf("score_a");
    const idxScoreB = fixtureHeaders.indexOf("score_b");
    if (idxScoreA === -1 || idxScoreB === -1) {
      return respond(500, { ok: false, reason: "score columns missing" });
    }

    // ── Match each API result to a fixture row ────────────────
    const liveSnapshot = []; // for live_state tab
    const fixtureUpdates = []; // { rowNumber, score_a, score_b }
    let scoresChanged = false;

    for (const apiMatch of apiMatches) {
      const homeName = apiMatch.homeTeam && apiMatch.homeTeam.name;
      const awayName = apiMatch.awayTeam && apiMatch.awayTeam.name;
      if (!homeName || !awayName) continue;

      // Find fixture by team-name pair
      let sheetRowIdx = -1; // 1-indexed sheet row (header is row 1, so first data row is 2)
      let sheetRow = null;
      for (let i = 0; i < fixtures.length; i++) {
        const f = fixtures[i];
        if (
          teamMatches(homeName, f.team_a) &&
          teamMatches(awayName, f.team_b)
        ) {
          sheetRowIdx = i + 2; // 1-based, plus header
          sheetRow = f;
          break;
        }
      }

      if (!sheetRow) continue; // not in our fixtures (e.g. group-stage match for unrelated team)

      const score = apiMatch.score && apiMatch.score.fullTime;
      const apiHome = score && score.home != null ? score.home : null;
      const apiAway = score && score.away != null ? score.away : null;
      if (apiHome == null || apiAway == null) continue; // no score yet

      // Read what the sheet currently has
      const sheetHomeStr = String(sheetRow.score_a ?? "");
      const sheetAwayStr = String(sheetRow.score_b ?? "");
      const sheetHome = sheetHomeStr === "" ? null : parseInt(sheetHomeStr);
      const sheetAway = sheetAwayStr === "" ? null : parseInt(sheetAwayStr);

      // Live state snapshot — even if score hasn't changed, we always refresh
      // the live_state tab so the banner shows current minute / status.
      const status = apiMatch.status || "";
      const minute = apiMatch.minute || null; // string like "73" for in-play, null otherwise

      if (status === "LIVE" || status === "IN_PLAY" || status === "PAUSED") {
        liveSnapshot.push({
          fixture_id: sheetRow.fixture_id,
          team_a: sheetRow.team_a,
          team_b: sheetRow.team_b,
          flag_a: sheetRow.flag_a || "",
          flag_b: sheetRow.flag_b || "",
          score_a: apiHome,
          score_b: apiAway,
          status,
          minute: minute || "?",
        });
      }

      // Score changed? Schedule a sheet update.
      if (apiHome !== sheetHome || apiAway !== sheetAway) {
        scoresChanged = true;
        fixtureUpdates.push({
          rowNumber: sheetRowIdx,
          score_a: apiHome,
          score_b: apiAway,
        });
      }
    }

    // ── Apply fixture score updates (one cell at a time — small N) ──
    if (fixtureUpdates.length > 0) {
      // Compute column letters for score_a / score_b
      const colA = String.fromCharCode(65 + idxScoreA);
      const colB = String.fromCharCode(65 + idxScoreB);
      for (const u of fixtureUpdates) {
        // Use a 2-cell range like "fixtures!H5:I5" since the columns are adjacent.
        // But guard for non-adjacency too.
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

    // ── Recalculate points for affected fixtures ──────────────
    // We only touch predictions for fixtures whose score actually changed.
    // (Recalculating *all* predictions on every poll would burn write quota.)
    let predsRecalculated = 0;
    if (scoresChanged) {
      // Need a fresh read of fixtures since we just wrote new scores.
      const refreshedFixturesRows = await getRange("fixtures!A:L");
      const refreshedFixtures = toObjects(refreshedFixturesRows);
      const fixtureMap = {};
      for (const f of refreshedFixtures) {
        if (f.fixture_id) fixtureMap[f.fixture_id] = f;
      }

      const changedFixtureIds = new Set(
        fixtureUpdates
          .map((u) => fixtures[u.rowNumber - 2])
          .filter(Boolean)
          .map((f) => f.fixture_id)
      );

      const predHeaders = predRows[0] || [];
      const idxPredA = predHeaders.indexOf("pred_a");
      const idxPredB = predHeaders.indexOf("pred_b");
      const idxFixId = predHeaders.indexOf("fixture_id");
      const idxPoints = predHeaders.indexOf("points_awarded");

      if (idxPredA >= 0 && idxPredB >= 0 && idxFixId >= 0 && idxPoints >= 0) {
        const colPoints = String.fromCharCode(65 + idxPoints);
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

          const newPoints = scoreOnePrediction(
            predA,
            predB,
            actA,
            actB,
            pointsResult,
            pointsExact
          );
          const oldPoints = String(row[idxPoints] ?? "");
          if (oldPoints !== String(newPoints)) {
            const sheetRowNum = r + 1; // 1-based, header is row 1
            await batchUpdate(
              `predictions!${colPoints}${sheetRowNum}`,
              [[newPoints]]
            );
            predsRecalculated++;
          }
        }
      }
    }

    // ── Write live_state snapshot ─────────────────────────────
    // Single-row tab: clear it, then write the snapshot as a single JSON cell
    // so we keep the schema simple.
    const stateRow = [
      new Date().toISOString(),
      JSON.stringify(liveSnapshot),
      liveSnapshot.length,
    ];
    try {
      await clearSheetData("live_state");
      await appendRow("live_state", stateRow);
    } catch (e) {
      console.warn("live_state write failed (sheet may not exist yet):", e.message);
    }

    return respond(200, {
      ok: true,
      api_matches: apiMatches.length,
      score_updates: fixtureUpdates.length,
      preds_recalculated: predsRecalculated,
      live_now: liveSnapshot.length,
      duration_ms: Date.now() - startedAt,
    });
  } catch (e) {
    console.error("sync-scores failed", e);
    return respond(500, { ok: false, error: e.message });
  }
};

// Cron: every 5 minutes, all the time.
// (When the tournament's idle, the function still runs but returns quickly
// because the football-data API will report no live matches.)
exports.config = {
  schedule: "*/5 * * * *",
};
