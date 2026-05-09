# World Guff — The Daily Guff (stats page)

Two new files plus a small one-line edit to your `app.js`.

## Files

```
netlify/functions/daily-guff.js   ← NEW (data engine — crunches yesterday's results + tomorrow's previews)
public/stats.html                 ← NEW (the page itself)
```

## One change to `public/js/app.js`

Find the `buildNav()` function. The `nav.innerHTML` line for logged-in users probably looks like:

```js
nav.innerHTML = `
  <a href="/predictions.html" ...>⚽ My Picks</a>
  <a href="/leaderboard.html" ...>🏆 Table</a>
  ${user.is_admin ? `<a href="/admin.html" ...>⚙️ Admin</a>` : ""}
`;
```

Insert a Stats link between My Picks and Table:

```js
nav.innerHTML = `
  <a href="/predictions.html" ${location.pathname.includes("predictions") ? 'class="active"' : ""}>⚽ My Picks</a>
  <a href="/stats.html" ${location.pathname.includes("stats") ? 'class="active"' : ""}>📊 Stats</a>
  <a href="/leaderboard.html" ${location.pathname.includes("leaderboard") ? 'class="active"' : ""}>🏆 Table</a>
  ${user.is_admin ? `<a href="/admin.html" ${location.pathname.includes("admin") ? 'class="active"' : ""}>⚙️ Admin</a>` : ""}
`;
```

(The screenshot you sent earlier already showed "STATS" in the nav, so this might already be in your file. If so, no change needed.)

## What the page does

The page is called **The Daily Guff** in big letters at the top.

### Yesterday's Verdict
Looks at the most recent day with completed games (London time):
- Editorial opener with rotating copy (different every load — variety)
- Per-match recap: score, who got it exact, who got the result, who missed
- 🎯 Bullseye list — names of players who nailed the exact score
- Coloured callouts: ⭐ Star of the day, ↑ Biggest climber (with rank delta), ↓ Biggest faller, ⚽ Goalfest, 📖 Chalkiest call (high-consensus pick that came in), ⚡ Biggest shock (when 60%+ called it wrong)

### The Day Ahead
Looks at the next day with upcoming games:
- 🏦 Today's banker — match with highest consensus (≥60%)
- 🎢 Swing match — the most divided picks
- Per-match preview: kick-off time, DOUBLE POINTS flag if applicable, 3-segment consensus bar (Home / Draw / Away percentages), most popular scoreline, % of players who've submitted

## Privacy note

Individual predictions are **never** revealed for upcoming matches — only aggregate consensus. Once a match is settled, players who got the exact score get named in the bullseye list (for credit + ribbing). Players who missed are counted but not named. This feels right for a banter league.

## Editorial / variety

The opener for both sections is randomly picked from a pool of variants (5–6 each). Match recap headlines are also randomised. So reloading the page or visiting the next day gives slightly different copy, keeping it feeling fresh rather than rote.

## Empty states handled

- No completed days yet (pre-tournament): only "Day Ahead" section renders
- No upcoming days (tournament finished): only "Yesterday's Verdict" renders, with the most recent completed day
- Neither: friendly "no matches yet" placeholder

## Performance

The function does its work in a single pass. It pulls fixtures, predictions, players, and gp_responses in parallel from the sheet, then computes everything in-memory. For a league of 10–50 players over 64 fixtures, runs in well under a second.
