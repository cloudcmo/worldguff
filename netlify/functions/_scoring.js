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

module.exports = { penaltyGamble };
