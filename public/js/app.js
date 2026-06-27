// ── Auth ──────────────────────────────────────────────────────────────
function getToken() { return localStorage.getItem("wg_token"); }
function getUser() {
  const t = getToken();
  if (!t) return null;
  try {
    const payload = JSON.parse(atob(t.split(".")[1]));
    if (payload.exp && Date.now() / 1000 > payload.exp) {
      localStorage.removeItem("wg_token");
      return null;
    }
    // Backwards compatibility: tokens issued before the screen_name/real_name
    // change only carry `name`. Mirror it onto `screen_name` so all UI code
    // can rely on the new field. Once everyone re-logs-in, this is a no-op.
    if (payload.name && !payload.screen_name) payload.screen_name = payload.name;
    return payload;
  } catch { return null; }
}
function requireAuth() {
  if (!getUser()) { window.location.href = "/login.html"; return null; }
  return getUser();
}
function logout() {
  localStorage.removeItem("wg_token");
  window.location.href = "/login.html";
}

// ── API ───────────────────────────────────────────────────────────────
async function api(path, opts = {}) {
  const headers = { "Content-Type": "application/json" };
  const token = getToken();
  if (token) headers["Authorization"] = "Bearer " + token;
  const res = await fetch("/api" + path, { headers, ...opts });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "Request failed");
  return data;
}

// ── Toast ─────────────────────────────────────────────────────────────
let toastTimer;
function toast(msg, type = "success") {
  let el = document.getElementById("toast");
  if (!el) {
    el = document.createElement("div");
    el.id = "toast";
    el.className = "toast";
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.className = "toast " + type + " show";
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 3000);
}

// ── Time helpers ──────────────────────────────────────────────────────
function formatKickoff(utcStr) {
  const d = new Date(utcStr);
  return d.toLocaleString("en-GB", {
    weekday: "short", day: "numeric", month: "short",
    hour: "2-digit", minute: "2-digit", timeZone: "Europe/London"
  });
}

// Returns a plain-English countdown to a future UTC time, or null if it's
// already passed. Pluralisation handled, biggest meaningful unit only.
//   in 30 days / in 1 day / in 5 hours / in 1 hour / in 15 minutes / in 1 minute / any moment now
//
// Rounding nuance: for days and hours we ROUND (so 29d 22h reads as "in 30 days"
// rather than "in 29 days"). For minutes we FLOOR (so when something's imminent
// we never overstate the time left — "in 5 minutes" means 5 minutes or less).
function timeUntil(utcStr) {
  const diff = new Date(utcStr) - Date.now();
  if (diff <= 0) return null;

  const mins      = Math.floor(diff / 60000);
  const hoursR    = Math.round(diff / 3600000);
  const daysR     = Math.round(diff / 86400000);

  if (daysR  >= 2) return `in ${daysR} days`;
  if (daysR  === 1 && hoursR >= 24) return "in 1 day";
  if (hoursR >= 2) return `in ${hoursR} hours`;
  if (hoursR === 1 && mins >= 60) return "in 1 hour";
  if (mins   >= 2) return `in ${mins} minutes`;
  if (mins   === 1) return "in 1 minute";
  return "any moment now";
}

// ── Player name formatting ────────────────────────────────────────────
// One place to control how player names are displayed across all surfaces.
//
// Rules:
//   - Showing your own name to you: just the screen name (you know who you are)
//   - Showing someone else's name: "Screen Name (Real Name)" for identification
//   - If real_name is missing: "Screen Name (no real name set)" so the gap is visible
//
// Two flavours:
//   - formatPlayerName(player, opts)     → plain text, e.g. "Jonesy (James Bond)"
//   - formatPlayerNameHTML(player, opts) → HTML with screen name in caps and
//                                          real name in lower-case-italic muted.
//                                          Both fields are escaped.
function formatPlayerName(player, opts = {}) {
  if (!player) return "";
  const screen = player.screen_name || player.name || "";
  const real   = player.real_name || "";
  if (opts.isMe) return screen;
  if (!real)    return `${screen} (no real name set)`;
  return `${screen} (${real})`;
}

