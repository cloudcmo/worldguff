/* ════════════════════════════════════════════════════════════════════
   TDF-CALENDAR — subscribable feed for the 2026 Tour de France.

   Completely independent of the World Guff prediction game / Google Sheet.
   Reads a small static JSON file (data/tdf-2026-stages.json) that's part of
   the repo, and emits one all-day VEVENT per stage:

     SUMMARY:     "Stage X from <start> to <finish>"  (exact format requested)
     DESCRIPTION: stage-type icon + one-line note, then a bulleted top-10
                  and bulleted jersey-holder list once a stage has finished
                  (results land the following morning via a scheduled
                  task — see the daily-update job that PATCHes this same
                  JSON file and pushes straight to main). Sections are
                  separated by blank lines, list items by "• " bullets —
                  all via real "\n" line breaks, which escText() turns
                  into the literal iCal "\n" escape so calendar apps
                  render them back as line breaks rather than one run-on
                  paragraph.

   This is a "secret" page: not linked from any nav, noindex, unguessable
   only by not being advertised. See public/tdf-2026.html for the human
   subscribe page.

   DESIGN NOTES
   ────────────
   • All-day events (VALUE=DATE), not timed — we don't track exact stage
     start times, and "which day is which stage" is the useful unit here.
   • Stable UID per stage (tdf2026-stage-N@guffbot.co.uk), never derived
     from town names, so edits update the existing event instead of
     duplicating it.
   • SEQUENCE bumps once results are attached, nudging stubborn clients
     (e.g. cached Google Calendar) to refresh and pick up the results.
   • Rest days are NOT emitted as events — only the 21 stages.
   ════════════════════════════════════════════════════════════════════ */

"use strict";

const fs = require("fs");
const path = require("path");

const CAL_NAME = "Tour de France 2026 — Stages";
const CAL_DESC = "One event per stage. Results and jersey holders fill in the morning after each stage finishes.";

/* ── Locate the data file ──────────────────────────────────────────── */
// Netlify's bundler places included_files at a path that varies by build,
// so probe a list of candidates and use the first that exists (same
// approach as archive.js's articlesDir()).
let _dataPathCache = null;
function dataPath() {
  if (_dataPathCache) return _dataPathCache;
  const candidates = [
    path.join(__dirname, "..", "..", "data", "tdf-2026-stages.json"),
    path.join(__dirname, "..", "data", "tdf-2026-stages.json"),
    path.join(__dirname, "data", "tdf-2026-stages.json"),
    path.join(process.cwd(), "data", "tdf-2026-stages.json"),
    "/var/task/data/tdf-2026-stages.json",
  ];
  for (const c of candidates) {
    try {
      if (fs.existsSync(c)) {
        _dataPathCache = c;
        return c;
      }
    } catch (e) { /* keep probing */ }
  }
  _dataPathCache = candidates[0];
  return _dataPathCache;
}

function loadStages() {
  try {
    const raw = fs.readFileSync(dataPath(), "utf8");
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (e) {
    console.error("tdf-calendar: failed to load stage data:", e.message);
    return [];
  }
}

/* ── iCal text helpers (same rules as calendar.js) ─────────────────── */

function escText(v) {
  return String(v == null ? "" : v)
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\r?\n/g, "\\n");
}

function fold(line) {
  const bytes = Buffer.from(line, "utf8");
  if (bytes.length <= 75) return line;
  const out = [];
  let start = 0;
  let limit = 75;
  while (start < bytes.length) {
    let end = Math.min(start + limit, bytes.length);
    while (end < bytes.length && (bytes[end] & 0xc0) === 0x80) end--;
    const chunk = bytes.slice(start, end).toString("utf8");
    out.push(start === 0 ? chunk : " " + chunk);
    start = end;
    limit = 74;
  }
  return out.join("\r\n");
}

// "2026-07-04" -> "20260704" (all-day iCal DATE value)
function icalDate(dateStr) {
  return String(dateStr).replace(/-/g, "");
}

