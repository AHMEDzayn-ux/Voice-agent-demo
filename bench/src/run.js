"use strict";

// Streams every clip to every provider in real time and writes raw results per attempt.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execSync } = require("child_process");
const { now, Recorder } = require("./session");
const { readWav } = require("./wav");
const { variantFile, atRate, chooseRate } = require("./audio");
const { attemptMetrics } = require("./metrics");
const providers = require("./providers");
const { readJsonLines, appendJsonLines: append } = require("./jsonl");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Waits until the runner clock reaches `due`. Sleeps most of the way, then spins the last 2 ms.
async function waitUntil(due) {
  const remaining = due - now();
  if (remaining > 3) await sleep(remaining - 2);
  while (now() < due) { /* short spin for sub-millisecond pacing */ }
}

function withTimeout(promise, ms, message) {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); })])
    .finally(() => clearTimeout(timer));
}

function gitCommit(root) {
  try {
    return execSync("git rev-parse --short HEAD", { cwd: root, stdio: ["ignore", "pipe", "ignore"] }).toString().trim() +
      (execSync("git status --porcelain", { cwd: root, stdio: ["ignore", "pipe", "ignore"] }).toString().trim() ? "-dirty" : "");
  } catch {
    return null;
  }
}

async function runAttempt({ config, env, root, dataDir, timing, references, active, variation, clip, round, warmup, runId, files }) {
  const attempt = `${variation}/${clip}/r${round}`;
  const nativeFile = variantFile(dataDir, variation, clip);
  const native = readWav(nativeFile);
  const chunkMs = config.stream.chunkMs;
  const sessions = active.map(({ spec, adapter }) => {
    const rate = chooseRate(native.sampleRate, adapter.rates);
    const audio = rate === native.sampleRate ? native : readWav(atRate(nativeFile, native.sampleRate, rate));
    const rec = new Recorder();
    return { spec, adapter, rate, audio, rec, frame: Math.round(rate * chunkMs / 1000), client: adapter.create({ spec, config, env, rate, rec }) };
  });

  // Connect everything first so connection time never delays the audio clock. Providers that
  // close idle sessions get a keep-alive while the slower ones finish connecting.
  const keepAlive = setInterval(() => {
    for (const session of sessions) if (session.connectMs !== undefined && !session.error) session.client.idle?.();
  }, 2000);
  await Promise.all(sessions.map(async (session) => {
    const start = now();
    try {
      await withTimeout(session.client.open(), config.stream.connectTimeoutMs + 5000, "connect timed out");
      session.connectMs = now() - start;
    } catch (error) {
      session.error = `connect: ${error.message}`;
    }
  }));
  clearInterval(keepAlive);

  const live = sessions.filter((session) => !session.error);
  const frames = Math.ceil(native.samples.length / Math.round(native.sampleRate * chunkMs / 1000));
  const lateness = [];
  const t0 = now();
  for (let k = 0; k < frames && live.some((session) => !session.error); k++) {
    const due = t0 + k * chunkMs;
    await waitUntil(due);
    lateness.push(now() - due);
    for (const session of live) {
      if (session.error) continue;
      const start = k * session.frame;
      const samples = session.audio.samples.subarray(start, Math.min(start + session.frame, session.audio.samples.length));
      if (!samples.length) continue;
      try {
        session.client.send(Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength));
      } catch (error) {
        session.error = `stream: ${error.message}`;
      }
    }
    // Audio still queued on this machine means the network, not the provider, is adding delay.
    if (k % 5 === 0) {
      for (const session of live) {
        const backlog = session.client.backlogMs?.(chunkMs);
        if (typeof backlog === "number") session.backlogMax = Math.max(session.backlogMax ?? 0, backlog);
      }
    }
  }
  const audioEnd = now() - t0;
  const endOfStream = now() - t0;
  await Promise.all(live.map(async (session) => {
    if (session.error) return;
    try {
      session.drain = await withTimeout(session.client.finish(), config.stream.drainTimeoutMs + 5000, "finish timed out");
    } catch (error) {
      session.drain = `error: ${error.message}`;
    }
  }));
  for (const session of sessions) {
    try { session.client.close(); } catch { /* already closed */ }
  }

  const pacing = {
    max_late_ms: Math.round(Math.max(...lateness) * 100) / 100,
    mean_late_ms: Math.round((lateness.reduce((a, b) => a + b, 0) / lateness.length) * 100) / 100,
  };
  const rows = [];
  const eventRows = [];
  const rawRows = [];
  for (const session of sessions) {
    const events = session.rec.events.map((event) => ({ ...event, t: event.t - t0 }));
    const transcript = session.rec.transcript();
    const metrics = session.error && !events.length ? {} : attemptMetrics({
      events, timing: timing[clip], reference: references[clip], audioEndMs: audioEnd, endOfStreamMs: endOfStream, transcript,
    });
    rows.push({
      run_id: runId, attempt, language: config.language, clip, variation, round, warmup,
      repeat: warmup ? null : round - config.warmup,
      provider: session.spec.id, model: session.spec.model, sample_rate: session.rate, chunk_ms: chunkMs,
      connect_ms: session.connectMs === undefined ? null : Math.round(session.connectMs),
      send_backlog_max_ms: session.backlogMax === undefined ? null : Math.round(session.backlogMax),
      group: active.map(({ spec }) => spec.id).length,
      error: session.error || null, drain: session.drain || null, pacing,
      transcript, meta: session.rec.meta, ...metrics,
    });
    for (const event of events) eventRows.push({ attempt, provider: session.spec.id, ...event, t: Math.round(event.t * 10) / 10 });
    for (const message of session.rec.raw) rawRows.push({ attempt, provider: session.spec.id, t: Math.round((message.t - t0) * 10) / 10, direction: message.direction, data: message.data });
  }
  append(files.attempts, rows);
  append(files.events, eventRows);
  append(files.raw, rawRows);
  return rows;
}

