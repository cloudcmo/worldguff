# The World Guff Game Bible

**Purpose of this document:** everything you (or Claude) need to rebuild this game for a future tournament — Euros 2028, World Cup 2030, whatever — without re-deriving any of it from the code. It records the game design, the GuffBot character, the architecture, the data model, the integrations, the hard-won operational lessons, and a rebuild checklist. `CLAUDE.md` is the working engineering notes for THIS deployment; this file is the portable blueprint.

*Written July 2026, near the end of World Cup 2026 ("World Guff"), live at guffbot.co.uk.*

---

## 1. What the game is

A private score-prediction league for a group of friends, themed around an authoritarian robot pundit called **GuffBot**. Players predict exact scorelines for every match before kickoff, answer a set of tournament-long "General Predictions", and climb a live leaderboard that updates as real goals go in. The tone is the product: officious, surveillance-state robot humour ("Citizen-Predictor", "compliance is appreciated") wrapped around a genuinely solid prediction engine.

What made it work, in rough order of importance:

1. **Live scoring.** Points appear on the table within a minute of a goal. This is the single biggest engagement driver — people watch matches with the leaderboard open.
2. **GuffBot's voice.** Every surface (emails, banter lines, the About page, WhatsApp posts) is in character. Light touch — one line of menace beats a paragraph.
3. **Daily rhythm.** A "guff day" (07:00 UK → 06:59 UK) with a daily editorial recap/preview gave people a reason to open the site every morning.
4. **Small stakes, real drama.** The Penalty Lottery, double-points marquee fixtures, and a first-goal tiebreak all manufacture moments of shared agony in the group chat.
5. **Zero-friction auth.** Name + 4-digit PIN. No emails, no passwords, no verification. Everyone's a friend; the threat model is banter, not attack.

---

## 2. Game rules & mechanics

### 2.1 Match predictions

- Players predict an exact scoreline (e.g. 2–1) for every fixture. Editable until **kickoff**, then sealed (enforced server-side in `submit.js`).
- Scoring per fixture (values stored per-fixture in the sheet, so fully tunable):
  - **Correct result** (right winner, or a draw) → `points_result`
  - **Exact score** ("Bullseye" 🎯) → `points_exact`
- Points **rise by round**. WC2026 used roughly: Group 2/5, R32 3/6, R16 4/8, climbing to the **Final at 8/14**.
- **Double points fixtures:** selected marquee matches carry elevated points. "Double" is detected relative to the *modal points for that fixture's own stage* (`_scoring.js stageBaselines`/`isDoublePoints`), never a fixed threshold — otherwise later rounds' normal rates get falsely flagged.
- **No prediction = 0.** Forfeit is permanent, GuffBot notes it publicly.
- Knockout scoring judges the score **after extra time but before penalties** (football-data convention handled in `sync-scores.js extractPredictionScore`).

### 2.2 The Penalty Lottery (knockout advancement gamble)

A symmetric side-bet, only available to players who predicted a **draw** in a knockout match (i.e. they think it goes to pens):

- They may optionally pick which side advances (`pred_advance` = A or B), or sit it out.
- Resolves **only if the match actually goes to penalties**:
  - right pick → **+`points_advance`** · wrong pick → **−`points_advance`** · sat out → 0
- A predicted draw settled without pens voids the bet (no minus). Decisive predictions can never gamble.
- One shared implementation: `_scoring.js penaltyGamble()`. The gamble folds into the same `points_awarded` cell as the match points.
- The leaderboard "form" icons distinguish: 🔥 exact + shootout called right, 🤦🏻‍♂️ exact + called wrong, 🐔 exact draw but sat it out.

### 2.3 General Predictions (GPs)

Tournament-long questions locked before the opening match: winner, Golden Boot, England's exit round, total penalties, etc.

- Types: `number`, `choice` (pipe-separated options), free text. Worth **1–10 points** by difficulty (`points_available`).
- Resolved by filling in `correct_answer` on the sheet — `sync-scores` auto-scores them on its next run (no manual recalc). `resolved_at` is stamped so the Me-page feed can order by resolution time.
- Number answers must match exactly; text/choice compared case-insensitively, whitespace-collapsed.

### 2.4 Final-table tiebreak (first goal in the Final)