function _escName(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

function formatPlayerNameHTML(player, opts = {}) {
  if (!player) return "";
  const screen = player.screen_name || player.name || "";
  const real   = player.real_name || "";
  const screenHTML = `<span class="pn-screen">${_escName(screen).toUpperCase()}</span>`;
  if (opts.isMe) return screenHTML;
  if (!real) {
    return `${screenHTML} <span class="pn-real pn-real-missing">(no real name set)</span>`;
  }
  return `${screenHTML} <span class="pn-real">(${_escName(real).toLowerCase()})</span>`;
}

// ── Nav ───────────────────────────────────────────────────────────────
function buildNav() {
  const user = getUser();
  const nav = document.getElementById("nav-links");
  const navUser = document.getElementById("nav-user");
  if (!nav) return;

  // Path-based active detection using exact basename matching.
  const path = location.pathname;
  const isOn = (name) => path === "/" + name + ".html" || path.endsWith("/" + name + ".html");

  // Single source of truth for the links, so the desktop bar and the mobile
  // burger panel can never drift apart.
  const links = user
    ? [
        { href: "/predictions.html", name: "predictions", label: "⚽ Predict" },
        { href: "/live-match.html", name: "live-match", label: "🔴 Live Match" },
        { href: "/scores.html",      name: "scores",      label: "📋 Results" },
        { href: "/stats.html",       name: "stats",       label: "📊 Stats" },
        { href: "/leaderboard.html", name: "leaderboard", label: "🏆 Table" },
        { href: "/players.html",     name: "players",     label: "⭐ Favourites" },
        { href: "/scotland.html",    name: "scotland",    label: "🏴󠁧󠁢󠁳󠁣󠁴󠁿 Scotland" },
        { href: "/goodnight.html",     name: "archive",     label: "🌙 Goodnight" },
        // Mobile menu only — a prompt to install the PWA + enable notifications.
        { href: "/add-to-home.html", name: "add-to-home", label: "📲 Get the app", mobileOnly: true },
        ...(user.is_admin
          ? [{ href: "/admin.html", name: "admin", label: "⚙️ Admin" }]
          : []),
        { href: "https://worldguff.teemill.com/", label: "👕 T-shirts", mobileLabel: "👕 World Guff T-shirts", external: true },
      ]
    : [
        { href: "/leaderboard.html", name: "leaderboard", label: "🏆 Table" },
        { href: "/scotland.html",    name: "scotland",    label: "🏴󠁧󠁢󠁳󠁣󠁴󠁿 Scotland" },
        { href: "/goodnight.html",     name: "archive",     label: "🌙 Goodnight" },
        { href: "/login.html",       name: "login",       label: "Login" },
        { href: "https://worldguff.teemill.com/", label: "👕 T-shirts", mobileLabel: "👕 World Guff T-shirts", external: true },
      ];

  // Render one link's <a>. Two per-surface tweaks for external links:
  //   - label: short version on the cramped desktop bar (label), longer
  //     version in the roomy burger panel (mobileLabel).
  //   - the ↗ "leaves-the-site" arrow is shown ONLY in the burger panel; on
  //     the desktop bar it pushed the label onto a third wrapped line.
  // Current external nav item: the T-shirt shop. (Pub Quiz used to live
  // here too but moved to the site-wide footer to keep the bar uncluttered.)
  const renderLink = (l, isMobile) => {
    const label = (isMobile && l.mobileLabel) ? l.mobileLabel : l.label;
    if (l.external) {
      const arrow = isMobile
        ? '<span class="nav-external-arrow" aria-hidden="true">↗</span>'
        : "";
      return `<a href="${l.href}" class="nav-external" target="_blank" rel="noopener noreferrer">${label}${arrow}</a>`;
    }
    return `<a href="${l.href}"${isOn(l.name) ? ' class="active"' : ""}>${label}</a>`;
  };

  // Desktop bar omits mobileOnly items (e.g. "Get the app"); the burger shows all.
  const linkHTML       = links.filter((l) => !l.mobileOnly).map((l) => renderLink(l, false)).join("");
  const mobileLinkHTML = links.map((l) => renderLink(l, true)).join("");

  // Desktop horizontal nav (unchanged behaviour).
  nav.innerHTML = linkHTML;

  // User block (desktop).
  if (navUser && user) {
    navUser.innerHTML = `
      <span class="nav-user">${esc(user.screen_name || user.name || "")}</span>
      <a href="#" class="nav-out" onclick="logout();return false;">Out</a>`;
  } else if (navUser) {
    navUser.innerHTML = "";
  }

  buildBurger(user, mobileLinkHTML);
}

// Lightweight HTML-escape for the username (defensive — names are user-set).
function esc(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

// Injects (once) and populates the mobile burger button + slide-in panel.
// All markup lives here so individual page HTML never needs touching; the
// CSS in style.css hides the burger on desktop and the inline nav on mobile.
function buildBurger(user, linkHTML) {
  const headerInner = document.querySelector(".header-inner");
  if (!headerInner) return;

  // Create the button + panel + overlay once.
  let btn = document.getElementById("nav-burger");
  if (!btn) {
    btn = document.createElement("button");
    btn.id = "nav-burger";
    btn.className = "nav-burger";
    btn.setAttribute("aria-label", "Menu");
    btn.setAttribute("aria-expanded", "false");
    btn.innerHTML = "<span></span><span></span><span></span>";
    headerInner.appendChild(btn);

    const overlay = document.createElement("div");
    overlay.id = "nav-overlay";
    overlay.className = "nav-overlay";
    document.body.appendChild(overlay);

    const panel = document.createElement("nav");
    panel.id = "nav-panel";
    panel.className = "nav-panel";
    document.body.appendChild(panel);

    const close = () => setBurger(false);
    btn.addEventListener("click", () =>
      setBurger(btn.getAttribute("aria-expanded") !== "true")
    );
    overlay.addEventListener("click", close);
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") close();
    });
  }

  // Populate the panel: the same links, plus the user/logout block.
  const panel = document.getElementById("nav-panel");
  const userBlock = user
    ? `<div class="nav-panel-user">
         <span class="nav-panel-name">${esc(user.screen_name || user.name || "")}</span>
         <a href="#" class="nav-panel-out" onclick="logout();return false;">Log out</a>
       </div>`
    : "";
  panel.innerHTML = `<div class="nav-panel-links">${linkHTML}</div>${userBlock}`;

  // Close the menu when any link inside it is tapped.
  panel.querySelectorAll("a").forEach((a) => {
    if (!a.classList.contains("nav-panel-out")) {
      a.addEventListener("click", () => setBurger(false));
    }
  });
}

