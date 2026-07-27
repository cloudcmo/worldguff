/* ════════════════════════════════════════════════════════════════════
   TDF-CALENDAR — subscribable stage feed for cycling's 2026 grand tours.

   Serves the ICS feed at /tdf-2026.ics. It now carries TWO races:
     • the 2026 Tour de France  (data/tdf-2026-stages.json)   — finished
     • the 2026 Vuelta a España (data/vuelta-2026-stages.json) — upcoming

   The feed reuses its original /tdf-2026.ics URL so existing subscribers
   keep it without re-subscribing. Crucially the two races use SEPARATE
   per-stage UIDs (tdf2026-stage-N vs vuelta2026-stage-N), so the Vuelta is
   ADDED alongside the Tour rather than overwriting it — a subscribed client
   keys events by UID, and the completed Tour events simply stay in place.
   (The "tdf" filename/UID prefix is legacy — kept for that continuity.)

   Completely independent of the World Guff prediction game / Google Sheet.
   Each stage becomes one all-day VEVENT:

     SUMMARY:     "X: <start> to <finish>" before the stage finishes, then
                  switches to "X: <winner>" once results land — each prefixed
                  with the stage-type icon and finish-country flag.
     DESCRIPTION: stage-type icon + route + one-line note, then a bulleted
                  top-3 and bulleted jersey-holder list once a stage has
                  finished. Jersey colours are race-aware (see jerseyLines).
                  Results land the evening after each stage via a scheduled
                  task that PATCHes the relevant data file and pushes straight
                  to main. Sections are separated by blank lines, list items
                  by "• " bullets — all via real "\n" line breaks, which
                  escText() turns into the literal iCal "\n" escape so calendar
                  apps render them back as line breaks.

   This is a "secret" page: not linked from any nav, noindex. See
   public/tdf-2026.html for the human subscribe page.

   DESIGN NOTES
   ────────────
   • All-day events (VALUE=DATE), not timed — "which day is which stage" is
     the useful unit, and we don't track exact stage start times.
   • Stable per-race UID (<race>2026-stage-N@guffbot.co.uk), never derived
     from town names, so edits update the existing event instead of
     duplicating it, and the two races never collide.
   • SEQUENCE starts at SEQ_BASE and bumps once results land, nudging
     stubborn clients (e.g. cached Google Calendar) to refresh.
   • Rest days are NOT emitted as events — only the stages themselves.
   ════════════════════════════════════════════════════════════════════ */

"use strict";

const fs = require("fs");
const path = require("path");

const CAL_NAME = "TdF & Vuelta 2026 — Stages";
const CAL_DESC = "Every stage of the 2026 Tour de France and Vuelta a España — one event per day. The winner and jersey holders fill in the evening after each stage finishes.";

// Every stage event carries SEQUENCE >= SEQ_BASE. The 2026 Tour events that
// this feed first published topped out at SEQUENCE 1; starting at 2 ensures a
// client refreshes those existing Tour events to the current rendering (new
// icons, winner-in-title) rather than ignoring the update. Vuelta events use
// brand-new UIDs so there's no collision — the base is harmless for them.
const SEQ_BASE = 2;

/* ── The two races this feed carries ───────────────────────────────────
   Each has its own data file and its own UID prefix so the Vuelta is purely
   additive to the already-published Tour. `jersey` selects the colour scheme
   in jerseyLines() (the Tour leader wears yellow, the Vuelta leader red). */
const SOURCES = [
  { race: "tdf",    file: "tdf-2026-stages.json",    uid: "tdf2026",    jersey: "tdf" },
  { race: "vuelta", file: "vuelta-2026-stages.json", uid: "vuelta2026", jersey: "vuelta" },
];
const RACE_BY_KEY = SOURCES.reduce((m, s) => ((m[s.race] = s), m), {});

/* ── Locate a data file ────────────────────────────────────────────────
   Netlify's bundler places included_files at a path that varies by build, so
   probe a list of candidates and use the first that exists (same approach as
   archive.js's articlesDir()). Cached per filename. */
const _dataPathCache = {};
function dataPath(filename) {
  if (_dataPathCache[filename]) return _dataPathCache[filename];
  const candidates = [
    path.join(__dirname, "..", "..", "data", filename),
    path.join(__dirname, "..", "data", filename),
    path.join(__dirname, "data", filename),
    path.join(process.cwd(), "data", filename),
    "/var/task/data/" + filename,
  ];
  for (const c of candidates) {
    try {
      if (fs.existsSync(c)) { _dataPathCache[filename] = c; return c; }
    } catch (e) { /* keep probing */ }
  }
  _dataPathCache[filename] = candidates[0];
  return _dataPathCache[filename];
}

// Load every race's stages into one list, tagging each stage with its race
// key (_race). A missing file (e.g. the Vuelta data not deployed yet) is
// skipped gracefully rather than failing the whole feed.
function loadStages() {
  const all = [];
  for (const src of SOURCES) {
    try {
      const raw = fs.readFileSync(dataPath(src.file), "utf8");
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        for (const s of parsed) { s._race = src.race; all.push(s); }
      }
    } catch (e) {
      console.error("tdf-calendar: failed to load", src.file + ":", e.message);
    }
  }
  return all;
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

// Four stage types, each with a visually distinct icon (they need to be
// tellable apart at small calendar sizes). "medium" is kept as an alias for
// "hilly" so the legacy Tour data value still resolves.
const TYPE_META = {
  time_trial:  { icon: "⏱️", label: "Time trial" },
  sprint:      { icon: "🏁", label: "Sprint / flat stage" },
  hilly:       { icon: "🌄", label: "Hilly stage" },
  medium:      { icon: "🌄", label: "Hilly stage" },
  mountain:    { icon: "⛰️", label: "Mountain stage" },
};

