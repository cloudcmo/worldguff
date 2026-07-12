# CLAUDE.md — World Guff

World Guff is a World Cup 2026 prediction league web app for a group of friends. Players predict scorelines before each match; points are awarded based on accuracy. The site is live at **guffbot.co.uk**.

## Stack

- **Frontend:** Vanilla HTML/CSS/JS, no framework. Pages are in `public/`.
- **Backend:** Netlify Functions (Node.js) in `netlify/functions/`. Accessed via `/api/*` → `/.netlify/functions/*`.
- **Database:** Google Sheets (a single spreadsheet backing everything). All data access goes through `netlify/functions/_sheets.js`.
- **Auth:** JWT tokens (30-day expiry), issued at login, verified via `netlify/functions/_auth.js`.
- **Email:** Resend (via `netlify/functions/_email.js`).
- **Deploy:** Netlify. `public/` is the publish directory. Push to `main` deploys. Staging deploy via `deploy-staging.sh`.

## Google Sheets structure

One spreadsheet, multiple tabs:
- `players` — registered users
- `fixtures` — matches (includes `score_a`, `score_b`, `live` flag)
- `predictions` — all player predictions with `points_awarded`
- `live_state` — single-row cache of currently-live matches (written by `sync-scores`)
- `daily_guff_snapshots` — archive of daily match previews (4 cols: `guff_day_key`, `captured_at_utc`, `title`, `payload_json`)
- `push_subscriptions` — web-push subscriptions, one row per device (`player_id`, `endpoint`, `p256dh`, `auth`, `created_at`)

The `fixtures` tab also needs a **`notified_at`** column for full-time push notifications. It's optional in code (looked up by name; absent = feature silently off), but **without it no notification ever fires** — `sync-scores` produces zero notify candidates.

Env vars for Sheets: `GOOGLE_CLIENT_EMAIL`, `GOOGLE_PRIVATE_KEY`, `GOOGLE_SHEET_ID`.

## Key functions

| Function | Purpose |
|---|---|
| `login.js` | Issues JWT on valid PIN |
| `register.js` | Adds new player row |
| `submit.js` | Saves a prediction |
| `leaderboard.js` | Returns ranked player scores |
| `fixtures.js` | Returns fixture list |
| `daily-guff.js` | Today's match preview content (GuffBot) |
| `guffbot.js` | AI-generated match commentary |
| `sync-scores.js` | Scheduled every 5 min — pulls live scores from football-data.org, updates fixtures + predictions |
| `live-status.js` | Read endpoint for the live banner on leaderboard |
| `_snapshot.js` | Scheduled daily at 06:00 UTC — snapshots the daily guff to the archive |
| `archive.js` | Serves article list (snapshots + hand-written articles) |
| `polls.js` | Pub polls feature |
| `match-stats.js` | Per-match stats view |
| `calendar.js` | Serves fixtures.ics iCal feed |
| `push-subscribe.js` | GET config / POST save / DELETE remove a device's web-push subscription |

## Shared helpers (`netlify/functions/`)

- `_sheets.js` — all Google Sheets I/O (`getRange`, `appendRow`, `updateRow`, `replaceSheetData`, `toObjects`, `respond`, `isTrue`, etc.)
- `_auth.js` — `signToken` / `verifyToken`
- `_email.js` — email sending via Resend
- `_snapshot.js` — daily snapshot (also a scheduled function)
- `_push.js` — web-push helpers (`vapidConfigured`, `publicKey`, `buildMatchNotifications`, `sendAll`). The `web-push` lib is required lazily, only on a real send.

## Frontend JS

- `public/js/app.js` — shared: footer injection, auth helpers, shared UI
- `public/js/guffbot.js` — GuffBot chat UI
- `public/js/guffbot-tags.js` — GuffBot tag definitions
- `public/js/guff-editorial.js` — editorial/article rendering
- `public/js/fifaCodes.js` — FIFA country code lookup

## Articles / Archive

