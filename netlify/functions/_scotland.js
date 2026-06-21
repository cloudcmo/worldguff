// Scotland Party-ometer.
//
// Pure helper that decides where the needle on the Stats-page gauge should sit,
// based on Scotland's fortunes in the tournament. No I/O — it's fed the fixture
// rows tournament-stats already has, so it costs zero extra Sheets reads.
//
// Rules (per Carl):
//   - Group stage:      needle reflects Scotland's position in their group.
//   - Qualify to R32:   pinned to 90%.
//   - Reach R16:        locked on FULL GEMMILL (100%) for good.
//   - Eliminated:       keep showing for 24h (a wee wake), then hide entirely.
//   - Not in the finals: never show.
//
// Returns: { show, value (0-100), locked, label, status }
//   status is a machine-readable state for tests/debugging; label is the
//   human sub-heading on the card. The gauge's Scots verdict line is derived
//   from `value` on the front end.

const SCOTLAND = "Scotland";
const DAY_MS = 24 * 60 * 60 * 1000;

// Knockout depth: bigger = further. Group = 0.
function stageDepth(stage) {
  const k = String(stage || "").trim().toLowerCase();
  if (k.startsWith("group")) return 0;
  if (k === "round of 32" || k === "r32" || k === "last_32") return 1;
  if (k === "round of 16" || k === "r16" || k === "last_16") return 2;
  if (k.startsWith("quarter") || k === "qf" || k === "quarter_finals") return 3;
  if (k.startsWith("semi") || k === "sf" || k === "semi_finals") return 4;
  if (k.startsWith("third") || k === "third_place") return 4;
  if (k === "final") return 5;
  return -1; // unknown / not a stage we model
}

const isGroup = (f) => stageDepth(f.stage) === 0;
const isKnockout = (f) => stageDepth(f.stage) >= 1;
const involvesScotland = (f) => f.team_a === SCOTLAND || f.team_b === SCOTLAND;
const scotSide = (f) => (f.team_a === SCOTLAND ? "A" : "B");
const hasName = (t) => t && !/^(tbd|tbc|winner|runner|loser|\d|group )/i.test(String(t).trim());

function isFinished(f, liveIds) {
  if (liveIds && liveIds.has(f.fixture_id)) return false; // a running score isn't a result
  return f.score_a !== "" && f.score_a != null && f.score_b !== "" && f.score_b != null;
}

// "won" | "lost" | "unknown" for a finished knockout fixture involving Scotland.
function koResult(f) {
  const side = scotSide(f);
  let winner = String(f.actual_winner || "").trim().toUpperCase();
  if (winner !== "A" && winner !== "B") {
    const a = parseInt(f.score_a, 10), b = parseInt(f.score_b, 10);
    if (a > b) winner = "A"; else if (b > a) winner = "B"; else return "unknown"; // draw → pens unknown
  }
  return winner === side ? "won" : "lost";
}

function groupTable(groupFixtures, liveIds) {
  const t = {}; // team → { team, pts, gd, gf, played }
  const row = (name) => (t[name] ||= { team: name, pts: 0, gd: 0, gf: 0, played: 0 });
  for (const f of groupFixtures) {
    row(f.team_a); row(f.team_b);
    if (!isFinished(f, liveIds)) continue;
    const a = parseInt(f.score_a, 10), b = parseInt(f.score_b, 10);
    if (Number.isNaN(a) || Number.isNaN(b)) continue;
    const A = row(f.team_a), B = row(f.team_b);
    A.played++; B.played++;
    A.gf += a; B.gf += b; A.gd += a - b; B.gd += b - a;
    if (a > b) A.pts += 3; else if (b > a) B.pts += 3; else { A.pts++; B.pts++; }
  }
  return Object.values(t).sort(
    (x, y) => y.pts - x.pts || y.gd - x.gd || y.gf - x.gf || x.team.localeCompare(y.team)
  );
}

const POSITION_VALUE = { 1: 72, 2: 58, 3: 40, 4: 18 };

