# Archive — Setup & Deployment Notes

This bundle adds:

- **Site-wide footer** (Archive · About · Feedback) injected via `app.js`
- **Archive page** at `/archive.html` showing a chronological feed of articles
- **Individual article page** at `/article.html?slug=...` rendering markdown or snapshot replays
- **About page** at `/about.html` (GuffBot in full authoritarian mode)
- **Scheduled snapshot function** (`_snapshot.js`) that captures the Daily Guff every day at 07:00 UK
- **Archive listing function** (`archive.js`) serving both snapshots and hand-written articles
- **A starter article** (`welcome-to-the-archive.md`) so the page isn't empty on launch

## File destinations

| File in bundle | Goes to |
|---|---|
| `app.js` | `public/js/app.js` (replace the existing one) |
| `netlify/functions/_snapshot.js` | `netlify/functions/_snapshot.js` |
| `netlify/functions/archive.js` | `netlify/functions/archive.js` |
| `articles/_index.json` | `articles/_index.json` (new dir at repo root) |
| `articles/welcome-to-the-archive.md` | `articles/welcome-to-the-archive.md` |
| `public/archive.html` | `public/archive.html` |
| `public/article.html` | `public/article.html` |
| `public/about.html` | `public/about.html` |

## One-time setup tasks

These need to happen once, in order, before the snapshot machinery will work:

### 1. Create the `daily_guff_snapshots` sheet tab

In the Google Sheet that backs the game (the same one with `fixtures`, `predictions`, etc), add a new tab named exactly **`daily_guff_snapshots`** with these four column headers in row 1:

```
guff_day_key | captured_at_utc | title | payload_json
```

Leave it empty below the header. The snapshot function will append rows as days roll over.

### 2. Verify the `/api` rewrite covers the new function

The existing rewrite from `/api/*` to `/.netlify/functions/*` should pick up `archive.js` automatically (since it's in the same functions directory). No config change should be needed, but it's worth a quick check — visit `/api/archive` after deploy and you should see `{ articles: [...] }` with at least the welcome article in it.

### 3. Confirm the scheduled function is registered

Netlify reads the `exports.config = { schedule: "0 6 * * *" }` line in `_snapshot.js` and registers it automatically on deploy. After the first successful deploy, go to your Netlify dashboard → Functions → `_snapshot` and you should see "Scheduled" with the cron expression visible. If you don't see it, your `netlify.toml` may need an explicit `[functions._snapshot]` block — let me know and I'll write one.

### 4. (Optional) Backfill a snapshot for today

If you want today's pre-tournament Daily Guff (the Mexico v SA + Korea v Czechia preview) captured for the Archive *now* rather than waiting until 07:00 the morning after the matches, hit this URL once:

```
https://guffbot.co.uk/.netlify/functions/_snapshot?day=2026-06-11
```

(Or substitute today's guff-day key — `2026-05-29` if you want a snapshot of the current pre-tournament state.) The function is idempotent, so you can call it multiple times safely.

## How to add a hand-written article later

When you've sent me content and I've written an article, the workflow is:

1. I write the markdown file: `articles/{slug}.md`. The title and date sit in `_index.json`, not in the markdown (don't include an H1 — the page renders the title from the manifest).
2. I add an entry to `articles/_index.json` with the slug, title, date, type (`retrospective`, `gallery`, etc), standfirst, and optional hero image path.
3. You commit and deploy.

The Archive picks it up automatically on next page load. Same flow if you want to delete an article — remove the file and the manifest entry.

## How the snapshot mechanism works (mental model)

Every day at 07:00 UK (06:00 UTC during BST), the scheduled function:

1. Computes "yesterday's guff day key" — the guff day that just ended.
2. Calls the `/daily-guff` function in-process to get the full payload as it stands.
3. Writes one row to the `daily_guff_snapshots` tab: `{ guff_day_key, captured_at_utc, title, payload_json }`.
4. If a row for that day already exists, it updates rather than duplicates — so manual re-triggers are safe.

The Archive page reads the snapshots tab + the articles manifest, merges into one chronological feed, and renders cards.

## Known limitations / future improvements

- **Snapshot replay rendering is simplified.** The article page shows snapshots with a leaner version of the match-card UI than the live `stats.html`. Once the rendering is factored out of `stats.html` into a shared component, the article page can use the full rich version. Not blocking for launch.
- **No search.** As the Archive fills up (60+ snapshots by tournament's end), search would be useful. Type filter covers the immediate need; full-text search can be added later.
- **No RSS.** Worth doing eventually — a `feed.xml` derived from the same article list would let people subscribe in a reader. Maybe later.
- **Markdown parser is small.** Handles the essentials (headings, paragraphs, bold, italic, links, images, blockquote, inline code) but not tables, nested lists, or footnotes. If we want richer articles later, swap in `marked` from a CDN.