Hand-written articles live in `articles/{slug}.md`. The manifest is `articles/_index.json` (slug, title, date, type, standfirst, optional hero). To add an article: write the `.md`, add the manifest entry, commit and deploy.

## Scheduled jobs

- `sync-scores` — `*/5 * * * *` (every 5 min, active during tournament)
- `_snapshot` — `0 6 * * *` (06:00 UTC daily)

## Env vars (Netlify)

```
GOOGLE_CLIENT_EMAIL
GOOGLE_PRIVATE_KEY
GOOGLE_SHEET_ID
JWT_SECRET
FOOTBALL_DATA_API_KEY
SYNC_COMPETITION_CODE   (defaults to WC)
RESEND_API_KEY
VAPID_PUBLIC_KEY        (web push — generate with `npx web-push generate-vapid-keys`)
VAPID_PRIVATE_KEY       (web push)
VAPID_SUBJECT           (optional — mailto: or https: contact, defaults to mailto:hello@guffbot.co.uk)
```

## Live scores

Scores come from **football-data.org** v4 API (`/competitions/WC/matches`). Team names from the API may differ from sheet names — mismatches are handled by `TEAM_NAME_OVERRIDES` in `sync-scores.js`. After the draw (5 Dec 2025 — done), verify all 48 team names match.

Upgrade to €12/mo "Free w/ Livescores" tier before tournament starts for real-time scores (same API key, no code change).

## GuffBot

AI-generated daily match previews and commentary. Characterised as an authoritarian football pundit. Accessible at `/about.html` for full character description.

## Full-time push notifications

Opt-in web push that fires the moment a match finishes ("Full time: A 1–2 B — right result ✓ +N pts. You're now 3rd of 20."). Only players who predicted the match **and** have a subscribed device get one.

- **Where it's built:** `_push.js` (helpers + send), `push-subscribe.js` (subscription CRUD), `sw.js` (service worker that shows the notification), `app.js` `initNotify()` (the toggle on `/scores.html`), and the full-time block in `sync-scores.js` (detects newly-FINISHED matches, sends, stamps `notified_at`).
- **Three setup requirements — all must be present or it silently does nothing:**
  1. `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` env vars in Netlify. If unset, the `/scores.html` toggle renders empty (no "Turn on" button) and nothing sends.
  2. A `push_subscriptions` tab in the spreadsheet.
  3. A `notified_at` column on the `fixtures` tab.
- **Opt-in per device.** Users must tap "Turn on" on `/scores.html`. On iOS, web push only works for the installed PWA (add-to-home-screen) — the toggle prompts for this otherwise.
- **Bounded to recently-finished matches:** `NOTIFY_WINDOW_MS` (180 min from kickoff) stops a backlog firing when the feature is first enabled. Knockout matches with extra time + penalties can finish near this edge.
- **`notified_at` is only stamped once VAPID is configured** — so if push is misconfigured, matches re-fire once it's fixed rather than being silently consumed. To re-fire an already-stamped match, clear its `notified_at` cell (only re-fires if still inside the 180-min window).
- **Diagnostics:**
  - The "Turn on" card on `/scores.html` has a **"Send a test"** button (when subscribed) → `POST /push-subscribe {test:true}` pushes to your own devices and returns the raw send result. `codes:{403}` = VAPID key mismatch (re-subscribe needed); `no subscriptions for this user` = nothing saved.
  - `sync-scores` logs a `full-time push: {...}` line each time a match finishes (`notes`, `sent`, `failed`, `codes`) and its JSON response includes `notify_column_present` / `notify_candidates` / `notifications_sent`.

## Sheets read quota & the "Stand down" failure mode (read before touching live endpoints)

**Symptom seen 22 Jun 2026:** the Live Match page showed "STAND DOWN — No fixtures in the queue" during a genuinely live match (France v Iraq), then recovered on its own ~10 min later.

