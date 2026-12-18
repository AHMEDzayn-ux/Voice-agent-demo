"use strict";

// Offline tests: no network, no API keys, no ffmpeg.
const test = require("node:test");
const assert = require("node:assert/strict");
const { normalize, characters, cer, attemptMetrics } = require("../src/metrics");
const { canonical, score } = require("../src/extract");
const { speechSegments, pauses } = require("../src/speech-timing");
const { chooseRate } = require("../src/audio");
const { loopNoise } = require("../src/prepare");
const { summarize, loadAttempts } = require("../src/report");
const config = require("../config/ta.json");

test("normalization applies NFC, removes zero-width joiners and ignores punctuation and spaces", () => {
  assert.equal(normalize("Branch, timing!"), "branch  timing ");
  assert.deepEqual(characters("க்‍ஷ"), characters("க்ஷ"));
  assert.equal(cer("ஓகே ஆமாம்.", "ஓகே, ஆமாம்"), 0);
  assert.equal(cer("", "anything"), null);
});

test("CER counts substituted, deleted and inserted code points against the reference", () => {
  assert.equal(cer("abcd", "abxd"), 0.25);
  assert.equal(cer("abcd", "abc"), 0.25);
  assert.equal(cer("abcd", "abcde"), 0.25);
});

const timing = {
  silence: false, speech_start_s: 1, speech_end_s: 5,
  segments: [{ start: 1, end: 2 }, { start: 3, end: 5 }],
  pauses: [{ start: 2, end: 3, seconds: 1 }],
};

test("latency metrics follow the plan's formulas on the runner clock", () => {
  const events = [
    { t: 1300, kind: "partial", text: "hello" },
    { t: 2450, kind: "final", text: "hello there" },
    { t: 4000, kind: "partial", text: "again" },
    { t: 5600, kind: "final", text: "again" },
  ];
  const result = attemptMetrics({ events, timing, reference: "hello there again", audioEndMs: 8000, endOfStreamMs: 8000, transcript: "hello there again" });
  assert.equal(result.ttft_ms, 300);
  assert.equal(result.first_text_kind, "partial");
  assert.equal(result.commit_ms, 600);
  assert.equal(result.forced_final, false);
  assert.equal(result.pause_commit_ms, 450);
  assert.equal(result.pauses_committed, 1);
  assert.equal(result.cer, 0);
});

test("a final that only arrives after end-of-stream is flagged as forced, and a missed pause is counted", () => {
  const events = [{ t: 9000, kind: "final", text: "hello there again" }];
  const result = attemptMetrics({ events, timing, reference: "hello there again", audioEndMs: 8000, endOfStreamMs: 8000, transcript: "hello there again" });
  assert.equal(result.forced_final, true);
  assert.equal(result.first_text_kind, "final");
  assert.equal(result.pauses_missed, 1);
});

test("a last final before speech ends means the last turn was missed, not a negative latency", () => {
  const events = [{ t: 2450, kind: "final", text: "hello there" }];
  const result = attemptMetrics({ events, timing, reference: "hello there again", audioEndMs: 8000, endOfStreamMs: 8000, transcript: "hello there" });
  assert.equal(result.commit_ms, null);
  assert.equal(result.final_turn_missed, true);
});

test("silence clips count phantom words in finals and the largest partial separately", () => {
  const silent = { silence: true, speech_start_s: null, speech_end_s: null, segments: [], pauses: [] };
  const events = [{ t: 500, kind: "partial", text: "um uh hmm" }, { t: 900, kind: "final", text: "uh" }];
  const result = attemptMetrics({ events, timing: silent, reference: "", audioEndMs: 18000, endOfStreamMs: 18000, transcript: "uh" });
  assert.equal(result.phantom_words, 1);
  assert.equal(result.phantom_partial_words, 3);
  assert.equal(result.ttft_ms, null);
  assert.equal(result.cer, null);
});