function setBurger(open) {
  const btn = document.getElementById("nav-burger");
  const panel = document.getElementById("nav-panel");
  const overlay = document.getElementById("nav-overlay");
  if (!btn || !panel || !overlay) return;
  btn.setAttribute("aria-expanded", open ? "true" : "false");
  btn.classList.toggle("is-open", open);
  panel.classList.toggle("is-open", open);
  overlay.classList.toggle("is-open", open);
  // Prevent the page scrolling behind an open menu.
  document.body.style.overflow = open ? "hidden" : "";
}

// ── Add-to-home promo (mobile-only, logged-in only, site-wide) ────────
// Two surfaces:
//   1. TOP BANNER — prominent, dismissable (30-day localStorage)
//   2. FOOTER LINK — quiet, always present (only hides in standalone mode)
//
// Both auto-inject on every page so individual HTML files don't need to
// repeat the markup. CSS handles all the show/hide conditions via media
// queries and the .ath-dismissed class on <html>.
//
// Dismissal of the top banner does NOT hide the footer link — the footer
// is a permanent low-key reminder for users who dismissed without acting.

const ATH_DISMISS_KEY = "wg_ath_dismissed";
const ATH_DISMISS_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

function athDismissedRecently() {
  try {
    const ts = parseInt(localStorage.getItem(ATH_DISMISS_KEY) || "0");
    return ts && (Date.now() - ts) < ATH_DISMISS_TTL_MS;
  } catch (e) { return false; }
}

