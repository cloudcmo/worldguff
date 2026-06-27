// Google Sheets data layer.
//
// Talks to the Sheets v4 REST API directly via google-auth-library's JWT
// client (which carries an authenticated gaxios `request`). This deliberately
// AVOIDS the full `googleapis` package: that bundle is ~114 MB and dominated
// Netlify Function COLD-START time — multi-second (sometimes 10–20s) waits
// just to `require` it before any work happened. google-auth-library + gaxios
// (already installed, a few hundred KB) do everything we need.
//
// The auth client is memoised at module scope, so within a warm container the
// access token is minted once and reused across invocations, instead of a
// fresh OAuth handshake on every single read.

const { JWT } = require("google-auth-library");

const SHEET_ID = process.env.GOOGLE_SHEET_ID;
const BASE = `https://sheets.googleapis.com/v4/spreadsheets/${SHEET_ID}`;

// Memoised authenticated client. google-auth-library caches + auto-refreshes
// the access token on the instance, so reusing the instance avoids repeat
// token exchanges within a warm Lambda container.
let _auth;
function authClient() {
  if (!_auth) {
    _auth = new JWT({
      email: process.env.GOOGLE_CLIENT_EMAIL,
      key: (process.env.GOOGLE_PRIVATE_KEY || "").replace(/\\n/g, "\n"),
      scopes: ["https://www.googleapis.com/auth/spreadsheets"],
    });
  }
  return _auth;
}

const enc = (s) => encodeURIComponent(s);