// The day after a YYYY-MM-DD string, same format — DTEND is exclusive for
// all-day VEVENTs per RFC 5545, so a one-day event needs DTEND = next day.
function nextDay(dateStr) {
  const d = new Date(dateStr + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

function icalUTCNow() {
  return new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
}

/* ── Stage-type icon + label ───────────────────────────────────────── */

const TYPE_META = {
  mountain:    { icon: "🏔️", label: "Mountain stage" },
  medium:      { icon: "⛰️", label: "Medium (hilly) stage" },
  sprint:      { icon: "🚀", label: "Sprint / flat stage" },
  time_trial:  { icon: "⏱️", label: "Time trial" },
};

function typeMeta(type) {
  return TYPE_META[type] || { icon: "🚴", label: "Stage" };
}

// Flag shown in the event title — the finish town's country. Falls back to
// no flag (rather than a wrong guess) for a country code we don't recognise.
const COUNTRY_FLAG = { ES: "🇪🇸", FR: "🇫🇷" };
function countryFlag(country) {
  return COUNTRY_FLAG[country] || "";
}

/* ── Description building ──────────────────────────────────────────── */

// Each returns an array of lines (a heading line followed by one bullet
// line per item) so buildDescription can join everything with real
// newlines — escText() turns those into the literal "\n" escape iCal
// requires, and calendar clients render that back as a line break.
function jerseyLines(jerseys) {
  if (!jerseys) return [];
  const parts = [];
  if (jerseys.yellow) parts.push(`🟡 ${jerseys.yellow}`);
  if (jerseys.green) parts.push(`🟢 ${jerseys.green}`);
  if (jerseys.polka_dot) parts.push(`🔴 ${jerseys.polka_dot}`);
  if (jerseys.white) parts.push(`⚪ ${jerseys.white}`);
  if (!parts.length) return [];
  return ["Jerseys after this stage:", ...parts.map((p) => `• ${p}`)];
}

function top10Lines(top10) {
  if (!Array.isArray(top10) || !top10.length) return [];
  const rows = top10.map((r) => `• ${r.pos}. ${r.rider} (${r.team}) ${r.time}`);
  // Label reflects however many rows are actually present — earlier stages
  // have 10, later ones (auto-updater switched to top 3 on 2026-07-11) have 3.
  return [`Top ${top10.length}:`, ...rows];
}

function buildDescription(stg) {
  const meta = typeMeta(stg.type);
  const sections = [];
  sections.push(`${meta.icon} ${meta.label} · ${stg.distance_km}km`);
  if (stg.notes) sections.push(stg.notes);
  if (stg.results) {
    const t10 = top10Lines(stg.results.top10);
    const jl = jerseyLines(stg.results.jerseys);
    if (t10.length) sections.push(t10.join("\n"));
    if (jl.length) sections.push(jl.join("\n"));
  } else {
    sections.push("Results land here the morning after the stage finishes.");
  }
  // Blank line between sections (type/distance, notes, top 10, jerseys) so
  // the bulleted lists don't run straight into the preceding paragraph.
  return sections.join("\n\n");
}

/* ── Event building ────────────────────────────────────────────────── */

function buildEvent(stg, dtstamp) {
  if (!stg.date || !stg.start || !stg.finish) return null;
  const meta = typeMeta(stg.type);
  // e.g. "🏔️ 🇫🇷 3: Granollers to Les Angles"
  const flag = countryFlag(stg.country);
  const flagPrefix = flag ? `${flag} ` : "";
  const summary = `${meta.icon} ${flagPrefix}${stg.stage}: ${stg.start} to ${stg.finish}`;

  const lines = [
    "BEGIN:VEVENT",
    `UID:tdf2026-stage-${stg.stage}@guffbot.co.uk`,
    `DTSTAMP:${dtstamp}`,
    `DTSTART;VALUE=DATE:${icalDate(stg.date)}`,
    `DTEND;VALUE=DATE:${icalDate(nextDay(stg.date))}`,
    `SUMMARY:${escText(summary)}`,
    `DESCRIPTION:${escText(buildDescription(stg))}`,
  ];

  const venue = String(stg.finish || "").trim();
  if (venue) lines.push(`LOCATION:${escText(venue)}`);

  // Bump SEQUENCE once results land, so clients treat it as a real update.
  let seq = 0;
  if (stg.results) seq += 1;
  lines.push(`SEQUENCE:${seq}`);
  // Non-standard but widely-supported "category" hint some clients surface.
  lines.push(`CATEGORIES:${escText(meta.label)}`);

  lines.push("END:VEVENT");
  return lines.join("\r\n");
}

function buildICS(stages) {
  const dtstamp = icalUTCNow();
  const head = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//World Guff//TDF 2026 Stages//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    `X-WR-CALNAME:${escText(CAL_NAME)}`,
    `NAME:${escText(CAL_NAME)}`,
    `X-WR-CALDESC:${escText(CAL_DESC)}`,
    "REFRESH-INTERVAL;VALUE=DURATION:PT12H",
    "X-PUBLISHED-TTL:PT12H",
  ];
  const events = stages
    .slice()
    .sort((a, b) => (a.stage || 0) - (b.stage || 0))
    .map((s) => buildEvent(s, dtstamp))
    .filter(Boolean);
  const all = [...head, ...events, "END:VCALENDAR"];
  return all.map(fold).join("\r\n") + "\r\n";
}

/* ── Handler ───────────────────────────────────────────────────────── */

exports.handler = async function (event) {
  if (event && event.httpMethod === "OPTIONS") return { statusCode: 200, headers: {}, body: "" };
  try {
    const stages = loadStages();
    const body = buildICS(stages);
    return {
      statusCode: 200,
      headers: {
        "Content-Type": "text/calendar; charset=utf-8",
        "Content-Disposition": 'inline; filename="tdf-2026.ics"',
        // Short edge-cache — this file is updated by a scheduled push once a
        // day (data-only commit to main), and calendar clients poll slowly
        // regardless, so there's no quota concern here (unlike the Sheets
        // powered endpoints elsewhere in this codebase).
        "Cache-Control": "public, max-age=1800, s-maxage=1800, stale-while-revalidate=86400",
        "Netlify-CDN-Cache-Control": "public, s-maxage=1800, stale-while-revalidate=86400",
      },
      body,
    };
  } catch (e) {
    console.error("tdf-calendar error:", e);
    return {
      statusCode: 200,
      headers: { "Content-Type": "text/calendar; charset=utf-8" },
      body: buildICS([]),
    };
  }
};

module.exports._test = {
  buildICS,
  buildEvent,
  buildDescription,
  top10Lines,
  jerseyLines,
  typeMeta,
  icalDate,
  nextDay,
  fold,
  escText,
};
