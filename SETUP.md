# World Guff — Setup Guide

## 1. Google Sheet structure

Create a new Google Sheet and add these five tabs with exact column headers (row 1):

---

### `fixtures`
| Column | Header | Notes |
|--------|--------|-------|
| A | fixture_id | Unique ID — use format `m001`, `m002` etc |
| B | team_a | Left / home team name e.g. `England` |
| C | team_b | Right / away team name e.g. `USA` |
| D | flag_a | Emoji flag e.g. `🏴󠁧󠁢󠁥󠁮󠁧󠁿` |
| E | flag_b | Emoji flag e.g. `🇺🇸` |
| F | stage | e.g. `Group A`, `Round of 32`, `Quarter-final` |
| G | kickoff_utc | ISO 8601 UTC datetime e.g. `2026-06-11T19:00:00Z` |
| H | live | `TRUE` or `FALSE` — set TRUE to show to players |
| I | score_a | Actual score for team_a — fill in after the match |
| J | score_b | Actual score for team_b — fill in after the match |
| K | points_result | Points for correct result (W/D/L) — default `2` |
| L | points_exact | Points for exact score — default `5` |

**Kickoff times:** Always store in UTC. The frontend converts to UK time (Europe/London) for display, handling BST automatically.

**Points per match:** You can vary these per row. A knockout final could be `points_result=3, points_exact=10` for example.

---

### `predictions`
| Column | Header | Notes |
|--------|--------|-------|
| A | player_id | Auto-filled by app |
| B | fixture_id | Auto-filled by app |
| C | pred_a | Player's predicted score for team_a |
| D | pred_b | Player's predicted score for team_b |
| E | points_awarded | Auto-filled when you run recalculation |
| F | submitted_at | Auto-filled by app |
| G | locked | Auto-filled (reserved for future use) |

**Do not edit this sheet manually** — it's written by the app.

---

### `players`
| Column | Header | Notes |
|--------|--------|-------|
| A | player_id | Auto-filled on registration |
| B | name | Player's display name |
| C | pin_hash | Hashed PIN — never share this |
| D | joined | Auto-filled timestamp |
| E | is_admin | `TRUE` for admin, `FALSE` for everyone else |

**To make yourself admin:** After registering through the app, find your row in this sheet and change `is_admin` to `TRUE`. This gives you access to `/admin`.

---

### `polls`
| Column | Header | Notes |
|--------|--------|-------|
| A | poll_id | Unique ID e.g. `poll001` |
| B | question | The question text |
| C | options | Pipe-separated options e.g. `England|France|Brazil|Argentina` |
| D | has_other | `TRUE` to show a free-text "Other" field, `FALSE` otherwise |
| E | live | `TRUE` to show to players |

**Example poll row:**
```
poll001 | Who will win the Golden Boot? | Mbappe|Bellingham|Vinicius Jr|Haaland | TRUE | TRUE
```

---

### `poll_responses`
| Column | Header | Notes |
|--------|--------|-------|
| A | player_id | Auto-filled |
| B | poll_id | Auto-filled |
| C | answer | The player's answer |
| D | submitted_at | Auto-filled |

**Do not edit this sheet manually.**

---

## 2. Google Service Account

1. Go to [Google Cloud Console](https://console.cloud.google.com/)
2. Create a new project (or use an existing one)
3. Enable the **Google Sheets API**
4. Go to **IAM & Admin → Service Accounts** → Create service account
5. Name it `world-guff` or similar
6. Download the JSON key file
7. From the JSON, you'll need:
   - `client_email` → becomes `GOOGLE_CLIENT_EMAIL`
   - `private_key` → becomes `GOOGLE_PRIVATE_KEY`
8. **Share your Google Sheet** with the service account email (editor access)

---

## 3. Environment variables

Set these in Netlify: **Site → Environment variables**

| Variable | Value |
|----------|-------|
| `GOOGLE_SHEET_ID` | The long ID from your Sheet URL |
| `GOOGLE_CLIENT_EMAIL` | From service account JSON |
| `GOOGLE_PRIVATE_KEY` | From service account JSON (include the full `-----BEGIN...` block) |
| `JWT_SECRET` | Any long random string — generate with `openssl rand -hex 32` |
| `PIN_SALT` | Any long random string — generate with `openssl rand -hex 16` |

**Finding your Sheet ID:** It's the string between `/d/` and `/edit` in the Sheet URL:
`https://docs.google.com/spreadsheets/d/THIS_BIT_HERE/edit`

---

## 4. Deploy to Netlify

```bash
cd /Users/carl/code/worldguff

# Init git (if not already)
git init
git remote add origin https://github.com/cloudcmo/worldguff

# Install deps locally for testing
npm install

# First deploy
git add .
git commit -m "Initial build"
git push -u origin main
```

Netlify will auto-deploy from GitHub. Make sure:
- Build command: *(leave blank — static site)*
- Publish directory: `public`
- Functions directory: `netlify/functions`

---

## 5. First-time setup checklist

- [ ] Google Sheet created with all 5 tabs and correct headers
- [ ] Service account created and sheet shared with it
- [ ] All 5 environment variables set in Netlify
- [ ] Deployed to Netlify
- [ ] Register yourself at `/login` → Join up tab
- [ ] Set `is_admin = TRUE` for your player row in the sheet
- [ ] Add a test fixture to `fixtures` tab with `live = TRUE`
- [ ] Test a prediction as yourself
- [ ] Run recalculation from `/admin` after adding a score

---

## 6. Running the game

### Adding group stage fixtures (before the tournament)
Add all 48 group stage matches to the `fixtures` sheet. Set `live = FALSE` initially. Set them to `TRUE` in batches as you're ready — or all at once.

### When a match result comes in
1. Open the `fixtures` sheet
2. Add `score_a` and `score_b` for the completed match
3. Go to `/admin` → click **Run recalculation**
4. Points update instantly for all players

### Adding knockout fixtures
Once group stage is done, simply add new rows to `fixtures` with the actual teams and set `live = TRUE`. Players will see them immediately and have until kick-off to predict.

### Adding a fun poll
Add a row to the `polls` tab with `live = TRUE`. It appears on the predictions page immediately.

### Resetting a forgotten PIN
Go to `/admin` → find the player → enter new PIN → click Reset. Tell them their new PIN.

---

## 7. Points system

| Outcome | Points |
|---------|--------|
| Correct result (W/D/L) | `points_result` from fixtures sheet (default: **2**) |
| Exact score | `points_exact` from fixtures sheet (default: **5**) |
| Wrong result | **0** |
| No prediction submitted | **0** |

Tiebreak on the leaderboard: most exact scores, then alphabetical.
 