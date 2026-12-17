"use strict";

// Local preview of the Vercel deployment: serves public/ and runs api/*.js with Vercel-style
// request.body, response.status() and response.json(). Keys come from .env (never sent to the browser).
//   node scripts/dev-server.cjs [port]
const http = require("http");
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

// Without BENCH_WORKER_URL, this machine runs the benchmark itself: these local routes replace the website's
// api/bench-*.js, which forward to the cloud benchmark server. A run takes minutes to hours.
const { createJobs } = require("../bench/src/jobs.js");
const jobs = createJobs();
const localBench = !process.env.BENCH_WORKER_URL;

async function benchRoute(name, request, response) {
  const send = (code, body) => {
    response.writeHead(code, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
    response.end(JSON.stringify(body));
  };
  // Starting a run spends provider credits: only accept requests from this page.
  const fetchSite = request.headers["sec-fetch-site"];
  if (fetchSite && fetchSite !== "same-origin") return send(403, { error: "Start the run from the benchmark page." });
  if (name === "bench-status") return send(200, jobs.job);
  if (name === "bench-results") return send(200, jobs.results());
  if (request.method !== "POST") return send(405, { error: "Use POST." });
  // A JSON body cannot be sent cross-site without a CORS preflight, which this server never approves.
  if (!/^application\/json\b/.test(request.headers["content-type"] || "")) return send(415, { error: "Send JSON." });
  let body;
  try { body = JSON.parse((await readBody(request)).toString("utf8") || "{}"); }
  catch { return send(400, { error: "Send JSON." }); }
  return send(...jobs.start(body));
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
    if (localBench && /^\/api\/bench-(run|status|results)$/.test(pathname)) await benchRoute(pathname.slice(5), request, response);
    else if (pathname.startsWith("/api/")) await api(pathname.slice(5).replace(/\/$/, ""), request, response);
    else serveFile(pathname, response);
  } catch (error) {
    console.error(`${request.method} ${pathname}: ${error.message}`);
    if (!response.headersSent) response.writeHead(500, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ error: "Local server error" }));
  }
  console.log(`${request.method} ${pathname} ${response.statusCode}`);
}).listen(port, "127.0.0.1", () => console.log(`Demo site: http://localhost:${port}`));
