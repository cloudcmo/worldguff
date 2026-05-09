# World Guff — Ops Console reskin

Full retro sci-fi reskin: friendly robot terminal × LCARS × HAL 9000.

## Files in this bundle

```
public/css/style.css      ← REPLACE (full rewrite, ~1600 lines)
public/predictions.html   ← REPLACE (cleaned up, removed obsolete inline styles)
```

Drop both into `/Users/carl/code/worldguff` and `git push`. That's it.

## What you get

**The two files I have on hand are fully reskinned.** Every other page (`index.html`, `login.html`, `leaderboard.html`, `admin.html`) will *automatically* get the new look too, because the new `style.css` keeps the same class names as the old one — `.card`, `.card-header`, `.btn-submit`, `.lb-row`, `.auth-card`, `.points-bar` etc. — and just restyles them in the new aesthetic.

If something on those other pages looks broken or off after deploy, send me the file and I'll fix it specifically. But the existing markup should mostly just work.

## Aesthetic notes

- **Colours:** deep midnight base (`#0a0e1a`), warm off-white text, signal-red accent for urgency/HAL eye, mustard for primary action, lavender for polls/no-points, phosphor green for points/success, VFD orange for digital readouts (score selectors)
- **Fonts:** Orbitron for display (headers, team names, big numbers), JetBrains Mono for body/UI text
- **Signature shape:** every card header has a coloured "LCARS pill" tab on the left (yellow by default, red for general predictions, peach for answered, lavender for polls, phosphor-green for points bar)
- **Score selectors:** orange-on-black VFD digital display look with subtle scanlines and glow
- **DOUBLE POINTS:** signal-red banner that pulses, plus diagonal stripe pattern behind the match card
- **Page background:** subtle CRT scanlines + ambient mood lighting (mustard glow top, lavender glow bottom-right)
- **Robot mascot:** the 🤖 emoji in the header has a subtle blink animation (every 7 seconds)

## What about the other pages?

The other 4 HTML files all use class names already covered by the new CSS. If you want me to give them the same level of LCARS-specific markup polish (like `Directive 001` numbering, system codes in section headers, etc.) — upload the files and I'll do a focused pass on each.

In particular:
- **leaderboard.html** — would benefit from a `RANKINGS // SECTOR n` header treatment and gold/silver/bronze rank glows (CSS for those is already in)
- **admin.html** — could become `// ADMIN PANEL // CLEARANCE: TIPSTERS_GUILD_LEAD`
- **login.html** — should have a subtle "AUTHENTICATING..." vibe

## Browser caching

After deploy, hard-refresh (Cmd+Shift+R / Ctrl+Shift+R) to see the new CSS. Browsers cache CSS aggressively.