function dismissAthPromo() {
  try { localStorage.setItem(ATH_DISMISS_KEY, String(Date.now())); } catch (e) {}
  document.documentElement.classList.add("ath-dismissed");
}
// Expose globally for inline onclick handlers
window.dismissAthPromo = dismissAthPromo;

function injectAthBanner() {
  // Top banner: skip if dismissed (CSS still handles desktop + standalone hiding)
  if (athDismissedRecently()) {
    document.documentElement.classList.add("ath-dismissed");
  }

  // Find the most appropriate top-of-content target.
  // Most pages: <main class="container">
  // Homepage: <div class="console"> (no <main>)
  // Fallback: <body>
  const target =
    document.querySelector("main.container") ||
    document.querySelector("main") ||
    document.querySelector(".console") ||
    document.body;
  if (!target) return;

  // Don't double-inject if a page already has its own
  if (document.getElementById("ath-banner")) return;

  const banner = document.createElement("div");
  banner.id = "ath-banner";
  banner.className = "ath-banner-wrap";
  banner.innerHTML = `
    <a href="/add-to-home" class="ath-banner">
      <span class="ath-banner-icon">📱</span>
      <span class="ath-banner-body">
        <strong>Save World Guff to your home screen</strong>
        <span class="ath-banner-sub">One-tap access during the tournament</span>
      </span>
      <span class="ath-banner-cta">How →</span>
    </a>
    <button class="ath-banner-dismiss" onclick="dismissAthPromo()" aria-label="Dismiss">×</button>
  `;
  // Insert as the first child of the target container
  target.insertBefore(banner, target.firstChild);
}

function injectAthFooter() {
  if (document.getElementById("ath-footer")) return;
  const footer = document.createElement("a");
  footer.id = "ath-footer";
  footer.className = "ath-footer";
  footer.href = "/add-to-home";
  footer.innerHTML = `📱 On your phone? <span>Save World Guff to your home screen →</span>`;
  // Append to the end of body so it always sits at the bottom of the page flow
  document.body.appendChild(footer);
}

function setupAthPromos() {
  // DISABLED: the add-to-home prompt is now the inline lozenge (.ath-promo)
  // hard-coded into leaderboard.html and players.html, not an injected banner.
  // We previously injected a top banner + footer link site-wide, but that
  // duplicated the inline lozenge on those pages. Keeping the injection off
  // means exactly one prompt, only where the markup is placed.
  //
  // dismissAthPromo() and the wg_ath_dismissed machinery above are still used
  // by the inline lozenge's × button, so they remain. The injectAthBanner /
  // injectAthFooter functions are now dead code, retained only so this is a
  // one-line revert if you ever want the site-wide banner back (just restore
  // the two calls below).
  return;
  // injectAthBanner();
  // injectAthFooter();
}

// ── Email capture (next-tournament signup) ────────────────────────────
// Off by default. Set EMAIL_CAPTURE_ENABLED = true when you want it live.
//
// Shows a small strip inside the footer on every logged-in page.
// Dismissed or submitted state is stored in localStorage forever, so it
// never pesters anyone twice. Players who aren't logged in don't see it
// (we want a screen name to store alongside the address).
//
// Backend: POST /api/email-signup  →  netlify/functions/email-signup.js
// That function appends to the "EmailSignups" tab in the Google Sheet.

const EMAIL_CAPTURE_ENABLED = false; // ← flip to true when ready

const EC_KEY = "wg_email_captured"; // localStorage key

function ecDone() {
  try { return !!localStorage.getItem(EC_KEY); } catch { return false; }
}
function ecMarkDone() {
  try { localStorage.setItem(EC_KEY, "1"); } catch {}
}

