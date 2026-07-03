// ══════════════════════════════════════════════════════════════════
// GUFFAX shared chrome — page-number/date/clock header, footer nav,
// and a tiny api() helper (mirrors public/js/app.js's api()).
// ══════════════════════════════════════════════════════════════════

const GUFFAX_PAGES = [
  { num: "302", label: "GUFFAX HOME",   href: "302.html" },
  { num: "303", label: "LEAGUE TABLE",  href: "303.html" },
  { num: "304", label: "FIXTURES",      href: "304.html" },
  { num: "305", label: "RESULTS",       href: "305.html" },
  { num: "306", label: "GOLDEN GUFF",   href: "306.html" },
  { num: "307", label: "HALL OF FAME",  href: "307.html" },
];

async function guffaxApi(path) {
  const res = await fetch("/api" + path);
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "Request failed");
  return data;
}

function guffaxEsc(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}

// Renders the CEEFAX-style top identity bar + title + subheader.
function guffaxHeader({ page, title, sub, subAccent }) {
  const now = new Date();
  const dateStr = now.toLocaleDateString("en-GB", {
    weekday: "short", day: "numeric", month: "short",
  });
  const hh = String(now.getHours()).padStart(2, "0");
  const mm = String(now.getMinutes()).padStart(2, "0");
  const ss = String(now.getSeconds()).padStart(2, "0");

  return `
    <div class="tt-topbar">
      <span class="tt-logo">
        <span class="box">GUFFAX</span>
        <span class="pagenum">1&nbsp;${guffaxEsc(page)}</span>
      </span>
      <span class="tt-date">${guffaxEsc(dateStr)}</span>
      <span class="tt-clock" id="tt-clock">${hh}:${mm}<span class="secs">/${ss}</span></span>
    </div>
    <div class="tt-titlebar">${guffaxEsc(title)}</div>
    ${sub ? `<div class="tt-subbar"><span>${sub[0] || ""}</span><span class="accent">${sub[1] || ""}</span></div>` : ""}
  `;
}

function guffaxStartClock() {
  const el = document.getElementById("tt-clock");
  if (!el) return;
  setInterval(() => {
    const now = new Date();
    const hh = String(now.getHours()).padStart(2, "0");
    const mm = String(now.getMinutes()).padStart(2, "0");
    const ss = String(now.getSeconds()).padStart(2, "0");
    el.innerHTML = `${hh}:${mm}<span class="secs">/${ss}</span>`;
  }, 1000);
}

// Footer page-nav bar, e.g. currentPage="303" highlights nothing special —
// classic Ceefax just lists the related pages you can jump to.
function guffaxFooter(relatedNums) {
  const items = GUFFAX_PAGES.filter((p) => relatedNums.includes(p.num));
  const links = items
    .map((p) => `<a href="${p.href}">${p.label} ${p.num}</a>`)
    .join("");
  return `
    <div class="tt-footer">${links}<a href="/">EXIT ⏻</a></div>
    <div class="tt-fastext">
      <a href="304.html">FIXTURES</a>
      <a href="305.html">RESULTS</a>
      <a href="303.html">TABLE</a>
      <a href="302.html">INDEX</a>
    </div>
  `;
}

function guffaxMount(html) {
  document.getElementById("tt-app").innerHTML = html;
}
