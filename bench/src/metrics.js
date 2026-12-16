"use strict";

// Checkpoint 1 metrics, computed from one attempt's timestamped events.
// All times are milliseconds from the moment the first audio chunk was sent.
const { distance, resolveReference } = require("../../public/demo-core.js");

const INVISIBLE = /[​-‍⁠﻿]/gu;

// NFC, remove zero-width joiners and spaces, lowercase Latin text, drop punctuation and symbols.
function normalize(text) {
  return (text || "").normalize("NFC").replace(INVISIBLE, "").toLowerCase().replace(/[\p{P}\p{S}]+/gu, " ");
}

function words(text) {
  return normalize(text).split(/\s+/u).filter(Boolean);
}

// Characters are Unicode code points after normalization, with spaces removed.
function characters(text) {
  return Array.from(normalize(text).replace(/\s+/gu, ""));
}

// The reference may list accepted spellings as {savings|சேவிங்ஸ்}; the one closest to the transcript is scored.
function cer(reference, hypothesis) {
  const expected = characters(resolveReference(reference, hypothesis || ""));
  if (!expected.length) return null;
  return distance(expected, characters(hypothesis)) / expected.length;
}

const MIN_PAUSE_SECONDS = 0.6;

function attemptMetrics({ events, timing, reference, audioEndMs, endOfStreamMs, transcript }) {
  const withText = events.filter((event) => event.text && event.text.trim());
  const finals = withText.filter((event) => event.kind === "final");
  const first = withText[0];
  const lastFinal = finals.at(-1);
  const speechStart = timing.speech_start_s === null ? null : timing.speech_start_s * 1000;
  const speechEnd = timing.speech_end_s === null ? null : timing.speech_end_s * 1000;

  const result = {
    first_text_ms: first ? round(first.t) : null,
    first_text_kind: first?.kind ?? null,
    first_final_ms: finals[0] ? round(finals[0].t) : null,
    last_final_ms: lastFinal ? round(lastFinal.t) : null,
    interim_count: withText.length - finals.length,
    final_count: finals.length,
    audio_end_ms: round(audioEndMs),
    end_of_stream_ms: round(endOfStreamMs),
    // Time-to-First-Text: first text of any kind after speech starts. Flagged when it was a final.
    ttft_ms: first && speechStart !== null ? round(first.t - speechStart) : null,
    // Turn-End Commit Latency: last final minus the end of speech. A last final that arrives before
    // speech ends means the provider never finalized the last turn, so there is no latency to report.
    commit_ms: lastFinal && speechEnd !== null && lastFinal.t >= speechEnd ? round(lastFinal.t - speechEnd) : null,
    final_turn_missed: speechEnd === null ? null : !lastFinal || lastFinal.t < speechEnd,
    // A final that arrived only after the runner closed the stream was forced, not endpointed.
    forced_final: lastFinal ? lastFinal.t > endOfStreamMs : null,
    pause_commit_ms: null,
    pauses_committed: 0,
    pauses_missed: 0,
    cer: null,
    phantom_words: null,
    phantom_partial_words: null,
  };

  // Commit latency at mid-call pauses: the first final after speech stops, before the next speech ends.
  const pauses = (timing.pauses || []).filter((pause) => pause.seconds >= MIN_PAUSE_SECONDS);
  const delays = [];
  for (const pause of pauses) {
    const start = pause.start * 1000;
    const next = timing.segments.find((segment) => segment.start >= pause.end);
    const limit = (next ? next.end : timing.speech_end_s) * 1000;
    const commit = finals.find((event) => event.t >= start && event.t <= limit);
    if (commit) delays.push(commit.t - start);
    else result.pauses_missed++;
  }
  result.pauses_committed = delays.length;
  if (delays.length) result.pause_commit_ms = round(delays.reduce((a, b) => a + b, 0) / delays.length);

  if (timing.silence) {
    result.phantom_words = words(transcript).length;
    result.phantom_partial_words = Math.max(0, ...withText.map((event) => words(event.text).length));
  } else {
    const value = cer(reference, transcript);
    result.cer = value === null ? null : Math.round(value * 10000) / 10000;
  }
  return result;
}

function round(value) {
  return value === null || value === undefined ? null : Math.round(value * 10) / 10;
}

module.exports = { normalize, words, characters, cer, attemptMetrics };
