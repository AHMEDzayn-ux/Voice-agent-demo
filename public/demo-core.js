"use strict";

((root, create) => {
  const core = create();
  if (typeof module === "object" && module.exports) module.exports = core;
  else root.BenchmarkCore = core;
})(globalThis, () => {
  const segmenter = typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter("si", { granularity: "grapheme" })
    : null;

  function elapsed(seconds) {
    const tenths = Math.floor(Math.max(0, seconds) * 10);
    return `${Math.floor(tenths / 600)}:${String(Math.floor(tenths / 10) % 60).padStart(2, "0")}.${tenths % 10}`;
  }

  function normalizedWords(text) {
    const result = text.normalize("NFC").toLowerCase().replace(/\p{P}+/gu, " ").trim();
    return result ? result.split(/\s+/u) : [];
  }

  function characters(words) {
    const text = words.join("");
    return segmenter ? Array.from(segmenter.segment(text), ({ segment }) => segment) : Array.from(text);
  }

  function distance(expected, actual) {
    let previous = Array.from({ length: actual.length + 1 }, (_, i) => i);
    let current = new Uint32Array(actual.length + 1);
    for (let i = 0; i < expected.length; i++) {
      current[0] = i + 1;
      for (let j = 0; j < actual.length; j++) {
        current[j + 1] = Math.min(
          current[j] + 1, previous[j + 1] + 1, previous[j] + Number(expected[i] !== actual[j])
        );
      }
      [previous, current] = [current, previous];
    }
    return previous[actual.length];
  }

  // A reference may list accepted spellings of one stretch of speech as {savings|சேவிங்ஸ்}: a code-switched word
  // in either script, or a number in words or digits. resolveReference keeps, for each list, the spelling that
  // best matches the transcript, so a model is not penalized for the script or number style it writes in.
  const alternativeGroup = /\{([^{}]*)\}/gu;

  function primaryReference(reference) {
    return (reference || "").replace(alternativeGroup, (_, options) => options.split("|")[0]);
  }

  function resolveReference(reference, output) {
    if (!reference || !/\{[^{}]*\}/u.test(reference)) return reference;
    const key = (text) => Array.from(text.normalize("NFC").replace(/[\u200B-\u200D\u2060\uFEFF]/gu, "").toLowerCase()
      .replace(/[\p{P}\p{S}\s]+/gu, ""));
    const segments = [];
    let last = 0;
    for (const match of reference.matchAll(alternativeGroup)) {
      if (match.index > last) segments.push([reference.slice(last, match.index)]);
      segments.push(match[1].split("|"));
      last = match.index + match[0].length;
    }
    if (last < reference.length) segments.push([reference.slice(last)]);
    const actual = key(output || "");
    const width = actual.length + 1;
    let row = Int32Array.from({ length: width }, (_, j) => j);
    // Edit-distance rows through each spelling; the row after a list is the best of its spellings.
    const traces = segments.map((options) => {
      const paths = options.map((option) => {
        const expected = key(option);
        const rows = [row];
        for (const letter of expected) {
          const previous = rows.at(-1);
          const next = new Int32Array(width);
          next[0] = previous[0] + 1;
          for (let j = 1; j < width; j++) {
            next[j] = Math.min(next[j - 1] + 1, previous[j] + 1, previous[j - 1] + Number(letter !== actual[j - 1]));
          }
          rows.push(next);
        }
        return { expected, rows };
      });
      const best = new Int32Array(width);
      const choice = new Uint16Array(width);
      for (let j = 0; j < width; j++) {
        best[j] = paths[0].rows.at(-1)[j];
        for (let k = 1; k < paths.length; k++) {
          const value = paths[k].rows.at(-1)[j];
          if (value < best[j]) [best[j], choice[j]] = [value, k];
        }
      }
      row = best;
      return { options, paths, choice };
    });
    // Walk back along the cheapest alignment to see which spelling each list used.
    const chosen = [];
    let j = actual.length;
    for (const { options, paths, choice } of traces.reverse()) {
      const k = choice[j];
      chosen.push(options[k]);
      const { expected, rows } = paths[k];
      let i = expected.length;
      while (i > 0) {
        const cell = rows[i][j];
        if (j > 0 && cell === rows[i - 1][j - 1] + Number(expected[i - 1] !== actual[j - 1])) { i--; j--; }
        else if (cell === rows[i - 1][j] + 1) i--;
        else j--;
      }
    }
    return chosen.reverse().join("");
  }

  function score(reference, output) {
    reference = resolveReference(reference, output);
    const words = normalizedWords(reference);
    const observed = normalizedWords(output);
    const letters = characters(words);
    if (!words.length || !letters.length) return null;
    return {
      wer: distance(words, observed) / words.length,
      cer: distance(letters, characters(observed)) / letters.length,
    };
  }

  function diffWords(reference, output) {
    reference = resolveReference(reference, output);
    const tokenize = (text) => [...text.matchAll(/[^\s\p{P}]+/gu)].map((match) => ({
      text: match[0], start: match.index, normalized: match[0].normalize("NFC").toLowerCase(),
    }));
    const expected = tokenize(reference);
    const actual = tokenize(output);
    const width = actual.length + 1;
    const size = (expected.length + 1) * width;
    if (!expected.length || size > 4000000) return [{ text: output }];
    const edits = new Uint32Array(size);
    for (let j = 0; j < width; j++) edits[j] = j;
    for (let i = 1; i <= expected.length; i++) {
      const row = i * width;
      edits[row] = i;
      for (let j = 1; j < width; j++) {
        const position = row + j;
        const change = Number(expected[i - 1].normalized !== actual[j - 1].normalized);
        edits[position] = Math.min(
          edits[position - width - 1] + change, edits[position - 1] + 1, edits[position - width] + 1,
        );
      }
    }
    const alignment = [];
    const commonPrefix = (left = "", right = "") => {
      let length = 0;
      while (length < left.length && left[length] === right[length]) length++;
      return length;
    };
    let i = expected.length;
    let j = actual.length;
    while (i || j) {
      const position = i * width + j;
      const before = expected[i - 1]?.normalized;
      const after = actual[j - 1]?.normalized;
      const exact = before === after;
      const diagonal = i && j && edits[position] === edits[position - width - 1] + Number(!exact);
      const omit = i && edits[position] === edits[position - width] + 1;
      const add = j && edits[position] === edits[position - 1] + 1;
      // Prefer the closer spelling when equally good word alignments disagree.
      const prefix = commonPrefix(before, after);
      const preferOmit = omit && commonPrefix(expected[i - 2]?.normalized, after) > prefix;
      const preferAdd = add && commonPrefix(before, actual[j - 2]?.normalized) > prefix;
      if (diagonal && (exact || !preferOmit && !preferAdd)) {
        const token = actual[--j];
        const target = expected[--i].text;
        alignment.push(exact ? token : { ...token, kind: "changed", target });
      } else if (add && !preferOmit) {
        alignment.push({ ...actual[--j], kind: "extra" });
      } else {
        alignment.push({ text: expected[--i].text, kind: "missing" });
      }
    }
    const pieces = [];
    let end = 0;
    const plain = (text) => {
      if (!text) return;
      const previous = pieces.at(-1);
      if (previous && !previous.kind) previous.text += text;
      else pieces.push({ text });
    };
    for (const piece of alignment.reverse()) {
      if (piece.kind === "missing") {
        const previous = pieces.at(-1);
        if (previous?.kind === "missing") previous.text += ` ${piece.text}`;
        else pieces.push(piece);
      } else {
        plain(output.slice(end, piece.start));
        if (piece.kind) pieces.push(piece);
        else plain(piece.text);
        end = piece.start + piece.text.length;
      }
    }
    plain(output.slice(end));
    return pieces;
  }

  function digitSequences(text) {
    return text.match(/\p{Nd}+/gu) || [];
  }

  function digitsChanged(raw, candidate) {
    return JSON.stringify(digitSequences(raw)) !== JSON.stringify(digitSequences(candidate));
  }

  function numberSlots(text) {
    const slots = [];
    for (const match of text.matchAll(/[-+−]?\p{Nd}+(?:[.,:/-]\p{Nd}+)*/gu)) {
      const value = match[0];
      const start = match.index;
      const end = start + value.length;
      const key = /^[-+−]?\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(value) ? value.replaceAll(",", "") : value;
      const before = normalizedWords(text.slice(Math.max(0, start - 80), start)).at(-1);
      const after = normalizedWords(text.slice(end, end + 80))[0];
      slots.push({ value, key, start, end, before, after });
    }
    return slots;
  }

  function numberRevisions(finalText, interims) {
    const slots = numberSlots(finalText);
    if (!slots.length) return [];
    const snapshots = interims.map(numberSlots).reverse();
    return slots.flatMap((slot, index) => {
      const alternatives = new Map();
      for (const snapshot of snapshots) {
        const prior = snapshot[index];
        if (!prior || prior.key === slot.key) continue;
        const sameContext = (slot.before && slot.before === prior.before) || (slot.after && slot.after === prior.after);
        const onlyNumber = slots.length === 1 && snapshot.length === 1 && !slot.before && !prior.before && !slot.after && !prior.after;
        if (!sameContext && !onlyNumber) continue;
        if (!alternatives.has(prior.key)) alternatives.set(prior.key, prior.value);
        if (alternatives.size >= 3) break;
      }
      return alternatives.size ? [{ start: slot.start, end: slot.end, final: slot.value, alternatives: [...alternatives.values()] }] : [];
    });
  }

  const identifierLabel = /(?<![\p{L}\p{M}])(?:account[ \t]+(?:number|no\.?)|(?:phone|telephone)[ \t]+(?:number|no\.?)|NIC(?:[ \t]+(?:number|no\.?))?|ගිණුම්[ \t]+අංකය|දුරකථන[ \t]+අංකය|හැඳුනුම්පත්[ \t]+අංකය)(?![\p{L}\p{M}])\s*(?:එක(?![\p{L}\p{M}])\s*)?[:#]?\s*/giu;
  const sinhalaZeroPair = /බි(?:ං|න්)දු[ \t]+දෙක(?:යි|ය|ක්)?/u;
  const spokenZeroPair = new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])${sinhalaZeroPair.source}(?![\\p{L}\\p{M}\\p{N}])`, "gu");
  const repeatedZero = new RegExp(`^(?:${sinhalaZeroPair.source}|bindu[ \\t]+deka(?:y|i)?|double[ \\t]+zeros?|two[ \\t]+zeros)(?![\\p{L}\\p{M}\\d])`, "iu");
  function normalizeSpokenZeroPairs(text) {
    return text.replace(spokenZeroPair, "00");
  }
  const sinhalaUnits = ["", "එක", "දෙක", "තුන", "හතර", "පහ", "හය", "හත", "අට", "නවය"];
  const sinhalaTens = ["", "", "විසි", "තිස්", "හතළිස්", "පනස්", "හැට", "හැත්තෑ", "අසූ", "අනූ"];
  const spokenUnits = new Map(sinhalaUnits.slice(1).map((word, index) => [word, index + 1]));
  spokenUnits.set("pah", 5);
  spokenUnits.set("deka", 2);
  const spokenTens = new Map(sinhalaTens.slice(2).map((word, index) => [word, (index + 2) * 10]));
  spokenTens.set("vishi", 20);
  spokenTens.set("panas", 50);

  function identifierStarts(text, followingLabel) {
    const offsets = [...text.matchAll(identifierLabel)].map((match) => match.index + match[0].length);
    return followingLabel ? [0, ...offsets] : offsets;
  }

  function readRepeatedZero(text) {
    const marker = repeatedZero.exec(text);
    if (!marker) return null;
    let value = "00";
    let end = marker[0].length;
    while (value.length < 24) {
      const group = /^[\s,–-]+(?:(\d+)|([\p{L}\p{M}]+)[ \t]+([\p{L}\p{M}]+))/u.exec(text.slice(end));
      if (!group) break;
      const tens = spokenTens.get(group[2]?.toLowerCase());
      const units = spokenUnits.get(group[3]?.toLowerCase().replace(/(?:යි|y)$/u, ""));
      const digits = group[1] || (tens && units ? String(tens + units) : "");
      if (!digits || value.length + digits.length > 24) break;
      value += digits;
      end += group[0].length;
    }
    return { end, value };
  }

  function repeatedZeroRevisions(finalText, interims, previousText = "") {
    const afterLabel = identifierStarts(previousText, false).some((offset) => /^[.!?]*$/u.test(previousText.slice(offset)));
    return identifierStarts(finalText, afterLabel).flatMap((start) => {
      const tail = finalText.slice(start);
      const spoken = readRepeatedZero(tail);
      if (spoken) {
        const words = tail.slice(0, spoken.end);
        return [{ start, end: start + spoken.end, final: words, alternatives: [spoken.value], spoken: words }];
      }
      const displayed = /^02(?:[ \t,–-]*\d)*/u.exec(tail)?.[0];
      if (!displayed) return [];
      const expected = `00${displayed.slice(2).replace(/\D/g, "")}`;
      for (const sample of interims) {
        const words = sample.trimStart();
        for (const offset of identifierStarts(words, true)) {
          const parsed = readRepeatedZero(words.slice(offset));
          if (parsed?.value === expected) {
            return [{ start, end: start + displayed.length, final: displayed, alternatives: [expected], spoken: words.slice(offset, offset + parsed.end) }];
          }
        }
      }
      return [];
    });
  }

  function hasRepeatedZero(text) {
    return repeatedZero.test(text.trimStart()) || identifierStarts(text, false).some((start) => repeatedZero.test(text.slice(start)));
  }

  function observe(events, time) {
    const visible = events.filter((event) => event[0] <= time);
    const nonempty = visible.filter((event) => event[1].trim());
    const finalized = nonempty.filter((event) => event[2]);
    const latest = visible.at(-1);
    return {
      count: visible.length,
      raw: finalized.map((event) => event[1]).join(" ").trim(),
      interim: latest && !latest[2] ? latest[1] : "",
      interimCount: nonempty.length - finalized.length,
      first: nonempty[0]?.[0] ?? null,
      firstSinhala: nonempty.find((event) => /\p{Script=Sinhala}/u.test(event[1]))?.[0] ?? null,
      firstTamil: nonempty.find((event) => /\p{Script=Tamil}/u.test(event[1]))?.[0] ?? null,
      firstFinal: finalized[0]?.[0] ?? null,
      lastFinal: finalized.at(-1)?.[0] ?? null,
    };
  }

  // Rate cards checked 18 December 2026. Per-minute values are USD unless the key says otherwise.
  const prices = Object.freeze({
    novaPerMinute: 0.0048,
    scribePerHour: 0.22,
    geminiTranscribePerMinute: 0.0064,
    sarvamInrPerMinute: 0.49,
    usdInr: 92.21,
    openaiPerMinute: 0.017,
    openaiTranscribePerMinute: 0.0045,
    gladiaEurPerHour: 0.43,
    maiPerHour: 0.54,
    geminiAudioInputPerMinute: 0.005,
    geminiAudioOutputPerMinute: 0.018,
    azurePerHour: 1,
    azureFreeMinutes: 300,
    groqPerHour: 0.111,
    groqChunkSeconds: 4,
    groqMinimumSeconds: 10,
    flashLiteInputPerMillion: 0.30,
    flashLiteOutputPerMillion: 2.50,
    qwenInputPerMillion: 0.80,
    qwenOutputPerMillion: 4,
  });

  // How each provider turns audio into a bill. Streaming models are billed on the audio sent, silence
  // included, so a call is billed for its whole length. incrementSeconds is the rounding step of each
  // session and minimumSeconds the least it is billed. Where a provider does not state its rounding,
  // one second is assumed and the page says so.
  const billing = Object.freeze({
    geminiTranscribe: { incrementSeconds: 1 / 25, minimumSeconds: 0 }, // 25 audio tokens per second
    scribe: { incrementSeconds: 1, minimumSeconds: 0 },
    sarvam: { incrementSeconds: 1, minimumSeconds: 0 },
    nova: { incrementSeconds: 1, minimumSeconds: 0 },
    azure: { incrementSeconds: 1, minimumSeconds: 0 },
    openai: { incrementSeconds: 1, minimumSeconds: 0 }, // rounding not stated
    gladia: { incrementSeconds: 1, minimumSeconds: 0 }, // rounding not stated
    mai: { incrementSeconds: 1, minimumSeconds: 0 },
  });
  // Gladia prepaid rates in EUR per hour by monthly hours, applied band by band.
  const gladiaBands = Object.freeze([[100, 0.43], [500, 0.40], [2000, 0.37], [5000, 0.33], [10000, 0.30], [Infinity, 0.28]]);

  function billedMinutes(callerMinutes, callMinutes, { incrementSeconds, minimumSeconds }) {
    const seconds = callMinutes * 60;
    const perCall = Math.max(minimumSeconds, Math.ceil(seconds / incrementSeconds - 1e-9) * incrementSeconds);
    return (callerMinutes / callMinutes) * perCall / 60;
  }

  function gladiaEur(hours) {
    let total = 0;
    let previous = 0;
    for (const [limit, rate] of gladiaBands) {
      if (hours <= previous) break;
      total += (Math.min(hours, limit) - previous) * rate;
      previous = limit;
    }
    return total;
  }

  function estimateCosts({ callerMinutes, callMinutes, replyMinutesPer100, cleanupsPerMinute }) {
    if (!(Number.isFinite(callMinutes) && callMinutes > 0) ||
        ![callerMinutes, replyMinutesPer100, cleanupsPerMinute]
          .every((value) => Number.isFinite(value) && value >= 0)) return null;
    const replyMinutes = callerMinutes * replyMinutesPer100 / 100;
    const requests = callerMinutes * cleanupsPerMinute;
    const groqChunks = Math.ceil(callMinutes * 60 / prices.groqChunkSeconds) * (callerMinutes / callMinutes);
    const groqBilledMinutes = groqChunks * prices.groqMinimumSeconds / 60;
    // Rounded mean input/output token counts from the 12 captured cleanup requests.
    const cleanupCost = (inputRate, outputRate) => requests * (214 * inputRate + 143 * outputRate) / 1000000;
    const billed = Object.fromEntries(Object.entries(billing).map(([key, rule]) => [key, billedMinutes(callerMinutes, callMinutes, rule)]));
    const scribe = billed.scribe * prices.scribePerHour / 60;
    const geminiInput = callerMinutes * prices.geminiAudioInputPerMinute;
    const geminiOutput = replyMinutes * prices.geminiAudioOutputPerMinute;
    return {
      billed: { ...billed, groq: groqBilledMinutes },
      geminiTranscribe: billed.geminiTranscribe * prices.geminiTranscribePerMinute,
      chariot: null,
      scribeV3: scribe,
      sarvam: billed.sarvam * prices.sarvamInrPerMinute / prices.usdInr,
      nova: billed.nova * prices.novaPerMinute,
      sarvamInr: billed.sarvam * prices.sarvamInrPerMinute,
      scribeV2: scribe,
      azure: billed.azure * prices.azurePerHour / 60,
      azureFree: callerMinutes <= prices.azureFreeMinutes,
      openaiTranscribe: billed.openai * prices.openaiTranscribePerMinute,
      openai: billed.openai * prices.openaiPerMinute,
      gladiaEur: gladiaEur(billed.gladia / 60),
      mai: billed.mai * prices.maiPerHour / 60,
      gemini4: geminiInput + geminiOutput,
      geminiInput,
      geminiOutput,
      replyMinutes,
      requests,
      groq: groqBilledMinutes * prices.groqPerHour / 60,
      groqChunks,
      groqBilledMinutes,
      flashLite: cleanupCost(prices.flashLiteInputPerMillion, prices.flashLiteOutputPerMillion),
      qwen: cleanupCost(prices.qwenInputPerMillion, prices.qwenOutputPerMillion),
    };
  }

  // Overall ranking from the published benchmark results: mean share of key fields correct over every
  // language and audio condition a model was run on, then the lower mean character error rate.
  function rankProviders(results) {
    const totals = new Map();
    for (const [language, data] of Object.entries(results || {})) {
      for (const row of data?.summary || []) {
        if (typeof row.entity_exact !== "number" || !Number.isFinite(row.entity_exact)) continue;
        const label = data.providers?.find((provider) => provider.id === row.provider)?.label || row.provider;
        const entry = totals.get(row.provider) || { id: row.provider, label, fields: [], cer: [], languages: new Set() };
        entry.fields.push(row.entity_exact);
        if (Number.isFinite(row.cer_mean)) entry.cer.push(row.cer_mean);
        entry.languages.add(language);
        totals.set(row.provider, entry);
      }
    }
    const mean = (values) => (values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null);
    return [...totals.values()]
      .map(({ id, label, fields, cer, languages }) => ({ id, label, fields: mean(fields), cer: mean(cer), languages: [...languages] }))
      .sort((a, b) => b.fields - a.fields || (a.cer ?? 9) - (b.cer ?? 9))
      .map((entry, index) => ({ ...entry, rank: index + 1 }));
  }

  return { elapsed, score, distance, diffWords, resolveReference, primaryReference, digitsChanged, numberRevisions, repeatedZeroRevisions, hasRepeatedZero, normalizeSpokenZeroPairs, observe, estimateCosts, rankProviders };
});
