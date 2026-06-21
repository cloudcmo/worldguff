// Manage a player's web-push subscriptions.
//   GET    → { public_key, vapid_ready, subscribed }   (for the toggle UI)
//   POST   { subscription }  → save this device's subscription
//   DELETE { endpoint }      → remove this device's subscription
//
// Sheet: push_subscriptions!A:E  →  player_id | endpoint | p256dh | auth | created_at

const { getRange, toObjects, appendRow, replaceSheetData, respond } = require("./_sheets");
const { verifyToken } = require("./_auth");
const { publicKey, vapidConfigured } = require("./_push");

exports.handler = async (event) => {
  if (event.httpMethod === "OPTIONS") return respond(200, {});

  const user = verifyToken(event.headers.authorization);
  if (!user) return respond(401, { error: "Not logged in" });

  // ── GET: config + whether this user has any subscription ──────────
  if (event.httpMethod === "GET") {
    let subscribed = false;
    try {
      const subs = toObjects(await getRange("push_subscriptions!A:E"));
      subscribed = subs.some((s) => s.player_id === user.player_id);
    } catch { /* sheet may not exist yet */ }
    return respond(200, {
      public_key: publicKey(),
      vapid_ready: vapidConfigured(),
      subscribed,
    });
  }

  let body;
  try { body = JSON.parse(event.body || "{}"); }
  catch { return respond(400, { error: "Invalid JSON" }); }

  // ── POST: save a subscription ─────────────────────────────────────
  if (event.httpMethod === "POST") {
    const sub = body.subscription || body;
    const endpoint = sub && sub.endpoint;
    const p256dh = sub && sub.keys && sub.keys.p256dh;
    const auth = sub && sub.keys && sub.keys.auth;
    if (!endpoint || !p256dh || !auth) {
      return respond(400, { error: "Invalid subscription" });
    }
    let rows;
    try { rows = await getRange("push_subscriptions!A:E"); }
    catch { return respond(500, { error: "push_subscriptions sheet missing — create the tab first" }); }
    const existing = toObjects(rows);
    // Idempotent: only append if this exact endpoint isn't already stored.
    if (!existing.some((s) => s.endpoint === endpoint)) {
      try {
        await appendRow("push_subscriptions", [
          user.player_id, endpoint, p256dh, auth, new Date().toISOString(),
        ]);
      } catch (e) {
        return respond(500, { error: "Couldn't save subscription: " + e.message });
      }
    }
    return respond(200, { ok: true, subscribed: true });
  }

  // ── DELETE: remove a subscription (this device) ───────────────────
  if (event.httpMethod === "DELETE") {
    const endpoint = body.endpoint;
    if (!endpoint) return respond(400, { error: "endpoint required" });
    let rows;
    try { rows = await getRange("push_subscriptions!A:E"); }
    catch { return respond(200, { ok: true, subscribed: false }); }
    if (!rows.length) return respond(200, { ok: true, subscribed: false });
    const headers = rows[0];
    const epIdx = headers.indexOf("endpoint");
    const pidIdx = headers.indexOf("player_id");
    const kept = [];
    for (let i = 1; i < rows.length; i++) {
      const row = rows[i];
      if (!row || !row.length) continue;
      // Drop this user's row for this endpoint; keep everything else.
      if (row[epIdx] === endpoint && row[pidIdx] === user.player_id) continue;
      while (row.length < headers.length) row.push("");
      kept.push(row);
    }
    try { await replaceSheetData("push_subscriptions", kept); }
    catch (e) { return respond(500, { error: e.message }); }
    const stillSubscribed = kept.some((r) => r[pidIdx] === user.player_id);
    return respond(200, { ok: true, subscribed: stillSubscribed });
  }

  return respond(405, { error: "Method not allowed" });
};
