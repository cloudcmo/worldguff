# World Guff — Live Scores

Auto-pulls World Cup match scores every 5 minutes from football-data.org, updates the leaderboard in near real-time, and shows a live status banner at the top of the table.

## Files in this bundle

```
netlify/functions/sync-scores.js    ← NEW (scheduled — runs every 5 min)
netlify/functions/live-status.js    ← NEW (read endpoint for the live banner)
public/leaderboard.html             ← REPLACE (live banner + smart polling)
```

## Setup steps

### 1. Sign up at football-data.org

- https://www.football-data.org/client/register
- Get your API key (free tier — 10 calls/min, World Cup included, **scores delayed**)
- We'll upgrade to the €12/mo "Free w/ Livescores" tier on ~1 June for real live scores. Until then the free tier shows scores that are 1–2 mins behind reality, which is fine for testing.

### 2. Add Netlify env vars

In **Netlify → Site settings → Environment variables**:

```
FOOTBALL_DATA_API_KEY  = (your token from football-data.org)
SYNC_COMPETITION_CODE  = WC      ← optional, defaults to WC
```

Mark `FOOTBALL_DATA_API_KEY` as a **secret**.

### 3. Add a new sheet tab: `live_state`

Single-row cache the scheduled function writes to. Create a new tab called **`live_state`** with these column headers in row 1:

| Col | Header |
|-----|--------|
| A | `last_sync_at` |
| B | `live_json` |
| C | `live_count` |

(Leave the data rows empty — the function fills it.)

### 4. The cron schedule

The schedule is set inline in `sync-scores.js` via `exports.config.schedule = "*/5 * * * *"`. Netlify reads that on deploy and registers the function. Nothing extra to configure.

If you'd prefer to pause it (e.g. between tournaments), comment out that block and redeploy — the function will then only run on manual invocation from the Netlify dashboard.

### 5. Deploy

`git push`. The scheduled function activates after Netlify detects it. You can then manually trigger it once from **Netlify → Site → Functions → sync-scores → Run now** to verify it works.

## How it works

**Every 5 minutes:**
1. Calls `GET https://api.football-data.org/v4/competitions/WC/matches?status=LIVE,IN_PLAY,PAUSED,FINISHED`
2. For each match in the response, finds the matching row in your `fixtures` sheet by team-name comparison (with a built-in lookup table for awkward variants like "United States" → "USA")
3. If the score has changed since last poll, writes the new score to `fixtures.score_a` / `score_b`
4. Recalculates `points_awarded` for every prediction on that fixture (only — not the whole sheet)
5. Writes a snapshot of currently-live matches to the `live_state` tab

**On the leaderboard page:**
- Polls `/live-status` on load, then every 30 seconds while live games are happening, every 2 minutes otherwise
- Stops polling entirely when the tab is hidden; resumes (with an immediate poll) when the tab regains focus
- Re-fetches the leaderboard only when the live state has actually changed (a goal, a final whistle, etc.) — not on every poll
- Shows a live banner at the top with three modes:
  - **Live** (red, pulsing): "Live · 🏴󠁧󠁢󠁥󠁮󠁧󠁿 England 1–1 Tunisia 🇹🇳 73' · Table updates as goals go in"
  - **Latest** (grey): "Latest · Brazil 2–1 Portugal · Up to date · next France v Argentina · Sun 14:00"
  - **Up next** (grey, when no games yet finished): "Up next · Spain v Germany · Wed 17:00"

## Cost / quota analysis

**Netlify scheduled function** (sync-scores)
- 12 invocations/hour × 24 hours = 288/day
- Across 39 tournament days = ~11k invocations
- Plus low-traffic noise the rest of the year
- Free tier: 125k/month. Comfortable.

**Netlify on-demand function** (live-status, called by browsers)
- Cached at the CDN edge for 60s — actual function executions capped at ~1440/day regardless of audience size
- Browsers see ~30s cache freshness due to the public/30s vs s-maxage/60s split

**football-data.org calls**
- 1 call every 5 mins = 0.2 calls/min
- Free tier: 10 calls/min. €12 livescore tier: 20 calls/min. Trivial use either way.

## Team-name lookup

The function has a built-in `TEAM_NAME_OVERRIDES` map for common API↔sheet name mismatches. After the World Cup draw on **5 December 2025** we'll know all 48 final team names — at that point you should:

1. Hit the API once (e.g. via curl) and look at the `homeTeam.name` / `awayTeam.name` fields it returns
2. For any that differ from your sheet, add an entry in `TEAM_NAME_OVERRIDES`
3. Redeploy

Already in there: USA, South Korea, Ivory Coast, Iran, Turkey.

## Free tier vs paid tier

- **Now (free tier):** scores will populate but with ~1-2 min delay. Fine for testing the full pipeline.
- **From ~1 June 2026:** upgrade to the €12/month "Free w/ Livescores" tier at football-data.org. Same API key, no code changes, scores become real-time.
- **After tournament:** cancel the subscription. ~€24 total spend.

## Manual override

Nothing about this changes the existing admin recalculate flow. If you spot the bot getting a score wrong (rare, but possible during disputed VAR situations), just edit the score directly in the fixtures sheet — the bot will leave manually-entered scores alone unless football-data.org also updates and sends a different value.

The bot only writes to: `fixtures.score_a`, `fixtures.score_b`, `predictions.points_awarded` (for affected fixtures only), and the `live_state` tab. It never writes to players, GP responses, polls, or anything else.

## Things I should flag

1. **The bot doesn't yet handle penalty shootouts in knockout games.** If it goes to penalties, football-data.org reports the score as the result *after* shootouts (e.g. 1-1 with shootout 5-4). Your `score_a`/`score_b` will end up as 1-1 (after-extra-time). That's probably what you want for prediction scoring, but worth knowing — players who predicted "2-2 then France win on pens" still get scored against the 1-1 final whistle scoreline.

2. **The football-data.org API doesn't always return a "minute" field consistently** during half-time, the minute may be reported as "HT" (literal text) or stay as the last minute of the first half. The banner displays whatever it gets.

3. **The live banner does NOT show match details on the predictions page** — only the leaderboard. If you want it on predictions too, that's a 5-minute follow-up.

4. **Caching behaviour requires a published deploy.** Netlify Cache-Control headers don't apply on Deploy Previews, so during testing the function will re-execute on every poll. Once you push to main, the CDN cache kicks in.
