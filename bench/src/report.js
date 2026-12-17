"use strict";

// Summarizes a run: every plan metric per provider, reported separately for each variation.
const fs = require("fs");
const path = require("path");
const { readJsonLines } = require("./jsonl");
const { cer } = require("./metrics");

// Reads a run's attempts and scores CER again against the current references in data/<lang>/,
// so a corrected reference or a new accepted spelling applies to runs that were already made.
function loadAttempts(dir) {
  const run = JSON.parse(fs.readFileSync(path.join(dir, "run.json"), "utf8"));
  const attempts = readJsonLines(path.join(dir, "attempts.jsonl"));
  const dataDir = path.join(__dirname, "..", "data", run.language);
  const references = new Map();
  for (const row of attempts) {
    if (row.error || row.cer === null || row.cer === undefined) continue;
    if (!references.has(row.clip)) {
      const file = path.join(dataDir, `${row.clip}.txt`);
      references.set(row.clip, fs.existsSync(file) ? fs.readFileSync(file, "utf8").trim() : null);
    }
    const reference = references.get(row.clip);
    const value = reference ? cer(reference, row.transcript || "") : null;
    if (value !== null) row.cer = Math.round(value * 10000) / 10000;
  }
  return { run, attempts };
}

function stats(values) {
  const list = values.filter((value) => typeof value === "number" && Number.isFinite(value)).sort((a, b) => a - b);
  if (!list.length) return { n: 0, mean: null, p50: null, p90: null };
  const at = (q) => list[Math.min(list.length - 1, Math.ceil(q * list.length) - 1)];
  return { n: list.length, mean: list.reduce((a, b) => a + b, 0) / list.length, p50: at(0.5), p90: at(0.9) };
}

function ratio(numerator, denominator) {
  return denominator ? numerator / denominator : null;
}

function summarize(attempts, extraction) {
  const scored = new Map(extraction.map((row) => [`${row.attempt}|${row.provider}`, row]));
  const groups = new Map();
  for (const row of attempts) {
    if (row.warmup) continue;
    const key = `${row.variation}|${row.provider}`;
    if (!groups.has(key)) groups.set(key, { variation: row.variation, provider: row.provider, rows: [] });
    groups.get(key).rows.push(row);
  }
  return [...groups.values()].map(({ variation, provider, rows }) => {
    const ok = rows.filter((row) => !row.error);
    const speech = ok.filter((row) => row.cer !== null && row.cer !== undefined);
    const silence = ok.filter((row) => row.phantom_words !== null && row.phantom_words !== undefined);
    const checks = ok.map((row) => scored.get(`${row.attempt}|${row.provider}`)).filter(Boolean);
    const speechChecks = checks.filter((check) => check.speech);
    const ttft = stats(speech.map((row) => row.ttft_ms));
    const commit = stats(speech.map((row) => row.commit_ms));
    const pause = stats(speech.map((row) => row.pause_commit_ms));
    return {
      variation, provider,
      attempts: rows.length,
      errors: rows.length - ok.length,
      // Attempts where audio queued on the runner for more than 100 ms: the network, not the provider, added delay.
      network_limited: ok.filter((row) => (row.send_backlog_max_ms ?? 0) > 100).length,
      ttft_mean_ms: ttft.mean, ttft_p50_ms: ttft.p50, ttft_p90_ms: ttft.p90,
      ttft_from_final: speech.filter((row) => row.first_text_kind === "final").length,
      commit_mean_ms: commit.mean, commit_p50_ms: commit.p50, commit_p90_ms: commit.p90,
      forced_finals: speech.filter((row) => row.forced_final).length,
      final_turns_missed: speech.filter((row) => row.final_turn_missed).length,
      pause_commit_mean_ms: pause.mean,
      pauses_missed: speech.reduce((sum, row) => sum + (row.pauses_missed || 0), 0),
      pauses_total: speech.reduce((sum, row) => sum + (row.pauses_missed || 0) + (row.pauses_committed || 0), 0),
      cer_mean: stats(speech.map((row) => row.cer)).mean,
      phantom_words_total: silence.length ? silence.reduce((sum, row) => sum + row.phantom_words, 0) : null,
      phantom_words_per_clip: silence.length ? silence.reduce((sum, row) => sum + row.phantom_words, 0) / silence.length : null,
      silence_clips: silence.length,
      entity_exact: ratio(speechChecks.reduce((s, c) => s + c.critical_correct, 0), speechChecks.reduce((s, c) => s + c.critical_total, 0)),
      intent_accuracy: ratio(speechChecks.filter((c) => c.intent_correct).length, speechChecks.length),
      slot_accuracy: ratio(speechChecks.reduce((s, c) => s + c.slots_correct, 0), speechChecks.reduce((s, c) => s + c.slots_total, 0)),
      silence_intent_none: ratio(checks.filter((c) => !c.speech && c.intent_correct).length, checks.filter((c) => !c.speech).length),
      scored_clips: checks.length,
    };
  });
}

