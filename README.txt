GUFFBOT — install guide
=======================

Guffbot is World Guff's house brain: a self-contained Elo model that adds a
"Guffbot favours X" verdict to each match (on the predictions cards and in the
Daily Guff lookahead). No API, no key, no maintenance — just static ratings.

It also includes the England/Scotland rivalry rig: England is always backed,
Scotland always (lovingly) doomed, with a bespoke line for the derby. Every
other fixture gets the honest model.


WHERE EACH FILE GOES
--------------------
Keep your existing folder structure. Drop these in:

  js/guffbot.js              ->  public/js/guffbot.js              (NEW)
  js/guffbot-tags.js         ->  public/js/guffbot-tags.js         (NEW)
  css/style.css              ->  public/css/style.css              (REPLACE)
  predictions.html           ->  public/predictions.html          (REPLACE)
  stats.html                 ->  public/stats.html                (REPLACE)
  netlify-functions/daily-guff.js  ->  netlify/functions/daily-guff.js  (REPLACE)
  netlify-functions/guffbot.js     ->  netlify/functions/guffbot.js     (NEW)

So your tree ends up:

  public/
    js/guffbot.js
    js/guffbot-tags.js
    css/style.css
    predictions.html
    stats.html
  netlify/
    functions/guffbot.js     <- identical copy of public/js/guffbot.js
    functions/daily-guff.js


WHY TWO COPIES OF guffbot.js?
-----------------------------
The browser needs it in public/js/ (loaded by a <script> tag on the
predictions page). The Netlify function needs its own copy sitting next to it
in netlify/functions/ (required by daily-guff.js), because the two run in
completely separate places and can't share one file.

They are identical and must stay identical. If you ever edit the ratings or
the banter lines, edit BOTH copies.


WHAT'S ALREADY WIRED
--------------------
- predictions.html: the two <script> tags and the data-team-a/data-team-b
  attributes are already in place. Nothing to hand-edit.
- stats.html + daily-guff.js: the Daily Guff "Guffbot reckons..." line and the
  model-vs-crowd contrast are already wired.


TUNING LATER
------------
- Ratings: edit the SEED table near the top of guffbot.js (both copies). The
  values are a January snapshot — worth refreshing closer to kick-off.
- Banter: edit ENGLAND_LINES / SCOTLAND_LINES / ENG_V_SCO near the top of
  guffbot.js (both copies). Add or reword freely; rotation handles any count.


FIRST-DEPLOY CHECK
------------------
Load the predictions page and the stats page and confirm the robot (the
emoji) lines appear. If the Netlify function ever failed to find its guffbot.js
copy, the Daily Guff response would fail into your existing "couldn't load"
state rather than breaking silently — so it'll be obvious.
