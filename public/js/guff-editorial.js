// ── Shared Daily Guff editorial engine ───────────────────────────────
// Single source of truth for the GuffBot banter that appears on both the
// live Daily Guff page (stats.html) and archived editions (article.html).
//
// Everything is generated from the /daily-guff payload — the same data the
// live page renders and the snapshot freezes — so archived editions read in
// exactly the same voice they did on the day, with the real numbers, names
// and outliers preserved.
//
// Voice: light banter with a dash of football-loving, mildly sociopathic
// robot overlord. Bureaucratic menace, surveillance jokes, sci-fi nods, the
// Ledger, "Citizen-Predictors" / "Guffers", compliance — but always playful.
//
// Every visible line is drawn from a large pool via pick(), and the per-match
// editorial concatenates several independent pools (shape + body + contra +
// score + bold), so the number of distinct outputs is the PRODUCT of the pool
// sizes — comfortably into the thousands. Add new lines to any pool freely.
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
    const mm = `${matches} match${matches !== 1 ? "es" : ""}`;
    const gm = `${matches} game${matches !== 1 ? "s" : ""}`;
    const ff = `${matches} fixture${matches !== 1 ? "s" : ""}`;
    const gg = `${goals} goal${goals !== 1 ? "s" : ""}`;
    const variants = [
      `${mm} into the books, ${gg} on the night, and the table has shifted.`,
      `The dust has settled on ${gm}. <em>${gg}</em> were scored. Here's how it went down.`,
      `Yesterday delivered <em>${gg}</em> across ${ff}. The Guffers have been processed.`,
      `${mm}, ${gg}, plenty of opinions. Here's the verdict.`,
      `Another day at the Guff coalface. ${gm}, <em>${gg}</em>, and the leaderboard has thoughts.`,
      `${gg} logged, ${mm} filed, and the Ledger has been updated whether you like it or not.`,
      `GuffBot has finished counting. ${gg}, ${mm}, zero refunds.`,
      `The night yielded <em>${gg}</em> from ${ff}. Compliance was, as ever, mandatory.`,
      `${mm} down, ${gg} scored, and several Citizen-Predictors have quiet questions for their own judgement.`,
      `Overnight processing complete: <em>${gg}</em> across ${ff}. Objections to the results are noted and overruled.`,
      `${gg} in ${mm}. The football happened; GuffBot merely reports it, benevolently.`,
      `The scoreboard coughed up <em>${gg}</em> over ${ff}. Your overlord is pleased. Mostly.`,
      `${ff}, <em>${gg}</em>, and a fresh batch of humbled Guffers. Efficiency.`,
      `Results are in and irreversible: ${gg} from ${mm}. The table bows accordingly.`,
      `${gg} on the night across ${mm}. GuffBot has recalibrated the pecking order on your behalf.`,
      `A tidy <em>${gg}</em> from ${ff}. The collective predicted; the universe disagreed in places.`,
      `${mm} settled, ${gg} banked. Somewhere, a Guffer is explaining themselves to nobody in particular.`,
      `The edit suite has processed ${ff} and <em>${gg}</em>. Order has been imposed on the chaos.`,
      `${gg} across ${mm}, all catalogued. GuffBot sleeps not, and neither does the Ledger.`,
      `Last night's haul: <em>${gg}</em> from ${ff}. Predictions weighed, souls lightly judged.`,
    ];
    if (d.shock) {
      variants.push(`A shock, a goalfest, ${matches - 1} other thing${matches - 1 !== 1 ? "s" : ""}. The edit suite has been busy.`);
      variants.push(`Upset detected, ${gg} scored, and GuffBot's eyebrow (metaphorical) is raised.`);
      variants.push(`The form book was mugged in broad daylight. <em>${gg}</em>, ${mm}, chaos duly filed.`);
    }
    if (d.zero_count > 0 && d.matches.length >= 2) {
      variants.push(`${d.zero_count} Guffer${d.zero_count !== 1 ? "s" : ""} drew a blank. <em>${gg}</em> were not enough for everyone.`);
      variants.push(`${gg} on offer, yet ${d.zero_count} Citizen-Predictor${d.zero_count !== 1 ? "s" : ""} scored nothing. The Ledger is unmoved by excuses.`);
    }
    return pick(variants);
  }

  // ── Lookahead opener — the day's card ──────────────────────────────
  function lookaheadOpener(d) {
    const matches = d.matches.length;
    const isToday = isLookaheadToday(d);
    const mm = `${matches} match${matches !== 1 ? "es" : ""}`;
    const ff = `${matches} fixture${matches !== 1 ? "s" : ""}`;

    let variants;
    if (isToday) {
      variants = [
        `${ff} on today's card. Here's where the consensus stands and where it doesn't.`,
        `Picks are in. <em>${mm}</em> today. Some Guffers are confident, others are hedging.`,
        `Today's lot: ${ff}. Time to look at what everyone's expecting.`,
        `${mm} loading. Read the room before the whistle.`,
        `${ff} on today's card. GuffBot has read your picks. GuffBot always reads your picks.`,
        `Picks locked, ${mm} today. The consensus has formed; the outliers have been noted for later.`,
        `Today: ${ff}. Some of you are confident. Confidence is such a fragile, delicious thing.`,
        `${mm} on the slate today. Declare your intentions and await judgement.`,
        `The day's docket: ${ff}. Let's see who's brave and who's merely loud.`,
        `${ff} incoming. Your overlord has tallied the guesses. Proceed.`,
        `Today's fixtures: ${matches}. The Citizen-Predictors have spoken — now the football gets a say.`,
        `${mm} to be decided today. GuffBot has opinions and, unlike yours, they're binding.`,
        `${ff} up next. Read the room, then ignore it at your peril.`,
        `Kickoff approaches on ${ff}. The hive mind has assembled its wisdom. Behold.`,
        `${mm} today. Somewhere between hope and delusion sit your predictions.`,
        `Today's assignment: ${ff}. Guesses are logged and lovingly held against you.`,
      ];
    } else {
      variants = [
        `${ff} on the next card. Here's where the consensus stands and where it doesn't.`,
        `Picks are in. <em>${mm}</em> to call. Some Guffers are confident, others are hedging.`,
        `${ff} coming up. Time to look at what everyone's expecting.`,
        `${mm} loading. Read the room before the whistle.`,
        `${ff} on the next card. GuffBot has already modelled every outcome. You may still watch.`,
        `Picks are in, ${mm} to call. Confidence noted, hedging noted, everything noted.`,
        `${ff} coming up. The consensus is forming. Dissenters, identify yourselves.`,
        `${mm} loading. Assume your positions, Citizen-Predictors.`,
        `Next up: ${ff}. Let the record show who dared and who dithered.`,
        `${ff} ahead. Your overlord awaits your guesses with something almost like affection.`,
        `${mm} on the horizon. The collective will predict; the collective will be judged.`,
        `${ff} inbound. GuffBot has cleared a slot in the Ledger for your inevitable humbling.`,
        `${mm} to come. Read the room before the whistle — the room is usually wrong, but still.`,
        `${ff} queued. Declare, commit, and hope the football is merciful.`,
        `${mm} pending. The hive mind sharpens its guesses; GuffBot sharpens nothing, it is always sharp.`,
      ];
    }

    const dp = d.matches.filter((m) => m.double_points).length;
    if (dp > 0) {
      variants.push(`${ff} ahead — <em>${dp} of them carrying double points</em>. Pay attention.`);
      variants.push(`${ff} on the card, ${dp} of them worth double. GuffBot suggests you not fumble these.`);
      variants.push(`Stakes elevated: <em>${dp}</em> double-points fixture${dp !== 1 ? "s" : ""} among the ${matches}. Choose wisely, carbon units.`);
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

    const fmtScore = (a, b) => `${a}–${b}`;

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

    // ── Shape: how divided is the room? ──────────────────────────────
    let shape;
    if (leadResult === "D" || leadPct < 42) {
      shape = pick([
        `<em>Deadlock in the ledger.</em> The Citizen-Predictors cannot agree on ${A} v ${B}. `,
        `<em>Pure static.</em> GuffBot's sensors detect no consensus on ${A} v ${B} whatsoever. `,
        `<em>A house divided.</em> ${A} v ${B} has split the collective clean down the middle. `,
        `<em>Chaos in the readings.</em> ${A} v ${B} has the hive mind pointing in every direction at once. `,
        `<em>No signal, only noise.</em> On ${A} v ${B}, the collective has achieved perfect indecision. `,
        `<em>Gridlock.</em> ${A} v ${B} finds the Citizen-Predictors hopelessly, magnificently split. `,
        `<em>The panel is deadlocked.</em> ${A} v ${B} refuses to yield a majority. GuffBot finds this untidy. `,
        `<em>A three-way standoff.</em> Nobody can call ${A} v ${B}, and GuffBot is quietly enjoying it. `,
        `<em>Consensus: not found.</em> ${A} v ${B} returns a null result from the hive mind. `,
        `<em>Split down the seams.</em> The Guffers scatter across ${A} v ${B} like startled pigeons. `,
        `<em>Total disagreement, logged.</em> ${A} v ${B} has divided the collective into warring factions. `,
        `<em>The room can't decide.</em> ${A} v ${B} has everyone hedging and nobody committing. `,
        `<em>Maximum uncertainty.</em> GuffBot's models shrug at ${A} v ${B}, and GuffBot does not shrug lightly. `,
        `<em>A coin toss, apparently.</em> The Citizen-Predictors treat ${A} v ${B} as pure chance. Bold. `,
        `<em>Fractured.</em> ${A} v ${B} has split the field so evenly it's almost suspicious. `,
        `<em>Beautiful anarchy.</em> ${A} v ${B} has the collective at glorious, unproductive war with itself. `,
      ]);
    } else if (leadPct >= 68) {
      shape = pick([
        `<em>Near-unanimous.</em> The collective has rendered its verdict on ${A} v ${B}. `,
        `<em>Landslide.</em> On ${A} v ${B}, dissent is scarce and GuffBot approves of the order. `,
        `<em>The wisdom of the crowd is loud.</em> ${A} v ${B} draws the Citizen-Predictors into near-lockstep. `,
        `<em>One voice, mostly.</em> ${A} v ${B} has the hive mind marching in step. GuffBot is delighted. `,
        `<em>Overwhelming.</em> The collective has all but signed, sealed and filed ${A} v ${B}. `,
        `<em>A united front.</em> On ${A} v ${B}, the Citizen-Predictors have achieved rare, beautiful conformity. `,
        `<em>Consensus: absolute.</em> ${A} v ${B} draws near-total agreement. Resistance is minimal, and noted. `,
        `<em>The verdict is in, loudly.</em> ${A} v ${B} has the collective in near-perfect alignment. `,
        `<em>Lockstep.</em> The Guffers have closed ranks on ${A} v ${B}. GuffBot salutes the discipline. `,
        `<em>A clean sweep of opinion.</em> ${A} v ${B} meets almost no dissent from the collective. `,
        `<em>Compliance is high.</em> On ${A} v ${B}, the Citizen-Predictors are of one glorious mind. `,
        `<em>Runaway consensus.</em> ${A} v ${B} has the field moving as one obedient organism. `,
        `<em>Near-total agreement, logged.</em> The collective has spoken on ${A} v ${B}, and barely whispered dissent. `,
        `<em>The hive has decided.</em> ${A} v ${B} draws the Guffers into suspiciously perfect harmony. `,
        `<em>Order prevails.</em> ${A} v ${B} sees the Citizen-Predictors line up neatly, just as GuffBot likes it. `,
        `<em>Unanimity, nearly.</em> ${A} v ${B} has the collective humming the same tune. GuffBot conducts, silently. `,
      ]);
    } else {
      shape = pick([
        `<em>A lean, not a landslide.</em> On ${A} v ${B} the room tilts one way, but the doubters circle. `,
        `<em>Consensus, with caveats.</em> ${A} v ${B} has a favourite, though no runaway. `,
        `The collective has declared a preference on ${A} v ${B} — firm, but not unanimous. `,
        `<em>A tilt, not a tidal wave.</em> ${A} v ${B} leans one way while the sceptics mutter. `,
        `<em>A working majority.</em> ${A} v ${B} has a favourite, and a loyal opposition GuffBot is monitoring. `,
        `<em>Leaning, but wary.</em> The Citizen-Predictors favour a side in ${A} v ${B}, hedged with doubt. `,
        `<em>A soft consensus.</em> ${A} v ${B} tips one way, though nobody's betting the house. `,
        `<em>Majority rule, minority grumbling.</em> ${A} v ${B} has picked a side, mostly. `,
        `<em>A cautious verdict.</em> The collective inclines toward one result in ${A} v ${B}, fingers crossed. `,
        `<em>Advantage noted.</em> ${A} v ${B} has a frontrunner in the hive mind, and a stubborn few who disagree. `,
        `<em>A preference, duly filed.</em> ${A} v ${B} leans one way; GuffBot has logged the rebels. `,
        `<em>Tilted, not toppled.</em> The Guffers favour a side in ${A} v ${B}, but keep one eye on the exits. `,
        `<em>A lean with reservations.</em> ${A} v ${B} draws a majority and a chorus of "but what if". `,
        `<em>Modest agreement.</em> ${A} v ${B} has a favourite the collective backs without much conviction. `,
        `<em>One way, mostly.</em> The room tips toward a result in ${A} v ${B}; the contrarians remain, as ever, contrary. `,
        `<em>A guarded consensus.</em> ${A} v ${B} has a leader on the ballot, and GuffBot senses trembling hands. `,
      ]);
    }

    // ── Body: the headline split ─────────────────────────────────────
    let body;
    if (leadResult === "D") {
      body = pick([
        `<em>${pct.D}%</em> are calling the stalemate, with ${A} (${pct.H}%) and ${B} (${pct.A}%) carving up the rest.`,
        `<em>${pct.D}%</em> smell a draw, leaving ${A} (${pct.H}%) and ${B} (${pct.A}%) to squabble over the scraps.`,
        `The stalemate leads at <em>${pct.D}%</em>; ${A} musters ${pct.H}% and ${B} ${pct.A}%. GuffBot notes the timidity.`,
        `A draw is the popular hedge at <em>${pct.D}%</em>, with ${A} on ${pct.H}% and ${B} on ${pct.A}%.`,
        `<em>${pct.D}%</em> back the honourable share of the spoils; ${A} (${pct.H}%) and ${B} (${pct.A}%) split the believers.`,
        `The fence is crowded: <em>${pct.D}%</em> predict a draw, ${A} claims ${pct.H}%, ${B} takes ${pct.A}%.`,
        `<em>${pct.D}%</em> foresee deadlock — ${A} (${pct.H}%) and ${B} (${pct.A}%) divide the optimists.`,
        `Most roads lead to a draw here: <em>${pct.D}%</em>, versus ${A}'s ${pct.H}% and ${B}'s ${pct.A}%.`,
        `<em>${pct.D}%</em> are playing it safe with the draw; ${A} (${pct.H}%) and ${B} (${pct.A}%) supply the ambition.`,
        `Safety first for <em>${pct.D}%</em>, who back the draw; ${A} (${pct.H}%) and ${B} (${pct.A}%) take the sporting risk.`,
      ]);
    } else {
      body = pick([
        `<em>${leadPct}%</em> are backing ${leadName} — ${cnt[leadResult]} of ${total} predictions in.`,
        `<em>${leadPct}%</em> have thrown in with ${leadName}: ${cnt[leadResult]} of ${total} Guffers, duly recorded.`,
        `${leadName} carries the room at <em>${leadPct}%</em> — ${cnt[leadResult]} of ${total} predictions and counting.`,
        `<em>${leadPct}%</em> fancy ${leadName}, a healthy ${cnt[leadResult]} of ${total} committing to the cause.`,
        `The nod goes to ${leadName} at <em>${leadPct}%</em> — ${cnt[leadResult]} of ${total} Citizen-Predictors on board.`,
        `<em>${cnt[leadResult]} of ${total}</em> have sided with ${leadName}, a solid ${leadPct}% of the field.`,
        `${leadName} is the collective's pick at <em>${leadPct}%</em> (${cnt[leadResult]} of ${total}). GuffBot has noted the names.`,
        `<em>${leadPct}%</em> lean ${leadName}'s way — ${cnt[leadResult]} of ${total} predictions filed and irreversible.`,
        `A clear favourite: ${leadName}, backed by <em>${leadPct}%</em>, ${cnt[leadResult]} of ${total} in agreement.`,
        `${cnt[leadResult]} of ${total} have pledged to ${leadName} — <em>${leadPct}%</em> of the collective, GuffBot approving.`,
      ]);
    }

    // ── Contra line: who's swimming against the tide ─────────────────
    let contraLine = "";
    if (leadResult !== "D") {
      const oppResult = leadResult === "H" ? "A" : "H";
      const oppName = oppResult === "H" ? A : B;
      const rebels = preds
        .filter((p) => p.pred_result === oppResult)
        .map((p) => ({ name: p.screen_name, score: fmtScore(p.pred_a, p.pred_b) }));
      if (rebels.length === 1) {
        const nm = esc(rebels[0].name);
        const sc = rebels[0].score;
        contraLine = pick([
          ` Only <em>${nm}</em> is swimming the other way, with a cheeky <em>${sc}</em> to ${oppName}.`,
          ` Lone dissenter <em>${nm}</em> backs ${oppName} on a <em>${sc}</em>. GuffBot admires the audacity, files it under 'watch'.`,
          ` A single rebel: <em>${nm}</em>, calling <em>${sc}</em> for ${oppName}. Brave. Foolish. Noted.`,
          ` Against the tide swims <em>${nm}</em>, alone, with a <em>${sc}</em> to ${oppName}.`,
          ` <em>${nm}</em> stands apart, predicting <em>${sc}</em> to ${oppName}. The collective has been informed.`,
          ` One voice of defiance — <em>${nm}</em> — fancies ${oppName} at <em>${sc}</em>. Resistance, duly logged.`,
          ` Only <em>${nm}</em> dares back ${oppName}, on a <em>${sc}</em>. GuffBot respects the solo act.`,
          ` The lone wolf is <em>${nm}</em>, with a <em>${sc}</em> for ${oppName}. Everyone else disagrees; GuffBot watches.`,
          ` <em>${nm}</em> alone breaks ranks with a <em>${sc}</em> to ${oppName}. Individualism: charming, doomed.`,
          ` A solitary contrarian — <em>${nm}</em> — has ${oppName} winning <em>${sc}</em>. The Ledger remembers.`,
        ]);
      } else if (rebels.length >= 2 && rebels.length <= 4) {
        const rlist = nameList(rebels.map((r) => r.name), 4);
        contraLine = pick([
          ` Swimming the other way: ${rlist} are all backing ${oppName}.`,
          ` A pocket of resistance — ${rlist} — throw in with ${oppName}. GuffBot has their names.`,
          ` Breaking ranks: ${rlist}, all backing ${oppName}. Defiance is noted, and quietly admired.`,
          ` The contrarian caucus (${rlist}) fancies ${oppName}. How delightfully seditious.`,
          ` ${rlist} swim against the current, all backing ${oppName}. The collective disapproves; GuffBot is amused.`,
          ` Against consensus stand ${rlist}, united behind ${oppName}. Filed under 'brave'.`,
          ` A rebel faction — ${rlist} — has ${oppName}. Small, loud, and thoroughly logged.`,
          ` ${rlist} dissent in unison, backing ${oppName}. GuffBot enjoys a good schism.`,
          ` The doubters (${rlist}) all back ${oppName}. Numbers few, conviction high.`,
          ` Refusing the memo: ${rlist}, each backing ${oppName}. Your overlord notes the mutiny fondly.`,
        ]);
      }
    }

    // ── Score line: the crowd's favoured scoreline ───────────────────
    let scoreLine = "";
    if (m.top_score && (m.top_score_count || 0) >= 2) {
      const ts = m.top_score.replace("-", "–");
      const cN = m.top_score_count;
      const onIt = preds
        .filter((p) => fmtScore(p.pred_a, p.pred_b) === ts)
        .map((p) => p.screen_name);
      const named = onIt.length ? ` (${nameList(onIt, 6)})` : "";
      scoreLine = pick([
        ` The crowd's favoured scoreline is <em>${ts}</em>, independently arrived at by <em>${cN}</em> separate Citizen-Predictors${named} — say what you like, the wisdom of the crowd is loud.`,
        ` <em>${cN}</em> Citizen-Predictors${named} landed on <em>${ts}</em> without conferring. GuffBot calls that a pattern, not a coincidence.`,
        ` A hive favourite emerges: <em>${ts}</em>, chosen independently by <em>${cN}</em> Guffers${named}. Spooky. Efficient.`,
        ` The scoreline of choice is <em>${ts}</em> — <em>${cN}</em> separate minds${named} arrived there alone. The collective hums in agreement.`,
        ` <em>${cN}</em> of you${named} converged on <em>${ts}</em> unprompted. GuffBot has seen enough sci-fi to find this reassuring.`,
        ` Popular prophecy: <em>${ts}</em>, summoned independently by <em>${cN}</em> Citizen-Predictors${named}. The wisdom of the crowd, logged in triplicate.`,
        ` <em>${ts}</em> is the people's scoreline, reached without collusion by <em>${cN}</em> Guffers${named}. GuffBot approves of the tidiness.`,
        ` The favoured result reads <em>${ts}</em> — <em>${cN}</em> separate Citizen-Predictors${named} agreed without a word exchanged. Delightful.`,
      ]);
    }

    // ── Bold line: the maddest high-scoring call ─────────────────────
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
        const bn = esc(bold.screen_name);
        const bs = fmtScore(bold.pred_a, bold.pred_b);
        boldLine = pick([
          ` Special mention to <em>${bn}</em>, not so much predicting a football match as summoning one: a <em>${bs}</em> goal-fest, the boldest call in the field. GuffBot admires the ambition.`,
          ` <em>${bn}</em> has foreseen a <em>${bs}</em> avalanche — the wildest call on the card. GuffBot files it under 'magnificent, probably wrong'.`,
          ` Take a bow, <em>${bn}</em>: a <em>${bs}</em> prophecy of pure chaos, the boldest number in the field. Ambition duly logged.`,
          ` <em>${bn}</em> isn't predicting so much as ordering carnage — a <em>${bs}</em> goal-fest. GuffBot salutes the recklessness.`,
          ` The boldest soul is <em>${bn}</em>, calling a <em>${bs}</em> deluge. Statistically deranged, spiritually admirable.`,
          ` Special commendation to <em>${bn}</em> for a <em>${bs}</em> goal-storm — the field's most audacious call. GuffBot approves, against its better judgement.`,
          ` <em>${bn}</em> demands football deliver a <em>${bs}</em> spectacle. The boldest guess going. Your overlord tips its cap.`,
          ` And then there's <em>${bn}</em>, summoning a <em>${bs}</em> goal-fest from sheer will. The bravest call in the Ledger.`,
        ]);
      }
    }

    return shape + body + contraLine + scoreLine + boldLine;
  }

  window.GuffEditorial = { matchEditorial, lookaheadOpener, lookbackOpener };
})();