const ms = (value) => (value === null || value === undefined ? "–" : `${Math.round(value)}`);
const pct = (value) => (value === null || value === undefined ? "–" : `${(value * 100).toFixed(1)}%`);
const num = (value, digits = 2) => (value === null || value === undefined ? "–" : value.toFixed(digits));

function table(headers, rows) {
  return [`| ${headers.join(" | ")} |`, `|${headers.map(() => "---").join("|")}|`, ...rows.map((row) => `| ${row.join(" | ")} |`)].join("\n");
}

function markdown(run, summary) {
  const variations = [...new Set(summary.map((row) => row.variation))];
  const sections = [
    `# STT benchmark: ${run.language} · ${run.run_id}`,
    "",
    `Host ${run.host} (${run.platform}), Node ${run.node}, git ${run.git || "unknown"}${run.site ? `, site ${run.site}` : ""}.`,
    `${run.repeats} repeats after ${run.warmup} warm-up round(s); ${run.stream.chunkMs} ms chunks in real time; ${run.stream.tailSeconds} s tail before end-of-stream; endpointing ${run.stream.endpointingMs} ms where configurable.`,
    "Latency is measured on the runner clock from the first audio chunk. TTFT = first text − speech start. Commit = last final − speech end.",
    "Net-limited = attempts where more than 100 ms of audio queued on the runner (their latency is not trustworthy). Forced = finals that only arrived after the runner closed the stream. Last turn missed = no final after speech ended (the last words were dropped or never finalized). Entity, intent and slot scores come from the locked extraction LLM.",
    run.skipped?.length ? `\nNot run: ${run.skipped.map((item) => `${item.provider} (${item.reason})`).join("; ")}.` : "",
  ];
  for (const variation of variations) {
    const rows = summary.filter((row) => row.variation === variation).sort((a, b) => (a.commit_mean_ms ?? Infinity) - (b.commit_mean_ms ?? Infinity));
    sections.push("", `## ${variation}`, "", table(
      ["Provider", "Runs", "Errors", "Net-limited", "TTFT mean / p50 / p90 ms", "Commit mean / p50 / p90 ms", "Forced", "Last turn missed", "Pause commit ms (missed)", "CER", "Phantom words", "Entity exact", "Intent", "Slots"],
      rows.map((row) => [
        row.provider, row.attempts, row.errors, row.network_limited,
        `${ms(row.ttft_mean_ms)} / ${ms(row.ttft_p50_ms)} / ${ms(row.ttft_p90_ms)}${row.ttft_from_final ? ` (${row.ttft_from_final} from final)` : ""}`,
        `${ms(row.commit_mean_ms)} / ${ms(row.commit_p50_ms)} / ${ms(row.commit_p90_ms)}`,
        row.forced_finals, row.final_turns_missed,
        `${ms(row.pause_commit_mean_ms)} (${row.pauses_missed}/${row.pauses_total})`,
        num(row.cer_mean, 3),
        row.phantom_words_total === null ? "–" : `${row.phantom_words_total} in ${row.silence_clips}`,
        pct(row.entity_exact), pct(row.intent_accuracy), pct(row.slot_accuracy),
      ])));
  }
  const base = new Map(summary.filter((row) => row.variation === "original").map((row) => [row.provider, row]));
  const degraded = summary.filter((row) => row.variation !== "original" && base.has(row.provider));
  if (degraded.length) {
    const delta = (a, b, format) => (a === null || b === null || a === undefined || b === undefined ? "–" : format(a - b));
    sections.push("", "## Degradation vs original", "", table(
      ["Provider", "Variation", "Δ CER", "Δ commit mean ms", "Δ TTFT mean ms", "Δ entity exact", "Δ phantom words"],
      degraded.sort((a, b) => a.provider.localeCompare(b.provider) || a.variation.localeCompare(b.variation)).map((row) => {
        const original = base.get(row.provider);
        return [row.provider, row.variation,
          delta(row.cer_mean, original.cer_mean, (v) => (v >= 0 ? "+" : "") + v.toFixed(3)),
          delta(row.commit_mean_ms, original.commit_mean_ms, (v) => (v >= 0 ? "+" : "") + Math.round(v)),
          delta(row.ttft_mean_ms, original.ttft_mean_ms, (v) => (v >= 0 ? "+" : "") + Math.round(v)),
          delta(row.entity_exact, original.entity_exact, (v) => `${v >= 0 ? "+" : ""}${(v * 100).toFixed(1)} pts`),
          delta(row.phantom_words_total, original.phantom_words_total, (v) => (v >= 0 ? "+" : "") + v)];
      })));
  }
  return sections.join("\n") + "\n";
}

