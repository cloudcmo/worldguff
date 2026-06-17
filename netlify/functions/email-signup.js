// email-signup.js — captures "notify me for next tournament" email addresses.
//
// POST /api/email-signup
// Body: { email, screen_name? }
//
// Appends a row to the "EmailSignups" sheet tab:
//   [timestamp, email, screen_name, source_page]
//
// Returns:
//   200 { ok: true }
//   400 { error: "..." }   — validation failure
//   409 { ok: true, duplicate: true }  — already signed up (silent success on client)

const { appendRow, getRange } = require("./_sheets");

exports.handler = async (event) => {
  const headers = {
    "Access-Control-Allow-Origin": "*",
    "Content-Type": "application/json",
  };

  if (event.httpMethod === "OPTIONS") {
    return { statusCode: 204, headers, body: "" };
  }

  if (event.httpMethod !== "POST") {
    return { statusCode: 405, headers, body: JSON.stringify({ error: "Method not allowed" }) };
  }

  let body;
  try {
    body = JSON.parse(event.body || "{}");
  } catch {
    return { statusCode: 400, headers, body: JSON.stringify({ error: "Invalid JSON" }) };
  }

  const email = (body.email || "").trim().toLowerCase();
  const screenName = (body.screen_name || "").trim();
  const sourcePage = (body.source_page || "").trim().slice(0, 100);

  // Basic validation
  if (!email) {
    return { statusCode: 400, headers, body: JSON.stringify({ error: "Email is required" }) };
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { statusCode: 400, headers, body: JSON.stringify({ error: "That doesn't look like a valid email address" }) };
  }
  if (email.length > 254) {
    return { statusCode: 400, headers, body: JSON.stringify({ error: "Email address too long" }) };
  }

  try {
    // Check for duplicates — read the EmailSignups sheet column B (email col)
    let existing = [];
    try {
      existing = await getRange("EmailSignups!B:B");
    } catch {
      // Sheet tab may not exist yet — first signup will create the row and
      // Google Sheets will auto-create the tab if it doesn't exist.
    }
    const existingEmails = existing.flat().map((e) => e.trim().toLowerCase());
    if (existingEmails.includes(email)) {
      // Silent success — no need to tell the client it's a duplicate
      return { statusCode: 200, headers, body: JSON.stringify({ ok: true, duplicate: true }) };
    }

    const timestamp = new Date().toISOString();
    await appendRow("EmailSignups", [timestamp, email, screenName, sourcePage]);

    return { statusCode: 200, headers, body: JSON.stringify({ ok: true }) };
  } catch (e) {
    console.error("email-signup error:", e);
    return {
      statusCode: 500,
      headers,
      body: JSON.stringify({ error: "Failed to save — try again later" }),
    };
  }
};