Players level on points are separated by **nearness to the minute of the first goal in the Final** — a number-type GP worth 0 points that exists purely for sorting. Predicted 0 = "goalless final"; if the Final is goalless the actual is 0 and nearest-to-zero applies. Full sort: **points → first-goal nearness → most exact scores → alphabetical**. Dormant until that GP's `correct_answer` is entered. Identified by the optional `tiebreak` column (TRUE) on `general_predictions`, with a question-text fallback ("first goal" + "final"). Single definition in `_scoring.js firstGoalTiebreak()`, consumed by both `leaderboard.js` and `my-scores.js` — never re-inline it.

### 2.5 Leaderboard activity rule

Players with no pick in the last 5 kicked-off fixtures *and* nothing predicted ahead are moved to a collapsed "not currently playing" section with `rank: null` (points retained; they rejoin instantly on their next prediction). Only enabled once ≥5 fixtures have kicked off. Keeps the visible table 1..N with no dead wood.

### 2.6 Polls, favourites, reactions (engagement extras — no points)

- **Polls:** admin-authored fun questions (pipe-separated options, optional free-text "other"), aggregate results shown after voting.
- **Favourites / "Your Rivals":** each player nominates up to 3 rivals; their daily comparison appears in their personalised Daily Guff section.
- **Reactions:** emoji reactions on other players' predictions on the live match page (and "anticipation" reactions on upcoming matches).

### 2.7 The prize

One real-world prize, described with maximum GuffBot pomp ("INVALUABLE FIRST PRIZE — a signed Colin Hendry shirt awaits the champion"). A dismissable lozenge on the leaderboard links to `/prize`. Champions accumulate `titles` (a players-sheet column) across tournaments.

---

## 3. GuffBot — the character

**Who he is:** an authoritarian football-pundit robot; Tournament Adjudicator; sector warden; runs the game as a benevolent surveillance state. Carl is officially "a human administrator... in a strictly subordinate operational capacity". Read `public/about.html` — it's the canonical character document, structured as a mock legal communiqué (§ I–VI).

**Voice rules (learned by iteration):**

- Short declaratives. "The bot is watching. The bot is always watching."
- Refers to himself as "the bot" or "I", players as "Citizens" / "Citizen-Predictors".
- Menace is always bureaucratic, never violent: files, dossiers, records, "maintenance windows", "(Statement subject to periodic revision.)"
- Compliments are withheld or immediately undercut: "Acceptable. Do not mistake this for praise."
- **Light touch beats copy-heavy.** One verdict line on an infographic; not paragraphs. The About page is the one place he's allowed to monologue.
- He admits uncertainty by silence, never hedging — the Elo model returns nothing rather than a fake 50/50 (see below).

**GuffBot's "brain":** `public/js/guffbot.js` (also `require()`d by the backend — dual browser/Node export). A **static Elo win/draw/loss model**: a hand-seeded table of international Elo ratings + the standard World Football Elo formula. No API, no key, no maintenance. Drives the "Guffbot favours X" tags on the predictions page and the daily commentary's numbers. Design rule: if either team is unrated or a placeholder, return `{known:false}` and say nothing. For a new tournament: re-seed the ratings table from published Elo, done.

**Where the voice appears:** Daily Guff editorial, match commentary tags (`guffbot-tags.js`), the About page, admin notification emails ("🤖 New Guffer:"), fixture-revealed emails, leaderboard/Me-page verdict lines, Guff Wrapped banter, WhatsApp announcements Carl posts manually, and the 404/goodnight pages.

---

## 4. Product surface (pages)

| Page | What it does |
|---|---|
| `index.html` | Landing: register / login. Logged-in users are auto-routed by `home-redirect.js` (live match → live page; already predicted next match → leaderboard; else → predictions). |
| `predictions.html` | The core input. All fixtures with lock states, points on offer, double-points badges, Guffbot-favours tags, Penalty Lottery pick on knockout draws, General Predictions section, UK broadcaster per fixture. |
| `leaderboard.html` | The table: rank, points, form dots (last 5 fixtures: E/R/W + lottery variants), +pts over last-5 window, live match banner, prize lozenge, inactive-players drawer, tiebreak footnote. |
| `scores.html` ("Me") | Personal page: **Guff Wrapped** infographic (see §4.1), match-by-match table, GP table, Grand Guff Score, polls voted on, cumulative points chart vs average & leader ("Guff Report" card, shareable). |
| `live-match.html` | During matches: live score/minute, everyone's predictions for the game, who's winning/losing points live, goal events, stats, emoji reactions. Countdown mode between games. |
| `stats.html` | Tournament-wide stats: records, streaks, match stats. |
| `players.html` | Player directory + favourites picker. |
| `polls.html` (via nav) / polls on Me page | Fun votes, aggregate reveals. |
| `article.html` | Renders markdown articles from `articles/` + `_index.json` (minimal parser: headings/bold/links/images/blockquote/code). |
| `goodnight.html` | End-of-tournament wind-down page; the old `archive.html` now 301s here. Daily snapshots retired late in the tournament. |
| `about.html` | The GuffBot communiqué (character bible + rules as bylaws). |
| `calendar.html` + `/fixtures.ics` | Subscribe-able iCal feed of fixtures (`calendar.js`). |
| `add-to-home.html` | PWA install instructions (needed for iOS web push). |
| `prize.html` | The prize, oversold. |
| `login.html`, `admin.html` | Auth + admin tools (recalc, backfills, api-id bootstrap, delete players). |
| `scotland.html`, `tdf-2026.html` | Side content: Scotland-focused GP breakdowns page; a Tour de France 2026 side-game with its own ics (`tdf-calendar.js`, `data/tdf-2026-stages.json`). Proof the platform stretches beyond football. |

