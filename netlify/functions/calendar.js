/* ════════════════════════════════════════════════════════════════════
   CALENDAR — the subscribable fixtures feed.

   Emits a valid iCalendar (RFC 5545) document covering all 104 World Cup
   fixtures, served at a stable URL so calendar apps (Apple/Google/Outlook)
   can SUBSCRIBE to it and re-poll as the tournament unfolds.

   What updates on each client re-poll, for free, via the existing sync:
     • Knockout placeholders ("Winner Group A") → real team names.
     • The title's "v" → the final score, once a match is FINISHED.
     • Kickoff time, if a fixture is ever rescheduled.

   DESIGN RULES
   ────────────
   • Stable UID per fixture. The UID is derived from fixture_id (m001…m104),
     NEVER from team names — so when "Winner Group A" resolves to "England",
     calendar clients UPDATE the existing event instead of creating a
     duplicate. This is the single most important correctness property here.

   • Scores are post-match only. We show the score once status === FINISHED.
     We deliberately do NOT chase live scores: subscribed feeds are polled
     slowly by clients (Google often ~24h), so "live" would just be wrong and
     confusing. The site is where live scores live; the calendar is the
     plan-your-day layer that settles to the final result afterwards.

   • Venue-optional. If the sheet has no venue column yet, LOCATION is simply
     omitted. Add a `venue` column later and it lights up with zero code
     changes here.

   • Every event's URL field points at the leaderboard, so the calendar is a
     quiet funnel back to the table.

   The feed reads the SAME fixtures source the rest of the site reads. To keep
   this drop-in, fixture loading is isolated in loadFixtures() — wire it to
   your existing sheet helper (see the note in that function).
   ════════════════════════════════════════════════════════════════════ */

"use strict";

const { getRange, toObjects, respond } = require("./_sheets");
const { getBroadcaster } = require("./_broadcasters");

const SITE = "https://guffbot.co.uk";
const LEADERBOARD_URL = `${SITE}/leaderboard.html`;
const LIVE_MATCH_URL = `${SITE}/live-match.html`;
const CAL_NAME = "World Guff — World Cup Fixtures";
const CAL_DESC = "All 104 fixtures. Scores fill in after each match. Live scores & table: " + LIVE_MATCH_URL;

/* ── iCal text helpers ─────────────────────────────────────────────── */

// Escape per RFC 5545 §3.3.11: backslash, semicolon, comma, newline.
// (Colons do NOT need escaping in TEXT values.)
function escText(v) {
  return String(v == null ? "" : v)
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\r?\n/g, "\\n");
}

// Fold lines to <=75 octets per RFC 5545 §3.1, continuation lines start with
// a single space. We measure in UTF-8 bytes, not characters, because flag
// emoji are multi-byte and naive char-slicing would corrupt them.
function fold(line) {
  const bytes = Buffer.from(line, "utf8");
  if (bytes.length <= 75) return line;
  const out = [];
  let start = 0;
  let limit = 75; // first line: 75; continuation lines: 74 (leading space)
  while (start < bytes.length) {
    let end = Math.min(start + limit, bytes.length);
    // Don't split a multi-byte UTF-8 sequence: back off until `end` sits on a
    // lead byte (not a 10xxxxxx continuation byte).
    while (end < bytes.length && (bytes[end] & 0xc0) === 0x80) end--;
    const chunk = bytes.slice(start, end).toString("utf8");
    out.push(start === 0 ? chunk : " " + chunk);
    start = end;
    limit = 74;
  }
  return out.join("\r\n");
}

// Format a Date as a UTC iCal timestamp: 20260611T160000Z
function icalUTC(d) {
  return d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
}

/* ── Event building ────────────────────────────────────────────────── */

// Flags fall back to a neutral black flag for unresolved knockout slots,
// matching the placeholder convention used elsewhere on the site.
function flag(f) {
  return (f && String(f).trim()) || "🏴";
}

function hasScore(fx) {
  return fx.score_a !== "" && fx.score_a != null &&
         fx.score_b !== "" && fx.score_b != null;
}

// A match is treated as finished when it carries a score. This mirrors how
// leaderboard.js decides a fixture is "done" (it awards points purely on the
// presence of score_a/score_b), so the calendar and the table never disagree.
// If a `status` column exists and says FINISHED, that counts too — but we
// don't REQUIRE it, because the sheet's source of truth is the score itself.
function isFinished(fx) {
  if (hasScore(fx)) return true;
  const s = String(fx.status || "").toUpperCase();
  return s === "FINISHED" || s === "FT" || s === "COMPLETE" || s === "COMPLETED";
}

