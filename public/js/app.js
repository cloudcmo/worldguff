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

  // Path-based active detection. "scores" must be checked BEFORE "predictions"
  // doesn't matter since neither substring overlaps, but we use exact basename matching
  // to be safe.
  const path = location.pathname;
  const isOn = (name) => path === "/" + name + ".html" || path.endsWith("/" + name + ".html");

  if (user) {
    nav.innerHTML = `
      <a href="/predictions.html" ${isOn("predictions") ? 'class="active"' : ""}>⚽ Make Picks</a>
      <a href="/scores.html" ${isOn("scores") ? 'class="active"' : ""}>📋 My Scores</a>
      <a href="/stats.html" ${isOn("stats") ? 'class="active"' : ""}>📊 Stats</a>
      <a href="/leaderboard.html" ${isOn("leaderboard") ? 'class="active"' : ""}>🏆 Table</a>
      <a href="/players.html" ${isOn("players") ? 'class="active"' : ""}>👥 Players</a>
      ${user.is_admin ? `<a href="/admin.html" ${isOn("admin") ? 'class="active"' : ""}>⚙️ Admin</a>` : ""}
    `;
    if (navUser) {
      navUser.innerHTML = `
        <span class="nav-user">${user.screen_name || user.name || ""}</span>
        <a href="#" onclick="logout();return false;" style="color:rgba(255,255,255,0.5);font-size:0.75rem;margin-left:0.5rem;font-family:'Barlow Condensed',sans-serif;font-weight:700;text-transform:uppercase;letter-spacing:0.04em">Out</a>`;
    }
  } else {
    nav.innerHTML = `
      <a href="/leaderboard.html">🏆 Table</a>
      <a href="/login.html">Login</a>`;
  }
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
  // Only show ATH promos for logged-in users
  if (!getUser()) return;
  // Don't show on the add-to-home page itself — they're already there
  const p = location.pathname;
  if (p === "/add-to-home" || p === "/add-to-home.html" ||
      p.endsWith("/add-to-home") || p.endsWith("/add-to-home.html")) return;
  injectAthBanner();
  injectAthFooter();
}

// Run after DOM ready so insertion targets exist
if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", setupAthPromos);
} else {
  setupAthPromos();
}
