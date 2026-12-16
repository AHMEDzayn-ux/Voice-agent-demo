"use strict";

// Builds the three acoustic variations of every clip and records the speech timing.
//   original         16 kHz mono PCM
//   telephony        8 kHz: 300-3400 Hz band limit, AMR-NB 12.2 kbps (mobile leg), G.711 mu-law (carrier to agent)
//   telephony_noise  office noise mixed at the caller's microphone, then the same telephony chain
// Every file ends with the same silent (or noisy) tail so providers can finish the last turn.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { readWav, writeWav, toFloat, toInt16 } = require("./wav");
const { ffmpeg, variantFile } = require("./audio");
const { speechSegments, pauses } = require("./speech-timing");

const BASE_RATE = 16000;
const PHONE_RATE = 8000;

function rms(values, ranges) {
  let power = 0;
  let count = 0;
  for (const [start, end] of ranges) {
    for (let i = start; i < end; i++) {
      power += values[i] ** 2;
      count++;
    }
  }
  return count ? Math.sqrt(power / count) : 0;
}

// Loops the noise bed to the requested length with short crossfades at the joins.
function loopNoise(noise, length, fadeSamples) {
  const output = new Float64Array(length);
  let position = 0;
  while (position < length) {
    for (let i = 0; i < noise.length && position + i < length; i++) {
      const fadeIn = position > 0 && i < fadeSamples ? i / fadeSamples : 1;
      output[position + i] = output[position + i] * (1 - fadeIn) + noise[i] * fadeIn;
    }
    position += noise.length - fadeSamples;
  }
  return output;
}

function telephony(input, output, settings, scratch) {
  const amr = path.join(scratch, "leg.amr");
  const g711 = path.join(scratch, "carrier.wav");
  const filter = `highpass=f=${settings.highpassHz},lowpass=f=${settings.lowpassHz}`;
  ffmpeg(["-i", input, "-af", filter, "-ar", String(PHONE_RATE), "-ac", "1", "-c:a", "libopencore_amrnb", "-b:a", settings.amrBitrate, amr]);
  ffmpeg(["-i", amr, "-ar", String(PHONE_RATE), "-ac", "1", "-c:a", settings.g711, g711]);
  ffmpeg(["-i", g711, "-ar", String(PHONE_RATE), "-ac", "1", "-c:a", "pcm_s16le", output]);
}

// Finds the delay the codec chain adds, by cross-correlating against the clean clip.
function codecDelay(reference, processed, sampleRate, segments) {
  if (!segments.length) return 0;
  const start = Math.floor(segments[0].start * sampleRate);
  const length = Math.min(sampleRate * 3, reference.length - start);
  const maxLag = Math.floor(sampleRate * 0.06);
  let best = 0;
  let bestScore = -Infinity;
  for (let lag = -maxLag; lag <= maxLag; lag++) {
    let score = 0;
    for (let i = 0; i < length; i += 2) {
      const j = start + i + lag;
      if (j >= 0 && j < processed.length) score += reference[start + i] * processed[j];
    }
    if (score > bestScore) {
      bestScore = score;
      best = lag;
    }
  }
  return best;
}

function shift(samples, lag) {
  if (!lag) return samples;
  const output = new Int16Array(samples.length);
  for (let i = 0; i < output.length; i++) {
    const j = i + lag;
    output[i] = j >= 0 && j < samples.length ? samples[j] : 0;
  }
  return output;
}