function csv(rows, columns) {
  const cell = (value) => {
    if (value === null || value === undefined) return "";
    const text = typeof value === "object" ? JSON.stringify(value) : String(value);
    return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  return [columns.join(","), ...rows.map((row) => columns.map((column) => cell(row[column])).join(","))].join("\n") + "\n";
}

const attemptColumns = ["run_id", "attempt", "language", "clip", "variation", "round", "warmup", "repeat", "provider", "model",
  "sample_rate", "chunk_ms", "connect_ms", "send_backlog_max_ms", "error", "drain", "first_text_ms", "first_text_kind", "first_final_ms", "last_final_ms",
  "interim_count", "final_count", "audio_end_ms", "end_of_stream_ms", "ttft_ms", "commit_ms", "forced_final", "final_turn_missed", "pause_commit_ms",
  "pauses_committed", "pauses_missed", "cer", "phantom_words", "phantom_partial_words", "intent_correct", "slots_correct",
  "slots_total", "critical_correct", "critical_total", "transcript"];

function report(dir) {
  const { run, attempts } = loadAttempts(dir);
  const extraction = readJsonLines(path.join(dir, "extraction.jsonl"));
  const summary = summarize(attempts, extraction);
  const scored = new Map(extraction.map((row) => [`${row.attempt}|${row.provider}`, row]));
  const joined = attempts.map((row) => ({ ...row, ...(scored.get(`${row.attempt}|${row.provider}`) ? (({ intent_correct, slots_correct, slots_total, critical_correct, critical_total }) =>
    ({ intent_correct, slots_correct, slots_total, critical_correct, critical_total }))(scored.get(`${row.attempt}|${row.provider}`)) : {}) }));
  fs.writeFileSync(path.join(dir, "attempts.csv"), csv(joined, attemptColumns));
  fs.writeFileSync(path.join(dir, "summary.csv"), csv(summary, Object.keys(summary[0] || {})));
  const text = markdown(run, summary);
  fs.writeFileSync(path.join(dir, "summary.md"), text);
  return { summary, text, extracted: extraction.length };
}

module.exports = { report, summarize, stats, loadAttempts };
