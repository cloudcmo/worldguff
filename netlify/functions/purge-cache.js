// Admin action: purge Netlify's CDN cache for this site so the leaderboard
// (and any other publicly-cached endpoint) serves freshly-recalculated data
// immediately, instead of waiting out its normal cache TTL.
//
// Why this exists: leaderboard.js deliberately caches hard when nothing's
// live (s-maxage=600, stale-while-revalidate=600 — see leaderboard.js) to
// keep Sheets reads cheap the rest of the time. That's exactly wrong for the
// one moment everyone hits the site at once: right after the final whistle,
// once Recalc has been run and the last general-prediction answers are in.
// This purges the WHOLE site's CDN cache via Netlify's own Purge API so
// every visitor's very next request is a fresh read — no 10-20 minute wait,
// no incognito-tab workaround.
//
// Requires two Netlify SITE environment variables (Site settings ▸
// Environment variables — set once, never commit these):
//   NETLIFY_AUTH_TOKEN — a Netlify Personal Access Token
//                        (User settings ▸ Applications ▸ New access token).
//   NETLIFY_SITE_ID    — this site's ID
//                        (Site settings ▸ General ▸ Site details ▸ Site ID).
//
// Usage: POST /purge-cache (admin only)

const { respond } = require("./_sheets");
const { verifyToken } = require("./_auth");

exports.handler = async (event) => {
  if (event.httpMethod === "OPTIONS") return respond(200, {});
  if (event.httpMethod !== "POST")
    return respond(405, { error: "Method not allowed" });

  const user = verifyToken(event.headers.authorization);
  if (!user) return respond(401, { error: "Not logged in" });
  if (!user.is_admin) return respond(403, { error: "Admin only" });

  const token = process.env.NETLIFY_AUTH_TOKEN;
  const siteId = process.env.NETLIFY_SITE_ID;
  if (!token || !siteId) {
    return respond(200, {
      ok: false,
      error:
        "Missing NETLIFY_AUTH_TOKEN and/or NETLIFY_SITE_ID — set both as environment variables in Netlify site settings first.",
    });
  }

  let res;
  try {
    res = await fetch("https://api.netlify.com/api/v1/purge", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ site_id: siteId }),
      signal: AbortSignal.timeout(12000),
    });
  } catch (e) {
    return respond(200, { ok: false, error: e.message });
  }

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    return respond(200, {
      ok: false,
      status: res.status,
      error: body.slice(0, 300) || `Netlify API returned ${res.status}`,
    });
  }

  return respond(200, { ok: true });
};