function typeMeta(type) {
  return TYPE_META[type] || { icon: "🚴", label: "Stage" };
}

// Flag shown in the event title — the finish town's country. The 2026 Vuelta
// starts in Monaco and passes through France and Andorra before reaching Spain;
// the 2026 Tour ran through Spain and France. Falls back to no flag (rather
// than a wrong guess) for an unknown code.
const COUNTRY_FLAG = { ES: "🇪🇸", FR: "🇫🇷", MC: "🇲🇨", AD: "🇦🇩" };
function countryFlag(country) {
  return COUNTRY_FLAG[country] || "";
}

/* ── Description building ──────────────────────────────────────────── */

// Race-aware jersey colours. The Tour and Vuelta share the same JSON keys
// (yellow/green/polka_dot/white — kept for the updater's continuity) but wear
// different colours: the Tour leader is yellow with a red polka-dot climber;
// the Vuelta leader is red (La Roja) with a blue polka-dot climber, and its
// white jersey is the combined classification. `scheme` is "tdf" or "vuelta".
function jerseyLines(jerseys, scheme) {
  if (!jerseys) return [];
  const leader = scheme === "vuelta" ? "🔴" : "🟡";
  const climber = scheme === "vuelta" ? "🔵" : "🔴";
  const parts = [];
  if (jerseys.yellow) parts.push(`${leader} ${jerseys.yellow}`);
  if (jerseys.green) parts.push(`🟢 ${jerseys.green}`);
  if (jerseys.polka_dot) parts.push(`${climber} ${jerseys.polka_dot}`);
  if (jerseys.white) parts.push(`⚪ ${jerseys.white}`);
  if (!parts.length) return [];
  return ["Jerseys after this stage:", ...parts.map((p) => `• ${p}`)];
}

function top10Lines(top10) {
  if (!Array.isArray(top10) || !top10.length) return [];
  const rows = top10.map((r) => `• ${r.pos}. ${r.rider} (${r.team}) ${r.time}`);
  // Label reflects however many rows are actually present — the earliest Tour
  // stages have 10, everything since has the top 3.
  return [`Top ${top10.length}:`, ...rows];
}

function buildDescription(stg) {
  const meta = typeMeta(stg.type);
  const scheme = (RACE_BY_KEY[stg._race] || SOURCES[0]).jersey;
  const sections = [];
  // Route lives in the description: once a stage finishes its SUMMARY switches
  // from "A to B" to the winner's name, so the start/finish towns move here.
  const route = stg.start && stg.finish ? ` · ${stg.start} → ${stg.finish}` : "";
  sections.push(`${meta.icon} ${meta.label}${route} · ${stg.distance_km}km`);
  if (stg.notes) sections.push(stg.notes);
  if (stg.results) {
    const t10 = top10Lines(stg.results.top10);
    const jl = jerseyLines(stg.results.jerseys, scheme);
    if (t10.length) sections.push(t10.join("\n"));
    if (jl.length) sections.push(jl.join("\n"));
  } else {
    sections.push("Results land here the evening the stage finishes.");
  }
  // Blank line between sections so the bulleted lists don't run straight into
  // the preceding paragraph.
  return sections.join("\n\n");
}

/* ── Event building ────────────────────────────────────────────────── */

// The winner's name once a stage has finished, else "". Reads the top row of
// the results, which the daily updater fills in the evening after each stage.
function stageWinner(stg) {
  const rows = stg && stg.results && stg.results.top10;
  if (Array.isArray(rows) && rows.length && rows[0] && rows[0].rider) {
    return String(rows[0].rider).trim();
  }
  return "";
}

function buildEvent(stg, dtstamp) {
  if (!stg.date || !stg.start || !stg.finish) return null;
  const meta = typeMeta(stg.type);
  const race = RACE_BY_KEY[stg._race] || SOURCES[0];
  const flag = countryFlag(stg.country);
  const flagPrefix = flag ? `${flag} ` : "";
  // Before the stage finishes: "🌄 🇪🇸 5: Falset to Roquetes".
  // After it finishes: "🌄 🇪🇸 5: Olav Kooij" (the route moves to DESCRIPTION).
  const winner = stageWinner(stg);
  const summary = winner
    ? `${meta.icon} ${flagPrefix}${stg.stage}: ${winner}`
    : `${meta.icon} ${flagPrefix}${stg.stage}: ${stg.start} to ${stg.finish}`;

  const lines = [
    "BEGIN:VEVENT",
    `UID:${race.uid}-stage-${stg.stage}@guffbot.co.uk`,
    `DTSTAMP:${dtstamp}`,
    `DTSTART;VALUE=DATE:${icalDate(stg.date)}`,
    `DTEND;VALUE=DATE:${icalDate(nextDay(stg.date))}`,
    `SUMMARY:${escText(summary)}`,
    `DESCRIPTION:${escText(buildDescription(stg))}`,
  ];

  const venue = String(stg.finish || "").trim();
  if (venue) lines.push(`LOCATION:${escText(venue)}`);

  // Every event starts at SEQ_BASE (see note by its definition) and bumps once
  // more when results land, so clients treat the filled-in stage as an update.
  let seq = SEQ_BASE;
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
    "PRODID:-//World Guff//Cycling 2026 Stages//EN",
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
    // Chronological, then by stage number for a same-day tie (there are none,
    // but it keeps output stable).
    .sort((a, b) => String(a.date).localeCompare(String(b.date)) || (a.stage || 0) - (b.stage || 0))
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
  stageWinner,
  top10Lines,
  jerseyLines,
  typeMeta,
  loadStages,
  icalDate,
  nextDay,
  fold,
  escText,
};