// One authenticated REST call. `path` is appended to BASE; `query` is a
// pre-built query string (we build range lists by hand so they serialise as
// repeated `?ranges=` params, which is what the API expects).
async function sheetsRequest({ method = "GET", path, query, data }) {
  let url = BASE + path;
  if (query) url += (url.includes("?") ? "&" : "?") + query;
  const res = await authClient().request({ url, method, data });
  return res.data;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Pull the HTTP status off a gaxios error, however it's shaped. Prefer the
// real HTTP status on the response over the (sometimes string) error code.
function errStatus(e) {
  return (
    Number(e && e.response && e.response.status) ||
    Number(e && e.code) ||
    0
  );
}

async function getRange(range) {
  const data = await sheetsRequest({ path: `/values/${enc(range)}` });
  return (data && data.values) || [];
}

// Fetch several ranges in ONE API call. Google counts a batchGet as a single
// read request regardless of how many ranges it covers, so this is the cheap
// way to load everything an endpoint needs without burning read quota (the
// per-user 60 reads/min limit is shared across every visitor via the one
// service account). Returns an array of value-arrays in the SAME order as the
// `ranges` argument; a missing range yields [].
async function getRanges(ranges, { retries = 3 } = {}) {
  if (!ranges || !ranges.length) return [];
  const query = ranges.map((r) => `ranges=${enc(r)}`).join("&");
  for (let attempt = 0; ; attempt++) {
    try {
      const data = await sheetsRequest({ path: `/values:batchGet`, query });
      const byRange = (data && data.valueRanges) || [];
      return ranges.map((_, i) => (byRange[i] && byRange[i].values) || []);
    } catch (e) {
      const status = errStatus(e);

      // Transient: read-quota spike (429) or a Google hiccup (5xx). This is the
      // kickoff "thundering herd" case — lots of viewers hit a cold edge cache
      // in the same second. Back off briefly and retry so the blip is absorbed
      // HERE instead of surfacing to viewers. Tiny waits, capped, so we never
      // blow the function's time budget.
      if ((status === 429 || (status >= 500 && status < 600)) && attempt < retries) {
        await sleep(120 * (attempt + 1) + Math.floor(Math.random() * 80));
        continue;
      }

      // 400 = a named tab doesn't exist (e.g. live_state before the first sync,
      // or an optional tab missing on staging). batchGet is all-or-nothing, so
      // fall back to per-range reads: an absent OPTIONAL tab yields [] while the
      // others still load. Costs more reads only in this degraded case.
      if (status === 400) {
        return Promise.all(ranges.map((r) => getRange(r).catch(() => [])));
      }

      // Anything else (incl. a quota error that survived every retry): do NOT
      // disguise it as empty data — that's what made a brief blip render as a
      // confident "no fixtures". Throw, and let the caller serve an
      // uncacheable "try again" instead of caching a wrong answer.
      throw e;
    }
  }
}

async function appendRow(sheet, values) {
  await sheetsRequest({
    method: "POST",
    path: `/values/${enc(`${sheet}!A1`)}:append`,
    query: "valueInputOption=USER_ENTERED",
    data: { values: [values] },
  });
}

async function updateCell(range, value) {
  await sheetsRequest({
    method: "PUT",
    path: `/values/${enc(range)}`,
    query: "valueInputOption=USER_ENTERED",
    data: { values: [[value]] },
  });
}

async function batchUpdate(range, values) {
  await sheetsRequest({
    method: "PUT",
    path: `/values/${enc(range)}`,
    query: "valueInputOption=USER_ENTERED",
    data: { values },
  });
}

// Update many discrete, non-contiguous ranges in ONE write request. `data` is
// an array of { range, values } objects (e.g. one single-cell range per row).
// Uses the real values.batchUpdate endpoint, so callers can write ONLY the
// exact cells they computed — scattered anywhere in the sheet — without
// rewriting, or stale-overwriting, the cells in between. Still ONE write
// request against the per-minute quota regardless of how many ranges.
async function valuesBatchUpdate(data) {
  if (!data || !data.length) return;
  await sheetsRequest({
    method: "POST",
    path: `/values:batchUpdate`,
    data: { valueInputOption: "USER_ENTERED", data },
  });
}

// Update a specific row (1-indexed, where row 1 is the header).
async function updateRow(sheetName, rowNumber, values) {
  const lastCol = String.fromCharCode(64 + values.length);
  const range = `${sheetName}!A${rowNumber}:${lastCol}${rowNumber}`;
  await sheetsRequest({
    method: "PUT",
    path: `/values/${enc(range)}`,
    query: "valueInputOption=USER_ENTERED",
    data: { values: [values] },
  });
}

// Clear all data rows on a sheet but keep the header (row 1).
async function clearSheetData(sheetName) {
  await sheetsRequest({
    method: "POST",
    path: `/values/${enc(`${sheetName}!A2:Z`)}:clear`,
  });
}

// Replace the entire data region of a sheet with new rows.
// header stays in row 1; data goes from row 2.
// `dataRows` is an array of row arrays (no header).
async function replaceSheetData(sheetName, dataRows) {
  await clearSheetData(sheetName);
  if (!dataRows || dataRows.length === 0) return;
  await sheetsRequest({
    method: "PUT",
    path: `/values/${enc(`${sheetName}!A2`)}`,
    query: "valueInputOption=USER_ENTERED",
    data: { values: dataRows },
  });
}

// Parse a sheet into array of objects using first row as headers
function toObjects(rows) {
  if (!rows || rows.length < 2) return [];
  const [headers, ...data] = rows;
  return data.map((row) =>
    Object.fromEntries(headers.map((h, i) => [h, row[i] ?? ""]))
  );
}

// Tolerant truthiness check for sheet boolean columns (live, is_admin,
// has_other, etc.). Google Sheets stores a typed boolean as the string
// "True"/"False" on export, but a hand-typed text cell is "TRUE"/"FALSE".
// A strict === "TRUE" check silently fails on the former, which can make
// the whole game look empty. Accept any common spelling/casing.
function isTrue(v) {
  if (v === true) return true;
  return String(v == null ? "" : v).trim().toLowerCase() === "true";
}

function corsHeaders() {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  };
}

function respond(statusCode, body, extra = {}) {
  return {
    statusCode,
    headers: { "Content-Type": "application/json", ...corsHeaders(), ...extra },
    body: JSON.stringify(body),
  };
}

module.exports = {
  getRange,
  getRanges,
  appendRow,
  updateCell,
  batchUpdate,
  valuesBatchUpdate,
  updateRow,
  clearSheetData,
  replaceSheetData,
  toObjects,
  respond,
  isTrue,
  SHEET_ID,
};
