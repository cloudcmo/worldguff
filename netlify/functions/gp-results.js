// Members-only read endpoint backing the Scotland-page "what you lot
// reckoned" breakdowns. For every general-prediction question it groups the
// gp_responses by answer and attaches player names, so the front-end can name
// names (who picked each option, plus any free-text / bespoke write-ins).
//
// Auth-gated: the data is a roll-call of ~everyone's answers, so we only serve
// it to logged-in players. One batched read keeps it within the Sheets quota;
// the result is the same for every viewer so it's safe to cache briefly.

const { getRanges, toObjects, respond } = require("./_sheets");
const { verifyToken } = require("./_auth");

exports.handler = async (event) => {
  if (event.httpMethod === "OPTIONS") return respond(200, {});

  const user = verifyToken(event.headers && event.headers.authorization);
  if (!user) return respond(401, { error: "Members only — please log in." });

  let gpRows, respRows, playerRows;
  try {
    [gpRows, respRows, playerRows] = await getRanges([
      "general_predictions!A:H",
      "gp_responses!A:F",
      "players!A:F",
    ]);
  } catch (e) {
    return respond(500, { error: e.message });
  }

  const questions = toObjects(gpRows).filter((g) => g.gp_id);
  const responses = toObjects(respRows).filter((r) => r.gp_id && r.player_id);
  const players = toObjects(playerRows).filter((p) => p.player_id);

  const nameById = {};
  for (const p of players) {
    nameById[p.player_id] = {
      screen_name: p.screen_name || p.real_name || "Someone",
      real_name: p.real_name || "",
    };
  }

  const respByGp = {};
  for (const r of responses) {
    (respByGp[r.gp_id] ||= []).push(r);
  }

  const sortNames = (a, b) =>
    a.screen_name.localeCompare(b.screen_name, undefined, { sensitivity: "base" });

  const out = questions.map((g) => {
    const opts =
      g.answer_type === "choice" && g.options
        ? g.options.split("|").map((o) => o.trim()).filter(Boolean)
        : [];
    const rs = respByGp[g.gp_id] || [];

    // Group responses by their (trimmed) answer string.
    const byAnswer = {};
    let total = 0;
    for (const r of rs) {
      const a = String(r.answer == null ? "" : r.answer).trim();
      if (a === "") continue;
      total++;
      (byAnswer[a] ||= []).push(nameById[r.player_id] || { screen_name: "Someone", real_name: "" });
    }

    // Declared options first, in their original order (even with zero picks so
    // a chart shows the full spectrum), then any non-option answers
    // (write-ins / bespoke) by count desc, then alphabetically.
    const groups = [];
    const seen = new Set();
    for (const o of opts) {
      const names = (byAnswer[o] || []).slice().sort(sortNames);
      groups.push({ answer: o, count: names.length, names, is_option: true });
      seen.add(o);
    }
    Object.keys(byAnswer)
      .filter((a) => !seen.has(a))
      .map((a) => ({
        answer: a,
        count: byAnswer[a].length,
        names: byAnswer[a].slice().sort(sortNames),
        is_option: false,
      }))
      .sort((x, y) => y.count - x.count || x.answer.localeCompare(y.answer))
      .forEach((grp) => groups.push(grp));

    return {
      gp_id: g.gp_id,
      question: g.question || "",
      answer_type: g.answer_type || "text",
      options: opts,
      correct_answer: g.correct_answer && g.correct_answer !== "" ? g.correct_answer : null,
      total,
      groups,
    };
  });

  return respond(200, { questions: out }, {
    "Cache-Control": "private, max-age=30",
  });
};