test("slot values are compared in canonical form", () => {
  assert.equal(canonical("digits", "077-224 568"), "077224568");
  assert.equal(canonical("id", "txn-90045"), "TXN90045");
  assert.equal(canonical("number", "4,75,000"), 475000);
  assert.equal(canonical("time", "10.30"), "10:30");
  assert.equal(canonical("text", "  Suresh  Kumar. "), "suresh kumar");
  assert.equal(canonical("boolean", "true"), true);
});

test("scoring uses exact intent sets, all expected slots and the critical subset", () => {
  const labels = { intents: ["b", "a"], slots: { amount: 475000, transfer_time: "10:30", beneficiary_name: "Suresh Kumar" }, critical: ["amount", "transfer_time"] };
  const output = { intents: ["a", "b"], slots: { amount: "475,000", transfer_time: "10:30", beneficiary_name: "Ramesh" } };
  const result = score(config, labels, output);
  assert.equal(result.intent_correct, true);
  assert.equal(result.slots_correct, 2);
  assert.equal(result.critical_correct, 2);
  assert.equal(score(config, labels, { intents: ["a"], slots: {} }).intent_correct, false);
});

test("speech detection ignores an isolated click and bridges short gaps", () => {
  const rate = 16000;
  const samples = new Int16Array(rate * 3);
  for (let i = 0; i < 320; i++) samples[i] = 12000; // 20 ms click at the start
  for (let i = rate; i < rate * 2; i++) samples[i] = Math.round(8000 * Math.sin(i / 5));
  const { segments } = speechSegments(samples, rate);
  assert.equal(segments.length, 1);
  assert.equal(segments[0].start, 1);
  assert.equal(segments[0].end, 2);
  assert.deepEqual(pauses([{ start: 0, end: 1 }, { start: 1.2, end: 2 }, { start: 3, end: 4 }]), [{ start: 2, end: 3, seconds: 1 }]);
});

test("each provider gets the clip's own rate when it accepts it, otherwise the next rate up", () => {
  assert.equal(chooseRate(8000, [8000, 16000]), 8000);
  assert.equal(chooseRate(8000, [16000]), 16000);
  assert.equal(chooseRate(16000, [8000, 16000]), 16000);
  assert.equal(chooseRate(48000, [8000, 16000]), 16000);
});

test("the noise bed loops to any length without gaps", () => {
  const noise = Float64Array.from({ length: 100 }, () => 0.5);
  const looped = loopNoise(noise, 350, 10);
  assert.equal(looped.length, 350);
  assert.ok(looped.every((value) => value > 0.4 && value < 0.6));
});

test("the summary excludes warm-up rounds and flags network-limited attempts", () => {
  const base = { variation: "original", provider: "x/y", cer: 0.1, ttft_ms: 300, commit_ms: 500, pauses_missed: 0, pauses_committed: 1, first_text_kind: "partial" };
  const attempts = [
    { ...base, attempt: "original/tr1/r0", warmup: true, commit_ms: 9999 },
    { ...base, attempt: "original/tr1/r1", warmup: false, send_backlog_max_ms: 20 },
    { ...base, attempt: "original/tr1/r2", warmup: false, commit_ms: 700, send_backlog_max_ms: 400 },
  ];
  const extraction = [
    { attempt: "original/tr1/r1", provider: "x/y", speech: true, intent_correct: true, slots_correct: 2, slots_total: 3, critical_correct: 1, critical_total: 1 },
  ];
  const [row] = summarize(attempts, extraction);
  assert.equal(row.attempts, 2);
  assert.equal(row.commit_mean_ms, 600);
  assert.equal(row.network_limited, 1);
  assert.equal(row.slot_accuracy, 2 / 3);
  assert.equal(row.entity_exact, 1);
});

