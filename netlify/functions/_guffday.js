// Shared "guff day" date helpers — a guff day runs 07:00 UK to 06:59 UK the
// next calendar day, so a 2am/5am UK kickoff belongs to the previous day's
// bucket. Used anywhere fixtures need to be grouped by "day" rather than
// by exact kickoff timestamp (daily-guff.js, tournament-stats.js).
//
// Extracted from daily-guff.js on 8 Jul 2026 so tournament-stats.js could
// reuse the exact same boundary logic for its tournament-wide, multi-day
// aggregates (Snakes & Ladders all-time) without redefining it and risking
// the two falling out of sync. Behaviour is unchanged from the original
// inline copy in daily-guff.js.

const GUFF_DAY_OFFSET_HOURS = 7;

function londonDateKey(utcStr) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/London",
    year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(new Date(utcStr));
  const y = parts.find((p) => p.type === "year").value;
  const m = parts.find((p) => p.type === "month").value;
  const d = parts.find((p) => p.type === "day").value;
  return `${y}-${m}-${d}`;
}

function guffDayKey(utcStr) {
  const shifted = new Date(new Date(utcStr).getTime() - GUFF_DAY_OFFSET_HOURS * 3600 * 1000);
  return londonDateKey(shifted.toISOString());
}

// Representative human label for a guff day, e.g. "Thursday, 11 June".
function guffDayLabel(guffDayKeyStr) {
  const noonUtc = `${guffDayKeyStr}T12:00:00Z`;
  return new Date(noonUtc).toLocaleDateString("en-GB", {
    timeZone: "Europe/London",
    weekday: "long", day: "numeric", month: "long",
  });
}

function guffDayWeekday(guffDayKeyStr) {
  const noonUtc = `${guffDayKeyStr}T12:00:00Z`;
  return new Date(noonUtc).toLocaleDateString("en-GB", {
    timeZone: "Europe/London",
    weekday: "long",
  });
}

function currentGuffDayKey() {
  const nowShifted = new Date(Date.now() - GUFF_DAY_OFFSET_HOURS * 3600 * 1000);
  return londonDateKey(nowShifted.toISOString());
}

// Short label used by chart axes etc — "11 Jun".
function guffDayShortLabel(guffDayKeyStr) {
  const noonUtc = `${guffDayKeyStr}T12:00:00Z`;
  return new Date(noonUtc).toLocaleDateString("en-GB", {
    timeZone: "Europe/London",
    day: "numeric", month: "short",
  });
}

module.exports = {
  GUFF_DAY_OFFSET_HOURS,
  londonDateKey,
  guffDayKey,
  guffDayLabel,
  guffDayWeekday,
  currentGuffDayKey,
  guffDayShortLabel,
};
