const { getRange, appendRow, toObjects, isTrue, respond } = require("./_sheets");
const { verifyToken } = require("./_auth");

exports.handler = async (event) => {
  if (event.httpMethod === "OPTIONS") return respond(200, {});

  // GET - return polls with aggregates (and whether this user has voted)
  if (event.httpMethod === "GET") {
    const user = verifyToken(event.headers.authorization);

    const [pollRows, responseRows] = await Promise.all([
      getRange("polls!A:E"),
      getRange("poll_responses!A:E"),
    ]);

    const polls = toObjects(pollRows);
    const responses = toObjects(responseRows);

    const result = polls
      .filter((p) => isTrue(p.live))
      .map((poll) => {
        const pollResponses = responses.filter((r) => r.poll_id === poll.poll_id);

        // Parse options (pipe-separated in sheet)
        const options = poll.options.split("|").map((o) => o.trim()).filter(Boolean);
        const has_other = isTrue(poll.has_other);

        // Build aggregate
        const aggregate = {};
        for (const opt of options) aggregate[opt] = 0;
        if (has_other) aggregate["__other__"] = 0;

        const otherAnswers = [];
        for (const r of pollResponses) {
          if (aggregate[r.answer] !== undefined) {
            aggregate[r.answer]++;
          } else {
            aggregate["__other__"] = (aggregate["__other__"] || 0) + 1;
            otherAnswers.push(r.answer);
          }
        }

        const myResponse = user
          ? pollResponses.find((r) => r.player_id === user.player_id)
          : null;

        return {
          poll_id: poll.poll_id,
          question: poll.question,
          options,
          has_other,
          total_responses: pollResponses.length,
          aggregate,
          other_answers: myResponse ? otherAnswers : [], // only show others if you've voted
          my_answer: myResponse ? myResponse.answer : null,
          voted: !!myResponse,
        };
      });

    return respond(200, { polls: result }, { "Cache-Control": "private, max-age=30, stale-while-revalidate=300" });
  }

  // POST - submit a poll answer
  if (event.httpMethod === "POST") {
    const user = verifyToken(event.headers.authorization);
    if (!user) return respond(401, { error: "Not logged in" });

    const { poll_id, answer } = JSON.parse(event.body || "{}");
    if (!poll_id || !answer) return respond(400, { error: "poll_id and answer required" });

    // Check poll exists and is live
    const pollRows = await getRange("polls!A:E");
    const polls = toObjects(pollRows);
    const poll = polls.find((p) => p.poll_id === poll_id);
    if (!poll) return respond(404, { error: "Poll not found" });
    if (!isTrue(poll.live)) return respond(400, { error: "Poll not active" });

    // Check hasn't already voted
    const responseRows = await getRange("poll_responses!A:E");
    const responses = toObjects(responseRows);
    const existing = responses.find(
      (r) => r.poll_id === poll_id && r.player_id === user.player_id
    );
    if (existing) return respond(409, { error: "Already voted on this poll" });

    // Validate answer is one of the options (or free text if has_other)
    const options = poll.options.split("|").map((o) => o.trim());
    const isValidOption = options.includes(answer);
    const isOther = isTrue(poll.has_other) && !isValidOption;
    if (!isValidOption && !isOther) return respond(400, { error: "Invalid answer" });
    if (isOther && answer.length > 200) return respond(400, { error: "Answer too long" });

    const submitted_at = new Date().toISOString();
    const player_name = user.screen_name || user.name || "";
    // columns: player_id | player_name | poll_id | answer | submitted_at
    await appendRow("poll_responses", [user.player_id, player_name, poll_id, answer, submitted_at]);

    return respond(200, { ok: true });
  }

  return respond(405, { error: "Method not allowed" });
};
