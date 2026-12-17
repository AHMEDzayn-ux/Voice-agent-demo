"use strict";

// The website's Benchmarks tab talks to the cloud benchmark server (bench/src/worker.js) through these
// helpers. The server address and token stay on Vercel; the browser never sees them.
const crypto = require("crypto");

function workerConfig() {
  const url = (process.env.BENCH_WORKER_URL || "").trim().replace(/\/+$/, "");
  const token = (process.env.BENCH_WORKER_TOKEN || "").trim();
  return url && token ? { url, token } : null;
}

async function forward(path, init = {}) {
  const config = workerConfig();
  if (!config) return [503, { error: "No cloud benchmark server is set up for this site." }];
  try {
    const response = await fetch(`${config.url}${path}`, {
      ...init,
      headers: { ...init.headers, Authorization: `Bearer ${config.token}` },
      signal: AbortSignal.timeout(10000),
    });
    const body = await response.json().catch(() => ({}));
    // A token problem is ours, not the visitor's: report it without the server's details.
    if (response.status === 401) return [502, { error: "The benchmark server refused this site's token." }];
    return [response.status, body];
  } catch {
    return [502, { error: "The benchmark server did not answer." }];
  }
}

// Constant-time comparison of the passcode a visitor typed with BENCH_RUN_PASSCODE.
function passcodeMatches(given) {
  const expected = (process.env.BENCH_RUN_PASSCODE || "").trim();
  if (expected.length < 8 || typeof given !== "string") return false;
  const digest = (value) => crypto.createHash("sha256").update(value).digest();
  return crypto.timingSafeEqual(digest(given.trim()), digest(expected));
}

function crossSite(request) {
  return request.headers?.["sec-fetch-site"] === "cross-site";
}

module.exports = { forward, passcodeMatches, crossSite, workerConfig };
