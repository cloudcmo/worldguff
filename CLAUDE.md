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

## Shared helpers (`netlify/functions/`)

- `_sheets.js` — all Google Sheets I/O (`getRange`, `appendRow`, `updateRow`, `replaceSheetData`, `toObjects`, `respond`, `isTrue`, etc.)
- `_auth.js` — `signToken` / `verifyToken`
- `_email.js` — email sending via Resend
- `_snapshot.js` — daily snapshot (also a scheduled function)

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
```

## Live scores

Scores come from **football-data.org** v4 API (`/competitions/WC/matches`). Team names from the API may differ from sheet names — mismatches are handled by `TEAM_NAME_OVERRIDES` in `sync-scores.js`. After the draw (5 Dec 2025 — done), verify all 48 team names match.

Upgrade to €12/mo "Free w/ Livescores" tier before tournament starts for real-time scores (same API key, no code change).

## GuffBot

AI-generated daily match previews and commentary. Characterised as an authoritarian football pundit. Accessible at `/about.html` for full character description.

## Notes / known issues

- Penalty shootout scores: `sync-scores` records the after-extra-time score (e.g. 1-1), not the shootout result. Correct for prediction scoring purposes.
- Live banner only shows on leaderboard, not predictions page (5-min addition if wanted).
- Markdown parser in article renderer is minimal — handles headings, paragraphs, bold, italic, links, images, blockquote, inline code. No tables or footnotes.
- Snapshot replay uses simplified match-card UI vs live stats page.
