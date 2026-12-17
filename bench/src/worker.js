"use strict";

// Cloud benchmark server. The website's /api/bench-* routes call it with a secret token:
//   POST /run      {"language": "ta", "mode": "quick" | "full"}   starts a run (one at a time)
//   GET  /status   the current or last job
//   GET  /results  every language's published results on this machine
// Every request needs "Authorization: Bearer <BENCH_WORKER_TOKEN>". Put it behind HTTPS.
const crypto = require("crypto");
const http = require("http");
const { createJobs } = require("./jobs");

const digest = (value) => crypto.createHash("sha256").update(String(value)).digest();

function serve({ port, env }) {
  const token = (env.BENCH_WORKER_TOKEN || "").trim();
  if (token.length < 24) throw new Error("Set BENCH_WORKER_TOKEN to a random secret of at least 24 characters.");
  if (env.BENCH_LOCATION !== "cloud") console.warn("BENCH_LOCATION is not \"cloud\": runs will be labelled as local runs.");
  const jobs = createJobs({ env });
  const expected = digest(`Bearer ${token}`);

  const server = http.createServer((request, response) => {
    const send = (code, body) => {
      response.writeHead(code, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
      response.end(JSON.stringify(body));
    };
    const { pathname } = new URL(request.url, "http://worker");
    if (pathname === "/health") return send(200, { ok: true });
    if (!crypto.timingSafeEqual(digest(request.headers.authorization || ""), expected)) return send(401, { error: "Unauthorized" });
    if (pathname === "/status" && request.method === "GET") return send(200, jobs.job);
    if (pathname === "/results" && request.method === "GET") return send(200, jobs.results());
    if (pathname !== "/run") return send(404, { error: "Not found" });
    if (request.method !== "POST") return send(405, { error: "Use POST." });
    let raw = "";
    request.setEncoding("utf8");
    request.on("data", (chunk) => {
      raw += chunk;
      if (raw.length > 10e3) request.destroy();
    });
    request.on("end", () => {
      let body;
      try { body = JSON.parse(raw || "{}"); }
      catch { return send(400, { error: "Send JSON." }); }
      const [code, result] = jobs.start(body);
      if (code === 202) console.log(`${new Date().toISOString()} run ${body.language} ${body.mode}`);
      send(code, result);
    });
  });
  server.listen(port, "0.0.0.0", () => console.log(`Benchmark server listening on port ${port}.`));
  return server;
}

module.exports = { serve };