// Stage prefix shown at the very start of the title, left of the flags/teams,
// e.g. "R32 🇧🇷 Brazil v Japan 🇯🇵". Maps the sheet's stage/round label to a
// short tag. Group games become "Grp A"; the third-place play-off gets 💩.
// Unknown/empty stages return "" so we never prepend a wrong guess.
function stagePrefix(fx) {
  const raw = String(fx.round || fx.stage || fx.group || "").trim();
  if (!raw) return "";
  const s = raw.toLowerCase();
  if (s === "group stage") return "Grp";
  if (s.startsWith("group")) return raw.replace(/^group\b/i, "Grp"); // "Group A" → "Grp A"
  if (s.includes("round of 32") || s === "r32" || s === "last_32") return "R32";
  if (s.includes("round of 16") || s === "r16" || s === "last_16") return "R16";
  if (s.startsWith("quarter") || s === "qf" || s.includes("quarter_final")) return "QF";
  if (s.startsWith("semi") || s === "sf" || s.includes("semi_final")) return "SF";
  if (s.startsWith("third") || s.includes("third_place") || s.includes("3rd")) return "💩";
  if (s === "final" || s === "f" || s === "the final") return "F";
  return "";
}

// Title: "R32 🏴 England v Croatia 🇭🇷 · ITV1" → after FT "R32 🏴 England 2–1 Croatia 🇭🇷".
// Stage tag leads; broadcaster appended before kickoff only — once it's a
// scoreline it's redundant. Same VEVENT, same UID — the "v" simply becomes the score.
function buildTitle(fx) {
  const a = fx.team_a || "TBD";
  const b = fx.team_b || "TBD";
  const finished = isFinished(fx) && hasScore(fx);
  const middle = finished ? `${fx.score_a}–${fx.score_b}` : "v";
  const prefix = stagePrefix(fx);
  const lead = prefix ? `${prefix} ` : "";
  const base = `${lead}${flag(fx.flag_a)} ${a} ${middle} ${b} ${flag(fx.flag_b)}`;
  if (finished) return base;
  const broadcaster = getBroadcaster(fx.team_a, fx.team_b, _broadcasterOverrides);
  if (!broadcaster) return base;
  const label = /^itv/i.test(broadcaster) ? `${broadcaster} 🙄` : broadcaster;
  return `${base} · ${label}`;
}

// Goalscorers line for a finished match, read from the backfilled/synced
// events_json column. "Scorers — England: Kane 12', 64' (pen). France: Mbappé 40'."
// Returns "" when there's no event data (so nothing changes for older feeds).
function scorersLine(fx) {
  if (!fx.events_json) return "";
  let data;
  try { data = JSON.parse(fx.events_json); } catch { return ""; }
  const goals = (data && Array.isArray(data.events) ? data.events : []).filter((e) => e.kind === "goal");
  if (!goals.length) return "";
  const fmt = (g) => {
    const tag = g.goalType === "PENALTY" ? " (pen.)" : g.goalType === "OWN" ? " (o.g.)" : "";
    const min = g.minute == null ? "" : ` ${g.minute}'`;
    return `${g.player || "?"}${min}${tag}`.trim();
  };
  const a = goals.filter((g) => g.side === "A").map(fmt);
  const b = goals.filter((g) => g.side === "B").map(fmt);
  const parts = [];
  if (a.length) parts.push(`${fx.team_a}: ${a.join(", ")}`);
  if (b.length) parts.push(`${fx.team_b}: ${b.join(", ")}`);
  return parts.length ? "Scorers — " + parts.join(". ") + "." : "";
}

// A short context line for the body: round/group + broadcaster + score/status.
function buildDescription(fx) {
  const bits = [];
  const round = fx.round || fx.stage || fx.group || "";
  if (round) bits.push(String(round));
  const broadcaster = getBroadcaster(fx.team_a, fx.team_b, _broadcasterOverrides);
  if (broadcaster) bits.push(`Watch live on ${broadcaster} (UK)`);
  if (isFinished(fx) && hasScore(fx)) {
    bits.push("Full time.");
    const scorers = scorersLine(fx);
    if (scorers) bits.push(scorers);
  } else {
    bits.push("Score appears here after the match.");
  }
  bits.push("Live scores & table: " + LIVE_MATCH_URL);
  // Join with REAL newlines; escText() turns them into the literal \n that
  // the iCal TEXT type requires. (Don't pre-escape here, or it double-escapes.)
  return bits.join("\n");
}