### 4.1 Guff Wrapped (end-of-tournament infographic)

Spotify-Wrapped-style shareable card at the top of the Me page (built July 2026, in `scores.html`). Computed **entirely client-side from the existing `/my-scores` payload** (no extra endpoint): rank + points hero; tiles for bullseyes, right results, flat wrong, GPs right, pens sat out, best streak, best haul, favourite scoreline, skipped; a goal-o-meter (goals called vs served, optimist/pessimist, tournament total); one line of GuffBot verdict. "📤 Share my Guff" renders the card to PNG via html2canvas → Web Share API (share text: `Share your Guff #GuffWrapped https://guffbot.co.uk/scores.html`), download fallback.

---

## 5. Architecture

### 5.1 Stack

- **Frontend:** vanilla HTML/CSS/JS in `public/`, no framework, no build step. One shared `js/app.js` (nav, footer, auth helpers, `api()` fetch wrapper). Chart.js + html2canvas from cdnjs where needed.
- **Backend:** Netlify Functions (Node, CommonJS) in `netlify/functions/`, reached via the `/api/*` → `/.netlify/functions/:splat` redirect.
- **Database:** **one Google Sheet**, multiple tabs, accessed through a service account (`_sheets.js`). This was the best decision in the project — Carl can hand-edit anything, there's no migration story, and the admin UI is... Google Sheets.
- **Auth:** name + 4-digit PIN → SHA-256(pin + `PIN_SALT`) checked against `players.pin_hash` → JWT (30-day expiry, `_auth.js`), sent as a Bearer header by `app.js`.
- **Email:** Resend via `_email.js` (admin notifications; also `inbound-email.js` + `reset-pin.js` for PIN recovery).
- **Deploy:** push to `main` → Netlify production (guffbot.co.uk). `deploy-staging.sh` → staging branch/URL. `netlify.toml` holds redirects, pretty URLs, schedules, function timeouts, `included_files` (bundles `articles/**` and `data/**` into functions).
- **Design language:** dark retro-terminal ("VFD display") theme — Orbitron display font, JetBrains Mono, glowing orange/mustard/phosphor-green on deep navy. All tokens are CSS vars at the top of `public/css/style.css`.

### 5.2 The Google Sheet (data model)

One spreadsheet, env `GOOGLE_SHEET_ID`. Header row = column names; `toObjects()` maps rows to objects by header, so **column order is free but header names are contractual**. Optional columns are looked up by name and degrade gracefully when absent.