function injectEmailCapture() {
  if (!EMAIL_CAPTURE_ENABLED) return;
  if (ecDone()) return;
  const user = getUser();
  if (!user) return; // logged-in players only
  if (document.getElementById("ec-strip")) return;

  // Inject styles once
  if (!document.getElementById("ec-styles")) {
    const css = document.createElement("style");
    css.id = "ec-styles";
    css.textContent = `
      .ec-strip {
        max-width: 560px;
        margin: 0 auto 12px;
        padding: 12px 14px 12px 16px;
        background: rgba(245, 165, 36, 0.07);
        border: 1px solid rgba(245, 165, 36, 0.22);
        border-radius: 8px;
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 8px 12px;
        font-family: 'Special Elite', 'Courier New', monospace;
        font-size: 12px;
        letter-spacing: 0.04em;
        position: relative;
      }
      .ec-strip-label {
        flex: 1 1 100%;
        opacity: 0.75;
        line-height: 1.4;
      }
      .ec-strip-label strong { opacity: 1; }
      .ec-input {
        flex: 1 1 160px;
        min-width: 0;
        background: rgba(0,0,0,0.25);
        border: 1px solid rgba(245, 165, 36, 0.3);
        border-radius: 4px;
        color: inherit;
        font-family: inherit;
        font-size: 12px;
        padding: 5px 8px;
        outline: none;
        transition: border-color 0.15s;
      }
      .ec-input:focus { border-color: rgba(245, 165, 36, 0.7); }
      .ec-input::placeholder { opacity: 0.45; }
      .ec-btn {
        background: rgba(245, 165, 36, 0.15);
        border: 1px solid rgba(245, 165, 36, 0.4);
        border-radius: 4px;
        color: #f5a524;
        font-family: inherit;
        font-size: 12px;
        letter-spacing: 0.08em;
        padding: 5px 12px;
        cursor: pointer;
        transition: background 0.15s;
        white-space: nowrap;
      }
      .ec-btn:hover { background: rgba(245, 165, 36, 0.28); }
      .ec-btn:disabled { opacity: 0.5; cursor: default; }
      .ec-dismiss {
        position: absolute;
        top: 6px; right: 8px;
        background: none; border: none;
        color: inherit; opacity: 0.3;
        cursor: pointer; font-size: 16px; line-height: 1;
        padding: 2px 4px;
        transition: opacity 0.15s;
      }
      .ec-dismiss:hover { opacity: 0.8; }
      .ec-msg {
        flex: 1 1 100%;
        font-size: 11px;
        min-height: 14px;
        letter-spacing: 0.05em;
      }
      .ec-msg.ok  { color: #6cf08a; }
      .ec-msg.err { color: #ff3b48; }
    `;
    document.head.appendChild(css);
  }

  const strip = document.createElement("div");
  strip.id = "ec-strip";
  strip.className = "ec-strip";
  strip.innerHTML = `
    <button class="ec-dismiss" aria-label="Dismiss" onclick="ecDismiss()">×</button>
    <div class="ec-strip-label">
      <strong>🤖 Enjoyed World Guff?</strong> Leave your email and GuffBot will alert you
      when the next competition begins. It will not be used for anything else —
      other than the construction of a detailed psychological profile, obviously.
    </div>
    <input class="ec-input" id="ec-email" type="email" placeholder="your@email.com" autocomplete="email">
    <button class="ec-btn" id="ec-submit" onclick="ecSubmit()">Enlist →</button>
    <div class="ec-msg" id="ec-msg"></div>
  `;

  // Submit on Enter
  strip.querySelector(".ec-input").addEventListener("keydown", (e) => {
    if (e.key === "Enter") window.ecSubmit();
  });

  // Insert before the footer note (last child of footer-inner), or append to footer
  const footerInner = document.querySelector(".site-footer-inner");
  if (footerInner) {
    footerInner.insertBefore(strip, footerInner.firstChild);
  } else {
    const footer = document.getElementById("site-footer");
    if (footer) footer.insertBefore(strip, footer.firstChild);
  }
}