test("accepted spellings: either script or digits score as correct, per word", () => {
  const { cer } = require("../src/metrics.js");
  const { resolveReference, primaryReference } = require("../../public/demo-core.js");
  const reference = "என்ர {savings|சேவிங்ஸ்} {account|அக்கவுண்ட்} {number|நம்பர்} {பூஜ்ஜியம் ஏழு|07}.";
  assert.equal(cer(reference, "என்ர savings account number 07"), 0);
  assert.equal(cer(reference, "என்ர சேவிங்ஸ் அக்கவுண்ட் நம்பர் பூஜ்ஜியம் ஏழு"), 0);
  assert.equal(cer(reference, "என்ர savings அக்கவுண்ட் number 0 7"), 0);
  assert.equal(resolveReference(reference, "என்ர savings அக்கவுண்ட் number 07"), "என்ர savings அக்கவுண்ட் number 07.");
  assert.equal(primaryReference(reference), "என்ர savings account number பூஜ்ஜியம் ஏழு.");
  assert.ok(cer(reference, "என்ர savings account number 08") > 0);
  assert.equal(resolveReference("no lists here", "x"), "no lists here");
});

test("benchmark server needs its token and validates runs", async (t) => {
  const { serve } = require("../src/worker");
  assert.throws(() => serve({ port: 0, env: { BENCH_WORKER_TOKEN: "short" } }), /at least 24/);
  const token = "example-worker-token-0123456789";
  const server = serve({ port: 0, env: { BENCH_WORKER_TOKEN: token, BENCH_LOCATION: "cloud" } });
  t.after(() => server.close());
  await new Promise((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const auth = { Authorization: `Bearer ${token}` };
  assert.equal((await fetch(`${base}/health`)).status, 200);
  assert.equal((await fetch(`${base}/status`)).status, 401);
  assert.equal((await fetch(`${base}/status`, { headers: { Authorization: `Bearer ${token}x` } })).status, 401);
  const status = await fetch(`${base}/status`, { headers: auth });
  assert.equal((await status.json()).state, "idle");
  const bad = await fetch(`${base}/run`, { method: "POST", headers: auth, body: JSON.stringify({ language: "xx", mode: "quick" }) });
  assert.equal(bad.status, 400);
  const results = await fetch(`${base}/results`, { headers: auth });
  assert.equal(typeof (await results.json()), "object");
});

test("numbers are scored per spoken chunk, so digits, words and a mix of both all count as correct", () => {
  const reference = "{zero|0} {zero|0}, {seventy-seven|77}, {forty-eight|48}.";
  assert.equal(cer(reference, "0077 48"), 0);
  assert.equal(cer(reference, "zero zero seventy seven forty eight"), 0);
  assert.equal(cer(reference, "0077, forty-eight"), 0);
  assert.ok(cer(reference, "0077 49") > 0);
});

test("report scores CER again against the current reference, not the value saved at run time", () => {
  const fs = require("fs");
  const os = require("os");
  const path = require("path");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bench-rescore-"));
  fs.writeFileSync(path.join(dir, "run.json"), JSON.stringify({ language: "en" }));
  const rows = [
    { clip: "tr4", error: null, cer: 0.9, transcript: fs.readFileSync(path.join(__dirname, "..", "data", "en", "tr4.txt"), "utf8").replace(/\{([^|}]*)[^}]*\}/g, "$1") },
    { clip: "tr5", error: null, cer: null, phantom_words: 0, transcript: "" },
  ];
  fs.writeFileSync(path.join(dir, "attempts.jsonl"), rows.map((row) => JSON.stringify(row)).join("\n") + "\n");
  const { attempts } = loadAttempts(dir);
  assert.equal(attempts[0].cer, 0);
  assert.equal(attempts[1].cer, null);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("resume filtering keeps the other rows and reads the file one line at a time", async () => {
  const fs = require("fs");
  const os = require("os");
  const path = require("path");
  const { filterJsonLines, readJsonLines } = require("../src/jsonl");
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "bench-filter-")), "raw.jsonl");
  fs.writeFileSync(file, [{ attempt: "a", provider: "x" }, { attempt: "b", provider: "x" }, { attempt: "a", provider: "y" }].map((row) => JSON.stringify(row)).join("\n") + "\n");
  await filterJsonLines(file, (row) => !(row.attempt === "a" && row.provider === "x"));
  assert.deepEqual(readJsonLines(file), [{ attempt: "b", provider: "x" }, { attempt: "a", provider: "y" }]);
  fs.rmSync(path.dirname(file), { recursive: true, force: true });
});
