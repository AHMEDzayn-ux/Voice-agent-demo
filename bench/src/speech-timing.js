"use strict";

// Finds speech segments in a clean recording from short-term energy.
// The segment boundaries are the ground truth for speech start, speech end and pauses.
const FRAME_SECONDS = 0.02;

function frameLevels(samples, sampleRate) {
  const size = Math.round(sampleRate * FRAME_SECONDS);
  const levels = [];
  for (let start = 0; start + size <= samples.length; start += size) {
    let power = 0;
    for (let i = start; i < start + size; i++) power += (samples[i] / 32768) ** 2;
    levels.push(10 * Math.log10(power / size + 1e-12));
  }
  return levels;
}

function percentile(values, fraction) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(fraction * sorted.length))];
}

function speechSegments(samples, sampleRate, { marginDb = 15, floorDb = -55, bridgeSeconds = 0.3, minSeconds = 0.12, clickSeconds = 0.06 } = {}) {
  const levels = frameLevels(samples, sampleRate);
  if (!levels.length) return { segments: [], thresholdDb: null, noiseFloorDb: null };
  const noiseFloorDb = percentile(levels, 0.1);
  const peakDb = percentile(levels, 0.99);
  // A recording without speech has a narrow level range; keep its threshold above the room tone.
  const thresholdDb = Math.max(floorDb, noiseFloorDb + marginDb);
  // Contiguous runs of loud frames.
  const runs = [];
  levels.forEach((level, index) => {
    if (level < thresholdDb) return;
    const time = index * FRAME_SECONDS;
    const last = runs.at(-1);
    if (last && Math.abs(last.end - time) < 1e-9) last.end = time + FRAME_SECONDS;
    else runs.push({ start: time, end: time + FRAME_SECONDS });
  });
  // Drop clicks: very short runs with no other loud run close to them.
  const isolation = 0.1;
  const kept = runs.filter((run, i) => run.end - run.start >= clickSeconds ||
    (i > 0 && run.start - runs[i - 1].end <= isolation) || (i + 1 < runs.length && runs[i + 1].start - run.end <= isolation));
  const segments = [];
  for (const run of kept) {
    const open = segments.at(-1);
    if (open && run.start - open.end <= bridgeSeconds) open.end = run.end;
    else segments.push({ ...run });
  }
  const result = segments
    .filter((segment) => segment.end - segment.start >= minSeconds)
    .map((segment) => ({ start: round(segment.start), end: round(segment.end) }));
  return { segments: result, thresholdDb: round(thresholdDb), noiseFloorDb: round(noiseFloorDb), peakDb: round(peakDb) };
}

function pauses(segments, minimumSeconds = 0.5) {
  const found = [];
  for (let i = 1; i < segments.length; i++) {
    const gap = segments[i].start - segments[i - 1].end;
    if (gap >= minimumSeconds) found.push({ start: segments[i - 1].end, end: segments[i].start, seconds: round(gap) });
  }
  return found;
}

function round(value) {
  return Math.round(value * 1000) / 1000;
}

module.exports = { speechSegments, pauses, frameLevels };