async function run({ config, env, root, options }) {
  const dataDir = path.join(root, config.data);
  const timingFile = path.join(dataDir, "timing.json");
  if (!fs.existsSync(timingFile)) throw new Error(`Run "prepare --lang ${config.language}" first: ${timingFile} is missing.`);
  const timing = JSON.parse(fs.readFileSync(timingFile, "utf8"));
  const references = Object.fromEntries(config.clips.map((clip) => [clip, fs.readFileSync(path.join(dataDir, `${clip}.txt`), "utf8").trim()]));

  const wanted = options.providers ? options.providers.split(",").map((value) => value.trim()) : null;
  const selected = config.providers.filter((spec) => !wanted || wanted.some((name) => spec.id === name || spec.id.startsWith(`${name}/`) || spec.adapter === name));
  const active = [];
  const skipped = [];
  for (const spec of selected) {
    const { adapter, reason } = providers.resolve(spec, env);
    if (adapter) active.push({ spec, adapter });
    else skipped.push({ provider: spec.id, reason });
  }
  if (!active.length) throw new Error(`No provider can run: ${skipped.map((item) => `${item.provider} (${item.reason})`).join("; ")}`);

  const variations = options.variations ? options.variations.split(",") : config.variations;
  const clips = options.clips ? options.clips.split(",") : config.clips;
  const repeats = options.repeats ?? config.repeats;
  const warmupRounds = options.warmup ?? config.warmup;
  const runConfig = { ...config, repeats, warmup: warmupRounds };

  let outDir = options.resume;
  if (!outDir) {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-").replace(/-\d{3}Z$/, "Z");
    outDir = path.join(root, "results", `${stamp}_${config.language}${options.label ? `_${options.label}` : ""}`);
  }
  fs.mkdirSync(outDir, { recursive: true });
  const runId = path.basename(outDir);
  const files = {
    attempts: path.join(outDir, "attempts.jsonl"),
    events: path.join(outDir, "events.jsonl"),
    raw: path.join(outDir, "raw.jsonl"),
  };
  // On resume, failed attempts run again: drop their rows so each attempt is counted once.
  if (options.resume) {
    const failed = new Set(readJsonLines(files.attempts).filter((row) => row.error).map((row) => `${row.attempt}|${row.provider}`));
    if (failed.size) {
      for (const file of Object.values(files)) {
        const kept = readJsonLines(file).filter((row) => !failed.has(`${row.attempt}|${row.provider}`));
        fs.writeFileSync(file, kept.map((row) => JSON.stringify(row)).join("\n") + (kept.length ? "\n" : ""));
      }
      console.log(`Resuming: retrying ${failed.size} failed attempts.`);
    }
  }
  const done = new Set(readJsonLines(files.attempts).map((row) => `${row.attempt}|${row.provider}`));
  if (!options.resume) {
    fs.writeFileSync(path.join(outDir, "run.json"), JSON.stringify({
      run_id: runId, started: new Date().toISOString(), language: config.language,
      host: os.hostname(), platform: `${os.platform()} ${os.release()}`, node: process.version, git: gitCommit(root) || env.BENCH_GIT_COMMIT || null,
      site: env.BENCH_SITE || null, location: env.BENCH_LOCATION === "cloud" ? "cloud" : "local", variations, clips, repeats, warmup: warmupRounds, parallel: options.parallel ? Number(options.parallel) : null,
      stream: config.stream, audio: config.audio,
      providers: active.map(({ spec, adapter }) => ({ id: spec.id, model: spec.model, options: spec.options, rates: adapter.rates, note: spec.note })),
      skipped,
    }, null, 2) + "\n");
  }

  const rounds = warmupRounds + repeats;
  const total = rounds * variations.length * clips.length;
  let index = 0;
  for (let round = 0; round < rounds; round++) {
    for (const variation of variations) {
      for (const clip of clips) {
        index++;
        const attempt = `${variation}/${clip}/r${round}`;
        const pending = active.filter(({ spec }) => !done.has(`${attempt}|${spec.id}`));
        if (!pending.length) continue;
        const started = now();
        // --parallel N streams to N providers at once; the rest wait for the next pass of the same clip.
        const size = options.parallel ? Math.max(1, Number(options.parallel)) : pending.length;
        const rows = [];
        for (let start = 0; start < pending.length; start += size) {
          rows.push(...await runAttempt({
            config: runConfig, env, root, dataDir, timing, references, active: pending.slice(start, start + size), variation, clip, round,
            warmup: round < warmupRounds, runId, files,
          }));
        }
        const failures = rows.filter((row) => row.error).map((row) => `${row.provider}: ${row.error}`);
        console.log(`[${index}/${total}] ${attempt}${round < warmupRounds ? " (warm-up)" : ""} ` +
          `${rows.length - failures.length}/${rows.length} ok in ${((now() - started) / 1000).toFixed(1)} s`);
        for (const failure of failures) console.log(`    ${failure}`);
      }
    }
  }
  for (const item of skipped) console.log(`skipped ${item.provider}: ${item.reason}`);
  return outDir;
}

module.exports = { run };
