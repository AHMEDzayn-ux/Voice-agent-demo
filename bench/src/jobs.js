"use strict";

// One benchmark job at a time: run, score, report and publish. Used by the local demo server
// (scripts/dev-server.cjs) and by the cloud benchmark server (src/worker.js).
const { spawn } = require("child_process");
const fs = require("fs");
const path = require("path");

const bench = path.resolve(__dirname, "..");
const languages = ["ta", "si", "en"];
const modes = ["quick", "full"];

function createJobs({ env = process.env } = {}) {
  const job = { state: "idle", language: null, mode: null, step: null, last: null, started: null, finished: null, error: null, run: null };

  function step(args) {
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [path.join(bench, "src", "cli.js"), ...args], { cwd: bench, env });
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

  async function run(language, mode) {
    Object.assign(job, { state: "running", language, mode, step: "streaming audio", last: null, started: new Date().toISOString(), finished: null, error: null, run: null });
    try {
      const args = ["run", "--lang", language, "--label", `site-${mode}`, "--parallel", "4", ...(mode === "quick" ? ["--repeats", "1", "--warmup", "0"] : [])];
      const output = await step(args);
      const dir = output.match(/Raw results: (.+)/)?.[1]?.trim();
      if (!dir) throw new Error("The runner did not report a results folder.");
      job.run = path.basename(dir);
      // A dropped connection fails single attempts: retry them one stream at a time before scoring.
      if (/"error":"/.test(fs.readFileSync(path.join(dir, "attempts.jsonl"), "utf8"))) {
        job.step = "retrying failed attempts";
        // A failed retry must not lose the run: score what was recorded, failed attempts included.
        await step(["run", "--lang", language, "--parallel", "1", ...(mode === "quick" ? ["--repeats", "1", "--warmup", "0"] : []), "--resume", dir])
          .catch((error) => console.error(`Retry failed, scoring the attempts that were recorded: ${error.message}`));
      }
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

  // Returns [status, body]. Validates the request and starts the job without waiting for it.
  function start(body) {
    const language = body?.language;
    if (!languages.includes(language) || !fs.existsSync(path.join(bench, "config", `${language}.json`))) {
      return [400, { error: "There is no benchmark config for that language." }];
    }
    if (!modes.includes(body?.mode)) return [400, { error: "Choose a quick check or a full run." }];
    if (job.state === "running") return [409, { error: "A run is already in progress.", job }];
    void run(language, body.mode);
    return [202, job];
  }

  // The published results of every language on this machine, as the Benchmarks tab reads them.
  function results() {
    const dir = path.join(bench, "..", "public", "assets", "benchmarks");
    const out = {};
    if (!fs.existsSync(dir)) return out;
    for (const name of fs.readdirSync(dir).filter((file) => file.endsWith(".json"))) {
      out[path.basename(name, ".json")] = JSON.parse(fs.readFileSync(path.join(dir, name), "utf8"));
    }
    return out;
  }

  return { job, start, results };
}

module.exports = { createJobs, languages, modes };