function prepare(config, root) {
  const dataDir = path.join(root, config.data);
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "stt-bench-"));
  const tailSamples = Math.round(config.stream.tailSeconds * BASE_RATE);
  const noiseFile = path.join(root, config.audio.noise);
  const noiseBed = readWav(noiseFile);
  if (noiseBed.sampleRate !== BASE_RATE) throw new Error(`${noiseFile} must be ${BASE_RATE} Hz.`);
  const noise = toFloat(noiseBed.samples);
  for (const variation of config.variations) fs.mkdirSync(path.join(dataDir, "audio", variation), { recursive: true });

  const clips = config.clips.map((id) => {
    const labels = JSON.parse(fs.readFileSync(path.join(dataDir, `${id}.json`), "utf8"));
    const source = fs.readdirSync(path.join(dataDir, "source")).find((name) => path.parse(name).name === id);
    if (!source) throw new Error(`No source recording for ${id} in ${path.join(dataDir, "source")}.`);
    const base = path.join(scratch, `${id}.wav`);
    ffmpeg(["-i", path.join(dataDir, "source", source), "-vn", "-ac", "1", "-ar", String(BASE_RATE), "-af", "aresample=resampler=soxr", "-c:a", "pcm_s16le", base]);
    const { samples } = readWav(base);
    const detected = speechSegments(samples, BASE_RATE);
    // A silence clip has no speech by definition; keep what the detector heard as a warning only.
    const segments = labels.silence ? [] : detected.segments;
    return { id, labels, samples, detected, segments };
  });

  // Noise gain per speech clip gives the target SNR over speech; the silence clip uses the mean gain.
  const snr = 10 ** (config.audio.snrDb / 20);
  const noiseRms = Math.sqrt(noise.reduce((sum, value) => sum + value * value, 0) / noise.length);
  for (const clip of clips) {
    if (!clip.segments.length) continue;
    const ranges = clip.segments.map(({ start, end }) => [Math.floor(start * BASE_RATE), Math.ceil(end * BASE_RATE)]);
    clip.noiseGain = rms(toFloat(clip.samples), ranges) / snr / noiseRms;
  }
  const gains = clips.filter((clip) => clip.noiseGain).map((clip) => clip.noiseGain);
  const meanGain = gains.reduce((a, b) => a + b, 0) / gains.length;

  const timing = {};
  for (const clip of clips) {
    const withTail = new Int16Array(clip.samples.length + tailSamples);
    withTail.set(clip.samples);
    const cleanFile = variantFile(dataDir, "original", clip.id);
    writeWav(cleanFile, BASE_RATE, withTail);

    const gain = clip.noiseGain ?? meanGain;
    const bed = loopNoise(noise, withTail.length, Math.round(0.25 * BASE_RATE));
    const clean = toFloat(withTail);
    const noisy = toInt16(clean.map((value, i) => value + bed[i] * gain));
    const noisyFile = path.join(scratch, `${clip.id}-noisy.wav`);
    writeWav(noisyFile, BASE_RATE, noisy);

    const reference = path.join(scratch, `${clip.id}-8k.wav`);
    ffmpeg(["-i", cleanFile, "-ar", String(PHONE_RATE), "-af", "aresample=resampler=soxr", "-c:a", "pcm_s16le", reference]);
    const referenceSamples = toFloat(readWav(reference).samples);
    const delays = {};
    for (const [variation, input] of [["telephony", cleanFile], ["telephony_noise", noisyFile]]) {
      const output = variantFile(dataDir, variation, clip.id);
      telephony(input, output, config.audio.telephony, scratch);
      const phone = readWav(output).samples;
      // Align the codec output with the original so one set of timings holds for every variation.
      const lag = codecDelay(referenceSamples, toFloat(phone), PHONE_RATE, clip.segments);
      const aligned = shift(phone, lag);
      const exact = new Int16Array(Math.round(withTail.length * PHONE_RATE / BASE_RATE));
      exact.set(aligned.subarray(0, exact.length));
      writeWav(output, PHONE_RATE, exact);
      delays[variation] = Math.round((lag / PHONE_RATE) * 1000 * 10) / 10;
    }

    const speechDuration = clip.samples.length / BASE_RATE;
    timing[clip.id] = {
      silence: Boolean(clip.labels.silence),
      duration_s: Math.round(speechDuration * 1000) / 1000,
      tail_s: config.stream.tailSeconds,
      speech_start_s: clip.segments[0]?.start ?? null,
      speech_end_s: clip.segments.at(-1)?.end ?? null,
      segments: clip.segments,
      pauses: pauses(clip.segments),
      detector: { threshold_db: clip.detected.thresholdDb, noise_floor_db: clip.detected.noiseFloorDb, peak_db: clip.detected.peakDb },
      ...(clip.labels.silence && clip.detected.segments.length ? { detector_heard: clip.detected.segments } : {}),
      noise_gain: Math.round(gain * 10000) / 10000,
      codec_delay_ms: delays,
    };
  }
  fs.writeFileSync(path.join(dataDir, "timing.json"), JSON.stringify(timing, null, 2) + "\n");
  fs.rmSync(scratch, { recursive: true, force: true });
  return timing;
}

module.exports = { prepare, loopNoise };
