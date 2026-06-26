// Members-only read endpoint backing the Scotland-page poll breakdowns
// (e.g. "What do you call a Scotsman in the second round?"). For every live
// poll it groups poll_responses by answer and attaches player names, so the
// front-end can name names per option plus list any free-text "other"
// (bespoke) write-ins. Same response shape as gp-results.js so the Scotland
// renderers are reused.
//
// Auth-gated: it's a roll-call of everyone's answers, so logged-in only. One
// batched read; the result is identical for every viewer, so cache briefly.

const { getRanges, toObjects, isTrue, respond } = require("./_sheets");
const { verifyToken } = require("./_auth");

exports.handler = async (event) => {
  if (event.httpMethod === "OPTIONS") return respond(200, {});

  const user = verifyToken(event.headers && event.headers.authorization);
  if (!user) return respond(401, { error: "Members only — please log in." });

  let pollRows, respRows, playerRows;
  try {
    [pollRows, respRows, playerRows] = await getRanges([
      "polls!A:E",
      "poll_responses!A:E",
      "players!A:F",
    ]);
  } catch (e) {
    return respond(500, { error: e.message });
  }

  const polls = toObjects(pollRows).filter((p) => p.poll_id);
  const responses = toObjects(respRows).filter((r) => r.poll_id && r.player_id);
  const players = toObjects(playerRows).filter((p) => p.player_id);

  // Prefer the player's current screen_name; fall back to the name stored on
  // the response at vote time (some early rows stored an email there).
  const screenById = {};
  for (const p of players) screenById[p.player_id] = p.screen_name || p.real_name || "";
  const nameFor = (r) => screenById[r.player_id] || r.player_name || "Someone";

  const respByPoll = {};
  for (const r of responses) (respByPoll[r.poll_id] ||= []).push(r);

  const sortNames = (a, b) =>
    a.screen_name.localeCompare(b.screen_name, undefined, { sensitivity: "base" });

  const out = polls
    .filter((p) => isTrue(p.live))
    .map((p) => {
      const opts = (p.options || "").split("|").map((o) => o.trim()).filter(Boolean);
      const rs = respByPoll[p.poll_id] || [];

      const byAnswer = {};
      let total = 0;
      for (const r of rs) {
        const a = String(r.answer == null ? "" : r.answer).trim();
        if (a === "") continue;
        total++;
        (byAnswer[a] ||= []).push({ screen_name: nameFor(r) });
      }

      // Declared options first (in order, even with zero votes), then any
      // free-text / bespoke answers by count desc then alphabetically.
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
        .forEach((g) => groups.push(g));

      return {
        poll_id: p.poll_id,
        question: p.question || "",
        options: opts,
        has_other: isTrue(p.has_other),
        total,
        groups,
      };
    });

  return respond(200, { polls: out }, { "Cache-Control": "private, max-age=30" });
};
