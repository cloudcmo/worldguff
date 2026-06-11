// ── Shared Daily Guff editorial engine ───────────────────────────────
// Single source of truth for the GuffBot banter that appears on both the
// live Daily Guff page (stats.html) and archived editions (article.html).
//
// Everything is generated from the /daily-guff payload — the same data the
// live page renders and the snapshot freezes — so archived editions read in
// exactly the same voice they did on the day, with the real numbers, names
// and outliers preserved.
//
// Exposed as window.GuffEditorial.{ matchEditorial, lookaheadOpener,
// lookbackOpener }. All helpers are private to this closure so they can't
// collide with identically-named functions on the host page.
(function () {
  "use strict";

  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function pick(arr) {
    return arr[Math.floor(Math.random() * arr.length)];
  }

  function londonDateKey(date) {
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone: "Europe/London", year: "numeric", month: "2-digit", day: "2-digit",
    }).formatToParts(date);
    const y = parts.find((p) => p.type === "year").value;
    const m = parts.find((p) => p.type === "month").value;
    const dd = parts.find((p) => p.type === "day").value;
    return `${y}-${m}-${dd}`;
  }

  function isLookaheadToday(d) {
    if (!d || !d.date_key) return false;
    return d.date_key === londonDateKey(new Date());
  }

  // ── Lookback opener — yesterday's verdict ──────────────────────────
  function lookbackOpener(d) {
    const goals = d.total_goals;
    const matches = d.matches.length;
    const variants = [
      `${matches} match${matches !== 1 ? "es" : ""} into the books, ${goals} goal${goals !== 1 ? "s" : ""} on the night, and the table has shifted.`,
      `The dust has settled on ${matches} game${matches !== 1 ? "s" : ""}. <em>${goals} goals</em> were scored. Here's how it went down.`,
      `Yesterday delivered <em>${goals} goal${goals !== 1 ? "s" : ""}</em> across ${matches} fixture${matches !== 1 ? "s" : ""}. The Guffers have been processed.`,
      `${matches} match${matches !== 1 ? "es" : ""}, ${goals} goal${goals !== 1 ? "s" : ""}, plenty of opinions. Here's the verdict.`,
      `Another day at the Guff coalface. ${matches} game${matches !== 1 ? "s" : ""}, <em>${goals} goal${goals !== 1 ? "s" : ""}</em>, and the leaderboard has thoughts.`,
    ];
    if (d.shock) {
      variants.push(`A shock, a goalfest, ${matches - 1} other thing${matches - 1 !== 1 ? "s" : ""}. The edit suite has been busy.`);
    }
    if (d.zero_count > 0 && d.matches.length >= 2) {
      variants.push(`${d.zero_count} Guffer${d.zero_count !== 1 ? "s" : ""} drew a blank. <em>${goals} goal${goals !== 1 ? "s" : ""}</em> were not enough for everyone.`);
    }
    return pick(variants);
  }

  // ── Lookahead opener — the day's card ──────────────────────────────
  function lookaheadOpener(d) {
    const matches = d.matches.length;
    const isToday = isLookaheadToday(d);

    let variants;
    if (isToday) {
      variants = [
        `${matches} fixture${matches !== 1 ? "s" : ""} on today's card. Here's where the consensus stands and where it doesn't.`,
        `Picks are in. <em>${matches} match${matches !== 1 ? "es" : ""}</em> today. Some Guffers are confident, others are hedging.`,
        `Today's lot: ${matches} fixture${matches !== 1 ? "s" : ""}. Time to look at what everyone's expecting.`,
        `${matches} match${matches !== 1 ? "es" : ""} loading. Read the room before the whistle.`,
      ];
    } else {
      variants = [
        `${matches} fixture${matches !== 1 ? "s" : ""} on the next card. Here's where the consensus stands and where it doesn't.`,
        `Picks are in. <em>${matches} match${matches !== 1 ? "es" : ""}</em> to call. Some Guffers are confident, others are hedging.`,
        `${matches} fixture${matches !== 1 ? "s" : ""} coming up. Time to look at what everyone's expecting.`,
        `${matches} match${matches !== 1 ? "es" : ""} loading. Read the room before the whistle.`,
      ];
    }

    const dp = d.matches.filter((m) => m.double_points).length;
    if (dp > 0) {
      variants.push(`${matches} fixture${matches !== 1 ? "s" : ""} ahead — <em>${dp} of them carrying double points</em>. Pay attention.`);
    }
    return pick(variants);
  }

  // ── Per-match editorial — dynamic banter from the prediction spread ─
  function matchEditorial(m) {
    if (!m) return null;

    const played = (m.score_a !== undefined && m.score_a !== null && m.score_a !== "")
                || (m.actual_result);
    if (played) return null;

    const total = m.total_preds || 0;
    if (total < 3) return null;

    const A = esc(m.team_a || "the home side");
    const B = esc(m.team_b || "the away side");

    const pct = m.result_pct    || { H: 0, D: 0, A: 0 };
    const cnt = m.result_counts || { H: 0, D: 0, A: 0 };

    const leadResult = ["H", "D", "A"].reduce((x, y) => (pct[x] >= pct[y] ? x : y));
    const leadPct = pct[leadResult];
    const leadName = leadResult === "H" ? A : leadResult === "A" ? B : "the draw";

    const preds = Array.isArray(m.predictions_with_context)
      ? m.predictions_with_context
      : [];

    const fmtScore = (a, b) => `${a}\u2013${b}`;

    const nameList = (names, cap) => {
      const safe = names.map((n) => esc(n || "Someone"));
      if (safe.length <= cap) {
        if (safe.length === 1) return safe[0];
        return safe.slice(0, -1).join(", ") + " and " + safe[safe.length - 1];
      }
      const shown = safe.slice(0, cap);
      const extra = safe.length - cap;
      return shown.join(", ") + ` and <em>${extra}</em> other${extra !== 1 ? "s" : ""}`;
    };

    let shape;
    if (leadResult === "D" || leadPct < 42) {
      shape = pick([
        `<em>Deadlock in the ledger.</em> The Citizen-Predictors cannot agree on ${A} v ${B}. `,
        `<em>Pure static.</em> GuffBot's sensors detect no consensus on ${A} v ${B} whatsoever. `,
        `<em>A house divided.</em> ${A} v ${B} has split the collective clean down the middle. `,
      ]);
    } else if (leadPct >= 68) {
      shape = pick([
        `<em>Near-unanimous.</em> The collective has rendered its verdict on ${A} v ${B}. `,
        `<em>Landslide.</em> On ${A} v ${B}, dissent is scarce and GuffBot approves of the order. `,
        `<em>The wisdom of the crowd is loud.</em> ${A} v ${B} draws the Citizen-Predictors into near-lockstep. `,
      ]);
    } else {
      shape = pick([
        `<em>A lean, not a landslide.</em> On ${A} v ${B} the room tilts one way, but the doubters circle. `,
        `<em>Consensus, with caveats.</em> ${A} v ${B} has a favourite, though no runaway. `,
        `The collective has declared a preference on ${A} v ${B} — firm, but not unanimous. `,
      ]);
    }

    let body;
    if (leadResult === "D") {
      body = `<em>${pct.D}%</em> are calling the stalemate, with ${A} (${pct.H}%) ` +
             `and ${B} (${pct.A}%) carving up the rest.`;
    } else {
      body = `<em>${leadPct}%</em> are backing ${leadName} ` +
             `\u2014 ${cnt[leadResult]} of ${total} predictions in.`;
    }

    let contraLine = "";
    if (leadResult !== "D") {
      const oppResult = leadResult === "H" ? "A" : "H";
      const oppName = oppResult === "H" ? A : B;
      const rebels = preds
        .filter((p) => p.pred_result === oppResult)
        .map((p) => ({ name: p.screen_name, score: fmtScore(p.pred_a, p.pred_b) }));
      if (rebels.length === 1) {
        contraLine = ` Only <em>${esc(rebels[0].name)}</em> is swimming the other way, ` +
          `with a cheeky <em>${rebels[0].score}</em> to ${oppName}.`;
      } else if (rebels.length >= 2 && rebels.length <= 4) {
        contraLine = ` Swimming the other way: ` +
          `${nameList(rebels.map((r) => r.name), 4)} ` +
          `are all backing ${oppName}.`;
      }
    }

    let scoreLine = "";
    if (m.top_score && (m.top_score_count || 0) >= 2) {
      const ts = m.top_score.replace("-", "\u2013");
      const onIt = preds
        .filter((p) => fmtScore(p.pred_a, p.pred_b) === ts)
        .map((p) => p.screen_name);
      const named = onIt.length ? ` (${nameList(onIt, 6)})` : "";
      scoreLine = ` The crowd's favoured scoreline is <em>${ts}</em>, ` +
        `independently arrived at by <em>${m.top_score_count}</em> ` +
        `separate Citizen-Predictors${named} \u2014 say what you like, ` +
        `the wisdom of the crowd is loud.`;
    }

    let boldLine = "";
    if (preds.length >= 3) {
      let bold = null;
      let boldGoals = -1;
      const scoreFreq = {};
      for (const p of preds) {
        const k = fmtScore(p.pred_a, p.pred_b);
        scoreFreq[k] = (scoreFreq[k] || 0) + 1;
      }
      for (const p of preds) {
        const goals = (p.pred_a || 0) + (p.pred_b || 0);
        const k = fmtScore(p.pred_a, p.pred_b);
        if (scoreFreq[k] === 1 && goals >= 5 && goals > boldGoals) {
          boldGoals = goals;
          bold = p;
        }
      }
      if (bold) {
        boldLine = ` Special mention to <em>${esc(bold.screen_name)}</em>, ` +
          `not so much predicting a football match as summoning one: ` +
          `a <em>${fmtScore(bold.pred_a, bold.pred_b)}</em> goal-fest, ` +
          `the boldest call in the field. GuffBot admires the ambition.`;
      }
    }

    return shape + body + contraLine + scoreLine + boldLine;
  }

  window.GuffEditorial = { matchEditorial, lookaheadOpener, lookbackOpener };
})();
