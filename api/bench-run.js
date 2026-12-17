"use strict";

const { forward, passcodeMatches, crossSite } = require("../lib/bench-worker");

// Starts a benchmark run on the cloud benchmark server. A run spends provider credits, so it needs
// the passcode in BENCH_RUN_PASSCODE.
module.exports = async function benchRun(request, response) {
  response.setHeader("Cache-Control", "no-store");
  if (request.method !== "POST") return response.status(405).json({ error: "Use POST." });
  if (crossSite(request)) return response.status(403).json({ error: "Use the Benchmarks page." });
  const body = request.body && typeof request.body === "object" ? request.body : {};
  if (!passcodeMatches(body.passcode)) {
    await new Promise((resolve) => setTimeout(resolve, 1000)); // slows down guessing
    return response.status(401).json({ error: "Wrong passcode." });
  }
  if (!["ta", "si", "en"].includes(body.language) || !["quick", "full"].includes(body.mode)) {
    return response.status(400).json({ error: "Choose a language and a quick check or a full run." });
  }
  const [code, result] = await forward("/run", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ language: body.language, mode: body.mode }),
  });
  return response.status(code).json(code === 202 ? { ...result, location: "cloud" } : result);
};
