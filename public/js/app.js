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
  }) + " UK";
}

function timeUntil(utcStr) {
  const diff = new Date(utcStr) - Date.now();
  if (diff <= 0) return null;
  const h = Math.floor(diff / 3600000);
  const m = Math.floor((diff % 3600000) / 60000);
  if (h > 48) return `${Math.floor(h / 24)}d`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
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
      ${user.is_admin ? `<a href="/admin.html" ${isOn("admin") ? 'class="active"' : ""}>⚙️ Admin</a>` : ""}
    `;
    if (navUser) {
      navUser.innerHTML = `
        <span class="nav-user">${user.name}</span>
        <a href="#" onclick="logout();return false;" style="color:rgba(255,255,255,0.5);font-size:0.75rem;margin-left:0.5rem;font-family:'Barlow Condensed',sans-serif;font-weight:700;text-transform:uppercase;letter-spacing:0.04em">Out</a>`;
    }
  } else {
    nav.innerHTML = `
      <a href="/leaderboard.html">🏆 Table</a>
      <a href="/login.html">Login</a>`;
  }
}
