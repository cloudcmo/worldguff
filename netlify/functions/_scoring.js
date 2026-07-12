// Shared scoring helpers. Single source of truth so every consumer — the live
// sync (sync-scores.js), the admin recalc (score.js), and the reporting
// endpoints (my-scores.js, tournament-stats.js) — computes the Penalty Lottery
// identically. Do NOT re-inline this logic anywhere; require it from here.

// Penalty Lottery — a SYMMETRIC shootout gamble. Only a player who predicted a
// DRAW (predA === predB, i.e. they reckon it goes to pens) may bet on who wins
// the shootout. It resolves ONLY if the match actually WENT TO PENS:
//   • right pick  → +points_advance
//   • wrong pick  → -points_advance
//   • sat it out  →  0   (blank / "NONE" pred_advance)
// A decisive prediction never gambles, and a predicted draw that gets settled in
// normal/extra time (no pens) simply voids — no minus. points_advance is the
// stake, tunable per fixture in the sheet.
function penaltyGamble(predA, predB, predAdvance, actualWinner, wentToPens, pointsAdvanceRaw) {
  if (predA !== predB) return 0;                                  // draws only
  if (String(wentToPens).trim().toUpperCase() !== "TRUE") return 0; // pens only
  const pick = String(predAdvance || "").trim().toUpperCase();
  if (pick !== "A" && pick !== "B") return 0;                     // sat it out
  const stake = parseInt(pointsAdvanceRaw || "0", 10);
  if (!stake || isNaN(stake)) return 0;
  const aw = String(actualWinner || "").trim().toUpperCase();
  if (aw !== "A" && aw !== "B") return 0;                         // no winner recorded
  return pick === aw ? stake : -stake;
}

// ── Double points ────────────────────────────────────────────────────────
// A fixture carries "double points" when its points_result/points_exact are
// elevated ABOVE the normal rate for its own stage — not above some fixed
// historical number. The normal rate itself climbs every round (Group 2/5,
// Round of 32 3/6, Round of 16 4/8, ...), so comparing against a flat
// threshold (the old code used "points_result >= 4 || points_exact >= 10",
// calibrated back when 4/10 only ever meant a marquee GROUP-stage fixture)
// starts flagging every ORDINARY fixture in a later round as "double" the
// moment that round's own baseline reaches the threshold — which is exactly
// what happened once Round of 16's baseline hit 4/8 (e.g. Canada v Morocco
// got called "double points" in the GuffBot commentary despite carrying the
// same points as every other Round of 16 tie).
//
// Fix: compare each fixture's points_result against the MODAL (most common)
// points_result among all fixtures sharing its stage. Fixtures on the round's
// normal rate are never flagged, however high that rate climbs; only a
// fixture bumped above its own round's baseline (e.g. every England match)
// counts as double. Needs the full fixture list (all stages) to compute.
function stageBaselines(fixtures) {
  const counts = {}; // stage -> { points_result -> occurrences }
  for (const f of fixtures || []) {
    const stage = f && f.stage;
    const pr = parseInt(f && f.points_result, 10);
    if (!stage || !pr) continue;
    (counts[stage] ||= {});
    counts[stage][pr] = (counts[stage][pr] || 0) + 1;
  }
  const baseline = {};
  for (const stage of Object.keys(counts)) {
    let bestPr = null;
    let bestCount = -1;
    for (const [prStr, n] of Object.entries(counts[stage])) {
      if (n > bestCount) {
        bestCount = n;
        bestPr = parseInt(prStr, 10);
      }
    }
    baseline[stage] = bestPr;
  }
  return baseline;
}

// `baselines` is the output of stageBaselines() over the FULL fixture list.
// Returns false (never "double") for a stage we have no baseline for yet.
function isDoublePoints(fixture, baselines) {
  if (!fixture || !baselines) return false;
  const base = baselines[fixture.stage];
  if (base == null) return false;
  const pr = parseInt(fixture.points_result || "0", 10);
  return pr > base;
}

// ── Final-table tiebreak: nearness to the Final's first-goal minute ─────
// Players tied on points are separated by how close their "minute of the
// first goal in the World Cup Final" general prediction was to the actual
// minute (absolute distance, either side counts the same). A predicted 0
// means "no goals, even after extra time"; if the Final really is goalless
// the actual is 0 and nearness-to-zero applies naturally.
//
// The question is identified by an optional `tiebreak` column on the
// general_predictions tab (TRUE on that row), falling back to a question-text
// match on "first goal" + "final". The tiebreak only ACTIVATES once that
// GP's correct_answer is filled in (i.e. after the Final) — before that,
// { active: false } and the table sorts exactly as it always has.
//
// Returns { active, gp_id, actual, distByPlayer } where distByPlayer maps
// player_id → |answer − actual|. Players with no numeric answer are simply
// absent (callers treat missing as Infinity: never predicted → ranked below
// anyone who did, when tied on points).
function firstGoalTiebreak(gps, gpResponses) {
  const truthy = (v) => String(v || "").trim().toUpperCase() === "TRUE";
  let gp = (gps || []).find((g) => g && truthy(g.tiebreak));
  if (!gp) {
    gp = (gps || []).find(
      (g) => g && /first goal/i.test(g.question || "") && /final/i.test(g.question || "")
    );
  }
  if (!gp || !gp.gp_id) return { active: false, gp_id: null, actual: null, distByPlayer: {} };

  const correct = String(gp.correct_answer ?? "").trim();
  const actual = correct === "" ? NaN : parseFloat(correct);
  if (isNaN(actual)) return { active: false, gp_id: gp.gp_id, actual: null, distByPlayer: {} };

  const distByPlayer = {};
  for (const r of gpResponses || []) {
    if (!r || r.gp_id !== gp.gp_id || !r.player_id) continue;
    const v = parseFloat(String(r.answer ?? "").trim());
    if (!isNaN(v)) distByPlayer[r.player_id] = Math.abs(v - actual);
  }
  return { active: true, gp_id: gp.gp_id, actual, distByPlayer };
}

module.exports = { penaltyGamble, stageBaselines, isDoublePoints, firstGoalTiebreak };