window.ecDismiss = function() {
  ecMarkDone();
  const el = document.getElementById("ec-strip");
  if (el) el.remove();
};

window.ecSubmit = async function() {
  const input = document.getElementById("ec-email");
  const btn   = document.getElementById("ec-submit");
  const msg   = document.getElementById("ec-msg");
  const email = (input?.value || "").trim();

  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    msg.textContent = "GuffBot requires a valid email address.";
    msg.className = "ec-msg err";
    return;
  }

  btn.disabled = true;
  msg.textContent = "Transmitting…";
  msg.className = "ec-msg";

  try {
    const user = getUser();
    const res = await fetch("/api/email-signup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email,
        screen_name: user?.screen_name || user?.name || "",
        source_page: location.pathname,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Unknown error");

    ecMarkDone();
    msg.textContent = "✓ Enlisted. GuffBot has noted your compliance.";
    msg.className = "ec-msg ok";
    setTimeout(() => {
      const el = document.getElementById("ec-strip");
      if (el) el.style.transition = "opacity 0.6s";
      if (el) el.style.opacity = "0";
      setTimeout(() => { if (el) el.remove(); }, 700);
    }, 2200);
  } catch (e) {
    btn.disabled = false;
    msg.textContent = e.message || "Transmission failed. Try again.";
    msg.className = "ec-msg err";
  }
};

// ── Site footer ───────────────────────────────────────────────────────
// Auto-injected on every page. Three quiet links — Archive, About,
// Feedback — plus a small copyright/version line. Sits at the bottom of
// the page flow, deliberately understated so it doesn't compete with
// the content above.
//
// Visual treatment matches the masthead vocabulary: Special Elite for
// the link row, muted opacity, restrained spacing. Footer is single-row
// on desktop, wraps gracefully on mobile.
//
// Idempotent: won't double-inject if the footer is already present.

const FOOTER_LINKS = [
  { href: "/goodnight.html", label: "🌙 Goodnight" },
  { href: "/about.html",   label: "ℹ️ About" },
  { href: "mailto:worldguff@kidaxo.resend.app?subject=World%20Guff%20feedback", label: "✉️ Feedback" },
  { href: "https://pubquizdaily.com", label: "🍺 Pub Quiz", external: true },
];

function injectFooter() {
  if (document.getElementById("site-footer")) return;

  // Inject styles once so the footer is self-contained — works on every
  // page without requiring an edit to the global stylesheet.
  if (!document.getElementById("site-footer-styles")) {
    const css = document.createElement("style");
    css.id = "site-footer-styles";
    css.textContent = `
      .site-footer {
        margin-top: 48px;
        padding: 20px 16px 28px;
        border-top: 1px solid rgba(0,0,0,0.08);
        font-family: 'Special Elite', 'Courier New', monospace;
        font-size: 12px;
        letter-spacing: 0.05em;
        text-align: center;
      }
      .site-footer-inner {
        max-width: 900px;
        margin: 0 auto;
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 10px;
      }
      .site-footer-links {
        display: flex;
        flex-wrap: wrap;
        justify-content: center;
        gap: 4px 22px;
      }
      .site-footer-link {
        color: inherit;
        text-decoration: none;
        opacity: 0.65;
        padding: 4px 2px;
        transition: opacity 0.15s;
      }
      .site-footer-link:hover { opacity: 1; }
      .site-footer-external::after {
        content: " ↗";
        font-size: 10px;
        opacity: 0.7;
      }
      .site-footer-note {
        opacity: 0.4;
        font-size: 11px;
        letter-spacing: 0.1em;
        text-transform: uppercase;
      }
      /* Don't double up on the mobile nav burger panel — footer hides
         when the panel is open to avoid visual clutter. */
      body:has(.nav-panel.is-open) .site-footer { opacity: 0.15; }
    `;
    document.head.appendChild(css);
  }

  const footer = document.createElement("footer");
  footer.id = "site-footer";
  footer.className = "site-footer";
  const linkHTML = FOOTER_LINKS
    .map((l) => {
      const cls = l.external
        ? "site-footer-link site-footer-external"
        : "site-footer-link";
      const attrs = l.external
        ? ` target="_blank" rel="noopener noreferrer"`
        : "";
      return `<a href="${l.href}" class="${cls}"${attrs}>${l.label}</a>`;
    })
    .join("");
  footer.innerHTML = `
    <div class="site-footer-inner">
      <div class="site-footer-links">${linkHTML}</div>
      <div class="site-footer-note">The Daily Guff · World Cup 2026</div>
    </div>
  `;
  document.body.appendChild(footer);
}