| Tab | Columns (contractual names) |
|---|---|
| `players` | `player_id`, `screen_name`, `real_name`, `pin_hash`, `joined`, `is_admin`, plus `titles` (championships won) and `email` (opt-in, written by `email-signup.js`) |
| `fixtures` | `fixture_id`, `stage` ("Group A", "Round of 32"... "Final"), `kickoff_utc`, `team_a/b`, `flag_a/b` (emoji), `live` (visible to players), `score_a/b`, `points_result`, `points_exact`, `points_advance` (lottery stake), `actual_winner` (A/B), `went_to_pens` (TRUE/FALSE); optional: `api_match_id`, `events_json` (goals/cards/subs/stats blob), `notified_at` (push consumed) |
| `predictions` | `player_id`, `fixture_id`, `pred_a`, `pred_b`, `pred_advance` (A/B/blank), `points_awarded`, timestamps |
| `general_predictions` | `gp_id`, `question`, `answer_type` (`number`/`choice`/text), `options` (pipe-separated), `points_available`, `deadline_utc`, `live`, `correct_answer`, `resolved_at`; optional `tiebreak` (TRUE on the first-goal-in-the-Final row) |
| `gp_responses` | `player_id`, `gp_id`, `answer`, `points_awarded`, timestamp |
| `polls` / `poll_responses` | `poll_id`, `question`, `options` (pipe), `has_other`, `live` / `player_id`, `poll_id`, `answer`, `submitted_at` |
| `live_state` | single-row cache: `last_sync_at`, `live_json`, `live_count` — written by sync-scores, read by all live endpoints |
| `favourites` | player → up to 3 favourite player_ids (rivals) |
| `reactions` | flat log of emoji reactions (fixture, target player or `__match__`, emoji, reactor) |
| `push_subscriptions` | `player_id`, `endpoint`, `p256dh`, `auth`, `created_at` — one row per device |
| `daily_guff_snapshots` | `guff_day_key`, `captured_at_utc`, `title`, `payload_json` — archived daily editions |
| broadcasters (see `_broadcasters.js`) | group stage hardcoded; knockout rows written by the daily `sync-broadcasters` scrape |

**Placeholder convention:** knockout fixtures are pre-loaded with bracket descriptors as team names ("Winner Group A", "Runner-up B", "1A", "TBC"...). `sync-scores` recognises these (`isPlaceholderTeamName`) and auto-fills real names when the API confirms them — flipping `live=TRUE`, wiping any stray predictions, and emailing the admin. Rows with real names are never touched by that path.

### 5.3 Backend functions (the API)

| Function | Role |
|---|---|
| `login.js` / `register.js` / `reset-pin.js` / `inbound-email.js` | Auth lifecycle. Registration appends a player row + emails admin. PIN reset via inbound email flow. |
| `submit.js` / `submit-gp.js` | Save match predictions (rejects after kickoff; blanks `points_awarded` on amend) / save GP answers (rejects after deadline). |
| `fixtures.js`, `my-predictions.js` | Fixture list + the logged-in player's picks (with broadcaster + double-points info). |
| `leaderboard.js` | The table (see §2.5, §2.4). Batched single read; adaptive CDN cache. |
| `my-scores.js` | Everything the Me page needs in one call: board mirror, per-match verdicts, lottery breakdowns, GP table, chart series, polls. |
| `live-match.js` / `live-status.js` | Live page state machine (live/countdown/standby) / lightweight banner poll. Neither ever calls the football API — they read the `live_state` cache. |
| `sync-scores.js` | **The heart.** Scheduled every minute (see §6.1). |
| `score.js` | Admin manual recalc — same shared scoring code as sync. The fallback if the API fails on match day. |
| `bootstrap-api-ids.js` | Admin: map API match ids onto knockout fixture rows by (stage, kickoff ±2h). |
| `backfill-events.js` | Admin: batch-backfill `events_json` for played matches; `?force=1`, `?dryRun=1`. |
| `api-check.js` | Admin diagnostic: is the API tier returning deep data? Targeted probe: `/api-check?home=X&away=Y`. |
| `daily-guff.js` + `_guffday.js` + `_snapshot.js` | The daily editorial payload (guff-day windowing, recaps, previews, rivals) + its archived snapshot. |
| `guffbot.js` | The Elo model (shared browser/Node). |
| `archive.js`, `polls.js`, `favourites.js`, `react.js`, `players.js`, `match-stats.js`, `tournament-stats.js`, `gp-results.js`, `email-signup.js`, `home-redirect.js`, `delete-players.js` | Feature endpoints, mostly self-describing headers in-file. |
| `calendar.js` / `tdf-calendar.js` | iCal feeds. |
| `push-subscribe.js` + `_push.js` | Web-push subscription CRUD + full-time notification builder/sender (VAPID). |
| `sync-broadcasters.js` + `_broadcasters.js` | Daily scrape of UK TV assignments for knockout rounds. |
| Shared: `_sheets.js`, `_auth.js`, `_email.js`, `_scoring.js`, `_match-events.js` | Sheets I/O (batch reads, retries), JWT, Resend, scoring math, event normalisers. **All scoring math lives in `_scoring.js` — one definition, many consumers.** |

### 5.4 Environment variables

