// Web-push helpers. The actual web-push library is required lazily (only when
// we send), so the pure helpers below — buildMatchNotifications, publicKey,
// vapidConfigured — are usable/testable without the dependency installed.
//
// Env vars (set in Netlify):
//   VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY  — generate with `npx web-push generate-vapid-keys`
//   VAPID_SUBJECT                        — a mailto: or https: contact (optional)

let _wp = null;
function webpush() {
  if (!_wp) {
    _wp = require("web-push"); // lazy — only loaded on a real send
    if (vapidConfigured()) {
      _wp.setVapidDetails(
        process.env.VAPID_SUBJECT || "mailto:hello@guffbot.co.uk",
        process.env.VAPID_PUBLIC_KEY,
        process.env.VAPID_PRIVATE_KEY
      );
    }
  }
  return _wp;
}

function vapidConfigured() {
  return !!(process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY);
}
function publicKey() {
  return process.env.VAPID_PUBLIC_KEY || "";
}

// Diagnostic: derive the public key from the configured private key and compare
// to VAPID_PUBLIC_KEY. "mismatched" → the env pair is broken (sends 403 forever,
// re-subscribing won't help). "matched" → pair is fine, so a 403 means the
// subscription was created under a different (rotated) public key → re-subscribe.
function keyPairStatus() {
  const pub = process.env.VAPID_PUBLIC_KEY || "";
  const priv = process.env.VAPID_PRIVATE_KEY || "";
  if (!pub || !priv) return "missing";
  try {
    const crypto = require("crypto");
    const ecdh = crypto.createECDH("prime256v1");
    ecdh.setPrivateKey(Buffer.from(priv.replace(/-/g, "+").replace(/_/g, "/"), "base64"));
    const derived = ecdh.getPublicKey().toString("base64")
      .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    return derived === pub ? "matched" : "mismatched";
  } catch (e) {
    return "error:" + e.message;
  }
}

function ordinal(n) {
  if (!n) return "—";
  const s = ["th", "st", "nd", "rd"], v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

function direction(a, b) {
  if (a > b) return "A";
  if (b > a) return "B";
  return "D";
}

// Build the list of { subscription, payload } to send for a finished match.
// Pure — no I/O. Only players who predicted the match AND have a subscription
// get a notification.
//
//   fixture        { fixture_id, team_a, team_b, score_a, score_b }
//   fixturePreds   [{ player_id, pred_a, pred_b, points_awarded }]
//   rankByPlayer   { player_id: rank }
//   totalPlayers   number
//   subsByPlayer   { player_id: [subscription, ...] }
function buildMatchNotifications(fixture, fixturePreds, rankByPlayer, totalPlayers, subsByPlayer) {
  const out = [];
  const sa = parseInt(fixture.score_a);
  const sb = parseInt(fixture.score_b);
  if (isNaN(sa) || isNaN(sb)) return out;
  const actualDir = direction(sa, sb);

  for (const pred of fixturePreds) {
    const subs = subsByPlayer[pred.player_id];
    if (!subs || !subs.length) continue;
    if (pred.pred_a === "" || pred.pred_b === "" || pred.pred_a == null || pred.pred_b == null) continue;

    const pa = parseInt(pred.pred_a);
    const pb = parseInt(pred.pred_b);
    const pts = pred.points_awarded !== "" && pred.points_awarded != null
      ? parseInt(pred.points_awarded) : 0;

    let phrase;
    if (pa === sa && pb === sb) phrase = `you nailed the exact score 🎯 +${pts} pts`;
    else if (direction(pa, pb) === actualDir) phrase = `right result ✓ +${pts} pts`;
    else phrase = `no joy this time — 0 pts`;

    const rank = rankByPlayer[pred.player_id];
    const rankBit = rank ? ` You're now ${ordinal(rank)} of ${totalPlayers}.` : "";

    const payload = {
      title: `Full time: ${fixture.team_a} ${sa}–${sb} ${fixture.team_b}`,
      body: `${phrase}.${rankBit}`,
      url: "/scores.html",
      tag: `match-${fixture.fixture_id}`,
    };

    for (const sub of subs) out.push({ subscription: sub, payload });
  }
  return out;
}

// Send a batch of notifications in parallel. Returns counts and the endpoints
// that came back 404/410 (gone) so the caller can prune them. Never throws.
async function sendAll(notifications) {
  if (!notifications.length) return { sent: 0, failed: 0, stale: [], codes: {} };
  const wp = webpush();
  let sent = 0, failed = 0;
  const stale = [];
  const codes = {}; // statusCode → count, so a misconfig (e.g. 403) is visible in logs
  const results = await Promise.allSettled(
    notifications.map((n) =>
      wp.sendNotification(n.subscription, JSON.stringify(n.payload))
    )
  );
  results.forEach((r, i) => {
    if (r.status === "fulfilled") { sent++; return; }
    failed++;
    const code = (r.reason && r.reason.statusCode) || "unknown";
    codes[code] = (codes[code] || 0) + 1;
    if (code === 404 || code === 410) {
      const ep = notifications[i].subscription && notifications[i].subscription.endpoint;
      if (ep) stale.push(ep);
    }
  });
  return { sent, failed, stale, codes };
}

module.exports = { vapidConfigured, publicKey, keyPairStatus, buildMatchNotifications, sendAll, ordinal };