function setupFooter() {
  injectFooter();
  injectEmailCapture();
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", setupFooter);
} else {
  setupFooter();
}

// Run after DOM ready so insertion targets exist
if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", setupAthPromos);
} else {
  setupAthPromos();
}

/* ─────────────────────────────────────────────────────────────────────────
   Push notifications toggle (shared by Live Match + My Scores).

   initNotify(containerId) renders a "🔔 Post-match notifications" lozenge into
   the given element. The server config is fetched once and cached, so it's
   cheap to call again after a page re-render (e.g. the live page re-rendering
   on each poll). Stays hidden until VAPID keys are configured server-side.
   ──────────────────────────────────────────────────────────────────────── */
function _urlBase64ToUint8Array(base64String) {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(base64);
  const arr = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) arr[i] = raw.charCodeAt(i);
  return arr;
}

let _pushCfg = undefined; // undefined = not fetched, null = fetch failed
let _notifySlots = null;  // { topId, bottomId } — remembered for re-placement

// Per-device flag: the user tucked the (off) card away to the page foot.
function notifyDismissed() {
  try { return localStorage.getItem("wg_notify_demoted") === "1"; } catch (e) { return false; }
}
function setNotifyDismissed(v) {
  try { v ? localStorage.setItem("wg_notify_demoted", "1") : localStorage.removeItem("wg_notify_demoted"); } catch (e) {}
}

// initNotify(topId, bottomId): renders the "🔔 Post-match notifications"
// lozenge. It only sits in the prominent top slot while notifications are OFF
// and the user hasn't tucked it away; once ON (or tucked) it drops to the
// bottom slot. Passing a single id keeps the old single-slot behaviour.
async function initNotify(topId, bottomId) {
  bottomId = bottomId || topId;
  _notifySlots = { topId, bottomId };
  const topEl = document.getElementById(topId);
  const botEl = bottomId === topId ? topEl : document.getElementById(bottomId);
  if (!topEl && !botEl) return;
  const clearBoth = () => { if (topEl) topEl.innerHTML = ""; if (botEl && botEl !== topEl) botEl.innerHTML = ""; };

  const supported = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  if (!supported) {
    // iOS only allows web push for the installed PWA. Show the hint in the top
    // slot (informational, not a live toggle); clear the bottom.
    if (botEl && botEl !== topEl) botEl.innerHTML = "";
    if (topEl) topEl.innerHTML = `<div class="notify-card"><div class="notify-text"><strong>🔔 Post-match notifications</strong><br><span class="notify-sub">Add World Guff to your home screen to get post-match pings. <a href="/add-to-home">How →</a></span></div></div>`;
    return;
  }
  if (_pushCfg === undefined) {
    try { _pushCfg = await api("/push-subscribe"); } catch (e) { _pushCfg = null; }
  }
  if (!_pushCfg || !_pushCfg.vapid_ready || !_pushCfg.public_key) { clearBoth(); return; }
  placeNotify(!!_pushCfg.subscribed);
}

// Decide which slot the card belongs in and render it there, clearing the
// other. Bottom when ON or tucked away; top (prominent) otherwise.
function placeNotify(on) {
  if (!_notifySlots) return;
  const { topId, bottomId } = _notifySlots;
  const atBottom = on || notifyDismissed();
  const targetId = atBottom ? bottomId : topId;
  const otherId = atBottom ? topId : bottomId;
  if (otherId !== targetId) {
    const other = document.getElementById(otherId);
    if (other) other.innerHTML = "";
  }
  renderNotify(targetId, on, atBottom);
}

