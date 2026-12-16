"use strict";

const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const ffmpegBinary = process.env.FFMPEG || "ffmpeg";

function ffmpeg(args) {
  execFileSync(ffmpegBinary, ["-hide_banner", "-loglevel", "error", "-y", ...args], { stdio: ["ignore", "ignore", "pipe"] });
}

function variantFile(dataDir, variation, clip) {
  return path.join(dataDir, "audio", variation, `${clip}.wav`);
}

// Returns the clip at the requested sample rate. Copies at other rates are cached next to it.
function atRate(file, nativeRate, rate) {
  if (rate === nativeRate) return file;
  const cached = file.replace(/\.wav$/, `.${rate}.wav`);
  if (!fs.existsSync(cached) || fs.statSync(cached).mtimeMs < fs.statSync(file).mtimeMs) {
    ffmpeg(["-i", file, "-af", "aresample=resampler=soxr", "-ar", String(rate), "-ac", "1", "-c:a", "pcm_s16le", cached]);
  }
  return cached;
}

// Picks the rate to send: the clip's own rate when the provider accepts it, otherwise the
// lowest accepted rate above it, otherwise the highest accepted rate.
function chooseRate(nativeRate, accepted) {
  if (accepted.includes(nativeRate)) return nativeRate;
  const higher = accepted.filter((rate) => rate > nativeRate).sort((a, b) => a - b);
  return higher[0] ?? Math.max(...accepted);
}

module.exports = { ffmpeg, variantFile, atRate, chooseRate };