function buildEvent(fx, dtstamp) {
  const start = new Date(fx.kickoff_utc);
  if (isNaN(start)) return null; // skip rows without a usable kickoff
  // Football matches run ~2h wall-clock (90' + half-time + stoppage). Good
  // enough for a calendar block; we're not timing the whistle.
  const end = new Date(start.getTime() + 2 * 60 * 60 * 1000);

  const lines = [
    "BEGIN:VEVENT",
    // Stable, globally-unique, derived from fixture_id — the keystone.
    `UID:${fx.fixture_id}@guffbot.co.uk`,
    `DTSTAMP:${dtstamp}`,
    `DTSTART:${icalUTC(start)}`,
    `DTEND:${icalUTC(end)}`,
    `SUMMARY:${escText(buildTitle(fx))}`,
    `DESCRIPTION:${escText(buildDescription(fx))}`,
    `URL:${LIVE_MATCH_URL}`,
  ];

  // Venue-optional: only emit LOCATION if the sheet actually has one.
  const venue = String(fx.venue || fx.location || "").trim();
  if (venue) lines.push(`LOCATION:${escText(venue)}`);

  // SEQUENCE bumps when content changes so clients treat it as an update.
  // A cheap monotonic-ish value: finished matches rank above scheduled ones,
  // and a resolved team name ranks above a placeholder. This nudges stubborn
  // clients to refresh the event rather than keep a stale copy.
  let seq = 0;
  if (fx.team_a && !/^(winner|runner|best|loser|tbd)/i.test(fx.team_a)) seq += 1;
  if (isFinished(fx)) seq += 2;
  // Bump again once scorers are attached, so clients refresh the event to pick
  // up the goalscorer line that the backfill/sync adds after full time.
  if (scorersLine(fx)) seq += 4;
  lines.push(`SEQUENCE:${seq}`);

  lines.push("END:VEVENT");
  return lines.join("\r\n");
}

/* ── Feed assembly ─────────────────────────────────────────────────── */

function buildICS(fixtures) {
  const dtstamp = icalUTC(new Date());
  const head = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//World Guff//Fixtures Feed//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    `X-WR-CALNAME:${escText(CAL_NAME)}`,
    `NAME:${escText(CAL_NAME)}`,
    `X-WR-CALDESC:${escText(CAL_DESC)}`,
    // Refresh hints — advisory only; clients (esp. Google) often ignore them
    // and poll on their own schedule. Harmless to include for those that obey.
    "REFRESH-INTERVAL;VALUE=DURATION:PT12H",
    "X-PUBLISHED-TTL:PT12H",
  ];

  const events = fixtures
    .map((fx) => buildEvent(fx, dtstamp))
    .filter(Boolean);

  const all = [...head, ...events, "END:VCALENDAR"];
  // Fold every line, then join with CRLF as the spec requires.
  return all.map(fold).join("\r\n") + "\r\n";
}

/* ── Fixtures source ───────────────────────────────────────────────── */
// Reads the SAME fixtures range the leaderboard reads (fixtures!A:L via the
// shared _sheets helper), so the feed stays in lockstep with the rest of the
// site and benefits from the same column conventions.
async function loadFixtures() {
  const [fixtureRows, broadcasterRows] = await Promise.all([
    getRange("fixtures!A:Z"), // A:Z so the optional events_json column is included
    getRange("broadcasters!A:B").catch(() => []),
  ]);
  const broadcasterOverrides = toObjects(broadcasterRows)
    .filter(r => r.slug_key && r.broadcaster);
  return { fixtures: toObjects(fixtureRows), broadcasterOverrides };
}

/* ── Handler ───────────────────────────────────────────────────────── */

// Module-level overrides, set per-request before buildICS is called.
// (Avoids threading the array through every helper function.)
let _broadcasterOverrides = [];

exports.handler = async function (event) {
  if (event && event.httpMethod === "OPTIONS") return respond(200, {});
  try {
    const { fixtures, broadcasterOverrides } = await loadFixtures();
    _broadcasterOverrides = broadcasterOverrides;
    // Only include fixtures that are actually part of the schedule. We do NOT
    // gate on `live` here (unlike the leaderboard's "fixtures live" count):
    // the calendar deliberately shows ALL 104 from day one, including knockout
    // placeholders, so subscribers can plan around them before teams are known.
    const scheduled = fixtures.filter((f) => f.fixture_id && f.kickoff_utc);
    const body = buildICS(scheduled);
    return {
      statusCode: 200,
      headers: {
        "Content-Type": "text/calendar; charset=utf-8",
        "Content-Disposition": 'inline; filename="world-guff-fixtures.ics"',
        // Edge-cache for 15 min: the feed only changes on a sync/recalc, and
        // calendar clients poll slowly anyway. Mirrors the leaderboard's
        // shared-cache approach that keeps us under Google's read quota.
        "Cache-Control": "public, max-age=900, s-maxage=900, stale-while-revalidate=86400",
        "Netlify-CDN-Cache-Control": "public, s-maxage=900, stale-while-revalidate=86400",
      },
      body,
    };
  } catch (e) {
    // On error, serve a minimal VALID empty calendar rather than a 500 — a
    // broken feed makes subscribed clients show scary errors; an empty valid
    // one just shows nothing until the next successful poll.
    return {
      statusCode: 200,
      headers: { "Content-Type": "text/calendar; charset=utf-8" },
      body: buildICS([]),
    };
  }
};

/* Exported for local testing. */
module.exports._test = { buildICS, buildEvent, buildTitle, fold, escText, icalUTC };