function renderNotify(containerId, on, atBottom) {
  const card = document.getElementById(containerId);
  if (!card) return;
  // The × (tuck away) only shows when the card is OFF and still prominent.
  const showClose = !on && !atBottom;
  card.innerHTML = `
    <div class="notify-card ${on ? "on" : ""}${atBottom ? " is-tucked" : ""}">
      <div class="notify-text">
        <strong>🔔 Post-match notifications</strong><br>
        <span class="notify-sub">${on
          ? "On — your points & league position land after each match."
          : "Get your Guff points and league position the moment a match ends."}</span>
      </div>
      <div class="notify-actions">
        <button class="btn notify-btn" id="${containerId}-btn">${on ? "Turn off" : "Turn on"}</button>
        ${on ? `<button class="btn notify-test" id="${containerId}-test">Send a test</button>` : ""}
      </div>
      ${showClose ? `<button class="notify-close" id="${containerId}-close" aria-label="Move to bottom of page" title="Tuck away">×</button>` : ""}
    </div>`;
  const btn = document.getElementById(containerId + "-btn");
  if (btn) btn.onclick = on ? () => disableNotify(containerId) : () => enableNotify(containerId);
  const test = document.getElementById(containerId + "-test");
  if (test) test.onclick = () => testNotify(test);
  const close = document.getElementById(containerId + "-close");
  if (close) close.onclick = () => { setNotifyDismissed(true); placeNotify(on); };
}

async function testNotify(btn) {
  btn.disabled = true;
  const label = btn.textContent;
  btn.textContent = "…";
  try {
    const res = await api("/push-subscribe", { method: "POST", body: JSON.stringify({ test: true }) });
    if (res && res.ok) toast("Test sent — check your notifications 🔔");
    else {
      const detail = (res && res.reason) || JSON.stringify(res && res.result);
      const kp = res && res.key_pair ? ` [keys: ${res.key_pair}]` : "";
      toast("Test not delivered: " + detail + kp, "error");
    }
  } catch (e) {
    toast("Test failed: " + e.message, "error");
  } finally {
    btn.disabled = false;
    btn.textContent = label;
  }
}

async function enableNotify(containerId) {
  const btn = document.getElementById(containerId + "-btn");
  if (btn) { btn.disabled = true; btn.textContent = "…"; }
  try {
    const perm = await Notification.requestPermission();
    if (perm !== "granted") { toast("Notifications are blocked in your browser settings", "error"); placeNotify(false); return; }
    const reg = await navigator.serviceWorker.register("/sw.js");
    await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: _urlBase64ToUint8Array(_pushCfg.public_key),
      });
    }
    await api("/push-subscribe", { method: "POST", body: JSON.stringify({ subscription: sub.toJSON ? sub.toJSON() : sub }) });
    if (_pushCfg) _pushCfg.subscribed = true;
    toast("Notifications on 🔔");
    placeNotify(true);  // drops the card to the bottom slot
  } catch (e) {
    toast("Couldn't enable notifications: " + e.message, "error");
    placeNotify(false);
  }
}

async function disableNotify(containerId) {
  const btn = document.getElementById(containerId + "-btn");
  if (btn) { btn.disabled = true; btn.textContent = "…"; }
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = reg && (await reg.pushManager.getSubscription());
    if (sub) {
      await api("/push-subscribe", { method: "DELETE", body: JSON.stringify({ endpoint: sub.endpoint }) });
      await sub.unsubscribe();
    }
    if (_pushCfg) _pushCfg.subscribed = false;
    toast("Notifications off");
    placeNotify(false);  // back up to the top slot unless tucked away
  } catch (e) {
    toast("Couldn't turn off notifications: " + e.message, "error");
    placeNotify(true);
  }
}
