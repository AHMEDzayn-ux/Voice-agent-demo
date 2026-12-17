"use strict";

const { forward, crossSite } = require("../lib/bench-worker");

// The cloud benchmark server's current or last job.
module.exports = async function benchStatus(request, response) {
  response.setHeader("Cache-Control", "no-store");
  if (request.method !== "GET") return response.status(405).json({ error: "Use GET." });
  if (crossSite(request)) return response.status(403).json({ error: "Use the Benchmarks page." });
  const [code, body] = await forward("/status");
  return response.status(code).json(code === 200 ? { ...body, location: "cloud" } : body);
};
