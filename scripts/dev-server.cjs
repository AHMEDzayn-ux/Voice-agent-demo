"use strict";

// Local preview of the Vercel deployment: serves public/ and runs api/*.js with Vercel-style
// request.body, response.status() and response.json(). Keys come from .env (never sent to the browser).
//   node scripts/dev-server.cjs [port]
const http = require("http");
const { spawn } = require("child_process");
const fs = require("fs");
const path = require("path");

const root = path.resolve(__dirname, "..");
const site = path.join(root, "public");
const port = Number(process.argv[2] || process.env.PORT || 3000);
if (fs.existsSync(path.join(root, ".env"))) process.loadEnvFile(path.join(root, ".env"));

const types = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".json": "application/json", ".wav": "audio/wav", ".flac": "audio/flac", ".mp3": "audio/mpeg", ".mp4": "audio/mp4",
  ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon",
};

// One benchmark job at a time: run, score, report and publish to the Benchmarks tab.
// These routes exist only on this local server, never on Vercel, because a run takes minutes to hours.
const bench = path.join(root, "bench");
const job = { state: "idle", language: null, mode: null, step: null, last: null, started: null, finished: null, error: null, run: null };

function step(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(bench, "src", "cli.js"), ...args], { cwd: bench, env: process.env });
    let output = "";
    const read = (chunk) => {
      output += chunk;
      const lines = String(chunk).split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
      if (lines.length) job.last = lines.at(-1).slice(0, 200);
    };
    child.stdout.on("data", read);
    child.stderr.on("data", read);
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve(output) : reject(new Error(`${args[0]} exited with code ${code}: ${job.last || ""}`))));
  });
}

async function runBenchmark(language, mode) {
  Object.assign(job, { state: "running", language, mode, step: "streaming audio", last: null, started: new Date().toISOString(), finished: null, error: null, run: null });
  try {
    const args = ["run", "--lang", language, "--label", `site-${mode}`, "--parallel", "4", ...(mode === "quick" ? ["--repeats", "1", "--warmup", "0"] : [])];
    const output = await step(args);
    const dir = output.match(/Raw results: (.+)/)?.[1]?.trim();
    if (!dir) throw new Error("The runner did not report a results folder.");
    job.run = path.basename(dir);
    job.step = "scoring fields";
    await step(["extract", dir]);
    job.step = "writing the report";
    await step(["report", dir]);
    job.step = "publishing";
    await step(["publish", dir]);
    Object.assign(job, { state: "done", step: null, finished: new Date().toISOString() });
  } catch (error) {
    Object.assign(job, { state: "failed", error: error.message, finished: new Date().toISOString() });
  }
}

async function benchRoute(name, request, response) {
  const send = (code, body) => {
    response.writeHead(code, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
    response.end(JSON.stringify(body));
  };
  // Starting a run spends provider credits: only accept requests from this page.
  const fetchSite = request.headers["sec-fetch-site"];
  if (fetchSite && fetchSite !== "same-origin") return send(403, { error: "Start the run from the benchmark page." });
  if (name === "bench-status") return send(200, job);
  if (request.method !== "POST") return send(405, { error: "Use POST." });
  // A JSON body cannot be sent cross-site without a CORS preflight, which this server never approves.
  if (!/^application\/json\b/.test(request.headers["content-type"] || "")) return send(415, { error: "Send JSON." });
  const body = JSON.parse((await readBody(request)).toString("utf8") || "{}");
  if (!["ta", "si", "en"].includes(body.language) || !fs.existsSync(path.join(bench, "config", `${body.language}.json`))) {
    return send(400, { error: `There is no benchmark config for ${body.language === "si" ? "Sinhala" : "that language"} yet.` });
  }
  if (!["quick", "full"].includes(body.mode)) return send(400, { error: "Choose a quick check or a full run." });
  if (job.state === "running") return send(409, { error: "A run is already in progress." });
  void runBenchmark(body.language, body.mode);
  return send(202, job);
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    request.on("data", (chunk) => {
      size += chunk.length;
      if (size > 20e6) reject(new Error("Body too large"));
      else chunks.push(chunk);
    });
    request.on("end", () => resolve(Buffer.concat(chunks)));
    request.on("error", reject);
  });
}

async function api(name, request, response) {
  const file = path.join(root, "api", `${name}.js`);
  if (!/^[\w-]+$/.test(name) || !fs.existsSync(file)) {
    response.writeHead(404, { "Content-Type": "application/json" });
    return response.end(JSON.stringify({ error: "Not found" }));
  }
  const raw = await readBody(request);
  if (raw.length && /json/.test(request.headers["content-type"] || "")) {
    try { request.body = JSON.parse(raw.toString("utf8")); }
    catch { request.body = undefined; }
  } else request.body = raw.length ? raw.toString("utf8") : undefined;
  response.status = (code) => { response.statusCode = code; return response; };
  response.json = (body) => {
    if (!response.getHeader("Content-Type")) response.setHeader("Content-Type", "application/json; charset=utf-8");
    response.end(JSON.stringify(body));
    return response;
  };
  response.send = (body) => { response.end(body); return response; };
  delete require.cache[require.resolve(file)]; // pick up edits without a restart
  await require(file)(request, response);
}

function serveFile(pathname, response) {
  const relative = decodeURIComponent(pathname === "/" ? "/index.html" : pathname);
  const file = path.normalize(path.join(site, relative));
  if (!file.startsWith(site + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    response.writeHead(404, { "Content-Type": "text/plain" });
    return response.end("Not found");
  }
  response.writeHead(200, { "Content-Type": types[path.extname(file)] || "application/octet-stream", "Cache-Control": "no-store" });
  fs.createReadStream(file).pipe(response);
}

http.createServer(async (request, response) => {
  const { pathname } = new URL(request.url, `http://localhost:${port}`);
  try {
    if (pathname === "/api/bench-run" || pathname === "/api/bench-status") await benchRoute(pathname.slice(5), request, response);
    else if (pathname.startsWith("/api/")) await api(pathname.slice(5).replace(/\/$/, ""), request, response);
    else serveFile(pathname, response);
  } catch (error) {
    console.error(`${request.method} ${pathname}: ${error.message}`);
    if (!response.headersSent) response.writeHead(500, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ error: "Local server error" }));
  }
  console.log(`${request.method} ${pathname} ${response.statusCode}`);
}).listen(port, "127.0.0.1", () => console.log(`Demo site: http://localhost:${port}`));