**Root cause:** Google Sheets allows **60 read requests/min per user**, and every visitor reads through the one service account, so the limit is shared across *everyone*. At kickoff a burst of viewers hit a cold CDN cache in the same second; each cold `live-match` + `live-status` load is an origin read, the herd blew past 60/min, and Google returned `429`s. `getRanges` was swallowing those `429`s into empty arrays (`[]`), so `live-match` saw zero fixtures and confidently returned `state:"standby"` — which was then **CDN-cached for 10 minutes** (`s-maxage=600`), pinning "Stand down" for all viewers long after the quota recovered. It was NOT a data problem (the fixture was `live=TRUE`, valid `kickoff_utc`, and present in the `live_state` cache) and NOT the football-data API (the live endpoints never call it).

**Guards now in place — do not remove these without understanding why:**
- `_sheets.js` `getRanges` **retries** `429`/`5xx` with a short randomised back-off (absorbs the kickoff herd), keeps the `400`→per-range fallback (a genuinely missing/optional tab), and on a persistent failure **throws instead of returning `[]`**. Never reintroduce "swallow a read error as empty data" — that's what disguised a blip as "no fixtures".
- `live-match.js` / `live-status.js` treat an **empty `fixtures` read as transient** (the tab is never legitimately empty mid-tournament) and return an uncacheable `no-store` response, never a cacheable standby/empty. Standby cache is now `s-maxage=30`, not 600. Their `catch` returns `503 {state:"unavailable"}` with `no-store`.
- `live-match.html` treats any failure or `state:"unavailable"` as **"keep the current view and soft-retry"** — it never renders an error or a false standby off one bad poll, and an empty `live-status` during a blip no longer triggers a state-reload storm.

**Invariants to preserve:**
- **A `batchGet` (one `getRanges` call) counts as ONE read request regardless of how many ranges it covers.** So trimming ranges out of a batch saves *zero* read quota — don't "optimise" reads by splitting one `batchGet` into several; that adds reads and enlarges the kickoff burst. (This is why `live-match` reads all five tabs in one call. Predictions/players are parsed only inside the live branch, but still fetched in that single read — a payload/compute tidy-up, not a quota change.)
- Steady-state is already fine: CDN `s-maxage` throttles each live endpoint to ≤~1 origin read/min no matter how many viewers. The quota only bites on the **cold-cache burst**, which the retry/back-off covers. Keep both endpoints CDN-cached.
- The live **score** path (sync-scores cron every ~1 min → `live_state` cache → `live-status` polled 30s) works well and is independent of `live-match`. Don't entangle them.

## Final-table tiebreak (first goal in the Final)

Players tied on points are separated by nearness (absolute distance, either side equal) to the minute of the first goal in the World Cup Final — a number-type general prediction. A predicted 0 means "goalless final"; if the Final has no goals the actual is 0 and nearest-to-zero applies. Full sort order: points → first-goal nearness → most exact scores → alphabetical.

- One shared definition: `_scoring.js` `firstGoalTiebreak(gps, gpResponses)`, used by both `leaderboard.js` and `my-scores.js` (never re-inline it — the two pages must agree).
- The GP row is identified by an optional **`tiebreak`** column on `general_predictions` (TRUE on that row), with a fallback question-text match on "first goal" + "final".
- The tiebreak only **activates once that GP's `correct_answer` is filled in** (after the Final). Before that it's a no-op and the table sorts as it always has.
- That GP's `points_available` is set to 0 — it exists purely for sorting.
- Once active it also splits displayed ranks (two players level on points but different distances no longer share a rank). Exact count and alphabet remain display-order only.
- Players with no numeric answer to the GP rank below anyone who answered, when level on points.
- The leaderboard response exposes `first_goal_tiebreak: { active, actual }`; the footnote copy under the table adapts automatically.

## Notes / known issues

- Penalty shootout scores: `sync-scores` records the after-extra-time score (e.g. 1-1), not the shootout result. Correct for prediction scoring purposes.
- Live banner only shows on leaderboard, not predictions page (5-min addition if wanted).
- Markdown parser in article renderer is minimal — handles headings, paragraphs, bold, italic, links, images, blockquote, inline code. No tables or footnotes.
- Snapshot replay uses simplified match-card UI vs live stats page.
