const {
  getRange,
  toObjects,
  replaceSheetData,
  respond,
} = require("./_sheets");
const { verifyToken } = require("./_auth");

// Sheets that contain player-keyed data — when a player is deleted,
// rows referencing their player_id should be removed from each.
const RELATED_SHEETS = [
  { sheet: "predictions",   range: "predictions!A:G",   key: "player_id", label: "predictions" },
  { sheet: "gp_responses",  range: "gp_responses!A:F",  key: "player_id", label: "gp_responses" },
  { sheet: "poll_responses", range: "poll_responses!A:E", key: "player_id", label: "poll_responses" },
];

exports.handler = async (event) => {
  if (event.httpMethod === "OPTIONS") return respond(200, {});
  if (event.httpMethod !== "POST")
    return respond(405, { error: "Method not allowed" });

  const user = verifyToken(event.headers.authorization);
  if (!user || !user.is_admin) return respond(403, { error: "Admin only" });

  let body;
  try {
    body = JSON.parse(event.body || "{}");
  } catch {
    return respond(400, { error: "Invalid JSON" });
  }

  const idsToDelete = Array.isArray(body.player_ids) ? body.player_ids : [];
  const dryRun = !!body.dry_run;

  if (idsToDelete.length === 0) {
    return respond(400, { error: "No player_ids provided" });
  }

  if (idsToDelete.includes(user.player_id)) {
    return respond(400, {
      error: "You can't delete your own admin account here",
    });
  }

  const idSet = new Set(idsToDelete);

  // ── Fetch all relevant sheets in parallel ─────────────────────
  const [playerRows, ...relatedRowSets] = await Promise.all([
    getRange("players!A:F"),
    ...RELATED_SHEETS.map((s) => getRange(s.range)),
  ]);

  // ── players: identify which rows are deleted vs kept ──────────
  if (!playerRows.length || playerRows.length < 2) {
    return respond(400, { error: "Players sheet is empty or has no header" });
  }
  const playerHeaders = playerRows[0];
  const playerIdIdx = playerHeaders.indexOf("player_id");
  const nameIdx = playerHeaders.indexOf("screen_name");
  if (playerIdIdx === -1) {
    return respond(500, { error: "players sheet has no player_id column" });
  }

  const deletedPlayers = []; // { player_id, name }
  const remainingPlayers = [];
  for (let i = 1; i < playerRows.length; i++) {
    const row = playerRows[i];
    const pid = row[playerIdIdx];
    if (!pid) continue;
    if (idSet.has(pid)) {
      deletedPlayers.push({ player_id: pid, name: row[nameIdx] || pid });
    } else {
      remainingPlayers.push(row);
    }
  }

  if (deletedPlayers.length === 0) {
    return respond(404, {
      error: "None of the supplied player_ids were found",
    });
  }

  // ── Each related sheet: split into kept vs removed ────────────
  const relatedFiltered = RELATED_SHEETS.map((s, i) => {
    const rows = relatedRowSets[i];
    if (!rows || rows.length < 1) {
      return { ...s, kept: [], removed: 0, perPlayer: {} };
    }
    const headers = rows[0];
    const idx = headers.indexOf(s.key);
    if (idx === -1) {
      return { ...s, kept: [], removed: 0, perPlayer: {} };
    }
    const kept = [];
    let removed = 0;
    const perPlayer = {}; // player_id → count
    for (let r = 1; r < rows.length; r++) {
      const row = rows[r];
      if (!row || !row.length) continue;
      const pid = row[idx];
      if (idSet.has(pid)) {
        removed++;
        perPlayer[pid] = (perPlayer[pid] || 0) + 1;
      } else if (pid) {
        while (row.length < headers.length) row.push("");
        kept.push(row);
      }
    }
    return { ...s, kept, removed, perPlayer };
  });

  // ── Build the per-player breakdown for the response ──────────
  const breakdown = deletedPlayers.map((p) => {
    const counts = {};
    for (const r of relatedFiltered) {
      counts[r.label] = r.perPlayer[p.player_id] || 0;
    }
    return {
      player_id: p.player_id,
      name: p.name,
      ...counts,
    };
  });

  // Roll-up totals
  const totals = {
    players: deletedPlayers.length,
    predictions: relatedFiltered[0].removed,
    gp_responses: relatedFiltered[1].removed,
    poll_responses: relatedFiltered[2].removed,
  };

  // ── Dry run: return preview without writing ──────────────────
  if (dryRun) {
    return respond(200, {
      dry_run: true,
      breakdown,
      totals,
      players_deleted_names: deletedPlayers.map((p) => p.name),
    });
  }

  // ── Real delete: write everything back ───────────────────────
  try {
    for (const r of remainingPlayers) {
      while (r.length < playerHeaders.length) r.push("");
    }
    await replaceSheetData("players", remainingPlayers);

    for (const r of relatedFiltered) {
      await replaceSheetData(r.sheet, r.kept);
    }
  } catch (e) {
    return respond(500, {
      error: "Partial failure during delete: " + e.message,
      partial_breakdown: breakdown,
    });
  }

  return respond(200, {
    ok: true,
    dry_run: false,
    breakdown,
    totals,
    players_deleted_names: deletedPlayers.map((p) => p.name),
    // Legacy fields some older callers may rely on
    players_deleted: totals.players,
    predictions_removed: totals.predictions,
    gp_responses_removed: totals.gp_responses,
    poll_responses_removed: totals.poll_responses,
  });
};
