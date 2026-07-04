// ══════════════════════════════════════════════════════════════════
// GUFFAX TAKEOVER — a self-contained "surprise" skin for the live
// leaderboard page. Drops a full-screen retro-Teletext overlay on
// top of the normal page and renders the real /api/leaderboard data
// inside it, classic-Ceefax style, rebranded as GUFFAX.
//
// TO REMOVE: delete the one <script src="/guffax-takeover.js"></script>
// line that includes this file from leaderboard.html. That's it —
// this file makes no other changes anywhere, and the normal page
// underneath keeps working exactly as before the whole time this is
// running (it's just covered up).
//
// Palette + layout follow the classic 8-colour Ceefax spec: pure
// primaries only, no gradients/shadows/transparency, everything
// aligned to a strict grid, uppercase throughout.
// ══════════════════════════════════════════════════════════════════

(function () {
  // Bedstead is an outline-font reconstruction of the actual Mullard
  // SAA5050 Teletext Character Generator chip that drove real Ceefax/
  // Teletext screens (and BBC Micro MODE 7) — public domain, built
  // specifically from the genuine 5x9 pixel character shapes. VT323
  // (Google Fonts) is kept as a second-line fallback in case Bedstead
  // fails to load, then generic monospace after that.
  const FONT_FAMILY = "'Bedstead', 'VT323', 'JetBrains Mono', 'Consolas', monospace";

  // Pure Ceefax 8-colour palette.
  const C = {
    black: "#000000",
    red: "#FF0000",
    green: "#00FF00",
    yellow: "#FFFF00",
    blue: "#0000FF",
    magenta: "#FF00FF",
    cyan: "#00FFFF",
    white: "#FFFFFF",
    grey: "#808080",
  };

  const STYLE = `
    @font-face {
      font-family: 'Bedstead';
      src: url('https://bjh21.me.uk/bedstead/bedstead.otf') format('opentype');
      font-weight: 400; font-style: normal; font-display: swap;
    }
    @font-face {
      font-family: 'Bedstead';
      src: url('https://bjh21.me.uk/bedstead/bedstead-bold.otf') format('opentype');
      font-weight: 700; font-style: normal; font-display: swap;
    }
    #cf-overlay {
      position: fixed; inset: 0; z-index: 999999;
      background: ${C.black}; color: ${C.white};
      font-family: ${FONT_FAMILY};
      font-weight: 400; text-transform: uppercase; letter-spacing: 1px;
      line-height: 1.4; overflow-y: auto;
      -webkit-font-smoothing: none; font-smooth: never;
      text-rendering: optimizeSpeed;
    }
    #cf-overlay * { box-sizing: border-box; font-family: inherit; letter-spacing: inherit; }
    #cf-overlay .cf-screen { max-width: 46em; margin: 0 auto; padding: 0.9rem 1rem 1.7rem; }

    /* ── Top page-nav: get back to the real site — spans full width ── */
    #cf-overlay .cf-toplinks { display: flex; justify-content: space-between; gap: 0.5rem; flex-wrap: wrap; padding-bottom: 0.5rem; font-size: 1.15rem; }
    #cf-overlay .cf-toplinks a { text-decoration: none; }
    #cf-overlay .cf-toplinks a:hover, #cf-overlay .cf-toplinks a:focus { text-decoration: underline; }
    #cf-overlay .cf-toplinks .tl-red { color: ${C.red}; }
    #cf-overlay .cf-toplinks .tl-green { color: ${C.green}; }
    #cf-overlay .cf-toplinks .tl-yellow { color: ${C.yellow}; }
    #cf-overlay .cf-toplinks .tl-cyan { color: ${C.cyan}; }

    /* ── System line: plain text, no box ── */
    #cf-overlay .cf-sysline { display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; flex-wrap: wrap; padding-bottom: 0.5rem; font-size: 1.3rem; }
    #cf-overlay .cf-date { color: ${C.yellow}; }
    #cf-overlay .cf-clock .secs { color: ${C.cyan}; }

    /* ── Masthead: tiled GUFFAX logo + title bar sharing one row ──
       Logo tiles use the bold Bedstead face — the genuine teletext
       character shapes, bold weight, for that chunky wordmark look. */
    #cf-overlay .cf-masthead { display: flex; align-items: stretch; gap: 2px; margin-bottom: 2px; }
    #cf-overlay .cf-logo-tiles { display: flex; gap: 2px; flex-shrink: 0; }
    #cf-overlay .cf-logo-tiles span {
      background: ${C.white}; color: ${C.black};
      display: flex; align-items: center; justify-content: center;
      padding: 0 0.18em; font-size: 1.9rem; font-weight: 700;
      letter-spacing: 0;
    }
    #cf-overlay .cf-titlebar {
      flex: 1; display: flex; align-items: center; min-width: 0;
      background: ${C.blue}; color: ${C.yellow}; font-weight: 700;
      padding: 0 0.6em; font-size: 1.8rem;
      white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
    }

    /* ── Info strip ── */
    #cf-overlay .cf-subbar { background: ${C.blue}; color: ${C.white}; display: flex; justify-content: space-between; gap: 0.75rem; padding: 0.4rem 0.85rem; font-size: 1.15rem; margin-bottom: 1rem; flex-wrap: wrap; }
    #cf-overlay .cf-subbar .accent { color: ${C.green}; }

    /* ── Table ── */
    #cf-overlay .cf-body { font-size: 1.3rem; padding: 0 0.15rem; }
    #cf-overlay .cf-row { display: grid; grid-template-columns: 2.3em 1fr auto auto; align-items: baseline; gap: 0.5em; padding: 0.22rem 0.15rem; font-size: 1.3rem; }
    #cf-overlay .cf-row .rank { color: ${C.yellow}; white-space: nowrap; }
    #cf-overlay .cf-row .name { color: ${C.white}; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
    #cf-overlay .cf-row .real { color: ${C.cyan}; text-transform: none; }
    #cf-overlay .cf-row .pts { color: ${C.green}; text-align: right; white-space: nowrap; }
    #cf-overlay .cf-form { white-space: nowrap; }
    #cf-overlay .cf-row .delta { color: ${C.green}; }
    #cf-overlay .cf-row .delta.zero { color: ${C.grey}; }
    #cf-overlay .cf-row .delta.negative { color: ${C.red}; }
    #cf-overlay .cf-form span { display: inline-block; width: 0.9em; text-align: center; }
    #cf-overlay .cf-form .f-e { color: ${C.cyan}; }    /* exact score — bullseye */
    #cf-overlay .cf-form .f-ew { color: ${C.magenta}; } /* exact + called the shootout */
    #cf-overlay .cf-form .f-el { color: ${C.blue}; }    /* exact + shootout call wrong */
    #cf-overlay .cf-form .f-en { color: ${C.white}; }   /* exact draw, sat the shootout out */
    #cf-overlay .cf-form .f-r { color: ${C.yellow}; }  /* right result */
    #cf-overlay .cf-form .f-w { color: ${C.red}; }     /* wrong */
    #cf-overlay .cf-form .f-n { color: ${C.grey}; }    /* no prediction */

    #cf-overlay .cf-loading, #cf-overlay .cf-grey { color: ${C.grey}; padding: 1rem 0.15rem; font-size: 1.3rem; }
    #cf-overlay .cf-red { color: ${C.red}; font-size: 1.3rem; }

    /* ── Key / legend ── */
    #cf-overlay .cf-key { display: flex; flex-wrap: wrap; gap: 0.4rem 1.1rem; font-size: 0.92rem; color: ${C.grey}; padding: 0.7rem 0.2rem 0; }
    #cf-overlay .cf-key span.swatch { display: inline-block; width: 0.9em; text-align: center; margin-right: 0.15em; }

    /* ── Footer ── */
    #cf-overlay .cf-footer { background: ${C.blue}; color: ${C.yellow}; display: flex; justify-content: space-between; flex-wrap: wrap; gap: 0.4rem 0.9rem; padding: 0.55rem 0.85rem; margin-top: 0.8rem; font-size: 1.05rem; }
    #cf-overlay .cf-footer button { font: inherit; text-transform: inherit; letter-spacing: inherit; background: none; border: none; color: inherit; cursor: pointer; padding: 0; }
    #cf-overlay .cf-fastext { display: grid; grid-template-columns: repeat(4, 1fr); margin-top: 0.4rem; font-size: 0.95rem; }
    #cf-overlay .cf-fastext button { text-align: center; padding: 0.4rem 0.2rem; border: none; cursor: pointer; font: inherit; text-transform: inherit; letter-spacing: inherit; }
    #cf-overlay .cf-fastext button:nth-child(1) { background: ${C.red}; color: ${C.white}; }
    #cf-overlay .cf-fastext button:nth-child(2) { background: ${C.green}; color: ${C.black}; }
    #cf-overlay .cf-fastext button:nth-child(3) { background: ${C.yellow}; color: ${C.black}; }
    #cf-overlay .cf-fastext button:nth-child(4) { background: ${C.cyan}; color: ${C.black}; }

    #cf-overlay .blink { animation: cf-blink 1s steps(1) infinite; }
    @keyframes cf-blink { 50% { opacity: 0; } }

    @media (max-width: 480px) {
      #cf-overlay .cf-screen { padding: 0.7rem 0.65rem 1.4rem; }

      /* Full-width nav as a tidy 2x2 grid instead of ragged wrapping */
      #cf-overlay .cf-toplinks { display: grid; grid-template-columns: 1fr 1fr; gap: 0.35rem 0.8rem; font-size: 0.92rem; }

      #cf-overlay .cf-sysline { font-size: 0.92rem; gap: 0.3rem 0.8rem; }

      /* Stack the masthead — logo tiles above the title bar — so the
         title gets the full screen width instead of being squeezed
         next to the logo and clipped. */
      #cf-overlay .cf-masthead { flex-direction: column; }
      #cf-overlay .cf-logo-tiles span { font-size: 1.3rem; padding: 0.15em 0.16em; }
      #cf-overlay .cf-titlebar { font-size: 1.15rem; padding: 0.35em 0.5em; white-space: normal; }

      #cf-overlay .cf-subbar { font-size: 0.95rem; }

      #cf-overlay .cf-body, #cf-overlay .cf-row { font-size: 1.05rem; }
      #cf-overlay .cf-row { grid-template-columns: 1.6em 1fr auto auto; gap: 0.35em; }
      #cf-overlay .cf-form { font-size: 0.85em; }
      #cf-overlay .cf-form span { width: 0.78em; }

      #cf-overlay .cf-key { font-size: 0.78rem; gap: 0.3rem 0.7rem; }
      #cf-overlay .cf-footer { font-size: 0.9rem; }
      #cf-overlay .cf-fastext { font-size: 0.82rem; }
    }
  `;

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
    }[c]));
  }

  function clockNow() {
    const now = new Date();
    const hh = String(now.getHours()).padStart(2, "0");
    const mm = String(now.getMinutes()).padStart(2, "0");
    const ss = String(now.getSeconds()).padStart(2, "0");
    return `${hh}:${mm}<span class="secs">/${ss}</span>`;
  }

  function dateNow() {
    return new Date().toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
  }

  const LOGO_TILES = "GUFFAX".split("").map((ch) => `<span>${ch}</span>`).join("");

  const TOPLINKS = `
    <div class="cf-toplinks">
      <a class="tl-red" href="/live-match.html">&#9679; LIVE MATCH</a>
      <a class="tl-green" href="/predictions.html">&#9679; PREDICT</a>
      <a class="tl-yellow" href="/stats.html">&#9679; STATS</a>
      <a class="tl-cyan" href="/scores.html">&#9679; RESULTS</a>
    </div>
  `;

  // ── Animated page number: loops 100-999, skipping chunks of numbers
  // (real Ceefax pages weren't all in use), ticking every 400ms.
  let pageNum = 100 + Math.floor(Math.random() * 200);
  function nextPageNum() {
    pageNum += 7 + Math.floor(Math.random() * 38); // skip a chunk each tick
    if (pageNum > 999) pageNum = 100 + Math.floor(Math.random() * 30);
    return pageNum;
  }

  function header(sub) {
    return `
      ${TOPLINKS}
      <div class="cf-sysline">
        <span>GUFFAX 1 <span id="cf-pagenum">${pageNum}</span></span>
        <span class="cf-date">${dateNow()}</span>
        <span class="cf-clock" id="cf-clock">${clockNow()}</span>
      </div>
      <div class="cf-masthead">
        <div class="cf-logo-tiles">${LOGO_TILES}</div>
        <div class="cf-titlebar">WORLD GUFF LEAGUE TABLE</div>
      </div>
      ${sub ? `<div class="cf-subbar"><span>${sub[0] || ""}</span><span class="accent">${sub[1] || ""}</span></div>` : ""}
    `;
  }

  function keyLegend() {
    return `
      <div class="cf-key">
        <span><span class="swatch f-e">W</span>= BULLSEYE (EXACT SCORE)</span>
        <span><span class="swatch f-ew">F</span>= EXACT + CALLED THE PENS</span>
        <span><span class="swatch f-el">P</span>= EXACT, PENS CALL WRONG</span>
        <span><span class="swatch f-en">S</span>= EXACT DRAW, SAT PENS OUT</span>
        <span><span class="swatch f-r">W</span>= RIGHT RESULT</span>
        <span><span class="swatch f-w">L</span>= WRONG</span>
      </div>
    `;
  }

  function footer() {
    return `
      ${keyLegend()}
      <div class="cf-footer">
        <span>WORLD GUFF · GUFFAX MODE</span>
        <button type="button" id="cf-exit">EXIT ⏻</button>
      </div>
      <div class="cf-fastext">
        <button type="button" id="cf-fastext-exit">RED: EXIT</button>
        <button type="button" id="cf-refresh">GREEN: REFRESH</button>
        <button type="button" disabled>YELLOW: —</button>
        <button type="button" disabled>CYAN: —</button>
      </div>
    `;
  }

  function formIcon(f) {
    if (f === "E") return '<span class="f-e">W</span>';
    if (f === "EW") return '<span class="f-ew">F</span>';
    if (f === "EL") return '<span class="f-el">P</span>';
    if (f === "EN") return '<span class="f-en">S</span>';
    if (f === "R") return '<span class="f-r">W</span>';
    if (f === "W") return '<span class="f-w">L</span>';
    return '<span class="f-n">·</span>';
  }

  function render(mount, html) {
    mount.innerHTML = `<div class="cf-screen">${html}</div>`;
    const exit = document.getElementById("cf-exit");
    const exit2 = document.getElementById("cf-fastext-exit");
    if (exit) exit.addEventListener("click", teardown);
    if (exit2) exit2.addEventListener("click", teardown);
    const refresh = document.getElementById("cf-refresh");
    if (refresh) refresh.addEventListener("click", load);
  }

  // ── Persistent tickers, started once in boot() and cleared on exit ──
  let clockTimer = null;
  let pageNumTimer = null;

  function tickClock() {
    const el = document.getElementById("cf-clock");
    if (el) el.innerHTML = clockNow();
  }

  function tickPageNum() {
    const n = nextPageNum();
    const el = document.getElementById("cf-pagenum");
    if (el) el.textContent = String(n);
  }

  function teardown() {
    const overlay = document.getElementById("cf-overlay");
    if (overlay) overlay.remove();
    const style = document.getElementById("cf-overlay-style");
    if (style) style.remove();
    const font = document.getElementById("cf-overlay-font");
    if (font) font.remove();
    if (clockTimer) { clearInterval(clockTimer); clockTimer = null; }
    if (pageNumTimer) { clearInterval(pageNumTimer); pageNumTimer = null; }
  }

  async function load() {
    const mount = document.getElementById("cf-overlay");
    if (!mount) return;
    render(mount, header() + '<div class="cf-body"><p class="cf-loading blink">FETCHING TABLE...</p></div>' + footer());

    try {
      const res = await fetch("/api/leaderboard");
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Request failed");

      const board = data.leaderboard || [];
      const active = board.filter((p) => p.active);
      // Same fixture window as the form dots (last5_count of them), not a
      // calendar day — so the +N number always lines up with the W/L icons
      // shown right next to it. See leaderboard.js for the full reasoning.
      const windowCount = data.last5_count || 0;
      const windowLabel = windowCount && windowCount < 5
        ? `LAST ${windowCount} PLAYED`
        : "LAST 5 PLAYED";

      const rows = active.map((p) => {
        const rank = p.rank || "-";
        const real = p.real_name ? ` <span class="real">(${esc(p.real_name.toLowerCase())})</span>` : "";
        const form = (p.form || []).map(formIcon).join(" ");
        const delta = p.last5_points == null ? "" :
          p.last5_points > 0 ? `<span class="delta">+${p.last5_points}</span>` :
          p.last5_points < 0 ? `<span class="delta negative">${p.last5_points}</span>` :
          `<span class="delta zero">+0</span>`;
        return `<div class="cf-row">
          <span class="rank">${rank}</span>
          <span class="name">${esc(p.screen_name)}${real}</span>
          <span class="cf-form">${form}</span>
          <span class="pts">${p.points} ${delta}</span>
        </div>`;
      }).join("");

      render(
        mount,
        header([windowLabel, "+PTS IN GREEN"]) +
        '<div class="cf-body">' + (rows || '<p class="cf-grey">NO ACTIVE PLAYERS YET.</p>') + '</div>' +
        footer()
      );
    } catch (e) {
      render(
        mount,
        header() +
        '<div class="cf-body"><p class="cf-red">PAGE UNAVAILABLE — TRY AGAIN LATER.</p></div>' +
        footer()
      );
    }
  }

  function boot() {
    if (document.getElementById("cf-overlay")) return; // already up

    // VT323 (Google Fonts) as a fallback in the stack in case the
    // Bedstead @font-face request (declared in STYLE below) fails to
    // load for any reason.
    if (!document.getElementById("cf-overlay-font")) {
      const link = document.createElement("link");
      link.id = "cf-overlay-font";
      link.rel = "stylesheet";
      link.href = "https://fonts.googleapis.com/css2?family=VT323&display=swap";
      document.head.appendChild(link);
    }

    const style = document.createElement("style");
    style.id = "cf-overlay-style";
    style.textContent = STYLE;
    document.head.appendChild(style);

    const overlay = document.createElement("div");
    overlay.id = "cf-overlay";
    document.body.appendChild(overlay);

    if (!clockTimer) clockTimer = setInterval(tickClock, 1000);
    if (!pageNumTimer) pageNumTimer = setInterval(tickPageNum, 400);

    load();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
