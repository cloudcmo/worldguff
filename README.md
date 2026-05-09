# World Guff — Ops Console reskin (full)

Complete drop-in retro sci-fi reskin. Replace the files below in your `public/` folder.

## Files in this bundle

```
public/css/style.css      ← REPLACE (full rewrite, ~1700 lines)
public/predictions.html   ← REPLACE
public/index.html         ← REPLACE (was the unreadable-blue page — fully reworked)
public/admin.html         ← REPLACE (sci-fi admin console)
public/login.html         ← REPLACE (no markup change, ships with bundle)
public/leaderboard.html   ← REPLACE (no markup change, ships with bundle)
```

After deploy: hard-refresh (Cmd+Shift+R / Ctrl+Shift+R) to bypass CSS cache.

## What changed since the last bundle

1. **`index.html` was the broken page.** It had a giant inline `<style>` block hardcoded with parchment-era variables (`--deep-blue`, `--parchment-deep`) which my CSS aliases were remapping to dark panel colours — making "GUFF" invisible. Rebuilt from scratch in the proper sci-fi aesthetic.
2. **Leaderboard CSS.** The actual markup puts `.me` on `.lb-name` (not on `.lb-row`) and uses 4 columns. CSS now matches.
3. **Login button.** `.btn.blue` is now signal-red so the primary "Log in" CTA stands out.
4. **Admin page.** Hardcoded `var(--deep-blue)` on the H1 was unreadable. Replaced with a proper LCARS-style title bar.

## Design language

- **Background:** deep midnight (`#0a0e1a`) with subtle CRT scanlines and ambient mood lighting
- **Primary action:** signal red — login CTA, DOUBLE POINTS, time-left countdowns
- **Secondary action:** mustard yellow — save buttons, points badges, default LCARS pills
- **Tertiary:** lavender — fun polls, lucky-dip
- **Success:** phosphor green (subtle glow) — points totals, exact-score verdicts
- **VFD orange:** score selectors and number inputs
- **Type:** Orbitron (display), JetBrains Mono (body)

## Things you might want to tweak

- CRT scanlines very subtle (1.2% opacity) — bump in `body { background-image }` to taste
- 🤖 blink fires every 7 seconds. Big landing-page robot also bobs every 6 seconds
- Landing-page CTA has a pulsing red ring — disable by removing `animation: cta-pulse...` in index.html's inline styles
- **Stardate** in index footer hardcoded `2026.130`. Live wiring possible if you want

If anything's unreadable, send a screenshot and I'll fix it.
