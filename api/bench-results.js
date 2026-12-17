"use strict";

const { forward, crossSite } = require("../lib/bench-worker");

// The latest results the cloud benchmark server has published, so a new run shows without a redeploy.
module.exports = async function benchResults(request, response) {
  response.setHeader("Cache-Control", "no-store");
  if (request.method !== "GET") return response.status(405).json({ error: "Use GET." });
  if (crossSite(request)) return response.status(403).json({ error: "Use the Benchmarks page." });
  const [code, body] = await forward("/results");
  return response.status(code).json(body);
};