function computeScotland(fixtures, liveIds, now = new Date()) {
  const liveSet = liveIds instanceof Set ? liveIds : new Set(liveIds || []);
  const scot = (fixtures || []).filter(involvesScotland);
  if (!scot.length) return { show: false, value: 0, locked: false, label: "", status: "absent" };

  // ── Knockout signals ───────────────────────────────────────
  const namedKO = scot.filter((f) => isKnockout(f)); // a real KO fixture for Scotland
  const maxNamedDepth = namedKO.reduce((m, f) => Math.max(m, stageDepth(f.stage)), 0);

  let wonMaxDepth = 0;     // deepest round Scotland has WON
  let lostElim = null;     // { time } if knocked out in a KO tie
  for (const f of namedKO) {
    if (!isFinished(f, liveSet)) continue;
    const r = koResult(f);
    const depth = stageDepth(f.stage);
    if (r === "won") wonMaxDepth = Math.max(wonMaxDepth, depth);
    else if (r === "lost") {
      const time = new Date(f.kickoff_utc).getTime();
      if (!lostElim || time > lostElim.time) lostElim = { time, depth };
    }
  }

  // Reached the R16 if named in an R16+ tie OR won their R32 tie.
  const reachedR16 = maxNamedDepth >= 2 || wonMaxDepth >= 1;

  // ── Group context ──────────────────────────────────────────
  const groupLabel = (scot.find(isGroup) || {}).stage || "";
  const groupFixtures = groupLabel
    ? fixtures.filter((f) => isGroup(f) && f.stage === groupLabel)
    : [];
  const table = groupTable(groupFixtures, liveSet);
  const pos = table.findIndex((r) => r.team === SCOTLAND) + 1; // 0 if not found
  const anyGroupPlayed = table.some((r) => r.played > 0);
  // The group is only "done" once every team has played all its games (in a
  // 4-team group that's 3 each) — not merely when the fixtures we happen to
  // have are all finished.
  const allPresentPlayed = groupFixtures.length > 0 && groupFixtures.every((f) => isFinished(f, liveSet));
  const groupComplete = allPresentPlayed && table.length > 0 && table.every((r) => r.played >= table.length - 1);

  // Has the knockout bracket actually been drawn? (real teams in KO fixtures)
  const bracketDrawn = fixtures.some(
    (f) => isKnockout(f) && hasName(f.team_a) && hasName(f.team_b)
  );

  // Qualified out of the group: top two once all games are played, or already
  // named in an R32 tie.
  const qualifiedByGroup = groupComplete && pos >= 1 && pos <= 2;
  const reachedR32 = maxNamedDepth >= 1 || qualifiedByGroup;

  // ── Elimination ────────────────────────────────────────────
  let elimTime = null;
  if (lostElim) elimTime = lostElim.time;
  else if (groupComplete && !reachedR32) {
    // 4th is definitely out; 3rd only once the bracket is drawn without them
    // (covers the best-third-place lottery without crying off too early).
    const definitelyOut = pos === 4 || (bracketDrawn && !namedKO.length);
    if (definitelyOut) {
      const lastGroupGame = groupFixtures
        .filter((f) => isFinished(f, liveSet))
        .reduce((m, f) => Math.max(m, new Date(f.kickoff_utc).getTime()), 0);
      elimTime = lastGroupGame || now.getTime();
    }
  }

  if (elimTime != null) {
    const within24h = now.getTime() - elimTime <= DAY_MS;
    if (!within24h) return { show: false, value: 0, locked: false, label: "", status: "gone" };
    // A wee tribute window. If they'd reached the 16s, the party stays maxed.
    if (reachedR16) return { show: true, value: 100, locked: true, label: "What a run — FULL GEMMILL forever", status: "eliminated_after_r16" };
    return { show: true, value: 4, label: "Scotland are out. Och, well.", locked: false, status: "eliminated" };
  }

  // ── Still in it ────────────────────────────────────────────
  if (reachedR16) {
    return { show: true, value: 100, locked: true, label: "Through to the Round of 16!", status: "r16" };
  }
  if (reachedR32) {
    return { show: true, value: 90, locked: false, label: "Qualified — Round of 32!", status: "r32" };
  }

  // Group stage in progress.
  const value = !anyGroupPlayed ? 50 : (POSITION_VALUE[pos] ?? 50);
  const ordinal = pos === 1 ? "1st" : pos === 2 ? "2nd" : pos === 3 ? "3rd" : pos === 4 ? "4th" : "—";
  const label = !anyGroupPlayed
    ? `${groupLabel || "Group"} · not kicked off`
    : `${groupLabel || "Group"} · ${ordinal}`;
  return { show: true, value, locked: false, label, status: "group" };
}

module.exports = { computeScotland, stageDepth, groupTable };
