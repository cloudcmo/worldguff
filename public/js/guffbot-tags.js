/* ════════════════════════════════════════════════════════════════════
   GUFFBOT TAGS — predictions page injector.
   Adds a "Guffbot favours X" line to each match card. Self-contained:
   it reads the two team names already present in each fixture row and asks
   the Guffbot model (guffbot.js) for a verdict, so it needs no changes to
   your existing render function.

   Load AFTER guffbot.js and after your predictions render script:
     <script src="/js/guffbot.js"></script>
     ... your existing predictions script ...
     <script src="/js/guffbot-tags.js"></script>

   How it finds matches WITHOUT depending on exact markup:
   each fixture exposes its team names as data attributes IF your render adds
   them (preferred — see note below). Failing that, it falls back to reading
   the .team / [class*="team"] text nodes inside each fixture row.

   PREFERRED hook (most robust): if your fixture render can add
     data-team-a="France" data-team-b="Brazil"
   to the fixture row element, set USE_DATA_ATTRS true and we use those
   directly. Otherwise we sniff the DOM text, which is best-effort.
   ════════════════════════════════════════════════════════════════════ */

(function () {
  "use strict";
  if (typeof Guffbot === "undefined") return; // model not loaded — do nothing

  // Candidate selectors for a "fixture row/card". We try each; first that
  // matches >0 elements wins. Add your real one to the front if you know it.
  var ROW_SELECTORS = [
    "[data-fixture-id]",
    ".fixture",
    ".fixture-row",
    ".fixture-card",
    ".match-card",
    ".gp-card.match",
    ".card.match"
  ];

  // Within a row, where the two team names live (text content). Best-effort.
  var TEAM_SELECTORS = [".team-name", ".team", "[class*='team-name']", "[class*='team']"];

  function rows() {
    for (var i = 0; i < ROW_SELECTORS.length; i++) {
      var els = document.querySelectorAll(ROW_SELECTORS[i]);
      if (els.length) return Array.prototype.slice.call(els);
    }
    return [];
  }

  // Pull [teamA, teamB] from a row. Data attrs first, then text sniffing.
  function teamsOf(row) {
    var a = row.getAttribute("data-team-a");
    var b = row.getAttribute("data-team-b");
    if (a && b) return [a, b];

    // Text sniff: collect the team-name elements in DOM order.
    for (var i = 0; i < TEAM_SELECTORS.length; i++) {
      var names = row.querySelectorAll(TEAM_SELECTORS[i]);
      if (names.length >= 2) {
        var ta = cleanName(names[0].textContent);
        var tb = cleanName(names[names.length - 1].textContent);
        if (ta && tb) return [ta, tb];
      }
    }
    return null;
  }

  // Strip flags/emoji, codes in parens, and surrounding whitespace.
  function cleanName(s) {
    return String(s || "")
      .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{1F1E6}-\u{1F1FF}\u{E0000}-\u{E007F}\uFE0F]/gu, "")
      .replace(/\([^)]*\)/g, "")
      .replace(/\s+/g, " ")
      .trim();
  }

  function tagEl(row) {
    // Re-use existing tag element if present (idempotent re-renders).
    var existing = row.querySelector(".guffbot-tag");
    if (existing) return existing;
    var el = document.createElement("div");
    el.className = "guffbot-tag";
    row.appendChild(el);
    return el;
  }

  function applyOne(row) {
    var teams = teamsOf(row);
    if (!teams) return;
    var verdict = Guffbot.predict(teams[0], teams[1]);
    var el = row.querySelector(".guffbot-tag");

    if (!verdict.known) {
      // Quiet: remove any stale tag, add nothing.
      if (el) el.remove();
      return;
    }

    var text = Guffbot.tag(teams[0], teams[1]);
    var toss = verdict.favourite === null;
    el = tagEl(row);
    el.classList.toggle("guffbot-tag--toss", toss);
    el.classList.toggle("guffbot-tag--pick", !toss);
    // 🤖 mascot + the verdict. Favourite name bolded by wrapping in <b> only
    // when it's a pick (the toss phrasing names both teams inline).
    el.innerHTML =
      '<span class="guffbot-bot" aria-hidden="true">🤖</span>' +
      '<span class="guffbot-text"></span>';
    el.querySelector(".guffbot-text").textContent = text;
  }

  function applyAll() {
    var rs = rows();
    for (var i = 0; i < rs.length; i++) applyOne(rs[i]);
  }

  // Initial pass once the DOM is ready.
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", function () { setTimeout(applyAll, 0); });
  } else {
    setTimeout(applyAll, 0);
  }

  // Re-apply when the fixtures container changes (your render replaces cards
  // after the API call). A debounced MutationObserver keeps tags in sync
  // without us needing to hook into your render function directly.
  var pending = null;
  var observer = new MutationObserver(function () {
    if (pending) return;
    pending = setTimeout(function () { pending = null; applyAll(); }, 80);
  });
  var container =
    document.querySelector("main.container") ||
    document.querySelector("main") ||
    document.body;
  if (container) observer.observe(container, { childList: true, subtree: true });

  // Expose a manual trigger in case you'd rather call it explicitly after render.
  window.applyGuffbotTags = applyAll;
})();