```
GOOGLE_CLIENT_EMAIL / GOOGLE_PRIVATE_KEY / GOOGLE_SHEET_ID   ← service account + sheet
JWT_SECRET                                                    ← token signing
PIN_SALT                                                      ← pin hashing
FOOTBALL_DATA_API_KEY                                         ← football-data.org token
SYNC_COMPETITION_CODE                                         ← "WC" (change per tournament, e.g. "EC")
RESEND_API_KEY / ADMIN_NOTIFY_EMAIL / NOTIFY_FROM_EMAIL       ← email
VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY / VAPID_SUBJECT          ← web push (npx web-push generate-vapid-keys)
SITE_BASE_URL                                                 ← optional; Netlify's URL var normally suffices
```

---

## 6. The live-score pipeline (the part worth copying exactly)

### 6.1 sync-scores.js — scheduled every minute during the tournament

One run does, in order:

1. **One** list call to football-data.org v4 (`/competitions/{code}/matches` — all matches, not just live, so knockout name reveals are caught).
2. **One** batched Sheets read (fixtures, predictions, team_flags, live_state).
3. Match API rows to sheet rows: by `api_match_id` first, then by exact `(home→team_a, away→team_b)` name pair through `TEAM_NAME_OVERRIDES` + accent-stripping normalisation. **Order matters: a reversed manual row silently never matches.**
4. Knockout naming: API has real teams + sheet row is a placeholder → write names/flags, flip `live=TRUE`, wipe stray predictions, email admin.
5. Score sync: write changed scores (prediction-relevant score = after ET, before pens), recalc `points_awarded` **only for changed fixtures**, writing **only changed cells** in one batched write (never rewrite whole columns from a snapshot — concurrent-write races).
6. Per-match detail fetches (goals/cards/subs/stats) only for live matches or just-finished ones missing `events_json` — with a self-heal re-fetch when the stored goal list is shorter than the final score (the feed attributes scorers a few minutes after the score; writing too early freezes an incomplete list).
7. Auto-score GPs whose `correct_answer` appeared.
8. Write the `live_state` snapshot (change-conditional — idle minutes cost zero writes).
9. Full-time push notifications (see §6.3), guarded by an unresolved-knockout-draw check (a provider glitch can flash FINISHED at 90' in a level knockout before ET — treat as still in play).

Cost: 1 API list call + 0–8 detail calls per minute; ~1–3 Sheets ops per active minute. Comfortably inside all free-ish tiers.

### 6.2 The read-quota lesson (do not relearn this the hard way)

Google Sheets allows **60 read requests/min per user**, and every visitor reads through the one service account — the limit is shared across everyone. At a big kickoff, a herd of viewers hitting a cold CDN cache blew through it; `429`s were being swallowed as empty arrays; "no fixtures" was cached as standby for 10 minutes mid-match ("STAND DOWN" incident, 22 Jun 2026). The fixes, all still in place and all portable:

- `getRanges` retries 429/5xx with randomised backoff and **throws** on persistent failure — never return `[]` for a failed read.
- Live endpoints treat an empty fixtures read as transient → `no-store`, never a cacheable empty. Short standby cache (30s, not 600).
- Frontends treat any failed poll as "keep current view, soft-retry" — never render an error state off one bad poll.
- **One `batchGet` = one read request regardless of range count** — always batch, never split.
- CDN `s-maxage` caps every public endpoint at ~1 origin read/min regardless of audience.

### 6.3 Full-time web push

Opt-in per device ("Turn on" on the Me page; iOS requires the installed PWA). When a match a player predicted finishes: "Full time: A 1–2 B — right result ✓ +N pts. You're now 3rd of 20." Three prerequisites or it silently does nothing: VAPID env vars, a `push_subscriptions` tab, a `notified_at` column on fixtures. `notified_at` is only stamped once VAPID is configured (misconfiguration re-fires rather than swallowing); a 180-min-from-kickoff window stops backlogs firing when first enabled. Diagnostics: "Send a test" button, and a structured `full-time push:` log line per finish.

### 6.4 API tier

football-data.org free tier delays scores 1–2 min; the **€12/mo "Free w/ Livescores" tier** makes them real-time — same key, no code change. Upgrade ~2 weeks before the tournament, cancel after. Watch for: team-name variants (extend `TEAM_NAME_OVERRIDES`, kept in sync in `backfill-events.js`), missing fixtures near round boundaries (the ENG–ARG semi took days to appear — manual sheet entry + `score.js` recalc is the fallback), pens reported inside `fullTime` (handled by `extractPredictionScore`).

---

## 7. Operational invariants (short version — CLAUDE.md has the long one)

1. All scoring math in `_scoring.js`; every consumer requires it. Never fork the logic.
2. One batched read per endpoint; batching more ranges is free, splitting is not.
3. Never swallow a Sheets read error as empty data.
4. Live endpoints never call the football API — the sync cron + `live_state` cache decouple them.
5. Manually-entered sheet scores are respected; the sync only writes on API-vs-sheet difference.
6. Optional columns (by-name lookup, absent = feature off) are how features ship without migrations.
7. Write only changed cells; never rewrite a column from a start-of-run snapshot.
8. Netlify `Cache-Control` only applies on published deploys, not previews.

---

## 8. Rebuild checklist for the next tournament

Roughly in order, ~a weekend of work given this repo as the base:

**Foundations**
1. Copy the repo; global-rename branding (World Guff → new name), re-skin if desired (all colour tokens in one CSS block).
2. New Google Sheet: create all tabs from §5.2 with header rows (or copy the old sheet and clear data rows). New service account share.
3. Netlify site + env vars (§5.4). Fresh `PIN_SALT`/`JWT_SECRET`/VAPID keys. Set `SYNC_COMPETITION_CODE` (Euros = `EC`).
4. Confirm football-data.org covers the competition on your tier; check their stage enum for the bracket (LAST_16 etc. — `bootstrap-api-ids.js STAGE_ALIAS` and `stageLabel` may need entries, e.g. no R32 at a Euros).

**Content**
5. Load fixtures: group games with real names; knockouts as placeholder rows with `points_result`/`points_exact`/`points_advance` per round. Decide the points matrix and double-points marquees.
6. `team_flags` tab + `TEAM_CODE` map (scores.html) + `TEAM_NAME_OVERRIDES` (sync-scores + backfill-events) for the qualified teams. After the draw, curl the API once and reconcile every name.
7. Re-seed GuffBot's Elo table (`public/js/guffbot.js`) from current published Elo ratings.
8. Write the General Predictions (include the 0-point first-goal-in-the-Final tiebreak row, `tiebreak=TRUE`). Set deadlines to opening kickoff.
9. Rewrite `about.html` for the new cycle (GuffBot refers to prior tournaments and repeat offenders — continuity is part of the joke). Update the prize.

**Wiring**
10. Deploy; run `bootstrap-api-ids` (dry-run first) once the API lists the competition; spot-check `api-check`.
11. Turn on the sync schedule (`netlify.toml`: every 5 min pre-tournament is fine; every 1 min during). Verify one manual run end-to-end: fixture score in sheet → points → leaderboard.
12. Upgrade the API tier just before kickoff; test push on iOS (PWA) and Android.
13. Soft-launch to players: registration email flows, predictions in, calendar subscription.

**During**
14. Daily: glance at function logs; enter GP `correct_answer`s as they resolve; write the occasional article.
15. After the Final: enter the first-goal minute (tiebreak activates), declare the champion, increment their `titles`.

**Wind-down**
16. Cancel the API tier. Set sync back to 5-min or comment out the schedule. Goodnight page. Archive (see below).

---

## 9. Post-tournament archive

Two artefacts worth producing at the end of each cycle:

1. **A visual archive PDF** — full-page screenshots of every page (leaderboard final state, Me pages, live-match in countdown, stats, about, prize...) bound into one PDF for posterity. Claude can do this via the Chrome extension against a logged-in session, then assemble with the pdf tooling.
2. **A data snapshot** — duplicate the Google Sheet (File → Make a copy) as `worldguff-2026-final`; it is the complete historical record and the source for "GuffBot remembers 2026" content next cycle.

Keep the repo as-is on a tagged commit (`wc2026-final`); build the next game on a branch or fresh copy.

---

## 10. Known quirks & deliberate simplifications

- Pens: sheet stores the after-ET score, not the shootout result (correct for scoring; the lottery captures the shootout).
- The markdown article parser is intentionally tiny (no tables/footnotes).
- `daily_guff_snapshots` and the daily editorial were retired late in WC2026 in favour of the "Goodnight" page; the machinery still works if wanted next time (`_snapshot.js` stays deployable, schedule commented out in `netlify.toml`).
- The live banner shows on the leaderboard, not the predictions page (deliberate scope cut).
- `NOTIFY_WINDOW_MS` (180 min) can clip a full-time push for a knockout that goes deep into pens.
- Snapshot replay renders a simplified match card vs the live stats page.
- `README.md` and `SETUP.md` are historical build-bundle notes, superseded by this file + `CLAUDE.md`.

